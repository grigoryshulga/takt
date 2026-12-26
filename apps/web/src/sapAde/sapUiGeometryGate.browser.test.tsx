import type { SapApiClient } from "@sap-ade/ui/api-client";
import {
  SapDataExplorer,
  clearDatasetColumnPrefs,
  type SapDatasetMetadata,
} from "@sap-ade/ui/dataset";
import { SapDiffToolbar } from "@sap-ade/ui/diff";
import { SapHostProvider, createTestSapHost } from "@sap-ade/ui/host";
import { SapDumpsListPane, SapInspectorPane } from "@sap-ade/ui/inspector";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type {
  InspectorViewDocument,
  SettingsProfile,
  TableViewDocument,
  WhereUsedResult,
} from "@sap-ade/ui/models";
import { SapPrMergeStatusBanner, SapPrWorkspace } from "@sap-ade/ui/pr";
import type {
  SapDumpsListResult,
  SapPullRequest,
  SapSettingsSnapshot,
} from "@sap-ade/ui/rpc-types";
import { SapProfileDetailScreen } from "@sap-ade/ui/settings";
import { SapViewSurfacePane, type SapViewSurfacePaneProps } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider, SapObjectActionMenu } from "@sap-ade/ui/ui";
import { CodeIcon, MessageSquarePlusIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { render as renderRaw } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

const DS_ID = "ds_gate_296_0001";
const noop = () => {};
const fnMap = (s: string) => Object.fromEntries(s.split(" ").map((k) => [k, noop]));
const q = <T extends HTMLElement = HTMLElement>(r: ParentNode, s: string) => r.querySelector<T>(s)!;
const qa = <T extends HTMLElement = HTMLElement>(r: ParentNode, s: string) =>
  Array.from(r.querySelectorAll<T>(s));

const render: typeof renderRaw = async (node, options) => {
  const wrap = (n: Parameters<typeof renderRaw>[0]) => (
    <TooltipProvider>
      <T3SapHostProvider reuseIfPresent>{n}</T3SapHostProvider>
    </TooltipProvider>
  );
  const s = await renderRaw(wrap(node), options);
  return {
    ...s,
    rerender: (n) => s.rerender(wrap(n)),
    [Symbol.asyncDispose]: () => s[Symbol.asyncDispose](),
  };
};

const box = (w: number, h: number, child: ReactNode, scrollY = false) => (
  <div
    className={`flex flex-col bg-background text-foreground ${scrollY ? "overflow-x-hidden overflow-y-auto p-2" : "overflow-hidden"}`}
    style={{ width: `${w}px`, height: `${h}px` }}
  >
    {child}
  </div>
);

function useGateContext(themeId: "takt-classic" | "system", dark: boolean) {
  applyThemePalette(themeId, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  const errors: string[] = [];
  const rejections: string[] = [];
  const orig = console.error;
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    errors.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(" "));
    orig(...a);
  });
  const onRej = (e: PromiseRejectionEvent) =>
    rejections.push(e.reason instanceof Error ? e.reason.message : String(e.reason));
  window.addEventListener("unhandledrejection", onRej);
  return {
    errors,
    rejections,
    [Symbol.dispose]() {
      spy.mockRestore();
      window.removeEventListener("unhandledrejection", onRej);
      applyThemePalette("system", "light");
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "light";
    },
  };
}

const isVis = (el: HTMLElement): boolean => {
  const s = getComputedStyle(el);
  if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0.5 && r.height > 0.5;
};
const overlap = (a: DOMRect, b: DOMRect) =>
  a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
const byText = (root: HTMLElement, text: string) => {
  const el = qa(root, "button, span").find((n) => n.textContent?.trim() === text && isVis(n));
  if (!el) throw new Error(`Missing "${text}"`);
  return el;
};

