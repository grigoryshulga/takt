import { useState } from "react";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TargetProfile } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcFinding,
  SapAtcSummary,
  SapPostAtcBlocker,
  SapPostAtcResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { useOptionalSapHost } from "../host/SapHostContext";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { AtcSummaryCard } from "./AtcSummaryCard";
import {
  buildAtcFixActionEvent,
  formatBlockedByPostAtcMessage,
  isPostAtcSkippedWithoutTargets,
  openAtcFindingSource,
  openAtcView,
  postAtcToCheckResult,
  resolvePostAtcTransport,
} from "./atcModel";

const ZERO_SUMMARY: SapAtcSummary = { p1: 0, p2: 0, p3: 0, total: 0 };

export interface PostAtcSummaryCardProps {
  readonly postAtc?: SapPostAtcResult | null | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly className?: string | undefined;
  readonly source?: "pr" | "publication" | "embedded" | undefined;
  readonly pr?:
    | Pick<
        SapPullRequest,
        "id" | "number" | "workspaceId" | "profileId" | "resolvedTransport" | "transport"
      >
    | undefined;
  readonly entryId?: string | undefined;
  readonly environmentId?: string | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly client?: Pick<SapApiClient, "request"> | undefined;
  readonly nav?: SapLaneNavigation | undefined;
  readonly showEmptyRow?: boolean | undefined;
  readonly onPostAtcUpdated?:
    | ((postAtc: SapPostAtcResult, pr?: SapPullRequest) => void)
    | undefined;
  readonly onRetryExternal?:
    | ((
        variant?: string,
      ) =>
        | Promise<{ readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult } | void>
        | { readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult }
        | void)
    | undefined;
  readonly onFixWithAgent?:
    | ((findings: readonly SapAtcFinding[], postAtc: SapPostAtcResult) => Promise<void> | void)
    | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly onOpenAll?: ((postAtc: SapPostAtcResult, transport: string) => void) | undefined;
}

function parseRpcFailure(cause: unknown): { readonly code?: string; readonly message: string } {
  if (cause instanceof SapRpcError) {
    return {
      code: cause.code,
      message: cause.message.trim() || "Не удалось выполнить ATC после публикации.",
    };
  }
  if (cause && typeof cause === "object") {
    const record = cause as { readonly code?: unknown; readonly message?: unknown };
    return {
      ...(typeof record.code === "string" ? { code: record.code } : {}),
      message:
        typeof record.message === "string" && record.message.trim()
          ? record.message.trim()
          : "Не удалось выполнить ATC после публикации.",
    };
  }
  return {
    message:
      typeof cause === "string" && cause.trim()
        ? cause.trim()
        : "Не удалось выполнить ATC после публикации.",
  };
}

function withStatus(
  base: SapPostAtcResult | undefined,
  patch: Partial<SapPostAtcResult> & { readonly status: SapPostAtcResult["status"] },
): SapPostAtcResult {
  const fallback: SapPostAtcResult = {
    status: patch.status,
    summary: ZERO_SUMMARY,
    violatingSummary: ZERO_SUMMARY,
    violatingCount: 0,
    variant: "",
    scope: { kind: "object" },
    env: "DEV",
    findings: [],
  };
  return {
    ...(base ?? fallback),
    ...patch,
    summary: patch.summary ?? base?.summary ?? ZERO_SUMMARY,
    violatingSummary: patch.violatingSummary ?? base?.violatingSummary ?? ZERO_SUMMARY,
    violatingCount: patch.violatingCount ?? base?.violatingCount ?? 0,
    findings: patch.findings ?? base?.findings ?? [],
  };
}

