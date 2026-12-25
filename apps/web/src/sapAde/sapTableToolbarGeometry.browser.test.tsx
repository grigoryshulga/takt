import type { SapApiClient } from "@sap-ade/ui/api-client";
import { SapDiffToolbar } from "@sap-ade/ui/diff";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type { TableViewDocument } from "@sap-ade/ui/models";
import { SapViewSurfacePane, type SapViewSurfacePaneProps } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw } from "../../test/render";

import { TooltipProvider } from "../components/ui/tooltip";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(<T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

function stubClient(options?: { readonly multiProfile?: boolean | undefined }): SapApiClient {
  const getHealth: SapApiClient["getHealth"] = () =>
    Promise.reject(new Error("RPC getHealth is unavailable in geometry test"));
  const request = ((method: string) => {
    if (method === "sap.table.data") {
      return Promise.resolve({
        viewKind: "table",
        tableName: "MARA",
        kind: "table",
        data: dataDocument.data,
        tooLarge: false,
      });
    }
    if (options?.multiProfile && method === "sap.attachmentOptions") {
      return Promise.resolve({
        profiles: [
          {
            id: "prof-erp",
            label: "SAP ERP DEV",
            system: "S4D",
            client: "100",
            baseUrl: "https://sap-dev.local",
            verification: "verified",
          },
          {
            id: "prof-erp-test",
            label: "SAP ERP TEST",
            system: "S4T",
            client: "200",
            baseUrl: "https://sap-test.local",
            verification: "verified",
          },
        ],
      });
    }
    return Promise.reject(new Error(`RPC ${method} is unavailable in geometry test`));
  }) as SapApiClient["request"];
  return {
    environmentId: "test",
    getHealth,
    request,
    subscribeEvents: () => () => {},
  };
}

function stubNav(options?: { readonly withHistory?: boolean | undefined }): SapLaneNavigation {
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
    ...(options?.withHistory
      ? {
          canNavigateBack: true,
          canNavigateForward: false,
          navigateHistoryBack: noop,
          navigateHistoryForward: noop,
        }
      : {}),
  };
}

const testWorkspace: NonNullable<SapViewSurfacePaneProps["workspace"]> = {
  workspaceId: "ws-table-geometry",
  profile: {
    id: "prof-erp",
    label: "ERP",
    system: "S4D",
    client: "100",
    environments: {
      DEV: {
        env: "DEV",
        system: "S4D",
        client: "100",
        baseUrl: "https://sap-dev.local",
        enabled: true,
        accessMode: "read-write",
        writable: true,
        credentialMode: "stored",
        capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
      },
      TEST: {
        env: "TEST",
        system: "S4T",
        client: "200",
        baseUrl: "https://sap-test.local",
        enabled: true,
        accessMode: "read-only",
        writable: false,
        credentialMode: "stored",
        capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
      },
      PRD: {
        env: "PRD",
        system: "S4P",
        client: "300",
        baseUrl: "https://sap-prd.local",
        enabled: true,
        accessMode: "restricted",
        writable: false,
        credentialMode: "stored",
        capabilities: { st22Dumps: true, stmsStatus: true, se16Read: false, readSource: false },
      },
    },
  },
  transports: [],
};

const sampleColumns = ["MANDT", "MATNR", "ERSDA", "ERNAM", "MTART", "MATKL"] as const;

const dataDocument: TableViewDocument = {
  viewKind: "table",
  viewId: "tbl-mara",
  tableName: "MARA",
  title: "MARA — Общие данные материала",
  kind: "table",
  maxRows: 100,
  definition: {
    fields: sampleColumns.map((fieldname, idx) => ({
      fieldname,
      datatype: "CHAR",
      leng: "18",
      domname: fieldname,
      description: `Поле ${fieldname}`,
      keyflag: idx < 2 ? "X" : "",
    })),
  },
  data: {
    fields: [...sampleColumns],
    rows: [
      {
        MANDT: "100",
        MATNR: "000000000000100001",
        ERSDA: "20261201",
        ERNAM: "DEVELOPER",
        MTART: "FERT",
        MATKL: "01",
      },
      {
        MANDT: "100",
        MATNR: "000000000000100002",
        ERSDA: "20261202",
        ERNAM: "DEVELOPER",
        MTART: "HALB",
        MATKL: "02",
      },
    ],
  },
};

