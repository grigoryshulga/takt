// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  CheckIcon,
  ChevronDownIcon,
  MessageSquareShareIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatApprovalChatMessage,
  normalizeSapTransportCode,
  type ApprovalChatStatus,
} from "../core/chatBridge";
import {
  dispatchSapAgentActionViaNav,
  normalizeSapLandscapeEnv,
  type SapAgentActionEvent,
} from "../core/sapAgentBridge";
import {
  confirmOperationTimeoutMs,
  loadDiffSnapshotPayload,
  type SapApiClient,
} from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type {
  AgentReview,
  DiffSnapshotPayload,
  Plan,
  RecoveryPlan,
  RecoveryReview,
  SapPanelTab,
  TargetProfile,
  Workspace,
} from "../core/models";
import {
  batchTransport,
  destructiveImpact,
  getPlanOutcome,
  proposalSummary,
  relativeTimeRu,
  splitOperationPayload,
} from "../core/models";
import { selectWorkspaceSlice, useSapStore, type SapStore } from "../core/sapStore";
import { selectActionableBugReports, useSapBugReportStore } from "../core/sapBugReportStore";
import { BugReportCard } from "../bugreport/BugReportCard";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type {
  SapMethodPublishPreview,
  SapOperationProgressEvent,
  SapPublicationsHistoryResult,
  SapPublicationsObjectDiffInput,
  SapPublishedObjectSummary,
  SapReviewDiffOpened,
  SapRpcMethodMap,
} from "../core/sapRpcTypes";
import { isMissingDiffApprovalError, missingApprovalDiffMessage } from "../diff/useDiffProvenance";
import { AgentReviewCard, WorktreeActionErrorAlert } from "./AgentReviewCard";
import { BatchApprovalCard } from "./BatchApprovalCard";
import { MrApprovalCard } from "./MrApprovalCard";
import { PrPendingCard } from "./PrPendingCard";
import { usePendingSapPrs } from "./usePendingSapPrs";
import { createObjectLaunchers } from "./objectLaunchers";
import { countConfirmedEntries } from "./publicationsSummaryModel";
import {
  PublicationsHistorySection,
  buildFallbackPublicationsHistory,
  isPublicationsHistoryUnsupportedError,
  normalizePublicationsHistoryResult,
  type ObjectDiffRequest,
} from "./PublicationsHistorySection";
import type { PartialWriteResumedEvent } from "./PartialWriteHistoryCard";
import { ReconciliationCardSummary, ReconciliationModal } from "./ReconciliationModal";
import { formatResumeBatchStatus } from "./reconciliationModel";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  argsFileMissing,
  classifyWorktreeActionError,
  defaultNotSubmittedReconcileMessage,
  errorText,
  extractBlockerRef,
  extractTransportDescriptionChange,
  extractFailedPreflightMessage,
  formatBlockerBannerMessage,
  formatUncertainFailureMessage,
  isPendingReconcileResult,
  isPrdProfile,
  isUncertainState,
  objectKeyOf,
  operationConfirmGate,
  operationTarget,
  operationTransport,
  parseObjectKey,
  proofFromPayload,
  proofFromReviewDiff,
  publishGate,
  resolvePlanWorkspaceId,
  resolveReconcileTarget,
  syntheticPlanFromBlocker,
  uncertainOutcomeMessage,
  type ApprovalProof,
  type ReconcileBannerState,
  type TransportDescriptionChangePreview,
  type WorktreeActionErrorKind,
} from "./worktreeHelpers";

