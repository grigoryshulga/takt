import { describe, expect, it } from "vite-plus/test";
import { computeRenderedDiffDigest } from "../core/provenance";
import { writeDiffDocument, type DiffDocumentMetadata } from "../core/models";
import { SapRpcError } from "../core/sapApiClient";
import {
  applyMethodReconcileResult,
  buildDiffDecisionActionEvent,
  buildDiffDecisionErrorActionEvent,
  buildDiffDecisionOutcomeChatEvent,
  resolveDiffPlanStoreStatus,
} from "./SapDiffPane";
import { formatSapAgentActionMessage } from "../core/sapAgentBridge";
import {
  buildDiffDecisionOutcomeInfo,
  classifyDecisionError,
  classifyDecisionState,
  classifyRenderedError,
  createDiffLifecycleController,
  evaluateDiffGate,
  extractSapErrorCode,
  formatStaleDiffMessage,
  isApprovalMissingFromServer,
  isMissingDiffApprovalError,
  missingApprovalDiffMessage,
  normalizeDiffPath,
  parseDiffPayload,
  partialStoppedDiffMessage,
  requestDiffRefresh,
  shouldAutoCloseDiffAfterDecision,
  uncertainDiffMessage,
  unresolvedOperationIds,
} from "./useDiffProvenance";

const reviewDigest = "a".repeat(64);
const patch = [
  "--- a/zcl_second.abap",
  "+++ b/zcl_second.abap",
  "@@ -1,1 +1,1 @@",
  "-old second",
  "+new second",
  "--- a/zcl_first.abap",
  "+++ b/zcl_first.abap",
  "@@ -1,1 +1,1 @@",
  "-old first",
  "+new first",
  "",
].join("\n");

const metadata: DiffDocumentMetadata = {
  version: 1,
  files: [
    {
      added: 1,
      deleted: 1,
      object: { name: "ZCL_SECOND", type: "CLAS" },
      path: "zcl_second.abap",
      status: "modified",
      stepIndex: 2,
    },
    {
      added: 1,
      deleted: 1,
      object: { name: "ZCL_FIRST", type: "CLAS" },
      path: "zcl_first.abap",
      status: "modified",
      stepIndex: 1,
    },
  ],
  warnings: [],
  approval: {
    canApprove: true,
    id: "review-1",
    kind: "method",
    systemLabel: "DEV/100",
    transport: "DEVK900001",
  },
  reviewDigest,
  target: { name: "ZCL_FIRST", type: "CLAS" },
  token: "token-1",
  workspaceId: "workspace-1",
};

function rawPayload() {
  return writeDiffDocument(metadata, patch);
}

