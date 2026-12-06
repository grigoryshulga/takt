import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { groupSourceMatches, parseRepositoryQuery } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { ObjectDefinitionView } from "./ObjectDefinitionView";
import { SapRepositoryPane } from "./SapRepositoryPane";
import { repositoryReference } from "./RepositoryReferenceBox";
import { entryFromNode, isDirectory, listingKey } from "./repositoryModel";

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
    setTaskCloseMode: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };
}

const workspace: Workspace = {
  workspaceId: "test",
  profile: { id: "erp", label: "ERP", system: "erp-dev", client: "100" },
  transports: [],
};

describe("repository lane", () => {
  it("renders the repository sub-tabs and the empty selection state", () => {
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
    expect(html).toContain("Пакеты");
    expect(html).toContain("Поиск объектов");
    expect(html).toContain("Поиск по коду");
    expect(html).toContain("Выберите объект");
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
    expect(html).toContain("Элемент данных");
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

  it("normalizes repository nodes and recognises directories", () => {
    const node = entryFromNode({ type: "DEVC", name: "/ACME/ROOT", description: "Root" });
    expect(node.type).toBe("DEVC");
    expect(isDirectory(node)).toBe(true);
    expect(isDirectory(entryFromNode({ type: "CLAS", name: "ZCL_ORDER" }))).toBe(false);
    expect(listingKey(null)).toBe("root");
  });
});
