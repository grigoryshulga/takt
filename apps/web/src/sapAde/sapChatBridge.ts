/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  WORKTREE_COLLISION_DEDUP_WINDOW_MS,
  createSapAgentEventDeduplicator,
  deriveSapAgentActionEventKey,
  formatSapAgentActionMessage,
  resolveSapActionRoute,
  summarizeSapActionForContext,
  type SapAgentActionEvent,
  type SapAgentDeliveryMode,
  type SapAgentDispatchResult,
  type SapAgentEventDeduplicator,
  type SapUiModelContext,
} from "@sap-ade/ui/agent-bridge";
import { useSapStore } from "@sap-ade/ui/store";

import { toastManager } from "../components/ui/toast";
import { type ComposerThreadTarget, useComposerDraftStore } from "../composerDraftStore";
import { getClientSettings } from "../hooks/useSettings";
import { newMessageId } from "../lib/utils";

export function appendSapTextToComposer(target: ComposerThreadTarget, rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;
  const store = useComposerDraftStore.getState();
  const current = store.getComposerDraft(target)?.prompt ?? "";
  const trimmedCurrent = current.trimEnd();
  if (trimmedCurrent.endsWith(text)) {
    return true;
  }
  const next = trimmedCurrent.length === 0 ? text : `${trimmedCurrent}\n${text}`;
  store.setPrompt(target, next);
  return true;
}

const ACTIVE_THREAD_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export function resolveSapTurnDispatchMode(
  threadShellOrStatus: SapThreadShellSnapshot | string | null | undefined,
  followUpBehavior: "steer" | "queue" = "steer",
): "auto" | "queue" {
  const isActive =
    typeof threadShellOrStatus === "string"
      ? ACTIVE_THREAD_STATUSES.has(threadShellOrStatus)
      : threadShellOrStatus != null &&
        (threadRuntimeIsActive(threadShellOrStatus.runtime ?? null) ||
          ACTIVE_THREAD_STATUSES.has(threadShellOrStatus.latestRun?.status ?? "") ||
          ACTIVE_THREAD_STATUSES.has(threadShellOrStatus.status ?? ""));
  if (isActive && followUpBehavior === "queue") {
    return "queue";
  }
  // "auto" starts immediately when idle, steers when active steering is supported,
  // and safely queues behind the active run when steering is unavailable.
  return "auto";
}

export interface SapAgentFallbackToast {
  readonly title: string;
  readonly description: string;
  readonly type: "info" | "warning" | "error";
}

export type SapThreadShellSnapshot = Pick<
  EnvironmentThreadShell,
  "runtimeMode" | "interactionMode"
> & {
  readonly modelSelection?: EnvironmentThreadShell["modelSelection"] | undefined;
  readonly runtime?: EnvironmentThreadShell["runtime"] | undefined;
  readonly latestRun?:
    | Pick<NonNullable<EnvironmentThreadShell["latestRun"]>, "status">
    | null
    | undefined;
  readonly status?: string | null | undefined;
};

export interface DispatchSapActionOptions {
  readonly workspaceId?: string | null | undefined;
  readonly deliveryMode?: SapAgentDeliveryMode | undefined;
  readonly threadShell?: SapThreadShellSnapshot | null | undefined;
  readonly followUpBehavior?: "steer" | "queue" | undefined;
  readonly sendTurn?:
    | ((input: StartThreadTurnInput) => Promise<{ readonly _tag: "Success" | "Failure" }>)
    | undefined;
  readonly deduplicator?: SapAgentEventDeduplicator | undefined;
  readonly onFallbackToast?: ((toast: SapAgentFallbackToast) => void) | undefined;
  readonly recordAction?:
    | ((workspaceId: string, action: NonNullable<SapUiModelContext["lastAction"]>) => void)
    | undefined;
  readonly createMessageId?: (() => MessageId) | undefined;
  readonly allowComposerFallback?: boolean | undefined;
}

const COLLISION_DEDUP_STORAGE_PREFIX = "takt:sap:collision-dedup:";

export function acquireCrossTabCollisionLease(
  environmentId: string,
  threadId: string,
  eventKey: string,
  ttlMs = WORKTREE_COLLISION_DEDUP_WINDOW_MS,
): { readonly acquired: boolean; readonly storageKey: string } {
  const storageKey = `${COLLISION_DEDUP_STORAGE_PREFIX}${environmentId}:${threadId}:${eventKey}`;
  if (typeof globalThis.localStorage === "undefined") {
    return { acquired: true, storageKey };
  }
  try {
    const storage = globalThis.localStorage;
    const now = Date.now();
    const expiredKeys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(COLLISION_DEDUP_STORAGE_PREFIX)) continue;
      const raw = storage.getItem(key);
      const expiresAt = raw ? Number(raw) : Number.NaN;
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        expiredKeys.push(key);
      }
    }
    for (const key of expiredKeys) {
      storage.removeItem(key);
    }
    const existingRaw = storage.getItem(storageKey);
    const existingExpiresAt = existingRaw ? Number(existingRaw) : Number.NaN;
    if (Number.isFinite(existingExpiresAt) && existingExpiresAt > now) {
      return { acquired: false, storageKey };
    }
    storage.setItem(storageKey, String(now + ttlMs));
    return { acquired: true, storageKey };
  } catch {
    return { acquired: true, storageKey };
  }
}

export function releaseCrossTabCollisionLease(storageKey: string): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage access failures.
  }
}

const defaultSapAgentDeduplicator = createSapAgentEventDeduplicator();

export function resetSapAgentDeduplicator(): void {
  defaultSapAgentDeduplicator.clear();
}

