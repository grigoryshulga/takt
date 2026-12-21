import { htmlRenderTheme } from "@t3tools/shared/htmlRender";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
} from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSapMcpAppStyleVariables,
  canAutoSaveSapDownload,
  formatSapTableCsv,
  getSapMcpAppMetadata,
  isSafeSapExportMimeType,
  isSapAbapUnitMcpApp,
  isSapAdeMcpApp,
  isSapAppOnlyReadOnlyTool,
  isSapSt22DumpMcpApp,
  parseSapAbapUnitPayload,
  parseSapDownloadFileRequest,
  parseSapOpenLinkRequest,
  parseSapSt22DumpPayload,
  parseSapTablePayload,
  parseSapTransportStatusBatchPayload,
  sanitizeSapDownloadFileName,
  SAP_APP_ONLY_READ_ONLY_TOOLS,
  SAP_MCP_APP_EXPORT_GRACE_MS,
  SAP_MCP_APP_MAX_DOWNLOAD_BYTES,
  SAP_MCP_APP_XLSX_MIME_TYPE,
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

  it("classifies the 4 read-only app-only data/benchmark tools", () => {
    expect([...SAP_APP_ONLY_READ_ONLY_TOOLS]).toEqual([
      "sap_ui_dataset_page",
      "sap_ui_dataset_aggregate",
      "sap_ui_dataset_export",
      "sap_ui_benchmark_rerun",
    ]);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_dataset_page")).toBe(true);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_dataset_export")).toBe(true);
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
});
