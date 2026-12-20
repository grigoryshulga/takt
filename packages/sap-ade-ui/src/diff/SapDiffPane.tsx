// oxlint-disable effecttsgo/global-date, effecttsgo/global-random -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import { ArrowLeftIcon, Code2Icon, HistoryIcon, LockIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import type { ApprovalChatStatus } from "../core/chatBridge";
import type { SapDiffPaneProps, SapLaneNavigation } from "../core/laneContracts";
import {
  dispatchSapAgentActionViaNav,
  normalizeSapLandscapeEnv,
  type SapAgentActionEvent,
  type SapLandscapeEnv,
} from "../core/sapAgentBridge";
import {
  batchStepAfter,
  formatEnvLabel,
  formatSapLandscapeError,
  isAgentTerminalProposal,
  isFatalPreMutationCode,
  normalizeDiffEnvironmentTone,
  normalizeInspectorDocument,
  normalizeUnitObjectType,
  objectTypeCode,
  type BatchStep,
  type DiffApproval,
  type DiffFileEntry,
  type DiffSnapshotPayload,
  type Plan,
  type RecoveryReview,
  type SapEnvironment,
  type TargetProfile,
} from "../core/models";
import { loadDiffSnapshotPayload } from "../core/sapApiClient";
import type { SapOperationProgressEvent } from "../core/sapRpcTypes";
import { selectWorkspaceSlice, type WorkspaceSapSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { useLandscapeEnvironments } from "../core/ui/SapEnvSwitcher";
import { SapDiffSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { downloadTextFile } from "../core/ui/fileActions";
import { ReconciliationModal } from "../worktree/ReconciliationModal";
import { formatResumeBatchStatus } from "../worktree/reconciliationModel";
import { isUnitObject } from "../worktree/worktreeHelpers";
import {
  CrossEnvCompareButton,
  CrossEnvDiffModal,
  isCrossEnvComparableObjectType,
} from "./CrossEnvDiffPane";
import { SapDiffApprovalBar } from "./SapDiffApprovalBar";
import {
  defaultNotSubmittedReconcileMessage,
  isPendingReconcileResult,
} from "../worktree/worktreeHelpers";
import { SapDiffBodySection } from "./SapDiffBodySection";
import { SapDiffCodeView } from "./SapDiffCodeView";
import { SapDiffFileSidebar } from "./SapDiffFileSidebar";
import { SapDiffToolbar, type SapDiffCompareBase } from "./SapDiffToolbar";
import {
  formatSapDiffCommentsMarkdown,
  type SapDiffCommentAnchor,
  type SapDiffCommentDraft,
} from "./diffComments";
import { buildDiffHunkTargets, collectDiffSearchMatches } from "./diffNavigation";
import {
  canSubmitDiffComments,
  extractSapErrorCode,
  formatTerminalDiffBanner,
  isApprovalMissingFromServer,
  missingApprovalDiffMessage,
  parseDiffPayload,
  resolveTerminalDiffBatchState,
  shouldAutoCloseDiffAfterDecision,
  unresolvedOperationIds,
  useDiffProvenance,
  type ParsedDiffPayload,
} from "./useDiffProvenance";

function openSapPullRequests(nav: SapLaneNavigation): void {
  if (nav.openPullRequests) {
    nav.openPullRequests();
    return;
  }
  nav.openWorktreeTab("objects");
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

const narrowQuery = "(max-width: 700px)";

function subscribeNarrow(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const media = window.matchMedia(narrowQuery);
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function getNarrowSnapshot(): boolean {
  return typeof window !== "undefined" && window.matchMedia(narrowQuery).matches;
}

function fileMatchesQuery(entry: DiffFileEntry, query: string): boolean {
  if (!query) return true;
  const term = query.toLocaleLowerCase();
  return [entry.path, entry.block, entry.object?.name, entry.object?.type, entry.after]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .some((value) => value.toLocaleLowerCase().includes(term));
}

function fallbackProfileFromLabel(label: string | undefined): TargetProfile {
  const raw = (label ?? "").trim();
  const slash = raw.indexOf("/");
  if (slash > 0) {
    return {
      system: raw.slice(0, slash).trim() || "SAP",
      client: raw.slice(slash + 1).trim() || "000",
      label: raw,
    };
  }
  return { system: raw || "SAP", client: "000", label: raw || "SAP" };
}

function fallbackPlanForDiff(
  parsed: ParsedDiffPayload,
  errorCode: string | null,
  message: string,
): Plan {
  const approval = parsed.approval;
  return {
    id: approval?.id ?? "diff-plan",
    name: "sap_write_source",
    state: "unknown",
    preview: {
      ...(parsed.document.target ? { target: parsed.document.target } : {}),
      ...(approval?.transport ? { transport: approval.transport } : {}),
    },
    summary: {
      ...(parsed.document.title ? { title: parsed.document.title } : {}),
      ...(parsed.document.target ? { target: parsed.document.target } : {}),
      ...(approval?.transport ? { transport: approval.transport } : {}),
    },
    ...(errorCode || message
      ? {
          error: {
            ...(errorCode ? { code: errorCode } : {}),
            ...(message ? { message } : {}),
          },
        }
      : {}),
  };
}

export function applyMethodReconcileResult(
  result: {
    readonly state: string;
    readonly notSubmitted?: boolean | undefined;
    readonly canPrepare?: boolean | undefined;
    readonly diagnostic?: string | null | undefined;
  },
  provenance: {
    readonly errorCode: string | null;
    readonly markReconciled: (message?: string | undefined) => void;
    readonly clearUncertain: (message?: string | undefined) => void;
    readonly recordReconcileDiagnostic: (message: string, code?: string | null | undefined) => void;
  },
): void {
  if (result.state === "confirmed") {
    provenance.markReconciled(result.diagnostic ?? "Результат подтверждён в SAP и CTS.");
    return;
  }
  if (isPendingReconcileResult(result)) {
    provenance.clearUncertain(result.diagnostic?.trim() || defaultNotSubmittedReconcileMessage);
    return;
  }
  const code = extractSapErrorCode(undefined, result.diagnostic ?? undefined);
  provenance.recordReconcileDiagnostic(
    result.diagnostic ?? "Состояние в SAP ещё не подтверждено.",
    code ?? provenance.errorCode,
  );
}

export function buildDiffDecisionActionEvent(input: {
  readonly status: ApprovalChatStatus;
  readonly approval: DiffApproval | null | undefined;
  readonly title: string;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly environment: SapLandscapeEnv | undefined;
  readonly fallbackDisplayRef?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly displayRef?: string | undefined;
  readonly explicit?: boolean | undefined;
  readonly detail?: string | undefined;
  readonly attachedComments?: readonly SapDiffCommentDraft[] | undefined;
  readonly syntaxErrors?: readonly string[] | undefined;
  readonly activationErrors?: readonly string[] | undefined;
}): SapAgentActionEvent {
  const { approval, status, title, target, environment } = input;
  const diffKind =
    approval?.kind === "operation"
      ? "operation"
      : approval?.kind === "method"
        ? "review"
        : approval?.kind === "source"
          ? "publish"
          : undefined;
  const displayRef = input.displayRef?.trim() || input.fallbackDisplayRef?.trim() || undefined;
  const transport = input.transport?.trim() || approval?.transport;
  if (status === "rejected") {
    return {
      kind: "batch_rejected",
      proposalId: approval?.id,
      ...(displayRef ? { displayRef } : {}),
      title,
      target,
      transport,
      diffKind,
      ...(input.detail ? { reason: input.detail } : {}),
      ...(input.attachedComments?.length ? { comments: input.attachedComments } : {}),
      environment,
      ...(input.explicit ? { explicit: true } : {}),
    };
  }
  return {
    kind: "batch_confirmed",
    state:
      status === "partial_stopped"
        ? "partial_stopped"
        : status === "failed_preflight"
          ? "failed_preflight"
          : "confirmed",
    proposalId: approval?.id,
    ...(displayRef ? { displayRef } : {}),
    title,
    target,
    transport,
    ...(input.createdTransport?.trim() ? { createdTransport: input.createdTransport.trim() } : {}),
    diffKind,
    ...(input.detail ? { detail: input.detail } : {}),
    ...(input.syntaxErrors?.length ? { syntaxErrors: input.syntaxErrors } : {}),
    ...(input.activationErrors?.length ? { activationErrors: input.activationErrors } : {}),
    environment,
    ...(input.explicit ? { explicit: true } : {}),
  };
}

function formatDecisionErrorDetail(
  errorCode: string | undefined,
  message: string | undefined,
  nextAction: string | undefined,
): string | undefined {
  const code = errorCode?.trim().toUpperCase() || "";
  const baseMessage = message?.trim() || "";
  const trimmedNextAction = nextAction?.trim() || "";
  const withNext =
    trimmedNextAction && !baseMessage.toLowerCase().includes(trimmedNextAction.toLowerCase())
      ? [baseMessage, trimmedNextAction].filter(Boolean).join(" ")
      : baseMessage;
  if (code && withNext) {
    return withNext.includes(`[${code}]`) ? withNext : `[${code}] ${withNext}`;
  }
  if (code) return `[${code}]`;
  return withNext || undefined;
}

export function buildDiffDecisionErrorActionEvent(input: {
  readonly approval: DiffApproval | null | undefined;
  readonly title: string;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly environment: SapLandscapeEnv | undefined;
  readonly fallbackDisplayRef?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly message: string;
  readonly nextAction?: string | undefined;
}): SapAgentActionEvent {
  const detailLine =
    formatDecisionErrorDetail(input.errorCode, input.message, input.nextAction) ?? input.message;
  if (isFatalPreMutationCode(input.errorCode)) {
    return buildDiffDecisionActionEvent({
      status: "failed_preflight",
      approval: input.approval,
      title: input.title,
      target: input.target,
      environment: input.environment,
      fallbackDisplayRef: input.fallbackDisplayRef,
      detail: detailLine,
    });
  }
  const isSyntax = input.errorCode?.includes("SYNTAX") || /синтаксис|syntax/i.test(input.message);
  return buildDiffDecisionActionEvent({
    status: "partial_stopped",
    approval: input.approval,
    title: input.title,
    target: input.target,
    environment: input.environment,
    fallbackDisplayRef: input.fallbackDisplayRef,
    ...(isSyntax ? { syntaxErrors: [detailLine] } : { activationErrors: [detailLine] }),
  });
}

export function buildDiffDecisionOutcomeChatEvent(input: {
  readonly action: "approve" | "reject";
  readonly state: string;
  readonly outcomeMessage: string;
  readonly errorCode?: string | undefined;
  readonly nextAction?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly displayRef?: string | undefined;
  readonly attachedComments?: readonly SapDiffCommentDraft[] | undefined;
  readonly approval: DiffApproval | null | undefined;
  readonly title: string;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly environment: SapLandscapeEnv | undefined;
  readonly fallbackDisplayRef?: string | undefined;
}): SapAgentActionEvent {
  const chatStatus: ApprovalChatStatus =
    input.state === "failed_preflight"
      ? "failed_preflight"
      : input.state === "partial_stopped"
        ? "partial_stopped"
        : input.action === "reject" || input.state === "dismissed" || input.state === "rejected"
          ? "rejected"
          : "confirmed";
  const detail =
    chatStatus === "failed_preflight"
      ? formatDecisionErrorDetail(input.errorCode, input.outcomeMessage, input.nextAction)
      : chatStatus === "partial_stopped"
        ? input.outcomeMessage
        : undefined;
  return buildDiffDecisionActionEvent({
    status: chatStatus,
    approval: input.approval,
    title: input.title,
    target: input.target,
    environment: input.environment,
    fallbackDisplayRef: input.fallbackDisplayRef,
    detail,
    attachedComments: input.attachedComments,
    createdTransport: input.createdTransport,
    transport: input.transport,
    displayRef: input.displayRef,
  });
}

export type DiffPlanStoreStatus =
  | { readonly kind: "active" }
  | { readonly kind: "agent_terminal"; readonly plan: Plan }
  | { readonly kind: "settled" }
  | { readonly kind: "unknown" };

/**
 * Resolves the status of an open operation Diff directly from `useSapStore` so
 * `sap.operations.changed` / `sap.status.changed` bursts do not trigger redundant
 * `sap.operations.list` RPCs.
 */
export function resolveDiffPlanStoreStatus(
  slice:
    | Pick<
        WorkspaceSapSlice,
        "unresolvedPlans" | "orphanedRecoveryPlans" | "terminalPlansById" | "settledApprovalStates"
      >
    | null
    | undefined,
  operationApprovalId: string | undefined,
): DiffPlanStoreStatus {
  if (!operationApprovalId || !slice) return { kind: "unknown" };
  if (
    slice.unresolvedPlans.some((plan) => plan.id === operationApprovalId) ||
    slice.orphanedRecoveryPlans.some((plan) => plan.id === operationApprovalId)
  ) {
    return { kind: "active" };
  }
  const terminalPlan = slice.terminalPlansById[operationApprovalId];
  if (terminalPlan && isAgentTerminalProposal(terminalPlan)) {
    return { kind: "agent_terminal", plan: terminalPlan };
  }
  if (slice.settledApprovalStates[operationApprovalId] || terminalPlan) {
    return { kind: "settled" };
  }
  return { kind: "unknown" };
}

export function SapDiffPane(props: SapDiffPaneProps) {
  const parsedState = useMemo(() => {
    if (!props.payload) return null;
    try {
      return { parsed: parseDiffPayload(props.payload), error: "" };
    } catch (error) {
      return {
        parsed: null,
        error:
          error instanceof Error && error.message
            ? error.message
            : "Не удалось прочитать снимок сравнения.",
      };
    }
  }, [props.payload]);

  const effectiveBack =
    props.nav.canNavigateBack && props.nav.navigateHistoryBack
      ? props.nav.navigateHistoryBack
      : props.onBack;
  const effectiveBackLabel =
    props.nav.canNavigateBack && props.nav.backHistoryLabel
      ? props.nav.backHistoryLabel
      : props.backLabel;

  if (!props.payload) {
    const fallback = props.fallback;
    const fallbackTarget = fallback?.target;
    const openFallbackSource = async () => {
      if (!fallbackTarget) {
        props.nav.openRepository();
        return;
      }
      const object = { type: objectTypeCode(fallbackTarget.type), name: fallbackTarget.name };
      try {
        const local = await props.client.request(
          "sap.openLocal",
          { workspaceId: props.workspaceId, object },
          { caller: { surface: "panel", contributionId: "sap", workspaceId: props.workspaceId } },
        );
        if (local?.path) {
          props.nav.openLocalFile(local.path);
          return;
        }
      } catch {
        // Fall back to read-only repository source snapshot.
      }
      try {
        const remote = await props.client.request(
          "sap.repository.openSource",
          { workspaceId: props.workspaceId, object },
          {
            caller: {
              surface: "panel",
              contributionId: "repository",
              workspaceId: props.workspaceId,
            },
          },
        );
        if (remote?.path) {
          props.nav.openLocalFile(remote.path);
          return;
        }
      } catch {
        props.nav.openRepository(fallbackTarget.name);
      }
    };

    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background" hidden={!props.visible}>
        {effectiveBack ? (
          <div className={SAP_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
            <SapButton onClick={effectiveBack} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span>{effectiveBackLabel ?? "Назад"}</span>
            </SapButton>
          </div>
        ) : null}
        {fallback ? (
          <div className="flex flex-col gap-3 p-3.5" data-slot="sap-diff-fallback">
            <SapAlert size="compact" title="Снимок сравнения устарел или недоступен" tone="warning">
              {fallback.message}
            </SapAlert>
            <div className="flex flex-wrap items-center gap-2">
              <SapButton onClick={() => void openFallbackSource()} size="xs" variant="outline">
                <Code2Icon aria-hidden className="size-3.5" />
                Открыть исходник
              </SapButton>
              {fallbackTarget ? (
                <SapButton
                  onClick={() =>
                    props.nav.openHistory({
                      type: objectTypeCode(fallbackTarget.type),
                      name: fallbackTarget.name,
                    })
                  }
                  size="xs"
                  variant="outline"
                >
                  <HistoryIcon aria-hidden className="size-3.5" />
                  История версий
                </SapButton>
              ) : null}
              <SapButton onClick={() => openSapPullRequests(props.nav)} size="xs" variant="ghost">
                Публикация
              </SapButton>
            </div>
          </div>
        ) : (
          <SapEmptyState compact title="Нет активного сравнения" />
        )}
      </div>
    );
  }

  if (!parsedState || parsedState.error || !parsedState.parsed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background" hidden={!props.visible}>
        {effectiveBack ? (
          <div className={SAP_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
            <SapButton onClick={effectiveBack} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span>{effectiveBackLabel ?? "Назад"}</span>
            </SapButton>
          </div>
        ) : null}
        <div className="p-2.5">
          <SapAlert size="compact" title="Снимок сравнения недоступен" tone="danger">
            {parsedState?.error ?? "Не удалось прочитать снимок сравнения."}
          </SapAlert>
        </div>
      </div>
    );
  }

  const identity = parsedState.parsed.identity;
  const key =
    props.payload.contentDigest ??
    `${props.payload.viewId ?? "none"}:${identity?.token ?? "none"}:${identity?.reviewDigest ?? ""}:${props.payload.rawText}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" hidden={!props.visible}>
      <DiffWorkspace
        backLabel={props.backLabel}
        client={props.client}
        key={key}
        nav={props.nav}
        onBack={props.onBack}
        onDecisionSettled={props.onDecisionSettled}
        onOpenOperationDiff={props.onOpenOperationDiff}
        parsed={parsedState.parsed}
        workspaceId={props.workspaceId}
      />
    </div>
  );
}

interface DiffWorkspaceProps {
  readonly workspaceId: string;
  readonly client: SapDiffPaneProps["client"];
  readonly nav: SapDiffPaneProps["nav"];
  readonly parsed: ParsedDiffPayload;
  readonly onDecisionSettled?: (() => void | Promise<void>) | undefined;
  readonly onOpenOperationDiff?: ((planId: string) => void | Promise<void>) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
}

function DiffWorkspace({
  workspaceId,
  client,
  nav,
  parsed,
  onDecisionSettled,
  onOpenOperationDiff,
  onBack,
  backLabel,
}: DiffWorkspaceProps) {
  const defaultDiffLayout = useSapStore((state) => state.uiPreferences.diffLayout);
  const [layout, setLayout] = useState<"split" | "unified">(defaultDiffLayout);
  const [compareBase, setCompareBase] = useState<SapDiffCompareBase>("GIT");
  const [compareParsed, setCompareParsed] = useState<ParsedDiffPayload | null>(null);
  const [compareBusy, setCompareBusy] = useState(false);
  const showCompareSkeleton = useDelayedLoading(compareBusy);
  const [compareError, setCompareError] = useState("");
  const [crossEnvTarget, setCrossEnvTarget] = useState<SapEnvironment | null>(null);
  const [wrap, setWrap] = useState(false);
  const [lineNumbers, setLineNumbers] = useState(true);
  const [expandContext, setExpandContext] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeMatch, setActiveMatch] = useState(0);
  const [fileFilter, setFileFilter] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [activeHunk, setActiveHunk] = useState(0);
  const [hunkNavNonce, setHunkNavNonce] = useState(0);
  const [liveProgress, setLiveProgress] = useState<SapOperationProgressEvent | null>(null);
  const [livePlanOverride, setLivePlanOverride] = useState<Plan | null>(null);
  const [openingSupersededBusy, setOpeningSupersededBusy] = useState(false);
  const [agentNotified, setAgentNotified] = useState(false);
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [reconciliationModal, setReconciliationModal] = useState<{
    readonly plan: Plan;
    readonly inspection: RecoveryReview;
  } | null>(null);
  const [reconciliationChecked, setReconciliationChecked] = useState(false);
  const [postActionBusy, setPostActionBusy] = useState<"unit" | "source" | "next" | null>(null);
  const [comments, setComments] = useState<readonly SapDiffCommentDraft[]>([]);
  const [activeDraftAnchor, setActiveDraftAnchor] = useState<SapDiffCommentAnchor | null>(null);
  const [sendingComments, setSendingComments] = useState(false);
  const lastPendingApprovalsRef = useRef<number | null | undefined>(undefined);
  const wasKnownOnServerRef = useRef(false);
  const narrow = useSyncExternalStore(subscribeNarrow, getNarrowSnapshot, () => false);
  const effectiveLayout = narrow ? "unified" : layout;
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const landscapeEnvs = useLandscapeEnvironments(client, slice?.workspace?.profile ?? null);
  const approvalId = parsed.approval?.id;
  const activeParsed = compareBase !== "GIT" && compareParsed ? compareParsed : parsed;

  const title =
    parsed.document.title ||
    [parsed.document.target?.type, parsed.document.target?.name].filter(Boolean).join(" ") ||
    "Diff SAP";

  const primaryTarget = useMemo(() => {
    if (parsed.document.target?.type && parsed.document.target?.name) {
      return parsed.document.target;
    }
    return (
      parsed.files.find((file) => file.entry.object?.type && file.entry.object?.name)?.entry
        .object ?? null
    );
  }, [parsed.document.target, parsed.files]);

  const handleCompareBaseChange = useCallback(
    (nextBase: SapDiffCompareBase) => {
      setCompareBase(nextBase);
      setCompareError("");
      if (nextBase === "GIT") {
        setCompareParsed(null);
        setCompareBusy(false);
        return;
      }
      if (!primaryTarget?.type || !primaryTarget?.name) {
        setCompareParsed(null);
        setCompareError("Не удалось определить ABAP-объект для сравнения с контуром.");
        return;
      }
      setCompareBusy(true);
      void client
        .request(
          "sap.compare",
          {
            workspaceId,
            object: { type: objectTypeCode(primaryTarget.type), name: primaryTarget.name },
            targetEnv: nextBase,
          },
          {
            timeoutMs: 60_000,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        )
        .then((result) => {
          const payload: DiffSnapshotPayload = {
            version: 1,
            title,
            target: primaryTarget,
            files: result.files,
            warnings: result.warnings,
            rawText: result.patch,
          };
          setCompareParsed(parseDiffPayload(payload));
          setCompareBusy(false);
        })
        .catch((cause: unknown) => {
          setCompareParsed(null);
          setCompareBusy(false);
          setCompareError(
            formatSapLandscapeError(
              cause,
              nextBase,
              `Не удалось сравнить объект с контуром ${formatEnvLabel(nextBase)}.`,
            ),
          );
        });
    },
    [client, primaryTarget, title, workspaceId],
  );

  const unitTarget = useMemo(() => {
    if (primaryTarget && isUnitObject(primaryTarget.type)) return primaryTarget;
    const match = parsed.files.find(
      (file) => file.entry.object && isUnitObject(file.entry.object.type),
    );
    return match?.entry.object ?? null;
  }, [parsed.files, primaryTarget]);

  const diffEnvironment = useMemo(
    () => normalizeSapLandscapeEnv(parsed.approval?.environmentTone, slice?.workspace?.profile),
    [parsed.approval?.environmentTone, slice?.workspace?.profile],
  );

  const matchedBatchPlan = useMemo(() => {
    if (parsed.approval?.kind !== "operation" || !approvalId) return null;
    return (
      (slice?.unresolvedPlans ?? []).find((plan) => plan.id === approvalId) ??
      slice?.terminalPlansById[approvalId] ??
      null
    );
  }, [approvalId, parsed.approval?.kind, slice?.terminalPlansById, slice?.unresolvedPlans]);

  const effectiveLivePlan = livePlanOverride ?? matchedBatchPlan;
  const effectiveDisplayRef =
    effectiveLivePlan?.displayRef ?? parsed.approval?.displayRef ?? parsed.document.displayRef;

  const buildDecisionActionEvent = useCallback(
    (
      status: ApprovalChatStatus,
      opts?: {
        readonly explicit?: boolean | undefined;
        readonly detail?: string | undefined;
        readonly attachedComments?: readonly SapDiffCommentDraft[] | undefined;
        readonly createdTransport?: string | undefined;
        readonly transport?: string | undefined;
        readonly displayRef?: string | undefined;
        readonly syntaxErrors?: readonly string[] | undefined;
        readonly activationErrors?: readonly string[] | undefined;
      },
    ): SapAgentActionEvent =>
      buildDiffDecisionActionEvent({
        status,
        approval: parsed.approval,
        title,
        target: primaryTarget,
        environment: diffEnvironment,
        fallbackDisplayRef: effectiveDisplayRef,
        ...opts,
      }),
    [diffEnvironment, effectiveDisplayRef, parsed.approval, primaryTarget, title],
  );

  const handleDecisionSettled = useCallback(async () => {
    if (onDecisionSettled) {
      await Promise.resolve(onDecisionSettled());
      return;
    }
    await nav.refreshShellMetrics();
  }, [nav, onDecisionSettled]);

  const handleApprovalMissing = useCallback(
    (missingMessage: string) => {
      const id = parsed.approval?.id;
      if (id) useSapStore.getState().clearDiffApproval(workspaceId, id);
      nav.notify?.({ title: "Публикация SAP", body: missingMessage, tone: "info" });
      openSapPullRequests(nav);
      void handleDecisionSettled();
    },
    [handleDecisionSettled, nav, parsed.approval?.id, workspaceId],
  );

  const provenance = useDiffProvenance({
    client,
    nav,
    onApprovalMissing: handleApprovalMissing,
    onDecisionSettled: handleDecisionSettled,
    onDecisionError: ({ action, message: errorMessage, errorCode, nextAction }) => {
      if (action !== "approve") return;
      void dispatchSapAgentActionViaNav(
        nav,
        buildDiffDecisionErrorActionEvent({
          approval: parsed.approval,
          title,
          target: primaryTarget,
          environment: diffEnvironment,
          fallbackDisplayRef: effectiveDisplayRef,
          errorCode,
          message: errorMessage,
          nextAction,
        }),
        useSapStore.getState().agentDeliveryMode,
      );
    },
    onDecisionOutcome: ({
      action,
      state,
      message: outcomeMessage,
      errorCode,
      nextAction,
      createdTransport,
      transport,
      displayRef,
    }) => {
      const isRejected = action === "reject" || state === "dismissed" || state === "rejected";
      const attachedComments = isRejected && comments.length > 0 ? comments : undefined;
      const event = buildDiffDecisionOutcomeChatEvent({
        action,
        state,
        outcomeMessage,
        errorCode,
        nextAction,
        createdTransport,
        transport,
        displayRef,
        attachedComments,
        approval: parsed.approval,
        title,
        target: primaryTarget,
        environment: diffEnvironment,
        fallbackDisplayRef: effectiveDisplayRef,
      });
      if (attachedComments) {
        setComments([]);
        setActiveDraftAnchor(null);
      }
      void dispatchSapAgentActionViaNav(nav, event, useSapStore.getState().agentDeliveryMode).then(
        (outcome) => {
          if (
            outcome.status === "sent" ||
            outcome.status === "drafted" ||
            outcome.status === "fallback_draft"
          ) {
            setAgentNotified(true);
          }
        },
      );
      if (shouldAutoCloseDiffAfterDecision(state)) {
        if (approvalId) {
          useSapStore.getState().clearDiffApproval(workspaceId, approvalId);
        }
        if (onBack) {
          onBack();
        } else {
          nav.goBack?.();
        }
      }
    },
    parsed,
    workspaceId,
  });

  const markMissingRef = useRef(provenance.markMissing);
  const provenanceGuardRef = useRef({
    busy: provenance.busy,
    missing: provenance.missing,
    status: provenance.status,
    uncertain: provenance.uncertain,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the auto-cleanup effects on the latest missing-card handler and guard flags without resubscribing on every render
  useEffect(() => {
    markMissingRef.current = provenance.markMissing;
    provenanceGuardRef.current = {
      busy: provenance.busy,
      missing: provenance.missing,
      status: provenance.status,
      uncertain: provenance.uncertain,
    };
  }, [
    provenance.busy,
    provenance.markMissing,
    provenance.missing,
    provenance.status,
    provenance.uncertain,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- streams live SAP operation progress for the active diff approval snapshot
  useEffect(() => {
    if (!approvalId) return;
    return client.subscribeEvents((event) => {
      if (
        event.topic !== "sap.operations.progress" ||
        event.workspaceId !== workspaceId ||
        event.planId !== approvalId
      ) {
        return;
      }
      setLiveProgress(event.phase === "settled" && event.state !== "submitting" ? null : event);
    });
  }, [approvalId, client, workspaceId]);

  const effectiveSupersededBy =
    effectiveLivePlan?.supersededBy ??
    parsed.approval?.supersededBy ??
    parsed.document.supersededBy;
  const effectiveSupersededByRef =
    effectiveLivePlan?.supersededByRef ??
    parsed.approval?.supersededByRef ??
    parsed.document.supersededByRef;
  const effectiveWithdrawnByAgent =
    effectiveLivePlan?.withdrawnByAgent ??
    parsed.approval?.withdrawnByAgent ??
    parsed.document.withdrawnByAgent;
  const effectiveDismissedBy =
    effectiveLivePlan?.dismissedBy ?? parsed.approval?.dismissedBy ?? parsed.document.dismissedBy;
  const effectiveWithdrawReason =
    effectiveLivePlan?.withdrawReason ??
    parsed.approval?.withdrawReason ??
    parsed.document.withdrawReason;
  const effectiveBody = effectiveLivePlan?.body ?? parsed.approval?.body ?? parsed.document.body;
  const isAgentTerminalPlan = isAgentTerminalProposal({
    supersededBy: effectiveSupersededBy,
    withdrawnByAgent: effectiveWithdrawnByAgent,
    dismissedBy: effectiveDismissedBy,
  });

  const operationApprovalId = parsed.approval?.kind === "operation" ? approvalId : undefined;
  const applyMatchedAgentTerminalPlan = useCallback(
    (matchedPlan: Plan | undefined): boolean => {
      if (!operationApprovalId || !matchedPlan || !isAgentTerminalProposal(matchedPlan)) {
        return false;
      }
      setLivePlanOverride(matchedPlan);
      useSapStore
        .getState()
        .markApprovalSettled(
          workspaceId,
          operationApprovalId,
          matchedPlan.supersededBy?.trim() ? "superseded" : "withdrawn",
        );
      return true;
    },
    [operationApprovalId, workspaceId],
  );

  const sliceUnresolvedPlans = slice?.unresolvedPlans;
  const sliceOrphanedRecoveryPlans = slice?.orphanedRecoveryPlans;
  const sliceTerminalPlansById = slice?.terminalPlansById;
  const sliceSettledApprovalStates = slice?.settledApprovalStates;

  const storePlanStatus = useMemo(
    () =>
      resolveDiffPlanStoreStatus(
        sliceUnresolvedPlans &&
          sliceOrphanedRecoveryPlans &&
          sliceTerminalPlansById &&
          sliceSettledApprovalStates
          ? {
              unresolvedPlans: sliceUnresolvedPlans,
              orphanedRecoveryPlans: sliceOrphanedRecoveryPlans,
              terminalPlansById: sliceTerminalPlansById,
              settledApprovalStates: sliceSettledApprovalStates,
            }
          : null,
        operationApprovalId,
      ),
    [
      operationApprovalId,
      sliceOrphanedRecoveryPlans,
      sliceSettledApprovalStates,
      sliceTerminalPlansById,
      sliceUnresolvedPlans,
    ],
  );
  const approvalKnownOnServer = storePlanStatus.kind === "active";
  const pendingApprovals = slice?.reportedPendingApprovals;
  const fallbackCheckedApprovalIdRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reacts to sapStore plan status without refetching sap.operations.list on every event
  useEffect(() => {
    const previousPending = lastPendingApprovalsRef.current;
    lastPendingApprovalsRef.current = pendingApprovals;
    const wasKnown = wasKnownOnServerRef.current;
    wasKnownOnServerRef.current = approvalKnownOnServer;
    if (!operationApprovalId || parsed.approval?.canApprove !== true) return;
    if (
      provenance.missing ||
      provenance.busy ||
      provenance.uncertain ||
      provenance.status === "decided"
    ) {
      return;
    }

    if (storePlanStatus.kind === "agent_terminal") {
      if (!sliceSettledApprovalStates?.[operationApprovalId]) {
        useSapStore
          .getState()
          .markApprovalSettled(
            workspaceId,
            operationApprovalId,
            storePlanStatus.plan.supersededBy?.trim() ? "superseded" : "withdrawn",
          );
      }
      return;
    }
    if (isAgentTerminalPlan) return;

    if (storePlanStatus.kind === "active") {
      fallbackCheckedApprovalIdRef.current = null;
      return;
    }
    if (storePlanStatus.kind === "settled") {
      return;
    }

    const droppedFromKnownPlans = wasKnown && !approvalKnownOnServer;
    const droppedToZeroPending =
      pendingApprovals === 0 &&
      previousPending !== undefined &&
      previousPending !== 0 &&
      !approvalKnownOnServer;
    if (!droppedFromKnownPlans && !droppedToZeroPending) return;
    if (fallbackCheckedApprovalIdRef.current === operationApprovalId) return;

    let cancelled = false;
    void client
      .request("sap.operations.list", { workspaceId })
      .then((plans) => {
        if (cancelled) return;
        fallbackCheckedApprovalIdRef.current = operationApprovalId;
        const latestGuard = provenanceGuardRef.current;
        if (
          latestGuard.busy ||
          latestGuard.missing ||
          latestGuard.uncertain ||
          latestGuard.status === "decided"
        ) {
          return;
        }
        const matchedPlan = Array.isArray(plans)
          ? plans.find((plan) => plan.id === operationApprovalId)
          : undefined;
        if (applyMatchedAgentTerminalPlan(matchedPlan)) return;
        if (
          Array.isArray(plans) &&
          !isApprovalMissingFromServer({
            approvalId: operationApprovalId,
            kind: "operation",
            operationIds: unresolvedOperationIds(plans),
          })
        ) {
          return;
        }
        markMissingRef.current(missingApprovalDiffMessage);
      })
      .catch(() => {
        if (!cancelled) {
          fallbackCheckedApprovalIdRef.current = operationApprovalId;
          markMissingRef.current(missingApprovalDiffMessage);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    applyMatchedAgentTerminalPlan,
    approvalKnownOnServer,
    client,
    isAgentTerminalPlan,
    operationApprovalId,
    parsed.approval?.canApprove,
    pendingApprovals,
    provenance.busy,
    provenance.missing,
    provenance.status,
    provenance.uncertain,
    sliceSettledApprovalStates,
    storePlanStatus,
    workspaceId,
  ]);

  const enrichedFiles = useMemo(() => {
    const planSteps = matchedBatchPlan?.steps ?? [];
    const findStep = (entry: DiffFileEntry): BatchStep | undefined => {
      if (planSteps.length === 0) return undefined;
      if (typeof entry.stepIndex === "number" && entry.stepIndex >= 1) {
        const byIndex = planSteps.find((step) => step.index + 1 === entry.stepIndex);
        if (byIndex) return byIndex;
      }
      if (entry.object?.type && entry.object?.name) {
        const entryType = objectTypeCode(entry.object.type);
        const entryName = entry.object.name.trim().toUpperCase();
        return planSteps.find(
          (step) =>
            step.target &&
            objectTypeCode(step.target.type) === entryType &&
            step.target.name.trim().toUpperCase() === entryName,
        );
      }
      return undefined;
    };
    return activeParsed.files.map((file) => {
      const step = findStep(file.entry);
      if (!step) return file;
      const syntaxMode = file.entry.syntaxMode ?? step.syntaxMode;
      const dependsOn = file.entry.dependsOn ?? step.dependsOn;
      const after =
        file.entry.after ??
        (syntaxMode === "deferred_upstream" ? batchStepAfter(step, planSteps) : undefined);
      if (
        syntaxMode === file.entry.syntaxMode &&
        dependsOn === file.entry.dependsOn &&
        after === file.entry.after
      ) {
        return file;
      }
      return {
        ...file,
        entry: {
          ...file.entry,
          syntaxMode,
          ...(dependsOn ? { dependsOn } : {}),
          ...(after ? { after } : {}),
        },
      };
    });
  }, [activeParsed.files, matchedBatchPlan?.steps]);

  const matchingFiles = useMemo(
    () => enrichedFiles.filter((file) => fileMatchesQuery(file.entry, fileFilter)),
    [enrichedFiles, fileFilter],
  );
  const renderedFiles = useMemo(
    () => matchingFiles.filter((file) => !collapsedPaths.has(file.entry.path)),
    [collapsedPaths, matchingFiles],
  );
  const requiredPaths = useMemo(
    () => activeParsed.files.map((file) => file.entry.path),
    [activeParsed.files],
  );
  const hiddenPaths = useMemo(() => {
    const visible = new Set(renderedFiles.map((file) => file.entry.path));
    return new Set(
      activeParsed.files.map((file) => file.entry.path).filter((path) => !visible.has(path)),
    );
  }, [activeParsed.files, renderedFiles]);
  const codeViewFiles = useMemo(
    () =>
      activeParsed.files.map((file) => ({
        fileDiff: file.metadata,
        path: file.entry.path,
        ...(file.entry.object ? { object: file.entry.object } : {}),
        ...(file.entry.block ? { block: file.entry.block } : {}),
      })),
    [activeParsed.files],
  );
  const hunkTargets = useMemo(
    () => buildDiffHunkTargets(codeViewFiles, hiddenPaths),
    [codeViewFiles, hiddenPaths],
  );
  const activeBlock = hunkTargets.length === 0 ? 0 : Math.min(activeHunk, hunkTargets.length - 1);
  const activeHunkTarget = hunkTargets[activeBlock] ?? null;

  const searchMatches = useMemo(() => {
    if (requiredPaths.length === 0) return [];
    return collectDiffSearchMatches(codeViewFiles, hiddenPaths, query);
  }, [codeViewFiles, hiddenPaths, query, requiredPaths.length]);

  const reviewDetailsMatchCount = useMemo(() => {
    if (requiredPaths.length > 0 || !activeParsed.document.reviewDetails) return 0;
    const term = query.trim();
    if (!term) return 0;
    return (
      activeParsed.document.reviewDetails.toLocaleLowerCase().split(term.toLocaleLowerCase())
        .length - 1
    );
  }, [activeParsed.document.reviewDetails, query, requiredPaths.length]);

  const matchCount = requiredPaths.length > 0 ? searchMatches.length : reviewDetailsMatchCount;
  const boundedActiveMatch = matchCount === 0 ? 0 : Math.min(activeMatch, matchCount - 1);

  const totals = useMemo(
    () =>
      activeParsed.files.reduce(
        (acc, file) => ({
          added: acc.added + file.entry.added,
          deleted: acc.deleted + file.entry.deleted,
        }),
        { added: 0, deleted: 0 },
      ),
    [activeParsed.files],
  );
  const selected =
    selectedPath && matchingFiles.some((file) => file.entry.path === selectedPath)
      ? selectedPath
      : (matchingFiles[0]?.entry.path ?? null);

  const scrollToFile = useCallback(
    (path: string) => {
      const fileIndex = parsed.files.findIndex((file) => file.entry.path === path);
      if (fileIndex < 0) return;
      document.getElementById(`sap-diff-file-${fileIndex}`)?.scrollIntoView({ block: "start" });
    },
    [parsed.files],
  );

  const goToBlock = useCallback(
    (index: number) => {
      if (hunkTargets.length === 0) return;
      const bounded = Math.max(0, Math.min(index, hunkTargets.length - 1));
      setActiveHunk(bounded);
      setHunkNavNonce((nonce) => nonce + 1);
      const target = hunkTargets[bounded];
      if (target) setSelectedPath(target.path);
    },
    [hunkTargets],
  );

  const goToPreviousMatch = useCallback(() => {
    if (matchCount <= 0) return;
    setActiveMatch((current) => (current - 1 + matchCount) % matchCount);
  }, [matchCount]);

  const goToNextMatch = useCallback(() => {
    if (matchCount <= 0) return;
    setActiveMatch((current) => (current + 1) % matchCount);
  }, [matchCount]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "f") {
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => {
        const input = document.getElementById("sap-diff-find") as HTMLInputElement | null;
        input?.focus();
        input?.select();
      });
      return;
    }
    if (isTypingTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && !findOpen && !query) {
      const backAction =
        nav.canNavigateBack && nav.navigateHistoryBack ? nav.navigateHistoryBack : onBack;
      if (backAction) {
        event.preventDefault();
        backAction();
        return;
      }
    }
    const key = event.key.toLocaleLowerCase();
    if (key === "j" && activeBlock < hunkTargets.length - 1) {
      event.preventDefault();
      goToBlock(activeBlock + 1);
    } else if (key === "k" && activeBlock > 0) {
      event.preventDefault();
      goToBlock(activeBlock - 1);
    }
  };

  const remainingPendingPlans = useMemo(
    () =>
      (slice?.unresolvedPlans ?? []).filter(
        (plan) => plan.state === "pending" && plan.id !== approvalId,
      ),
    [approvalId, slice?.unresolvedPlans],
  );
  const remainingAgentRequests = useMemo(
    () => (slice?.workspace?.agentRequests ?? []).filter((request) => request.id !== approvalId),
    [approvalId, slice?.workspace?.agentRequests],
  );
  const nextApprovalCount = remainingPendingPlans.length + remainingAgentRequests.length;

  const terminalBatchState = resolveTerminalDiffBatchState({
    provenanceStatus: provenance.status,
    decisionAction: provenance.decisionAction,
    outcomeTone: provenance.outcome?.tone,
    missing: provenance.missing,
    matchedPlanState: effectiveLivePlan?.state,
    settledApprovalState: approvalId ? slice?.settledApprovalStates?.[approvalId] : undefined,
    isSettledInStore: approvalId ? slice?.settledApprovalIds.includes(approvalId) : false,
    payloadState: parsed.payloadState,
    canApprove: parsed.approval?.canApprove,
    supersededBy: effectiveSupersededBy,
    withdrawnByAgent: effectiveWithdrawnByAgent,
    dismissedBy: effectiveDismissedBy,
  });
  const isTerminalReadOnly = terminalBatchState !== null;
  const terminalBanner = terminalBatchState
    ? formatTerminalDiffBanner(terminalBatchState, {
        displayRef: effectiveDisplayRef,
        supersededBy: effectiveSupersededBy,
        supersededByRef: effectiveSupersededByRef,
        withdrawReason: effectiveWithdrawReason,
      })
    : null;

  const handleOpenSupersededPlan = async (targetPlanId: string) => {
    if (!targetPlanId || openingSupersededBusy) return;
    if (onOpenOperationDiff) {
      await onOpenOperationDiff(targetPlanId);
      return;
    }
    setOpeningSupersededBusy(true);
    try {
      const review = await client.request(
        "sap.operations.diff",
        { workspaceId, id: targetPlanId },
        { timeoutMs: 120_000 },
      );
      const nextPayload = await loadDiffSnapshotPayload(client, workspaceId, review);
      if (nextPayload) {
        nav.openDiff(nextPayload);
      }
    } catch (error) {
      nav.notify?.({
        title: "Diff SAP",
        body:
          error instanceof Error && error.message
            ? error.message
            : "Не удалось открыть новую версию предложения.",
        tone: "error",
      });
    } finally {
      setOpeningSupersededBusy(false);
    }
  };

  const isApprovalSettledInStore = useCallback((): boolean => {
    if (!approvalId) return false;
    const latestSlice = useSapStore.getState().byWorkspaceId[workspaceId];
    if (!latestSlice) return false;
    return (
      latestSlice.settledApprovalIds.includes(approvalId) ||
      Boolean(latestSlice.settledApprovalStates[approvalId])
    );
  }, [approvalId, workspaceId]);

  const handleStartComment = useCallback(
    (anchor: SapDiffCommentAnchor) => {
      if (isTerminalReadOnly) return;
      setActiveDraftAnchor(anchor);
    },
    [isTerminalReadOnly],
  );

  const handleSaveComment = useCallback(
    (anchor: SapDiffCommentAnchor, text: string) => {
      if (isTerminalReadOnly) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      const id = `comment-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setComments((current) => [...current, { ...anchor, id, text: trimmed }]);
      setActiveDraftAnchor(null);
    },
    [isTerminalReadOnly],
  );

  const handleUpdateComment = useCallback(
    (id: string, text: string) => {
      if (isTerminalReadOnly) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      setComments((current) =>
        current.map((comment) => (comment.id === id ? { ...comment, text: trimmed } : comment)),
      );
    },
    [isTerminalReadOnly],
  );

  const handleDeleteComment = useCallback(
    (id: string) => {
      if (isTerminalReadOnly) return;
      setComments((current) => current.filter((comment) => comment.id !== id));
    },
    [isTerminalReadOnly],
  );

  const buildCommentsMarkdown = useCallback(
    () =>
      formatSapDiffCommentsMarkdown({
        title,
        target: primaryTarget,
        transport: parsed.approval?.transport,
        comments,
      }),
    [comments, parsed.approval?.transport, primaryTarget, title],
  );

  const handleSendCommentsToAgent = async () => {
    if (
      !canSubmitDiffComments({
        terminalState: terminalBatchState,
        sending: sendingComments,
        commentCount: comments.length,
        approvalSettledInStore: isApprovalSettledInStore(),
      })
    ) {
      return;
    }
    const markdown = buildCommentsMarkdown();
    if (!markdown) return;
    setSendingComments(true);
    try {
      const outcome = await dispatchSapAgentActionViaNav(
        nav,
        {
          kind: "diff_comments",
          proposalId: parsed.approval?.id,
          title,
          target: primaryTarget,
          transport: parsed.approval?.transport,
          comments,
          markdown,
          environment: diffEnvironment,
          explicit: true,
        },
        useSapStore.getState().agentDeliveryMode,
      );
      if (
        outcome.status === "sent" ||
        outcome.status === "drafted" ||
        outcome.status === "fallback_draft"
      ) {
        setComments([]);
        setActiveDraftAnchor(null);
      }
    } finally {
      setSendingComments(false);
    }
  };

  const handleInsertCommentsToComposer = () => {
    if (
      !canSubmitDiffComments({
        terminalState: terminalBatchState,
        sending: sendingComments,
        commentCount: comments.length,
        approvalSettledInStore: isApprovalSettledInStore(),
      })
    ) {
      return;
    }
    const markdown = buildCommentsMarkdown();
    if (!markdown) return;
    nav.insertChatReference(markdown);
    setComments([]);
    setActiveDraftAnchor(null);
  };

  const handleNotifyAgent = () => {
    const status: ApprovalChatStatus =
      provenance.outcome?.tone === "danger" && provenance.decisionAction !== "reject"
        ? "failed_preflight"
        : provenance.outcome?.tone === "warning"
          ? "partial_stopped"
          : provenance.decisionAction === "reject"
            ? "rejected"
            : "confirmed";
    void dispatchSapAgentActionViaNav(
      nav,
      buildDecisionActionEvent(status, {
        explicit: true,
        ...(status === "failed_preflight" && provenance.outcome?.message
          ? { detail: provenance.outcome.message }
          : {}),
        createdTransport:
          provenance.outcome?.createdTransport ?? effectiveLivePlan?.createdTransport ?? undefined,
        transport: provenance.outcome?.transport,
        displayRef: provenance.outcome?.displayRef,
      }),
      useSapStore.getState().agentDeliveryMode,
    ).then((outcome) => {
      if (outcome.status !== "empty") {
        setAgentNotified(true);
      }
    });
  };

  const handleReconcile = async () => {
    const approval = parsed.approval;
    if (!approval || reconcileBusy) return;
    setReconcileBusy(true);
    try {
      if (approval.kind === "operation") {
        const [plansResult, inspection] = await Promise.all([
          client.request("sap.operations.list", { workspaceId }).catch(() => [] as readonly Plan[]),
          client.request(
            "sap.operations.recovery.inspect",
            {
              workspaceId,
              id: approval.id,
              ownPlan: true,
            },
            { timeoutMs: 120_000 },
          ),
        ]);
        const matchedPlan =
          (Array.isArray(plansResult) ? plansResult : []).find((item) => item.id === approval.id) ??
          fallbackPlanForDiff(parsed, provenance.errorCode, provenance.message);
        setReconciliationChecked(false);
        setReconciliationModal({ plan: matchedPlan, inspection });
        return;
      }

      if (approval.kind === "method") {
        let result;
        try {
          result = await client.request("sap.agent.reconcileReview", {
            workspaceId,
            id: approval.id,
          });
        } catch {
          if (!primaryTarget?.name) throw new Error("Не удалось определить имя класса для сверки.");
          result = await client.request("sap.publish.reconcile", {
            workspaceId,
            name: primaryTarget.name,
          });
        }
        applyMethodReconcileResult(result, provenance);
        return;
      }

      if (!primaryTarget?.type || !primaryTarget?.name) {
        openSapPullRequests(nav);
        return;
      }
      const result = await client.request("sap.source.reconcile", {
        workspaceId,
        type: primaryTarget.type,
        name: primaryTarget.name,
      });
      if (result.state === "confirmed") {
        provenance.markReconciled(result.diagnostic ?? "Результат подтверждён в SAP и CTS.");
      } else {
        const code = extractSapErrorCode(undefined, result.diagnostic ?? undefined);
        provenance.recordReconcileDiagnostic(
          result.diagnostic ?? "Состояние в SAP ещё не подтверждено.",
          code ?? provenance.errorCode,
        );
      }
    } catch (error) {
      const code = extractSapErrorCode(error);
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Не удалось выполнить сверку с SAP и CTS.";
      provenance.recordReconcileDiagnostic(message, code ?? provenance.errorCode);
    } finally {
      setReconcileBusy(false);
    }
  };

  const handleResolveReconciliation = async () => {
    if (!reconciliationModal || !reconciliationModal.inspection.token || !reconciliationChecked) {
      return;
    }
    setReconcileBusy(true);
    try {
      await client.request("sap.operations.recovery.dismiss", {
        workspaceId,
        id: reconciliationModal.plan.id,
        token: reconciliationModal.inspection.token,
        confirmed: true,
        ownPlan: true,
      });
      setReconciliationModal(null);
      setReconciliationChecked(false);
      provenance.markReconciled("Сверка с SAP и CTS завершена.");
    } catch (error) {
      const message =
        error instanceof Error && error.message ? error.message : "Не удалось завершить сверку.";
      provenance.recordReconcileDiagnostic(
        message,
        extractSapErrorCode(error) ?? provenance.errorCode,
      );
    } finally {
      setReconcileBusy(false);
    }
  };

  const handleResumeReconciliation = async () => {
    const modal = reconciliationModal;
    if (
      !modal ||
      !modal.inspection.token ||
      !reconciliationChecked ||
      !modal.inspection.canResumeAfterReconcile ||
      typeof modal.inspection.resumeFromStepIndex !== "number"
    ) {
      return;
    }
    const resumeFromStepIndex = modal.inspection.resumeFromStepIndex;
    setReconcileBusy(true);
    try {
      const nextPlan = await client.request(
        "sap.operations.prepareRemaining",
        {
          workspaceId,
          id: modal.plan.id,
          recoveryToken: modal.inspection.token,
        },
        { timeoutMs: 120_000 },
      );
      setReconciliationModal(null);
      setReconciliationChecked(false);
      await handleDecisionSettled();
      const statusMessage = formatResumeBatchStatus(
        resumeFromStepIndex,
        nextPlan.steps?.length ?? modal.inspection.resumeStepCount,
      );
      if (nextPlan.id) {
        try {
          const review = await client.request(
            "sap.operations.diff",
            { workspaceId, id: nextPlan.id },
            { timeoutMs: 120_000 },
          );
          const payload = await loadDiffSnapshotPayload(client, workspaceId, review);
          if (payload) {
            nav.openDiff(payload);
            return;
          }
        } catch {
          // Fall back to marking reconciled in place if the new diff could not be opened.
        }
      }
      provenance.markReconciled(statusMessage);
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Не удалось подготовить продолжение батча.";
      provenance.recordReconcileDiagnostic(
        message,
        extractSapErrorCode(error) ?? provenance.errorCode,
      );
    } finally {
      setReconcileBusy(false);
    }
  };

  const handleRunUnit = async () => {
    if (!unitTarget || postActionBusy) return;
    setPostActionBusy("unit");
    try {
      const opened = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          kind: "unit",
          name: unitTarget.name,
          objectType: normalizeUnitObjectType(unitTarget.type),
        },
        { timeoutMs: 120_000 },
      );
      if (opened.document) {
        nav.openInspector(normalizeInspectorDocument(opened.document, opened.viewId));
      } else {
        nav.openInspector({
          viewKind: "unit",
          objectType: objectTypeCode(unitTarget.type),
          objectName: unitTarget.name,
        });
      }
    } catch {
      nav.openInspector({
        viewKind: "unit",
        objectType: objectTypeCode(unitTarget.type),
        objectName: unitTarget.name,
      });
    } finally {
      setPostActionBusy(null);
    }
  };

  const handleOpenPostDeploySource = async () => {
    if (postActionBusy) return;
    if (parsed.document.path) {
      nav.openLocalFile(parsed.document.path);
      return;
    }
    if (!primaryTarget) return;
    setPostActionBusy("source");
    try {
      try {
        const local = await client.request("sap.openLocal", {
          workspaceId,
          object: { type: objectTypeCode(primaryTarget.type), name: primaryTarget.name },
        });
        if (local.path) {
          nav.openLocalFile(local.path);
          return;
        }
      } catch {
        // Fall through to read-only repository source snapshot.
      }
      const opened = await client.request("sap.repository.openSource", {
        workspaceId,
        object: { type: objectTypeCode(primaryTarget.type), name: primaryTarget.name },
      });
      if (opened.path) {
        nav.openLocalFile(opened.path);
      }
    } catch (error) {
      nav.notify?.({
        title: "Исходник SAP",
        body:
          error instanceof Error && error.message ? error.message : "Не удалось открыть исходник.",
        tone: "error",
      });
    } finally {
      setPostActionBusy(null);
    }
  };

  const handleNextApproval = async () => {
    if (postActionBusy) return;
    const nextPlan = remainingPendingPlans[0];
    if (!nextPlan) {
      openSapPullRequests(nav);
      return;
    }
    setPostActionBusy("next");
    try {
      const review = await client.request("sap.operations.diff", {
        workspaceId,
        id: nextPlan.id,
      });
      const payload = await loadDiffSnapshotPayload(client, workspaceId, review);
      if (payload) {
        nav.openDiff(payload);
      } else {
        openSapPullRequests(nav);
      }
    } catch {
      openSapPullRequests(nav);
    } finally {
      setPostActionBusy(null);
    }
  };

  const tone = normalizeDiffEnvironmentTone(parsed.approval?.environmentTone);
  const hasMultipleFiles = parsed.files.length > 1;
  const canExpandContext = useMemo(
    () => parsed.files.some((file) => !file.metadata.isPartial),
    [parsed.files],
  );
  const effectiveExpandContext = canExpandContext && expandContext;
  const canRefresh =
    parsed.approval?.kind !== "method" &&
    Boolean(parsed.identity || (parsed.approval?.kind === "operation" && parsed.approval.id));
  const progressObject = [liveProgress?.objectType, liveProgress?.objectName]
    .filter(Boolean)
    .join(" ");
  const progressLabel =
    liveProgress?.state === "submitting"
      ? [
          liveProgress.totalSteps > 1
            ? `Шаг ${Math.min(liveProgress.totalSteps, liveProgress.stepIndex + 1)} из ${liveProgress.totalSteps}`
            : "Выполняется загрузка в SAP…",
          progressObject,
        ]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  const modalProfile =
    slice?.workspace?.profile ?? fallbackProfileFromLabel(parsed.approval?.systemLabel);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      <SapDiffToolbar
        activeHunk={activeBlock}
        activeMatch={boundedActiveMatch}
        backHistoryLabel={nav.backHistoryLabel}
        backLabel={backLabel}
        busy={provenance.busy || provenance.sourceBusy !== null}
        canExpandContext={canExpandContext}
        canNavigateBack={Boolean(nav.canNavigateBack)}
        canNavigateForward={Boolean(nav.canNavigateForward)}
        canOpenSource={Boolean(parsed.identity && parsed.document.path)}
        canRefresh={canRefresh}
        canToggleSidebar={hasMultipleFiles}
        commentCount={isTerminalReadOnly ? 0 : comments.length}
        compareBase={compareBase}
        compareBusy={compareBusy}
        compareEnvironments={landscapeEnvs}
        displayRef={effectiveDisplayRef}
        environmentTone={tone}
        expandContext={effectiveExpandContext}
        fileCount={matchingFiles.length}
        findOpen={findOpen}
        forwardHistoryLabel={nav.forwardHistoryLabel}
        hunkCount={hunkTargets.length}
        layout={effectiveLayout}
        lineNumbers={lineNumbers}
        matchCount={matchCount}
        onBack={onBack}
        onCompareBaseChange={primaryTarget ? handleCompareBaseChange : undefined}
        onExpandContextChange={(next) => setExpandContext(canExpandContext && next)}
        onExportPatch={() => {
          const name = parsed.document.target?.name?.trim() || "sap-diff";
          downloadTextFile({
            filename: `${name}.patch`,
            mime: "text/x-patch;charset=utf-8",
            text: parsed.document.patch,
          });
        }}
        onFindOpenChange={setFindOpen}
        onInsertCommentsToComposer={isTerminalReadOnly ? undefined : handleInsertCommentsToComposer}
        onLayoutChange={setLayout}
        onLineNumbersChange={setLineNumbers}
        onNavigateBack={nav.navigateHistoryBack}
        onNavigateForward={nav.navigateHistoryForward}
        onNextHunk={() => goToBlock(Math.min(activeBlock + 1, hunkTargets.length - 1))}
        onNextMatch={goToNextMatch}
        onOpenSource={provenance.openSource}
        onPreviousHunk={() => goToBlock(Math.max(activeBlock - 1, 0))}
        onPreviousMatch={goToPreviousMatch}
        onQueryChange={(nextQuery) => {
          setQuery(nextQuery);
          setActiveMatch(0);
        }}
        onRefresh={provenance.refresh}
        onSendCommentsToAgent={
          isTerminalReadOnly ? undefined : () => void handleSendCommentsToAgent()
        }
        onSidebarOpenChange={setSidebarOpen}
        onWrapChange={setWrap}
        query={query}
        readOnly={isTerminalReadOnly}
        sendingComments={sendingComments}
        sidebarOpen={sidebarOpen}
        title={title}
        totalAdded={totals.added}
        totalDeleted={totals.deleted}
        transport={parsed.approval?.transport}
        wrap={wrap}
      />

      {terminalBanner ? (
        <div className="shrink-0 px-2.5 pt-2" data-slot="sap-diff-readonly-banner-wrap">
          <div
            className={cn(
              "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs",
              terminalBanner.tone === "danger"
                ? "border-error/32 bg-error-surface text-error-foreground"
                : terminalBanner.tone === "success"
                  ? "border-success/32 bg-success/4 text-foreground dark:bg-success/12"
                  : terminalBanner.tone === "info"
                    ? "border-info/35 bg-info/8 text-foreground dark:bg-info/16"
                    : terminalBanner.tone === "warning"
                      ? "border-warning/35 bg-warning-surface text-foreground"
                      : "border-border/70 bg-muted/40 text-muted-foreground",
            )}
            data-slot="sap-diff-readonly-banner"
            data-terminal-state={terminalBanner.state}
            role="status"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 opacity-80" />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium leading-snug">{terminalBanner.label}</span>
                {terminalBanner.reason ? (
                  <span
                    className="break-words text-2xs text-muted-foreground leading-snug"
                    data-slot="sap-diff-readonly-reason"
                  >
                    {terminalBanner.reason}
                  </span>
                ) : null}
              </div>
            </div>
            {terminalBanner.openPlanId && terminalBanner.openPlanLabel ? (
              <SapButton
                className="shrink-0"
                data-slot="sap-diff-open-superseded"
                disabled={openingSupersededBusy}
                onClick={() => void handleOpenSupersededPlan(terminalBanner.openPlanId!)}
                size="xs"
                variant="outline"
              >
                {terminalBanner.openPlanLabel}
              </SapButton>
            ) : terminalBanner.readOnlyBadge ? (
              <SapBadge
                className="shrink-0"
                data-slot="sap-diff-readonly-badge"
                size="sm"
                variant="outline"
              >
                {terminalBanner.readOnlyBadge}
              </SapBadge>
            ) : null}
          </div>
        </div>
      ) : null}

      <SapDiffBodySection
        body={effectiveBody}
        defaultExpanded={!isTerminalReadOnly && parsed.approval?.canApprove === true}
      />

      {compareBase !== "GIT" ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-muted/35 px-3 py-1 text-2xs"
          data-sap-diff-base={compareBase}
          data-slot="sap-diff-env-status"
          role="status"
        >
          <span className="flex items-center gap-1.5 font-mono tabular-nums">
            <span className="text-diff-addition-foreground">{`+${totals.added}`}</span>
            <span className="text-diff-deletion-foreground">{`-${totals.deleted}`}</span>
            <span className="text-muted-foreground">{`· ${formatEnvLabel(compareBase)} / + DEV`}</span>
          </span>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">
              {compareBusy ? "Загружаем сравнение…" : "Только просмотр"}
            </span>
            {primaryTarget && isCrossEnvComparableObjectType(primaryTarget.type) ? (
              <CrossEnvCompareButton
                environments={landscapeEnvs}
                onSelectTargetEnv={setCrossEnvTarget}
                sourceEnv="DEV"
              />
            ) : null}
          </div>
        </div>
      ) : !parsed.approval ? (
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-muted/30 px-3 py-1 text-2xs text-muted-foreground"
          role="status"
        >
          <span>Только просмотр</span>
          {primaryTarget && isCrossEnvComparableObjectType(primaryTarget.type) ? (
            <CrossEnvCompareButton
              environments={landscapeEnvs}
              onSelectTargetEnv={setCrossEnvTarget}
              sourceEnv="DEV"
            />
          ) : null}
        </div>
      ) : primaryTarget && isCrossEnvComparableObjectType(primaryTarget.type) ? (
        <div className="flex shrink-0 items-center justify-end border-border/60 border-b bg-muted/20 px-3 py-1">
          <CrossEnvCompareButton
            environments={landscapeEnvs}
            onSelectTargetEnv={setCrossEnvTarget}
            sourceEnv="DEV"
          />
        </div>
      ) : null}

      {compareError ? (
        <div className="shrink-0 px-3 py-2" data-slot="sap-diff-compare-error">
          <SapAlert
            action={
              <SapButton onClick={() => handleCompareBaseChange("GIT")} size="xs" variant="outline">
                Вернуться к Git
              </SapButton>
            }
            size="compact"
            title="Сравнение с контуром недоступно"
            tone="warning"
          >
            {compareError}
          </SapAlert>
        </div>
      ) : null}

      {parsed.document.warnings.length > 0 ? (
        <div
          className="shrink-0 border-warning/25 border-b bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground"
          role="alert"
        >
          {parsed.document.warnings.length === 1 ? (
            <span>{parsed.document.warnings[0]}</span>
          ) : (
            <ul className="list-disc space-y-0.5 pl-4">
              {parsed.document.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {hasMultipleFiles && sidebarOpen ? (
          <SapDiffFileSidebar
            collapsedPaths={collapsedPaths}
            files={matchingFiles.map((file) => file.entry)}
            filter={fileFilter}
            onCollapseAll={(nextCollapsed) =>
              setCollapsedPaths(
                nextCollapsed
                  ? new Set(matchingFiles.map((file) => file.entry.path))
                  : new Set<string>(),
              )
            }
            onFilterChange={setFileFilter}
            onSelect={(path) => {
              setSelectedPath(path);
              setCollapsedPaths((current) => {
                if (!current.has(path)) return current;
                const next = new Set(current);
                next.delete(path);
                return next;
              });
              scrollToFile(path);
              const firstBlock = hunkTargets.findIndex((block) => block.path === path);
              if (firstBlock >= 0) setActiveHunk(firstBlock);
            }}
            onToggleCollapse={(path) =>
              setCollapsedPaths((current) => {
                const next = new Set(current);
                if (next.has(path)) next.delete(path);
                else next.add(path);
                return next;
              })
            }
            selectedPath={selected}
            total={parsed.files.length}
          />
        ) : null}
        {compareBusy && showCompareSkeleton ? (
          <div className="min-w-0 flex-1 overflow-y-auto p-3" data-slot="sap-diff-compare-loading">
            <SapDiffSkeleton count={8} label="Загрузка сравнения кода" />
          </div>
        ) : (
          <SapDiffCodeView
            activeDraftAnchor={isTerminalReadOnly ? null : activeDraftAnchor}
            activeHunkTarget={activeHunkTarget}
            activeMatchIndex={boundedActiveMatch}
            client={client}
            comments={comments}
            enableComments={!isTerminalReadOnly && requiredPaths.length > 0}
            expandContext={effectiveExpandContext}
            files={codeViewFiles}
            hiddenPaths={hiddenPaths}
            hunkNavNonce={hunkNavNonce}
            layout={effectiveLayout}
            lineNumbers={lineNumbers}
            nav={nav}
            onCancelDraft={isTerminalReadOnly ? undefined : () => setActiveDraftAnchor(null)}
            onDeleteComment={isTerminalReadOnly ? undefined : handleDeleteComment}
            onRendered={provenance.markRendered}
            onSaveComment={isTerminalReadOnly ? undefined : handleSaveComment}
            onStartComment={isTerminalReadOnly ? undefined : handleStartComment}
            onUpdateComment={isTerminalReadOnly ? undefined : handleUpdateComment}
            originTitle={title}
            query={query}
            readOnly={isTerminalReadOnly}
            requiredPaths={requiredPaths}
            reviewDetails={parsed.document.reviewDetails}
            searchMatches={searchMatches}
            targetEnv={compareBase === "GIT" ? "DEV" : compareBase}
            workspaceId={workspaceId}
            wrap={wrap}
          />
        )}
      </div>

      {parsed.approval &&
      terminalBatchState !== "superseded" &&
      terminalBatchState !== "withdrawn" &&
      (!isTerminalReadOnly || provenance.status === "decided") ? (
        <SapDiffApprovalBar
          agentNotified={agentNotified}
          approval={parsed.approval}
          busy={provenance.busy}
          decisionAction={provenance.decisionAction}
          errorCode={provenance.errorCode}
          gate={
            isTerminalReadOnly
              ? { canApprove: false, canReject: false, reason: "" }
              : provenance.gate
          }
          message={provenance.message}
          missing={provenance.missing}
          nextApprovalBusy={postActionBusy === "next"}
          nextApprovalCount={nextApprovalCount}
          onApprove={provenance.approve}
          onNextApproval={nextApprovalCount > 0 ? () => void handleNextApproval() : undefined}
          onNotifyAgent={handleNotifyAgent}
          onOpenPostDeploySource={
            parsed.document.path || primaryTarget
              ? () => void handleOpenPostDeploySource()
              : undefined
          }
          onReconcile={() => void handleReconcile()}
          onRefresh={canRefresh ? provenance.refresh : undefined}
          onReject={provenance.reject}
          onRunUnit={unitTarget ? () => void handleRunUnit() : undefined}
          outcome={provenance.outcome}
          progressLabel={progressLabel}
          progressPct={liveProgress?.state === "submitting" ? liveProgress.pct : undefined}
          reconcileBusy={reconcileBusy}
          refreshBusy={provenance.sourceBusy === "refresh"}
          sourceOpenBusy={postActionBusy === "source"}
          stale={provenance.stale}
          status={provenance.status}
          uncertain={provenance.uncertain}
          unitBusy={postActionBusy === "unit"}
        />
      ) : null}

      {primaryTarget && isCrossEnvComparableObjectType(primaryTarget.type) ? (
        <CrossEnvDiffModal
          client={client}
          environments={landscapeEnvs}
          initialSourceEnv="DEV"
          initialTargetEnv={crossEnvTarget ?? "TEST"}
          nav={nav}
          objectName={primaryTarget.name}
          objectType={primaryTarget.type}
          onOpenChange={(open) => {
            if (!open) setCrossEnvTarget(null);
          }}
          open={crossEnvTarget !== null}
          workspaceId={workspaceId}
        />
      ) : null}

      <ReconciliationModal
        busy={reconcileBusy}
        checked={reconciliationChecked}
        inspection={reconciliationModal?.inspection ?? null}
        onCheckedChange={setReconciliationChecked}
        onOpenChange={(open) => {
          if (!open) setReconciliationModal(null);
        }}
        onResolve={() => void handleResolveReconciliation()}
        onResumeBatch={() => void handleResumeReconciliation()}
        onRetry={() => void handleReconcile()}
        onSendToChat={(text) => {
          void dispatchSapAgentActionViaNav(
            nav,
            {
              kind: "reconcile_report",
              planId: reconciliationModal?.plan.id,
              markdown: text,
              environment: diffEnvironment,
              explicit: true,
            },
            useSapStore.getState().agentDeliveryMode,
          );
        }}
        open={reconciliationModal !== null}
        plan={reconciliationModal?.plan ?? null}
        profile={modalProfile}
      />
    </div>
  );
}
