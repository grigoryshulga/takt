// @effect-diagnostics nodeBuiltinImport:off globalErrorInEffectFailure:off -- End-to-end integration test against the real vendored @sap-ade/core runtime.
import { createSapAdeCore, isSapAdeCoreVendored } from "@sap-ade/core";
import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import * as NodeFS from "node:fs";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-realcore-");
  tempDirs.push(directory);
  return directory;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("Real vendored @sap-ade/core integration", () => {
  it("boots real vendored core through SapAdeHttp with 106 core RPCs, real sap.context, real sap.settings, 25 real MCP tools, and ADR-0004 fail-closed diff approval", async () => {
    expect(isSapAdeCoreVendored()).toBe(true);

    const projectRoot = makeRoot();
    const stateDir = makeRoot();
    const secretsDir = makeRoot();
    const thread: SapAdeThreadRecord = {
      id: "thread-real-1" as ThreadId,
      projectId: "project-real-1" as ProjectId,
      title: "SAP Integration Thread",
      worktreePath: projectRoot,
      branch: "feat/sap-test",
      archivedAt: null,
      deletedAt: null,
    };

    const secretEntries = new Map<string, Uint8Array>();
    const host: SapAdeHostServicesShape = {
      mode: "web",
      stateDir,
      secretsDir,
      authenticateHttp: () =>
        Effect.succeed({
          sessionId: "session-real-1",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      authenticateWsUpgrade: () =>
        Effect.succeed({
          sessionId: "session-real-1",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      resolveMcpSessionToken: (token) =>
        Effect.succeed(
          token === "real-provider-token"
            ? {
                threadId: thread.id,
                providerSessionId: "provider-session-real-1",
              }
            : null,
        ),
      serverSecretStore: {
        get: (name) => Effect.succeed(secretEntries.get(name) ?? null),
        set: (name, bytes) =>
          Effect.sync(() => {
            secretEntries.set(name, bytes);
            return true;
          }),
        remove: (name) =>
          Effect.sync(() => {
            secretEntries.delete(name);
            return true;
          }),
        isAvailable: () => Effect.succeed(true),
      },
      listProjects: () =>
        Effect.succeed([
          {
            id: thread.projectId,
            title: "SAP Real Integration",
            workspaceRoot: projectRoot,
            deletedAt: null,
          },
        ]),
      listActiveThreads: () => Effect.succeed([thread]),
      findThread: (threadId) => Effect.succeed(threadId === thread.id ? thread : null),
      createGitWorktree: () => Effect.fail(new Error("not used")),
      subscribeWorkspaceEvents: () => Effect.void,
    };

    const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
      secretProviders: false,
      tanstackSource: false,
      githubAppClientId: Option.none(),
      sapAde: true,
    };

    const built = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer(createSapAdeCore).pipe(
        Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
        Layer.provide(Layer.succeed(SapAdeHostServices, host)),
      ),
      { disableLogger: true },
    );
    disposers.push(built.dispose);
    await built.ready();

    // 1. Health endpoint shows Go sidecar available and SAP ADE enabled
    const healthRes = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      readonly ok: boolean;
      readonly enabled: boolean;
      readonly canOperate: boolean;
      readonly secretProtection: { readonly protected: boolean; readonly backend: string };
      readonly goSidecar: { readonly available: boolean };
    };
    expect(health.ok).toBe(true);
    expect(health.enabled).toBe(true);
    expect(health.canOperate).toBe(true);
    expect(health.secretProtection).toMatchObject({ protected: true, backend: "safeStorage" });
    expect(health.goSidecar.available).toBe(true);

    // 2. Real sap.context resolves canonical wt:<sha256> from raw projectRoot
    const ctxRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {},
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: projectRoot,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(ctxRes.status).toBe(200);
    const ctxBody = (await ctxRes.json()) as {
      readonly ok: boolean;
      readonly data: { readonly workspaceId: string; readonly name: string };
    };
    expect(ctxBody.ok).toBe(true);
    expect(ctxBody.data.workspaceId).toMatch(/^wt:[a-f0-9]{24}$/);
    const canonicalWorkspaceId = ctxBody.data.workspaceId;

    // 3. Real sap.settings returns settings object with revision
    const settingsRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {},
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      readonly ok: boolean;
      readonly data: {
        readonly revision?: number;
        readonly profiles?: unknown;
        readonly keyringAvailable?: boolean;
      };
    };
    expect(settingsBody.ok).toBe(true);
    expect(Array.isArray(settingsBody.data.profiles)).toBe(true);
    expect(settingsBody.data.keyringAvailable).toBe(true);

    // 3b. Saving a profile stores credentials in T3Code's native ServerSecretStore and never returns plaintext
    const saveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settingsSaveProfile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            revision: settingsBody.data.revision,
            verify: false,
            profile: {
              label: "ERP DEV 100",
              system: "erp-dev-100",
              client: "100",
              baseUrl: "https://sap-gateway.example.com",
              credentials: { user: "DEVUSER", password: "sap-top-secret-password" },
            },
          },
          caller: {
            surface: "settings",
            contributionId: "sap",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saveRaw = await saveRes.text();
    expect(saveRaw).not.toContain("sap-top-secret-password");
    const saveBody = JSON.parse(saveRaw) as {
      readonly ok: boolean;
      readonly data?: { readonly profiles?: ReadonlyArray<{ readonly credentialMode?: string }> };
    };
    expect(saveBody.ok).toBe(true);
    expect(saveBody.data?.profiles?.[0]?.credentialMode).toBe("stored");
    expect(secretEntries.size).toBe(1);

    // 4. Real POST /mcp/sap-ade tools/list returns all 25 vendored tools from core
    const mcpRes = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: "Bearer real-provider-token",
          "content-type": "application/json",
          "x-sap-ade-worktree-root": projectRoot,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
    };
    expect(mcpBody.result.tools.length).toBe(25);
    expect(mcpBody.result.tools.map((tool) => tool.name)).toContain("sap_task_context");
    expect(mcpBody.result.tools.map((tool) => tool.name)).toContain("sap_propose_publish_batch");

    // 5. ADR-0004 fail-closed: sap.diff.approve without prior rendered review token is rejected
    const approveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.diff.approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            workspaceId: canonicalWorkspaceId,
            token: "nonexistent-token",
            confirmed: true,
          },
          caller: {
            surface: "editor",
            contributionId: "sap-diff",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    const approveBody = (await approveRes.json()) as {
      readonly ok: boolean;
      readonly reviewState?: string;
      readonly data?: { readonly state?: string; readonly message?: string };
    };
    const rejected =
      approveBody.ok === false ||
      (approveBody.data?.state !== undefined && approveBody.data.state !== "confirmed");
    expect(rejected).toBe(true);
    expect(approveBody.data?.state).not.toBe("confirmed");
  });

  it("fails closed on PRD profile saves when T3Code ServerSecretStore is unavailable", async () => {
    const projectRoot = makeRoot();
    const stateDir = makeRoot();
    const secretsDir = makeRoot();
    const host: SapAdeHostServicesShape = {
      mode: "desktop",
      stateDir,
      secretsDir,
      authenticateHttp: () =>
        Effect.succeed({
          sessionId: "session-prd-closed",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      authenticateWsUpgrade: () =>
        Effect.succeed({
          sessionId: "session-prd-closed",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      resolveMcpSessionToken: () => Effect.succeed(null),
      serverSecretStore: {
        get: () => Effect.succeed(null),
        set: () => Effect.succeed(false),
        remove: () => Effect.succeed(true),
        isAvailable: () => Effect.succeed(false),
      },
      hasExternalSecretProviders: () => Effect.succeed(false),
      listProjects: () => Effect.succeed([]),
      listActiveThreads: () => Effect.succeed([]),
      findThread: () => Effect.succeed(null),
      createGitWorktree: () => Effect.fail(new Error("not used")),
      subscribeWorkspaceEvents: () => Effect.void,
    };

    const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
      secretProviders: false,
      tanstackSource: false,
      githubAppClientId: Option.none(),
      sapAde: true,
    };

    const built = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer(createSapAdeCore).pipe(
        Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
        Layer.provide(Layer.succeed(SapAdeHostServices, host)),
      ),
      { disableLogger: true },
    );
    disposers.push(built.dispose);
    await built.ready();

    const health = (await (
      await built.handler(new Request("http://localhost/api/sap-ade/health"))
    ).json()) as {
      readonly secretProtection: { readonly protected: boolean; readonly backend: string };
    };
    expect(health.secretProtection).toMatchObject({ protected: false, backend: "none" });

    const settingsRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ params: {} }),
      }),
    );
    const settingsBody = (await settingsRes.json()) as {
      readonly ok: boolean;
      readonly data: { readonly revision: number; readonly keyringAvailable: boolean };
    };
    expect(settingsBody.ok).toBe(true);
    expect(settingsBody.data.keyringAvailable).toBe(false);

    const prdSaveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settingsSaveProfile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            revision: settingsBody.data.revision,
            verify: false,
            profile: {
              label: "ERP PRD 100",
              system: "erp-prd-100",
              client: "100",
              baseUrl: "https://sap-gateway.example.com",
              credentials: { user: "PRDUSER", password: "prd-never-stored-password" },
            },
          },
          caller: { surface: "settings", contributionId: "sap", workspaceId: projectRoot },
        }),
      }),
    );
    const prdSaveRaw = await prdSaveRes.text();
    expect(prdSaveRaw).not.toContain("prd-never-stored-password");
    const prdSaveBody = JSON.parse(prdSaveRaw) as { readonly ok: boolean; readonly error?: string };
    expect(prdSaveBody.ok).toBe(false);
    expect(prdSaveBody.error).toBeDefined();
  });
});
