import type { FileDiff } from "@pierre/diffs/react";
import { GitCompareArrowsIcon, MessageSquareIcon, RefreshCwIcon, XCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { buildAtcFixActionEvent } from "../atc/atcModel";
import { formatSapTransportUri } from "../core/chatBridge";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapPrDiffResult,
  SapPrStepsView,
  SapPullRequest,
  SapUnitRunResult,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPrListSkeleton } from "../core/ui/SapSkeleton";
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
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import { PrActionBtn } from "./prUiPrimitives";
import { isSapTestClassPath, parseSapPatchFiles } from "./sapDiffObjectLabel";
import { SapPrAtcTab } from "./SapPrAtcTab";
import { SapPrCodeTab, normalizeSapDiffFileKey, type SapPrCodeJumpTarget } from "./SapPrCodeTab";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { SapPrHeader } from "./SapPrHeader";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrOverviewTab } from "./SapPrOverviewTab";
import { SapPrReviewPopover } from "./SapPrReviewPopover";
import { SapPrStepsTab, type SapPrStepsMode } from "./SapPrStepsTab";
import { SapPrTestsTab, type SapPrUnitRunProgress } from "./SapPrTestsTab";
import type { SapPrVersionCompareCardProps } from "./SapPrVersionCompareCard";
import { formatSapPrEnv, resolvePrTransportCode } from "./sapPrFormatting";
import { EMPTY_SAP_PR_REVIEW_DRAFTS, buildSapPrReviewDraftKey } from "./sapPrReviewDrafts";
import { extractPlanStepCount } from "./sapPrStepModel";
import {
  buildPrFixMarkdown,
  buildUnitRunFailureMarkdown,
  useSapPrVersionCompare,
} from "./sapPrWorkspaceHelpers";
import { useSapPrChecks } from "./useSapPrChecks";
import { useSapPrWorkspaceData } from "./useSapPrData";

export type SapPrWorkspaceTab = "summary" | "code" | "steps" | "commits" | "atc" | "tests";
type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };

export interface SapPrWorkspaceProps extends Opt<{
  environmentId: string;
  workspaceId: string;
  reference: SapPrNativeReference;
  threadId: string;
  initialTab: SapPrWorkspaceTab;
  onTabChange: (tab: SapPrWorkspaceTab) => void;
  onBack: () => void;
  onOpenParentPr: (parentPrNumber: number) => void;
  onOpenAtcFinding: (finding: SapAtcFinding) => void;
  onActed: (action: "merge" | "review" | "close" | "reconcile" | "sync") => void;
  autoRunChecks: boolean;
  initialDiff: SapPrDiffResult | null;
  initialSteps: SapPrStepsView | null;
  initialAtcResult: SapAtcCheckResult | null;
  initialUnitResult: SapUnitRunResult | null;
  atcLoadingOverride: boolean;
  atcErrorOverride: string | null;
  unitLoadingOverride: boolean;
  unitProgressOverride: SapPrUnitRunProgress | null;
  unitErrorOverride: string | null;
  versionCompare: SapPrVersionCompareCardProps | null;
  outlineNodesByPath: Readonly<Record<string, readonly AbapMethodOutlineNode[]>>;
  onUpdateInlineComment: (input: {
    readonly threadId: string;
    readonly commentId: string;
    readonly body: string;
  }) => Promise<void> | void;
  onDeleteInlineComment: (input: {
    readonly threadId: string;
    readonly commentId: string;
  }) => Promise<void> | void;
  FileDiffComponent: typeof FileDiff;
  className: string;
}> {
  readonly repository: string;
  readonly prNumber: number;
}

export function SapPrWorkspace(props: SapPrWorkspaceProps) {
  const host = useSapHost();
  return (
    <SapPrWorkspaceBody
      key={`${props.environmentId ?? host.environment.environmentId ?? ""}:${props.repository}#${props.prNumber}`}
      {...props}
    />
  );
}

