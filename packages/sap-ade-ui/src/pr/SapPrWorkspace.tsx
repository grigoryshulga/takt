import type { FileDiff } from "@pierre/diffs/react";
import { parsePatchFiles } from "@pierre/diffs";
import { ArrowLeftIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildAtcFixActionEvent, requestAtcCheck } from "../atc/atcModel";
import type { SapAtcCheckResult, SapPrDiffResult, SapUnitRunResult } from "../core/sapRpcTypes";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapIconButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import {
  extractAbapMethodAnchors,
  matchUnitTestsToMethods,
  type AbapMethodOutlineNode,
  type MethodUnitBadgeSummary,
} from "../diff/abapMethodAnchors";
import type { MappedDiffAtcFinding } from "../diff/diffAtcMarkers";
import { useSapHost } from "../host/SapHostContext";
import type { SapPrNativeReference } from "../host/types";
import {
  buildCreateUnitTestsActionEvent,
  buildUnitFixActionEvent,
  normalizeAbapUnitResult,
  unitObjectRpcType,
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { isSapTestClassPath, parseSapDiffObjectLabel } from "./sapDiffObjectLabel";
import { SapPrActivityComments } from "./SapPrActivityComments";
import { SapPrCodeTab, type SapPrCodeJumpTarget } from "./SapPrCodeTab";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { formatSapPrEnv, makeCanonicalEnvProfile } from "./sapPrFormatting";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrTestsTab, type SapPrUnitRunProgress } from "./SapPrTestsTab";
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
  readonly autoRunChecks?: boolean | undefined;
  readonly initialDiff?: SapPrDiffResult | null | undefined;
  readonly initialAtcResult?: SapAtcCheckResult | null | undefined;
  readonly initialUnitResult?: SapUnitRunResult | null | undefined;
  readonly atcLoadingOverride?: boolean | undefined;
  readonly atcErrorOverride?: string | null | undefined;
  readonly unitLoadingOverride?: boolean | undefined;
  readonly unitProgressOverride?: SapPrUnitRunProgress | null | undefined;
  readonly unitErrorOverride?: string | null | undefined;
  readonly outlineNodesByPath?:
    | Readonly<Record<string, readonly AbapMethodOutlineNode[]>>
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
      const files = parsePatchFiles(trimmed).flatMap((group) => group.files);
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

/**
 * Dedicated SAP PR Workspace (`ADR-D2-05`) combining interactive ATC diff annotations (`#130`)
 * and ABAP Unit results in a dedicated «Тесты» tab (`#133`) on a single flat T3Code surface.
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
  autoRunChecks = false,
  initialDiff,
  initialAtcResult,
  initialUnitResult,
  atcLoadingOverride,
  atcErrorOverride,
  unitLoadingOverride,
  unitProgressOverride,
  unitErrorOverride,
  outlineNodesByPath,
  FileDiffComponent,
  className,
}: SapPrWorkspaceProps) {
  const host = useSapHost();
  const [activeTab, setActiveTab] = useState<SapPrWorkspaceTab>(initialTab);
  const [selectedCommitOid, setSelectedCommitOid] = useState<string | null>(null);
  const [focusedMethodName, setFocusedMethodName] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<SapPrCodeJumpTarget | null>(null);
  const [hideTestFiles, setHideTestFiles] = useState(false);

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
  const lastDiffRequestKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ATC and ABAP Unit RPC requests and invalidates seq refs on unmount or scope change
  useEffect(() => {
    return () => {
      atcSeqRef.current += 1;
      atcAbortRef.current?.abort();
      atcAbortRef.current = null;
      unitSeqRef.current += 1;
      unitAbortRef.current?.abort();
      unitAbortRef.current = null;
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
  const resolvedEnvId = data.environmentId ?? environmentId ?? host.environment.environmentId;
  const resolvedWorkspaceId = workspaceId ?? pr?.workspaceId ?? "";
  const effectiveDiff = initialDiff !== undefined ? initialDiff : data.diff;
  const patch = effectiveDiff?.patch ?? "";
  const baseEnv = formatSapPrEnv(pr?.baseEnv);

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
        { signal: controller.signal },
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
      const files = parsePatchFiles(patch.trim()).flatMap((group) => group.files);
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

  return (
    <div
      className={cn(
        "@container flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        className,
      )}
      data-slot="sap-pr-workspace"
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {onBack ? (
            <SapIconButton
              aria-label="Назад к списку PR"
              icon={ArrowLeftIcon}
              label="Назад к списку PR"
              onClick={onBack}
              size="icon-sm"
            />
          ) : null}
          <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
            {`PR#${prNumber}`}
          </span>
          <h2 className="min-w-0 flex-1 truncate font-semibold text-sm text-foreground">
            {pr?.title ?? `SAP PR #${prNumber}`}
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
          {data.view?.metadata.transport ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {data.view.metadata.transport}
            </span>
          ) : null}
        </div>
      </header>

      <nav
        aria-label="Разделы SAP PR"
        className="flex min-w-0 items-center gap-1 overflow-x-auto border-b border-border/60 px-3 py-1 [scrollbar-width:none]"
        data-slot="sap-pr-workspace-tabs"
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
      </nav>

      {activeTab === "summary" ? (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
          data-slot="sap-pr-summary-tab"
          role="tabpanel"
        >
          {pr ? <SapPrMergeStatusBanner activeJob={data.view?.activeJob ?? null} pr={pr} /> : null}
          {pr?.body ? (
            <p className="whitespace-pre-wrap break-words text-xs text-foreground leading-relaxed">
              {pr.body}
            </p>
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
      ) : null}

      {activeTab === "code" ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel">
          <SapPrCodeTab
            atcError={effectiveAtcError}
            atcLoading={effectiveAtcLoading}
            atcResult={atcResult}
            commitOid={selectedCommitOid}
            error={data.diffError}
            FileDiffComponent={FileDiffComponent}
            hideTestFiles={hideTestFiles}
            jumpTarget={jumpTarget}
            loading={initialDiff === undefined ? data.diffLoading : false}
            onClearCommitFilter={() => setSelectedCommitOid(null)}
            onHideTestFilesChange={setHideTestFiles}
            onCreateInlineComment={
              pr
                ? async (input) => {
                    await data.operations.submitReview({
                      verdict: "comment",
                      comments: [
                        {
                          path: input.path,
                          line: input.line,
                          side: input.side,
                          body: input.body,
                        },
                      ],
                    });
                  }
                : undefined
            }
            onDismissAtcError={() => setAtcErrorDismissed(true)}
            onDismissCleanRunBanner={() => setCleanBannerDismissed(true)}
            onFixAtcWithAgent={handleFixAtcWithAgent}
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
            onSelectUnitMethod={handleSelectUnitMethodFromDiff}
            outlineNodesByPath={outlineNodesByPath}
            patch={patch}
            reviewThreads={data.view?.reviewThreads ?? []}
            showCleanRunBanner={showCleanRunBanner}
            unitResult={unitResult}
          />
        </div>
      ) : null}

      {activeTab === "commits" ? (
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

      {activeTab === "tests" ? (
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
