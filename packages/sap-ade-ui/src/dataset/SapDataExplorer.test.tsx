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

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};
const stubClient = (): SapApiClient => {
  const req = (() => Promise.reject(new Error("RPC unavailable"))) as SapApiClient["request"];
  return {
    environmentId: "test",
    getHealth: req as SapApiClient["getHealth"],
    request: req,
    subscribeEvents: () => noop,
  };
};
const stubNav = () =>
  ({
    ...Object.fromEntries(
      "openDiff openInspector openTable openHistory openObjectDefinition openWorktreeTab openOperations openRepository openLocalFile openSettings insertChatReference requestMaximize"
        .split(" ")
        .map((k) => [k, noop]),
    ),
    refreshShellMetrics: () => Promise.resolve(),
  }) as unknown as SapLaneNavigation;

const cols = JSON.parse(
  '[{"name":"MANDT","description":"Мандант","sapType":"CLNT","sqliteType":"TEXT","length":3,"key":true},{"name":"MATNR","label":"Материал","description":"Номер материала","sapType":"CHAR","sqliteType":"TEXT","length":18,"key":true},{"name":"WERKS","description":"Завод","sapType":"CHAR","sqliteType":"TEXT","length":4,"key":true},{"name":"MTART","label":"Тип","description":"Вид материала","sapType":"CHAR","sqliteType":"TEXT","length":4,"key":false},{"name":"ERSDA","label":"Дата создания","sapType":"DATS","sqliteType":"TEXT","length":8,"key":false},{"name":"LABST","label":"Свободный остаток","sapType":"QUAN","sqliteType":"REAL","length":13,"key":false},{"name":"MAKTX","label":"Наименование","sapType":"CHAR","sqliteType":"TEXT","length":40,"key":false},{"name":"EMPTY_COL","label":"Пустое примечание","sapType":"CHAR","sqliteType":"TEXT","length":20,"key":false}]',
) as readonly SapDatasetColumnSchema[];
const sampleMeta: SapDatasetMetadata = {
  ...(JSON.parse(
    '{"datasetId":"ds_0123456789abcdef","tableName":"MARA","title":"Материалы и заводы","env":"DEV-D","rowCount":128,"elapsedMs":184,"queryPlan":{"kind":"compose","nodes":[{"alias":"m","table":"MARA","env":"DEV-D","rowCount":1240,"where":"MTART IN (\'FERT\', \'HALB\')","indexCoverage":{"status":"primary_key","matchedIndex":{"name":"0","dbIndex":"MARA~0","primary":true,"unique":true,"fields":["MANDT","MATNR"],"matchedFields":["MATNR"],"missingLeadingFields":[]},"allIndexes":[],"sizeCategory":2,"largeTable":false,"warnings":[],"antiPatterns":[],"recommendations":[]}},{"alias":"c","table":"MARC","env":"DEV-D","rowCount":3810,"where":"WERKS IN (\'1000\', \'2000\')","indexCoverage":{"status":"primary_key","matchedIndex":{"name":"0","dbIndex":"MARC~0","primary":true,"unique":true,"fields":["MANDT","MATNR","WERKS"],"matchedFields":["MATNR","WERKS"],"missingLeadingFields":[]},"allIndexes":[],"sizeCategory":3,"largeTable":false,"warnings":[],"antiPatterns":[],"recommendations":[]}},{"alias":"v","table":"VBAK","env":"TEST","rowCount":420,"where":"VKORG = \'1000\'","indexCoverage":{"status":"primary_key","matchedIndex":{"name":"0","dbIndex":"VBAK~0","primary":true,"unique":true,"fields":["MANDT","VBELN"],"matchedFields":["VBELN"],"missingLeadingFields":[]},"allIndexes":[],"sizeCategory":3,"largeTable":false,"warnings":[],"antiPatterns":[],"recommendations":[]}}],"joins":[{"type":"left","leftAlias":"m","rightAlias":"c","keys":[{"leftColumn":"MATNR","rightColumn":"MATNR"}]},{"type":"inner","leftAlias":"c","rightAlias":"v","keys":[{"leftColumn":"MATNR","rightColumn":"MATNR"}]}],"where":["c.WERKS = \'1000\'"],"orderBy":["m.MATNR ASC"],"generatedSql":"SELECT m.MATNR, m.MTART, c.WERKS, c.LABST, m.ERSDA\\nFROM MARA AS m\\nLEFT JOIN MARC AS c ON m.MATNR = c.MATNR\\nINNER JOIN VBAK AS v ON c.MATNR = v.MATNR\\nWHERE c.WERKS = \'1000\'\\nORDER BY m.MATNR ASC\\nLIMIT 128;"}}',
  ) as Omit<SapDatasetMetadata, "schema">),
  schema: cols,
};
const samplePage: SapDatasetPageResult = {
  datasetId: "ds_0123456789abcdef",
  table: "MARA",
  title: "Материалы и заводы",
  env: "DEV-D",
  columns: cols,
  rows: JSON.parse(
    '[{"MANDT":"100","MATNR":"100-4820","WERKS":"1000","MTART":"FERT","ERSDA":"20260212","LABST":1420,"MAKTX":"Корпус редуктора","EMPTY_COL":""},{"MANDT":"100","MATNR":"100-4825","WERKS":"1000","MTART":"HALB","ERSDA":"20260218","LABST":860,"MAKTX":"Вал приводной M16","EMPTY_COL":null}]',
  ),
  offset: 0,
  limit: 100,
  totalRows: 128,
  totalFiltered: 42,
  elapsedMs: 6,
};

