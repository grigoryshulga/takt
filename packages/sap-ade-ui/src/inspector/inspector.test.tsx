import type { FileContents } from "@pierre/diffs";
import { File, type FileOptions } from "@pierre/diffs/react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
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
import {
  AbapUnitPane,
  abapUnitRunModes,
  isFailedUnitTest,
  normalizeAbapUnitResult,
  pluralizeUnitTests,
} from "./AbapUnitPane";
import { UnitPrePublishSummary, UnitSummaryCard } from "./UnitSummaryCard";
import {
  ClassOverviewPane,
  formatClassChatReference,
  loadSeometarelRelations,
  resolveOverviewKeyAction,
} from "./ClassOverviewPane";
import { classifyFmActionError, fmActionGating } from "./FmDiagnosticsPane";
import { MethodSourcePreview } from "./MethodSourcePreview";
import {
  METHOD_SOURCE_DEBOUNCE_MS,
  createMethodSourceController,
  type MethodSourceState,
} from "./methodSourceLoader";
import {
  SapInspectorPane,
  inspectorBreadcrumbLabel,
  requestInspectorOpenSource,
} from "./SapInspectorPane";
import { WhereUsedPane, whereUsedEntryLabel } from "./WhereUsedPane";
import { useSapStore } from "../core/sapStore";
import {
  clearSapViewHydrationCache,
  consumeHydrationViewOpenPending,
  describeDumpView,
  describeDumpsListView,
  hydrateSapViewDescriptor,
  markHydrationViewOpenPending,
  parseSapViewKey,
  parseSapViewSurfaceId,
  restoreSapViewFromDescriptor,
} from "../core/sapViews";
import { applySapViewOpenedEvent } from "../shell/SapRightPanel";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import {
  SapDumpPane,
  buildDumpAgentContext,
  buildFallbackDumpMarkdown,
  openDumpStackFrame,
  pluralizeStackFrames,
  resolveDumpFrameSourceTarget,
  resolveDumpFrameTarget,
  resolveEffectiveDumpStack,
} from "./SapDumpPane";
import { SapDumpsListPane, buildSapDumpRowKey, normalizeDumpUserFilter } from "./SapDumpsListPane";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const capturedCodeFiles: Array<{
  readonly file: FileContents;
  readonly options: FileOptions<undefined, undefined> | undefined;
}> = [];

const CapturingFile: typeof File = (props) => {
  capturedCodeFiles.push({
    file: props.file,
    options: props.options as FileOptions<undefined, undefined> | undefined,
  });
  return File(props);
};

