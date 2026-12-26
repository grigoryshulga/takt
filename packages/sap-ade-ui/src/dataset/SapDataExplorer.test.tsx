import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { describeDatasetView, parseSapViewKey, parseSapViewSurfaceId } from "../core/sapViews";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { SapDataExplorer } from "./SapDataExplorer";
import type { SapDatasetColumnSchema, SapDatasetMetadata, SapDatasetPageResult } from "./types";
import {
  applyColumnPrefs,
  buildPlanSql,
  buildPlanTableNames,
  findEmptyColumnNames,
  formatFilterChipParts,
  formatIndexBadgeLabel,
  formatSapDatsValue,
  normalizeCanonicalDatasetEnv,
  normalizeDateInputToSapDats,
  normalizeDatsToInputIso,
  reconcileColumnPrefs,
  reorderColumnList,
  resolveColumnLabel,
  upsertColumnFilter,
} from "./utils";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function stubClient(): SapApiClient {
  const request = (() =>
    Promise.reject(new Error("RPC unavailable in static render test"))) as SapApiClient["request"];
  return {
    environmentId: "test",
    getHealth: request as SapApiClient["getHealth"],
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

const sampleColumns: readonly SapDatasetColumnSchema[] = [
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
    description: "Вид материала",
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
    label: "Наименование",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 40,
    key: false,
  },
  {
    name: "EMPTY_COL",
    label: "Пустое примечание",
    sapType: "CHAR",
    sqliteType: "TEXT",
    length: 20,
    key: false,
  },
];

const sampleMeta: SapDatasetMetadata = {
  datasetId: "ds_0123456789abcdef",
  tableName: "MARA",
  title: "Материалы и заводы",
  env: "DEV-D",
  schema: sampleColumns,
  rowCount: 128,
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
      "SELECT m.MATNR, m.MTART, c.WERKS, c.LABST, m.ERSDA\nFROM MARA AS m\nLEFT JOIN MARC AS c ON m.MATNR = c.MATNR\nINNER JOIN VBAK AS v ON c.MATNR = v.MATNR\nWHERE c.WERKS = '1000'\nORDER BY m.MATNR ASC\nLIMIT 128;",
  },
};

const samplePage: SapDatasetPageResult = {
  datasetId: "ds_0123456789abcdef",
  table: "MARA",
  title: "Материалы и заводы",
  env: "DEV-D",
  columns: sampleColumns,
  rows: [
    {
      MANDT: "100",
      MATNR: "100-4820",
      WERKS: "1000",
      MTART: "FERT",
      ERSDA: "20260212",
      LABST: 1420,
      MAKTX: "Корпус редуктора",
      EMPTY_COL: "",
    },
    {
      MANDT: "100",
      MATNR: "100-4825",
      WERKS: "1000",
      MTART: "HALB",
      ERSDA: "20260218",
      LABST: 860,
      MAKTX: "Вал приводной M16",
      EMPTY_COL: null,
    },
  ],
  offset: 0,
  limit: 100,
  totalRows: 128,
  totalFiltered: 42,
  elapsedMs: 6,
};

describe("dataset utils & sap-view routing", () => {
  it("resolves human-readable column labels as label || description || name", () => {
    expect(resolveColumnLabel(sampleColumns[1]!)).toBe("Материал");
    expect(resolveColumnLabel(sampleColumns[2]!)).toBe("Завод");
    expect(
      resolveColumnLabel({
        name: "VKORG",
        sapType: "CHAR",
        sqliteType: "TEXT",
        length: 4,
        key: false,
      }),
    ).toBe("VKORG");
  });

  it("formats and normalizes SAP DATS values cleanly", () => {
    expect(formatSapDatsValue("20260212")).toBe("12.02.2026");
    expect(formatSapDatsValue("00000000")).toBe("");
    expect(normalizeDatsToInputIso("20260212")).toBe("2026-02-12");
    expect(normalizeDateInputToSapDats("12.02.2026")).toBe("20260212");
    expect(normalizeDateInputToSapDats("2026-02-12")).toBe("20260212");
  });

  it("reconciles column prefs with MANDT hidden by default and minimum 1 visible column", () => {
    const applied = applyColumnPrefs(sampleColumns, null);
    expect(applied.hiddenSet.has("MANDT")).toBe(true);
    expect(applied.visibleColumns.some((c) => c.name === "MATNR")).toBe(true);

    const allHidden = reconcileColumnPrefs(sampleColumns, {
      orderedCols: sampleColumns.map((c) => c.name),
      hiddenCols: sampleColumns.map((c) => c.name),
    });
    expect(allHidden.hiddenCols.length).toBe(sampleColumns.length - 1);
  });

  it("reorders columns and detects empty columns", () => {
    const next = reorderColumnList(["MATNR", "WERKS", "MTART"], "MTART", "MATNR", "before");
    expect(next).toEqual(["MTART", "MATNR", "WERKS"]);
    expect(findEmptyColumnNames(sampleColumns, samplePage.rows)).toEqual(["EMPTY_COL"]);
  });

  it("formats filter chips without middots and normalizes canonical environments", () => {
    const parts = formatFilterChipParts(
      { field: "ERSDA", op: "between", value: "20260201", valueTo: "20260430" },
      sampleColumns[4],
    );
    expect(parts.columnLabel).toBe("Дата создания");
    expect(parts.valueLabel).toBe("01.02.2026 – 30.04.2026");
    expect(`${parts.columnLabel} ${parts.operatorLabel} ${parts.valueLabel}`).not.toContain("·");

    const updated = upsertColumnFilter([], { field: "WERKS", op: "eq", value: "1000" }, "WERKS");
    expect(updated).toHaveLength(1);
    expect(upsertColumnFilter(updated, null, "WERKS")).toEqual([]);

    expect(normalizeCanonicalDatasetEnv("DEV-D")).toEqual({
      label: "DEV-D",
      tone: "dev",
      readOnlyData: true,
    });
    expect(normalizeCanonicalDatasetEnv("PROD")).toEqual({
      label: "PRD",
      tone: "prd",
      readOnlyData: false,
    });
  });

  it("builds plan table route, index badges, and SQL fallback", () => {
    expect(buildPlanTableNames(sampleMeta)).toEqual(["MARA", "MARC", "VBAK"]);
    expect(formatIndexBadgeLabel(sampleMeta.queryPlan?.nodes[0]?.indexCoverage)).toEqual({
      label: "MARA~0 PRIMARY",
      tone: "success",
    });
    const generated = buildPlanSql({ ...sampleMeta.queryPlan!, generatedSql: "" }, sampleMeta);
    expect(generated).toContain("FROM   MARA AS m");
    expect(generated).toContain("LEFT JOIN MARC AS c ON m.MATNR = c.MATNR");
  });

  it("parses and describes sap-view:dataset:<datasetId> preserving case and rejecting unsafe ids", () => {
    const desc = describeDatasetView({
      datasetId: "ds_0123456789abcdef",
      title: "Материалы MARA",
      profileId: "prof-dev",
    });
    expect(desc).toEqual({
      kind: "dataset",
      viewKey: "dataset:ds_0123456789abcdef@prof-dev",
      title: "Материалы MARA",
      datasetId: "ds_0123456789abcdef",
      profileId: "prof-dev",
    });

    expect(parseSapViewKey("dataset:ds_0123456789abcdef")).toEqual({
      kind: "dataset",
      viewKey: "dataset:ds_0123456789abcdef",
      title: "Данные SAP",
      datasetId: "ds_0123456789abcdef",
    });
    expect(parseSapViewSurfaceId("sap-view:dataset:ds_0123456789abcdef@prof-dev")).toEqual({
      kind: "dataset",
      viewKey: "dataset:ds_0123456789abcdef@prof-dev",
      title: "Данные SAP",
      datasetId: "ds_0123456789abcdef",
      profileId: "prof-dev",
    });
    expect(parseSapViewKey("dataset:../etc/passwd")).toBeNull();
    expect(parseSapViewKey("dataset:ab")).toBeNull();
  });
});

