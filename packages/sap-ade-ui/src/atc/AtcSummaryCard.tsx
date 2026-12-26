import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { TargetProfile } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcPriority,
  SapAtcSummary,
  SapPostAtcBlocker,
  SapPostAtcResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapLiveStatus } from "../core/ui/SapLiveStatus";
import { cn } from "../core/ui/cn";
import { useOptionalSapHost } from "../host/SapHostContext";
import * as m from "./atcModel";

export interface AtcSummaryCardProps {
  readonly result?: SapAtcCheckResult | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly targetLabel?: string | undefined;
  readonly maxFindings?: number | undefined;
  readonly className?: string | undefined;
  readonly onOpenAll?: (() => void) | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly retrying?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onFixWithAgent?: ((findings: readonly SapAtcFinding[]) => void) | undefined;
  readonly fixBusy?: boolean | undefined;
  readonly showEmpty?: boolean | undefined;
}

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

const ZERO: SapAtcSummary = { p1: 0, p2: 0, p3: 0, total: 0 };
const EMPTY_RES: SapAtcCheckResult = {
  summary: ZERO,
  variant: "DEFAULT",
  scope: { kind: "object" },
  env: "DEV",
  findings: [],
};
const PRIO_VAR: Record<SapAtcPriority, "error" | "warning" | "secondary"> = {
  P1: "error",
  P2: "warning",
  P3: "secondary",
};
const ENV_CLS = {
  PRD: "text-error-foreground",
  TEST: "text-warning-foreground",
  DEV: "text-success-foreground",
} as const;
const DEFAULT_ERR = "Не удалось выполнить ATC после публикации.";

const STATUS_META = {
  pending: [
    LoaderCircleIcon,
    "sap-spinner text-muted-foreground",
    "Проверяем ATC после публикации…",
    "font-medium text-muted-foreground",
  ],
  running: [
    LoaderCircleIcon,
    "sap-spinner text-muted-foreground",
    "Проверяем ATC после публикации…",
    "font-medium text-muted-foreground",
  ],
  passed: [ShieldCheckIcon, "text-success-foreground", "ATC пройдена", "text-success-foreground"],
  warning: [
    AlertTriangleIcon,
    "text-warning-foreground",
    "ATC: есть замечания",
    "text-warning-foreground",
  ],
  action_required: [
    ShieldAlertIcon,
    "text-error-foreground",
    "Требует исправления ATC",
    "font-medium text-error-foreground",
  ],
  error: [
    AlertTriangleIcon,
    "text-warning-foreground",
    "Не удалось выполнить ATC после публикации",
    "text-warning-foreground",
  ],
  skipped: [
    ShieldCheckIcon,
    "text-muted-foreground",
    "ATC не запускалась",
    "text-muted-foreground",
  ],
  default: [ShieldCheckIcon, "text-muted-foreground", "ATC", "text-foreground"],
} as const;

