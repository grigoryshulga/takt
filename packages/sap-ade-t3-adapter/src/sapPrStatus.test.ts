import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/core/ports";
import { describe, expect, it } from "vite-plus/test";
import { summarizeSapPrStatus } from "./sapPrStatus.ts";

const devCtx = {
  profileId: "DEV_ERP",
  system: "ERP",
  environment: "DEV",
  readOnly: false,
} as const;
const basePr = {
  id: "sap-pr-1",
  number: 1,
  title: "Change report",
  state: "open",
  workspaceId: "wt-1",
  profileId: "DEV_ERP",
  baseEnv: "DEV",
  createdAt: "2026-12-19T00:00:00Z",
  updatedAt: "2026-12-19T00:00:00Z",
  commits: [],
} satisfies SapPullRequest;

const summarize = (
  pr: Partial<SapPullRequest>,
  ctx: { profileId: string; system: string; environment: string; readOnly: boolean } = devCtx,
  atcGateMode: string | null = null,
  errors: ReadonlyArray<{ code: string; message: string; action: string }> = [],
) =>
  summarizeSapPrStatus(
    { ...basePr, ...pr } as SapPullRequest,
    ctx,
    [] as readonly SapBackgroundJob[],
    atcGateMode,
    errors,
  );

describe("SAP PR status", () => {
  it.each([
    ["open", false, "open", "review and merge"],
    ["open", true, "draft", "Add changes with sap_pr_commit"],
    ["merging", false, "merging", "Wait"],
    ["reconciling", false, "reconciling", "Wait"],
    ["checkpoint_pending", false, "checkpoint_pending", "checkpoint finalization"],
    ["needs_attention", false, "partial", "reconcile or resume"],
    ["merged", false, "merged", "has merged"],
    ["closed", false, "closed", "createNew: true"],
  ] as const)("maps %s (draft %s) to %s with next action", (state, isDraft, expected, action) => {
    const status = summarize({ state, isDraft });
    expect(status.pr?.state).toBe(expected);
    expect(status.pr?.rawState).toBe(state);
    expect(status.next[0]).toContain(action);
  });

  it("reports checkpoint_pending metadata, Go wire checks, review comments, read-only landscape, and missing jobs", () => {
    const cp = summarize({
      state: "checkpoint_pending",
      sapConfirmedAt: "2026-12-25T10:00:00Z",
      pendingCheckpoint: {
        commitOid: "oid-1",
        transport: "DEVK900123",
        confirmedAt: "2026-12-25T10:00:00Z",
        completedSteps: 3,
        totalSteps: 3,
        attempts: 2,
        lastErrorCode: "GIT_INDEX_LOCKED",
        lastError: "lock",
      },
      reconcileReport: { checkedAt: "2026-12-25T09:59:00Z", recordedSteps: 0, unknownSteps: 1 },
    });
    expect(cp.pr?.hasRecordedWrites).toBe(true);
    expect(cp.pr?.pendingCheckpoint).toMatchObject({
      transport: "DEVK900123",
      attempts: 2,
      lastErrorCode: "GIT_INDEX_LOCKED",
    });
    expect(cp.next[0]).toContain("SAP publication is confirmed");

    const checks = summarize(
      {
        headCommitOid: "oid-2",
        transport: "$NEW_TRANSPORT",
        checks: [
          {
            id: "atc_gate",
            status: "failure",
            required: true,
            description: "P1 finding",
            commitOid: "oid-1",
          } as never,
          {
            id: "syntax_arch",
            status: "warning" as never,
            required: false,
            log: "Advisory",
          } as never,
        ],
        reviewThreads: [
          { id: "open", path: "z.prog.abap", line: 2, isOutdated: true, comments: [] },
          { id: "resolved", path: "z.prog.abap", isResolved: true, comments: [] },
        ],
      },
      devCtx,
      "block",
    );
    expect(checks.transport).toMatchObject({
      trkorr: null,
      createTransport: true,
      status: "pending_creation",
    });
    expect(checks.checks.blocking).toEqual(["atc_gate"]);
    expect(checks.checks.reasons.stale).toBe(true);
    expect(checks.checks.atc).toMatchObject({
      atcGateMode: "block",
      priorities: null,
      verdict: "failure",
    });
    expect(checks.checks.entries[1]).toMatchObject({
      kind: "syntax_arch",
      status: "neutral",
      summary: "Advisory",
    });
    expect(checks.comments.threads).toEqual([
      { id: "open", path: "z.prog.abap", line: 2, isOutdated: true, text: "" },
    ]);
    expect(checks.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["ATC_BLOCKS_MERGE", "PR_CHECK_STALE"]),
    );

    const comments = summarize({
      comments: [
        { id: "a", kind: "issue-comment", body: "Root A", replyToCommentId: null } as never,
        { id: "b", kind: "issue-comment", body: "Root B", replyToCommentId: null } as never,
        { id: "c", kind: "issue-comment", body: "Reply A", replyToCommentId: "a" } as never,
        { id: "d", kind: "issue-comment", body: "Reply C", replyToCommentId: "c" } as never,
        { id: "legacy", kind: "issue-comment", body: "Legacy" } as never,
      ],
    });
    expect(comments.comments.general.map((g) => [g.id, g.answerState])).toEqual([
      ["a", "answered"],
      ["b", "unanswered"],
      ["c", "answered"],
      ["d", "unanswered"],
      ["legacy", "unknown"],
    ]);
    expect(comments.next[0]).toContain("b, d");
    expect(comments.next[0]).not.toContain("legacy");

    const prd = summarize(
      {
        headCommitOid: "c2",
        commits: [
          {
            oid: "c1",
            title: "1",
            touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
            steps: [{ name: "s1" }],
          } as never,
          {
            oid: "c2",
            parentOid: "c1",
            title: "2",
            touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
            steps: [{ name: "s2" }],
          } as never,
        ],
      },
      { profileId: "PRD_ERP", system: "ERP", environment: "PRD", readOnly: true },
    );
    expect(prd.content.steps).toEqual([{ name: "s1" }, { name: "s2" }]);
    expect(prd.content.objects).toHaveLength(1);
    expect(prd.errors).toContainEqual(
      expect.objectContaining({ code: "PRD_READ_ONLY", sourceCode: "LANDSCAPE_WRITE_FORBIDDEN" }),
    );

    const failedJob = summarize(
      {
        state: "needs_attention",
        lastMergeJob: {
          jobId: "job-1",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "PREFLIGHT_FAILED",
          errorMessage: "Locked",
        },
      } as Partial<SapPullRequest>,
      devCtx,
      null,
      [{ code: "PR_JOBS_UNAVAILABLE", message: "jobs offline", action: "Retry." }],
    );
    expect(failedJob.pr?.hasRecordedWrites).toBe(false);
    expect(failedJob.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["PR_JOBS_UNAVAILABLE", "PREFLIGHT_FAILED"]),
    );
    expect(failedJob.content).not.toHaveProperty("sandboxActions");
  });

  it("aggregates multi-commit steps, keeps sibling includes, and deduplicates inline/class-part steps", () => {
    const multi = summarize({
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "A+B",
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "CLAS", objectName: "ZCL_B" },
          ],
          steps: [
            { operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A1" },
            { operation: "sap_write_source", path: "src/zcl_b.clas.abap", rev: "B1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "B2",
          steps: [{ operation: "sap_write_source", path: "src/zcl_b.clas.abap", rev: "B2" }],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "A2",
          steps: [{ operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A2" }],
        } as never,
      ],
    });
    expect(multi.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A2" },
      { operation: "sap_write_source", path: "src/zcl_b.clas.abap", rev: "B2" },
    ]);

    const includes = summarize({
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "main+test",
          steps: [
            { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", op: "write" },
            {
              objectType: "CLAS",
              objectName: "ZCL_A",
              path: "src/zcl_a.clas.abap",
              op: "activate",
            },
            {
              objectType: "CLAS",
              objectName: "ZCL_A",
              path: "src/zcl_a.clas.testclasses.abap",
              op: "write",
            },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "test v2",
          steps: [
            {
              objectType: "CLAS",
              objectName: "ZCL_A",
              path: "src/zcl_a.clas.testclasses.abap",
              op: "write_v2",
            },
          ],
        } as never,
      ],
    });
    expect(includes.content.steps).toEqual([
      { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", op: "write" },
      { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", op: "activate" },
      {
        objectType: "CLAS",
        objectName: "ZCL_A",
        path: "src/zcl_a.clas.testclasses.abap",
        op: "write_v2",
      },
    ]);

    const inline = summarize({
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "1",
          steps: [
            { tool: "sap_write_source", args: { type: "CLASS", name: "ZCL_A" }, rev: "A1" },
            { tool: "sap_write_source", args: { type: "REPORT", name: "ZREP_B" }, rev: "B1" },
            {
              tool: "sap_write_class_part",
              args: { type: "CLASS", name: "ZCL_P", part: "main" },
              rev: "M1",
            },
            {
              tool: "sap_write_class_part",
              args: { type: "CLASS", name: "ZCL_P", part: "testclasses" },
              rev: "T1",
            },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "2",
          steps: [
            { tool: "sap_write_source", arguments: { type: "CLAS", name: "ZCL_A" }, rev: "A2" },
            { tool: "sap_write_source", arguments: { type: "PROGRAM", name: "ZREP_B" }, rev: "B2" },
            {
              tool: "sap_write_class_part",
              arguments: { type: "CLAS", name: "ZCL_P", part: "testclasses" },
              rev: "T2",
            },
          ],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "3",
          steps: [{ tool: "sap_write_source", args: { type: "CLAS", name: "ZCL_A" }, rev: "A3" }],
        } as never,
      ],
    });
    expect(inline.content.steps).toEqual([
      { tool: "sap_write_source", args: { type: "CLAS", name: "ZCL_A" }, rev: "A3" },
      { tool: "sap_write_source", arguments: { type: "PROGRAM", name: "ZREP_B" }, rev: "B2" },
      {
        tool: "sap_write_class_part",
        args: { type: "CLASS", name: "ZCL_P", part: "main" },
        rev: "M1",
      },
      {
        tool: "sap_write_class_part",
        arguments: { type: "CLAS", name: "ZCL_P", part: "testclasses" },
        rev: "T2",
      },
    ]);
  });

  it("drops steps for files reverted to base or deleted, while keeping newly created restored files", () => {
    const reverted = summarize({
      headCommitOid: "c2",
      baseBaseline: { "src/a.abap": "BASE_A", "src/b.abap": "BASE_B" },
      commits: [
        {
          oid: "c1",
          title: "1",
          beforeFiles: { "src/a.abap": "BASE_A", "src/b.abap": "BASE_B" },
          afterFiles: { "src/a.abap": "MOD_A", "src/b.abap": "MOD_B" },
          steps: [
            { operation: "sap_write_source", path: "src/a.abap", rev: "A1" },
            { operation: "sap_write_source", path: "src/b.abap", rev: "B1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "revert B",
          beforeFiles: { "src/b.abap": "MOD_B" },
          afterFiles: { "src/b.abap": "BASE_B" },
          steps: [],
        } as never,
      ],
    });
    expect(reverted.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/a.abap", rev: "A1" },
    ]);

    const createdRestored = summarize({
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "create",
          afterFiles: { "src/new.abap": "V1" },
          steps: [{ operation: "sap_write_source", path: "src/new.abap", rev: "V1" }],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "edit",
          beforeFiles: { "src/new.abap": "V1" },
          afterFiles: { "src/new.abap": "V2" },
          steps: [{ operation: "sap_write_source", path: "src/new.abap", rev: "V2" }],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "restore",
          beforeFiles: { "src/new.abap": "V2" },
          afterFiles: { "src/new.abap": "V1" },
          steps: [{ operation: "sap_write_source", path: "src/new.abap", rev: "V1_R" }],
        } as never,
      ],
    });
    expect(createdRestored.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/new.abap", rev: "V1_R" },
    ]);

    for (const deleteAfter of [{}, { "src/b.abap": null }] as const) {
      const deleted = summarize({
        headCommitOid: "c2",
        commits: [
          {
            oid: "c1",
            title: "create A+B",
            afterFiles: { "src/a.abap": "MOD_A", "src/b.abap": "TEMP_B" },
            steps: [
              { tool: "sap_write_source", args: { path: "src/a.abap" }, rev: "A1" },
              { tool: "sap_write_source", args: { path: "src/b.abap" }, rev: "B1" },
            ],
          } as never,
          {
            oid: "c2",
            parentOid: "c1",
            title: "del B",
            beforeFiles: { "src/b.abap": "TEMP_B" },
            afterFiles: deleteAfter,
            steps: [],
          } as never,
        ],
      });
      expect(deleted.content.steps).toEqual([
        { tool: "sap_write_source", args: { path: "src/a.abap" }, rev: "A1" },
      ]);
    }
  });
});
