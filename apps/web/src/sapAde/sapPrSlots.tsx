/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type {
  EnvironmentId,
  PullRequestDetail,
  PullRequestRef,
  PullRequestReviewVerdict,
  ScopedThreadRef,
} from "@t3tools/contracts";
import {
  SapPrCommitsTab,
  SapPrHeaderProgressBadge,
  SapPrMergeStatusBanner,
  SapPrRowProgressPill,
  SapTargetBadge,
  deriveRecoveryPresentation,
  hasForeignLockInDetails,
  isForeignLockSignal,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  isStaleSourceError,
  normalizeSapEnvironment,
  selectActiveJobForPr,
  selectSapPrByNumber,
  summarizePrChecks,
  useAsyncAction,
  useSapStore,
  type SapBackgroundJob,
  type SapPrProgressLabels,
  type SapPullRequest,
} from "@sap-ade/ui";
import { useGT } from "gt-react";
import { AlertTriangleIcon, CheckIcon, LayersIcon, LoaderCircleIcon, LockIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { Button } from "../components/ui/button";
import type { ThreadPr } from "../components/ThreadStatusIndicators";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { preloadPullRequestDetailPanel } from "../components/chat/rightPanelSurfacePreload";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { toastManager } from "../components/ui/toast";
import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import { cn } from "../lib/utils";
import type { PullRequestDetailTab } from "../rightPanelStore";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

const loadSapPrActions = () => import("./sapPrActions");

const SAP_PR_PROVIDER = "sap-ade";
const SAP_PR_HOST = "sap-pr.local";

export const COMMITS_TAB_LABEL = "Commits";

function isSapPrProvider(provider: string | null | undefined): boolean {
  return provider === SAP_PR_PROVIDER;
}

function isSapPrHost(host: string | null | undefined): boolean {
  return typeof host === "string" && host.toLowerCase() === SAP_PR_HOST;
}

function isSapPrUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && /^https?:\/\/sap-pr\.local\//i.test(url.trim());
}

function resolveCanonicalSapEnv(raw: string | null | undefined): "DEV" | "TEST" | "PRD" {
  const normalized = normalizeSapEnvironment(raw ?? "DEV");
  if (normalized === "TEST" || normalized === "PRD") return normalized;
  return "DEV";
}

function makeEnvProfile(env: "DEV" | "TEST" | "PRD") {
  return {
    id: env.toLowerCase(),
    system: env,
    client: "",
    label: env,
  };
}

function resolveTransportCode(pr: SapPullRequest | null): string | undefined {
  const candidates = [
    pr?.resolvedTransport,
    pr?.transport,
    pr?.mergeJob?.createdTransport,
    pr?.mergeJob?.transport,
    pr?.lastMergeJob?.createdTransport,
    pr?.lastMergeJob?.transport,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim().toUpperCase();
    if (trimmed.length > 0 && !trimmed.startsWith("$")) return trimmed;
  }
  return undefined;
}

function extractSyntheticRepoFromUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.hostname.toLowerCase() !== SAP_PR_HOST) return undefined;
    const match = /^\/(.+?)\/pull\/[1-9]\d*(?:\/.*)?$/i.exec(parsed.pathname);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function isChecksRunning(pr: SapPullRequest | null, job: SapBackgroundJob | null): boolean {
  if (job?.kind === "pr_checks" && (job.state === "queued" || job.state === "running")) {
    return true;
  }
  return summarizePrChecks(pr?.checks).hasActive;
}

export function hasCommitsTab(detail: Pick<PullRequestDetail, "provider"> | null): boolean {
  return isSapPrProvider(detail?.provider);
}

export type SapPrStaleBannerState = "none" | "foreign-lock" | "sync-conflict";

