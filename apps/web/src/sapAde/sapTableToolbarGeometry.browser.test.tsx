import {
  SapViewSurfacePane,
  type SapApiClient,
  type SapLaneNavigation,
  type SapViewSurfacePaneProps,
  type TableViewDocument,
} from "@sap-ade/ui";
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

function stubClient(): SapApiClient {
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
    return Promise.reject(new Error(`RPC ${method} is unavailable in geometry test`));
  }) as SapApiClient["request"];
  return {
    environmentId: "test",
    getHealth,
    request,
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
  420: "w-[420px]",
  560: "w-[560px]",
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

  const checked: MeasuredControl[] = [
    assertControlInsideToolbar(tabs, "SapTabs", bounds),
    assertControlInsideToolbar(queryControlByText(toolbar!, "CSV"), "CSV", bounds),
    assertControlInsideToolbar(queryControlByText(toolbar!, "JSON"), "JSON", bounds),
    assertControlInsideToolbar(envSwitcher, "SapEnvSwitcher", bounds),
  ];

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
}) {
  const viewKey = options.document.kind === "structure" ? "table:MARA_S" : "table:MARA";
  const paneNode = (
    <div
      className={`${WIDTH_CLASS_BY_PX[options.width]} flex h-[480px] flex-col bg-background text-foreground`}
    >
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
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
}) {
  return render(buildTablePaneTree(options));
}

describe("SapTablePane toolbar Chromium geometry", () => {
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