export function AtcSummaryCard(p: AtcSummaryCardProps) {
  const { postAtc, retrying = false, fixBusy = false, maxFindings = 3 } = p;
  const [expanded, setExpanded] = useState(false);
  if (postAtc && m.isPostAtcSkippedWithoutTargets(postAtc)) return null;

  const effective = p.result ?? (postAtc ? m.postAtcToCheckResult(postAtc) : EMPTY_RES);
  const sorted = m.sortAtcFindings(effective.findings);
  const summary = m.summarizeAtcFindings(sorted, postAtc?.summary ?? effective.summary);
  const target = postAtc
    ? m.resolvePostAtcTargetLabel(postAtc)
    : p.targetLabel?.trim() || m.formatAtcTargetLabel(effective.scope);
  const env = m.formatAtcDisplayEnv(postAtc?.env ?? effective.env, p.profile);
  const st = postAtc?.status;
  const quiet = postAtc ? st === "skipped" : Boolean(p.showEmpty);
  const pending = st === "pending" || st === "running";
  const isErr = st === "error";
  const isAction = st === "action_required";
  const isWarn = st === "warning";
  const showRetry =
    quiet || (Boolean(p.onRetry) && (st === "passed" || isWarn || isAction || isErr || !postAtc));
  const counts = postAtc ? m.normalizePostAtcSummary(postAtc.summary) : summary;
  const display = isWarn || isAction || (!postAtc && sorted.length > 0) ? sorted : [];
  const visible = expanded ? display : display.slice(0, maxFindings);
  const totalAll = postAtc ? Math.max(postAtc.summary?.total ?? 0, display.length) : summary.total;
  const actionList = postAtc ? m.selectPostAtcActionableFindings(postAtc) : sorted;
  const fixCount = postAtc
    ? Math.max(0, Math.trunc(postAtc.violatingCount ?? 0)) || actionList.length
    : actionList.length;
  const canFix = Boolean(p.onFixWithAgent) && fixCount > 0 && (isWarn || isAction);
  const canOpenAll = postAtc
    ? (isWarn || isAction) && (p.onOpenAll ? totalAll > 0 : display.length > maxFindings)
    : Boolean(p.onOpenAll) && totalAll > 0;
  const [Icon, iconCls, headingText, headingCls] =
    STATUS_META[postAtc ? (st ?? "skipped") : "default"];
  const errInfo = isErr && postAtc ? m.formatPostAtcErrorMessage(postAtc) : null;
  const belowHint =
    st === "passed" && postAtc ? m.formatPostAtcBelowThresholdHint(postAtc) : undefined;
  const live = quiet
    ? "ATC не запускалась"
    : postAtc
      ? `${headingText}${errInfo ? `: ${errInfo.reason}` : ""}`
      : "";

  if (quiet) {
    return (
      <div
        className={cn("flex min-w-0 flex-wrap items-center justify-between gap-2", p.className)}
        data-slot="sap-atc-summary-empty"
      >
        <SapLiveStatus message={live} />
        <span className="text-muted-foreground text-xs">ATC не запускалась</span>
        {showRetry && (
          <SapButton
            data-slot="sap-atc-summary-retry"
            disabled={retrying || !p.onRetry}
            onClick={p.onRetry}
            pending={retrying}
            pendingLabel="Проверяем…"
            size="xs"
            variant="outline"
          >
            Проверить ATC
          </SapButton>
        )}
      </div>
    );
  }

  const neutral = !(isWarn || isAction);
  return (
    <div
      aria-busy={retrying || pending || undefined}
      className={cn("flex min-w-0 flex-col gap-1.5", p.className)}
      data-atc-post-status={st}
      data-slot="sap-atc-summary-card"
    >
      <SapLiveStatus message={live} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
          <Icon aria-hidden className={cn("size-3.5 shrink-0", iconCls)} />
          <span className={cn("font-semibold text-xs", headingCls)}>{headingText}</span>
          {!pending && !isErr && (
            <>
              <span className="min-w-0 max-w-full truncate font-mono text-xs text-foreground">
                {target}
              </span>
              <span
                className={cn(
                  "shrink-0 font-sans font-medium text-3xs tracking-tight",
                  ENV_CLS[env],
                )}
                data-slot="sap-atc-summary-env"
              >
                {env}
              </span>
            </>
          )}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
          {!pending && !isErr && (
            <span
              className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums"
              data-slot="sap-atc-summary-counts"
            >
              <span
                className={
                  !neutral && counts.p1 > 0 ? "text-error-foreground" : "text-muted-foreground"
                }
              >
                {counts.p1} P1
              </span>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <span
                className={
                  !neutral && counts.p2 > 0 ? "text-warning-foreground" : "text-muted-foreground"
                }
              >
                {counts.p2} P2
              </span>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <span className="text-muted-foreground">{counts.p3} P3</span>
            </span>
          )}
          {showRetry && (
            <SapButton
              data-slot="sap-atc-summary-retry"
              disabled={retrying || !p.onRetry}
              onClick={p.onRetry}
              pending={retrying}
              pendingLabel="Проверяем…"
              size="xs"
              variant={postAtc ? "ghost" : "outline"}
            >
              {postAtc && <RefreshCwIcon aria-hidden className="size-3" />}
              <span>{postAtc ? "Повторить ATC" : "Проверить ATC"}</span>
            </SapButton>
          )}
        </div>
      </div>
      {errInfo && (
        <div className="flex min-w-0 flex-col gap-0.5 text-2xs">
          <span className="line-clamp-2 break-words text-warning-foreground">{errInfo.reason}</span>
          <span className="text-muted-foreground">
            Публикация завершена, проверку можно повторить.
          </span>
        </div>
      )}
      {belowHint && <div className="text-2xs text-muted-foreground">{belowHint}</div>}
      {visible.length > 0 && (
        <ul
          className="flex min-w-0 flex-col divide-y divide-border/40"
          data-slot="sap-atc-summary-list"
        >
          {visible.map((f) => {
            const loc = m.formatAtcFindingLocation(f);
            return (
              <li
                className="flex min-w-0 flex-col gap-0.5 py-1.5 text-2xs"
                data-atc-priority={f.priority}
                data-slot="sap-atc-summary-row"
                key={`${f.priority}:${f.objectType}:${f.objectName}:${f.line}:${f.column}:${f.checkTitle}:${f.message}`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <SapBadge className="shrink-0 font-mono" size="sm" variant={PRIO_VAR[f.priority]}>
                    {f.priority}
                  </SapBadge>
                  {p.onOpenFinding ? (
                    <button
                      className="min-w-0 cursor-pointer truncate font-mono font-medium text-2xs text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => p.onOpenFinding?.(f)}
                      type="button"
                    >
                      {loc}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate font-mono font-medium text-2xs text-foreground">
                      {loc}
                    </span>
                  )}
                </div>
                <p className="line-clamp-2 break-words text-2xs text-muted-foreground">
                  {f.message}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {isWarn && (
        <div className="text-2xs text-muted-foreground">Не блокирует дальнейшую работу</div>
      )}
      {isAction && (
        <div className="text-2xs text-muted-foreground">
          {
            // oxlint-disable-next-line t3code/no-em-dash-copy -- exact UX spec copy note_808379 requires an em dash
            "Код уже в SAP. Исправьте замечания и опубликуйте снова в этот же PR — до этого дочерние PR и новые публикации по этим объектам заблокированы."
          }
        </div>
      )}
      {(canOpenAll || canFix) && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-border/50 border-t pt-2">
          {canOpenAll ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-atc-summary-open-all"
              onClick={() => (p.onOpenAll ? p.onOpenAll() : setExpanded((c) => !c))}
              type="button"
            >
              <span>{!p.onOpenAll && expanded ? "Свернуть" : `Открыть все ${totalAll}`}</span>
              {!(!p.onOpenAll && expanded) && (
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
              )}
            </button>
          ) : (
            <span />
          )}
          {canFix && (
            <SapButton
              className="max-w-full"
              data-slot="sap-atc-summary-fix"
              disabled={fixBusy}
              onClick={() => p.onFixWithAgent?.(actionList)}
              pending={fixBusy}
              pendingLabel="Передаём агенту…"
              size="xs"
              variant={isAction ? "default" : "outline"}
            >
              <SparklesIcon aria-hidden className="size-3" />
              <span>
                {fixCount === 1 ? "Исправить с агентом" : `Исправить с агентом (${fixCount})`}
              </span>
            </SapButton>
          )}
        </div>
      )}
    </div>
  );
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
        {m.formatBlockedByPostAtcMessage(blocker, "pending")}
      </span>
      {onOpenPr && (
        <SapButton
          className="shrink-0"
          data-slot="sap-post-atc-open-pr"
          onClick={(e) => {
            e.stopPropagation();
            onOpenPr(blocker.prNumber);
          }}
          size="xs"
          variant="outline"
        >
          {`Открыть PR #${blocker.prNumber}`}
        </SapButton>
      )}
    </div>
  );
}

const parseFailure = (cause: unknown): { code?: string; message: string } =>
  cause instanceof SapRpcError
    ? { code: cause.code, message: cause.message.trim() || DEFAULT_ERR }
    : cause && typeof cause === "object"
      ? {
          ...("code" in cause && typeof cause.code === "string" ? { code: cause.code } : {}),
          message:
            "message" in cause && typeof cause.message === "string" && cause.message.trim()
              ? cause.message.trim()
              : DEFAULT_ERR,
        }
      : { message: typeof cause === "string" && cause.trim() ? cause.trim() : DEFAULT_ERR };

const withStatus = (
  base: SapPostAtcResult | undefined,
  patch: Partial<SapPostAtcResult> & { status: SapPostAtcResult["status"] },
): SapPostAtcResult => ({
  summary: ZERO,
  violatingSummary: ZERO,
  violatingCount: 0,
  variant: "",
  scope: { kind: "object" },
  env: "DEV",
  findings: [],
  ...base,
  ...patch,
});

export function PostAtcSummaryCard(p: PostAtcSummaryCardProps) {
  const { source = "embedded", pr, entryId, client, nav, showEmptyRow = false } = p;
  const host = useOptionalSapHost();
  const envId =
    p.environmentId ??
    host?.environment.environmentId ??
    (client && "environmentId" in client && typeof client.environmentId === "string"
      ? client.environmentId
      : undefined);
  const base = p.postAtc ?? undefined;
  const [override, setOverride] = useState<{
    base: SapPostAtcResult | undefined;
    value: SapPostAtcResult;
  } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [errState, setErrState] = useState<{
    base: SapPostAtcResult | undefined;
    error: { code?: string; message: string };
  } | null>(null);
  const [fixBusy, setFixBusy] = useState(false);

  const retryErr = errState && errState.base === base ? errState.error : null;
  const effective = override && override.base === base ? override.value : base;
  if (effective && m.isPostAtcSkippedWithoutTargets(effective)) return null;
  if (!effective && !showEmptyRow && !retrying && !retryErr) return null;

  const rendered = retryErr
    ? withStatus(effective, { status: "error", error: retryErr.message, errorCode: retryErr.code })
    : retrying && !effective
      ? withStatus(undefined, { status: "pending" })
      : effective;
  const wsId = p.workspaceId ?? pr?.workspaceId ?? "";
  const variant = effective?.variant?.trim() || undefined;
  const hasRetry =
    Boolean(p.onRetryExternal) ||
    (Boolean(client) &&
      ((source === "publication" && Boolean(entryId)) || (source === "pr" && Boolean(pr))));

  const apply = (next?: SapPostAtcResult, nextPr?: SapPullRequest) => {
    if (nextPr)
      useSapStore.getState().hydratePrs([nextPr], envId ? { environmentId: envId } : undefined);
    if (next) {
      setOverride({ base, value: next });
      p.onPostAtcUpdated?.(next, nextPr);
    }
  };

  const handleRetry = async () => {
    if (retrying || !hasRetry) return;
    setRetrying(true);
    setErrState(null);
    try {
      if (p.onRetryExternal) {
        const out = await p.onRetryExternal(variant);
        if (out && typeof out === "object") apply(out.postAtc ?? out.pr?.postAtc, out.pr);
      } else if (client && source === "publication" && entryId) {
        apply(
          (
            await client.request("sap.publications.postAtcRerun", {
              workspaceId: wsId || undefined,
              entryId,
              variant,
            })
          )?.postAtc,
        );
      } else if (client && source === "pr" && pr) {
        const res = await client.request("sap.pr.postAtcRerun", {
          prId: pr.id || undefined,
          prNumber: pr.number,
          workspaceId: wsId || undefined,
          variant,
        });
        const nextPr = res?.pullRequest ?? res?.pr;
        apply(nextPr?.postAtc, nextPr);
      }
    } catch (cause) {
      setErrState({ base, error: parseFailure(cause) });
    } finally {
      setRetrying(false);
    }
  };

  const handleFix = async (findings: readonly SapAtcFinding[]) => {
    if (fixBusy || !rendered || !findings.length) return;
    setFixBusy(true);
    try {
      if (p.onFixWithAgent) return void (await p.onFixWithAgent(findings, rendered));
      if (!nav) return;
      const event = m.buildAtcFixActionEvent({
        scope: rendered.scope,
        findings,
        variant: rendered.variant || undefined,
        environment: normalizeSapLandscapeEnv(rendered.env, p.profile),
      });
      const out = await dispatchSapAgentActionViaNav(
        nav,
        event,
        useSapStore.getState().agentDeliveryMode,
      );
      if (out.status === "sent")
        nav.notify?.({
          title: "Замечания ATC переданы агенту",
          body: `Отправлено замечаний: ${findings.length}`,
          tone: "success",
        });
    } finally {
      setFixBusy(false);
    }
  };

  const transport = m.resolvePostAtcTransport(rendered);
  return (
    <AtcSummaryCard
      className={p.className}
      fixBusy={fixBusy}
      onFixWithAgent={
        p.onFixWithAgent || (source === "publication" && nav) ? (f) => void handleFix(f) : undefined
      }
      onOpenAll={
        transport && rendered && (p.onOpenAll || wsId)
          ? () =>
              p.onOpenAll
                ? p.onOpenAll(rendered, transport)
                : m.openAtcView(wsId, nav ?? {}, {
                    scopeKind: "transport",
                    trkorr: transport,
                    variant: rendered.variant,
                    initialResult: m.postAtcToCheckResult(rendered),
                    autoRun: false,
                  })
          : undefined
      }
      onOpenFinding={
        p.onOpenFinding || (client && nav && wsId)
          ? (finding) =>
              p.onOpenFinding
                ? p.onOpenFinding(finding)
                : void m.openAtcFindingSource({
                    client: client!,
                    nav: nav!,
                    workspaceId: wsId,
                    profileId: p.profileId ?? pr?.profileId,
                    finding,
                  })
          : undefined
      }
      onRetry={hasRetry ? () => void handleRetry() : undefined}
      postAtc={rendered}
      profile={p.profile}
      retrying={retrying}
      showEmpty={showEmptyRow}
    />
  );
}
