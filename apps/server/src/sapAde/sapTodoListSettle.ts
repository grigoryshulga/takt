import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

export function isTerminalRunStatusForTodoSettle(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

/**
 * Transitions any `todo_list` turn items and plan steps left in `running` back to
 * `idle` / `pending` in an in-memory projection when their owning run finishes or stops.
 */
export function settleTodoListsInProjection<
  T extends {
    readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
>(projection: T, runId: RunId): T {
  let plansChanged = false;
  const nextPlans = projection.plans.map((plan) => {
    if (plan.kind !== "todo_list") return plan;
    const ownerRunId = plan.reportedByRunId ?? plan.runId;
    if (ownerRunId !== runId) return plan;
    if (!plan.steps.some((step) => step.status === "running")) return plan;
    plansChanged = true;
    return {
      ...plan,
      steps: plan.steps.map((step) =>
        step.status === "running" ? { ...step, status: "pending" as const } : step,
      ),
    };
  });

  let itemsChanged = false;
  const nextItems = projection.turnItems.map((item) => {
    if (item.type !== "todo_list" || item.runId !== runId) return item;
    const hasRunningStep = item.steps.some((step) => step.status === "running");
    if (item.status !== "running" && !hasRunningStep) return item;
    itemsChanged = true;
    return {
      ...item,
      status: item.status === "running" ? ("idle" as const) : item.status,
      steps: hasRunningStep
        ? item.steps.map((step) =>
            step.status === "running" ? { ...step, status: "pending" as const } : step,
          )
        : item.steps,
    };
  });

  if (!plansChanged && !itemsChanged) return projection;
  return {
    ...projection,
    ...(plansChanged ? { plans: nextPlans } : {}),
    ...(itemsChanged ? { turnItems: nextItems } : {}),
  };
}

/**
 * Transitions any `todo_list` turn items and plan steps left in `running` back to
 * `idle` / `pending` when their owning run finishes or stops.
 */
export function buildSettleTodoListSqlStatements(
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  runId: RunId,
): ReadonlyArray<Statement.Statement<unknown>> {
  const normalizedSteps = (table: string) => sql`(
    SELECT json_group_array(
      CASE
        WHEN json_extract(step.value, '$.status') = 'running'
        THEN json_set(step.value, '$.status', 'pending')
        ELSE json(step.value)
      END
    )
    FROM json_each(${sql.literal(table)}.payload_json, '$.steps') AS step
  )`;

  return [
    sql`
      UPDATE orchestration_v2_projection_turn_items
      SET
        status = CASE WHEN status = 'running' THEN 'idle' ELSE status END,
        payload_json = json_set(
          CASE
            WHEN json_extract(payload_json, '$.status') = 'running'
            THEN json_set(payload_json, '$.status', 'idle')
            ELSE payload_json
          END,
          '$.steps',
          json(${normalizedSteps("orchestration_v2_projection_turn_items")})
        )
      WHERE thread_id = ${threadId}
        AND run_id = ${runId}
        AND type = 'todo_list'
        AND json_valid(payload_json)
        AND json_type(payload_json, '$.steps') = 'array'
        AND (
          status = 'running'
          OR EXISTS (
            SELECT 1 FROM json_each(orchestration_v2_projection_turn_items.payload_json, '$.steps') AS s
            WHERE json_extract(s.value, '$.status') = 'running'
          )
        )
    `,
    sql`
      UPDATE orchestration_v2_projection_plans
      SET
        payload_json = json_set(
          payload_json,
          '$.steps',
          json(${normalizedSteps("orchestration_v2_projection_plans")})
        )
      WHERE thread_id = ${threadId}
        AND COALESCE(json_extract(payload_json, '$.reportedByRunId'), run_id) = ${runId}
        AND kind = 'todo_list'
        AND json_valid(payload_json)
        AND json_type(payload_json, '$.steps') = 'array'
        AND EXISTS (
          SELECT 1 FROM json_each(orchestration_v2_projection_plans.payload_json, '$.steps') AS s
          WHERE json_extract(s.value, '$.status') = 'running'
        )
    `,
  ];
}

export function settleRunTodoLists<
  T extends {
    readonly plans: ReadonlyArray<OrchestrationV2PlanArtifact>;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  },
>(projection: T, run: { readonly id: RunId; readonly status: string }): T {
  return isTerminalRunStatusForTodoSettle(run.status)
    ? settleTodoListsInProjection(projection, run.id)
    : projection;
}

export function appendTodoSettleSql(
  writes: Array<Statement.Statement<unknown>>,
  sql: SqlClient.SqlClient,
  run: { readonly id: RunId; readonly threadId: ThreadId; readonly status: string },
): void {
  if (isTerminalRunStatusForTodoSettle(run.status)) {
    writes.push(...buildSettleTodoListSqlStatements(sql, run.threadId, run.id));
  }
}
