import { describe, expect, it } from "vite-plus/test";
import {
  buildSapDiagnosticsReport,
  parseRecentAuditErrors,
  sanitizeDiagnosticText,
  summarizeSapProfiles,
} from "./diagnosticsReport.ts";

describe("diagnosticsReport", () => {
  it("redacts secrets, URLs, IPs, paths, emails, transports, clients, and SIDs", () => {
    const raw = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
      "password=MySecretPass123 cookie: MYSAPSSO2=abc",
      "https://sap.corp.example:8443/sap/bc/adt user@corp.example 10.20.30.40",
      "/Users/alice/work/repo C:\\Users\\bob\\file.abap",
      "S4DK900123 client=100 S4D/100 QAS/200",
    ].join(" ");
    const clean = sanitizeDiagnosticText(raw);
    for (const leaked of [
      "MySecretPass123",
      "eyJhbGciOiJIUzI1NiJ9",
      "sap.corp.example",
      "user@corp.example",
      "10.20.30.40",
      "alice",
      "bob",
      "S4DK900123",
      "100",
      "200",
      "QAS",
    ]) {
      expect(clean).not.toContain(leaked);
    }
  });

  it("summarizes anonymous profile counts, parses recent audit errors, and builds markdown", () => {
    const profiles = summarizeSapProfiles({
      profiles: [{ id: "p1", defaultEnv: "DEV", environments: { QAS: {}, PRD: {} } }],
    });
    expect(profiles).toEqual({
      available: true,
      total: 1,
      byEnvironment: { DEV: 1, TEST: 1, PRD: 1 },
    });

    const errors = parseRecentAuditErrors(
      [
        JSON.stringify({ timestamp: "2026-04-01T10:00:00Z", kind: "rpc", outcome: "ok" }),
        "not-json",
        JSON.stringify({
          timestamp: "2026-04-01T10:05:00Z",
          kind: "publish",
          outcome: "failed",
          errorCode: "ATC_FAIL",
          errorMessage: "Failed at https://sap.corp.example/adt",
        }),
      ].join("\n"),
      5,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).not.toContain("sap.corp.example");

    const report = buildSapDiagnosticsReport({
      generatedAt: "2026-04-01T10:06:00Z",
      appVersion: "2.0.0",
      adapterVersion: "0.8.0",
      hostMode: "desktop",
      os: { platform: "linux", release: "6.8.0", arch: "x64" },
      nodeVersion: "v26.14.0",
      sidecar: { available: true, version: "1.4.4" },
      secretProtection: { backend: "safeStorage", protected: true },
      settingsSnapshot: { profiles: [{ defaultEnv: "DEV" }] },
      auditJsonl: null,
    });
    expect(report.markdown).toContain("Takt: 2.0.0");
    expect(report.markdown).toContain("Профили: 1, контуры DEV 1, TEST 0, PRD 0");
  });
});
