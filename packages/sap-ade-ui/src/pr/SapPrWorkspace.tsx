import { parsePatchFiles } from "@pierre/diffs";
import type { FileDiff } from "@pierre/diffs/react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleIcon,
  GitCompareArrowsIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildAtcFixActionEvent, requestAtcCheck } from "../atc/atcModel";
import { formatSapTransportUri } from "../core/chatBridge";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapPostAtcResult,
  SapPrDiffResult,
  SapPullRequest,
  SapUnitRunResult,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { SapMarkdown } from "../core/ui/SapMarkdown";
import { SapPrListSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import {
  extractAbapMethodAnchors,
  matchUnitTestsToMethods,
  type AbapMethodOutlineNode,
  type MethodUnitBadgeSummary,
} from "../diff/abapMethodAnchors";
import type { MappedDiffAtcFinding } from "../diff/diffAtcMarkers";
import { useSapHost } from "../host/SapHostContext";
import type { SapHostDropdownMenuItem, SapPrNativeReference } from "../host/types";
import {
  buildCreateUnitTestsActionEvent,
  buildUnitFixActionEvent,
  normalizeAbapUnitResult,
  unitObjectRpcType,
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import {
  isSapTestClassPath,
  normalizeSapUnifiedDiffHunks,
  parseSapDiffObjectLabel,
} from "./sapDiffObjectLabel";
import { SapPrActivityComments } from "./SapPrActivityComments";
import { SapPrCodeTab, type SapPrCodeJumpTarget } from "./SapPrCodeTab";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { resolveSapPrForeignLockDetails } from "./sapPrDataModel";
import {
  formatCheckDisplayName,
  formatSapPrEnv,
  formatSapPrTime,
  humanizeLimuMethodText,
  makeCanonicalEnvProfile,
  resolveActorDisplayName,
  resolvePrTransportCode,
  summarizePrChecks,
  visiblePrChecks,
} from "./sapPrFormatting";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrHeaderProgressBadge } from "./SapPrProgressPills";
import { SapPrRecoveryCard, type SapPrRecoveryStepItem } from "./SapPrRecoveryCard";
import { SapPrReviewPopover } from "./SapPrReviewPopover";
import { EMPTY_SAP_PR_REVIEW_DRAFTS, buildSapPrReviewDraftKey } from "./sapPrReviewDrafts";
import { SapPrStaleBanner } from "./SapPrStaleBanner";
import { SapPrTestsTab, type SapPrUnitRunProgress } from "./SapPrTestsTab";
import {
  SapPrVersionCompareCard,
  type SapPrVersionCompareCardProps,
  type SapPrVersionDiffLine,
} from "./SapPrVersionCompareCard";
import { useSapPrWorkspaceData } from "./useSapPrData";

export type SapPrWorkspaceTab = "summary" | "code" | "commits" | "tests";

export interface SapPrWorkspaceProps {
  readonly environmentId?: string | undefined;
  readonly repository: string;
  readonly prNumber: number;
  readonly workspaceId?: string | undefined;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
  readonly initialTab?: SapPrWorkspaceTab | undefined;
  readonly onTabChange?: ((tab: SapPrWorkspaceTab) => void) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly onOpenParentPr?: ((parentPrNumber: number) => void) | undefined;
  readonly onOpenAtcFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly onActed?:
    | ((action: "merge" | "review" | "close" | "reconcile" | "sync") => void)
    | undefined;
  readonly autoRunChecks?: boolean | undefined;
  readonly initialDiff?: SapPrDiffResult | null | undefined;
  readonly initialAtcResult?: SapAtcCheckResult | null | undefined;
  readonly initialUnitResult?: SapUnitRunResult | null | undefined;
  readonly atcLoadingOverride?: boolean | undefined;
  readonly atcErrorOverride?: string | null | undefined;
  readonly unitLoadingOverride?: boolean | undefined;
  readonly unitProgressOverride?: SapPrUnitRunProgress | null | undefined;
  readonly unitErrorOverride?: string | null | undefined;
  readonly versionCompare?: SapPrVersionCompareCardProps | null | undefined;
  readonly outlineNodesByPath?:
    | Readonly<Record<string, readonly AbapMethodOutlineNode[]>>
    | undefined;
  readonly onUpdateInlineComment?:
    | ((input: {
        readonly threadId: string;
        readonly commentId: string;
        readonly body: string;
      }) => Promise<void> | void)
    | undefined;
  readonly onDeleteInlineComment?:
    | ((input: { readonly threadId: string; readonly commentId: string }) => Promise<void> | void)
    | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
  readonly className?: string | undefined;
}

function primaryTargetFromPatch(
  patch: string,
  fallbackType: string,
  fallbackName: string,
): { readonly objectType: string; readonly objectName: string } {
  const trimmed = patch.trim();
  if (trimmed) {
    try {
      const files = parsePatchFiles(normalizeSapUnifiedDiffHunks(trimmed)).flatMap(
        (group) => group.files,
      );
      for (const file of files) {
        const parsed = parseSapDiffObjectLabel(file.name || file.prevName || "");
        if (parsed.kind === "sap-object" && !parsed.part) {
          return { objectType: parsed.objectType, objectName: parsed.name };
        }
      }
      const first = files[0];
      if (first) {
        const parsed = parseSapDiffObjectLabel(first.name || first.prevName || "");
        if (parsed.kind === "sap-object") {
          return { objectType: parsed.objectType, objectName: parsed.name };
        }
      }
    } catch {
      // Fall through to metadata fallback when patch text is incomplete.
    }
  }
  return { objectType: fallbackType, objectName: fallbackName };
}

function countFilesInPatch(patch: string): number {
  const trimmed = patch.trim();
  if (!trimmed) return 0;
  try {
    return parsePatchFiles(normalizeSapUnifiedDiffHunks(trimmed)).reduce(
      (sum, group) => sum + group.files.length,
      0,
    );
  } catch {
    return 0;
  }
}

function formatFilesCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} файлов`;
  if (mod10 === 1) return `${abs} файл`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} файла`;
  return `${abs} файлов`;
}

function formatProfileLabelWithoutMandant(
  profileId: string | undefined,
  baseEnv: "DEV" | "TEST" | "PRD",
): string {
  const raw = profileId?.trim();
  if (!raw) return baseEnv;
  const cleaned = raw
    .replace(/\s*\/\s*\d{3}\b/g, "")
    .replace(/\s*\(\d{3}\)/g, "")
    .replace(/\bQAS\b/gi, "TEST")
    .trim();
  return cleaned || baseEnv;
}

function formatReviewDecisionLabel(decision: string | undefined): {
  readonly label: string;
  readonly variant: "success" | "warning" | "secondary";
} {
  const normalized = (decision ?? "").trim().toLowerCase();
  if (normalized === "approve" || normalized === "approved") {
    return { label: "Одобрено", variant: "success" };
  }
  if (normalized === "request-changes" || normalized === "changes_requested") {
    return { label: "Требует правок", variant: "warning" };
  }
  return { label: "Ожидает ревью", variant: "secondary" };
}

function stepItemLabel(step: Readonly<Record<string, unknown>>, index: number): string {
  const candidate =
    (typeof step.label === "string" && step.label.trim()) ||
    (typeof step.title === "string" && step.title.trim()) ||
    (typeof step.summary === "string" && step.summary.trim()) ||
    (typeof step.operation === "string" && step.operation.trim());
  if (candidate) return humanizeLimuMethodText(candidate).replace(/\s*[·•]\s*/g, " ");
  const kind = typeof step.kind === "string" ? step.kind.trim() : "";
  const target =
    (typeof step.target === "string" && step.target.trim()) ||
    (typeof step.objectName === "string" && step.objectName.trim()) ||
    "";
  return (
    humanizeLimuMethodText([kind, target].filter(Boolean).join(" ")).replace(/\s*[·•]\s*/g, " ") ||
    `Шаг ${index + 1}`
  );
}

