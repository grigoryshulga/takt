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

describe("SapPrAgentWakeReactor (Single Server-Side Wake Authority, #155)", () => {
  it.effect("TestSapPrWake_MultiClient_Reconnect_And_WatchCoexistence", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-sap-155");
      const projectId = ProjectId.make("proj-sap-155");
      const listeners = new Set<(event: SapPrBridgeEvent) => void>();
      const dispatched: Array<{
        readonly type: string;
        readonly commandId: string;
        readonly messageId: string;
        readonly threadId: string;
        readonly text: string;
        readonly createdBy?: string;
        readonly creationSource?: string;
      }> = [];

      const emit = (event: SapPrBridgeEvent) => {
        for (const listener of listeners) {
          listener(event);
        }
      };

      // Simulate 2 independent WS clients subscribed to the same event stream
      const client1Events: SapPrBridgeEvent[] = [];
      const client2Events: SapPrBridgeEvent[] = [];
      listeners.add((event) => client1Events.push(event));
      listeners.add((event) => client2Events.push(event));

      const listPrs = vi.fn(async () => ({
        prs: [
          {
            id: "pr-preexisting-closed",
            number: 99,
            repository: "sap-pr/dev",
            workspaceId: "ws-155",
            worktreePath: "/worktrees/sap-155",
            profileId: "dev",
            baseEnv: "DEV" as const,
            title: "Old closed PR",
            state: "closed" as const,
            commits: [
              {
                oid: "old-oid",
                contentHash: "hash-old-oid",
                additions: 0,
                deletions: 0,
                changedFiles: 0,
              },
            ],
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
            id: "pr-155",
            number: 4,
            repository: "sap-pr/dev",
            workspaceId: "ws-155",
            worktreePath: "/worktrees/sap-155",
            profileId: "dev",
            baseEnv: "DEV" as const,
            title: "Active PR",
            state: "open" as const,
            headCommitOid: "commit-1",
            commits: [
              {
                oid: "commit-1",
                contentHash: "hash-commit-1",
                additions: 0,
                deletions: 0,
                changedFiles: 0,
              },
            ],
            checks: [],
            createdAt: "2026-12-21T05:00:00.000Z",
            updatedAt: "2026-12-21T05:00:00.000Z",
          },
        ],
      }));

      const reactor = createSapPrAgentWakeReactor({
        prBridge: {
          listPrs,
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
              dispatched.push(command as (typeof dispatched)[number]);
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
                  branch: "feat/sap-155",
                  worktreePath: "/worktrees/sap-155",
                  archivedAt: null,
                  deletedAt: null,
                  pullRequests: [
                    {
                      host: "sap-pr.local",
                      repository: "sap-pr/dev",
                      number: 4,
                      url: "https://sap-pr.local/sap-pr/dev/pull/4",
                      watch: {
                        startedAt: "2026-12-21T05:00:00.000Z",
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
                    },
                  ],
                },
              ],
            } as never),
        },
        canonicalizePath: (rawPath) => rawPath.replace(/\/+$/u, ""),
      });

      yield* reactor.start();

      // 1. Cold hydration / replay of already-closed PR #99 (including seeded failed check) MUST produce 0 wakes
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-preexisting-closed",
          prNumber: 99,
          state: "closed",
          pr: {
            id: "pr-preexisting-closed",
            number: 99,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            state: "closed",
            headCommitOid: "old-oid",
            checks: [
              {
                id: "syntax_arch",
                name: "синтаксис и архитектура",
                status: "failure",
                required: true,
              },
            ],
            updatedAt: "2026-12-20T01:00:00.000Z",
          },
        } as never,
      });
      // First-seen closed PR arriving before hydration MUST produce 0 wakes
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-unseen-closed",
          prNumber: 100,
          state: "closed",
          pr: {
            id: "pr-unseen-closed",
            number: 100,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            state: "closed",
            updatedAt: "2026-12-21T04:59:00.000Z",
          },
        } as never,
      });
      // 2a. Commitless checks_failed event (headCommitOid: "", commits: []) MUST be skipped even when prevMeta has commit-1
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "open",
          pr: {
            id: "pr-155",
            number: 4,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            state: "open",
            headCommitOid: "",
            commits: [],
            checks: [
              {
                id: "syntax_arch",
                name: "Синтаксис и архитектура",
                status: "failure",
                required: true,
                summary: "Skipped because no headCommitOid",
              },
            ],
          },
        } as never,
      });
      yield* Effect.promise(() => reactor.drain());
      expect(dispatched).toHaveLength(0);

      // 2b. Real headCommitOid = commit-1 (and simulate postAtc x4 re-emitting full PR with different name casing / summary)
      for (let i = 0; i < 4; i += 1) {
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-155",
            prNumber: 4,
            state: "open",
            pr: {
              id: "pr-155",
              number: 4,
              repository: "sap-pr/dev",
              worktreePath: "/worktrees/sap-155",
              state: "open",
              headCommitOid: "commit-1",
              commits: [{ oid: "commit-1" }],
              checks: [
                {
                  id: "syntax_arch",
                  name: i % 2 === 0 ? "Синтаксис и архитектура" : "синтаксис и архитектура",
                  status: "failure",
                  required: true,
                  summary: `postAtc wave #${i + 1}`,
                },
                {
                  id: "atc_gate",
                  kind: "atc_gate",
                  name: "Legacy ATC",
                  status: "failure",
                  required: true,
                },
              ],
              updatedAt: `2026-12-21T05:01:0${i}.000Z`,
            },
          } as never,
        });
      }

      // 3. reviewSubmitted (fired twice concurrently) + companion pr.changed -> exactly 1 review wake
      emit({
        topic: "sap.pr.reviewSubmitted",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          review: {
            id: "rev-1",
            verdict: "request-changes",
            body: "Нужно поправить проверку sy-subrc",
            createdAt: "2026-12-21T05:02:00.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.reviewSubmitted",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          review: {
            id: "rev-1",
            verdict: "request-changes",
            body: "Нужно поправить проверку sy-subrc",
            createdAt: "2026-12-21T05:02:00.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "open",
          pr: {
            id: "pr-155",
            number: 4,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            state: "open",
            headCommitOid: "commit-1",
            updatedAt: "2026-12-21T05:02:01.000Z",
          },
        } as never,
      });

      // 4. Close PR (followed by duplicate close replay) -> exactly 1 close wake
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "closed",
          pr: {
            id: "pr-155",
            number: 4,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            title: "Active PR",
            state: "closed",
            headCommitOid: "commit-1",
            updatedAt: "2026-12-21T05:03:00.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "closed",
          pr: {
            id: "pr-155",
            number: 4,
            repository: "sap-pr/dev",
            worktreePath: "/worktrees/sap-155",
            title: "Active PR",
            state: "closed",
            headCommitOid: "commit-1",
            updatedAt: "2026-12-21T05:03:00.000Z",
          },
        } as never,
      });

      yield* Effect.promise(() => reactor.drain());

      // Both independent WS clients received the stream, yet the server dispatched EXACTLY 3 wakes:
      // 1 checks_failed (from postAtc wave #1, NOT commitless!), 1 review, 1 close
      expect(client1Events.length).toBeGreaterThan(5);
      expect(client2Events.length).toBe(client1Events.length);
      expect(dispatched).toHaveLength(3);
      expect(dispatched[0]?.text).toContain("Не пройдены обязательные проверки [PR#4](sap://pr/4)");
      expect(dispatched[0]?.text).toContain("postAtc wave #1");
      expect(dispatched[0]?.text).not.toContain("Skipped because no headCommitOid");
      expect(dispatched[0]?.text).not.toContain("Legacy ATC");
      expect(dispatched[1]?.text).toContain("Ревью [PR#4](sap://pr/4): запрошены правки");
      expect(dispatched[2]?.text).toContain(
        "SAP [PR#4](sap://pr/4) «Active PR» закрыт без публикации",
      );
      expect(dispatched.every((item) => item.creationSource === "server")).toBe(true);

      // 5. Repeated genuine needs_attention transitions within <30s BOTH wake (no TTL suppression bug) + merged with transport
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "open",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            state: "open",
            headCommitOid: "commit-2",
            updatedAt: "2026-12-21T05:04:00.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "needs_attention",
          reason: "Первый конфликт",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            state: "needs_attention",
            headCommitOid: "commit-2",
            updatedAt: "2026-12-21T05:04:05.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "open",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            state: "open",
            headCommitOid: "commit-2",
            updatedAt: "2026-12-21T05:04:10.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "needs_attention",
          reason: "Второй конфликт",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            state: "needs_attention",
            headCommitOid: "commit-2",
            updatedAt: "2026-12-21T05:04:15.000Z",
          },
        } as never,
      });
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "merged",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            title: "Active PR",
            state: "merged",
            resolvedTransport: "DEVK904812",
            headCommitOid: "commit-2",
            updatedAt: "2026-12-21T05:04:20.000Z",
          },
        } as never,
      });

      yield* Effect.promise(() => reactor.drain());

      expect(dispatched).toHaveLength(6);
      expect(dispatched[3]?.text).toContain("Первый конфликт");
      expect(dispatched[4]?.text).toContain("Второй конфликт");
      expect(dispatched[5]?.text).toContain("опубликован в SAP (транспорт DEVK904812)");

      // 6. Active PullRequestWatchReactor ignores sap-pr.local links (0 extra wakes, 0 detail reads)
      const watchDetailSpy = vi.fn(() => Effect.die("must not be called for sap-pr.local"));
      const watchDispatched: unknown[] = [];
      const watchSweep = PullRequestWatchReactor.makeWithSource({
        detail: watchDetailSpy,
        activity: () => Effect.die("must not be called"),
        threadComments: () => Effect.die("must not be called"),
        checks: () => Effect.die("must not be called"),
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
                  {
                    host: "sap-pr.local",
                    repository: "sap-pr/dev",
                    number: 4,
                    url: "https://sap-pr.local/sap-pr/dev/pull/4",
                    source: "created",
                    snapshot: null,
                    watch: {
                      startedAt: "2026-12-21T05:00:00.000Z",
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
                  },
                ],
              },
            ] as never),
        } as never),
        Effect.provideService(SecureRandom.SecureRandom, {
          uuidV4: () => Effect.succeed("00000000-0000-4000-8000-000000000155"),
        } as never),
      );
      yield* watchSweep;
      expect(watchDetailSpy).not.toHaveBeenCalled();
      expect(watchDispatched).toHaveLength(0);

      // 7. Dispose unsubscribes and ignores subsequent events
      reactor.dispose();
      emit({
        topic: "sap.pr.changed",
        payload: {
          prId: "pr-155",
          prNumber: 4,
          state: "closed",
          pr: {
            id: "pr-155",
            number: 4,
            worktreePath: "/worktrees/sap-155",
            state: "closed",
            headCommitOid: "commit-3",
            updatedAt: "2026-12-21T05:05:00.000Z",
          },
        } as never,
      });
      yield* Effect.promise(() => reactor.drain());
      expect(dispatched).toHaveLength(6);
    }),
  );

  it.effect(
    "handles both sap.pr.reviewSubmitted wire formats, ownerThreadId, inlineComments, approve skip, and HWM dedup (#166)",
    () =>
      Effect.gen(function* () {
        const ownerThreadId = ThreadId.make("thread-owner-166");
        const fallbackThreadId = ThreadId.make("thread-fallback-166");
        const archivedThreadId = ThreadId.make("thread-archived-166");
        const projectId = ProjectId.make("proj-sap-166");
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const dispatched: Array<{
          readonly commandId: string;
          readonly messageId: string;
          readonly threadId: string;
          readonly text: string;
          readonly creationSource?: string;
        }> = [];

        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) listener(event);
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            listPrs: vi.fn(async () => ({
              prs: [
                {
                  id: "pr-166",
                  number: 166,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-166",
                  worktreePath: "/worktrees/sap-166-fallback",
                  profileId: "dev",
                  baseEnv: "DEV" as const,
                  title: "Review auto-delivery PR",
                  state: "open" as const,
                  ownerThreadId,
                  comments: [
                    {
                      id: "rev-seeded",
                      kind: "review",
                      body: "Already existed before startup",
                      createdAt: "2026-12-21T04:00:00.000Z",
                    },
                  ],
                  commits: [
                    {
                      oid: "c1",
                      contentHash: "hash-c1",
                      additions: 1,
                      deletions: 0,
                      changedFiles: 1,
                    },
                  ],
                  checks: [],
                  createdAt: "2026-12-21T04:00:00.000Z",
                  updatedAt: "2026-12-21T04:00:00.000Z",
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
                dispatched.push(command as (typeof dispatched)[number]);
                return {} as never;
              }),
          },
          projections: {
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [
                  {
                    id: ownerThreadId,
                    projectId,
                    branch: "feat/owner-166",
                    worktreePath: "/worktrees/sap-166-owner",
                    archivedAt: null,
                    deletedAt: null,
                    pullRequests: [],
                  },
                  {
                    id: fallbackThreadId,
                    projectId,
                    branch: "feat/fallback-166",
                    worktreePath: "/worktrees/sap-166-fallback",
                    archivedAt: null,
                    deletedAt: null,
                    pullRequests: [
                      {
                        host: "sap-pr.local",
                        repository: "sap-pr/dev",
                        number: 166,
                        url: "https://sap-pr.local/sap-pr/dev/pull/166",
                      },
                    ],
                  },
                  {
                    id: archivedThreadId,
                    projectId,
                    branch: "feat/archived-166",
                    worktreePath: null,
                    archivedAt: "2026-12-20T00:00:00.000Z",
                    deletedAt: null,
                    pullRequests: [],
                  },
                ],
              } as never),
          },
          canonicalizePath: (rawPath) => rawPath.replace(/\/+$/u, ""),
        });

        yield* reactor.start();

        // Seeded review id must not replay
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            ownerThreadId,
            review: { id: "rev-seeded", verdict: "comment", body: "Old seeded review" },
          } as never,
        });

        // Approve verdict (extended and wire formats) must NOT wake the agent
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            ownerThreadId,
            review: {
              id: "rev-approve-1",
              verdict: "approve",
              body: "LGTM",
              comments: [{ path: "src/zcl.clas.abap", line: 10, body: "Nice cleanup" }],
            },
          } as never,
        });
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            decision: "approved",
            agentSignal: { threadId: ownerThreadId },
          } as never,
        });

        // Explicit archived or unknown ownerThreadId must fail closed (never hijack fallbackThreadId)
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            ownerThreadId: archivedThreadId,
            review: { id: "rev-archived", verdict: "comment", body: "Should be dropped" },
          } as never,
        });
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            agentSignal: { threadId: "thread-missing-166" },
            verdict: "request-changes",
            body: "Should also be dropped",
          } as never,
        });
        // sap.pr.changed with archived ownerThreadId must fail closed (never hijack fallbackThreadId)
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-166-archived",
            prNumber: 166,
            state: "open",
            pr: {
              id: "pr-166-archived",
              number: 166,
              ownerThreadId: archivedThreadId,
              worktreePath: "/worktrees/sap-166-fallback",
              state: "open",
              updatedAt: "2026-12-21T04:00:30.000Z",
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-166-archived",
            prNumber: 166,
            state: "closed",
            pr: {
              id: "pr-166-archived",
              number: 166,
              ownerThreadId: archivedThreadId,
              worktreePath: "/worktrees/sap-166-fallback",
              state: "closed",
              updatedAt: "2026-12-21T04:01:00.000Z",
            },
          } as never,
        });

        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(0);

        // Extended format: request-changes with ownerThreadId, review, inlineComments (with 1 dup across review.comments & inlineComments)
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            ownerThreadId,
            review: {
              id: "rev-ext-1",
              verdict: "request-changes",
              body: "Поправьте обработку ошибок",
              comments: [{ path: "src/zcl_order.clas.abap", line: 42, body: "Проверьте sy-subrc" }],
            },
            inlineComments: [
              { path: "src/zcl_order.clas.abap", line: 42, body: "Проверьте sy-subrc" },
              { path: "src/zcl_order.clas.abap", line: 78, body: "Уберите SELECT в цикле" },
            ],
          } as never,
        });
        // Duplicate replay of same review.id must produce 0 extra wakes
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            ownerThreadId,
            review: {
              id: "rev-ext-1",
              verdict: "request-changes",
              body: "Поправьте обработку ошибок",
            },
          } as never,
        });

        // Current wire format (no review object): decision + verdict + agentSignal.threadId + threads
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-166",
            prNumber: 166,
            decision: "review-required",
            verdict: "comment",
            agentSignal: {
              threadId: ownerThreadId,
              reviewId: "rev-wire-2",
              summary: "Пара уточнений по стилю",
            },
            threads: [
              {
                path: "src/zcl_helper.clas.abap",
                line: 15,
                comments: [{ body: "Добавьте doc-комментарий" }],
              },
            ],
          } as never,
        });

        // Without review.id, fallback HWM hash deduplicates identical payloads
        const idlessPayload = {
          prId: "pr-166",
          prNumber: 166,
          verdict: "comment",
          body: "Без review id",
          inlineComments: [{ path: "src/zcl_x.clas.abap", line: 3, body: "Переименуйте lv_a" }],
        };
        emit({ topic: "sap.pr.reviewSubmitted", payload: idlessPayload as never });
        emit({ topic: "sap.pr.reviewSubmitted", payload: idlessPayload as never });

        yield* Effect.promise(() => reactor.drain());

        expect(dispatched).toHaveLength(3);
        expect(dispatched.every((d) => d.threadId === ownerThreadId)).toBe(true);
        expect(dispatched.every((d) => d.creationSource === "server")).toBe(true);

        expect(dispatched[0]?.text).toContain("Ревью [PR#166](sap://pr/166): запрошены правки.");
        expect(dispatched[0]?.text).toContain("Поправьте обработку ошибок");
        expect(dispatched[0]?.text).toContain("- src/zcl_order.clas.abap:42: Проверьте sy-subrc");
        expect(dispatched[0]?.text.match(/Проверьте sy-subrc/g)).toHaveLength(1);
        expect(dispatched[0]?.text).toContain(
          "- src/zcl_order.clas.abap:78: Уберите SELECT в цикле",
        );

        expect(dispatched[1]?.text).toContain(
          "Ревью [PR#166](sap://pr/166): оставлен комментарий.",
        );
        expect(dispatched[1]?.text).toContain("Пара уточнений по стилю");
        expect(dispatched[1]?.text).toContain(
          "- src/zcl_helper.clas.abap:15: Добавьте doc-комментарий",
        );

        expect(dispatched[2]?.text).toContain(
          "Ревью [PR#166](sap://pr/166): оставлен комментарий.",
        );
        expect(dispatched[2]?.text).toContain("Без review id");
        expect(dispatched[2]?.text).toContain("- src/zcl_x.clas.abap:3: Переименуйте lv_a");

        reactor.dispose();
      }),
  );

  it.effect(
    "deduplicates needs_attention wake-ups by (prId, jobId, errorCode) and drops stale STALE_SOURCE (#174)",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-sap-174");
        const projectId = ProjectId.make("proj-sap-174");
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const dispatched: Array<{ readonly text: string }> = [];
        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) listener(event);
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            listPrs: vi.fn(async () => ({
              prs: [
                {
                  id: "pr-174",
                  number: 5,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-174",
                  worktreePath: "/worktrees/sap-174",
                  profileId: "dev",
                  baseEnv: "DEV" as const,
                  title: "PR #5",
                  state: "open" as const,
                  headCommitOid: "c1",
                  commits: [
                    {
                      oid: "c1",
                      contentHash: "hash-c1",
                      additions: 1,
                      deletions: 0,
                      changedFiles: 1,
                    },
                  ],
                  checks: [],
                  createdAt: "2026-12-21T05:00:00.000Z",
                  updatedAt: "2026-12-21T05:00:00.000Z",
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
                dispatched.push(command as { readonly text: string });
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
                    branch: "feat/sap-174",
                    worktreePath: "/worktrees/sap-174",
                    archivedAt: null,
                    deletedAt: null,
                    pullRequests: [],
                  },
                ],
              } as never),
          },
          canonicalizePath: (rawPath) => rawPath.replace(/\/+$/u, ""),
        });

        yield* reactor.start();

        // 1. First failure: job-7bf846c1 / STALE_SOURCE -> emits 1 wake
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "needs_attention",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:00:10.000Z",
              mergeJob: {
                jobId: "job-7bf846c1",
                errorCode: "STALE_SOURCE",
                errorMessage: "ETag mismatch",
              },
            },
          } as never,
        });
        // 2. Duplicate replay with newer updatedAt -> MUST be deduplicated by (prId, jobId, errorCode)
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "needs_attention",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:00:15.000Z",
              mergeJob: {
                jobId: "job-7bf846c1",
                errorCode: "STALE_SOURCE",
                errorMessage: "ETag mismatch",
              },
            },
          } as never,
        });
        // 3. Bounce open -> needs_attention with SAME (prId, jobId, errorCode) -> still deduplicated!
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "open",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "open",
              updatedAt: "2026-12-21T10:00:16.000Z",
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "needs_attention",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:00:17.000Z",
              mergeJob: {
                jobId: "job-7bf846c1",
                errorCode: "STALE_SOURCE",
                errorMessage: "ETag mismatch",
              },
            },
          } as never,
        });
        // 4. New job & new errorCode while in needs_attention -> emits 2nd wake
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "needs_attention",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:01:00.000Z",
              mergeJob: {
                jobId: "job-9c406bbe",
                errorCode: "SYNTAX_CHECK_FAILED",
                errorMessage: "Missing ENDCLASS",
              },
            },
          } as never,
        });
        // 5. Late stale STALE_SOURCE from earlier timestamp -> MUST be suppressed
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174",
            prNumber: 5,
            state: "needs_attention",
            pr: {
              id: "pr-174",
              number: 5,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:00:20.000Z",
              mergeJob: {
                jobId: "job-stale-late",
                errorCode: "STALE_SOURCE",
                errorMessage: "Stale ETag mismatch",
              },
            },
          } as never,
        });

        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(2);
        expect(dispatched[0]?.text).toContain("ETag mismatch");
        expect(dispatched[1]?.text).toContain("Missing ENDCLASS");

        // 6. First live sighting of an unseen PR in needs_attention seeds dedup so open -> needs_attention bounce does not wake
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174-unseen",
            prNumber: 9,
            state: "needs_attention",
            pr: {
              id: "pr-174-unseen",
              number: 9,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:02:00.000Z",
              mergeJob: { jobId: "job-seed-1", errorCode: "STALE_SOURCE", errorMessage: "Seeded" },
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174-unseen",
            prNumber: 9,
            state: "open",
            pr: {
              id: "pr-174-unseen",
              number: 9,
              worktreePath: "/worktrees/sap-174",
              state: "open",
              updatedAt: "2026-12-21T10:02:05.000Z",
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-174-unseen",
            prNumber: 9,
            state: "needs_attention",
            pr: {
              id: "pr-174-unseen",
              number: 9,
              worktreePath: "/worktrees/sap-174",
              state: "needs_attention",
              updatedAt: "2026-12-21T10:02:10.000Z",
              mergeJob: { jobId: "job-seed-1", errorCode: "STALE_SOURCE", errorMessage: "Seeded" },
            },
          } as never,
        });
        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(2);

        reactor.dispose();
      }),
  );

  it.effect(
    "formats needs_attention wake with compact ABAP errorMessage, strips HTTP prefix, truncates >320 chars, avoids double dots, and keeps (jobId, errorCode) dedup (#292)",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-sap-292");
        const projectId = ProjectId.make("proj-sap-292");
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const dispatched: Array<{ readonly text: string }> = [];
        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) listener(event);
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            listPrs: vi.fn(async () => ({
              prs: [
                {
                  id: "pr-292",
                  number: 42,
                  repository: "sap-pr/dev",
                  workspaceId: "ws-292",
                  worktreePath: "/worktrees/sap-292",
                  profileId: "dev",
                  baseEnv: "DEV" as const,
                  title: "Fix pricing",
                  state: "open" as const,
                  headCommitOid: "c1",
                  commits: [
                    {
                      oid: "c1",
                      contentHash: "hash-c1",
                      additions: 1,
                      deletions: 0,
                      changedFiles: 1,
                    },
                  ],
                  checks: [],
                  createdAt: "2026-12-21T05:00:00.000Z",
                  updatedAt: "2026-12-21T05:00:00.000Z",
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
                dispatched.push(command as { readonly text: string });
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
                    branch: "feat/sap-292",
                    worktreePath: "/worktrees/sap-292",
                    archivedAt: null,
                    deletedAt: null,
                    pullRequests: [],
                  },
                ],
              } as never),
          },
          canonicalizePath: (rawPath) => rawPath.replace(/\/+$/u, ""),
        });

        yield* reactor.start();

        // 1. HTTP_409 with duplicated REST prefix, newlines, and trailing period
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-292",
            prNumber: 42,
            state: "needs_attention",
            jobId: "job-409-1",
            errorCode: "HTTP_409",
            errorMessage:
              "SAP REST request returned HTTP 409:\n  Include ZCL_PRICING===CM001, line 18:\n  Field LV_TOTAL is unknown.",
            pr: {
              id: "pr-292",
              number: 42,
              worktreePath: "/worktrees/sap-292",
              title: "Fix pricing",
              state: "needs_attention",
              updatedAt: "2026-12-21T11:00:00.000Z",
            },
          } as never,
        });

        // 2. Same (prId, jobId, errorCode) with slightly different errorMessage MUST still deduplicate
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-292",
            prNumber: 42,
            state: "needs_attention",
            jobId: "job-409-1",
            errorCode: "HTTP_409",
            errorMessage: "Different wording for same job",
            pr: {
              id: "pr-292",
              number: 42,
              worktreePath: "/worktrees/sap-292",
              title: "Fix pricing",
              state: "needs_attention",
              updatedAt: "2026-12-21T11:00:05.000Z",
            },
          } as never,
        });

        // 3. Long errorMessage (>320 chars) from pr.errors[0].message -> truncated with "…" and no trailing dot
        const longError = `Syntax error in ZCL_PRICING: ${"A".repeat(350)}`;
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-292",
            prNumber: 42,
            state: "needs_attention",
            pr: {
              id: "pr-292",
              number: 42,
              worktreePath: "/worktrees/sap-292",
              title: "Fix pricing",
              state: "needs_attention",
              updatedAt: "2026-12-21T11:01:00.000Z",
              lastMergeJob: {
                jobId: "job-409-2",
                errorCode: "HTTP_409",
              },
              errors: [{ message: longError }],
            },
          } as never,
        });

        // 4. errorMessage equal to errorCode -> no "HTTP_409 — HTTP_409" duplication
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-292",
            prNumber: 42,
            state: "needs_attention",
            pr: {
              id: "pr-292",
              number: 42,
              worktreePath: "/worktrees/sap-292",
              title: "Fix pricing",
              state: "needs_attention",
              updatedAt: "2026-12-21T11:02:00.000Z",
              mergeJob: {
                jobId: "job-409-3",
                errorCode: "HTTP_409",
                errorMessage: "HTTP_409",
              },
            },
          } as never,
        });

        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(3);
        expect(dispatched[0]?.text).toBe(
          "SAP [PR#42](sap://pr/42) «Fix pricing» требует внимания: HTTP_409 — Include ZCL_PRICING===CM001, line 18: Field LV_TOTAL is unknown.",
        );
        expect(dispatched[1]?.text).toMatch(
          /^SAP \[PR#42\]\(sap:\/\/pr\/42\) «Fix pricing» требует внимания: HTTP_409 — Syntax error in ZCL_PRICING: A+…$/u,
        );
        expect(dispatched[1]?.text.endsWith("….")).toBe(false);
        const extractedMsg = dispatched[1]?.text.split("HTTP_409 — ")[1] ?? "";
        expect(extractedMsg.length).toBeLessThanOrEqual(320);
        expect(dispatched[2]?.text).toBe(
          "SAP [PR#42](sap://pr/42) «Fix pricing» требует внимания: HTTP_409.",
        );

        reactor.dispose();
      }),
  );

  it.effect(
    "suppresses self-wake on closed PR when actorKind is 'agent' while still waking on 'user' or undefined (#294)",
    () =>
      Effect.gen(function* () {
        const dispatched: Array<{ readonly threadId: string; readonly text: string }> = [];
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) {
            listener(event);
          }
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            subscribePrEvents: (listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
            listPrs: async () =>
              ({
                prs: [
                  {
                    id: "pr-294-agent",
                    number: 101,
                    workspaceId: "ws-294",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-294",
                    title: "Agent closed PR",
                    state: "open" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                  {
                    id: "pr-294-user",
                    number: 102,
                    workspaceId: "ws-294",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-294",
                    title: "User closed PR",
                    state: "open" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                  {
                    id: "pr-294-legacy",
                    number: 103,
                    workspaceId: "ws-294",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-294",
                    title: "Legacy closed PR",
                    state: "open" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                ],
              }) as never,
          },
          orchestrator: {
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "message.dispatch") {
                  dispatched.push({ threadId: command.threadId, text: command.text });
                }
                return {} as never;
              }),
          },
          projections: {
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [
                  {
                    id: ThreadId.make("thread-294"),
                    worktreePath: "/worktrees/sap-294",
                    branch: "t3/sap-294",
                    deletedAt: null,
                    archivedAt: null,
                    pullRequests: [],
                  },
                ],
              } as never),
          },
          canonicalizePath: (raw) => raw.replace(/\/+$/u, ""),
        });

        yield* reactor.start();

        // 1. Agent closes its own PR -> 0 wakes, and internal state is updated to "closed".
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-294-agent",
            prNumber: 101,
            state: "closed",
            actorKind: "agent",
            reason: "Superseded by new PR",
            pr: {
              id: "pr-294-agent",
              number: 101,
              worktreePath: "/worktrees/sap-294",
              title: "Agent closed PR",
              state: "closed",
              updatedAt: "2026-12-25T10:01:00.000Z",
            },
          } as never,
        });
        // Follow-up replay without actorKind must also produce 0 wakes because lastStateByPrId is already "closed".
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-294-agent",
            prNumber: 101,
            state: "closed",
            pr: {
              id: "pr-294-agent",
              number: 101,
              worktreePath: "/worktrees/sap-294",
              title: "Agent closed PR",
              state: "closed",
              updatedAt: "2026-12-25T10:01:05.000Z",
            },
          } as never,
        });

        // 2. User closes PR -> wake IS sent.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-294-user",
            prNumber: 102,
            state: "closed",
            actorKind: "user",
            reason: "Not needed",
            pr: {
              id: "pr-294-user",
              number: 102,
              worktreePath: "/worktrees/sap-294",
              title: "User closed PR",
              state: "closed",
              updatedAt: "2026-12-25T10:02:00.000Z",
            },
          } as never,
        });

        // 3. Legacy event without actorKind (undefined) -> wake IS sent.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-294-legacy",
            prNumber: 103,
            state: "closed",
            pr: {
              id: "pr-294-legacy",
              number: 103,
              worktreePath: "/worktrees/sap-294",
              title: "Legacy closed PR",
              state: "closed",
              updatedAt: "2026-12-25T10:03:00.000Z",
            },
          } as never,
        });

        yield* Effect.promise(() => reactor.drain());

        expect(dispatched).toHaveLength(2);
        expect(dispatched[0]?.text).toBe(
          "SAP [PR#102](sap://pr/102) «User closed PR» закрыт без публикации: Not needed.",
        );
        expect(dispatched[1]?.text).toBe(
          "SAP [PR#103](sap://pr/103) «Legacy closed PR» закрыт без публикации.",
        );

        reactor.dispose();
      }),
  );

  it.effect(
    "never emits checks_failed wake for closed or merged PRs including delayed stateless events (#305)",
    () =>
      Effect.gen(function* () {
        const dispatched: Array<{ readonly threadId: string; readonly text: string }> = [];
        const listeners = new Set<(event: SapPrBridgeEvent) => void>();
        const emit = (event: SapPrBridgeEvent) => {
          for (const listener of listeners) {
            listener(event);
          }
        };

        const reactor = createSapPrAgentWakeReactor({
          prBridge: {
            subscribePrEvents: (listener) => {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
            listPrs: async () =>
              ({
                prs: [
                  {
                    id: "pr-305-closed",
                    number: 201,
                    workspaceId: "ws-305",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-305",
                    title: "Closed PR",
                    state: "closed" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                  {
                    id: "pr-305-merged",
                    number: 202,
                    workspaceId: "ws-305",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-305",
                    title: "Merged PR",
                    state: "merged" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                  {
                    id: "pr-305-open",
                    number: 203,
                    workspaceId: "ws-305",
                    profileId: "dev",
                    baseEnv: "DEV" as const,
                    worktreePath: "/worktrees/sap-305",
                    title: "Open PR",
                    state: "open" as const,
                    commits: [],
                    createdAt: "2026-12-25T10:00:00.000Z",
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                ],
              }) as never,
          },
          orchestrator: {
            dispatch: (command) =>
              Effect.sync(() => {
                if (command.type === "message.dispatch") {
                  dispatched.push({ threadId: command.threadId, text: command.text });
                }
                return {} as never;
              }),
          },
          projections: {
            getShellSnapshot: () =>
              Effect.succeed({
                threads: [
                  {
                    id: ThreadId.make("thread-305"),
                    worktreePath: "/worktrees/sap-305",
                    branch: "t3/sap-305",
                    deletedAt: null,
                    archivedAt: null,
                    pullRequests: [],
                  },
                ],
              } as never),
          },
          canonicalizePath: (raw) => raw.replace(/\/+$/u, ""),
        });

        yield* reactor.start();

        const failedCheck = {
          id: "check-post-atc",
          name: "Post-publish ATC",
          kind: "postAtc",
          required: true,
          status: "failure",
          summary: "P1 finding",
        };

        // 1. Closed PR with explicit state="closed" + failing check -> 0 wakes.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-305-closed",
            prNumber: 201,
            state: "closed",
            pr: {
              id: "pr-305-closed",
              number: 201,
              worktreePath: "/worktrees/sap-305",
              title: "Closed PR",
              state: "closed",
              headCommitOid: "commit-closed-1",
              checks: [failedCheck],
              updatedAt: "2026-12-25T10:01:00.000Z",
            },
          } as never,
        });

        // 2. Closed PR with omitted state (resolved via lastStateByPrId) + failing check -> 0 wakes.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-305-closed",
            prNumber: 201,
            pr: {
              id: "pr-305-closed",
              number: 201,
              worktreePath: "/worktrees/sap-305",
              title: "Closed PR",
              headCommitOid: "commit-closed-2",
              checks: [failedCheck],
              updatedAt: "2026-12-25T10:01:05.000Z",
            },
          } as never,
        });

        // 3. Merged PR with explicit state="merged" and omitted state + failing check -> 0 wakes.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-305-merged",
            prNumber: 202,
            state: "merged",
            pr: {
              id: "pr-305-merged",
              number: 202,
              worktreePath: "/worktrees/sap-305",
              title: "Merged PR",
              state: "merged",
              headCommitOid: "commit-merged-1",
              checks: [failedCheck],
              updatedAt: "2026-12-25T10:02:00.000Z",
            },
          } as never,
        });
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-305-merged",
            prNumber: 202,
            pr: {
              id: "pr-305-merged",
              number: 202,
              worktreePath: "/worktrees/sap-305",
              title: "Merged PR",
              headCommitOid: "commit-merged-2",
              checks: [failedCheck],
              updatedAt: "2026-12-25T10:02:05.000Z",
            },
          } as never,
        });

        // 4. Positive control: open PR with the same failing check DOES wake the agent.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-305-open",
            prNumber: 203,
            state: "open",
            pr: {
              id: "pr-305-open",
              number: 203,
              worktreePath: "/worktrees/sap-305",
              title: "Open PR",
              state: "open",
              headCommitOid: "commit-open-1",
              checks: [failedCheck],
              updatedAt: "2026-12-25T10:03:00.000Z",
            },
          } as never,
        });

        yield* Effect.promise(() => reactor.drain());

        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]?.text).toContain("[PR#203](sap://pr/203)");
        expect(dispatched[0]?.text).toContain("Post-publish ATC");

        reactor.dispose();
      }),
  );
});
