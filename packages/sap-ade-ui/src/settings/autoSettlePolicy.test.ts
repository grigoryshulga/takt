import { describe, expect, it } from "vite-plus/test";
import {
  createAutoSettleCoordinator,
  evaluateAutoSettleForGroup,
  evaluateAutoSettleForThread,
  evaluateAutoSettleStmsTrigger,
  type AutoSettleStmsStage,
  type AutoSettleThreadSnapshot,
} from "./autoSettlePolicy";

const cleanThread = (
  overrides: Partial<AutoSettleThreadSnapshot> = {},
): AutoSettleThreadSnapshot => ({
  threadId: "thread-1",
  groupId: "sap-ade_jira_LT-4821",
  trkorr: "DEVK900142",
  agentState: "idle",
  pendingApprovals: 0,
  dirtyWorktree: false,
  worktreePath: "/repos/erp/.worktrees/lt-4821",
  status: "open",
  ...overrides,
});

const testImportedRoute: readonly AutoSettleStmsStage[] = [
  { env: "DEV", state: "ok", rc: 0, importedAt: "2026-12-13T09:00:00Z", available: true },
  { env: "TEST", state: "warning", rc: 4, importedAt: "2026-12-13T10:00:00Z", available: true },
  { env: "PRD", state: "pending", rc: null, importedAt: null, available: true },
];

const prodImportedRoute: readonly AutoSettleStmsStage[] = [
  { env: "DEV", state: "ok", rc: 0, importedAt: "2026-12-13T09:00:00Z", available: true },
  { env: "TEST", state: "ok", rc: 0, importedAt: "2026-12-13T10:00:00Z", available: true },
  { env: "PRD", state: "ok", rc: 0, importedAt: "2026-12-13T11:00:00Z", available: true },
];

