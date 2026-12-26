import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  groupSourceMatches,
  normalizeDdicDefinition,
  parseRepositoryQuery,
  type Workspace,
} from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { DDIC_OBJECT_TYPES } from "../navigation/codeNavigation";
import * as dm from "./ddicDefinitionModel";
import { detectLocalDdicKind, parseDdicXml, parseLocalDdicXml } from "./ddicXmlParser";
import * as od from "./ObjectDefinitionView";
import * as pb from "./packageBrowserModel";
import {
  RepositoryCodeSearchTab,
  resolveInitialCodeSearchPackages,
} from "./RepositoryCodeSearchTab";
import { repositoryReference } from "./RepositoryReferenceBox";
import * as rm from "./repositoryModel";
import * as rs from "./RepositorySearchTab";
import { SapRepositoryPane } from "./SapRepositoryPane";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};
const makeNav = () =>
  ({
    ...Object.fromEntries(
      "openDiff openInspector openTable openHistory openObjectDefinition openWorktreeTab openOperations openRepository openLocalFile openSettings insertChatReference requestMaximize notify"
        .split(" ")
        .map((k) => [k, vi.fn()]),
    ),
    refreshShellMetrics: vi.fn(async () => {}),
  }) as unknown as SapLaneNavigation;
const makeClient = (fn?: (m: string, p?: unknown) => unknown): SapApiClient => ({
  environmentId: "env-1",
  getHealth: vi.fn() as never,
  subscribeEvents: () => noop,
  request: vi.fn(async (m: string, p?: unknown) => (fn ? fn(m, p) : {})) as SapApiClient["request"],
});
const workspace: Workspace = {
  workspaceId: "ws-1",
  profile: {
    id: "p1",
    label: "ERP DEV",
    system: "DEV01",
    client: "100",
    baseUrl: "https://sap.example.invalid",
  },
  transports: [],
};

const TABL_XML = `<abapGit version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD02V><TABNAME>ZTAKT_ORD_HDR</TABNAME><TABCLASS>TRANSP</TABCLASS><DDTEXT>Order Header &amp; Metadata</DDTEXT><CONTFLAG>A</CONTFLAG></DD02V><DD03P_TABLE><DD03P><FIELDNAME>ORDER_ID</FIELDNAME><KEYFLAG>X</KEYFLAG><ROLLNAME>ZDE_ORDER_ID</ROLLNAME><DATATYPE>CHAR</DATATYPE><LENG>000016</LENG><NOTNULL>X</NOTNULL><DDTEXT>Sales order</DDTEXT></DD03P><DD03P><FIELDNAME>STATUS</FIELDNAME><ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME><DATATYPE>CHAR</DATATYPE><LENG>000002</LENG><DDTEXT>Status</DDTEXT></DD03P><DD03P><FIELDNAME>NET_AMOUNT</FIELDNAME><ROLLNAME>ZDE_NET_AMOUNT</ROLLNAME><DATATYPE>DEC</DATATYPE><LENG>000021</LENG><DECIMALS>000007</DECIMALS></DD03P><DD03P><FIELDNAME>.INCLUDE</FIELDNAME><PRECFIELD>ZST_AUDIT_FIELDS</PRECFIELD></DD03P></DD03P_TABLE></asx:values></asx:abap></abapGit>`;
const STRUCT_XML = `<abapGit version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD02V><TABNAME>ZST_ORDER_ITEM</TABNAME><TABCLASS>INTTAB</TABCLASS></DD02V><DD03P_TABLE><DD03P><FIELDNAME>ITEM_NO</FIELDNAME><ROLLNAME>POSNR</ROLLNAME><DATATYPE>NUMC</DATATYPE><LENG>000006</LENG></DD03P></DD03P_TABLE></asx:values></asx:abap></abapGit>`;
const DTEL_XML = `<abapGit version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD04V><ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME><DOMNAME>ZDO_ORDER_STATUS</DOMNAME><DATATYPE>CHAR</DATATYPE><LENG>000002</LENG><OUTPUTLEN>000002</OUTPUTLEN><REPTEXT>Status</REPTEXT><SCRTEXT_S>Status</SCRTEXT_S><SCRTEXT_M>Order Status</SCRTEXT_M><SCRTEXT_L>Order Processing Status</SCRTEXT_L><SHLPNAME>ZSH_ORDER_STATUS</SHLPNAME></DD04V></asx:values></asx:abap></abapGit>`;
const DOMA_XML = `<abapGit version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD01V><DOMNAME>ZDO_ORDER_STATUS</DOMNAME><DATATYPE>CHAR</DATATYPE><LENG>000002</LENG><LOWERCASE>X</LOWERCASE><CONVEXIT>ALPHA</CONVEXIT><ENTITYTAB>ZTAKT_ORD_STAT</ENTITYTAB></DD01V><DD07V_TAB><DD07V><DOMVALUE_L>01</DOMVALUE_L><DDTEXT>Draft</DDTEXT></DD07V><DD07V><DOMVALUE_L>02</DOMVALUE_L><DDTEXT>Approved</DDTEXT></DD07V></DD07V_TAB></asx:values></asx:abap></abapGit>`;