describe("diff provenance", () => {
  it("hashes the exact rendered document with SHA-256", async () => {
    expect(await computeRenderedDiffDigest("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const document = rawPayload();
    const digest = await computeRenderedDiffDigest(document);
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(digest).toBe(await computeRenderedDiffDigest(document));
  });

  it("keeps the dependency order written by the server", () => {
    const parsed = parseDiffPayload({
      ...metadata,
      rawText: rawPayload(),
      state: "confirmed",
    });
    expect(parsed.files.map((file) => file.entry.path)).toEqual([
      "zcl_second.abap",
      "zcl_first.abap",
    ]);
    expect(parsed.files.map((file) => file.entry.stepIndex)).toEqual([2, 1]);
    expect(parsed.identity?.token).toBe("token-1");
    expect(parsed.approval?.canApprove).toBe(true);
    expect(parsed.stale).toBe(false);
  });

  it("locks approve and reject until the rendered digest is confirmed", () => {
    const locked = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      rendered: false,
      settled: false,
      stale: false,
    });
    expect(locked.canApprove).toBe(false);
    expect(locked.canReject).toBe(false);

    const unlocked = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      rendered: true,
      settled: false,
      stale: false,
    });
    expect(unlocked.canApprove).toBe(true);
    expect(unlocked.canReject).toBe(true);
  });

  it("keeps reject available for a stale snapshot while blocking approve", () => {
    const stale = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      rendered: true,
      settled: false,
      stale: true,
    });
    expect(stale.canApprove).toBe(false);
    expect(stale.canReject).toBe(true);
    expect(stale.reason).toContain("устарел");
  });

  it("marks an uncertain network failure as unrecoverable until SAP is checked while preserving real reason and code", () => {
    const uncertain = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: false,
        httpStatus: 504,
        message: "gateway timeout",
      }),
    );
    expect(uncertain.status).toBe("uncertain");
    expect(uncertain.retryAllowed).toBe(false);
    expect(uncertain.message).toBe("gateway timeout");
    expect(uncertain.errorCode).toBe("HTTP_504");

    const readbackMismatch = classifyDecisionError(
      new SapRpcError({
        code: "READBACK_MISMATCH",
        deterministicRejection: false,
        httpStatus: 500,
        message: "SAP сохранил исходник, но обратное чтение отличается.",
        reviewState: "unknown",
      }),
    );
    expect(readbackMismatch).toMatchObject({
      errorCode: "READBACK_MISMATCH",
      message: "SAP сохранил исходник, но обратное чтение отличается.",
      retryAllowed: false,
      status: "uncertain",
    });

    const ownTaskRequired = classifyDecisionError(
      new SapRpcError({
        code: "OWN_TASK_REQUIRED",
        deterministicRejection: true,
        httpStatus: 409,
        message: "Choose a Workbench request with a modifiable task owned by the SAP user.",
      }),
    );
    expect(ownTaskRequired).toMatchObject({
      errorCode: "OWN_TASK_REQUIRED",
      retryAllowed: true,
      status: "error",
    });

    expect(
      extractSapErrorCode(
        new SapRpcError({
          code: "rpc_error",
          deterministicRejection: false,
          httpStatus: 500,
          message: "[OWN_TASK_REQUIRED] Требуется собственная задача CTS",
        }),
      ),
    ).toBe("OWN_TASK_REQUIRED");

    const gate = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      rendered: true,
      settled: false,
      stale: false,
      uncertain: true,
    });
    expect(gate.canApprove).toBe(false);
    expect(gate.canReject).toBe(false);
  });

  it("keeps a deterministic rejection retryable", () => {
    const rejected = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: true,
        httpStatus: 400,
        message: "Снимок не совпадает",
      }),
    );
    expect(rejected.status).toBe("error");
    expect(rejected.retryAllowed).toBe(true);
  });
});

