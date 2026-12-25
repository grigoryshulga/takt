import type { SapApiClient } from "@sap-ade/ui/api-client";
import {
  SapDataExplorer,
  clearDatasetColumnPrefs,
  readDatasetColumnPrefs,
  type SapDatasetAggregateRequest,
  type SapDatasetAggregateResult,
  type SapDatasetColumnSchema,
  type SapDatasetDistinctRequest,
  type SapDatasetDistinctResult,
  type SapDatasetExportRequest,
  type SapDatasetExportResult,
  type SapDatasetFilter,
  type SapDatasetMetadata,
  type SapDatasetPageRequest,
  type SapDatasetPageResult,
} from "@sap-ade/ui/dataset";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import { SapViewSurfacePane } from "@sap-ade/ui/shell";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render as renderRaw } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

const render: typeof renderRaw = async (node, options) => {
  const prevThemeId = document.documentElement.dataset.themeId;
  const prevDark = document.documentElement.classList.contains("dark");
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>
      <TooltipProvider>{node}</TooltipProvider>
    </T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(
        <T3SapHostProvider reuseIfPresent>
          <TooltipProvider>{next}</TooltipProvider>
        </T3SapHostProvider>,
      ),
    [Symbol.asyncDispose]: async () => {
      clearDatasetColumnPrefs(DATASET_ID);
      if (prevThemeId === undefined) {
        delete document.documentElement.dataset.themeId;
      } else {
        document.documentElement.dataset.themeId = prevThemeId;
      }
      document.documentElement.classList.toggle("dark", prevDark);
      await screen[Symbol.asyncDispose]();
    },
  };
};

const DATASET_ID = "ds_a1b2c3d4e5f60789";

const BASE_COLUMNS: readonly SapDatasetColumnSchema[] = [
  {
    name: "MANDT",
    description: "Мандант",
    sapType: "CLNT",
    sqliteType: "TEXT",
    length: 3,
    key: true,
  },
  {
    name: "MATNR",
    label: "Материал",
    description: "Номер материала",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 18,
    key: true,
  },
  {
    name: "WERKS",
    description: "Завод",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 4,
    key: true,
  },
  {
    name: "MTART",
    label: "Тип",
    description: "Тип материала",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 4,
    key: false,
  },
  {
    name: "ERSDA",
    label: "Дата создания",
    sapType: "DATS",
    sqliteType: "TEXT",
    length: 8,
    key: false,
  },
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
  {
    name: "EMPTY_NOTE",
    label: "Пустое поле",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 20,
    key: false,
  },
  // Extra 16+ columns so total > 20 for Group by >16 columns check
  ...Array.from({ length: 17 }, (_, idx) => ({
    name: `ZATTR_${String(idx + 1).padStart(2, "0")}`,
    label: `Атрибут ${idx + 1}`,
    sapType: "CHAR",
    sqliteType: "TEXT" as const,
    length: 10,
    key: false,
  })),
];

const ALL_ROWS: readonly Readonly<Record<string, unknown>>[] = [
  {
    MANDT: "100",
    MATNR: "100-4820",
    WERKS: "1000",
    MTART: "FERT",
    ERSDA: "20260212",
    LABST: 1420,
    MAKTX: "Корпус редуктора фланцевый высокопрочный",
    EMPTY_NOTE: "",
  },
  {
    MANDT: "100",
    MATNR: "100-4825",
    WERKS: "1000",
    MTART: "HALB",
    ERSDA: "20260218",
    LABST: 860,
    MAKTX: "Вал приводной M16 закалённый",
    EMPTY_NOTE: null,
  },
  {
    MANDT: "100",
    MATNR: "100-4910",
    WERKS: "2000",
    MTART: "FERT",
    ERSDA: "20260304",
    LABST: 310,
    MAKTX: "Клапан регулирующий ДУ50",
    EMPTY_NOTE: "",
  },
  {
    MANDT: "100",
    MATNR: "100-5002",
    WERKS: "3000",
    MTART: "ROH",
    ERSDA: "20260415",
    LABST: 540,
    MAKTX: "Блок питания 24В промышленный",
    EMPTY_NOTE: "",
  },
];