describe("SapDataExplorer SSR rendering", () => {
  it("renders single-row human headers, hover-only drag handle, and formatted DATS cells", () => {
    const html = renderToStaticMarkup(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        surface="panel"
      />,
    );

    expect(html).toContain("Материал");
    expect(html).toContain("Завод");
    expect(html).toContain("Дата создания");
    expect(html).toContain("12.02.2026");
    expect(html).toContain("MARA");
    expect(html).toContain("MARC");
    expect(html).toContain('data-drag-handle-visibility="hover-only"');
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders inline card actions and fullscreen header cleanly", () => {
    const cardHtml = renderToStaticMarkup(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        onOpenFullscreen={() => {}}
        onOpenInPanel={() => {}}
        surface="card"
      />,
    );
    expect(cardHtml).toContain("DEV-D");
    expect(cardHtml).toContain("Панель");
    expect(cardHtml).toContain("На весь экран");
    expect(cardHtml).toContain("Экспорт");

    const fullHtml = renderToStaticMarkup(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        onClose={() => {}}
        surface="fullscreen"
      />,
    );
    expect(fullHtml).toContain("Обозреватель данных");
    expect(fullHtml).toContain("Колонки (7/8)");
  });

  it("renders Plan tab with clean Russian SQL title and zero internal DB engine mentions", () => {
    const html = renderToStaticMarkup(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        initialTab="plan"
        surface="fullscreen"
      />,
    );

    expect(html).toContain("Сформированный SQL-запрос");
    expect(html).not.toMatch(/duckdb|sqlite/i);
    expect(html).toContain("MARA~0 PRIMARY");
    expect(html).toContain("LEFT JOIN");
    expect(html).toContain("m.MATNR = c.MATNR");
    expect(html).toContain("INNER JOIN");
    expect(html).toContain("Pushdown подтверждён");
    expect(html).toContain('data-plan-layout="horizontal"');
  });

  it("renders Group by tab with >16 columns searchable and MANDT hidden badge", () => {
    const manyColumns: SapDatasetColumnSchema[] = [
      ...sampleColumns,
      ...Array.from({ length: 18 }, (_, i) => ({
        name: `ZFIELD_${i + 1}`,
        label: `Поле аналитики ${i + 1}`,
        sapType: "CHAR",
        sqliteType: "TEXT" as const,
        length: 12,
        key: false,
      })),
    ];
    const html = renderToStaticMarkup(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={{ ...sampleMeta, schema: manyColumns }}
        initialPage={{ ...samplePage, columns: manyColumns }}
        initialTab="groupby"
        surface="panel"
      />,
    );

    expect(html).toContain("25 колонок");
    expect(html).toContain("MANDT скрыт");
    expect(html).toContain("Группировать по");
    expect(html).toContain("Метрики");
  });

  it("renders SapDataExplorer inside SapViewSurfacePane for sap-view:dataset:<id>", () => {
    const html = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="dataset:ds_0123456789abcdef"
        workspaceId="ws-dataset-test"
      />,
    );

    expect(html).toContain('data-sap-view-key="dataset:ds_0123456789abcdef"');
    expect(html).toContain('data-slot="sap-data-explorer"');
    expect(html).toContain('data-surface="panel"');
    expect(html).toContain('data-slot="dataset-loading-skeleton"');
  });
});