const structureDocument: TableViewDocument = {
  ...dataDocument,
  viewId: "stru-mara",
  kind: "structure",
};

const WIDTH_CLASS_BY_PX = {
  360: "w-[360px]",
  380: "w-[380px]",
  420: "w-[420px]",
  540: "w-[540px]",
  560: "w-[560px]",
  600: "w-[600px]",
  620: "w-[620px]",
  640: "w-[640px]",
  960: "w-[960px]",
  1200: "w-[1200px]",
} as const;

type TestWidth = keyof typeof WIDTH_CLASS_BY_PX;

interface GeometryBounds {
  readonly toolbarRect: DOMRect;
  readonly tableHeaderRect: DOMRect;
  readonly firstRowRect: DOMRect;
}

interface MeasuredControl {
  readonly label: string;
  readonly rect: DOMRect;
}

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  const epsilon = 1;
  return (
    a.left < b.right - epsilon &&
    a.right > b.left + epsilon &&
    a.top < b.bottom - epsilon &&
    a.bottom > b.top + epsilon
  );
}

function isRendered(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function queryControlByText(root: HTMLElement, text: string): HTMLElement {
  const controls = Array.from(root.querySelectorAll<HTMLElement>("button, span"));
  const found = controls.find((el) => el.textContent?.trim() === text && isRendered(el));
  if (!found) {
    throw new Error(`Control with text "${text}" was not found or is hidden`);
  }
  return found;
}

function assertControlInsideToolbar(
  control: HTMLElement | null,
  label: string,
  bounds: GeometryBounds,
): MeasuredControl {
  expect(control, `${label} should exist`).not.toBeNull();
  expect(isRendered(control!), `${label} should be visible`).toBe(true);
  const rect = control!.getBoundingClientRect();
  expect(rect.left, `${label} left >= toolbar.left`).toBeGreaterThanOrEqual(
    bounds.toolbarRect.left - 1,
  );
  expect(rect.right, `${label} right <= toolbar.right`).toBeLessThanOrEqual(
    bounds.toolbarRect.right + 1,
  );
  expect(rect.top, `${label} top >= toolbar.top`).toBeGreaterThanOrEqual(
    bounds.toolbarRect.top - 1,
  );
  expect(rect.bottom, `${label} bottom <= toolbar.bottom`).toBeLessThanOrEqual(
    bounds.toolbarRect.bottom + 1,
  );
  expect(rectsIntersect(rect, bounds.tableHeaderRect), `${label} must not overlap thead`).toBe(
    false,
  );
  expect(
    rectsIntersect(rect, bounds.firstRowRect),
    `${label} must not overlap first tbody row`,
  ).toBe(false);
  return { label, rect };
}

function assertControlsNonOverlapping(items: readonly MeasuredControl[]) {
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      expect(rectsIntersect(a.rect, b.rect), `${a.label} must not overlap ${b.label}`).toBe(false);
    }
  }
}