describe("diff provenance decisions", () => {
  it("keeps reject available when the snapshot cannot be approved", () => {
    const gate = evaluateDiffGate({
      busy: false,
      canApprove: false,
      hasApproval: true,
      hasIdentity: true,
      rendered: true,
      settled: false,
      stale: false,
    });
    expect(gate.canApprove).toBe(false);
    expect(gate.canReject).toBe(true);
    expect(gate.reason).toContain("недоступно");
  });

  it("classifies reject and partial_stopped states as settled", () => {
    expect(classifyDecisionState("dismissed", "reject")).toMatchObject({
      settled: true,
      status: "decided",
      tone: "success",
    });
    expect(classifyDecisionState("rejected", "reject")).toMatchObject({
      settled: true,
      status: "decided",
      tone: "success",
    });
    expect(classifyDecisionState("partial_stopped", "approve")).toMatchObject({
      message: partialStoppedDiffMessage,
      settled: true,
      status: "decided",
      tone: "warning",
    });
    expect(partialStoppedDiffMessage).toContain("«Публикации»");
    expect(shouldAutoCloseDiffAfterDecision("confirmed")).toBe(true);
    expect(shouldAutoCloseDiffAfterDecision("rejected")).toBe(true);
    expect(shouldAutoCloseDiffAfterDecision("dismissed")).toBe(true);
    expect(shouldAutoCloseDiffAfterDecision("partial_stopped")).toBe(false);
    expect(shouldAutoCloseDiffAfterDecision("unknown")).toBe(false);
    expect(shouldAutoCloseDiffAfterDecision("stale")).toBe(false);
    expect(classifyDecisionState("unknown", "approve")).toMatchObject({
      message: uncertainDiffMessage,
      settled: false,
      status: "uncertain",
    });
  });

  it("classifies stale errors and fails closed for non-SAP errors", () => {
    const stale = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: true,
        httpStatus: 409,
        message: "Снимок устарел",
        reviewState: "stale",
      }),
    );
    expect(stale).toMatchObject({ retryAllowed: false, status: "stale" });

    const unknown = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: true,
        httpStatus: 409,
        message: "Состояние неизвестно",
        reviewState: "unknown",
      }),
    );
    expect(unknown).toMatchObject({
      errorCode: "HTTP_409",
      message: "Состояние неизвестно",
      retryAllowed: false,
      status: "uncertain",
    });

    expect(classifyDecisionError(new Error("socket dropped"))).toMatchObject({
      message: "socket dropped",
      retryAllowed: false,
      status: "uncertain",
    });

    expect(classifyDecisionError(new Error(""))).toMatchObject({
      message: uncertainDiffMessage,
      retryAllowed: false,
      status: "uncertain",
    });
  });

  it("rejects a patch whose file names disagree with the summary", () => {
    const only = metadata.files[0]!;
    expect(() =>
      parseDiffPayload({
        ...metadata,
        files: [only],
        rawText: writeDiffDocument({ ...metadata, files: [only] }, patch),
        state: "confirmed",
      }),
    ).toThrow("Имена файлов в файле .patch и в сводке различаются.");
  });

  it("normalizes path prefixes and separators when matching document.sources", () => {
    expect(normalizeDiffPath("a/src/zcl_first.abap")).toBe("src/zcl_first.abap");
    expect(normalizeDiffPath("b/src/zcl_first.abap")).toBe("src/zcl_first.abap");
    expect(normalizeDiffPath("./src/zcl_first.abap")).toBe("src/zcl_first.abap");
    expect(normalizeDiffPath("/src/zcl_first.abap")).toBe("src/zcl_first.abap");
    expect(normalizeDiffPath("src\\zcl_first.abap")).toBe("src/zcl_first.abap");
    expect(normalizeDiffPath("./b/src\\zcl_first.abap")).toBe("src/zcl_first.abap");

    const prefixedPatch = [
      "diff --git a/src/zcl_first.abap b/src/zcl_first.abap",
      "--- a/src/zcl_first.abap",
      "+++ b/src/zcl_first.abap",
      "@@ -1,1 +1,1 @@",
      "-old first",
      "+new first",
      "diff --git a/src/zcl_second.abap b/src/zcl_second.abap",
      "--- a/src/zcl_second.abap",
      "+++ b/src/zcl_second.abap",
      "@@ -1,1 +1,1 @@",
      "-old second",
      "+new second",
      "",
    ].join("\n");
    const docMeta: DiffDocumentMetadata = {
      ...metadata,
      files: [
        { added: 1, deleted: 1, path: "./src\\zcl_first.abap", status: "modified" },
        { added: 1, deleted: 1, path: "/src/zcl_second.abap", status: "modified" },
      ],
    };
    const parsed = parseDiffPayload({
      ...docMeta,
      rawText: writeDiffDocument(docMeta, prefixedPatch, [
        ["b/src\\zcl_first.abap", "old first\n", "new first\n"],
      ]),
      state: "confirmed",
    });

    expect(parsed.files.map((file) => file.entry.path)).toEqual([
      "src/zcl_first.abap",
      "src/zcl_second.abap",
    ]);
    expect(parsed.files[0]?.metadata.isPartial).toBe(false);
    expect(parsed.files[1]?.metadata.isPartial).toBe(true);
  });

  it("hydrates new, deleted, and pure-rename patches with sources without throwing", () => {
    const gitPatch = [
      "diff --git a/zcl_new.abap b/zcl_new.abap",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/zcl_new.abap",
      "@@ -0,0 +1,2 @@",
      "+line 1",
      "+line 2",
      "diff --git a/zcl_del.abap b/zcl_del.abap",
      "deleted file mode 100644",
      "--- a/zcl_del.abap",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-old 1",
      "-old 2",
      "diff --git a/zcl_from.abap b/zcl_to.abap",
      "similarity index 100%",
      "rename from zcl_from.abap",
      "rename to zcl_to.abap",
      "",
    ].join("\n");
    const docMeta: DiffDocumentMetadata = {
      files: [
        { added: 2, deleted: 0, path: "zcl_new.abap", status: "added" },
        { added: 0, deleted: 2, path: "zcl_del.abap", status: "deleted" },
        { added: 0, deleted: 0, path: "zcl_to.abap", status: "renamed" },
      ],
      version: 1,
      warnings: [],
    };
    const parsed = parseDiffPayload({
      ...docMeta,
      rawText: writeDiffDocument(docMeta, gitPatch, [
        ["zcl_new.abap", "", "line 1\nline 2\n"],
        ["zcl_del.abap", "old 1\nold 2\n", ""],
        ["zcl_to.abap", "same\n", "same\n"],
      ]),
    });

    expect(parsed.files).toHaveLength(3);
    expect(parsed.files.every((file) => !file.metadata.isPartial)).toBe(true);
  });
});

