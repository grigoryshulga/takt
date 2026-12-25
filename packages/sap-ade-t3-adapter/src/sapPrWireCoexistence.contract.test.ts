// oxlint-disable effecttsgo/node-builtin-import -- Reads committed golden wire snapshots from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { SapPullRequest } from "@sap-ade/core/ports";
import { describe, expect, it, vi } from "vite-plus/test";

import { createSapPrBridge, type SapPrBridgeEvent } from "./prBridge.ts";
import { isReadOnlyProfileOverrideMethod } from "./profileReadOnly.ts";
import type { SapAdePushTopic } from "./protocol.ts";
import { SAP_ADE_RPC_METHODS } from "./rpcPolicy.ts";
import { summarizeSapPrStatus } from "./sapPrStatus.ts";

interface GoldenWireEnvelope<T = Record<string, unknown>> {
  readonly _rpc: string;
  readonly _status: number;
  readonly response: {
    readonly ok: boolean;
    readonly data: T;
  };
}

interface GoldenClassOverviewMethod {
  readonly name: string;
  readonly kind?: string;
  readonly exposure?: string;
  readonly declaration?: string;
  readonly description?: string;
  readonly static?: boolean;
  readonly redefinition?: boolean;
  readonly parameters?: unknown;
}

interface GoldenClassOverviewParameter {
  readonly method: string;
  readonly name: string;
  readonly description: string;
}

interface GoldenClassOverviewData {
  readonly name: string;
  readonly objectType: string;
  readonly methods: readonly GoldenClassOverviewMethod[];
  readonly parameters: readonly GoldenClassOverviewParameter[];
  readonly subClasses?: readonly unknown[];
  readonly implementingClasses?: readonly unknown[];
}

const FIXTURE_DIR = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "__fixtures__",
  "golden-wire",
);

const ALLOWED_RPC_SET = new Set<string>(SAP_ADE_RPC_METHODS);

const READ_ONLY_SNAPSHOT_FILES = new Set([
  "clas-overview.json",
  "clas-source.json",
  "cts-e070-data.json",
  "cts-e071-data.json",
  "ddic-doma.json",
  "ddic-dtel.json",
  "ddic-stru.json",
  "ddic-tabl-data.json",
  "ddic-tabl-details.json",
  "ddic-ttyp.json",
  "func-source.json",
  "intf-overview-marker.json",
  "intf-overview-methods.json",
]);

function listSnapshotFiles(): string[] {
  return NodeFS.readdirSync(FIXTURE_DIR)
    .filter((entry) => entry.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, "en"));
}

function readSnapshot<T = Record<string, unknown>>(fileName: string): GoldenWireEnvelope<T> {
  return JSON.parse(
    NodeFS.readFileSync(NodePath.join(FIXTURE_DIR, fileName), "utf8"),
  ) as GoldenWireEnvelope<T>;
}

function bindTopLevelParameters(
  data: GoldenClassOverviewData,
): ReadonlyMap<string, readonly GoldenClassOverviewParameter[]> {
  const byMethod = new Map<string, GoldenClassOverviewParameter[]>();
  for (const param of data.parameters) {
    const key = param.method.toUpperCase();
    const list = byMethod.get(key) ?? [];
    list.push(param);
    byMethod.set(key, list);
  }
  return byMethod;
}

