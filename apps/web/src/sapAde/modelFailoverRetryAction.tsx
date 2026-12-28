import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { msg, useGT, useMessages } from "gt-react";
import * as Option from "effect/Option";
import { useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";

import { newMessageId } from "~/lib/utils";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment, useEnvironmentThread } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";

const FAILED_PRECONDITION_PATTERN = /FAILED_PRECONDITION/i;

export function isFailedPreconditionError(
  error: string | null | undefined,
  errorCode?: string | null,
): boolean {
  if (typeof errorCode === "string" && FAILED_PRECONDITION_PATTERN.test(errorCode)) {
    return true;
  }
  return typeof error === "string" && FAILED_PRECONDITION_PATTERN.test(error);
}

export interface FailoverModelCandidate {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

export function listFailoverModelCandidates(
  providers: ReadonlyArray<ServerProvider>,
  current: ModelSelection | null | undefined,
): ReadonlyArray<FailoverModelCandidate> {
  const candidates: FailoverModelCandidate[] = [];
  for (const provider of providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      !isProviderAvailable(provider) ||
      provider.status === "error" ||
      provider.status === "disabled" ||
      provider.auth?.status === "unauthenticated"
    ) {
      continue;
    }
    const providerLabel = provider.displayName?.trim() || provider.driver;
    for (const model of provider.models) {
      if (model.isLegacy) continue;
      if (current && provider.instanceId === current.instanceId && model.slug === current.model) {
        continue;
      }
      const modelLabel = model.name?.trim() || model.slug;
      candidates.push({
        key: `${provider.instanceId}::${model.slug}`,
        label: `${providerLabel}: ${modelLabel}`,
        selection: {
          instanceId: provider.instanceId,
          model: model.slug,
        },
      });
    }
  }
  return candidates;
}

export interface FailoverTargetMessage {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly attachments?: Parameters<
    typeof threadEnvironment.startTurn.run
  >[1]["input"]["message"]["attachments"];
  readonly context?: OrchestrationMessageContext | undefined;
}

export function resolveFailoverTargetMessage<T extends FailoverTargetMessage>(
  messages: ReadonlyArray<T>,
  runs: ReadonlyArray<{ readonly status: string; readonly userMessageId: string }>,
): T | null {
  const failedRun = runs.findLast((run) => run.status === "failed");
  if (failedRun) {
    const matched = messages.find(
      (message) => message.id === failedRun.userMessageId && message.role === "user",
    );
    if (matched) return matched;
  }
  return messages.findLast((message) => message.role === "user") ?? null;
}

export function ModelFailoverRetryAction({
  environmentId,
  threadId,
  onRetried,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onRetried?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? [];
  const threadState = useEnvironmentThread(environmentId, threadId);
  const thread = Option.getOrUndefined(threadState.data);
  const setModelSelection = useOrchestrationCommand(threadEnvironment.setModelSelection, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  const candidates = listFailoverModelCandidates(providers, thread?.thread.modelSelection ?? null);
  const targetMessage = thread ? resolveFailoverTargetMessage(thread.messages, thread.runs) : null;
  const activeCandidate =
    candidates.find((candidate) => candidate.key === selectedKey) ?? candidates[0] ?? null;

  if (!canOperate || !activeCandidate || !targetMessage || !thread) return null;

  async function handleSwitchAndRetry() {
    if (!activeCandidate || !targetMessage || !thread || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    try {
      const switchResult = await setModelSelection({
        environmentId,
        input: {
          threadId,
          modelSelection: activeCandidate.selection,
        },
      });
      if (switchResult._tag === "Failure") {
        throw squashAtomCommandFailure(switchResult);
      }
      const turnResult = await startTurn({
        environmentId,
        input: {
          threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: targetMessage.text,
            attachments: targetMessage.attachments ?? [],
            ...(targetMessage.context ? { context: targetMessage.context } : {}),
          },
          modelSelection: activeCandidate.selection,
          runtimeMode: thread.thread.runtimeMode,
          interactionMode: thread.thread.interactionMode,
          dispatchMode: "start",
        },
      });
      if (turnResult._tag === "Failure") {
        throw squashAtomCommandFailure(turnResult);
      }
      onRetried?.();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not switch model and retry")),
        description: thrownErrorMessage(cause, m) ?? m(msg("An error occurred.")),
      });
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-slot="model-failover-retry-action">
      {candidates.length > 1 ? (
        <select
          aria-label={gt`Alternative model`}
          className="h-7 max-w-full rounded-md border border-border/60 bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
          data-slot="model-failover-select"
          disabled={pending}
          onChange={(event) => setSelectedKey(event.target.value)}
          value={activeCandidate.key}
        >
          {candidates.map((candidate) => (
            <option key={candidate.key} value={candidate.key}>
              {candidate.label}
            </option>
          ))}
        </select>
      ) : (
        <span
          className="max-w-full truncate rounded-md border border-border/60 bg-background px-2 py-1 text-xs text-muted-foreground"
          data-slot="model-failover-single-label"
        >
          {activeCandidate.label}
        </span>
      )}
      <Button
        data-slot="model-failover-retry-button"
        disabled={pending}
        onClick={() => void handleSwitchAndRetry()}
        size="xs"
        variant="default"
      >
        <RefreshCwIcon aria-hidden="true" className={pending ? "size-3 animate-spin" : "size-3"} />
        {pending ? gt`Switching...` : gt`Switch model and retry`}
      </Button>
    </div>
  );
}
