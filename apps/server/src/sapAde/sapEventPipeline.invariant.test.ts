// oxlint-disable effecttsgo/node-builtin-import -- Temporary git repository fixture for baseline invariant test.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { it } from "@effect/vitest";
import type { SapPrBridgeEvent } from "@sap-ade/t3-adapter";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { resolveLinkedPullRequest } from "../mcp/linkedPullRequest.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PullRequestWatchReactor from "../orchestration-v2/PullRequestWatchReactor.ts";
import { applySapCheckpointBaselines } from "./sapCheckpointBaseline.ts";
import { createSapPrAgentWakeReactor } from "./SapPrAgentWakeReactor.ts";
import {
  buildSettleTodoListSqlStatements,
  isTerminalRunStatusForTodoSettle,
  settleTodoListsInProjection,
} from "./sapTodoListSettle.ts";

interface DispatchedTurn {
  readonly commandId: string;
  readonly messageId: string;
  readonly threadId: string;
  readonly text: string;
  readonly createdBy?: string;
  readonly creationSource?: string;
}

describe("SAP event pipeline invariants (#160, #155, #148)", () => {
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
                  commits: [
                    {
                      oid: "oid-old",
                      contentHash: "hash-oid-old",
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
                  commits: [
                    {
                      oid: "commit-1",
                      contentHash: "hash-commit-1",
                      additions: 1,
                      deletions: 0,
                      changedFiles: 1,
                    },
                  ],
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

  it("re-baselines sap_checkout git commits and omits internal .sap-ade paths (#181)", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-baseline-"));
    const git = (...args: string[]) => {
      const res = NodeChildProcess.spawnSync("git", args, { cwd: tmpDir, encoding: "utf8" });
      if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
      return res.stdout.trim();
    };
    try {
      git("init", "-b", "main");
      git("config", "user.name", "Test User");
      git("config", "user.email", "test@example.com");
      git("config", "commit.gpgsign", "false");
      NodeFS.writeFileSync(NodePath.join(tmpDir, "README.md"), "base\n");
      git("add", "README.md");
      git("commit", "-m", "base");
      const h0 = git("rev-parse", "HEAD");

      const srcDir = NodePath.join(tmpDir, "src");
      NodeFS.mkdirSync(srcDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(srcDir, "zcl_unmodified.clas.abap"), "u1\n".repeat(7_772));
      NodeFS.writeFileSync(NodePath.join(srcDir, "zcl_edited.clas.abap"), "line1\nline2\nline3\n");
      git("add", "src");
      git("commit", "-m", "Выгружено из SAP: ZCL_DEMO");

      NodeFS.writeFileSync(
        NodePath.join(srcDir, "zcl_edited.clas.abap"),
        "line1\nline2-changed\nline3\nline4\n",
      );
      NodeFS.writeFileSync(NodePath.join(srcDir, "zcl_new.clas.abap"), "new\n");
      git("add", "src");
      git("commit", "-m", "agent change");
      const h2 = git("rev-parse", "HEAD");

      const adjusted = applySapCheckpointBaselines(
        tmpDir,
        [
          { path: ".sap-ade/context/spilled.json", additions: 500, deletions: 0 },
          { path: "src/zcl_unmodified.clas.abap", additions: 7_772, deletions: 0 },
          { path: "src/zcl_edited.clas.abap", additions: 4, deletions: 0 },
          { path: "src/zcl_new.clas.abap", additions: 1, deletions: 0 },
        ],
        { fromCheckpointRef: h0, toCheckpointRef: h2 },
      );
      expect(adjusted).toEqual([
        { path: "src/zcl_edited.clas.abap", additions: 2, deletions: 1 },
        { path: "src/zcl_new.clas.abap", additions: 1, deletions: 0 },
      ]);

      const withoutRefs = applySapCheckpointBaselines(
        tmpDir,
        [
          { path: ".sap-ade/context/spilled.json", additions: 500, deletions: 0 },
          { path: "src/zcl_unmodified.clas.abap", additions: 7_772, deletions: 0 },
        ],
        { historical: true },
      );
      expect(withoutRefs).toEqual([
        { path: "src/zcl_unmodified.clas.abap", additions: 7_772, deletions: 0 },
      ]);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("projects linkedPullRequest with priority and executes todo_list settle SQL and projection (#181)", () => {
    const projectId = ProjectId.make("proj-181");
    expect(
      resolveLinkedPullRequest({ projectId, linkedPullRequest: null, pullRequests: [] }),
    ).toBeNull();
    expect(
      resolveLinkedPullRequest({
        projectId,
        linkedPullRequest: null,
        pullRequests: [
          {
            host: "sap-pr.local",
            repository: "sap-pr/dev",
            number: 5,
            url: "https://sap-pr.local/sap-pr/dev/pull/5",
            source: "stack-dismissed",
            linkedAt: "2026-12-21T03:00:00.000Z",
            snapshot: null,
          } as never,
          {
            host: "sap-pr.local",
            repository: "sap-pr/dev",
            number: 6,
            url: "https://sap-pr.local/sap-pr/dev/pull/6",
            source: "created",
            linkedAt: "2026-12-21T02:00:00.000Z",
            snapshot: { state: "merged", updatedAt: "2026-12-21T04:00:00.000Z" },
          } as never,
          {
            host: "sap-pr.local",
            repository: "sap-pr/dev",
            number: 7,
            url: "https://sap-pr.local/sap-pr/dev/pull/7",
            source: "created",
            linkedAt: "2026-12-21T01:00:00.000Z",
            snapshot: { state: "open", updatedAt: "2026-12-21T01:00:00.000Z" },
          } as never,
        ],
      }),
    ).toEqual({
      projectId,
      repository: "sap-pr/dev",
      number: 7,
      url: "https://sap-pr.local/sap-pr/dev/pull/7",
    });

    expect(isTerminalRunStatusForTodoSettle("completed")).toBe(true);
    expect(isTerminalRunStatusForTodoSettle("interrupted")).toBe(true);
    expect(isTerminalRunStatusForTodoSettle("running")).toBe(false);

    const threadId = ThreadId.make("thread-181");
    const runId = RunId.make("run-181");
    const otherRunId = RunId.make("run-182");
    const projected = settleTodoListsInProjection(
      {
        plans: [
          {
            id: "plan-1",
            threadId,
            runId,
            nodeId: "node-1",
            kind: "todo_list",
            status: "active",
            steps: [
              { id: "s1", text: "Done", status: "completed" },
              { id: "s2", text: "Running", status: "running" },
            ],
          },
          {
            id: "plan-handed-off",
            threadId,
            runId,
            reportedByRunId: otherRunId,
            nodeId: "node-1",
            kind: "todo_list",
            status: "active",
            steps: [{ id: "s3", text: "Other run active", status: "running" }],
          },
        ] as never,
        turnItems: [
          {
            id: "item-1",
            threadId,
            runId,
            type: "todo_list",
            status: "running",
            steps: [
              { id: "s1", text: "Done", status: "completed" },
              { id: "s2", text: "Running", status: "running" },
            ],
          },
        ] as never,
      },
      runId,
    );
    expect(
      (projected.plans[0] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
    ).toEqual(["completed", "pending"]);
    expect(
      (projected.plans[1] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
    ).toEqual(["running"]);
    expect((projected.turnItems[0] as { status: string }).status).toBe("idle");
    expect(
      (projected.turnItems[0] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
    ).toEqual(["completed", "pending"]);

    const db = new NodeSqlite.DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE orchestration_v2_projection_turn_items (
          thread_id TEXT, run_id TEXT, type TEXT, status TEXT, payload_json TEXT
        );
        CREATE TABLE orchestration_v2_projection_plans (
          thread_id TEXT, run_id TEXT, kind TEXT, payload_json TEXT
        );
      `);
      db.prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'todo_list', 'running', ?)",
      ).run(
        threadId,
        runId,
        JSON.stringify({
          status: "running",
          steps: [
            { id: "s1", text: "Done", status: "completed" },
            { id: "s2", text: "Running", status: "running" },
          ],
        }),
      );
      db.prepare("INSERT INTO orchestration_v2_projection_plans VALUES (?, ?, 'todo_list', ?)").run(
        threadId,
        runId,
        JSON.stringify({
          steps: [
            { id: "s1", text: "Done", status: "completed" },
            { id: "s2", text: "Running", status: "running" },
          ],
        }),
      );
      db.prepare("INSERT INTO orchestration_v2_projection_plans VALUES (?, ?, 'todo_list', ?)").run(
        threadId,
        runId,
        JSON.stringify({
          reportedByRunId: otherRunId,
          steps: [{ id: "s3", text: "Later run", status: "running" }],
        }),
      );

      const compileSql = (
        strings: TemplateStringsArray,
        ...params: unknown[]
      ): { readonly sql: string; readonly params: unknown[] } => {
        let sqlText = strings[0] ?? "";
        const flatParams: unknown[] = [];
        for (let i = 0; i < params.length; i += 1) {
          const param = params[i] as {
            readonly sql?: string;
            readonly params?: unknown[];
            readonly __literal?: string;
          };
          if (param && typeof param === "object" && typeof param.__literal === "string") {
            sqlText += param.__literal;
          } else if (param && typeof param === "object" && typeof param.sql === "string") {
            sqlText += param.sql;
            flatParams.push(...(param.params ?? []));
          } else {
            sqlText += "?";
            flatParams.push(param);
          }
          sqlText += strings[i + 1] ?? "";
        }
        return { sql: sqlText, params: flatParams };
      };
      const fakeSql = Object.assign(compileSql, {
        literal: (value: string) => ({ __literal: value }),
      });
      const statements = buildSettleTodoListSqlStatements(
        fakeSql as never,
        threadId,
        runId,
      ) as unknown as ReadonlyArray<{
        readonly sql: string;
        readonly params: unknown[];
      }>;
      for (const stmt of statements) {
        db.prepare(stmt.sql).run(...(stmt.params as NodeSqlite.SQLInputValue[]));
      }

      const itemRow = db
        .prepare("SELECT status, payload_json FROM orchestration_v2_projection_turn_items")
        .get() as { status: string; payload_json: string };
      expect(itemRow.status).toBe("idle");
      expect(JSON.parse(itemRow.payload_json)).toEqual({
        status: "idle",
        steps: [
          { id: "s1", text: "Done", status: "completed" },
          { id: "s2", text: "Running", status: "pending" },
        ],
      });

      const planRows = db
        .prepare("SELECT payload_json FROM orchestration_v2_projection_plans")
        .all() as Array<{ payload_json: string }>;
      expect(JSON.parse(planRows[0]!.payload_json)).toEqual({
        steps: [
          { id: "s1", text: "Done", status: "completed" },
          { id: "s2", text: "Running", status: "pending" },
        ],
      });
      expect(JSON.parse(planRows[1]!.payload_json)).toEqual({
        reportedByRunId: otherRunId,
        steps: [{ id: "s3", text: "Later run", status: "running" }],
      });
    } finally {
      db.close();
    }
  });
});