describe("Golden wire snapshots & SAP PR coexistence contracts (#160, #146)", () => {
  it("contains exactly 20 sanitized golden wire snapshots registered in rpcPolicy", () => {
    const files = listSnapshotFiles();
    expect(files).toHaveLength(20);

    const forbiddenPatterns = [
      /\bqas\b/i,
      /\b(?:RD0|RT0|RP0)\b/,
      /\berp-dev-100\b/i,
      /\b(?:sdvor\.com|itlabs\.io)\b/i,
      /\bbearer\s+[a-z0-9._-]+/i,
      /"(?:token|secret|apiKey)"\s*:/i,
    ];

    for (const file of files) {
      const raw = NodeFS.readFileSync(NodePath.join(FIXTURE_DIR, file), "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(raw, `${file} leaked ${pattern}`).not.toMatch(pattern);
      }

      const envelope = JSON.parse(raw) as GoldenWireEnvelope;
      expect(envelope._status, file).toBe(200);
      expect(envelope.response.ok, file).toBe(true);
      expect(envelope.response.data, file).toBeDefined();
      expect(
        ALLOWED_RPC_SET.has(envelope._rpc),
        `${file} RPC ${envelope._rpc} not in rpcPolicy`,
      ).toBe(true);
      if (READ_ONLY_SNAPSHOT_FILES.has(file)) {
        expect(
          isReadOnlyProfileOverrideMethod(envelope._rpc),
          `${file} RPC ${envelope._rpc} must stay read-only override compatible`,
        ).toBe(true);
      }
    }
  });

  it("binds top-level data.parameters[] to methods[] on CL_ABAP_TYPEDESCR without nested parameters (#146)", () => {
    const clas = readSnapshot<GoldenClassOverviewData>("clas-overview.json").response.data;
    expect(clas.name).toBe("CL_ABAP_TYPEDESCR");
    expect(clas.objectType).toBe("CLAS");
    expect(clas.methods).toHaveLength(13);
    expect(clas.methods.every((method) => !("parameters" in method))).toBe(true);
    expect(clas.parameters.length).toBe(32);

    const bound = bindTopLevelParameters(clas);
    const matchedMethods = clas.methods.filter(
      (method) => (bound.get(method.name.toUpperCase())?.length ?? 0) > 0,
    );
    expect(matchedMethods.length).toBe(12);
    expect(bound.get("DESCRIBE_BY_DATA")).toEqual([
      { method: "DESCRIBE_BY_DATA", name: "P_DATA", description: "Field" },
      {
        method: "DESCRIBE_BY_DATA",
        name: "P_DESCR_REF",
        description: "Reference to description object",
      },
    ]);
    expect(bound.get("DESCRIBE_BY_NAME")?.map((p) => p.name)).toEqual([
      "P_DESCR_REF",
      "P_NAME",
      "TYPE_NOT_FOUND",
    ]);

    const marker = readSnapshot<GoldenClassOverviewData>("intf-overview-marker.json").response.data;
    expect(marker.name).toBe("IF_SERIALIZABLE_OBJECT");
    expect(marker.methods).toHaveLength(0);
    expect(Array.isArray(marker.implementingClasses)).toBe(true);

    const http = readSnapshot<GoldenClassOverviewData>("intf-overview-methods.json").response.data;
    expect(http.name).toBe("IF_HTTP_CLIENT");
    expect(http.methods).toHaveLength(18);
    expect(http.methods.every((method) => !("parameters" in method))).toBe(true);
    expect(http.parameters.length).toBe(54);
    expect(
      bindTopLevelParameters(http)
        .get("AUTHENTICATE")
        ?.map((p) => p.name),
    ).toContain("PASSWORD");
  });

  it("normalizes Go sidecar PR wire payloads and forwards WS push events via createSapPrBridge", async () => {
    const inspect = readSnapshot<{ trkorr: string; env: string; tasks: unknown[] }>(
      "cts-transport-inspect.json",
    ).response.data;
    const dumps = readSnapshot<{ items: Array<{ id: string }> }>("st22-dumps-list.json").response
      .data;
    expect(inspect.trkorr).toMatch(/^DEVK\d+$/);
    expect(Array.isArray(inspect.tasks)).toBe(true);
    expect(dumps.items.length).toBeGreaterThan(0);

    const prWire: SapPullRequest = {
      id: "sap-pr-wire-160",
      number: 146,
      title: "Fix class overview parameters",
      state: "needs_attention",
      workspaceId: "ws-wire-160",
      profileId: "erp-dev-sample",
      baseEnv: "DEV" as const,
      headCommitOid: "oid-head-2",
      resolvedTransport: inspect.trkorr,
      createdAt: "2026-12-21T08:00:00Z",
      updatedAt: "2026-12-21T08:05:00Z",
      commits: [
        {
          oid: "oid-head-2",
          title: "Attach top-level parameters",
          touchedObjects: [{ objectType: "CLASS", objectName: "CL_ABAP_TYPEDESCR" }],
          steps: [{ operation: "sap_write_source", path: "src/zcl_sample.clas.abap" }],
        } as never,
      ],
      checks: [
        {
          id: "syntax_arch",
          status: "failure",
          required: true,
          commitOid: "oid-head-2",
          description: "Syntax check failed",
        } as never,
        {
          id: "atc_gate",
          status: "warning" as never,
          required: false,
          log: "Advisory post-publish ATC finding",
        } as never,
      ],
      reconcileReport: {
        recordedSteps: 1,
        conflictReason: "partial_write",
      } as never,
      comments: [
        {
          id: "c-root",
          kind: "issue-comment",
          body: "Check top-level parameters",
          replyToCommentId: null,
        } as never,
        {
          id: "c-reply",
          kind: "issue-comment",
          body: "Confirmed on CL_ABAP_TYPEDESCR",
          replyToCommentId: "c-root",
        } as never,
      ],
    };

    const status = summarizeSapPrStatus(
      prWire,
      { profileId: "erp-dev-sample", system: "DEV", environment: "DEV", readOnly: false },
      [
        {
          id: "job-merge-1",
          kind: "pr_merge",
          state: "failed",
          completedSteps: 1,
          totalSteps: 2,
          errorCode: "PARTIAL_WRITE",
          errorMessage: "Stopped on step 2",
        } as never,
      ],
      "warn",
      [],
    );

    expect(status.pr).toMatchObject({
      number: 146,
      rawState: "needs_attention",
      state: "partial",
      hasRecordedWrites: true,
    });
    expect(status.transport.trkorr).toBe(inspect.trkorr);
    expect(status.checks.blocking).toEqual(["syntax_arch"]);
    expect(status.checks.entries[1]).toMatchObject({ kind: "atc_gate", status: "neutral" });
    expect(status.comments.general[0]).toMatchObject({ id: "c-root", answerState: "answered" });
    expect(status.content.changedPaths).toEqual(["src/zcl_sample.clas.abap"]);

    const emitter: {
      send: ((topic: SapAdePushTopic, payload: Record<string, unknown>) => void) | null;
    } = { send: null };
    const rpcCall = vi.fn(async (method: string) => {
      if (method === "sap.pr.list") {
        return { ok: true, data: { prs: [prWire] } };
      }
      return { ok: true, data: {} };
    });
    const bridge = createSapPrBridge({
      goHost: { rpcCall } as never,
      subscribeTopic: (listener) => {
        emitter.send = listener;
        return () => {
          emitter.send = null;
        };
      },
    });

    const received: SapPrBridgeEvent[] = [];
    const unsubscribe = bridge.subscribePrEvents((event) => {
      received.push(event);
    });

    const listed = await bridge.listPrs({ includeClosed: true });
    expect(listed.prs).toHaveLength(1);
    expect(listed.prs?.[0]?.id).toBe("sap-pr-wire-160");

    emitter.send?.("sap.pr.changed", { prId: prWire.id, pr: prWire, state: "needs_attention" });
    emitter.send?.("sap.pr.reviewSubmitted", {
      prId: prWire.id,
      review: { id: "rev-1", verdict: "approve" },
    });
    emitter.send?.("sap.job.changed", { jobId: "job-merge-1", state: "failed" });
    emitter.send?.("sap.pr.mergeProgress", { prId: prWire.id, completedSteps: 1, totalSteps: 2 });
    emitter.send?.("sap.settings.changed" as SapAdePushTopic, { ignored: true });
    unsubscribe();

    expect(received.map((event) => event.topic)).toEqual([
      "sap.pr.changed",
      "sap.pr.reviewSubmitted",
      "sap.job.changed",
      "sap.pr.mergeProgress",
    ]);
  });

  it("forwards both current wire and extended sap.pr.reviewSubmitted payloads without losing ownerThreadId or inlineComments (#166)", () => {
    const emitter: {
      send: ((topic: SapAdePushTopic, payload: Record<string, unknown>) => void) | null;
    } = { send: null };
    const bridge = createSapPrBridge({
      goHost: { rpcCall: vi.fn(async () => ({ ok: true, data: {} })) } as never,
      subscribeTopic: (listener) => {
        emitter.send = listener;
        return () => {
          emitter.send = null;
        };
      },
    });

    const received: SapPrBridgeEvent[] = [];
    const unsubscribe = bridge.subscribePrEvents((event) => {
      received.push(event);
    });

    // Current wire format: top-level decision/verdict/agentSignal without review object
    emitter.send?.("sap.pr.reviewSubmitted", {
      prId: "sap-pr-166",
      prNumber: 166,
      repository: "sap-pr/dev",
      decision: "changes-requested",
      verdict: "request-changes",
      agentSignal: { threadId: "thr-owner-166", summary: "Fix sy-subrc check" },
    });

    // Extended format: ownerThreadId, review, inlineComments, threads
    emitter.send?.("sap.pr.reviewSubmitted", {
      prId: "sap-pr-166",
      prNumber: 166,
      repository: "sap-pr/dev",
      ownerThreadId: "thr-owner-166",
      review: { id: "rev-166", verdict: "comment", body: "Please check edge case" },
      inlineComments: [{ path: "src/zcl.clas.abap", line: 24, body: "Missing guard" }],
      threads: [{ path: "src/zcl.clas.abap", line: 30, comments: [{ body: "Extract method" }] }],
    });
    unsubscribe();

    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({
      topic: "sap.pr.reviewSubmitted",
      payload: {
        prId: "sap-pr-166",
        decision: "changes-requested",
        verdict: "request-changes",
        agentSignal: { threadId: "thr-owner-166", summary: "Fix sy-subrc check" },
      },
    });
    expect(received[1]).toMatchObject({
      topic: "sap.pr.reviewSubmitted",
      payload: {
        prId: "sap-pr-166",
        ownerThreadId: "thr-owner-166",
        review: { id: "rev-166", verdict: "comment", body: "Please check edge case" },
        inlineComments: [{ path: "src/zcl.clas.abap", line: 24, body: "Missing guard" }],
        threads: [{ path: "src/zcl.clas.abap", line: 30, comments: [{ body: "Extract method" }] }],
      },
    });
  });

  it("reports hasRecordedWrites=null when unknownSteps > 0, recoveryBlock is active, or pendingTransportCreate is set (#229)", () => {
    const basePr = {
      id: "sap-pr-229",
      number: 229,
      repository: "sap-pr/dev",
      workspaceId: "ws-1",
      baseEnv: "DEV" as const,
      profileId: "erp-dev-sample",
      title: "Recovery safety",
      state: "needs_attention" as const,
      headCommitOid: "oid-1",
      createdAt: "2026-12-23T06:00:00Z",
      updatedAt: "2026-12-23T06:05:00Z",
      commits: [],
      checks: [],
    };
    const binding = {
      profileId: "erp-dev-sample",
      system: "DEV",
      environment: "DEV",
      readOnly: false,
    };

    const withUnknown = summarizeSapPrStatus(
      {
        ...basePr,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          recordedSteps: 0,
          remainingSteps: 2,
          unknownSteps: 1,
        },
      },
      binding,
      [],
      "warn",
      [],
    );
    expect(withUnknown.pr?.hasRecordedWrites).toBeNull();

    const withPendingCreate = summarizeSapPrStatus(
      {
        ...basePr,
        state: "open",
        pendingTransportCreate: true,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          recordedSteps: 0,
        },
      },
      binding,
      [],
      "warn",
      [],
    );
    expect(withPendingCreate.pr?.hasRecordedWrites).toBeNull();

    const withRecoveryBlock = summarizeSapPrStatus(
      {
        ...basePr,
        state: "open",
        recoveryBlock: {
          active: true,
          reason: "pending_publication",
        },
      },
      binding,
      [],
      "warn",
      [],
    );
    expect(withRecoveryBlock.pr?.hasRecordedWrites).toBeNull();

    const withUnknownOutcome = summarizeSapPrStatus(
      {
        ...basePr,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          outcome: "unknown",
          recordedSteps: 0,
        },
      },
      binding,
      [],
      "warn",
      [],
    );
    expect(withUnknownOutcome.pr?.hasRecordedWrites).toBeNull();

    const withCreatingTransportPhase = summarizeSapPrStatus(
      {
        ...basePr,
        state: "open",
        mergeJob: {
          jobId: "j-tr",
          state: "failed",
          phase: "creating_transport",
          completedSteps: 0,
        },
      },
      binding,
      [],
      "warn",
      [],
    );
    expect(withCreatingTransportPhase.pr?.hasRecordedWrites).toBeNull();

    for (const code of [
      "RECONCILE_START_FAILED",
      "reconcile_required",
      "SAP_PR_PENDING_PUBLICATION",
    ]) {
      const viaConflict = summarizeSapPrStatus(
        {
          ...basePr,
          reconcileReport: {
            checkedAt: "2026-12-23T08:00:00Z",
            recordedSteps: 0,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: code,
          },
        },
        binding,
        [],
        "warn",
        [],
      );
      expect(viaConflict.pr?.hasRecordedWrites, `conflict:${code}`).toBeNull();

      const viaJob = summarizeSapPrStatus(
        {
          ...basePr,
          state: "open",
          mergeJob: {
            jobId: `j-${code}`,
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: code,
          },
        },
        binding,
        [],
        "warn",
        [],
      );
      expect(viaJob.pr?.hasRecordedWrites, `job:${code}`).toBeNull();
    }
  });

  it("maintains 2x2 compatibility across v1.5.0 legacy and v1.6.0 typed wire contracts (#267)", () => {
    const binding = {
      profileId: "erp-dev-sample",
      system: "DEV",
      environment: "DEV",
      readOnly: false,
    };

    // v1.6.0 checkpoint_pending + sapConfirmedAt + pendingCheckpoint + string driftedObjects
    const v160Pr: SapPullRequest = {
      id: "sap-pr-v160",
      number: 267,
      title: "Checkpoint pending PR",
      state: "checkpoint_pending",
      workspaceId: "ws-v160",
      profileId: "erp-dev-sample",
      baseEnv: "DEV",
      resolvedTransport: "DEVK900267",
      sapConfirmedAt: "2026-12-25T10:00:00Z",
      pendingCheckpoint: {
        commitOid: "oid-v160",
        transport: "DEVK900267",
        confirmedAt: "2026-12-25T10:00:00Z",
        completedSteps: 2,
        totalSteps: 2,
        attempts: 1,
        lastErrorCode: "CHECKPOINT_SYNC_FAILED",
        lastError: "Local git checkpoint failed",
      },
      reconcileReport: {
        checkedAt: "2026-12-25T10:01:00Z",
        outcome: "checkpoint_pending",
        driftedObjects: ["CLAS:ZCL_DEMO"],
        recordedSteps: 2,
        remainingSteps: 0,
        unknownSteps: 0,
      },
      createdAt: "2026-12-25T09:50:00Z",
      updatedAt: "2026-12-25T10:01:00Z",
      commits: [
        {
          oid: "oid-v160",
          contentHash: "a".repeat(64),
          title: "Update ZCL_DEMO",
          additions: 4,
          deletions: 1,
          changedFiles: 1,
        },
      ],
    };
    const v160Status = summarizeSapPrStatus(v160Pr, binding, [], "warn", []);
    expect(v160Status.pr?.state).toBe("checkpoint_pending");
    expect(v160Status.pr?.hasRecordedWrites).toBe(true);
    expect(v160Status.pr?.sapConfirmedAt).toBe("2026-12-25T10:00:00Z");
    expect(v160Status.pr?.pendingCheckpoint?.lastErrorCode).toBe("CHECKPOINT_SYNC_FAILED");
    expect(v160Status.next[0]).toContain("checkpoint finalization");

    // v1.5.0 legacy payload (no sapConfirmedAt, no pendingCheckpoint, array recordedSteps) still succeeds
    const legacyPr = {
      id: "sap-pr-v150",
      number: 150,
      title: "Legacy v1.5.0 PR",
      state: "needs_attention",
      workspaceId: "ws-v150",
      profileId: "erp-dev-sample",
      baseEnv: "DEV",
      reconcileReport: {
        checkedAt: "2026-12-20T08:00:00Z",
        outcome: "needs_attention",
        recordedSteps: [{ id: "step-1" }],
        remainingSteps: [{ id: "step-2" }],
      },
      createdAt: "2026-12-20T07:50:00Z",
      updatedAt: "2026-12-20T08:00:00Z",
      commits: [],
    } as unknown as SapPullRequest;
    const legacyStatus = summarizeSapPrStatus(legacyPr, binding, [], "warn", []);
    expect(legacyStatus.pr?.state).toBe("partial");
    expect(legacyStatus.pr?.hasRecordedWrites).toBe(true);
    expect(legacyStatus.pr?.sapConfirmedAt).toBeUndefined();
    expect(legacyStatus.pr?.pendingCheckpoint).toBeUndefined();
  });
});