const SAMPLE_META: SapDatasetMetadata = {
  datasetId: DATASET_ID,
  tableName: "MARA",
  title: "Материалы MARA → MARC",
  env: "DEV-D",
  schema: BASE_COLUMNS,
  rowCount: ALL_ROWS.length,
  elapsedMs: 184,
  queryPlan: {
    kind: "compose",
    nodes: [
      {
        alias: "m",
        table: "MARA",
        env: "DEV-D",
        rowCount: 1240,
        where: "MTART IN ('FERT', 'HALB')",
        indexCoverage: {
          status: "primary_key",
          matchedIndex: {
            name: "0",
            dbIndex: "MARA~0",
            primary: true,
            unique: true,
            fields: ["MANDT", "MATNR"],
            matchedFields: ["MATNR"],
            missingLeadingFields: [],
          },
          allIndexes: [],
          sizeCategory: 2,
          largeTable: false,
          warnings: [],
          antiPatterns: [],
          recommendations: [],
        },
      },
      {
        alias: "c",
        table: "MARC",
        env: "DEV-D",
        rowCount: 3810,
        where: "WERKS IN ('1000', '2000')",
        indexCoverage: {
          status: "primary_key",
          matchedIndex: {
            name: "0",
            dbIndex: "MARC~0",
            primary: true,
            unique: true,
            fields: ["MANDT", "MATNR", "WERKS"],
            matchedFields: ["MATNR", "WERKS"],
            missingLeadingFields: [],
          },
          allIndexes: [],
          sizeCategory: 3,
          largeTable: false,
          warnings: [],
          antiPatterns: [],
          recommendations: [],
        },
      },
      {
        alias: "v",
        table: "VBAK",
        env: "TEST",
        rowCount: 420,
        where: "VKORG = '1000'",
        indexCoverage: {
          status: "primary_key",
          matchedIndex: {
            name: "0",
            dbIndex: "VBAK~0",
            primary: true,
            unique: true,
            fields: ["MANDT", "VBELN"],
            matchedFields: ["VBELN"],
            missingLeadingFields: [],
          },
          allIndexes: [],
          sizeCategory: 3,
          largeTable: false,
          warnings: [],
          antiPatterns: [],
          recommendations: [],
        },
      },
    ],
    joins: [
      {
        type: "left",
        leftAlias: "m",
        rightAlias: "c",
        keys: [{ leftColumn: "MATNR", rightColumn: "MATNR" }],
      },
      {
        type: "inner",
        leftAlias: "c",
        rightAlias: "v",
        keys: [{ leftColumn: "MATNR", rightColumn: "MATNR" }],
      },
    ],
    where: ["c.WERKS = '1000'"],
    orderBy: ["m.MATNR ASC"],
    generatedSql:
      "SELECT m.MATNR, m.MTART, c.WERKS, c.LABST, m.ERSDA\nFROM   MARA AS m\nLEFT JOIN MARC AS c ON m.MATNR = c.MATNR\nINNER JOIN VBAK AS v ON c.MATNR = v.MATNR\nWHERE  c.WERKS = '1000'\nORDER BY m.MATNR ASC\nLIMIT  128;",
  },
};

function matchesFilter(row: Readonly<Record<string, unknown>>, filter: SapDatasetFilter): boolean {
  const val = row[filter.field];
  const str = val === null || val === undefined ? "" : String(val);
  switch (filter.op) {
    case "eq":
      return str === String(filter.value ?? "");
    case "neq":
      return str !== String(filter.value ?? "");
    case "in":
      return (filter.values ?? []).map(String).includes(str);
    case "not_in":
      return !(filter.values ?? []).map(String).includes(str);
    case "between":
      return str >= String(filter.value ?? "") && str <= String(filter.valueTo ?? "");
    case "gt":
      return str > String(filter.value ?? "");
    case "gte":
      return str >= String(filter.value ?? "");
    case "lt":
      return str < String(filter.value ?? "");
    case "lte":
      return str <= String(filter.value ?? "");
    case "contains":
      return str.toLowerCase().includes(String(filter.value ?? "").toLowerCase());
    case "is_empty":
    case "is_null":
      return str.trim() === "";
    case "is_not_empty":
    case "not_null":
      return str.trim() !== "";
    default:
      return true;
  }
}

interface RecordedRpcCall {
  readonly method: string;
  readonly params: unknown;
}