function assertToolbarGeometry(
  container: HTMLElement,
  expectedWidth: number,
  mode: "data" | "struct",
  options?: {
    readonly expectHistoryControls?: boolean;
    readonly expectReadProfileSwitcher?: boolean;
  },
) {
  const toolbar = container.querySelector<HTMLElement>('[data-slot="sap-table-header"]');
  const thead = container.querySelector<HTMLElement>("thead");
  const firstRow = container.querySelector<HTMLElement>("tbody tr");

  expect(toolbar).not.toBeNull();
  expect(thead).not.toBeNull();
  expect(firstRow).not.toBeNull();

  const bounds: GeometryBounds = {
    toolbarRect: toolbar!.getBoundingClientRect(),
    tableHeaderRect: thead!.getBoundingClientRect(),
    firstRowRect: firstRow!.getBoundingClientRect(),
  };

  expect(bounds.toolbarRect.width).toBeCloseTo(expectedWidth, 1);
  expect(bounds.toolbarRect.bottom).toBeLessThanOrEqual(bounds.tableHeaderRect.top + 1);
  expect(bounds.tableHeaderRect.bottom).toBeLessThanOrEqual(bounds.firstRowRect.top + 1);

  const envStatus = container.querySelector<HTMLElement>('[data-slot="sap-table-env-status"]');
  if (envStatus && isRendered(envStatus)) {
    const statusRect = envStatus.getBoundingClientRect();
    expect(bounds.toolbarRect.bottom).toBeLessThanOrEqual(statusRect.top + 1);
    expect(statusRect.bottom).toBeLessThanOrEqual(bounds.tableHeaderRect.top + 1);
  }

  const tabs = toolbar!.querySelector<HTMLElement>('[data-slot="sap-tabs"]');
  const envSwitcher = toolbar!.querySelector<HTMLElement>('[data-slot="sap-env-switcher"]');
  const topRow = toolbar!.firstElementChild as HTMLElement | null;
  const identityGroup = topRow?.firstElementChild as HTMLElement | null;
  const actionsGroup = topRow?.lastElementChild as HTMLElement | null;
  expect(identityGroup, "identity group should exist").not.toBeNull();
  expect(actionsGroup, "actions group should exist").not.toBeNull();
  expect(
    rectsIntersect(identityGroup!.getBoundingClientRect(), actionsGroup!.getBoundingClientRect()),
    "identity group must not overlap actions group",
  ).toBe(false);

  const objectIcon = identityGroup
    ? ((Array.from(identityGroup.children).find(
        (child) => child.tagName.toLowerCase() === "svg",
      ) as HTMLElement | undefined) ?? null)
    : null;
  const titleSpan = identityGroup
    ? ((Array.from(identityGroup.children).find(
        (child) => child.tagName.toLowerCase() === "span" && child.textContent?.trim(),
      ) as HTMLElement | undefined) ?? null)
    : null;

  const checked: MeasuredControl[] = [
    assertControlInsideToolbar(objectIcon, "SapObjectIcon", bounds),
    assertControlInsideToolbar(titleSpan, "TableTitle", bounds),
    assertControlInsideToolbar(tabs, "SapTabs", bounds),
    assertControlInsideToolbar(queryControlByText(toolbar!, "CSV"), "CSV", bounds),
    assertControlInsideToolbar(queryControlByText(toolbar!, "JSON"), "JSON", bounds),
    assertControlInsideToolbar(envSwitcher, "SapEnvSwitcher", bounds),
  ];

  const identityRect = identityGroup!.getBoundingClientRect();
  expect(
    objectIcon!.getBoundingClientRect().right,
    "SapObjectIcon must stay inside identity group",
  ).toBeLessThanOrEqual(identityRect.right + 1);

  const historyControls = toolbar!.querySelector<HTMLElement>(
    '[data-slot="sap-nav-history-controls"]',
  );
  if (options?.expectHistoryControls || historyControls) {
    const measuredHistory = assertControlInsideToolbar(
      historyControls,
      "SapNavigationHistoryControls",
      bounds,
    );
    expect(
      measuredHistory.rect.right,
      "SapNavigationHistoryControls must stay inside identity group",
    ).toBeLessThanOrEqual(identityRect.right + 1);
    checked.push(measuredHistory);
  }

  const readProfileSwitcher = toolbar!.querySelector<HTMLElement>(
    '[data-slot="sap-read-profile-switcher"]',
  );
  if (options?.expectReadProfileSwitcher || readProfileSwitcher) {
    checked.push(assertControlInsideToolbar(readProfileSwitcher, "SapReadProfileSwitcher", bounds));
  }

  for (const env of ["DEV", "TEST", "PRD"] as const) {
    assertControlInsideToolbar(
      toolbar!.querySelector<HTMLElement>(`[data-env-option="${env}"]`),
      env,
      bounds,
    );
  }

  if (mode === "data") {
    checked.push(
      assertControlInsideToolbar(
        toolbar!.querySelector<HTMLElement>('[aria-label="WHERE условие"]'),
        "WHERE",
        bounds,
      ),
      assertControlInsideToolbar(
        toolbar!.querySelector<HTMLElement>('[aria-label="Фильтр строк"]'),
        "Фильтр строк",
        bounds,
      ),
      assertControlInsideToolbar(
        toolbar!.querySelector<HTMLElement>('[aria-label="Лимит строк"]'),
        "Лимит строк",
        bounds,
      ),
      assertControlInsideToolbar(queryControlByText(toolbar!, "Выполнить"), "Выполнить", bounds),
      assertControlInsideToolbar(queryControlByText(toolbar!, "Колонки"), "Колонки", bounds),
      assertControlInsideToolbar(
        toolbar!.querySelector<HTMLElement>('[aria-label="Обновить выборку"]'),
        "Обновить выборку",
        bounds,
      ),
    );
  } else {
    checked.push(
      assertControlInsideToolbar(
        toolbar!.querySelector<HTMLElement>('[aria-label="Фильтр полей"]'),
        "Фильтр полей",
        bounds,
      ),
      assertControlInsideToolbar(queryControlByText(toolbar!, "Колонки"), "Колонки", bounds),
    );
  }

  assertControlsNonOverlapping(checked);

  const rows = Array.from(container.querySelectorAll<HTMLElement>("tbody tr"));
  if (rows.length > 1) {
    const firstHeight = rows[0]!.getBoundingClientRect().height;
    for (const row of rows.slice(1)) {
      expect(row.getBoundingClientRect().height).toBeCloseTo(firstHeight, 0.5);
    }
  }
  expect(container.querySelector('[data-slot="sap-key-glyph"]')).not.toBeNull();
  expect(container.querySelector('[data-slot="column-resize-handle"]')).not.toBeNull();

  const headers = Array.from(container.querySelectorAll<HTMLElement>("thead th"));
  expect(headers.length).toBeGreaterThan(0);
  const lastHeader = headers[headers.length - 1]!;
  expect(lastHeader.getBoundingClientRect().width).toBeGreaterThanOrEqual(100);
}