function assertGeometry(
  root: HTMLElement,
  ctx: { readonly errors: readonly string[]; readonly rejections: readonly string[] },
  label: string,
  extra?: {
    roots?: readonly HTMLElement[];
    inputs?: readonly HTMLInputElement[];
    buttons?: readonly HTMLElement[];
  },
): void {
  expect(ctx.errors, `${label}: console.error`).toEqual([]);
  expect(ctx.rejections, `${label}: rejections`).toEqual([]);
  for (const r of [root, ...(extra?.roots ?? [])]) {
    for (const el of [r, ...qa(r, "*")]) {
      if (!isVis(el)) continue;
      const s = getComputedStyle(el);
      if (s.borderLeftStyle !== "none")
        expect(Number.parseFloat(s.borderLeftWidth), label).toBeLessThanOrEqual(1.05);
    }
  }
  expect(root.scrollWidth, `${label}: root`).toBeLessThanOrEqual(root.clientWidth + 1);
  const rootR = root.getBoundingClientRect().right;
  const sel =
    '[role="toolbar"],[data-surface-subheader],[data-slot$="-toolbar"],[data-slot="dataset-toolbar"],[data-slot="where-used-toolbar"],[data-slot="sap-pr-header"],[data-slot="sap-pr-tabs"],form';
  for (const tb of qa(root, sel)) {
    const ox = getComputedStyle(tb).overflowX;
    if (
      !isVis(tb) ||
      /table-scroll|grid-scroll|diff-scroll|code|snippet/.test(
        tb.getAttribute("data-slot") ?? "",
      ) ||
      ox === "auto" ||
      ox === "scroll"
    )
      continue;
    expect(tb.scrollWidth, `${label}: tb`).toBeLessThanOrEqual(tb.clientWidth + 1);
    const ctrls = qa(tb, 'button,input,[role="combobox"],select').filter(
      (c) => isVis(c) && !["fixed", "absolute"].includes(getComputedStyle(c).position),
    );
    const top = ctrls.filter((c) => !ctrls.some((o) => o !== c && o.contains(c)));
    const rightBound = Math.min(rootR, tb.getBoundingClientRect().right) + 1;
    for (let i = 0; i < top.length; i += 1) {
      const ra = top[i]!.getBoundingClientRect();
      expect(ra.right, `${label}: clip`).toBeLessThanOrEqual(rightBound);
      for (let j = i + 1; j < top.length; j += 1) {
        const rb = top[j]!.getBoundingClientRect();
        if (ra.top < rb.bottom - 1 && ra.bottom > rb.top + 1)
          expect(overlap(ra, rb), label).toBe(false);
      }
    }
  }
  for (const input of extra?.inputs ?? []) {
    expect(isVis(input) && input.scrollWidth <= input.clientWidth + 1, `${label}: input`).toBe(
      true,
    );
    if (!input.value && input.placeholder) {
      const s = getComputedStyle(input);
      const inner =
        input.clientWidth -
        (Number.parseFloat(s.paddingLeft) || 0) -
        (Number.parseFloat(s.paddingRight) || 0);
      const c2d = document.createElement("canvas").getContext("2d");
      if (c2d) {
        c2d.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
        expect(c2d.measureText(input.placeholder).width, label).toBeLessThanOrEqual(inner + 2);
      }
    }
  }
  for (const btn of extra?.buttons ?? []) {
    expect(isVis(btn) && btn.scrollWidth <= btn.clientWidth + 1, `${label}: btn`).toBe(true);
    for (const sp of qa(btn, "span").filter(isVis))
      expect(sp.scrollWidth, label).toBeLessThanOrEqual(sp.clientWidth + 1);
  }
}

function assertTableToolbar(
  c: HTMLElement,
  width: number,
  mode: "data" | "struct",
  hist = false,
  rps = false,
): void {
  const tb = q(c, '[data-slot="sap-table-header"]');
  const thR = q(c, "thead").getBoundingClientRect();
  const rowR = q(c, "tbody tr").getBoundingClientRect();
  const tbR = tb.getBoundingClientRect();
  expect(tbR.width).toBeCloseTo(width, 1);
  expect(tbR.bottom <= thR.top + 1 && thR.bottom <= rowR.top + 1).toBe(true);
  const strip = c.querySelector<HTMLElement>('[data-slot="sap-table-env-status"]');
  if (strip && isVis(strip)) {
    const sr = strip.getBoundingClientRect();
    expect(tbR.bottom <= sr.top + 1 && sr.bottom <= thR.top + 1).toBe(true);
  }
  const check = (el: HTMLElement | null, lbl: string) => {
    expect(el && isVis(el), lbl).toBe(true);
    const r = el!.getBoundingClientRect();
    expect(
      r.left >= tbR.left - 1 &&
        r.right <= tbR.right + 1 &&
        r.top >= tbR.top - 1 &&
        r.bottom <= tbR.bottom + 1,
      lbl,
    ).toBe(true);
    expect(overlap(r, thR) || overlap(r, rowR), lbl).toBe(false);
    return { lbl, r };
  };
  const topRow = tb.firstElementChild as HTMLElement;
  const idGrp = topRow.firstElementChild as HTMLElement;
  expect(
    overlap(idGrp.getBoundingClientRect(), topRow.lastElementChild!.getBoundingClientRect()),
  ).toBe(false);
  const kids = Array.from(idGrp.children) as HTMLElement[];
  const items = [
    check(kids.find((x) => x.tagName.toLowerCase() === "svg") ?? null, "icon"),
    check(
      kids.find((x) => x.tagName.toLowerCase() === "span" && x.textContent?.trim()) ?? null,
      "title",
    ),
    check(tb.querySelector<HTMLElement>('[data-slot="sap-tabs"]'), "tabs"),
    check(byText(tb, "CSV"), "CSV"),
    check(byText(tb, "JSON"), "JSON"),
    check(tb.querySelector<HTMLElement>('[data-slot="sap-env-switcher"]'), "env"),
  ];
  const histEl = tb.querySelector<HTMLElement>('[data-slot="sap-nav-history-controls"]');
  if (hist || histEl) {
    const m = check(histEl, "hist");
    expect(m.r.right).toBeLessThanOrEqual(idGrp.getBoundingClientRect().right + 1);
    items.push(m);
  }
  const rpsEl = tb.querySelector<HTMLElement>('[data-slot="sap-read-profile-switcher"]');
  if (rps || rpsEl) items.push(check(rpsEl, "rps"));
  for (const e of ["DEV", "TEST", "PRD"])
    check(tb.querySelector<HTMLElement>(`[data-env-option="${e}"]`), e);
  const sels =
    mode === "data"
      ? [
          '[aria-label="WHERE условие"]',
          '[aria-label="Фильтр строк"]',
          '[aria-label="Лимит строк"]',
          '[aria-label="Обновить выборку"]',
        ]
      : ['[aria-label="Фильтр полей"]'];
  for (const s of sels) items.push(check(tb.querySelector<HTMLElement>(s), s));
  if (mode === "data") items.push(check(byText(tb, "Выполнить"), "exec"));
  items.push(check(byText(tb, "Колонки"), "cols"));
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1)
      expect(overlap(items[i]!.r, items[j]!.r), `${items[i]!.lbl}/${items[j]!.lbl}`).toBe(false);
  }
  const rows = qa(c, "tbody tr");
  if (rows.length > 1) {
    const h0 = rows[0]!.getBoundingClientRect().height;
    for (const r of rows.slice(1)) expect(r.getBoundingClientRect().height).toBeCloseTo(h0, 0.5);
  }
  expect(
    c.querySelector('[data-slot="sap-key-glyph"]') &&
      c.querySelector('[data-slot="column-resize-handle"]'),
  ).toBeTruthy();
  expect(qa(c, "thead th").at(-1)!.getBoundingClientRect().width).toBeGreaterThanOrEqual(100);
}

