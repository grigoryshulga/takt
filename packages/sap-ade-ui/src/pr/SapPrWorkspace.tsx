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
import type { SapApiClient } from "../core/sapApiClient";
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
  parseSapDiffObjectLabel,
  parseSapPatchFiles,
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

const filesCountRu = (n: number) => {
  const a = Math.abs(Math.trunc(n));
  const m100 = a % 100;
  const m10 = a % 10;
  return m100 >= 11 && m100 <= 14
    ? `${a} файлов`
    : m10 === 1
      ? `${a} файл`
      : m10 >= 2 && m10 <= 4
        ? `${a} файла`
        : `${a} файлов`;
};

const cleanProfileLabel = (profileId: string | undefined, baseEnv: "DEV" | "TEST" | "PRD") =>
  profileId
    ?.trim()
    .replace(/\s*\/\s*\d{3}\b/g, "")
    .replace(/\s*\(\d{3}\)/g, "")
    .replace(/\bQAS\b/gi, "TEST")
    .trim() || baseEnv;

const reviewBadgeOf = (
  decision: string | undefined,
): { label: string; variant: "success" | "warning" | "secondary" } => {
  const d = (decision ?? "").trim().toLowerCase();
  if (d === "approve" || d === "approved") return { label: "Одобрено", variant: "success" };
  if (d === "request-changes" || d === "changes_requested")
    return { label: "Требует правок", variant: "warning" };
  return { label: "Ожидает ревью", variant: "secondary" };
};

function stepLabel(step: Readonly<Record<string, unknown>>, idx: number): string {
  for (const k of ["label", "title", "summary", "operation"]) {
    if (typeof step[k] === "string" && step[k].trim())
      return humanizeLimuMethodText(step[k].trim()).replace(/\s*[·•]\s*/g, " ");
  }
  const parts = [step.kind, step.target ?? step.objectName].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return humanizeLimuMethodText(parts.join(" ")).replace(/\s*[·•]\s*/g, " ") || `Шаг ${idx + 1}`;
}

function buildRecoverySteps(
  recovery: ReturnType<typeof deriveRecoveryPresentation>,
): readonly SapPrRecoveryStepItem[] {
  const items: SapPrRecoveryStepItem[] = [
    ...recovery.recordedItems.map((s, i) => ({
      id: typeof s.id === "string" ? s.id : `rec-${i}`,
      label: stepLabel(s, i),
      status: "recorded" as const,
    })),
    ...recovery.remainingItems.map((s, i) => ({
      id: typeof s.id === "string" ? s.id : `rem-${i}`,
      label: stepLabel(s, recovery.recordedItems.length + i),
      status: recovery.kind === "conflict" ? ("conflict" as const) : ("remaining" as const),
    })),
  ];
  if (recovery.unknownCount > 0 && !items.some((i) => i.status === "unknown")) {
    items.push({
      id: "unknown-outcome",
      label: `Неподтверждённые шаги (${recovery.unknownCount})`,
      status: "unknown",
    });
  }
  return items;
}

function extractVersionLines(patch: string, max = 60): SapPrVersionDiffLine[] {
  const out: SapPrVersionDiffLine[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (out.length >= max) break;
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (line.startsWith("diff --git") || line.startsWith("---") || line.startsWith("+++")) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;
    const kind = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "del"
        : line.startsWith(" ")
          ? "context"
          : null;
    if (kind) out.push({ id: `l-${out.length}`, kind, text: line.slice(1) });
  }
  return out;
}

