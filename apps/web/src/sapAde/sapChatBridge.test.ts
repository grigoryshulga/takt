import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { createSapAgentEventDeduplicator, useSapStore } from "@sap-ade/ui";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  appendSapTextToComposer,
  dispatchSapActionToAgent,
  resetSapAgentDeduplicator,
  resolveSapTurnDispatchMode,
  type SapAgentFallbackToast,
  type SapThreadShellSnapshot,
} from "./sapChatBridge";
import { parseSapUri } from "./sapLinks";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));

const idleShell: SapThreadShellSnapshot = {
  status: "idle",
  runtimeMode: "full-access",
  interactionMode: "default",
};

const runningShell: SapThreadShellSnapshot = {
  status: "running",
  runtimeMode: "full-access",
  interactionMode: "default",
};

describe("appendSapTextToComposer (SAP panel -> Chat bridge)", () => {
  beforeEach(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    resetSapAgentDeduplicator();
    useSapStore.getState().setAgentDeliveryMode("immediate");
  });

  it("writes text into an empty active thread composer and appends new entries on new lines", () => {
    expect(appendSapTextToComposer(threadRef, "   ")).toBe(false);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");

    expect(appendSapTextToComposer(threadRef, "SAP DEV CLAS ZCL_ORDER")).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "SAP DEV CLAS ZCL_ORDER",
    );

    // Repeating the exact trailing entry does not duplicate it.
    expect(appendSapTextToComposer(threadRef, "SAP DEV CLAS ZCL_ORDER")).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "SAP DEV CLAS ZCL_ORDER",
    );

    const approvalNotice =
      "Подтверждено в SAP: [CLAS ZCL_ORDER](sap://object/CLAS/ZCL_ORDER) · запрос [DEVK900123](sap://transport/DEVK900123)";
    expect(appendSapTextToComposer(threadRef, approvalNotice)).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      `SAP DEV CLAS ZCL_ORDER\n${approvalNotice}`,
    );

    expect(parseSapUri("sap://object/CLAS/ZCL_ORDER")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
    expect(parseSapUri("sap://transport/DEVK900123")).toEqual({
      kind: "transport",
      trkorr: "DEVK900123",
      tab: "transports",
    });
    expect(parseSapUri("sap://unit/CLAS/ZCL_ORDER")).toEqual({
      kind: "unit",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
  });
});