const makeNav = (withHist = false) =>
  ({
    ...fnMap(
      "openDiff openInspector openTable openHistory openObjectDefinition openWorktreeTab openOperations openRepository openLocalFile openSettings insertChatReference requestMaximize navigateHistoryBack navigateHistoryForward",
    ),
    refreshShellMetrics: () => Promise.resolve(),
    canNavigateBack: withHist,
    canNavigateForward: false,
  }) as unknown as SapLaneNavigation;

const makeProfile = () =>
  JSON.parse(
    '{"id":"prof-gate-erp","label":"SAP ERP Основной ландшафт","system":"DEV01","client":"100","baseUrl":"https://sap-dev.example.invalid:44300","git":{"projectId":"proj-sap-core","baseBranch":"main"},"verification":"verified","credentialMode":"stored","environments":{"DEV":{"env":"DEV","system":"DEV01","client":"100","baseUrl":"https://sap-dev.example.invalid:44300","user":"ABAP_DEV","enabled":true,"accessMode":"read-write","writable":true,"credentialMode":"stored","capabilities":{"st22Dumps":true,"stmsStatus":true,"se16Read":true,"readSource":true}},"DEV_DATA":{"env":"DEV_DATA","system":"DEV_DATA01","client":"200","baseUrl":"https://sap-dev-data.example.invalid:44300","user":"ABAP_DATA_RO","enabled":true,"accessMode":"read-only","writable":false,"credentialMode":"stored","capabilities":{"st22Dumps":true,"stmsStatus":false,"se16Read":true,"readSource":true}},"TEST":{"env":"TEST","system":"TEST01","client":"300","baseUrl":"https://sap-test.example.invalid:44300","user":"ABAP_TEST","enabled":true,"accessMode":"read-only","writable":false,"credentialMode":"stored","capabilities":{"st22Dumps":true,"stmsStatus":true,"se16Read":true,"readSource":true}},"PRD":{"env":"PRD","system":"PRD01","client":"400","baseUrl":"https://sap-prd.example.invalid:44300","user":"ABAP_PRD","enabled":true,"accessMode":"restricted","writable":false,"credentialMode":"stored","capabilities":{"st22Dumps":true,"stmsStatus":true,"se16Read":false,"readSource":false}}}}',
  ) as SettingsProfile;

const makeWs = (withDevData = false): NonNullable<SapViewSurfacePaneProps["workspace"]> => {
  const full = makeProfile();
  const { DEV_DATA: _devData, ...rest } = full.environments!;
  return {
    workspaceId: withDevData ? "ws-dev-data" : "ws-table",
    profile: { ...full, environments: withDevData ? full.environments : rest },
    transports: [],
  };
};

const makeClient = (fn?: (m: string, p?: Record<string, unknown>) => unknown): SapApiClient => ({
  environmentId: "env-gate",
  getHealth: vi.fn() as never,
  subscribeEvents: () => noop,
  request: ((m: string, p?: Record<string, unknown>) =>
    Promise.resolve(fn?.(m, p) ?? {})) as SapApiClient["request"],
});

const COLS = "MANDT MATNR ERSDA ERNAM MTART MATKL".split(" ");
const rowOf = (csv: string) => Object.fromEntries(COLS.map((k, i) => [k, csv.split(",")[i]]));
const DATA_DOC: TableViewDocument = {
  viewKind: "table",
  viewId: "tbl-mara",
  tableName: "MARA",
  title: "MARA — Данные материала",
  kind: "table",
  maxRows: 100,
  definition: {
    fields: COLS.map((f, i) => ({
      fieldname: f,
      datatype: "CHAR",
      leng: "18",
      domname: f,
      description: `Поле ${f}`,
      keyflag: i < 2 ? "X" : "",
    })),
  },
  data: {
    fields: COLS,
    rows: [
      rowOf("100,000000000000100001,20261201,DEV,FERT,01"),
      rowOf("100,000000000000100002,20261202,DEV,HALB,02"),
    ],
  },
};
const STRUCT_DOC: TableViewDocument = { ...DATA_DOC, viewId: "stru-mara", kind: "structure" };