function buildTablePaneTree(options: {
  readonly document: TableViewDocument;
  readonly width: TestWidth;
  readonly inlineMode: boolean;
  readonly theme?: "light" | "dark";
  readonly client?: SapApiClient;
  readonly nav?: SapLaneNavigation;
}) {
  const viewKey = options.document.kind === "structure" ? "table:MARA_S" : "table:MARA";
  const paneNode = (
    <div
      className={`${WIDTH_CLASS_BY_PX[options.width]} flex h-[480px] flex-col bg-background text-foreground`}
    >
      <SapViewSurfacePane
        client={options.client ?? stubClient()}
        nav={options.nav ?? stubNav()}
        view={{
          kind: "table",
          viewKey,
          title: options.document.title ?? options.document.tableName,
          document: options.document,
          revision: 1,
        }}
        viewKey={viewKey}
        workspace={testWorkspace}
        workspaceId={testWorkspace.workspaceId}
      />
    </div>
  );

  return (
    <TooltipProvider>
      {options.inlineMode ? (
        <div className={options.theme} data-preview-panel-mode="inline" data-sap-panel-surface="">
          <div className="flex min-h-0 flex-col" data-right-panel-surface-content>
            {paneNode}
          </div>
        </div>
      ) : (
        <div className={options.theme} data-sap-panel-surface="">
          {paneNode}
        </div>
      )}
    </TooltipProvider>
  );
}

function renderTablePane(options: {
  readonly document: TableViewDocument;
  readonly width: TestWidth;
  readonly inlineMode: boolean;
  readonly theme?: "light" | "dark";
  readonly client?: SapApiClient;
  readonly nav?: SapLaneNavigation;
}) {
  return render(buildTablePaneTree(options));
}

