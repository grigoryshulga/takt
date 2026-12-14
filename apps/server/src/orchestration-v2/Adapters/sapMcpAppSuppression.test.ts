import { describe, expect, it } from "vite-plus/test";

import {
  extractMcpAppResourceUriFromPayload,
  extractMcpToolArguments,
  isMcpAppWidgetSuppressed,
  resolveClaudeMcpAppResourceUri,
  resolveMcpAppResourceUri,
  shouldSkipMcpAppToolListFallback,
} from "./sapMcpAppSuppression.ts";

const DATA_EXPLORER_URI = "ui://sap-ade/data-explorer";
const PUBLISH_BATCH_URI = "ui://sap-ade/publish-batch";
const LISTED_DATA_EXPLORER_META = { ui: { resourceUri: DATA_EXPLORER_URI } };

describe("sapMcpAppSuppression", () => {
  it("unwraps nested Arguments/arguments and detects suppressWidget", () => {
    expect(extractMcpToolArguments({ Arguments: { suppressWidget: true } })).toEqual({
      suppressWidget: true,
    });
    expect(extractMcpToolArguments({ arguments: { materialize: false } })).toEqual({
      materialize: false,
    });
    expect(extractMcpToolArguments({ table: "VBAK" })).toEqual({ table: "VBAK" });
    expect(extractMcpToolArguments("not-an-object")).toBeUndefined();

    expect(isMcpAppWidgetSuppressed({ suppressWidget: true })).toBe(true);
    expect(isMcpAppWidgetSuppressed({ Arguments: { suppressWidget: true } })).toBe(true);
    expect(isMcpAppWidgetSuppressed({ suppressWidget: false })).toBe(false);
    expect(isMcpAppWidgetSuppressed({ table: "VBAK" })).toBe(false);
  });

  it("handles sap_dataset_fetch with and without suppressWidget", () => {
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_fetch",
        toolInput: { table: "VBAK", suppressWidget: true },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBeUndefined();

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_fetch",
        toolInput: { table: "VBAK" },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBe(DATA_EXPLORER_URI);
  });

  it("handles sap_dataset_query materialize defaults, explicit materialize, and suppressWidget", () => {
    expect(shouldSkipMcpAppToolListFallback("sap_dataset_query", { datasetId: "ds_1" })).toBe(true);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_query",
        toolInput: { datasetId: "ds_1", sql: "SELECT COUNT(*) FROM t" },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBeUndefined();

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_query",
        toolInput: { datasetId: "ds_1", sql: "SELECT * FROM t", materialize: true },
        callResult: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
      }),
    ).toBe(DATA_EXPLORER_URI);

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_query",
        toolInput: { datasetId: "ds_1", sql: "SELECT * FROM t", materialize: true },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBe(DATA_EXPLORER_URI);

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_query",
        toolInput: {
          datasetId: "ds_1",
          sql: "SELECT * FROM t",
          materialize: true,
          suppressWidget: true,
        },
        callResult: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBeUndefined();
  });

  it("handles sap_dataset_compose with materialize: false and default materialize", () => {
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_compose",
        toolInput: { sql: "SELECT * FROM a JOIN b", materialize: false },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBeUndefined();

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_compose",
        toolInput: { sql: "SELECT * FROM a JOIN b" },
        callResult: { content: "ok" },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBe(DATA_EXPLORER_URI);
  });

  it("keeps tools/list fallback working for ordinary MCP Apps", () => {
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_propose_publish_batch",
        toolInput: { transport: "DEVK900001" },
        callResult: { content: "ok" },
        listedToolMeta: { ui: { resourceUri: PUBLISH_BATCH_URI } },
      }),
    ).toBe(PUBLISH_BATCH_URI);

    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_read_source",
        toolInput: { objectName: "ZCL_ORDER_PROCESSOR" },
        callResult: { content: "ok" },
        listedToolMeta: { ui: { resourceUri: "ui://sap-ade/source-viewer" } },
      }),
    ).toBe("ui://sap-ade/source-viewer");
  });

  it("extracts _meta from direct, result, and structuredContent payloads in resolveClaudeMcpAppResourceUri", () => {
    expect(
      extractMcpAppResourceUriFromPayload({
        structuredContent: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
      }),
    ).toBe(DATA_EXPLORER_URI);

    const fetchTool = { name: "sap_dataset_fetch", _meta: LISTED_DATA_EXPLORER_META };
    expect(
      resolveClaudeMcpAppResourceUri(
        fetchTool,
        { type: "record", value: { table: "VBAK", suppressWidget: true } },
        {
          type: "structured_tool_use_result",
          value: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
        },
      ),
    ).toBeUndefined();

    expect(
      resolveClaudeMcpAppResourceUri(
        fetchTool,
        { type: "record", value: { table: "VBAK" } },
        { type: "structured_tool_use_result", value: { content: "ok" } },
      ),
    ).toBe(DATA_EXPLORER_URI);

    const queryTool = { name: "sap_dataset_query", _meta: LISTED_DATA_EXPLORER_META };
    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1" } },
        { type: "structured_tool_use_result", value: { content: "ok" } },
      ),
    ).toBeUndefined();

    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1" } },
        {
          type: "structured_tool_use_result",
          value: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
        },
      ),
    ).toBe(DATA_EXPLORER_URI);

    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1" } },
        {
          type: "structured_tool_use_result",
          value: {
            structuredContent: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
          },
        },
      ),
    ).toBe(DATA_EXPLORER_URI);
  });
});