const WU_FIXTURE = JSON.parse(
  '{"hits":[{"objectType":"CLAS","objectName":"ZCL_ORDER_SVC_DISPATCHER_EXT","evidenceStatus":"verified","snippets":[{"snippetStartLine":112,"lineNumber":115,"snippet":"METHOD validate.\\n  lo_svc->check_limit( ls-vbeln ).\\nENDMETHOD."},{"snippetStartLine":240,"lineNumber":243,"snippet":"METHOD release.\\n  zcl_order_svc=>check_limit( is-vbeln ).\\nENDMETHOD."}]},{"objectType":"PROG","objectName":"Z_ORDER_SETTLEMENT_REPORT_LONG","evidenceStatus":"verified","snippets":[{"snippetStartLine":40,"lineNumber":43,"snippet":"SELECT vbeln FROM vbak INTO TABLE @lt_orders."}]},{"objectType":"FUGR","objectName":"ZFM_ORDER_STOCK_RESERVATION","evidenceStatus":"source_unavailable","sourceReadError":"Недоступен","snippets":[{"snippet":null,"lineNumber":88,"snippetStartLine":null}]}]}',
) as WhereUsedResult;

const DUMPS_FIXTURE = JSON.parse(
  '{"available":true,"system":"DEV01","client":"100","date":"20261226","defaultUser":"ABAP_DEV","items":[{"id":"DUMP-A","date":"20261226","time":"101530","user":"ABAP_DEV","runtimeError":"RAISE_SHORTDUMP","exception":"CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG","program":"ZCL_ORDER_SVC==CP","objectType":"CLAS","objectName":"ZCL_ORDER_SVC","title":"RAISE_SHORTDUMP","summary":"dup1"},{"id":"DUMP-A","date":"20261226","time":"101530","user":"ABAP_DEV","runtimeError":"RAISE_SHORTDUMP","exception":"CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG","program":"ZCL_ORDER_SVC==CP","objectType":"CLAS","objectName":"ZCL_ORDER_SVC","title":"RAISE_SHORTDUMP","summary":"dup2"},{"id":"DUMP-B","date":"20261226","time":"101530","user":"ABAP_BATCH","runtimeError":"ITAB_LINE_NOT_FOUND","exception":"CX_SY_ITAB_LINE_NOT_FOUND","program":"Z_ORDER_SETTLEMENT_LONG","objectType":"PROG","objectName":"Z_ORDER_SETTLEMENT_LONG","title":"ITAB_LINE_NOT_FOUND","summary":"b"}]}',
) as SapDumpsListResult;

const DS_META = JSON.parse(
  `{"datasetId":"${DS_ID}","tableName":"MARA","title":"MARA","env":"DEV","primaryKey":["MANDT","MATNR","WERKS"],"rowCount":2,"truncated":false,"createdAt":"2026-12-26T00:00:00.000Z","schema":[{"name":"MANDT","label":"Мандант","sapType":"CLNT","sqliteType":"TEXT","length":3,"key":true},{"name":"MATNR","label":"Материал","sapType":"CHAR","sqliteType":"TEXT","length":18,"key":true},{"name":"WERKS","label":"Завод","sapType":"CHAR","sqliteType":"TEXT","length":4,"key":true},{"name":"MTART","label":"Тип","sapType":"CHAR","sqliteType":"TEXT","length":4,"key":false},{"name":"LABST","label":"Остаток","sapType":"QUAN","sqliteType":"REAL","length":13,"key":false},{"name":"MAKTX","label":"Наименование","sapType":"CHAR","sqliteType":"TEXT","length":40,"key":false}]}`,
) as SapDatasetMetadata;
const DS_ROWS = JSON.parse(
  '[{"MANDT":"100","MATNR":"00000000001004820","WERKS":"1000","MTART":"FERT","LABST":1420,"MAKTX":"Корпус"},{"MANDT":"100","MATNR":"00000000001004825","WERKS":"2000","MTART":"HALB","LABST":860,"MAKTX":"Вал"}]',
);

const surfacePane = (
  view: NonNullable<SapViewSurfacePaneProps["view"]>,
  client: SapApiClient,
  ws: NonNullable<SapViewSurfacePaneProps["workspace"]>,
  nav = makeNav(),
) => (
  <SapViewSurfacePane
    client={client}
    nav={nav}
    view={view}
    viewKey={view.viewKey}
    workspace={ws}
    workspaceId={ws.workspaceId}
  />
);

const tableTree = (
  doc: TableViewDocument,
  w: number,
  inline: boolean,
  client: SapApiClient,
  theme?: "light" | "dark",
  nav?: SapLaneNavigation,
  ws = makeWs(false),
) => {
  const vk = doc.kind === "structure" ? "table:MARA_S" : "table:MARA";
  const pane = box(
    w,
    480,
    surfacePane(
      { kind: "table", viewKey: vk, title: doc.title ?? doc.tableName, document: doc, revision: 1 },
      client,
      ws,
      nav,
    ),
  );
  return (
    <div
      className={theme}
      data-preview-panel-mode={inline ? "inline" : undefined}
      data-sap-panel-surface=""
    >
      {inline ? (
        <div className="flex min-h-0 flex-col" data-right-panel-surface-content>
          {pane}
        </div>
      ) : (
        pane
      )}
    </div>
  );
};

