import { it } from "@effect/vitest";
import type { SapPrBridgeEvent } from "@sap-ade/t3-adapter";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { createSapPrAgentWakeReactor } from "./SapPrAgentWakeReactor.ts";

const TID = ThreadId.make("thread-sap-155");
const PID = ProjectId.make("proj-sap-155");

function setup(initialPrs: ReadonlyArray<Record<string, unknown>> = []) {
  const listeners = new Set<(e: SapPrBridgeEvent) => void>();
  const dispatched: Array<{ readonly text: string; readonly threadId: string }> = [];
  const reactor = createSapPrAgentWakeReactor({
    prBridge: {
      listPrs: vi.fn(async () => ({ prs: initialPrs })) as unknown as Parameters<
        typeof createSapPrAgentWakeReactor
      >[0]["prBridge"]["listPrs"],
      subscribePrEvents: (l) => {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
    },
    orchestrator: {
      dispatch: (cmd: unknown) =>
        Effect.sync(() => {
          const c = cmd as { readonly text: string; readonly threadId: string };
          dispatched.push({ text: c.text, threadId: c.threadId });
        }),
    } as unknown as Orchestrator.OrchestratorV2["Service"],
    projections: {
      getShellSnapshot: () =>
        Effect.succeed({
          threads: [
            {
              id: TID,
              projectId: PID,
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/wt/sap",
              branch: "feat/sap",
              pullRequests: [{ host: "sap-pr.local", number: 4 }],
            },
          ],
        }),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"],
    canonicalizePath: (p) => p,
  });
  return {
    reactor,
    dispatched,
    emit: (e: SapPrBridgeEvent) => {
      for (const l of listeners) l(e);
    },
  };
}

describe("SapPrAgentWakeReactor", () => {
  it.effect(
    "hydrates without replaying old closed PRs, then emits deduped state_changed, checks_failed, and review_submitted wakes",
    () =>
      Effect.gen(function* () {
        const { reactor, dispatched, emit } = setup([
          {
            id: "pr-old",
            number: 99,
            state: "closed",
            worktreePath: "/wt/sap",
            headCommitOid: "old",
            checks: [{ id: "syntax", status: "failure", required: true }],
          },
          {
            id: "pr-4",
            number: 4,
            state: "open",
            worktreePath: "/wt/sap",
            title: "Pricing",
            headCommitOid: "sha1",
          },
        ]);
        yield* reactor.start();
        expect(dispatched).toEqual([]);

        // Failing required check wakes once per commit+check signature (legacy ATC ignored).
        const failEv = {
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-4",
            prNumber: 4,
            state: "open",
            pr: {
              id: "pr-4",
              number: 4,
              state: "open",
              worktreePath: "/wt/sap",
              headCommitOid: "sha1",
              checks: [
                {
                  id: "syntax",
                  name: "Syntax",
                  status: "failure",
                  required: true,
                  summary: "line 12",
                },
                { id: "atc_gate", name: "ATC", status: "failure", required: true },
              ],
            },
          },
        } as unknown as SapPrBridgeEvent;
        emit(failEv);
        emit(failEv);
        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0]?.text).toContain("Syntax (line 12)");
        expect(dispatched[0]?.text).not.toContain("ATC");

        // Review submitted wakes for request-changes/comment, ignores approve, dedupes by id.
        emit({
          topic: "sap.pr.reviewSubmitted",
          payload: { prId: "pr-4", prNumber: 4, verdict: "approve" },
        } as unknown as SapPrBridgeEvent);
        const revEv = {
          topic: "sap.pr.reviewSubmitted",
          payload: {
            prId: "pr-4",
            prNumber: 4,
            review: {
              id: "r1",
              verdict: "request-changes",
              body: "Fix null",
              comments: [{ path: "zcl.abap", line: 7, body: "check sy-subrc" }],
            },
          },
        } as unknown as SapPrBridgeEvent;
        emit(revEv);
        emit(revEv);
        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(2);
        expect(dispatched[1]?.text).toContain("запрошены правки");
        expect(dispatched[1]?.text).toContain("zcl.abap:7: check sy-subrc");

        // needs_attention with errorCode + errorMessage wakes with em-dash copy, ignores stale errors.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-4",
            prNumber: 4,
            state: "needs_attention",
            jobId: "j1",
            errorCode: "HTTP_500",
            errorMessage: "SAP REST request returned HTTP 500: Lock held",
            updatedAt: "2026-07-02T12:00:00Z",
          },
        } as unknown as SapPrBridgeEvent);
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-4",
            prNumber: 4,
            state: "needs_attention",
            jobId: "j0",
            errorCode: "STALE_SOURCE",
            updatedAt: "2026-07-02T11:00:00Z",
          },
        } as unknown as SapPrBridgeEvent);
        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(3);
        expect(dispatched[2]?.text).toContain("HTTP_500");
        expect(dispatched[2]?.text).toContain("Lock held");

        // Transition to merged wakes with transport number; agent-initiated close does not wake.
        emit({
          topic: "sap.pr.changed",
          payload: {
            prId: "pr-4",
            prNumber: 4,
            state: "merged",
            pr: {
              id: "pr-4",
              number: 4,
              state: "merged",
              resolvedTransport: "DEVK900123",
              updatedAt: "2026-07-02T13:00:00Z",
            },
          },
        } as unknown as SapPrBridgeEvent);
        yield* Effect.promise(() => reactor.drain());
        expect(dispatched).toHaveLength(4);
        expect(dispatched[3]?.text).toContain("DEVK900123");

        reactor.dispose();
      }),
  );
});
