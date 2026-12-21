import { it } from "@effect/vitest";
import type { SapPrBridgeEvent } from "@sap-ade/t3-adapter";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import { createSapPrAgentWakeReactor } from "./SapPrAgentWakeReactor.ts";

interface DispatchedTurn {
  readonly commandId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly text: string;
  readonly createdBy?: string;
  readonly creationSource?: string;
}

function rebaseRemoteApiUrl(rawUrl: string, remoteBaseUrl: string): string {
  const target = new URL(remoteBaseUrl);
  const parsed = new URL(rawUrl, target);
  const basePath = target.pathname.replace(/\/+$/, "");
  const pathname = parsed.pathname.startsWith("/") ? parsed.pathname : `/${parsed.pathname}`;
  const rebasedPath =
    basePath && !pathname.startsWith(`${basePath}/`) ? `${basePath}${pathname}` : pathname;
  return `${target.origin}${rebasedPath}${parsed.search}`;
}

async function fetchWithRemoteDpopRefresh(input: {
  readonly rawUrl: string;
  readonly remoteBaseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly getDpopHeaders: (rejectedToken?: string) => Promise<{
    readonly Authorization: string;
    readonly DPoP: string;
  }>;
}): Promise<Response> {
  const url = rebaseRemoteApiUrl(input.rawUrl, input.remoteBaseUrl);
  let headers = await input.getDpopHeaders();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await input.fetchImpl(url, { method: "POST", headers });
    if (response.status === 401 && attempt === 0) {
      const rejectedToken = headers.Authorization.replace(/^DPoP\s+/i, "").trim();
      const refreshed = await input.getDpopHeaders(rejectedToken);
      const nextToken = refreshed.Authorization.replace(/^DPoP\s+/i, "").trim();
      if (nextToken && nextToken !== rejectedToken) {
        headers = refreshed;
        continue;
      }
    }
    return response;
  }
  throw new Error("Unexpected retry exhaustion");
}