describe("SapTablePane toolbar Chromium geometry", () => {
  it("never overlaps SapObjectIcon, navigation history, SapEnvSwitcher, or SapReadProfileSwitcher across narrow and desktop widths", async () => {
    const client = stubClient({ multiProfile: true });
    const nav = stubNav({ withHistory: true });
    const widths: readonly TestWidth[] = [380, 540, 560, 600, 620, 1200];

    await using screen = await renderTablePane({
      document: dataDocument,
      width: 560,
      inlineMode: true,
      client,
      nav,
    });

    await expect
      .element(
        screen.container.querySelector<HTMLElement>('[data-slot="sap-read-profile-switcher"]')!,
      )
      .toBeVisible();

    for (const theme of ["light", "dark"] as const) {
      for (const width of widths) {
        await screen.rerender(
          buildTablePaneTree({
            document: dataDocument,
            width,
            inlineMode: true,
            theme,
            client,
            nav,
          }),
        );
        assertToolbarGeometry(screen.container, width, "data", {
          expectHistoryControls: true,
          expectReadProfileSwitcher: true,
        });
      }
    }
  });
  it("keeps toolbar above thead/tbody without clipping at 360px, 420px, and 1200px in a single mount", async () => {
    const cases = [
      { inlineMode: true, mode: "data" as const, width: 360 as const },
      { inlineMode: false, mode: "struct" as const, width: 420 as const },
      { inlineMode: true, mode: "data" as const, width: 1200 as const },
    ];

    await using screen = await renderTablePane({
      document: dataDocument,
      width: 360,
      inlineMode: true,
    });

    for (const { inlineMode, mode, width } of cases) {
      await screen.rerender(
        buildTablePaneTree({
          document: mode === "struct" ? structureDocument : dataDocument,
          width,
          inlineMode,
        }),
      );
      assertToolbarGeometry(screen.container, width, mode);
    }
  });

  it("preserves geometry in dark theme, after switching to TEST strip, and after toggling Структура tab", async () => {
    await using screen = await renderTablePane({
      document: dataDocument,
      width: 420,
      inlineMode: true,
      theme: "dark",
    });

    assertToolbarGeometry(screen.container, 420, "data");

    const testEnvButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-env-option="TEST"]',
    );
    expect(testEnvButton).not.toBeNull();
    await userEvent.click(testEnvButton!);
    await expect
      .element(screen.container.querySelector<HTMLElement>('[data-slot="sap-table-env-status"]')!)
      .toBeVisible();
    assertToolbarGeometry(screen.container, 420, "data");

    const structTab = queryControlByText(screen.container, "Структура");
    await userEvent.click(structTab);
    assertToolbarGeometry(screen.container, 420, "struct");

    const columnsTrigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="columns-popover-trigger"]',
    );
    expect(columnsTrigger).not.toBeNull();
    await userEvent.click(columnsTrigger!);
    const lockedInput = document.querySelector<HTMLInputElement>(
      '[data-column-option="fieldname"] input[type="checkbox"]',
    );
    expect(lockedInput).not.toBeNull();
    expect(lockedInput!.checked).toBe(true);
    expect(lockedInput!.disabled).toBe(true);
    const domainOption = document.querySelector<HTMLElement>('[data-column-option="domname"]');
    expect(domainOption).not.toBeNull();
    await userEvent.click(domainOption!);
    expect(screen.container.querySelector("thead")?.textContent).not.toContain("Домен");
    await userEvent.keyboard("{Escape}");
    expect(document.querySelector('[data-slot="columns-popover-menu"]')).toBeNull();
  });
});

