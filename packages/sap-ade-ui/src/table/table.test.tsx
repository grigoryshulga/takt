import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  csvCell,
  csvText,
  filterTableRows,
  initialMode,
  normalizeTableDocument,
  structureFields,
  type TableViewDocument,
} from "../core/models";
import { SapReadProfileSwitcher, matchSapProfileQuery } from "../core/ui/SapReadProfileSwitcher";
import { SapTablePane, mergeQueryResult } from "./SapTablePane";
import { TableRowDrawer, formatAbapWhereCondition } from "./TableRowDrawer";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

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

const structureDocument: TableViewDocument = {
  viewKind: "table",
  viewId: "structure-1",
  tableName: "ZORDER_S",
  kind: "structure",
  definition: {
    fields: [
      {
        fieldname: "ORDER_ID",
        datatype: "CHAR",
        leng: "10",
        domname: "ZORDER_ID",
        description: "Номер заказа",
        keyflag: "X",
      },
      {
        fieldname: "AMOUNT",
        datatype: "DEC",
        leng: "13",
        domname: "ZAMOUNT",
        description: "Сумма",
        keyflag: "",
      },
    ],
  },
};

const tableDocument: TableViewDocument = {
  viewKind: "table",
  viewId: "table-1",
  tableName: "ZORDER",
  kind: "table",
  maxRows: 100,
  tooLarge: true,
  definition: {
    fields: [
      { fieldname: "ORDER_ID", datatype: "CHAR", leng: "10", keyflag: "X", description: "Номер" },
      { fieldname: "AMOUNT", datatype: "DEC", leng: "13", keyflag: "", description: "Сумма" },
    ],
  },
  data: {
    fields: ["ORDER_ID", "AMOUNT"],
    rows: [
      { ORDER_ID: "0001", AMOUNT: "10.50" },
      { ORDER_ID: "0002", AMOUNT: "20.00" },
    ],
  },
};