describe("diff lifecycle under StrictMode replay", () => {
  it("replaces the aborted controller and lets sap.diff.rendered complete on remount", async () => {
    const lifecycle = createDiffLifecycleController();
    const firstMount = lifecycle.install();
    expect(firstMount.signal.aborted).toBe(false);

    lifecycle.dispose(firstMount);
    expect(firstMount.signal.aborted).toBe(true);

    const remount = lifecycle.ensure();
    expect(remount).not.toBe(firstMount);
    expect(remount.signal.aborted).toBe(false);

    const request = async (
      method: string,
      options: { signal: AbortSignal },
    ): Promise<{ state: "confirmed" }> => {
      if (options.signal.aborted) throw new DOMException("Aborted", "AbortError");
      expect(method).toBe("sap.diff.rendered");
      return { state: "confirmed" };
    };
    await expect(request("sap.diff.rendered", { signal: remount.signal })).resolves.toEqual({
      state: "confirmed",
    });

    const secondInstall = lifecycle.install();
    expect(secondInstall).not.toBe(remount);
    expect(remount.signal.aborted).toBe(true);
    expect(secondInstall.signal.aborted).toBe(false);
  });

  it("does not reuse an aborted controller from ensure", () => {
    const lifecycle = createDiffLifecycleController();
    const first = lifecycle.ensure();
    first.abort();
    const second = lifecycle.ensure();
    expect(second).not.toBe(first);
    expect(second.signal.aborted).toBe(false);
  });

  it("classifies stale sap.diff.rendered errors as stale instead of red error", () => {
    const stale = classifyRenderedError(
      new SapRpcError({
        deterministicRejection: true,
        httpStatus: 409,
        message: "Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.",
        reviewState: "stale",
      }),
    );
    expect(stale).toEqual({
      message: "Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.",
      status: "stale",
    });

    const focusError = classifyRenderedError(
      new SapRpcError({
        deterministicRejection: true,
        httpStatus: 400,
        message: "Откройте нужное SAP-worktree и повторите действие.",
      }),
    );
    expect(focusError).toEqual({
      message: "Откройте нужное SAP-worktree и повторите действие.",
      status: "error",
    });
  });

  it("reopens an operation diff via sap.operations.diff when sap.diff.refresh fails as stale", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = {
      request: async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.diff.refresh") {
          throw new SapRpcError({
            deterministicRejection: true,
            httpStatus: 409,
            message: "Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.",
            reviewState: "stale",
          });
        }
        return { canApprove: true, path: "fresh.sap-review.diff", reviewDigest, token: "token-2" };
      },
    } as Parameters<typeof requestDiffRefresh>[0]["client"];

    const outcome = await requestDiffRefresh({
      client,
      identity: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      operationId: "plan-42",
      workspaceId: "ws-1",
    });
    expect(outcome).toEqual({
      message: "Открыто обновлённое сравнение.",
      reopened: true,
      status: "confirmed",
    });
    expect(calls).toEqual([
      {
        method: "sap.diff.refresh",
        params: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      },
      {
        method: "sap.operations.diff",
        params: { id: "plan-42", refresh: true, workspaceId: "ws-1" },
      },
    ]);
  });

  it("returns confirmed status and resets stale when sap.diff.refresh succeeds directly", async () => {
    const client = {
      request: async (method: string) => {
        expect(method).toBe("sap.diff.refresh");
        return { message: "Снимок обновлён.", state: "confirmed" };
      },
    } as Parameters<typeof requestDiffRefresh>[0]["client"];

    const outcome = await requestDiffRefresh({
      client,
      identity: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      workspaceId: "ws-1",
    });
    expect(outcome).toEqual({
      message: "Снимок обновлён.",
      reopened: true,
      status: "confirmed",
    });
  });

  it("keeps stale status with server reason when reopening the operation diff also reports stale", async () => {
    const client = {
      request: async (method: string) => {
        if (method === "sap.diff.refresh") {
          return { state: "stale" };
        }
        throw new SapRpcError({
          deterministicRejection: true,
          httpStatus: 409,
          message: "SAP preflight facts changed. Prepare and review a new operation.",
          reviewState: "stale",
        });
      },
    } as Parameters<typeof requestDiffRefresh>[0]["client"];

    const outcome = await requestDiffRefresh({
      client,
      identity: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      operationId: "plan-42",
      workspaceId: "ws-1",
    });
    expect(outcome).toEqual({
      message: "SAP preflight facts changed. Prepare and review a new operation.",
      reopened: false,
      status: "stale",
    });
  });
});

