import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TableViewDocument } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { SapTablePane, documentKey, initialWhere } from "./SapTablePane";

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

function vbakDocument(
  where?: string,
  nestedWhere?: string,
): TableViewDocument & { readonly where?: string | undefined } {
  return {
    viewKind: "table",
    viewId: "table-vbak",
    tableName: "VBAK",
    kind: "table",
    maxRows: 100,
    ...(where !== undefined ? { where } : {}),
    definition: {
      fields: [
        { fieldname: "VBELN", datatype: "CHAR", leng: "10", keyflag: "X", description: "Документ" },
        { fieldname: "AUART", datatype: "CHAR", leng: "4", keyflag: "", description: "Вид заказа" },
      ],
    },
    data: {
      fields: ["VBELN", "AUART"],
      rows: [{ VBELN: "0000001001", AUART: "OR" }],
      ...(nestedWhere !== undefined ? { where: nestedWhere } : {}),
    } as TableViewDocument["data"],
  };
}

describe("SapTablePane pre-populated WHERE filter", () => {
  it("extracts initial WHERE clause from document.where or nested document.data.where", () => {
    expect(initialWhere(vbakDocument("AUART = 'OR'"))).toBe("AUART = 'OR'");
    expect(initialWhere(vbakDocument(undefined, "KUNNR = '1000'"))).toBe("KUNNR = '1000'");
    expect(initialWhere(vbakDocument())).toBe("");
  });

  it("renders the WHERE input pre-populated from document.where", () => {
    const html = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={vbakDocument("AUART = 'OR'")}
        nav={stubNav()}
        workspaceId="ws-vbak"
      />,
    );
    expect(html).toContain('aria-label="WHERE условие"');
    expect(html).toContain("AUART = &#x27;OR&#x27;");
  });

  it("changes documentKey when document.where changes so TableSession resets cleanly", () => {
    const firstDoc = vbakDocument("AUART = 'OR'");
    const secondDoc = vbakDocument("KUNNR = '1000'");
    expect(documentKey(firstDoc)).not.toBe(documentKey(secondDoc));
    expect(documentKey(firstDoc)).toContain("AUART = 'OR'");
    expect(documentKey(secondDoc)).toContain("KUNNR = '1000'");

    const html = renderToStaticMarkup(
      <SapTablePane
        client={stubClient()}
        document={secondDoc}
        nav={stubNav()}
        workspaceId="ws-vbak"
      />,
    );
    expect(html).toContain("KUNNR = &#x27;1000&#x27;");
  });
});
