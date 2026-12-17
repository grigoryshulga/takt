// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure -- Adapter tests inspect local audit.jsonl and monotonic PRD policy enforcement against the real Go sidecar.
import type { AuditEvent } from "@sap-ade/core/ports";
import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { createSapAdeSqliteStorage } from "./ports/storageSqlite.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-audit-policy-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const isSidecarAvailable = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  return resolveSapAdeSidecar({ platform, arch, env }).available;
});

const skipWhenSidecarUnavailable = (available: boolean): boolean => {
  if (available) return false;
  if (NodeProcess.env.CI === "true" || NodeProcess.env.SAP_ADE_REQUIRE_SIDECAR === "1") {
    throw new Error(
      "SAP ADE sidecar binary is required when CI=true or SAP_ADE_REQUIRE_SIDECAR=1. Run: node scripts/sap-ade/ensure-sidecar.mjs --source auto",
    );
  }
  return true;
};

const startMockSapPingServer = async (): Promise<{
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}> => {
  const server = NodeHttp.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    res.writeHead(200, { "content-type": "application/json" });
    if (pathname === "/api/ide/transports") {
      res.end(JSON.stringify([]));
      return;
    }
    if (pathname === "/api/ide/tables/E070/data") {
      res.end(JSON.stringify({ name: "E070", rows: [] }));
      return;
    }
    if (pathname === "/api/ide/tables/TDEVC/data") {
      res.end(
        JSON.stringify({
          name: "TDEVC",
          rows: [{ DEVCLASS: "ZTEST", PARENTCL: "", PDEVCLASS: "" }],
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        ok: true,
        status: "OK",
        system: "ERP",
        client: "100",
        version: "1.0",
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind mock SAP ping server.");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};

describe("SAP ADE audit.jsonl and monotonic envPolicy over HTTP/MCP (Go sidecar)", () => {
  it("appends JSONL lines to a 0600 file and rejects path traversal stream names", async () => {
    const dir = makeRoot();
    const storage = createSapAdeSqliteStorage({ dbPath: NodePath.join(dir, "state.sqlite") });
    try {
      expect(await storage.readLines!("audit.jsonl")).toEqual([]);
      await storage.appendLine!("audit.jsonl", JSON.stringify({ id: "e1", ok: true }));
      await storage.appendLine!("audit.jsonl", JSON.stringify({ id: "e2", ok: false }));

      const lines = await storage.readLines!("audit.jsonl");
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0]!).id).toBe("e1");
      expect(JSON.parse(lines[1]!).id).toBe("e2");
      expect(await storage.readLines!("audit.jsonl", { maxLines: 1 })).toHaveLength(1);

      const auditPath = NodePath.join(dir, "audit.jsonl");
      expect(NodeFS.existsSync(auditPath)).toBe(true);
      if (NodePath.sep !== "\\") {
        expect(NodeFS.statSync(auditPath).mode & 0o777).toBe(0o600);
      }

      await expect(storage.appendLine!("../escape.jsonl", "bad")).rejects.toThrow(/Invalid/);
    } finally {
      storage.close();
    }
  });

  it.live(
    "traces threadId into audit.jsonl and enforces monotonic PRD policy relaxation approval",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
        yield* Effect.promise(async () => {
          const mockSap = await startMockSapPingServer();
          disposers.push(mockSap.close);

          const projectRoot = makeRoot();
          const stateDir = makeRoot();
          const secretsDir = makeRoot();
          const thread: SapAdeThreadRecord = {
            id: "thread-audit-9" as ThreadId,
            projectId: "project-audit-9" as ProjectId,
            title: "Audit & Policy Thread",
            worktreePath: projectRoot,
            branch: "feat/audit",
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
                sessionId: "session-audit-9",
                scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
              }),
            authenticateWsUpgrade: () =>
              Effect.succeed({
                sessionId: "session-audit-9",
                scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
              }),
            resolveMcpSessionToken: (token) =>
              Effect.succeed(
                token === "audit-mcp-token"
                  ? { threadId: thread.id, providerSessionId: "provider-audit-9" }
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
                  title: "SAP Audit Project",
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
            makeSapAdeHttpLayer().pipe(
              Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true },
          );
          disposers.push(built.dispose);
          await built.ready();

          const callRpc = async <T = unknown>(
            method: string,
            params: Record<string, unknown>,
            workspaceId: string,
            contributionId: "sap" | "operations" = "operations",
          ): Promise<{
            readonly ok: boolean;
            readonly code?: string;
            readonly data?: T;
            readonly error?: string;
          }> => {
            const res = await built.handler(
              new Request(`http://localhost/api/sap-ade/rpc/${method}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  params,
                  caller: {
                    surface: "panel",
                    contributionId,
                    workspaceId,
                    threadId: thread.id,
                  },
                }),
              }),
            );
            return (await res.json()) as {
              readonly ok: boolean;
              readonly code?: string;
              readonly data?: T;
              readonly error?: string;
            };
          };

          // 1. Resolve canonical workspaceId, save & verify a PRD profile, attach worktree
          const ctxRes = await callRpc<{ readonly workspaceId: string }>(
            "sap.context",
            {},
            projectRoot,
            "sap",
          );
          expect(ctxRes.ok).toBe(true);
          const workspaceId = ctxRes.data!.workspaceId;

          const settingsRes = await callRpc<{ readonly revision: number }>(
            "sap.settings",
            {},
            workspaceId,
            "sap",
          );
          const saveRes = await callRpc<{
            readonly profiles: ReadonlyArray<{
              readonly id: string;
              readonly system: string;
              readonly client: string;
              readonly baseUrl: string;
            }>;
          }>(
            "sap.settingsSaveProfile",
            {
              revision: settingsRes.data!.revision,
              verify: true,
              profile: {
                label: "ERP PRD 100",
                system: "erp-prd-100",
                client: "100",
                baseUrl: mockSap.baseUrl,
                credentials: { user: "PRDUSER", password: "TopSecretPrdPassword#1" },
              },
            },
            workspaceId,
            "sap",
          );
          expect(saveRes.ok).toBe(true);
          const prdProfile = saveRes.data!.profiles[0]!;

          const attachRes = await callRpc(
            "sap.attach",
            {
              workspaceId,
              profileId: prdProfile.id,
              expectedRoute: {
                system: prdProfile.system,
                client: prdProfile.client,
                baseUrl: prdProfile.baseUrl,
              },
            },
            workspaceId,
            "sap",
          );
          expect(attachRes.ok).toBe(true);

          // 2. Write a local policy file attempting to weaken PRD cts (deny -> confirm)
          NodeFS.writeFileSync(
            NodePath.join(projectRoot, ".sap-ade-policy.json"),
            JSON.stringify({
              schemaVersion: 1,
              environments: {
                PRD: { cts: "confirm" },
              },
            }),
            "utf8",
          );

          // 3. Agent tries sap_request_transport over MCP -> blocked by monotonic PRD policy!
          const deniedMcp = await built.handler(
            new Request("http://localhost/mcp/sap-ade", {
              method: "POST",
              headers: {
                authorization: "Bearer audit-mcp-token",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "sap_request_transport",
                  arguments: { text: "Blocked PRD transport" },
                },
              }),
            }),
          );
          const deniedBody = (await deniedMcp.json()) as {
            readonly result: {
              readonly isError?: boolean;
              readonly content: ReadonlyArray<{ readonly text: string }>;
            };
          };
          expect(deniedBody.result.isError).toBe(true);
          expect(deniedBody.result.content[0]?.text).toMatch(/PRD|запрещена/i);

          // 4. UI checks sap.policy.status and explicitly approves relaxation
          const policyStatus = await callRpc<{
            readonly env: string;
            readonly pendingRelaxations: ReadonlyArray<{
              readonly id: string;
              readonly candidateDigest: string;
              readonly from: string;
              readonly to: string;
            }>;
          }>("sap.policy.status", { workspaceId }, workspaceId);
          expect(policyStatus.ok).toBe(true);
          expect(policyStatus.data?.env).toBe("PRD");
          expect(policyStatus.data?.pendingRelaxations).toHaveLength(1);
          const relaxation = policyStatus.data!.pendingRelaxations[0]!;

          const approved = await callRpc(
            "sap.policy.approveRelaxation",
            {
              workspaceId,
              relaxationId: relaxation.id,
              candidateDigest: relaxation.candidateDigest,
              confirmed: true,
            },
            workspaceId,
          );
          expect(approved.ok).toBe(true);

          // 5. Even after explicit relaxation approval, v1.1.0 hard landscape guard physically forbids PRD mutations
          const prepared = await callRpc<{ readonly id?: string }>(
            "sap.operations.prepare",
            {
              workspaceId,
              name: "sap_create_transport",
              args: { text: "Approved PRD transport", packageName: "ZTEST" },
              title: "Approved PRD transport",
              description: "Approved PRD transport",
            },
            workspaceId,
          );
          expect(prepared.ok, JSON.stringify(prepared)).toBe(false);
          expect(prepared.code).toBe("LANDSCAPE_WRITE_FORBIDDEN");

          // 6. Query sap.audit.list & inspect on-disk audit.jsonl
          const auditRes = await callRpc<{
            readonly total: number;
            readonly events: ReadonlyArray<AuditEvent>;
          }>("sap.audit.list", { workspaceId }, workspaceId);
          expect(auditRes.ok).toBe(true);
          expect(auditRes.data!.total).toBeGreaterThanOrEqual(2);
          expect(
            auditRes.data!.events.some(
              (ev) =>
                ev.tool === "sap_request_transport" &&
                ev.outcome === "denied" &&
                ev.env === "PRD" &&
                ev.threadId === thread.id,
            ),
          ).toBe(true);
          expect(
            auditRes.data!.events.some(
              (ev) => ev.kind === "policy" && ev.outcome === "confirmed" && ev.env === "PRD",
            ),
            JSON.stringify(auditRes.data!.events),
          ).toBe(true);

          const auditFilePath = NodePath.join(stateDir, "sap-ade", "audit.jsonl");
          const rawAuditFile = NodeFS.readFileSync(auditFilePath, "utf8");
          expect(rawAuditFile).not.toContain("TopSecretPrdPassword#1");
          expect(rawAuditFile.trim().split("\n").length).toBeGreaterThanOrEqual(2);
        });
      }),
  );
});
