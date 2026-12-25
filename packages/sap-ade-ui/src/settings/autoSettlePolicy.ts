// oxlint-disable effecttsgo/global-date -- Auto-settle undo records use wall-clock timestamps in the browser/host coordinator.
import type { SapEnvironment } from "../core/models";

export type SapAutoSettleTrigger = "off" | "after_test" | "after_prod";
export type SapAutoSettleAction = "settle" | "settle_archive";
export type AutoSettleThreadStatus = "open" | "settled" | "archived";
export type AutoSettleAgentState =
  | "idle"
  | "running"
  | "starting"
  | "waiting"
  | "completed"
  | "error";

export interface AutoSettlePolicyConfig {
  readonly trigger: SapAutoSettleTrigger;
  readonly action: SapAutoSettleAction;
}

export interface AutoSettleStmsStage {
  readonly env: SapEnvironment;
  readonly state: "ok" | "warning" | "error" | "pending";
  readonly rc: number | null;
  readonly importedAt?: string | null | undefined;
  readonly available?: boolean | undefined;
  readonly capabilityBlocked?: boolean | undefined;
}

export interface AutoSettleThreadSnapshot {
  readonly threadId: string;
  readonly groupId?: string | null | undefined;
  readonly trkorr?: string | null | undefined;
  readonly agentState: AutoSettleAgentState;
  readonly pendingApprovals: number;
  readonly dirtyWorktree: boolean;
  readonly worktreePath?: string | null | undefined;
  readonly status?: AutoSettleThreadStatus | undefined;
}

export type AutoSettleBlockReason =
  | "trigger_off"
  | "no_threads"
  | "stms_not_reached"
  | "stms_rc_exceeded"
  | "agent_active"
  | "pending_approvals"
  | "dirty_worktree";

export type AutoSettleTargetEnv = "TEST" | "PRD";

export interface AutoSettleTriggerCheck {
  readonly satisfied: boolean;
  readonly targetEnv: AutoSettleTargetEnv | null;
  readonly rc: number | null;
  readonly reason?: "trigger_off" | "stms_not_reached" | "stms_rc_exceeded" | undefined;
}

export type AutoSettleDecision =
  | {
      readonly eligible: true;
      readonly blocked: false;
      readonly action: SapAutoSettleAction;
      readonly targetEnv: AutoSettleTargetEnv;
      readonly rc: number;
      readonly groupId: string | null;
      readonly trkorr: string | null;
      readonly threadIds: readonly string[];
      readonly threads: readonly AutoSettleThreadSnapshot[];
    }
  | {
      readonly eligible: false;
      readonly blocked: true;
      readonly reasons: readonly AutoSettleBlockReason[];
      readonly blockingThreadIds: readonly string[];
      readonly details: readonly string[];
    };

export interface AutoSettleUndoEntry {
  readonly threadId: string;
  readonly previousStatus: AutoSettleThreadStatus;
  readonly nextStatus: Exclude<AutoSettleThreadStatus, "open">;
  readonly worktreePath: string | null;
}

export interface AutoSettleUndoRecord {
  readonly token: string;
  readonly executedAt: string;
  readonly action: SapAutoSettleAction;
  readonly targetEnv: AutoSettleTargetEnv;
  readonly rc: number;
  readonly groupId: string | null;
  readonly trkorr: string | null;
  readonly entries: readonly AutoSettleUndoEntry[];
  readonly undoneAt: string | null;
}

export interface AutoSettleUndoResult {
  readonly ok: boolean;
  readonly restoredThreadIds: readonly string[];
  readonly reason?: "not_found" | "already_undone" | undefined;
}

const ACTIVE_AGENT_STATES: ReadonlySet<AutoSettleAgentState> = new Set([
  "running",
  "starting",
  "waiting",
]);

export const MAX_AUTO_SETTLE_RC = 4;

export function isAgentActiveForAutoSettle(state: AutoSettleAgentState): boolean {
  return ACTIVE_AGENT_STATES.has(state);
}

export function evaluateAutoSettleStmsTrigger(
  trigger: SapAutoSettleTrigger,
  route: readonly AutoSettleStmsStage[],
): AutoSettleTriggerCheck {
  if (trigger === "off") {
    return { satisfied: false, targetEnv: null, rc: null, reason: "trigger_off" };
  }
  const targetEnv: AutoSettleTargetEnv = trigger === "after_prod" ? "PRD" : "TEST";
  const stage = route.find((item) => item.env === targetEnv);
  if (!stage || stage.available === false || stage.capabilityBlocked === true) {
    return { satisfied: false, targetEnv, rc: null, reason: "stms_not_reached" };
  }
  if (stage.rc === null || !Number.isFinite(stage.rc)) {
    return { satisfied: false, targetEnv, rc: null, reason: "stms_not_reached" };
  }
  if (stage.rc > MAX_AUTO_SETTLE_RC || stage.state === "error") {
    return { satisfied: false, targetEnv, rc: stage.rc, reason: "stms_rc_exceeded" };
  }
  return { satisfied: true, targetEnv, rc: stage.rc };
}

