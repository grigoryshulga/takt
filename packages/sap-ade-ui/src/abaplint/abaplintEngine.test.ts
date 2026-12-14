// oxlint-disable effecttsgo/node-builtin-import -- Unit test reads sibling abaplintClient.ts source from disk to verify prebuilt worker URL wiring.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import { createAbaplintClient } from "./abaplintClient";
import { computeAbapContentHash, createAbaplintEngine } from "./abaplintEngine";

const VALIDATOR_CLASS = `CLASS zcl_order_validator DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS check_items
      IMPORTING it_items TYPE string_table
      RETURNING VALUE(rv_ok) TYPE abap_bool.
ENDCLASS.
CLASS zcl_order_validator IMPLEMENTATION.
  METHOD check_items.
    rv_ok = abap_true.
  ENDMETHOD.
ENDCLASS.`;

const PROCESSOR_CLASS = `CLASS zcl_order_processor DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    CONSTANTS gc_max TYPE i VALUE 100.
    METHODS execute.
  PRIVATE SECTION.
    DATA mo_validator TYPE REF TO zcl_order_validator.
    METHODS validate_header.
ENDCLASS.
CLASS zcl_order_processor IMPLEMENTATION.
  METHOD execute.
    DATA lv_ok TYPE abap_bool.
    DATA lt_items TYPE string_table.
    DATA lo_val TYPE REF TO zcl_order_validator.
    me->validate_header( ).
    lv_ok = lo_val->check_items( it_items = lt_items ).
  ENDMETHOD.
  METHOD validate_header.
  ENDMETHOD.
ENDCLASS.`;

const LOCAL_REPORT = `REPORT zrep_local_demo.

CLASS lcl_helper DEFINITION.
  PUBLIC SECTION.
    METHODS compute RETURNING VALUE(rv_val) TYPE i.
ENDCLASS.
CLASS lcl_helper IMPLEMENTATION.
  METHOD compute.
    rv_val = 42.
  ENDMETHOD.
ENDCLASS.

START-OF-SELECTION.
  DATA lo_helper TYPE REF TO lcl_helper.
  DATA lv_res TYPE i.
  CREATE OBJECT lo_helper.
  lv_res = lo_helper->compute( ).
  PERFORM finish_step USING lv_res.

FORM finish_step USING iv_val TYPE i.
  WRITE iv_val.
ENDFORM.`;