describe("Issue #65: missing publication approval cleanup", () => {
  const notFound = (message = "SAP operation not found in this worktree and route.") =>
    new SapRpcError({
      code: "not_found",
      deterministicRejection: true,
      httpStatus: 404,
      message,
    });

  it("recognizes lost proposals from RPC codes, HTTP 404, and the sidecar message", () => {
    expect(isMissingDiffApprovalError(notFound())).toBe(true);
    expect(
      isMissingDiffApprovalError(
        new SapRpcError({
          deterministicRejection: false,
          httpStatus: 400,
          message: "SAP operation not found in this worktree and route.",
        }),
      ),
    ).toBe(true);
    expect(
      isMissingDiffApprovalError(
        new SapRpcError({
          deterministicRejection: false,
          httpStatus: 504,
          message: "gateway timeout",
        }),
      ),
    ).toBe(false);
    expect(classifyDecisionError(notFound())).toEqual({
      message: missingApprovalDiffMessage,
      retryAllowed: false,
      status: "missing",
    });
  });

  it("drops the card when the server proposal list or aggregate count no longer contains it", () => {
    expect(
      isApprovalMissingFromServer({
        approvalId: "plan-42",
        kind: "operation",
        operationIds: ["plan-1"],
      }),
    ).toBe(true);
    expect(
      isApprovalMissingFromServer({
        approvalId: "plan-42",
        kind: "operation",
        operationIds: ["plan-42"],
      }),
    ).toBe(false);
    expect(
      isApprovalMissingFromServer({
        approvalId: "plan-42",
        kind: "operation",
        pendingApprovals: 0,
      }),
    ).toBe(true);
    expect(
      isApprovalMissingFromServer({
        approvalId: "plan-42",
        kind: "operation",
        pendingApprovals: 2,
      }),
    ).toBe(false);
    expect(
      isApprovalMissingFromServer({
        approvalId: "review-42",
        kind: "method",
        pendingApprovals: 0,
      }),
    ).toBe(false);
    expect(
      unresolvedOperationIds([
        { id: "plan-pending", state: "pending" },
        { id: "plan-unknown", state: "unknown" },
        { id: "plan-partial", state: "partial_stopped" },
        { id: "plan-confirmed", state: "confirmed" },
        { id: "plan-dismissed", state: "dismissed" },
        { id: "plan-rejected", state: "rejected" },
      ]),
    ).toEqual(["plan-pending", "plan-unknown", "plan-partial"]);
    expect(
      isApprovalMissingFromServer({
        approvalId: "plan-dismissed",
        kind: "operation",
        operationIds: unresolvedOperationIds([{ id: "plan-dismissed", state: "dismissed" }]),
      }),
    ).toBe(true);
  });

  it("returns a missing refresh outcome when the operation is gone even after reopening the diff", async () => {
    const calls: string[] = [];
    const client = {
      request: async (method: string) => {
        calls.push(method);
        if (method === "sap.diff.refresh") {
          throw new SapRpcError({
            deterministicRejection: true,
            httpStatus: 409,
            message: "Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.",
            reviewState: "stale",
          });
        }
        throw notFound();
      },
    } as Parameters<typeof requestDiffRefresh>[0]["client"];

    const outcome = await requestDiffRefresh({
      client,
      identity: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      operationId: "plan-42",
      workspaceId: "ws-1",
    });
    expect(outcome).toEqual({
      message: missingApprovalDiffMessage,
      reopened: false,
      status: "missing",
    });
    expect(calls).toEqual(["sap.diff.refresh", "sap.operations.diff"]);
  });

  it("blocks approve but keeps reject clickable for missing proposals without a rendered digest", () => {
    const missing = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: false,
      missing: true,
      rendered: false,
      settled: false,
      stale: false,
    });
    expect(missing.canApprove).toBe(false);
    expect(missing.canReject).toBe(true);
    expect(missing.reason).toBe(missingApprovalDiffMessage);

    const busy = evaluateDiffGate({
      busy: true,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      missing: true,
      rendered: true,
      settled: false,
      stale: false,
    });
    expect(busy.canReject).toBe(false);

    const staleWithoutIdentity = evaluateDiffGate({
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: false,
      missing: false,
      rendered: false,
      settled: false,
      stale: true,
    });
    expect(staleWithoutIdentity.canApprove).toBe(false);
    expect(staleWithoutIdentity.canReject).toBe(true);
  });

  it("returns missing refresh status when sap.diff.refresh reports operation not found without throwing", async () => {
    const client = {
      request: async () => ({
        message: "SAP operation not found in this worktree and route",
        state: "error",
      }),
    } as Parameters<typeof requestDiffRefresh>[0]["client"];

    const outcome = await requestDiffRefresh({
      client,
      identity: { reviewDigest, token: "token-1", workspaceId: "ws-1" },
      operationId: "plan-42",
      workspaceId: "ws-1",
    });
    expect(outcome).toEqual({
      message: missingApprovalDiffMessage,
      reopened: false,
      status: "missing",
    });
  });
});