describe("dataset utils & sap-view routing", () => {
  it("handles labels, DATS, column prefs, filter chips, envs, plan SQL, and view keys", () => {
    expect(resolveColumnLabel(cols[1]!)).toBe("Материал");
    expect(resolveColumnLabel(cols[2]!)).toBe("Завод");
    expect(formatSapDatsValue("20260212")).toBe("12.02.2026");
    expect(formatSapDatsValue("00000000")).toBe("");
    expect(normalizeDatsToInputIso("20260212")).toBe("2026-02-12");
    expect(normalizeDateInputToSapDats("12.02.2026")).toBe("20260212");

    const applied = applyColumnPrefs(cols, null);
    expect(
      applied.hiddenSet.has("MANDT") && applied.visibleColumns.some((c) => c.name === "MATNR"),
    ).toBe(true);
    expect(
      reconcileColumnPrefs(cols, {
        orderedCols: cols.map((c) => c.name),
        hiddenCols: cols.map((c) => c.name),
      }).hiddenCols.length,
    ).toBe(cols.length - 1);
    expect(reorderColumnList(["MATNR", "WERKS", "MTART"], "MTART", "MATNR", "before")).toEqual([
      "MTART",
      "MATNR",
      "WERKS",
    ]);
    expect(findEmptyColumnNames(cols, samplePage.rows)).toEqual(["EMPTY_COL"]);

    expect(
      formatFilterChipParts(
        { field: "ERSDA", op: "between", value: "20260201", valueTo: "20260430" },
        cols[4],
      ),
    ).toEqual({
      columnLabel: "Дата создания",
      operatorLabel: "между",
      valueLabel: "01.02.2026 – 30.04.2026",
    });
    const upd = upsertColumnFilter([], { field: "WERKS", op: "eq", value: "1000" }, "WERKS");
    expect(upd).toHaveLength(1);
    expect(upsertColumnFilter(upd, null, "WERKS")).toEqual([]);
    expect(normalizeCanonicalDatasetEnv("DEV-D").readOnlyData).toBe(true);
    expect(normalizeCanonicalDatasetEnv("PROD").label).toBe("PRD");

    expect(buildPlanTableNames(sampleMeta)).toEqual(["MARA", "MARC", "VBAK"]);
    expect(formatIndexBadgeLabel(sampleMeta.queryPlan?.nodes[0]?.indexCoverage)).toEqual({
      label: "MARA~0 PRIMARY",
      tone: "success",
    });
    const sql = buildPlanSql({ ...sampleMeta.queryPlan!, generatedSql: "" }, sampleMeta);
    expect(
      sql.includes("FROM   MARA AS m") && sql.includes("LEFT JOIN MARC AS c ON m.MATNR = c.MATNR"),
    ).toBe(true);

    expect(
      describeDatasetView({
        datasetId: "ds_0123456789abcdef",
        title: "Материалы MARA",
        profileId: "prof-dev",
      })?.viewKey,
    ).toBe("dataset:ds_0123456789abcdef@prof-dev");
    expect(parseSapViewKey("dataset:ds_0123456789abcdef")).toMatchObject({
      datasetId: "ds_0123456789abcdef",
    });
    expect(parseSapViewSurfaceId("sap-view:dataset:ds_0123456789abcdef@prof-dev")).toMatchObject({
      profileId: "prof-dev",
    });
    expect(parseSapViewKey("dataset:../etc/passwd")).toBeNull();
  });
});