describe("SapTablePane SE16 default column initialization", () => {
  const t000Fields = [
    { fieldname: "MANDT", datatype: "CLNT", leng: "3", keyflag: "X", description: "Мандант" },
    { fieldname: "MTEXT", datatype: "CHAR", leng: "25", keyflag: "", description: "Описание" },
    { fieldname: "ORT01", datatype: "CHAR", leng: "25", keyflag: "", description: "Город" },
    { fieldname: "MWAER", datatype: "CUKY", leng: "5", keyflag: "", description: "Валюта" },
    { fieldname: "ADRNR", datatype: "CHAR", leng: "10", keyflag: "", description: "Адрес" },
  ] as const;

  const emptyT000: TableViewDocument = {
    viewKind: "table",
    viewId: "table-t000-empty",
    tableName: "T000",
    kind: "table",
    maxRows: 100,
  };

  const t000Data = {
    fields: ["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"],
    rows: [
      {
        MANDT: "000",
        MTEXT: "SAP AG",
        ORT01: "Walldorf",
        MWAER: "EUR",
        ADRNR: "0000000001",
      },
    ],
  };

  function makeT000Client(): SapApiClient {
    const getHealth: SapApiClient["getHealth"] = () =>
      Promise.reject(new Error("RPC getHealth is unavailable in SE16 column init test"));
    const request = ((method: string) => {
      if (method === "sap.view.queryTable" || method === "sap.table.data") {
        return Promise.resolve({
          viewKind: "table",
          tableName: "T000",
          kind: "table",
          definition: { fields: t000Fields },
          data: t000Data,
          tooLarge: false,
        });
      }
      return Promise.reject(new Error(`RPC ${method} is unavailable in SE16 column init test`));
    }) as SapApiClient["request"];
    return {
      environmentId: "test",
      getHealth,
      request,
      subscribeEvents: () => () => {},
    };
  }

  it("initializes default columns immediately when first Выполнить returns definition and rows", async () => {
    await using screen = await render(
      <TooltipProvider>
        <div className="flex h-[640px] w-[720px] flex-col overflow-hidden bg-background text-foreground">
          <SapViewSurfacePane
            client={makeT000Client()}
            nav={stubNav()}
            view={{
              kind: "table",
              viewKey: "table:T000",
              title: "T000",
              document: emptyT000,
              revision: 1,
            }}
            viewKey="table:T000"
            workspace={testWorkspace}
            workspaceId={testWorkspace.workspaceId}
          />
        </div>
      </TooltipProvider>,
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="columns-popover-trigger"]',
    );
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (0)");

    const executeButton = queryControlByText(screen.container, "Выполнить");
    await userEvent.click(executeButton);

    await expect.element(screen.container.querySelector<HTMLElement>("tbody tr")!).toBeVisible();
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (5)");
    const headerText = screen.container.querySelector("thead")?.textContent ?? "";
    for (const col of t000Data.fields) {
      expect(headerText).toContain(col);
    }
    const bodyText = screen.container.querySelector("tbody")?.textContent ?? "";
    expect(bodyText).toContain("SAP AG");
    expect(bodyText).toContain("Walldorf");
  });

  it("initializes columns on async document definition update and preserves user column selection", async () => {
    function Harness() {
      const [doc, setDoc] = useState<TableViewDocument>(emptyT000);
      return (
        <div className="flex h-[640px] w-[720px] flex-col overflow-hidden bg-background text-foreground">
          <button
            onClick={() => setDoc({ ...emptyT000, definition: { fields: t000Fields } })}
            type="button"
          >
            load-definition
          </button>
          <SapViewSurfacePane
            client={makeT000Client()}
            nav={stubNav()}
            view={{
              kind: "table",
              viewKey: "table:T000",
              title: "T000",
              document: doc,
              revision: 1,
            }}
            viewKey="table:T000"
            workspace={testWorkspace}
            workspaceId={testWorkspace.workspaceId}
          />
        </div>
      );
    }

    await using screen = await render(
      <TooltipProvider>
        <Harness />
      </TooltipProvider>,
    );

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="columns-popover-trigger"]',
    );
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (0)");

    await userEvent.click(queryControlByText(screen.container, "load-definition"));
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (5)");

    // User manually unchecks ORT01
    await userEvent.click(trigger!);
    const ortOption = document.querySelector<HTMLElement>('[data-column-option="ORT01"]');
    expect(ortOption).not.toBeNull();
    await userEvent.click(ortOption!);
    await userEvent.keyboard("{Escape}");
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (4)");

    // Re-applying definition prop keeps the user's chosen 4 columns
    await userEvent.click(queryControlByText(screen.container, "load-definition"));
    expect(trigger?.getAttribute("aria-label")).toBe("Колонки (4)");
    expect(screen.container.querySelector("thead")?.textContent).not.toContain("ORT01");
  });
});