export function resolveSapPrStaleBannerState(
  pr: Pick<
    SapPullRequest,
    | "state"
    | "checks"
    | "reasons"
    | "lastMergeJob"
    | "mergeJob"
    | "reconcileReport"
    | "lastReconcile"
  >,
  activeJob?: Pick<SapBackgroundJob, "kind" | "state" | "errorCode" | "errorMessage"> | null,
): SapPrStaleBannerState {
  if (pr.state === "merged" || pr.state === "closed") return "none";

  const preflightEtag = (pr.checks ?? []).find(isPreflightEtagCheck);
  const preflightEtagStatus = preflightEtag
    ? String(preflightEtag.status ?? "")
        .trim()
        .toLowerCase()
    : "";

  // Explicit active foreign-lock flags always hard-block.
  if (
    pr.reasons?.foreignLock === true ||
    pr.reasons?.lockedByOtherTransport === true ||
    isForeignLockSignal(pr.reasons?.blockedReason)
  ) {
    return "foreign-lock";
  }

  const isPreflightEtagFailed =
    preflightEtagStatus === "failure" || preflightEtagStatus === "failed";
  if (isPreflightEtagForeignLockFailure(preflightEtag)) {
    return "foreign-lock";
  }

  if (pr.reasons?.stale === true) return "sync-conflict";
  if (pr.reasons?.stale === false) return "none";
  if (preflightEtagStatus === "success") return "none";
  if (isPreflightEtagFailed) return "sync-conflict";

  // Historical job/reconcile fallbacks when neither reasons nor preflight_etag settled state.
  if (
    isForeignLockSignal(pr.lastMergeJob?.errorCode) ||
    isForeignLockSignal(pr.lastMergeJob?.errorMessage) ||
    isForeignLockSignal(pr.mergeJob?.errorCode) ||
    isForeignLockSignal(pr.mergeJob?.errorMessage) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage))) ||
    isForeignLockSignal(pr.reconcileReport?.conflictReason) ||
    hasForeignLockInDetails(pr.reconcileReport?.details) ||
    isForeignLockSignal(pr.lastReconcile?.conflictReason) ||
    hasForeignLockInDetails(pr.lastReconcile?.details)
  ) {
    return "foreign-lock";
  }

  if (
    pr.lastMergeJob &&
    isStaleSourceError(pr.lastMergeJob.errorCode, pr.lastMergeJob.errorMessage)
  ) {
    return "sync-conflict";
  }
  if (pr.mergeJob && isStaleSourceError(pr.mergeJob.errorCode, pr.mergeJob.errorMessage)) {
    return "sync-conflict";
  }
  if (
    activeJob?.kind === "pr_merge" &&
    isStaleSourceError(activeJob.errorCode, activeJob.errorMessage)
  ) {
    return "sync-conflict";
  }
  return "none";
}

export function isSapPrStaleSource(
  pr: Pick<
    SapPullRequest,
    | "state"
    | "checks"
    | "reasons"
    | "lastMergeJob"
    | "mergeJob"
    | "reconcileReport"
    | "lastReconcile"
  >,
  activeJob?: Pick<SapBackgroundJob, "kind" | "state" | "errorCode" | "errorMessage"> | null,
): boolean {
  return resolveSapPrStaleBannerState(pr, activeJob) !== "none";
}

export interface SapPrStaleBannerProps {
  readonly state?: Exclude<SapPrStaleBannerState, "none"> | undefined;
  readonly onSync: () => Promise<void>;
  readonly onResolveInThread?: (() => Promise<void> | void) | undefined;
}

export function SapPrStaleBanner({
  state = "sync-conflict",
  onSync,
  onResolveInThread,
}: SapPrStaleBannerProps) {
  const [confirming, setConfirming] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resolving, setResolving] = useState(false);
  const inFlightRef = useRef(false);

  if (state === "foreign-lock") {
    return (
      <T3SapHostProvider reuseIfPresent>
        <div
          className="flex flex-col items-start gap-2 rounded-lg border border-error/30 bg-error/5 px-3 py-2.5"
          data-slot="sap-pr-stale-banner"
          data-state="foreign-lock"
          role="alert"
        >
          <div className="flex w-full min-w-0 flex-col gap-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <LockIcon aria-hidden className="size-3.5 shrink-0 text-error" />
              <span>Объект заблокирован другим запросом</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Изменения в SAP удерживаются другим запросом. Публикация PR заблокирована до
              освобождения блокировки.
            </p>
          </div>
        </div>
      </T3SapHostProvider>
    );
  }

  const handleConfirm = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSyncing(true);
    try {
      await onSync();
    } catch {
      // Error toast is handled by syncSapPrBaseline; keep banner visible for retry.
    } finally {
      inFlightRef.current = false;
      setSyncing(false);
      setConfirming(false);
    }
  };

  const handleResolveInThread = async () => {
    if (!onResolveInThread || inFlightRef.current) return;
    inFlightRef.current = true;
    setResolving(true);
    try {
      await onResolveInThread();
    } catch {
      // Error toast is handled by fixSapPrWithAgent; keep banner visible for retry.
    } finally {
      inFlightRef.current = false;
      setResolving(false);
    }
  };

  return (
    <T3SapHostProvider reuseIfPresent>
      <div
        className="flex flex-col items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5"
        data-slot="sap-pr-stale-banner"
        data-state="sync-conflict"
        role="alert"
      >
        <div className="flex w-full min-w-0 flex-col gap-1">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
            <span>Объект изменён в SAP</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Автоматическая синхронизация не смогла объединить правки PR с изменениями в SAP.
            Разберите конфликт в треде или выполните ручную синхронизацию базы с SAP. При следующем
            слиянии правки из PR перезапишут внешние изменения.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {syncing ? (
            <Button disabled size="xs" variant="outline">
              <LoaderCircleIcon
                aria-hidden
                className="size-3 visible-animate-spin motion-reduce:animate-none"
              />
              <span>Синхронизация…</span>
            </Button>
          ) : confirming ? (
            <>
              <Button onClick={() => void handleConfirm()} size="xs" variant="destructive">
                Подтвердить синхронизацию?
              </Button>
              <Button onClick={() => setConfirming(false)} size="xs" variant="ghost">
                Отмена
              </Button>
            </>
          ) : (
            <>
              {onResolveInThread ? (
                <Button
                  disabled={resolving}
                  onClick={() => void handleResolveInThread()}
                  size="xs"
                  variant="outline"
                >
                  {resolving ? (
                    <>
                      <LoaderCircleIcon
                        aria-hidden
                        className="size-3 visible-animate-spin motion-reduce:animate-none"
                      />
                      <span>Открываем тред…</span>
                    </>
                  ) : (
                    <span>Разобрать в треде</span>
                  )}
                </Button>
              ) : null}
              <Button
                disabled={resolving}
                onClick={() => setConfirming(true)}
                size="xs"
                variant="outline"
              >
                Синхронизировать с SAP
              </Button>
            </>
          )}
        </div>
      </div>
    </T3SapHostProvider>
  );
}