export function PostAtcBlockedNotice({
  blocker,
  onOpenPr,
  className,
  id,
}: {
  readonly blocker: SapPostAtcBlocker;
  readonly onOpenPr?: ((prNumber: number) => void) | undefined;
  readonly className?: string | undefined;
  readonly id?: string | undefined;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md bg-error/8 px-2 py-1.5 text-2xs text-error-foreground dark:bg-error/16",
        className,
      )}
      data-pr-number={blocker.prNumber}
      data-slot="sap-post-atc-blocked-notice"
      id={id}
    >
      <span className="min-w-0 break-words">
        {formatBlockedByPostAtcMessage(blocker, "pending")}
      </span>
      {onOpenPr ? (
        <SapButton
          className="shrink-0"
          data-slot="sap-post-atc-open-pr"
          onClick={(event) => {
            event.stopPropagation();
            onOpenPr(blocker.prNumber);
          }}
          size="xs"
          variant="outline"
        >
          {`Открыть PR #${blocker.prNumber}`}
        </SapButton>
      ) : null}
    </div>
  );
}

export function PostAtcSummaryCard({
  postAtc,
  profile,
  className,
  source = "embedded",
  pr,
  entryId,
  environmentId,
  workspaceId,
  profileId,
  client,
  nav,
  showEmptyRow = false,
  onPostAtcUpdated,
  onRetryExternal,
  onFixWithAgent,
  onOpenFinding,
  onOpenAll,
}: PostAtcSummaryCardProps) {
  const host = useOptionalSapHost();
  const clientEnvironmentId =
    client && "environmentId" in client && typeof client.environmentId === "string"
      ? client.environmentId
      : undefined;
  const resolvedEnvironmentId =
    environmentId ?? host?.environment.environmentId ?? clientEnvironmentId ?? undefined;
  const basePostAtc = postAtc ?? undefined;
  const [override, setOverride] = useState<{
    readonly base: SapPostAtcResult | undefined;
    readonly value: SapPostAtcResult;
  } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryErrorState, setRetryErrorState] = useState<{
    readonly base: SapPostAtcResult | undefined;
    readonly error: { readonly code?: string; readonly message: string };
  } | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  const retryError =
    retryErrorState && retryErrorState.base === basePostAtc ? retryErrorState.error : null;
  const effectivePostAtc = override && override.base === basePostAtc ? override.value : basePostAtc;

  if (effectivePostAtc && isPostAtcSkippedWithoutTargets(effectivePostAtc)) return null;
  if (!effectivePostAtc && !showEmptyRow && !retrying && !retryError) return null;

  const renderedPostAtc = retryError
    ? withStatus(effectivePostAtc, {
        status: "error",
        error: retryError.message,
        ...(retryError.code ? { errorCode: retryError.code } : {}),
      })
    : retrying && !effectivePostAtc
      ? withStatus(undefined, { status: "pending" })
      : effectivePostAtc;

  const resolvedWorkspaceId = workspaceId ?? pr?.workspaceId ?? "";
  const retryVariantName = effectivePostAtc?.variant?.trim() || undefined;
  const hasRetryPath =
    Boolean(onRetryExternal) ||
    (Boolean(client) &&
      ((source === "publication" && Boolean(entryId)) || (source === "pr" && Boolean(pr))));

  const handleRetry = async () => {
    if (retrying || !hasRetryPath) return;
    setRetrying(true);
    setRetryErrorState(null);
    try {
      if (onRetryExternal) {
        const outcome = await onRetryExternal(retryVariantName);
        if (outcome && typeof outcome === "object") {
          const nextPostAtc = outcome.postAtc ?? outcome.pr?.postAtc;
          if (outcome.pr) {
            useSapStore
              .getState()
              .hydratePrs(
                [outcome.pr],
                resolvedEnvironmentId ? { environmentId: resolvedEnvironmentId } : undefined,
              );
          }
          if (nextPostAtc) {
            setOverride({ base: basePostAtc, value: nextPostAtc });
            onPostAtcUpdated?.(nextPostAtc, outcome.pr);
          }
        }
        return;
      }
      if (!client) return;
      if (source === "publication") {
        if (!entryId) return;
        const result = await client.request("sap.publications.postAtcRerun", {
          ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
          entryId,
          ...(retryVariantName ? { variant: retryVariantName } : {}),
        });
        if (result?.postAtc) {
          setOverride({ base: basePostAtc, value: result.postAtc });
          onPostAtcUpdated?.(result.postAtc);
        }
        return;
      }
      if (source === "pr" && pr) {
        const result = await client.request("sap.pr.postAtcRerun", {
          ...(pr.id ? { prId: pr.id } : {}),
          prNumber: pr.number,
          ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
          ...(retryVariantName ? { variant: retryVariantName } : {}),
        });
        const nextPr = result?.pullRequest ?? result?.pr;
        const nextPostAtc = nextPr?.postAtc;
        if (nextPr) {
          useSapStore
            .getState()
            .hydratePrs(
              [nextPr],
              resolvedEnvironmentId ? { environmentId: resolvedEnvironmentId } : undefined,
            );
        }
        if (nextPostAtc) {
          setOverride({ base: basePostAtc, value: nextPostAtc });
          onPostAtcUpdated?.(nextPostAtc, nextPr);
        }
      }
    } catch (cause) {
      setRetryErrorState({ base: basePostAtc, error: parseRpcFailure(cause) });
    } finally {
      setRetrying(false);
    }
  };

  const handleFix = async (findings: readonly SapAtcFinding[]) => {
    if (fixBusy || !renderedPostAtc || findings.length === 0) return;
    if (onFixWithAgent) {
      setFixBusy(true);
      try {
        await onFixWithAgent(findings, renderedPostAtc);
      } finally {
        setFixBusy(false);
      }
      return;
    }
    if (!nav) return;
    setFixBusy(true);
    try {
      const environment = normalizeSapLandscapeEnv(renderedPostAtc.env, profile);
      const event = buildAtcFixActionEvent({
        scope: renderedPostAtc.scope,
        findings,
        variant: renderedPostAtc.variant || undefined,
        ...(environment ? { environment } : {}),
      });
      const outcome = await dispatchSapAgentActionViaNav(
        nav,
        event,
        useSapStore.getState().agentDeliveryMode,
      );
      if (outcome.status === "sent") {
        nav.notify?.({
          title: "Замечания ATC переданы агенту",
          body: `Отправлено замечаний: ${findings.length}`,
          tone: "success",
        });
      }
    } finally {
      setFixBusy(false);
    }
  };

  const handleOpenFinding = (finding: SapAtcFinding) => {
    if (onOpenFinding) {
      onOpenFinding(finding);
      return;
    }
    if (!client || !nav || !resolvedWorkspaceId) return;
    void openAtcFindingSource({
      client,
      nav,
      workspaceId: resolvedWorkspaceId,
      profileId: profileId ?? pr?.profileId,
      finding,
    });
  };

  const handleOpenAll = (current: SapPostAtcResult) => {
    const transport = resolvePostAtcTransport(current);
    if (onOpenAll && transport) {
      onOpenAll(current, transport);
      return;
    }
    if (!transport || !resolvedWorkspaceId) return;
    openAtcView(resolvedWorkspaceId, nav ?? {}, {
      scopeKind: "transport",
      trkorr: transport,
      variant: current.variant,
      initialResult: postAtcToCheckResult(current),
      autoRun: false,
    });
  };

  const transport = resolvePostAtcTransport(renderedPostAtc);
  const findingHandler =
    onOpenFinding || (client && nav && resolvedWorkspaceId) ? handleOpenFinding : undefined;
  const openAllHandler =
    transport && renderedPostAtc && (onOpenAll || resolvedWorkspaceId)
      ? () => handleOpenAll(renderedPostAtc)
      : undefined;
  const fixHandler = onFixWithAgent || (source === "publication" && nav) ? handleFix : undefined;

  return (
    <AtcSummaryCard
      className={className}
      fixBusy={fixBusy}
      onFixWithAgent={fixHandler}
      onOpenAll={openAllHandler}
      onOpenFinding={findingHandler}
      onRetry={hasRetryPath ? () => void handleRetry() : undefined}
      postAtc={renderedPostAtc}
      profile={profile}
      retrying={retrying}
      showEmpty={showEmptyRow}
    />
  );
}