export function TransportDescriptionPreviewBlock({
  change,
  onOpenTransport,
}: {
  readonly change: TransportDescriptionChangePreview;
  readonly onOpenTransport: (trkorr: string) => void;
}) {
  const distinctTaskOldTexts = change.affectedTasks.filter(
    (task) => task.oldText !== change.oldText,
  );
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-[var(--control-radius)] border border-border/60 bg-background/60 p-2 text-2xs"
      data-slot="sap-transport-description-preview"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="inline-flex h-4.5 shrink-0 items-center rounded-sm bg-muted px-1.5 font-semibold font-mono text-3xs text-brand-accent leading-none">
          <span className="sap-cap-trim">CTS</span>
        </span>
        {change.transport ? (
          <button
            className="inline-flex h-5 cursor-pointer items-center rounded-sm border border-border/60 bg-card/60 px-1.5 font-medium font-mono text-2xs text-foreground leading-none transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-transport-description-trkorr"
            onClick={() => onOpenTransport(change.transport)}
            type="button"
          >
            {change.transport}
          </button>
        ) : null}
        {change.isTask ? (
          <span className="text-muted-foreground">
            задача
            {change.parentTransport ? (
              <>
                {" "}
                в{" "}
                <button
                  className="cursor-pointer font-mono text-foreground/90 underline-offset-2 hover:underline"
                  onClick={() => onOpenTransport(change.parentTransport!)}
                  type="button"
                >
                  {change.parentTransport}
                </button>
              </>
            ) : null}
          </span>
        ) : null}
        {change.affectedTasks.length > 0 ? (
          <span className="flex flex-wrap items-center gap-1 text-muted-foreground">
            <span>{change.affectedTasks.length === 1 ? "+ задача:" : "+ задачи:"}</span>
            {change.affectedTasks.map((task) => (
              <button
                className="inline-flex h-5 cursor-pointer items-center rounded-sm border border-border/60 bg-card/60 px-1.5 font-mono text-2xs text-foreground/90 leading-none transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="sap-transport-description-task"
                key={task.trkorr}
                onClick={() => onOpenTransport(task.trkorr)}
                type="button"
              >
                {task.trkorr}
              </button>
            ))}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="w-10 shrink-0 text-muted-foreground">Было</span>
          <span
            className="min-w-0 break-words text-diff-deletion-foreground line-through"
            data-slot="sap-transport-description-old"
          >
            {change.oldText || "(пусто)"}
          </span>
        </div>
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="w-10 shrink-0 text-muted-foreground">Стало</span>
          <span
            className="min-w-0 break-words font-medium text-diff-addition-foreground"
            data-slot="sap-transport-description-new"
          >
            {change.newText}
          </span>
        </div>
        {distinctTaskOldTexts.length > 0 ? (
          <div className="flex min-w-0 flex-col gap-0.5 border-border/45 border-t pt-1 text-3xs text-muted-foreground">
            {distinctTaskOldTexts.map((task) => (
              <div className="flex min-w-0 items-baseline gap-1.5" key={task.trkorr}>
                <span className="shrink-0 font-mono text-foreground/80">{task.trkorr}</span>
                <span className="min-w-0 break-words">
                  было: <span className="line-through">{task.oldText || "(пусто)"}</span>
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface WorktreeApprovalsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
  readonly activeView?: SapPanelTab | undefined;
  readonly onFilterChange?: ((value: string) => void) | undefined;
  readonly refreshNonce?: number | undefined;
}

interface AgentPrepared {
  readonly preview: SapMethodPublishPreview;
  readonly diffOpened: boolean;
  readonly proof: ApprovalProof | null;
}

interface ConfirmedReceipt {
  readonly id: string;
  readonly status: ApprovalChatStatus;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly chatMessage: string;
  readonly actionEvent: SapAgentActionEvent;
  readonly notified?: boolean | undefined;
}

const receiptLabels: Readonly<Record<ApprovalChatStatus, string>> = {
  confirmed: "Подтверждено в SAP",
  rejected: "Отклонено",
  partial_stopped: "Остановлено частично",
  failed_preflight: "Ошибка проверки",
  transport_bound: "Запрос привязан",
  reconciled: "Сверка завершена",
};

const isRecoveryPlan = (plan: Plan): plan is RecoveryPlan => "routeProven" in plan;

export const isSettledApprovalState = (state: string | undefined): boolean =>
  state === "confirmed" ||
  state === "dismissed" ||
  state === "rejected" ||
  state === "failed_preflight";

export { extractFailedPreflightMessage };

export function handleOperationConfirmFailureOutcome(input: {
  readonly planId: string;
  readonly resultState: string;
  readonly resultError: Plan["error"];
  readonly optimisticallyRemoveApproval: (id: string, state?: string | undefined) => void;
  readonly addUncertainPlan: (id: string) => void;
  readonly setReconcileBanner: (banner: ReconcileBannerState | null) => void;
  readonly setActionError: (error: WorktreeActionErrorState | null) => void;
  readonly notify?: SapLaneNavigation["notify"] | undefined;
}): string | undefined {
  if (isSettledApprovalState(input.resultState)) {
    input.optimisticallyRemoveApproval(input.planId, input.resultState);
  }
  if (input.resultState === "failed_preflight") {
    const preflightMessage = extractFailedPreflightMessage(input.resultError);
    input.setActionError({
      kind: "pre_send",
      title: "Ошибка проверки до записи в SAP",
      message: preflightMessage,
    });
    input.notify?.({
      title: "Ошибка проверки до записи в SAP",
      body: preflightMessage,
      tone: "error",
    });
    return undefined;
  }
  if (input.resultState === "unknown" || input.resultState === "submitted") {
    input.addUncertainPlan(input.planId);
    input.setReconcileBanner({ message: uncertainOutcomeMessage });
    return uncertainOutcomeMessage;
  }
  return `Состояние: ${input.resultState}.`;
}

const unresolved = (plan: Plan): boolean =>
  plan.state === "pending" ||
  plan.state === "submitted" ||
  plan.state === "unknown" ||
  plan.state === "partial_stopped";

function planTimestamp(plan: Plan): number {
  const raw = plan.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mismatchedTarget(plan: Plan, profile: TargetProfile): TargetProfile | null {
  const scope = plan.scope;
  if (!scope?.system || !scope?.client) return null;
  if (scope.system === profile.system && scope.client === profile.client) return null;
  return { system: scope.system, client: scope.client };
}

export async function openWorkspaceApprovalDiff<T extends SapReviewDiffOpened>(
  client: SapApiClient,
  workspaceId: string,
  requestDiff: (options: {
    readonly signal: AbortSignal;
    readonly caller: {
      readonly surface: "panel";
      readonly contributionId: "sap";
      readonly workspaceId: string;
    };
  }) => Promise<T>,
  store: SapStore = useSapStore,
): Promise<{ readonly review: T; readonly payload: DiffSnapshotPayload | null } | null> {
  // Bind diff-opening RPCs to the workspace generation instead of tab unmount:
  // `sap.view.opened` switches the right panel to Diff SAP and unmounts this tab.
  const opened = await store
    .getState()
    .runGuarded(workspaceId, "approvals", async ({ signal, isCurrent }) => {
      const review = await requestDiff({
        signal,
        caller: { surface: "panel", contributionId: "sap", workspaceId },
      });
      if (!isCurrent()) return null;
      const payload = await loadDiffSnapshotPayload(client, workspaceId, review, { signal }).catch(
        () => null,
      );
      if (!isCurrent()) return null;
      return { review, payload };
    });
  return opened ?? null;
}

export async function runAgentReviewPrepareFlow(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly reviewId: string;
  readonly transport?: string | undefined;
  readonly signal: AbortSignal;
  readonly isCurrent?: (() => boolean) | undefined;
  readonly store?: SapStore | undefined;
  readonly onOpenDiff: (payload: DiffSnapshotPayload) => void;
}): Promise<
  | {
      readonly ok: true;
      readonly preview: SapMethodPublishPreview;
      readonly proof: ApprovalProof;
    }
  | { readonly ok: false; readonly message?: string | undefined }
> {
  const isCurrent = input.isCurrent ?? (() => true);
  const params: SapRpcMethodMap["sap.agent.prepareReview"]["input"] & {
    transport?: string;
  } = {
    workspaceId: input.workspaceId,
    id: input.reviewId,
    ...(input.transport ? { transport: input.transport } : {}),
  };
  const preview = await input.client.request("sap.agent.prepareReview", params, {
    signal: input.signal,
  });
  if (!isCurrent()) return { ok: false };
  const opened = await openWorkspaceApprovalDiff(
    input.client,
    input.workspaceId,
    (options) =>
      input.client.request(
        "sap.agent.reviewDiff",
        { workspaceId: input.workspaceId, id: input.reviewId, previewId: preview.id },
        options,
      ),
    input.store ?? useSapStore,
  );
  if (!opened) return { ok: false };
  const nextProof =
    (opened.payload ? proofFromPayload(opened.payload) : null) ??
    proofFromReviewDiff(opened.review);
  if (!nextProof) return { ok: false, message: "Снимок сравнения недоступен." };
  if (opened.payload) input.onOpenDiff(opened.payload);
  return { ok: true, preview, proof: nextProof };
}

export async function runAgentReviewReconcileFlow(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly reviewId: string;
  readonly signal: AbortSignal;
  readonly onClearBanner: () => void;
}): Promise<{
  readonly clearedBanner: boolean;
  readonly settled: boolean;
  readonly unknown: boolean;
  readonly message: string;
}> {
  const result = await input.client.request(
    "sap.agent.reconcileReview",
    { workspaceId: input.workspaceId, id: input.reviewId },
    { signal: input.signal },
  );
  if (isPendingReconcileResult(result)) {
    input.onClearBanner();
    return {
      clearedBanner: true,
      settled: false,
      unknown: false,
      message: result.diagnostic?.trim() || defaultNotSubmittedReconcileMessage,
    };
  }
  if (isSettledApprovalState(result.state)) {
    input.onClearBanner();
    return {
      clearedBanner: true,
      settled: true,
      unknown: false,
      message: result.diagnostic?.trim() || "Результат сверен с SAP и CTS.",
    };
  }
  return {
    clearedBanner: false,
    settled: false,
    unknown: result.state === "unknown",
    message: result.diagnostic?.trim() || uncertainOutcomeMessage,
  };
}

export interface WorktreeActionErrorState {
  readonly kind: "pre_send" | "stale";
  readonly targetReviewId?: string | undefined;
  readonly title: string;
  readonly message: string;
}

export function resolveWorktreeActionErrorPlacement(
  actionError: WorktreeActionErrorState | null,
  visibleReviewId: string | undefined,
): {
  readonly cardError: WorktreeActionErrorState | null;
  readonly topError: WorktreeActionErrorState | null;
} {
  if (!actionError) return { cardError: null, topError: null };
  if (actionError.targetReviewId && actionError.targetReviewId === visibleReviewId) {
    return { cardError: actionError, topError: null };
  }
  return { cardError: null, topError: actionError };
}

export async function applyWorktreeActionFailure(input: {
  readonly id: string;
  readonly cause: unknown;
  readonly targetReviewId?: string | undefined;
  readonly clearEvidence: (id: string) => void;
  readonly onUncertain?: (() => void) | undefined;
  readonly onStale?: (() => void) | undefined;
  readonly setReconcileBanner: (banner: ReconcileBannerState | null) => void;
  readonly setActionError: (error: WorktreeActionErrorState | null) => void;
  readonly notify?: SapLaneNavigation["notify"] | undefined;
  readonly refreshShellMetrics: () => Promise<void>;
  readonly reload: () => Promise<void>;
}): Promise<WorktreeActionErrorKind> {
  const classified = classifyWorktreeActionError(input.cause);
  if (classified.kind === "blocker") {
    const blocker = extractBlockerRef(input.cause);
    input.setReconcileBanner({
      message: formatBlockerBannerMessage(blocker, classified.message),
      ...(blocker ? { blocker } : {}),
    });
    await input.refreshShellMetrics();
    await input.reload();
    return classified.kind;
  }
  if (classified.kind === "uncertain") {
    input.clearEvidence(input.id);
    input.onUncertain?.();
    input.setReconcileBanner({ message: formatUncertainFailureMessage(input.cause) });
    await input.refreshShellMetrics();
    await input.reload();
    return classified.kind;
  }
  if (classified.kind === "stale") {
    input.clearEvidence(input.id);
    input.onStale?.();
  }
  const title =
    classified.kind === "stale" ? "Версия в SAP изменилась" : "Изменения не отправлялись в SAP";
  input.setActionError({
    kind: classified.kind,
    ...(input.targetReviewId ? { targetReviewId: input.targetReviewId } : {}),
    title,
    message: classified.message,
  });
  input.notify?.({
    title,
    body: classified.message,
    tone: classified.kind === "stale" ? "warning" : "error",
  });
  await input.reload();
  return classified.kind;
}

type ConfirmTarget =
  | { readonly kind: "plan"; readonly id: string }
  | { readonly kind: "agent"; readonly agentKind: "review" | "transport"; readonly id: string }
  | { readonly kind: "transport-creation"; readonly id: "transport-creation" }
  | null;

export interface PostConfirmRefreshPlan {
  readonly refreshObjectChanges: boolean;
  readonly refreshLocalList: boolean;
  readonly refreshShellMetrics: boolean;
  readonly reloadApprovals: boolean;
  readonly refreshTransports: boolean;
}

/**
 * Determines which targeted client refreshes to invoke after `sap.operations.confirm`.
 * Relies on `optimisticallyRemoveApproval` + `sap.operations.changed` + singleflight
 * instead of firing a redundant manual refetch cascade; only refreshes transports
 * immediately when confirm actually created a new TR.
 */
export function planPostConfirmRefreshes(input: {
  readonly state: string | null | undefined;
  readonly createdTransport?: string | null | undefined;
}): PostConfirmRefreshPlan {
  const hasCreatedTransport = Boolean(input.createdTransport?.trim());
  return {
    refreshObjectChanges: false,
    refreshLocalList: false,
    refreshShellMetrics: false,
    reloadApprovals: false,
    refreshTransports: hasCreatedTransport,
  };
}

export function WorktreeApprovalsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
  activeView = "pending",
  onFilterChange,
  refreshNonce = 0,
}: WorktreeApprovalsTabProps) {
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [history, setHistory] = useState<SapPublicationsHistoryResult | null>(null);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [orphans, setOrphans] = useState<ReadonlySet<string>>(new Set());
  const [routeProven, setRouteProven] = useState<Readonly<Record<string, boolean>>>({});
  const [proofs, setProofs] = useState<Record<string, ApprovalProof>>({});
  const [inspections, setInspections] = useState<Record<string, RecoveryReview>>({});
  const [reconciliationPlanId, setReconciliationPlanId] = useState<string | null>(null);
  const [argsFiles, setArgsFiles] = useState<Record<string, string>>({});
  const [checkedId, setCheckedId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [submittingId, setSubmittingId] = useState("");
  const [progressById, setProgressById] = useState<
    Readonly<Record<string, SapOperationProgressEvent>>
  >({});
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [agentPrepared, setAgentPrepared] = useState<Record<string, AgentPrepared>>({});
  const [agentTransport, setAgentTransport] = useState<Record<string, string>>({});
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);
  const [receipts, setReceipts] = useState<readonly ConfirmedReceipt[]>([]);
  const [sentReceiptIds, setSentReceiptIds] = useState<ReadonlySet<string>>(() => new Set());
  const settledApprovalIds = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.settledApprovalIds,
  );
  const bannerScopeKey = `${workspaceId}\0${activeView ?? "pending"}\0${refreshNonce}`;
  const errorBanner = useScopedBanner(bannerScopeKey);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const clearError = errorBanner.clear;
  const setErrorRef = useRef(setError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest scoped error setter without re-running load() on view changes
  useEffect(() => {
    setErrorRef.current = setError;
  }, [setError]);
  const actionErrorBanner = useScopedRecord<WorktreeActionErrorState>(bannerScopeKey);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const noticeBanner = useScopedBanner(bannerScopeKey);
  const notice = noticeBanner.value;
  const setNotice = noticeBanner.set;
  const [reconcileBanner, setReconcileBanner] = useState<ReconcileBannerState | null>(null);
  const [blockerPlan, setBlockerPlan] = useState<Plan | null>(null);
  const [uncertainPlans, setUncertainPlans] = useState<ReadonlySet<string>>(new Set());
  const plansRef = useRef<readonly Plan[]>([]);
  const orphansRef = useRef<ReadonlySet<string>>(new Set());
  const closedRef = useRef<ReadonlySet<string>>(new Set());
  const loadSeqRef = useRef(0);
  const suppressStoreReloadRef = useRef(false);
  const mounted = useRef(true);
  const controllerRef = useRef<AbortController | null>(null);
  const loadAbort = useRef<AbortController | null>(null);

  const optimisticallyRemoveApproval = useCallback(
    (id: string, state?: string | undefined) => {
      if (!id) return;
      const nextClosed = new Set(closedRef.current);
      nextClosed.add(id);
      closedRef.current = nextClosed;
      setClosed(nextClosed);
      const filtered = plansRef.current.filter((plan) => plan.id !== id);
      plansRef.current = filtered;
      setPlans((current) => (current ? current.filter((plan) => plan.id !== id) : current));
      suppressStoreReloadRef.current = true;
      try {
        useSapStore.getState().markApprovalSettled(workspaceId, id, state);
      } finally {
        suppressStoreReloadRef.current = false;
      }
    },
    [workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle across StrictMode/Activity re-mounts and aborts in-flight SAP writes
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controllerRef.current?.abort();
      loadAbort.current?.abort();
    };
  }, []);

  const profileSystem = workspace.profile.system;
  const profileClient = workspace.profile.client;

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const [local, recovery, historyResponse] = await Promise.allSettled([
      client.request("sap.operations.list", { workspaceId }, { signal: controller.signal }),
      client.request(
        "sap.operations.recovery.list",
        { workspaceId },
        { signal: controller.signal },
      ),
      client.request("sap.publications.history", { workspaceId }, { signal: controller.signal }),
    ]);
    if (controller.signal.aborted || !mounted.current || loadSeqRef.current !== seq) return;
    const settledInStore = new Set(
      useSapStore.getState().byWorkspaceId[workspaceId]?.settledApprovalIds ?? [],
    );
    const isActive = (plan: Plan): boolean =>
      unresolved(plan) && !closedRef.current.has(plan.id) && !settledInStore.has(plan.id);
    const previous = plansRef.current;
    const previousOrphans = orphansRef.current;
    const rawLocalPlans =
      local.status === "fulfilled" && Array.isArray(local.value) ? local.value : [];
    const localPlans =
      local.status === "fulfilled"
        ? rawLocalPlans.filter(isActive)
        : previous.filter((plan) => !previousOrphans.has(plan.id) && isActive(plan));
    const orphanPlans: readonly RecoveryPlan[] =
      recovery.status === "fulfilled"
        ? (Array.isArray(recovery.value) ? recovery.value : []).filter(
            (plan) => plan.orphaned && isActive(plan),
          )
        : previous
            .filter((plan) => previousOrphans.has(plan.id) && isActive(plan))
            .filter(isRecoveryPlan);
    if (local.status === "rejected") {
      setErrorRef.current(errorText(local.reason, "Не удалось прочитать планы операций."));
    } else if (recovery.status === "rejected") {
      setErrorRef.current(
        errorText(recovery.reason, "Не удалось прочитать журнал восстановления."),
      );
    } else {
      clearError();
    }
    const fallbackWorkspace: Workspace = useSapStore.getState().byWorkspaceId[workspaceId]
      ?.workspace ?? {
      workspaceId,
      profile: { id: "", label: "", system: profileSystem, client: profileClient },
      transports: [],
    };
    let resolvedHistory: SapPublicationsHistoryResult | null = null;
    if (historyResponse.status === "fulfilled") {
      const normalized = normalizePublicationsHistoryResult(historyResponse.value);
      resolvedHistory =
        normalized ??
        buildFallbackPublicationsHistory(workspaceId, fallbackWorkspace, rawLocalPlans);
      setHistory(resolvedHistory);
      setHistoryError("");
    } else if (isPublicationsHistoryUnsupportedError(historyResponse.reason)) {
      resolvedHistory = buildFallbackPublicationsHistory(
        workspaceId,
        fallbackWorkspace,
        rawLocalPlans,
      );
      setHistory(resolvedHistory);
      setHistoryError("");
    } else {
      setHistoryError(
        errorText(historyResponse.reason, "Не удалось прочитать историю публикаций."),
      );
    }
    setHistoryLoaded(true);
    const orphanIds = new Set(orphanPlans.map((plan) => plan.id));
    const proven: Record<string, boolean> = {};
    for (const plan of orphanPlans) proven[plan.id] = plan.routeProven;
    plansRef.current = [...localPlans, ...orphanPlans];
    orphansRef.current = orphanIds;
    setPlans(plansRef.current);
    setOrphans(orphanIds);
    setRouteProven(proven);
    if (local.status === "fulfilled" || recovery.status === "fulfilled" || resolvedHistory) {
      suppressStoreReloadRef.current = true;
      try {
        useSapStore.getState().patchWorkspaceMetrics(workspaceId, {
          ...(local.status === "fulfilled" ? { unresolvedPlans: localPlans } : {}),
          ...(recovery.status === "fulfilled" ? { orphanedRecoveryPlans: orphanPlans } : {}),
          ...(resolvedHistory
            ? { confirmedPublicationCount: countConfirmedEntries(resolvedHistory) }
            : {}),
        });
      } finally {
        suppressStoreReloadRef.current = false;
      }
    }
  }, [clearError, client, profileClient, profileSystem, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps operation plans in step with the shell store updated by SAP events
  useEffect(() => {
    if (refreshNonce < 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void load();
  }, [load, refreshNonce]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads plans and agent requests when SAP status/operations/agent events update the store slice
  useEffect(
    () =>
      useSapStore.subscribe((state, previous) => {
        if (suppressStoreReloadRef.current) return;
        const before = selectWorkspaceSlice(previous, workspaceId);
        const after = selectWorkspaceSlice(state, workspaceId);
        const settledChanged = before?.settledApprovalIds !== after?.settledApprovalIds;
        const plansChanged =
          before?.unresolvedPlans !== after?.unresolvedPlans ||
          before?.orphanedRecoveryPlans !== after?.orphanedRecoveryPlans;
        const agentRequestsChanged =
          before?.activeAgentRequests !== after?.activeAgentRequests ||
          before?.unresolvedTransportCreation !== after?.unresolvedTransportCreation ||
          before?.reportedPendingApprovals !== after?.reportedPendingApprovals;
        if (!plansChanged && !agentRequestsChanged && !settledChanged) {
          return;
        }
        if (settledChanged && after?.settledApprovalIds.length) {
          const settled = new Set(after.settledApprovalIds);
          const filtered = plansRef.current.filter((plan) => !settled.has(plan.id));
          if (filtered.length !== plansRef.current.length) {
            plansRef.current = filtered;
            setPlans(filtered);
          }
        }
        void load();
        if (agentRequestsChanged) {
          const loadedAgentCount = after?.workspace?.agentRequests?.length ?? 0;
          const loadedTransportCreation = after?.workspace?.transportCreation ? 1 : 0;
          const needsContextRefresh =
            (after?.activeAgentRequests ?? 0) !== loadedAgentCount ||
            (after?.unresolvedTransportCreation ?? 0) !== loadedTransportCreation;
          if (needsContextRefresh) {
            void nav.refreshShellMetrics();
          }
        }
      }),
    [load, nav, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streams live SAP operation step progress and reloads approvals on SAP operations/agent change events
  useEffect(() => {
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    let needsAgentContextRefresh = false;
    const scheduleReload = (refreshAgentContext: boolean) => {
      if (refreshAgentContext) needsAgentContextRefresh = true;
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        if (!mounted.current) return;
        const refreshMetrics = needsAgentContextRefresh;
        needsAgentContextRefresh = false;
        void load();
        if (refreshMetrics) {
          void nav.refreshShellMetrics();
        }
      }, 60);
    };
    const unsubscribe = client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) {
        return;
      }
      if (event.topic === "sap.operations.changed" || event.topic === "sap.agent.changed") {
        scheduleReload(event.topic === "sap.agent.changed");
        return;
      }
      if (event.topic !== "sap.operations.progress") {
        return;
      }
      setProgressById((current) => {
        if (event.phase === "settled" && event.state !== "submitting") {
          if (!(event.planId in current)) return current;
          const next = { ...current };
          delete next[event.planId];
          return next;
        }
        return { ...current, [event.planId]: event };
      });
    });
    return () => {
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      unsubscribe();
    };
  }, [client, load, nav, workspaceId]);

  const clearEvidence = (id: string) => {
    setProofs((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setAgentPrepared((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const pushReceipt = (receipt: ConfirmedReceipt) => {
    const deliveryMode = useSapStore.getState().agentDeliveryMode;
    setReceipts((current) =>
      [receipt, ...current.filter((item) => item.id !== receipt.id)].slice(0, 4),
    );
    void dispatchSapAgentActionViaNav(nav, receipt.actionEvent, deliveryMode).then((outcome) => {
      if (
        !mounted.current ||
        (outcome.status !== "sent" &&
          outcome.status !== "drafted" &&
          outcome.status !== "fallback_draft")
      ) {
        return;
      }
      setSentReceiptIds((current) => new Set([...current, receipt.id]));
    });
  };

  const notifyReceiptToChat = (receipt: ConfirmedReceipt) => {
    const deliveryMode = useSapStore.getState().agentDeliveryMode;
    void dispatchSapAgentActionViaNav(
      nav,
      { ...receipt.actionEvent, eventKey: undefined, explicit: true },
      deliveryMode,
    ).then((outcome) => {
      if (!mounted.current || outcome.status === "empty") return;
      setSentReceiptIds((current) => new Set([...current, receipt.id]));
    });
  };

  const dismissReceipt = (id: string) => {
    setReceipts((current) => current.filter((item) => item.id !== id));
    setSentReceiptIds((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  const act = async (
    id: string,
    task: (signal: AbortSignal, isCurrent: () => boolean) => Promise<string | undefined>,
    options?: {
      readonly submitting?: boolean | undefined;
      readonly uncertain?: (() => void) | undefined;
      readonly onStale?: (() => void) | undefined;
      readonly targetReviewId?: string | undefined;
    },
  ) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const isCurrent = () =>
      mounted.current && !controller.signal.aborted && controllerRef.current === controller;
    setBusyId(id);
    if (options?.submitting) setSubmittingId(id);
    setError("");
    setActionError(null);
    setNotice("");
    setReconcileBanner(null);
    try {
      const message = await task(controller.signal, isCurrent);
      if (isCurrent() && message && message !== "Diff SAP открыт.") {
        setNotice(message);
      }
    } catch (cause) {
      if (!isCurrent()) return;
      await applyWorktreeActionFailure({
        id,
        cause,
        targetReviewId: options?.targetReviewId,
        clearEvidence,
        onUncertain: options?.uncertain,
        onStale: options?.onStale,
        setReconcileBanner,
        setActionError,
        notify: nav.notify,
        refreshShellMetrics: () => nav.refreshShellMetrics(),
        reload: load,
      });
    } finally {
      if (isCurrent()) {
        setBusyId("");
        if (options?.submitting) setSubmittingId("");
      }
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  const openPlanDiff = (plan: Plan) =>
    act(plan.id, async (_signal, isCurrent) => {
      if (orphans.has(plan.id)) return "План принадлежит удалённому worktree.";
      try {
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request("sap.operations.diff", { workspaceId, id: plan.id }, options),
        );
        if (!opened) return;
        if (isCurrent()) {
          const nextProof =
            (opened.payload ? proofFromPayload(opened.payload) : null) ??
            proofFromReviewDiff(opened.review);
          if (nextProof) {
            setProofs((current) => ({ ...current, [plan.id]: nextProof }));
          }
        }
        if (opened.payload) nav.openDiff(opened.payload);
        return "Diff SAP открыт.";
      } catch (cause) {
        if (!isMissingDiffApprovalError(cause)) throw cause;
        if (!isCurrent()) return;
        clearEvidence(plan.id);
        useSapStore.getState().clearDiffApproval(workspaceId, plan.id);
        optimisticallyRemoveApproval(plan.id);
        await nav.refreshShellMetrics();
        await load();
        return missingApprovalDiffMessage;
      }
    });

  const openHistoryDiff = (diffPlanId: string) =>
    act(`history-diff:${diffPlanId}`, async () => {
      const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
        client.request("sap.operations.diff", { workspaceId, id: diffPlanId }, options),
      );
      if (!opened) return;
      if (opened.payload) {
        nav.openDiff(opened.payload);
        return "Diff SAP открыт.";
      }
      return "Снимок сравнения недоступен.";
    });

  const openObjectStateDiff = (request: ObjectDiffRequest) =>
    act(`object-diff:${request.busyKey}`, async (signal, isCurrent) => {
      const { object, mode, state, previousState } = request;
      const params: SapPublicationsObjectDiffInput = {
        workspaceId,
        objectType: object.objectType,
        objectName: object.objectName,
        ...(mode === "cumulative" || mode === "from_baseline"
          ? { fromStateId: "baseline" }
          : state?.kind === "current" && previousState?.id
            ? { fromStateId: previousState.id }
            : {}),
        ...(state?.id ? { toStateId: state.id } : {}),
        ...(state?.entryId ? { entryId: state.entryId } : {}),
        ...(state?.batchStep !== null && state?.batchStep !== undefined
          ? { stepIndex: state.batchStep }
          : {}),
      };

      try {
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request("sap.publications.objectDiff", params, options),
        );
        if (!opened) return;
        if (opened.payload) {
          nav.openDiff(opened.payload);
          return "Diff SAP открыт.";
        }
        return "Снимок сравнения недоступен.";
      } catch (cause) {
        if (!isPublicationsHistoryUnsupportedError(cause)) {
          throw cause;
        }
      }

      // Graceful fallback when running against a v0.10.x sidecar without sap.publications.objectDiff.
      if (state?.kind === "publication" && state.entryId) {
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request("sap.operations.diff", { workspaceId, id: state.entryId! }, options),
        );
        if (opened?.payload) {
          nav.openDiff(opened.payload);
          return "Diff SAP открыт.";
        }
        return "Снимок сравнения недоступен.";
      }

      if (mode === "step" && state?.kind === "current") {
        const opened = await client.request(
          "sap.local.objectDiff",
          { workspaceId, object: objectKeyOf(object.objectType, object.objectName) },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = await loadDiffSnapshotPayload(
          client,
          workspaceId,
          { path: opened.path },
          { signal },
        ).catch(() => null);
        if (!isCurrent()) return;
        if (payload) {
          nav.openDiff(payload);
          return "Diff SAP открыт.";
        }
        return "Снимок сравнения недоступен.";
      }

      try {
        const opened = await client.request(
          "sap.openDiff",
          {
            workspaceId,
            object: { type: object.objectType, name: object.objectName },
          },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = await loadDiffSnapshotPayload(
          client,
          workspaceId,
          { path: opened.path },
          { signal },
        ).catch(() => null);
        if (!isCurrent()) return;
        if (payload) {
          nav.openDiff(payload);
          return "Diff SAP открыт.";
        }
      } catch {
        // Fall back to local objectDiff or last published operation diff below.
      }

      if (object.hasLocalChanges || state?.kind === "current") {
        const opened = await client.request(
          "sap.local.objectDiff",
          { workspaceId, object: objectKeyOf(object.objectType, object.objectName) },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = await loadDiffSnapshotPayload(
          client,
          workspaceId,
          { path: opened.path },
          { signal },
        ).catch(() => null);
        if (!isCurrent()) return;
        if (payload) {
          nav.openDiff(payload);
          return "Diff SAP открыт.";
        }
      }

      const fallbackEntryId = [...(object.states ?? [])]
        .reverse()
        .find((candidate) => candidate.entryId)?.entryId;
      if (fallbackEntryId) {
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request("sap.operations.diff", { workspaceId, id: fallbackEntryId }, options),
        );
        if (opened?.payload) {
          nav.openDiff(opened.payload);
          return "Diff SAP открыт.";
        }
      }

      return "Снимок сравнения недоступен.";
    });

  const openSummaryObjectSource = (obj: SapPublishedObjectSummary) =>
    act(`object-source:${obj.objectType}:${obj.objectName}`, async (signal, isCurrent) => {
      if (obj.localPath) {
        nav.openLocalFile(obj.localPath);
        return "Исходник открыт.";
      }
      const launchers = createObjectLaunchers({ client, workspaceId, nav });
      return launchers.source({ type: obj.objectType, name: obj.objectName }, signal, isCurrent);
    });

  const confirmPlan = (plan: Plan) =>
    act(
      plan.id,
      async (signal, isCurrent) => {
        if (orphans.has(plan.id)) return "План принадлежит удалённому worktree.";
        const proof = proofs[plan.id];
        const gate = operationConfirmGate(plan, proof ?? null);
        if (!gate.canConfirm || !proof) return gate.reason;
        let result: SapRpcMethodMap["sap.operations.confirm"]["output"];
        try {
          result = await client.request(
            "sap.operations.confirm",
            {
              workspaceId,
              id: plan.id,
              token: proof.token,
              reviewDigest: proof.reviewDigest,
              confirmed: true,
            },
            { signal, timeoutMs: confirmOperationTimeoutMs(plan.steps?.length) },
          );
        } catch (cause) {
          if (!isMissingDiffApprovalError(cause)) throw cause;
          if (!isCurrent()) return;
          clearEvidence(plan.id);
          useSapStore.getState().clearDiffApproval(workspaceId, plan.id);
          optimisticallyRemoveApproval(plan.id);
          await nav.refreshShellMetrics();
          await load();
          return missingApprovalDiffMessage;
        }
        if (!isCurrent()) return;
        clearEvidence(plan.id);
        const postRefresh = planPostConfirmRefreshes({
          state: result.state,
          createdTransport: result.createdTransport,
        });
        if (postRefresh.refreshTransports) {
          void data.refreshTransports();
        }
        if (result.state === "confirmed" || result.state === "partial_stopped") {
          if (isSettledApprovalState(result.state)) {
            optimisticallyRemoveApproval(plan.id, result.state);
          }
          const isPartial = result.state === "partial_stopped";
          const summary = proposalSummary(plan);
          const createdTransport =
            normalizeSapTransportCode(result.createdTransport) ||
            normalizeSapTransportCode(plan.createdTransport) ||
            undefined;
          const transport =
            createdTransport ||
            normalizeSapTransportCode(batchTransport(result)) ||
            normalizeSapTransportCode(operationTransport(result)) ||
            normalizeSapTransportCode(batchTransport(plan)) ||
            normalizeSapTransportCode(operationTransport(plan)) ||
            undefined;
          const displayRef = result.displayRef ?? plan.displayRef;
          const target = operationTarget(plan);
          const validTarget = target.type && target.name ? target : undefined;
          const title =
            summary.title ??
            (!isPartial && result.kind === "batch"
              ? `Пакетная загрузка (${plan.steps?.length ?? 0})`
              : plan.name);
          const environment = normalizeSapLandscapeEnv(workspace.profile);
          const stopDetail = isPartial
            ? createdTransport
              ? `Загрузка остановлена перед ошибкой. Запрос ${createdTransport} уже создан.`
              : "Загрузка остановлена перед ошибкой."
            : undefined;
          const actionEvent: SapAgentActionEvent = {
            kind: "batch_confirmed",
            state: isPartial ? "partial_stopped" : "confirmed",
            proposalId: plan.id,
            ...(displayRef ? { displayRef } : {}),
            title,
            target: validTarget,
            transport,
            createdTransport,
            diffKind: "operation",
            ...(stopDetail ? { detail: stopDetail } : {}),
            environment,
          };
          pushReceipt({
            id: isPartial ? `partial:${plan.id}` : plan.id,
            status: isPartial ? "partial_stopped" : "confirmed",
            title,
            ...(transport ? { detail: transport } : {}),
            chatMessage: formatApprovalChatMessage({
              status: isPartial ? "partial_stopped" : "confirmed",
              displayRef,
              title,
              target: validTarget,
              transport,
              createdTransport,
              proposalId: plan.id,
              diffKind: "operation",
              ...(stopDetail ? { detail: stopDetail } : {}),
            }),
            actionEvent,
          });
          if (!isPartial) return undefined;
          return createdTransport
            ? `Загрузка остановлена перед ошибкой. Запрос ${createdTransport} уже создан. Повторите с упавшего шага.`
            : "Загрузка остановлена перед ошибкой. Повторите с упавшего шага.";
        }
        return handleOperationConfirmFailureOutcome({
          planId: plan.id,
          resultState: result.state,
          resultError: result.error,
          optimisticallyRemoveApproval,
          addUncertainPlan: (id) => setUncertainPlans((current) => new Set([...current, id])),
          setReconcileBanner,
          setActionError,
          notify: nav.notify,
        });
      },
      {
        submitting: true,
        uncertain: () => {
          setUncertainPlans((current) => new Set([...current, plan.id]));
          setProofs((current) => {
            const next = { ...current };
            delete next[plan.id];
            return next;
          });
        },
      },
    );

  const dismissPlan = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      setConfirmTarget(null);
      if (orphans.has(plan.id) && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      try {
        if (orphans.has(plan.id)) {
          await client.request(
            "sap.operations.recovery.discard",
            { workspaceId, id: plan.id, confirmed: true },
            { signal },
          );
        } else {
          await client.request("sap.operations.dismiss", { workspaceId, id: plan.id }, { signal });
        }
      } catch (cause) {
        if (!isMissingDiffApprovalError(cause)) throw cause;
      }
      if (!isCurrent()) return;
      clearEvidence(plan.id);
      useSapStore.getState().clearDiffApproval(workspaceId, plan.id);
      optimisticallyRemoveApproval(plan.id);
      await nav.refreshShellMetrics();
      await load();
      const summary = proposalSummary(plan);
      const target = operationTarget(plan);
      const transport = operationTransport(plan);
      const title = summary.title ?? plan.name;
      const environment = normalizeSapLandscapeEnv(workspace.profile);
      pushReceipt({
        id: `dismiss:${plan.id}`,
        status: "rejected",
        title,
        ...(transport ? { detail: transport } : {}),
        chatMessage: formatApprovalChatMessage({
          status: "rejected",
          displayRef: plan.displayRef,
          title,
          target: target.type && target.name ? target : undefined,
          transport,
          proposalId: plan.id,
          diffKind: "operation",
        }),
        actionEvent: {
          kind: "batch_rejected",
          proposalId: plan.id,
          ...(plan.displayRef ? { displayRef: plan.displayRef } : {}),
          title,
          target: target.type && target.name ? target : undefined,
          transport,
          diffKind: "operation",
          environment,
        },
      });
      return "План отклонён.";
    });

  const prepareRemaining = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const result = await client.request(
        "sap.operations.prepareRemaining",
        { workspaceId, id: plan.id },
        { signal, timeoutMs: 120_000 },
      );
      if (!isCurrent()) return;
      optimisticallyRemoveApproval(plan.id);
      await load();
      const resumedTransport = batchTransport(result) ?? batchTransport(plan);
      return `Подготовлен повтор с упавшего шага (${(result.steps ?? []).length})${resumedTransport ? ` в запросе ${resumedTransport}` : ""}.`;
    });

  const resolvePlanTarget = (plan: Plan, targetWorkspaceId?: string) => {
    const effectiveWorkspaceId = resolvePlanWorkspaceId(plan, workspaceId, targetWorkspaceId);
    const isCrossWorktree = effectiveWorkspaceId !== workspaceId;
    const orphaned = !isCrossWorktree && orphans.has(plan.id);
    return { effectiveWorkspaceId, isCrossWorktree, orphaned };
  };

  const clearReconciliationState = (planId: string, isCrossWorktree: boolean) => {
    setInspections((current) => {
      const next = { ...current };
      delete next[planId];
      return next;
    });
    setReconciliationPlanId((current) => (current === planId ? null : current));
    setBlockerPlan((current) => (current?.id === planId ? null : current));
    setReconcileBanner(null);
    if (!isCrossWorktree) {
      optimisticallyRemoveApproval(planId);
    }
  };

  const inspectPlan = (plan: Plan, targetWorkspaceId?: string) =>
    act(plan.id, async (signal, isCurrent) => {
      const { effectiveWorkspaceId, isCrossWorktree, orphaned } = resolvePlanTarget(
        plan,
        targetWorkspaceId,
      );
      const argsFile = (argsFiles[plan.id] ?? "").trim();
      if (orphaned && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      if (plan.recoveryArgsFileRequired && !argsFile) {
        return "Укажите путь к копии аргументов JSON.";
      }
      const result = await client.request(
        "sap.operations.recovery.inspect",
        {
          workspaceId: effectiveWorkspaceId,
          id: plan.id,
          ...(argsFile ? { argsFile } : {}),
          ...(!orphaned ? { ownPlan: true } : {}),
        },
        { signal, timeoutMs: 120_000 },
      );
      if (!isCurrent()) return;
      if (
        isCrossWorktree ||
        !(plansRef.current ?? []).some((candidate) => candidate.id === plan.id)
      ) {
        setBlockerPlan({
          ...plan,
          scope: { ...plan.scope, workspaceId: effectiveWorkspaceId },
        });
      }
      setInspections((current) => ({ ...current, [plan.id]: result }));
      setCheckedId("");
      setReconciliationPlanId(plan.id);
      return "Данные сверки прочитаны.";
    });

  const resumePlanFromReconciliation = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const { effectiveWorkspaceId, isCrossWorktree, orphaned } = resolvePlanTarget(plan);
      const review = inspections[plan.id];
      if (
        !review?.token ||
        checkedId !== plan.id ||
        !review.canResumeAfterReconcile ||
        typeof review.resumeFromStepIndex !== "number"
      ) {
        return "Подтвердите результат сверки.";
      }
      if (orphaned && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      const nextPlan = await client.request(
        "sap.operations.prepareRemaining",
        {
          workspaceId: effectiveWorkspaceId,
          id: plan.id,
          recoveryToken: review.token,
        },
        { signal, timeoutMs: 120_000 },
      );
      if (!isCurrent()) return;
      clearReconciliationState(plan.id, isCrossWorktree);
      setCheckedId("");
      await nav.refreshShellMetrics();
      await load();
      const statusMessage = formatResumeBatchStatus(
        review.resumeFromStepIndex,
        nextPlan.steps?.length ?? review.resumeStepCount,
      );
      if (nextPlan.id && !isCrossWorktree) {
        setNotice(statusMessage);
        try {
          const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
            client.request("sap.operations.diff", { workspaceId, id: nextPlan.id }, options),
          );
          if (opened) {
            if (isCurrent()) {
              const nextProof =
                (opened.payload ? proofFromPayload(opened.payload) : null) ??
                proofFromReviewDiff(opened.review);
              if (nextProof) {
                setProofs((current) => ({ ...current, [nextPlan.id]: nextProof }));
              }
            }
            if (opened.payload) nav.openDiff(opened.payload);
          }
        } catch {
          // Refreshed pending list already contains the newly prepared batch plan.
        }
        return undefined;
      }
      return statusMessage;
    });

  const handlePartialWriteResumed = useCallback(
    async ({ sourceEntry, review, nextPlan }: PartialWriteResumedEvent) => {
      await nav.refreshShellMetrics();
      await load();
      const count =
        nextPlan.steps?.length ?? review.remainingStepCount ?? review.resumeStepCount ?? 0;
      const transport =
        batchTransport(nextPlan) ?? review.reconciledTransport ?? sourceEntry.transport ?? null;
      const countLabel = count > 0 ? ` (${count})` : "";
      const transportLabel =
        transport && transport.trim().toUpperCase() !== "$TMP"
          ? ` в запросе ${transport.trim()}`
          : "";
      setNotice(`Подготовлен повтор оставшихся шагов${countLabel}${transportLabel}.`);
      if (!nextPlan.id) return;
      try {
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request("sap.operations.diff", { workspaceId, id: nextPlan.id }, options),
        );
        if (opened) {
          if (mounted.current) {
            const nextProof =
              (opened.payload ? proofFromPayload(opened.payload) : null) ??
              proofFromReviewDiff(opened.review);
            if (nextProof) {
              setProofs((current) => ({ ...current, [nextPlan.id]: nextProof }));
            }
          }
          if (opened.payload) nav.openDiff(opened.payload);
        }
      } catch {
        // Refreshed pending list already contains the newly prepared batch plan.
      }
    },
    [client, load, nav, setNotice, workspaceId],
  );

  const resolvePlan = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const { effectiveWorkspaceId, isCrossWorktree, orphaned } = resolvePlanTarget(plan);
      const review = inspections[plan.id];
      if (!review?.token || checkedId !== plan.id) return "Подтвердите результат сверки.";
      if (orphaned && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      await client.request(
        "sap.operations.recovery.dismiss",
        {
          workspaceId: effectiveWorkspaceId,
          id: plan.id,
          token: review.token,
          confirmed: true,
          ...(!orphaned ? { ownPlan: true } : {}),
        },
        { signal },
      );
      if (!isCurrent()) return;
      clearReconciliationState(plan.id, isCrossWorktree);
      await nav.refreshShellMetrics();
      await load();
      const summary = proposalSummary(plan);
      const target = operationTarget(plan);
      const transport = operationTransport(plan);
      const title = summary.title ?? plan.name;
      const environment = normalizeSapLandscapeEnv(workspace.profile);
      pushReceipt({
        id: `reconciled:${plan.id}`,
        status: "reconciled",
        title,
        ...(transport ? { detail: transport } : {}),
        chatMessage: formatApprovalChatMessage({
          status: "reconciled",
          title,
          target: target.type && target.name ? target : undefined,
          transport,
          proposalId: plan.id,
          diffKind: "operation",
        }),
        actionEvent: {
          kind: "reconcile_report",
          planId: plan.id,
          title,
          target: target.type && target.name ? target : undefined,
          transport,
          environment,
        },
      });
      return "Сверка завершена.";
    });

  const dismissAgent = (kind: "review" | "transport", id: string) =>
    act(id, async (signal, isCurrent) => {
      setConfirmTarget(null);
      const matched = (workspace.agentRequests ?? []).find(
        (request) => request.kind === kind && request.id === id,
      );
      await client.request("sap.agent.dismiss", { workspaceId, kind, id }, { signal });
      if (!isCurrent()) return;
      setAgentPrepared((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      optimisticallyRemoveApproval(id);
      await nav.refreshShellMetrics();
      await load();
      const title =
        matched?.kind === "review"
          ? matched.title?.trim() || "Изменение метода"
          : matched?.kind === "transport"
            ? matched.text
            : "Предложение агента";
      const target = matched?.kind === "review" ? matched.target : undefined;
      const transport = matched?.kind === "review" ? matched.transport : undefined;
      const displayRef = matched?.kind === "review" ? matched.displayRef : undefined;
      const environment = normalizeSapLandscapeEnv(workspace.profile);
      pushReceipt({
        id: `dismiss:${id}`,
        status: "rejected",
        title,
        ...(transport ? { detail: transport } : {}),
        chatMessage: formatApprovalChatMessage({
          status: "rejected",
          displayRef,
          title,
          target,
          transport,
          proposalId: kind === "review" ? id : undefined,
          diffKind: kind === "review" ? "review" : undefined,
        }),
        actionEvent: {
          kind: "batch_rejected",
          proposalId: kind === "review" ? id : undefined,
          ...(displayRef ? { displayRef } : {}),
          title,
          target,
          transport,
          diffKind: kind === "review" ? "review" : undefined,
          environment,
        },
      });
      return "Предложение агента отклонено.";
    });

  const createAgentTransport = (id: string, text: string, packageName: string) =>
    act(
      id,
      async (signal, isCurrent) => {
        try {
          const result = await client.request(
            "sap.createTransport",
            { workspaceId, text, packageName, requestId: id },
            { signal },
          );
          if (!isCurrent()) return;
          optimisticallyRemoveApproval(id);
          await nav.refreshShellMetrics();
          await data.refreshTransports();
          await load();
          const environment = normalizeSapLandscapeEnv(workspace.profile);
          pushReceipt({
            id,
            status: "transport_bound",
            title: result.number ? `Запрос ${result.number}` : "Запрос Workbench",
            detail: text,
            chatMessage: formatApprovalChatMessage({
              status: "transport_bound",
              title: result.number ? `Запрос ${result.number}` : "Запрос Workbench",
              transport: result.number,
              detail: text,
            }),
            actionEvent: {
              kind: "transport_bound",
              transport: result.number ?? "",
              title: result.number ? `Запрос ${result.number}` : "Запрос Workbench",
              detail: text,
              environment,
            },
          });
          return undefined;
        } finally {
          await nav.refreshShellMetrics();
        }
      },
      { submitting: true },
    );

  const bindTransportCreation = () =>
    act("transport-creation", async (signal, isCurrent) => {
      const number = workspace.transportCreation?.number;
      if (!number) return "Привяжите запрос по номеру в задачах треда.";
      await client.request("sap.bindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      await data.refreshTransports();
      const environment = normalizeSapLandscapeEnv(workspace.profile);
      pushReceipt({
        id: `bind:${number}`,
        status: "transport_bound",
        title: `Запрос ${number}`,
        ...(workspace.transportCreation?.text ? { detail: workspace.transportCreation.text } : {}),
        chatMessage: formatApprovalChatMessage({
          status: "transport_bound",
          title: `Запрос ${number}`,
          transport: number,
          detail: workspace.transportCreation?.text,
        }),
        actionEvent: {
          kind: "transport_bound",
          transport: number,
          title: `Запрос ${number}`,
          detail: workspace.transportCreation?.text,
          environment,
        },
      });
      return `Запрос ${number} привязан.`;
    });

  const resetTransportCreation = () =>
    act("transport-creation", async (signal, isCurrent) => {
      setConfirmTarget(null);
      await client.request("sap.resetTransportCreation", { workspaceId }, { signal });
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      return "Незавершённое создание запроса сброшено.";
    });

  const defaultAgentTransport = (reviewTransport: string | null | undefined): string => {
    const modifiable = (data.transports ?? []).filter((transport) => transport.status === "D");
    if (reviewTransport && modifiable.some((transport) => transport.number === reviewTransport)) {
      return reviewTransport;
    }
    return modifiable[0]?.number ?? "";
  };

  const prepareAgentReview = (id: string) =>
    act(
      id,
      async (signal, isCurrent) => {
        const review = (workspace.agentRequests ?? []).find(
          (request): request is AgentReview => request.id === id && request.kind === "review",
        );
        const chosen = agentTransport[id] ?? defaultAgentTransport(review?.transport);
        setAgentPrepared((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
        const result = await runAgentReviewPrepareFlow({
          client,
          workspaceId,
          reviewId: id,
          transport: chosen || undefined,
          signal,
          isCurrent,
          onOpenDiff: (payload) => nav.openDiff(payload),
        });
        if (!result.ok) {
          if (isCurrent() && result.message) {
            setActionError({
              kind: "pre_send",
              targetReviewId: id,
              title: "Изменения не отправлялись в SAP",
              message: result.message,
            });
          }
          return undefined;
        }
        if (isCurrent()) {
          setAgentPrepared((current) => ({
            ...current,
            [id]: {
              preview: result.preview,
              diffOpened: true,
              proof: result.proof,
            },
          }));
        }
        return "Diff SAP открыт.";
      },
      { targetReviewId: id },
    );

  const openAgentDiff = (id: string) =>
    act(
      id,
      async (_signal, isCurrent) => {
        const prepared = agentPrepared[id];
        if (!prepared) return "Сначала подготовьте проверку.";
        const opened = await openWorkspaceApprovalDiff(client, workspaceId, (options) =>
          client.request(
            "sap.agent.reviewDiff",
            { workspaceId, id, previewId: prepared.preview.id },
            options,
          ),
        );
        if (!opened) return;
        if (isCurrent()) {
          const nextProof =
            (opened.payload ? proofFromPayload(opened.payload) : null) ??
            proofFromReviewDiff(opened.review) ??
            prepared.proof;
          setAgentPrepared((current) => ({
            ...current,
            [id]: {
              ...prepared,
              diffOpened: true,
              proof: nextProof,
            },
          }));
        }
        if (opened.payload) nav.openDiff(opened.payload);
        return "Diff SAP открыт.";
      },
      { targetReviewId: id },
    );

  const submitAgentReview = (id: string) =>
    act(
      id,
      async (signal, isCurrent) => {
        const prepared = agentPrepared[id];
        if (!prepared || !prepared.proof) return "Сначала подготовьте проверку.";
        const gate = publishGate(prepared.proof, prepared.diffOpened, false);
        if (!gate.canSubmit) return gate.reason;
        try {
          const result = await client.request(
            "sap.agent.submitReview",
            {
              workspaceId,
              id,
              previewId: prepared.preview.id,
              token: prepared.proof.token,
              reviewDigest: prepared.proof.reviewDigest,
              confirmed: true,
            },
            { signal },
          );
          if (!isCurrent()) return;
          setAgentPrepared((current) => {
            const next = { ...current };
            delete next[id];
            return next;
          });
          if (isSettledApprovalState(result.state)) {
            optimisticallyRemoveApproval(id);
          }
          if (result.state === "confirmed") {
            void data.refreshObjectChanges();
            void data.refreshLocalList?.({ force: true });
          }
          await nav.refreshShellMetrics();
          await load();
          if (isUncertainState(result.state) && result.state !== "confirmed") {
            const detail = result.diagnostic?.trim();
            setReconcileBanner({
              message: detail ? `${detail} ${uncertainOutcomeMessage}` : uncertainOutcomeMessage,
            });
            return detail ?? uncertainOutcomeMessage;
          }
          const review = (workspace.agentRequests ?? []).find(
            (request): request is AgentReview => request.id === id && request.kind === "review",
          );
          const title = review?.title?.trim() || "Изменение метода";
          const displayRef = review?.displayRef;
          const transport =
            normalizeSapTransportCode(result.transport) ||
            normalizeSapTransportCode(review?.transport) ||
            undefined;
          const environment = normalizeSapLandscapeEnv(workspace.profile);
          pushReceipt({
            id,
            status: "confirmed",
            title,
            ...(transport ? { detail: transport } : {}),
            chatMessage: formatApprovalChatMessage({
              status: "confirmed",
              displayRef,
              title,
              target: review?.target,
              transport,
              proposalId: id,
              diffKind: "review",
            }),
            actionEvent: {
              kind: "batch_confirmed",
              state: "confirmed",
              proposalId: id,
              ...(displayRef ? { displayRef } : {}),
              title,
              target: review?.target,
              transport,
              diffKind: "review",
              environment,
            },
          });
          return undefined;
        } finally {
          await nav.refreshShellMetrics();
        }
      },
      {
        submitting: true,
        targetReviewId: id,
      },
    );

  const reconcileAgentReview = (id: string, targetWorkspaceId = workspaceId) =>
    act(id, async (signal, isCurrent) => {
      const outcome = await runAgentReviewReconcileFlow({
        client,
        workspaceId: targetWorkspaceId,
        reviewId: id,
        signal,
        onClearBanner: () => setReconcileBanner(null),
      });
      if (!isCurrent()) return;
      setAgentPrepared((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      if (outcome.settled && targetWorkspaceId === workspaceId) {
        optimisticallyRemoveApproval(id);
      }
      if (outcome.unknown) {
        setReconcileBanner({
          message: outcome.message,
          blocker: {
            kind: "method_publish",
            id,
            workspaceId: targetWorkspaceId,
            state: "unknown",
            diagnostic: outcome.message,
          },
        });
      }
      await nav.refreshShellMetrics();
      await load();
      return outcome.unknown ? undefined : outcome.message;
    });

  const reconcileSourceBlocker = (id: string, targetWorkspaceId = workspaceId) =>
    act(id, async (signal, isCurrent) => {
      const parsed = parseObjectKey(id);
      if (!parsed) {
        setReconcileBanner(null);
        await nav.refreshShellMetrics();
        await load();
        return "Состояние публикаций обновлено.";
      }
      const result = await client.request(
        "sap.source.reconcile",
        { workspaceId: targetWorkspaceId, type: parsed.type, name: parsed.name },
        { signal },
      );
      if (!isCurrent()) return;
      if (result.state === "confirmed" || result.state === "pending") {
        setReconcileBanner(null);
        await nav.refreshShellMetrics();
        await load();
        return result.diagnostic?.trim() || "Результат сверен с SAP и CTS.";
      }
      const diagnostic = result.diagnostic?.trim() || uncertainOutcomeMessage;
      setReconcileBanner({
        message: diagnostic,
        blocker: {
          kind: "source_publish",
          id,
          workspaceId: targetWorkspaceId,
          state: result.state,
          diagnostic,
        },
      });
      await nav.refreshShellMetrics();
      await load();
      return undefined;
    });

  const reconcileUncertain = () => {
    const target = resolveReconcileTarget({
      workspaceId,
      bannerBlocker: reconcileBanner?.blocker,
      uncertainPlanIds: uncertainPlans,
      plans,
      reviewProposal,
    });
    if (target.kind === "operation_plan") {
      const plan =
        target.plan ??
        syntheticPlanFromBlocker(
          target.blocker ?? {
            kind: "operation_plan",
            id: target.id,
            workspaceId: target.workspaceId,
          },
        );
      void inspectPlan(plan, target.workspaceId);
      return;
    }
    if (target.kind === "method_publish") {
      void reconcileAgentReview(target.id, target.workspaceId);
      return;
    }
    if (target.kind === "source_publish") {
      void reconcileSourceBlocker(target.id, target.workspaceId);
      return;
    }
    void load();
  };

  const query = filter.trim().toLocaleLowerCase();
  const profile: TargetProfile = workspace.profile;
  const prd = isPrdProfile(profile);
  const settledSet = new Set(settledApprovalIds ?? []);
  const requests = (workspace.agentRequests ?? []).filter(
    (request) => !closed.has(request.id) && !settledSet.has(request.id),
  );
  const transports = data.transports ?? [];
  const attempt = workspace.transportCreation;
  const visible = (plans ?? [])
    .filter((plan) => {
      if (closed.has(plan.id) || settledSet.has(plan.id)) return false;
      if (!query) return true;
      const { title, description } = proposalSummary(plan);
      const target = operationTarget(plan);
      return [
        title ?? "",
        description ?? "",
        plan.name,
        target.name,
        batchTransport(plan) ?? "",
        plan.createdTask ?? "",
        operationTransport(plan),
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(query);
    })
    .toSorted((left, right) => {
      const leftBlocking =
        left.state === "unknown" || left.state === "submitted" || uncertainPlans.has(left.id);
      const rightBlocking =
        right.state === "unknown" || right.state === "submitted" || uncertainPlans.has(right.id);
      if (leftBlocking !== rightBlocking) return leftBlocking ? -1 : 1;
      return planTimestamp(right) - planTimestamp(left);
    });
  const transportProposal = attempt
    ? undefined
    : requests.find((request) => request.kind === "transport");
  const reviewProposal = requests.find((request) => request.kind === "review");
  const { cardError: reviewCardError, topError: topActionError } =
    resolveWorktreeActionErrorPlacement(actionError, reviewProposal?.id);
  const topActionReviewId =
    topActionError?.targetReviewId &&
    requests.some(
      (request) => request.kind === "review" && request.id === topActionError.targetReviewId,
    )
      ? topActionError.targetReviewId
      : undefined;
  const prepared = reviewProposal ? agentPrepared[reviewProposal.id] : undefined;
  const reviewGate = publishGate(
    prepared?.proof ?? null,
    prepared?.diffOpened === true,
    Boolean(busyId),
  );
  const confirmPlanTarget =
    confirmTarget?.kind === "plan"
      ? (plans ?? []).find((plan) => plan.id === confirmTarget.id)
      : undefined;
  const reconciliationPlan = reconciliationPlanId
    ? ((plans ?? []).find((plan) => plan.id === reconciliationPlanId) ??
      (blockerPlan?.id === reconciliationPlanId ? blockerPlan : null))
    : null;
  const reconciliationInspection = reconciliationPlan
    ? (inspections[reconciliationPlan.id] ?? null)
    : null;
  const bugReportSlice = useSapBugReportStore(
    (state) => state.byEnvironmentId[client.environmentId],
  );
  const actionableBugReports = bugReportSlice
    ? selectActionableBugReports(
        { byEnvironmentId: { [client.environmentId]: bugReportSlice } },
        client.environmentId,
        workspace.workspaceId,
      )
    : [];
  const [busyBugReportId, setBusyBugReportId] = useState<string | null>(null);

  const confirmBugReport = useCallback(
    async (reportId: string) => {
      setBusyBugReportId(reportId);
      try {
        const result = client.bugReportsConfirm
          ? await client.bugReportsConfirm({ reportId })
          : await client.request("sap.bugReports.confirm", { reportId });
        useSapBugReportStore.getState().applyConfirmResult(client.environmentId, result);
        if (result.agentSignal?.trim()) {
          void dispatchSapAgentActionViaNav(nav, {
            kind: "bug_report_decision",
            reportId,
            status: result.status,
            ...(result.issueIid !== undefined ? { issueIid: result.issueIid } : {}),
            ...(result.issueUrl ? { issueUrl: result.issueUrl } : {}),
            ...(result.error ? { error: result.error } : {}),
            agentSignal: result.agentSignal,
            explicit: true,
          });
        }
      } catch (err) {
        useSapBugReportStore.getState().applyConfirmResult(client.environmentId, {
          ok: false,
          status: "failed",
          reportId,
          error: err instanceof Error ? err.message : "Не удалось отправить отчёт.",
          errorCode: "network_error",
        });
      } finally {
        setBusyBugReportId((current) => (current === reportId ? null : current));
      }
    },
    [client, nav],
  );

  const rejectBugReport = useCallback(
    async (reportId: string) => {
      setBusyBugReportId(reportId);
      try {
        const result = client.bugReportsReject
          ? await client.bugReportsReject({ reportId })
          : await client.request("sap.bugReports.reject", { reportId });
        useSapBugReportStore.getState().applyRejectResult(client.environmentId, result);
        useSapBugReportStore.getState().dismissReport(client.environmentId, reportId);
        if (result.agentSignal?.trim()) {
          void dispatchSapAgentActionViaNav(nav, {
            kind: "bug_report_decision",
            reportId,
            status: result.status,
            ...(result.reason ? { reason: result.reason } : {}),
            agentSignal: result.agentSignal,
            explicit: true,
          });
        }
      } catch (err) {
        useSapBugReportStore.getState().applyRejectResult(client.environmentId, {
          ok: false,
          status: "failed",
          reportId,
          error: err instanceof Error ? err.message : "Не удалось отклонить отчёт.",
          errorCode: "network_error",
        });
      } finally {
        setBusyBugReportId((current) => (current === reportId ? null : current));
      }
    },
    [client, nav],
  );

  const pendingPrs = usePendingSapPrs({
    client,
    workspaceId,
    profileId: workspace.profile.id,
    filter,
    refreshNonce,
  });

  const hasOperations =
    visible.length > 0 ||
    Boolean(transportProposal) ||
    Boolean(reviewProposal) ||
    Boolean(attempt) ||
    actionableBugReports.length > 0;
  const hasOpenPrs = pendingPrs.visiblePrs.length > 0;
  const showSectionHeaders = hasOpenPrs && hasOperations;
  const operationsSectionCount =
    visible.length +
    (transportProposal ? 1 : 0) +
    (reviewProposal ? 1 : 0) +
    (attempt ? 1 : 0) +
    actionableBugReports.length;
  const hasPendingItems = hasOpenPrs || hasOperations;
  const hasCardOverlayBusy = Boolean(
    busyId &&
    ((transportProposal && busyId === transportProposal.id) ||
      (reviewProposal && busyId === reviewProposal.id) ||
      visible.some((plan) => plan.id === busyId)),
  );
  const busyHistoryDiffPlanId = busyId.startsWith("history-diff:")
    ? busyId.slice("history-diff:".length)
    : "";
  const busyObjectDiffKey = busyId.startsWith("object-diff:")
    ? busyId.slice("object-diff:".length)
    : "";
  const showPendingSearch = Boolean(
    onFilterChange &&
    ((plans?.length ?? 0) + pendingPrs.allOpenPrs.length >= 3 || filter.trim().length > 0),
  );

  if (activeView === "confirmed") {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both p-3">
        {notice ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={noticeBanner.seq}
            onDismiss={noticeBanner.clear}
            tone="success"
          >
            {notice}
          </SapAlert>
        ) : null}
        {busyId && !submittingId && !hasCardOverlayBusy ? (
          <SapSkeleton className="h-6" label="Выполняем действие SAP" />
        ) : null}
        {!historyLoaded ? (
          <SapSkeleton className="h-12" label="Загружаем публикации" />
        ) : (
          <PublicationsHistorySection
            busyDiffPlanId={busyHistoryDiffPlanId}
            client={client}
            error={historyError || undefined}
            filter={filter}
            history={history}
            nav={nav}
            onFilterChange={onFilterChange}
            onOpenDiff={(diffPlanId) => void openHistoryDiff(diffPlanId)}
            onResumed={handlePartialWriteResumed}
            onRetry={() => void load()}
            view="confirmed"
            workspace={workspace}
            workspaceId={workspaceId}
          />
        )}
      </div>
    );
  }

  if (activeView === "summary") {
    const hasLocalFallbackData =
      Object.keys(data.objectChanges).length > 0 || Boolean(data.localList);
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both p-3">
        {notice ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={noticeBanner.seq}
            onDismiss={noticeBanner.clear}
            tone="success"
          >
            {notice}
          </SapAlert>
        ) : null}
        {busyId && !submittingId && !hasCardOverlayBusy ? (
          <SapSkeleton className="h-6" label="Выполняем действие SAP" />
        ) : null}
        {!historyLoaded && !hasLocalFallbackData ? (
          <SapSkeleton className="h-12" label="Загружаем сводку" />
        ) : (
          <PublicationsHistorySection
            busyDiffPlanId={busyHistoryDiffPlanId}
            busyObjectDiffKey={busyObjectDiffKey}
            client={client}
            error={historyError || undefined}
            filter={filter}
            history={history}
            localList={data.localList}
            nav={nav}
            objectChanges={data.objectChanges}
            onFilterChange={onFilterChange}
            onOpenDiff={(diffPlanId) => void openHistoryDiff(diffPlanId)}
            onOpenObjectDiff={(request) => void openObjectStateDiff(request)}
            onOpenObjectSource={(obj) => void openSummaryObjectSource(obj)}
            onRetry={() => void load()}
            view="summary"
            workspace={workspace}
            workspaceId={workspaceId}
          />
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both p-3">
        {showPendingSearch && onFilterChange ? (
          <SapSearchInput
            aria-label="Фильтр ожидающих публикаций"
            className="h-7 rounded-md text-xs sm:h-7"
            onChange={(event) => onFilterChange(event.currentTarget.value)}
            placeholder="Фильтр по объекту или названию…"
            value={filter}
          />
        ) : null}
        {topActionError ? (
          <WorktreeActionErrorAlert
            actionDisabled={Boolean(busyId)}
            actionLabel={
              topActionReviewId
                ? topActionError.kind === "stale"
                  ? "Проверить снова"
                  : "Повторить проверку"
                : "Обновить"
            }
            kind={topActionError.kind}
            message={topActionError.message}
            onAction={() => {
              if (topActionReviewId) {
                void prepareAgentReview(topActionReviewId);
              } else {
                setActionError(null);
                void load();
              }
            }}
            onDismiss={() => setActionError(null)}
            size="default"
            title={topActionError.title}
          />
        ) : null}
        {error ? (
          <SapAlert
            action={
              <SapIconButton
                icon={RefreshCwIcon}
                label="Обновить публикации"
                onClick={() => void load()}
                size="icon-sm"
              />
            }
            onDismiss={errorBanner.clear}
            title="Публикация SAP"
            tone="danger"
          >
            {error}
          </SapAlert>
        ) : null}
        {reconcileBanner ? (
          <SapAlert
            action={
              <SapButton disabled={Boolean(busyId)} onClick={reconcileUncertain} size="xs">
                Сверить
              </SapButton>
            }
            title="Требуется сверка"
            tone="danger"
          >
            {reconcileBanner.message}
          </SapAlert>
        ) : null}
        {receipts.map((receipt) => {
          const sent = sentReceiptIds.has(receipt.id);
          const isRejected = receipt.status === "rejected";
          return (
            <div
              className={
                isRejected
                  ? "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-border/70 bg-muted/40 px-3 py-2 text-foreground text-xs"
                  : "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-success/32 bg-success/8 px-3 py-2 text-success-foreground text-xs dark:bg-success/16"
              }
              data-slot="sap-approval-receipt"
              key={`receipt:${receipt.id}`}
              role="status"
            >
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="min-w-0 truncate font-medium">
                  {`${isRejected ? "×" : "✓"} ${receipt.title} · ${receiptLabels[receipt.status]}`}
                </span>
                {receipt.detail ? (
                  <span className="shrink-0 font-mono text-2xs opacity-85">{receipt.detail}</span>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <SapButton onClick={() => notifyReceiptToChat(receipt)} size="xs" variant="outline">
                  {sent ? (
                    <>
                      <CheckIcon aria-hidden className="size-3" />
                      В чате
                    </>
                  ) : (
                    <>
                      <MessageSquareShareIcon aria-hidden className="size-3" />
                      Сообщить агенту →
                    </>
                  )}
                </SapButton>
                <SapIconButton
                  icon={XIcon}
                  label="Скрыть уведомление"
                  onClick={() => dismissReceipt(receipt.id)}
                  size="icon-sm"
                />
              </div>
            </div>
          );
        })}
        {notice ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={noticeBanner.seq}
            onDismiss={noticeBanner.clear}
            tone="success"
          >
            {notice}
          </SapAlert>
        ) : null}
        {busyId && !submittingId && !hasCardOverlayBusy ? (
          <SapSkeleton className="h-6" label="Выполняем действие SAP" />
        ) : null}

        {pendingPrs.error ? (
          <SapAlert
            action={
              <SapButton
                onClick={() => void pendingPrs.retry()}
                pending={pendingPrs.loading}
                pendingLabel="Обновляем…"
                size="xs"
                variant="outline"
              >
                Обновить
              </SapButton>
            }
            size="compact"
            title="Не удалось загрузить запросы на публикацию"
            tone="danger"
          >
            {pendingPrs.error}
          </SapAlert>
        ) : null}

        {hasOpenPrs ? (
          <div className="flex flex-col gap-2.5" data-slot="sap-pending-prs-section">
            {showSectionHeaders ? (
              <PendingSectionHeading
                count={pendingPrs.visiblePrs.length}
                title="Запросы на публикацию"
              />
            ) : null}
            {pendingPrs.visiblePrs.map((pr) => (
              <PrPendingCard
                key={pr.id || `pr-${pr.profileId}-${pr.number}`}
                onOpenDiff={(selectedPr) => nav.openSapPr?.(selectedPr, { tab: "code" })}
                onOpenPr={(selectedPr) => nav.openSapPr?.(selectedPr)}
                onOpenTransport={(trkorr) =>
                  nav.openTransport
                    ? nav.openTransport({ trkorr })
                    : nav.openWorktreeTab("transports", trkorr)
                }
                pr={pr}
              />
            ))}
          </div>
        ) : null}

        {showSectionHeaders ? (
          <PendingSectionHeading count={operationsSectionCount} title="Операции публикации" />
        ) : null}

        {attempt ? (
          <SapAlert title="Создание приостановлено до проверки SAP" tone="warning">
            <div className="flex flex-col gap-1.5">
              <span>
                {attempt.number
                  ? `Проверьте запрос ${attempt.number} в SAP.`
                  : `Найдите в SAP запрос с описанием «${attempt.text}». Если он появился, привяжите его по номеру.`}
              </span>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <SapButton
                  className="mr-auto"
                  disabled={Boolean(busyId)}
                  onClick={() =>
                    setConfirmTarget({ id: "transport-creation", kind: "transport-creation" })
                  }
                  size="xs"
                  variant="ghost"
                >
                  Запрос не найден…
                </SapButton>
                {attempt.number ? (
                  <SapButton
                    disabled={Boolean(busyId)}
                    onClick={() => void bindTransportCreation()}
                    size="xs"
                  >
                    Сверить с SAP и CTS
                  </SapButton>
                ) : null}
              </div>
            </div>
          </SapAlert>
        ) : null}

        {transportProposal ? (
          <MrApprovalCard
            actions={
              <>
                <SapButton
                  className="mr-auto"
                  disabled={Boolean(busyId)}
                  onClick={() => void dismissAgent("transport", transportProposal.id)}
                  size="sm"
                  variant="ghost"
                >
                  Отклонить
                </SapButton>
                <SapButton
                  disabled={Boolean(busyId)}
                  onClick={() =>
                    void createAgentTransport(
                      transportProposal.id,
                      transportProposal.text,
                      transportProposal.packageName,
                    )
                  }
                  size="sm"
                  variant={prd ? "destructive" : "default"}
                >
                  Создать и привязать
                </SapButton>
              </>
            }
            danger={prd}
            description={
              transportProposal.packageName
                ? `${transportProposal.text} · Пакет ${transportProposal.packageName}`
                : transportProposal.text
            }
            profile={profile}
            progressOverlay={
              submittingId === transportProposal.id || busyId === transportProposal.id
                ? {
                    title: "Создаём запрос Workbench в SAP…",
                    subtitle: transportProposal.packageName
                      ? `Пакет ${transportProposal.packageName} · ${transportProposal.text}`
                      : transportProposal.text,
                    status: "Выполняем действие в SAP...",
                  }
                : undefined
            }
            showTarget={prd}
            title="Создать запрос Workbench"
          />
        ) : null}

        {reviewProposal ? (
          <AgentReviewCard
            canSubmit={reviewGate.canSubmit}
            checking={busyId === reviewProposal.id && submittingId !== reviewProposal.id}
            chosenTransport={
              agentTransport[reviewProposal.id] ?? defaultAgentTransport(reviewProposal.transport)
            }
            onCancelReject={() => setConfirmTarget(null)}
            onChooseTransport={(number) =>
              setAgentTransport((current) => ({ ...current, [reviewProposal.id]: number }))
            }
            onDismiss={() => void dismissAgent("review", reviewProposal.id)}
            onOpenDiff={() => void openAgentDiff(reviewProposal.id)}
            onOpenTransport={(trkorr) =>
              nav.openTransport
                ? nav.openTransport({ trkorr })
                : nav.openWorktreeTab("transports", trkorr)
            }
            onPrepare={() => void prepareAgentReview(reviewProposal.id)}
            onReconcile={() => void reconcileAgentReview(reviewProposal.id)}
            onSubmit={() => void submitAgentReview(reviewProposal.id)}
            pending={Boolean(busyId)}
            prepared={Boolean(prepared)}
            prepareError={
              reviewCardError
                ? {
                    kind: reviewCardError.kind,
                    message: reviewCardError.message,
                    onRetry: () => void prepareAgentReview(reviewProposal.id),
                    onDismiss: () => setActionError(null),
                  }
                : undefined
            }
            profile={profile}
            progress={progressById[reviewProposal.id]}
            reason={reviewGate.reason}
            rejecting={false}
            review={reviewProposal}
            submitting={submittingId === reviewProposal.id}
            transports={transports.filter((transport) => transport.status === "D")}
          />
        ) : null}

        {actionableBugReports.length > 0 ? (
          <div className="flex flex-col gap-2" data-slot="sap-approvals-bug-reports">
            {actionableBugReports.map((record) => (
              <BugReportCard
                busy={busyBugReportId === record.reportId}
                gitlabHost={bugReportSlice?.config.gitlabHost}
                gitlabProject={bugReportSlice?.config.gitlabProject}
                key={record.reportId}
                onConfirm={(id) => void confirmBugReport(id)}
                onReject={(id) => void rejectBugReport(id)}
                record={record}
              />
            ))}
          </div>
        ) : null}

        {plans === null && !hasPendingItems && !pendingPrs.error ? (
          <SapSkeleton className="h-12" label="Загружаем публикации" />
        ) : plans !== null &&
          pendingPrs.loaded &&
          !hasPendingItems &&
          receipts.length === 0 &&
          !error &&
          !topActionError &&
          !pendingPrs.error ? (
          <SapEmptyState compact title="Нет ожидающих публикаций" />
        ) : (
          visible.map((plan) => {
            const orphaned = orphans.has(plan.id);
            const proven = orphaned ? routeProven[plan.id] === true : true;
            if (plan.kind === "batch") {
              const directReject =
                !orphaned &&
                plan.state === "pending" &&
                !uncertainPlans.has(plan.id) &&
                !plan.destructiveWarning;
              return (
                <BatchApprovalCard
                  argsFile={argsFiles[plan.id] ?? ""}
                  busy={busyId === plan.id}
                  checked={checkedId === plan.id}
                  checking={busyId === plan.id && submittingId !== plan.id}
                  inspection={inspections[plan.id] ?? null}
                  key={plan.id}
                  onArgsFileChange={(value) =>
                    setArgsFiles((current) => ({ ...current, [plan.id]: value }))
                  }
                  onCheckedChange={(checked) => setCheckedId(checked ? plan.id : "")}
                  onCloseBatch={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
                  onConfirm={() => void confirmPlan(plan)}
                  onDiff={() => void openPlanDiff(plan)}
                  onInspect={() => void inspectPlan(plan)}
                  onOpenReconciliation={() => setReconciliationPlanId(plan.id)}
                  onOpenTransport={(trkorr) =>
                    nav.openTransport
                      ? nav.openTransport({ trkorr })
                      : nav.openWorktreeTab("transports", trkorr)
                  }
                  onPrepareRemaining={() => void prepareRemaining(plan)}
                  onResolve={() => void resolvePlan(plan)}
                  onStartReject={() => {
                    if (directReject) void dismissPlan(plan);
                    else setConfirmTarget({ id: plan.id, kind: "plan" });
                  }}
                  orphaned={orphaned}
                  plan={plan}
                  profile={profile}
                  progress={progressById[plan.id]}
                  proof={proofs[plan.id] ?? null}
                  routeProven={proven}
                  submitting={submittingId === plan.id}
                  uncertain={uncertainPlans.has(plan.id)}
                />
              );
            }
            const proof = proofs[plan.id] ?? null;
            const gate = operationConfirmGate(plan, proof);
            const removed = splitOperationPayload(plan.preview).removedColumns;
            const impact = destructiveImpact(plan);
            const transportDescChange = extractTransportDescriptionChange(plan);
            const target = operationTarget(plan);
            const summary = proposalSummary(plan);
            const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
            const age = Number.isFinite(createdAt) ? relativeTimeRu(createdAt) : undefined;
            const mismatched = mismatchedTarget(plan, profile);
            const isDestructive = impact.destructive || removed.length > 0;
            const isDangerPrimary = isDestructive || prd;
            const directReject =
              !orphaned &&
              plan.state === "pending" &&
              !uncertainPlans.has(plan.id) &&
              !isDestructive;
            const inspection = inspections[plan.id];
            const argsFile = argsFiles[plan.id] ?? "";
            const argsMissing = argsFileMissing(plan, argsFile);
            const subtitle =
              summary.description ||
              [target.type, target.name].filter(Boolean).join(" ") ||
              undefined;
            const planProgress = progressById[plan.id];
            const isPlanSubmitting =
              submittingId === plan.id || planProgress?.state === "submitting";
            const isPlanChecking = busyId === plan.id && !isPlanSubmitting;
            const planProgressObject = [planProgress?.objectType, planProgress?.objectName]
              .filter(Boolean)
              .join(" ");
            const planTargetLabel = [target.type, target.name].filter(Boolean).join(" ");
            const planOverlay = isPlanSubmitting
              ? {
                  title: "Выполняется загрузка в SAP…",
                  subtitle: planProgressObject || planTargetLabel || subtitle,
                  monoSubtitle: Boolean(planProgressObject || planTargetLabel),
                  status: "Активация и запись в SAP…",
                  percent: planProgress?.pct,
                }
              : isPlanChecking
                ? {
                    title: "Проверка объекта в SAP...",
                    subtitle: planTargetLabel || subtitle,
                    monoSubtitle: Boolean(planTargetLabel),
                    status: "Подготовка diff и проверка синтаксиса...",
                    percent: planProgress?.pct,
                  }
                : undefined;
            return (
              <MrApprovalCard
                key={plan.id}
                actions={
                  orphaned ? (
                    proven ? (
                      <SapButton
                        disabled={busyId === plan.id}
                        onClick={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
                        size="sm"
                        variant="destructive-outline"
                      >
                        Отклонить план
                      </SapButton>
                    ) : null
                  ) : plan.state === "pending" && !uncertainPlans.has(plan.id) ? (
                    <>
                      <SapButton
                        className="mr-auto"
                        disabled={busyId === plan.id}
                        onClick={() => {
                          if (directReject) void dismissPlan(plan);
                          else setConfirmTarget({ id: plan.id, kind: "plan" });
                        }}
                        size="sm"
                        variant="ghost"
                      >
                        Отклонить
                      </SapButton>
                      {gate.canConfirm ? (
                        <div className="flex items-center gap-2">
                          <SapButton
                            disabled={busyId === plan.id}
                            onClick={() => void openPlanDiff(plan)}
                            size="sm"
                            variant="outline"
                          >
                            Diff
                          </SapButton>
                          <SapButton
                            disabled={busyId === plan.id}
                            onClick={() => void confirmPlan(plan)}
                            size="sm"
                            variant={isDangerPrimary ? "destructive" : "default"}
                          >
                            Подтвердить
                          </SapButton>
                        </div>
                      ) : (
                        <SapButton
                          disabled={busyId === plan.id}
                          loading={isPlanChecking}
                          onClick={() => void openPlanDiff(plan)}
                          size="sm"
                          variant={isDangerPrimary ? "destructive" : "default"}
                        >
                          Проверить
                        </SapButton>
                      )}
                    </>
                  ) : plan.state === "unknown" || uncertainPlans.has(plan.id) ? null : (
                    <SapBadgeState label={getPlanOutcome(plan.state).label} />
                  )
                }
                age={age}
                danger={plan.state === "pending" && !orphaned && isDangerPrimary}
                description={subtitle}
                orphaned={orphaned}
                orphanedWorkspaceId={plan.scope?.workspaceId}
                planName={plan.name}
                profile={mismatched ?? profile}
                progressOverlay={planOverlay}
                routeProven={proven}
                showTarget={prd || Boolean(mismatched)}
                state={plan.state}
                stats={plan.diffStats}
                title={summary.title ?? plan.name}
              >
                {transportDescChange ? (
                  <TransportDescriptionPreviewBlock
                    change={transportDescChange}
                    onOpenTransport={(trkorr) =>
                      nav.openTransport
                        ? nav.openTransport({ trkorr })
                        : nav.openWorktreeTab("transports", trkorr)
                    }
                  />
                ) : null}
                {removed.length ? (
                  <SapAlert title="Удаление столбцов может привести к потере данных" tone="danger">
                    {removed.join(", ")}
                  </SapAlert>
                ) : null}
                {impact.destructive ? (
                  <SapAlert title="Удаление объекта SAP" tone="danger">
                    <div className="flex flex-col gap-0.5">
                      {impact.whereUsed ? (
                        <span>Использование в SAP: {impact.whereUsed}</span>
                      ) : null}
                      {impact.tableHasRows ? <span>В таблице есть данные.</span> : null}
                      {impact.tableUnverified ? (
                        <span>Данные таблицы не удалось проверить.</span>
                      ) : null}
                    </div>
                  </SapAlert>
                ) : null}
                {(plan.state === "unknown" || uncertainPlans.has(plan.id)) &&
                (!orphaned || proven) ? (
                  <>
                    {plan.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Путь к копии аргументов JSON"
                        className="h-7 rounded-md font-mono text-xs sm:h-7"
                        disabled={busyId === plan.id}
                        onChange={(event) =>
                          setArgsFiles((current) => ({
                            ...current,
                            [plan.id]: event.currentTarget.value,
                          }))
                        }
                        placeholder="Путь к JSON внутри worktree"
                        value={argsFile}
                      />
                    ) : null}
                    {inspection ? (
                      <ReconciliationCardSummary
                        busy={busyId === plan.id || argsMissing}
                        inspection={inspection}
                        onOpenModal={() => setReconciliationPlanId(plan.id)}
                        onRetry={() => void inspectPlan(plan)}
                        plan={plan}
                      />
                    ) : (
                      <SapButton
                        disabled={busyId === plan.id || argsMissing}
                        onClick={() => void inspectPlan(plan)}
                        size="sm"
                        variant="outline"
                      >
                        Сверить с SAP и CTS
                      </SapButton>
                    )}
                  </>
                ) : null}
              </MrApprovalCard>
            );
          })
        )}

        <ReconciliationModal
          busy={Boolean(reconciliationPlan && busyId === reconciliationPlan.id)}
          checked={Boolean(reconciliationPlan && checkedId === reconciliationPlan.id)}
          inspection={reconciliationInspection}
          onCheckedChange={(checked) =>
            setCheckedId(checked && reconciliationPlan ? reconciliationPlan.id : "")
          }
          onOpenChange={(next) => {
            if (!next) setReconciliationPlanId(null);
          }}
          onResolve={() => {
            if (reconciliationPlan) void resolvePlan(reconciliationPlan);
          }}
          onResumeBatch={() => {
            if (reconciliationPlan) void resumePlanFromReconciliation(reconciliationPlan);
          }}
          onRetry={() => {
            if (reconciliationPlan) void inspectPlan(reconciliationPlan);
          }}
          onSendToChat={(text) => {
            void dispatchSapAgentActionViaNav(
              nav,
              {
                kind: "reconcile_report",
                planId: reconciliationPlan?.id,
                markdown: text,
                explicit: true,
              },
              useSapStore.getState().agentDeliveryMode,
            );
          }}
          open={Boolean(reconciliationPlan && reconciliationInspection)}
          plan={reconciliationPlan}
          profile={
            (reconciliationPlan ? mismatchedTarget(reconciliationPlan, profile) : null) ?? profile
          }
        />

        <SapConfirmDialog
          busy={Boolean(busyId)}
          confirmLabel={
            confirmTarget?.id === "transport-creation" ? "Подтвердить отсутствие" : "Отклонить"
          }
          description={
            confirmTarget?.id === "transport-creation"
              ? "Незавершённое создание запроса будет сброшено. Убедитесь, что запрос отсутствует в SAP."
              : confirmTarget?.kind === "agent"
                ? "Предложение агента будет снято из inbox. Изменения в SAP не отправляются."
                : "План будет отклонён без изменений в SAP."
          }
          onConfirm={() => {
            if (!confirmTarget) return;
            if (confirmTarget.kind === "transport-creation") {
              void resetTransportCreation();
              return;
            }
            if (confirmTarget.kind === "agent") {
              void dismissAgent(confirmTarget.agentKind, confirmTarget.id);
              return;
            }
            const plan = confirmPlanTarget;
            if (plan) void dismissPlan(plan);
          }}
          onOpenChange={(next) => {
            if (!next) setConfirmTarget(null);
          }}
          open={confirmTarget !== null}
          title="Отклонить без изменений?"
          tone="danger"
        />
      </div>
    </div>
  );
}

function SapBadgeState({ label }: { label: string }) {
  return <span className="text-2xs text-muted-foreground">{label}</span>;
}

function PendingSectionHeading({
  title,
  count,
}: {
  readonly title: string;
  readonly count: number;
}) {
  return (
    <div
      className="flex items-center justify-between gap-2 border-border/50 border-b pb-1 pt-0.5"
      data-slot="sap-pending-section-heading"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 className="truncate font-semibold text-foreground text-xs">{title}</h3>
      </div>
      <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
        {count}
      </span>
    </div>
  );
}
