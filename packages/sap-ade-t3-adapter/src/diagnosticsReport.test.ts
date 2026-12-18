// oxlint-disable effecttsgo/node-builtin-import -- Tests write a temporary audit log on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  buildSapDiagnosticsReport,
  parseRecentAuditErrors,
  readDiagnosticsAuditTail,
  sanitizeDiagnosticText,
  summarizeSapProfiles,
  type SapDiagnosticsInput,
} from "./diagnosticsReport.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");
const LEGACY_TEST_TIER_RE = new RegExp(LEGACY_TEST_TIER, "i");

const tempDirs: string[] = [];
afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const LEAKS: ReadonlyArray<readonly [label: string, input: string, secret: RegExp]> = [
  ["bearer", "Authorization: Bearer abc.DEF-123_xyz", /abc\.DEF/],
  ["basic", "Basic dXNlcjpwYXNzd29yZA==", /dXNlcjpw/],
  ["auth token scheme", "Authorization: Token glpat-secret12345", /glpat-secret12345/],
  ["auth negotiate scheme", "Authorization: Negotiate YIIFsecretToken", /YIIFsecretToken/],
  [
    "auth digest scheme",
    'Authorization: Digest username="Mufasa", realm="test", response="deadbeef"',
    /Mufasa|deadbeef/,
  ],
  ["jwt", "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl", /eyJhbGci/],
  ["password", "password=Sup3rS3cret!", /Sup3rS3cret/],
  ["passwd", "passwd: hunter2", /hunter2/],
  ["secret", "secret=topsecret42", /topsecret42/],
  ["token", "token=tok_live_123", /tok_live_123/],
  ["sap-password", "sap-password=Geheim1", /Geheim1/],
  ["quoted sap_password with spaces", 'sap_password="my secret pass"', /my secret|secret pass/],
  ["quoted client_secret with spaces", 'client_secret="top secret 42"', /top secret|42/],
  ["single-quoted api_key", "api_key='AKIA 1234567'", /AKIA|1234567/],
  ["api_key", "api_key=AKIA1234567", /AKIA1234567/],
  ["cookie", "cookie=SAP_SESSIONID_DEV_100=abcdef", /abcdef/],
  [
    "multi-cookie header",
    "Cookie: foo=bar; SAP_SESSIONID_S4D_100=xyz987secret; Path=/",
    /foo=bar|SAP_SESSIONID_S4D_100|xyz987secret/,
  ],
  [
    "set-cookie header",
    "Set-Cookie: MYSAPSSO2=AjExMDABAAx; sap-usercontext=sap-client=800; HttpOnly",
    /AjExMDABAAx|800/,
  ],
  ["inline sap session id", "SAP_SESSIONID_S4D_100=xyz987secret", /xyz987secret/],
  ["authorization", "authorization=xyz987", /xyz987/],
  ["x-csrf-token", "x-csrf-token=Fetch42abc", /Fetch42abc/],
  [
    "pem private key",
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
    /MIIEpAIBAAKCAQEA/,
  ],
  [
    "pem certificate",
    "-----BEGIN CERTIFICATE-----\nMIIDXTCCAkWgAwIB\n-----END CERTIFICATE-----",
    /MIIDXTCCAkWgAwIB/,
  ],
  ["https url", "see https://sap-dev.example.org:44300/sap/bc/adt?x=1", /example\.org|44300/],
  [
    "ipv6 bracketed url",
    "https://[2001:db8::1]:44300/secret_endpoint",
    /2001:db8|44300|secret_endpoint/,
  ],
  ["ws url", "wss://relay.example.net/ws", /relay\.example/],
  ["synthetic com domain", "host s4d-app01.corp.example.com refused", /example\.com|s4d-app01/],
  ["synthetic io domain", "gl.example.io timeout", /example\.io/],
  ["corp domain", "sap01.corp unreachable", /sap01\.corp/],
  ["local domain", "box.local unreachable", /box\.local/],
  ["internal domain", "erp.internal unreachable", /erp\.internal/],
  ["lan domain", "nas.lan unreachable", /nas\.lan/],
  ["ipv4", "connect 10.12.0.5:3300 failed", /10\.12\.0\.5/],
  ["ipv6", "connect 2001:db8:85a3::8a2e:370:7334 failed", /2001:db8/],
  ["ipv6 loopback", "listen on fe80::1 failed", /fe80::1/],
  ["home path", "read /home/ivanov/.config/sap.json", /ivanov/],
  ["colon prefixed home path", "ENOENT:/home/ivanov/.t3/secrets", /ivanov/],
  ["file colon path", "file:/home/ivanov/.config/sap.json", /ivanov/],
  ["mac path", "read /Users/petrov/Library/x", /petrov/],
  ["mac path with space", "read /Users/John Doe/Library/takt failed", /John|Doe|Library\/takt/],
  ["windows path", "read C:\\Users\\sidorov\\AppData\\x.json", /sidorov/],
  [
    "windows path with space",
    "read C:\\Users\\Ivan Ivanov\\AppData\\Local\\Takt failed",
    /Ivan|Ivanov|AppData/,
  ],
  ["unicode tilde path", "open ~/иванов/sap.json", /иванов/],
  ["unicode home path", "open /home/иванов/sap.json", /иванов/],
  ["email", "contact ivan.ivanov@example.com", /ivan\.ivanov/],
  ["sap-client", "?sap-client=800&x", /800/],
  ["dev client", "profile DEV/100 failed", /100/],
  ["lowercase dev client", "profile dev/100 failed", /100/],
  ["test client", "profile TEST/800 failed", /800/],
  ["prd client", "profile PRD/100 failed", /100/],
  ["prod client", "profile PROD / 100 failed", /100|PROD/],
  ["mixed-case prod client", "profile Prod/100 failed", /100|Prod/],
  ["client word", "client 800 locked", /800/],
  ["quoted client", 'client "800" locked', /800/],
  ["mandt space", "mandt 800 locked", /800/],
  ["mandt equals", "mandt=800 locked", /800/],
  ["mandant ru", "мандант 800 заблокирован", /800/],
  ["mandant ru equals", "мандант=800 заблокирован", /800/],
  ["mandant ru guillemets", "мандант «800» заблокирован", /800/],
  ["system colon mixed case", "System: S4D offline", /S4D/],
  ["sid equals", "SID=S4D offline", /S4D/],
  ["system ru colon", "Система: S4D offline", /S4D/],
  ["legacy test tier", `${LEGACY_TEST_TIER} transport failed`, LEGACY_TEST_TIER_RE],
  [
    "legacy test tier with underscore and client",
    `ERR_${LEGACY_TEST_TIER}_800 failed`,
    new RegExp(`${LEGACY_TEST_TIER}|800`, "i"),
  ],
  ["legacy test tier with prefix", `SAP_${LEGACY_TEST_TIER} unavailable`, LEGACY_TEST_TIER_RE],
  [
    "legacy test tier with digits",
    `${LEGACY_TEST_TIER}100 locked`,
    new RegExp(`${LEGACY_TEST_TIER}|100`, "i"),
  ],
  [
    "sidecar executable",
    "spawn /opt/takt/resources/bin/sap-ade-sidecar-linux-x64 ENOENT",
    /\/opt\/takt/,
  ],
  ["transport", "DEVK900123 released", /DEVK900123/],
  ["login", "user=IVANOV1 locked", /IVANOV1/],
];

