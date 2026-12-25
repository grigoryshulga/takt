import type { SapApiClient } from "@sap-ade/ui/api-client";
import {
  SapDataExplorer,
  clearDatasetColumnPrefs,
  type SapDatasetColumnSchema,
  type SapDatasetDistinctRequest,
  type SapDatasetDistinctResult,
  type SapDatasetMetadata,
  type SapDatasetPageRequest,
  type SapDatasetPageResult,
} from "@sap-ade/ui/dataset";
import { SapHostProvider, createTestSapHost } from "@sap-ade/ui/host";
import { SapDumpsListPane, SapInspectorPane } from "@sap-ade/ui/inspector";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type {
  InspectorViewDocument,
  Profile,
  SettingsProfile,
  WhereUsedResult,
} from "@sap-ade/ui/models";
import { SapPrMergeStatusBanner, SapPrWorkspace } from "@sap-ade/ui/pr";
import type {
  SapAtcCheckResult,
  SapDumpsListResult,
  SapPrDiffResult,
  SapPullRequest,
  SapSettingsSnapshot,
} from "@sap-ade/ui/rpc-types";
import { SapProfileDetailScreen } from "@sap-ade/ui/settings";
import { useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider, SapObjectActionMenu } from "@sap-ade/ui/ui";
import { CodeIcon, MessageSquarePlusIcon, SearchIcon } from "lucide-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { render as renderRaw } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

const GATE_DATASET_ID = "ds_gate_296_0001";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <TooltipProvider>
      <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>
    </TooltipProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(
        <TooltipProvider>
          <T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>
        </TooltipProvider>,
      ),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

interface ConsoleHygieneCapture extends Disposable {
  readonly consoleErrors: string[];
  readonly unhandledRejections: string[];
}

function captureConsoleAndRejections(): ConsoleHygieneCapture {
  const consoleErrors: string[] = [];
  const unhandledRejections: string[] = [];

  const originalError = console.error;
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    consoleErrors.push(
      args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "),
    );
    originalError(...args);
  });

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    unhandledRejections.push(reason instanceof Error ? reason.message : String(reason));
  };
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  return {
    consoleErrors,
    unhandledRejections,
    [Symbol.dispose]() {
      errorSpy.mockRestore();
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    },
  };
}