describe("Issue #73: method reconcile pending/notSubmitted handling", () => {
  it("clears uncertain state and shows diagnostic when method reconcile returns pending/notSubmitted", () => {
    const calls: Array<{ readonly fn: string; readonly args: unknown[] }> = [];
    const provenance = {
      errorCode: "SAP_OPERATION_UNRESOLVED",
      markReconciled: (message?: string) => calls.push({ fn: "markReconciled", args: [message] }),
      clearUncertain: (message?: string) => calls.push({ fn: "clearUncertain", args: [message] }),
      recordReconcileDiagnostic: (message: string, code?: string | null) =>
        calls.push({ fn: "recordReconcileDiagnostic", args: [message, code] }),
    };

    applyMethodReconcileResult(
      {
        state: "pending",
        notSubmitted: true,
        canPrepare: true,
        diagnostic: "Изменение не отправлялось в SAP, можно подтвердить заново.",
      },
      provenance,
    );

    expect(calls).toEqual([
      {
        fn: "clearUncertain",
        args: ["Изменение не отправлялось в SAP, можно подтвердить заново."],
      },
    ]);
  });
});

describe("Issue #74: stale method diff gate and STALE_SOURCE classification", () => {
  it("instructs to return to Публикация and re-check when a method diff is stale", () => {
    const staleMethod = evaluateDiffGate({
      approvalKind: "method",
      busy: false,
      canApprove: true,
      hasApproval: true,
      hasIdentity: true,
      rendered: true,
      settled: false,
      stale: true,
    });
    expect(staleMethod.canApprove).toBe(false);
    expect(staleMethod.canReject).toBe(true);
    expect(staleMethod.reason).toContain("Публикация");
    expect(staleMethod.reason).toContain("Проверить");

    const fromGeneric = formatStaleDiffMessage(
      "method",
      "Снимок сравнения устарел. Обновите его из SAP или заново откройте предпросмотр.",
    );
    expect(fromGeneric).not.toContain("Обновите его из SAP");
    expect(fromGeneric).toContain("Публикация");
    expect(fromGeneric).toContain("Проверить");

    const fromPartial = formatStaleDiffMessage("method", "Публикация устарела.");
    expect(fromPartial).toContain("Публикация устарела.");
    expect(fromPartial).toContain("Проверить");
  });

  it("classifies STALE_SOURCE RPC errors as stale", () => {
    const classified = classifyDecisionError(
      new SapRpcError({
        code: "STALE_SOURCE",
        deterministicRejection: true,
        httpStatus: 409,
        message: "Версия метода в SAP изменилась.",
      }),
    );
    expect(classified).toMatchObject({
      retryAllowed: false,
      status: "stale",
    });
  });
});