describe("sanitizeDiagnosticText", () => {
  it.each([...LEAKS])("redacts %s", (_label, input, secret) => {
    expect(sanitizeDiagnosticText(input)).not.toMatch(secret);
  });

  it("keeps safe diagnostic text and canonical environment labels", () => {
    expect(sanitizeDiagnosticText("ERR_TIMEOUT: Превышено время ожидания ответа SAP")).toBe(
      "ERR_TIMEOUT: Превышено время ожидания ответа SAP",
    );
    expect(sanitizeDiagnosticText("profile DEV/100 failed")).toBe("profile DEV failed");
    expect(sanitizeDiagnosticText("profile dev/100 failed")).toBe("profile DEV failed");
    expect(sanitizeDiagnosticText("profile Prod/100 failed")).toBe("profile PRD failed");
    expect(sanitizeDiagnosticText("Node v22.11.0 on 6.8.0-45-generic")).toBe(
      "Node v22.11.0 on 6.8.0-45-generic",
    );
    expect(sanitizeDiagnosticText("a · b • c")).toBe("a - b - c");
  });
});

describe("summarizeSapProfiles", () => {
  it("reports anonymous counters by DEV/TEST/PRD and normalizes legacy tiers", () => {
    const summary = summarizeSapProfiles({
      profiles: [
        {
          id: "p-1",
          label: "S4D Ivanov",
          system: "S4D",
          client: "100",
          baseUrl: "https://s4d.corp.example.com",
          user: "IVANOV",
          availableEnvs: ["DEV", LEGACY_TEST_TIER, "PROD"],
        },
        { id: "p-2", label: "Sandbox", environments: { DEV: { client: "800" } } },
        { id: "p-3", system: `ERP-${LEGACY_TEST_TIER}` },
        { id: "p-4", system: "XYZ" },
      ],
    });
    expect(summary).toEqual({
      available: true,
      total: 4,
      byEnvironment: { DEV: 2, TEST: 2, PRD: 1 },
    });
    expect(JSON.stringify(summary)).not.toMatch(
      new RegExp(`S4D|Ivanov|example\\.com|100|800|p-1|${LEGACY_TEST_TIER}|PROD`),
    );
  });

  it("marks profiles unavailable when the snapshot is missing", () => {
    expect(summarizeSapProfiles(undefined)).toEqual({
      available: false,
      total: 0,
      byEnvironment: { DEV: 0, TEST: 0, PRD: 0 },
    });
  });
});

