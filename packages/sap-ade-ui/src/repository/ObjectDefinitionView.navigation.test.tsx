import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import {
  ObjectDefinitionView,
  detectAttributeDdicTarget,
  detectEntryDdicTarget,
} from "./ObjectDefinitionView";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function stubClient(): SapApiClient {
  const reject = () => Promise.reject(new Error("RPC mocked"));
  return {
    environmentId: "test",
    request: reject as SapApiClient["request"],
    getHealth: reject as SapApiClient["getHealth"],
    subscribeEvents: () => () => {},
  };
}

describe("ObjectDefinitionView DDIC navigation & local XML preview", () => {
  it("detects clickable DDIC targets in attributes and rows", () => {
    expect(detectAttributeDdicTarget("Домен", "ZDO_ORDER_STATUS")).toEqual({
      type: "DOMA",
      name: "ZDO_ORDER_STATUS",
    });
    expect(detectAttributeDdicTarget("Value table", "ZTAKT_ORD_STAT")).toEqual({
      type: "TABL",
      name: "ZTAKT_ORD_STAT",
    });
    expect(detectAttributeDdicTarget("Data element", "ZDE_ORDER_ID")).toEqual({
      type: "DTEL",
      name: "ZDE_ORDER_ID",
    });
    expect(detectAttributeDdicTarget("Длина", "16")).toBeNull();

    expect(
      detectEntryDdicTarget({
        name: "STATUS",
        detail: "ZDE_ORDER_STATUS · CHAR(2)",
        description: "Order status",
      }),
    ).toEqual({
      type: "DTEL",
      name: "ZDE_ORDER_STATUS",
    });

    expect(
      detectEntryDdicTarget({
        name: ".INCLUDE",
        detail: "ZST_AUDIT_FIELDS",
        description: "Audit",
      }),
    ).toEqual({
      type: "TABL",
      name: "ZST_AUDIT_FIELDS",
    });

    expect(
      detectEntryDdicTarget({
        name: "RAW_LEN",
        detail: "CHAR(10)",
        description: "Plain primitive",
      }),
    ).toBeNull();
  });

  it("shows SE16 button in header for TABL when onOpenTable or nav.openTable is provided", () => {
    const htmlWithSe16 = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        onClose={() => {}}
        onOpenTable={vi.fn()}
        target={{ type: "TABL", name: "ZTAKT_ORD_HDR" }}
        workspaceId="ws-1"
      />,
    );
    expect(htmlWithSe16).toContain('data-slot="object-definition-se16-button"');
    expect(htmlWithSe16).toContain("SE16");

    const htmlDtel = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        onClose={() => {}}
        onOpenTable={vi.fn()}
        target={{ type: "DTEL", name: "ZDE_ORDER_STATUS" }}
        workspaceId="ws-1"
      />,
    );
    expect(htmlDtel).not.toContain('data-slot="object-definition-se16-button"');
  });

  it("renders LocalDdicCard when localXml is supplied", () => {
    const xml = `<abapGit version="v1.0.0"><asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0"><asx:values><DD02V><TABNAME>ZTAKT_ORD_HDR</TABNAME><TABCLASS>TRANSP</TABCLASS><CONTFLAG>A</CONTFLAG></DD02V><DD03P_TABLE><DD03P><FIELDNAME>ORDER_ID</FIELDNAME><KEYFLAG>X</KEYFLAG><ROLLNAME>ZDE_ORDER_ID</ROLLNAME><DATATYPE>CHAR</DATATYPE><LENG>16</LENG></DD03P></DD03P_TABLE></asx:values></asx:abap></abapGit>`;
    const html = renderToStaticMarkup(
      <ObjectDefinitionView
        client={stubClient()}
        localXml={{
          content: xml,
          filePath: "src/ztakt_ord_hdr.tabl.xml",
          packageName: "ZTAKT_CORE",
          env: "DEV",
        }}
        onClose={() => {}}
        target={{ type: "TABL", name: "ZTAKT_ORD_HDR" }}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain('data-slot="local-ddic-card"');
    expect(html).toContain("ZTAKT_ORD_HDR");
    expect(html).toContain("Локальный worktree");
    expect(html).toContain("SE16");
  });
});