describe("autoSettlePolicy", () => {
  it("evaluates STMS triggers for off, after_test (RC <= 4), and after_prod (RC <= 4)", () => {
    expect(evaluateAutoSettleStmsTrigger("off", testImportedRoute)).toEqual({
      satisfied: false,
      targetEnv: null,
      rc: null,
      reason: "trigger_off",
    });

    expect(evaluateAutoSettleStmsTrigger("after_test", testImportedRoute)).toEqual({
      satisfied: true,
      targetEnv: "TEST",
      rc: 4,
    });

    expect(evaluateAutoSettleStmsTrigger("after_prod", testImportedRoute)).toEqual({
      satisfied: false,
      targetEnv: "PRD",
      rc: null,
      reason: "stms_not_reached",
    });

    expect(evaluateAutoSettleStmsTrigger("after_prod", prodImportedRoute)).toEqual({
      satisfied: true,
      targetEnv: "PRD",
      rc: 0,
    });

    expect(
      evaluateAutoSettleStmsTrigger("after_test", [
        { env: "TEST", state: "error", rc: 8, importedAt: "2026-12-13T10:00:00Z", available: true },
      ]),
    ).toEqual({
      satisfied: false,
      targetEnv: "TEST",
      rc: 8,
      reason: "stms_rc_exceeded",
    });

    expect(
      evaluateAutoSettleStmsTrigger("after_prod", [
        {
          env: "PRD",
          state: "ok",
          rc: 0,
          available: true,
          capabilityBlocked: true,
        },
      ]),
    ).toEqual({
      satisfied: false,
      targetEnv: "PRD",
      rc: null,
      reason: "stms_not_reached",
    });
  });

  it("blocks when an agent is active, pending approvals exist, or the worktree is dirty", () => {
    const config = { trigger: "after_test" as const, action: "settle_archive" as const };

    for (const activeState of ["running", "starting", "waiting"] as const) {
      const blockedAgent = evaluateAutoSettleForThread(
        config,
        cleanThread({ agentState: activeState }),
        testImportedRoute,
      );
      expect(blockedAgent.eligible).toBe(false);
      if (!blockedAgent.eligible) {
        expect(blockedAgent.reasons).toContain("agent_active");
        expect(blockedAgent.blockingThreadIds).toEqual(["thread-1"]);
      }
    }

    const blockedApprovals = evaluateAutoSettleForThread(
      config,
      cleanThread({ pendingApprovals: 2 }),
      testImportedRoute,
    );
    expect(blockedApprovals.eligible).toBe(false);
    if (!blockedApprovals.eligible) {
      expect(blockedApprovals.reasons).toContain("pending_approvals");
    }

    const blockedDirty = evaluateAutoSettleForThread(
      config,
      cleanThread({ dirtyWorktree: true }),
      testImportedRoute,
    );
    expect(blockedDirty.eligible).toBe(false);
    if (!blockedDirty.eligible) {
      expect(blockedDirty.reasons).toContain("dirty_worktree");
    }
  });

  it("aggregates safety invariants across every thread in a Thread Group", () => {
    const config = { trigger: "after_test" as const, action: "settle" as const };
    const blockedGroup = evaluateAutoSettleForGroup(
      config,
      [
        cleanThread({ threadId: "t-erp" }),
        cleanThread({ threadId: "t-ewm", dirtyWorktree: true, pendingApprovals: 1 }),
      ],
      testImportedRoute,
    );
    expect(blockedGroup.eligible).toBe(false);
    if (!blockedGroup.eligible) {
      expect(blockedGroup.reasons).toEqual(["pending_approvals", "dirty_worktree"]);
      expect(blockedGroup.blockingThreadIds).toEqual(["t-ewm"]);
    }

    const eligibleGroup = evaluateAutoSettleForGroup(
      config,
      [
        cleanThread({ threadId: "t-erp" }),
        cleanThread({ threadId: "t-ewm", agentState: "completed" }),
        cleanThread({ threadId: "t-old", status: "archived", dirtyWorktree: true }),
      ],
      testImportedRoute,
    );
    expect(eligibleGroup.eligible).toBe(true);
    if (eligibleGroup.eligible) {
      expect(eligibleGroup.threadIds).toEqual(["t-erp", "t-ewm"]);
      expect(eligibleGroup.action).toBe("settle");
      expect(eligibleGroup.groupId).toBe("sap-ade_jira_LT-4821");
      expect(eligibleGroup.trkorr).toBe("DEVK900142");
    }
  });

  it("executes settle/archive and restores prior thread statuses via Undo token once", async () => {
    const applied: Array<{ readonly threadId: string; readonly status: string }> = [];
    const restored: Array<{ readonly threadId: string; readonly status: string }> = [];
    const coordinator = createAutoSettleCoordinator({
      now: () => "2026-12-13T12:00:00.000Z",
      createToken: () => "undo-token-1",
    });

    const decision = evaluateAutoSettleForGroup(
      { trigger: "after_prod", action: "settle_archive" },
      [
        cleanThread({ threadId: "t-1", status: "open" }),
        cleanThread({ threadId: "t-2", status: "open" }),
      ],
      prodImportedRoute,
    );
    expect(decision.eligible).toBe(true);
    if (!decision.eligible) return;

    const record = await coordinator.execute(decision, (entries) => {
      for (const entry of entries) {
        applied.push({ threadId: entry.threadId, status: entry.nextStatus });
      }
    });
    expect(record.token).toBe("undo-token-1");
    expect(applied).toEqual([
      { threadId: "t-1", status: "archived" },
      { threadId: "t-2", status: "archived" },
    ]);

    const firstUndo = await coordinator.undo("undo-token-1", (entries) => {
      for (const entry of entries) {
        restored.push({ threadId: entry.threadId, status: entry.previousStatus });
      }
    });
    expect(firstUndo).toEqual({ ok: true, restoredThreadIds: ["t-1", "t-2"] });
    expect(restored).toEqual([
      { threadId: "t-1", status: "open" },
      { threadId: "t-2", status: "open" },
    ]);

    const secondUndo = await coordinator.undo("undo-token-1", () => {
      throw new Error("should not be called twice");
    });
    expect(secondUndo).toEqual({
      ok: false,
      restoredThreadIds: [],
      reason: "already_undone",
    });
  });
});