describe("v1.2.5 diff approval outcome forwarding", () => {
  it("forwards result.createdTransport and displayRef from sap.diff.approve into onDecisionOutcome and batch_confirmed", () => {
    const outcome = buildDiffDecisionOutcomeInfo(
      "approve",
      {
        state: "confirmed",
        createdTransport: "DEVK900123",
        transport: "$NEW_TRANSPORT",
        displayRef: "PR#7",
      },
      "Подтверждено в SAP.",
    );
    expect(outcome).toEqual({
      action: "approve",
      state: "confirmed",
      message: "Подтверждено в SAP.",
      createdTransport: "DEVK900123",
      transport: "$NEW_TRANSPORT",
      displayRef: "PR#7",
    });

    const event = buildDiffDecisionActionEvent({
      status: "confirmed",
      approval: {
        id: "plan-7",
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV",
        transport: "$NEW_TRANSPORT",
        canApprove: true,
      },
      title: "Пакетная загрузка (2)",
      target: { type: "batch", name: "Пакетная загрузка" },
      environment: "DEV",
      createdTransport: outcome.createdTransport,
      transport: outcome.transport,
      displayRef: outcome.displayRef,
    });

    expect(event).toMatchObject({
      kind: "batch_confirmed",
      proposalId: "plan-7",
      displayRef: "PR#7",
      createdTransport: "DEVK900123",
      diffKind: "operation",
    });
    expect(formatSapAgentActionMessage(event)).toBe(
      "[DEV] Подтверждено в SAP: [PR#7](sap://diff/plan-7?kind=operation) · запрос [DEVK900123](sap://transport/DEVK900123)",
    );
  });
});

describe("resolveDiffPlanStoreStatus (P1.6b — zero sap.operations.list storm)", () => {
  const basePlan = {
    id: "plan-1",
    kind: "batch" as const,
    name: "sap_propose_publish_batch",
    state: "pending" as const,
    preview: { summary: "" },
  };

  it("returns active when plan is in unresolvedPlans or orphanedRecoveryPlans", () => {
    expect(
      resolveDiffPlanStoreStatus(
        {
          unresolvedPlans: [basePlan],
          orphanedRecoveryPlans: [],
          terminalPlansById: {},
          settledApprovalStates: {},
        },
        "plan-1",
      ),
    ).toEqual({ kind: "active" });

    expect(
      resolveDiffPlanStoreStatus(
        {
          unresolvedPlans: [],
          orphanedRecoveryPlans: [
            {
              ...basePlan,
              orphaned: true,
              routeProven: true,
              scope: { workspaceId: "ws-1" },
              summary: "",
            },
          ],
          terminalPlansById: {},
          settledApprovalStates: {},
        },
        "plan-1",
      ),
    ).toEqual({ kind: "active" });
  });

  it("returns agent_terminal when plan is superseded or withdrawn in terminalPlansById", () => {
    const supersededPlan = {
      ...basePlan,
      state: "dismissed" as const,
      supersededBy: "plan-2",
      supersededByRef: "PR#2",
    };
    expect(
      resolveDiffPlanStoreStatus(
        {
          unresolvedPlans: [],
          orphanedRecoveryPlans: [],
          terminalPlansById: { "plan-1": supersededPlan },
          settledApprovalStates: {},
        },
        "plan-1",
      ),
    ).toEqual({ kind: "agent_terminal", plan: supersededPlan });
  });

  it("returns settled when plan is marked settled in settledApprovalStates without triggering RPC", () => {
    expect(
      resolveDiffPlanStoreStatus(
        {
          unresolvedPlans: [],
          orphanedRecoveryPlans: [],
          terminalPlansById: {},
          settledApprovalStates: { "plan-1": "confirmed" },
        },
        "plan-1",
      ),
    ).toEqual({ kind: "settled" });
  });

  it("returns unknown only when store has no record of the plan", () => {
    expect(
      resolveDiffPlanStoreStatus(
        {
          unresolvedPlans: [],
          orphanedRecoveryPlans: [],
          terminalPlansById: {},
          settledApprovalStates: {},
        },
        "plan-1",
      ),
    ).toEqual({ kind: "unknown" });
  });
});