function buildRecoverySteps(
  recovery: ReturnType<typeof deriveRecoveryPresentation>,
): readonly SapPrRecoveryStepItem[] {
  const items: SapPrRecoveryStepItem[] = [];
  const isConflict = recovery.kind === "conflict";
  recovery.recordedItems.forEach((step, index) => {
    items.push({
      id: typeof step.id === "string" ? step.id : `rec-${index}`,
      label: stepItemLabel(step, index),
      status: "recorded",
    });
  });
  recovery.remainingItems.forEach((step, index) => {
    items.push({
      id: typeof step.id === "string" ? step.id : `rem-${index}`,
      label: stepItemLabel(step, recovery.recordedItems.length + index),
      status: isConflict ? "conflict" : "remaining",
    });
  });
  if (recovery.unknownCount > 0 && !items.some((item) => item.status === "unknown")) {
    items.push({
      id: "unknown-outcome",
      label: `Неподтверждённые шаги (${recovery.unknownCount})`,
      status: "unknown",
    });
  }
  return items;
}

function extractVersionDiffLinesFromPatch(patch: string, maxLines = 60): SapPrVersionDiffLine[] {
  const lines: SapPrVersionDiffLine[] = [];
  let inHunk = false;
  for (const rawLine of patch.split("\n")) {
    if (lines.length >= maxLines) break;
    if (rawLine.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (
      rawLine.startsWith("diff --git") ||
      rawLine.startsWith("---") ||
      rawLine.startsWith("+++")
    ) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;
    if (rawLine.startsWith("+")) {
      lines.push({ id: `l-${lines.length}`, kind: "add", text: rawLine.slice(1) });
    } else if (rawLine.startsWith("-")) {
      lines.push({ id: `l-${lines.length}`, kind: "del", text: rawLine.slice(1) });
    } else if (rawLine.startsWith(" ")) {
      lines.push({ id: `l-${lines.length}`, kind: "context", text: rawLine.slice(1) });
    }
  }
  return lines;
}

function buildFixPrPrompt(pr: SapPullRequest): string {
  const lines = [`Исправь проблемы публикации SAP PR #${pr.number} («${pr.title}»).`];
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const reason = reconcile?.conflictReason || reconcile?.summary || mergeJob?.errorMessage;
  if (reason) lines.push(`Причина: ${reason}`);
  lines.push("Подготовь исправление в этом же SAP PR и проверь готовность к публикации.");
  return lines.join("\n\n");
}

function buildPostAtcFixPrompt(
  pr: SapPullRequest,
  findings: readonly SapAtcFinding[],
  postAtc: SapPostAtcResult,
): string {
  const variant = postAtc.variant?.trim() || "DEFAULT";
  const lines = [
    `Исправь замечания ATC после публикации SAP PR #${pr.number} («${pr.title}»).`,
    `Вариант ATC: ${variant}.`,
  ];
  if (findings.length > 0) {
    lines.push(
      ...findings.map(
        (finding) =>
          `- ${finding.priority} ${finding.objectType} ${finding.objectName}${
            finding.line > 0 ? `:${finding.line}` : ""
          }: ${finding.message}`,
      ),
    );
  }
  return lines.join("\n");
}

interface SapCollapsibleSectionHeaderProps {
  readonly title: string;
  readonly expanded: boolean;
  readonly accessory?: string | undefined;
  readonly onToggle: () => void;
  readonly "data-slot"?: string | undefined;
}

function SapCollapsibleSectionHeader({
  title,
  expanded,
  accessory,
  onToggle,
  "data-slot": dataSlot,
}: SapCollapsibleSectionHeaderProps) {
  return (
    <button
      aria-expanded={expanded}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-1 text-left font-medium text-muted-foreground text-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      data-slot={dataSlot}
      onClick={onToggle}
      type="button"
    >
      <span className="min-w-0 truncate">{title}</span>
      <span
        aria-hidden
        className={cn("h-px min-w-2 flex-1 bg-border/60", accessory && "invisible")}
      />
      {accessory ? (
        <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
          {accessory}
        </span>
      ) : null}
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3.5 shrink-0 transition-transform", !expanded && "-rotate-90")}
      />
    </button>
  );
}

/**
 * Dedicated SAP PR Workspace (`ADR-D2-05`) implementing Zones A-D, adaptive 1-col/2-col Overview,
 * native Code tab (`#130`, `#237`), Tests tab (`#133`), and full review/publish/recovery cycle (`#238`)
 * on a single flat T3Code surface.
 */
export function SapPrWorkspace(props: SapPrWorkspaceProps) {
  const host = useSapHost();
  const scopeEnvId = props.environmentId ?? host.environment.environmentId ?? "";
  const scopeKey = `${scopeEnvId}:${props.repository}#${props.prNumber}`;
  return <SapPrWorkspaceBody key={scopeKey} {...props} />;
}

function SapPrWorkspaceBody({
  environmentId,
  repository,
  prNumber,
  workspaceId,
  reference,
  threadId,
  initialTab = "code",
  onTabChange,
  onBack,
  onOpenParentPr,
  onOpenAtcFinding,
  onActed,
  autoRunChecks = false,
  initialDiff,
  initialAtcResult,
  initialUnitResult,
  atcLoadingOverride,
  atcErrorOverride,
  unitLoadingOverride,
  unitProgressOverride,
  unitErrorOverride,
  versionCompare,
  outlineNodesByPath,
  onUpdateInlineComment,
  onDeleteInlineComment,
  FileDiffComponent,
  className,
}: SapPrWorkspaceProps) {
  const host = useSapHost();
  const [activeTab, setActiveTab] = useState<SapPrWorkspaceTab>(initialTab);
  const [selectedCommitOid, setSelectedCommitOid] = useState<string | null>(null);
  const [focusedMethodName, setFocusedMethodName] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<SapPrCodeJumpTarget | null>(null);
  const [hideTestFiles, setHideTestFiles] = useState(false);

  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [checksSectionOpen, setChecksSectionOpen] = useState(true);
  const [versionCompareOpen, setVersionCompareOpen] = useState(false);
  const [versionCompareState, setVersionCompareState] =
    useState<SapPrVersionCompareCardProps | null>(null);
  const [reviewPopoverOpen, setReviewPopoverOpen] = useState(false);

  const [atcResult, setAtcResult] = useState<SapAtcCheckResult | null>(initialAtcResult ?? null);
  const [atcLoading, setAtcLoading] = useState(false);
  const [atcError, setAtcError] = useState<string | null>(null);
  const [atcErrorDismissed, setAtcErrorDismissed] = useState(false);

  const [unitResult, setUnitResult] = useState<SapUnitRunResult | null>(initialUnitResult ?? null);
  const [unitLoading, setUnitLoading] = useState(false);
  const [unitError, setUnitError] = useState<string | null>(null);
  const [unitErrorDismissed, setUnitErrorDismissed] = useState(false);

  const [cleanBannerDismissed, setCleanBannerDismissed] = useState(false);

  const atcAbortRef = useRef<AbortController | null>(null);
  const atcSeqRef = useRef(0);
  const unitAbortRef = useRef<AbortController | null>(null);
  const unitSeqRef = useRef(0);
  const versionCompareAbortRef = useRef<AbortController | null>(null);
  const versionCompareSeqRef = useRef(0);
  const lastDiffRequestKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ATC, ABAP Unit, and version compare RPC requests and invalidates seq refs on unmount or scope change
  useEffect(() => {
    return () => {
      atcSeqRef.current += 1;
      atcAbortRef.current?.abort();
      atcAbortRef.current = null;
      unitSeqRef.current += 1;
      unitAbortRef.current?.abort();
      unitAbortRef.current = null;
      versionCompareSeqRef.current += 1;
      versionCompareAbortRef.current?.abort();
      versionCompareAbortRef.current = null;
    };
  }, []);

  const data = useSapPrWorkspaceData({
    environmentId,
    repository,
    prNumber,
    workspaceId,
    reference,
    threadId,
    commitOid: selectedCommitOid ?? undefined,
    autoHydrate: initialDiff === undefined,
  });

  const pr = data.view?.pr ?? null;
  const activeJob = data.view?.activeJob ?? null;
  const resolvedEnvId = data.environmentId ?? environmentId ?? host.environment.environmentId;
  const prDraftKey = buildSapPrReviewDraftKey({
    environmentId: resolvedEnvId,
    repository,
    prNumber,
  });
  const pendingReviewDrafts = useSapStore(
    (state) => state.sapPrReviewDraftsByKey[prDraftKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS,
  );
  const pendingDraftCount = pendingReviewDrafts.length;
  const addSapPrReviewDraft = useSapStore((state) => state.addSapPrReviewDraft);
  const updateSapPrReviewDraft = useSapStore((state) => state.updateSapPrReviewDraft);
  const removeSapPrReviewDraft = useSapStore((state) => state.removeSapPrReviewDraft);
  const removeSapPrReviewDrafts = useSapStore((state) => state.removeSapPrReviewDrafts);
  const resolvedWorkspaceId = workspaceId ?? pr?.workspaceId ?? "";
  const effectiveDiff = initialDiff !== undefined ? initialDiff : data.diff;
  const patch = effectiveDiff?.patch ?? "";
  const baseEnv = formatSapPrEnv(pr?.baseEnv);
  const transport = pr ? resolvePrTransportCode(pr, activeJob) : undefined;
  const linkedThreadId = threadId ?? pr?.ownerThreadId ?? undefined;
  const hasOwnerThread = Boolean(linkedThreadId && linkedThreadId.trim().length > 0);

  const showWorkspaceSkeleton = useDelayedLoading(data.loading && !pr, {
    delayMs: 150,
    minVisibleMs: 250,
  });

  const recovery = useMemo(
    () => (pr ? deriveRecoveryPresentation(pr, activeJob) : null),
    [activeJob, pr],
  );
  const staleBannerState = data.view?.staleBannerState ?? "none";
  const foreignLockDetails = useMemo(
    () =>
      pr && staleBannerState === "foreign-lock"
        ? resolveSapPrForeignLockDetails(pr, activeJob)
        : [],
    [activeJob, pr, staleBannerState],
  );
  const isForeignLockBlocked = staleBannerState === "foreign-lock";
  const hasSafetyBlock = recovery?.hasSafetyBlock === true;

  const targetObject = useMemo(() => {
    const firstCommitObj = pr?.commits.flatMap((commit) => commit.touchedObjects ?? [])[0];
    const fallbackType = firstCommitObj?.objectType || "CLAS";
    const fallbackName = firstCommitObj?.objectName || `PR_${prNumber}`;
    return primaryTargetFromPatch(patch, fallbackType, fallbackName);
  }, [patch, pr?.commits, prNumber]);
  const unitRpcType = unitObjectRpcType(targetObject.objectType);
  const unitTestable = unitRpcType !== null;

  const effectiveAtcLoading = atcLoadingOverride ?? atcLoading;
  const effectiveAtcError = atcErrorDismissed
    ? null
    : atcErrorOverride !== undefined
      ? atcErrorOverride
      : atcError;
  const effectiveUnitLoading = unitLoadingOverride ?? unitLoading;
  const effectiveUnitError = unitErrorDismissed
    ? null
    : unitErrorOverride !== undefined
      ? unitErrorOverride
      : unitError;

  const selectTab = useCallback(
    (next: SapPrWorkspaceTab) => {
      setActiveTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  const publishAction = useAsyncAction(async () => {
    if (
      !pr ||
      !data.canOperate ||
      isForeignLockBlocked ||
      hasSafetyBlock ||
      Boolean(pr.blockedByPostAtc) ||
      Boolean(pr.stack?.membership?.blockedByParent) ||
      pr.state !== "open"
    ) {
      return;
    }
    await data.operations.merge(
      pr.headCommitOid ? { expectedHeadCommitOid: pr.headCommitOid } : undefined,
    );
    host.toast.add({
      type: "info",
      title: "Публикация запущена",
      description: `PR #${pr.number} отправлен на публикацию в ${baseEnv}.`,
    });
    onActed?.("merge");
  });

  const reconcileAction = useAsyncAction(async () => {
    if (!pr || !data.canOperate) return;
    await data.operations.reconcile();
    host.toast.add({
      type: "info",
      title: "Сверка выполнена",
      description: `Состояние PR #${pr.number} проверено в SAP.`,
    });
    onActed?.("reconcile");
  });

  const closeAction = useAsyncAction(async () => {
    if (!pr || !data.canOperate) return;
    await data.operations.close();
    setCloseConfirmOpen(false);
    host.toast.add({
      type: "success",
      title: `PR #${pr.number} закрыт`,
      description: "Изменения не были опубликованы в SAP.",
    });
    onActed?.("close");
  });

  const recheckAction = useAsyncAction(async () => {
    if (!pr || !data.canOperate) return;
    await data.operations.recheck();
  });

  const retryHydrateAction = useAsyncAction(async () => {
    await data.operations.hydrate({ force: true, repository, prNumber, workspaceId });
  });

  const handleOpenVersionCompare = useCallback(async () => {
    selectTab("summary");
    setVersionCompareOpen(true);
    if (versionCompare !== undefined) return;
    if (!pr || pr.commits.length < 2) {
      const fromLabel = pr && pr.commits.length === 1 ? pr.commits[0]!.oid.slice(0, 7) : "base";
      const toLabel = pr?.headCommitOid ? pr.headCommitOid.slice(0, 7) : "head";
      setVersionCompareState({
        fromLabel,
        toLabel,
        systemLabel: baseEnv,
        errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
      });
      return;
    }

    const sorted = [...pr.commits].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const prevCommit = sorted[sorted.length - 2]!;
    const latestCommit = sorted[sorted.length - 1]!;
    const fromLabel = prevCommit.oid.slice(0, 7);
    const toLabel = latestCommit.oid.slice(0, 7);

    versionCompareAbortRef.current?.abort();
    const controller = new AbortController();
    versionCompareAbortRef.current = controller;
    const seq = versionCompareSeqRef.current + 1;
    versionCompareSeqRef.current = seq;

    try {
      const diffResult = await data.operations.loadDiff({
        commitOid: latestCommit.oid,
        signal: controller.signal,
      });
      if (controller.signal.aborted || versionCompareSeqRef.current !== seq) return;
      const lines = extractVersionDiffLinesFromPatch(diffResult.patch);
      if (lines.length === 0) {
        setVersionCompareState({
          fromLabel,
          toLabel,
          systemLabel: baseEnv,
          errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
        });
        return;
      }
      setVersionCompareState({
        fromLabel,
        toLabel,
        systemLabel: baseEnv,
        lines,
        provenance: `Источник: архивный дифф коммита ${toLabel}`,
      });
    } catch {
      if (controller.signal.aborted || versionCompareSeqRef.current !== seq) return;
      setVersionCompareState({
        fromLabel,
        toLabel,
        systemLabel: baseEnv,
        errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
      });
    } finally {
      if (versionCompareSeqRef.current === seq) {
        versionCompareAbortRef.current = null;
      }
    }
  }, [baseEnv, data.operations, pr, selectTab, versionCompare]);

  const runAtc = useCallback(async () => {
    if (!resolvedEnvId || !resolvedWorkspaceId) return;
    const connection = host.environment.readConnection(resolvedEnvId);
    if (!connection) {
      setAtcErrorDismissed(false);
      setAtcError("Подключение к серверу SAP ADE недоступно.");
      return;
    }
    atcAbortRef.current?.abort();
    const controller = new AbortController();
    atcAbortRef.current = controller;
    const seq = atcSeqRef.current + 1;
    atcSeqRef.current = seq;
    const client = host.environment.createClient(connection);
    setAtcLoading(true);
    setAtcError(null);
    setAtcErrorDismissed(false);
    setCleanBannerDismissed(false);
    try {
      const result = await requestAtcCheck(
        client,
        {
          workspaceId: resolvedWorkspaceId,
          scopeKind: "object",
          objectType: targetObject.objectType,
          objectName: targetObject.objectName,
          profileId: pr?.profileId,
        },
        { signal: controller.signal, threadId },
      );
      if (controller.signal.aborted || atcSeqRef.current !== seq) return;
      setAtcResult(result);
    } catch (cause: unknown) {
      if (controller.signal.aborted || atcSeqRef.current !== seq) return;
      setAtcError(
        cause instanceof Error && cause.message.trim()
          ? cause.message.trim()
          : "Ошибка запуска ATC в SAP.",
      );
    } finally {
      if (atcSeqRef.current === seq) {
        atcAbortRef.current = null;
        setAtcLoading(false);
      }
    }
  }, [
    host.environment,
    pr?.profileId,
    resolvedEnvId,
    resolvedWorkspaceId,
    targetObject.objectName,
    targetObject.objectType,
    threadId,
  ]);

  const runUnit = useCallback(async () => {
    if (!resolvedEnvId || !resolvedWorkspaceId || !unitRpcType) return;
    const connection = host.environment.readConnection(resolvedEnvId);
    if (!connection) {
      setUnitErrorDismissed(false);
      setUnitError("Подключение к серверу SAP ADE недоступно.");
      return;
    }
    unitAbortRef.current?.abort();
    const controller = new AbortController();
    unitAbortRef.current = controller;
    const seq = unitSeqRef.current + 1;
    unitSeqRef.current = seq;
    const client = host.environment.createClient(connection);
    setUnitLoading(true);
    setUnitError(null);
    setUnitErrorDismissed(false);
    setCleanBannerDismissed(false);
    try {
      const result = await client.request(
        "sap.unit.run",
        {
          workspaceId: resolvedWorkspaceId,
          type: unitRpcType,
          name: targetObject.objectName,
          runMode: "A",
        },
        {
          signal: controller.signal,
          timeoutMs: 120_000,
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: resolvedWorkspaceId,
            ...(threadId ? { threadId } : {}),
          },
        },
      );
      if (controller.signal.aborted || unitSeqRef.current !== seq) return;
      setUnitResult(result);
    } catch (cause: unknown) {
      if (controller.signal.aborted || unitSeqRef.current !== seq) return;
      setUnitError(
        cause instanceof Error && cause.message.trim()
          ? cause.message.trim()
          : "Ошибка запуска ABAP Unit в SAP.",
      );
    } finally {
      if (unitSeqRef.current === seq) {
        unitAbortRef.current = null;
        setUnitLoading(false);
      }
    }
  }, [
    host.environment,
    resolvedEnvId,
    resolvedWorkspaceId,
    targetObject.objectName,
    threadId,
    unitRpcType,
  ]);

  const { refreshDiff } = data;
  const diffRequestKey = `${resolvedEnvId ?? ""}:${repository}#${prNumber}@${selectedCommitOid ?? "head"}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches PR diff once per PR/commit scope when workspace enters live RPC mode without initialDiff (deferred for React StrictMode)
  useEffect(() => {
    if (initialDiff !== undefined || !pr || data.diff || data.diffLoading || data.diffError) return;
    if (lastDiffRequestKeyRef.current === diffRequestKey) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || lastDiffRequestKeyRef.current === diffRequestKey) return;
      lastDiffRequestKeyRef.current = diffRequestKey;
      void refreshDiff();
    });
    return () => {
      cancelled = true;
    };
  }, [data.diff, data.diffError, data.diffLoading, diffRequestKey, initialDiff, pr, refreshDiff]);

  const autoRunKeyRef = useRef<string | null>(null);
  const autoRunKey = `${resolvedEnvId ?? ""}:${resolvedWorkspaceId}:${targetObject.objectType}:${targetObject.objectName}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers independent ATC and ABAP Unit checks once per target object after diff metadata resolves when autoRunChecks is enabled
  useEffect(() => {
    if (!autoRunChecks || !resolvedWorkspaceId || !resolvedEnvId) return;
    if (initialDiff === undefined && !patch && !data.diffError) return;
    if (targetObject.objectName === `PR_${prNumber}` && !pr) return;
    if (autoRunKeyRef.current === autoRunKey) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || autoRunKeyRef.current === autoRunKey) return;
      autoRunKeyRef.current = autoRunKey;
      if (initialAtcResult === undefined) void runAtc();
      if (initialUnitResult === undefined && unitTestable) void runUnit();
    });
    return () => {
      cancelled = true;
    };
  }, [
    autoRunChecks,
    autoRunKey,
    data.diffError,
    initialAtcResult,
    initialDiff,
    initialUnitResult,
    patch,
    pr,
    prNumber,
    resolvedEnvId,
    resolvedWorkspaceId,
    runAtc,
    runUnit,
    targetObject.objectName,
    unitTestable,
  ]);

  const normalizedUnit = useMemo(
    () => (unitResult ? normalizeAbapUnitResult(unitResult, targetObject) : null),
    [targetObject, unitResult],
  );

  const targetMethodByTestKey = useMemo(() => {
    const out = new Map<string, string>();
    if (!normalizedUnit || !patch.trim()) return out;
    try {
      const files = parsePatchFiles(normalizeSapUnifiedDiffHunks(patch.trim())).flatMap(
        (group) => group.files,
      );
      for (const file of files) {
        const path = file.name || file.prevName || "";
        if (isSapTestClassPath(path)) continue;
        const anchors = extractAbapMethodAnchors({
          fileDiff: file,
          outlineNodes: outlineNodesByPath?.[path],
        });
        const matched = matchUnitTestsToMethods({ anchors, unitResult: normalizedUnit });
        for (const [key, methodName] of matched.targetMethodByTestKey) {
          out.set(key, methodName);
        }
      }
    } catch {
      return out;
    }
    return out;
  }, [normalizedUnit, outlineNodesByPath, patch]);

  const handleFixAtcWithAgent = useCallback(
    async (finding: MappedDiffAtcFinding) => {
      if (!host.agent.dispatchAction) return;
      await host.agent.dispatchAction(
        buildAtcFixActionEvent({
          scope: atcResult?.scope ?? {
            kind: "object",
            objectType: finding.finding.objectType || targetObject.objectType,
            objectName: finding.finding.objectName || targetObject.objectName,
          },
          findings: [finding.finding],
          variant: atcResult?.variant,
          environment: baseEnv,
        }),
      );
    },
    [atcResult?.scope, atcResult?.variant, baseEnv, host.agent, targetObject],
  );

  const handleFixUnitWithAgent = useCallback(
    async (method: NormalizedAbapUnitMethod) => {
      if (!host.agent.dispatchAction) return;
      await host.agent.dispatchAction(
        buildUnitFixActionEvent({
          objectType: method.objectType ?? targetObject.objectType,
          objectName: method.objectName ?? targetObject.objectName,
          failedMethods: [method],
          environment: baseEnv,
        }),
      );
    },
    [baseEnv, host.agent, targetObject],
  );

  const handleCreateTestsWithAgent = useCallback(async () => {
    if (!host.agent.dispatchAction) return;
    await host.agent.dispatchAction(
      buildCreateUnitTestsActionEvent({
        objectType: targetObject.objectType,
        objectName: targetObject.objectName,
        environment: baseEnv,
      }),
    );
  }, [baseEnv, host.agent, targetObject]);

  const handleFixRunWithAgent = useCallback(async () => {
    if (!host.agent.dispatchAction || !normalizedUnit) return;
    const diagnosticMessage =
      normalizedUnit.message && normalizedUnit.message !== normalizedUnit.warning
        ? normalizedUnit.message
        : null;
    const lines = [
      `Прогон ABAP Unit для ${targetObject.objectType} ${targetObject.objectName} завершился с ошибкой.`,
      ...(normalizedUnit.warning ? [`Предупреждение: ${normalizedUnit.warning}`] : []),
      ...(diagnosticMessage ? [`Сообщение: ${diagnosticMessage}`] : []),
      ...(normalizedUnit.details.length > 0
        ? ["Подробности:", ...normalizedUnit.details.map((item) => `- ${item}`)]
        : []),
      "Проверь причину, исправь проблему и повтори прогон ABAP Unit.",
    ];
    await host.agent.dispatchAction({
      kind: "custom",
      explicit: true,
      title: "Исправить ошибку прогона ABAP Unit",
      ...(baseEnv ? { environment: baseEnv } : {}),
      markdown: lines.join("\n"),
    });
  }, [baseEnv, host.agent, normalizedUnit, targetObject]);

  const handleFixPrWithAgent = useCallback(
    async (target: SapPullRequest) => {
      if (!host.agent.dispatchAction) return;
      await host.agent.dispatchAction({
        kind: "custom",
        explicit: true,
        title: `Исправить SAP PR #${target.number}`,
        environment: baseEnv,
        markdown: buildFixPrPrompt(target),
      });
    },
    [baseEnv, host.agent],
  );

  const handleFixPostAtcWithAgent = useCallback(
    async (
      target: SapPullRequest,
      findings: readonly SapAtcFinding[],
      postAtc: SapPostAtcResult,
    ) => {
      if (!host.agent.dispatchAction) return;
      await host.agent.dispatchAction({
        kind: "custom",
        explicit: true,
        title: `Исправить post-ATC для PR #${target.number}`,
        environment: baseEnv,
        markdown: buildPostAtcFixPrompt(target, findings, postAtc),
      });
    },
    [baseEnv, host.agent],
  );

  const handleOpenTransport = useCallback(
    (trkorr: string) => {
      const href = formatSapTransportUri(trkorr);
      if (host.navigation.openLink) {
        void host.navigation.openLink(href);
      }
    },
    [host.navigation],
  );

  const handleSubmitReview = useCallback(
    async (input: {
      readonly verdict: "approve" | "comment" | "request-changes";
      readonly body?: string | undefined;
    }) => {
      if (!pr) return;
      const submittedDrafts =
        useSapStore.getState().sapPrReviewDraftsByKey[prDraftKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS;
      // Server-side SapPrAgentWakeReactor owns waking on sap.pr.reviewSubmitted.
      await data.operations.submitReview({
        verdict: input.verdict,
        ...(input.body ? { body: input.body } : {}),
        ...(submittedDrafts.length > 0
          ? {
              comments: submittedDrafts.map((draft) => ({
                path: draft.path,
                line: draft.line,
                side: draft.side,
                body: draft.body,
              })),
            }
          : {}),
      });
      if (submittedDrafts.length > 0) {
        removeSapPrReviewDrafts(
          prDraftKey,
          submittedDrafts.map((draft) => draft.id),
        );
      }
      onActed?.("review");
    },
    [data.operations, onActed, pr, prDraftKey, removeSapPrReviewDrafts],
  );

  const handleSelectUnitMethodFromDiff = useCallback(
    (badge: MethodUnitBadgeSummary) => {
      setFocusedMethodName(badge.methodName);
      selectTab("tests");
    },
    [selectTab],
  );

  const handleOpenSourceLineFromTests = useCallback(
    (target: {
      readonly objectName?: string | undefined;
      readonly method: string;
      readonly line: number;
    }) => {
      setJumpTarget((prev) => ({
        objectName: target.objectName ?? targetObject.objectName,
        line: target.line,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      selectTab("code");
    },
    [selectTab, targetObject.objectName],
  );

  const passedTests = normalizedUnit?.summary.passed ?? 0;
  const totalTests = normalizedUnit?.summary.total ?? 0;
  const failedTests = normalizedUnit?.summary.failed ?? 0;
  const unitExplicitlyFailed = unitResult?.passed === false || (unitResult?.failureCount ?? 0) > 0;
  const failedBadgeCount =
    failedTests > 0 ? failedTests : unitExplicitlyFailed ? (unitResult?.failureCount ?? 0) : 0;
  const showCleanRunBanner =
    unitTestable &&
    !cleanBannerDismissed &&
    !effectiveAtcLoading &&
    !effectiveAtcError &&
    !effectiveUnitLoading &&
    !effectiveUnitError &&
    atcResult !== null &&
    (atcResult.summary?.total ?? atcResult.findings.length) === 0 &&
    normalizedUnit !== null &&
    normalizedUnit.testsFound &&
    !unitExplicitlyFailed &&
    !normalizedUnit.warning &&
    failedTests === 0 &&
    passedTests > 0;

  const showPublishButton =
    pr !== null && (pr.state === "open" || pr.state === "merging" || pr.state === "reconciling");
  const isPublishBusy =
    publishAction.pending || pr?.state === "merging" || pr?.state === "reconciling";
  const publishDisabledReason = !data.canOperate
    ? "Недостаточно прав для публикации"
    : isForeignLockBlocked
      ? "Объект заблокирован другим запросом"
      : hasSafetyBlock
        ? "Сначала выполните сверку с SAP"
        : pr?.blockedByPostAtc
          ? "Заблокировано замечаниями ATC в родительском PR"
          : pr?.stack?.membership?.blockedByParent
            ? "Ожидает публикации родительского PR"
            : undefined;
  const publishDisabled = Boolean(publishDisabledReason) || isPublishBusy;

  const menuItems: SapHostDropdownMenuItem[] = [
    {
      id: "open-thread",
      label: "Открыть в треде",
      icon: <MessageSquareIcon aria-hidden className="size-3.5" />,
      disabled: !linkedThreadId || !host.navigation.openThread,
      onSelect: () => {
        if (linkedThreadId && host.navigation.openThread) {
          host.navigation.openThread(linkedThreadId, resolvedEnvId ?? undefined);
        }
      },
    },
    {
      id: "compare-versions",
      label: "Сравнить версии",
      icon: <GitCompareArrowsIcon aria-hidden className="size-3.5" />,
      onSelect: () => {
        void handleOpenVersionCompare();
      },
    },
    {
      id: "reconcile",
      label: "Сверить с SAP",
      icon: <RefreshCwIcon aria-hidden className="size-3.5" />,
      disabled: !pr || !data.canOperate || reconcileAction.pending,
      onSelect: () => {
        void reconcileAction.run();
      },
    },
    ...(pr &&
    pr.state !== "closed" &&
    pr.state !== "merged" &&
    pr.state !== "checkpoint_pending" &&
    data.canOperate
      ? [
          {
            id: "close-pr",
            label: "Закрыть PR",
            icon: <XCircleIcon aria-hidden className="size-3.5" />,
            tone: "destructive" as const,
            separatorBefore: true,
            disabled: closeAction.pending,
            onSelect: () => {
              setCloseConfirmOpen(true);
            },
          },
        ]
      : []),
  ];

  const changedFilesCount =
    data.view?.metadata.changedFiles && data.view.metadata.changedFiles > 0
      ? data.view.metadata.changedFiles
      : countFilesInPatch(patch);
  const additions = data.view?.metadata.additions ?? 0;
  const deletions = data.view?.metadata.deletions ?? 0;
  const profileLabel = formatProfileLabelWithoutMandant(pr?.profileId, baseEnv);
  const updatedTime = formatSapPrTime(pr?.updatedAt || pr?.createdAt);
  const authorLabel = pr ? resolveActorDisplayName(pr.author) : "";
  const transportHref = transport ? formatSapTransportUri(transport) : undefined;

  const prChecks = visiblePrChecks(pr?.checks);
  const checksSummary = summarizePrChecks(pr?.checks);
  const reviewDecision = formatReviewDecisionLabel(pr?.reviewDecision);
  const atcTotal = atcResult ? (atcResult.summary?.total ?? atcResult.findings.length) : null;

  const showStaleBanner = pr !== null && !hasSafetyBlock && staleBannerState !== "none";
  const showRecoveryCardOnOverview =
    activeTab === "summary" &&
    pr !== null &&
    recovery !== null &&
    (pr.state === "needs_attention" || hasSafetyBlock);
  const showMergeBanner = pr !== null && !showStaleBanner && !showRecoveryCardOnOverview;
  const effectiveVersionCompare =
    versionCompare !== undefined ? versionCompare : versionCompareState;
  const showVersionCompareCard = versionCompareOpen || Boolean(versionCompare);

  const renderChecksContent = () => (
    <div className="flex min-w-0 flex-col gap-2 text-xs" data-slot="sap-pr-overview-checks">
      {prChecks.length === 0 && atcTotal === null && !normalizedUnit ? (
        <p className="text-muted-foreground text-xs">Проверки ещё не запускались.</p>
      ) : (
        <div className="flex flex-col divide-y divide-border/50">
          {prChecks.map((check, index) => {
            const name = formatCheckDisplayName(check);
            const isOk = check.status === "success";
            const isRunning = check.status === "running" || check.status === "pending";
            const isFailed = check.status === "failure" || check.status === "action-required";
            return (
              <div
                className="flex min-w-0 items-center justify-between gap-2 py-1.5"
                key={check.id ?? check.kind ?? check.name ?? index}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {isOk ? (
                    <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
                  ) : isRunning ? (
                    <LoaderCircleIcon
                      aria-hidden
                      className="size-3.5 shrink-0 sap-spinner text-info-foreground"
                    />
                  ) : isFailed ? (
                    <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
                  ) : (
                    <CircleIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate text-foreground">{name}</span>
                </span>
                <span
                  className={cn(
                    "shrink-0 text-2xs",
                    isOk
                      ? "text-success-foreground"
                      : isFailed
                        ? "text-error-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {isOk ? "Пройдено" : isRunning ? "Выполняется" : isFailed ? "Ошибка" : "Ожидает"}
                </span>
              </div>
            );
          })}

          {atcTotal !== null || effectiveAtcLoading ? (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => selectTab("code")}
              type="button"
            >
              <span className="text-foreground">ATC</span>
              <span
                className={cn(
                  "font-mono text-2xs tabular-nums",
                  atcTotal !== null && atcTotal > 0
                    ? "text-warning-foreground"
                    : "text-muted-foreground",
                )}
              >
                {effectiveAtcLoading ? "Запуск…" : atcTotal === 0 ? "0 замечаний" : `${atcTotal}`}
              </span>
            </button>
          ) : null}

          {normalizedUnit !== null || effectiveUnitLoading ? (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => selectTab("tests")}
              type="button"
            >
              <span className="text-foreground">ABAP Unit</span>
              <span
                className={cn(
                  "font-mono text-2xs tabular-nums",
                  failedBadgeCount > 0 || unitExplicitlyFailed
                    ? "text-error-foreground"
                    : totalTests > 0
                      ? "text-success-foreground"
                      : "text-muted-foreground",
                )}
              >
                {effectiveUnitLoading
                  ? "Запуск…"
                  : totalTests > 0
                    ? `${passedTests}/${totalTests}`
                    : "Нет тестов"}
              </span>
            </button>
          ) : null}
        </div>
      )}

      {pr && data.canOperate ? (
        <div className="pt-0.5">
          <SapButton
            actionStatus={recheckAction.status}
            data-slot="sap-pr-overview-recheck"
            onClick={() => void recheckAction.run()}
            pending={recheckAction.pending}
            pendingLabel="Проверяем…"
            size="xs"
            variant="outline"
          >
            <RefreshCwIcon aria-hidden className="size-3" />
            <span>Перепроверить</span>
          </SapButton>
        </div>
      ) : null}
    </div>
  );

  const renderMetaRail = () => (
    <aside
      aria-label="Метаданные SAP PR"
      className="hidden min-w-0 flex-col gap-4 border-border/60 border-l p-4 @[64rem]/pr-workspace:sticky @[64rem]/pr-workspace:top-0 @[64rem]/pr-workspace:flex @[64rem]/pr-workspace:self-start"
      data-slot="sap-pr-overview-meta-column"
    >
      <section className="flex flex-col gap-2">
        <h3 className="font-medium text-muted-foreground text-xs">Контур и транспорт</h3>
        <div className="flex flex-col gap-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Контур</span>
            <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">Профиль</span>
            <span className="truncate font-mono text-2xs text-foreground">{profileLabel}</span>
          </div>
          {transport && transportHref ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Транспорт</span>
              <a
                className="font-mono text-2xs text-foreground tabular-nums hover:underline"
                href={transportHref}
                onClick={(event) => {
                  if (host.navigation.openLink) {
                    event.preventDefault();
                    void host.navigation.openLink(transportHref);
                  }
                }}
              >
                {transport}
              </a>
            </div>
          ) : null}
        </div>
      </section>

      <div className="h-px bg-border/60" />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-muted-foreground text-xs">Проверки</h3>
          {checksSummary.total > 0 ? (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {`${checksSummary.completed}/${checksSummary.total}`}
            </span>
          ) : null}
        </div>
        {renderChecksContent()}
      </section>

      <div className="h-px bg-border/60" />

      <section className="flex flex-col gap-2" data-slot="sap-pr-overview-review">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-muted-foreground text-xs">Ревью</h3>
          <SapBadge size="sm" variant={reviewDecision.variant}>
            {reviewDecision.label}
          </SapBadge>
        </div>
        {pr && pr.state !== "closed" ? (
          <SapPrReviewPopover
            disabled={!data.canOperate}
            hasOwnerThread={hasOwnerThread}
            onRemoveDraft={(draftId) => removeSapPrReviewDraft(prDraftKey, draftId)}
            onSubmitReview={handleSubmitReview}
            pendingDrafts={pendingReviewDrafts}
            trigger={
              <SapButton disabled={!data.canOperate} size="xs" variant="outline">
                <MessageSquareTextIcon aria-hidden className="size-3.5" />
                <span>
                  {pendingDraftCount > 0
                    ? `Оставить ревью (${pendingDraftCount})`
                    : "Оставить ревью"}
                </span>
              </SapButton>
            }
          />
        ) : null}
      </section>
    </aside>
  );

  const renderUnavailableState = () => {
    if (showWorkspaceSkeleton) {
      return (
        <div className="p-3" data-slot="sap-pr-workspace-skeleton">
          <SapPrListSkeleton count={3} label="Загрузка SAP PR" />
        </div>
      );
    }
    if (!data.loading && !data.isConnected) {
      return (
        <SapEmptyState
          action={
            <SapButton
              onClick={() => void retryHydrateAction.run()}
              pending={retryHydrateAction.pending}
              pendingLabel="Подключение…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          description="Проверьте подключение к серверу SAP ADE и повторите загрузку."
          title="Нет подключения к SAP ADE"
        />
      );
    }
    if (!data.loading && !pr) {
      return (
        <SapEmptyState
          action={
            <SapButton
              onClick={() => void retryHydrateAction.run()}
              pending={retryHydrateAction.pending}
              pendingLabel="Загрузка…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          description={`Не удалось загрузить данные SAP PR #${prNumber}.`}
          title="PR не найден"
        />
      );
    }
    return null;
  };

  return (
    <div
      className={cn(
        "@container/pr-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        className,
      )}
      data-slot="sap-pr-workspace"
    >
      {/* Zone A: Single-Row Subheader (h-10, no wrap) */}
      <header
        className="@container/pr-header flex h-10 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2 border-border/60 border-b px-3"
        data-slot="sap-pr-zone-a"
      >
        <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
          {onBack ? (
            <SapIconButton
              aria-label="Назад к списку PR"
              className="shrink-0"
              icon={ArrowLeftIcon}
              label="Назад к списку PR"
              onClick={onBack}
              size="icon-sm"
            />
          ) : null}
          <SapLogoIcon className="size-4 shrink-0 text-muted-foreground" />
          <span
            className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums"
            data-slot="sap-pr-number"
          >
            {`#${prNumber}`}
          </span>
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          {pr ? <SapPrHeaderProgressBadge job={activeJob} pr={pr} variant="header" /> : null}

          {showPublishButton ? (
            publishDisabledReason ? (
              <SapTooltip label={publishDisabledReason}>
                <span className="inline-flex">
                  <SapButton
                    data-slot="sap-pr-publish-button"
                    disabled
                    pending={isPublishBusy}
                    pendingLabel={pr?.state === "reconciling" ? "Сверка…" : "Публикация…"}
                    size="xs"
                    variant="default"
                  >
                    <span className="hidden @[30rem]/pr-header:inline">Опубликовать в SAP</span>
                    <span className="@[30rem]/pr-header:hidden">Опубликовать</span>
                  </SapButton>
                </span>
              </SapTooltip>
            ) : (
              <SapButton
                actionStatus={publishAction.status}
                data-slot="sap-pr-publish-button"
                disabled={publishDisabled}
                onClick={() => void publishAction.run()}
                pending={isPublishBusy}
                pendingLabel={pr?.state === "reconciling" ? "Сверка…" : "Публикация…"}
                size="xs"
                variant="default"
              >
                <span className="hidden @[30rem]/pr-header:inline">Опубликовать в SAP</span>
                <span className="@[30rem]/pr-header:hidden">Опубликовать</span>
              </SapButton>
            )
          ) : null}

          <host.controls.DropdownMenu
            align="end"
            data-slot="sap-pr-overflow-menu"
            items={menuItems}
            side="bottom"
            trigger={
              <SapIconButton
                aria-label="Действия с PR"
                className="shrink-0"
                data-slot="sap-pr-overflow-trigger"
                icon={MoreHorizontalIcon}
                label="Действия с PR"
                size="icon-sm"
              />
            }
          />
        </div>
      </header>

      {closeConfirmOpen && pr ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-error-surface px-3 py-2 text-xs"
          data-slot="sap-pr-close-confirm"
          role="alert"
        >
          <span className="min-w-0 text-error-foreground">
            {`Закрыть PR #${pr.number} без публикации в SAP?`}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <SapButton
              data-slot="sap-pr-close-confirm-submit"
              onClick={() => void closeAction.run()}
              pending={closeAction.pending}
              pendingLabel="Закрытие…"
              size="xs"
              variant="destructive"
            >
              Подтвердить закрытие
            </SapButton>
            <SapButton
              disabled={closeAction.pending}
              onClick={() => setCloseConfirmOpen(false)}
              size="xs"
              variant="ghost"
            >
              Отмена
            </SapButton>
          </div>
        </div>
      ) : null}

      {/* Zone B: Header Body */}
      <div
        className="flex min-w-0 shrink-0 flex-col gap-1 border-border/60 border-b px-3 py-2"
        data-slot="sap-pr-zone-b"
      >
        <h2 className="line-clamp-2 min-w-0 font-semibold text-foreground text-sm leading-snug">
          {pr?.title ?? `SAP PR #${prNumber}`}
        </h2>
        <div
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-2xs text-muted-foreground"
          data-slot="sap-pr-meta-row"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
            {authorLabel ? <span className="truncate">{authorLabel}</span> : null}
            {updatedTime ? <span className="tabular-nums">{updatedTime}</span> : null}
            <span className="font-mono">{profileLabel}</span>
            {transport && transportHref ? (
              <a
                className="font-mono text-foreground tabular-nums hover:underline"
                data-slot="sap-pr-header-transport-link"
                href={transportHref}
                onClick={(event) => {
                  if (host.navigation.openLink) {
                    event.preventDefault();
                    void host.navigation.openLink(transportHref);
                  }
                }}
              >
                {transport}
              </a>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-x-3 font-mono tabular-nums">
            <span>{formatFilesCountRu(changedFilesCount)}</span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[var(--color-diff-addition-foreground)]">{`+${additions}`}</span>
              <span className="text-muted-foreground">/</span>
              <span className="text-[var(--color-diff-deletion-foreground)]">{`-${deletions}`}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Zone C: Single Active Status / Recovery Banner Strip */}
      {showStaleBanner || showMergeBanner ? (
        <div className="shrink-0" data-slot="sap-pr-zone-c">
          {showStaleBanner && pr ? (
            <div className="border-border/60 border-b px-3 py-2">
              <SapPrStaleBanner
                foreignLockDetails={foreignLockDetails}
                onResolveInThread={
                  host.agent.dispatchAction ? () => handleFixPrWithAgent(pr) : undefined
                }
                onSync={async () => {
                  await data.operations.syncBaseline();
                  onActed?.("sync");
                }}
                state={staleBannerState === "foreign-lock" ? "foreign-lock" : "sync-conflict"}
              />
            </div>
          ) : showMergeBanner && pr ? (
            <SapPrMergeStatusBanner
              activeJob={activeJob}
              onAcceptSapState={
                data.canOperate
                  ? async () => {
                      await data.operations.acceptSapState();
                    }
                  : undefined
              }
              onDetachDependency={
                data.canOperate
                  ? async () => {
                      await data.operations.detachDependency();
                    }
                  : undefined
              }
              onFixPostAtcWithAgent={
                host.agent.dispatchAction ? handleFixPostAtcWithAgent : undefined
              }
              onFixWithAgent={host.agent.dispatchAction ? handleFixPrWithAgent : undefined}
              onOpenAtcFinding={onOpenAtcFinding}
              onOpenParentPr={onOpenParentPr}
              onOpenTransport={handleOpenTransport}
              onPostAtcRerun={
                data.canOperate
                  ? async (_target, variant) => {
                      const result = await data.operations.rerunPostAtc(variant);
                      return { pr: result.pullRequest ?? result.pr };
                    }
                  : undefined
              }
              onRebindDependency={
                data.canOperate
                  ? async () => {
                      await data.operations.rebindDependency();
                    }
                  : undefined
              }
              onRecheck={
                data.canOperate
                  ? async () => {
                      await data.operations.recheck();
                    }
                  : undefined
              }
              onReconcile={
                data.canOperate
                  ? async () => {
                      await data.operations.reconcile();
                      onActed?.("reconcile");
                    }
                  : undefined
              }
              onResumeMerge={
                data.canOperate
                  ? async () => {
                      await data.operations.resumeMerge();
                    }
                  : undefined
              }
              pr={pr}
            />
          ) : null}
        </div>
      ) : null}

      {/* Zone D: Tab Navigation + Panels */}
      <nav
        aria-label="Навигация SAP PR"
        className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-border/60 border-b px-3 py-1"
        data-slot="sap-pr-workspace-tabs"
      >
        <div
          aria-label="Разделы SAP PR"
          className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
          role="tablist"
        >
          {(
            [
              { id: "summary", label: "Обзор" },
              { id: "code", label: "Код" },
              { id: "commits", label: "Коммиты" },
            ] as const
          ).map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                aria-selected={active}
                className={cn(
                  "shrink-0 cursor-pointer rounded-md px-2.5 py-1 font-medium text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
                data-slot={`sap-pr-tab-${item.id}`}
                key={item.id}
                onClick={() => selectTab(item.id)}
                role="tab"
                type="button"
              >
                {item.label}
              </button>
            );
          })}

          <button
            aria-selected={activeTab === "tests"}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-medium text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              activeTab === "tests"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
            data-slot="sap-pr-tab-tests"
            onClick={() => selectTab("tests")}
            role="tab"
            type="button"
          >
            <span className="hidden @[440px]:inline">
              {totalTests > 0 ? `Тесты ${passedTests}/${totalTests}` : "Тесты"}
            </span>
            <span className="@[440px]:hidden">Тесты</span>
            {failedBadgeCount > 0 || unitExplicitlyFailed ? (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-error-surface px-1 font-mono font-semibold text-3xs text-error-foreground leading-none"
                data-slot="sap-pr-tab-tests-failed-badge"
              >
                {failedBadgeCount > 0 ? `×${failedBadgeCount}` : "×"}
              </span>
            ) : null}
          </button>
        </div>

        {pr && pr.state !== "closed" ? (
          <SapPrReviewPopover
            disabled={!data.canOperate}
            hasOwnerThread={hasOwnerThread}
            onOpenChange={setReviewPopoverOpen}
            onRemoveDraft={(draftId) => removeSapPrReviewDraft(prDraftKey, draftId)}
            onSubmitReview={handleSubmitReview}
            open={reviewPopoverOpen}
            pendingDrafts={pendingReviewDrafts}
            trigger={
              <SapButton
                aria-label={pendingDraftCount > 0 ? `Ревью (${pendingDraftCount})` : "Ревью"}
                className="shrink-0"
                data-slot="sap-pr-review-trigger"
                disabled={!data.canOperate}
                size="xs"
                variant={pendingDraftCount > 0 ? "secondary" : "outline"}
              >
                <MessageSquareTextIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="hidden tabular-nums @[26rem]/pr-workspace:inline">
                  {pendingDraftCount > 0 ? `Ревью (${pendingDraftCount})` : "Ревью"}
                </span>
                {pendingDraftCount > 0 ? (
                  <span
                    className="font-mono text-2xs tabular-nums @[26rem]/pr-workspace:hidden"
                    data-slot="sap-pr-review-draft-count"
                  >
                    {pendingDraftCount}
                  </span>
                ) : null}
              </SapButton>
            }
          />
        ) : null}
      </nav>

      {!pr && initialDiff === undefined ? (
        <div className="min-h-0 flex-1 overflow-y-auto">{renderUnavailableState()}</div>
      ) : null}

      {activeTab === "summary" && (pr || initialDiff !== undefined) ? (
        <div
          className="min-h-0 min-w-0 flex-1 overflow-y-auto"
          data-slot="sap-pr-summary-tab"
          role="tabpanel"
        >
          <div className="flex min-w-0 flex-col gap-3 p-3 @[64rem]/pr-workspace:grid @[64rem]/pr-workspace:grid-cols-[minmax(0,1fr)_320px] @[64rem]/pr-workspace:gap-0 @[64rem]/pr-workspace:p-0">
            <div className="flex min-w-0 flex-col gap-3 @[64rem]/pr-workspace:gap-4 @[64rem]/pr-workspace:p-4">
              <section className="flex min-w-0 flex-col gap-1" data-slot="sap-pr-description">
                <h3 className="font-medium text-muted-foreground text-xs">Описание</h3>
                {pr?.body?.trim() ? (
                  <SapMarkdown
                    className="text-xs text-foreground leading-relaxed"
                    data-slot="sap-pr-description-body"
                    text={pr.body}
                  />
                ) : (
                  <p className="text-muted-foreground text-xs">Описание не указано.</p>
                )}
              </section>

              {/* Narrow-panel collapsible checks section */}
              <section className="flex min-w-0 flex-col @[64rem]/pr-workspace:hidden">
                <SapCollapsibleSectionHeader
                  accessory={
                    checksSummary.total > 0
                      ? `${checksSummary.completed}/${checksSummary.total}`
                      : undefined
                  }
                  data-slot="sap-pr-narrow-checks-toggle"
                  expanded={checksSectionOpen}
                  onToggle={() => setChecksSectionOpen((prev) => !prev)}
                  title="Проверки"
                />
                {checksSectionOpen ? <div className="pt-1.5">{renderChecksContent()}</div> : null}
              </section>

              {showRecoveryCardOnOverview && pr && recovery ? (
                <SapPrRecoveryCard
                  conflictReason={
                    (pr.reconcileReport ?? pr.lastReconcile)?.conflictReason ??
                    (pr.mergeJob ?? pr.lastMergeJob)?.errorCode ??
                    undefined
                  }
                  environment={baseEnv}
                  fatalUnsupported={recovery.kind === "fatal_unsupported"}
                  onAcceptSapState={
                    data.canOperate
                      ? async () => {
                          await data.operations.acceptSapState();
                        }
                      : undefined
                  }
                  onReconcile={
                    data.canOperate
                      ? async () => {
                          await data.operations.reconcile();
                          onActed?.("reconcile");
                        }
                      : undefined
                  }
                  onResume={
                    data.canOperate && recovery.canResume
                      ? async () => {
                          await data.operations.resumeMerge();
                        }
                      : undefined
                  }
                  outcome={(pr.reconcileReport ?? pr.lastReconcile)?.outcome}
                  pendingTransportCreate={pr.pendingTransportCreate}
                  recordedCount={recovery.recordedCount}
                  recoveryBlock={recovery.activeRecoveryBlock}
                  remainingCount={recovery.remainingCount}
                  sourceSystem={profileLabel}
                  steps={buildRecoverySteps(recovery)}
                  transportHint={recovery.hint}
                  unknownCount={recovery.unknownCount}
                />
              ) : null}

              {showVersionCompareCard && effectiveVersionCompare ? (
                <div className="relative min-w-0" data-slot="sap-pr-version-compare-wrapper">
                  <SapPrVersionCompareCard {...effectiveVersionCompare} />
                  {versionCompare === undefined ? (
                    <SapIconButton
                      aria-label="Скрыть сравнение версий"
                      className="absolute right-2 top-2"
                      icon={XIcon}
                      label="Скрыть сравнение версий"
                      onClick={() => setVersionCompareOpen(false)}
                      size="icon-sm"
                    />
                  ) : null}
                </div>
              ) : null}

              {data.activityError ? (
                <SapAlert size="compact" title="Не удалось загрузить активность" tone="danger">
                  {data.activityError}
                </SapAlert>
              ) : null}

              <SapPrActivityComments
                comments={data.view?.comments ?? []}
                onSubmitComment={
                  pr
                    ? async (input) => {
                        await data.operations.addComment(input.body);
                      }
                    : undefined
                }
              />
            </div>

            {renderMetaRail()}
          </div>
        </div>
      ) : null}

      {activeTab === "code" && (pr || initialDiff !== undefined) ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrCodeTab
            atcError={effectiveAtcError}
            atcLoading={effectiveAtcLoading}
            atcResult={atcResult}
            commitOid={selectedCommitOid}
            commits={data.view?.commits ?? []}
            diffScopeKey={prDraftKey}
            error={data.diffError}
            FileDiffComponent={FileDiffComponent}
            hideTestFiles={hideTestFiles}
            jumpTarget={jumpTarget}
            loading={initialDiff === undefined ? data.diffLoading : false}
            onAddReviewDraft={
              pr
                ? (input) => {
                    addSapPrReviewDraft(prDraftKey, input);
                  }
                : undefined
            }
            onClearCommitFilter={() => setSelectedCommitOid(null)}
            onDeleteInlineComment={
              data.operations.deleteInlineComment
                ? async (input) => {
                    await data.operations.deleteInlineComment!(input);
                  }
                : onDeleteInlineComment
            }
            onDismissAtcError={() => setAtcErrorDismissed(true)}
            onDismissCleanRunBanner={() => setCleanBannerDismissed(true)}
            onFixAtcWithAgent={handleFixAtcWithAgent}
            onHideTestFilesChange={setHideTestFiles}
            onLoadDiffFileContents={
              pr
                ? (params) =>
                    data.operations.loadDiffFileContents({
                      path: params.path,
                      ...(params.commitOid ? { commitOid: params.commitOid } : {}),
                    })
                : undefined
            }
            onRemoveReviewDraft={
              pr ? (draftId) => removeSapPrReviewDraft(prDraftKey, draftId) : undefined
            }
            onReplyThread={
              pr
                ? async (input) => {
                    await data.operations.replyThread({
                      reviewThreadId: input.threadId,
                      body: input.body,
                    });
                  }
                : undefined
            }
            onResolveThread={
              pr
                ? async (input) => {
                    await data.operations.resolveThread({
                      reviewThreadId: input.threadId,
                      resolved: input.resolved,
                    });
                  }
                : undefined
            }
            onRetryAtc={runAtc}
            onRetryDiff={() => void data.refreshDiff()}
            onSelectCommitOid={(oid) => setSelectedCommitOid(oid)}
            onSelectUnitMethod={handleSelectUnitMethodFromDiff}
            onUpdateInlineComment={
              data.operations.updateInlineComment
                ? async (input) => {
                    await data.operations.updateInlineComment!(input);
                  }
                : onUpdateInlineComment
            }
            onUpdateReviewDraft={
              pr ? (input) => updateSapPrReviewDraft(prDraftKey, input.id, input.body) : undefined
            }
            outlineNodesByPath={outlineNodesByPath}
            patch={patch}
            pendingReviewComments={pendingReviewDrafts}
            reviewThreads={data.view?.reviewThreads ?? []}
            showCleanRunBanner={showCleanRunBanner}
            unitResult={unitResult}
          />
        </div>
      ) : null}

      {activeTab === "commits" && (pr || initialDiff !== undefined) ? (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" role="tabpanel">
          <SapPrCommitsTab
            commits={data.view?.commits ?? []}
            loading={data.loading}
            onSelectCommitDiff={(commit) => {
              setSelectedCommitOid(commit.oid);
              selectTab("code");
            }}
            selectedCommitOid={selectedCommitOid}
          />
        </div>
      ) : null}

      {activeTab === "tests" && (pr || initialDiff !== undefined) ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrTestsTab
            baseEnv={baseEnv}
            error={effectiveUnitError}
            focusedMethodName={focusedMethodName}
            loading={effectiveUnitLoading}
            objectName={targetObject.objectName}
            objectType={targetObject.objectType}
            onCreateTestsWithAgent={handleCreateTestsWithAgent}
            onDismissCleanRunBanner={() => setCleanBannerDismissed(true)}
            onDismissError={() => setUnitErrorDismissed(true)}
            onFixRunWithAgent={handleFixRunWithAgent}
            onFixWithAgent={handleFixUnitWithAgent}
            onOpenSourceLine={handleOpenSourceLineFromTests}
            onRerunTest={() => runUnit()}
            onRunAll={runUnit}
            progress={unitProgressOverride}
            showCleanRunBanner={showCleanRunBanner}
            targetMethodByTestKey={targetMethodByTestKey}
            unitResult={unitResult}
            unitSupported={unitTestable}
          />
        </div>
      ) : null}
    </div>
  );
}