interface SapPrDetailBannerSlotProps {
  readonly environmentId: EnvironmentId;
  readonly detail: PullRequestDetail | null;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onSelectPullRequest?: ((reference: PullRequestRef) => void) | undefined;
}

function SapPrDetailBannerSlot({
  environmentId,
  detail,
  threadRef = null,
  onRefresh,
  onSelectPullRequest,
}: SapPrDetailBannerSlotProps) {
  const isSap = isSapPrProvider(detail?.provider);
  const repository = isSap ? detail?.repository : undefined;
  const prNumber = isSap ? detail?.number : undefined;

  const pr = useSapStore((state) =>
    isSap && prNumber !== undefined ? selectSapPrByNumber(state, prNumber, { repository }) : null,
  );
  const activeJob = useSapStore((state) =>
    isSap && prNumber !== undefined
      ? selectActiveJobForPr(state, {
          prId: pr?.id,
          repository,
          profileId: pr?.profileId,
          prNumber,
        })
      : null,
  );

  const hydratedKeyRef = useRef<string | null>(null);
  const hydrationKey =
    isSap && repository && prNumber !== undefined
      ? `${environmentId}:${repository}#${prNumber}`
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cold-hydrates SAP PR detail and jobs into sapStore once per PR key
  useEffect(() => {
    if (!isSap || !repository || prNumber === undefined || !hydrationKey) return;
    if (hydratedKeyRef.current === hydrationKey) return;
    hydratedKeyRef.current = hydrationKey;
    const current = selectSapPrByNumber(useSapStore.getState(), prNumber, { repository });
    if (current && current.commits.length > 0) return;
    void loadSapPrActions().then((a) => a.hydrateSapPrDetail(environmentId, repository, prNumber));
  }, [environmentId, hydrationKey, isSap, prNumber, repository]);

  const prevSignalRef = useRef<{
    readonly key: string;
    readonly state: SapPullRequest["state"] | undefined;
    readonly checksActive: boolean;
  } | null>(null);

  const checksActive = isChecksRunning(pr, activeJob);
  const signalKey = isSap && detail ? `${environmentId}:${detail.repository}#${detail.number}` : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes native pullRequestEnvironment when sapStore observes a meaningful PR lifecycle or check transition
  useEffect(() => {
    if (!isSap || !detail || !pr) return;
    const prev = prevSignalRef.current;
    prevSignalRef.current = { key: signalKey, state: pr.state, checksActive };
    if (!prev || prev.key !== signalKey) return;
    const stateTransitioned = prev.state !== undefined && prev.state !== pr.state;
    const checksSettled = prev.checksActive && !checksActive;
    if (!stateTransitioned && !checksSettled) return;
    const reference: PullRequestRef = {
      projectId: detail.projectId,
      host: SAP_PR_HOST,
      repository: detail.repository,
      number: detail.number,
    };
    void loadSapPrActions()
      .then((a) => a.invalidateNativePullRequest(environmentId, reference))
      .then(() => onRefresh?.());
  }, [checksActive, detail, environmentId, isSap, onRefresh, pr, signalKey]);

  if (!isSap || !detail || !pr) return null;

  const reference: PullRequestRef = {
    projectId: detail.projectId,
    host: SAP_PR_HOST,
    repository: detail.repository,
    number: detail.number,
  };

  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const staleBannerState = recovery.hasSafetyBlock
    ? "none"
    : resolveSapPrStaleBannerState(pr, activeJob);

  return (
    <div className="col-span-2 min-w-0">
      {staleBannerState !== "none" ? (
        <div className="px-3 pt-2.5 pb-1">
          <SapPrStaleBanner
            key={`${environmentId}:${pr.id}`}
            onResolveInThread={
              threadRef
                ? async () => {
                    const { fixSapPrWithAgent } = await loadSapPrActions();
                    await fixSapPrWithAgent({ environmentId, pr, threadRef });
                  }
                : undefined
            }
            onSync={async () => {
              const { syncSapPrBaseline } = await loadSapPrActions();
              await syncSapPrBaseline({
                environmentId,
                pr,
                reference,
                threadRef,
                workspaceRoot: detail.workspaceRoot,
              });
              onRefresh?.();
            }}
            state={staleBannerState}
          />
        </div>
      ) : null}
      <SapPrMergeStatusBanner
        activeJob={activeJob}
        className="[&>*:last-child]:border-b-0"
        onAcceptSapState={async (target) => {
          const { acceptSapPrState } = await loadSapPrActions();
          await acceptSapPrState({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        onDetachDependency={async (target) => {
          const { detachSapPrDependency } = await loadSapPrActions();
          await detachSapPrDependency({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        onFixWithAgent={async (target) => {
          const { fixSapPrWithAgent } = await loadSapPrActions();
          await fixSapPrWithAgent({ environmentId, pr: target, threadRef });
        }}
        onFixPostAtcWithAgent={async (target, findings, postAtc) => {
          const { fixSapPrWithAgent } = await loadSapPrActions();
          await fixSapPrWithAgent({ environmentId, pr: target, threadRef, postAtc, findings });
        }}
        onOpenAtcFinding={(finding) => {
          void loadSapPrActions().then((a) =>
            a.openSapPrAtcFinding({
              environmentId,
              workspaceId: pr.workspaceId,
              profileId: pr.profileId,
              finding,
              threadRef,
            }),
          );
        }}
        onOpenParentPr={
          onSelectPullRequest
            ? (parentPrNumber) =>
                onSelectPullRequest({
                  projectId: detail.projectId,
                  host: SAP_PR_HOST,
                  repository: detail.repository,
                  number: parentPrNumber,
                })
            : undefined
        }
        onPostAtcRerun={async (target, variant) => {
          const { rerunSapPrPostAtc } = await loadSapPrActions();
          const result = await rerunSapPrPostAtc({
            environmentId,
            pr: target,
            reference,
            threadRef,
            variant,
          });
          onRefresh?.();
          return { pr: result.pullRequest ?? result.pr };
        }}
        onOpenTransport={(trkorr) => {
          void loadSapPrActions().then((a) =>
            a.openSapPrTransport({
              environmentId,
              trkorr,
              threadRef,
              cwd: detail.workspaceRoot,
            }),
          );
        }}
        onRebindDependency={async (target) => {
          const { rebindSapPrDependency } = await loadSapPrActions();
          await rebindSapPrDependency({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        onRecheck={async (target) => {
          const { recheckSapPr } = await loadSapPrActions();
          await recheckSapPr({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        onReconcile={async (target) => {
          const { reconcileSapPr } = await loadSapPrActions();
          await reconcileSapPr({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        onResumeMerge={async (target) => {
          const { resumeSapPrMerge } = await loadSapPrActions();
          await resumeSapPrMerge({ environmentId, pr: target, reference, threadRef });
          onRefresh?.();
        }}
        pr={pr}
      />
    </div>
  );
}

export function banner(
  environmentId: EnvironmentId,
  detail: PullRequestDetail | null,
  threadRef: ScopedThreadRef | null,
  onRefresh: () => void,
  onSelectPullRequest?: (reference: PullRequestRef) => void,
): ReactNode {
  if (!isSapPrProvider(detail?.provider)) return null;
  return (
    <T3SapHostProvider
      availability="enabled"
      environmentId={environmentId}
      reuseIfPresent
      threadRef={threadRef}
    >
      <SapPrDetailBannerSlot
        detail={detail}
        environmentId={environmentId}
        onRefresh={onRefresh}
        onSelectPullRequest={onSelectPullRequest}
        threadRef={threadRef}
      />
    </T3SapHostProvider>
  );
}

interface SapPrHeaderBadgeSlotProps {
  readonly env: EnvironmentId;
  readonly detail: PullRequestDetail | null;
  readonly thread?: ScopedThreadRef | null | undefined;
}

function SapPrHeaderBadgeContent({
  env,
  detail,
  thread = null,
}: {
  readonly env: EnvironmentId;
  readonly detail: PullRequestDetail;
  readonly thread?: ScopedThreadRef | null | undefined;
}) {
  const gt = useGT();
  const pr = useSapStore((state) =>
    selectSapPrByNumber(state, detail.number, { repository: detail.repository }),
  );
  const activeJob = useSapStore((state) =>
    selectActiveJobForPr(state, {
      prId: pr?.id,
      repository: detail.repository,
      profileId: pr?.profileId,
      prNumber: detail.number,
    }),
  );
  if (!pr) return null;

  const hasFailedChecks = summarizePrChecks(pr.checks).failed.length > 0;
  const checksRunning = isChecksRunning(pr, activeJob);
  const recovery = deriveRecoveryPresentation(pr, activeJob);
  if (
    (pr.state === "open" && !checksRunning && !hasFailedChecks && !recovery.hasSafetyBlock) ||
    pr.state === "closed"
  ) {
    return null;
  }

  const reference: PullRequestRef = {
    projectId: detail.projectId,
    host: SAP_PR_HOST,
    repository: detail.repository,
    number: detail.number,
  };
  const labels: SapPrProgressLabels = {
    publishing: (counter) => gt`Publishing ${{ counter }}`,
    publishingFallback: gt`Publishing…`,
    reconciling: gt`Reconciling with SAP`,
    reconcilingCompact: gt`Reconciling…`,
    merged: gt`Published`,
    attention: (counter) => gt`Attention ${{ counter }}`,
    attentionFallback: gt`Attention`,
    closed: gt({ context: "pull request state" })`Closed`,
    checksRunning: (counter) => gt`Checks ${{ counter }}`,
    checksRunningFallback: gt`Checks…`,
    checksFailed: (passed, total, failed) =>
      gt`Checks ${{ passed }}/${{ total }} (${{ failed }} failed)`,
    checksFailedCompact: (passed, total) => gt`Checks ${{ passed }}/${{ total }}`,
    open: gt({ context: "pull request state" })`Open`,
    resume: (remaining) => gt`Resume (${{ remaining }})`,
    resuming: gt`Resuming…`,
    openAction: gt({ context: "verb, opens a file" })`Open`,
  };
  return (
    <SapPrHeaderProgressBadge
      job={activeJob}
      labels={labels}
      onActionClick={
        pr.state === "needs_attention" && recovery.canResume
          ? async (target, action) => {
              if (action === "resume") {
                const { resumeSapPrMerge } = await loadSapPrActions();
                await resumeSapPrMerge({
                  environmentId: env,
                  pr: target,
                  reference,
                  threadRef: thread,
                });
              }
            }
          : undefined
      }
      pr={pr}
      variant="header"
    />
  );
}

export function HeaderBadge({ env, detail, thread = null }: SapPrHeaderBadgeSlotProps) {
  if (!isSapPrProvider(detail?.provider) || !detail) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={env} reuseIfPresent threadRef={thread}>
      <SapPrHeaderBadgeContent detail={detail} env={env} thread={thread} />
    </T3SapHostProvider>
  );
}

interface SapPrDetailCommitsSlotProps {
  readonly environmentId: EnvironmentId;
  readonly detail: PullRequestDetail | null;
  readonly active: boolean;
  readonly selectedCommitOid: string | null;
  readonly onOpenCommit: (oid: string) => void;
}

function SapPrDetailCommitsSlot({
  environmentId,
  detail,
  active,
  selectedCommitOid,
  onOpenCommit,
}: SapPrDetailCommitsSlotProps) {
  const isSap = isSapPrProvider(detail?.provider);
  const repository = isSap ? detail?.repository : undefined;
  const prNumber = isSap ? detail?.number : undefined;

  const pr = useSapStore((state) =>
    isSap && prNumber !== undefined ? selectSapPrByNumber(state, prNumber, { repository }) : null,
  );
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const currentKey =
    isSap && repository && prNumber !== undefined ? `${repository}#${prNumber}` : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP PR commits once per PR key on cold open of the Commits tab
  useEffect(() => {
    if (!isSap || !repository || prNumber === undefined || !currentKey) return;
    if (hydratedKeyRef.current === currentKey) return;
    hydratedKeyRef.current = currentKey;
    const existing = selectSapPrByNumber(useSapStore.getState(), prNumber, { repository });
    if (existing && existing.commits.length > 0) return;
    let cancelled = false;
    void loadSapPrActions()
      .then((a) => a.hydrateSapPrDetail(environmentId, repository, prNumber))
      .finally(() => {
        if (!cancelled) {
          setSettledKey(currentKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [currentKey, environmentId, isSap, prNumber, repository]);

  if (!isSap || !detail) return null;

  const loading = settledKey !== currentKey && (pr?.commits.length ?? 0) === 0;

  return (
    <div
      className={cn("absolute inset-0 overflow-y-auto", !active && "invisible")}
      data-slot="sap-pr-commits-container"
    >
      <SapPrCommitsTab
        commits={pr?.commits ?? []}
        loading={loading}
        onSelectCommitDiff={(commit) => onOpenCommit(commit.oid)}
        selectedCommitOid={selectedCommitOid}
      />
    </div>
  );
}

export function commits(
  environmentId: EnvironmentId,
  detail: PullRequestDetail | null,
  tab: PullRequestDetailTab,
  selectedCommitOid: string | null,
  onOpenCommit: (oid: string) => void,
): ReactNode {
  if (!isSapPrProvider(detail?.provider)) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={environmentId} reuseIfPresent>
      <SapPrDetailCommitsSlot
        active={tab === "commits"}
        detail={detail}
        environmentId={environmentId}
        onOpenCommit={onOpenCommit}
        selectedCommitOid={selectedCommitOid}
      />
    </T3SapHostProvider>
  );
}

export function RowStatus({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  const isSap = isSapPrProvider(entry.provider) || isSapPrHost(entry.host);
  if (!isSap) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={entry.environmentId} reuseIfPresent>
      <SapPrRowProgressPill
        className={entry.stack ? "[&_[data-slot=sap-pr-stack-layer]]:hidden" : undefined}
        prNumber={entry.number}
        repository={entry.repository}
      />
    </T3SapHostProvider>
  );
}

function SapPrRowMetaContent({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  const pr = useSapStore((state) =>
    selectSapPrByNumber(state, entry.number, { repository: entry.repository }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- singleflight cold hydration of workspace SAP PRs when /pull-requests opens
  useEffect(() => {
    if (pr !== null) return;
    void loadSapPrActions().then((a) => a.hydrateWorkspaceSapPrs(entry.environmentId));
  }, [entry.environmentId, pr]);

  const env = resolveCanonicalSapEnv(pr?.baseEnv ?? entry.baseBranch);
  const transport = resolveTransportCode(pr);

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5" data-slot="sap-pr-row-meta">
      <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
      {transport ? (
        <span
          className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
          data-slot="sap-pr-row-transport"
        >
          {transport}
        </span>
      ) : null}
    </span>
  );
}

export function RowMeta({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  if (!isSapPrProvider(entry.provider) && !isSapPrHost(entry.host)) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={entry.environmentId} reuseIfPresent>
      <SapPrRowMetaContent entry={entry} />
    </T3SapHostProvider>
  );
}

export interface SapThreadPrRowInput {
  readonly environmentId: EnvironmentId;
  readonly pr: ThreadPr;
  readonly number: number;
  readonly reference: PullRequestRef | null;
  readonly detail: PullRequestDetail | null;
  readonly onOpen: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onActed?: (() => void) | undefined;
}

function SapThreadPrRowContent({
  environmentId,
  pr,
  number,
  reference,
  detail,
  onOpen,
  onActed,
}: SapThreadPrRowInput) {
  const repository =
    detail?.repository ?? reference?.repository ?? extractSyntheticRepoFromUrl(pr?.url);
  const sapPr = useSapStore((state) =>
    selectSapPrByNumber(state, number, repository ? { repository } : undefined),
  );
  const activeJob = useSapStore((state) =>
    selectActiveJobForPr(state, {
      prId: sapPr?.id,
      repository,
      profileId: sapPr?.profileId,
      prNumber: number,
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cold-hydrates SAP PR into sapStore when thread details render before a PR list fetch
  useEffect(() => {
    if (sapPr !== null || !repository) return;
    void loadSapPrActions().then((a) => a.hydrateSapPrDetail(environmentId, repository, number));
  }, [environmentId, number, repository, sapPr]);

  const resumeAction = useAsyncAction(async (target: SapPullRequest) => {
    const { resumeSapPrMerge } = await loadSapPrActions();
    await resumeSapPrMerge({
      environmentId,
      pr: target,
      reference: reference ?? undefined,
    });
    onActed?.();
  });

  const effectiveState = sapPr?.state ?? detail?.state ?? pr?.state ?? "open";
  const title = (sapPr?.title ?? detail?.title ?? pr?.title ?? `SAP PR #${number}`).trim();
  const env = resolveCanonicalSapEnv(sapPr?.baseEnv ?? detail?.baseBranch);
  const membership = sapPr?.stack?.membership;
  const stackBadge =
    membership && membership.totalInChain > 1
      ? `${membership.depth}/${membership.totalInChain}`
      : null;

  const completedSteps = activeJob?.completedSteps ?? sapPr?.mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? sapPr?.mergeJob?.totalSteps ?? 0;
  const recovery = sapPr ? deriveRecoveryPresentation(sapPr, activeJob) : null;
  const remainingSteps = recovery?.remainingCount ?? 0;

  const statusIcon =
    effectiveState === "merged" ? (
      <PullRequestGlyph.merged aria-hidden className="size-4 shrink-0 text-success-foreground" />
    ) : effectiveState === "needs_attention" ||
      (effectiveState === "open" && recovery?.hasSafetyBlock) ? (
      <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
    ) : effectiveState === "closed" ? (
      <PullRequestGlyph.closed aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    ) : (
      <PullRequestGlyph.pullRequest aria-hidden className="size-4 shrink-0 text-foreground" />
    );

  return (
    <div
      className="pb-1.5"
      data-pr-number={number}
      data-pr-state={effectiveState}
      data-slot="sap-thread-pr-row"
    >
      <ThreadDetailsControl
        aria-label={`SAP PR #${number}: ${title}`}
        onAuxClick={onOpen}
        onClick={onOpen}
        onFocus={preloadPullRequestDetailPanel}
        onPointerEnter={preloadPullRequestDetailPanel}
        part="title"
        size="sm"
        type="button"
        variant="ghost"
      >
        {statusIcon}
        <span className="line-clamp-2 min-w-0 flex-1 whitespace-normal text-left leading-4.5">
          {title}
        </span>
      </ThreadDetailsControl>

      <div className="flex h-5 min-w-0 items-center gap-1.5 ps-9 pe-2.5 text-xs text-muted-foreground">
        <span aria-hidden className="shrink-0 tabular-nums">
          #{number}
        </span>
        {stackBadge ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-thread-pr-stack"
          >
            <LayersIcon aria-hidden className="size-3 shrink-0" />
            <span>{stackBadge}</span>
          </span>
        ) : null}
        <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
        {effectiveState === "open" ? (
          <span
            className={
              recovery?.hasSafetyBlock
                ? "truncate text-2xs font-medium text-warning-foreground"
                : "truncate text-2xs text-muted-foreground"
            }
          >
            {recovery?.hasSafetyBlock
              ? recovery.isTransportUnresolved
                ? "Транспорт не подтверждён"
                : "Требуется сверка"
              : "Открыт"}
          </span>
        ) : null}
        <span className="flex-1" />

        {effectiveState === "merging" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground text-xs tabular-nums"
            data-slot="sap-thread-pr-status"
          >
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
            />
            <span>{totalSteps > 0 ? `${completedSteps}/${totalSteps}` : "Публикация"}</span>
          </span>
        ) : effectiveState === "reconciling" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground text-xs"
            data-slot="sap-thread-pr-status"
          >
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
            />
            <span>Сверка</span>
          </span>
        ) : effectiveState === "merged" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground text-xs"
            data-slot="sap-thread-pr-status"
          >
            <CheckIcon aria-hidden className="size-3 shrink-0" />
            <span>Опубликовано</span>
          </span>
        ) : effectiveState === "needs_attention" ? (
          sapPr && recovery?.canResume ? (
            <button
              aria-busy={resumeAction.pending || undefined}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-warning-foreground text-xs tabular-nums hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-64"
              data-slot="sap-thread-pr-resume"
              disabled={resumeAction.pending}
              onClick={() => void resumeAction.run(sapPr)}
              type="button"
            >
              {resumeAction.pending ? (
                <>
                  <LoaderCircleIcon
                    aria-hidden
                    className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
                  />
                  <span>Доливаем…</span>
                </>
              ) : (
                <span>{`Долить (${remainingSteps})`}</span>
              )}
            </button>
          ) : (
            <span
              className="inline-flex shrink-0 items-center gap-1 font-medium text-warning-foreground text-xs"
              data-slot="sap-thread-pr-status"
            >
              <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
              <span>Внимание</span>
            </span>
          )
        ) : effectiveState === "open" ? (
          <button
            className="shrink-0 cursor-pointer font-medium text-primary text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            data-slot="sap-thread-pr-open"
            onClick={onOpen}
            type="button"
          >
            Открыть
          </button>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground" data-slot="sap-thread-pr-status">
            Закрыт
          </span>
        )}
      </div>
    </div>
  );
}

export function renderSapThreadPrRow(input: SapThreadPrRowInput): ReactNode {
  const isSap =
    isSapPrProvider(input.detail?.provider) ||
    isSapPrHost(input.reference?.host) ||
    isSapPrUrl(input.detail?.url) ||
    isSapPrUrl(input.pr?.url);
  if (!isSap) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={input.environmentId} reuseIfPresent>
      <SapThreadPrRowContent {...input} />
    </T3SapHostProvider>
  );
}

export function threadRow(
  environmentId: EnvironmentId,
  pr: ThreadPr,
  number: number,
  reference: PullRequestRef | null,
  detail: PullRequestDetail | null,
  onOpen: (event: ReactMouseEvent<HTMLElement>) => void,
  onActed?: () => void,
): ReactNode {
  return renderSapThreadPrRow({ environmentId, pr, number, reference, detail, onOpen, onActed });
}

const ruPluralRules = new Intl.PluralRules("ru");

function formatRemarkPlural(count: number): {
  readonly noun: string;
  readonly deliveredVerb: string;
} {
  const category = ruPluralRules.select(count);
  if (category === "one") {
    return { noun: "замечание", deliveredVerb: "передано" };
  }
  if (category === "few") {
    return { noun: "замечания", deliveredVerb: "переданы" };
  }
  return { noun: "замечаний", deliveredVerb: "переданы" };
}

export function hasSapPrOwnerThread(
  pr: Pick<SapPullRequest, "ownerThreadId"> | null | undefined,
): boolean {
  return typeof pr?.ownerThreadId === "string" && pr.ownerThreadId.trim().length > 0;
}

export function buildSapPrReviewToast(input: {
  readonly verdict: PullRequestReviewVerdict;
  readonly hasOwnerThread: boolean;
  readonly inlineCount: number;
}): {
  readonly title: string;
  readonly description?: string | undefined;
  readonly showDiscussionsAction: boolean;
} {
  const count = Math.max(0, Math.floor(input.inlineCount));
  if (input.verdict === "approve") {
    if (count > 0) {
      const { noun } = formatRemarkPlural(count);
      return {
        title: "Ревью одобрено",
        description: `Добавлено ${count} ${noun}`,
        showDiscussionsAction: false,
      };
    }
    return {
      title: "Ревью одобрено",
      showDiscussionsAction: false,
    };
  }

  const title =
    input.verdict === "request-changes"
      ? "Запрошены изменения"
      : input.hasOwnerThread
        ? "Ревью отправлено"
        : "Ревью сохранено в PR";

  if (input.hasOwnerThread) {
    if (count > 0) {
      const { noun, deliveredVerb } = formatRemarkPlural(count);
      return {
        title,
        description: `Создано ${count} ${noun}, ${deliveredVerb} агенту в тред`,
        showDiscussionsAction: true,
      };
    }
    return {
      title,
      description: "Комментарий передан агенту в тред",
      showDiscussionsAction: true,
    };
  }

  if (count > 0) {
    const { noun } = formatRemarkPlural(count);
    return {
      title,
      description: `Создано ${count} ${noun} (связанный тред агента не найден)`,
      showDiscussionsAction: true,
    };
  }
  return {
    title,
    description: "Комментарий добавлен в PR",
    showDiscussionsAction: true,
  };
}

export function ReviewHint({
  provider,
  reference,
  verdict,
}: {
  readonly provider?: string | null | undefined;
  readonly reference: Pick<PullRequestRef, "repository" | "number">;
  readonly verdict?: PullRequestReviewVerdict | undefined;
}): ReactNode {
  const isSap = isSapPrProvider(provider);
  const pr = useSapStore((state) =>
    isSap
      ? selectSapPrByNumber(state, reference.number, { repository: reference.repository })
      : null,
  );
  if (!isSap || (verdict !== "comment" && verdict !== "request-changes")) {
    return null;
  }
  return (
    <p className="mt-2 text-xs text-muted-foreground" data-slot="sap-pr-review-hint">
      {hasSapPrOwnerThread(pr)
        ? "Замечания автоматически уйдут агенту в связанный тред."
        : "Ревью сохранится в PR. Связанного треда агента нет."}
    </p>
  );
}

export function revealDiscussions(
  selectTab: (tab: PullRequestDetailTab) => void,
  getSummaryScroller: () => HTMLElement | null | undefined,
): void {
  selectTab("summary");
  const tryScroll = (attemptsLeft: number) => {
    const scroller = getSummaryScroller();
    if (!scroller) {
      if (attemptsLeft > 0) {
        requestAnimationFrame(() => tryScroll(attemptsLeft - 1));
      }
      return;
    }
    const sections = scroller.querySelectorAll<HTMLElement>("[data-pull-request-summary-section]");
    let commentsSection: HTMLElement | null = null;
    for (const section of sections) {
      if (
        section.getAttribute("data-pull-request-summary-section") === "" &&
        section.querySelector("[data-pr-description]") === null
      ) {
        commentsSection = section;
      }
    }
    if (!commentsSection) {
      if (attemptsLeft > 0) {
        requestAnimationFrame(() => tryScroll(attemptsLeft - 1));
      }
      return;
    }
    const headerTrigger = commentsSection.firstElementChild?.querySelector<HTMLButtonElement>(
      'button[data-slot="collapsible-trigger"][aria-expanded="false"]',
    );
    headerTrigger?.click();
    if (typeof commentsSection.scrollIntoView === "function") {
      commentsSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };
  requestAnimationFrame(() => tryScroll(5));
}

export function showReviewSubmittedToast(input: {
  readonly provider?: string | null | undefined;
  readonly reference: Pick<PullRequestRef, "repository" | "number">;
  readonly verdict: PullRequestReviewVerdict;
  readonly inlineCount: number;
  readonly onRevealDiscussions?: (() => void) | undefined;
}): boolean {
  if (!isSapPrProvider(input.provider)) return false;
  const pr = selectSapPrByNumber(useSapStore.getState(), input.reference.number, {
    repository: input.reference.repository,
  });
  const toast = buildSapPrReviewToast({
    verdict: input.verdict,
    hasOwnerThread: hasSapPrOwnerThread(pr),
    inlineCount: input.inlineCount,
  });
  const toastId = toastManager.add({
    type: "success",
    title: toast.title,
    ...(toast.description === undefined ? {} : { description: toast.description }),
    ...(toast.showDiscussionsAction && input.onRevealDiscussions
      ? {
          actionProps: {
            children: "К обсуждениям",
            onClick: () => {
              toastManager.close(toastId);
              input.onRevealDiscussions?.();
            },
          },
        }
      : {}),
  });
  return true;
}