function useAbortableCheck<T>(
  initial: T | null | undefined,
  envId: string | null | undefined,
  workspaceId: string,
  fallbackError: string,
  onStart: () => void,
) {
  const host = useSapHost();
  const [result, setResult] = useState<T | null>(initial ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight check RPC on unmount
  useEffect(
    () => () => {
      seqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  const run = useCallback(
    async (exec: (client: SapApiClient, signal: AbortSignal) => Promise<T>) => {
      if (!envId || !workspaceId) return;
      const conn = host.environment.readConnection(envId);
      if (!conn) {
        setDismissed(false);
        setError("Подключение к серверу SAP ADE недоступно.");
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      setDismissed(false);
      onStart();
      try {
        const res = await exec(host.environment.createClient(conn), ctrl.signal);
        if (!ctrl.signal.aborted && seqRef.current === seq) setResult(res);
      } catch (e) {
        if (!ctrl.signal.aborted && seqRef.current === seq) {
          setError(e instanceof Error && e.message.trim() ? e.message.trim() : fallbackError);
        }
      } finally {
        if (seqRef.current === seq) {
          abortRef.current = null;
          setLoading(false);
        }
      }
    },
    [envId, fallbackError, host.environment, onStart, workspaceId],
  );

  return { result, loading, error, dismissed, dismiss: () => setDismissed(true), run };
}

export function SapPrWorkspace(props: SapPrWorkspaceProps) {
  const host = useSapHost();
  const scopeKey = `${props.environmentId ?? host.environment.environmentId ?? ""}:${props.repository}#${props.prNumber}`;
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
  const [cleanBannerDismissed, setCleanBannerDismissed] = useState(false);

  const versionAbortRef = useRef<AbortController | null>(null);
  const versionSeqRef = useRef(0);
  const lastDiffKeyRef = useRef<string | null>(null);
  const autoRunKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight version compare RPC on unmount
  useEffect(
    () => () => {
      versionSeqRef.current += 1;
      versionAbortRef.current?.abort();
      versionAbortRef.current = null;
    },
    [],
  );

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
  const pendingDrafts = useSapStore(
    (s) => s.sapPrReviewDraftsByKey[prDraftKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS,
  );
  const addDraft = useSapStore((s) => s.addSapPrReviewDraft);
  const updateDraft = useSapStore((s) => s.updateSapPrReviewDraft);
  const removeDraft = useSapStore((s) => s.removeSapPrReviewDraft);
  const removeDrafts = useSapStore((s) => s.removeSapPrReviewDrafts);

  const resolvedWsId = workspaceId ?? pr?.workspaceId ?? "";
  const patch = (initialDiff !== undefined ? initialDiff : data.diff)?.patch ?? "";
  const parsedFiles = useMemo(() => parseSapPatchFiles(patch), [patch]);
  const baseEnv = formatSapPrEnv(pr?.baseEnv);
  const transport = pr ? resolvePrTransportCode(pr, activeJob) : undefined;
  const linkedThreadId = threadId ?? pr?.ownerThreadId ?? undefined;
  const hasOwnerThread = Boolean(linkedThreadId?.trim());

  const showWorkspaceSkeleton = useDelayedLoading(data.loading && !pr, {
    delayMs: 150,
    minVisibleMs: 250,
  });
  const recovery = useMemo(
    () => (pr ? deriveRecoveryPresentation(pr, activeJob) : null),
    [activeJob, pr],
  );
  const staleState = data.view?.staleBannerState ?? "none";
  const foreignLockDetails = useMemo(
    () =>
      pr && staleState === "foreign-lock" ? resolveSapPrForeignLockDetails(pr, activeJob) : [],
    [activeJob, pr, staleState],
  );
  const isForeignLock = staleState === "foreign-lock";
  const hasSafetyBlock = recovery?.hasSafetyBlock === true;

  const targetObject = useMemo(() => {
    for (const f of parsedFiles) {
      const p = parseSapDiffObjectLabel(f.name || f.prevName || "");
      if (p.kind === "sap-object" && !p.part)
        return { objectType: p.objectType, objectName: p.name };
    }
    const first = parsedFiles[0]
      ? parseSapDiffObjectLabel(parsedFiles[0].name || parsedFiles[0].prevName || "")
      : null;
    if (first?.kind === "sap-object")
      return { objectType: first.objectType, objectName: first.name };
    const touched = pr?.commits.flatMap((c) => c.touchedObjects ?? [])[0];
    return {
      objectType: touched?.objectType || "CLAS",
      objectName: touched?.objectName || `PR_${prNumber}`,
    };
  }, [parsedFiles, pr?.commits, prNumber]);

  const unitRpcType = unitObjectRpcType(targetObject.objectType);
  const unitTestable = unitRpcType !== null;
  const resetCleanBanner = useCallback(() => setCleanBannerDismissed(false), []);
  const atc = useAbortableCheck<SapAtcCheckResult>(
    initialAtcResult,
    resolvedEnvId,
    resolvedWsId,
    "Ошибка запуска ATC в SAP.",
    resetCleanBanner,
  );
  const unit = useAbortableCheck<SapUnitRunResult>(
    initialUnitResult,
    resolvedEnvId,
    resolvedWsId,
    "Ошибка запуска ABAP Unit в SAP.",
    resetCleanBanner,
  );

  const effAtcLoading = atcLoadingOverride ?? atc.loading;
  const effAtcError = atc.dismissed
    ? null
    : atcErrorOverride !== undefined
      ? atcErrorOverride
      : atc.error;
  const effUnitLoading = unitLoadingOverride ?? unit.loading;
  const effUnitError = unit.dismissed
    ? null
    : unitErrorOverride !== undefined
      ? unitErrorOverride
      : unit.error;

  const selectTab = useCallback(
    (next: SapPrWorkspaceTab) => {
      setActiveTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );

  const runAtc = useCallback(
    () =>
      atc.run((client, signal) =>
        requestAtcCheck(
          client,
          {
            workspaceId: resolvedWsId,
            scopeKind: "object",
            objectType: targetObject.objectType,
            objectName: targetObject.objectName,
            profileId: pr?.profileId,
          },
          { signal, threadId },
        ),
      ),
    [atc, pr?.profileId, resolvedWsId, targetObject, threadId],
  );

  const runUnit = useCallback(
    () =>
      unitRpcType
        ? unit.run((client, signal) =>
            client.request(
              "sap.unit.run",
              {
                workspaceId: resolvedWsId,
                type: unitRpcType,
                name: targetObject.objectName,
                runMode: "A",
              },
              {
                signal,
                timeoutMs: 120_000,
                caller: {
                  surface: "panel",
                  contributionId: "sap",
                  workspaceId: resolvedWsId,
                  ...(threadId ? { threadId } : {}),
                },
              },
            ),
          )
        : Promise.resolve(),
    [resolvedWsId, targetObject.objectName, threadId, unit, unitRpcType],
  );

  const { refreshDiff } = data;
  const diffKey = `${resolvedEnvId ?? ""}:${repository}#${prNumber}@${selectedCommitOid ?? "head"}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches PR diff once per PR/commit scope in live RPC mode
  useEffect(() => {
    if (
      initialDiff !== undefined ||
      !pr ||
      data.diff ||
      data.diffLoading ||
      data.diffError ||
      lastDiffKeyRef.current === diffKey
    )
      return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled && lastDiffKeyRef.current !== diffKey) {
        lastDiffKeyRef.current = diffKey;
        void refreshDiff();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [data.diff, data.diffError, data.diffLoading, diffKey, initialDiff, pr, refreshDiff]);

  const autoRunKey = `${resolvedEnvId ?? ""}:${resolvedWsId}:${targetObject.objectType}:${targetObject.objectName}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers independent ATC and ABAP Unit checks once per target object
  useEffect(() => {
    if (
      !autoRunChecks ||
      !resolvedWsId ||
      !resolvedEnvId ||
      (initialDiff === undefined && !patch && !data.diffError)
    )
      return;
    if (
      (targetObject.objectName === `PR_${prNumber}` && !pr) ||
      autoRunKeyRef.current === autoRunKey
    )
      return;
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
    resolvedWsId,
    runAtc,
    runUnit,
    targetObject.objectName,
    unitTestable,
  ]);

  const publishAction = useAsyncAction(async () => {
    if (
      !pr ||
      !data.canOperate ||
      isForeignLock ||
      hasSafetyBlock ||
      pr.blockedByPostAtc ||
      pr.stack?.membership?.blockedByParent ||
      pr.state !== "open"
    )
      return;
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
    if (pr && data.canOperate) await data.operations.recheck();
  });
  const retryHydrateAction = useAsyncAction(
    async () =>
      void (await data.operations.hydrate({ force: true, repository, prNumber, workspaceId })),
  );

  const handleOpenVersionCompare = useCallback(async () => {
    selectTab("summary");
    setVersionCompareOpen(true);
    if (versionCompare !== undefined) return;
    if (!pr || pr.commits.length < 2) {
      setVersionCompareState({
        fromLabel: pr?.commits[0]?.oid.slice(0, 7) ?? "base",
        toLabel: pr?.headCommitOid?.slice(0, 7) ?? "head",
        systemLabel: baseEnv,
        errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
      });
      return;
    }
    const sorted = [...pr.commits].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const fromLabel = sorted[sorted.length - 2]!.oid.slice(0, 7);
    const latest = sorted[sorted.length - 1]!;
    const toLabel = latest.oid.slice(0, 7);
    versionAbortRef.current?.abort();
    const ctrl = new AbortController();
    versionAbortRef.current = ctrl;
    const seq = ++versionSeqRef.current;
    try {
      const diffRes = await data.operations.loadDiff({
        commitOid: latest.oid,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted || versionSeqRef.current !== seq) return;
      const lines = extractVersionLines(diffRes.patch);
      setVersionCompareState(
        lines.length
          ? {
              fromLabel,
              toLabel,
              systemLabel: baseEnv,
              lines,
              provenance: `Источник: архивный дифф коммита ${toLabel}`,
            }
          : {
              fromLabel,
              toLabel,
              systemLabel: baseEnv,
              errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
            },
      );
    } catch {
      if (!ctrl.signal.aborted && versionSeqRef.current === seq) {
        setVersionCompareState({
          fromLabel,
          toLabel,
          systemLabel: baseEnv,
          errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
        });
      }
    } finally {
      if (versionSeqRef.current === seq) versionAbortRef.current = null;
    }
  }, [baseEnv, data.operations, pr, selectTab, versionCompare]);

  const normalizedUnit = useMemo(
    () => (unit.result ? normalizeAbapUnitResult(unit.result, targetObject) : null),
    [targetObject, unit.result],
  );
  const targetMethodByTestKey = useMemo(() => {
    const out = new Map<string, string>();
    if (!normalizedUnit || parsedFiles.length === 0) return out;
    for (const file of parsedFiles) {
      const path = file.name || file.prevName || "";
      if (isSapTestClassPath(path)) continue;
      const matched = matchUnitTestsToMethods({
        anchors: extractAbapMethodAnchors({
          fileDiff: file,
          outlineNodes: outlineNodesByPath?.[path],
        }),
        unitResult: normalizedUnit,
      });
      for (const [k, v] of matched.targetMethodByTestKey) out.set(k, v);
    }
    return out;
  }, [normalizedUnit, outlineNodesByPath, parsedFiles]);

  const dispatchCustom = useCallback(
    async (title: string, markdown: string) => {
      if (host.agent.dispatchAction)
        await host.agent.dispatchAction({
          kind: "custom",
          explicit: true,
          title,
          environment: baseEnv,
          markdown,
        });
    },
    [baseEnv, host.agent],
  );

  const handleFixPrWithAgent = useCallback(
    (target: SapPullRequest) => {
      const reason =
        (target.reconcileReport ?? target.lastReconcile)?.conflictReason ||
        (target.reconcileReport ?? target.lastReconcile)?.summary ||
        (target.mergeJob ?? target.lastMergeJob)?.errorMessage;
      return dispatchCustom(
        `Исправить SAP PR #${target.number}`,
        [
          `Исправь проблемы публикации SAP PR #${target.number} («${target.title}»).`,
          ...(reason ? [`Причина: ${reason}`] : []),
          "Подготовь исправление в этом же SAP PR и проверь готовность к публикации.",
        ].join("\n\n"),
      );
    },
    [dispatchCustom],
  );

  const handleSubmitReview = useCallback(
    async (input: {
      readonly verdict: "approve" | "comment" | "request-changes";
      readonly body?: string | undefined;
    }) => {
      if (!pr) return;
      const drafts =
        useSapStore.getState().sapPrReviewDraftsByKey[prDraftKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS;
      await data.operations.submitReview({
        verdict: input.verdict,
        ...(input.body ? { body: input.body } : {}),
        ...(drafts.length > 0
          ? { comments: drafts.map(({ path, line, side, body }) => ({ path, line, side, body })) }
          : {}),
      });
      if (drafts.length > 0)
        removeDrafts(
          prDraftKey,
          drafts.map((d) => d.id),
        );
      onActed?.("review");
    },
    [data.operations, onActed, pr, prDraftKey, removeDrafts],
  );

  const passedTests = normalizedUnit?.summary.passed ?? 0;
  const totalTests = normalizedUnit?.summary.total ?? 0;
  const failedTests = normalizedUnit?.summary.failed ?? 0;
  const unitFailed = unit.result?.passed === false || (unit.result?.failureCount ?? 0) > 0;
  const failedBadge =
    failedTests > 0 ? failedTests : unitFailed ? (unit.result?.failureCount ?? 0) : 0;
  const showCleanBanner =
    unitTestable &&
    !cleanBannerDismissed &&
    !effAtcLoading &&
    !effAtcError &&
    !effUnitLoading &&
    !effUnitError &&
    atc.result !== null &&
    (atc.result.summary?.total ?? atc.result.findings.length) === 0 &&
    Boolean(normalizedUnit?.testsFound) &&
    !unitFailed &&
    !normalizedUnit?.warning &&
    failedTests === 0 &&
    passedTests > 0;

  const isPublishBusy =
    publishAction.pending || pr?.state === "merging" || pr?.state === "reconciling";
  const publishDisabledReason = !data.canOperate
    ? "Недостаточно прав для публикации"
    : isForeignLock
      ? "Объект заблокирован другим запросом"
      : hasSafetyBlock
        ? "Сначала выполните сверку с SAP"
        : pr?.blockedByPostAtc
          ? "Заблокировано замечаниями ATC в родительском PR"
          : pr?.stack?.membership?.blockedByParent
            ? "Ожидает публикации родительского PR"
            : undefined;

  const menuItems: SapHostDropdownMenuItem[] = [
    {
      id: "open-thread",
      label: "Открыть в треде",
      icon: <MessageSquareIcon aria-hidden className="size-3.5" />,
      disabled: !linkedThreadId || !host.navigation.openThread,
      onSelect: () =>
        linkedThreadId && host.navigation.openThread?.(linkedThreadId, resolvedEnvId ?? undefined),
    },
    {
      id: "compare-versions",
      label: "Сравнить версии",
      icon: <GitCompareArrowsIcon aria-hidden className="size-3.5" />,
      onSelect: () => void handleOpenVersionCompare(),
    },
    {
      id: "reconcile",
      label: "Сверить с SAP",
      icon: <RefreshCwIcon aria-hidden className="size-3.5" />,
      disabled: !pr || !data.canOperate || reconcileAction.pending,
      onSelect: () => void reconcileAction.run(),
    },
    ...(pr && !["closed", "merged", "checkpoint_pending"].includes(pr.state) && data.canOperate
      ? [
          {
            id: "close-pr",
            label: "Закрыть PR",
            icon: <XCircleIcon aria-hidden className="size-3.5" />,
            tone: "destructive" as const,
            separatorBefore: true,
            disabled: closeAction.pending,
            onSelect: () => setCloseConfirmOpen(true),
          },
        ]
      : []),
  ];

  const changedFiles = data.view?.metadata.changedFiles || parsedFiles.length;
  const profileLabel = cleanProfileLabel(pr?.profileId, baseEnv);
  const transportHref = transport ? formatSapTransportUri(transport) : undefined;
  const prChecks = visiblePrChecks(pr?.checks);
  const checksSummary = summarizePrChecks(pr?.checks);
  const reviewDecision = reviewBadgeOf(pr?.reviewDecision);
  const atcTotal = atc.result ? (atc.result.summary?.total ?? atc.result.findings.length) : null;
  const showStaleBanner = pr !== null && !hasSafetyBlock && staleState !== "none";
  const showRecoveryCard =
    activeTab === "summary" &&
    pr !== null &&
    recovery !== null &&
    (pr.state === "needs_attention" || hasSafetyBlock);
  const showMergeBanner = pr !== null && !showStaleBanner && !showRecoveryCard;
  const effVersionCompare = versionCompare !== undefined ? versionCompare : versionCompareState;
  const op = (fn: () => Promise<unknown>) =>
    data.canOperate ? async () => void (await fn()) : undefined;

  const openTransportLink = (e: React.MouseEvent) => {
    if (transportHref && host.navigation.openLink) {
      e.preventDefault();
      void host.navigation.openLink(transportHref);
    }
  };

  const checksContent = (
    <div className="flex min-w-0 flex-col gap-2 text-xs" data-slot="sap-pr-overview-checks">
      {prChecks.length === 0 && atcTotal === null && !normalizedUnit ? (
        <p className="text-muted-foreground text-xs">Проверки ещё не запускались.</p>
      ) : (
        <div className="flex flex-col divide-y divide-border/50">
          {prChecks.map((c, i) => {
            const ok = c.status === "success";
            const run = c.status === "running" || c.status === "pending";
            const fail = c.status === "failure" || c.status === "action-required";
            return (
              <div
                className="flex min-w-0 items-center justify-between gap-2 py-1.5"
                key={c.id ?? c.kind ?? c.name ?? i}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  {ok ? (
                    <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
                  ) : run ? (
                    <LoaderCircleIcon
                      aria-hidden
                      className="size-3.5 shrink-0 sap-spinner text-info-foreground"
                    />
                  ) : fail ? (
                    <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
                  ) : (
                    <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate text-foreground">{formatCheckDisplayName(c)}</span>
                </span>
                <span
                  className={cn(
                    "shrink-0 text-2xs",
                    ok
                      ? "text-success-foreground"
                      : fail
                        ? "text-error-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {ok ? "Пройдено" : run ? "Выполняется" : fail ? "Ошибка" : "Ожидает"}
                </span>
              </div>
            );
          })}
          {(atcTotal !== null || effAtcLoading) && (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => selectTab("code")}
              type="button"
            >
              <span className="text-foreground">ATC</span>
              <span
                className={cn(
                  "font-mono text-2xs tabular-nums",
                  atcTotal && atcTotal > 0 ? "text-warning-foreground" : "text-muted-foreground",
                )}
              >
                {effAtcLoading ? "Запуск…" : atcTotal === 0 ? "0 замечаний" : `${atcTotal}`}
              </span>
            </button>
          )}
          {(normalizedUnit !== null || effUnitLoading) && (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => selectTab("tests")}
              type="button"
            >
              <span className="text-foreground">ABAP Unit</span>
              <span
                className={cn(
                  "font-mono text-2xs tabular-nums",
                  failedBadge > 0 || unitFailed
                    ? "text-error-foreground"
                    : totalTests > 0
                      ? "text-success-foreground"
                      : "text-muted-foreground",
                )}
              >
                {effUnitLoading
                  ? "Запуск…"
                  : totalTests > 0
                    ? `${passedTests}/${totalTests}`
                    : "Нет тестов"}
              </span>
            </button>
          )}
        </div>
      )}
      {pr && data.canOperate && (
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
      )}
    </div>
  );

  const publishBtn = (
    <SapButton
      actionStatus={publishDisabledReason ? undefined : publishAction.status}
      data-slot="sap-pr-publish-button"
      disabled={Boolean(publishDisabledReason) || isPublishBusy}
      onClick={publishDisabledReason ? undefined : () => void publishAction.run()}
      pending={isPublishBusy}
      pendingLabel={pr?.state === "reconciling" ? "Сверка…" : "Публикация…"}
      size="xs"
      variant="default"
    >
      <span className="hidden @[30rem]/pr-header:inline">Опубликовать в SAP</span>
      <span className="@[30rem]/pr-header:hidden">Опубликовать</span>
    </SapButton>
  );

  return (
    <div
      className={cn(
        "@container/pr-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        className,
      )}
      data-slot="sap-pr-workspace"
    >
      {/* Zone A: Single-Row Subheader */}
      <header
        className="@container/pr-header flex h-10 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2 border-border/60 border-b px-3"
        data-slot="sap-pr-zone-a"
      >
        <div className="flex min-w-0 flex-nowrap items-center gap-1.5">
          {onBack && (
            <SapIconButton
              aria-label="Назад к списку PR"
              className="shrink-0"
              icon={ArrowLeftIcon}
              label="Назад к списку PR"
              onClick={onBack}
              size="icon-sm"
            />
          )}
          <SapLogoIcon className="size-4 shrink-0 text-muted-foreground" />
          <span
            className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums"
            data-slot="sap-pr-number"
          >{`#${prNumber}`}</span>
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          {pr && <SapPrHeaderProgressBadge job={activeJob} pr={pr} variant="header" />}
          {pr &&
            (pr.state === "open" || pr.state === "merging" || pr.state === "reconciling") &&
            (publishDisabledReason ? (
              <SapTooltip label={publishDisabledReason}>
                <span className="inline-flex">{publishBtn}</span>
              </SapTooltip>
            ) : (
              publishBtn
            ))}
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

      {closeConfirmOpen && pr && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-error-surface px-3 py-2 text-xs"
          data-slot="sap-pr-close-confirm"
          role="alert"
        >
          <span className="min-w-0 text-error-foreground">{`Закрыть PR #${pr.number} без публикации в SAP?`}</span>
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
      )}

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
            {pr && <span className="truncate">{resolveActorDisplayName(pr.author)}</span>}
            {pr && formatSapPrTime(pr.updatedAt || pr.createdAt) && (
              <span className="tabular-nums">{formatSapPrTime(pr.updatedAt || pr.createdAt)}</span>
            )}
            <span className="font-mono">{profileLabel}</span>
            {transport && transportHref && (
              <a
                className="font-mono text-foreground tabular-nums hover:underline"
                data-slot="sap-pr-header-transport-link"
                href={transportHref}
                onClick={openTransportLink}
              >
                {transport}
              </a>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-x-3 font-mono tabular-nums">
            <span>{filesCountRu(changedFiles)}</span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[var(--color-diff-addition-foreground)]">{`+${data.view?.metadata.additions ?? 0}`}</span>
              <span className="text-muted-foreground">/</span>
              <span className="text-[var(--color-diff-deletion-foreground)]">{`-${data.view?.metadata.deletions ?? 0}`}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Zone C: Active Status / Recovery Banner */}
      {(showStaleBanner || showMergeBanner) && pr && (
        <div className="shrink-0" data-slot="sap-pr-zone-c">
          {showStaleBanner ? (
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
                state={staleState === "foreign-lock" ? "foreign-lock" : "sync-conflict"}
              />
            </div>
          ) : (
            <SapPrMergeStatusBanner
              activeJob={activeJob}
              onAcceptSapState={op(() => data.operations.acceptSapState())}
              onDetachDependency={op(() => data.operations.detachDependency())}
              onFixPostAtcWithAgent={
                host.agent.dispatchAction
                  ? (
                      target: SapPullRequest,
                      findings: readonly SapAtcFinding[],
                      postAtc: SapPostAtcResult,
                    ) =>
                      dispatchCustom(
                        `Исправить post-ATC для PR #${target.number}`,
                        [
                          `Исправь замечания ATC после публикации SAP PR #${target.number} («${target.title}»).`,
                          `Вариант ATC: ${postAtc.variant?.trim() || "DEFAULT"}.`,
                          ...findings.map(
                            (f) =>
                              `- ${f.priority} ${f.objectType} ${f.objectName}${f.line > 0 ? `:${f.line}` : ""}: ${f.message}`,
                          ),
                        ].join("\n"),
                      )
                  : undefined
              }
              onFixWithAgent={host.agent.dispatchAction ? handleFixPrWithAgent : undefined}
              onOpenAtcFinding={onOpenAtcFinding}
              onOpenParentPr={onOpenParentPr}
              onOpenTransport={(tr) => void host.navigation.openLink?.(formatSapTransportUri(tr))}
              onPostAtcRerun={
                data.canOperate
                  ? async (_t, variant) => {
                      const r = await data.operations.rerunPostAtc(variant);
                      return { pr: r.pullRequest ?? r.pr };
                    }
                  : undefined
              }
              onRebindDependency={op(() => data.operations.rebindDependency())}
              onRecheck={op(() => data.operations.recheck())}
              onReconcile={
                data.canOperate
                  ? async () => {
                      await data.operations.reconcile();
                      onActed?.("reconcile");
                    }
                  : undefined
              }
              onResumeMerge={op(() => data.operations.resumeMerge())}
              pr={pr}
            />
          )}
        </div>
      )}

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
              ["summary", "Обзор"],
              ["code", "Код"],
              ["commits", "Коммиты"],
            ] as const
          ).map(([id, label]) => (
            <button
              aria-selected={activeTab === id}
              className={cn(
                "shrink-0 cursor-pointer rounded-md px-2.5 py-1 font-medium text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                activeTab === id
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
              data-slot={`sap-pr-tab-${id}`}
              key={id}
              onClick={() => selectTab(id)}
              role="tab"
              type="button"
            >
              {label}
            </button>
          ))}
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
            {(failedBadge > 0 || unitFailed) && (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-error-surface px-1 font-mono font-semibold text-3xs text-error-foreground leading-none"
                data-slot="sap-pr-tab-tests-failed-badge"
              >
                {failedBadge > 0 ? `×${failedBadge}` : "×"}
              </span>
            )}
          </button>
        </div>

        {pr && pr.state !== "closed" && (
          <SapPrReviewPopover
            disabled={!data.canOperate}
            hasOwnerThread={hasOwnerThread}
            onOpenChange={setReviewPopoverOpen}
            onRemoveDraft={(id) => removeDraft(prDraftKey, id)}
            onSubmitReview={handleSubmitReview}
            open={reviewPopoverOpen}
            pendingDrafts={pendingDrafts}
            trigger={
              <SapButton
                aria-label={pendingDrafts.length > 0 ? `Ревью (${pendingDrafts.length})` : "Ревью"}
                className="shrink-0"
                data-slot="sap-pr-review-trigger"
                disabled={!data.canOperate}
                size="xs"
                variant={pendingDrafts.length > 0 ? "secondary" : "outline"}
              >
                <MessageSquareTextIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="hidden tabular-nums @[26rem]/pr-workspace:inline">
                  {pendingDrafts.length > 0 ? `Ревью (${pendingDrafts.length})` : "Ревью"}
                </span>
                {pendingDrafts.length > 0 && (
                  <span
                    className="font-mono text-2xs tabular-nums @[26rem]/pr-workspace:hidden"
                    data-slot="sap-pr-review-draft-count"
                  >
                    {pendingDrafts.length}
                  </span>
                )}
              </SapButton>
            }
          />
        )}
      </nav>

      {!pr && initialDiff === undefined && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {showWorkspaceSkeleton ? (
            <div className="p-3" data-slot="sap-pr-workspace-skeleton">
              <SapPrListSkeleton count={3} label="Загрузка SAP PR" />
            </div>
          ) : !data.loading ? (
            <SapEmptyState
              action={
                <SapButton
                  onClick={() => void retryHydrateAction.run()}
                  pending={retryHydrateAction.pending}
                  pendingLabel={data.isConnected ? "Загрузка…" : "Подключение…"}
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              description={
                data.isConnected
                  ? `Не удалось загрузить данные SAP PR #${prNumber}.`
                  : "Проверьте подключение к серверу SAP ADE и повторите загрузку."
              }
              title={data.isConnected ? "PR не найден" : "Нет подключения к SAP ADE"}
            />
          ) : null}
        </div>
      )}

      {(pr || initialDiff !== undefined) && activeTab === "summary" && (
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

              <section className="flex min-w-0 flex-col @[64rem]/pr-workspace:hidden">
                <button
                  aria-expanded={checksSectionOpen}
                  className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-1 text-left font-medium text-muted-foreground text-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-slot="sap-pr-narrow-checks-toggle"
                  onClick={() => setChecksSectionOpen((p) => !p)}
                  type="button"
                >
                  <span className="min-w-0 truncate">Проверки</span>
                  <span
                    aria-hidden
                    className={cn(
                      "h-px min-w-2 flex-1 bg-border/60",
                      checksSummary.total > 0 && "invisible",
                    )}
                  />
                  {checksSummary.total > 0 && (
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">{`${checksSummary.completed}/${checksSummary.total}`}</span>
                  )}
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      !checksSectionOpen && "-rotate-90",
                    )}
                  />
                </button>
                {checksSectionOpen && <div className="pt-1.5">{checksContent}</div>}
              </section>

              {showRecoveryCard && pr && recovery && (
                <SapPrRecoveryCard
                  conflictReason={
                    (pr.reconcileReport ?? pr.lastReconcile)?.conflictReason ??
                    (pr.mergeJob ?? pr.lastMergeJob)?.errorCode ??
                    undefined
                  }
                  environment={baseEnv}
                  fatalUnsupported={recovery.kind === "fatal_unsupported"}
                  onAcceptSapState={op(() => data.operations.acceptSapState())}
                  onReconcile={
                    data.canOperate
                      ? async () => {
                          await data.operations.reconcile();
                          onActed?.("reconcile");
                        }
                      : undefined
                  }
                  onResume={
                    recovery.canResume ? op(() => data.operations.resumeMerge()) : undefined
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
              )}

              {(versionCompareOpen || Boolean(versionCompare)) && effVersionCompare && (
                <div className="relative min-w-0" data-slot="sap-pr-version-compare-wrapper">
                  <SapPrVersionCompareCard {...effVersionCompare} />
                  {versionCompare === undefined && (
                    <SapIconButton
                      aria-label="Скрыть сравнение версий"
                      className="absolute right-2 top-2"
                      icon={XIcon}
                      label="Скрыть сравнение версий"
                      onClick={() => setVersionCompareOpen(false)}
                      size="icon-sm"
                    />
                  )}
                </div>
              )}

              {data.activityError && (
                <SapAlert size="compact" title="Не удалось загрузить активность" tone="danger">
                  {data.activityError}
                </SapAlert>
              )}
              <SapPrActivityComments
                comments={data.view?.comments ?? []}
                onSubmitComment={
                  pr ? async ({ body }) => void (await data.operations.addComment(body)) : undefined
                }
              />
            </div>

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
                    <span className="truncate font-mono text-2xs text-foreground">
                      {profileLabel}
                    </span>
                  </div>
                  {transport && transportHref && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Транспорт</span>
                      <a
                        className="font-mono text-2xs text-foreground tabular-nums hover:underline"
                        href={transportHref}
                        onClick={openTransportLink}
                      >
                        {transport}
                      </a>
                    </div>
                  )}
                </div>
              </section>
              <div className="h-px bg-border/60" />
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-medium text-muted-foreground text-xs">Проверки</h3>
                  {checksSummary.total > 0 && (
                    <span className="font-mono text-2xs text-muted-foreground tabular-nums">{`${checksSummary.completed}/${checksSummary.total}`}</span>
                  )}
                </div>
                {checksContent}
              </section>
              <div className="h-px bg-border/60" />
              <section className="flex flex-col gap-2" data-slot="sap-pr-overview-review">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-medium text-muted-foreground text-xs">Ревью</h3>
                  <SapBadge size="sm" variant={reviewDecision.variant}>
                    {reviewDecision.label}
                  </SapBadge>
                </div>
                {pr && pr.state !== "closed" && (
                  <SapPrReviewPopover
                    disabled={!data.canOperate}
                    hasOwnerThread={hasOwnerThread}
                    onRemoveDraft={(id) => removeDraft(prDraftKey, id)}
                    onSubmitReview={handleSubmitReview}
                    pendingDrafts={pendingDrafts}
                    trigger={
                      <SapButton disabled={!data.canOperate} size="xs" variant="outline">
                        <MessageSquareTextIcon aria-hidden className="size-3.5" />
                        <span>
                          {pendingDrafts.length > 0
                            ? `Оставить ревью (${pendingDrafts.length})`
                            : "Оставить ревью"}
                        </span>
                      </SapButton>
                    }
                  />
                )}
              </section>
            </aside>
          </div>
        </div>
      )}

      {(pr || initialDiff !== undefined) && activeTab === "code" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrCodeTab
            atcError={effAtcError}
            atcLoading={effAtcLoading}
            atcResult={atc.result}
            commitOid={selectedCommitOid}
            commits={data.view?.commits ?? []}
            diffScopeKey={prDraftKey}
            error={data.diffError}
            FileDiffComponent={FileDiffComponent}
            hideTestFiles={hideTestFiles}
            jumpTarget={jumpTarget}
            loading={initialDiff === undefined ? data.diffLoading : false}
            onAddReviewDraft={pr ? (i) => addDraft(prDraftKey, i) : undefined}
            onClearCommitFilter={() => setSelectedCommitOid(null)}
            onDeleteInlineComment={data.operations.deleteInlineComment ?? onDeleteInlineComment}
            onDismissAtcError={atc.dismiss}
            onDismissCleanRunBanner={() => setCleanBannerDismissed(true)}
            onFixAtcWithAgent={async (f: MappedDiffAtcFinding) =>
              void (await host.agent.dispatchAction?.(
                buildAtcFixActionEvent({
                  scope: atc.result?.scope ?? {
                    kind: "object",
                    objectType: f.finding.objectType || targetObject.objectType,
                    objectName: f.finding.objectName || targetObject.objectName,
                  },
                  findings: [f.finding],
                  variant: atc.result?.variant,
                  environment: baseEnv,
                }),
              ))
            }
            onHideTestFilesChange={setHideTestFiles}
            onLoadDiffFileContents={
              pr
                ? (p) =>
                    data.operations.loadDiffFileContents({
                      path: p.path,
                      ...(p.commitOid ? { commitOid: p.commitOid } : {}),
                    })
                : undefined
            }
            onRemoveReviewDraft={pr ? (id) => removeDraft(prDraftKey, id) : undefined}
            onReplyThread={
              pr
                ? async ({ threadId: id, body }) =>
                    void (await data.operations.replyThread({ reviewThreadId: id, body }))
                : undefined
            }
            onResolveThread={
              pr
                ? async ({ threadId: id, resolved }) =>
                    void (await data.operations.resolveThread({ reviewThreadId: id, resolved }))
                : undefined
            }
            onRetryAtc={runAtc}
            onRetryDiff={() => void data.refreshDiff()}
            onSelectCommitOid={setSelectedCommitOid}
            onSelectUnitMethod={(b: MethodUnitBadgeSummary) => {
              setFocusedMethodName(b.methodName);
              selectTab("tests");
            }}
            onUpdateInlineComment={data.operations.updateInlineComment ?? onUpdateInlineComment}
            onUpdateReviewDraft={
              pr ? ({ id, body }) => updateDraft(prDraftKey, id, body) : undefined
            }
            outlineNodesByPath={outlineNodesByPath}
            patch={patch}
            pendingReviewComments={pendingDrafts}
            reviewThreads={data.view?.reviewThreads ?? []}
            showCleanRunBanner={showCleanBanner}
            unitResult={unit.result}
          />
        </div>
      )}

      {(pr || initialDiff !== undefined) && activeTab === "commits" && (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" role="tabpanel">
          <SapPrCommitsTab
            commits={data.view?.commits ?? []}
            loading={data.loading}
            onSelectCommitDiff={(c) => {
              setSelectedCommitOid(c.oid);
              selectTab("code");
            }}
            selectedCommitOid={selectedCommitOid}
          />
        </div>
      )}

      {(pr || initialDiff !== undefined) && activeTab === "tests" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrTestsTab
            baseEnv={baseEnv}
            error={effUnitError}
            focusedMethodName={focusedMethodName}
            loading={effUnitLoading}
            objectName={targetObject.objectName}
            objectType={targetObject.objectType}
            onCreateTestsWithAgent={async () =>
              void (await host.agent.dispatchAction?.(
                buildCreateUnitTestsActionEvent({ ...targetObject, environment: baseEnv }),
              ))
            }
            onDismissCleanRunBanner={() => setCleanBannerDismissed(true)}
            onDismissError={unit.dismiss}
            onFixRunWithAgent={async () => {
              if (!normalizedUnit) return;
              const msg =
                normalizedUnit.message && normalizedUnit.message !== normalizedUnit.warning
                  ? normalizedUnit.message
                  : null;
              await dispatchCustom(
                "Исправить ошибку прогона ABAP Unit",
                [
                  `Прогон ABAP Unit для ${targetObject.objectType} ${targetObject.objectName} завершился с ошибкой.`,
                  ...(normalizedUnit.warning ? [`Предупреждение: ${normalizedUnit.warning}`] : []),
                  ...(msg ? [`Сообщение: ${msg}`] : []),
                  ...(normalizedUnit.details.length > 0
                    ? ["Подробности:", ...normalizedUnit.details.map((d) => `- ${d}`)]
                    : []),
                  "Проверь причину, исправь проблему и повтори прогон ABAP Unit.",
                ].join("\n"),
              );
            }}
            onFixWithAgent={async (m: NormalizedAbapUnitMethod) =>
              void (await host.agent.dispatchAction?.(
                buildUnitFixActionEvent({
                  objectType: m.objectType ?? targetObject.objectType,
                  objectName: m.objectName ?? targetObject.objectName,
                  failedMethods: [m],
                  environment: baseEnv,
                }),
              ))
            }
            onOpenSourceLine={(t) => {
              setJumpTarget((p) => ({
                objectName: t.objectName ?? targetObject.objectName,
                line: t.line,
                nonce: (p?.nonce ?? 0) + 1,
              }));
              selectTab("code");
            }}
            onRerunTest={() => runUnit()}
            onRunAll={runUnit}
            progress={unitProgressOverride}
            showCleanRunBanner={showCleanBanner}
            targetMethodByTestKey={targetMethodByTestKey}
            unitResult={unit.result}
            unitSupported={unitTestable}
          />
        </div>
      )}
    </div>
  );
}