describe("Takt #233 DEV_DATA Chromium behavior across SE16, ST22, Diff, and Inspector", () => {
  const workspaceWithDevData: NonNullable<SapViewSurfacePaneProps["workspace"]> = {
    ...testWorkspace,
    workspaceId: "ws-dev-data-browser",
    profile: {
      ...testWorkspace.profile,
      environments: {
        ...testWorkspace.profile.environments,
        DEV_DATA: {
          env: "DEV_DATA",
          system: "S4D",
          client: "210",
          baseUrl: "https://sap-dev.local",
          enabled: true,
          accessMode: "read-only",
          writable: false,
          credentialMode: "stored",
          capabilities: { st22Dumps: true, stmsStatus: false, se16Read: true, readSource: true },
        },
      },
    },
  };

  it("defaults SE16 to DEV-D without clipping at 360px/420px/1200px in Takt Classic Light/Dark and standard T3 theme", async () => {
    const requestedEnvs: Array<string | undefined> = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: ((method: string, params?: Record<string, unknown>) => {
        if (method === "sap.table.data") {
          requestedEnvs.push(params?.targetEnv as string | undefined);
          return Promise.resolve({
            viewKind: "table",
            tableName: "MARA",
            kind: "table",
            data: dataDocument.data,
            tooLarge: false,
          });
        }
        return Promise.reject(new Error(`Unexpected RPC ${method}`));
      }) as SapApiClient["request"],
    };

    const renderTree = (width: TestWidth, mode: "takt-light" | "takt-dark" | "t3-light") => {
      if (mode === "t3-light") {
        delete document.documentElement.dataset.themeId;
        document.documentElement.classList.remove("dark");
      } else {
        document.documentElement.dataset.themeId = "takt-classic";
        document.documentElement.classList.toggle("dark", mode === "takt-dark");
      }
      return (
        <TooltipProvider>
          <div
            className={mode === "takt-dark" ? "dark" : "light"}
            data-preview-panel-mode="inline"
            data-sap-panel-surface=""
          >
            <div className="flex min-h-0 flex-col" data-right-panel-surface-content>
              <div
                className={`${WIDTH_CLASS_BY_PX[width]} flex h-[480px] flex-col bg-background text-foreground`}
              >
                <SapViewSurfacePane
                  client={client}
                  nav={stubNav()}
                  view={{
                    kind: "table",
                    viewKey: "table:MARA",
                    title: dataDocument.title ?? dataDocument.tableName,
                    document: dataDocument,
                    revision: 1,
                  }}
                  viewKey="table:MARA"
                  workspace={workspaceWithDevData}
                  workspaceId={workspaceWithDevData.workspaceId}
                />
              </div>
            </div>
          </div>
        </TooltipProvider>
      );
    };

    try {
      await using screen = await render(renderTree(360, "takt-light"));

      const devDataPill = screen.container.querySelector<HTMLButtonElement>(
        '[data-env-option="DEV_DATA"]',
      );
      expect(devDataPill).not.toBeNull();
      expect(devDataPill?.getAttribute("data-active")).toBe("true");
      expect(devDataPill?.textContent).toBe("DEV-D");
      expect(screen.container.querySelector('[data-slot="sap-table-env-status"]')).toBeNull();

      for (const mode of ["takt-light", "takt-dark", "t3-light"] as const) {
        for (const width of [360, 420, 1200] as const) {
          await screen.rerender(renderTree(width, mode));
          assertToolbarGeometry(screen.container, width, "data");
          const pill = screen.container.querySelector<HTMLElement>('[data-env-option="DEV_DATA"]')!;
          const toolbar = screen.container.querySelector<HTMLElement>(
            '[data-slot="sap-table-header"]',
          )!;
          expect(pill.getBoundingClientRect().right).toBeLessThanOrEqual(
            toolbar.getBoundingClientRect().right + 1,
          );
        }
      }

      // Executing query while DEV-D is default sends targetEnv: "DEV_DATA"
      await userEvent.click(queryControlByText(screen.container, "Выполнить"));
      expect(requestedEnvs).toContain("DEV_DATA");
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    }
  });

  it("defaults ST22 to DEV-D at 360px with a single contour badge and hides DEV-D in Diff and Inspector", async () => {
    const dumpRequests: Array<Record<string, unknown>> = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: ((method: string, params?: Record<string, unknown>) => {
        if (method === "sap.dumps.list") {
          dumpRequests.push(params ?? {});
          return Promise.resolve({
            available: true,
            system: "S4D",
            client: "210",
            defaultUser: "",
            date: "20261225",
            items: [],
          });
        }
        return Promise.resolve({});
      }) as SapApiClient["request"],
    };

    useSapStore.getState().setActiveWorkspace(workspaceWithDevData.workspaceId);
    useSapStore.setState((state) => ({
      byWorkspaceId: {
        ...state.byWorkspaceId,
        [workspaceWithDevData.workspaceId]: {
          ...state.byWorkspaceId[workspaceWithDevData.workspaceId]!,
          workspace: workspaceWithDevData,
        },
      },
    }));

    try {
      await using screen = await render(
        <TooltipProvider>
          <div className="flex w-[360px] flex-col gap-4 bg-background text-foreground">
            <div className="flex h-[320px] w-[360px] flex-col overflow-hidden">
              <SapViewSurfacePane
                client={client}
                nav={stubNav()}
                view={{
                  kind: "dumpsList",
                  viewKey: "dumps",
                  title: "Дампы ST22",
                  revision: 1,
                }}
                viewKey="dumps"
                workspace={workspaceWithDevData}
                workspaceId={workspaceWithDevData.workspaceId}
              />
            </div>
            <SapDiffToolbar
              activeHunk={0}
              busy={false}
              canExpandContext={false}
              canOpenSource={false}
              canRefresh={false}
              canToggleSidebar={false}
              compareBase="GIT"
              compareEnvironments={workspaceWithDevData.profile.environments}
              environmentTone="dev"
              expandContext={false}
              fileCount={1}
              findOpen={false}
              hunkCount={0}
              layout="unified"
              lineNumbers
              matchCount={0}
              onCompareBaseChange={() => {}}
              onExpandContextChange={() => {}}
              onExportPatch={() => {}}
              onFindOpenChange={() => {}}
              onLayoutChange={() => {}}
              onLineNumbersChange={() => {}}
              onNextHunk={() => {}}
              onOpenSource={() => {}}
              onPreviousHunk={() => {}}
              onQueryChange={() => {}}
              onRefresh={() => {}}
              onSidebarOpenChange={() => {}}
              onWrapChange={() => {}}
              query=""
              sidebarOpen={false}
              title="ZCL_ORDER_SERVICE"
              totalAdded={2}
              totalDeleted={1}
              wrap={false}
            />
            <div className="flex h-[280px] w-[360px] flex-col overflow-hidden">
              <SapViewSurfacePane
                client={client}
                nav={stubNav()}
                view={{
                  kind: "inspector",
                  viewKey: "class:CLAS:ZCL_ORDER_SERVICE",
                  title: "ZCL_ORDER_SERVICE",
                  document: {
                    viewKind: "class",
                    objectType: "CLAS",
                    objectName: "ZCL_ORDER_SERVICE",
                    overview: { name: "ZCL_ORDER_SERVICE", methods: [] },
                  },
                  revision: 1,
                }}
                viewKey="class:CLAS:ZCL_ORDER_SERVICE"
                workspace={workspaceWithDevData}
                workspaceId={workspaceWithDevData.workspaceId}
              />
            </div>
          </div>
        </TooltipProvider>,
      );

      // ST22 defaults to DEV-D, sends targetEnv: "DEV_DATA", has no duplicate SapTargetBadge
      const st22Pane = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-dumps-list-pane"]',
      )!;
      const st22DevData = st22Pane.querySelector<HTMLElement>('[data-env-option="DEV_DATA"]')!;
      expect(st22DevData).not.toBeNull();
      expect(st22DevData.getAttribute("data-active")).toBe("true");
      expect(st22Pane.querySelector('[data-slot="sap-target-badge"]')).toBeNull();
      expect(st22Pane.querySelector('[data-slot="sap-dumps-env-status"]')).toBeNull();
      expect(st22Pane.scrollWidth).toBeLessThanOrEqual(st22Pane.clientWidth + 1);
      expect(dumpRequests.some((req) => req.targetEnv === "DEV_DATA")).toBe(true);

      // Diff toolbar & Inspector hide DEV-D even when DEV_DATA is configured
      const diffToolbar = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar"]',
      )!;
      expect(diffToolbar.querySelector('[data-env-option="DEV_DATA"]')).toBeNull();
      expect(diffToolbar.textContent).not.toContain("DEV-D");

      const inspectorPane = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-inspector-pane"]',
      )!;
      const envChip = inspectorPane.querySelector<HTMLButtonElement>('[data-slot="sap-env-chip"]')!;
      expect(envChip.getAttribute("data-env")).toBe("DEV");
      await userEvent.click(envChip);
      const chipMenu = document.querySelector<HTMLElement>('[data-slot="sap-env-chip-menu"]');
      expect(chipMenu).not.toBeNull();
      expect(chipMenu?.querySelector('[data-env-option="DEV_DATA"]')).toBeNull();
      expect(chipMenu?.textContent).not.toContain("DEV-D");
      await userEvent.keyboard("{Escape}");
    } finally {
      useSapStore.getState().disposeWorkspace(workspaceWithDevData.workspaceId);
    }
  });
});
