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
import {
  formatCountRu,
  formatDdicAccessMode,
  formatDdicFixedValueRange,
  formatDdicKeyDef,
  formatDdicKeyKind,
  formatDdicLabelKind,
  formatDdicTabClass,
  formatDdicTechnicalType,
  isTransparentTable,
} from "./ddicDefinitionModel";
import {
  DdicDefinitionView,
  ObjectDefinitionView,
  definitionPageWindow,
  fetchObjectDetailsWithStructureFallback,
  resolveObjectDetailsRequestType,
  shouldRetryTableAsStructure,
} from "./ObjectDefinitionView";
import {
  loadPackageChildren,
  navigatePackageBreadcrumb,
  partitionPackageEntries,
  popPackageCrumb,
  pushPackageCrumb,
} from "./packageBrowserModel";
import {
  RepositoryCodeSearchTab,
  resolveInitialCodeSearchPackages,
} from "./RepositoryCodeSearchTab";
import { repositoryReference } from "./RepositoryReferenceBox";
import {
  MAX_TRANSPARENT_TABLE_NAME_LENGTH,
  canOpenEntry,
  canViewDefinition,
  entryFromObject,
  isPackageObject,
  isStructureObject,
  type RepoEntry,
} from "./repositoryModel";
import {
  PackageContentsView,
  buildRepositoryMenuGroups,
  openRepositoryObjectDiff,
  openRepositoryObjectSource,
  openRepositoryTableOrStructure,
  resolveRepositoryDoubleClickAction,
} from "./RepositorySearchTab";
import { SapRepositoryPane } from "./SapRepositoryPane";

const render = (node: Parameters<typeof renderRaw>[0]) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};