function useTheme(themeId: "takt-classic" | "system", dark: boolean): Disposable {
  applyThemePalette(themeId, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  return {
    [Symbol.dispose]() {
      applyThemePalette("system", "light");
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "light";
    },
  };
}

function isVisibleElement(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    Number.parseFloat(style.opacity) === 0
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0.5 && rect.height > 0.5;
}

function isScrollableTableRegion(el: HTMLElement): boolean {
  const slot = el.getAttribute("data-slot") ?? "";
  if (
    slot.includes("table-scroll") ||
    slot.includes("grid-scroll") ||
    slot.includes("diff-scroll") ||
    slot.includes("code") ||
    slot.includes("snippet")
  ) {
    return true;
  }
  if (el.tagName === "TABLE" || el.tagName === "PRE" || el.tagName === "CODE") {
    return true;
  }
  const style = getComputedStyle(el);
  return style.overflowX === "auto" || style.overflowX === "scroll";
}

function describeElement(el: HTMLElement): string {
  const slot = el.getAttribute("data-slot");
  const role = el.getAttribute("role");
  const aria = el.getAttribute("aria-label");
  const text = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  const parts = [el.tagName.toLowerCase()];
  if (slot) parts.push(`[data-slot="${slot}"]`);
  if (role) parts.push(`[role="${role}"]`);
  if (aria) parts.push(`[aria-label="${aria}"]`);
  if (text) parts.push(`"${text}"`);
  return parts.join("");
}

function rectsOverlap(a: DOMRect, b: DOMRect, epsilon = 1): boolean {
  return (
    a.left < b.right - epsilon &&
    a.right > b.left + epsilon &&
    a.top < b.bottom - epsilon &&
    a.bottom > b.top + epsilon
  );
}

interface GeometryGateOptions {
  readonly consoleErrors: readonly string[];
  readonly unhandledRejections: readonly string[];
  readonly label: string;
  readonly extraRoots?: readonly HTMLElement[] | undefined;
  readonly unclippedInputs?: readonly HTMLInputElement[] | undefined;
  readonly unclippedButtons?: readonly HTMLElement[] | undefined;
}

function measureTextWidthPx(text: string, font: string): number {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  ctx.font = font;
  return ctx.measureText(text).width;
}

function assertSapPanelGeometryAndHygiene(
  container: HTMLElement,
  options: GeometryGateOptions,
): void {
  const { label, consoleErrors, unhandledRejections, extraRoots = [] } = options;

  // 1. Console & unhandled rejection hygiene
  expect(consoleErrors, `${label}: unexpected console.error`).toEqual([]);
  expect(unhandledRejections, `${label}: unexpected unhandledrejection`).toEqual([]);

  const roots = [container, ...extraRoots];
  const containerRect = container.getBoundingClientRect();

  // 2. Flat UI invariant: zero visible elements with thick left border (> 1.05px)
  const thickBorderViolations: string[] = [];
  for (const root of roots) {
    const allElements = [root, ...Array.from(root.querySelectorAll<HTMLElement>("*"))];
    for (const el of allElements) {
      if (!isVisibleElement(el)) continue;
      const style = getComputedStyle(el);
      if (style.borderLeftStyle === "none") continue;
      const borderLeftWidth = Number.parseFloat(style.borderLeftWidth);
      if (Number.isFinite(borderLeftWidth) && borderLeftWidth > 1.05) {
        thickBorderViolations.push(`${describeElement(el)} borderLeftWidth=${borderLeftWidth}px`);
      }
    }
  }
  expect(thickBorderViolations, `${label}: thick left borders detected`).toEqual([]);

  // 3. Zero horizontal overflow on root container and toolbars/headers
  expect(
    container.scrollWidth,
    `${label}: root container horizontal overflow (scrollWidth=${container.scrollWidth}, clientWidth=${container.clientWidth})`,
  ).toBeLessThanOrEqual(container.clientWidth + 1);

  const toolbarSelector = [
    '[role="toolbar"]',
    "[data-surface-subheader]",
    '[data-slot$="-toolbar"]',
    '[data-slot="dataset-toolbar"]',
    '[data-slot="where-used-toolbar"]',
    '[data-slot="sap-pr-header"]',
    '[data-slot="sap-pr-tabs"]',
    "form",
  ].join(", ");

  const toolbars = Array.from(container.querySelectorAll<HTMLElement>(toolbarSelector)).filter(
    (el) => isVisibleElement(el) && !isScrollableTableRegion(el),
  );

  for (const toolbar of toolbars) {
    expect(
      toolbar.scrollWidth,
      `${label}: toolbar ${describeElement(toolbar)} overflow (scrollWidth=${toolbar.scrollWidth}, clientWidth=${toolbar.clientWidth})`,
    ).toBeLessThanOrEqual(toolbar.clientWidth + 1);

    // 4 & 5. Interactive controls inside toolbar/header: no overlap > 1px and no right-edge clipping
    const controls = Array.from(
      toolbar.querySelectorAll<HTMLElement>('button, input, [role="combobox"], select'),
    ).filter((ctrl) => {
      if (!isVisibleElement(ctrl)) return false;
      const style = getComputedStyle(ctrl);
      if (style.position === "fixed" || style.position === "absolute") return false;
      return true;
    });

    const topLevelControls = controls.filter(
      (ctrl) => !controls.some((other) => other !== ctrl && other.contains(ctrl)),
    );

    const toolbarRect = toolbar.getBoundingClientRect();
    const rightBound = Math.min(containerRect.right, toolbarRect.right) + 1;

    for (const ctrl of topLevelControls) {
      const rect = ctrl.getBoundingClientRect();
      expect(
        rect.right,
        `${label}: control ${describeElement(ctrl)} exceeds right edge (${rect.right.toFixed(1)} > ${rightBound.toFixed(1)})`,
      ).toBeLessThanOrEqual(rightBound);
    }

    for (let i = 0; i < topLevelControls.length; i += 1) {
      const a = topLevelControls[i]!;
      const rectA = a.getBoundingClientRect();
      for (let j = i + 1; j < topLevelControls.length; j += 1) {
        const b = topLevelControls[j]!;
        const rectB = b.getBoundingClientRect();
        // Only compare controls sharing a horizontal row
        const sameRow = rectA.top < rectB.bottom - 1 && rectA.bottom > rectB.top + 1;
        if (!sameRow) continue;
        expect(
          rectsOverlap(rectA, rectB, 1),
          `${label}: controls overlap inside ${describeElement(toolbar)}: ${describeElement(a)} (${rectA.left.toFixed(1)}..${rectA.right.toFixed(1)}) vs ${describeElement(b)} (${rectB.left.toFixed(1)}..${rectB.right.toFixed(1)})`,
        ).toBe(false);
      }
    }
  }

  // 6. Critical inputs and buttons must not clip their text/value or placeholder
  for (const input of options.unclippedInputs ?? []) {
    expect(
      isVisibleElement(input),
      `${label}: expected visible input ${describeElement(input)}`,
    ).toBe(true);
    expect(
      input.scrollWidth,
      `${label}: input ${describeElement(input)} clipped (value="${input.value}", scrollWidth=${input.scrollWidth}, clientWidth=${input.clientWidth})`,
    ).toBeLessThanOrEqual(input.clientWidth + 1);
    if (!input.value && input.placeholder) {
      const style = getComputedStyle(input);
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      const padRight = Number.parseFloat(style.paddingRight) || 0;
      const innerWidth = input.clientWidth - padLeft - padRight;
      const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const placeholderWidth = measureTextWidthPx(input.placeholder, font);
      expect(
        placeholderWidth,
        `${label}: input placeholder "${input.placeholder}" clipped (${placeholderWidth.toFixed(1)}px > ${innerWidth.toFixed(1)}px)`,
      ).toBeLessThanOrEqual(innerWidth + 2);
    }
  }

  for (const button of options.unclippedButtons ?? []) {
    expect(
      isVisibleElement(button),
      `${label}: expected visible button ${describeElement(button)}`,
    ).toBe(true);
    expect(
      button.scrollWidth,
      `${label}: button ${describeElement(button)} clipped (scrollWidth=${button.scrollWidth}, clientWidth=${button.clientWidth})`,
    ).toBeLessThanOrEqual(button.clientWidth + 1);
    const spans = Array.from(button.querySelectorAll<HTMLElement>("span")).filter(isVisibleElement);
    for (const span of spans) {
      expect(
        span.scrollWidth,
        `${label}: button label ${describeElement(span)} clipped (scrollWidth=${span.scrollWidth}, clientWidth=${span.clientWidth})`,
      ).toBeLessThanOrEqual(span.clientWidth + 1);
    }
  }
}

function makeNav(): SapLaneNavigation {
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
    canNavigateBack: false,
    canNavigateForward: false,
    navigateHistoryBack: noop,
    navigateHistoryForward: noop,
  };
}

