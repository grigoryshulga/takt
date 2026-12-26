// oxlint-disable effecttsgo/node-builtin-import -- temp fixture files in adapter unit tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { normalizeSyncAtcGatePolicy, resolveSapAtcGatePolicy } from "./atcGatePolicy.ts";
import {
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  resolveProjectSettings,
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
    setSapAdeMcpEnabled(false);
    expect(
      resolveProjectSettings(
        { mcpServers: {}, projectSettingsOverrides: {} } as Parameters<
          typeof resolveProjectSettings
        >[0],
        null,
      ).settings.mcpServers["sap-ade"],
    ).toBeUndefined();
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
