// oxlint-disable effecttsgo/node-builtin-import -- The test computes the same SHA-256 the port does.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";

import { createSapAdeEditorHostPort } from "./editorHost.ts";
import type { SapAdePushTopic } from "../protocol.ts";

describe("SAP ADE editor host port", () => {
  it("publishes SAP views with the snapshot digest and bytes", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bytes = new TextEncoder().encode("BEGIN METHOD.\nENDMETHOD.");
    const expectedDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
      readFile: () => bytes,
    });
    const result = await port.openSapView({
      workspaceId: "wt-1",
      viewKind: "diff",
      viewId: "view-1",
      snapshotPath: "/tmp/snapshot.sap-diff.json",
      document: { before: "a", after: "b" },
    });
    expect(result).toEqual({ opened: true });
    expect(events[0]?.[0]).toBe("sap.view.opened");
    expect(events[0]?.[1]).toMatchObject({
      workspaceId: "wt-1",
      viewKind: "diff",
      contentBytes: bytes.byteLength,
      contentDigest: expectedDigest,
    });
    expect(port.viewRecords.get("wt-1:view-1")?.contentDigest).toBe(expectedDigest);
    expect(port.viewRecords.get("wt-1:view-1")?.rawText).toBe("BEGIN METHOD.\nENDMETHOD.");
    expect(port.findView("wt-1", "view-1")?.workspaceId).toBe("wt-1");
  });

  it("parses a diff snapshot when the core omits the document", async () => {
    const header = JSON.stringify({
      version: 1,
      workspaceId: "wt-1",
      token: "token-1",
      reviewDigest: "a".repeat(64),
      target: { type: "CLAS", name: "ZCL_TEST" },
      files: [],
      warnings: [],
    });
    const raw = `${header}\n\n@@ -1 +1 @@\n-old\n+new`;
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
      readFile: () => new TextEncoder().encode(raw),
    });
    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "diff",
        snapshotPath: "/tmp/zcl.sap-review.diff",
      }),
    ).toEqual({ opened: true });
    const document = events[0]?.[1]?.document as
      | { rawText?: string; patch?: string; target?: { name?: string } }
      | undefined;
    expect(document?.rawText).toBe(raw);
    expect(document?.patch).toContain("+new");
    expect(document?.target?.name).toBe("ZCL_TEST");
    expect(events[0]?.[1]?.token).toBe("token-1");
    const record = port.findView("wt-1", "token-1");
    expect(record?.token).toBe("token-1");
    expect(record?.document).toEqual(document);
  });

  it("reports a closed view when the snapshot cannot be read", async () => {
    const port = createSapAdeEditorHostPort({
      publish: () => undefined,
      readFile: () => {
        throw new Error("missing");
      },
    });
    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "inspector",
        snapshotPath: "/missing",
      }),
    ).toEqual({ opened: false });
  });

  it("resolves worktree-relative snapshot paths and blocks path traversal", async () => {
    const readPaths: string[] = [];
    const bytes = new TextEncoder().encode('{"kind":"table","tableName":"T000"}\n');
    const port = createSapAdeEditorHostPort({
      publish: () => undefined,
      resolveWorkspacePath: async (workspaceId) =>
        workspaceId === "wt-rel" ? "/tmp/worktree-sap" : undefined,
      readFile: (path) => {
        readPaths.push(path);
        return bytes;
      },
    });

    expect(
      await port.openSapView({
        workspaceId: "wt-rel",
        viewKind: "table",
        viewId: "view-t000",
        snapshotPath: ".sap-ade/views/sap-table-T000.json",
        document: { kind: "table", tableName: "T000" },
      }),
    ).toEqual({ opened: true });
    expect(readPaths).toEqual(["/tmp/worktree-sap/.sap-ade/views/sap-table-T000.json"]);
    expect(port.findView("wt-rel", ".sap-ade/views/sap-table-T000.json")?.viewId).toBe("view-t000");

    expect(
      await port.openSapView({
        workspaceId: "wt-rel",
        viewKind: "table",
        viewId: "view-escape",
        snapshotPath: "../../etc/passwd",
      }),
    ).toEqual({ opened: false });
    expect(readPaths).toHaveLength(1);
  });

  it("publishes local file opens", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
    });
    expect(await port.openLocalFile("wt-1", "src/zcl_test.clas.abap")).toEqual({ opened: true });
    expect(events[0]).toEqual([
      "sap.openLocalFile",
      { workspaceId: "wt-1", relativePath: "src/zcl_test.clas.abap" },
    ]);
  });

  it("parses JSON snapshots for inspector and table views when document is omitted", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const inspectorPayload = { viewKind: "class", objectType: "CLAS", objectName: "ZCL_ORDER" };
    const tablePayload = { kind: "table", tableName: "VBAK", rows: [{ VBELN: "1001" }] };
    const files: Record<string, string> = {
      "/tmp/inspector.json": JSON.stringify(inspectorPayload),
      "/tmp/table.json": JSON.stringify(tablePayload),
      "/tmp/broken.json": "{not-valid-json",
    };
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
      readFile: (path) => new TextEncoder().encode(files[path] ?? ""),
    });

    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "inspector",
        viewId: "insp-1",
        snapshotPath: "/tmp/inspector.json",
      }),
    ).toEqual({ opened: true });
    expect(events[0]?.[0]).toBe("sap.view.opened");
    expect(events[0]?.[1]?.document).toEqual(inspectorPayload);
    expect(port.findView("wt-1", "insp-1")?.document).toEqual(inspectorPayload);

    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "table",
        viewId: "tbl-1",
        snapshotPath: "/tmp/table.json",
      }),
    ).toEqual({ opened: true });
    expect(events[1]?.[0]).toBe("sap.view.opened");
    expect(events[1]?.[1]?.document).toEqual(tablePayload);
    expect(port.findView("wt-1", "tbl-1")?.document).toEqual(tablePayload);

    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "inspector",
        viewId: "broken-1",
        snapshotPath: "/tmp/broken.json",
      }),
    ).toEqual({ opened: true });
    expect(events[2]?.[1]?.document).toBeNull();

    files["/tmp/history.json"] = JSON.stringify({
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "history",
        viewId: "hist-1",
        snapshotPath: "/tmp/history.json",
      }),
    ).toEqual({ opened: true });
    expect(events[3]?.[1]?.viewKind).toBe("history");
    expect(events[3]?.[1]?.document).toEqual({ objectType: "CLAS", objectName: "ZCL_ORDER" });
  });

  it("bounds viewRecords with LRU and TTL eviction and clears records on workspace removal", async () => {
    let clock = 1_000;
    const port = createSapAdeEditorHostPort({
      publish: () => undefined,
      readFile: () => new TextEncoder().encode("{}"),
      maxRecords: 2,
      maxRecordAgeMs: 5_000,
      now: () => clock,
    });

    await port.openSapView({
      workspaceId: "wt-1",
      viewKind: "inspector",
      viewId: "v-1",
      snapshotPath: "/tmp/v1.json",
      document: { id: 1 },
    });
    clock += 1_000;
    await port.openSapView({
      workspaceId: "wt-1",
      viewKind: "inspector",
      viewId: "v-2",
      snapshotPath: "/tmp/v2.json",
      document: { id: 2 },
    });
    // Access v-1 so v-2 becomes the least-recently-used record.
    clock += 1_000;
    expect(port.findView("wt-1", "v-1")?.viewId).toBe("v-1");

    clock += 1_000;
    await port.openSapView({
      workspaceId: "wt-2",
      viewKind: "table",
      viewId: "v-3",
      snapshotPath: "/tmp/v3.json",
      document: { id: 3 },
    });
    expect(port.viewRecords.size).toBe(2);
    expect(port.findView("wt-1", "v-2")).toBeUndefined();
    expect(port.findView("wt-1", "v-1")?.viewId).toBe("v-1");
    expect(port.findView("wt-2", "v-3")?.viewId).toBe("v-3");

    // Workspace cleanup drops only records belonging to the removed workspace.
    expect(port.clearWorkspace("wt-1")).toBe(1);
    expect(port.findView("wt-1", "v-1")).toBeUndefined();
    expect(port.findView("wt-2", "v-3")?.viewId).toBe("v-3");

    // TTL expiration evicts stale records once maxRecordAgeMs elapses.
    clock += 6_000;
    expect(port.findView("wt-2", "v-3")).toBeUndefined();
    expect(port.viewRecords.size).toBe(0);
  });
});