function makeProfile(): SettingsProfile {
  return {
    id: "prof-gate-erp",
    label: "SAP ERP Основной ландшафт",
    system: "DEV01",
    client: "100",
    baseUrl: "https://sap-dev.example.invalid:44300",
    git: { projectId: "proj-sap-core", baseBranch: "main" },
    verification: "verified",
    credentialMode: "stored",
    environments: {
      DEV: {
        env: "DEV",
        system: "DEV01",
        client: "100",
        baseUrl: "https://sap-dev.example.invalid:44300",
        user: "ABAP_DEV",
        enabled: true,
        accessMode: "read-write",
        writable: true,
        credentialMode: "stored",
        capabilities: {
          st22Dumps: true,
          stmsStatus: true,
          se16Read: true,
          readSource: true,
        },
      },
      DEV_DATA: {
        env: "DEV_DATA",
        system: "DEV_DATA01",
        client: "200",
        baseUrl: "https://sap-dev-data.example.invalid:44300",
        user: "ABAP_DATA_RO",
        enabled: true,
        accessMode: "read-only",
        writable: false,
        credentialMode: "stored",
        capabilities: {
          st22Dumps: true,
          stmsStatus: false,
          se16Read: true,
          readSource: true,
        },
      },
      TEST: {
        env: "TEST",
        system: "TEST01",
        client: "300",
        baseUrl: "https://sap-test.example.invalid:44300",
        user: "ABAP_TEST",
        enabled: true,
        accessMode: "read-only",
        writable: false,
        credentialMode: "stored",
        capabilities: {
          st22Dumps: true,
          stmsStatus: true,
          se16Read: true,
          readSource: true,
        },
      },
    },
  };
}