function readFollowUpBehavior(): "steer" | "queue" {
  try {
    return getClientSettings().followUpBehavior === "queue" ? "queue" : "steer";
  } catch {
    return "steer";
  }
}

export async function dispatchSapActionToAgent(
  target: ScopedThreadRef,
  event: SapAgentActionEvent,
  options: DispatchSapActionOptions = {},
): Promise<SapAgentDispatchResult> {
  const text = formatSapAgentActionMessage(event).trim();
  if (!text) {
    return { status: "empty", text: "" };
  }

  const eventKey = deriveSapAgentActionEventKey(event, text);
  const scopedKey = `${target.environmentId}:${target.threadId}:${eventKey}`;
  const deduplicator = options.deduplicator ?? defaultSapAgentDeduplicator;

  if (!deduplicator.tryAcquire(scopedKey)) {
    return { status: "deduplicated", text, eventKey };
  }

  const crossTabLease =
    event.kind === "bug_report_decision"
      ? acquireCrossTabCollisionLease(target.environmentId, target.threadId, eventKey)
      : null;
  if (crossTabLease && !crossTabLease.acquired) {
    deduplicator.complete(scopedKey, true);
    return { status: "deduplicated", text, eventKey };
  }
  const releaseLeaseOnFailure = () => {
    if (crossTabLease) {
      releaseCrossTabCollisionLease(crossTabLease.storageKey);
    }
  };

  const recordAction =
    options.recordAction ??
    ((workspaceId: string, action: NonNullable<SapUiModelContext["lastAction"]>) => {
      useSapStore.getState().recordLastAgentAction(workspaceId, action);
    });
  const notifyFallback =
    options.onFallbackToast ??
    ((toast: SapAgentFallbackToast) => {
      toastManager.add({
        title: toast.title,
        description: toast.description,
        type: toast.type,
      });
    });

  const rememberAction = () => {
    if (options.workspaceId) {
      recordAction(options.workspaceId, summarizeSapActionForContext(event, text));
    }
  };

  const deliveryMode = options.deliveryMode ?? useSapStore.getState().agentDeliveryMode;
  const route = resolveSapActionRoute(event, deliveryMode);
  const allowComposerFallback = options.allowComposerFallback !== false;

  if (route === "context_only") {
    rememberAction();
    deduplicator.complete(scopedKey, true);
    return { status: "context_only", text, eventKey };
  }

  if (route === "draft") {
    if (!allowComposerFallback) {
      rememberAction();
      deduplicator.complete(scopedKey, true);
      return { status: "context_only", text, eventKey, reason: "composer_fallback_disabled" };
    }
    appendSapTextToComposer(target, text);
    rememberAction();
    deduplicator.complete(scopedKey, true);
    return { status: "drafted", text, eventKey };
  }

  const threadShell = options.threadShell ?? null;
  const sendTurn = options.sendTurn;
  if (threadShell === null || !sendTurn) {
    if (!allowComposerFallback) {
      rememberAction();
      deduplicator.complete(scopedKey, false);
      releaseLeaseOnFailure();
      return { status: "context_only", text, eventKey, reason: "thread_not_ready" };
    }
    appendSapTextToComposer(target, text);
    rememberAction();
    notifyFallback({
      title: "Тред ещё не готов",
      description: "Сообщение сохранено в поле ввода. Отправьте его вручную.",
      type: "warning",
    });
    deduplicator.complete(scopedKey, true);
    return { status: "fallback_draft", text, eventKey, reason: "thread_not_ready" };
  }

  const followUpBehavior = options.followUpBehavior ?? readFollowUpBehavior();
  const dispatchMode = resolveSapTurnDispatchMode(threadShell, followUpBehavior);
  const createMessageId = options.createMessageId ?? newMessageId;

  try {
    const result = await sendTurn({
      threadId: target.threadId,
      message: {
        messageId: createMessageId(),
        role: "user",
        text,
        attachments: [],
      },
      ...(threadShell.modelSelection === undefined
        ? {}
        : { modelSelection: threadShell.modelSelection }),
      runtimeMode: threadShell.runtimeMode,
      interactionMode: threadShell.interactionMode,
      dispatchMode,
      createdAt: new Date().toISOString(),
    });
    if (result._tag === "Failure") {
      releaseLeaseOnFailure();
      if (!allowComposerFallback) {
        deduplicator.complete(scopedKey, false);
        return {
          status: "context_only",
          text,
          eventKey,
          dispatchMode,
          reason: "dispatch_failed",
        };
      }
      appendSapTextToComposer(target, text);
      notifyFallback({
        title: "Не удалось отправить сообщение агенту",
        description: "Текст сохранён в поле ввода чата.",
        type: "error",
      });
      deduplicator.complete(scopedKey, false);
      return {
        status: "fallback_draft",
        text,
        eventKey,
        dispatchMode,
        reason: "dispatch_failed",
      };
    }
    rememberAction();
    deduplicator.complete(scopedKey, true);
    return { status: "sent", text, eventKey, dispatchMode };
  } catch {
    releaseLeaseOnFailure();
    if (!allowComposerFallback) {
      deduplicator.complete(scopedKey, false);
      return {
        status: "context_only",
        text,
        eventKey,
        dispatchMode,
        reason: "dispatch_error",
      };
    }
    appendSapTextToComposer(target, text);
    notifyFallback({
      title: "Не удалось отправить сообщение агенту",
      description: "Текст сохранён в поле ввода чата.",
      type: "error",
    });
    deduplicator.complete(scopedKey, false);
    return {
      status: "fallback_draft",
      text,
      eventKey,
      dispatchMode,
      reason: "dispatch_error",
    };
  }
}