function createDatasetClient(options?: {
  readonly failPageOnce?: boolean | undefined;
  readonly hangMeta?: boolean | undefined;
  readonly rows?: readonly Readonly<Record<string, unknown>>[] | undefined;
}) {
  const calls: RecordedRpcCall[] = [];
  const sourceRows = options?.rows ?? ALL_ROWS;
  let failedOnce = false;

  const request = ((method: string, params: unknown) => {
    calls.push({ method, params });

    if (method === "sap.dataset.meta") {
      if (options?.hangMeta) {
        return new Promise(() => {});
      }
      return Promise.resolve({ ...SAMPLE_META, rowCount: sourceRows.length });
    }

    if (method === "sap.dataset.page") {
      if (options?.hangMeta) {
        return new Promise(() => {});
      }
      if (options?.failPageOnce && !failedOnce) {
        failedOnce = true;
        return Promise.reject(new Error("Таймаут выполнения RFC-выборки для таблицы MARC."));
      }
      const req = params as SapDatasetPageRequest;
      const activeFilters = req.filters ?? [];
      let filtered = sourceRows.filter((row) => activeFilters.every((f) => matchesFilter(row, f)));
      if (req.sortBy) {
        const dir = req.sortDir === "desc" ? -1 : 1;
        filtered = [...filtered].sort(
          (a, b) => String(a[req.sortBy!] ?? "").localeCompare(String(b[req.sortBy!] ?? "")) * dir,
        );
      }
      const offset = req.offset ?? 0;
      const limit = req.limit ?? 100;
      const result: SapDatasetPageResult = {
        datasetId: req.datasetId,
        table: "MARA",
        title: SAMPLE_META.title,
        env: "DEV-D",
        columns: BASE_COLUMNS,
        rows: filtered.slice(offset, offset + limit),
        offset,
        limit,
        totalRows: sourceRows.length,
        totalFiltered: filtered.length,
        elapsedMs: 5,
      };
      return Promise.resolve(result);
    }

    if (method === "sap.dataset.distinct") {
      const req = params as SapDatasetDistinctRequest;
      const counts = new Map<string, number>();
      for (const row of sourceRows) {
        const ok = (req.filters ?? []).every((f) => matchesFilter(row, f));
        if (!ok) continue;
        const val =
          row[req.field] === null || row[req.field] === undefined ? "" : String(row[req.field]);
        if (req.search && !val.toLowerCase().includes(req.search.toLowerCase())) continue;
        counts.set(val, (counts.get(val) ?? 0) + 1);
      }
      const values = [...counts.entries()].map(([value, count]) => ({ value, count }));
      const result: SapDatasetDistinctResult = {
        datasetId: req.datasetId,
        field: req.field,
        values,
        totalDistinct: values.length,
        truncated: false,
        elapsedMs: 3,
      };
      return Promise.resolve(result);
    }

    if (method === "sap.dataset.aggregate") {
      const req = params as SapDatasetAggregateRequest;
      const groupBy = req.groupBy ?? [];
      const bucketMap = new Map<string, Record<string, unknown>[]>();
      for (const row of sourceRows) {
        const ok = (req.filters ?? []).every((f) => matchesFilter(row, f));
        if (!ok) continue;
        const key = groupBy.map((g) => String(row[g] ?? "")).join("\u0000");
        const arr = bucketMap.get(key) ?? [];
        arr.push(row as Record<string, unknown>);
        bucketMap.set(key, arr);
      }
      const metricAliases = req.metrics.map((m) => m.alias ?? m.op);
      const groups = [...bucketMap.values()].map((bucket) => {
        const out: Record<string, unknown> = {};
        for (const g of groupBy) {
          out[g] = bucket[0]?.[g] ?? "";
        }
        req.metrics.forEach((metric, idx) => {
          const alias = metricAliases[idx]!;
          if (metric.op === "count") {
            out[alias] = bucket.length;
          } else if (metric.op === "sum" && metric.field) {
            out[alias] = bucket.reduce((acc, r) => acc + Number(r[metric.field!] ?? 0), 0);
          } else if (metric.op === "count_distinct" && metric.field) {
            out[alias] = new Set(bucket.map((r) => r[metric.field!])).size;
          } else {
            out[alias] = bucket.length;
          }
        });
        return out;
      });
      const result: SapDatasetAggregateResult = {
        datasetId: req.datasetId,
        groupBy,
        columns: [...groupBy, ...metricAliases],
        groups,
        totalGroups: groups.length,
        truncated: false,
        elapsedMs: 4,
      };
      return Promise.resolve(result);
    }

    if (method === "sap.dataset.export") {
      const req = params as SapDatasetExportRequest;
      const result: SapDatasetExportResult = {
        datasetId: req.datasetId,
        format: req.format,
        filename: `mara_export.${req.format}`,
        mimeType: "text/csv",
        contentBase64: btoa("MATNR,WERKS\n100-4820,1000\n"),
        byteSize: 28,
        rowCount: 2,
        totalFiltered: 2,
        truncated: false,
        elapsedMs: 7,
      };
      return Promise.resolve(result);
    }

    return Promise.reject(new Error(`Unexpected RPC ${method}`));
  }) as SapApiClient["request"];

  const client: SapApiClient = {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("unused")),
    request,
    subscribeEvents: () => () => {},
  };

  return { client, calls };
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