function SapPrWorkspaceBody(p: SapPrWorkspaceProps) {
  const host = useSapHost();
  const [activeTab, setActiveTab] = useState<SapPrWorkspaceTab>(p.initialTab ?? "summary");
  const [selectedCommitOid, setSelectedCommitOid] = useState<string | null>(null);
  const [stepsMode, setStepsMode] = useState<SapPrStepsMode>("plan");
  const [stepsCommitFilter, setStepsCommitFilter] = useState<string | null>(null);
  const [focusedMethodName, setFocusedMethodName] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<SapPrCodeJumpTarget | null>(null);
  const [hideTestFiles, setHideTestFiles] = useState(false);
  const [collapsedPaths, setCollapsedPaths] = useState<Readonly<Record<string, boolean>>>({});
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [reviewPopoverOpen, setReviewPopoverOpen] = useState(false);
  const lastDiffKeyRef = useRef<string | null>(null);

  const data = useSapPrWorkspaceData({
    environmentId: p.environmentId,
    repository: p.repository,
    prNumber: p.prNumber,
    workspaceId: p.workspaceId,
    reference: p.reference,
    threadId: p.threadId,
    commitOid: selectedCommitOid ?? undefined,
    autoHydrate: p.initialDiff === undefined,
  });

  const pr = data.view?.pr ?? null;
  const activeJob = data.view?.activeJob ?? null;
  const resolvedEnvId = data.environmentId ?? p.environmentId ?? host.environment.environmentId;
  const resolvedWsId = p.workspaceId ?? pr?.workspaceId ?? "";
  const prDraftKey = buildSapPrReviewDraftKey({
    environmentId: resolvedEnvId,
    repository: p.repository,
    prNumber: p.prNumber,
  });
  const pendingDrafts = useSapStore(
    (s) => s.sapPrReviewDraftsByKey[prDraftKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS,
  );
  const addDraft = useSapStore((s) => s.addSapPrReviewDraft);
  const updateDraft = useSapStore((s) => s.updateSapPrReviewDraft);
  const removeDraft = useSapStore((s) => s.removeSapPrReviewDraft);
  const removeDrafts = useSapStore((s) => s.removeSapPrReviewDrafts);

  const patch = (p.initialDiff !== undefined ? p.initialDiff : data.diff)?.patch ?? "";
  const parsedFiles = useMemo(() => parseSapPatchFiles(patch), [patch]);
  const diffPaths = useMemo(
    () => parsedFiles.map((f) => f.name || f.prevName || "").filter(Boolean),
    [parsedFiles],
  );
  const baseEnv = formatSapPrEnv(pr?.baseEnv);
  const transport = pr ? resolvePrTransportCode(pr, activeJob) : undefined;
  const linkedThreadId = p.threadId ?? pr?.ownerThreadId ?? undefined;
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
  const isForeignLock = staleState === "foreign-lock";
  const hasSafetyBlock = recovery?.hasSafetyBlock === true;

  const checks = useSapPrChecks({
    pr,
    prNumber: p.prNumber,
    environmentId: resolvedEnvId,
    workspaceId: resolvedWsId,
    threadId: p.threadId,
    parsedFiles,
    hasDiffLoaded: p.initialDiff !== undefined || Boolean(patch) || Boolean(data.diffError),
    autoRunChecks: p.autoRunChecks,
    initialAtcResult: p.initialAtcResult,
    initialUnitResult: p.initialUnitResult,
    atcLoadingOverride: p.atcLoadingOverride,
    atcErrorOverride: p.atcErrorOverride,
    unitLoadingOverride: p.unitLoadingOverride,
    unitErrorOverride: p.unitErrorOverride,
    operations: data.operations,
  });

  const selectTab = useCallback(
    (next: SapPrWorkspaceTab) => {
      setActiveTab(next);
      p.onTabChange?.(next);
    },
    [p],
  );

  const versionCompare = useSapPrVersionCompare({
    pr,
    baseEnv,
    override: p.versionCompare,
    loadDiff: data.operations.loadDiff,
    onOpenSummary: () => selectTab("summary"),
  });

  const { refreshDiff } = data;
  const diffKey = `${resolvedEnvId ?? ""}:${p.repository}#${p.prNumber}@${selectedCommitOid ?? "head"}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches PR diff once per PR/commit scope in live RPC mode
  useEffect(() => {
    if (
      p.initialDiff !== undefined ||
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
  }, [data.diff, data.diffError, data.diffLoading, diffKey, p.initialDiff, pr, refreshDiff]);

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
    p.onActed?.("merge");
  });
  const reconcileAction = useAsyncAction(async () => {
    if (!pr || !data.canOperate) return;
    await data.operations.reconcile();
    host.toast.add({
      type: "info",
      title: "Сверка выполнена",
      description: `Состояние PR #${pr.number} проверено в SAP.`,
    });
    p.onActed?.("reconcile");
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
    p.onActed?.("close");
  });

  const normalizedUnit = useMemo(
    () =>
      checks.unitResult
        ? normalizeAbapUnitResult(checks.unitResult, checks.selectedUnitTarget)
        : null,
    [checks.selectedUnitTarget, checks.unitResult],
  );
  const targetMethodByTestKey = useMemo(() => {
    const out = new Map<string, string>();
    if (!normalizedUnit || !parsedFiles.length) return out;
    for (const file of parsedFiles) {
      const path = file.name || file.prevName || "";
      if (isSapTestClassPath(path)) continue;
      const matched = matchUnitTestsToMethods({
        anchors: extractAbapMethodAnchors({
          fileDiff: file,
          outlineNodes: p.outlineNodesByPath?.[path],
        }),
        unitResult: normalizedUnit,
      });
      for (const [k, v] of matched.targetMethodByTestKey) out.set(k, v);
    }
    return out;
  }, [normalizedUnit, p.outlineNodesByPath, parsedFiles]);

  const dispatchCustom = useCallback(
    async (title: string, markdown: string) =>
      void (await host.agent.dispatchAction?.({
        kind: "custom",
        explicit: true,
        title,
        environment: baseEnv,
        markdown,
      })),
    [baseEnv, host.agent],
  );
  const handleFixPrWithAgent = useCallback(
    (target: SapPullRequest) =>
      dispatchCustom(`Исправить SAP PR #${target.number}`, buildPrFixMarkdown(target)),
    [dispatchCustom],
  );
  const handleFixAtcFindings = useCallback(
    async (findings: readonly SapAtcFinding[]) => {
      if (!findings.length || !host.agent.dispatchAction) return;
      await host.agent.dispatchAction(
        buildAtcFixActionEvent({
          scope: checks.effectiveAtc.result?.scope ?? {
            kind: checks.effectiveAtc.scopeKind,
            objectType: findings[0]!.objectType || checks.selectedAtcTarget.objectType,
            objectName: findings[0]!.objectName || checks.selectedAtcTarget.objectName,
            ...(checks.effectiveAtc.scopeKind === "transport" && transport
              ? { trkorr: transport }
              : {}),
          },
          findings,
          variant: checks.effectiveAtc.variant || checks.selectedAtcVariant,
          environment: baseEnv,
        }),
      );
    },
    [
      baseEnv,
      checks.effectiveAtc,
      checks.selectedAtcTarget,
      checks.selectedAtcVariant,
      host.agent,
      transport,
    ],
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
        ...(drafts.length
          ? { comments: drafts.map(({ path, line, side, body }) => ({ path, line, side, body })) }
          : {}),
      });
      if (drafts.length)
        removeDrafts(
          prDraftKey,
          drafts.map((d) => d.id),
        );
      p.onActed?.("review");
    },
    [data.operations, p, pr, prDraftKey, removeDrafts],
  );

  const failedTests = normalizedUnit?.summary.failed ?? 0;
  const unitFailed =
    checks.unitResult?.passed === false || (checks.unitResult?.failureCount ?? 0) > 0;
  const failedBadge =
    failedTests > 0 ? failedTests : unitFailed ? (checks.unitResult?.failureCount ?? 0) : 0;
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
      onSelect: () => void versionCompare.openCompare(),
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
  const effectiveSteps = p.initialSteps ?? data.steps;
  const showRecoveryCard =
    activeTab === "summary" &&
    pr !== null &&
    recovery !== null &&
    (pr.state === "needs_attention" || hasSafetyBlock);
  const op = (fn: () => Promise<unknown>) =>
    data.canOperate ? async () => void (await fn()) : undefined;
  const renderReviewPopover = (trigger: ReactElement, controlled?: boolean) =>
    pr && pr.state !== "closed" ? (
      <SapPrReviewPopover
        disabled={!data.canOperate}
        hasOwnerThread={hasOwnerThread}
        onOpenChange={controlled ? setReviewPopoverOpen : undefined}
        onRemoveDraft={(id) => removeDraft(prDraftKey, id)}
        onSubmitReview={handleSubmitReview}
        open={controlled ? reviewPopoverOpen : undefined}
        pendingDrafts={pendingDrafts}
        trigger={trigger}
      />
    ) : null;
  const jumpToCode = useCallback(
    (target: {
      readonly path?: string | undefined;
      readonly objectName?: string | undefined;
      readonly line?: number | undefined;
    }) => {
      if (target.path) {
        const key = normalizeSapDiffFileKey(target.path);
        setCollapsedPaths((prev) => (prev[key] ? { ...prev, [key]: false } : prev));
      } else if (target.objectName) {
        const upper = target.objectName.trim().toUpperCase();
        setCollapsedPaths((prev) => {
          const next = { ...prev };
          let changed = false;
          for (const dp of diffPaths) {
            if (dp.toUpperCase().includes(upper)) {
              const k = normalizeSapDiffFileKey(dp);
              if (next[k]) {
                next[k] = false;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }
      setJumpTarget((prev) => ({
        path: target.path,
        objectName: target.objectName,
        line: target.line && target.line > 0 ? target.line : 1,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      selectTab("code");
    },
    [diffPaths, selectTab],
  );

  const hasContent = pr || p.initialDiff !== undefined;

  return (
    <div
      className={cn(
        "@container/pr-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        p.className,
      )}
      data-slot="sap-pr-workspace"
    >
      <SapPrHeader
        activeJob={activeJob}
        activeTab={activeTab}
        atcFindingCount={checks.effectiveAtc.summary.total}
        baseEnv={baseEnv}
        canOperate={data.canOperate}
        closeConfirmOpen={closeConfirmOpen}
        closePending={closeAction.pending}
        failedTestCount={failedBadge}
        isPublishBusy={isPublishBusy}
        menuItems={menuItems}
        onBack={p.onBack}
        onCancelClose={() => setCloseConfirmOpen(false)}
        onConfirmClose={() => void closeAction.run()}
        onPublish={() => void publishAction.run()}
        onSelectTab={selectTab}
        pendingDraftCount={pendingDrafts.length}
        pr={pr}
        prNumber={p.prNumber}
        publishDisabledReason={publishDisabledReason}
        publishStatus={publishAction.status}
        renderReviewPopover={renderReviewPopover}
        transport={transport}
        unitFailed={unitFailed}
      />

      {pr && (
        <div className="shrink-0" data-slot="sap-pr-zone-c">
          <SapPrMergeStatusBanner
            activeJob={activeJob}
            onAcceptSapState={op(() => data.operations.acceptSapState())}
            onDetachDependency={op(() => data.operations.detachDependency())}
            onFixWithAgent={host.agent.dispatchAction ? handleFixPrWithAgent : undefined}
            onOpenAtcTab={() => selectTab("atc")}
            onOpenParentPr={p.onOpenParentPr}
            onOpenStepsTab={() => selectTab("steps")}
            onOpenTransport={(tr) => void host.navigation.openLink?.(formatSapTransportUri(tr))}
            onRebindDependency={op(() => data.operations.rebindDependency())}
            onRecheck={op(() => data.operations.recheck())}
            onReconcile={
              data.canOperate
                ? async () => (await data.operations.reconcile(), p.onActed?.("reconcile"))
                : undefined
            }
            onResumeMerge={op(() => data.operations.resumeMerge())}
            onRetryPublish={publishDisabledReason ? undefined : () => publishAction.run()}
            onSyncBaseline={
              data.canOperate
                ? async () => (await data.operations.syncBaseline(), p.onActed?.("sync"))
                : undefined
            }
            pr={pr}
          />
        </div>
      )}

      {!pr && p.initialDiff === undefined && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {showWorkspaceSkeleton ? (
            <div className="p-3" data-slot="sap-pr-workspace-skeleton">
              <SapPrListSkeleton count={3} label="Загрузка SAP PR" />
            </div>
          ) : !data.loading ? (
            <SapEmptyState
              action={
                <PrActionBtn
                  label="Повторить"
                  onRun={() =>
                    void data.operations.hydrate({
                      force: true,
                      repository: p.repository,
                      prNumber: p.prNumber,
                      workspaceId: p.workspaceId,
                    })
                  }
                  pendingLabel={data.isConnected ? "Загрузка…" : "Подключение…"}
                  size="xs"
                />
              }
              description={
                data.isConnected
                  ? `Не удалось загрузить данные SAP PR #${p.prNumber}.`
                  : "Проверьте подключение к серверу SAP ADE и повторите загрузку."
              }
              title={data.isConnected ? "PR не найден" : "Нет подключения к SAP ADE"}
            />
          ) : null}
        </div>
      )}

      {hasContent && activeTab === "summary" && (
        <SapPrOverviewTab
          activityError={data.activityError}
          additions={data.view?.metadata.additions ?? 0}
          baseEnv={baseEnv}
          canOperate={data.canOperate}
          changedFiles={changedFiles}
          comments={data.view?.comments ?? []}
          deletions={data.view?.metadata.deletions ?? 0}
          effectiveAtc={checks.effectiveAtc}
          failedTestCount={failedBadge}
          normalizedUnit={normalizedUnit}
          onAcceptSapState={op(() => data.operations.acceptSapState())}
          onAddComment={
            pr ? async (body) => void (await data.operations.addComment(body)) : undefined
          }
          onCloseVersionCompare={versionCompare.closeCompare}
          onFixWithAgent={
            pr && host.agent.dispatchAction ? () => handleFixPrWithAgent(pr) : undefined
          }
          onOpenParentPr={p.onOpenParentPr}
          onRecheck={op(() => data.operations.recheck())}
          onReconcile={
            data.canOperate
              ? async () => (await data.operations.reconcile(), p.onActed?.("reconcile"))
              : undefined
          }
          onResumeMerge={op(() => data.operations.resumeMerge())}
          onSelectTab={selectTab}
          pendingDraftCount={pendingDrafts.length}
          planStepCount={extractPlanStepCount(pr, effectiveSteps, data.planStepCount)}
          pr={pr}
          recovery={recovery}
          renderReviewPopover={renderReviewPopover}
          showRecoveryCard={showRecoveryCard}
          showVersionCompareClose={p.versionCompare === undefined}
          unitFailed={unitFailed}
          unitLoading={checks.unitLoading}
          versionCompare={versionCompare.cardProps}
        />
      )}

      {hasContent && activeTab === "code" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrCodeTab
            atcResult={checks.effectiveAtc.result}
            collapsedPaths={collapsedPaths}
            commitOid={selectedCommitOid}
            commits={data.view?.commits ?? []}
            diffScopeKey={prDraftKey}
            error={data.diffError}
            FileDiffComponent={p.FileDiffComponent}
            hideTestFiles={hideTestFiles}
            jumpTarget={jumpTarget}
            loading={p.initialDiff === undefined ? data.diffLoading : false}
            onAddReviewDraft={pr ? (i) => addDraft(prDraftKey, i) : undefined}
            onClearCommitFilter={() => setSelectedCommitOid(null)}
            onCollapsedPathsChange={setCollapsedPaths}
            onDeleteInlineComment={data.operations.deleteInlineComment ?? p.onDeleteInlineComment}
            onFixAtcWithAgent={(f: MappedDiffAtcFinding) => handleFixAtcFindings([f.finding])}
            onHideTestFilesChange={setHideTestFiles}
            onLoadDiffFileContents={
              pr
                ? (i) =>
                    data.operations.loadDiffFileContents({
                      path: i.path,
                      ...(i.commitOid ? { commitOid: i.commitOid } : {}),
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
            onRetryDiff={() => void data.refreshDiff()}
            onSelectCommitOid={setSelectedCommitOid}
            onSelectUnitMethod={(b: MethodUnitBadgeSummary) => {
              setFocusedMethodName(b.methodName);
              selectTab("tests");
            }}
            onUpdateInlineComment={data.operations.updateInlineComment ?? p.onUpdateInlineComment}
            onUpdateReviewDraft={
              pr ? ({ id, body }) => updateDraft(prDraftKey, id, body) : undefined
            }
            outlineNodesByPath={p.outlineNodesByPath}
            patch={patch}
            pendingReviewComments={pendingDrafts}
            reviewThreads={data.view?.reviewThreads ?? []}
            unitResult={checks.unitResult}
          />
        </div>
      )}

      {hasContent && activeTab === "steps" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrStepsTab
            commitFilterOid={stepsCommitFilter}
            commits={data.view?.commits ?? []}
            diffPaths={diffPaths}
            error={data.stepsError}
            loading={data.stepsLoading}
            mode={stepsMode}
            onClearCommitFilter={() => setStepsCommitFilter(null)}
            onEnsureSteps={(force) => data.refreshSteps(force)}
            onModeChange={(nextMode) => {
              setStepsMode(nextMode);
              if (nextMode === "plan") setStepsCommitFilter(null);
            }}
            onOpenCode={({ path, objectName }) => jumpToCode({ path, objectName, line: 1 })}
            steps={effectiveSteps}
          />
        </div>
      )}

      {hasContent && activeTab === "commits" && (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" role="tabpanel">
          <SapPrCommitsTab
            commits={data.view?.commits ?? []}
            loading={data.loading}
            onEnsureSteps={() => data.refreshSteps()}
            onOpenCommitSteps={(c) => {
              setStepsMode("history");
              setStepsCommitFilter(c.oid);
              selectTab("steps");
            }}
            onSelectCommitDiff={(c) => {
              setSelectedCommitOid(c.oid);
              selectTab("code");
            }}
            selectedCommitOid={selectedCommitOid}
            steps={effectiveSteps}
            stepsLoading={data.stepsLoading}
          />
        </div>
      )}

      {hasContent && activeTab === "atc" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrAtcTab
            effectiveAtc={checks.effectiveAtc}
            error={checks.atcError}
            isMerged={pr?.state === "merged"}
            loading={checks.atcLoading}
            onEnsureVariantsLoaded={checks.ensureAtcVariantsLoaded}
            onFixFindings={handleFixAtcFindings}
            onOpenFinding={(finding) =>
              p.onOpenAtcFinding
                ? p.onOpenAtcFinding(finding)
                : jumpToCode({ objectName: finding.objectName, line: finding.line })
            }
            onRunAtc={checks.runAtc}
            onSelectedVariantChange={checks.setSelectedAtcVariant}
            onSelectTargetKey={checks.setSelectedAtcTargetKey}
            selectedTarget={checks.selectedAtcTarget}
            selectedVariant={checks.selectedAtcVariant}
            targetObjects={checks.atcTargetObjects}
            variants={checks.atcVariants}
            variantsLoading={checks.atcVariantsLoading}
            workspaceId={resolvedWsId}
          />
        </div>
      )}

      {hasContent && activeTab === "tests" && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrTestsTab
            baseEnv={baseEnv}
            error={checks.unitError}
            focusedMethodName={focusedMethodName}
            loading={checks.unitLoading}
            objectName={checks.selectedUnitTarget.objectName}
            objectType={checks.selectedUnitTarget.objectType}
            onCreateTestsWithAgent={async () =>
              void (await host.agent.dispatchAction?.(
                buildCreateUnitTestsActionEvent({
                  ...checks.selectedUnitTarget,
                  environment: baseEnv,
                }),
              ))
            }
            onDismissError={checks.dismissUnitError}
            onFixRunWithAgent={async () => {
              if (normalizedUnit) {
                await dispatchCustom(
                  "Исправить ошибку прогона ABAP Unit",
                  buildUnitRunFailureMarkdown(checks.selectedUnitTarget, normalizedUnit),
                );
              }
            }}
            onFixWithAgent={async (m: NormalizedAbapUnitMethod) =>
              void (await host.agent.dispatchAction?.(
                buildUnitFixActionEvent({
                  objectType: m.objectType ?? checks.selectedUnitTarget.objectType,
                  objectName: m.objectName ?? checks.selectedUnitTarget.objectName,
                  failedMethods: [m],
                  environment: baseEnv,
                }),
              ))
            }
            onOpenSourceLine={(t) =>
              jumpToCode({
                objectName: t.objectName ?? checks.selectedUnitTarget.objectName,
                line: t.line,
              })
            }
            onRerunTest={() => checks.runUnit()}
            onRunAll={() => checks.runUnit()}
            onSelectTargetKey={checks.setSelectedUnitTargetKey}
            progress={p.unitProgressOverride}
            targetMethodByTestKey={targetMethodByTestKey}
            targetObjects={checks.unitTargetObjects}
            unitResult={checks.unitResult}
            unitSupported={checks.unitTestable}
          />
        </div>
      )}
    </div>
  );
}
