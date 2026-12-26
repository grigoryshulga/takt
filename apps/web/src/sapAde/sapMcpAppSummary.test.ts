import { describe, expect, it } from "vite-plus/test";

import { getSapMcpAppMetadata } from "./sapMcpApps";
import {
  extractSapMcpAppSummary,
  formatIntRu,
  normalizeSapMcpAppEnv,
  pluralizeRu,
} from "./sapMcpAppSummary";

describe("sapMcpAppSummary", () => {
  it("normalizes canonical environments and Russian formatting helpers", () => {
    expect(normalizeSapMcpAppEnv("QAS")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("DEV_DATA")).toBe("DEV_DATA");
    expect(normalizeSapMcpAppEnv("PROD")).toBe("PRD");
    expect(pluralizeRu(1, "строка", "строки", "строк")).toBe("строка");
    expect(pluralizeRu(3, "строка", "строки", "строк")).toBe("строки");
    expect(pluralizeRu(12, "строка", "строки", "строк")).toBe("строк");
    expect(formatIntRu(12500)).toBe("12\u00A0500");
  });

  it("summarizes atc-report, benchmark, and code-exec (ROLLBACK vs DB COMMIT)", () => {
    const atc = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/atc-report", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: { env: "DEV", summary: { p1: 2, p2: 1, p3: 0, total: 3 }, findings: [] },
      },
    });
    expect(atc.tone).toBe("error");
    expect(atc.status.kind).toBe("error");

    const bench = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/benchmark", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: { variants: [{ name: "Fast", p50Ms: 8, speedup: 3.2 }] },
      },
    });
    expect(bench.status).toEqual({ kind: "faster", label: "3.2× быстрее" });

    const commitExec = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/code-exec", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: {
          mode: "call",
          purpose: "Write",
          functionName: "Z_WRITE",
          commit: true,
        },
      },
    });
    expect(commitExec.tone).toBe("warning");
    expect(commitExec.status).toEqual({ kind: "warning", label: "DB COMMIT" });
  });
});
