import * as NodeSqlite from "node:sqlite";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { describe, expect, it } from "vite-plus/test";

import { appendTodoSettleSql, settleRunTodoLists } from "./sapTodoListSettle.ts";

interface CompiledSql {
  readonly sql: string;
  readonly params: unknown[];
}

function makeFakeSql(): SqlClient.SqlClient {
  const compile = (strings: TemplateStringsArray, ...params: unknown[]): CompiledSql => {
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
  return Object.assign(compile, {
    literal: (value: string) => ({ __literal: value }),
  }) as unknown as SqlClient.SqlClient;
}

function makeProjection(threadId: ThreadId, runId: RunId, otherRunId: RunId) {
  return {
    plans: [
      {
        id: "plan-owned",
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
        id: "item-owned",
        threadId,
        runId,
        type: "todo_list",
        status: "running",
        steps: [
          { id: "s1", text: "Done", status: "completed" },
          { id: "s2", text: "Running", status: "running" },
        ],
      },
      {
        id: "item-other",
        threadId,
        runId: otherRunId,
        type: "todo_list",
        status: "running",
        steps: [{ id: "s4", text: "Other running", status: "running" }],
      },
    ] as never,
  };
}

describe("sapTodoListSettle helpers", () => {
  const threadId = ThreadId.make("thread-220");
  const runId = RunId.make("run-220");
  const otherRunId = RunId.make("run-221");

  it.each(["completed", "interrupted", "failed", "cancelled", "rolled_back"])(
    "settles owned running todo lists on terminal status %s",
    (status) => {
      const projection = makeProjection(threadId, runId, otherRunId);
      const settled = settleRunTodoLists(projection, { id: runId, status });

      expect(settled).not.toBe(projection);
      expect(
        (settled.plans[0] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
      ).toEqual(["completed", "pending"]);
      expect(
        (settled.plans[1] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
      ).toEqual(["running"]);
      expect((settled.turnItems[0] as { status: string }).status).toBe("idle");
      expect(
        (settled.turnItems[0] as { steps: Array<{ status: string }> }).steps.map((s) => s.status),
      ).toEqual(["completed", "pending"]);
      expect((settled.turnItems[1] as { status: string }).status).toBe("running");
    },
  );

  it.each(["running", "pending", "queued"])(
    "returns the original projection unchanged on non-terminal status %s",
    (status) => {
      const projection = makeProjection(threadId, runId, otherRunId);
      expect(settleRunTodoLists(projection, { id: runId, status })).toBe(projection);
    },
  );

  it("returns the original projection when no todo list is running for the terminal run", () => {
    const projection = {
      plans: [
        {
          id: "plan-done",
          threadId,
          runId,
          nodeId: "node-1",
          kind: "todo_list",
          status: "completed",
          steps: [{ id: "s1", text: "Done", status: "completed" }],
        },
      ] as never,
      turnItems: [] as never,
    };
    expect(settleRunTodoLists(projection, { id: runId, status: "completed" })).toBe(projection);
  });

  it("does not append SQL statements for non-terminal run statuses", () => {
    const writes: Array<Statement.Statement<unknown>> = [];
    appendTodoSettleSql(writes, makeFakeSql(), { id: runId, threadId, status: "running" });
    expect(writes).toHaveLength(0);
  });

  it("appends SQL statements that settle only owned todo list rows on terminal status", () => {
    const writes: Array<Statement.Statement<unknown>> = [];
    appendTodoSettleSql(writes, makeFakeSql(), { id: runId, threadId, status: "failed" });
    expect(writes).toHaveLength(2);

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
      db.prepare(
        "INSERT INTO orchestration_v2_projection_turn_items VALUES (?, ?, 'todo_list', 'running', ?)",
      ).run(
        threadId,
        otherRunId,
        JSON.stringify({
          status: "running",
          steps: [{ id: "s4", text: "Other", status: "running" }],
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
          steps: [{ id: "s3", text: "Handed off", status: "running" }],
        }),
      );

      for (const stmt of writes as unknown as ReadonlyArray<CompiledSql>) {
        db.prepare(stmt.sql).run(...(stmt.params as NodeSqlite.SQLInputValue[]));
      }

      const items = db
        .prepare("SELECT run_id, status, payload_json FROM orchestration_v2_projection_turn_items")
        .all() as Array<{ run_id: string; status: string; payload_json: string }>;
      expect(items[0]?.status).toBe("idle");
      expect(JSON.parse(items[0]!.payload_json)).toEqual({
        status: "idle",
        steps: [
          { id: "s1", text: "Done", status: "completed" },
          { id: "s2", text: "Running", status: "pending" },
        ],
      });
      expect(items[1]?.status).toBe("running");

      const plans = db
        .prepare("SELECT payload_json FROM orchestration_v2_projection_plans")
        .all() as Array<{ payload_json: string }>;
      expect(JSON.parse(plans[0]!.payload_json)).toEqual({
        steps: [
          { id: "s1", text: "Done", status: "completed" },
          { id: "s2", text: "Running", status: "pending" },
        ],
      });
      expect(JSON.parse(plans[1]!.payload_json)).toEqual({
        reportedByRunId: otherRunId,
        steps: [{ id: "s3", text: "Handed off", status: "running" }],
      });
    } finally {
      db.close();
    }
  });
});
