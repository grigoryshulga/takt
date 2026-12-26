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
export type AutoSettleTargetEnv = "TEST" | "PRD";
export type AutoSettleBlockReason =
  | "trigger_off"
  | "no_threads"
  | "stms_not_reached"
  | "stms_rc_exceeded"
  | "agent_active"
  | "pending_approvals"
  | "dirty_worktree";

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

export const MAX_AUTO_SETTLE_RC = 4;
const ACTIVE_STATES: ReadonlySet<AutoSettleAgentState> = new Set([
  "running",
  "starting",
  "waiting",
]);
export const isAgentActiveForAutoSettle = (state: AutoSettleAgentState): boolean =>
  ACTIVE_STATES.has(state);

export function evaluateAutoSettleStmsTrigger(
  trigger: SapAutoSettleTrigger,
  route: readonly AutoSettleStmsStage[],
): AutoSettleTriggerCheck {
  if (trigger === "off")
    return { satisfied: false, targetEnv: null, rc: null, reason: "trigger_off" };
  const targetEnv: AutoSettleTargetEnv = trigger === "after_prod" ? "PRD" : "TEST";
  const stage = route.find((i) => i.env === targetEnv);
  if (
    !stage ||
    stage.available === false ||
    stage.capabilityBlocked === true ||
    stage.rc === null ||
    !Number.isFinite(stage.rc)
  ) {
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
  const check = evaluateAutoSettleStmsTrigger(config.trigger, route);
  if (!check.satisfied || check.targetEnv === null || check.rc === null) {
    const reason = check.reason ?? "stms_not_reached";
    const env = check.targetEnv === "PRD" ? "PRD" : "TEST";
    const detail =
      reason === "trigger_off"
        ? "Автозавершение отключено в настройках."
        : reason === "stms_rc_exceeded"
          ? `Импорт в ${env} завершился с RC ${check.rc ?? "?"} (> ${MAX_AUTO_SETTLE_RC}).`
          : `Запрос CTS ещё не перенесён в ${env}.`;
    return {
      eligible: false,
      blocked: true,
      reasons: [reason],
      blockingThreadIds: [],
      details: [detail],
    };
  }
  const open = threads.filter((t) => (t.status ?? "open") === "open");
  if (open.length === 0) {
    return {
      eligible: false,
      blocked: true,
      reasons: ["no_threads"],
      blockingThreadIds: [],
      details: ["Нет открытых тредов для автозавершения."],
    };
  }
  const reasons = new Set<AutoSettleBlockReason>();
  const blocking = new Set<string>();
  const details: string[] = [];
  for (const t of open) {
    if (isAgentActiveForAutoSettle(t.agentState)) {
      reasons.add("agent_active");
      blocking.add(t.threadId);
      details.push(`В треде ${t.threadId} активен агент (${t.agentState}).`);
    }
    if (t.pendingApprovals > 0) {
      reasons.add("pending_approvals");
      blocking.add(t.threadId);
      details.push(
        `В треде ${t.threadId} есть неподтверждённые публикации (${t.pendingApprovals}).`,
      );
    }
    if (t.dirtyWorktree) {
      reasons.add("dirty_worktree");
      blocking.add(t.threadId);
      details.push(`В треде ${t.threadId} есть незакоммиченные локальные правки.`);
    }
  }
  if (reasons.size > 0) {
    return {
      eligible: false,
      blocked: true,
      reasons: [...reasons],
      blockingThreadIds: [...blocking],
      details,
    };
  }
  const gids = [
    ...new Set(open.map((t) => t.groupId?.trim()).filter((v): v is string => Boolean(v))),
  ];
  const trs = [
    ...new Set(
      open.map((t) => t.trkorr?.trim().toUpperCase()).filter((v): v is string => Boolean(v)),
    ),
  ];
  return {
    eligible: true,
    blocked: false,
    action: config.action,
    targetEnv: check.targetEnv,
    rc: check.rc,
    groupId: gids.length === 1 ? (gids[0] ?? null) : null,
    trkorr: trs.length === 1 ? (trs[0] ?? null) : null,
    threadIds: open.map((t) => t.threadId),
    threads: open,
  };
}

export const evaluateAutoSettleForThread = (
  config: AutoSettlePolicyConfig,
  thread: AutoSettleThreadSnapshot,
  route: readonly AutoSettleStmsStage[],
): AutoSettleDecision => evaluateAutoSettleForGroup(config, [thread], route);

export function createAutoSettleCoordinator(options?: {
  readonly now?: (() => string) | undefined;
  readonly createToken?: (() => string) | undefined;
}): AutoSettleCoordinator {
  let seq = 0;
  const now = options?.now ?? (() => new Date().toISOString());
  const createToken =
    options?.createToken ?? (() => `auto-settle-${Date.now().toString(36)}-${++seq}`);
  const records = new Map<string, AutoSettleUndoRecord>();
  return {
    async execute(decision, apply) {
      const nextStatus: Exclude<AutoSettleThreadStatus, "open"> =
        decision.action === "settle_archive" ? "archived" : "settled";
      const entries: AutoSettleUndoEntry[] = decision.threads.map((t) => ({
        threadId: t.threadId,
        previousStatus: t.status ?? "open",
        nextStatus,
        worktreePath: t.worktreePath ?? null,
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
      const rec = records.get(token);
      if (!rec) return { ok: false, restoredThreadIds: [], reason: "not_found" };
      if (rec.undoneAt !== null)
        return { ok: false, restoredThreadIds: [], reason: "already_undone" };
      await restore(rec.entries);
      records.set(token, { ...rec, undoneAt: now() });
      return { ok: true, restoredThreadIds: rec.entries.map((e) => e.threadId) };
    },
    getUndoRecord: (token) => records.get(token) ?? null,
    listUndoRecords: () => [...records.values()],
  };
}