describe("dispatchSapActionToAgent (Zero Human Proxying action channel)", () => {
  beforeEach(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    resetSapAgentDeduplicator();
    useSapStore.getState().setAgentDeliveryMode("immediate");
  });

  it("resolves dispatchMode for idle, running+steer, and running+queue threads", () => {
    expect(resolveSapTurnDispatchMode("idle", "steer")).toBe("auto");
    expect(resolveSapTurnDispatchMode("idle", "queue")).toBe("auto");
    expect(resolveSapTurnDispatchMode("running", "steer")).toBe("auto");
    expect(resolveSapTurnDispatchMode("running", "queue")).toBe("queue");
    expect(resolveSapTurnDispatchMode("starting", "queue")).toBe("queue");
  });

  it("delivers immediately via native startTurn in default immediate mode without leaving composer draft", async () => {
    const sentInputs: unknown[] = [];
    const sendTurn = vi.fn(async (input) => {
      sentInputs.push(input);
      return { _tag: "Success" as const };
    });

    const outcome = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "batch_confirmed",
        state: "confirmed",
        proposalId: "plan-100",
        title: "ZCL_ORDER",
        target: { type: "CLAS", name: "ZCL_ORDER" },
        transport: "DEVK900123",
        environment: "DEV",
      },
      {
        workspaceId: "wt:1",
        threadShell: idleShell,
        sendTurn,
        createMessageId: () => MessageId.make("msg-1"),
      },
    );

    expect(outcome.status).toBe("sent");
    expect(outcome.dispatchMode).toBe("auto");
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(sentInputs[0]).toMatchObject({
      threadId: threadRef.threadId,
      dispatchMode: "auto",
      message: {
        messageId: "msg-1",
        role: "user",
      },
    });
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");
  });

  it("queues behind active run when thread is running and followUpBehavior is queue", async () => {
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));

    const outcome = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "worktree_collision",
        collisions: [
          {
            objectType: "CLAS",
            objectName: "ZCL_ORDER",
            paths: ["src/zcl_order.clas.abap"],
            siblingWorkspaceId: "wt-2",
            siblingName: "wt-other",
            siblingBranch: "feat/other",
          },
        ],
        environment: "DEV",
        explicit: true,
      },
      {
        threadShell: runningShell,
        followUpBehavior: "queue",
        sendTurn,
      },
    );

    expect(outcome.status).toBe("sent");
    expect(outcome.dispatchMode).toBe("queue");
    expect(sendTurn).toHaveBeenCalledTimes(1);
  });

  it("respects errors_only mode: suppresses clean confirms to context_only while sending rejects/errors", async () => {
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));
    const recorded: Array<{ workspaceId: string; summary: string }> = [];

    const cleanConfirm = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "batch_confirmed",
        state: "confirmed",
        proposalId: "plan-ok",
        title: "ZCL_OK",
        environment: "DEV",
      },
      {
        workspaceId: "wt:1",
        deliveryMode: "errors_only",
        threadShell: idleShell,
        sendTurn,
        recordAction: (workspaceId, action) =>
          recorded.push({ workspaceId, summary: action.summary }),
      },
    );

    expect(cleanConfirm.status).toBe("context_only");
    expect(sendTurn).not.toHaveBeenCalled();
    expect(recorded).toHaveLength(1);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");

    const rejectOutcome = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "batch_rejected",
        proposalId: "plan-rej",
        title: "ZCL_BAD",
        environment: "DEV",
      },
      {
        workspaceId: "wt:1",
        deliveryMode: "errors_only",
        threadShell: idleShell,
        sendTurn,
      },
    );

    expect(rejectOutcome.status).toBe("sent");
    expect(sendTurn).toHaveBeenCalledTimes(1);
  });

  it("inserts automatic events into composer draft in draft mode without starting a turn, while explicit CTAs still send", async () => {
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));

    const outcome = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "batch_confirmed",
        state: "confirmed",
        proposalId: "plan-draft",
        title: "ZCL_DRAFT",
        transport: "DEVK900999",
        environment: "DEV",
      },
      {
        deliveryMode: "draft",
        threadShell: idleShell,
        sendTurn,
      },
    );

    expect(outcome.status).toBe("drafted");
    expect(sendTurn).not.toHaveBeenCalled();
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
      "DEVK900999",
    );

    const explicitOutcome = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "st22_analyze",
        markdown: "## ST22 RAISE_EXCEPTION\nРазбери дамп",
        explicit: true,
      },
      {
        deliveryMode: "draft",
        threadShell: idleShell,
        sendTurn,
      },
    );
    expect(explicitOutcome.status).toBe("sent");
    expect(sendTurn).toHaveBeenCalledTimes(1);
  });

  it("deduplicates double clicks with the same eventKey", async () => {
    let clock = 5000;
    const deduplicator = createSapAgentEventDeduplicator({ windowMs: 2500, now: () => clock });
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));
    const event = {
      kind: "unit_fix" as const,
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      markdown: "Упал тест ZCL_ORDER=>TEST_A",
      eventKey: "unit-fix-1",
    };

    const first = await dispatchSapActionToAgent(threadRef, event, {
      threadShell: idleShell,
      sendTurn,
      deduplicator,
    });
    const second = await dispatchSapActionToAgent(threadRef, event, {
      threadShell: idleShell,
      sendTurn,
      deduplicator,
    });

    expect(first.status).toBe("sent");
    expect(second.status).toBe("deduplicated");
    expect(sendTurn).toHaveBeenCalledTimes(1);

    clock += 3000;
    const third = await dispatchSapActionToAgent(threadRef, event, {
      threadShell: idleShell,
      sendTurn,
      deduplicator,
    });
    expect(third.status).toBe("sent");
    expect(sendTurn).toHaveBeenCalledTimes(2);
  });

  it("falls back to composer draft with clear toast when thread is not ready or sendTurn fails", async () => {
    const toasts: SapAgentFallbackToast[] = [];

    const notReady = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "custom",
        markdown: "Неготов тред",
        eventKey: "not-ready-1",
      },
      {
        threadShell: null,
        onFallbackToast: (toast) => toasts.push(toast),
      },
    );

    expect(notReady.status).toBe("fallback_draft");
    expect(notReady.reason).toBe("thread_not_ready");
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.type).toBe("warning");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
      "Неготов тред",
    );

    useComposerDraftStore.getState().clearComposerContent(threadRef);
    const failed = await dispatchSapActionToAgent(
      threadRef,
      {
        kind: "custom",
        markdown: "Ошибка RPC",
        eventKey: "rpc-fail-1",
      },
      {
        threadShell: idleShell,
        sendTurn: async () => ({ _tag: "Failure" as const }),
        onFallbackToast: (toast) => toasts.push(toast),
      },
    );

    expect(failed.status).toBe("fallback_draft");
    expect(failed.reason).toBe("dispatch_failed");
    expect(toasts).toHaveLength(2);
    expect(toasts[1]?.type).toBe("error");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toContain(
      "Ошибка RPC",
    );
  });
});