describe("failed_preflight and fatal pre-mutation handling in Diff provenance (#76)", () => {
  it("classifies failed_preflight as decided/settled/danger without auto-closing Diff and forwards errorCode/nextAction without duplication", () => {
    expect(shouldAutoCloseDiffAfterDecision("failed_preflight")).toBe(false);

    const transition = classifyDecisionState(
      "failed_preflight",
      "approve",
      "Создание задачи не поддерживается.",
      "Создайте задачу вручную в SE09.",
    );
    expect(transition).toEqual({
      status: "decided",
      settled: true,
      tone: "danger",
      message: "Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
    });

    // Does not duplicate nextAction when already included in message.
    const outcome = buildDiffDecisionOutcomeInfo(
      "approve",
      {
        state: "failed_preflight",
        message: "Создание задачи не поддерживается.",
        errorCode: "OPERATION_UNSUPPORTED",
        nextAction: "Создайте задачу вручную в SE09.",
      },
      transition.message,
    );
    expect(outcome).toEqual({
      action: "approve",
      state: "failed_preflight",
      message: "Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
      errorCode: "OPERATION_UNSUPPORTED",
      nextAction: "Создайте задачу вручную в SE09.",
    });
    expect(outcome.message.match(/Создайте задачу вручную в SE09\./g)).toHaveLength(1);
  });

  it("disables retry for fatal pre-mutation error codes in classifyDecisionError", () => {
    const fatal = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: true,
        code: "OPERATION_UNSUPPORTED",
        httpStatus: 400,
        message: "Операция не поддерживается.",
        details: { nextAction: "Создайте задачу вручную в SE09." },
      }),
    );
    expect(fatal).toEqual({
      status: "error",
      retryAllowed: false,
      errorCode: "OPERATION_UNSUPPORTED",
      message: "Операция не поддерживается.",
      nextAction: "Создайте задачу вручную в SE09.",
    });
  });

  it("dispatches failed_preflight detail (not activationErrors or confirmed) from SapDiffPane decision handlers", () => {
    const approval = {
      id: "plan-fp-diff",
      kind: "operation" as const,
      environmentTone: "dev" as const,
      systemLabel: "DEV",
      transport: "DEVK900100",
      canApprove: true,
    };

    const errorEvent = buildDiffDecisionErrorActionEvent({
      approval,
      title: "Создание задачи",
      target: { type: "OPERATION", name: "sap_create_transport_task" },
      environment: "DEV",
      fallbackDisplayRef: "OP#1",
      errorCode: "OPERATION_UNSUPPORTED",
      message: "Создание задачи не поддерживается.",
      nextAction: "Создайте задачу вручную в SE09.",
    });
    expect(errorEvent.kind).toBe("batch_confirmed");
    if (errorEvent.kind === "batch_confirmed") {
      expect(errorEvent.state).toBe("failed_preflight");
      expect(errorEvent.activationErrors).toBeUndefined();
      expect(errorEvent.syntaxErrors).toBeUndefined();
      expect(errorEvent.detail).toBe(
        "[OPERATION_UNSUPPORTED] Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
      );
    }
    const errorChat = formatSapAgentActionMessage(errorEvent);
    expect(errorChat).toContain("Ошибка проверки до записи в SAP");
    expect(errorChat).toContain("[OPERATION_UNSUPPORTED]");
    expect(errorChat).not.toContain("Активация:");
    expect(errorChat).not.toContain("Загрузка остановлена (частично)");

    const outcomeEvent = buildDiffDecisionOutcomeChatEvent({
      action: "approve",
      state: "failed_preflight",
      outcomeMessage: "Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
      errorCode: "OPERATION_UNSUPPORTED",
      nextAction: "Создайте задачу вручную в SE09.",
      approval,
      title: "Создание задачи",
      target: { type: "OPERATION", name: "sap_create_transport_task" },
      environment: "DEV",
      fallbackDisplayRef: "OP#1",
    });
    expect(outcomeEvent.kind).toBe("batch_confirmed");
    if (outcomeEvent.kind === "batch_confirmed") {
      expect(outcomeEvent.state).toBe("failed_preflight");
      expect(outcomeEvent.activationErrors).toBeUndefined();
      expect(outcomeEvent.detail).toBe(
        "[OPERATION_UNSUPPORTED] Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
      );
    }
    const outcomeChat = formatSapAgentActionMessage(outcomeEvent);
    expect(outcomeChat).toContain("Ошибка проверки до записи в SAP");
    expect(outcomeChat).not.toContain("Подтверждено в SAP");
    expect(outcomeChat).not.toContain("Активация:");
    expect(outcomeChat).not.toContain("Загрузка остановлена (частично)");
  });
});
