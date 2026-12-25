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
const TABLE_PREVIEW_URI = "ui://sap-ade/table-preview";
const PUBLISH_BATCH_URI = "ui://sap-ade/publish-batch";
const IMPORT_HISTORY_URI = "ui://sap-ade/transport-import-history";
const LISTED_DATA_EXPLORER_META = { ui: { resourceUri: DATA_EXPLORER_URI } };

const OPT_IN_TOOLS = [
  { toolName: "sap_table_data", supportsMaterializeFalse: false, uri: TABLE_PREVIEW_URI },
  { toolName: "sap_dataset_fetch", supportsMaterializeFalse: false, uri: DATA_EXPLORER_URI },
  { toolName: "sap_dataset_compose", supportsMaterializeFalse: true, uri: DATA_EXPLORER_URI },
  { toolName: "sap_dataset_query", supportsMaterializeFalse: true, uri: DATA_EXPLORER_URI },
] as const;

const FLAG_STATES = [undefined, false, true] as const;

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
    expect(isMcpAppWidgetSuppressed({ arguments: { suppressWidget: true } })).toBe(true);
    expect(isMcpAppWidgetSuppressed({ suppressWidget: false })).toBe(false);
    expect(isMcpAppWidgetSuppressed({ table: "VBAK" })).toBe(false);
  });

  it("enforces opt-in showWidget x materialize matrix and suppressWidget priority for all 4 opt-in tools", () => {
    for (const { toolName, supportsMaterializeFalse, uri } of OPT_IN_TOOLS) {
      const listedToolMeta = { ui: { resourceUri: uri } };
      for (const showWidget of FLAG_STATES) {
        for (const materialize of FLAG_STATES) {
          const toolInput = {
            ...(showWidget === undefined ? {} : { showWidget }),
            ...(materialize === undefined ? {} : { materialize }),
          };
          const expectedSkip =
            showWidget !== true || (supportsMaterializeFalse && materialize === false);

          expect(shouldSkipMcpAppToolListFallback(toolName, toolInput)).toBe(expectedSkip);
          expect(
            resolveMcpAppResourceUri({
              toolName,
              toolInput,
              callResult: { content: "ok" },
              listedToolMeta,
            }),
          ).toBe(expectedSkip ? undefined : uri);
        }
      }

      const suppressedInputs = [
        { suppressWidget: true },
        { showWidget: true, suppressWidget: true },
        { showWidget: true, materialize: true, suppressWidget: true },
      ];
      for (const toolInput of suppressedInputs) {
        expect(shouldSkipMcpAppToolListFallback(toolName, toolInput)).toBe(true);
        expect(
          resolveMcpAppResourceUri({
            toolName,
            toolInput,
            callResult: { _meta: { ui: { resourceUri: uri } } },
            listedToolMeta,
          }),
        ).toBeUndefined();
      }
    }
  });

  it("unwraps nested Arguments and arguments in shouldSkipMcpAppToolListFallback and resolveMcpAppResourceUri", () => {
    const wrappers = [
      (args: Record<string, unknown>) => ({ Arguments: args }),
      (args: Record<string, unknown>) => ({ arguments: args }),
    ];

    for (const wrap of wrappers) {
      expect(shouldSkipMcpAppToolListFallback("sap_table_data", wrap({ table: "VBAK" }))).toBe(
        true,
      );
      expect(
        shouldSkipMcpAppToolListFallback(
          "sap_table_data",
          wrap({ table: "VBAK", showWidget: true }),
        ),
      ).toBe(false);
      expect(
        shouldSkipMcpAppToolListFallback(
          "sap_table_data",
          wrap({ table: "VBAK", showWidget: true, suppressWidget: true }),
        ),
      ).toBe(true);

      expect(
        shouldSkipMcpAppToolListFallback("sap_dataset_query", wrap({ materialize: true })),
      ).toBe(true);
      expect(
        shouldSkipMcpAppToolListFallback(
          "sap_dataset_query",
          wrap({ showWidget: true, materialize: false }),
        ),
      ).toBe(true);
      expect(
        resolveMcpAppResourceUri({
          toolName: "sap_dataset_compose",
          toolInput: wrap({ showWidget: true }),
          callResult: { content: "ok" },
          listedToolMeta: LISTED_DATA_EXPLORER_META,
        }),
      ).toBe(DATA_EXPLORER_URI);
      expect(
        resolveMcpAppResourceUri({
          toolName: "sap_dataset_compose",
          toolInput: wrap({ showWidget: true, suppressWidget: true }),
          callResult: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
          listedToolMeta: LISTED_DATA_EXPLORER_META,
        }),
      ).toBeUndefined();
    }
  });

  it("enforces universal default-opt-in for sap_* tools while keeping sap_pr_commit automatic and non-sap tools unchanged", () => {
    const genericSapTools = [
      { toolName: "sap_transport_import_history", uri: IMPORT_HISTORY_URI },
      { toolName: "sap_propose_publish_batch", uri: PUBLISH_BATCH_URI },
    ];

    for (const { toolName, uri } of genericSapTools) {
      const listedToolMeta = { ui: { resourceUri: uri } };
      expect(shouldSkipMcpAppToolListFallback(toolName, { transport: "DEVK900001" })).toBe(true);
      expect(shouldSkipMcpAppToolListFallback(toolName, { showWidget: false })).toBe(true);
      expect(shouldSkipMcpAppToolListFallback(toolName, { showWidget: true })).toBe(false);
      expect(
        resolveMcpAppResourceUri({
          toolName,
          toolInput: { transport: "DEVK900001" },
          callResult: { content: "ok" },
          listedToolMeta,
        }),
      ).toBeUndefined();
      expect(
        resolveMcpAppResourceUri({
          toolName,
          toolInput: { transport: "DEVK900001", showWidget: true },
          callResult: { content: "ok" },
          listedToolMeta,
        }),
      ).toBe(uri);
      expect(
        resolveMcpAppResourceUri({
          toolName,
          toolInput: { showWidget: true, suppressWidget: true },
          callResult: { content: "ok" },
          listedToolMeta,
        }),
      ).toBeUndefined();
    }

    // sap_pr_commit stays automatic unless dryRun === true or suppressWidget === true.
    const commitMeta = { ui: { resourceUri: PUBLISH_BATCH_URI } };
    expect(shouldSkipMcpAppToolListFallback("sap_pr_commit", {})).toBe(false);
    expect(shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: false })).toBe(false);
    expect(shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: true })).toBe(true);
    expect(
      shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: true, showWidget: true }),
    ).toBe(false);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_pr_commit",
        toolInput: { transport: "DEVK900001" },
        callResult: { content: "ok" },
        listedToolMeta: commitMeta,
      }),
    ).toBe(PUBLISH_BATCH_URI);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_pr_commit",
        toolInput: { transport: "DEVK900001", dryRun: true },
        callResult: { content: "ok" },
        listedToolMeta: commitMeta,
      }),
    ).toBeUndefined();
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_pr_commit",
        toolInput: { transport: "DEVK900001", suppressWidget: true },
        callResult: { content: "ok" },
        listedToolMeta: commitMeta,
      }),
    ).toBeUndefined();

    // sap_operation_read accepts both top-level showWidget and nested args.showWidget.
    const opMeta = { ui: { resourceUri: TABLE_PREVIEW_URI } };
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_operation_read",
        toolInput: { operation: "table_data", args: { table: "VBAK" } },
        callResult: { content: "ok" },
        listedToolMeta: opMeta,
      }),
    ).toBeUndefined();
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_operation_read",
        toolInput: { operation: "table_data", showWidget: true, args: { table: "VBAK" } },
        callResult: { content: "ok" },
        listedToolMeta: opMeta,
      }),
    ).toBe(TABLE_PREVIEW_URI);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_operation_read",
        toolInput: { operation: "table_data", args: { table: "VBAK", showWidget: true } },
        callResult: { content: "ok" },
        listedToolMeta: opMeta,
      }),
    ).toBe(TABLE_PREVIEW_URI);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_operation_read",
        toolInput: {
          Arguments: {
            operation: "table_data",
            args: { table: "VBAK", showWidget: true, suppressWidget: true },
          },
        },
        callResult: { content: "ok" },
        listedToolMeta: opMeta,
      }),
    ).toBeUndefined();

    // Non-SAP MCP App tools keep default tools/list fallback unless suppressed.
    const externalMeta = { ui: { resourceUri: "ui://external/weather" } };
    expect(shouldSkipMcpAppToolListFallback("weather_forecast", { city: "Oslo" })).toBe(false);
    expect(
      resolveMcpAppResourceUri({
        toolName: "weather_forecast",
        toolInput: { city: "Oslo" },
        callResult: { content: "ok" },
        listedToolMeta: externalMeta,
      }),
    ).toBe("ui://external/weather");
    expect(
      resolveMcpAppResourceUri({
        toolName: "weather_forecast",
        toolInput: { city: "Oslo", suppressWidget: true },
        callResult: { content: "ok" },
        listedToolMeta: externalMeta,
      }),
    ).toBeUndefined();
  });

  it("prioritizes explicit callResult _meta over opt-in fallback rules and falls back when _meta is absent", () => {
    expect(
      extractMcpAppResourceUriFromPayload({
        structuredContent: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
      }),
    ).toBe(DATA_EXPLORER_URI);
    expect(
      extractMcpAppResourceUriFromPayload({
        result: { _meta: { ui: { resourceUri: TABLE_PREVIEW_URI } } },
      }),
    ).toBe(TABLE_PREVIEW_URI);

    // Explicit _meta from callResult wins even when showWidget is omitted/false.
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_dataset_query",
        toolInput: { datasetId: "ds_1", sql: "SELECT * FROM t", materialize: true },
        callResult: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
        listedToolMeta: LISTED_DATA_EXPLORER_META,
      }),
    ).toBe(DATA_EXPLORER_URI);
    expect(
      resolveMcpAppResourceUri({
        toolName: "sap_table_data",
        toolInput: { table: "VBAK", showWidget: false },
        callResult: { result: { _meta: { ui: { resourceUri: TABLE_PREVIEW_URI } } } },
        listedToolMeta: { ui: { resourceUri: TABLE_PREVIEW_URI } },
      }),
    ).toBe(TABLE_PREVIEW_URI);

    // Claude wrapper unwraps tagged values and delegates suppression, _meta priority, and fallback.
    const queryTool = { name: "sap_dataset_query", _meta: LISTED_DATA_EXPLORER_META };
    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1", showWidget: true, suppressWidget: true } },
        {
          type: "structured_tool_use_result",
          value: { _meta: { ui: { resourceUri: DATA_EXPLORER_URI } } },
        },
      ),
    ).toBeUndefined();

    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1", materialize: true } },
        { type: "structured_tool_use_result", value: { content: "ok" } },
      ),
    ).toBeUndefined();

    expect(
      resolveClaudeMcpAppResourceUri(
        queryTool,
        { type: "record", value: { datasetId: "ds_1", showWidget: true } },
        { type: "structured_tool_use_result", value: { content: "ok" } },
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