const WHERE_USED_FIXTURE: WhereUsedResult = {
  hits: [
    {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC_DISPATCHER_EXT",
      evidenceStatus: "verified",
      snippets: [
        {
          snippetStartLine: 112,
          lineNumber: 115,
          snippet: [
            "METHOD validate_order_items.",
            "  DATA(lo_svc) = NEW zcl_order_svc( ).",
            "  LOOP AT it_items ASSIGNING FIELD-SYMBOL(<ls_item>).",
            "    DATA(lv_ok) = lo_svc->check_credit_limit( iv_vbeln = <ls_item>-vbeln ).",
            "    IF lv_ok = abap_false.",
            "      APPEND VALUE #( vbeln = <ls_item>-vbeln ) TO et_rejected.",
            "    ENDIF.",
          ].join("\n"),
        },
        {
          snippetStartLine: 240,
          lineNumber: 243,
          snippet: [
            "METHOD release_batch_document.",
            '  " Проверка лимитов перед проведением пакета заказов',
            "  zcl_order_svc=>check_credit_limit( iv_vbeln = is_header-vbeln ).",
            "  me->write_audit_entry( is_header-vbeln ).",
            "ENDMETHOD.",
          ].join("\n"),
        },
      ],
    },
    {
      objectType: "PROG",
      objectName: "Z_ORDER_SETTLEMENT_REPORT_LONG",
      evidenceStatus: "verified",
      snippets: [
        {
          snippetStartLine: 40,
          lineNumber: 43,
          snippet: [
            "START-OF-SELECTION.",
            "  SELECT vbeln, vkorg, netwr FROM vbak INTO TABLE @lt_orders.",
            "  LOOP AT lt_orders INTO DATA(ls_ord).",
            "    IF zcl_order_svc=>check_credit_limit( ls_ord-vbeln ) = abap_true.",
            "      PERFORM output_approved USING ls_ord.",
            "    ENDIF.",
            "  ENDLOOP.",
          ].join("\n"),
        },
      ],
    },
    {
      objectType: "FUGR",
      objectName: "ZFM_ORDER_STOCK_RESERVATION",
      evidenceStatus: "source_unavailable",
      sourceReadError: "Исходный код недоступен (объект защищён или неактивен)",
      snippets: [{ snippet: null, lineNumber: 88, snippetStartLine: null }],
    },
  ],
};

const DUMPS_FIXTURE: SapDumpsListResult = {
  available: true,
  system: "DEV01",
  client: "100",
  date: "20261226",
  defaultUser: "ABAP_DEV",
  items: [
    {
      id: "DUMP-20261226-101530-A",
      date: "20261226",
      time: "101530",
      user: "ABAP_DEV",
      runtimeError: "RAISE_SHORTDUMP",
      exception: "CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG",
      program: "ZCL_ORDER_SVC_DISPATCHER_EXT==CP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC",
      title: "Нарушение уникального ключа БД при сохранении заказа",
      summary: "Повторная вставка позиции заказа в ZCL_ORDER_SVC_DISPATCHER_EXT",
    },
    {
      id: "DUMP-20261226-101530-A",
      date: "20261226",
      time: "101530",
      user: "ABAP_DEV",
      runtimeError: "RAISE_SHORTDUMP",
      exception: "CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG",
      program: "ZCL_ORDER_SVC_DISPATCHER_EXT==CP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC",
      title: "Нарушение уникального ключа БД при сохранении заказа",
      summary: "Повторная вставка позиции заказа в ZCL_ORDER_SVC_DISPATCHER_EXT",
    },
    {
      id: "DUMP-20261226-101530-B",
      date: "20261226",
      time: "101530",
      user: "ABAP_BATCH",
      runtimeError: "ITAB_LINE_NOT_FOUND",
      exception: "CX_SY_ITAB_LINE_NOT_FOUND",
      program: "Z_ORDER_SETTLEMENT_REPORT_LONG",
      objectType: "PROG",
      objectName: "Z_ORDER_SETTLEMENT_REPORT_LONG",
      title: "Не найдена строка во внутренней таблице расчёта",
      summary: "Отсутствует ключ позиции в Z_ORDER_SETTLEMENT_REPORT_LONG",
    },
  ],
};

const DATASET_COLUMNS: readonly SapDatasetColumnSchema[] = [
  { name: "MANDT", label: "Мандант", sapType: "CLNT", sqliteType: "TEXT", length: 3, key: true },
  { name: "MATNR", label: "Материал", sapType: "CHAR", sqliteType: "TEXT", length: 18, key: true },
  { name: "WERKS", label: "Завод", sapType: "CHAR", sqliteType: "TEXT", length: 4, key: true },
  { name: "MTART", label: "Тип", sapType: "CHAR", sqliteType: "TEXT", length: 4, key: false },
  {
    name: "LABST",
    label: "Свободный остаток",
    sapType: "QUAN",
    sqliteType: "REAL",
    length: 13,
    key: false,
  },
  {
    name: "MAKTX",
    label: "Наименование материала",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 40,
    key: false,
  },
];

