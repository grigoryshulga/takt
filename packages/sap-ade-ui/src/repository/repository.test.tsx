import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import {
  groupSourceMatches,
  normalizeDdicDefinition,
  normalizeSapObjectDetails,
  parseRepositoryQuery,
} from "../core/models";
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
import { DdicDefinitionView } from "./DdicDefinitionView";
import { SapRpcError, createSapApiClient, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import {
  ObjectDefinitionView,
  definitionPageWindow,
  fetchObjectDetailsWithStructureFallback,
  resolveObjectDetailsRequestType,
  shouldRetryTableAsStructure,
} from "./ObjectDefinitionView";
import { DDIC_OBJECT_TYPES } from "../navigation/codeNavigation";
import {
  RepositoryCodeSearchTab,
  resolveInitialCodeSearchPackages,
} from "./RepositoryCodeSearchTab";
import {
  PackageContentsView,
  buildRepositoryMenuGroups,
  openRepositoryObjectDiff,
  openRepositoryObjectSource,
  openRepositoryTableOrStructure,
  resolveRepositoryDoubleClickAction,
} from "./RepositorySearchTab";
import {
  loadPackageChildren,
  navigatePackageBreadcrumb,
  partitionPackageEntries,
  popPackageCrumb,
  pushPackageCrumb,
} from "./packageBrowserModel";
import { SapRepositoryPane } from "./SapRepositoryPane";
import { repositoryReference } from "./RepositoryReferenceBox";
import { createSapStore, useSapStore } from "../core/sapStore";
import {
  MAX_TRANSPARENT_TABLE_NAME_LENGTH,
  canOpenEntry,
  canViewDefinition,
  entryFromObject,
  isDdicDefinitionObject,
  isDirectory,
  isPackageObject,
  isStructureObject,
  isTableObject,
  pageOffset,
  resolveRepositoryRowAction,
  type RepoEntry,
} from "./repositoryModel";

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

const workspace: Workspace = {
  workspaceId: "test",
  profile: { id: "erp", label: "ERP", system: "erp-dev", client: "100" },
  transports: [],
};

describe("repository lane", () => {
  it("renders the repository sub-tabs and compact inline chevron type filter without a wide SapSelect", () => {
    const html = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        nav={stubNav()}
        visible
        workspace={workspace}
        workspaceId="test"
      />,
    );

    expect(html).toContain("Репозиторий SAP");
    expect(html).not.toContain('role="tab" type="button">Пакеты</button>');
    expect(html).toContain("Поиск объектов");
    expect(html).toContain("Поиск по коду");
    expect(html).toContain('data-slot="sap-repository-type-trigger"');
    expect(html).toContain('aria-label="Другие типы объектов"');
    expect(html).not.toContain('data-slot="sap-select"');
    expect(html).not.toContain("w-44");
    expect(html).not.toContain("surface-glass");
    expect(html).not.toContain("Ссылка для чата");
  });

  it("displays a compact highlighted code trigger when a non-chip repository type is selected", () => {
    const wsId = "test-rare-type";
    useSapStore.getState().patchRepositoryState(wsId, {
      search: {
        mask: "ZDOM*",
        type: "DOMA",
        typeGroup: "",
        query: "ZDOM*",
        entries: [],
        limitReached: false,
        offset: 0,
      },
    });
    const html = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        nav={stubNav()}
        visible
        workspace={workspace}
        workspaceId={wsId}
      />,
    );
    expect(html).toContain('data-slot="sap-repository-type-trigger"');
    expect(html).toContain('aria-label="Тип объекта: Домены"');
    expect(html).toContain(">DOMA<");
    expect(html).not.toContain('data-slot="sap-select"');
    useSapStore.getState().disposeWorkspace(wsId);
  });

  it("opens local source directly from sap.repository.openSource result and surfaces diff snapshot errors", async () => {
    const openedFiles: string[] = [];
    const openedDiffs: unknown[] = [];
    const nav: SapLaneNavigation = {
      ...stubNav(),
      openLocalFile: (path) => openedFiles.push(path),
      openDiff: (payload) => openedDiffs.push(payload),
    };

    const okClient: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        if (method === "sap.repository.openSource") {
          return { opened: true, path: ".sap-ade/cache/zcl_order.clas.abap" };
        }
        if (method === "sap.openDiff") {
          return { path: ".sap-ade/diffs/zcl_order.sap-review.diff" };
        }
        if (method === "sap.diff.readSnapshot") {
          throw new Error("Снимок сравнения недоступен.");
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };

    await openRepositoryObjectSource(okClient, "ws-1", { type: "CLAS", name: "ZCL_ORDER" }, nav);
    expect(openedFiles).toEqual([".sap-ade/cache/zcl_order.clas.abap"]);

    await expect(
      openRepositoryObjectDiff(okClient, "ws-1", { type: "CLAS", name: "ZCL_ORDER" }, nav),
    ).rejects.toThrow("Снимок сравнения недоступен.");
    expect(openedDiffs).toHaveLength(0);

    const closedClient: SapApiClient = {
      ...okClient,
      request: (async () => ({ opened: false })) as SapApiClient["request"],
    };
    await expect(
      openRepositoryObjectSource(closedClient, "ws-1", { type: "CLAS", name: "ZCL_ORDER" }, nav),
    ).rejects.toThrow("Не удалось открыть исходный код объекта в редакторе.");
  });

  it("wires double-click and every context menu action for source, table, FM, and DDIC entries", () => {
    const invoked: string[] = [];
    const handlers = {
      openPackage: (e: { readonly name: string }) => invoked.push(`package:${e.name}`),
      openSource: (e: { readonly name: string }) => invoked.push(`source:${e.name}`),
      openDiff: (e: { readonly name: string }) => invoked.push(`diff:${e.name}`),
      openHistory: (t: { readonly type: string; readonly name: string }) =>
        invoked.push(`history:${t.type}:${t.name}`),
      checkoutObject: (e: { readonly name: string }) => invoked.push(`checkout:${e.name}`),
      openInspector: (e: { readonly name: string }, kind: string) =>
        invoked.push(`inspector:${kind}:${e.name}`),
      openTable: (e: { readonly name: string }) => invoked.push(`table:${e.name}`),
      onOpen: (e: { readonly name: string }) => invoked.push(`definition:${e.name}`),
    };

    const cls = entryFromObject({ type: "CLAS", name: "ZCL_ORDER" });
    const fm = entryFromObject({ type: "FUNC", name: "Z_ORDER_SAVE" });
    const tbl = entryFromObject({ type: "TABL", name: "VBAK" });
    const stru = entryFromObject({ type: "STRU", name: "BAPIRET2" });
    const dtel = entryFromObject({ type: "DTEL", name: "ZORDER_ID" });
    const pkg = entryFromObject({ type: "DEVC", name: "ZPKG" });

    expect(resolveRepositoryDoubleClickAction(cls)).toBe("source");
    expect(resolveRepositoryDoubleClickAction(tbl)).toBe("table");
    expect(resolveRepositoryDoubleClickAction(dtel)).toBe("definition");
    expect(resolveRepositoryDoubleClickAction(pkg)).toBe("package");
    expect(isPackageObject(pkg)).toBe(true);
    expect(isPackageObject(cls)).toBe(false);

    const pkgItems = buildRepositoryMenuGroups(pkg, "", handlers).flatMap((g) => g.items);
    expect(pkgItems.map((i) => ({ id: i.id, label: i.label }))).toEqual([
      { id: "package-contents", label: "Содержимое пакета" },
    ]);
    pkgItems[0]?.onSelect();
    expect(invoked).toEqual(["package:ZPKG"]);
    invoked.length = 0;

    for (const group of buildRepositoryMenuGroups(cls, "", handlers)) {
      for (const item of group.items) item.onSelect();
    }
    expect(invoked).toEqual([
      "source:ZCL_ORDER",
      "diff:ZCL_ORDER",
      "history:CLAS:ZCL_ORDER",
      "checkout:ZCL_ORDER",
      "inspector:class:ZCL_ORDER",
      "inspector:whereUsed:ZCL_ORDER",
      "inspector:unit:ZCL_ORDER",
    ]);

    const fmIds = buildRepositoryMenuGroups(fm, "", handlers).flatMap((g) =>
      g.items.map((i) => i.id),
    );
    expect(fmIds).toContain("fm-draft");

    const tblLabels = buildRepositoryMenuGroups(tbl, "", handlers).flatMap((g) =>
      g.items.map((i) => i.label),
    );
    expect(tblLabels).toContain("Данные таблицы");
    expect(tblLabels).toContain("Определение");

    const struItems = buildRepositoryMenuGroups(stru, "", handlers).flatMap((g) => g.items);
    const struLabels = struItems.map((i) => i.label);
    expect(struLabels).toContain("Открыть структуру");
    expect(struLabels).not.toContain("Данные таблицы");
    expect(struLabels).not.toContain("Открыть таблицу");
    expect(struLabels).not.toContain("Определение");
    invoked.length = 0;
    struItems.find((i) => i.id === "open-structure")?.onSelect();
    expect(invoked).toEqual(["definition:BAPIRET2"]);
  });

  it("renders the code search tab without a sticky bottom action bar", () => {
    const html = renderToStaticMarkup(
      <RepositoryCodeSearchTab
        client={stubClient()}
        onOpenSourceInEditor={() => {}}
        suggestedPackages={["ZPKG"]}
        workspaceId="test"
      />,
    );

    expect(html).toContain("Строка или выражение в исходниках SAP");
    expect(html).toContain("ZPKG");
    expect(html).not.toContain("Открыть в редакторе");
  });

  it("renders an object definition view without touching the RPC client", () => {
    const html = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        onClose={() => {}}
        target={{ type: "DTEL", name: "ZORDER_ID" }}
        workspaceId="test"
      />,
    );

    expect(html).toContain("ZORDER_ID");
    expect(html).toContain("Назад");
    expect(html).toContain("DTEL");
    expect(html).toContain('data-slot="ddic-definition-skeleton"');
  });

  it("parses every repository prefix shortcut", () => {
    expect(parseRepositoryQuery("cl:zcl_order")).toMatchObject({
      query: "zcl_order",
      type: "CLAS",
      prefix: "cl",
    });
    expect(parseRepositoryQuery("pk:zorders")).toMatchObject({ type: "DEVC" });
    expect(parseRepositoryQuery("dd:zorder")).toMatchObject({ type: "all", typeGroup: "DDIC" });
    expect(parseRepositoryQuery("ms:zorder")).toMatchObject({ type: "MSAG" });
    expect(parseRepositoryQuery("unknown")).toMatchObject({ query: "unknown", type: "all" });
  });

  it("groups source search matches per object and keeps every line", () => {
    const groups = groupSourceMatches([
      { objectName: "zcl_order", objectType: "CLAS", lineNumber: 12, text: "SELECT *" },
      { objectName: "zcl_order", objectType: "CLAS", lineNumber: 40, text: "SELECT SINGLE" },
      { objectName: "zorder_prog", objectType: "PROG", line: 4, text: "SELECT" },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.objectName).toBe("ZCL_ORDER");
    expect(groups[0]?.lines).toEqual([12, 40]);
    expect(groups[1]?.lines).toEqual([5]);
  });

  it("builds a copyable SAP reference only for safe identifiers", () => {
    const profile = { system: "erp-dev", client: "100" };
    expect(
      repositoryReference(
        { type: "CLAS", name: "ZCL_ORDER", description: "", packageName: "" },
        profile,
      ),
    ).toBe("SAP erp-dev/100 CLAS ZCL_ORDER");
    expect(
      repositoryReference(
        { type: "CLAS", name: "ZCL ORDER", description: "", packageName: "" },
        profile,
      ),
    ).toBeNull();
    expect(
      repositoryReference(
        { type: "CLAS", name: "ZCL_ORDER", description: "", packageName: "" },
        { system: "erp-dev", client: "10" },
      ),
    ).toBeNull();
  });

  it("clamps the definition page after switching to a shorter list", () => {
    expect(definitionPageWindow(0, 95)).toEqual({ page: 0, safeOffset: 0, pageCount: 4 });
    expect(definitionPageWindow(30, 95)).toEqual({ page: 1, safeOffset: 30, pageCount: 4 });
    expect(definitionPageWindow(60, 5)).toEqual({ page: 0, safeOffset: 0, pageCount: 1 });
    expect(definitionPageWindow(60, 0)).toEqual({ page: 0, safeOffset: 0, pageCount: 1 });
  });

  it("maps zero-based pagination pages onto 30-row slices", () => {
    const rows = Array.from({ length: 75 }, (_, index) => `row-${index + 1}`);
    const slice = (pageIndex: number) =>
      rows.slice(pageOffset(pageIndex, 30), pageOffset(pageIndex, 30) + 30);

    expect(pageOffset(0, 30)).toBe(0);
    expect(pageOffset(1, 30)).toBe(30);
    expect(pageOffset(2, 30)).toBe(60);
    expect(slice(0)[0]).toBe("row-1");
    expect(slice(1)[0]).toBe("row-31");
    expect(slice(2)[0]).toBe("row-61");
    expect(slice(2)).toHaveLength(15);
    expect(slice(1)).toHaveLength(30);
    expect(pageOffset(2, 20)).toBe(40);
  });

  it("cancels in-flight repository work across an A to B to A workspace switch", async () => {
    const store = createSapStore();
    const api = store.getState();
    api.setActiveWorkspace("ws-a");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = api.runGuarded("ws-a", "repository", async ({ signal, isCurrent }) => {
      await gate;
      return { aborted: signal.aborted, current: isCurrent() };
    });

    api.setActiveWorkspace("ws-b");
    api.setActiveWorkspace("ws-a");
    release();

    expect(await run).toEqual({ aborted: true, current: false });
  });

  it("normalizes repository objects and recognises directories and openable entries", () => {
    const pkg = entryFromObject({ type: "DEVC", name: "/ACME/ROOT", description: "Root" });
    const cls = entryFromObject({ type: "CLAS", name: "ZCL_ORDER" });
    const dtel = entryFromObject({ type: "DTEL", name: "ZORDER_ID" });
    expect(pkg.type).toBe("DEVC");
    expect(isDirectory(pkg)).toBe(true);
    expect(canOpenEntry(pkg)).toBe(false);
    expect(isDirectory(cls)).toBe(false);
    expect(canOpenEntry(cls)).toBe(true);
    expect(canOpenEntry(dtel)).toBe(true);
  });

  it("matches core repository RPC request and response contracts", async () => {
    const calls: { method: string; params: unknown }[] = [];
    const client = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const method = String(input).split("/").at(-1) ?? "";
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          calls.push({ method, params: body.params });
          const data =
            method === "sap.repository.children"
              ? { entries: [{ type: "CLAS", name: "ZCL_ORDER", description: "Order" }] }
              : method === "sap.repository.search"
                ? { entries: [{ type: "CLAS", name: "ZCL_ORDER" }], limitReached: true }
                : method === "sap.sourceSearch"
                  ? { matches: [], skippedObjects: 2 }
                  : method === "sap.objectDetails"
                    ? { attributes: [{ label: "Package", value: "ZPKG" }], sections: [] }
                    : method === "sap.history.list"
                      ? { moments: [{ id: "m1", source: "sap", label: "v1" }] }
                      : { opened: true, path: "src/zcl_order.clas.abap" };
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const children = await client.request("sap.repository.children", {
      workspaceId: "ws-1",
      parent: { type: "DEVC", name: "ZPKG" },
    });
    expect(children.entries).toHaveLength(1);

    const search = await client.request("sap.repository.search", {
      workspaceId: "ws-1",
      query: "ZCL_*",
    });
    expect(search.entries).toHaveLength(1);
    expect(search.limitReached).toBe(true);

    const sourceSearch = await client.request("sap.sourceSearch", {
      workspaceId: "ws-1",
      query: "SELECT",
      packages: ["ZPKG"],
    });
    expect(sourceSearch.skippedObjects).toBe(2);

    const details = await client.request("sap.objectDetails", {
      workspaceId: "ws-1",
      object: { type: "DTEL", name: "ZORDER_ID" },
    });
    expect(details.attributes).toEqual([{ label: "Package", value: "ZPKG" }]);

    const history = await client.request("sap.history.list", {
      workspaceId: "ws-1",
      object: { type: "CLAS", name: "ZCL_ORDER" },
    });
    expect(history.moments).toHaveLength(1);

    await client.request("sap.repository.openSource", {
      workspaceId: "ws-1",
      object: { type: "CLAS", name: "ZCL_ORDER" },
    });
    expect(calls.at(-1)).toEqual({
      method: "sap.repository.openSource",
      params: { workspaceId: "ws-1", object: { type: "CLAS", name: "ZCL_ORDER" } },
    });
  });

  it("hides checkout and diff actions in read-only profile override mode", () => {
    const cls = entryFromObject({ type: "CLAS", name: "ZCL_ORDER" });
    const noop = () => {};
    const handlers = {
      openSource: noop,
      openDiff: noop,
      openHistory: noop,
      checkoutObject: noop,
      openInspector: noop,
      openTable: noop,
      onOpen: noop,
    };
    const ids = buildRepositoryMenuGroups(cls, "", handlers, { readOnlyOverride: true }).flatMap(
      (g) => g.items.map((i) => i.id),
    );
    expect(ids).toContain("open-source");
    expect(ids).not.toContain("checkout");
    expect(ids).not.toContain("open-diff");
  });

  it("auto-populates default worktree packages unless user manually edited code search packages", () => {
    expect(resolveInitialCodeSearchPackages(undefined, ["zpkg_a", "ZPKG_B", "ZPKG_A"])).toEqual([
      "ZPKG_A",
      "ZPKG_B",
    ]);
    expect(
      resolveInitialCodeSearchPackages({ packages: [], userEditedPackages: true }, ["ZPKG_A"]),
    ).toEqual([]);
    expect(
      resolveInitialCodeSearchPackages({ packages: ["ZCUSTOM"], userEditedPackages: true }, [
        "ZPKG_A",
      ]),
    ).toEqual(["ZCUSTOM"]);
  });

  it("forwards line number and read-only profileId when opening repository source", async () => {
    const opened: Array<{ path: string; line?: number | undefined }> = [];
    const requests: Array<{ method: string; params: unknown }> = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: (() => Promise.reject(new Error("unused"))) as SapApiClient["getHealth"],
      request: (async (method: string, params: unknown) => {
        requests.push({ method, params });
        if (method === "sap.openLocal") return { path: "src/zcl_order.clas.abap" };
        if (method === "sap.repository.openSource") {
          return { path: ".sap-ade-diffs/zcl_order-TEST-800.abap" };
        }
        return {};
      }) as SapApiClient["request"],
      subscribeEvents: () => () => {},
    };
    const nav = {
      openLocalFile: (path: string, line?: number) => {
        opened.push({ path, line });
      },
    };

    await openRepositoryObjectSource(
      client,
      "ws-1",
      { type: "CLAS", name: "ZCL_ORDER" },
      nav,
      undefined,
      { line: 42 },
    );
    expect(opened[0]).toEqual({ path: "src/zcl_order.clas.abap", line: 42 });

    await openRepositoryObjectSource(
      client,
      "ws-1",
      { type: "CLAS", name: "ZCL_ORDER" },
      nav,
      undefined,
      { line: 15, profileId: "prof-test-800" },
    );
    expect(requests.at(-1)).toEqual({
      method: "sap.repository.openSource",
      params: {
        workspaceId: "ws-1",
        object: { type: "CLAS", name: "ZCL_ORDER" },
        profileId: "prof-test-800",
      },
    });
    expect(opened[1]).toEqual({ path: ".sap-ade-diffs/zcl_order-TEST-800.abap", line: 15 });
  });

  it("loads DEVC package contents via sap.repository.children, sorts subpackages first, and drills down/back via breadcrumbs", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: (() => Promise.reject(new Error("unused"))) as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.repository.children") {
          const parentName = (params as { parent?: { name?: string } }).parent?.name;
          if (parentName === "ZROOT") {
            return {
              entries: [
                { type: "TABL", name: "ZORDER_HDR", description: "Order Header" },
                { type: "DEVC", name: "ZROOT_SUB", description: "Subpackage" },
                { type: "CLAS", name: "ZCL_ORDER", description: "Order Service" },
              ],
              limitReached: false,
            };
          }
          if (parentName === "ZROOT_SUB") {
            return {
              entries: [{ type: "INTF", name: "ZIF_ORDER_SUB", description: "Sub Interface" }],
              limitReached: true,
            };
          }
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };

    const rootPath = pushPackageCrumb([], { name: "ZROOT", description: "Root package" });
    expect(rootPath).toEqual([{ name: "ZROOT", description: "Root package" }]);

    const rootChildren = await loadPackageChildren(
      client,
      "ws-1",
      "ZROOT",
      new AbortController().signal,
    );
    expect(calls[0]).toEqual({
      method: "sap.repository.children",
      params: { workspaceId: "ws-1", parent: { type: "DEVC", name: "ZROOT" } },
    });
    expect(rootChildren.limitReached).toBe(false);
    expect(rootChildren.entries.map((entry) => `${entry.type}:${entry.name}`)).toEqual([
      "DEVC:ZROOT_SUB",
      "CLAS:ZCL_ORDER",
      "TABL:ZORDER_HDR",
    ]);
    expect(rootChildren.entries[1]?.packageName).toBe("ZROOT");
    expect(rootChildren.entries[0]?.packageName).toBe("");

    const subPath = pushPackageCrumb(rootPath, {
      name: "ZROOT_SUB",
      description: "Subpackage",
    });
    expect(subPath.map((crumb) => crumb.name)).toEqual(["ZROOT", "ZROOT_SUB"]);
    expect(pushPackageCrumb(subPath, { name: "ZROOT_SUB" })).toBe(subPath);

    const subChildren = await loadPackageChildren(
      client,
      "ws-1",
      "ZROOT_SUB",
      new AbortController().signal,
    );
    expect(calls[1]).toEqual({
      method: "sap.repository.children",
      params: { workspaceId: "ws-1", parent: { type: "DEVC", name: "ZROOT_SUB" } },
    });
    expect(subChildren.limitReached).toBe(true);
    expect(subChildren.entries.map((entry) => `${entry.type}:${entry.name}`)).toEqual([
      "INTF:ZIF_ORDER_SUB",
    ]);

    expect(navigatePackageBreadcrumb(subPath, 0).map((c) => c.name)).toEqual(["ZROOT"]);
    expect(popPackageCrumb(subPath).map((c) => c.name)).toEqual(["ZROOT"]);
    expect(popPackageCrumb(rootPath)).toEqual([]);
    expect(navigatePackageBreadcrumb(subPath, -1)).toEqual([]);

    const filtered = partitionPackageEntries(rootChildren.entries, "order");
    expect(filtered.subpackages).toHaveLength(0);
    expect(filtered.objects.map((entry) => entry.name)).toEqual(["ZCL_ORDER", "ZORDER_HDR"]);
  });

  it("renders DEVC quick action in search results and package contents view with breadcrumbs, subpackages, objects, empty and error states", () => {
    const wsId = "test-devc-search";
    useSapStore.getState().patchRepositoryState(wsId, {
      search: {
        mask: "ZROOT*",
        type: "DEVC",
        typeGroup: "",
        query: "ZROOT*",
        entries: [{ type: "DEVC", name: "ZROOT", description: "Root package" }],
        limitReached: false,
        offset: 0,
      },
    });
    const searchHtml = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        nav={stubNav()}
        visible
        workspace={workspace}
        workspaceId={wsId}
      />,
    );
    expect(searchHtml).toContain("ZROOT");
    expect(searchHtml).toContain("Содержимое пакета");
    useSapStore.getState().disposeWorkspace(wsId);

    const noop = () => {};
    const sharedProps = {
      copiedReference: "",
      filter: "",
      offset: 0,
      onBack: noop,
      onCheckout: noop,
      onCopyReference: noop,
      onDoubleClick: noop,
      onExitToSearch: noop,
      onFilterChange: noop,
      onInsertReference: noop,
      onMenuOpenChange: noop,
      onNavigateBreadcrumb: noop,
      onOffsetChange: noop,
      onOpenDefinition: noop,
      onOpenDiff: noop,
      onOpenHistory: noop,
      onOpenInspector: noop,
      onOpenPackage: noop,
      onOpenSource: noop,
      onOpenTable: noop,
      onRefresh: noop,
      onSelect: noop,
      openMenuKey: null,
      pendingAction: "",
      profile: workspace.profile,
      selectedKey: "",
    };

    const contentsHtml = renderToStaticMarkup(
      <PackageContentsView
        {...sharedProps}
        state={{
          path: [
            { name: "ZROOT", description: "Root package" },
            { name: "ZROOT_SUB", description: "Subpackage" },
          ],
          entries: [
            entryFromObject({ type: "DEVC", name: "ZROOT_SUB_2", description: "Nested sub" }),
            entryFromObject({ type: "CLAS", name: "ZCL_ORDER", description: "Order class" }),
            entryFromObject({ type: "TABL", name: "ZORDER_HDR", description: "Order table" }),
          ],
          limitReached: true,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(contentsHtml).toContain('data-slot="sap-package-breadcrumbs"');
    expect(contentsHtml).toContain("Результаты поиска");
    expect(contentsHtml).toContain("ZROOT");
    expect(contentsHtml).toContain("ZROOT_SUB");
    expect(contentsHtml).toContain("На уровень выше");
    expect(contentsHtml).toContain("Подпакеты (1)");
    expect(contentsHtml).toContain("Объекты (2)");
    expect(contentsHtml).toContain("ZROOT_SUB_2");
    expect(contentsHtml).toContain("ZCL_ORDER");
    expect(contentsHtml).toContain("ZORDER_HDR");
    expect(contentsHtml).toContain("Открыть код");
    expect(contentsHtml).toContain("Открыть определение");
    expect(contentsHtml).toContain("Достигнут лимит выдачи пакета.");

    const emptyHtml = renderToStaticMarkup(
      <PackageContentsView
        {...sharedProps}
        state={{
          path: [{ name: "ZEMPTY", description: "" }],
          entries: [],
          limitReached: false,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(emptyHtml).toContain("Пакет пуст");
    expect(emptyHtml).toContain("К результатам поиска");

    const errorHtml = renderToStaticMarkup(
      <PackageContentsView
        {...sharedProps}
        state={{
          path: [{ name: "ZFAIL", description: "" }],
          entries: [],
          limitReached: false,
          pending: false,
          error: "RFC timeout",
        }}
      />,
    );
    expect(errorHtml).toContain("Не удалось загрузить пакет");
    expect(errorHtml).toContain("RFC timeout");
    expect(errorHtml).toContain("Повторить");
  });

  it("loads long (>16 chars) DDIC structures via STRUCTURE directly and hides SE16 button", async () => {
    expect(resolveObjectDetailsRequestType("TABL", "ZDEMO_WORKSPACE_CONTEXT_S")).toBe("STRUCTURE");
    expect(resolveObjectDetailsRequestType("STRU", "ZST_DEMO_SHORT")).toBe("STRUCTURE");
    expect(resolveObjectDetailsRequestType("INTTAB", "ZST_DEMO_SHORT")).toBe("STRUCTURE");
    expect(resolveObjectDetailsRequestType("TABL", "ZST_DEMO_SHORT")).toBe("TABL");
    expect(DDIC_OBJECT_TYPES.has("STRUCTURE")).toBe(true);
    expect(DDIC_OBJECT_TYPES.has("INTTAB")).toBe(true);

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const structureDetails = {
      type: "STRUCTURE",
      name: "ZDEMO_WORKSPACE_CONTEXT_S",
      description: "Demo workspace context structure",
      packageName: "ZDEMO_PKG",
      attributes: [
        { label: "Тип", value: "STRUCTURE" },
        { label: "Компоненты", value: "2" },
      ],
      sections: [
        {
          title: "Поля",
          total: 2,
          entries: [
            {
              name: "WORKSPACE_ID",
              detail: "CHAR40 · CHAR(40)",
              description: "Workspace ID",
            },
            {
              name: "PROFILE_KEY",
              detail: "CHAR30 · CHAR(30)",
              description: "Profile key",
            },
          ],
        },
      ],
    };

    const client: SapApiClient = {
      environmentId: "test",
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      request: vi.fn(async (method: string, params?: unknown) => {
        calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
        return structureDetails;
      }) as unknown as SapApiClient["request"],
      subscribeEvents: () => () => {},
    };

    const resolved = await fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId: "ws-demo",
      objectType: "TABL",
      objectName: "ZDEMO_WORKSPACE_CONTEXT_S",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      method: "sap.objectDetails",
      params: {
        workspaceId: "ws-demo",
        object: {
          type: "STRUCTURE",
          name: "ZDEMO_WORKSPACE_CONTEXT_S",
        },
      },
    });
    expect(resolved.resolvedAsStructure).toBe(true);
    expect(resolved.details.name).toBe("ZDEMO_WORKSPACE_CONTEXT_S");

    // Pre-load state for long TABL name must already hide SE16 button.
    const preLoadHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        onClose={() => {}}
        onOpenTable={() => {}}
        target={{ type: "TABL", name: "ZDEMO_WORKSPACE_CONTEXT_S" }}
        workspaceId="ws-demo"
      />,
    );
    expect(preLoadHtml).not.toContain(">SE16</button>");

    // Loaded card renders components, package, description, without error and without SE16 button.
    const loadedHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={structureDetails}
        onClose={() => {}}
        onOpenTable={() => {}}
        target={{ type: "TABL", name: "ZDEMO_WORKSPACE_CONTEXT_S" }}
        workspaceId="ws-demo"
      />,
    );
    expect(loadedHtml).toContain("ZDEMO_WORKSPACE_CONTEXT_S");
    expect(loadedHtml).toContain("Demo workspace context structure");
    expect(loadedHtml).toContain("ZDEMO_PKG");
    expect(loadedHtml).toContain("WORKSPACE_ID");
    expect(loadedHtml).toContain("PROFILE_KEY");
    expect(loadedHtml).not.toContain(">SE16</button>");
    expect(loadedHtml).not.toContain("Не удалось загрузить определение");
  });

  it("retries short (<=16 chars) TABL DDIC structure as STRUCTURE on Invalid DDIC error and hides SE16", async () => {
    const rpcErr = new SapRpcError({
      message: "Invalid DDIC object name for this type",
      code: "INVALID_DDIC_KIND",
      httpStatus: 400,
      deterministicRejection: true,
    });
    expect(shouldRetryTableAsStructure("TABL", rpcErr)).toBe(true);
    expect(shouldRetryTableAsStructure("STRUCTURE", rpcErr)).toBe(false);

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const shortStructureDetails = {
      type: "STRUCTURE",
      name: "ZST_DEMO_SHORT",
      description: "Short demo structure",
      packageName: "ZDEMO_PKG",
      attributes: [{ label: "Тип", value: "STRUCTURE" }],
      sections: [
        {
          title: "Поля",
          total: 1,
          entries: [
            {
              name: "ITEM_NO",
              detail: "POSNR · NUMC(6)",
              description: "Item number",
            },
          ],
        },
      ],
    };

    const client: SapApiClient = {
      environmentId: "test",
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      request: vi.fn(async (method: string, params?: unknown) => {
        const record = (params ?? {}) as Record<string, unknown>;
        calls.push({ method, params: record });
        const object = (record.object ?? {}) as { type?: string };
        if (object.type === "TABL") {
          throw rpcErr;
        }
        return shortStructureDetails;
      }) as unknown as SapApiClient["request"],
      subscribeEvents: () => () => {},
    };

    const resolved = await fetchObjectDetailsWithStructureFallback({
      client,
      workspaceId: "ws-demo",
      objectType: "TABL",
      objectName: "ZST_DEMO_SHORT",
    });

    expect(calls).toEqual([
      {
        method: "sap.objectDetails",
        params: { workspaceId: "ws-demo", object: { type: "TABL", name: "ZST_DEMO_SHORT" } },
      },
      {
        method: "sap.objectDetails",
        params: { workspaceId: "ws-demo", object: { type: "STRUCTURE", name: "ZST_DEMO_SHORT" } },
      },
    ]);
    expect(resolved.resolvedAsStructure).toBe(true);
    expect(resolved.details.type).toBe("STRUCTURE");
    expect(resolved.details.sections[0]?.entries).toHaveLength(1);

    const structureHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={shortStructureDetails}
        onClose={() => {}}
        onOpenTable={() => {}}
        target={{ type: "TABL", name: "ZST_DEMO_SHORT" }}
        workspaceId="ws-demo"
      />,
    );
    expect(structureHtml).toContain("ZST_DEMO_SHORT");
    expect(structureHtml).toContain("ITEM_NO");
    expect(structureHtml).not.toContain(">SE16</button>");

    // Transparent table still shows SE16 button.
    const transparentHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={{
          type: "TABL",
          name: "ZDEMO_ORDER_HDR",
          description: "Demo order header table",
          attributes: [{ label: "Тип", value: "TABL" }],
          sections: [
            {
              title: "Поля",
              total: 1,
              entries: [{ name: "ORDER_ID", detail: "CHAR(10)", description: "Order ID" }],
            },
          ],
        }}
        onClose={() => {}}
        onOpenTable={() => {}}
        target={{ type: "TABL", name: "ZDEMO_ORDER_HDR" }}
        workspaceId="ws-demo"
      />,
    );
    expect(transparentHtml).toContain(">SE16</button>");
  });

  it("classifies DDIC structures vs transparent tables/views and resolves double-click actions", () => {
    expect(MAX_TRANSPARENT_TABLE_NAME_LENGTH).toBe(16);

    const struEntry = entryFromObject({ type: "STRU", name: "ZST_DEMO_SHORT" });
    const structureRawEntry: RepoEntry = {
      type: "STRUCTURE",
      name: "ZST_DEMO_SHORT",
      description: "",
      packageName: "ZDEMO_PKG",
    };
    const inttabEntry = entryFromObject({ type: "INTTAB", name: "ZST_DEMO_SHORT" });
    const longTablStructure = entryFromObject({
      type: "TABL",
      name: "ZDEMO_CONTEXT_STRUCT_S",
      description: "Long DDIC structure returned as TABL",
      packageName: "ZDEMO_PKG",
    });
    const metaFlagStructure = entryFromObject({
      type: "TABL",
      name: "ZST_DEMO_SHORT",
      isStructure: true,
    });
    const metaTabClassStructure = entryFromObject({
      type: "TABL",
      name: "ZST_DEMO_SHORT",
      tabClass: "INTTAB",
    });
    const metaSubTypeStructure = entryFromObject({
      type: "TABL",
      name: "ZST_DEMO_SHORT",
      subType: "APPEND",
    });
    const shortUnknownTabl = entryFromObject({ type: "TABL", name: "ZST_DEMO_SHORT" });
    const regularTable = entryFromObject({ type: "TABL", name: "ZDEMO_TABLE" });
    const viewEntry = entryFromObject({ type: "VIEW", name: "ZDEMO_VIEW" });

    for (const structure of [
      struEntry,
      structureRawEntry,
      inttabEntry,
      longTablStructure,
      metaFlagStructure,
      metaTabClassStructure,
      metaSubTypeStructure,
    ]) {
      expect(isStructureObject(structure)).toBe(true);
      expect(isTableObject(structure)).toBe(false);
      expect(canViewDefinition(structure)).toBe(true);
      expect(resolveRepositoryDoubleClickAction(structure)).toBe("definition");
    }

    for (const tableLike of [shortUnknownTabl, regularTable, viewEntry]) {
      expect(isStructureObject(tableLike)).toBe(false);
      expect(isTableObject(tableLike)).toBe(true);
      expect(canViewDefinition(tableLike)).toBe(true);
      expect(resolveRepositoryDoubleClickAction(tableLike)).toBe("table");
    }
  });

  it("keeps inline quick action and context menu consistent for DDIC structures and regular tables", () => {
    const openedDefinitions: RepoEntry[] = [];
    const openedTables: RepoEntry[] = [];
    const noop = () => {};
    const handlers = {
      openPackage: noop,
      openSource: noop,
      openDiff: noop,
      openHistory: noop,
      checkoutObject: noop,
      openInspector: noop,
      openTable: (entry: RepoEntry) => openedTables.push(entry),
      onOpen: (entry: RepoEntry) => openedDefinitions.push(entry),
    };

    const longStructure = entryFromObject({
      type: "TABL",
      name: "ZDEMO_CONTEXT_STRUCT_S",
      description: "Context structure",
      packageName: "ZDEMO_PKG",
    });
    const regularTable = entryFromObject({
      type: "TABL",
      name: "ZDEMO_TABLE",
      description: "Demo transparent table",
      packageName: "ZDEMO_PKG",
    });

    const structMenuItems = buildRepositoryMenuGroups(longStructure, "", handlers).flatMap(
      (g) => g.items,
    );
    expect(structMenuItems.map((i) => i.label)).toContain("Открыть структуру");
    expect(structMenuItems.map((i) => i.label)).not.toContain("Данные таблицы");
    expect(structMenuItems.map((i) => i.label)).not.toContain("Открыть таблицу");
    expect(structMenuItems.map((i) => i.label)).not.toContain("Определение");
    structMenuItems.find((i) => i.id === "open-structure")?.onSelect();
    expect(openedDefinitions).toEqual([{ ...longStructure, type: "STRU" }]);
    expect(openedTables).toHaveLength(0);

    const tableMenuItems = buildRepositoryMenuGroups(regularTable, "", handlers).flatMap(
      (g) => g.items,
    );
    expect(tableMenuItems.map((i) => i.label)).toContain("Данные таблицы");
    expect(tableMenuItems.map((i) => i.label)).toContain("Определение");
    expect(tableMenuItems.map((i) => i.label)).not.toContain("Открыть структуру");
    tableMenuItems.find((i) => i.id === "open-table")?.onSelect();
    expect(openedTables).toEqual([regularTable]);

    const sharedProps = {
      copiedReference: "",
      filter: "",
      offset: 0,
      onBack: noop,
      onCheckout: noop,
      onCopyReference: noop,
      onDoubleClick: noop,
      onExitToSearch: noop,
      onFilterChange: noop,
      onInsertReference: noop,
      onMenuOpenChange: noop,
      onNavigateBreadcrumb: noop,
      onOffsetChange: noop,
      onOpenDefinition: noop,
      onOpenDiff: noop,
      onOpenHistory: noop,
      onOpenInspector: noop,
      onOpenPackage: noop,
      onOpenSource: noop,
      onOpenTable: noop,
      onRefresh: noop,
      onSelect: noop,
      openMenuKey: null,
      pendingAction: "",
      profile: workspace.profile,
      selectedKey: "",
    };

    const structRowHtml = renderToStaticMarkup(
      <PackageContentsView
        {...sharedProps}
        state={{
          path: [{ name: "ZDEMO_PKG", description: "Demo package" }],
          entries: [longStructure],
          limitReached: false,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(structRowHtml).toContain("ZDEMO_CONTEXT_STRUCT_S");
    expect(structRowHtml).toContain('data-slot="sap-repo-row-action-definition"');
    expect(structRowHtml).toContain("Определение");
    expect(structRowHtml).not.toContain("Открыть таблицу");
    expect(structRowHtml).not.toContain("Данные таблицы");

    const tableRowHtml = renderToStaticMarkup(
      <PackageContentsView
        {...sharedProps}
        state={{
          path: [{ name: "ZDEMO_PKG", description: "Demo package" }],
          entries: [regularTable],
          limitReached: false,
          pending: false,
          error: null,
        }}
      />,
    );
    expect(tableRowHtml).toContain("ZDEMO_TABLE");
    expect(tableRowHtml).toContain('data-slot="sap-repo-row-action-definition"');
    expect(tableRowHtml).toContain("Определение");
    expect(tableRowHtml).not.toContain("Открыть структуру");

    const wsId = "test-ddic-search-rows";
    useSapStore.getState().patchRepositoryState(wsId, {
      search: {
        mask: "ZDEMO*",
        type: "TABL",
        typeGroup: "",
        query: "ZDEMO*",
        entries: [longStructure, regularTable],
        limitReached: false,
        offset: 0,
      },
    });
    const searchHtml = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        nav={stubNav()}
        visible
        workspace={workspace}
        workspaceId={wsId}
      />,
    );
    expect(searchHtml).toContain("ZDEMO_CONTEXT_STRUCT_S");
    expect(searchHtml).toContain('data-slot="sap-repo-row-action-definition"');
    expect(searchHtml).toContain("ZDEMO_TABLE");
    expect(searchHtml).toContain("Определение");
    useSapStore.getState().disposeWorkspace(wsId);
  });

  it("opens structures directly in STRU mode, falls back on INVALID_DDIC_KIND for short TABL structures, and opens regular tables via SE16", async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const openedTables: unknown[] = [];
    const openedDefinitions: RepoEntry[] = [];
    const nav = {
      openTable: (doc: unknown) => openedTables.push(doc),
    };

    const client: SapApiClient = {
      environmentId: "test",
      getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
      subscribeEvents: () => () => {},
      request: vi.fn(async (method: string, params?: unknown) => {
        rpcCalls.push({ method, params });
        const record = (params ?? {}) as { name?: string };
        if (method === "sap.view.openTable" && record.name === "ZST_DEMO_SHORT") {
          throw new SapRpcError({
            message: "Invalid DDIC object name for this type",
            code: "INVALID_DDIC_KIND",
            httpStatus: 400,
            deterministicRejection: true,
          });
        }
        if (method === "sap.view.openTable" && record.name === "ZDEMO_TABLE") {
          return {
            viewId: "table-1",
            document: {
              tableName: "ZDEMO_TABLE",
              columns: [],
              rows: [],
              totalRows: 0,
            },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as unknown as SapApiClient["request"],
    };

    const longStructure = entryFromObject({
      type: "TABL",
      name: "ZDEMO_CONTEXT_STRUCT_S",
      description: "Long structure",
      packageName: "ZDEMO_PKG",
    });
    await openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-demo",
      entry: longStructure,
      nav,
      onOpenDefinition: (entry) => openedDefinitions.push(entry),
    });
    expect(rpcCalls).toHaveLength(0);
    expect(openedTables).toHaveLength(0);
    expect(openedDefinitions).toEqual([{ ...longStructure, type: "STRU" }]);

    const shortStructure = entryFromObject({
      type: "TABL",
      name: "ZST_DEMO_SHORT",
      description: "Short structure",
      packageName: "ZDEMO_PKG",
    });
    await openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-demo",
      entry: shortStructure,
      nav,
      onOpenDefinition: (entry) => openedDefinitions.push(entry),
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]).toEqual({
      method: "sap.view.openTable",
      params: {
        workspaceId: "ws-demo",
        name: "ZST_DEMO_SHORT",
        mode: "data",
        maxRows: 100,
      },
    });
    expect(openedTables).toHaveLength(0);
    expect(openedDefinitions).toEqual([
      { ...longStructure, type: "STRU" },
      { ...shortStructure, type: "STRU" },
    ]);

    const regularTable = entryFromObject({
      type: "TABL",
      name: "ZDEMO_TABLE",
      description: "Demo table",
      packageName: "ZDEMO_PKG",
    });
    await openRepositoryTableOrStructure({
      client,
      workspaceId: "ws-demo",
      entry: regularTable,
      nav,
      onOpenDefinition: (entry) => openedDefinitions.push(entry),
    });
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1]).toEqual({
      method: "sap.view.openTable",
      params: {
        workspaceId: "ws-demo",
        name: "ZDEMO_TABLE",
        mode: "data",
        maxRows: 100,
      },
    });
    expect(openedTables).toHaveLength(1);
    expect(openedTables[0]).toMatchObject({ tableName: "ZDEMO_TABLE", viewId: "table-1" });
  });

  it("MR-10A: renders SapRepositoryPane with unified subheader, tree skeleton, and pending labels without rounded-xl", () => {
    const html = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        initialQuery="ZCL_*"
        nav={stubNav()}
        visible
        workspace={null}
        workspaceId="ws-repo-flat"
      />,
    );
    expect(html).toContain("data-surface-subheader");
    expect(html).toContain('data-slot="sap-tree-list-skeleton"');
    expect(html).toContain("Ищем…");
    expect(html).not.toContain("rounded-xl");
    expect(html).not.toMatch(
      /border-l-[234]|(?:emerald|amber|rose|green|red|yellow)-\d{2,3}|\bQAS\b/,
    );
  });

  it("classifies repository row actions for source, DDIC, packages, and unsupported types with disabled menu explanation", () => {
    const cls = entryFromObject({ type: "CLAS", name: "ZCL_ORDER_SERVICE" });
    const ttyp = entryFromObject({ type: "TTYP", name: "ZTT_ORDER_ITEMS" });
    const tabl = entryFromObject({ type: "TABL", name: "ZTAKT_ORDERS" });
    const stru = entryFromObject({ type: "STRU", name: "ZST_ORDER_ITEM" });
    const dtel = entryFromObject({ type: "DTEL", name: "ZDE_ORDER_STATUS" });
    const doma = entryFromObject({ type: "DOMA", name: "ZDO_ORDER_STATUS" });
    const pkg = entryFromObject({ type: "DEVC", name: "ZORDER_PKG" });
    const tran = entryFromObject({ type: "TRAN", name: "ZORD01" });
    const msag = entryFromObject({ type: "MSAG", name: "ZORDER_MSG" });

    expect(resolveRepositoryRowAction(cls)).toBe("code");
    expect(resolveRepositoryRowAction(ttyp)).toBe("definition");
    expect(resolveRepositoryRowAction(tabl)).toBe("definition");
    expect(resolveRepositoryRowAction(stru)).toBe("definition");
    expect(resolveRepositoryRowAction(dtel)).toBe("definition");
    expect(resolveRepositoryRowAction(doma)).toBe("definition");
    expect(resolveRepositoryRowAction(pkg)).toBe("package");
    expect(resolveRepositoryRowAction(tran)).toBeNull();
    expect(resolveRepositoryRowAction(msag)).toBeNull();

    expect(isDdicDefinitionObject(ttyp)).toBe(true);
    expect(isDdicDefinitionObject(tran)).toBe(false);
    expect(isDdicDefinitionObject(msag)).toBe(false);

    const noop = () => {};
    const handlers = {
      openPackage: noop,
      openSource: noop,
      openDiff: noop,
      openHistory: noop,
      checkoutObject: noop,
      openInspector: noop,
      openTable: noop,
      onOpen: noop,
    };
    const tranItems = buildRepositoryMenuGroups(tran, "", handlers).flatMap((g) => g.items);
    expect(tranItems.find((i) => i.id === "definition-unsupported")).toMatchObject({
      label: "Определение недоступно",
      description: "Просмотр определения недоступен для этого типа объекта",
      disabled: true,
    });
    const msagItems = buildRepositoryMenuGroups(msag, "", handlers).flatMap((g) => g.items);
    expect(msagItems.find((i) => i.id === "definition-unsupported")?.disabled).toBe(true);

    const wsId = "test-row-actions-visibility";
    useSapStore.getState().patchRepositoryState(wsId, {
      search: {
        mask: "Z*",
        type: "all",
        typeGroup: "",
        query: "Z*",
        entries: [cls, ttyp, tran, msag],
        limitReached: false,
        offset: 0,
      },
    });
    const html = renderToStaticMarkup(
      <SapRepositoryPane
        attachable={null}
        client={stubClient()}
        nav={stubNav()}
        visible
        workspace={workspace}
        workspaceId={wsId}
      />,
    );
    expect(html).toContain('data-slot="sap-repo-row-action-code"');
    expect(html).toContain('data-slot="sap-repo-row-action-definition"');
    expect(html).not.toContain("Недоступно");
    expect(html).not.toContain("opacity-0 group-focus-within:opacity-100");
    useSapStore.getState().disposeWorkspace(wsId);
  });

  it("normalizes SapDdicDefinition safely and handles invalid kinds and legacy fallback", () => {
    expect(normalizeDdicDefinition(null)).toBeUndefined();
    expect(normalizeDdicDefinition({ kind: "UNKNOWN" })).toBeUndefined();

    const normalized = normalizeDdicDefinition({
      kind: " ttyp ",
      active: true,
      tableType: {
        accessMode: " STANDARD ",
        rowTarget: { type: "stru", name: " zst_order_item " },
        keyDef: "USER_DEFINED",
        keyKind: "NON_UNIQUE",
        keyFields: [
          {
            fieldName: " ORDER_ID ",
            dataElement: "ZDE_ORDER_ID",
            dataType: "CHAR",
            length: 10,
            decimals: -2,
          },
          { fieldName: "   " },
        ],
      },
    });
    expect(normalized).toEqual({
      kind: "TTYP",
      active: true,
      tableType: {
        accessMode: "STANDARD",
        rowTarget: { type: "STRU", name: "ZST_ORDER_ITEM" },
        keyDef: "USER_DEFINED",
        keyKind: "NON_UNIQUE",
        keyFields: [
          { fieldName: "ORDER_ID", dataElement: "ZDE_ORDER_ID", dataType: "CHAR", length: 10 },
        ],
      },
    });

    const legacy = normalizeSapObjectDetails({
      type: "DOMA",
      name: "ZDO_LEGACY",
      attributes: [{ label: " Тип ", value: " CHAR(10) " }],
      sections: [
        {
          title: " Значения ",
          entries: [{ name: "A", detail: "", description: "Active" }],
          total: -5,
        },
      ],
    });
    expect(legacy.ddic).toBeUndefined();
    expect(legacy.attributes).toEqual([{ label: "Тип", value: "CHAR(10)" }]);
    expect(legacy.sections[0]?.total).toBe(1);
  });

  it("formats DDIC model values and renders all 5 DDIC kinds, states, and legacy fallback", () => {
    expect(formatDdicAccessMode("STANDARD")).toBe("Стандартная (STANDARD)");
    expect(formatDdicKeyDef("USER_DEFINED")).toBe("Заданный (USER_DEFINED)");
    expect(formatDdicKeyKind("NON_UNIQUE")).toBe("Неуникальный");
    expect(formatDdicTabClass("TRANSP")).toBe("Прозрачная таблица");
    expect(formatDdicLabelKind("SHORT")).toBe("Краткая");
    expect(formatDdicTechnicalType("CHAR", 10)).toBe("CHAR(10)");
    expect(formatDdicTechnicalType("DEC", 13, 2)).toBe("DEC(13,2)");
    expect(formatCountRu(1, "поле", "поля", "полей")).toBe("1 поле");
    expect(formatCountRu(2, "поле", "поля", "полей")).toBe("2 поля");
    expect(formatCountRu(5, "поле", "поля", "полей")).toBe("5 полей");
    expect(formatDdicFixedValueRange({ low: "A", high: "Z" })).toBe("A–Z");
    expect(isTransparentTable({ kind: "TABL", tabClass: "TRANSP" }, "TABL", false)).toBe(true);
    expect(isTransparentTable({ kind: "STRU", tabClass: "INTTAB" }, "STRU", true)).toBe(false);

    const nav = {
      ...stubNav(),
      navigateHistoryBack: () => {},
      navigateHistoryForward: () => {},
      canNavigateBack: true,
      canNavigateForward: false,
    };

    const ttypHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={{
          type: "TTYP",
          name: "ZTT_ORDER_ITEMS",
          packageName: "ZORDER_PKG",
          description: "Позиции заказа клиента",
          attributes: [],
          sections: [],
          ddic: {
            kind: "TTYP",
            active: true,
            tableType: {
              accessMode: "STANDARD",
              rowTarget: { type: "STRU", name: "ZST_ORDER_ITEM" },
              keyDef: "USER_DEFINED",
              keyKind: "NON_UNIQUE",
              keyFields: [
                {
                  fieldName: "ORDER_ID",
                  dataElement: "ZDE_ORDER_ID",
                  dataType: "CHAR",
                  length: 10,
                },
              ],
            },
          },
        }}
        nav={nav}
        onClose={() => {}}
        profile={workspace.profile}
        target={{ type: "TTYP", name: "ZTT_ORDER_ITEMS" }}
        workspaceId="test"
      />,
    );
    expect(ttypHtml).toContain("Свойства табличного типа");
    expect(ttypHtml).toContain("STRU ZST_ORDER_ITEM");
    expect(ttypHtml).toContain("Ключевые поля строки");
    expect(ttypHtml).not.toContain('data-slot="object-definition-se16-button"');
    expect(ttypHtml).toContain('data-slot="object-definition-where-used-button"');
    expect(ttypHtml).not.toContain("DEV/100");

    const tablHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={{
          type: "TABL",
          name: "ZTAKT_ORDERS",
          packageName: "ZORDER_PKG",
          description: "Заголовки заказов",
          attributes: [],
          sections: [],
          ddic: {
            kind: "TABL",
            tabClass: "TRANSP",
            deliveryClass: "A",
            components: [
              {
                name: "ORDER_ID",
                isKey: true,
                isInclude: false,
                dataElement: "ZDE_ORDER_ID",
                typeTarget: { type: "DTEL", name: "ZDE_ORDER_ID" },
                dataType: "CHAR",
                length: 10,
                description: "Номер заказа",
              },
            ],
          },
        }}
        nav={nav}
        onClose={() => {}}
        profile={workspace.profile}
        target={{ type: "TABL", name: "ZTAKT_ORDERS" }}
        workspaceId="test"
      />,
    );
    expect(tablHtml).toContain('data-slot="object-definition-se16-button"');
    expect(tablHtml).toContain("Компоненты таблицы");
    expect(tablHtml).toContain(">PK<");

    const emptyDomaHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={{
          type: "DOMA",
          name: "ZDO_ORDER_NOTE",
          packageName: "ZORDER_PKG",
          description: "Произвольный комментарий",
          attributes: [],
          sections: [],
          ddic: {
            kind: "DOMA",
            domain: {
              dataType: "CHAR",
              length: 60,
              outputLength: 60,
              lowercase: true,
              signFlag: false,
              fixedValues: [],
            },
          },
        }}
        nav={nav}
        onClose={() => {}}
        profile={workspace.profile}
        target={{ type: "DOMA", name: "ZDO_ORDER_NOTE" }}
        workspaceId="test"
      />,
    );
    expect(emptyDomaHtml).toContain("Фиксированные значения не заданы");
    expect(emptyDomaHtml).toContain("CHAR(60)");
    expect(emptyDomaHtml).not.toContain("Открыть поиск");

    const legacyHtml = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        initialDetails={{
          type: "DOMA",
          name: "ZDO_LEGACY",
          description: "Legacy domain",
          attributes: [{ label: "Таблица значений", value: "ZTAKT_STATUS_T" }],
          sections: [
            {
              title: "Фиксированные значения",
              entries: [{ name: "NW", detail: "", description: "Новый" }],
              total: 1,
            },
          ],
        }}
        nav={nav}
        onClose={() => {}}
        profile={workspace.profile}
        target={{ type: "DOMA", name: "ZDO_LEGACY" }}
        workspaceId="test"
      />,
    );
    expect(legacyHtml).toContain("ZTAKT_STATUS_T");
    expect(legacyHtml).toContain("Новый");
    expect(legacyHtml).not.toContain("Фиксированные значения не заданы");

    const errorHtml = renderToStaticMarkup(
      <DdicDefinitionView
        details={null}
        error="Объект недоступен"
        isStructure={false}
        nav={nav}
        onClose={() => {}}
        onReload={() => {}}
        pending={false}
        profile={workspace.profile}
        resolvedType="TABL"
        target={{ type: "TABL", name: "ZTAKT_ORDERS" }}
        workspaceId="test"
      />,
    );
    expect(errorHtml).toContain("Не удалось загрузить определение DDIC");
    expect(errorHtml).toContain("Повторить");
  });
});