describe("SapDataExplorer browser suite", () => {
  it("renders human-readable single-row headers, hover-only drag handle, faceted DISTINCT filters, cell filter menu, and column persistence across Dark and Light themes", async () => {
    const { client, calls } = createDatasetClient();

    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.add("dark");

    await using screen = await render(
      <div style={{ width: 400, height: 640 }}>
        <SapDataExplorer client={client} datasetId={DATASET_ID} surface="panel" />
      </div>,
    );

    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(4);
    });

    // Single-row human-readable headers only (no raw tech code visible inside <th> text)
    const matnrTh = screen.container.querySelector('th[data-column="MATNR"]') as HTMLElement;
    expect(matnrTh).not.toBeNull();
    expect(matnrTh.textContent?.trim()).toBe("Материал");
    expect(matnrTh.textContent).not.toContain("MATNR");

    // Polish #2: drag handle is hidden on idle (opacity 0)
    const dragHandle = matnrTh.querySelector('[data-slot="dataset-th-drag-handle"]') as HTMLElement;
    expect(dragHandle.getAttribute("data-drag-handle-visibility")).toBe("hover-only");
    expect(getComputedStyle(dragHandle).opacity).toBe("0");

    // Open per-column faceted filter popover for WERKS ("Завод")
    const werksFilterBtn = screen.container.querySelector(
      '[data-filter-trigger="WERKS"]',
    ) as HTMLButtonElement;
    await userEvent.click(werksFilterBtn);

    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="dataset-filter-popover"]')).not.toBeNull();
      expect(document.querySelector('[data-distinct-value="1000"]')).not.toBeNull();
    });

    expect(calls.some((c) => c.method === "sap.dataset.distinct")).toBe(true);

    // Select plant 1000 and apply
    const option1000 = document.querySelector('[data-distinct-value="1000"]') as HTMLElement;
    await userEvent.click(option1000);
    const applyBtn = document.querySelector(
      '[data-slot="dataset-filter-apply"]',
    ) as HTMLButtonElement;
    await userEvent.click(applyBtn);

    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-filter-chip="WERKS"]')).not.toBeNull();
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(2);
    });

    // Clear all filters
    const clearAllBtn = screen.container.querySelector(
      '[data-slot="dataset-filters-clear-all"]',
    ) as HTMLButtonElement;
    await userEvent.click(clearAllBtn);
    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(4);
    });

    // Cell quick-filter menu ("Фильтровать = X")
    const firstRowMtartCell = screen.container.querySelector(
      'tr[data-row-index="0"] td[data-cell-column="MTART"] [data-slot="dataset-cell-menu-trigger"]',
    ) as HTMLButtonElement;
    await userEvent.click(firstRowMtartCell);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="dataset-cell-filter-eq"]')).not.toBeNull();
    });
    await userEvent.click(
      screen.container.querySelector('[data-slot="dataset-cell-filter-eq"]') as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-filter-chip="MTART"]')).not.toBeNull();
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(2);
    });

    // Open Columns popover, search by tech code, hide empty columns, verify localStorage + export payload
    const colsTrigger = screen.container.querySelector(
      '[data-slot="dataset-columns-trigger"]',
    ) as HTMLButtonElement;
    await userEvent.click(colsTrigger);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="dataset-columns-popover"]')).not.toBeNull();
    });

    const hideEmptyBtn = document.querySelector(
      '[data-slot="dataset-columns-hide-empty"]',
    ) as HTMLButtonElement;
    await userEvent.click(hideEmptyBtn);

    await vi.waitFor(() => {
      const saved = readDatasetColumnPrefs(DATASET_ID);
      expect(saved?.hiddenCols).toContain("EMPTY_NOTE");
    });

    const colsSearch = document.querySelector(
      '[data-testid="dataset-columns-search"]',
    ) as HTMLInputElement;
    await userEvent.fill(colsSearch, "WERKS");
    expect(document.querySelector('[data-column-item="WERKS"]')).not.toBeNull();
    expect(document.querySelector('[data-column-item="MATNR"]')).toBeNull();

    // Close columns popover and verify DATS between filter on Дата создания (ERSDA)
    await userEvent.keyboard("{Escape}");
    const ersdaFilterBtn = screen.container.querySelector(
      '[data-filter-trigger="ERSDA"]',
    ) as HTMLButtonElement;
    await userEvent.click(ersdaFilterBtn);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="dataset-filter-between-inputs"]')).not.toBeNull();
    });
    await userEvent.fill(
      document.querySelector('[data-testid="dataset-filter-from"]') as HTMLInputElement,
      "2026-02-01",
    );
    await userEvent.fill(
      document.querySelector('[data-testid="dataset-filter-to"]') as HTMLInputElement,
      "2026-02-28",
    );
    await userEvent.click(
      document.querySelector('[data-slot="dataset-filter-apply"]') as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-filter-chip="ERSDA"]')).not.toBeNull();
    });

    // Verify Sichtbeton Light and Standard T3 Light/Dark themes keep 1px borders and zero overflow
    for (const theme of [
      { themeId: "takt-classic", dark: false },
      { themeId: undefined, dark: true },
      { themeId: undefined, dark: false },
    ]) {
      if (theme.themeId) {
        document.documentElement.dataset.themeId = theme.themeId;
      } else {
        delete document.documentElement.dataset.themeId;
      }
      document.documentElement.classList.toggle("dark", theme.dark);
      const explorerRoot = screen.container.querySelector(
        '[data-slot="sap-data-explorer"]',
      ) as HTMLElement;
      expect(explorerRoot.scrollWidth).toBeLessThanOrEqual(401);
    }
  });

  it("supports Group by (>16 columns, MANDT hidden, instant aggregate) and drill-down back to Данные", async () => {
    const { client, calls } = createDatasetClient();

    await using screen = await render(
      <div style={{ width: 400, height: 640 }}>
        <SapDataExplorer client={client} datasetId={DATASET_ID} surface="panel" />
      </div>,
    );

    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(4);
    });

    // Switch to Group by tab
    const groupByTab = Array.from(screen.container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Group by",
    )!;
    await userEvent.click(groupByTab);

    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="dataset-groupby-tab"]')).not.toBeNull();
      expect(
        screen.container.querySelectorAll('[data-slot="groupby-result-row"]').length,
      ).toBeGreaterThan(0);
    });

    expect(
      screen.container.querySelector('[data-slot="groupby-columns-count"]')?.textContent,
    ).toContain("24");
    expect(
      screen.container.querySelector('[data-slot="groupby-mandt-toggle"]')?.textContent,
    ).toContain("MANDT скрыт");
    expect(calls.some((c) => c.method === "sap.dataset.aggregate")).toBe(true);

    // Search for column beyond #16 (ZATTR_17) and add to Group by
    const colSearch = screen.container.querySelector(
      '[data-slot="groupby-column-search"]',
    ) as HTMLInputElement;
    await userEvent.click(colSearch);
    await userEvent.fill(colSearch, "Атрибут 17");
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-groupby-option="ZATTR_17"]')).not.toBeNull();
    });
    await userEvent.click(
      screen.container.querySelector('[data-groupby-option="ZATTR_17"]') as HTMLButtonElement,
    );
    expect(screen.container.querySelector('[data-groupby-chip="ZATTR_17"]')).not.toBeNull();

    // Remove ZATTR_17 so we drill down cleanly on the primary group column
    const removeZattr = screen.container.querySelector(
      '[data-groupby-chip="ZATTR_17"] button',
    ) as HTMLButtonElement;
    await userEvent.click(removeZattr);

    await vi.waitFor(() => {
      expect(
        screen.container.querySelectorAll('[data-slot="groupby-result-row"]').length,
      ).toBeGreaterThan(0);
    });

    // Click first group row -> drills down into Данные tab with active filter chip
    const firstGroupRow = screen.container.querySelector(
      '[data-slot="groupby-result-row"]',
    ) as HTMLTableRowElement;
    await userEvent.click(firstGroupRow);

    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="dataset-grid-table"]')).not.toBeNull();
      expect(screen.container.querySelector('[data-slot="dataset-filter-chips"]')).not.toBeNull();
    });
  });

  it("renders visual Query Plan vertically at 400px and horizontally at 1360px with clean SQL header", async () => {
    const { client } = createDatasetClient();

    // Narrow 400px vertical layout
    await using narrowScreen = await render(
      <div style={{ width: 400, height: 640 }}>
        <SapDataExplorer client={client} datasetId={DATASET_ID} initialTab="plan" surface="panel" />
      </div>,
    );

    await vi.waitFor(() => {
      expect(
        narrowScreen.container.querySelectorAll('[data-slot="dataset-plan-node"]').length,
      ).toBe(3);
    });

    const narrowPlan = narrowScreen.container.querySelector(
      '[data-slot="dataset-plan-tab"]',
    ) as HTMLElement;
    expect(narrowPlan.getAttribute("data-plan-layout")).toBe("vertical");
    expect(narrowPlan.textContent).toContain("Сформированный SQL-запрос");
    expect(narrowPlan.textContent).not.toMatch(/duckdb|sqlite/i);
    // SQL collapsed by default in narrow panel
    expect(narrowScreen.container.querySelector('[data-slot="dataset-plan-sql-body"]')).toBeNull();
    await userEvent.click(
      narrowScreen.container.querySelector(
        '[data-slot="dataset-plan-sql-toggle"]',
      ) as HTMLButtonElement,
    );
    expect(
      narrowScreen.container.querySelector('[data-slot="dataset-plan-sql-body"]'),
    ).not.toBeNull();

    // Verify 1px uniform borders on plan cards (no thick left stripe)
    const firstNodeCard = narrowScreen.container.querySelector(
      '[data-slot="dataset-plan-node"]',
    ) as HTMLElement;
    expect(getComputedStyle(firstNodeCard).borderLeftWidth).toBe("1px");

    // Fullscreen 1360px horizontal layout
    await using wideScreen = await render(
      <div style={{ width: 1360, height: 760 }}>
        <SapDataExplorer
          client={client}
          datasetId={DATASET_ID}
          initialTab="plan"
          onClose={() => {}}
          surface="fullscreen"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(wideScreen.container.querySelectorAll('[data-slot="dataset-plan-node"]').length).toBe(
        3,
      );
    });

    const widePlan = wideScreen.container.querySelector(
      '[data-slot="dataset-plan-tab"]',
    ) as HTMLElement;
    expect(widePlan.getAttribute("data-plan-layout")).toBe("horizontal");
    // SQL expanded by default in fullscreen
    expect(
      wideScreen.container.querySelector('[data-slot="dataset-plan-sql-body"]'),
    ).not.toBeNull();
    expect(widePlan.textContent).toContain("Pushdown подтверждён");
  });

  it("renders Loading, Empty (with reset CTA), and Error (with retry CTA) states at 360px and wires sap-view:dataset", async () => {
    // 1. Loading state at 360px
    const { client: loadingClient } = createDatasetClient({ hangMeta: true });
    await using loadingScreen = await render(
      <div style={{ width: 360, height: 520 }}>
        <SapViewSurfacePane
          client={loadingClient}
          nav={stubNav()}
          viewKey={`dataset:${DATASET_ID}`}
          workspaceId="ws-test"
        />
      </div>,
    );
    expect(
      loadingScreen.container.querySelector('[data-slot="dataset-progress-track"]'),
    ).not.toBeNull();
    expect(
      loadingScreen.container.querySelector('[data-slot="dataset-loading-skeleton"]'),
    ).not.toBeNull();

    // 2. Error -> Retry recovery at 360px
    const { client: retryClient } = createDatasetClient({ failPageOnce: true });
    await using errorScreen = await render(
      <div style={{ width: 360, height: 520 }}>
        <SapDataExplorer client={retryClient} datasetId={DATASET_ID} surface="panel" />
      </div>,
    );

    await vi.waitFor(() => {
      expect(
        errorScreen.container.querySelector('[data-slot="dataset-error-banner"]'),
      ).not.toBeNull();
    });

    const alertEl = errorScreen.container.querySelector('[data-slot="sap-alert"]') as HTMLElement;
    expect(getComputedStyle(alertEl).borderLeftWidth).toBe("1px");

    await userEvent.click(
      errorScreen.container.querySelector('[data-slot="dataset-error-retry"]') as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      expect(errorScreen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(
        4,
      );
    });

    // 3. Empty state with direct "Сбросить фильтры" CTA
    const werksBtn = errorScreen.container.querySelector(
      '[data-filter-trigger="WERKS"]',
    ) as HTMLButtonElement;
    await userEvent.click(werksBtn);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="dataset-filter-popover"]')).not.toBeNull();
    });
    await userEvent.click(document.querySelector('[data-filter-op="eq"]') as HTMLButtonElement);
    const valInput = document.querySelector(
      '[data-testid="dataset-filter-value"]',
    ) as HTMLInputElement;
    await userEvent.fill(valInput, "9999");
    await userEvent.click(
      document.querySelector('[data-slot="dataset-filter-apply"]') as HTMLButtonElement,
    );

    await vi.waitFor(() => {
      expect(
        errorScreen.container.querySelector('[data-slot="dataset-empty-state"]'),
      ).not.toBeNull();
    });
    await userEvent.click(
      errorScreen.container.querySelector(
        '[data-slot="dataset-empty-reset-filters"]',
      ) as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      expect(errorScreen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(
        4,
      );
    });
  });

  it("renders inline card surface actions and passes visible ordered columns with useLabels to sap.dataset.export", async () => {
    const { client, calls } = createDatasetClient();
    const onOpenInPanel = vi.fn();
    const onOpenFullscreen = vi.fn();

    await using screen = await render(
      <div style={{ width: 640, height: 460 }}>
        <SapDataExplorer
          client={client}
          datasetId={DATASET_ID}
          onOpenFullscreen={onOpenFullscreen}
          onOpenInPanel={onOpenInPanel}
          surface="card"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(4);
    });

    await userEvent.click(
      screen.container.querySelector('[data-slot="dataset-open-panel"]') as HTMLButtonElement,
    );
    expect(onOpenInPanel).toHaveBeenCalledWith(DATASET_ID, SAMPLE_META.title);

    await userEvent.click(
      screen.container.querySelector('[data-slot="dataset-open-fullscreen"]') as HTMLButtonElement,
    );
    expect(onOpenFullscreen).toHaveBeenCalledTimes(1);

    // Hide empty column first, then export CSV and assert ordered visible columns + useLabels: true
    await userEvent.click(
      screen.container.querySelector('[data-slot="dataset-columns-trigger"]') as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="dataset-columns-hide-empty"]')).not.toBeNull();
    });
    await userEvent.click(
      document.querySelector('[data-slot="dataset-columns-hide-empty"]') as HTMLButtonElement,
    );
    await userEvent.keyboard("{Escape}");

    await userEvent.click(
      screen.container.querySelector('[data-slot="dataset-export-trigger"]') as HTMLButtonElement,
    );
    await vi.waitFor(() => {
      const csvItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
        el.textContent?.includes("CSV"),
      );
      expect(csvItem).toBeDefined();
    });
    const csvItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("CSV"),
    ) as HTMLElement;
    await userEvent.click(csvItem);

    await vi.waitFor(() => {
      expect(calls.some((c) => c.method === "sap.dataset.export")).toBe(true);
    });
    const exportCall = calls.find((c) => c.method === "sap.dataset.export");
    const exportParams = exportCall?.params as SapDatasetExportRequest;
    expect(exportParams.format).toBe("csv");
    expect(exportParams.useLabels).toBe(true);
    expect(exportParams.columns).toContain("MATNR");
    expect(exportParams.columns).not.toContain("MANDT");
    expect(exportParams.columns).not.toContain("EMPTY_NOTE");
  });
});