describe("table lane", () => {
  it("neutralizes spreadsheet formula injection in CSV cells", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+SUM(A1)")).toBe("'+SUM(A1)");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("semi,col")).toBe('"semi,col"');

    const csv = csvText(["ORDER_ID", "NOTE"], [{ ORDER_ID: "0001", NOTE: "=HYPERLINK(1)" }]);
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("filters ordered-table rows by the visible columns", () => {
    const rows = tableDocument.data?.rows ?? [];
    expect(filterTableRows(rows, ["ORDER_ID"], "0002")).toHaveLength(1);
    expect(filterTableRows(rows, ["AMOUNT"], "10.")).toHaveLength(1);
    expect(filterTableRows(rows, ["ORDER_ID"], "missing")).toHaveLength(0);
    expect(filterTableRows(rows, ["ORDER_ID"], "  ")).toHaveLength(2);
  });

  it("detects structure mode and filters structure fields", () => {
    expect(initialMode(structureDocument)).toBe("struct");
    expect(initialMode(tableDocument)).toBe("data");
    expect(structureFields(structureDocument, "amount").map((field) => field.fieldname)).toEqual([
      "AMOUNT",
    ]);
    expect(structureFields(structureDocument, "")).toHaveLength(2);
  });

  it("neutralizes each formula trigger at the start of a CSV cell", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\t=1")).toBe("'\t=1");
    expect(csvCell("\r=1")).toBe('"\'\r=1"');
    for (const cell of ["=1", "+1", "-1", "@1", "\t=1", "\r=1"]) {
      const text = csvCell(cell);
      const body = text.startsWith('"') ? text.slice(1, -1) : text;
      expect(body.startsWith("'")).toBe(true);
    }
  });

  it("clears stale rows on a too-large response and preserves selected columns", () => {
    const result: TableViewDocument = {
      viewKind: "table",
      tableName: "ZORDER",
      kind: "table",
      tooLarge: true,
      data: undefined,
    };
    const merged = mergeQueryResult(tableDocument, result, ["AMOUNT"]);

    expect(merged.snapshot.tooLarge).toBe(true);
    expect(merged.snapshot.data).toBeUndefined();
    expect(merged.columns).toEqual(["AMOUNT"]);
    expect(merged.snapshot.tableName).toBe("ZORDER");
  });

  it("keeps requested columns when a query returns key-augmented fields", () => {
    const result: TableViewDocument = {
      viewKind: "table",
      tableName: "ZORDER",
      kind: "table",
      data: { fields: ["ORDER_ID", "AMOUNT"], rows: [{ ORDER_ID: "1", AMOUNT: "2" }] },
    };
    const merged = mergeQueryResult(tableDocument, result, ["AMOUNT"]);

    expect(merged.columns).toEqual(["AMOUNT"]);
    expect(merged.snapshot.data?.rows).toHaveLength(1);
  });

  it("initializes default columns when first SE16 query populates an initially empty snapshot", () => {
    const emptyDocument: TableViewDocument = {
      viewKind: "table",
      viewId: "table-t000",
      tableName: "T000",
      kind: "table",
      maxRows: 100,
    };
    const t000Fields = [
      { fieldname: "MANDT", datatype: "CLNT", leng: "3", keyflag: "X", description: "Мандант" },
      { fieldname: "MTEXT", datatype: "CHAR", leng: "25", keyflag: "", description: "Описание" },
      { fieldname: "ORT01", datatype: "CHAR", leng: "25", keyflag: "", description: "Город" },
      { fieldname: "MWAER", datatype: "CUKY", leng: "5", keyflag: "", description: "Валюта" },
      { fieldname: "ADRNR", datatype: "CHAR", leng: "10", keyflag: "", description: "Адрес" },
    ];
    const queryResult: TableViewDocument = {
      viewKind: "table",
      tableName: "T000",
      kind: "table",
      definition: { fields: t000Fields },
      data: {
        fields: ["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"],
        rows: [
          { MANDT: "000", MTEXT: "SAP AG", ORT01: "Walldorf", MWAER: "EUR", ADRNR: "0000000001" },
        ],
      },
    };

    const mergedWithDataFields = mergeQueryResult(emptyDocument, queryResult, []);
    expect(mergedWithDataFields.columns).toEqual(["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"]);

    const mergedWithDefinitionOnly = mergeQueryResult(
      emptyDocument,
      {
        definition: { fields: t000Fields },
        data: { rows: [{ MANDT: "000", MTEXT: "SAP AG" }] },
      },
      [],
    );
    expect(mergedWithDefinitionOnly.columns).toEqual(["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"]);

    const mergedWithRowsOnly = mergeQueryResult(
      emptyDocument,
      {
        data: { rows: [{ MANDT: "000", MTEXT: "SAP AG" }] },
      },
      [],
    );
    expect(mergedWithRowsOnly.columns).toEqual(["MANDT", "MTEXT"]);

    const mergedOnTooLarge = mergeQueryResult(
      emptyDocument,
      {
        tooLarge: true,
        definition: { fields: t000Fields },
      },
      [],
    );
    expect(mergedOnTooLarge.snapshot.data).toBeUndefined();
    expect(mergedOnTooLarge.columns).toEqual(["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"]);
  });

  it("renders a structure document without a data mode switch", () => {
    const html = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={structureDocument}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("ZORDER_S");
    expect(html).toContain("ORDER_ID");
    expect(html).toContain("Номер заказа");
    expect(html).toContain("Структура");
    expect(html).not.toContain(">Данные<");
    expect(html).not.toContain("WHERE");
  });

  it("renders a data document with the query bar and the too-large warning", () => {
    const html = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={tableDocument}
        nav={stubNav()}
        workspaceId="test"
      />,
    );

    expect(html).toContain("ZORDER");
    expect(html).toContain("Данные");
    expect(html).toContain("WHERE");
    expect(html).toContain("Только ключи");
    expect(html).toContain("CSV");
    expect(html).toContain("JSON");
    expect(html).toContain("Выборка ограничена");
    expect(html).toContain("0002");
  });

  it("renders an empty state without a document", () => {
    const html = renderToStaticMarkup(
      <SapTablePane client={stubClient()} document={null} nav={stubNav()} workspaceId="test" />,
    );

    expect(html).toContain("Таблица SAP");
    expect(html).toContain("sap-empty-state");
  });

  it("normalizes core table view documents and merges flat sap.view.queryTable results", () => {
    const normalized = normalizeTableDocument({
      viewId: "tbl-9",
      table: "MARA",
      kind: "table",
      where: "MATNR = '001'",
    });
    expect(normalized.tableName).toBe("MARA");
    expect(normalized.where).toBe("MATNR = '001'");

    const merged = mergeQueryResult(
      tableDocument,
      {
        data: {
          fields: ["ORDER_ID", "AMOUNT"],
          rows: [{ ORDER_ID: "0003", AMOUNT: "42.00" }],
        },
        tooLarge: false,
      },
      ["ORDER_ID", "AMOUNT"],
    );
    expect(merged.snapshot.data?.rows).toEqual([{ ORDER_ID: "0003", AMOUNT: "42.00" }]);
    expect(merged.snapshot.tooLarge).toBe(false);
  });

  it("formats ABAP WHERE conditions and renders 1-click WHERE buttons in TableRowDrawer", () => {
    expect(formatAbapWhereCondition("vbeln", "000123")).toBe("VBELN = '000123'");
    expect(formatAbapWhereCondition("TEXT", "O'Reilly")).toBe("TEXT = 'O''Reilly'");
    expect(formatAbapWhereCondition("KUNNR", null)).toBe("KUNNR = ''");

    const html = renderToStaticMarkup(
      <TableRowDrawer
        onClose={() => {}}
        onFilterWhere={() => {}}
        row={{ ORDER_ID: "0001", AMOUNT: "10.50" }}
        snapshot={tableDocument}
      />,
    );
    expect(html).toContain("Фильтр WHERE: ORDER_ID = &#x27;0001&#x27;");
    expect(html).toContain("Фильтр WHERE: AMOUNT = &#x27;10.50&#x27;");
  });

  it("matches SAP profiles by id, label, route, or system and renders RO badge in SapReadProfileSwitcher", () => {
    const profiles = [
      { id: "prof-dev", label: "ERP DEV", system: "DEV", client: "100" },
      { id: "prof-test", label: "ERP TEST", system: "TEST", client: "800" },
      { id: "prof-prd", label: "ERP PROD", system: "PROD", client: "800" },
    ];
    expect(matchSapProfileQuery(profiles, "prof-test")?.id).toBe("prof-test");
    expect(matchSapProfileQuery(profiles, "ERP TEST")?.id).toBe("prof-test");
    expect(matchSapProfileQuery(profiles, "TEST/800")?.id).toBe("prof-test");
    expect(matchSapProfileQuery(profiles, "TEST 800")?.id).toBe("prof-test");
    expect(matchSapProfileQuery(profiles, "DEV")?.id).toBe("prof-dev");
    expect(matchSapProfileQuery(profiles, "TEST")?.id).toBe("prof-test");
    expect(matchSapProfileQuery(profiles, "PRD")?.id).toBe("prof-prd");
    expect(matchSapProfileQuery(profiles, "PROD")?.id).toBe("prof-prd");
    expect(matchSapProfileQuery(profiles, "UNKNOWN")).toBeNull();

    const aliasProfiles = [
      { id: "p-1", label: "DEV", system: "S4D", client: "100", defaultEnv: "DEV" as const },
      { id: "p-2", label: "TEST", system: "S4T", client: "100", defaultEnv: "TEST" as const },
      { id: "p-3", label: "PRD", system: "S4P", client: "100", defaultEnv: "PRD" as const },
    ];
    expect(matchSapProfileQuery(aliasProfiles, "DEV")?.id).toBe("p-1");
    expect(matchSapProfileQuery(aliasProfiles, "TEST")?.id).toBe("p-2");
    expect(matchSapProfileQuery(aliasProfiles, "PRD")?.id).toBe("p-3");
    expect(matchSapProfileQuery(aliasProfiles, "PROD")?.id).toBe("p-3");

    const html = renderToStaticMarkup(
      <SapReadProfileSwitcher
        boundProfile={profiles[0]}
        onChange={() => {}}
        profiles={profiles}
        readProfileId="prof-test"
      />,
    );
    expect(html).toContain('data-readonly-override="true"');
    expect(html).toContain("RO · ERP TEST");
  });

  it("Issue #44: renders unified WHERE + inline row filter bar and structured TableRowDrawer slot", () => {
    const paneHtml = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={tableDocument}
        nav={stubNav()}
        workspaceId="test"
      />,
    );
    expect(paneHtml).toContain("WHERE");
    expect(paneHtml).toContain('aria-label="Фильтр строк"');
    expect(paneHtml).toContain("Выполнить");
    expect(paneHtml).toContain("flex-wrap");
    expect(paneHtml).not.toContain("flex-nowrap");
    expect(paneHtml).toContain('data-slot="sap-tabs"');
    expect(paneHtml).toContain("focus-within:ring-2 focus-within:ring-inset");
    expect(paneHtml).not.toContain("ring-[3px]");
    expect(paneHtml).not.toContain("ring-ring/24");

    const drawerHtml = renderToStaticMarkup(
      <TableRowDrawer
        onClose={() => {}}
        onFilterWhere={() => {}}
        row={{ ORDER_ID: "0001", AMOUNT: "10.50" }}
        snapshot={tableDocument}
      />,
    );
    expect(drawerHtml).toContain('data-slot="sap-table-row-drawer"');
  });

  it("takt #47: renders DEV | TEST | PROD SapEnvSwitcher in SE16 with locked PROD SE16 and respects UI row limit", () => {
    const wsId = "ws-se16-landscape";
    useSapStore.getState().setActiveWorkspace(wsId);
    useSapStore.setState((state) => ({
      byWorkspaceId: {
        ...state.byWorkspaceId,
        [wsId]: {
          ...state.byWorkspaceId[wsId]!,
          workspace: {
            workspaceId: wsId,
            profile: {
              id: "prof-erp",
              label: "ERP",
              system: "DEV",
              client: "110",
              environments: {
                DEV: {
                  env: "DEV",
                  system: "DEV",
                  client: "110",
                  baseUrl: "https://sap-dev.local",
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
                TEST: {
                  env: "TEST",
                  system: "TEST",
                  client: "220",
                  baseUrl: "https://sap-test.local",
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
                PRD: {
                  env: "PRD",
                  system: "PRD",
                  client: "330",
                  baseUrl: "https://sap-prd.local",
                  enabled: true,
                  accessMode: "restricted",
                  writable: false,
                  credentialMode: "stored",
                  capabilities: {
                    st22Dumps: true,
                    stmsStatus: true,
                    se16Read: false,
                    readSource: false,
                  },
                },
              },
            },
            transports: [],
          },
        },
      },
    }));
    try {
      const paneHtml = renderToStaticMarkup(
        <SapTablePane
          client={stubClient()}
          document={tableDocument}
          nav={stubNav()}
          workspaceId={wsId}
        />,
      );
      const visibleText = paneHtml.replace(/<[^>]+>/g, " ");
      expect(paneHtml).toContain('data-slot="sap-env-switcher"');
      expect(paneHtml).toContain('data-env-option="PRD" data-locked="true" disabled=""');
      expect(visibleText).not.toContain("110");
      expect(visibleText).not.toContain("220");
      expect(visibleText).not.toContain("330");
      expect(paneHtml).not.toContain("QAS");
    } finally {
      useSapStore.getState().disposeWorkspace(wsId);
    }
  });

  it("MR-10A: renders single-row SE16 subheader with SapAlert compact, CLS=0 pending labels, and flat invariants", () => {
    const html = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={tableDocument}
        nav={stubNav()}
        workspaceId="ws-se16-flat"
      />,
    );

    expect(html).toContain("data-surface-subheader");
    expect(html).toContain('data-slot="sap-table-header"');
    expect(html).toContain('data-slot="sap-table-tabs-row"');
    expect(html).toContain('data-slot="columns-popover-trigger"');
    expect(html).toContain('data-slot="sap-key-glyph"');
    expect(html).toContain('data-slot="column-resize-handle"');
    expect(html).toContain("Колонки");
    expect(html).toContain("h-auto");
    expect(html).toContain("in-data-[preview-panel-mode=inline]:h-auto");
    expect(html).toContain("flex-wrap");
    expect(html).not.toContain("in-data-[preview-panel-mode=inline]:h-7");
    expect(html).not.toContain("flex-nowrap");
    expect(html).toContain('data-size="compact"');
    expect(html).toContain("Выполняем…");
    expect(html).not.toContain("rounded-xl");
    expect(html).not.toMatch(
      /border-l-[234]|(?:emerald|amber|rose|green|red|yellow)-\d{2,3}|\bQAS\b/,
    );
  });

  it("takt #233: defaults SE16 to DEV-D when DEV_DATA is configured without duplicating contour badges, and falls back to DEV when absent", () => {
    const withDevDataWorkspace = {
      workspaceId: "ws-se16-dev-data",
      profile: {
        id: "prof-erp",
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
      },
      transports: [],
    };

    const withDevDataHtml = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={tableDocument}
        nav={stubNav()}
        workspace={withDevDataWorkspace}
        workspaceId={withDevDataWorkspace.workspaceId}
      />,
    );
    expect(withDevDataHtml).toContain('data-active="true" data-env-option="DEV_DATA"');
    expect(withDevDataHtml).toContain("lucide-database");
    expect(withDevDataHtml).toContain("DEV-D");
    expect(withDevDataHtml).not.toContain('data-slot="sap-table-env-status"');
    expect(withDevDataHtml.match(/DEV-D/g)?.length).toBe(1);
    expect(withDevDataHtml.replace(/<[^>]+>/g, " ")).not.toContain("210");

    const withoutDevDataHtml = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={tableDocument}
        nav={stubNav()}
        workspace={{
          ...withDevDataWorkspace,
          profile: {
            ...withDevDataWorkspace.profile,
            environments: {
              DEV: withDevDataWorkspace.profile.environments.DEV,
              TEST: withDevDataWorkspace.profile.environments.TEST,
            },
          },
        }}
        workspaceId="ws-se16-no-dev-data"
      />,
    );
    expect(withoutDevDataHtml).toContain('data-active="true" data-env-option="DEV"');
    expect(withoutDevDataHtml).not.toContain("DEV-D");
    expect(withoutDevDataHtml).not.toContain('data-env-option="DEV_DATA"');
  });
});