describe("parseRecentAuditErrors", () => {
  it("returns newest-first allowlisted error entries and skips malformed lines", () => {
    const lines = [
      JSON.stringify({ timestamp: "2026-12-17T09:00:00.000Z", kind: "read", outcome: "ok" }),
      "{not json",
      JSON.stringify({
        timestamp: "2026-12-17T09:10:00.000Z",
        kind: "publish",
        outcome: "error",
        errorCode: `ERR_${LEGACY_TEST_TIER}_800`,
        errorMessage: "Timeout at https://s4d.corp.example.com DEV/100 user=IVANOV",
        system: "S4D",
        client: "100",
        profileId: "p-1",
      }),
      JSON.stringify({
        timestamp: "2026-12-17T09:20:00.000Z",
        kind: "cts",
        outcome: "failed_preflight",
        errorMessage: `${LEGACY_TEST_TIER} route blocked`,
      }),
    ];
    const entries = parseRecentAuditErrors(lines.join("\n"), 5);
    expect(entries).toEqual([
      {
        timestamp: "2026-12-17T09:20:00Z",
        kind: "cts",
        code: null,
        message: "TEST route blocked",
      },
      {
        timestamp: "2026-12-17T09:10:00Z",
        kind: "publish",
        code: "ERR_TEST",
        message: "Timeout at [url] DEV user=[redacted]",
      },
    ]);
  });

  it("clamps the slice to at most 10 entries", () => {
    const line = JSON.stringify({ kind: "read", outcome: "error", errorMessage: "x" });
    expect(parseRecentAuditErrors(Array(20).fill(line).join("\n"), 50)).toHaveLength(10);
    expect(parseRecentAuditErrors(null)).toEqual([]);
  });
});

describe("readDiagnosticsAuditTail", () => {
  it("returns null for a missing file and drops a truncated head line", () => {
    const directory = makeTestTempDir("sap-ade-diag-");
    tempDirs.push(directory);
    expect(readDiagnosticsAuditTail(NodePath.join(directory, "missing.jsonl"))).toBeNull();
    const file = NodePath.join(directory, "audit.jsonl");
    NodeFS.writeFileSync(file, `${"a".repeat(50)}\n{"kind":"read"}\n`);
    expect(readDiagnosticsAuditTail(file, 20)).toBe('{"kind":"read"}\n');
  });
});

