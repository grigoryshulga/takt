import { htmlRenderTheme } from "@t3tools/shared/htmlRender";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSapMcpAppStyleVariables,
  canAutoSaveSapDownload,
  extractSapToolResultMetaEnv,
  formatSapTableCsv,
  getSapMcpAppMetadata,
  isSafeSapExportMimeType,
  isSapAbapUnitMcpApp,
  isSapAdeMcpApp,
  isSapAppOnlyReadOnlyTool,
  isSapEnhancementsMcpApp,
  isSapLocksQueueMcpApp,
  isSapSt22DumpMcpApp,
  isSapVersionTimelineMcpApp,
  isSapWhereUsedMcpApp,
  parseSapAbapUnitPayload,
  parseSapDownloadFileRequest,
  parseSapEnhancementsPayload,
  parseSapLocksQueuePayload,
  parseSapOpenLinkRequest,
  parseSapSt22DumpPayload,
  parseSapTablePayload,
  parseSapTransportStatusBatchPayload,
  parseSapVersionTimelinePayload,
  parseSapWhereUsedPayload,
  sanitizeSapDownloadFileName,
  SAP_APP_ONLY_READ_ONLY_TOOLS,
  SAP_MCP_APP_EXPORT_GRACE_MS,
  SAP_MCP_APP_MAX_DOWNLOAD_BYTES,
  SAP_MCP_APP_XLSX_MIME_TYPE,
  unwrapSapToolInputRecord,
} from "./sapMcpApps";

const REQUIRED_STYLE_TOKENS = [
  "--color-background-primary",
  "--color-background-secondary",
  "--color-background-tertiary",
  "--color-background-inverse",
  "--color-background-info",
  "--color-background-success",
  "--color-background-warning",
  "--color-background-danger",
  "--color-text-primary",
  "--color-text-secondary",
  "--color-text-tertiary",
  "--color-text-inverse",
  "--color-text-info",
  "--color-text-success",
  "--color-text-warning",
  "--color-text-danger",
  "--color-border-primary",
  "--color-border-secondary",
  "--color-border-danger",
  "--color-ring-primary",
  "--border-radius-md",
  "--font-sans",
  "--font-mono",
] as const;

