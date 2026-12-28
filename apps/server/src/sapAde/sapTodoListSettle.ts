import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const TERMINAL = new Set(["completed", "interrupted", "failed", "cancelled", "rolled_back"]);
export const isTerminalRunStatusForTodoSettle = (status: string) => TERMINAL.has(status);

export function settleTodoListsInProjection<
  T extends {
    readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
>(projection: T, runId: RunId): T {
  let plansChanged = false;
  const plans = projection.plans.map((p) => {
    if (
      p.kind !== "todo_list" ||
      (p.reportedByRunId ?? p.runId) !== runId ||
      !p.steps.some((s) => s.status === "running")
    )
      return p;
    plansChanged = true;
    return {
      ...p,
      steps: p.steps.map((s) =>
        s.status === "running" ? { ...s, status: "pending" as const } : s,
      ),
    };
  });
  let itemsChanged = false;
  const turnItems = projection.turnItems.map((i) => {
    if (i.type !== "todo_list" || i.runId !== runId) return i;
    const hasRun = i.steps.some((s) => s.status === "running");
    if (i.status !== "running" && !hasRun) return i;
    itemsChanged = true;
    return {
      ...i,
      status: i.status === "running" ? ("idle" as const) : i.status,
      steps: hasRun
        ? i.steps.map((s) => (s.status === "running" ? { ...s, status: "pending" as const } : s))
        : i.steps,
    };
  });
  return plansChanged || itemsChanged
    ? { ...projection, ...(plansChanged ? { plans } : {}), ...(itemsChanged ? { turnItems } : {}) }
    : projection;
}

export function buildSettleTodoListSqlStatements(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: RunId,
): ReadonlyArray<Statement.Statement<unknown>> {
  const normSteps = (table: string) => sql`(
    SELECT json_group_array(CASE WHEN json_extract(step.value, '$.status') = 'running' THEN json_set(step.value, '$.status', 'pending') ELSE json(step.value) END)
    FROM json_each(${sql.literal(table)}.payload_json, '$.steps') AS step
  )`;
  return [
    sql`UPDATE orchestration_v2_projection_turn_items
      SET status = CASE WHEN status = 'running' THEN 'idle' ELSE status END,
          payload_json = json_set(CASE WHEN json_extract(payload_json, '$.status') = 'running' THEN json_set(payload_json, '$.status', 'idle') ELSE payload_json END, '$.steps', json(${normSteps("orchestration_v2_projection_turn_items")}))
      WHERE thread_id = ${threadId} AND run_id = ${runId} AND type = 'todo_list' AND json_valid(payload_json) AND json_type(payload_json, '$.steps') = 'array'
        AND (status = 'running' OR EXISTS (SELECT 1 FROM json_each(orchestration_v2_projection_turn_items.payload_json, '$.steps') AS s WHERE json_extract(s.value, '$.status') = 'running'))`,
    sql`UPDATE orchestration_v2_projection_plans
      SET payload_json = json_set(payload_json, '$.steps', json(${normSteps("orchestration_v2_projection_plans")}))
      WHERE thread_id = ${threadId} AND COALESCE(json_extract(payload_json, '$.reportedByRunId'), run_id) = ${runId} AND kind = 'todo_list' AND json_valid(payload_json) AND json_type(payload_json, '$.steps') = 'array'
        AND EXISTS (SELECT 1 FROM json_each(orchestration_v2_projection_plans.payload_json, '$.steps') AS s WHERE json_extract(s.value, '$.status') = 'running')`,
  ];
}

export const settleRunTodoLists = <
  T extends {
    readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
>(
  projection: T,
  run: { readonly id: RunId; readonly status: string },
): T => (TERMINAL.has(run.status) ? settleTodoListsInProjection(projection, run.id) : projection);

export function appendTodoSettleSql(
  writes: Array<Statement.Statement<unknown>>,
  sql: SqlClient.SqlClient,
  run: { readonly id: RunId; readonly threadId: ThreadId; readonly status: string },
): void {
  if (TERMINAL.has(run.status))
    writes.push(...buildSettleTodoListSqlStatements(sql, run.threadId, run.id));
}