const PROFILE_HANDLERS = fnMap(
  "onBack onDeleteContour onDeleteProfile onDuplicate onError onFeedback onSetDefault onSnapshot",
) as unknown as Parameters<typeof SapProfileDetailScreen>[0];
const DIFF_PROPS = {
  ...fnMap(
    "onCompareBaseChange onExpandContextChange onExportPatch onFindOpenChange onLayoutChange onLineNumbersChange onNextHunk onOpenSource onPreviousHunk onQueryChange onRefresh onSidebarOpenChange onWrapChange",
  ),
  ...JSON.parse(
    '{"activeHunk":0,"busy":false,"canExpandContext":false,"canOpenSource":false,"canRefresh":false,"canToggleSidebar":false,"compareBase":"GIT","environmentTone":"dev","expandContext":false,"fileCount":1,"findOpen":false,"hunkCount":0,"layout":"unified","lineNumbers":true,"matchCount":0,"query":"","sidebarOpen":false,"title":"ZCL_ORDER_SERVICE","totalAdded":2,"totalDeleted":1,"wrap":false}',
  ),
} as Omit<Parameters<typeof SapDiffToolbar>[0], "compareEnvironments">;

describe("SAP UI Geometry, Toolbar & Console Hygiene Gate (#296, #233)", () => {
  it("WhereUsedPane, ST22 SapDumpsListPane, and Settings DEV_DATA01 pass at 380px & 510px in Light & Dark", async () => {
    const profile = makeProfile();
    const wuDoc: InspectorViewDocument = {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC_VALIDATOR",
      whereUsed: WU_FIXTURE,
    };
    const client = makeClient((m) => (m === "sap.dumps.list" ? DUMPS_FIXTURE : WU_FIXTURE));
    const snap = {
      ...JSON.parse(
        '{"revision":1,"timeoutSeconds":45,"agentMcp":true,"keyringAvailable":true,"defaultGit":{"projectId":"proj-sap-core","baseBranch":"main"},"legacyCount":0,"legacyError":null,"projects":[],"projectsTruncated":false,"protection":{"backend":"safeStorage","protected":true}}',
      ),
      profiles: [profile],
    } as SapSettingsSnapshot;

    for (const width of [380, 510] as const) {
      await page.viewport(Math.max(width + 40, 640), 900);
      for (const dark of [false, true] as const) {
        const tag = `${width}px ${dark ? "dark" : "light"}`;
        using ctx = useGateContext("takt-classic", dark);

        await using wu = await render(
          box(
            width,
            720,
            <SapInspectorPane
              client={client}
              document={wuDoc}
              nav={makeNav()}
              workspaceId="ws-wu"
            />,
          ),
        );
        await vi.waitFor(() =>
          expect(qa(wu.container, '[data-slot="where-used-group"]').length).toBe(3),
        );
        assertGeometry(wu.container.firstElementChild as HTMLElement, ctx, `WU ${tag}`);

        await using st22 = await render(
          box(
            width,
            720,
            <SapDumpsListPane
              client={client}
              initialDate="20261226"
              initialResult={DUMPS_FIXTURE}
              nav={makeNav()}
              profile={profile}
              workspaceId="ws-d"
            />,
          ),
        );
        await vi.waitFor(() =>
          expect(st22.container.textContent).toContain(
            "CX_SY_OPEN_SQL_DB_CONSTRAINT_VIOLATION_LONG",
          ),
        );
        assertGeometry(st22.container.firstElementChild as HTMLElement, ctx, `ST22 ${tag}`, {
          inputs: [
            q<HTMLInputElement>(
              st22.container,
              'input[aria-label="Фильтр по программе или объекту"]',
            ),
            q<HTMLInputElement>(st22.container, 'input[aria-label="Фильтр по пользователю"]'),
          ],
        });

        await using cfg = await render(
          box(
            width,
            840,
            <SapProfileDetailScreen
              {...PROFILE_HANDLERS}
              client={client}
              credentialPolicy="allowed"
              defaultGit={snap.defaultGit}
              disabled={false}
              profile={profile}
              savingEnv={null}
              snapshot={snap}
              storedAllowed
            />,
            true,
          ),
        );
        let devIn!: HTMLInputElement;
        await vi.waitFor(() => {
          devIn = qa<HTMLInputElement>(cfg.container, "input").find(
            (i) => i.value === "DEV_DATA01",
          )!;
          expect(devIn).toBeDefined();
        });
        assertGeometry(cfg.container.firstElementChild as HTMLElement, ctx, `Settings ${tag}`, {
          inputs: [devIn],
        });
        for (const contour of qa(cfg.container, '[data-slot="sap-profile-contour"]')) {
          expect(contour.scrollWidth, `Settings ${tag}: contour`).toBeLessThanOrEqual(
            contour.clientWidth + 1,
          );
        }
      }
    }
  });

  it("SapObjectActionMenu, SapDataExplorer, and SapPrWorkspace pass geometry & hygiene in Light & Dark", async () => {
    await page.viewport(560, 860);
    const dsClient = makeClient((m, p) =>
      m === "sap.dataset.meta"
        ? DS_META
        : m === "sap.dataset.page"
          ? {
              ...JSON.parse(
                '{"table":"MARA","env":"DEV","offset":0,"limit":50,"totalRows":2,"totalFiltered":2,"elapsedMs":2}',
              ),
              datasetId: p?.datasetId,
              columns: DS_META.schema,
              rows: DS_ROWS,
            }
          : m === "sap.dataset.distinct"
            ? {
                ...JSON.parse(
                  '{"values":[{"value":"1000","count":1}],"totalDistinct":1,"truncated":false,"elapsedMs":2}',
                ),
                datasetId: p?.datasetId,
                field: p?.field,
              }
            : {},
    );
    const pr = JSON.parse(
      '{"id":"pr-296","number":296,"repository":"sap-pr/dev-main","workspaceId":"ws-296","profileId":"prof-gate-erp","ownerThreadId":"thr-296","baseEnv":"DEV","title":"Проверка лимита в ZCL_ORDER_SVC","body":"Gate","state":"open","resolvedTransport":"DEVK900101","author":{"kind":"user","name":"Разработчик","login":"abap_dev"},"additions":14,"deletions":3,"changedFiles":1,"headCommitOid":"bbbbbbb2222222","commits":[{"oid":"bbbbbbb2222222","seq":1,"title":"Update","additions":14,"deletions":3,"changedFiles":1}],"checks":[{"id":"syntax","kind":"syntax","status":"success"}],"comments":[{"id":"c1","kind":"issue-comment","author":{"kind":"user","name":"Ревьюер"},"body":"OK","createdAt":"2026-12-26T00:00:00.000Z","replyToCommentId":null}],"reviewThreads":[],"createdAt":"2026-12-26T00:00:00.000Z","updatedAt":"2026-12-26T00:10:00.000Z"}',
    ) as SapPullRequest;
    const bannerPr: SapPullRequest = {
      ...pr,
      checks: [{ id: "syntax", kind: "syntax", status: "failure", summary: "Ошибка" }],
    };
    const diff = {
      prId: pr.id,
      prNumber: pr.number,
      patch:
        "diff --git a/src/z.abap b/src/z.abap\n--- a/src/z.abap\n+++ b/src/z.abap\n@@ -1 +1 @@\n-a.\n+b.\n",
    };
    const atc = {
      summary: { p1: 0, p2: 1, p3: 0, total: 1 },
      variant: "DEFAULT",
      scope: { kind: "object" as const, objectType: "CLAS", objectName: "ZCL_ORDER_SVC" },
      env: "DEV" as const,
      findings: [],
    };
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-gate-pr" });
    const host = createTestSapHost({
      environment: {
        environmentId: "env-gate-pr",
        availability: "enabled",
        isConnected: true,
        readConnection: () => ({ environmentId: "env-gate-pr", httpBaseUrl: "" }),
        createClient: () => makeClient(),
        hasOperateScope: () => true,
      },
    });
    const menuGroups = [
      {
        id: "p",
        label: "Действия",
        items: [
          { id: "c", label: "Вставить в чат", icon: MessageSquarePlusIcon, onSelect: noop },
          { id: "s", label: "Открыть исходный код", icon: CodeIcon, onSelect: noop },
          { id: "w", label: "Где используется", icon: SearchIcon, onSelect: noop },
        ],
      },
    ];

    for (const dark of [false, true] as const) {
      const m = dark ? "dark" : "light";
      clearDatasetColumnPrefs(DS_ID);
      using ctx = useGateContext("takt-classic", dark);

      await using menu = await render(
        <div className="flex h-[240px] w-[380px] items-start justify-end bg-background p-4 text-foreground">
          <SapObjectActionMenu
            groups={menuGroups}
            objectType="CLAS"
            open
            subtitle="Пакет ZORDER_CORE"
            title="ZCL_ORDER_SVC"
          />
        </div>,
      );
      await vi.waitFor(() =>
        expect(
          document.querySelector('[data-slot="sap-object-action-menu"]')?.textContent,
        ).toContain("Открыть исходный код"),
      );
      const pop = q(document, '[data-slot="sap-object-action-menu"]');
      assertGeometry(menu.container.firstElementChild as HTMLElement, ctx, `Menu ${m}`, {
        roots: [pop],
        buttons: qa(pop, "button"),
      });

      await using ds = await render(
        box(510, 680, <SapDataExplorer client={dsClient} datasetId={DS_ID} surface="panel" />),
      );
      await vi.waitFor(() =>
        expect(qa(ds.container, '[data-slot="dataset-grid-row"]').length).toBe(2),
      );
      expect(
        q(ds.container, '[data-slot="dataset-toolbar"]').getBoundingClientRect().bottom,
      ).toBeLessThanOrEqual(q(ds.container, "thead").getBoundingClientRect().top + 1);
      assertGeometry(ds.container.firstElementChild as HTMLElement, ctx, `DS ${m}`);

      await using prScr = await renderRaw(
        <TooltipProvider>
          <SapHostProvider value={host}>
            <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
              {box(
                510,
                780,
                <>
                  <SapPrMergeStatusBanner onRecheck={noop} pr={bannerPr} />
                  <div className="flex min-h-0 flex-1 flex-col">
                    <SapPrWorkspace
                      environmentId="env-gate-pr"
                      initialAtcResult={atc}
                      initialDiff={diff}
                      initialTab="summary"
                      onBack={noop}
                      prNumber={pr.number}
                      repository={pr.repository!}
                      workspaceId={pr.workspaceId}
                    />
                  </div>
                </>,
              )}
            </SapCodeThemeProvider>
          </SapHostProvider>
        </TooltipProvider>,
      );
      await vi.waitFor(() =>
        expect(
          prScr.container.querySelector('[data-slot="sap-pr-merge-status-banner"]'),
        ).not.toBeNull(),
      );
      assertGeometry(prScr.container.firstElementChild as HTMLElement, ctx, `PR ${m}`);
    }
    clearDatasetColumnPrefs(DS_ID);
  });

  it("SE16 SapTablePane toolbar/thead geometry, column init, and DEV_DATA across SE16/ST22/Diff/Inspector (#233)", async () => {
    await page.viewport(1280, 900);
    const profiles = JSON.parse(
      '[{"id":"prof-gate-erp","label":"ERP DEV","system":"DEV01","client":"100","baseUrl":"https://sap-dev.example.invalid","verification":"verified"},{"id":"prof-gate-test","label":"ERP TEST","system":"TEST01","client":"200","baseUrl":"https://sap-test.example.invalid","verification":"verified"}]',
    );
    const maraResp = {
      viewKind: "table",
      tableName: "MARA",
      kind: "table",
      data: DATA_DOC.data,
      tooLarge: false,
    };
    const tableClient = makeClient((m) =>
      m === "sap.table.data" ? maraResp : m === "sap.settings" ? { profiles } : {},
    );
    const nav = makeNav(true);

    // 1. Multi-width + Light/Dark + TEST strip + Структура + Columns popover
    await using tbl = await render(tableTree(DATA_DOC, 560, true, tableClient, undefined, nav));
    await expect.element(q(tbl.container, '[data-slot="sap-read-profile-switcher"]')).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      for (const w of [380, 540, 560, 600, 620, 1200] as const) {
        await tbl.rerender(tableTree(DATA_DOC, w, true, tableClient, theme, nav));
        assertTableToolbar(tbl.container, w, "data", true, true);
      }
    }
    for (const [w, inline, mode] of [
      [360, true, "data"],
      [420, false, "struct"],
      [1200, true, "data"],
    ] as const) {
      await tbl.rerender(
        tableTree(mode === "struct" ? STRUCT_DOC : DATA_DOC, w, inline, tableClient),
      );
      assertTableToolbar(tbl.container, w, mode);
    }
    await tbl.rerender(tableTree(DATA_DOC, 420, true, tableClient, "dark"));
    await userEvent.click(q<HTMLButtonElement>(tbl.container, '[data-env-option="TEST"]'));
    await expect.element(q(tbl.container, '[data-slot="sap-table-env-status"]')).toBeVisible();
    assertTableToolbar(tbl.container, 420, "data");
    await userEvent.click(byText(tbl.container, "Структура"));
    assertTableToolbar(tbl.container, 420, "struct");
    await userEvent.click(
      q<HTMLButtonElement>(tbl.container, '[data-slot="columns-popover-trigger"]'),
    );
    const locked = q<HTMLInputElement>(
      document,
      '[data-column-option="fieldname"] input[type="checkbox"]',
    );
    expect(locked.checked && locked.disabled).toBe(true);
    await userEvent.click(q(document, '[data-column-option="domname"]'));
    expect(tbl.container.querySelector("thead")?.textContent).not.toContain("Домен");
    await userEvent.keyboard("{Escape}");
    expect(document.querySelector('[data-slot="columns-popover-menu"]')).toBeNull();

    // 2. SE16 default column init on Выполнить + async definition preserving user selection
    const t000Fields = "MANDT MTEXT ORT01 MWAER ADRNR".split(" ").map((fieldname, i) => ({
      fieldname,
      datatype: "CHAR",
      leng: "10",
      keyflag: i === 0 ? "X" : "",
      description: fieldname,
    }));
    const emptyT000 = JSON.parse(
      '{"viewKind":"table","viewId":"t000","tableName":"T000","kind":"table","maxRows":100}',
    ) as TableViewDocument;
    const t000Resp = {
      ...emptyT000,
      definition: { fields: t000Fields },
      data: {
        fields: t000Fields.map((f) => f.fieldname),
        rows: [
          JSON.parse(
            '{"MANDT":"000","MTEXT":"SAP AG","ORT01":"Walldorf","MWAER":"EUR","ADRNR":"01"}',
          ),
        ],
      },
      tooLarge: false,
    };
    const t000Client = makeClient((m) =>
      m === "sap.view.queryTable" || m === "sap.table.data" ? t000Resp : {},
    );
    const ws0 = makeWs(false);
    function AsyncHarness() {
      const [doc, setDoc] = useState<TableViewDocument>(emptyT000);
      return box(
        720,
        640,
        <>
          <button
            onClick={() => setDoc({ ...emptyT000, definition: { fields: t000Fields } })}
            type="button"
          >
            load-def
          </button>
          {surfacePane(
            { kind: "table", viewKey: "table:T000", title: "T000", document: doc, revision: 1 },
            t000Client,
            ws0,
          )}
        </>,
      );
    }
    await using execScr = await render(<AsyncHarness />);
    const trig = q<HTMLButtonElement>(execScr.container, '[data-slot="columns-popover-trigger"]');
    expect(trig.getAttribute("aria-label")).toBe("Колонки (0)");
    await userEvent.click(byText(execScr.container, "Выполнить"));
    await expect.element(q(execScr.container, "tbody tr")).toBeVisible();
    expect(
      trig.getAttribute("aria-label") === "Колонки (5)" &&
        execScr.container.querySelector("tbody")?.textContent?.includes("Walldorf"),
    ).toBe(true);
    await userEvent.click(trig);
    await userEvent.click(q(document, '[data-column-option="ORT01"]'));
    await userEvent.keyboard("{Escape}");
    expect(trig.getAttribute("aria-label")).toBe("Колонки (4)");
    await userEvent.click(byText(execScr.container, "load-def"));
    expect(
      trig.getAttribute("aria-label") === "Колонки (4)" &&
        !execScr.container.querySelector("thead")?.textContent?.includes("ORT01"),
    ).toBe(true);

    // 3. DEV_DATA: SE16 & ST22 default to DEV-D; Diff & Inspector hide DEV-D
    const wsD = makeWs(true);
    const tableEnvs: unknown[] = [];
    const dumpReqs: Array<Record<string, unknown>> = [];
    const devDClient = makeClient((m, p) => {
      if (m === "sap.table.data") {
        tableEnvs.push(p?.targetEnv);
        return maraResp;
      }
      if (m === "sap.dumps.list") {
        dumpReqs.push(p ?? {});
        return JSON.parse(
          '{"available":true,"system":"DEV01","client":"200","defaultUser":"","date":"20261225","items":[]}',
        );
      }
      return {};
    });
    await using se16 = await render(
      tableTree(DATA_DOC, 360, true, devDClient, undefined, undefined, wsD),
    );
    const pill = q<HTMLButtonElement>(se16.container, '[data-env-option="DEV_DATA"]');
    expect(pill.getAttribute("data-active") === "true" && pill.textContent === "DEV-D").toBe(true);
    expect(se16.container.querySelector('[data-slot="sap-table-env-status"]')).toBeNull();
    for (const [tid, dark] of [
      ["takt-classic", false],
      ["takt-classic", true],
      ["system", false],
    ] as const) {
      using _t = useGateContext(tid, dark);
      for (const w of [360, 420, 1200] as const) {
        await se16.rerender(
          tableTree(DATA_DOC, w, true, devDClient, dark ? "dark" : "light", undefined, wsD),
        );
        assertTableToolbar(se16.container, w, "data");
      }
    }
    await userEvent.click(byText(se16.container, "Выполнить"));
    expect(tableEnvs).toContain("DEV_DATA");

    useSapStore.getState().setActiveWorkspace(wsD.workspaceId);
    useSapStore.setState((s) => ({
      byWorkspaceId: {
        ...s.byWorkspaceId,
        [wsD.workspaceId]: { ...s.byWorkspaceId[wsD.workspaceId]!, workspace: wsD },
      },
    }));
    try {
      const clsDoc = {
        viewKind: "class" as const,
        objectType: "CLAS" as const,
        objectName: "ZCL_ORDER_SERVICE",
        overview: { name: "ZCL_ORDER_SERVICE", methods: [] },
      };
      await using combo = await render(
        <div className="flex w-[360px] flex-col gap-4 bg-background text-foreground">
          {box(
            360,
            320,
            surfacePane(
              { kind: "dumpsList", viewKey: "dumps", title: "ST22", revision: 1 },
              devDClient,
              wsD,
            ),
          )}
          <SapDiffToolbar {...DIFF_PROPS} compareEnvironments={wsD.profile.environments} />
          {box(
            360,
            280,
            surfacePane(
              {
                kind: "inspector",
                viewKey: "class:CLAS:ZCL_ORDER_SERVICE",
                title: "ZCL_ORDER_SERVICE",
                document: clsDoc,
                revision: 1,
              },
              devDClient,
              wsD,
            ),
          )}
        </div>,
      );
      const st22 = q(combo.container, '[data-slot="sap-dumps-list-pane"]');
      expect(st22.querySelector('[data-env-option="DEV_DATA"]')?.getAttribute("data-active")).toBe(
        "true",
      );
      expect(
        st22.querySelector('[data-slot="sap-target-badge"]') ??
          st22.querySelector('[data-slot="sap-dumps-env-status"]'),
      ).toBeNull();
      expect(
        st22.scrollWidth <= st22.clientWidth + 1 &&
          dumpReqs.some((r) => r.targetEnv === "DEV_DATA"),
      ).toBe(true);

      const diffTb = q(combo.container, '[data-slot="sap-diff-toolbar"]');
      expect(
        !diffTb.querySelector('[data-env-option="DEV_DATA"]') &&
          !diffTb.textContent?.includes("DEV-D"),
      ).toBe(true);

      const chip = q<HTMLButtonElement>(combo.container, '[data-slot="sap-env-chip"]');
      expect(chip.getAttribute("data-env")).toBe("DEV");
      await userEvent.click(chip);
      const menu = document.querySelector<HTMLElement>('[data-slot="sap-env-chip-menu"]');
      expect(
        menu &&
          !menu.querySelector('[data-env-option="DEV_DATA"]') &&
          !menu.textContent?.includes("DEV-D"),
      ).toBe(true);
      await userEvent.keyboard("{Escape}");
    } finally {
      useSapStore.getState().disposeWorkspace(wsD.workspaceId);
    }
  });
});
