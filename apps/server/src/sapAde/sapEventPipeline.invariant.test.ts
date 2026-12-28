// oxlint-disable effecttsgo/node-builtin-import -- Temporary git repository fixture for baseline invariant test.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { applySapCheckpointBaselines } from "./sapCheckpointBaseline.ts";
import {
  isTerminalRunStatusForTodoSettle,
  settleTodoListsInProjection,
} from "./sapTodoListSettle.ts";

const runGit = (cwd: string, args: ReadonlyArray<string>) => {
  const r = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

describe("SAP event pipeline invariants", () => {
  it("settles running todo_list steps and items on terminal run statuses only", () => {
    expect(isTerminalRunStatusForTodoSettle("completed")).toBe(true);
    expect(isTerminalRunStatusForTodoSettle("running")).toBe(false);
    const runId = RunId.make("run-1");
    const settled = settleTodoListsInProjection(
      {
        plans: [
          { kind: "todo_list", runId, steps: [{ id: "1", status: "running", text: "a" }] } as never,
        ],
        turnItems: [
          {
            type: "todo_list",
            runId,
            status: "running",
            steps: [{ id: "1", status: "running", text: "a" }],
          } as never,
        ],
      },
      runId,
    );
    expect(
      (settled.plans[0] as unknown as { steps: Array<{ status: string }> }).steps[0]?.status,
    ).toBe("pending");
    expect((settled.turnItems[0] as unknown as { status: string }).status).toBe("idle");
  });

  it.effect(
    "strips .sap-ade internal files and re-baselines sap_checkout commits against real edits",
    () =>
      Effect.sync(() => {
        const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-inv-"));
        try {
          runGit(dir, ["init", "-b", "main"]);
          runGit(dir, ["config", "user.name", "Test"]);
          runGit(dir, ["config", "user.email", "t@e.com"]);
          runGit(dir, ["config", "commit.gpgsign", "false"]);
          NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "init\n");
          runGit(dir, ["add", "."]);
          runGit(dir, ["commit", "-m", "init"]);
          const startHead = runGit(dir, ["rev-parse", "HEAD"]);

          NodeFS.mkdirSync(NodePath.join(dir, "src"), { recursive: true });
          NodeFS.writeFileSync(NodePath.join(dir, "src/zcl.abap"), "line1\nline2\nline3\n");
          runGit(dir, ["add", "."]);
          runGit(dir, ["commit", "-m", "Выгружено из SAP: ZCL_TEST"]);

          NodeFS.writeFileSync(NodePath.join(dir, "src/zcl.abap"), "line1\nline2-edited\nline3\n");
          runGit(dir, ["add", "."]);
          runGit(dir, ["commit", "-m", "edit"]);
          const endHead = runGit(dir, ["rev-parse", "HEAD"]);

          const out = applySapCheckpointBaselines(
            dir,
            [
              { path: ".sap-ade/state.json", additions: 10, deletions: 0 },
              { path: "src/zcl.abap", additions: 3, deletions: 0 },
            ],
            { startHead, endHead, toCheckpointRef: endHead },
          );
          expect(out).toEqual([{ path: "src/zcl.abap", additions: 1, deletions: 1 }]);
          expect(ThreadId.make("t1")).toBe("t1");
        } finally {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }),
  );
});
