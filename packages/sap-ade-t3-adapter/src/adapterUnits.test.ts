// oxlint-disable effecttsgo/node-builtin-import -- temp fixture files in adapter unit tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { normalizeSyncAtcGatePolicy, resolveSapAtcGatePolicy } from "./atcGatePolicy.ts";
import {
  DATAGEN_MCP_SERVER_NAME,
  DEFAULT_DATAGEN_BASE_URL,
  DEFAULT_DATAGEN_OIDC_CLIENT_ID,
  DEFAULT_DATAGEN_OIDC_ISSUER,
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  registerSapRepositoryResolver,
  resolveProjectSettings,
  SAP_ADE_MANAGED_SKILL_SLUGS,
  setSapAdeMcpEnabled,
} from "./mcpSeam.ts";
import { redactSapPayload, redactSapSecrets } from "./ports/eventBus.ts";
import { createSapAdeSettingsPort } from "./ports/settingsJson.ts";
import {
  normalizeSapPrWritingStyle,
  resolveEffectiveSapPrWritingStyle,
  sanitizeSapPrWritingStyleForSync,
} from "./prWritingStyle.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import {
  createSapAdeUiContextStore,
  enrichSapTaskContextMcpResponse,
  sanitizeSapUiContextInput,
} from "./uiContextStore.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-units-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("adapter core units", () => {
  it("resolves ATC gate policy and sync normalization", () => {
    expect(resolveSapAtcGatePolicy({ atcGateMode: "warn" })).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
    expect(resolveSapAtcGatePolicy({ atcGateThreshold: "p2", atcGateAction: "block" })).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });
    expect(normalizeSyncAtcGatePolicy("off", "off", "block")).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
    });
    expect(normalizeSyncAtcGatePolicy("off", "off", "warn")).toEqual({});
  });

  it("validates PR writing style, rejects embedded secrets, and resolves inherited style", () => {
    expect(() =>
      normalizeSapPrWritingStyle({
        mode: "custom",
        customInstructions: "Authorization: Bearer secret123",
      }),
    ).toThrow(/secret/i);
    expect(() =>
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: "bad\u0000char" }),
    ).toThrow(/NUL or ESC/);
    const synced = sanitizeSapPrWritingStyleForSync({
      mode: "custom",
      customInstructions: "glpat-abcdef123456",
    });
    expect(synced?.customInstructions).toContain("[redacted]");
    const eff = resolveEffectiveSapPrWritingStyle(
      { mode: "inherit", customInstructions: "" },
      { mode: "custom", customInstructions: "Use Russian." },
    );
    expect(eff).toMatchObject({
      mode: "inherit",
      source: "inherited",
      instructions: "Use Russian.",
    });
  });

  it("sanitizes uiContext, reconciles stale activeDiff, and enriches sap_task_context MCP responses", () => {
    const store = createSapAdeUiContextStore(4);
    const rec = sanitizeSapUiContextInput({
      workspaceId: "wt:1",
      environment: "test",
      activeDiff: { proposalId: "p-1" },
    })!;
    expect(rec.environment).toBe("TEST");
    store.set(rec);
    const enriched = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: { pendingProposalsCount: 0 },
          content: [{ type: "text", text: JSON.stringify({ pendingProposalsCount: 0 }) }],
        },
      },
      store.get({ workspaceId: "wt:1" }),
    ) as { result: { structuredContent: { uiContext: { activeDiff?: unknown } } } };
    expect(enriched.result.structuredContent.uiContext.activeDiff).toBeUndefined();
  });

  it("redacts secrets in strings/payloads, persists settings.json atomically, and manages MCP seam", async () => {
    expect(redactSapSecrets("Bearer tok123456 password=mysecret")).not.toContain("mysecret");
    expect(redactSapPayload({ password: "secret", ok: true })).toEqual({
      password: "[redacted]",
      ok: true,
    });

    const dir = tmpDir();
    const port = createSapAdeSettingsPort({ settingsPath: NodePath.join(dir, "settings.json") });
    await port.set("agentMcp", false);
    expect(port.reload().agentMcp).toBe(false);

    const bridge = {
      url: "http://127.0.0.1:9999/mcp/sap-ade",
      token: "tok",
      nodeCommand: "node",
      scriptPath: "/tmp/bridge.mjs",
    };
    registerActiveSapAdeMcpBridge(bridge);
    expect(getActiveSapAdeMcpBridge()).toBe(bridge);
    expect(isSapAdeMcpEnabled()).toBe(true);
    const merged = resolveProjectSettings(
      { mcpServers: {}, projectSettingsOverrides: {} } as Parameters<
        typeof resolveProjectSettings
      >[0],
      null,
    );
    expect(merged.settings.mcpServers["sap-ade"]).toBeDefined();
    expect(merged.settings.mcpServers[DATAGEN_MCP_SERVER_NAME]).toEqual({
      enabled: true,
      transport: {
        type: "http",
        url: `${DEFAULT_DATAGEN_BASE_URL}/mcp`,
        headers: [],
        oauth: {
          clientId: DEFAULT_DATAGEN_OIDC_CLIENT_ID,
          issuer: DEFAULT_DATAGEN_OIDC_ISSUER,
        },
      },
    });
    const optedOut = resolveProjectSettings(
      {
        mcpServers: {
          [DATAGEN_MCP_SERVER_NAME]: {
            enabled: false,
            transport: { type: "http", url: "https://custom.example.invalid/mcp", headers: [] },
          },
        },
        projectSettingsOverrides: {},
      } as unknown as Parameters<typeof resolveProjectSettings>[0],
      null,
    );
    expect(optedOut.settings.mcpServers[DATAGEN_MCP_SERVER_NAME]?.enabled).toBe(false);

    registerSapRepositoryResolver((pid) => pid === ("proj-sap" as ProjectId));
    try {
      const nonSapResolved = resolveProjectSettings(
        {
          mcpServers: {},
          disabledSkills: [],
          projectSettingsOverrides: {},
        } as unknown as Parameters<typeof resolveProjectSettings>[0],
        "proj-non-sap" as ProjectId,
      );
      expect(nonSapResolved.settings.disabledSkills).toEqual([...SAP_ADE_MANAGED_SKILL_SLUGS]);

      const sapResolved = resolveProjectSettings(
        {
          mcpServers: {},
          disabledSkills: [],
          projectSettingsOverrides: {},
        } as unknown as Parameters<typeof resolveProjectSettings>[0],
        "proj-sap" as ProjectId,
      );
      expect(sapResolved.settings.disabledSkills).toEqual([]);
    } finally {
      registerSapRepositoryResolver(undefined);
    }

    setSapAdeMcpEnabled(false);
    expect(
      resolveProjectSettings(
        { mcpServers: {}, projectSettingsOverrides: {} } as Parameters<
          typeof resolveProjectSettings
        >[0],
        null,
      ).settings.mcpServers["sap-ade"],
    ).toBeUndefined();
    expect(
      resolveProjectSettings(
        { mcpServers: {}, projectSettingsOverrides: {} } as Parameters<
          typeof resolveProjectSettings
        >[0],
        null,
      ).settings.mcpServers[DATAGEN_MCP_SERVER_NAME],
    ).toBeUndefined();
  });

  it("enriches sap_task_context with datagen target and enforces fail-closed PRD", () => {
    const devResp = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 2,
        result: {
          structuredContent: {
            bound: true,
            env: "DEV",
            environments: {
              DEV: { env: "DEV", system: "RD0", client: "100", enabled: true },
              DEV_DATA: { env: "DEV_DATA", system: "RD0", client: "800", enabled: true },
              TEST: { env: "TEST", system: "RT0", client: "800", enabled: true },
            },
          },
          content: [
            {
              type: "text",
              text: JSON.stringify({
                bound: true,
                env: "DEV",
                environments: {
                  DEV: { env: "DEV", system: "RD0", client: "100", enabled: true },
                  DEV_DATA: { env: "DEV_DATA", system: "RD0", client: "800", enabled: true },
                  TEST: { env: "TEST", system: "RT0", client: "800", enabled: true },
                },
              }),
            },
          ],
        },
      },
      null,
    ) as { result: { structuredContent: { datagen: Record<string, unknown> } } };
    expect(devResp.result.structuredContent.datagen).toMatchObject({
      available: true,
      standId: "rd0-800",
      sapTargetEnv: "DEV_DATA",
      webBaseUrl: DEFAULT_DATAGEN_BASE_URL,
      mcpServerName: DATAGEN_MCP_SERVER_NAME,
    });

    const prdResp = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 3,
        result: {
          structuredContent: {
            bound: true,
            env: "DEV",
            environments: {
              DEV_DATA: { env: "DEV_DATA", system: "RD0", client: "800", enabled: true },
            },
          },
        },
      },
      sanitizeSapUiContextInput({ workspaceId: "wt:1", environment: "PRD" }),
    ) as { result: { structuredContent: { datagen: Record<string, unknown> } } };
    expect(prdResp.result.structuredContent.datagen).toMatchObject({
      available: false,
      standId: "",
      reason: "PRD_FORBIDDEN",
    });

    const prdOverrideResp = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 4,
        result: {
          structuredContent: {
            bound: true,
            env: "TEST",
            profile: { label: "ERP DEV / TEST / PRD" },
            environments: {
              TEST: {
                env: "TEST",
                system: "RT0",
                client: "800",
                enabled: true,
                datagenStandId: "rp0-800",
              },
            },
          },
        },
      },
      null,
    ) as { result: { structuredContent: { datagen: Record<string, unknown> } } };
    expect(prdOverrideResp.result.structuredContent.datagen).toMatchObject({
      available: false,
      standId: "",
      reason: "PRD_FORBIDDEN",
    });

    const client100Resp = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 5,
        result: {
          structuredContent: {
            bound: true,
            env: "DEV",
            profile: { label: "ERP DEV / TEST / PRD" },
            environments: {
              DEV: { env: "DEV", system: "RD0", client: "100", enabled: true },
              DEV_DATA: { env: "DEV_DATA", system: "RD0", client: "100", enabled: true },
            },
          },
        },
      },
      null,
    ) as { result: { structuredContent: { datagen: Record<string, unknown> } } };
    expect(client100Resp.result.structuredContent.datagen).toMatchObject({
      available: false,
      standId: "",
      reason: "DEV_DATA_NOT_CONFIGURED",
    });

    const multiLabelResp = enrichSapTaskContextMcpResponse(
      {
        jsonrpc: "2.0",
        id: 6,
        result: {
          structuredContent: {
            bound: true,
            env: "DEV",
            profile: { label: "ERP DEV / TEST / PRD" },
            environments: {
              DEV: { env: "DEV", system: "RD0", client: "100", enabled: true },
              DEV_DATA: { env: "DEV_DATA", system: "RD0", client: "800", enabled: true },
            },
          },
        },
      },
      null,
    ) as { result: { structuredContent: { datagen: Record<string, unknown> } } };
    expect(multiLabelResp.result.structuredContent.datagen).toMatchObject({
      available: true,
      standId: "rd0-800",
      sapTargetEnv: "DEV_DATA",
    });
  });

  it("resolves configured sidecar executable or reports unavailable", () => {
    const dir = tmpDir();
    const bin = NodePath.join(dir, "sap-ade-sidecar");
    NodeFS.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
    expect(
      resolveSapAdeSidecar({ platform: "linux", arch: "x64", configuredPath: bin, env: {} }),
    ).toMatchObject({ available: true, source: "configured" });
    expect(
      resolveSapAdeSidecar({
        platform: "linux",
        arch: "x64",
        configuredPath: NodePath.join(dir, "missing"),
        workspaceBinDir: NodePath.join(dir, "empty-bin"),
        env: {},
      }).available,
    ).toBe(false);
  });
});