describe("sapMcpApps", () => {
  it("detects SAP ADE MCP App resource URIs and resolves widget metadata", () => {
    expect(isSapAdeMcpApp({ resourceUri: "ui://sap-ade/data-explorer" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://sap-ade/benchmark" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://other-server/widget" })).toBe(false);
    expect(isSapAdeMcpApp(null)).toBe(false);
    expect(isSapAdeMcpApp(undefined)).toBe(false);

    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/data-explorer", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/data-explorer",
      title: "SAP Data Explorer",
      kind: "data-explorer",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/benchmark?v=1", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/benchmark?v=1",
      title: "SAP Query Benchmark",
      kind: "benchmark",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/table-preview", server: "sap-ade" }).title,
    ).toBe("SAP Table Preview");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/transport-status", server: "sap-ade" })
        .title,
    ).toBe("SAP Transport Status");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/publish-batch", server: "sap-ade" }).title,
    ).toBe("SAP Publish Batch");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/atc-report", server: "sap-ade" }).title,
    ).toBe("SAP ATC Report");
    expect(getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/custom", server: "sap-ade" })).toEqual(
      {
        resourceUri: "ui://sap-ade/custom",
        title: "sap-ade",
        kind: "generic",
      },
    );
  });

  it("classifies the 5 read-only app-only data/benchmark/context tools", () => {
    expect([...SAP_APP_ONLY_READ_ONLY_TOOLS]).toEqual([
      "sap_ui_dataset_page",
      "sap_ui_dataset_aggregate",
      "sap_ui_dataset_export",
      "sap_ui_benchmark_rerun",
      "sap_ui_context_read",
    ]);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_dataset_page")).toBe(true);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_dataset_export")).toBe(true);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_context_read")).toBe(true);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_confirm_publish_batch")).toBe(false);
  });

  it("populates all required CSS style tokens for both light and dark themes", () => {
    const lightTheme = htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light");
    const darkTheme = htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark");
    const lightVars = buildSapMcpAppStyleVariables(lightTheme);
    const darkVars = buildSapMcpAppStyleVariables(darkTheme);

    for (const token of REQUIRED_STYLE_TOKENS) {
      expect(lightVars[token], `light missing ${token}`).toBeTruthy();
      expect(darkVars[token], `dark missing ${token}`).toBeTruthy();
    }
    expect(lightVars["--color-background-primary"]).not.toBe(
      darkVars["--color-background-primary"],
    );
    expect(lightVars["--color-text-primary"]).not.toBe(darkVars["--color-text-primary"]);

    for (const vars of [lightVars, darkVars]) {
      expect(vars["--sap-host-app-padding"]).toBe("0px");
      expect(vars["--sap-host-card-border"]).toBe("0");
      expect(vars["--sap-host-card-radius"]).toBe("0px");
      expect(vars["--sap-host-chrome"]).toBe("1");
    }
  });

  it("parses large (>256 KiB) ui/download-file payloads and enforces the 25 MiB decoded limit", () => {
    const largeCsv = "VBELN,NETWR\n" + "0010482910,4285120.00\n".repeat(16_000);
    expect(largeCsv.length).toBeGreaterThan(256 * 1024);
    const blob = Buffer.from(largeCsv, "utf8").toString("base64");

    const parsed = parseSapDownloadFileRequest({
      jsonrpc: "2.0",
      id: "dl-1",
      method: "ui/download-file",
      params: {
        contents: [
          {
            type: "resource",
            resource: {
              uri: "file:///../vbak_export.csv",
              name: "../../vbak:export.csv",
              mimeType: "text/csv;charset=utf-8",
              blob,
            },
          },
        ],
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.ok).toBe(true);
    if (parsed?.ok) {
      expect(parsed.files).toHaveLength(1);
      const file = parsed.files[0]!;
      expect(file._tag).toBe("embedded");
      expect(file.name).toBe("vbak-export.csv");
      if (file._tag === "embedded") {
        expect(file.bytes.byteLength).toBe(Buffer.byteLength(largeCsv, "utf8"));
      }
    }

    const oversizedBase64 = "A".repeat(Math.ceil((SAP_MCP_APP_MAX_DOWNLOAD_BYTES + 1024) / 3) * 4);
    const rejected = parseSapDownloadFileRequest({
      jsonrpc: "2.0",
      id: "dl-big",
      method: "ui/download-file",
      params: {
        contents: [
          {
            type: "resource",
            resource: {
              uri: "file:///huge.csv",
              name: "huge.csv",
              mimeType: "text/csv",
              blob: oversizedBase64,
            },
          },
        ],
      },
    });
    expect(rejected).toEqual({
      ok: false,
      id: "dl-big",
      code: -32000,
      message: "Export exceeds the 25 MiB download limit.",
    });

    expect(
      parseSapDownloadFileRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {},
      }),
    ).toBeNull();
  });

  it("sanitizes filenames and gates auto-save to safe export MIME types with activation or export grace", () => {
    expect(sanitizeSapDownloadFileName("file:///vbak.csv", "../vbak\x00export?.csv")).toBe(
      "vbak-export-.csv",
    );
    expect(sanitizeSapDownloadFileName("file:///dir/report.tsv?x=1", undefined)).toBe("report.tsv");
    expect(sanitizeSapDownloadFileName(undefined, "...")).toBe("download");

    expect(isSafeSapExportMimeType("text/csv; charset=utf-8")).toBe(true);
    expect(isSafeSapExportMimeType("text/tab-separated-values")).toBe(true);
    expect(isSafeSapExportMimeType("application/json")).toBe(true);
    expect(isSafeSapExportMimeType("text/plain")).toBe(true);
    expect(isSafeSapExportMimeType(SAP_MCP_APP_XLSX_MIME_TYPE)).toBe(true);
    expect(isSafeSapExportMimeType("text/html")).toBe(false);
    expect(isSafeSapExportMimeType("application/octet-stream")).toBe(false);

    expect(
      canAutoSaveSapDownload([{ mimeType: "text/csv;charset=utf-8" }], {
        hasUserActivation: true,
        lastExportAtMs: Number.NEGATIVE_INFINITY,
        nowMs: 100_000,
      }),
    ).toBe(true);
    expect(
      canAutoSaveSapDownload([{ mimeType: "application/json" }], {
        hasUserActivation: false,
        lastExportAtMs: 100_000,
        nowMs: 100_000 + SAP_MCP_APP_EXPORT_GRACE_MS,
      }),
    ).toBe(true);
    expect(
      canAutoSaveSapDownload([{ mimeType: "application/json" }], {
        hasUserActivation: false,
        lastExportAtMs: 100_000,
        nowMs: 100_000 + SAP_MCP_APP_EXPORT_GRACE_MS + 1,
      }),
    ).toBe(false);
    expect(
      canAutoSaveSapDownload([{ mimeType: "text/html" }], {
        hasUserActivation: true,
        lastExportAtMs: 100_000,
        nowMs: 100_000,
      }),
    ).toBe(false);
  });

  it("decodes binary .xlsx base64 payloads and data URLs without UTF-8 corruption", () => {
    const xlsxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x80, 0xff, 0x00, 0xfe]);
    const xlsxBase64 = Buffer.from(xlsxBytes).toString("base64");
    const xlsxDataUrl = `data:${SAP_MCP_APP_XLSX_MIME_TYPE};base64,${xlsxBase64}`;

    const fromBlob = parseSapDownloadFileRequest({
      jsonrpc: "2.0",
      id: "xlsx-blob",
      method: "ui/download-file",
      params: {
        contents: [
          {
            type: "resource",
            resource: {
              uri: "file:///vbak_export.xlsx",
              name: "vbak_export.xlsx",
              mimeType: SAP_MCP_APP_XLSX_MIME_TYPE,
              blob: xlsxBase64,
            },
          },
        ],
      },
    });
    expect(fromBlob?.ok).toBe(true);
    if (fromBlob?.ok) {
      const file = fromBlob.files[0]!;
      expect(file._tag).toBe("embedded");
      expect(file.name).toBe("vbak_export.xlsx");
      expect(file.mimeType).toBe(SAP_MCP_APP_XLSX_MIME_TYPE);
      if (file._tag === "embedded") {
        expect(Array.from(file.bytes)).toEqual(Array.from(xlsxBytes));
      }
    }

    const fromDataUrl = parseSapDownloadFileRequest({
      jsonrpc: "2.0",
      id: "xlsx-data-url",
      method: "ui/download-file",
      params: {
        contents: [
          {
            type: "resource_link",
            uri: xlsxDataUrl,
            name: "report.xlsx",
          },
        ],
      },
    });
    expect(fromDataUrl?.ok).toBe(true);
    if (fromDataUrl?.ok) {
      const file = fromDataUrl.files[0]!;
      expect(file._tag).toBe("embedded");
      expect(file.name).toBe("report.xlsx");
      expect(file.mimeType).toBe(SAP_MCP_APP_XLSX_MIME_TYPE);
      if (file._tag === "embedded") {
        expect(Array.from(file.bytes)).toEqual(Array.from(xlsxBytes));
      }
    }

    expect(
      canAutoSaveSapDownload([{ mimeType: SAP_MCP_APP_XLSX_MIME_TYPE }], {
        hasUserActivation: false,
        lastExportAtMs: 100_000,
        nowMs: 100_000 + 5_000,
      }),
    ).toBe(true);
  });

  it("intercepts only sap:// links in parseSapOpenLinkRequest", () => {
    expect(
      parseSapOpenLinkRequest({
        jsonrpc: "2.0",
        id: "open-1",
        method: "ui/open-link",
        params: { url: "sap://object/CLAS/ZCL_ORDER_PROCESSOR" },
      }),
    ).toEqual({
      id: "open-1",
      url: "sap://object/CLAS/ZCL_ORDER_PROCESSOR",
    });

    expect(
      parseSapOpenLinkRequest({
        jsonrpc: "2.0",
        id: "open-2",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeNull();
  });

  it("recognizes ABAP Unit and ST22 Dump MCP apps and parses table/unit/dump payloads", () => {
    expect(isSapAbapUnitMcpApp({ resourceUri: "ui://sap-ade/abap-unit?cls=ZCL_TEST" })).toBe(true);
    expect(isSapAbapUnitMcpApp({ resourceUri: "ui://sap-ade/table-preview" })).toBe(false);
    expect(isSapSt22DumpMcpApp({ resourceUri: "ui://sap-ade/st22-dump" })).toBe(true);
    expect(isSapSt22DumpMcpApp({ resourceUri: "ui://sap-ade/abap-unit" })).toBe(false);
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/abap-unit", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/abap-unit",
      title: "ABAP Unit",
      kind: "abap-unit",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/st22-dump", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/st22-dump",
      title: "ST22 Dump",
      kind: "st22-dump",
    });

    const csv = formatSapTableCsv(
      [
        { key: "CONTRACT", label: "CONTRACT" },
        { key: "NOTE", label: "NOTE" },
      ],
      [{ CONTRACT: "40000182", NOTE: 'Quote "A", line' }],
    );
    expect(csv).toBe('CONTRACT,NOTE\r\n40000182,"Quote ""A"", line"');

    const table = parseSapTablePayload(
      {
        structuredContent: {
          table: "zsd_contract_disc",
          env: "DEV",
          totalRows: 140,
          filters: [{ key: "ACTIVE", value: "X" }],
          rows: [{ CONTRACT: "40000182", DISCOUNT: "12.50 %" }],
        },
      },
      undefined,
    );
    expect(table).toEqual({
      tableName: "ZSD_CONTRACT_DISC",
      env: "DEV",
      totalRows: 140,
      filters: [{ key: "ACTIVE", value: "X" }],
      columns: [
        { key: "CONTRACT", label: "CONTRACT" },
        { key: "DISCOUNT", label: "DISCOUNT" },
      ],
      rows: [{ CONTRACT: "40000182", DISCOUNT: "12.50 %" }],
    });

    const unit = parseSapAbapUnitPayload({
      structuredContent: {
        objectName: "ZCL_DISCOUNT_CALC",
        env: "DEV",
        passedCount: 11,
        failedCount: 1,
        tests: [
          { name: "test_apply_cap_overflow", status: "failed", detail: "Expected 15", line: 142 },
        ],
      },
    });
    expect(unit?.passedCount).toBe(11);
    expect(unit?.failedCount).toBe(1);
    expect(unit?.tests[0]?.line).toBe(142);

    const dump = parseSapSt22DumpPayload({
      structuredContent: {
        objectName: "ZCL_DISCOUNT_CALC",
        env: "DEV",
        dumps: [
          {
            exception: "CX_SY_ZERODIVIDE",
            detail: "APPLY_CAP — zero divisor",
            target: "APPLY_CAP",
            line: 142,
          },
        ],
      },
    });
    expect(dump?.dumps).toHaveLength(1);
    expect(dump?.dumps[0]?.exception).toBe("CX_SY_ZERODIVIDE");
    expect(dump?.objectType).toBe("CLAS");

    const progDump = parseSapSt22DumpPayload({
      structuredContent: {
        program: "ZREPORT_DISCOUNT",
        dumps: [{ exception: "COMPUTE_INT_ZERODIVIDE", detail: "Zero divisor" }],
      },
    });
    expect(progDump?.objectType).toBe("PROG");

    const emptyTable = parseSapTablePayload({
      structuredContent: {
        table: "zsd_contract_disc",
        columns: ["CONTRACT", "KUNNR"],
        rows: [],
      },
    });
    expect(emptyTable?.tableName).toBe("ZSD_CONTRACT_DISC");
    expect(emptyTable?.rows).toEqual([]);
  });

  it("parses batch transport-status payloads with real SAP SID tiers, lastImport, exported, and imported flags", () => {
    const parsed = parseSapTransportStatusBatchPayload(
      {
        structuredContent: {
          transports: [
            {
              trkorr: "XD0K900123",
              exported: true,
              systems: [
                { system: "XD0", imported: false, lastImport: "2023-12-24 18:00:00" },
                { system: "XT0", imported: true, rc: 4, lastImport: "2023-12-24 20:15:10" },
                { system: "XP0", imported: true, rc: 0, lastImport: "2023-12-25 01:05:28" },
              ],
            },
            {
              trkorr: "ED1K900124",
              exported: false,
              systems: [
                { system: "ED1", step: "E" },
                { system: "ET1", imported: false, rc: 0, status: "Imported" },
                { system: "EP1", imported: true, rc: 2, lastImport: "2023-12-25 02:00:00" },
              ],
            },
            {
              trkorr: "S1DK900125",
              systems: [
                { system: "S1D", exported: true, result: "Released" },
                { system: "XP0", role: "TEST", imported: true, rc: 8 },
                { system: "XYZ", imported: true, rc: 0 },
                { system: "SAP", imported: true, rc: 0 },
              ],
            },
            {
              trkorr: "S1DK900126",
              systems: [
                { system: "D", exported: true },
                { system: "T", imported: true, rc: 0 },
                { system: "P", imported: false, rc: 8 },
              ],
            },
            {
              trkorr: "S1DK900127",
              systems: [
                { system: "XD0", imported: false, rc: 8 },
                { role: "PRE-PROD", imported: true, rc: 0 },
                { system: "XP0", rc: -1 },
              ],
            },
          ],
        },
      },
      {
        Arguments: {
          transportRequests: ["XD0K900123", "ED1K900124", "S1DK900125", "S1DK900126", "S1DK900127"],
        },
      },
    );

    expect(parsed?.items).toHaveLength(5);
    expect(parsed?.items[0]?.stages).toEqual([
      { env: "DEV", status: "ok", tooltip: "DEV, Экспортирован, 2023-12-24 18:00:00" },
      { env: "TEST", status: "warning", tooltip: "TEST, RC 4, 2023-12-24 20:15:10" },
      { env: "PRD", status: "ok", tooltip: "PRD, RC 0, 2023-12-25 01:05:28" },
    ]);
    expect(parsed?.items[1]?.stages).toEqual([
      { env: "DEV", status: "ok", tooltip: "DEV, Экспортирован" },
      { env: "TEST", status: "pending", tooltip: "TEST, Ожидает импорта" },
      { env: "PRD", status: "warning", tooltip: "PRD, RC 2, 2023-12-25 02:00:00" },
    ]);
    expect(parsed?.items[2]?.stages).toEqual([
      { env: "DEV", status: "ok", tooltip: "DEV, Экспортирован" },
      { env: "TEST", status: "error", tooltip: "TEST, RC 8" },
      { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
    ]);
    expect(parsed?.items[3]?.stages).toEqual([
      { env: "DEV", status: "ok", tooltip: "DEV, Экспортирован" },
      { env: "TEST", status: "ok", tooltip: "TEST, RC 0" },
      { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
    ]);
    expect(parsed?.items[4]?.stages).toEqual([
      { env: "DEV", status: "pending", tooltip: "DEV, Ожидает импорта" },
      { env: "TEST", status: "ok", tooltip: "TEST, RC 0" },
      { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
    ]);
  });

  it("registers and parses the 4 v1.5.0 native MCP App payloads (real shapes, text JSON, spilled, empty, fallback)", () => {
    expect(isSapWhereUsedMcpApp({ resourceUri: "ui://sap-ade/where-used" })).toBe(true);
    expect(isSapEnhancementsMcpApp({ resourceUri: "ui://sap-ade/enhancements?v=1" })).toBe(true);
    expect(isSapVersionTimelineMcpApp({ resourceUri: "ui://sap-ade/version-timeline" })).toBe(true);
    expect(isSapLocksQueueMcpApp({ resourceUri: "ui://sap-ade/locks-queue" })).toBe(true);
    expect(isSapWhereUsedMcpApp({ resourceUri: "ui://sap-ade/other" })).toBe(false);

    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/where-used", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/where-used",
      title: "Где используется",
      kind: "where-used",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/enhancements", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/enhancements",
      title: "Точки расширения и BAdI",
      kind: "enhancements",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/version-timeline", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/version-timeline",
      title: "История версий",
      kind: "version-timeline",
    });
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/locks-queue", server: "sap-ade" }),
    ).toEqual({
      resourceUri: "ui://sap-ade/locks-queue",
      title: "Блокировки и очередь",
      kind: "locks-queue",
    });

    const whereUsed = parseSapWhereUsedPayload(
      {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              objectName: "ZCL_ORDER_VALIDATOR",
              env: "QAS",
              hitCount: 2,
              hits: [
                {
                  objectType: "CLASS",
                  objectName: "ZCL_ORDER_SERVICE",
                  method: "validate_order()",
                  snippets: [
                    {
                      lineNumber: 42,
                      snippetStartLine: 41,
                      snippet:
                        "METHOD validate_order.\nDATA(lv_ok) = mo_validator->validate_order( iv_order_id = iv_vbeln ).",
                    },
                  ],
                },
                {
                  objectType: "REPORT",
                  objectName: "ZREP_ORDER_BATCH",
                  block: "START-OF-SELECTION",
                  line: 118,
                  snippet: "lo_val = NEW zcl_order_validator( iv_bukrs = p_bukrs ).",
                },
              ],
            }),
          },
        ],
      },
      { Arguments: { name: "zcl_order_validator" } },
    );
    expect(whereUsed?.objectName).toBe("ZCL_ORDER_VALIDATOR");
    expect(whereUsed?.env).toBe("TEST");
    expect(whereUsed?.totalCount).toBe(2);
    expect(whereUsed?.items[0]).toMatchObject({
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      member: "validate_order()",
      line: 42,
      snippet: "DATA(lv_ok) = mo_validator->validate_order( iv_order_id = iv_vbeln ).",
    });
    expect(whereUsed?.items[1]?.objectType).toBe("PROG");

    expect(
      parseSapWhereUsedPayload({
        structuredContent: {
          spilled: true,
          metadata: { objectName: "ZCL_DRAFT", env: "DEV/100", hits: [] },
        },
      }),
    ).toMatchObject({ objectName: "ZCL_DRAFT", env: "DEV", items: [], totalCount: 0 });
    expect(parseSapWhereUsedPayload({ structuredContent: { unknown: true } })).toBeNull();

    const enhancements = parseSapEnhancementsPayload({
      structuredContent: {
        spotName: "ES_ORDER_PROCESSING",
        env: "DEV",
        badis: [
          {
            name: "BADI_ORDER_VALIDATE",
            packageName: "ZORDER_ENH",
            description: "Проверка позиций заказа",
            implementations: [
              {
                name: "ZIMPL_ORDER_CREDIT_CHK",
                packageName: "ZORDER_FIN",
                description: "Контроль кредитного лимита",
                status: "active",
              },
              {
                name: "ZIMPL_ORDER_LEGACY",
                packageName: "ZORDER_OLD",
                description: "Устаревшая сверка",
                active: false,
              },
            ],
          },
        ],
      },
    });
    expect(enhancements?.spotName).toBe("ES_ORDER_PROCESSING");
    expect(enhancements?.badis[0]?.implementations.map((i) => i.active)).toEqual([true, false]);

    const singleImpl = parseSapEnhancementsPayload({
      structuredContent: {
        spotName: "ES_ORDER_ARCHIVE",
        badiName: "BADI_ORDER_ARCHIVE",
        implementation: "ZIMPL_ORDER_ARCHIVE",
        status: "inactive",
      },
    });
    expect(singleImpl?.badis[0]?.implementations[0]?.active).toBe(false);
    const singleImplMinimal = parseSapEnhancementsPayload({
      structuredContent: {
        name: "ZIMPL_ORDER_MINIMAL",
        status: "inactive",
        enhancementSpot: "ES_ORDER_ARCHIVE",
      },
    });
    expect(singleImplMinimal?.badis[0]?.implementations[0]).toMatchObject({
      name: "ZIMPL_ORDER_MINIMAL",
      active: false,
    });
    const emptySpotsWithImpls = parseSapEnhancementsPayload({
      structuredContent: {
        spotName: "ES_ORDER_PROCESSING",
        spots: [],
        implementations: [
          {
            badiName: "BADI_ORDER_VALIDATE",
            name: "ZIMPL_FALLBACK",
            status: "active",
          },
        ],
      },
    });
    expect(emptySpotsWithImpls?.badis[0]?.implementations[0]?.name).toBe("ZIMPL_FALLBACK");
    expect(
      parseSapEnhancementsPayload({ structuredContent: { spotName: "ES_EMPTY", badis: [] } }),
    ).toMatchObject({ spotName: "ES_EMPTY", badis: [] });
    expect(
      parseSapEnhancementsPayload({ structuredContent: { objectName: "ZCL_EMPTY", spots: [] } }),
    ).toMatchObject({ spotName: "ZCL_EMPTY", badis: [] });
    expect(parseSapEnhancementsPayload({ structuredContent: { foo: "bar" } })).toBeNull();

    const sameLineWhereUsed = parseSapWhereUsedPayload({
      structuredContent: {
        objectName: "ZCL_DEMO",
        hits: [
          { objectType: "CLAS", objectName: "ZCL_A", line: 10, snippet: "call_1( )." },
          { objectType: "CLAS", objectName: "ZCL_A", line: 10, snippet: "call_2( )." },
        ],
      },
    });
    expect(sameLineWhereUsed?.items[0]?.id).not.toBe(sameLineWhereUsed?.items[1]?.id);

    const versions = parseSapVersionTimelinePayload({
      structuredContent: {
        objectName: "ZCL_ORDER_VALIDATOR",
        objectType: "CLAS",
        env: "DEV",
        versions: [
          {
            version: 4,
            status: "active",
            trkorr: "DEVK904182",
            author: "Участник команды",
            added: 5,
            deleted: 2,
            changedAt: "2026-12-22T16:40:00Z",
          },
          {
            version: "3",
            inRequest: true,
            transport: "DEVK904155",
            owner: "Разработчик В",
            delta: { added: 12, deleted: 4 },
            timestamp: "19.12 14:20",
          },
        ],
      },
    });
    expect(versions?.versions[0]).toMatchObject({
      label: "v0004",
      status: "active",
      statusLabel: "Активная",
      trkorr: "DEVK904182",
      timestamp: "22.12 16:40",
    });
    expect(versions?.versions[1]).toMatchObject({
      label: "v0003",
      status: "in_request",
      statusLabel: "В запросе",
      added: 12,
      deleted: 4,
    });
    expect(parseSapVersionTimelinePayload({ structuredContent: { foo: 1 } })).toBeNull();

    const locksFromStatus = parseSapLocksQueuePayload({
      structuredContent: {
        env: "DEV",
        locks: {
          type: "CLAS",
          name: "ZCL_ORDER_VALIDATOR",
          locked: true,
          owner: "Участник команды",
          objectCount: 3,
        },
        occupancy: {
          type: "CLAS",
          name: "ZCL_ORDER_VALIDATOR",
          entries: [
            {
              trkorr: "DEVK904182",
              type: "workbench",
              statusCode: "D",
              owner: "Участник команды",
              objectCount: 3,
              route: [
                { env: "DEV", status: "ok", rc: 0 },
                { env: "TEST", status: "pending" },
                { env: "PRD", status: "pending" },
              ],
            },
            {
              trkorr: "DEVK904155",
              type: "workbench",
              statusCode: "R",
              owner: "Разработчик В",
              route: [
                { env: "DEV", status: "ok", rc: 0 },
                { env: "TEST", status: "warning", rc: 4 },
                { env: "PRD", status: "pending" },
              ],
            },
          ],
        },
      },
    });
    expect(locksFromStatus?.locked).toBe(true);
    expect(locksFromStatus?.lockTrkorr).toBe("DEVK904182");
    expect(locksFromStatus?.lockObjectCount).toBe(3);
    expect(locksFromStatus?.transports[0]?.isLocking).toBe(true);
    expect(locksFromStatus?.transports[1]?.statusLabel).toBe("Деблокирован");
    expect(locksFromStatus?.transports[1]?.stages[1]?.tooltip).toContain("RC 4");

    const locksFromInspect = parseSapLocksQueuePayload({
      structuredContent: {
        env: "DEV",
        trkorr: "DEVK904900",
        type: "customizing",
        statusCode: "D",
        owner: "Разработчик А",
        objectCount: 2,
        objects: [{ objectName: "ZCL_DEMO", lockFlag: true }],
        route: [{ env: "DEV", status: "ok", rc: 0 }],
      },
    });
    expect(locksFromInspect?.locked).toBe(true);
    expect(locksFromInspect?.transports[0]?.typeLabel).toBe("Customizing");
    expect(parseSapLocksQueuePayload({ structuredContent: { hello: "world" } })).toBeNull();
  });

  it("handles takt-core!193 real formats: moments[], lowercase VRSD, where_used methodName/matchLine, modifiable:false, occupancy.transports, _meta.ui.env, sap_operation_read unwrap, and mixed enhancements", () => {
    expect(
      extractSapToolResultMetaEnv({
        _meta: { ui: { resourceUri: "ui://sap-ade/version-timeline", env: "PRD" } },
      }),
    ).toBe("PRD");

    expect(
      unwrapSapToolInputRecord({
        Arguments: {
          name: "sap_object_status",
          targetEnv: "TEST",
          profileId: "erp-test",
          arguments: { type: "CLASS", name: "ZCL_DEMO" },
        },
      }),
    ).toEqual({
      type: "CLASS",
      name: "ZCL_DEMO",
      targetEnv: "TEST",
      profileId: "erp-test",
    });
    expect(
      unwrapSapToolInputRecord({
        name: "sap_list_object_history",
        targetEnv: "TEST",
      }),
    ).toEqual({ targetEnv: "TEST" });
    expect(
      unwrapSapToolInputRecord({
        name: "sap_operation_read",
        targetEnv: "TEST",
        arguments: { name: "sap_object_status" },
      }),
    ).toEqual({ targetEnv: "TEST" });
    expect(
      unwrapSapToolInputRecord({
        name: "SAP_WAPI_START_WORKFLOW",
        targetEnv: "DEV",
      }),
    ).toEqual({ name: "SAP_WAPI_START_WORKFLOW", targetEnv: "DEV" });

    // [P0] moments[] from sap_list_object_history with outer targetEnv and sap_* tool name
    const moments = parseSapVersionTimelinePayload(
      {
        _meta: { ui: { resourceUri: "ui://sap-ade/version-timeline", env: "PRD" } },
        structuredContent: {
          total: 2,
          env: "DEV",
          moments: [
            {
              at: "20261222100000",
              trkorr: "DEVK900302",
              text: "Second",
              author: "Разработчик Б",
              parts: ["CPUB"],
              wholeObject: false,
            },
            {
              at: "20261220100000",
              trkorr: "DEVK900301",
              text: "First",
              author: "Разработчик А",
              parts: ["CPUB"],
              wholeObject: true,
            },
          ],
        },
      },
      {
        name: "sap_list_object_history",
        targetEnv: "TEST",
        arguments: { type: "CLASS", name: "ZCL_HIST" },
      },
    );
    expect(moments?.objectName).toBe("ZCL_HIST");
    expect(moments?.env).toBe("PRD");
    expect(moments?.versions).toHaveLength(2);
    expect(moments?.versions[0]).toMatchObject({
      label: "Момент",
      canCompare: false,
      trkorr: "DEVK900302",
      timestamp: "22.12 10:00",
      author: "Разработчик Б",
    });
    expect(moments?.versions[0]?.versno).toBeUndefined();
    expect(moments?.versions[0]?.id).not.toBe(moments?.versions[1]?.id);

    // [P1] lowercase VRSD fields, null deltas, versno "0000", and class parts with repeated versno
    const vrsd = parseSapVersionTimelinePayload(
      {
        structuredContent: {
          objectType: "CLAS",
          objectName: "ZCL_PARTS",
          source: "vrsd_class_parts",
          versions: [
            {
              versno: "0000",
              korrnum: "DEVK900902",
              datum: "20261222",
              zeit: "164000",
              author: "Разработчик Б",
              partType: "CPUB",
              additions: null,
              deletions: null,
            },
            {
              versno: "0001",
              korrnum: "DEVK900901",
              datum: "20261220",
              zeit: "101500",
              author: "Разработчик А",
              partType: "CPUB",
              released: false,
            },
            {
              versno: "0001",
              korrnum: "DEVK900900",
              datum: "20261218",
              zeit: "090000",
              author: "Разработчик А",
              partType: "CPRI",
            },
          ],
        },
      },
      {
        name: "sap_get_object_versions",
        targetEnv: "TEST",
        arguments: { objectName: "ZCL_PARTS" },
      },
    );
    expect(vrsd?.env).toBe("TEST");
    expect(vrsd?.versions[0]).toMatchObject({
      label: "v0000",
      versno: "0000",
      partType: "CPUB",
      canCompare: true,
      trkorr: "DEVK900902",
      timestamp: "22.12 16:40",
      added: undefined,
      deleted: undefined,
    });
    expect(vrsd?.versions[1]?.status).toBe("in_request");
    expect(vrsd?.versions[1]?.id).not.toBe(vrsd?.versions[2]?.id);

    // [P1] sap_where_used entry.methodName and rawSnippet.matchLine
    const whereUsedReal = parseSapWhereUsedPayload(
      {
        _meta: { ui: { env: "TEST" } },
        structuredContent: {
          objectName: "ZCL_TARGET",
          hits: [
            {
              objectType: "CLAS",
              objectName: "ZCL_CALLER",
              methodName: "EXECUTE_STEP",
              snippets: [
                {
                  lineNumber: 55,
                  snippetStartLine: 53,
                  snippet: "line 53\nline 54\nline 55\n",
                  matchLine: "  zcl_target=>run( iv_id = lv_id ).  ",
                },
              ],
            },
          ],
        },
      },
      { name: "sap_where_used", targetEnv: "DEV", arguments: { name: "ZCL_TARGET" } },
    );
    expect(whereUsedReal?.env).toBe("TEST");
    expect(whereUsedReal?.items[0]).toMatchObject({
      member: "EXECUTE_STEP",
      line: 55,
      snippet: "zcl_target=>run( iv_id = lv_id ).",
    });

    // [P1] modifiable: false -> released, occupancy.transports when occupancy.entries is empty, single trkorr
    const locksReal = parseSapLocksQueuePayload(
      {
        structuredContent: {
          locks: { type: "CLAS", name: "ZCL_DEMO", locked: false },
          occupancy: {
            entries: [],
            transports: [
              {
                trkorr: "DEVK900777",
                modifiable: true,
                owner: "USER_A",
              },
              {
                trkorr: "DEVK900666",
                modifiable: false,
                owner: "USER_B",
              },
            ],
          },
        },
      },
      {
        name: "sap_object_status",
        targetEnv: "TEST",
        arguments: { type: "CLASS", name: "ZCL_DEMO" },
      },
    );
    expect(locksReal?.objectName).toBe("ZCL_DEMO");
    expect(locksReal?.env).toBe("TEST");
    expect(locksReal?.transports.map((t) => [t.trkorr, t.status, t.statusLabel])).toEqual([
      ["DEVK900777", "open", "Открыт"],
      ["DEVK900666", "released", "Деблокирован"],
    ]);

    const singleInspect = parseSapLocksQueuePayload({
      structuredContent: {
        trkorr: "DEVK900888",
        modifiable: false,
        owner: "USER_C",
      },
    });
    expect(singleInspect?.transports[0]).toMatchObject({
      trkorr: "DEVK900888",
      status: "released",
      statusLabel: "Деблокирован",
    });

    // [P1] mixed badis[] + spots[] + enhancementSpots[] + hooks[] with dedup + enhancementName
    const mixedEnh = parseSapEnhancementsPayload(
      {
        structuredContent: {
          objectName: "ZCL_HOOKED",
          badis: [
            {
              name: "ZBADI_MAIN",
              implementations: [{ name: "ZIMPL_M", active: true }],
            },
          ],
          spots: [
            {
              name: "ZES_EXTRA",
              badis: [
                {
                  name: "ZBADI_MAIN",
                  implementations: [
                    { name: "ZIMPL_M", active: true },
                    { name: "ZIMPL_M2", active: false },
                  ],
                },
                {
                  name: "ZBADI_EXTRA",
                  implementations: [{ name: "ZIMPL_E", active: true }],
                },
              ],
              hooks: [{ name: "ZHOOK_SHARED", active: true }],
            },
          ],
          enhancementSpots: [
            {
              name: "ZES_SECOND",
              implementations: [{ name: "ZIMPL_S2", active: true }],
            },
          ],
          hooks: [
            { name: "ZHOOK_SHARED", active: true },
            { name: "ZHOOK_ONLY_TOP", active: true },
          ],
        },
      },
      {
        name: "sap_get_object_enhancements",
        targetEnv: "TEST",
        arguments: { objectName: "ZCL_HOOKED" },
      },
    );
    expect(mixedEnh?.env).toBe("TEST");
    const mainBadi = mixedEnh?.badis.find((b) => b.name === "ZBADI_MAIN");
    expect(mainBadi?.implementations.map((i) => i.name)).toEqual(["ZIMPL_M", "ZIMPL_M2"]);
    expect(mixedEnh?.badis.map((b) => b.name)).toEqual([
      "ZBADI_MAIN",
      "ZBADI_EXTRA",
      "ZES_EXTRA",
      "ZES_SECOND",
      "ZCL_HOOKED",
    ]);
    const allImplNames = mixedEnh?.badis.flatMap((b) => b.implementations.map((i) => i.name)) ?? [];
    expect(allImplNames.filter((n) => n === "ZHOOK_SHARED")).toHaveLength(1);
    expect(allImplNames).toContain("ZHOOK_ONLY_TOP");
    expect(allImplNames).toContain("ZIMPL_S2");

    const byEnhancementName = parseSapEnhancementsPayload(
      {
        structuredContent: {
          enhancementName: "ZENH_DEMO",
          active: false,
        },
      },
      { enhancementName: "ZENH_DEMO", targetEnv: "PRD" },
    );
    expect(byEnhancementName?.spotName).toBe("ZENH_DEMO");
    expect(byEnhancementName?.env).toBe("PRD");
    expect(byEnhancementName?.badis[0]?.implementations[0]).toMatchObject({
      name: "ZENH_DEMO",
      active: false,
    });

    // Duplicate-only top-level data.hooks must not create a phantom empty node.
    const dedupOnlyHooks = parseSapEnhancementsPayload({
      structuredContent: {
        objectName: "ZCL_NO_PHANTOM",
        spots: [
          {
            name: "ZES_ONLY",
            hooks: [{ name: "ZHOOK_DUP", active: true }],
          },
        ],
        hooks: [{ name: "ZHOOK_DUP", active: true }],
      },
    });
    expect(dedupOnlyHooks?.badis.map((b) => b.name)).toEqual(["ZES_ONLY"]);
    expect(dedupOnlyHooks?.badis[0]?.implementations.map((i) => i.name)).toEqual(["ZHOOK_DUP"]);
  });

  it("parses hydrated full sap_inspect_transport payload with accurate STMS route (DEV → TEST → PRD), err status, and importHistory fallback", () => {
    const hydratedInspect = parseSapLocksQueuePayload(
      {
        _meta: { ui: { resourceUri: "ui://sap-ade/locks-queue", env: "DEV" } },
        structuredContent: {
          viewer: "DEVUSER",
          env: "DEV",
          writable: true,
          trkorr: "S4DK900123",
          description: "PROJ-123: Foreign feature",
          owner: "OTHERDEV",
          status: "Released",
          statusCode: "R",
          type: "workbench",
          requestType: "K",
          requestTypeLabel: "Workbench",
          targetSystem: "S4T",
          objectCount: 1000,
          objectsTruncated: false,
          tasks: [
            {
              trkorr: "S4DK900124",
              owner: "OTHERDEV",
              status: "Released",
              statusCode: "R",
              objectCount: 1000,
            },
          ],
          objects: [
            {
              pgmid: "R3TR",
              objectType: "CLAS",
              objectName: "ZCL_DEMO",
              lockFlag: false,
              taskTrkorr: "S4DK900124",
            },
          ],
          route: [
            {
              env: "DEV",
              state: "ok",
              rc: 0,
              importedAt: "2026-12-10T09:00:00Z",
              system: "S4D",
            },
            {
              env: "TEST",
              state: "warning",
              rc: 4,
              importedAt: "2026-12-10T10:00:00Z",
              system: "S4T",
            },
            {
              env: "PRD",
              state: "pending",
              rc: null,
              importedAt: null,
              system: "S4P",
            },
          ],
          importHistory: null,
        },
      },
      { trkorr: "S4DK900123" },
    );

    expect(hydratedInspect).not.toBeNull();
    expect(hydratedInspect?.env).toBe("DEV");
    expect(hydratedInspect?.objectName).toBe("S4DK900123");
    expect(hydratedInspect?.locked).toBe(false);
    expect(hydratedInspect?.transports).toHaveLength(1);
    expect(hydratedInspect?.transports[0]).toMatchObject({
      trkorr: "S4DK900123",
      typeLabel: "Workbench",
      status: "released",
      statusLabel: "Деблокирован",
      owner: "OTHERDEV",
      objectCount: 1000,
    });
    expect(hydratedInspect?.transports[0]?.stages.map((s) => [s.env, s.status])).toEqual([
      ["DEV", "ok"],
      ["TEST", "warning"],
      ["PRD", "pending"],
    ]);
    expect(hydratedInspect?.transports[0]?.stages[0]?.tooltip).toContain("RC 0");
    expect(hydratedInspect?.transports[0]?.stages[1]?.tooltip).toContain("RC 4");

    const importHistoryFallback = parseSapLocksQueuePayload({
      structuredContent: {
        trkorr: "S4DK900456",
        statusCode: "R",
        owner: "DEVUSER",
        importHistory: {
          systems: [
            { env: "DEV", state: "ok", rc: 0 },
            { env: "TEST", state: "err", rc: 8 },
          ],
        },
      },
    });
    expect(importHistoryFallback?.transports[0]?.stages.map((s) => [s.env, s.status])).toEqual([
      ["DEV", "ok"],
      ["TEST", "error"],
      ["PRD", "pending"],
    ]);
  });
});
