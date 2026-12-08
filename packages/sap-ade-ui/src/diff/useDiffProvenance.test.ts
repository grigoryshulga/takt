import { describe, expect, it } from "vite-plus/test";
import { computeRenderedDiffDigest } from "../core/provenance";
import { writeDiffDocument, type DiffDocumentMetadata } from "../core/models";
import { SapRpcError } from "../core/sapApiClient";
import {
  classifyDecisionError,
  classifyDecisionState,
  classifyRenderedError,
  createDiffLifecycleController,
  evaluateDiffGate,
  parseDiffPayload,
  partialStoppedDiffMessage,
  requestDiffRefresh,
  uncertainDiffMessage,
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

  it("rejects approval for a stale snapshot even with a valid digest", () => {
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
    expect(stale.canReject).toBe(false);
    expect(stale.reason).toContain("устарел");
  });

  it("marks an uncertain network failure as unrecoverable until SAP is checked", () => {
    const uncertain = classifyDecisionError(
      new SapRpcError({
        deterministicRejection: false,
        httpStatus: 504,
        message: "gateway timeout",
      }),
    );
    expect(uncertain.status).toBe("uncertain");
    expect(uncertain.retryAllowed).toBe(false);
    expect(uncertain.message).toBe(uncertainDiffMessage);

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
      message: uncertainDiffMessage,
      retryAllowed: false,
      status: "uncertain",
    });

    expect(classifyDecisionError(new Error("socket dropped"))).toMatchObject({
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
      status: "stale",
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
