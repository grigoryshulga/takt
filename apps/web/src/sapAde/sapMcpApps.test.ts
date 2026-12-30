import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_DATAGEN_WEB_BASE_URL } from "./sapLinks";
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

  it("recognizes ui://datagen/* apps and falls back by datagen_* tool names", () => {
    expect(isSapAdeMcpApp({ resourceUri: "ui://datagen/run-card" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://datagen/inspect-card" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://datagen/cleanup-card" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://datagen/catalog-card" })).toBe(true);
    expect(isSapAdeMcpApp({ resourceUri: "ui://datagen/scenarios-card" })).toBe(true);
    expect(
      isSapAdeMcpApp({
        resourceUri: "ui://legacy/fallback",
        tool: "mcp__datagen__datagen_scenario_run",
      }),
    ).toBe(true);
    expect(
      getSapMcpAppMetadata({
        resourceUri: "ui://datagen/unknown",
        server: "datagen",
        tool: "datagen.datagen_inspect",
      }).kind,
    ).toBe("datagen-inspect");
    expect(
      getSapMcpAppMetadata({
        resourceUri: "ui://datagen/unknown",
        server: "datagen",
        tool: "datagen_cleanup",
      }).kind,
    ).toBe("datagen-cleanup");
    expect(
      getSapMcpAppMetadata({
        resourceUri: "ui://datagen/unknown",
        server: "datagen",
        tool: "datagen_stands_list",
      }).kind,
    ).toBe("datagen-catalog");
    expect(
      getSapMcpAppMetadata({
        resourceUri: "ui://datagen/unknown",
        server: "datagen",
        tool: "datagen_discover",
      }).kind,
    ).toBe("datagen-scenarios");
  });

  it("parses all 5 Datagen MCP App payloads with ALPHA10 links and honest cleanup statuses", () => {
    const runId = "019412f0-9900-7000-8000-000000000777";
    const run = parseSapAppResult("datagen-run", {
      content: [],
      structuredContent: {
        id: runId,
        standId: "rt0-800",
        scenarioId: "paid-pickup-1024",
        status: "SUCCEEDED",
        steps: [{ id: "s1", op: "sd.create_order", state: "SUCCEEDED", document: "20030068" }],
        documents: [{ id: "d1", type: "SALE_ORDER", number: "20030068", origin: "SYNTHETIC" }],
      },
    });
    expect(run?.kind).toBe("datagen-run");
    if (run?.kind === "datagen-run") {
      expect(run.payload.documents[0]?.sapTableUri).toBe(
        "sap://table/VBAK?where=VBELN+%3D+%270020030068%27&targetEnv=TEST",
      );
      expect(run.payload.webUrl).toBe(
        `${DEFAULT_DATAGEN_WEB_BASE_URL}/runs/${runId}?stand=rt0-800`,
      );
    }

    const inspect = parseSapAppResult(
      "datagen-inspect",
      {
        content: [],
        structuredContent: {
          stateHash: "abc123def456",
          controlPlane: { mode: "EWM" },
          documents: [{ id: "d2", type: "OUTBOUND_DELIVERY", number: "80014520" }],
          markingSummary: { status: "READY", totalCodes: 12, scannedCodes: 12 },
          blockers: [{ code: "EWM_MANAGED_DELIVERY", message: "Управляется EWM" }],
          availableTransitions: ["ewm.trigger_distribution"],
        },
      },
      { standId: "ewm-lab-01", target: { type: "delivery", number: "80014520" } },
    );
    expect(inspect?.kind).toBe("datagen-inspect");
    if (inspect?.kind === "datagen-inspect") {
      expect(inspect.payload.markingSummary?.totalCodes).toBe(12);
      expect(inspect.payload.inspectorUrl).toContain(
        `${DEFAULT_DATAGEN_WEB_BASE_URL}/inspector?stand=ewm-lab-01`,
      );
      expect(inspect.payload.inspectorUrl).toContain("autorun=1");
    }

    const prdInspect = parseSapAppResult(
      "datagen-inspect",
      {
        content: [],
        structuredContent: { stateHash: "prdhash", blockers: [], availableTransitions: [] },
      },
      { standId: "rp0-800", target: { type: "delivery", number: "80014520" } },
    );
    expect(prdInspect?.kind).toBe("datagen-inspect");
    if (prdInspect?.kind === "datagen-inspect") {
      expect(prdInspect.payload.inspectorUrl).toBeUndefined();
    }

    const cleanup = parseSapAppResult(
      "datagen-cleanup",
      {
        content: [],
        structuredContent: {
          runId: "SAPGUID32",
          dryRun: false,
          status: "PARTIAL",
          summary: { total: 3, planned: 0, cleaned: 1, skipped: 1, failed: 1 },
          actions: [
            {
              sequence: 1,
              step: "ORDER_REJECT",
              documentType: "SALE_ORDER",
              documentNumber: "20030068",
              origin: "SYNTHETIC",
              status: "SUCCEEDED",
            },
            {
              sequence: 2,
              step: "ACPT_SKIP",
              documentType: "ACCEPTANCE_ACT",
              documentNumber: "INV-1",
              origin: "ADOPTED",
              status: "SUCCEEDED",
              reason: "ADOPTED_PROTECTED",
            },
            {
              sequence: 3,
              step: "DLV_DELETE",
              documentType: "OUTBOUND_DELIVERY",
              documentNumber: "80014520",
              origin: "SYNTHETIC",
              status: "FAILED",
              message: "Locked",
            },
          ],
        },
      },
      { runId, standId: "rd0-800" },
    );
    expect(cleanup?.kind).toBe("datagen-cleanup");
    if (cleanup?.kind === "datagen-cleanup") {
      expect(cleanup.payload.runId).toBe(runId);
      expect(cleanup.payload.actions.map((a) => a.status)).toEqual([
        "cleaned",
        "protected",
        "failed",
      ]);
    }

    const catalog = parseSapAppResult(
      "datagen-catalog",
      {
        content: [],
        structuredContent: {
          environment: {
            systemId: "RD0",
            client: "800",
            isolated: true,
            flags: { WRITE_ENABLED: true, CLEANUP_ENABLED: false },
          },
          operations: [{ id: "sd.create_order", description: "Создать заказ", reversible: true }],
        },
      },
      { standId: "rd0-800" },
    );
    expect(catalog?.kind).toBe("datagen-catalog");
    if (catalog?.kind === "datagen-catalog" && catalog.payload.mode === "catalog") {
      expect(catalog.payload.flags).toHaveLength(2);
      expect(catalog.payload.operations[0]?.id).toBe("sd.create_order");
    }

    const scenarios = parseSapAppResult("datagen-scenarios", {
      content: [],
      structuredContent: {
        scenarios: [{ scenarioId: "paid-pickup", version: 3, title: "Оплаченный самовывоз" }],
      },
    });
    expect(scenarios?.kind).toBe("datagen-scenarios");
    if (scenarios?.kind === "datagen-scenarios" && scenarios.payload.mode === "scenarios") {
      expect(scenarios.payload.scenarios[0]?.scenarioId).toBe("paid-pickup");
    }
  });
});
