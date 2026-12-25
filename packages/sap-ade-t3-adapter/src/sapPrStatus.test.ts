import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/core/ports";
import { describe, expect, it } from "vite-plus/test";
import { summarizeSapPrStatus } from "./sapPrStatus.ts";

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
  ] as const)("maps %s (draft %s) to %s with a next action", (state, isDraft, expected, action) => {
    const status = summarizeSapPrStatus(
      { ...basePr, state, isDraft },
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );
    expect(status.pr?.state).toBe(expected);
    expect(status.pr?.rawState).toBe(state);
    expect(status.next[0]).toContain(action);
  });

  it("reports checkpoint_pending as SAP-confirmed with pendingCheckpoint metadata (#256)", () => {
    const status = summarizeSapPrStatus(
      {
        ...basePr,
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
          lastError: "Unable to create .git/index.lock",
        },
        reconcileReport: {
          checkedAt: "2026-12-25T09:59:00Z",
          recordedSteps: 0,
          unknownSteps: 1,
        },
      },
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );
    expect(status.pr?.state).toBe("checkpoint_pending");
    expect(status.pr?.hasRecordedWrites).toBe(true);
    expect(status.pr?.sapConfirmedAt).toBe("2026-12-25T10:00:00Z");
    expect(status.pr?.pendingCheckpoint).toMatchObject({
      transport: "DEVK900123",
      attempts: 2,
      lastErrorCode: "GIT_INDEX_LOCKED",
    });
    expect(status.next[0]).toContain("SAP publication is confirmed");
  });

  it("handles real Go wire check shapes (id/required/description/log/warning) and missing ATC priorities as null", () => {
    const status = summarizeSapPrStatus(
      {
        ...basePr,
        headCommitOid: "oid-2",
        transport: "$NEW_TRANSPORT",
        checks: [
          {
            id: "atc_gate",
            status: "failure",
            required: true,
            description: "P1 finding found",
            commitOid: "oid-1",
          } as never,
          {
            id: "syntax_arch",
            status: "warning" as never,
            required: false,
            log: "Minor advisory",
          } as never,
        ],
        reviewThreads: [
          { id: "open", path: "z.prog.abap", line: 2, isOutdated: true, comments: [] },
          { id: "resolved", path: "z.prog.abap", isResolved: true, comments: [] },
        ],
      },
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      "block",
      [],
    );

    expect(status.transport).toMatchObject({
      trkorr: null,
      createTransport: true,
      status: "pending_creation",
      ctsState: "unknown",
    });
    expect(status.checks.blocking).toEqual(["atc_gate"]);
    expect(status.checks.reasons.stale).toBe(true);
    expect(status.checks.atc).toMatchObject({
      atcGateMode: "block",
      policySource: "settings",
      priorities: null,
      verdict: "failure",
    });
    expect(status.checks.entries[1]).toMatchObject({
      kind: "syntax_arch",
      status: "neutral",
      blocking: false,
      summary: "Minor advisory",
    });
    expect(status.comments.threads).toEqual([
      { id: "open", path: "z.prog.abap", line: 2, isOutdated: true, text: "" },
    ]);
    expect(status.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining(["ATC_BLOCKS_MERGE", "PR_CHECK_STALE"]),
    );
  });

  it("classifies general comments strictly by explicit replyToCommentId without inferring legacy links", () => {
    const status = summarizeSapPrStatus(
      {
        ...basePr,
        comments: [
          { id: "a", kind: "issue-comment", body: "Root A", replyToCommentId: null } as never,
          { id: "b", kind: "issue-comment", body: "Root B", replyToCommentId: null } as never,
          { id: "c", kind: "issue-comment", body: "Reply to A", replyToCommentId: "a" } as never,
          { id: "d", kind: "issue-comment", body: "Reply to C", replyToCommentId: "c" } as never,
          { id: "legacy", kind: "issue-comment", body: "Old comment without link" } as never,
        ],
      },
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.comments.general).toEqual([
      { id: "a", text: "Root A", replyToCommentId: null, answerState: "answered" },
      { id: "b", text: "Root B", replyToCommentId: null, answerState: "unanswered" },
      { id: "c", text: "Reply to A", replyToCommentId: "a", answerState: "answered" },
      { id: "d", text: "Reply to C", replyToCommentId: "c", answerState: "unanswered" },
      { id: "legacy", text: "Old comment without link", answerState: "unknown" },
    ]);
    // Only unanswered comments (b, d) appear in next; legacy unknown is excluded.
    expect(status.next[0]).toContain("b, d");
    expect(status.next[0]).not.toContain("legacy");
  });

  it("reports TEST_READ_ONLY / PRD_READ_ONLY with LANDSCAPE_WRITE_FORBIDDEN and aggregated steps", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "First",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [{ name: "step_old" }],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Second",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [{ name: "step_head" }],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "PRD_ERP", system: "ERP", environment: "PRD", readOnly: true },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([{ name: "step_old" }, { name: "step_head" }]);
    expect(status.content.objects).toHaveLength(1);
    expect(status.errors).toContainEqual(
      expect.objectContaining({
        code: "PRD_READ_ONLY",
        sourceCode: "LANDSCAPE_WRITE_FORBIDDEN",
      }),
    );
  });

  it("aggregates steps across multi-commit PRs (A+B -> A -> A) keeping latest step per object", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "Initial A and B",
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "CLAS", objectName: "ZCL_B" },
          ],
          steps: [
            { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", rev: "A1" },
            { objectType: "CLAS", objectName: "ZCL_B", path: "src/zcl_b.clas.abap", rev: "B1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Update A",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [
            { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", rev: "A2" },
          ],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "Final A",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [
            { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", rev: "A3" },
          ],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.objects).toEqual([
      { objectType: "CLAS", objectName: "ZCL_A" },
      { objectType: "CLAS", objectName: "ZCL_B" },
    ]);
    expect(status.content.steps).toEqual([
      { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", rev: "A3" },
      { objectType: "CLAS", objectName: "ZCL_B", path: "src/zcl_b.clas.abap", rev: "B1" },
    ]);
  });

  it("aggregates steps across A+B -> B' -> A using the latest override for each path", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "Initial A and B",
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
          title: "Update B",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_B" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_b.clas.abap", rev: "B2" }],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "Update A",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A2" }],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A2" },
      { operation: "sap_write_source", path: "src/zcl_b.clas.abap", rev: "B2" },
    ]);
  });

  it("drops steps for files reverted to base snapshot (A+B -> B reverted to base)", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c2",
      baseBaseline: {
        "src/zcl_a.clas.abap": "BASE_A",
        "src/zcl_b.clas.abap": "BASE_B",
      },
      commits: [
        {
          oid: "c1",
          title: "Change A and B",
          beforeFiles: {
            "src/zcl_a.clas.abap": "BASE_A",
            "src/zcl_b.clas.abap": "BASE_B",
          },
          afterFiles: {
            "src/zcl_a.clas.abap": "MOD_A",
            "src/zcl_b.clas.abap": "MOD_B",
          },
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
          title: "Revert B to base",
          beforeFiles: {
            "src/zcl_b.clas.abap": "MOD_B",
          },
          afterFiles: {
            "src/zcl_b.clas.abap": "BASE_B",
          },
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_B" }],
          steps: [],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/zcl_a.clas.abap", rev: "A1" },
    ]);
  });

  it("keeps newly created files when a later commit reverts them to the first commit snapshot", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "Create new file",
          afterFiles: { "src/zcl_new.clas.abap": "V1" },
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_NEW" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_new.clas.abap", rev: "V1" }],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Edit new file",
          beforeFiles: { "src/zcl_new.clas.abap": "V1" },
          afterFiles: { "src/zcl_new.clas.abap": "V2" },
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_NEW" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_new.clas.abap", rev: "V2" }],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "Restore V1",
          beforeFiles: { "src/zcl_new.clas.abap": "V2" },
          afterFiles: { "src/zcl_new.clas.abap": "V1" },
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_NEW" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_new.clas.abap", rev: "V1_R" }],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { operation: "sap_write_source", path: "src/zcl_new.clas.abap", rev: "V1_R" },
    ]);
  });

  it("keeps sibling include steps for multi-file SAP objects and multiple steps per key in one commit", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "Edit main and testclasses",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
          steps: [
            {
              objectType: "CLAS",
              objectName: "ZCL_A",
              path: "src/zcl_a.clas.abap",
              op: "write",
            },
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
          title: "Update testclasses only",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_A" }],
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
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", op: "write" },
      { objectType: "CLAS", objectName: "ZCL_A", path: "src/zcl_a.clas.abap", op: "activate" },
      {
        objectType: "CLAS",
        objectName: "ZCL_A",
        path: "src/zcl_a.clas.testclasses.abap",
        op: "write_v2",
      },
    ]);
  });

  it("deduplicates takt-core inline steps ({tool, args/arguments: {type, name}}) with canonical types and class parts", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c3",
      commits: [
        {
          oid: "c1",
          title: "Initial A+B+I",
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "PROG", objectName: "ZREP_B" },
            { objectType: "INTF", objectName: "ZIF_C" },
          ],
          steps: [
            { tool: "sap_write_source", args: { type: "CLASS", name: "ZCL_A" }, rev: "A1" },
            { tool: "sap_write_source", args: { type: "REPORT", name: "ZREP_B" }, rev: "B1" },
            { tool: "sap_write_source", args: { type: "INTERFACE", name: "ZIF_C" }, rev: "C1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Update A and B via arguments/PROGRAM",
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "PROG", objectName: "ZREP_B" },
          ],
          steps: [
            { tool: "sap_write_source", arguments: { type: "CLAS", name: "ZCL_A" }, rev: "A2" },
            { tool: "sap_write_source", arguments: { type: "PROGRAM", name: "ZREP_B" }, rev: "B2" },
          ],
        } as never,
        {
          oid: "c3",
          parentOid: "c2",
          title: "Final A and C",
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "INTF", objectName: "ZIF_C" },
          ],
          steps: [
            { tool: "sap_write_source", args: { type: "CLAS", name: "ZCL_A" }, rev: "A3" },
            { tool: "sap_write_source", args: { type: "INTF", name: "ZIF_C" }, rev: "C2" },
          ],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { tool: "sap_write_source", args: { type: "CLAS", name: "ZCL_A" }, rev: "A3" },
      { tool: "sap_write_source", arguments: { type: "PROGRAM", name: "ZREP_B" }, rev: "B2" },
      { tool: "sap_write_source", args: { type: "INTF", name: "ZIF_C" }, rev: "C2" },
    ]);

    const classPartsPr = {
      ...basePr,
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "Write class main and testclasses without path",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_P" }],
          steps: [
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
          title: "Update only testclasses part",
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_P" }],
          steps: [
            {
              tool: "sap_write_class_part",
              arguments: { type: "CLAS", name: "ZCL_P", part: "testclasses" },
              rev: "T2",
            },
          ],
        } as never,
      ],
    } satisfies SapPullRequest;

    const classPartsStatus = summarizeSapPrStatus(
      classPartsPr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(classPartsStatus.content.steps).toEqual([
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

  it("drops steps for a file created in c1 and deleted in c2", () => {
    const pr = {
      ...basePr,
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "Create A and B",
          afterFiles: {
            "src/zcl_a.clas.abap": "MOD_A",
            "src/zcl_b.clas.abap": "TEMP_B",
          },
          touchedObjects: [
            { objectType: "CLAS", objectName: "ZCL_A" },
            { objectType: "CLAS", objectName: "ZCL_B" },
          ],
          steps: [
            { tool: "sap_write_source", args: { path: "src/zcl_a.clas.abap" }, rev: "A1" },
            { tool: "sap_write_source", args: { path: "src/zcl_b.clas.abap" }, rev: "B1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Delete B",
          beforeFiles: {
            "src/zcl_b.clas.abap": "TEMP_B",
          },
          afterFiles: {},
          touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_B" }],
          steps: [],
        } as never,
      ],
    } satisfies SapPullRequest;

    const status = summarizeSapPrStatus(
      pr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(status.content.steps).toEqual([
      { tool: "sap_write_source", args: { path: "src/zcl_a.clas.abap" }, rev: "A1" },
    ]);

    const nullDeletePr = {
      ...basePr,
      headCommitOid: "c2",
      commits: [
        {
          oid: "c1",
          title: "Create A and B",
          afterFiles: {
            "src/zcl_a.clas.abap": "MOD_A",
            "src/zcl_b.clas.abap": "TEMP_B",
          },
          steps: [
            { tool: "sap_write_source", arguments: { path: "src/zcl_a.clas.abap" }, rev: "A1" },
            { tool: "sap_write_source", arguments: { path: "src/zcl_b.clas.abap" }, rev: "B1" },
          ],
        } as never,
        {
          oid: "c2",
          parentOid: "c1",
          title: "Delete B with null snapshot",
          afterFiles: {
            "src/zcl_b.clas.abap": null,
          },
          steps: [],
        } as never,
      ],
    } satisfies SapPullRequest;

    const nullDeleteStatus = summarizeSapPrStatus(
      nullDeletePr,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [],
      null,
      [],
    );

    expect(nullDeleteStatus.content.steps).toEqual([
      { tool: "sap_write_source", arguments: { path: "src/zcl_a.clas.abap" }, rev: "A1" },
    ]);
  });

  it("preserves PR summary and reports hasRecordedWrites=false when jobs are absent", () => {
    const prWithFailedJob = {
      ...basePr,
      state: "needs_attention",
      lastMergeJob: {
        jobId: "job-1",
        state: "failed",
        completedSteps: 0,
        totalSteps: 2,
        errorCode: "PREFLIGHT_FAILED",
        errorMessage: "Locked object",
      },
    } as unknown as SapPullRequest;

    const status = summarizeSapPrStatus(
      prWithFailedJob,
      { profileId: "DEV_ERP", system: "ERP", environment: "DEV", readOnly: false },
      [] as readonly SapBackgroundJob[],
      null,
      [{ code: "PR_JOBS_UNAVAILABLE", message: "jobs offline", action: "Retry sap_pr_status." }],
    );

    expect(status.pr?.hasRecordedWrites).toBe(false);
    expect(status.jobs[0]).toMatchObject({ jobId: "job-1", errorCode: "PREFLIGHT_FAILED" });
    expect(status.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining(["PR_JOBS_UNAVAILABLE", "PREFLIGHT_FAILED"]),
    );
    expect(status.content).not.toHaveProperty("sandboxActions");
  });
});