describe("abaplintEngine (Version.v702)", () => {
  it("syncs files incrementally by contentHash without reparsing unchanged files", () => {
    const engine = createAbaplintEngine();
    expect(engine.version).toBe("v702");

    const hashA = computeAbapContentHash(VALIDATOR_CLASS);
    const first = engine.syncFiles([
      {
        filename: "zcl_order_validator.clas.abap",
        content: VALIDATOR_CLASS,
        contentHash: hashA,
        relativePath: "src/zcl_order_validator.clas.abap",
      },
      {
        filename: "zcl_order_processor.clas.abap",
        content: PROCESSOR_CLASS,
        relativePath: "src/zcl_order_processor.clas.abap",
      },
    ]);
    expect(first).toEqual({ added: 2, updated: 0, removed: 0, unchanged: 0, totalFiles: 2 });

    // Re-syncing identical contents skips both files.
    const second = engine.syncFiles([
      {
        filename: "zcl_order_validator.clas.abap",
        content: VALIDATOR_CLASS,
        contentHash: hashA,
        relativePath: "src/zcl_order_validator.clas.abap",
      },
      {
        filename: "zcl_order_processor.clas.abap",
        content: PROCESSOR_CLASS,
        relativePath: "src/zcl_order_processor.clas.abap",
      },
    ]);
    expect(second).toEqual({ added: 0, updated: 0, removed: 0, unchanged: 2, totalFiles: 2 });

    // Modifying one file updates only that file; replaceAll removes omitted non-dependency files.
    const third = engine.syncFiles(
      [
        {
          filename: "zcl_order_processor.clas.abap",
          content: `${PROCESSOR_CLASS}\n`,
          relativePath: "src/zcl_order_processor.clas.abap",
        },
      ],
      { replaceAll: true },
    );
    expect(third).toEqual({ added: 0, updated: 1, removed: 1, unchanged: 0, totalFiles: 1 });
  });

  it("resolves DATA variables, me->method(), lo_ref->method() across worktree files, local classes, and PERFORM/FORM", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([
      {
        filename: "zcl_order_validator.clas.abap",
        content: VALIDATOR_CLASS,
        relativePath: "src/zcl_order_validator.clas.abap",
      },
      {
        filename: "zcl_order_processor.clas.abap",
        content: PROCESSOR_CLASS,
        relativePath: "src/zcl_order_processor.clas.abap",
      },
      {
        filename: "zrep_local_demo.prog.abap",
        content: LOCAL_REPORT,
        relativePath: "src/zrep_local_demo.prog.abap",
      },
    ]);

    // 1. Local DATA variable (`lv_ok` on line 15 -> declared on line 11).
    const varRes = engine.resolveDefinition({
      filename: "zcl_order_processor.clas.abap",
      line: 15,
      col: 6,
      symbol: "lv_ok",
    });
    expect(varRes.found).toBe(true);
    expect(varRes.location?.filename).toBe("zcl_order_processor.clas.abap");
    expect(varRes.location?.line).toBe(11);

    // 2. `me->validate_header( )` on line 14 -> jumps to implementation on line 17.
    const meRes = engine.resolveDefinition({
      filename: "zcl_order_processor.clas.abap",
      line: 14,
      col: 10,
      symbol: "me->validate_header",
    });
    expect(meRes.found).toBe(true);
    expect(meRes.location?.filename).toBe("zcl_order_processor.clas.abap");
    expect(meRes.location?.line).toBe(17);
    expect(meRes.location?.method).toBe("VALIDATE_HEADER");

    // 3. `lo_val->check_items(...)` on line 15 -> jumps to uncommitted worktree class implementation line 8.
    const refRes = engine.resolveDefinition({
      filename: "zcl_order_processor.clas.abap",
      line: 15,
      col: 23,
      symbol: "lo_val->check_items",
    });
    expect(refRes.found).toBe(true);
    expect(refRes.location?.filename).toBe("zcl_order_validator.clas.abap");
    expect(refRes.location?.relativePath).toBe("src/zcl_order_validator.clas.abap");
    expect(refRes.location?.objectType).toBe("CLAS");
    expect(refRes.location?.objectName).toBe("ZCL_ORDER_VALIDATOR");
    expect(refRes.location?.method).toBe("CHECK_ITEMS");
    expect(refRes.location?.line).toBe(8);
    expect(refRes.location?.visibility).toBe("PUBLIC");
    expect(refRes.location?.origin).toBe("local_worktree");

    // 4. Local class `lo_helper->compute( )` on line 17 -> jumps to implementation line 8.
    const lclRes = engine.resolveDefinition({
      filename: "zrep_local_demo.prog.abap",
      line: 17,
      col: 24,
      symbol: "lo_helper->compute",
    });
    expect(lclRes.found).toBe(true);
    expect(lclRes.location?.filename).toBe("zrep_local_demo.prog.abap");
    expect(lclRes.location?.line).toBe(8);

    // 5. `PERFORM finish_step` on line 18 -> jumps to `FORM finish_step` on line 20.
    const formRes = engine.resolveDefinition({
      filename: "zrep_local_demo.prog.abap",
      line: 18,
      col: 13,
      symbol: "finish_step",
    });
    expect(formRes.found).toBe(true);
    expect(formRes.location?.filename).toBe("zrep_local_demo.prog.abap");
    expect(formRes.location?.line).toBe(20);
  });

  it("merges CLASS DEFINITION + IMPLEMENTATION in getOutline and returns rich getHoverInfo", () => {
    const engine = createAbaplintEngine();
    engine.syncFiles([
      { filename: "zcl_order_validator.clas.abap", content: VALIDATOR_CLASS },
      { filename: "zcl_order_processor.clas.abap", content: PROCESSOR_CLASS },
    ]);

    const outline = engine.getOutline("zcl_order_processor.clas.abap");
    // Merged into ONE class node (not two separate DEF/IMPL nodes).
    expect(outline).toHaveLength(1);
    const cls = outline[0]!;
    expect(cls.name.toUpperCase()).toBe("ZCL_ORDER_PROCESSOR");
    expect(cls.kind).toBe("class");
    expect(cls.definitionLine).toBe(1);
    expect(cls.implementationLine).toBe(9);

    const executeNode = cls.children.find((n) => n.name.toUpperCase() === "EXECUTE");
    expect(executeNode?.kind).toBe("method");
    expect(executeNode?.visibility).toBe("PUBLIC");
    expect(executeNode?.definitionLine).toBe(4);
    expect(executeNode?.implementationLine).toBe(10);
    expect(executeNode?.line).toBe(10);

    const validateNode = cls.children.find((n) => n.name.toUpperCase() === "VALIDATE_HEADER");
    expect(validateNode?.visibility).toBe("PRIVATE");
    expect(validateNode?.line).toBe(17);

    const constNode = cls.children.find((n) => n.name.toUpperCase() === "GC_MAX");
    expect(constNode?.kind).toBe("constant");
    expect(constNode?.visibility).toBe("PUBLIC");

    const attrNode = cls.children.find((n) => n.name.toUpperCase() === "MO_VALIDATOR");
    expect(attrNode?.kind).toBe("attribute");
    expect(attrNode?.visibility).toBe("PRIVATE");

    const hover = engine.getHoverInfo({
      filename: "zcl_order_processor.clas.abap",
      line: 15,
      col: 23,
    });
    expect(hover.found).toBe(true);
    expect(hover.kind).toBe("method");
    expect(hover.symbol?.toUpperCase()).toBe("CHECK_ITEMS");
    expect(hover.visibility).toBe("PUBLIC");
    expect(hover.ownerName).toBe("ZCL_ORDER_VALIDATOR");
    expect(hover.signature).toContain("IMPORTING");
    expect(hover.signature).toContain("RETURNING");
  });

  it("extracts missing supertypes and lazily loads them via mocked sap.navigation.typeMetadata", async () => {
    const baseSource = `CLASS zcl_base_processor DEFINITION PUBLIC CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS base_validate.
ENDCLASS.
CLASS zcl_base_processor IMPLEMENTATION.
  METHOD base_validate.
  ENDMETHOD.
ENDCLASS.`;

    const childSource = `CLASS zcl_child_processor DEFINITION PUBLIC INHERITING FROM zcl_base_processor CREATE PUBLIC.
  PUBLIC SECTION.
    METHODS base_validate REDEFINITION.
ENDCLASS.
CLASS zcl_child_processor IMPLEMENTATION.
  METHOD base_validate.
    super->base_validate( ).
  ENDMETHOD.
ENDCLASS.`;

    const request = vi.fn(async (method: string, params: unknown) => {
      expect(method).toBe("sap.navigation.typeMetadata");
      const req = params as { readonly targets: readonly { readonly objectName: string }[] };
      expect(req.targets.some((t) => t.objectName === "ZCL_BASE_PROCESSOR")).toBe(true);
      return {
        env: "DEV",
        system: "DEV",
        client: "100",
        items: [
          {
            objectType: "CLASS",
            objectName: "ZCL_BASE_PROCESSOR",
            found: true,
            interfaces: [],
            source: baseSource,
          },
        ],
      };
    });

    const apiClient: SapApiClient = {
      environmentId: "test",
      request: request as unknown as SapApiClient["request"],
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
    };

    const client = createAbaplintClient({ useInlineEngine: true, maxTypeMetadataFetches: 4 });
    await client.syncFiles([{ filename: "zcl_child_processor.clas.abap", content: childSource }]);

    const initial = await client.resolveDefinition({
      filename: "zcl_child_processor.clas.abap",
      line: 7,
      col: 13,
      symbol: "super->base_validate",
      lineText: "    super->base_validate( ).",
    });
    expect(initial.found).toBe(false);
    expect(initial.missingTypes[0]?.objectName).toBe("ZCL_BASE_PROCESSOR");
    expect(initial.missingTypes[0]?.priority).toBe(3);

    const fetched = await client.fetchMissingTypes({
      apiClient,
      workspaceId: "ws-1",
      missingTypes: initial.missingTypes,
    });
    expect(fetched.fetchedCount).toBe(1);
    expect(fetched.addedFiles).toBe(1);
    expect(fetched.remainingBudget).toBe(3);

    const afterFetch = await client.resolveDefinition({
      filename: "zcl_child_processor.clas.abap",
      line: 7,
      col: 13,
      symbol: "super->base_validate",
      lineText: "    super->base_validate( ).",
    });
    expect(afterFetch.found).toBe(true);
    expect(afterFetch.location?.objectName).toBe("ZCL_BASE_PROCESSOR");
    expect(afterFetch.location?.method).toBe("BASE_VALIDATE");
    expect(afterFetch.location?.line).toBe(6);

    // Repeating fetchMissingTypes for the same type hits the session cache (zero extra RPC calls).
    const secondFetch = await client.fetchMissingTypes({
      apiClient,
      workspaceId: "ws-1",
      missingTypes: initial.missingTypes,
    });
    expect(secondFetch.fetchedCount).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);

    client.dispose();
  });

  it("loads prebuilt abaplintWorker.bundle.mjs with preserved class names and handles syncFiles/resolveDefinition/getOutline/getHoverInfo", async () => {
    const scope = globalThis as unknown as {
      onmessage?: ((event: { data: unknown }) => void) | null | undefined;
      postMessage?: ((message: unknown) => void) | undefined;
    };
    const prevOnMessage = scope.onmessage;
    const prevPostMessage = scope.postMessage;
    const posted: Array<Record<string, unknown>> = [];

    scope.onmessage = null;
    scope.postMessage = (message: unknown) => {
      posted.push(message as Record<string, unknown>);
    };

    try {
      const bundleUrl = `${new URL("./abaplintWorker.bundle.mjs", import.meta.url).href}?test=worker-bundle-check`;
      await import(/* @vite-ignore */ bundleUrl);
      expect(typeof scope.onmessage).toBe("function");

      const send = (request: Record<string, unknown>) => {
        const before = posted.length;
        scope.onmessage?.({ data: request });
        expect(posted.length).toBe(before + 1);
        return posted[posted.length - 1]!;
      };

      const syncRes = send({
        id: 1,
        type: "syncFiles",
        files: [
          {
            filename: "zcl_order_validator.clas.abap",
            content: VALIDATOR_CLASS,
            relativePath: "src/zcl_order_validator.clas.abap",
          },
          {
            filename: "zcl_order_processor.clas.abap",
            content: PROCESSOR_CLASS,
            relativePath: "src/zcl_order_processor.clas.abap",
          },
        ],
      });
      expect(syncRes.ok).toBe(true);
      expect(syncRes.result).toEqual({
        added: 2,
        updated: 0,
        removed: 0,
        unchanged: 0,
        totalFiles: 2,
      });

      const defRes = send({
        id: 2,
        type: "resolveDefinition",
        request: {
          filename: "zcl_order_processor.clas.abap",
          line: 15,
          col: 23,
          symbol: "lo_val->check_items",
        },
      });
      expect(defRes.ok).toBe(true);
      expect((defRes.result as { found: boolean; location?: { line: number } }).found).toBe(true);
      expect((defRes.result as { location?: { line: number } }).location?.line).toBe(8);

      const outlineRes = send({
        id: 3,
        type: "getOutline",
        filename: "zcl_order_processor.clas.abap",
      });
      expect(outlineRes.ok).toBe(true);
      expect(Array.isArray(outlineRes.result)).toBe(true);
      expect((outlineRes.result as Array<{ name: string }>)[0]?.name.toUpperCase()).toBe(
        "ZCL_ORDER_PROCESSOR",
      );

      const hoverRes = send({
        id: 4,
        type: "getHoverInfo",
        request: {
          filename: "zcl_order_processor.clas.abap",
          line: 15,
          col: 23,
        },
      });
      expect(hoverRes.ok).toBe(true);
      expect((hoverRes.result as { found: boolean; symbol?: string }).found).toBe(true);
      expect((hoverRes.result as { symbol?: string }).symbol?.toUpperCase()).toBe("CHECK_ITEMS");
    } finally {
      scope.onmessage = prevOnMessage;
      scope.postMessage = prevPostMessage;
    }
  });

  it("imports prebuilt worker asset in abaplintClient and handles worker.onerror cleanly with inline fallback", async () => {
    const clientSourcePath = NodePath.join(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "abaplintClient.ts",
    );
    const clientSource = NodeFS.readFileSync(clientSourcePath, "utf8");
    expect(clientSource).toContain("./abaplintWorker.bundle.mjs?url");
    expect(clientSource).not.toContain('new URL("./abaplintWorker.ts"');

    const globalScope = globalThis as unknown as { Worker?: typeof Worker | undefined };
    const previousWorker = globalScope.Worker;
    const preventDefault = vi.fn();

    class FailingMockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event?: ErrorEvent) => void) | null = null;
      postMessage(): void {
        this.onerror?.({ preventDefault } as unknown as ErrorEvent);
      }
      terminate(): void {}
    }

    globalScope.Worker = FailingMockWorker as unknown as typeof Worker;
    try {
      const client = createAbaplintClient({ useInlineEngine: false });
      await expect(
        client.syncFiles([
          {
            filename: "zcl_order_validator.clas.abap",
            content: VALIDATOR_CLASS,
          },
        ]),
      ).rejects.toThrow("abaplint worker crashed");
      expect(preventDefault).toHaveBeenCalledTimes(1);

      // After worker failure, client falls back cleanly to inline engine without uncaught errors.
      const fallbackSync = await client.syncFiles([
        {
          filename: "zcl_order_validator.clas.abap",
          content: VALIDATOR_CLASS,
        },
        {
          filename: "zcl_order_processor.clas.abap",
          content: PROCESSOR_CLASS,
        },
      ]);
      expect(fallbackSync.totalFiles).toBe(2);

      const fallbackDef = await client.resolveDefinition({
        filename: "zcl_order_processor.clas.abap",
        line: 15,
        col: 23,
        symbol: "lo_val->check_items",
      });
      expect(fallbackDef.found).toBe(true);
      expect(fallbackDef.location?.objectName).toBe("ZCL_ORDER_VALIDATOR");
      client.dispose();
    } finally {
      globalScope.Worker = previousWorker;
    }
  });
});