describe("SapDataExplorer SSR rendering", () => {
  it("renders panel, card, fullscreen, Plan, Group by, and SapViewSurfacePane", () => {
    const panelHtml = render(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        surface="panel"
      />,
    );
    for (const s of [
      "Материал",
      "Завод",
      "Дата создания",
      "12.02.2026",
      "MARA",
      "MARC",
      'data-drag-handle-visibility="hover-only"',
    ])
      expect(panelHtml).toContain(s);
    expect(panelHtml).not.toMatch(/border-l-[234]/);

    const cardHtml = render(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        onOpenFullscreen={noop}
        onOpenInPanel={noop}
        surface="card"
      />,
    );
    for (const s of ["DEV-D", "Панель", "На весь экран", "Экспорт"]) expect(cardHtml).toContain(s);

    const fullHtml = render(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        onClose={noop}
        surface="fullscreen"
      />,
    );
    expect(fullHtml.includes("Обозреватель данных") && fullHtml.includes("Колонки (7/8)")).toBe(
      true,
    );

    const planHtml = render(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={sampleMeta}
        initialPage={samplePage}
        initialTab="plan"
        surface="fullscreen"
      />,
    );
    for (const s of [
      "Сформированный SQL-запрос",
      "MARA~0 PRIMARY",
      "LEFT JOIN",
      "m.MATNR = c.MATNR",
      "INNER JOIN",
      "Pushdown подтверждён",
      'data-plan-layout="horizontal"',
    ])
      expect(planHtml).toContain(s);
    expect(planHtml).not.toMatch(/duckdb|sqlite/i);

    const manyCols: SapDatasetColumnSchema[] = [
      ...cols,
      ...Array.from({ length: 18 }, (_, i) => ({
        name: `ZFIELD_${i + 1}`,
        label: `Поле ${i + 1}`,
        sapType: "CHAR",
        sqliteType: "TEXT" as const,
        length: 12,
        key: false,
      })),
    ];
    const gbHtml = render(
      <SapDataExplorer
        client={stubClient()}
        datasetId={sampleMeta.datasetId}
        initialMeta={{ ...sampleMeta, schema: manyCols }}
        initialPage={{ ...samplePage, columns: manyCols }}
        initialTab="groupby"
        surface="panel"
      />,
    );
    for (const s of ["25 колонок", "MANDT скрыт", "Группировать по", "Метрики"])
      expect(gbHtml).toContain(s);

    const paneHtml = render(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        viewKey="dataset:ds_0123456789abcdef"
        workspaceId="ws-dataset-test"
      />,
    );
    for (const s of [
      'data-sap-view-key="dataset:ds_0123456789abcdef"',
      'data-slot="sap-data-explorer"',
      'data-surface="panel"',
      'data-slot="dataset-loading-skeleton"',
    ])
      expect(paneHtml).toContain(s);
  });
});