afterEach(() => {
  vi.useRealTimers();
  capturedCodeFiles.length = 0;
  clearSapViewHydrationCache();
});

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
  it("renders the class overview with compact header, tabs, superclass and interfaces", () => {
    const html = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={classDocument}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain('data-slot="object-header-compact"');
    expect(html).toContain('data-slot="object-tabs-row"');
    expect(html).toContain('data-slot="object-overflow-menu-trigger"');
    expect(html).toContain('data-slot="sap-env-chip"');
    expect(html).toContain("ZCL_ORDER");
    expect(html).toContain("ZCL_ORDER_BASE");
    expect(html).toContain("ZIF_ORDER");
    expect(html).toContain("SAVE");
    expect(html).toContain("Открыть код");
    expect(html).toContain("h-10 min-h-10");
    expect(html).toContain("px-3");
    expect(html).not.toContain('data-tab-id="descriptions"');
    expect(html).not.toContain("Код метода");
    expect(html).not.toContain("Outline");
    expect(html).not.toContain("sap-inspector-env-status");
    expect(html).not.toContain(">Структура<");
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
    expect(html).toContain("Expected:");
    expect(html).toContain("Actual:");
    expect(html).toContain("1 failed");
    expect(html).toContain("Упавшие (1)");
    expect(html).toContain("Отправить упавшие в чат");
    expect(html).toContain("ZCL_ORDER");
    expect(html).toContain("Все тесты (A)");
    expect(html).toContain("Перезапустить");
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
    expect(html).toContain("ZCL_ORDER · L42");
    expect(html).toContain("LCL_ORDER_TEST");
    expect(html).toContain("Упавшие (1)");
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
    expect(html).toContain("FINAL");
    expect(html).toContain("ABSTRACT");
    expect(html).toContain("INACTIVE");
    expect(html).toContain('data-slot="object-header-compact"');
    expect(html).toContain('data-slot="object-overflow-menu-trigger"');
    expect(html).toContain('data-slot="method-signature-param-description"');
    expect(html).not.toContain('data-tab-id="descriptions"');
    expect(html).not.toContain("Весь код");
    expect(html).not.toContain("LOCALS_DEF");
    expect(html).not.toContain("Код метода");
    expect(html).not.toContain("Outline");

    expect(html).toContain("Методы");
    expect(html).toContain("Атрибуты");
    expect(html).toContain("Типы");
    expect(html).toContain("События");
    expect(html).toContain("Псевдонимы");
    expect(html).toContain("Наследники");
    expect(html).toContain("Все");

    expect(html).toContain("ZCL_ORDER_BASE");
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

  it("renders method source preview inside ClassOverviewPane with pure code surface and ready, empty, truncated, and error states", () => {
    const classHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={classDocument}
        initialTab="methods"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(classHtml).toContain('data-slot="class-method-combobox"');
    expect(classHtml).toContain('data-slot="class-methods-sidebar"');
    expect(classHtml).toContain('data-slot="class-collapse-methods"');
    expect(classHtml).toContain('data-slot="class-signature-sidebar"');
    expect(classHtml).toContain('data-slot="class-collapse-signature"');
    expect(classHtml).toContain('data-slot="method-action-bar"');
    expect(classHtml).toContain('data-slot="method-source-preview"');
    expect(classHtml).toContain("Загружаем код метода SAVE");
    expect(classHtml).not.toContain("Код метода");
    expect(classHtml).not.toContain("Исходный код метода");
    expect(classHtml).not.toContain("Outline");
    expect(classHtml).not.toContain('data-tab-id="descriptions"');
    expect(classHtml).toContain(
      'class="flex shrink-0 items-center gap-1" data-slot="class-member-badges"',
    );

    const allTabHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={classDocument}
        initialTab="all"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(allTabHtml).toContain('data-slot="method-source-preview"');

    const attrOnlyHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_ATTR_ONLY",
          overview: {
            objectType: "CLAS",
            objectName: "ZCL_ATTR_ONLY",
            attributes: [{ name: "MV_FLAG", exposure: "PRIVATE", type: "abap_bool" }],
          },
        }}
        initialTab="all"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(attrOnlyHtml).not.toContain('data-slot="method-source-preview"');

    const intfHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "INTF",
          objectName: "ZIF_ORDER",
          overview: {
            objectType: "INTF",
            objectName: "ZIF_ORDER",
            methods: [{ name: "EXECUTE", exposure: "PUBLIC", declaration: "METHODS execute." }],
          },
        }}
        initialTab="methods"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(intfHtml).toContain("У метода интерфейса нет тела реализации.");
    expect(intfHtml).toContain("@container");
    expect(intfHtml).toContain("@[640px]:flex-row");
    expect(intfHtml).toContain("@[640px]:hidden");
    expect(intfHtml).toContain("@[1120px]:flex");

    const code = "METHOD save.\n  rv_ok = abap_true.\nENDMETHOD.";
    const readyHtml = renderToStaticMarkup(
      <MethodSourcePreview
        FileComponent={CapturingFile}
        methodName="SAVE"
        objectName="ZCL_ORDER"
        onRetry={() => {}}
        state={{ status: "ready", methodName: "SAVE", code, truncated: true }}
      />,
    );
    expect(readyHtml).toContain('data-slot="method-source-preview"');
    expect(readyHtml).toContain('data-slot="method-source-code"');
    expect(readyHtml).not.toContain("max-h-[420px]");
    expect(readyHtml).not.toContain("Исходный код метода");
    expect(readyHtml).not.toContain("Outline");
    expect(readyHtml).toMatch(
      /class="[^"]*min-h-0[^"]*flex-1[^"]*" data-slot="method-source-code"/,
    );
    expect(readyHtml).toContain("Показана часть кода.");
    expect(capturedCodeFiles).toHaveLength(1);
    expect(capturedCodeFiles[0]?.file).toMatchObject({
      contents: code,
      lang: "abap",
    });
    expect(capturedCodeFiles[0]?.options).toMatchObject({
      disableFileHeader: true,
      preferredHighlighter: "highlights",
    });

    const abstractHtml = renderToStaticMarkup(
      <MethodSourcePreview
        methodName="RUN_ABSTRACT"
        objectName="ZCL_BASE"
        onRetry={() => {}}
        state={{ status: "empty", methodName: "RUN_ABSTRACT", reason: "abstract" }}
      />,
    );
    expect(abstractHtml).toContain("Реализация отсутствует (абстрактный метод).");

    const errorHtml = renderToStaticMarkup(
      <MethodSourcePreview
        methodName="SAVE"
        objectName="ZCL_ORDER"
        onRetry={() => {}}
        state={{ status: "error", methodName: "SAVE", message: "ADT 500 error" }}
      />,
    );
    expect(errorHtml).toContain("Не удалось загрузить код метода");
    expect(errorHtml).toContain("ADT 500 error");
    expect(errorHtml).toContain("Повторить");
  });

  it("auto-loads method source via sap.repository.source with debounce, cache, refresh reset, race protection, and error retry", async () => {
    vi.useFakeTimers();

    interface PendingCall {
      readonly methodName: string;
      readonly signal: AbortSignal | undefined;
      readonly resolve: (value: { readonly code: string; readonly truncated: boolean }) => void;
      readonly reject: (reason: unknown) => void;
    }

    const requests: Array<{
      readonly rpcMethod: string;
      readonly params: unknown;
      readonly signal: AbortSignal | undefined;
    }> = [];
    const pendingCalls: PendingCall[] = [];

    const mockClient: SapApiClient = {
      environmentId: "test",
      getHealth: stubClient().getHealth,
      subscribeEvents: () => () => {},
      request: ((rpcMethod: string, params: unknown, opts?: { signal?: AbortSignal }) => {
        requests.push({ rpcMethod, params, signal: opts?.signal });
        return new Promise<{ readonly code: string; readonly truncated: boolean }>(
          (resolve, reject) => {
            pendingCalls.push({
              methodName: String((params as { method?: string }).method ?? ""),
              signal: opts?.signal,
              resolve,
              reject,
            });
          },
        );
      }) as SapApiClient["request"],
    };

    const flushMicrotasks = async () => {
      for (let i = 0; i < 4; i += 1) {
        await Promise.resolve();
      }
    };

    const states: MethodSourceState[] = [];
    const controller = createMethodSourceController({
      client: mockClient,
      workspaceId: "ws-1",
      objectName: "ZCL_ORDER",
      onStateChange: (state) => states.push(state),
    });

    // Rapid switching via ↑/↓ debounces intermediate methods without firing SAP calls.
    controller.select({ methodName: "M1" });
    vi.advanceTimersByTime(50);
    controller.select({ methodName: "M2" });
    vi.advanceTimersByTime(50);
    controller.select({ methodName: "M3" });
    expect(requests).toHaveLength(0);

    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      rpcMethod: "sap.repository.source",
      params: {
        workspaceId: "ws-1",
        object: { type: "CLAS", name: "ZCL_ORDER" },
        method: "M3",
      },
    });

    pendingCalls[0]?.resolve({ code: "METHOD m3.\nENDMETHOD.", truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "M3",
      code: "METHOD m3.\nENDMETHOD.",
      truncated: false,
    });
    expect(controller.hasCached("M3")).toBe(true);

    // Switch to M1 (starts in-flight request), then switch to M2 before M1 finishes -> M1 is aborted and late response ignored.
    controller.select({ methodName: "M1" });
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    expect(requests).toHaveLength(2);
    const m1Call = pendingCalls[1]!;
    expect(m1Call.methodName).toBe("M1");
    expect(m1Call.signal?.aborted).toBe(false);

    controller.select({ methodName: "M2" });
    expect(m1Call.signal?.aborted).toBe(true);
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    expect(requests).toHaveLength(3);
    const m2Call = pendingCalls[2]!;
    expect(m2Call.methodName).toBe("M2");

    m2Call.resolve({ code: "METHOD m2.\nENDMETHOD.", truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "M2",
      code: "METHOD m2.\nENDMETHOD.",
      truncated: false,
    });

    // Stale late resolution from M1 must never overwrite M2.
    m1Call.resolve({ code: "STALE M1 CODE", truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "M2",
      code: "METHOD m2.\nENDMETHOD.",
      truncated: false,
    });

    // Revisiting cached M3 opens instantaneously without any network request.
    const requestCountBeforeCacheHit = requests.length;
    controller.select({ methodName: "M3" });
    expect(requests).toHaveLength(requestCountBeforeCacheHit);
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "M3",
      code: "METHOD m3.\nENDMETHOD.",
      truncated: false,
    });

    // Clearing cache (as on Refresh) forces a fresh fetch for M3.
    controller.clearCache();
    expect(controller.hasCached("M3")).toBe(false);
    controller.select({ methodName: "M3" });
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    expect(requests).toHaveLength(requestCountBeforeCacheHit + 1);
    pendingCalls[3]?.resolve({ code: 'METHOD m3.\n  " refreshed\nENDMETHOD.', truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "M3",
      code: 'METHOD m3.\n  " refreshed\nENDMETHOD.',
      truncated: false,
    });

    // Error state is not cached and retry() immediately re-fetches without debounce.
    controller.select({ methodName: "BROKEN" });
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    pendingCalls[4]?.reject(new Error("SAP connection lost"));
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "error",
      methodName: "BROKEN",
      message: "SAP connection lost",
    });
    expect(controller.hasCached("BROKEN")).toBe(false);

    controller.retry({ methodName: "BROKEN" });
    expect(requests).toHaveLength(6);
    pendingCalls[5]?.resolve({ code: "METHOD broken.\nENDMETHOD.", truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "ready",
      methodName: "BROKEN",
      code: "METHOD broken.\nENDMETHOD.",
      truncated: false,
    });

    // Empty implementation (e.g. abstract method) and interface method states.
    controller.select({ methodName: "ABS_METHOD", isAbstract: true });
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    pendingCalls[6]?.resolve({ code: "   \n ", truncated: false });
    await flushMicrotasks();
    expect(states.at(-1)).toEqual({
      status: "empty",
      methodName: "ABS_METHOD",
      reason: "abstract",
    });

    const countBeforeIntf = requests.length;
    controller.select({ methodName: "INTF_METHOD", isInterface: true });
    vi.advanceTimersByTime(METHOD_SOURCE_DEBOUNCE_MS);
    expect(requests).toHaveLength(countBeforeIntf);
    expect(states.at(-1)).toEqual({
      status: "empty",
      methodName: "INTF_METHOD",
      reason: "interface",
    });

    controller.dispose();
  });

  it("renders SapViewSurfacePane across class, whereUsed, table, and history without duplicating tab titles", () => {
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
    useSapStore.getState().openInspector("ws-pane", classDocument);
    useSapStore.getState().openInspector("ws-pane", {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      whereUsed: { hits: [{ objectType: "PROG", objectName: "ZREP_ORDER" }] },
    });
    useSapStore.getState().openTable("ws-pane", {
      viewKind: "table",
      tableName: "BUT000",
      kind: "table",
      description: "Деловой партнёр: общие данные",
      maxRows: 100,
      data: { fields: ["PARTNER"], rows: [{ PARTNER: "0000100001" }] },
    });
    useSapStore.getState().setHistoryTarget("ws-pane", { type: "CLAS", name: "ZCL_ORDER" });

    const classHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="class:CLAS:ZCL_ORDER"
        workspaceId="ws-pane"
      />,
    );
    expect(classHtml).toContain('data-slot="sap-view-surface"');
    expect(classHtml).toContain('data-sap-view-key="class:CLAS:ZCL_ORDER"');
    expect(classHtml.startsWith('<div class="flex h-full')).toBe(true);
    expect(classHtml.slice(0, 200)).not.toContain("hidden=");
    expect(classHtml).toContain("ZCL_ORDER_BASE");
    expect(classHtml).toContain('data-slot="object-header-compact"');
    expect(classHtml).toContain('data-slot="object-overflow-menu-trigger"');
    expect(classHtml).not.toContain("<h2");

    const whereUsedHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="whereUsed:CLAS:ZCL_ORDER"
        workspaceId="ws-pane"
      />,
    );
    expect(whereUsedHtml).toContain("ZREP_ORDER");
    expect(whereUsedHtml).toContain('data-slot="object-overflow-menu-trigger"');

    const tableHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="table:BUT000"
        workspaceId="ws-pane"
      />,
    );
    expect(tableHtml).toContain("Деловой партнёр: общие данные");
    expect(tableHtml).toContain("0000100001");

    const historyHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="history:CLAS:ZCL_ORDER"
        workspaceId="ws-pane"
      />,
    );
    expect(historyHtml).toContain("Выберите две версии в ленте слева для сравнения.");
    expect(historyHtml).not.toContain('aria-label="Назад"');

    // Persisted valid viewKey before reload hydration finishes renders a skeleton without crashing
    const hydratingHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="class:CLAS:ZCL_COLD_RELOAD"
        workspaceId="ws-pane"
      />,
    );
    expect(hydratingHtml).toContain('data-slot="sap-skeleton"');

    // Malformed viewKey renders null cleanly
    const brokenHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="invalid-broken-key"
        workspaceId="ws-pane"
      />,
    );
    expect(brokenHtml).toBe("");
  });

  it("Issue #31: describes, parses, deduplicates, and restores ST22 dumpsList and dump sap-view descriptors and renders unit ST22 button", async () => {
    const defaultList = describeDumpsListView();
    expect(defaultList).toEqual({
      kind: "dumpsList",
      viewKey: "dumps",
      title: "Дампы ST22",
    });
    expect(parseSapViewKey("dumps")).toEqual(defaultList);
    expect(parseSapViewSurfaceId("sap-view:dumps")).toEqual(defaultList);

    const filteredList = describeDumpsListView({
      date: "2026-12-10",
      program: "zcl_order",
      profileId: "dev-100",
    });
    expect(filteredList).toEqual({
      kind: "dumpsList",
      viewKey: "dumps:20261210:ZCL_ORDER@dev-100",
      title: "Дампы ST22: ZCL_ORDER",
      date: "20261210",
      program: "ZCL_ORDER",
      profileId: "dev-100",
    });
    expect(parseSapViewKey(filteredList.viewKey)).toEqual(filteredList);

    const dumpDesc = describeDumpView({
      date: "2026-12-10",
      time: "14:30:25",
      user: "gshulga",
      runtimeError: "CX_SY_ZERODIVIDE",
    });
    expect(dumpDesc).toEqual({
      kind: "dump",
      viewKey: "dump:20261210:143025:GSHULGA",
      title: "ST22: CX_SY_ZERODIVIDE",
      date: "20261210",
      time: "143025",
      user: "GSHULGA",
      runtimeError: "CX_SY_ZERODIVIDE",
    });
    expect(parseSapViewKey("dump:20261210:143025:GSHULGA")).toEqual({
      kind: "dump",
      viewKey: "dump:20261210:143025:GSHULGA",
      title: "ST22 14:30:25",
      date: "20261210",
      time: "143025",
      user: "GSHULGA",
    });
    expect(parseSapViewKey("dump:bad:time:user")).toBeNull();
    expect(parseSapViewKey("dumps:bad-date:ALL")).toBeNull();

    const restoredList = await restoreSapViewFromDescriptor(stubClient(), "ws-st22", filteredList);
    expect(restoredList).toEqual({
      kind: "dumpsList",
      date: "20261210",
      program: "ZCL_ORDER",
      profileId: "dev-100",
    });
    const restoredDump = await restoreSapViewFromDescriptor(stubClient(), "ws-st22", dumpDesc!);
    expect(restoredDump).toEqual({
      kind: "dump",
      date: "20261210",
      time: "143025",
      user: "GSHULGA",
      runtimeError: "CX_SY_ZERODIVIDE",
    });

    // Store deduplication & SapViewSurfacePane rendering
    useSapStore.getState().disposeWorkspace("ws-st22");
    const openedList = useSapStore.getState().openDumpsList("ws-st22");
    const openedListAgain = useSapStore.getState().openDumpsList("ws-st22");
    expect(openedList?.viewKey).toBe("dumps");
    expect(openedListAgain?.revision).toBe(1);

    const openedDump = useSapStore.getState().openDump("ws-st22", {
      date: "20261210",
      time: "143025",
      user: "GSHULGA",
      runtimeError: "CX_SY_ZERODIVIDE",
    });
    expect(openedDump?.viewKey).toBe("dump:20261210:143025:GSHULGA");

    const listSurfaceHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="dumps"
        workspaceId="ws-st22"
      />,
    );
    expect(listSurfaceHtml).toContain('data-slot="sap-dumps-list-pane"');
    expect(listSurfaceHtml).toContain("Дампы ST22");

    const dumpSurfaceHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="dump:20261210:143025:GSHULGA"
        workspaceId="ws-st22"
      />,
    );
    expect(dumpSurfaceHtml).toContain('data-slot="sap-dump-pane"');
    expect(dumpSurfaceHtml).toContain("CX_SY_ZERODIVIDE");

    // Stack frame resolution & fallback agent Markdown
    expect(
      resolveDumpFrameTarget({
        objectType: "CLAS",
        objectName: "ZCL_ORDER",
        include: "ZCL_ORDER=====================CM001",
        program: "ZCL_ORDER=====================CP",
      }),
    ).toEqual({ type: "CLAS", name: "ZCL_ORDER" });
    expect(
      resolveDumpFrameTarget({
        objectType: null,
        objectName: null,
        include: "LZORDERU01",
        program: "SAPLZORDER",
      }),
    ).toEqual({ type: "INCL", name: "LZORDERU01" });
    expect(
      resolveDumpFrameTarget({
        objectType: null,
        objectName: null,
        include: "ZCL_ORDER=====================CM003",
        program: "ZCL_ORDER=====================CP",
      }),
    ).toEqual({ type: "CLAS", name: "ZCL_ORDER" });
    expect(
      resolveDumpFrameTarget({
        objectType: "PROG",
        objectName: "/NS/ZCL_FOO===================CM001",
        include: "",
        program: "/NS/ZCL_FOO===================CP",
      }),
    ).toEqual({ type: "CLAS", name: "/NS/ZCL_FOO" });

    const fallbackMd = buildFallbackDumpMarkdown({
      id: "d-1",
      available: true,
      system: "DEV",
      client: "100",
      date: "20261210",
      time: "143025",
      user: "GSHULGA",
      runtimeError: "CX_SY_ZERODIVIDE",
      exception: "CX_SY_ZERODIVIDE",
      program: "ZCL_ORDER=====================CP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      whatHappened: "Деление на ноль",
      errorAnalysis: "Делитель равен 0",
      sourceExtract: [{ line: 42, text: "lv_res = lv_sum / lv_qty.", highlight: true }],
      stack: [
        {
          index: 1,
          eventType: "METHOD",
          eventName: "CALC",
          program: "ZCL_ORDER=====================CP",
          include: "ZCL_ORDER=====================CM001",
          objectType: "CLAS",
          objectName: "ZCL_ORDER",
          method: "CALC",
          line: 42,
          isCustom: true,
        },
        {
          index: 2,
          eventType: "FORM",
          eventName: "PROCESS_ITEM",
          program: "ZREP_ORDER",
          include: "ZREP_ORDER_F01",
          objectType: "PROG",
          objectName: "ZREP_ORDER",
          method: null,
          line: 88,
          isCustom: true,
        },
      ],
      variables: [],
      spillPath: ".sap-ade/context/dump-20261210-143025.md",
      agentMarkdown: "",
    });
    expect(fallbackMd).toContain("CX_SY_ZERODIVIDE");
    expect(fallbackMd).toContain("CLAS ZCL_ORDER=>CALC:42");
    expect(fallbackMd).toContain("FORM `PROG ZREP_ORDER (PROCESS_ITEM):88`");
    expect(fallbackMd).toContain(".sap-ade/context/dump-20261210-143025.md");

    // AbapUnitPane displays contextual Проверить ST22 button on failures
    const unitFailHtml = renderToStaticMarkup(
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
            tests: [{ name: "LCL_TEST=>FAILS", status: "FAILED", message: "Dump occurred" }],
          },
        }}
        nav={{ ...stubNav(), openDumpsList: () => {} }}
        workspaceId="ws-st22"
      />,
    );
    expect(unitFailHtml).toContain('data-slot="sap-unit-check-st22"');
    expect(unitFailHtml).toContain("Проверить ST22");

    useSapStore.getState().disposeWorkspace("ws-st22");
  });

  it("Issue #34: restoreSapViewFromDescriptor sets timeouts, preserves whereUsed snippets, rethrows timeouts without fallback, and deduplicates in-flight hydration", async () => {
    const calls: Array<{
      readonly method: string;
      readonly timeoutMs: number | undefined;
    }> = [];

    // 1. Deterministic rejection on sap.view.openInspector falls back to sap.whereUsed and preserves full WhereUsedHit snippets + legacy snippet
    const fallbackClient: SapApiClient = {
      environmentId: "env-34-fallback",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, _params: unknown, options?: { timeoutMs?: number }) => {
        calls.push({ method, timeoutMs: options?.timeoutMs });
        if (method === "sap.view.openInspector") {
          throw new SapRpcError({
            message: "method not found",
            code: "unknown_method",
            httpStatus: 404,
            deterministicRejection: true,
          });
        }
        if (method === "sap.whereUsed") {
          return {
            hits: [
              {
                objectType: "PROG",
                objectName: "ZREP_EXCEL_EXPORT",
                include: "ZREP_EXCEL_EXPORT",
                evidenceStatus: "verified",
                sourceReadError: null,
                sourceLineCount: 120,
                snippets: [
                  {
                    snippet: "DATA(lo_excel) = NEW zcl_excel( ).",
                    snippetStartLine: 40,
                    lineNumber: 41,
                  },
                ],
              },
              {
                objectType: "CLAS",
                objectName: "ZCL_LEGACY_CALLER",
                lineNumber: 15,
                snippet: "DATA lo_old TYPE REF TO zcl_excel.",
                snippetStartLine: 14,
              },
            ],
          };
        }
        throw new Error(`Unexpected RPC ${method}`);
      }) as SapApiClient["request"],
    };

    const whereUsedDesc = parseSapViewKey("whereUsed:CLAS:ZCL_EXCEL")!;
    const restored = await restoreSapViewFromDescriptor(fallbackClient, "ws-34", whereUsedDesc);
    expect(calls).toEqual([
      { method: "sap.view.openInspector", timeoutMs: 90_000 },
      { method: "sap.whereUsed", timeoutMs: 90_000 },
    ]);
    expect(restored.kind).toBe("inspector");
    if (restored.kind === "inspector") {
      expect(restored.document.whereUsed?.hits).toEqual([
        {
          objectType: "PROG",
          objectName: "ZREP_EXCEL_EXPORT",
          name: null,
          include: "ZREP_EXCEL_EXPORT",
          evidenceStatus: "verified",
          sourceReadError: null,
          sourceLineCount: 120,
          snippets: [
            {
              snippet: "DATA(lo_excel) = NEW zcl_excel( ).",
              snippetStartLine: 40,
              lineNumber: 41,
            },
          ],
        },
        {
          objectType: "CLAS",
          objectName: "ZCL_LEGACY_CALLER",
          name: null,
          include: null,
          evidenceStatus: null,
          sourceReadError: null,
          sourceLineCount: null,
          snippets: [
            {
              snippet: "DATA lo_old TYPE REF TO zcl_excel.",
              snippetStartLine: 14,
              lineNumber: 15,
            },
          ],
        },
      ]);
    }

    // 2. Timeout SapRpcError on sap.view.openInspector rethrows immediately without a second fallback RPC
    const timeoutCalls: string[] = [];
    const timeoutClient: SapApiClient = {
      environmentId: "env-34-timeout",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        timeoutCalls.push(method);
        throw new SapRpcError({
          message: "SAP request timed out after 90000ms",
          code: "timeout",
          httpStatus: 504,
          deterministicRejection: false,
        });
      }) as SapApiClient["request"],
    };

    await expect(
      restoreSapViewFromDescriptor(timeoutClient, "ws-34", whereUsedDesc),
    ).rejects.toThrow("SAP request timed out");
    expect(timeoutCalls).toEqual(["sap.view.openInspector"]);

    const classDesc = parseSapViewKey("class:CLAS:ZCL_EXCEL")!;
    timeoutCalls.length = 0;
    await expect(restoreSapViewFromDescriptor(timeoutClient, "ws-34", classDesc)).rejects.toThrow(
      "SAP request timed out",
    );
    expect(timeoutCalls).toEqual(["sap.view.openInspector"]);

    // 3. hydrateSapViewDescriptor deduplicates concurrent requests and supports force retry
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    let dedupCount = 0;
    const dedupClient: SapApiClient = {
      environmentId: "env-34-dedup",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (() => {
        dedupCount += 1;
        return new Promise<unknown>((resolve) => {
          if (dedupCount === 1) {
            resolveFirst = resolve;
          } else {
            resolveSecond = resolve;
          }
        });
      }) as SapApiClient["request"],
    };

    const p1 = hydrateSapViewDescriptor(dedupClient, "ws-34", whereUsedDesc);
    const p2 = hydrateSapViewDescriptor(dedupClient, "ws-34", whereUsedDesc);
    expect(p1).toBe(p2);
    expect(dedupCount).toBe(1);

    const pForce = hydrateSapViewDescriptor(dedupClient, "ws-34", whereUsedDesc, { force: true });
    expect(pForce).not.toBe(p1);
    expect(dedupCount).toBe(2);

    resolveFirst({
      viewId: "v-1",
      document: {
        viewKind: "whereUsed",
        objectType: "CLAS",
        objectName: "ZCL_EXCEL",
        whereUsed: { hits: [] },
      },
    });
    resolveSecond({
      viewId: "v-2",
      document: {
        viewKind: "whereUsed",
        objectType: "CLAS",
        objectName: "ZCL_EXCEL",
        whereUsed: { hits: [] },
      },
    });
    await Promise.all([p1, pForce]);

    // 4. Hydrating SapViewSurfacePane renders visible subheader, spinner status text, and skeleton
    const hydratingWhereUsedHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="whereUsed:CLAS:ZCL_EXCEL"
        workspaceId="ws-34-ssr"
      />,
    );
    expect(hydratingWhereUsedHtml).toContain("data-surface-subheader");
    expect(hydratingWhereUsedHtml).toContain("CLAS");
    expect(hydratingWhereUsedHtml).toContain("Ищем использования ZCL_EXCEL в SAP…");
    expect(hydratingWhereUsedHtml).toContain('data-slot="sap-skeleton"');
  });

  it("Issue #35: background sap.view.opened hydration updates open views silently without stealing focus or resurrecting closed tabs", async () => {
    clearSapViewHydrationCache();
    const wsId = "ws-35-hydration-silent";
    const store = useSapStore.getState();
    const whereUsedDesc = parseSapViewKey("whereUsed:CLAS:ZCL_ORDER_SERVICE")!;
    const tableDesc = parseSapViewKey("table:ZTAB_ORDERS")!;

    // 1. Open shell whereUsed tab, then switch focus to another tab (dumpsList) before hydration finishes.
    store.openSapView(wsId, {
      kind: "inspector",
      document: {
        viewKind: "whereUsed",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
      },
    });
    const dumpsView = store.openDumpsList(wsId);
    expect(dumpsView).not.toBeNull();
    expect(useSapStore.getState().byWorkspaceId[wsId]?.lastOpenedViewKey).toBe(dumpsView?.viewKey);

    // Track focus-taking view-open notifications sent to the right-panel host.
    const focusEvents: string[] = [];
    const unsubscribe = store.subscribeViewOpen((event) => {
      if (event.workspaceId === wsId) {
        focusEvents.push(event.view.viewKey);
      }
    });

    try {
      // Simulate restoreSapViewFromDescriptor marking pending open and WS push arriving before HTTP resolves.
      let resolveOpen!: (value: unknown) => void;
      const client: SapApiClient = {
        environmentId: "env-35",
        getHealth: () => Promise.reject(new Error("unused")),
        subscribeEvents: () => () => {},
        request: (() =>
          new Promise<unknown>((resolve) => {
            resolveOpen = resolve;
          })) as SapApiClient["request"],
      };

      const restoring = restoreSapViewFromDescriptor(client, wsId, whereUsedDesc);
      const hydratedDoc = {
        viewKind: "whereUsed",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        whereUsed: {
          hits: [{ objectType: "PROG", objectName: "ZREP_ORDER_LIST", snippets: [] }],
        },
      };

      // WS sap.view.opened arrives while user is viewing dumpsList -> must update silently without stealing focus.
      applySapViewOpenedEvent(useSapStore.getState(), wsId, {
        viewKind: "inspector",
        viewId: "v-wu-1",
        document: hydratedDoc,
      });

      expect(focusEvents).toEqual([]);
      const updatedView =
        useSapStore.getState().byWorkspaceId[wsId]?.openViews[whereUsedDesc.viewKey];
      expect(updatedView?.kind).toBe("inspector");
      if (updatedView?.kind === "inspector") {
        expect(updatedView.document.whereUsed?.hits).toHaveLength(1);
      }

      // Duplicate WS subscriber (e.g. web shell + SapRightPanel) also suppresses the same broadcast.
      expect(consumeHydrationViewOpenPending(wsId, whereUsedDesc.viewKey)).toBe(true);
      applySapViewOpenedEvent(useSapStore.getState(), wsId, {
        viewKind: "inspector",
        viewId: "v-wu-1",
        document: hydratedDoc,
      });
      expect(focusEvents).toEqual([]);

      resolveOpen({ viewId: "v-wu-1", document: hydratedDoc });
      await restoring;

      // 2. If user closes a hydrating tab before sap.view.opened arrives, it must NOT be resurrected.
      markHydrationViewOpenPending(wsId, tableDesc.viewKey);
      expect(
        useSapStore.getState().byWorkspaceId[wsId]?.openViews[tableDesc.viewKey],
      ).toBeUndefined();
      applySapViewOpenedEvent(useSapStore.getState(), wsId, {
        viewKind: "table",
        viewId: "v-tbl-1",
        document: { tableName: "ZTAB_ORDERS", rows: [] },
      });
      expect(
        useSapStore.getState().byWorkspaceId[wsId]?.openViews[tableDesc.viewKey],
      ).toBeUndefined();
      expect(focusEvents).toEqual([]);

      // 3. Explicit (non-hydrating) sap.view.opened still opens and focuses normally.
      const otherTableDesc = parseSapViewKey("table:ZSTR_ORDER_ITEM")!;
      applySapViewOpenedEvent(useSapStore.getState(), wsId, {
        viewKind: "table",
        viewId: "v-tbl-2",
        document: { tableName: "ZSTR_ORDER_ITEM", rows: [] },
      });
      expect(
        useSapStore.getState().byWorkspaceId[wsId]?.openViews[otherTableDesc.viewKey],
      ).toBeDefined();
      expect(focusEvents).toEqual([otherTableDesc.viewKey]);
    } finally {
      unsubscribe();
      clearSapViewHydrationCache();
    }
  });

  it("Issue #41: defaults ST22 dumps filter to all users and normalizes wildcard '*' to empty", () => {
    expect(normalizeDumpUserFilter("")).toBe("");
    expect(normalizeDumpUserFilter("   ")).toBe("");
    expect(normalizeDumpUserFilter("*")).toBe("");
    expect(normalizeDumpUserFilter(" * ")).toBe("");
    expect(normalizeDumpUserFilter(" gshulga ")).toBe("GSHULGA");

    const html = renderToStaticMarkup(
      <SapDumpsListPane client={stubClient()} nav={stubNav()} workspaceId="test" />,
    );
    expect(html).toContain('placeholder="Все пользователи"');
    expect(html).not.toContain('placeholder="Пользователь');
  });

  it("renders same-second ST22 dumps with unique React keys and zero console.error", () => {
    const duplicateDump = {
      id: "20261225:120000:ABAP_DEV",
      date: "20261225",
      time: "120000",
      user: "ABAP_DEV",
      runtimeError: "ASSERTION_FAILED",
      exception: "CX_SY_NO_HANDLER",
      program: "ZCL_ORDER_SERVICE=============CP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      title: "Assertion failed",
      summary: "Duplicate same-second dump",
    };

    expect(buildSapDumpRowKey(duplicateDump, 0)).not.toBe(buildSapDumpRowKey(duplicateDump, 1));

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const html = renderToStaticMarkup(
        <SapDumpsListPane
          client={stubClient()}
          initialResult={{
            available: true,
            system: "S4D",
            client: "100",
            defaultUser: "ABAP_DEV",
            date: "20261225",
            items: [duplicateDump, { ...duplicateDump }],
          }}
          nav={stubNav()}
          workspaceId="ws-st22-dup-keys"
        />,
      );
      expect(html.match(/data-slot="sap-dump-row"/g)).toHaveLength(2);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("Issue #44: renders PUB/PRO/PRI visibility filter pills, colored Where-Used chips, and ST22 crash/stack/SNAP highlights", () => {
    const classHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={stubClient()}
        document={{
          viewId: "cls-44",
          viewKind: "class",
          kind: "class",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PRICING",
          overview: {
            name: "ZCL_ORDER_PRICING",
            methods: [
              { name: "CALCULATE", exposure: "PUBLIC", declaration: "METHODS calculate." },
              { name: "CHECK_LIMIT", exposure: "PROTECTED", declaration: "METHODS check_limit." },
              { name: "LOG_STEP", exposure: "PRIVATE", declaration: "METHODS log_step." },
            ],
          },
        }}
        initialTab="methods"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(classHtml).toContain('data-slot="class-visibility-filters"');
    expect(classHtml).toContain("PUB");
    expect(classHtml).toContain("PRO");
    expect(classHtml).toContain("PRI");

    const whereUsedHtml = renderToStaticMarkup(
      <WhereUsedPane
        client={stubClient()}
        document={{
          viewId: "wu-44",
          viewKind: "whereUsed",
          kind: "whereUsed",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PRICING",
          whereUsed: {
            hits: [
              {
                objectType: "PROG",
                objectName: "ZREP_ORDER_RUN",
                snippets: [
                  {
                    snippet:
                      "DATA lo_price TYPE REF TO zcl_order_pricing.\nlo_price->calculate( iv_vbeln = lv_vbeln ).",
                    lineNumber: 42,
                    snippetStartLine: 41,
                  },
                ],
              },
            ],
          },
        }}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(whereUsedHtml).toContain("--sap-obj-prog");
    expect(whereUsedHtml).toContain("bg-accent");
    expect(whereUsedHtml).toContain(":42");

    const dumpHtml = renderToStaticMarkup(
      <SapDumpPane
        client={stubClient()}
        date="20260417"
        initialDetail={{
          id: "dump-44",
          available: true,
          system: "DEV",
          client: "100",
          date: "20260417",
          time: "143022",
          user: "GSHULGA",
          runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
          exception: "CX_SY_REF_IS_INITIAL",
          program: "ZCL_ORDER_PRICING=============CP",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PRICING",
          whatHappened: "Access via NULL object reference.",
          errorAnalysis: "Variable LO_DISCOUNT is initial.",
          sourceExtract: [
            { line: 141, text: "  DATA lv_net TYPE netwr.", highlight: false },
            { line: 142, text: "  lv_net = lo_discount->apply( lv_base ).", highlight: true },
          ],
          stack: [
            {
              index: 1,
              eventType: "METHOD",
              eventName: "CALCULATE",
              program: "ZCL_ORDER_PRICING=============CP",
              include: "ZCL_ORDER_PRICING=============CM001",
              line: 142,
              objectType: "CLAS",
              objectName: "ZCL_ORDER_PRICING",
              method: "CALCULATE",
              isCustom: true,
            },
          ],
          variables: [
            { name: "LO_DISCOUNT", value: "<INITIAL>", truncated: false },
            { name: "LV_BASE", value: "1200.00", truncated: false },
          ],
          spillPath: null,
          agentMarkdown: "",
        }}
        nav={stubNav()}
        profile={{ system: "DEV", client: "100" }}
        time="143022"
        user="GSHULGA"
        workspaceId="ws-1"
      />,
    );
    expect(dumpHtml).toContain('data-active-line="true"');
    expect(dumpHtml).toContain("bg-error-surface");
    expect(dumpHtml).toContain("→");
    expect(dumpHtml).toContain('data-custom="true"');
    expect(dumpHtml).toContain("&lt;INITIAL&gt;");
    expect(dumpHtml).toContain("text-error-foreground");
    expect(dumpHtml).toContain("h-10 min-h-10");
    expect(dumpHtml).not.toContain("/100");

    const dumpsListHtml = renderToStaticMarkup(
      <SapDumpsListPane
        client={stubClient()}
        initialUser="DEVUSER"
        nav={stubNav()}
        profile={{ system: "DEV", client: "100" }}
        workspaceId="ws-1"
      />,
    );
    expect(dumpsListHtml).toContain("h-10 min-h-10");
    expect(dumpsListHtml).not.toContain("bg-input/40");
    expect(dumpsListHtml).not.toContain("/100");
  });

  it("takt #47: renders SapEnvSwitcher in ST22 (with PROD manual chat strip & В чат) and Inspector without mandants or QAS", () => {
    const wsId = "ws-inspector-landscape";
    const profileWithLandscape = {
      id: "prof-erp",
      label: "ERP",
      system: "DEV",
      client: "110",
      environments: {
        DEV: {
          env: "DEV" as const,
          system: "DEV",
          client: "110",
          baseUrl: "https://sap-dev.local",
          enabled: true,
          accessMode: "read-write" as const,
          writable: true,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
        },
        TEST: {
          env: "TEST" as const,
          system: "TEST",
          client: "220",
          baseUrl: "https://sap-test.local",
          enabled: true,
          accessMode: "read-only" as const,
          writable: false,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
        },
        PRD: {
          env: "PRD" as const,
          system: "PRD",
          client: "330",
          baseUrl: "https://sap-prd.local",
          enabled: true,
          accessMode: "restricted" as const,
          writable: false,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: true, se16Read: false, readSource: false },
        },
      },
    };
    useSapStore.getState().setActiveWorkspace(wsId);
    useSapStore.setState((state) => ({
      byWorkspaceId: {
        ...state.byWorkspaceId,
        [wsId]: {
          ...state.byWorkspaceId[wsId]!,
          workspace: {
            workspaceId: wsId,
            profile: profileWithLandscape,
            transports: [],
          },
        },
      },
    }));
    try {
      const dumpsHtml = renderToStaticMarkup(
        <SapDumpsListPane
          client={stubClient()}
          initialResult={{
            available: true,
            system: "PRD",
            client: "330",
            defaultUser: "",
            date: "20261213",
            items: [
              {
                id: "dump-prd-1",
                date: "20261213",
                time: "143022",
                user: "PRDREAD",
                runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
                exception: "CX_SY_REF_IS_INITIAL",
                program: "ZCL_ORDER_SERVICE",
                objectType: "CLAS",
                objectName: "ZCL_ORDER_SERVICE",
                title: "OBJECTS_OBJREF_NOT_ASSIGNED",
                summary: "Dereferencing of the NULL reference",
              },
            ],
          }}
          initialTargetEnv="PRD"
          nav={stubNav()}
          profile={profileWithLandscape}
          workspaceId={wsId}
        />,
      );
      const dumpsText = dumpsHtml.replace(/<[^>]+>/g, " ");
      expect(dumpsHtml).toContain('data-slot="sap-env-switcher"');
      expect(dumpsHtml).toContain('data-slot="sap-dumps-env-status"');
      expect(dumpsText).toContain("PRD");
      expect(dumpsText).toContain("Ограниченный доступ");
      expect(dumpsText).toContain("отправка в чат вручную");
      expect(dumpsText).not.toContain("·");
      expect(dumpsText).toContain("В чат");
      expect(dumpsText).not.toContain("110");
      expect(dumpsText).not.toContain("220");
      expect(dumpsText).not.toContain("330");
      expect(dumpsHtml).not.toContain("QAS");

      const inspectorHtml = renderToStaticMarkup(
        <SapInspectorPane
          client={stubClient()}
          document={classDocument}
          nav={stubNav()}
          workspaceId={wsId}
        />,
      );
      expect(inspectorHtml).toContain('data-slot="sap-env-chip"');
      expect(inspectorHtml).not.toContain('data-slot="sap-inspector-env-status"');
      expect(inspectorHtml).not.toContain("QAS");
    } finally {
      useSapStore.getState().disposeWorkspace(wsId);
    }
  });

  it("renders SapPhasedProgressBar in AbapUnitPane while pending without layout-shifting skeleton", () => {
    const pendingHtml = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{
          viewKind: "unit",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          runMode: "A",
        }}
        nav={stubNav()}
        workspaceId="ws-unit-overlay"
      />,
    );

    expect(pendingHtml).toContain('data-slot="sap-unit-progress"');
    expect(pendingHtml).toContain('data-slot="sap-phased-progress"');
    expect(pendingHtml).toContain("Выполняются тесты ABAP Unit");
    expect(pendingHtml).toContain("CLAS ZCL_ORDER_PROCESSOR · режим A");
    expect(pendingHtml).not.toContain('data-slot="sap-skeleton"');
  });

  it("takt #53: normalizes structured & legacy ABAP Unit results and renders 5.7 UI with UnitSummaryCard and ClassOverviewPane counter", () => {
    const structuredResult = {
      type: "CLAS",
      name: "ZCL_ORDER_PROCESSOR",
      passed: false,
      testsFound: true,
      failureCount: 1,
      env: "DEV" as const,
      system: "DEV",
      client: "100",
      runMode: "A",
      summary: { total: 6, passed: 5, failed: 1, skipped: 0, durationMs: 142 },
      testClasses: [
        {
          name: "LTC_ORDER_PROCESSOR",
          methods: [
            { name: "test_standard_discount", status: "passed" as const, durationMs: 18 },
            { name: "test_zero_quantity_guard", status: "passed" as const, durationMs: 12 },
            { name: "test_bulk_tier", status: "passed" as const, durationMs: 21 },
            { name: "test_currency_rounding", status: "passed" as const, durationMs: 24 },
            { name: "test_empty_cart", status: "passed" as const, durationMs: 23 },
            {
              name: "test_vip_cap_overflow",
              status: "failed" as const,
              durationMs: 44,
              message: "cl_abap_unit_assert=>assert_equals · VIP discount cap exceeded",
              expected: "100.00",
              actual: "125.00",
              objectType: "CLAS",
              objectName: "ZCL_ORDER_PROCESSOR",
              line: 214,
            },
          ],
        },
      ],
    };

    const normalized = normalizeAbapUnitResult(structuredResult);
    expect(normalized.summary).toEqual({
      total: 6,
      passed: 5,
      failed: 1,
      skipped: 0,
      durationMs: 142,
    });
    expect(normalized.testClasses).toHaveLength(1);
    expect(normalized.failedMethods).toHaveLength(1);
    expect(normalized.failedMethods[0]?.line).toBe(214);
    expect(pluralizeUnitTests(1)).toBe("1 тест");
    expect(pluralizeUnitTests(2)).toBe("2 теста");
    expect(pluralizeUnitTests(6)).toBe("6 тестов");
    expect(pluralizeUnitTests(11)).toBe("11 тестов");

    const unitHtml = renderToStaticMarkup(
      <AbapUnitPane
        client={stubClient()}
        document={{
          viewKind: "unit",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          unit: structuredResult,
        }}
        onCheckSt22={() => {}}
        onOpenSource={() => {}}
        onSendToChat={() => {}}
        reloadToken={0}
        workspaceId="ws-53"
      />,
    );
    expect(unitHtml).toContain("5 passed");
    expect(unitHtml).toContain("1 failed");
    expect(unitHtml).toContain("142 ms");
    expect(unitHtml).toContain("LTC_ORDER_PROCESSOR");
    expect(unitHtml).toContain("6 тестов");
    expect(unitHtml).toContain("test_standard_discount");
    expect(unitHtml).toContain("test_vip_cap_overflow");
    expect(unitHtml).toContain("cl_abap_unit_assert=&gt;assert_equals · VIP discount cap exceeded");
    expect(unitHtml).toContain("Expected:");
    expect(unitHtml).toContain("100.00");
    expect(unitHtml).toContain("Actual:");
    expect(unitHtml).toContain("125.00");
    expect(unitHtml).toContain("ZCL_ORDER_PROCESSOR · L214");
    expect(unitHtml).toContain("Перезапустить");
    expect(unitHtml).toContain("Проверить ST22");
    expect(unitHtml).toContain("Отправить упавшие в чат");
    expect(unitHtml).not.toMatch(/border-l-[234]/);

    const overviewWithUnitHtml = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{
          ...classDocument,
          objectName: "ZCL_ORDER_PROCESSOR",
          unit: structuredResult,
        }}
        nav={stubNav()}
        workspaceId="ws-53"
      />,
    );
    expect(overviewWithUnitHtml).toContain('data-slot="object-overflow-menu-trigger"');
    expect(overviewWithUnitHtml).not.toContain("Unit-тесты");

    const compactCardHtml = renderToStaticMarkup(
      <UnitPrePublishSummary
        env="DEV"
        objectName="ZCL_ORDER_PROCESSOR"
        onOpenReport={() => {}}
        result={structuredResult}
      />,
    );
    expect(compactCardHtml).toContain("Pre-publish");
    expect(compactCardHtml).toContain("ABAP Unit");
    expect(compactCardHtml).toContain("5/6 passed");
    expect(compactCardHtml).toContain("1 failed");
    expect(compactCardHtml).toContain("Открыть отчёт");
    expect(compactCardHtml).not.toContain("/100");
    expect(compactCardHtml).not.toMatch(/border-l-[234]/);

    const fullCardHtml = renderToStaticMarkup(
      <UnitSummaryCard
        env="DEV"
        objectName="ZCL_ORDER_PROCESSOR"
        onFixFailed={() => {}}
        onOpenMethod={() => {}}
        onOpenReport={() => {}}
        result={structuredResult}
      />,
    );
    expect(fullCardHtml).toContain("test_vip_cap_overflow");
    expect(fullCardHtml).toContain("ZCL_ORDER_PROCESSOR · L214");
    expect(fullCardHtml).toContain("Исправить (1)");
    expect(fullCardHtml).toContain("Открыть отчёт");
  });

  it("takt #53: renders 5.8 ST22 clickable call stack, clean header/footer, and structured agent handoff", () => {
    expect(pluralizeStackFrames(1)).toBe("1 фрейм");
    expect(pluralizeStackFrames(4)).toBe("4 фрейма");
    expect(pluralizeStackFrames(11)).toBe("11 фреймов");

    const dumpDetail = {
      id: "dump-53",
      available: true,
      system: "DEV",
      client: "100",
      date: "20261214",
      time: "143218",
      user: "A.PETROV",
      runtimeError: "COMPUTE_BCD_OVERFLOW",
      exception: "CX_SY_ARITHMETIC_OVERFLOW",
      program: "ZCL_ORDER_PROCESSOR===========CP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      whatHappened: "Overflow during arithmetical operation.",
      errorAnalysis: "Target field overflowed.",
      sourceExtract: [{ line: 187, text: "  rv_total = iv_qty * iv_price.", highlight: true }],
      stack: [
        {
          index: 1,
          eventType: "METHOD",
          eventName: "CALCULATE_TOTAL",
          program: "ZCL_ORDER_PROCESSOR===========CP",
          include: "ZCL_ORDER_PROCESSOR===========CM002",
          line: 187,
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          method: "CALCULATE_TOTAL",
          isCustom: true,
        },
        {
          index: 2,
          eventType: "METHOD",
          eventName: "IF_PROCESSOR~EXECUTE",
          program: "ZCL_ORDER_PROCESSOR===========CP",
          include: "ZCL_ORDER_PROCESSOR===========CM001",
          line: 142,
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          method: "IF_PROCESSOR~EXECUTE",
          isCustom: true,
        },
        {
          index: 3,
          eventType: "FUNCTION",
          eventName: "ZFM_ORDER_BATCH_RUN",
          program: "SAPLZORDER_BATCH",
          include: "LZORDER_BATCHU01",
          line: 64,
          objectType: "FUGR",
          objectName: "ZFM_ORDER_BATCH_RUN",
          method: null,
          isCustom: true,
        },
        {
          index: 4,
          eventType: "START-OF-SELECTION",
          eventName: "START-OF-SELECTION",
          program: "ZREP_DAILY_ORDERS",
          include: "ZREP_DAILY_ORDERS",
          line: 29,
          objectType: "PROG",
          objectName: "ZREP_DAILY_ORDERS",
          method: null,
          isCustom: true,
        },
      ],
      variables: [],
      spillPath: ".sap-ade/context/dump-20261214-143218.md",
      agentMarkdown: "",
    };

    const dumpHtml = renderToStaticMarkup(
      <SapDumpPane
        client={stubClient()}
        date="20261214"
        initialDetail={dumpDetail}
        nav={stubNav()}
        profile={{ system: "DEV", client: "100" }}
        time="143218"
        user="A.PETROV"
        workspaceId="ws-53"
      />,
    );

    expect(dumpHtml).toContain("ST22");
    expect(dumpHtml).toContain("COMPUTE_BCD_OVERFLOW");
    expect(dumpHtml).toContain("A.PETROV · 14:32:18");
    expect(dumpHtml).toContain(
      "CX_SY_ARITHMETIC_OVERFLOW · ZCL_ORDER_PROCESSOR=&gt;CALCULATE_TOTAL (L187)",
    );
    expect(dumpHtml).toContain("Стек вызовов");
    expect(dumpHtml).toContain("4 фрейма");
    expect(dumpHtml).toContain("#1");
    expect(dumpHtml).toContain("L187");
    expect(dumpHtml).toContain("L142");
    expect(dumpHtml).toContain("L64");
    expect(dumpHtml).toContain("L29");
    expect(dumpHtml).toContain("FUGR");
    expect(dumpHtml).toContain("ZFM_ORDER_BATCH_RUN");
    expect(dumpHtml).toContain("ZREP_DAILY_ORDERS");
    expect(dumpHtml).toContain('data-selected="true"');
    expect(dumpHtml).toContain("Клик по фрейму открывает строку дампа");
    expect(dumpHtml).toContain("Открыть L187");
    expect(dumpHtml).toContain("Разобрать с агентом");
    expect(dumpHtml).not.toContain("Вставить в поле ввода");
    expect(dumpHtml).not.toContain("/100");
    expect(dumpHtml).not.toContain("QAS");
    expect(dumpHtml).not.toMatch(/border-l-[234]/);

    const agentMd = buildDumpAgentContext(dumpDetail, {
      selectedFrame: dumpDetail.stack[0],
      environment: "DEV",
    });
    expect(agentMd).toContain("COMPUTE_BCD_OVERFLOW");
    expect(agentMd).toContain("CX_SY_ARITHMETIC_OVERFLOW");
    expect(agentMd).toContain("Контур: DEV");
    expect(agentMd).not.toContain("/100");
    expect(agentMd).toContain("A.PETROV");
    expect(agentMd).toContain("#1");
    expect(agentMd).toContain("sap://object/CLAS/ZCL_ORDER_PROCESSOR");
    expect(agentMd).toContain("(L187)");
    expect(agentMd).toContain(".sap-ade/context/dump-20261214-143218.md");
  });

  it("opens CLAS, FUGR include, and PROG stack frames on click with exact line navigation", async () => {
    const stackFrames = [
      {
        index: 1,
        eventType: "METHOD",
        eventName: "CONSTRUCTOR",
        program: "ZCL_DEMO_SERVICE==============CP",
        include: "ZCL_DEMO_SERVICE==============CM001",
        line: 3,
        objectType: "CLAS",
        objectName: "ZCL_DEMO_SERVICE",
        method: "CONSTRUCTOR",
        isCustom: true,
      },
      {
        index: 2,
        eventType: "FUNCTION",
        eventName: "DEMO_STD_FM",
        program: "SAPLDEMO_STD_FG",
        include: "LDEMO_STD_FGU01",
        line: 48,
        objectType: "FUGR",
        objectName: "DEMO_STD_FG",
        method: null,
        isCustom: false,
      },
      {
        index: 3,
        eventType: "EVENT",
        eventName: "START-OF-SELECTION",
        program: "ZREP_DEMO_RUNNER",
        include: "ZREP_DEMO_RUNNER",
        line: 19,
        objectType: "PROG",
        objectName: "ZREP_DEMO_RUNNER",
        method: null,
        isCustom: true,
      },
    ];

    expect(resolveDumpFrameSourceTarget(stackFrames[0]!)).toEqual({
      type: "CLAS",
      name: "ZCL_DEMO_SERVICE",
    });
    expect(resolveDumpFrameSourceTarget(stackFrames[1]!)).toEqual({
      type: "INCL",
      name: "LDEMO_STD_FGU01",
    });
    expect(resolveDumpFrameSourceTarget(stackFrames[2]!)).toEqual({
      type: "PROG",
      name: "ZREP_DEMO_RUNNER",
    });

    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const openLocalFile = vi.fn();
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      request: vi.fn(async (method: string, params?: unknown) => {
        const record = (params ?? {}) as Record<string, unknown>;
        rpcCalls.push({ method, params: record });
        const object = (record.object ?? {}) as { type?: string; name?: string };
        const type = String(object.type ?? record.type ?? "");
        const name = String(object.name ?? record.name ?? "");
        if (method === "sap.openLocal" && type === "CLAS") {
          throw new Error("not checked out locally");
        }
        return {
          path: `.sap-ade/read-only/${type}-${name}.abap`,
          line: record.line,
        };
      }) as unknown as SapApiClient["request"],
      subscribeEvents: () => () => {},
    };
    const nav: SapLaneNavigation = {
      ...stubNav(),
      openLocalFile,
    };

    // 1. Custom CLAS frame falls back to sap.repository.openSource with method + line 3.
    await openDumpStackFrame({
      client,
      nav,
      workspaceId: "ws-demo",
      frame: stackFrames[0]!,
    });
    expect(rpcCalls[0]).toEqual({
      method: "sap.openLocal",
      params: {
        workspaceId: "ws-demo",
        object: {
          type: "CLAS",
          name: "ZCL_DEMO_SERVICE",
        },
      },
    });
    expect(rpcCalls[1]).toEqual({
      method: "sap.repository.openSource",
      params: {
        workspaceId: "ws-demo",
        method: "CONSTRUCTOR",
        object: {
          type: "CLAS",
          name: "ZCL_DEMO_SERVICE",
        },
      },
    });
    expect(openLocalFile).toHaveBeenNthCalledWith(
      1,
      ".sap-ade/read-only/CLAS-ZCL_DEMO_SERVICE.abap",
      3,
    );

    // 2. Standard FUGR frame opens its include as INCL at line 48.
    await openDumpStackFrame({
      client,
      nav,
      workspaceId: "ws-demo",
      frame: stackFrames[1]!,
    });
    expect(rpcCalls[2]).toEqual({
      method: "sap.openLocal",
      params: {
        workspaceId: "ws-demo",
        object: {
          type: "INCL",
          name: "LDEMO_STD_FGU01",
        },
      },
    });
    expect(openLocalFile).toHaveBeenNthCalledWith(
      2,
      ".sap-ade/read-only/INCL-LDEMO_STD_FGU01.abap",
      48,
    );

    // 3. PROG frame opens as PROG at line 19.
    await openDumpStackFrame({
      client,
      nav,
      workspaceId: "ws-demo",
      frame: stackFrames[2]!,
    });
    expect(rpcCalls[3]).toEqual({
      method: "sap.openLocal",
      params: {
        workspaceId: "ws-demo",
        object: {
          type: "PROG",
          name: "ZREP_DEMO_RUNNER",
        },
      },
    });
    expect(openLocalFile).toHaveBeenNthCalledWith(
      3,
      ".sap-ade/read-only/PROG-ZREP_DEMO_RUNNER.abap",
      19,
    );
  });

  it("synthesizes 1 clickable fallback frame when ST22 stack is empty and program/sourceExtract highlight exist", async () => {
    const emptyStackDetail = {
      available: true,
      system: "DEV",
      client: "100",
      id: "20261214150000:DEMOUSER",
      date: "20261214",
      time: "150000",
      user: "DEMOUSER",
      runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
      exception: "CX_SY_REF_IS_INITIAL",
      shortText: "Access using a 'ZERO' object reference is not possible.",
      whatHappened: "Object reference was initial.",
      errorAnalysis: "Check reference before method call.",
      program: "ZCL_DEMO_SERVICE==============CP",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_SERVICE",
      transaction: "SE38",
      sourceExtract: [
        { line: 41, text: "    DATA lo_item TYPE REF TO zcl_demo_item.", highlight: false },
        { line: 42, text: "    lo_item->process( ).", highlight: true },
        { line: 43, text: "  ENDMETHOD.", highlight: false },
      ],
      stack: [],
      variables: [],
      spillPath: ".sap-ade/context/dump-empty-stack.md",
      agentMarkdown: "",
    };

    const effectiveStack = resolveEffectiveDumpStack(emptyStackDetail);
    expect(effectiveStack).toHaveLength(1);
    expect(effectiveStack[0]).toMatchObject({
      index: 1,
      objectType: "CLAS",
      objectName: "ZCL_DEMO_SERVICE",
      line: 42,
      isCustom: true,
    });

    const html = renderToStaticMarkup(
      <SapDumpPane
        client={stubClient()}
        date="20261214"
        initialDetail={emptyStackDetail}
        nav={stubNav()}
        profile={{ system: "DEV", client: "100" }}
        time="150000"
        user="DEMOUSER"
        workspaceId="ws-demo"
      />,
    );
    expect(html).toContain("Стек вызовов");
    expect(html).toContain("1 фрейм");
    expect(html).toContain("#1");
    expect(html).toContain("ZCL_DEMO_SERVICE");
    expect(html).toContain("L42");
    expect(html).toContain("Открыть L42");
    expect(html).not.toContain("Стек вызовов недоступен");

    const fallbackMd = buildFallbackDumpMarkdown(emptyStackDetail);
    expect(fallbackMd).toContain("ZCL_DEMO_SERVICE");
    expect(fallbackMd).toContain("L42");

    const openLocalFile = vi.fn();
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      request: vi.fn(async () => ({
        path: "src/zcl_demo_service.clas.abap",
        line: 42,
      })) as unknown as SapApiClient["request"],
      subscribeEvents: () => () => {},
    };
    await openDumpStackFrame({
      client,
      nav: { ...stubNav(), openLocalFile },
      workspaceId: "ws-demo",
      frame: effectiveStack[0]!,
    });
    expect(openLocalFile).toHaveBeenCalledWith("src/zcl_demo_service.clas.abap", 42);
  });

  it("MR-10A: renders proportional skeletons, pending labels, compact alerts, and flat cards across ST22, Inspector, and UnitSummaryCard", () => {
    const dumpsLoadingHtml = renderToStaticMarkup(
      <SapDumpsListPane client={stubClient()} nav={stubNav()} workspaceId="ws-dumps-loading" />,
    );
    expect(dumpsLoadingHtml).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(dumpsLoadingHtml).toContain('aria-busy="true"');
    expect(dumpsLoadingHtml).toContain("Ищем…");
    expect(dumpsLoadingHtml).not.toContain("animate-spin");
    expect(dumpsLoadingHtml).not.toContain("rounded-xl");

    const dumpLoadingHtml = renderToStaticMarkup(
      <SapDumpPane
        client={stubClient()}
        date="20261214"
        nav={stubNav()}
        time="150000"
        user="DEMOUSER"
        workspaceId="ws-dump-loading"
      />,
    );
    expect(dumpLoadingHtml).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(dumpLoadingHtml).not.toContain("animate-spin");
    expect(dumpLoadingHtml).not.toContain("rounded-xl");

    const fmLoadingHtml = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{ viewKind: "fm", objectType: "FUNC", objectName: "Z_DEMO_FM" }}
        nav={stubNav()}
        workspaceId="ws-fm-loading"
      />,
    );
    expect(fmLoadingHtml).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(fmLoadingHtml).not.toContain("rounded-xl");

    const whereUsedLoadingHtml = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{ viewKind: "whereUsed", objectType: "CLAS", objectName: "ZCL_DEMO" }}
        nav={stubNav()}
        workspaceId="ws-wu-loading"
      />,
    );
    expect(whereUsedLoadingHtml).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(whereUsedLoadingHtml).not.toContain("animate-spin");

    const unitCardHtml = renderToStaticMarkup(
      <UnitSummaryCard
        busy
        objectName="ZCL_DEMO"
        onFixFailed={() => {}}
        result={{
          type: "CLAS",
          name: "ZCL_DEMO",
          passed: false,
          testsFound: true,
          failureCount: 1,
          summary: { total: 2, passed: 1, failed: 1, skipped: 0, durationMs: 42 },
          testClasses: [
            {
              name: "LTC_DEMO",
              methods: [{ name: "test_fail", status: "failed", message: "boom" }],
            },
          ],
        }}
      />,
    );
    expect(unitCardHtml).toContain("rounded-[var(--control-radius)]");
    expect(unitCardHtml).not.toContain("rounded-xl");
    expect(unitCardHtml).toContain('aria-busy="true"');
    expect(unitCardHtml).toContain("Отправка…");
  });

  it("takt #233: defaults ST22 to DEV-D with a single contour pill when DEV_DATA is configured and hides DEV-D in SapInspectorPane", () => {
    const wsId = "ws-st22-dev-data";
    const profileWithDevData = {
      id: "prof-erp-devd",
      label: "ERP",
      system: "ERP-DEV",
      client: "110",
      environments: {
        DEV: {
          env: "DEV" as const,
          system: "ERP-DEV",
          client: "110",
          baseUrl: "https://sap-dev.example.invalid",
          enabled: true,
          accessMode: "read-write" as const,
          writable: true,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
        },
        DEV_DATA: {
          env: "DEV_DATA" as const,
          system: "ERP-DEV",
          client: "210",
          baseUrl: "https://sap-dev.example.invalid",
          enabled: true,
          accessMode: "read-only" as const,
          writable: false,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: false, se16Read: true, readSource: true },
        },
        TEST: {
          env: "TEST" as const,
          system: "ERP-TEST",
          client: "220",
          baseUrl: "https://sap-test.example.invalid",
          enabled: true,
          accessMode: "read-only" as const,
          writable: false,
          credentialMode: "stored" as const,
          capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
        },
      },
    };
    useSapStore.getState().setActiveWorkspace(wsId);
    useSapStore.setState((state) => ({
      byWorkspaceId: {
        ...state.byWorkspaceId,
        [wsId]: {
          ...state.byWorkspaceId[wsId]!,
          workspace: {
            workspaceId: wsId,
            profile: profileWithDevData,
            transports: [],
          },
        },
      },
    }));
    try {
      const dumpsHtml = renderToStaticMarkup(
        <SapDumpsListPane
          client={stubClient()}
          nav={stubNav()}
          profile={profileWithDevData}
          workspaceId={wsId}
        />,
      );
      expect(dumpsHtml).toContain('data-active="true" data-env-option="DEV_DATA"');
      expect(dumpsHtml).toContain("DEV-D");
      expect(dumpsHtml).toContain("lucide-database");
      expect(dumpsHtml).not.toContain('data-slot="sap-target-badge"');
      expect(dumpsHtml).not.toContain('data-slot="sap-dumps-env-status"');
      expect(dumpsHtml.match(/DEV-D/g)?.length).toBe(1);
      expect(dumpsHtml.replace(/<[^>]+>/g, " ")).not.toContain("210");

      const inspectorHtml = renderToStaticMarkup(
        <SapInspectorPane
          client={stubClient()}
          document={classDocument}
          nav={stubNav()}
          workspaceId={wsId}
        />,
      );
      expect(inspectorHtml).toContain('data-slot="sap-env-chip"');
      expect(inspectorHtml).toContain('data-env="DEV"');
      expect(inspectorHtml).not.toContain("DEV-D");
      expect(inspectorHtml).not.toContain("DEV_DATA");
    } finally {
      useSapStore.getState().disposeWorkspace(wsId);
    }
  });
});