const DATASET_ROWS: readonly Readonly<Record<string, unknown>>[] = [
  {
    MANDT: "100",
    MATNR: "00000000001004820",
    WERKS: "1000",
    MTART: "FERT",
    LABST: 1420,
    MAKTX: "Корпус редуктора фланцевый высокопрочный",
  },
  {
    MANDT: "100",
    MATNR: "00000000001004825",
    WERKS: "2000",
    MTART: "HALB",
    LABST: 860,
    MAKTX: "Вал приводной M16 закалённый",
  },
];

const DATASET_METADATA: SapDatasetMetadata = {
  datasetId: GATE_DATASET_ID,
  tableName: "MARA",
  title: "MARA — Общие данные материала",
  env: "DEV",
  schema: DATASET_COLUMNS,
  primaryKey: ["MANDT", "MATNR", "WERKS"],
  rowCount: DATASET_ROWS.length,
  truncated: false,
  createdAt: "2026-12-26T00:00:00.000Z",
};

function makeDatasetClient(): SapApiClient {
  const request = ((method: string, params?: unknown) => {
    if (method === "sap.dataset.meta") {
      return Promise.resolve(DATASET_METADATA);
    }
    if (method === "sap.dataset.page") {
      const req = params as SapDatasetPageRequest;
      const result: SapDatasetPageResult = {
        datasetId: req.datasetId,
        table: "MARA",
        env: "DEV",
        offset: req.offset ?? 0,
        limit: req.limit ?? 50,
        totalRows: DATASET_ROWS.length,
        totalFiltered: DATASET_ROWS.length,
        columns: DATASET_COLUMNS,
        rows: DATASET_ROWS,
        elapsedMs: 2,
      };
      return Promise.resolve(result);
    }
    if (method === "sap.dataset.distinct") {
      const req = params as SapDatasetDistinctRequest;
      const result: SapDatasetDistinctResult = {
        datasetId: req.datasetId,
        field: req.field,
        values: [
          { value: "1000", count: 1 },
          { value: "2000", count: 1 },
        ],
        totalDistinct: 2,
        truncated: false,
        elapsedMs: 2,
      };
      return Promise.resolve(result);
    }
    return Promise.resolve({});
  }) as SapApiClient["request"];

  return {
    environmentId: "env-gate",
    getHealth: vi.fn() as never,
    request,
    subscribeEvents: () => () => {},
  };
}

const SAMPLE_PR_PATCH = [
  "diff --git a/src/zcl_order_svc.clas.abap b/src/zcl_order_svc.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_order_svc.clas.abap",
  "+++ b/src/zcl_order_svc.clas.abap",
  "@@ -1,4 +1,5 @@",
  " CLASS zcl_order_svc IMPLEMENTATION.",
  "   METHOD check_credit_limit.",
  "-    rv_ok = abap_true.",
  "+    rv_ok = xsdbool( iv_amount <= gc_limit ).",
  "+    ev_checked = abap_true.",
  "   ENDMETHOD.",
  "",
].join("\n");

const SAMPLE_PR_ATC: SapAtcCheckResult = {
  summary: { p1: 0, p2: 1, p3: 0, total: 1 },
  variant: "DEFAULT",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_ORDER_SVC" },
  env: "DEV",
  findings: [
    {
      priority: "P2",
      checkTitle: "Prefer constant over literal",
      message: "Вынесите порог кредитного лимита в константу класса",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC",
      line: 3,
      column: 1,
      sapUri: "",
      suppressible: false,
    },
  ],
};

function makePrFixture(): SapPullRequest {
  return {
    id: "pr-gate-296",
    number: 296,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-gate-296",
    profileId: "prof-gate-erp",
    ownerThreadId: "thr-gate-296",
    baseEnv: "DEV",
    title: "Проверка кредитного лимита и резервирования остатков по заказам в ZCL_ORDER_SVC",
    body: "Автоматическая проверка геометрии SAP PR на узких ширинах в Light и Dark.",
    state: "open",
    resolvedTransport: "DEVK900101",
    author: { kind: "user", name: "Разработчик", login: "abap_dev" },
    additions: 14,
    deletions: 3,
    changedFiles: 1,
    headCommitOid: "bbbbbbb2222222",
    commits: [
      {
        oid: "bbbbbbb2222222",
        seq: 1,
        title: "Обновление проверки лимита в ZCL_ORDER_SVC",
        additions: 14,
        deletions: 3,
        changedFiles: 1,
      },
    ],
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "architecture", kind: "architecture", status: "success" },
    ],
    comments: [
      {
        id: "c-gate-1",
        kind: "issue-comment",
        author: { kind: "user", name: "Ревьюер" },
        body: "Проверьте перенос DEVK900101 перед публикацией.",
        createdAt: "2026-12-26T00:00:00.000Z",
        replyToCommentId: null,
      },
    ],
    reviewThreads: [],
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:10:00.000Z",
  };
}

