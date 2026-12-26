import { describe, expect, it } from "vite-plus/test";

import {
  formatSapTableCsv,
  getSapMcpAppMetadata,
  isSapAdeMcpApp,
  isSapAppOnlyReadOnlyTool,
  parseSapAppResult,
  parseSapCodeExecPayload,
} from "./sapMcpApps";

describe("sapMcpApps", () => {
  it("recognizes ui://sap-ade/* apps and drops retired publish-batch", () => {
    expect(isSapAdeMcpApp({ resourceUri: "ui://sap-ade/code-exec" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://other/widget" })).toBe(false);
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/atc-report", server: "sap-ade" }).kind,
    ).toBe("atc-report");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/benchmark?v=2", server: "sap-ade" }).kind,
    ).toBe("benchmark");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/code-exec", server: "sap-ade" }).kind,
    ).toBe("code-exec");
    expect(
      getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/publish-batch", server: "sap-ade" }).kind,
    ).toBe("generic");
    expect(isSapAppOnlyReadOnlyTool("sap_ui_benchmark_rerun")).toBe(true);
    expect(isSapAppOnlyReadOnlyTool("sap_ui_confirm_code_execute")).toBe(false);
  });

  it("parses discriminated SapAppResult for atc-report, benchmark, and code-exec", () => {
    const atc = parseSapAppResult("atc-report", {
      content: [],
      structuredContent: {
        env: "DEV",
        summary: { p1: 1, p2: 0, p3: 0, total: 1 },
        findings: [
          {
            id: "1",
            priority: "P1",
            objectType: "CLAS",
            objectName: "ZCL_X",
            line: 10,
            message: "Err",
          },
        ],
      },
    });
    expect(atc?.kind).toBe("atc-report");

    const bench = parseSapAppResult("benchmark", {
      content: [],
      structuredContent: {
        tableName: "MARA",
        variants: [{ name: "V1", p50Ms: 11.2, p95Ms: 15.0, speedup: 2.4, indexCoverage: "MARA~0" }],
      },
    });
    expect(bench?.kind).toBe("benchmark");
    if (bench?.kind === "benchmark") {
      expect(bench.payload.variants[0]?.indexCoverage).toBe("MARA~0");
    }

    const exec = parseSapCodeExecPayload(
      {
        content: [],
        structuredContent: {
          executionId: "ex-1",
          confirmationToken: "tok-1234567890123456",
          effectiveCodeDigest: "sha256:1234567890abcdef",
          mode: "call",
          purpose: "Test RFC call",
          functionName: "Z_TEST",
          commit: false,
        },
      },
      undefined,
    );
    expect(exec?.status).toBe("pending_confirmation");
    expect(exec?.commit).toBe(false);
    expect(exec?.functionName).toBe("Z_TEST");
  });

  it("formats RFC 4180 CSV with escaping", () => {
    const csv = formatSapTableCsv([{ name: "A" }, { name: "B" }], [{ A: 'hello, "world"', B: 42 }]);
    expect(csv).toBe('A,B\n"hello, ""world""",42');
  });
});