const makeNav = () =>
  ({
    openDiff: vi.fn(),
    openInspector: vi.fn(),
    openTable: vi.fn(),
    openHistory: vi.fn(),
    openObjectDefinition: vi.fn(),
    openWorktreeTab: vi.fn(),
    openOperations: vi.fn(),
    openRepository: vi.fn(),
    openLocalFile: vi.fn(),
    openSettings: vi.fn(),
    insertChatReference: vi.fn(),
    requestMaximize: vi.fn(),
    refreshShellMetrics: vi.fn(async () => {}),
    notify: vi.fn(),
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

describe("repository lane", () => {
  it("parses query prefixes, groups source matches, builds safe references, and paginates definitions", () => {
    expect(parseRepositoryQuery("cl:ZCL_TEST")).toEqual({
      prefix: "cl",
      query: "ZCL_TEST",
      type: "CLAS",
    });
    expect(parseRepositoryQuery("tb:MARA")).toEqual({ prefix: "tb", query: "MARA", type: "TABL" });
    expect(
      groupSourceMatches([
        { objectType: "CLAS", objectName: "ZCL_A", lineNumber: 10, text: "a" },
        { objectType: "CLAS", objectName: "ZCL_A", lineNumber: 20, text: "b" },
      ]),
    ).toHaveLength(1);
    expect(
      repositoryReference(entryFromObject({ type: "CLAS", name: "ZCL_TEST" }), workspace.profile!),
    ).toBe("SAP DEV01/100 CLAS ZCL_TEST");
    expect(
      repositoryReference(entryFromObject({ type: "CLAS", name: "bad name!" }), workspace.profile!),
    ).toBeNull();
    expect(definitionPageWindow(0, 100)).toEqual({ page: 0, pageCount: 4, safeOffset: 0 });
    expect(definitionPageWindow(99, 10)).toEqual({ page: 0, pageCount: 1, safeOffset: 0 });
    expect(DDIC_OBJECT_TYPES.has("DTEL")).toBe(true);
    expect(resolveInitialCodeSearchPackages(undefined, ["zpkg", "ZPKG"])).toEqual(["ZPKG"]);
    expect(
      resolveInitialCodeSearchPackages({ packages: [], userEditedPackages: true }, ["ZPKG"]),
    ).toEqual([]);
  });

  it("classifies entries, DDIC structures vs transparent tables, double-click and menu actions", () => {
    const devc = entryFromObject({ type: "DEVC", name: "ZPKG" });
    const clas = entryFromObject({ type: "CLAS", name: "ZCL_A" });
    const tabl = entryFromObject({ type: "TABL", name: "MARA" });
    const longStruct = entryFromObject({ type: "TABL", name: "ZST_VERY_LONG_STRUCTURE_NAME" });
    const stru = entryFromObject({ type: "STRU", name: "BAPIRET2" });
    expect(canOpenEntry(clas)).toBe(true);
    expect(isPackageObject(devc)).toBe(true);
    expect(canViewDefinition(stru)).toBe(true);
    expect(MAX_TRANSPARENT_TABLE_NAME_LENGTH).toBe(16);
    expect(isStructureObject(longStruct)).toBe(true);
    expect(isStructureObject(tabl)).toBe(false);
    expect(resolveRepositoryDoubleClickAction(devc)).toBe("package");
    expect(resolveRepositoryDoubleClickAction(clas)).toBe("source");
    expect(resolveRepositoryDoubleClickAction(tabl)).toBe("table");
    expect(resolveRepositoryDoubleClickAction(longStruct)).toBe("definition");

    const handlers = {
      openSource: noop,
      openDiff: noop,
      openHistory: noop,
      checkoutObject: noop,
      openInspector: noop,
      openTable: noop,
      onOpen: noop,
    };
    const rwGroups = buildRepositoryMenuGroups(clas, "", handlers, { readOnlyOverride: false });
    const roGroups = buildRepositoryMenuGroups(clas, "", handlers, { readOnlyOverride: true });
    expect(rwGroups.flatMap((g) => g.items).some((i) => i.id === "checkout")).toBe(true);
    expect(roGroups.flatMap((g) => g.items).some((i) => i.id === "checkout")).toBe(false);
  });

  it("opens source, diff, table/structure with fallback, and loads package children with breadcrumbs", async () => {
    const nav = makeNav();
    const client = makeClient((m, p) => {
      if (m === "sap.repository.openSource") return { path: "/tmp/zcl_a.abap", opened: true };
      if (m === "sap.openDiff") return { path: "p.diff" };
      if (m === "sap.diff.readSnapshot")
        return {
          rawText: '{"version":1,"files":[],"warnings":[]}\n\ndiff --git a/x b/x\n',
          path: "p.diff",
        };
      if (m === "sap.view.openTable") {
        if ((p as { name?: string })?.name === "BAPIRET2") {
          throw new SapRpcError({
            code: "INVALID_DDIC_KIND",
            message: "Invalid DDIC table",
            httpStatus: 400,
            deterministicRejection: false,
          });
        }
        return { viewKind: "table", tableName: "MARA", kind: "table" };
      }
      if (m === "sap.repository.children")
        return {
          entries: [
            { type: "CLAS", name: "ZCL_1" },
            { type: "DEVC", name: "ZSUB" },
          ],
        };
      if (m === "sap.objectDetails") {
        if ((p as { object?: { type?: string } })?.object?.type === "TABL") {
          throw new SapRpcError({
            code: "INVALID_DDIC_KIND",
            message: "Invalid DDIC table",
            httpStatus: 400,
            deterministicRejection: false,
          });
        }
        return { type: "STRU", name: "BAPIRET2", attributes: [], sections: [] };
      }
      return {};
    });

    await openRepositoryObjectSource(
      client,
      "ws-1",
      { type: "CLAS", name: "ZCL_A" },
      nav,
      undefined,
      {
        line: 12,
        profileId: "ro-1",
      },
    );
    expect(nav.openLocalFile).toHaveBeenCalled();

    await openRepositoryObjectDiff(client, "ws-1", { type: "CLAS", name: "ZCL_A" }, nav);
    expect(nav.openDiff).toHaveBeenCalled();

    const onOpenDef = vi.fn();
    await openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-1",
      entry: entryFromObject({ type: "TABL", name: "MARA" }),
      nav,
      onOpenDefinition: onOpenDef,
    });
    expect(nav.openTable).toHaveBeenCalled();
    await openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-1",
      entry: entryFromObject({ type: "TABL", name: "BAPIRET2" }),
      nav,
      onOpenDefinition: onOpenDef,
    });
    expect(onOpenDef).toHaveBeenCalled();

    expect(resolveObjectDetailsRequestType("TABL", "ZST_VERY_LONG_STRUCTURE_NAME")).toBe(
      "STRUCTURE",
    );
    expect(
      shouldRetryTableAsStructure(
        "TABL",
        new SapRpcError({
          code: "INVALID_DDIC_KIND",
          message: "Invalid DDIC table",
          httpStatus: 400,
          deterministicRejection: false,
        }),
      ),
    ).toBe(true);
    const fetched = await fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId: "ws-1",
      objectType: "TABL",
      objectName: "BAPIRET2",
    });
    expect(fetched.details.type).toBe("STRU");

    const children = await loadPackageChildren(
      client,
      "ws-1",
      "ZROOT",
      new AbortController().signal,
    );
    const partitioned = partitionPackageEntries(children.entries);
    expect(partitioned.subpackages[0]?.name).toBe("ZSUB");
    const crumbs = pushPackageCrumb(pushPackageCrumb([], { name: "ZROOT" }), { name: "ZSUB" });
    expect(popPackageCrumb(crumbs)).toEqual([{ name: "ZROOT", description: "" }]);
    expect(navigatePackageBreadcrumb(crumbs, 0)).toEqual([{ name: "ZROOT", description: "" }]);
  });

  it("renders SapRepositoryPane, RepositoryCodeSearchTab, PackageContentsView, and DDIC definitions", () => {
    useSapStore.getState().patchRepositoryState("ws-1", { mode: "search" });
    const nav = makeNav();
    const client = makeClient();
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
    expect(paneHtml).toContain("Поиск объектов");
    expect(paneHtml).toContain("Поиск по коду");

    const codeHtml = render(
      <RepositoryCodeSearchTab
        client={client}
        defaultPackages={["ZPKG"]}
        nav={nav}
        onOpenSourceInEditor={noop}
        suggestedPackages={["ZPKG"]}
        workspaceId="ws-1"
      />,
    );
    expect(codeHtml).toContain("ZPKG");

    const pkgEntry: RepoEntry = {
      type: "CLAS",
      name: "ZCL_A",
      description: "Class A",
      packageName: "ZROOT",
    };
    const pkgHtml = render(
      <PackageContentsView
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
          entries: [pkgEntry],
          limitReached: false,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(pkgHtml).toContain("ZROOT");
    expect(pkgHtml).toContain("ZCL_A");

    expect(formatCountRu(2, "поле", "поля", "полей")).toBe("2 поля");
    expect(formatDdicAccessMode("STANDARD")).toBeTruthy();
    expect(formatDdicKeyDef("USER_DEFINED")).toBeTruthy();
    expect(formatDdicKeyKind("NON_UNIQUE")).toBeTruthy();
    expect(formatDdicLabelKind("short")).toBeTruthy();
    expect(formatDdicTabClass("TRANSP")).toBeTruthy();
    expect(formatDdicTechnicalType("CHAR", 10)).toBe("CHAR(10)");
    expect(formatDdicFixedValueRange({ low: "A", high: "Z" })).toBe("A–Z");
    expect(isTransparentTable({ kind: "TABL", tabClass: "TRANSP" }, "TABL", false)).toBe(true);
    expect(
      normalizeDdicDefinition({
        kind: "DOMA",
        domain: { dataType: "CHAR", length: 4, fixedValues: [] },
      })?.kind,
    ).toBe("DOMA");

    const defHtml = render(
      <ObjectDefinitionView
        client={client}
        nav={nav}
        onClose={noop}
        target={{ type: "TABL", name: "MARA" }}
        workspaceId="ws-1"
      />,
    );
    expect(defHtml).toContain("MARA");

    const ddicHtml = render(
      <DdicDefinitionView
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
    );
    expect(ddicHtml).toContain("ZTT_ITEMS");
    expect(ddicHtml).toContain("ZST_ITEM");
  });
});