describe("SAP UI Geometry & Console Hygiene Gate (#296)", () => {
  it("WhereUsedPane passes geometry & console hygiene at 380px and 510px in Light & Dark", async () => {
    const doc: InspectorViewDocument = {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC_CREDIT_LIMIT_VALIDATOR",
      whereUsed: WHERE_USED_FIXTURE,
    };
    const client: SapApiClient = {
      environmentId: "env-gate",
      getHealth: vi.fn() as never,
      subscribeEvents: () => () => {},
      request: vi.fn(async () => WHERE_USED_FIXTURE) as never,
    };

    for (const width of [380, 510] as const) {
      await page.viewport(Math.max(width + 40, 640), 820);
      for (const dark of [false, true] as const) {
        using _theme = useTheme("takt-classic", dark);
        using hygiene = captureConsoleAndRejections();
        await using screen = await render(
          <div
            className="flex h-[720px] flex-col overflow-hidden bg-background text-foreground"
            style={{ width: `${width}px` }}
          >
            <SapInspectorPane client={client} document={doc} nav={makeNav()} workspaceId="ws-wu" />
          </div>,
        );

        await vi.waitFor(() => {
          const pane = screen.container.querySelector('[data-slot="where-used-pane"]');
          expect(pane).not.toBeNull();
          expect(pane?.querySelectorAll('[data-slot="where-used-group"]').length).toBe(3);
        });

        const root = screen.container.firstElementChild as HTMLElement;
        assertSapPanelGeometryAndHygiene(root, {
          ...hygiene,
          label: `WhereUsedPane ${width}px ${dark ? "dark" : "light"}`,
        });
      }
    }
  });

  it("SapDumpsListPane passes duplicate-second key hygiene & geometry at 380px and 510px in Light & Dark", async () => {
    const profile: Profile = makeProfile();
    const client: SapApiClient = {
      environmentId: "env-gate",
      getHealth: vi.fn() as never,
      subscribeEvents: () => () => {},
      request: vi.fn(async (method: string) => {
        if (method === "sap.dumps.list") return DUMPS_FIXTURE;
        return {};
      }) as never,
    };

    for (const width of [380, 510] as const) {
      await page.viewport(Math.max(width + 40, 640), 820);
      for (const dark of [false, true] as const) {
        using _theme = useTheme("takt-classic", dark);
        using hygiene = captureConsoleAndRejections();
        await using screen = await render(
          <div
            className="flex h-[720px] flex-col overflow-hidden bg-background text-foreground"
            style={{ width: `${width}px` }}
          >
            <SapDumpsListPane
              client={client}
              initialDate="20261226"
              initialResult={DUMPS_FIXTURE}
              nav={makeNav()}
              profile={profile}
              workspaceId="ws-dumps"
            />
          </div>,
        );

        await vi.waitFor(() => {
          const pane = screen.container.querySelector('[data-slot="sap-dumps-list-pane"]');
          expect(pane).not.toBeNull();
          expect(pane?.textContent).toContain("CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG");
        });

        const programInput = screen.container.querySelector<HTMLInputElement>(
          'input[aria-label="Фильтр по программе или объекту"]',
        )!;
        const userInput = screen.container.querySelector<HTMLInputElement>(
          'input[aria-label="Фильтр по пользователю"]',
        )!;
        expect(programInput).not.toBeNull();
        expect(userInput).not.toBeNull();

        const root = screen.container.firstElementChild as HTMLElement;
        assertSapPanelGeometryAndHygiene(root, {
          ...hygiene,
          label: `SapDumpsListPane ${width}px ${dark ? "dark" : "light"}`,
          unclippedInputs: [programInput, userInput],
        });
      }
    }
  });

  it("SapLandscapeScreens passes geometry & 10-char DEV_DATA01 system input check at 380px and 510px in Light & Dark", async () => {
    const profile = makeProfile();
    const snapshot: SapSettingsSnapshot = {
      revision: 1,
      timeoutSeconds: 45,
      agentMcp: true,
      keyringAvailable: true,
      defaultGit: { projectId: "proj-sap-core", baseBranch: "main" },
      legacyCount: 0,
      legacyError: null,
      projects: [],
      projectsTruncated: false,
      profiles: [profile],
      protection: { backend: "safeStorage", protected: true },
    };
    const client: SapApiClient = {
      environmentId: "env-gate",
      getHealth: vi.fn() as never,
      subscribeEvents: () => () => {},
      request: vi.fn(async () => ({})) as never,
    };

    for (const width of [380, 510] as const) {
      await page.viewport(Math.max(width + 40, 640), 900);
      for (const dark of [false, true] as const) {
        using _theme = useTheme("takt-classic", dark);
        using hygiene = captureConsoleAndRejections();
        await using screen = await render(
          <div
            className="flex h-[840px] flex-col overflow-y-auto overflow-x-hidden bg-background p-2 text-foreground"
            style={{ width: `${width}px` }}
          >
            <SapProfileDetailScreen
              client={client}
              credentialPolicy="allowed"
              defaultGit={snapshot.defaultGit}
              disabled={false}
              onBack={() => {}}
              onDeleteContour={() => {}}
              onDeleteProfile={() => {}}
              onDuplicate={() => {}}
              onError={() => {}}
              onFeedback={() => {}}
              onSetDefault={() => {}}
              onSnapshot={() => {}}
              profile={profile}
              savingEnv={null}
              snapshot={snapshot}
              storedAllowed
            />
          </div>,
        );

        await vi.waitFor(() => {
          const devDataInput = Array.from(
            screen.container.querySelectorAll<HTMLInputElement>("input"),
          ).find((input) => input.value === "DEV_DATA01");
          expect(devDataInput).toBeDefined();
        });

        const devDataInput = Array.from(
          screen.container.querySelectorAll<HTMLInputElement>("input"),
        ).find((input) => input.value === "DEV_DATA01")!;

        const root = screen.container.firstElementChild as HTMLElement;
        assertSapPanelGeometryAndHygiene(root, {
          ...hygiene,
          label: `SapLandscapeScreens ${width}px ${dark ? "dark" : "light"}`,
          unclippedInputs: [devDataInput],
        });
      }
    }
  });

  it("SapObjectActionMenu renders Russian menu items without clipping in Light & Dark", async () => {
    await page.viewport(510, 640);
    for (const dark of [false, true] as const) {
      using _theme = useTheme("takt-classic", dark);
      using hygiene = captureConsoleAndRejections();
      await using screen = await render(
        <div className="flex h-[240px] w-[380px] items-start justify-end bg-background p-4 text-foreground">
          <SapObjectActionMenu
            groups={[
              {
                id: "primary",
                label: "Действия",
                items: [
                  {
                    id: "insert-chat",
                    label: "Вставить в чат",
                    icon: MessageSquarePlusIcon,
                    onSelect: () => {},
                  },
                  {
                    id: "open-source",
                    label: "Открыть исходный код",
                    icon: CodeIcon,
                    onSelect: () => {},
                  },
                  {
                    id: "where-used",
                    label: "Где используется",
                    icon: SearchIcon,
                    onSelect: () => {},
                  },
                ],
              },
            ]}
            objectType="CLAS"
            open
            subtitle="Пакет ZORDER_CORE"
            title="ZCL_ORDER_SVC"
          />
        </div>,
      );

      await vi.waitFor(() => {
        const popup = document.querySelector<HTMLElement>('[data-slot="sap-object-action-menu"]');
        expect(popup).not.toBeNull();
        expect(popup?.textContent).toContain("Вставить в чат");
        expect(popup?.textContent).toContain("Открыть исходный код");
        expect(popup?.textContent).toContain("Где используется");
      });

      const popup = document.querySelector<HTMLElement>('[data-slot="sap-object-action-menu"]')!;
      const menuButtons = Array.from(popup.querySelectorAll<HTMLElement>("button"));
      expect(menuButtons.length).toBeGreaterThanOrEqual(3);

      const root = screen.container.firstElementChild as HTMLElement;
      assertSapPanelGeometryAndHygiene(root, {
        ...hygiene,
        label: `SapObjectActionMenu ${dark ? "dark" : "light"}`,
        extraRoots: [popup],
        unclippedButtons: menuButtons,
      });
    }
  });

  it("SapDataExplorer toolbar does not overlap thead and passes geometry at 510px in Light & Dark", async () => {
    await page.viewport(560, 760);
    const client = makeDatasetClient();

    for (const dark of [false, true] as const) {
      clearDatasetColumnPrefs(GATE_DATASET_ID);
      using _theme = useTheme("takt-classic", dark);
      using hygiene = captureConsoleAndRejections();
      await using screen = await render(
        <div className="flex h-[680px] w-[510px] flex-col overflow-hidden bg-background text-foreground">
          <SapDataExplorer client={client} datasetId={GATE_DATASET_ID} surface="panel" />
        </div>,
      );

      await vi.waitFor(() => {
        expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(2);
      });

      const toolbar = screen.container.querySelector<HTMLElement>('[data-slot="dataset-toolbar"]')!;
      const thead = screen.container.querySelector<HTMLElement>("thead")!;
      expect(toolbar).not.toBeNull();
      expect(thead).not.toBeNull();

      const toolbarRect = toolbar.getBoundingClientRect();
      const theadRect = thead.getBoundingClientRect();
      expect(
        toolbarRect.bottom,
        `SapDataExplorer ${dark ? "dark" : "light"}: toolbar overlaps thead (${toolbarRect.bottom.toFixed(1)} > ${theadRect.top.toFixed(1)})`,
      ).toBeLessThanOrEqual(theadRect.top + 1);

      const root = screen.container.firstElementChild as HTMLElement;
      assertSapPanelGeometryAndHygiene(root, {
        ...hygiene,
        label: `SapDataExplorer 510px ${dark ? "dark" : "light"}`,
      });
    }
    clearDatasetColumnPrefs(GATE_DATASET_ID);
  });

  it("SapPrWorkspace and SapPrMergeStatusBanner pass geometry & hygiene at 510px in Light & Dark", async () => {
    await page.viewport(560, 860);
    const pr = makePrFixture();
    const bannerPr: SapPullRequest = {
      ...pr,
      checks: [
        {
          id: "syntax",
          kind: "syntax",
          status: "failure",
          summary: "Синтаксическая ошибка в ZCL_ORDER_SVC",
        },
        { id: "architecture", kind: "architecture", status: "success" },
      ],
    };
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-gate-pr" });
    const diff: SapPrDiffResult = { prId: pr.id, prNumber: pr.number, patch: SAMPLE_PR_PATCH };
    const host = createTestSapHost({
      environment: {
        environmentId: "env-gate-pr",
        availability: "enabled",
        isConnected: true,
        readConnection: () => ({ environmentId: "env-gate-pr", httpBaseUrl: "" }),
        createClient: () => ({
          environmentId: "env-gate-pr",
          request: vi.fn(async () => ({})) as never,
          getHealth: vi.fn() as never,
          subscribeEvents: () => () => {},
        }),
        hasOperateScope: () => true,
      },
    });

    for (const dark of [false, true] as const) {
      using _theme = useTheme("takt-classic", dark);
      using hygiene = captureConsoleAndRejections();
      await using screen = await renderRaw(
        <TooltipProvider>
          <SapHostProvider value={host}>
            <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
              <div className="flex h-[780px] w-[510px] flex-col overflow-hidden bg-background text-foreground">
                <SapPrMergeStatusBanner onRecheck={() => {}} pr={bannerPr} />
                <div className="flex min-h-0 flex-1 flex-col">
                  <SapPrWorkspace
                    environmentId="env-gate-pr"
                    initialAtcResult={SAMPLE_PR_ATC}
                    initialDiff={diff}
                    initialTab="summary"
                    onBack={() => {}}
                    prNumber={pr.number}
                    repository={pr.repository!}
                    workspaceId={pr.workspaceId}
                  />
                </div>
              </div>
            </SapCodeThemeProvider>
          </SapHostProvider>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("DEVK900101");
        expect(screen.container.textContent).toContain("ZCL_ORDER_SVC");
        expect(
          screen.container.querySelector('[data-slot="sap-pr-merge-status-banner"]'),
        ).not.toBeNull();
      });

      const root = screen.container.firstElementChild as HTMLElement;
      assertSapPanelGeometryAndHygiene(root, {
        ...hygiene,
        label: `SapPrWorkspace 510px ${dark ? "dark" : "light"}`,
      });
    }
  });
});