export function evaluateAutoSettleForGroup(
  config: AutoSettlePolicyConfig,
  threads: readonly AutoSettleThreadSnapshot[],
  route: readonly AutoSettleStmsStage[],
): AutoSettleDecision {
  const triggerCheck = evaluateAutoSettleStmsTrigger(config.trigger, route);
  if (!triggerCheck.satisfied || triggerCheck.targetEnv === null || triggerCheck.rc === null) {
    const reason = triggerCheck.reason ?? "stms_not_reached";
    const envLabel = triggerCheck.targetEnv === "PRD" ? "PRD" : "TEST";
    const detail =
      reason === "trigger_off"
        ? "Автозавершение отключено в настройках."
        : reason === "stms_rc_exceeded"
          ? `Импорт в ${envLabel} завершился с RC ${triggerCheck.rc ?? "?"} (> ${MAX_AUTO_SETTLE_RC}).`
          : `Запрос CTS ещё не перенесён в ${envLabel}.`;
    return {
      eligible: false,
      blocked: true,
      reasons: [reason],
      blockingThreadIds: [],
      details: [detail],
    };
  }

  const openThreads = threads.filter((thread) => (thread.status ?? "open") === "open");
  if (openThreads.length === 0) {
    return {
      eligible: false,
      blocked: true,
      reasons: ["no_threads"],
      blockingThreadIds: [],
      details: ["Нет открытых тредов для автозавершения."],
    };
  }

  const reasons = new Set<AutoSettleBlockReason>();
  const blockingThreadIds = new Set<string>();
  const details: string[] = [];

  for (const thread of openThreads) {
    if (isAgentActiveForAutoSettle(thread.agentState)) {
      reasons.add("agent_active");
      blockingThreadIds.add(thread.threadId);
      details.push(`В треде ${thread.threadId} активен агент (${thread.agentState}).`);
    }
    if (thread.pendingApprovals > 0) {
      reasons.add("pending_approvals");
      blockingThreadIds.add(thread.threadId);
      details.push(
        `В треде ${thread.threadId} есть неподтверждённые публикации (${thread.pendingApprovals}).`,
      );
    }
    if (thread.dirtyWorktree) {
      reasons.add("dirty_worktree");
      blockingThreadIds.add(thread.threadId);
      details.push(`В треде ${thread.threadId} есть незакоммиченные локальные правки.`);
    }
  }

  if (reasons.size > 0) {
    return {
      eligible: false,
      blocked: true,
      reasons: [...reasons],
      blockingThreadIds: [...blockingThreadIds],
      details,
    };
  }

  const groupIds = new Set(
    openThreads
      .map((thread) => thread.groupId?.trim())
      .filter((value): value is string => Boolean(value)),
  );
  const trkorrs = new Set(
    openThreads
      .map((thread) => thread.trkorr?.trim().toUpperCase())
      .filter((value): value is string => Boolean(value)),
  );

  return {
    eligible: true,
    blocked: false,
    action: config.action,
    targetEnv: triggerCheck.targetEnv,
    rc: triggerCheck.rc,
    groupId: groupIds.size === 1 ? ([...groupIds][0] ?? null) : null,
    trkorr: trkorrs.size === 1 ? ([...trkorrs][0] ?? null) : null,
    threadIds: openThreads.map((thread) => thread.threadId),
    threads: openThreads,
  };
}

export function evaluateAutoSettleForThread(
  config: AutoSettlePolicyConfig,
  thread: AutoSettleThreadSnapshot,
  route: readonly AutoSettleStmsStage[],
): AutoSettleDecision {
  return evaluateAutoSettleForGroup(config, [thread], route);
}

export interface AutoSettleCoordinator {
  execute(
    decision: Extract<AutoSettleDecision, { readonly eligible: true }>,
    apply: (
      entries: readonly AutoSettleUndoEntry[],
      action: SapAutoSettleAction,
    ) => Promise<void> | void,
  ): Promise<AutoSettleUndoRecord>;
  undo(
    token: string,
    restore: (entries: readonly AutoSettleUndoEntry[]) => Promise<void> | void,
  ): Promise<AutoSettleUndoResult>;
  getUndoRecord(token: string): AutoSettleUndoRecord | null;
  listUndoRecords(): readonly AutoSettleUndoRecord[];
}

export function createAutoSettleCoordinator(options?: {
  readonly now?: (() => string) | undefined;
  readonly createToken?: (() => string) | undefined;
}): AutoSettleCoordinator {
  let sequence = 0;
  const now = options?.now ?? (() => new Date().toISOString());
  const createToken =
    options?.createToken ??
    (() => {
      sequence += 1;
      return `auto-settle-${Date.now().toString(36)}-${sequence}`;
    });
  const records = new Map<string, AutoSettleUndoRecord>();

  return {
    async execute(decision, apply) {
      const nextStatus: Exclude<AutoSettleThreadStatus, "open"> =
        decision.action === "settle_archive" ? "archived" : "settled";
      const entries: AutoSettleUndoEntry[] = decision.threads.map((thread) => ({
        threadId: thread.threadId,
        previousStatus: thread.status ?? "open",
        nextStatus,
        worktreePath: thread.worktreePath ?? null,
      }));
      await apply(entries, decision.action);
      const record: AutoSettleUndoRecord = {
        token: createToken(),
        executedAt: now(),
        action: decision.action,
        targetEnv: decision.targetEnv,
        rc: decision.rc,
        groupId: decision.groupId,
        trkorr: decision.trkorr,
        entries,
        undoneAt: null,
      };
      records.set(record.token, record);
      return record;
    },

    async undo(token, restore) {
      const record = records.get(token);
      if (!record) {
        return { ok: false, restoredThreadIds: [], reason: "not_found" };
      }
      if (record.undoneAt !== null) {
        return { ok: false, restoredThreadIds: [], reason: "already_undone" };
      }
      await restore(record.entries);
      records.set(token, { ...record, undoneAt: now() });
      return {
        ok: true,
        restoredThreadIds: record.entries.map((entry) => entry.threadId),
      };
    },

    getUndoRecord(token) {
      return records.get(token) ?? null;
    },

    listUndoRecords() {
      return [...records.values()];
    },
  };
}