describe("repository, DDIC & history", () => {
  it("handles queries, entry classification, menus, RPC open/fallback, and package breadcrumbs", async () => {
    expect([parseRepositoryQuery("cl:ZCL_TEST"), parseRepositoryQuery("tb:MARA")]).toEqual([
      { prefix: "cl", query: "ZCL_TEST", type: "CLAS" },
      { prefix: "tb", query: "MARA", type: "TABL" },
    ]);
    expect([
      rs.buildRepositorySearchRequest("ws-1", "Z*", "all"),
      rs.buildRepositorySearchRequest("ws-1", "dd:Z*", "all"),
      rs.buildRepositorySearchRequest("ws-1", "dd:Z*", "CLAS"),
      rs.buildRepositorySearchRequest("ws-1", "cl:ZCL_*", "all"),
      rs.buildRepositorySearchRequest("ws-1", "Z*", "CLAS"),
      rs.buildRepositorySearchRequest("ws-1", "Z*", "DDIC"),
    ]).toEqual([
      { payload: { workspaceId: "ws-1", query: "Z*" }, typeGroup: "" },
      { payload: { workspaceId: "ws-1", query: "Z*", typeGroup: "DDIC" }, typeGroup: "DDIC" },
      { payload: { workspaceId: "ws-1", query: "Z*", typeGroup: "DDIC" }, typeGroup: "DDIC" },
      { payload: { workspaceId: "ws-1", query: "ZCL_*", type: "CLAS" }, typeGroup: "" },
      { payload: { workspaceId: "ws-1", query: "Z*", type: "CLAS" }, typeGroup: "" },
      { payload: { workspaceId: "ws-1", query: "Z*", typeGroup: "DDIC" }, typeGroup: "DDIC" },
    ]);
    expect(
      groupSourceMatches([
        { objectType: "CLAS", objectName: "ZCL_A", lineNumber: 10, text: "a" },
        { objectType: "CLAS", objectName: "ZCL_A", lineNumber: 20, text: "b" },
      ]),
    ).toHaveLength(1);
    expect([
      repositoryReference(
        rm.entryFromObject({ type: "CLAS", name: "ZCL_TEST" }),
        workspace.profile!,
      ),
      repositoryReference(rm.entryFromObject({ type: "CLAS", name: "bad!" }), workspace.profile!),
    ]).toEqual(["SAP DEV01/100 CLAS ZCL_TEST", null]);
    expect([od.definitionPageWindow(0, 100), od.definitionPageWindow(99, 10)]).toEqual([
      { page: 0, pageCount: 4, safeOffset: 0 },
      { page: 0, pageCount: 1, safeOffset: 0 },
    ]);
    expect([
      DDIC_OBJECT_TYPES.has("DTEL"),
      resolveInitialCodeSearchPackages(undefined, ["zpkg", "ZPKG"]),
      resolveInitialCodeSearchPackages({ packages: [], userEditedPackages: true }, ["ZPKG"]),
    ]).toEqual([true, ["ZPKG"], []]);

    const devc = rm.entryFromObject({ type: "DEVC", name: "ZPKG" }),
      clas = rm.entryFromObject({ type: "CLAS", name: "ZCL_A" }),
      tabl = rm.entryFromObject({ type: "TABL", name: "MARA" }),
      longStruct = rm.entryFromObject({ type: "TABL", name: "ZST_VERY_LONG_STRUCTURE_NAME" }),
      stru = rm.entryFromObject({ type: "STRU", name: "BAPIRET2" });
    expect([
      rm.canOpenEntry(clas),
      rm.isPackageObject(devc),
      rm.canViewDefinition(stru),
      rm.MAX_TRANSPARENT_TABLE_NAME_LENGTH,
      rm.isStructureObject(longStruct),
      rm.isStructureObject(tabl),
    ]).toEqual([true, true, true, 16, true, false]);
    expect([devc, clas, tabl, longStruct].map(rs.resolveRepositoryDoubleClickAction)).toEqual([
      "package",
      "source",
      "table",
      "definition",
    ]);

    const h = {
      openSource: noop,
      openDiff: noop,
      openHistory: noop,
      checkoutObject: noop,
      openInspector: noop,
      openTable: noop,
      onOpen: noop,
    };
    expect(
      rs
        .buildRepositoryMenuGroups(clas, "", h, { readOnlyOverride: false })
        .flatMap((g) => g.items)
        .some((i) => i.id === "checkout"),
    ).toBe(true);
    expect(
      rs
        .buildRepositoryMenuGroups(clas, "", h, { readOnlyOverride: true })
        .flatMap((g) => g.items)
        .some((i) => i.id === "checkout"),
    ).toBe(false);

    const err400 = () =>
      new SapRpcError({
        code: "INVALID_DDIC_KIND",
        message: "Invalid DDIC table",
        httpStatus: 400,
        deterministicRejection: false,
      });
    const nav = makeNav();
    const client = makeClient((m, p) => {
      if (m === "sap.repository.openSource") return { path: "/tmp/zcl_a.abap", opened: true };
      if (m === "sap.table.data") {
        if ((p as { name?: string })?.name === "BAPIRET2") throw err400();
        return { definition: { name: "MARA", fields: [] }, data: { rows: [] } };
      }
      if (m === "sap.repository.children")
        return {
          entries: [
            { type: "CLAS", name: "ZCL_1" },
            { type: "DEVC", name: "ZSUB" },
          ],
        };
      if (m === "sap.objectDetails") {
        if ((p as { object?: { type?: string } })?.object?.type === "TABL") throw err400();
        return { type: "STRU", name: "BAPIRET2", attributes: [], sections: [] };
      }
      return {};
    });
    await rs.openRepositoryObjectSource(
      client,
      "ws-1",
      { type: "CLAS", name: "ZCL_A" },
      nav,
      undefined,
      { line: 12, profileId: "ro-1" },
    );
    await expect(
      rs.openRepositoryObjectDiff(client, "ws-1", { type: "CLAS", name: "ZCL_A" }, nav),
    ).rejects.toThrow("SAP PR Diff");
    const onOpenDef = vi.fn();
    await rs.openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-1",
      entry: tabl,
      nav,
      onOpenDefinition: onOpenDef,
    });
    await rs.openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-1",
      entry: rm.entryFromObject({ type: "TABL", name: "BAPIRET2" }),
      nav,
      onOpenDefinition: onOpenDef,
    });
    expect(
      [nav.openLocalFile, nav.openTable, onOpenDef].every(
        (fn) => (fn as ReturnType<typeof vi.fn>).mock.calls.length > 0,
      ),
    ).toBe(true);
    expect([
      od.resolveObjectDetailsRequestType("TABL", "ZST_VERY_LONG_STRUCTURE_NAME"),
      od.shouldRetryTableAsStructure("TABL", err400()),
    ]).toEqual(["STRUCTURE", true]);
    expect(
      (
        await od.fetchObjectDetailsWithStructureFallback({
          client,
          workspaceId: "ws-1",
          objectType: "TABL",
          objectName: "BAPIRET2",
        })
      ).details.type,
    ).toBe("STRU");

    const ch = await pb.loadPackageChildren(client, "ws-1", "ZROOT", new AbortController().signal);
    expect(pb.partitionPackageEntries(ch.entries).subpackages[0]?.name).toBe("ZSUB");
    const crumbs = pb.pushPackageCrumb(pb.pushPackageCrumb([], { name: "ZROOT" }), {
      name: "ZSUB",
    });
    expect([pb.popPackageCrumb(crumbs), pb.navigatePackageBreadcrumb(crumbs, 0)]).toEqual([
      [{ name: "ZROOT", description: "" }],
      [{ name: "ZROOT", description: "" }],
    ]);
  });

  it("parses local DDIC XML, detects DDIC navigation targets, and renders repository & DDIC views", () => {
    expect(
      ["src/a.tabl.xml", "src/a.dtel.xml", "src/a.doma.xml", "src/a.clas.abap"].map(
        detectLocalDdicKind,
      ),
    ).toEqual(["TABL", "DTEL", "DOMA", null]);
    const pt = parseDdicXml(TABL_XML, "src/ztakt_ord_hdr.tabl.xml");
    expect(
      pt.kind === "TABL" &&
        pt.tabName === "ZTAKT_ORD_HDR" &&
        pt.description === "Order Header & Metadata" &&
        pt.isTransparentTable &&
        pt.fieldCount === 4 &&
        pt.keyCount === 1 &&
        pt.fields[2]?.decimals === 7 &&
        pt.fields[3]?.isInclude,
    ).toBe(true);
    const pde = parseDdicXml(DTEL_XML);
    expect(
      pde.kind === "DTEL" &&
        pde.domainName === "ZDO_ORDER_STATUS" &&
        pde.searchHelp === "ZSH_ORDER_STATUS" &&
        pde.labels.medium === "Order Status",
    ).toBe(true);
    const pdo = parseDdicXml(DOMA_XML);
    expect(
      pdo.kind === "DOMA" &&
        pdo.lowercase &&
        pdo.conversionExit === "ALPHA" &&
        pdo.valueTable === "ZTAKT_ORD_STAT" &&
        pdo.fixedValues.length === 2,
    ).toBe(true);
    expect([parseLocalDdicXml("").ok, parseLocalDdicXml("<root><FOO>1</FOO></root>").ok]).toEqual([
      false,
      false,
    ]);

    expect([
      od.detectAttributeDdicTarget("Домен", "ZDO_ORDER_STATUS"),
      od.detectAttributeDdicTarget("Value table", "ZTAKT_ORD_STAT"),
      od.detectAttributeDdicTarget("Data element", "ZDE_ORDER_ID"),
      od.detectAttributeDdicTarget("Длина", "16"),
    ]).toEqual([
      { type: "DOMA", name: "ZDO_ORDER_STATUS" },
      { type: "TABL", name: "ZTAKT_ORD_STAT" },
      { type: "DTEL", name: "ZDE_ORDER_ID" },
      null,
    ]);
    expect([
      od.detectEntryDdicTarget({
        name: "STATUS",
        detail: "ZDE_ORDER_STATUS · CHAR(2)",
        description: "",
      }),
      od.detectEntryDdicTarget({ name: ".INCLUDE", detail: "ZST_AUDIT_FIELDS", description: "" }),
      od.detectEntryDdicTarget({ name: "RAW", detail: "CHAR(10)", description: "" }),
    ]).toEqual([
      { type: "DTEL", name: "ZDE_ORDER_STATUS" },
      { type: "TABL", name: "ZST_AUDIT_FIELDS" },
      null,
    ]);

    useSapStore.getState().patchRepositoryState("ws-1", { mode: "search" });
    const nav = makeNav(),
      client = makeClient();
    const paneHtml = render(
      <SapRepositoryPane
        attachable={null}
        client={client}
        nav={nav}
        visible
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(paneHtml.includes("Поиск объектов") && paneHtml.includes("Поиск по коду")).toBe(true);
    expect(
      render(
        <RepositoryCodeSearchTab
          client={client}
          defaultPackages={["ZPKG"]}
          nav={nav}
          onOpenSourceInEditor={noop}
          suggestedPackages={["ZPKG"]}
          workspaceId="ws-1"
        />,
      ),
    ).toContain("ZPKG");
    const pkgHtml = render(
      <rs.PackageContentsView
        copiedReference=""
        filter=""
        offset={0}
        onBack={noop}
        onCheckout={noop}
        onCopyReference={noop}
        onDoubleClick={noop}
        onExitToSearch={noop}
        onFilterChange={noop}
        onInsertReference={noop}
        onMenuOpenChange={noop}
        onNavigateBreadcrumb={noop}
        onOffsetChange={noop}
        onOpenDefinition={noop}
        onOpenDiff={noop}
        onOpenHistory={noop}
        onOpenInspector={noop}
        onOpenPackage={noop}
        onOpenSource={noop}
        onOpenTable={noop}
        onRefresh={noop}
        onSelect={noop}
        openMenuKey={null}
        pendingAction=""
        selectedKey=""
        state={{
          path: [{ name: "ZROOT", description: "" }],
          entries: [{ type: "CLAS", name: "ZCL_A", description: "A", packageName: "ZROOT" }],
          limitReached: false,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(pkgHtml.includes("ZROOT") && pkgHtml.includes("ZCL_A")).toBe(true);

    expect([
      dm.formatCountRu(2, "поле", "поля", "полей"),
      dm.formatDdicTechnicalType("CHAR", 10),
      dm.formatDdicFixedValueRange({ low: "A", high: "Z" }),
      dm.isTransparentTable({ kind: "TABL", tabClass: "TRANSP" }, "TABL", false),
      normalizeDdicDefinition({
        kind: "DOMA",
        domain: { dataType: "CHAR", length: 4, fixedValues: [] },
      })?.kind,
    ]).toEqual(["2 поля", "CHAR(10)", "A–Z", true, "DOMA"]);
    expect(
      [
        dm.formatDdicAccessMode("STANDARD"),
        dm.formatDdicKeyDef("USER_DEFINED"),
        dm.formatDdicKeyKind("NON_UNIQUE"),
        dm.formatDdicLabelKind("short"),
        dm.formatDdicTabClass("TRANSP"),
      ].every(Boolean),
    ).toBe(true);

    expect(
      render(
        <od.ObjectDefinitionView
          client={client}
          onClose={noop}
          onOpenTable={vi.fn()}
          target={{ type: "TABL", name: "ZTAKT_ORD_HDR" }}
          workspaceId="ws-1"
        />,
      ),
    ).toContain('data-slot="object-definition-se16-button"');
    expect(
      render(
        <od.ObjectDefinitionView
          client={client}
          onClose={noop}
          onOpenTable={vi.fn()}
          target={{ type: "DTEL", name: "ZDE_ORDER_STATUS" }}
          workspaceId="ws-1"
        />,
      ),
    ).not.toContain('data-slot="object-definition-se16-button"');
    expect(
      render(
        <od.DdicDefinitionView
          details={{
            type: "TTYP",
            name: "ZTT_ITEMS",
            packageName: "ZPKG",
            description: "Items",
            attributes: [],
            sections: [],
            ddic: {
              kind: "TTYP",
              active: true,
              tableType: { accessMode: "STANDARD", rowType: "ZST_ITEM", keyFields: [] },
            },
          }}
          error=""
          isStructure={false}
          nav={nav}
          onClose={noop}
          onReload={noop}
          pending={false}
          resolvedType="TTYP"
          target={{ type: "TTYP", name: "ZTT_ITEMS" }}
          workspaceId="ws-1"
        />,
      ),
    ).toContain("ZST_ITEM");

    const localTabl = render(
      <od.ObjectDefinitionView
        client={client}
        localXml={{
          content: TABL_XML,
          filePath: "src/ztakt_ord_hdr.tabl.xml",
          packageName: "ZTAKT_CORE",
          env: "DEV",
        }}
        onClose={noop}
        target={{ type: "TABL", name: "ZTAKT_ORD_HDR" }}
        workspaceId="ws-1"
      />,
    );
    for (const s of [
      'data-slot="local-ddic-card"',
      'data-ddic-kind="TABL"',
      'data-slot="local-ddic-tabs-row"',
      'aria-label="Поиск по полям"',
      'data-slot="columns-popover-trigger"',
      'data-slot="column-resize-handle"',
      'data-slot="sap-key-glyph"',
      "ZTAKT_ORD_HDR",
      "Локальный worktree",
      'data-slot="local-ddic-se16-button"',
      "Прозрачная таблица",
      "Класс поставки A",
      "Пакет ZTAKT_CORE",
      'data-ddic-link="DTEL:ZDE_ORDER_STATUS"',
    ])
      expect(localTabl).toContain(s);
    expect(localTabl).not.toMatch(/\b100\b|\b800\b|border-l-[234]|emerald|amber|rose|\bQAS\b|>PK</);
    expect(
      render(<od.LocalDdicCard filePath="src/zst_order_item.tabl.xml" xml={STRUCT_XML} />),
    ).not.toContain('data-slot="local-ddic-se16-button"');
    const dtelHtml = render(
      <od.LocalDdicCard
        filePath="src/zde_order_status.dtel.xml"
        relatedFiles={{ "zdo_order_status.doma.xml": DOMA_XML }}
        xml={DTEL_XML}
      />,
    );
    expect(
      dtelHtml.includes('data-ddic-link="DOMA:ZDO_ORDER_STATUS"') && dtelHtml.includes("Draft"),
    ).toBe(true);
    expect(
      render(<od.LocalDdicCard filePath="src/zdo_order_status.doma.xml" xml={DOMA_XML} />),
    ).toContain('data-ddic-link="TABL:ZTAKT_ORD_STAT"');
  });
});
