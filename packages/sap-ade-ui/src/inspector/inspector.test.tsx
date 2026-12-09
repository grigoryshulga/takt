import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  assertionPair,
  normalizeInspectorDocument,
  normalizeUnitObjectType,
  overviewInterfaces,
  snippetLines,
  unitVerdict,
  whereUsedEntries,
  type InspectorViewDocument,
} from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  extractUnitTestLine,
  extractUnitTestMethod,
  formatFailedUnitTestsChatMessage,
} from "../core/chatBridge";
import { abapUnitRunModes, isFailedUnitTest } from "./AbapUnitPane";
import { classifyFmActionError, fmActionGating } from "./FmDiagnosticsPane";
import { SapInspectorPane } from "./SapInspectorPane";
import { WhereUsedPane, whereUsedEntryLabel } from "./WhereUsedPane";

function stubClient(): SapApiClient {
  const request = () => Promise.reject(new Error("RPC is unavailable in the render test"));
  return {
    environmentId: "test",
    getHealth: request as SapApiClient["getHealth"],
    request: request as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

function stubNav(): SapLaneNavigation {
  const noop = () => {};
  return {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    setTaskCloseMode: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };
}

const classDocument: InspectorViewDocument = {
  viewKind: "class",
  viewId: "class-1",
  objectType: "CLAS",
  objectName: "ZCL_ORDER",
  overview: {
    objectType: "CLAS",
    objectName: "ZCL_ORDER",
    superClass: "ZCL_ORDER_BASE",
    interfaces: [{ name: "ZIF_ORDER", description: "Интерфейс заказа" }, "ZIF_LEGACY"],
    methods: [
      {
        name: "SAVE",
        exposure: "PUBLIC",
        description: "Сохранить заказ",
        declaration: "METHODS save.",
      },
    ],
    attributes: [{ name: "MO_ORDER", exposure: "PRIVATE", type: "ref to zcl_order" }],
    parameters: [{ method: "SAVE", name: "IV_COMMIT", description: "Подтвердить" }],
  },
};

describe("inspector lane", () => {
  it("renders the class overview with members, superclass and interfaces", () => {
    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={classDocument}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("ZCL_ORDER");
    expect(html).toContain("Структура");
    expect(html).toContain("Где используется");
    expect(html).toContain("ZCL_ORDER_BASE");
    expect(html).toContain("ZIF_ORDER");
    expect(html).toContain("ZIF_LEGACY");
    expect(html).toContain("SAVE");
    expect(html).toContain("ABAP Unit");
    expect(html).toContain("Открыть код");
    expect(html).toContain("px-5 py-2.5");
    expect(overviewInterfaces(classDocument.overview)).toEqual([
      { name: "ZIF_ORDER", description: "Интерфейс заказа" },
      { name: "ZIF_LEGACY" },
    ]);
  });

  it("renders an empty inspector when no document is open", () => {
    const html = renderToStaticMarkup(
      <SapInspectorPane client={stubClient()} document={null} nav={stubNav()} workspaceId="test" />,
    );

    expect(html).toContain("Инспектор SAP");
    expect(html).toContain("sap-empty-state");
  });

  it("derives the ABAP Unit verdict from failures and missing tests", () => {
    expect(unitVerdict({ passed: true, testsFound: true, failureCount: 0 }).text).toBe(
      "ABAP Unit пройден",
    );
    expect(unitVerdict({ passed: false, testsFound: true, failureCount: 2 })).toMatchObject({
      tone: "fail",
      text: "Ошибки ABAP Unit · 2",
    });
    expect(unitVerdict({ testsFound: false, passed: null, failureCount: 0 })).toMatchObject({
      tone: "quiet",
      text: "Тесты не найдены",
    });
  });

  it("extracts expected and actual values from assertion messages", () => {
    expect(assertionPair("Expected: 10, Actual: 12")).toEqual({
      expected: "10",
      received: "12",
    });
    expect(assertionPair("no comparison here")).toBeNull();
  });

  it("numbers snippet lines and highlights the target line", () => {
    const lines = snippetLines(
      { snippet: "FIRST\nSECOND\nTHIRD", snippetStartLine: 10, lineNumber: 11 },
      11,
    );
    expect(lines.map((line) => line.number)).toEqual([10, 11, 12]);
    expect(lines.find((line) => line.highlight)?.text).toBe("SECOND");
  });

  it("renders an ABAP Unit result with expected and received values", () => {
    const document: InspectorViewDocument = {
      viewKind: "unit",
      viewId: "unit-1",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      unit: {
        passed: false,
        testsFound: true,
        failureCount: 1,
        tests: [
          {
            name: "TEST_SAVE",
            status: "FAILED",
            message: "Order was not saved",
            assertions: [
              {
                kind: "ASSERT_EQUALS",
                message: "Expected: 2, Actual: 3",
              },
            ],
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={document}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("TEST_SAVE");
    expect(html).toContain("Ожидалось");
    expect(html).toContain("Получено");
    expect(html).toContain("Ошибки ABAP Unit");
    expect(html).toContain("Только упавшие (1)");
    expect(html).toContain("Отправить упавшие в чат");
    expect(html).toContain("Перейти к коду");
    expect(html).toContain("Все тесты (A)");
    expect(abapUnitRunModes.map((m) => m.label)).toEqual([
      "Все тесты (A)",
      "Короткие (S)",
      "С опасными (D)",
      "С критическими (C)",
    ]);
  });

  it("extracts test location, filters failed unit tests, and formats chat handoff with sap://unit link", () => {
    const failedTest = {
      name: "LCL_ORDER_TEST=>TEST_SAVE",
      status: "FAILED",
      message: "Assertion failed at line 42",
      assertions: [{ kind: "ASSERT_EQUALS", message: "Expected: 2, Actual: 3", lineNumber: 42 }],
    };
    const passedTest = {
      name: "LCL_ORDER_TEST=>TEST_READ",
      status: "PASSED",
    };
    expect(isFailedUnitTest(failedTest)).toBe(true);
    expect(isFailedUnitTest(passedTest)).toBe(false);
    expect(extractUnitTestLine(failedTest)).toBe(42);
    expect(extractUnitTestMethod(failedTest)).toBe("TEST_SAVE");

    const chatMsg = formatFailedUnitTestsChatMessage("CLAS", "ZCL_ORDER", [failedTest]);
    expect(chatMsg).toContain("[ABAP Unit CLAS ZCL_ORDER](sap://unit/CLAS/ZCL_ORDER)");
    expect(chatMsg).toContain("LCL_ORDER_TEST=>TEST_SAVE");
    expect(chatMsg).toContain("строка 42");
    expect(chatMsg).toContain("ожидалось 2, получено 3");

    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{
          viewKind: "unit",
          objectType: "CLAS",
          objectName: "ZCL_ORDER",
          unit: {
            passed: false,
            testsFound: true,
            failureCount: 1,
            tests: [failedTest, passedTest],
          },
        }}
        nav={stubNav()}
        workspaceId="test"
      />,
    );
    expect(html).toContain("Перейти к строке :42");
    expect(html).toContain("Строка :42");
    expect(html).toContain("Только упавшие (1)");
  });

  it("renders where-used snippets with the evidence warning strip", () => {
    const document: InspectorViewDocument = {
      viewKind: "whereUsed",
      viewId: "where-1",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      whereUsed: {
        hits: [
          {
            objectType: "PROG",
            objectName: "ZORDER_PROG",
            include: "ZORDER_INCL",
            evidenceStatus: "verified",
            sourceReadError: "Исходник недоступен",
            snippets: [{ snippet: "CALL METHOD", lineNumber: 7, snippetStartLine: 6 }],
          },
        ],
      },
    };

    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={document}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("ZORDER_PROG");
    expect(html).toContain("CALL METHOD");
    expect(html).toContain("Исходник недоступен");
    expect(html).toContain("Для агента");
  });

  it("renders SE37 diagnostics as a three-stat grid", () => {
    const document: InspectorViewDocument = {
      viewKind: "fm",
      viewId: "fm-1",
      objectType: "FUNC",
      objectName: "Z_ORDER_SAVE",
      functionName: "Z_ORDER_SAVE",
      diagnostics: {
        active: { inactive: true },
        lock: { locked: false },
        buffer: { exists: true, savedAt: "2026-12-06T10:00:00.000Z", etag: null },
        inactive: { etag: '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"' },
      },
    };

    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={document}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("Версия в SAP");
    expect(html).toContain("Блокировка SM12");
    expect(html).toContain("Буфер SE37");
    expect(html).toContain("Сбросить черновик…");
  });

  it("keeps the delete action disabled when the buffer is locked even with an ETag", () => {
    const etag = `"${"a".repeat(64)}"`;
    const free = { buffer: { exists: true, deleted: false, etag }, lock: { locked: false } };
    const locked = { buffer: { exists: true, deleted: false, etag }, lock: { locked: true } };
    const state = { stale: false, uncertain: false };

    expect(fmActionGating(free, state)).toMatchObject({
      deleteEtag: etag,
      disableDelete: false,
    });
    expect(fmActionGating(locked, state)).toMatchObject({
      deleteEtag: etag,
      disableDelete: true,
    });
    expect(fmActionGating({ buffer: { exists: false, etag } }, state).disableDelete).toBe(true);
  });

  it("blocks both SE37 actions on stale and uncertain outcomes", () => {
    const etag = `"${"b".repeat(64)}"`;
    const diagnostics = {
      active: { inactive: true },
      buffer: { exists: true, deleted: false, etag },
      inactive: { etag },
      lock: { locked: false },
    };

    expect(fmActionGating(diagnostics, { stale: false, uncertain: false })).toMatchObject({
      disableRevert: false,
      disableDelete: false,
    });
    expect(fmActionGating(diagnostics, { stale: true, uncertain: false }).disableDelete).toBe(true);
    expect(fmActionGating(diagnostics, { stale: false, uncertain: true }).disableRevert).toBe(true);
  });

  it("classifies SAP RPC outcomes into uncertain, stale and deterministic failures", () => {
    expect(
      classifyFmActionError(
        new SapRpcError({ message: "timeout", httpStatus: 0, deterministicRejection: false }),
      ),
    ).toBe("uncertain");
    expect(
      classifyFmActionError(
        new SapRpcError({
          message: "unknown",
          httpStatus: 502,
          deterministicRejection: false,
          reviewState: "unknown",
        }),
      ),
    ).toBe("uncertain");
    expect(
      classifyFmActionError(
        new SapRpcError({
          message: "stale",
          httpStatus: 409,
          deterministicRejection: true,
          reviewState: "stale",
        }),
      ),
    ).toBe("stale");
    expect(
      classifyFmActionError(
        new SapRpcError({ message: "invalid", httpStatus: 400, deterministicRejection: true }),
      ),
    ).toBe("none");
    expect(classifyFmActionError(new Error("plain"))).toBe("none");
  });

  it("flattens where-used hits into one entry per snippet and falls back to include/name when objectName is empty", () => {
    const entries = whereUsedEntries({
      hits: [
        {
          objectType: "PROG",
          objectName: "ZORDER_PROG",
          include: "ZORDER_INCL",
          evidenceStatus: "verified",
          snippets: [
            { snippet: "SELECT *", lineNumber: 7, snippetStartLine: 6 },
            { snippet: "SELECT SINGLE", lineNumber: 20, snippetStartLine: 19 },
          ],
        },
        {
          objectType: "INCL",
          objectName: "",
          include: "%_CABAP",
          snippets: [{ snippet: "TYPES ty_x TYPE i.", lineNumber: 211, snippetStartLine: 210 }],
        },
        {
          objectType: "PROG",
          objectName: null,
          name: "RS_FALLBACK_PROG",
          include: "",
          snippets: [{ snippet: "CALL METHOD zcl=>run.", lineNumber: 42, snippetStartLine: 41 }],
        },
      ],
    });
    expect(entries).toHaveLength(4);
    expect(entries[0]?.line).toBe(7);
    expect(entries[1]?.objectName).toBe("ZORDER_PROG");
    expect(entries[2]?.objectName).toBe("%_CABAP");
    expect(entries[3]?.objectName).toBe("RS_FALLBACK_PROG");
    expect(whereUsedEntryLabel({ objectName: "", include: "%_CABAP" })).toBe("%_CABAP");
    expect(whereUsedEntryLabel({ objectName: " ", include: "", name: "ZFALLBACK" })).toBe(
      "ZFALLBACK",
    );

    const html = renderToStaticMarkup(
      <WhereUsedPane
        client={stubClient()}
        document={{
          viewKind: "whereUsed",
          objectType: "CLAS",
          objectName: "ZCL_DEMO",
          whereUsed: {
            hits: [
              {
                objectType: "INCL",
                objectName: "",
                include: "%_CABAP",
                snippets: [{ snippet: "DATA lv_x TYPE i.", lineNumber: 211 }],
              },
            ],
          },
        }}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain("%_CABAP");
    expect(html).toContain(":211");
  });

  it("normalizes core inspector documents (kind/fm) and ABAP Unit object types", () => {
    expect(normalizeUnitObjectType("CLAS")).toBe("CLASS");
    expect(normalizeUnitObjectType("PROG")).toBe("REPORT");
    expect(normalizeUnitObjectType("FUGR")).toBe("FUGR");

    const normalized = normalizeInspectorDocument({
      kind: "fm",
      viewId: "fm-view-1",
      objectType: "FUNC",
      objectName: "Z_ORDER_SAVE",
      fm: {
        active: { inactive: true },
        lock: { locked: false },
        buffer: { exists: true, etag: null },
      },
    });
    expect(normalized.viewKind).toBe("fm");
    expect(normalized.diagnostics?.active?.inactive).toBe(true);
    expect(normalized.diagnostics?.buffer?.exists).toBe(true);
  });
});
