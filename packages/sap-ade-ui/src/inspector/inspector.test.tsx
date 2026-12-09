import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  assertionPair,
  buildSeometarelWhere,
  classMemberFlags,
  defaultOverviewTab,
  filterMembers,
  membersInDeclarationOrder,
  normalizeInspectorDocument,
  normalizeUnitObjectType,
  overviewInterfaces,
  overviewMetadata,
  overviewRelations,
  parseMethodParameters,
  parseSeometarelRows,
  snippetLines,
  sortMembers,
  unitVerdict,
  whereUsedEntries,
  type ClassOverview,
  type InspectorViewDocument,
} from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  extractUnitTestLine,
  extractUnitTestMethod,
  formatFailedUnitTestsChatMessage,
} from "../core/chatBridge";
import { abapUnitRunModes, isFailedUnitTest } from "./AbapUnitPane";
import {
  ClassOverviewPane,
  formatClassChatReference,
  loadSeometarelRelations,
  resolveOverviewKeyAction,
} from "./ClassOverviewPane";
import { classifyFmActionError, fmActionGating } from "./FmDiagnosticsPane";
import {
  SapInspectorPane,
  inspectorBreadcrumbLabel,
  requestInspectorOpenSource,
} from "./SapInspectorPane";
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

  it("renders the class overview hub header metadata, badges, class parts, and chat reference", () => {
    const richOverview: ClassOverview = {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      description: "Сервис обработки заказов",
      packageName: "ZSD_ORDERS",
      author: "DEV_USER",
      final: true,
      abstract: true,
      inactive: true,
      exposure: "PUBLIC",
      superClass: "ZCL_ORDER_BASE",
      interfaces: [{ name: "ZIF_ORDER", description: "Интерфейс заказа" }],
      subClasses: [{ name: "ZCL_ORDER_FAST", description: "Ускоренный заказ", packageName: "ZSD" }],
      methods: [
        {
          name: "CREATE",
          exposure: "PUBLIC",
          description: "Создать заказ",
          declaration: [
            "CLASS-METHODS create",
            "  IMPORTING",
            "    !iv_doc TYPE vbeln",
            "    VALUE(iv_dry) TYPE abap_bool DEFAULT abap_false",
            "  EXPORTING",
            "    ev_number TYPE vbeln",
            "  CHANGING",
            "    ct_items TYPE ztt_order_item",
            "  RETURNING",
            "    VALUE(rv_ok) TYPE abap_bool",
            "  RAISING",
            "    zcx_order_error.",
          ].join("\n"),
        },
        {
          name: "ZIF_ORDER~VALIDATE",
          exposure: "PUBLIC",
          interfaceName: "ZIF_ORDER",
          description: "Проверка заказа",
          declaration: "METHODS zif_order~validate REDEFINITION.",
        },
      ],
      attributes: [
        {
          name: "GC_MAX_ITEMS",
          exposure: "PUBLIC",
          declaration: "CONSTANTS gc_max_items TYPE i VALUE 100.",
          description: "Максимум позиций",
        },
        {
          name: "MV_STATUS",
          exposure: "PROTECTED",
          declaration: "DATA mv_status TYPE char1 READ-ONLY.",
          description: "Текущий статус",
        },
      ],
      types: [
        {
          name: "TY_ITEM",
          exposure: "PUBLIC",
          declaration: "TYPES ty_item TYPE zst_order_item.",
          description: "Строка заказа",
        },
      ],
      events: [
        {
          name: "ORDER_SAVED",
          exposure: "PUBLIC",
          declaration: "CLASS-EVENTS order_saved EXPORTING VALUE(iv_vbeln) TYPE vbeln.",
          description: "Заказ сохранён",
        },
      ],
      aliases: [
        {
          name: "VALIDATE",
          exposure: "PUBLIC",
          declaration: "ALIASES validate FOR zif_order~validate.",
          description: "Псевдоним проверки",
        },
      ],
      parameters: [
        { method: "CREATE", name: "IV_DOC", description: "Номер документа" },
        { method: "CREATE", name: "RV_OK", description: "Успешно создан" },
      ],
    };

    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{
          viewKind: "class",
          viewId: "class-hub-1",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_SERVICE",
          overview: richOverview,
        }}
        nav={stubNav()}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("Сервис обработки заказов");
    expect(html).toContain("ZSD_ORDERS");
    expect(html).toContain("DEV_USER");
    expect(html).toContain("FINAL");
    expect(html).toContain("ABSTRACT");
    expect(html).toContain("INACTIVE");
    expect(html).toContain("Весь код");
    expect(html).toContain("LOCALS_DEF");
    expect(html).toContain("LOCALS_IMP");
    expect(html).toContain("MACROS");
    expect(html).toContain("TESTCLASSES");
    expect(html).toContain("ABAP Unit");
    expect(html).toContain("В чат");

    expect(html).toContain("Методы");
    expect(html).toContain("Атрибуты");
    expect(html).toContain("Типы");
    expect(html).toContain("События");
    expect(html).toContain("Псевдонимы");
    expect(html).toContain("Наследники");
    expect(html).toContain("Все");

    expect(html).toContain("ZCL_ORDER_BASE");
    expect(html).toContain("ZCL_ORDER_FAST");
    expect(html).toContain("ZIF_ORDER");
    expect(html).toContain("Только участники интерфейса ZIF_ORDER");

    expect(html).toContain("STAT");
    expect(html).toContain("REDEF");
    expect(html).toContain("INTF");
    expect(html).toContain("IMPORTING");
    expect(html).toContain("EXPORTING");
    expect(html).toContain("CHANGING");
    expect(html).toContain("RETURNING");
    expect(html).toContain("RAISING");
    expect(html).toContain("Номер документа");
    expect(html).toContain("Успешно создан");
    expect(html).toContain("ZCX_ORDER_ERROR");

    expect(overviewMetadata(richOverview)).toMatchObject({
      description: "Сервис обработки заказов",
      packageName: "ZSD_ORDERS",
      author: "DEV_USER",
      isFinal: true,
      isAbstract: true,
      isInactive: true,
      exposure: "PUBLIC",
    });
    expect(formatClassChatReference("CLAS", "ZCL_ORDER_SERVICE")).toBe(
      "[CLAS ZCL_ORDER_SERVICE](sap://object/CLAS/ZCL_ORDER_SERVICE)",
    );
    expect(formatClassChatReference("CLAS", "ZCL_ORDER_SERVICE", "CREATE")).toBe(
      "[ZCL_ORDER_SERVICE=>CREATE](sap://object/CLAS/ZCL_ORDER_SERVICE)",
    );
    expect(inspectorBreadcrumbLabel({ viewKind: "class", objectName: "ZCL_ORDER_BASE" })).toBe(
      "ZCL_ORDER_BASE",
    );
    expect(inspectorBreadcrumbLabel({ viewKind: "unit", objectName: "ZCL_ORDER_BASE" })).toBe(
      "ZCL_ORDER_BASE · Unit",
    );
  });

  it("renders dense tables for attributes, types, events, and aliases and selects first non-empty tab", () => {
    const tableOverview: ClassOverview = {
      objectType: "CLAS",
      objectName: "ZCL_CONSTANTS",
      attributes: [
        {
          name: "GC_TIMEOUT",
          exposure: "PUBLIC",
          declaration: "CONSTANTS gc_timeout TYPE i VALUE 30.",
          description: "Таймаут в секундах",
        },
        {
          name: "GV_INSTANCES",
          exposure: "PRIVATE",
          declaration: "CLASS-DATA gv_instances TYPE i READ-ONLY.",
          description: "Счётчик экземпляров",
        },
      ],
      types: [
        {
          name: "TY_KEY_TAB",
          exposure: "PUBLIC",
          declaration: "TYPES ty_key_tab TYPE STANDARD TABLE OF string WITH EMPTY KEY.",
          description: "Таблица ключей",
        },
      ],
      events: [
        {
          name: "CHANGED",
          exposure: "PROTECTED",
          declaration: "CLASS-EVENTS changed EXPORTING VALUE(iv_id) TYPE string.",
          description: "Событие изменения",
        },
      ],
      aliases: [
        {
          name: "RUN",
          exposure: "PUBLIC",
          declaration: "ALIASES run FOR zif_runner~execute.",
          description: "Короткий вызов",
        },
      ],
    };

    expect(
      defaultOverviewTab({
        methods: 0,
        attributes: 2,
        types: 1,
        events: 1,
        aliases: 1,
        relations: 0,
      }),
    ).toBe("attributes");
    expect(
      defaultOverviewTab({
        methods: 0,
        attributes: 0,
        types: 1,
        events: 0,
        aliases: 0,
        relations: 0,
      }),
    ).toBe("types");

    const attrHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_CONSTANTS",
          overview: tableOverview,
        }}
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(attrHtml).toContain('data-slot="class-member-table"');
    expect(attrHtml).toContain("GC_TIMEOUT");
    expect(attrHtml).toContain("GV_INSTANCES");
    expect(attrHtml).toContain("CONST");
    expect(attrHtml).toContain("STATIC");
    expect(attrHtml).toContain("READ-ONLY");
    expect(attrHtml).toContain("Тип / Декларация");
    expect(attrHtml).toContain("Копировать имя GC_TIMEOUT");
    expect(attrHtml).toContain("Копировать декларацию GV_INSTANCES");

    const typesHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_CONSTANTS",
          overview: tableOverview,
        }}
        initialTab="types"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(typesHtml).toContain("TY_KEY_TAB");
    expect(typesHtml).toContain("STANDARD TABLE OF string WITH EMPTY KEY");
    expect(typesHtml).toContain("Таблица ключей");

    const aliasesHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_CONSTANTS",
          overview: tableOverview,
        }}
        initialTab="aliases"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(aliasesHtml).toContain("Цель / Target");
    expect(aliasesHtml).toContain("zif_runner~execute");
  });

  it("filters and sorts members by query, parameters, exposure, modifier, and interface", () => {
    const overview: ClassOverview = {
      methods: [
        {
          name: "ZETA",
          exposure: "PRIVATE",
          description: "Внутренний расчёт",
          declaration: "METHODS zeta IMPORTING iv_rate TYPE decfloat16.",
        },
        {
          name: "ALPHA",
          exposure: "PUBLIC",
          description: "Инициализация",
          declaration: "CLASS-METHODS alpha.",
        },
        {
          name: "ZIF_ORDER~SAVE",
          exposure: "PUBLIC",
          interfaceName: "ZIF_ORDER",
          declaration: "METHODS zif_order~save REDEFINITION.",
        },
        {
          name: "BETA",
          exposure: "PROTECTED",
          declaration: "METHODS beta.",
        },
      ],
      parameters: [{ method: "BETA", name: "IV_SPECIAL_TOKEN", description: "Секретный ключ" }],
    };

    const ordered = membersInDeclarationOrder(overview);
    expect(ordered.map((m) => m.name)).toEqual(["ZETA", "ALPHA", "ZIF_ORDER~SAVE", "BETA"]);

    expect(filterMembers(ordered, { query: "секретный", overview }).map((m) => m.name)).toEqual([
      "BETA",
    ]);
    expect(filterMembers(ordered, { exposure: "PUBLIC" }).map((m) => m.name)).toEqual([
      "ALPHA",
      "ZIF_ORDER~SAVE",
    ]);
    expect(filterMembers(ordered, { modifier: "static" }).map((m) => m.name)).toEqual(["ALPHA"]);
    expect(filterMembers(ordered, { modifier: "redefined" }).map((m) => m.name)).toEqual([
      "ZIF_ORDER~SAVE",
    ]);
    expect(filterMembers(ordered, { modifier: "interface" }).map((m) => m.name)).toEqual([
      "ZIF_ORDER~SAVE",
    ]);
    expect(filterMembers(ordered, { modifier: "own" }).map((m) => m.name)).toEqual([
      "ZETA",
      "ALPHA",
      "BETA",
    ]);
    expect(filterMembers(ordered, { interfaceFilter: "ZIF_ORDER" }).map((m) => m.name)).toEqual([
      "ZIF_ORDER~SAVE",
    ]);

    expect(sortMembers(ordered, "default").map((m) => m.name)).toEqual([
      "ZETA",
      "ALPHA",
      "ZIF_ORDER~SAVE",
      "BETA",
    ]);
    expect(sortMembers(ordered, "name-asc").map((m) => m.name)).toEqual([
      "ALPHA",
      "BETA",
      "ZETA",
      "ZIF_ORDER~SAVE",
    ]);
    expect(sortMembers(ordered, "name-desc").map((m) => m.name)).toEqual([
      "ZIF_ORDER~SAVE",
      "ZETA",
      "BETA",
      "ALPHA",
    ]);
    expect(sortMembers(ordered, "exposure").map((m) => m.name)).toEqual([
      "ALPHA",
      "ZIF_ORDER~SAVE",
      "BETA",
      "ZETA",
    ]);

    const params = parseMethodParameters(overview, {
      name: "BETA",
      declaration:
        "METHODS beta IMPORTING !iv_a TYPE i OPTIONAL RETURNING VALUE(rv_b) TYPE string RAISING RESUMABLE(zcx_warn).",
    });
    expect(params).toEqual([
      {
        name: "IV_A",
        direction: "IMPORTING",
        typeSpec: "TYPE i",
        optional: true,
        passByValue: false,
        description: "",
      },
      {
        name: "RV_B",
        direction: "RETURNING",
        typeSpec: "TYPE string",
        optional: false,
        passByValue: true,
        description: "",
      },
      {
        name: "ZCX_WARN",
        direction: "RAISING",
        typeSpec: "",
        optional: false,
        passByValue: false,
        description: "",
      },
      {
        name: "IV_SPECIAL_TOKEN",
        direction: null,
        typeSpec: "",
        optional: false,
        passByValue: false,
        description: "Секретный ключ",
      },
    ]);
    expect(classMemberFlags(ordered[2])).toMatchObject({
      isInterface: true,
      isRedefined: true,
      isOwn: false,
      interfaceName: "ZIF_ORDER",
    });
  });

  it("renders implementing classes for INTF and queries SEOMETAREL as a non-blocking fallback", async () => {
    const intfOverview: ClassOverview = {
      objectType: "INTF",
      objectName: "ZIF_ORDER",
      description: "Контракт заказа",
      implementingClasses: [
        { name: "ZCL_ORDER_IMPL", description: "Основная реализация", packageName: "ZSD" },
      ],
      methods: [{ name: "EXECUTE", exposure: "PUBLIC", declaration: "METHODS execute." }],
    };

    const intfHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "INTF",
          objectName: "ZIF_ORDER",
          overview: intfOverview,
        }}
        initialTab="relations"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(intfHtml).toContain("Реализации");
    expect(intfHtml).toContain("ZCL_ORDER_IMPL");
    expect(intfHtml).toContain("Основная реализация");
    expect(intfHtml).not.toContain("LOCALS_DEF");
    expect(intfHtml).not.toContain("ABAP Unit");

    expect(overviewRelations(intfOverview, "INTF")).toEqual({
      provided: true,
      items: [{ name: "ZCL_ORDER_IMPL", description: "Основная реализация", packageName: "ZSD" }],
    });
    expect(overviewRelations({ methods: [] }, "CLAS")).toEqual({
      provided: false,
      items: [],
    });

    expect(buildSeometarelWhere("CLAS", "zcl_order")).toBe(
      "REFCLSNAME = 'ZCL_ORDER' AND RELTYPE = '2' AND VERSION = '1'",
    );
    expect(buildSeometarelWhere("INTF", "zif_order")).toBe(
      "REFCLSNAME = 'ZIF_ORDER' AND RELTYPE = '1' AND VERSION = '1'",
    );
    expect(
      parseSeometarelRows(
        [{ CLSNAME: "ZCL_B" }, { CLSNAME: "ZCL_A" }, { CLSNAME: "ZCL_A" }, { CLSNAME: "ZCL_BASE" }],
        "ZCL_BASE",
      ),
    ).toEqual([{ name: "ZCL_A" }, { name: "ZCL_B" }]);

    const calls: { readonly method: string; readonly params: unknown }[] = [];
    const mockClient: SapApiClient = {
      environmentId: "test",
      getHealth: stubClient().getHealth,
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        return {
          data: {
            fields: ["CLSNAME"],
            rows: [{ CLSNAME: "ZCL_SUB_2" }, { CLSNAME: "ZCL_SUB_1" }],
          },
        };
      }) as SapApiClient["request"],
    };

    const controller = new AbortController();
    const fallbackSubs = await loadSeometarelRelations(
      mockClient,
      "ws-1",
      "CLAS",
      "ZCL_BASE",
      controller.signal,
    );
    expect(fallbackSubs).toEqual([{ name: "ZCL_SUB_1" }, { name: "ZCL_SUB_2" }]);
    expect(calls).toEqual([
      {
        method: "sap.table.data",
        params: {
          workspaceId: "ws-1",
          name: "SEOMETAREL",
          fields: ["CLSNAME"],
          where: "REFCLSNAME = 'ZCL_BASE' AND RELTYPE = '2' AND VERSION = '1'",
          maxRows: 200,
        },
      },
    ]);
  });

  it("forwards class pool part to openSource and gracefully degrades when unsupported", async () => {
    const calls: { readonly method: string; readonly params: Record<string, unknown> }[] = [];
    const mockClient: SapApiClient = {
      environmentId: "test",
      getHealth: stubClient().getHealth,
      subscribeEvents: () => () => {},
      request: (async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (params.part) {
          throw new Error("Unsupported field: part");
        }
        return { path: "src/zcl_order.clas.abap", local: true };
      }) as SapApiClient["request"],
    };

    const result = await requestInspectorOpenSource(mockClient, {
      workspaceId: "ws-1",
      viewId: "view-1",
      object: { type: "CLAS", name: "ZCL_ORDER" },
      part: "TESTCLASSES",
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ path: "src/zcl_order.clas.abap", local: true });
    expect(calls).toEqual([
      {
        method: "sap.view.openSource",
        params: {
          viewId: "view-1",
          object: { type: "CLAS", name: "ZCL_ORDER" },
          part: "TESTCLASSES",
        },
      },
      {
        method: "sap.view.openSource",
        params: {
          viewId: "view-1",
          object: { type: "CLAS", name: "ZCL_ORDER" },
        },
      },
    ]);
  });

  it("resolves keyboard navigation actions for search focus, list movement, and Enter", () => {
    expect(
      resolveOverviewKeyAction({
        key: "/",
        targetTag: "DIV",
        itemCount: 3,
        currentIndex: 0,
      }),
    ).toEqual({ type: "focus-search" });

    expect(
      resolveOverviewKeyAction({
        key: "/",
        targetTag: "INPUT",
        itemCount: 3,
        currentIndex: 0,
      }),
    ).toBeNull();

    expect(
      resolveOverviewKeyAction({
        key: "ArrowDown",
        targetTag: "INPUT",
        itemCount: 3,
        currentIndex: 0,
      }),
    ).toEqual({ type: "select-index", index: 1 });

    expect(
      resolveOverviewKeyAction({
        key: "ArrowUp",
        targetTag: "DIV",
        itemCount: 3,
        currentIndex: 0,
      }),
    ).toEqual({ type: "select-index", index: 0 });

    expect(
      resolveOverviewKeyAction({
        key: "Enter",
        targetTag: "DIV",
        itemCount: 3,
        currentIndex: 1,
      }),
    ).toEqual({ type: "open-selected" });

    expect(
      resolveOverviewKeyAction({
        key: "Enter",
        targetTag: "BUTTON",
        itemCount: 3,
        currentIndex: 1,
      }),
    ).toBeNull();

    expect(
      resolveOverviewKeyAction({
        key: "Escape",
        targetTag: "INPUT",
        isSearchTarget: true,
        query: "save",
        itemCount: 1,
        currentIndex: 0,
      }),
    ).toEqual({ type: "clear-search" });
  });
});