describe("SAP event pipeline invariants (#160, #155, #148, #149)", () => {
  it.effect(
    "enforces single-emission per PR transition across 2 clients, rapid <30s needs_attention, and watcher isolation",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-sap-inv-160");
        const projectId = ProjectId.make("proj-sap-inv-160");
        const worktreePath = "/worktrees/sap-inv-160";
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const client1Log: SapPrBridgeEvent[] = [];
        const client2Log: SapPrBridgeEvent[] = [];
        const sentTurns: DispatchedTurn[] = [];

        listeners.add((event) => client1Log.push(event));
        listeners.add((event) => client2Log.push(event));

        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) listener(event);
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            listPrs: vi.fn(async () => ({
              prs: [
                {
                  id: "pr-seeded-closed",
                  number: 10,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-inv",
                  worktreePath,
                  profileId: "erp-dev-sample",
                  baseEnv: "DEV" as const,
                  title: "Already closed before start",
                  state: "closed" as const,
                  headCommitOid: "oid-old",
                  commits: [{ oid: "oid-old", additions: 0, deletions: 0, changedFiles: 0 }],
                  checks: [
                    {
                      id: "syntax_arch",
                      name: "Синтаксис и архитектура",
                      status: "failure" as const,
                      required: true,
                    },
                  ],
                  createdAt: "2026-12-20T00:00:00.000Z",
                  updatedAt: "2026-12-20T01:00:00.000Z",
                },
                {
                  id: "pr-inv-160",
                  number: 42,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-inv",
                  worktreePath,
                  profileId: "erp-dev-sample",
                  baseEnv: "DEV" as const,
                  title: "Invariant replay PR",
                  state: "open" as const,
                  headCommitOid: "commit-1",
                  commits: [{ oid: "commit-1", additions: 1, deletions: 0, changedFiles: 1 }],
                  checks: [],
                  createdAt: "2026-12-21T10:00:00.000Z",
                  updatedAt: "2026-12-21T10:00:00.000Z",
                },
              ],
            })),
            subscribePrEvents: (listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
          },
          orchestrator: {
            dispatch: (command) =>
              Effect.sync(() => {
                sentTurns.push(command as DispatchedTurn);
                return {} as never;
              }),
          },
          projections: {
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [
                  {
                    id: threadId,
                    projectId,
                    branch: "feat/inv-160",
                    worktreePath,
                    archivedAt: null,
                    deletedAt: null,
                    pullRequests: [
                      {
                        host: "sap-pr.local",
                        repository: "sap-pr/dev",
                        number: 42,
                        url: "https://sap-pr.local/sap-pr/dev/pull/42",
                      },
                    ],
                  },
                ],
              } as never),
          },
          canonicalizePath: (raw) => raw.replace(/\/+$/, ""),
        });

        yield* reactor.start();
        yield* Effect.promise(() => reactor.drain());
        expect(sentTurns).toHaveLength(0);

        // 1) Duplicate check failure events with different casing emit strictly 1 wake
        const checkEvent = (name: string): SapPrBridgeEvent => ({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-inv-160",
            prNumber: 42,
            state: "open",
            pr: {
              id: "pr-inv-160",
              number: 42,
              worktreePath,
              state: "open",
              headCommitOid: "commit-1",
              updatedAt: "2026-12-21T10:00:05.000Z",
              checks: [
                {
                  id: "syntax_arch",
                  name,
                  status: "failure",
                  required: true,
                  summary: "Unknown type",
                },
              ],
            },
          } as never,
        });
        emit(checkEvent("Синтаксис и архитектура"));
        emit(checkEvent("синтаксис и архитектура"));
        yield* Effect.promise(() => reactor.drain());
        expect(sentTurns).toHaveLength(1);

        // 2) Transition open -> needs_attention (t=0s) + duplicate replay = strictly 1 wake
        const firstAttention: SapPrBridgeEvent = {
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-inv-160",
            prNumber: 42,
            state: "needs_attention",
            reason: "First conflict",
            pr: {
              id: "pr-inv-160",
              number: 42,
              worktreePath,
              state: "needs_attention",
              headCommitOid: "commit-2",
              updatedAt: "2026-12-21T10:01:00.000Z",
            },
          } as never,
        };
        emit(firstAttention);
        emit(firstAttention);
        yield* Effect.promise(() => reactor.drain());
        expect(sentTurns).toHaveLength(2);
        expect(sentTurns[1]?.text).toContain("First conflict");

        // 3) Return to open (t=5s) then second needs_attention (t=12s, < 30s) must NOT be swallowed
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-inv-160",
            prNumber: 42,
            state: "open",
            pr: {
              id: "pr-inv-160",
              number: 42,
              worktreePath,
              state: "open",
              headCommitOid: "commit-2",
              updatedAt: "2026-12-21T10:01:05.000Z",
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-inv-160",
            prNumber: 42,
            state: "needs_attention",
            reason: "Second conflict within 12s",
            pr: {
              id: "pr-inv-160",
              number: 42,
              worktreePath,
              state: "needs_attention",
              headCommitOid: "commit-2",
              updatedAt: "2026-12-21T10:01:12.000Z",
            },
          } as never,
        });
        yield* Effect.promise(() => reactor.drain());
        expect(sentTurns).toHaveLength(3);
        expect(sentTurns[2]?.text).toContain("Second conflict within 12s");

        // 4) Final transition needs_attention -> merged (t=20s) emits strictly 1 wake
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-inv-160",
            prNumber: 42,
            state: "merged",
            pr: {
              id: "pr-inv-160",
              number: 42,
              worktreePath,
              title: "Invariant replay PR",
              state: "merged",
              resolvedTransport: "DEVK900001",
              headCommitOid: "commit-2",
              updatedAt: "2026-12-21T10:01:20.000Z",
            },
          } as never,
        });
        yield* Effect.promise(() => reactor.drain());
        expect(sentTurns).toHaveLength(4);
        expect(sentTurns[3]?.text).toContain("DEVK900001");

        // Both WS clients observed the full replayed event stream while reactor emitted 1 wake per transition
        expect(client1Log.length).toBe(client2Log.length);
        expect(client1Log.length).toBe(7);

        // 5) PullRequestWatchReactor skips sap-pr.local while still inspecting real remote GitHub PRs
        const queriedHosts: string[] = [];
        const watchDispatched: unknown[] = [];
        const makeWatch = (overrides: {
          readonly host: string;
          readonly repository: string;
          readonly number: number;
        }) => ({
          host: overrides.host,
          repository: overrides.repository,
          number: overrides.number,
          url: `https://${overrides.host}/${overrides.repository}/pull/${overrides.number}`,
          source: "created",
          snapshot: null,
          watch: {
            startedAt: "2026-12-21T10:00:00.000Z",
            headSha: "commit-1",
            failedChecks: [],
            passed: false,
            passedChecks: [],
            remarksThrough: 0,
            remarkIds: [],
            conflicting: false,
            rebaseRequired: false,
            mergeQueueRemovalId: null,
            wakes: 0,
            awaitingBaseline: false,
            checksAwaitedSince: null,
            checksPending: true,
            until: null,
          },
        });

        const watchSweep = PullRequestWatchReactor.makeWithSource({
          detail: (req) =>
            Effect.sync(() => {
              if (req.host) queriedHosts.push(req.host);
              return {
                state: "open",
                headSha: "commit-1",
                baseRefName: "main",
                mergeable: "MERGEABLE",
                title: "Sibling GitHub PR",
                url: `https://${req.host}/${req.repository}/pull/${req.number}`,
              } as never;
            }),
          activity: () => Effect.succeed([] as never),
          threadComments: () => Effect.succeed([] as never),
          checks: () => Effect.succeed([] as never),
          pollsChecks: () => false,
          watchFingerprint: () => Effect.succeed(null),
          invalidate: () => Effect.void,
          changes: Effect.die("unused") as never,
          withSharedProjectReads: (effect) => effect,
        }).pipe(
          Effect.flatMap((watchReactor) => watchReactor.sweep),
          Effect.provideService(Orchestrator.OrchestratorV2, {
            dispatch: (cmd: unknown) =>
              Effect.sync(() => {
                watchDispatched.push(cmd);
                return {} as never;
              }),
          } as never),
          Effect.provideService(ProjectionStore.ProjectionStoreV2, {
            getThreadsWithPullRequests: () =>
              Effect.succeed([
                {
                  id: threadId,
                  projectId,
                  handoff: null,
                  settledOverride: null,
                  settledAt: null,
                  lineage: { relationshipToParent: null },
                  pullRequests: [
                    makeWatch({ host: "sap-pr.local", repository: "sap-pr/dev", number: 42 }),
                    makeWatch({ host: "github.com", repository: "org/repo", number: 7 }),
                  ],
                },
              ] as never),
          } as never),
          Effect.provideService(SecureRandom.SecureRandom, {
            uuidV4: () => Effect.succeed("00000000-0000-4000-8000-000000000160"),
          } as never),
        );
        yield* watchSweep;

        expect(queriedHosts).not.toContain("sap-pr.local");
        expect(queriedHosts).toContain("github.com");
        expect(watchDispatched).toHaveLength(0);

        reactor.dispose();
      }),
  );

  it("rebases remote environment RPC URLs and retries 401 once after DPoP token rotation", async () => {
    const calls: Array<{ readonly url: string; readonly auth: string; readonly dpop: string }> = [];
    const tokens = ["stale-dpop-token", "fresh-dpop-token"];
    let tokenIndex = 0;

    const response = await fetchWithRemoteDpopRefresh({
      rawUrl: "http://localhost:3773/api/sap-ade/rpc/sap.pr.list?env=DEV",
      remoteBaseUrl: "https://relay.example.test/env/remote-1",
      getDpopHeaders: async (rejectedToken) => {
        if (rejectedToken !== undefined && tokenIndex < tokens.length - 1) {
          tokenIndex += 1;
        }
        const token = tokens[tokenIndex]!;
        return {
          Authorization: `DPoP ${token}`,
          DPoP: `proof-${token}`,
        };
      },
      fetchImpl: async (url, init) => {
        const headers = new Headers(init?.headers);
        const auth = headers.get("Authorization") ?? "";
        const dpop = headers.get("DPoP") ?? "";
        calls.push({ url: String(url), auth, dpop });
        if (auth === "DPoP stale-dpop-token") {
          return new Response(JSON.stringify({ ok: false, code: "auth_invalid" }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true, data: { prs: [] } }), { status: 200 });
      },
    });

    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        url: "https://relay.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
        auth: "DPoP stale-dpop-token",
        dpop: "proof-stale-dpop-token",
      },
      {
        url: "https://relay.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
        auth: "DPoP fresh-dpop-token",
        dpop: "proof-fresh-dpop-token",
      },
    ]);
  });
});