const baseInput = (overrides: Partial<SapDiagnosticsInput> = {}): SapDiagnosticsInput => ({
  generatedAt: "2026-12-17T09:48:00.123Z",
  appVersion: "0.1.16",
  adapterVersion: "0.8.0",
  hostMode: "desktop",
  os: { platform: "linux", release: "6.8.0-45-generic", arch: "x64" },
  nodeVersion: "v22.11.0",
  sidecar: { available: true, version: "1.3.3" },
  secretProtection: {
    backend: "safeStorage",
    protected: true,
    detail: "Stored in /home/ivanov/.t3/secrets",
  } as SapDiagnosticsInput["secretProtection"],
  settingsSnapshot: { profiles: [{ id: "p-1", label: "S4D", availableEnvs: ["DEV"] }] },
  auditJsonl: null,
  ...overrides,
});

describe("buildSapDiagnosticsReport", () => {
  it("renders a compact anonymized markdown block", () => {
    const report = buildSapDiagnosticsReport(baseInput());
    expect(report.generatedAt).toBe("2026-12-17T09:48:00Z");
    expect(report.secrets).toEqual({ backend: "safeStorage", protected: true });
    expect(report.markdown).toBe(
      [
        "```text",
        "Takt: 0.1.16",
        "Адаптер: 0.8.0",
        "Хост: desktop",
        "OS: linux 6.8.0-45-generic x64",
        "Node: v22.11.0",
        "Sidecar: 1.3.3",
        "Секреты: safeStorage (защищены)",
        "Профили: 1, контуры DEV 1, TEST 0, PRD 0",
        "Последние ошибки: нет",
        "Сформировано: 2026-12-17T09:48:00Z",
        "```",
      ].join("\n"),
    );
    expect(JSON.stringify(report)).not.toMatch(/ivanov|\.t3|S4D|p-1/);
  });

  it("sanitizes structured os.release and appVersion fields", () => {
    const report = buildSapDiagnosticsReport(
      baseInput({
        appVersion: "1.3.5-corp.example.com",
        os: { platform: "linux", release: "6.8.0-corp.example.com", arch: "x64" },
      }),
    );
    expect(report.app.appVersion).not.toMatch(/example\.com/);
    expect(report.os.release).not.toMatch(/example\.com/);
    expect(report.markdown).not.toMatch(/example\.com/);
  });

  it("degrades without sidecar, settings, audit or secret store", () => {
    const report = buildSapDiagnosticsReport(
      baseInput({
        appVersion: "/home/ivanov/evil",
        sidecar: { available: false, version: "1.3.3" },
        secretProtection: null,
        settingsSnapshot: undefined,
        auditJsonl: "{broken",
      }),
    );
    expect(report.app.appVersion).toBeNull();
    expect(report.sidecar).toEqual({ available: false, version: null });
    expect(report.secrets).toEqual({ backend: "none", protected: false });
    expect(report.profiles.available).toBe(false);
    expect(report.recentErrors).toEqual([]);
    expect(report.markdown).toContain("Takt: н/д");
    expect(report.markdown).toContain("Sidecar: недоступен");
    expect(report.markdown).toContain("Профили: недоступно");
    expect(report.markdown).toContain("Последние ошибки: нет");
  });

  it("never leaks forbidden tokens through the final markdown", () => {
    for (let start = 0; start < LEAKS.length; start += 10) {
      const chunk = LEAKS.slice(start, start + 10);
      const audit = chunk
        .map(([, input], index) =>
          JSON.stringify({
            timestamp: `2026-12-17T09:${String(index).padStart(2, "0")}:00Z`,
            kind: "publish",
            outcome: "error",
            errorMessage: input,
          }),
        )
        .join("\n");
      const report = buildSapDiagnosticsReport(baseInput({ auditJsonl: audit, errorLimit: 10 }));
      expect(report.recentErrors).toHaveLength(chunk.length);
      for (const [, , secret] of chunk) {
        expect(report.markdown).not.toMatch(secret);
      }
      expect(report.markdown).not.toMatch(new RegExp(`[·•]|${LEGACY_TEST_TIER}`, "i"));
    }
  });
});
