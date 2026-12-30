import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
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
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { SapReadProfileSwitcher, matchSapProfileQuery } from "../core/ui/SapReadProfileSwitcher";
import { TestSapHostProvider } from "../host/testHost.test-util";
import {
  SapTablePane,
  documentKey,
  initialTargetEnv,
  initialWhere,
  mergeQueryResult,
} from "./SapTablePane";
import { TableRowDrawer, formatAbapWhereCondition } from "./TableGrids";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};
const stubClient = (): SapApiClient => {
  const req = () => Promise.reject(new Error("RPC unavailable"));
  return {
    environmentId: "test",
    getHealth: req as SapApiClient["getHealth"],
    request: req as SapApiClient["request"],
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

const structureDoc = JSON.parse(
  '{"viewKind":"table","viewId":"structure-1","tableName":"ZORDER_S","kind":"structure","definition":{"fields":[{"fieldname":"ORDER_ID","datatype":"CHAR","leng":"10","domname":"ZORDER_ID","description":"Номер заказа","keyflag":"X"},{"fieldname":"AMOUNT","datatype":"DEC","leng":"13","domname":"ZAMOUNT","description":"Сумма","keyflag":""}]}}',
) as TableViewDocument;
const tableDoc = JSON.parse(
  '{"viewKind":"table","viewId":"table-1","tableName":"ZORDER","kind":"table","maxRows":100,"tooLarge":true,"definition":{"fields":[{"fieldname":"ORDER_ID","datatype":"CHAR","leng":"10","keyflag":"X","description":"Номер"},{"fieldname":"AMOUNT","datatype":"DEC","leng":"13","keyflag":"","description":"Сумма"}]},"data":{"fields":["ORDER_ID","AMOUNT"],"rows":[{"ORDER_ID":"0001","AMOUNT":"10.50"},{"ORDER_ID":"0002","AMOUNT":"20.00"}]}}',
) as TableViewDocument;
const vbakDoc = (
  where?: string,
  nestedWhere?: string,
): TableViewDocument & { readonly where?: string | undefined } => ({
  ...(JSON.parse(
    '{"viewKind":"table","viewId":"table-vbak","tableName":"VBAK","kind":"table","maxRows":100,"definition":{"fields":[{"fieldname":"VBELN","datatype":"CHAR","leng":"10","keyflag":"X","description":"Документ"},{"fieldname":"AUART","datatype":"CHAR","leng":"4","keyflag":"","description":"Вид заказа"}]},"data":{"fields":["VBELN","AUART"],"rows":[{"VBELN":"0000001001","AUART":"OR"}]}}',
  ) as TableViewDocument),
  ...(where !== undefined ? { where } : {}),
  ...(nestedWhere !== undefined
    ? {
        data: {
          fields: ["VBELN", "AUART"],
          rows: [{ VBELN: "0000001001", AUART: "OR" }],
          where: nestedWhere,
        } as TableViewDocument["data"],
      }
    : {}),
});
const makeEnv = (
  env: "DEV" | "DEV_DATA" | "TEST" | "PRD",
  system: string,
  client: string,
  accessMode: "read-write" | "read-only" | "restricted",
  se16Read = true,
) => ({
  env,
  system,
  client,
  baseUrl: `https://sap-${env.toLowerCase()}.example.invalid`,
  enabled: true,
  accessMode,
  writable: accessMode === "read-write",
  credentialMode: "stored" as const,
  capabilities: { st22Dumps: true, stmsStatus: env !== "DEV_DATA", se16Read, readSource: se16Read },
});

describe("table lane", () => {
  it("handles CSV injection, row filtering, mode detection, and query merging", () => {
    for (const [raw, exp] of [
      ["=1+1", "'=1+1"],
      ["+SUM(A1)", "'+SUM(A1)"],
      ["-2", "'-2"],
      ["@cmd", "'@cmd"],
      ["plain", "plain"],
      ["semi,col", '"semi,col"'],
      ["\t=1", "'\t=1"],
      ["\r=1", '"\'\r=1"'],
    ] as const)
      expect(csvCell(raw)).toBe(exp);
    const csv = csvText(["ORDER_ID", "NOTE"], [{ ORDER_ID: "0001", NOTE: "=HYPERLINK(1)" }]);
    expect(csv.includes("'=HYPERLINK(1)") && csv.endsWith("\r\n")).toBe(true);
    expect(filterTableRows(tableDoc.data?.rows ?? [], ["ORDER_ID"], "0002")).toHaveLength(1);
    expect([initialMode(structureDoc), initialMode(tableDoc)]).toEqual(["struct", "data"]);
    expect(structureFields(structureDoc, "amount").map((f) => f.fieldname)).toEqual(["AMOUNT"]);
    expect(
      normalizeTableDocument({
        viewId: "tbl-9",
        table: "MARA",
        kind: "table",
        where: "MATNR = '001'",
      }).tableName,
    ).toBe("MARA");

    const tl = mergeQueryResult(
      tableDoc,
      { viewKind: "table", tableName: "ZORDER", kind: "table", tooLarge: true, data: undefined },
      ["AMOUNT"],
    );
    expect(
      tl.snapshot.tooLarge && tl.snapshot.data === undefined && tl.columns[0] === "AMOUNT",
    ).toBe(true);
    const emptyDoc: TableViewDocument = {
      viewKind: "table",
      viewId: "table-t000",
      tableName: "T000",
      kind: "table",
      maxRows: 100,
    };
    const all = ["MANDT", "MTEXT", "ORT01", "MWAER", "ADRNR"];
    const t000 = all.map((fieldname, i) => ({
      fieldname,
      datatype: "CHAR",
      leng: "10",
      keyflag: i === 0 ? "X" : "",
      description: fieldname,
    }));
    expect(
      mergeQueryResult(
        emptyDoc,
        { definition: { fields: t000 }, data: { fields: all, rows: [{ MANDT: "000" }] } },
        [],
      ).columns,
    ).toEqual(all);
    expect(
      mergeQueryResult(emptyDoc, { data: { rows: [{ MANDT: "000", MTEXT: "SAP AG" }] } }, [])
        .columns,
    ).toEqual(["MANDT", "MTEXT"]);
    expect(
      mergeQueryResult(emptyDoc, { tooLarge: true, definition: { fields: t000 } }, []).columns,
    ).toEqual(all);
  });

  it("renders structure, data, empty state, geometry invariants, WHERE, and env switcher", () => {
    const structHtml = render(
      <SapTablePane
        client={stubClient()}
        document={structureDoc}
        nav={stubNav()}
        workspaceId="test"
      />,
    );
    expect(
      structHtml.includes("ZORDER_S") &&
        structHtml.includes("ORDER_ID") &&
        !structHtml.includes(">Данные<") &&
        !structHtml.includes("WHERE"),
    ).toBe(true);

    const dataHtml = render(
      <SapTablePane
        client={stubClient()}
        document={tableDoc}
        nav={stubNav()}
        workspaceId="ws-se16-flat"
      />,
    );
    for (const s of [
      "ZORDER",
      "Данные",
      "WHERE",
      "Только ключи",
      "CSV",
      "JSON",
      "Выборка ограничена",
      "0002",
      'aria-label="Фильтр строк"',
      "Выполнить",
      "flex-wrap",
      'data-slot="sap-tabs"',
      "focus-within:ring-2 focus-within:ring-inset",
      "data-surface-subheader",
      'data-slot="sap-table-header"',
      'data-slot="sap-table-tabs-row"',
      'data-slot="columns-popover-trigger"',
      'data-slot="sap-key-glyph"',
      'data-slot="column-resize-handle"',
      "h-auto",
      "in-data-[preview-panel-mode=inline]:h-auto",
      'data-size="compact"',
      "Выполняем…",
    ])
      expect(dataHtml).toContain(s);
    expect(dataHtml).not.toMatch(
      /flex-nowrap|ring-\[3px\]|rounded-xl|border-l-[234]|(?:emerald|amber|rose|green|red|yellow)-\d{2,3}|\bQAS\b/,
    );
    expect(
      render(
        <SapTablePane client={stubClient()} document={null} nav={stubNav()} workspaceId="test" />,
      ),
    ).toContain("sap-empty-state");

    expect([
      formatAbapWhereCondition("vbeln", "000123"),
      formatAbapWhereCondition("TEXT", "O'Reilly"),
    ]).toEqual(["VBELN = '000123'", "TEXT = 'O''Reilly'"]);
    const drawerHtml = render(
      <TableRowDrawer
        onClose={noop}
        onFilterWhere={noop}
        row={{ ORDER_ID: "0001", AMOUNT: "10.50" }}
        snapshot={tableDoc}
      />,
    );
    expect(drawerHtml).toContain('data-slot="sap-table-row-drawer"');
    expect(drawerHtml).toContain("Фильтр WHERE: ORDER_ID = &#x27;0001&#x27;");

    expect([
      initialWhere(vbakDoc("AUART = 'OR'")),
      initialWhere(vbakDoc(undefined, "KUNNR = '1000'")),
    ]).toEqual(["AUART = 'OR'", "KUNNR = '1000'"]);
    expect(documentKey(vbakDoc("AUART = 'OR'"))).not.toBe(documentKey(vbakDoc("KUNNR = '1000'")));
    expect(
      render(
        <SapTablePane
          client={stubClient()}
          document={vbakDoc("AUART = 'OR'")}
          nav={stubNav()}
          workspaceId="ws-vbak"
        />,
      ),
    ).toContain("AUART = &#x27;OR&#x27;");

    const profiles = [
      { id: "prof-dev", label: "ERP DEV", system: "DEV", client: "100" },
      { id: "prof-test", label: "ERP TEST", system: "TEST", client: "800" },
      { id: "prof-prd", label: "ERP PROD", system: "PROD", client: "800" },
    ];
    expect(matchSapProfileQuery(profiles, "TEST/800")?.id).toBe("prof-test");
    expect(
      render(
        <SapReadProfileSwitcher
          boundProfile={profiles[0]}
          onChange={noop}
          profiles={profiles}
          readProfileId="prof-test"
        />,
      ),
    ).toContain("RO · ERP TEST");

    const wsId = "ws-se16-landscape";
    useSapStore.getState().setActiveWorkspace(wsId);
    useSapStore.setState((s) => ({
      byWorkspaceId: {
        ...s.byWorkspaceId,
        [wsId]: {
          ...s.byWorkspaceId[wsId]!,
          workspace: {
            workspaceId: wsId,
            transports: [],
            profile: {
              id: "prof-erp",
              label: "ERP",
              system: "DEV",
              client: "110",
              environments: {
                DEV: makeEnv("DEV", "DEV", "110", "read-write"),
                TEST: makeEnv("TEST", "TEST", "220", "read-only"),
                PRD: makeEnv("PRD", "PRD", "330", "restricted", false),
              },
            },
          },
        },
      },
    }));
    try {
      const html = render(
        <SapTablePane
          client={stubClient()}
          document={tableDoc}
          nav={stubNav()}
          workspaceId={wsId}
        />,
      );
      expect(html).toContain('data-env-option="PRD" data-locked="true" disabled=""');
      expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(/110|220|330|QAS/);
    } finally {
      useSapStore.getState().disposeWorkspace(wsId);
    }

    const withDevD = {
      workspaceId: "ws-se16-dev-data",
      transports: [],
      profile: {
        id: "prof-erp",
        label: "ERP",
        system: "ERP-DEV",
        client: "110",
        environments: {
          DEV: makeEnv("DEV", "ERP-DEV", "110", "read-write"),
          DEV_DATA: makeEnv("DEV_DATA", "ERP-DEV", "210", "read-only"),
          TEST: makeEnv("TEST", "ERP-TEST", "220", "read-only"),
        },
      },
    };
    const devDHtml = render(
      <SapTablePane
        client={stubClient()}
        document={tableDoc}
        nav={stubNav()}
        workspace={withDevD}
        workspaceId={withDevD.workspaceId}
      />,
    );
    expect(
      devDHtml.includes('data-active="true" data-env-option="DEV_DATA"') &&
        !devDHtml.includes('data-slot="sap-table-env-status"') &&
        devDHtml.match(/DEV-D/g)?.length === 1,
    ).toBe(true);
    const noDevDHtml = render(
      <SapTablePane
        client={stubClient()}
        document={tableDoc}
        nav={stubNav()}
        workspace={{
          ...withDevD,
          profile: {
            ...withDevD.profile,
            environments: {
              DEV: withDevD.profile.environments.DEV,
              TEST: withDevD.profile.environments.TEST,
            },
          },
        }}
        workspaceId="ws-se16-no-dev-data"
      />,
    );
    expect(
      noDevDHtml.includes('data-active="true" data-env-option="DEV"') &&
        !noDevDHtml.includes('data-env-option="DEV_DATA"'),
    ).toBe(true);

    const testEnvDoc: TableViewDocument = { ...tableDoc, targetEnv: "TEST" };
    expect(initialTargetEnv(testEnvDoc)).toBe("TEST");
    expect(documentKey(testEnvDoc)).not.toBe(documentKey({ ...tableDoc, targetEnv: "DEV_DATA" }));
    const testEnvHtml = render(
      <SapTablePane
        client={stubClient()}
        document={testEnvDoc}
        nav={stubNav()}
        workspace={withDevD}
        workspaceId="ws-se16-target-test"
      />,
    );
    expect(testEnvHtml).toContain('data-active="true" data-env-option="TEST"');
    expect(testEnvHtml).toContain('data-sap-env-status="TEST"');
  });
});
