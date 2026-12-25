import { parseDiffFromFile, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import {
  ArrowLeftRightIcon,
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  Code2Icon,
  RefreshCwIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintVirtualFile } from "../abaplint/abaplintTypes";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  formatEnvLabel,
  formatSapLandscapeError,
  objectTypeCode,
  type SapEnvironment,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import type { SapCompareEnvsResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import {
  evaluateSapEnvAvailability,
  type SapLandscapeEnvironmentsMap,
} from "../core/ui/SapEnvSwitcher";
import { SapModal } from "../core/ui/SapModal";
import { SapDiffSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn } from "../core/ui/cn";
import { AbapOutlineHeader } from "../navigation/AbapBreadcrumbsBar";
import { isOutlineObjectType } from "../navigation/useAbapOutline";
import { SapCodeNavigationTooltip } from "../navigation/SapCodeNavigationTooltip";
import {
  PIERRE_CODE_NAV_UNSAFE_CSS,
  usePierreCodeNavigation,
  type PierreNavigableFileContext,
} from "../navigation/usePierreCodeNavigation";

const ALL_LANDSCAPE_ENVS: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];

const COMPARABLE_OBJECT_TYPES: ReadonlySet<string> = new Set([
  "CLASS",
  "CLAS",
  "INTERFACE",
  "INTF",
  "REPORT",
  "PROG",
  "INCLUDE",
  "INCL",
  "FUNCTION",
  "FUNC",
]);

export function isCrossEnvComparableObjectType(objectType: string | null | undefined): boolean {
  if (!objectType) return false;
  return COMPARABLE_OBJECT_TYPES.has(objectType.trim().toUpperCase());
}

const ENV_DOT_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const ENV_PILL_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  TEST: "border-[var(--sap-env-test)]/55 bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/55 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_ACCESS_DESCRIPTION: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Разработка",
  DEV_DATA: "Только чтение",
  TEST: "Только чтение",
  PRD: "Ограничено",
};

const crossEnvUnsafeCss = `
:host {
  --diffs-bg: var(--code-background, var(--background));
  --diffs-fg: var(--code-foreground, var(--foreground));
  --diffs-font-family: var(--font-mono);
  --diffs-header-font-family: var(--font-sans);
  --diffs-font-size: 12.5px;
  --diffs-line-height: 20px;
}
${PIERRE_CODE_NAV_UNSAFE_CSS}
`;

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => observer.disconnect();
}

function getThemeSnapshot(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function virtualFilenameForObject(objectType: string, objectName: string): string {
  const cleanName = objectName.trim().toLowerCase() || "object";
  const code = objectTypeCode(objectType);
  if (code === "CLAS") return `${cleanName}.clas.abap`;
  if (code === "INTF") return `${cleanName}.intf.abap`;
  if (code === "FUNC") return `${cleanName}.fugr.abap`;
  return `${cleanName}.prog.abap`;
}

export function buildFileDiffFromCompareResult(
  result: SapCompareEnvsResult,
  filename: string,
): FileDiffMetadata | null {
  const oldText = result.target.exists ? result.target.source : "";
  const newText = result.source.exists ? result.source.source : "";
  if (oldText || newText) {
    return parseDiffFromFile(
      { name: filename, contents: oldText, lang: "abap" },
      { name: filename, contents: newText, lang: "abap" },
    );
  }
  if (result.unifiedDiff.trim()) {
    try {
      const parsed = parsePatchFiles(result.unifiedDiff, { throwOnError: false });
      return parsed[0]?.files[0] ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveCandidateTargetEnvs(
  sourceEnv: SapEnvironment,
  availableEnvs?: readonly SapEnvironment[] | undefined,
): SapEnvironment[] {
  const pool = availableEnvs && availableEnvs.length > 0 ? availableEnvs : ALL_LANDSCAPE_ENVS;
  const seen = new Set<SapEnvironment>();
  const out: SapEnvironment[] = [];
  for (const env of pool) {
    if (env === sourceEnv || env === "DEV_DATA" || seen.has(env)) continue;
    seen.add(env);
    out.push(env);
  }
  if (out.length === 0) {
    for (const env of ALL_LANDSCAPE_ENVS) {
      if (env !== sourceEnv && env !== "DEV_DATA" && !seen.has(env)) {
        seen.add(env);
        out.push(env);
      }
    }
  }
  return out;
}

export function swapCrossEnvPair(
  sourceEnv: SapEnvironment,
  targetEnv: SapEnvironment,
): { readonly sourceEnv: SapEnvironment; readonly targetEnv: SapEnvironment } {
  return { sourceEnv: targetEnv, targetEnv: sourceEnv };
}

function defaultTargetEnvFor(
  sourceEnv: SapEnvironment,
  candidates: readonly SapEnvironment[],
): SapEnvironment {
  if (sourceEnv !== "TEST" && candidates.includes("TEST")) return "TEST";
  if (sourceEnv !== "PRD" && candidates.includes("PRD")) return "PRD";
  return candidates[0] ?? (sourceEnv === "DEV" ? "TEST" : "DEV");
}

function EnvPill({ env }: { readonly env: SapEnvironment }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-medium font-mono text-3xs leading-none",
        ENV_PILL_CLASS[env],
      )}
      data-env-badge={env}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASS[env])}
      />
      <span>{formatEnvLabel(env)}</span>
    </span>
  );
}

export interface CrossEnvDiffPaneProps {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly client: SapApiClient;
  readonly nav?: SapLaneNavigation | undefined;
  readonly abaplintClient?: AbaplintClient | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly method?: string | undefined;
  readonly initialSourceEnv?: SapEnvironment | undefined;
  readonly initialTargetEnv?: SapEnvironment | undefined;
  readonly availableEnvs?: readonly SapEnvironment[] | undefined;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly initialLayout?: "unified" | "split" | undefined;
  readonly initialResult?: SapCompareEnvsResult | null | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
  readonly className?: string | undefined;
}

export function CrossEnvDiffPane({
  workspaceId,
  profileId,
  client,
  nav,
  abaplintClient,
  objectType,
  objectName,
  method,
  initialSourceEnv = "DEV",
  initialTargetEnv,
  availableEnvs,
  environments,
  initialLayout = "unified",
  initialResult = null,
  FileDiffComponent = FileDiff,
  className,
}: CrossEnvDiffPaneProps) {
  const [sourceEnv, setSourceEnv] = useState<SapEnvironment>(initialSourceEnv);
  const initialCandidates = resolveCandidateTargetEnvs(initialSourceEnv, availableEnvs);
  const [targetEnv, setTargetEnv] = useState<SapEnvironment>(() => {
    if (initialTargetEnv && initialTargetEnv !== initialSourceEnv) {
      return initialTargetEnv;
    }
    return defaultTargetEnvFor(initialSourceEnv, initialCandidates);
  });
  const [layout, setLayout] = useState<"unified" | "split">(initialLayout);
  const [result, setResult] = useState<SapCompareEnvsResult | null>(initialResult);
  const [loading, setLoading] = useState<boolean>(initialResult === null);
  const [error, setError] = useState<string>("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showIdenticalSource, setShowIdenticalSource] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const skipInitialFetchRef = useRef(initialResult !== null);
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );
  const diffThemes = useSapCodeThemes();

  const targetCandidates = useMemo(
    () => resolveCandidateTargetEnvs(sourceEnv, availableEnvs),
    [availableEnvs, sourceEnv],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads cross-env diff from sap.compare.envs when environments, object, or manual refresh changes
  useEffect(() => {
    if (skipInitialFetchRef.current && reloadNonce === 0) {
      skipInitialFetchRef.current = false;
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setShowIdenticalSource(false);
    void client
      .request(
        "sap.compare.envs",
        {
          ...(workspaceId ? { workspaceId } : {}),
          ...(profileId ? { profileId } : {}),
          sourceEnv,
          targetEnv,
          objectType,
          objectName,
          ...(method ? { method } : {}),
        },
        {
          signal: controller.signal,
          timeoutMs: 60_000,
          caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
        },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setResult(response);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setResult(null);
        setLoading(false);
        setError(
          formatSapLandscapeError(
            cause,
            targetEnv,
            `Не удалось сравнить ${formatEnvLabel(sourceEnv)} и ${formatEnvLabel(targetEnv)}.`,
          ),
        );
      });
    return () => controller.abort();
  }, [
    client,
    method,
    objectName,
    objectType,
    profileId,
    reloadNonce,
    sourceEnv,
    targetEnv,
    workspaceId,
  ]);

  const filename = useMemo(
    () => virtualFilenameForObject(objectType, objectName),
    [objectName, objectType],
  );

  const fileDiff = useMemo(
    () => (result ? buildFileDiffFromCompareResult(result, filename) : null),
    [filename, result],
  );

  const navFiles = useMemo<readonly AbaplintVirtualFile[]>(() => {
    const content = result?.source.exists
      ? result.source.source
      : result?.target.exists
        ? result.target.source
        : "";
    if (!content) return [];
    return [
      {
        filename,
        content,
        objectType: objectTypeCode(objectType),
        objectName: objectName.toUpperCase(),
      },
    ];
  }, [filename, objectName, objectType, result]);

  const fileContext = useMemo<PierreNavigableFileContext>(
    () => ({
      filename,
      objectType: objectTypeCode(objectType),
      objectName: objectName.toUpperCase(),
      method,
      lines: result?.source.exists ? result.source.source.split("\n") : [],
      deletionLines: result?.target.exists ? result.target.source.split("\n") : [],
    }),
    [filename, method, objectName, objectType, result],
  );

  const resolveFileForNode = useCallback(() => fileContext, [fileContext]);

  const codeNav = usePierreCodeNavigation({
    enabled: Boolean(result && (result.source.exists || result.target.exists)),
    workspaceId,
    apiClient: client,
    nav,
    abaplintClient,
    files: navFiles,
    targetEnv: sourceEnv,
    profileId,
    inDiff: true,
    containerRef,
    resolveFileForNode,
  });

  const diffOptions = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      diffStyle: layout,
      theme: diffThemes,
      themeType,
      preferredHighlighter: "highlights",
      overflow: "scroll",
      disableLineNumbers: false,
      expansionLineCount: 20,
      lineDiffType: "word",
      diffIndicators: "classic",
      unsafeCSS: crossEnvUnsafeCss,
      onPostRender: (node, _instance, phase) => {
        if (phase !== "unmount" && node instanceof HTMLElement) {
          codeNav.attachShadowRoot(node);
        }
      },
    }),
    [codeNav, diffThemes, layout, themeType],
  );

  const handleSwapEnvs = () => {
    const prevSource = sourceEnv;
    const prevTarget = targetEnv;
    setSourceEnv(prevTarget);
    setTargetEnv(prevSource);
  };

  const handleSelectTargetEnv = (nextTarget: SapEnvironment) => {
    if (nextTarget === targetEnv || nextTarget === sourceEnv) return;
    setTargetEnv(nextTarget);
  };

  const sourceLabel = formatEnvLabel(sourceEnv);
  const targetLabel = formatEnvLabel(targetEnv);

  const missingBanner = useMemo(() => {
    if (!result) return null;
    if (!result.source.exists && !result.target.exists) {
      return `Объект отсутствует в ${sourceLabel} и ${targetLabel}.`;
    }
    if (!result.source.exists) {
      return `Объект отсутствует в ${sourceLabel} (есть в ${targetLabel}).`;
    }
    if (!result.target.exists) {
      return `Объект отсутствует в ${targetLabel} (есть в ${sourceLabel}).`;
    }
    return null;
  }, [result, sourceLabel, targetLabel]);

  const identicalSourceText =
    result && result.identical && result.source.exists ? result.source.source : "";
  const showDiffSkeleton = useDelayedLoading(loading && !result);

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", className)}
      data-slot="cross-env-diff-pane"
      data-source-env={sourceEnv}
      data-target-env={targetEnv}
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-muted/25 px-3 py-2"
        data-slot="cross-env-diff-header"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5" data-slot="cross-env-pair">
            <EnvPill env={sourceEnv} />
            <span aria-hidden="true" className="text-muted-foreground text-xs">
              ↔
            </span>
            <EnvPill env={targetEnv} />
          </div>

          <div
            aria-label="Целевой контур сравнения"
            className="inline-flex items-center rounded-md border border-border/60 bg-muted/45 p-0.5"
            data-slot="cross-env-target-switcher"
            role="group"
          >
            {targetCandidates.map((env) => {
              const active = env === targetEnv;
              const availability = environments
                ? evaluateSapEnvAvailability({ env, environments, capability: "readSource" })
                : null;
              const disabled = availability ? !availability.available : false;
              const button = (
                <button
                  aria-pressed={active}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 font-medium font-mono text-3xs leading-tight transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45",
                    active
                      ? "bg-popover text-foreground shadow-xs/10"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  data-target-option={env}
                  disabled={disabled}
                  key={env}
                  onClick={() => handleSelectTargetEnv(env)}
                  type="button"
                >
                  {formatEnvLabel(env)}
                </button>
              );
              return availability?.disabledReason ? (
                <SapTooltip key={env} label={availability.disabledReason}>
                  {button}
                </SapTooltip>
              ) : (
                button
              );
            })}
          </div>

          {result ? (
            result.identical && result.source.exists && result.target.exists ? (
              <span
                className="inline-flex items-center rounded border border-border/60 bg-muted/60 px-2 py-0.5 font-medium text-3xs text-muted-foreground"
                data-slot="cross-env-identical-badge"
              >
                Идентично
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 font-mono text-2xs tabular-nums"
                data-slot="cross-env-diff-stats"
              >
                <span className="text-diff-addition-foreground">{`+${result.additions}`}</span>
                <span className="text-diff-deletion-foreground">{`-${result.deletions}`}</span>
              </span>
            )
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <div
            aria-label="Режим отображения диффа"
            className="inline-flex items-center rounded-md border border-border/60 bg-muted/45 p-0.5"
            data-slot="cross-env-layout-switcher"
            role="group"
          >
            <button
              aria-pressed={layout === "unified"}
              className={cn(
                "cursor-pointer rounded px-2 py-0.5 font-medium text-3xs leading-tight transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                layout === "unified"
                  ? "bg-popover text-foreground shadow-xs/10"
                  : "text-muted-foreground hover:text-foreground",
              )}
              data-layout-option="unified"
              onClick={() => setLayout("unified")}
              type="button"
            >
              Unified
            </button>
            <button
              aria-pressed={layout === "split"}
              className={cn(
                "cursor-pointer rounded px-2 py-0.5 font-medium text-3xs leading-tight transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                layout === "split"
                  ? "bg-popover text-foreground shadow-xs/10"
                  : "text-muted-foreground hover:text-foreground",
              )}
              data-layout-option="split"
              onClick={() => setLayout("split")}
              type="button"
            >
              Split
            </button>
          </div>

          <SapButton
            aria-label="Поменять контуры местами"
            data-slot="cross-env-swap-button"
            disabled={loading}
            onClick={handleSwapEnvs}
            size="xs"
            title={`Поменять местами ${sourceLabel} и ${targetLabel}`}
            variant="outline"
          >
            <ArrowLeftRightIcon aria-hidden="true" className="size-3.5" />
          </SapButton>

          <SapButton
            aria-label="Обновить сравнение"
            data-slot="cross-env-refresh-button"
            disabled={loading}
            onClick={() => setReloadNonce((n) => n + 1)}
            pending={loading}
            size="xs"
            title="Обновить сравнение"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden="true" className="size-3.5" />
          </SapButton>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-border/50 border-b bg-muted/15 px-3 py-1 font-mono text-3xs text-muted-foreground">
        <span className="truncate">
          {objectTypeCode(objectType)} {objectName.toUpperCase()}
          {method ? ` · ${method.toUpperCase()}` : ""}
        </span>
        <span className="shrink-0">{`${targetLabel} → ${sourceLabel}`}</span>
      </div>

      {result &&
      (result.source.exists || result.target.exists) &&
      isOutlineObjectType(objectType, filename) ? (
        <AbapOutlineHeader
          className="border-border/50 border-b px-3 py-1"
          client={client}
          containerRef={containerRef}
          env={result.source.exists ? sourceEnv : targetEnv}
          filename={filename}
          objectName={objectName}
          objectType={objectTypeCode(objectType)}
          onJumpToLine={(line) => {
            codeNav.scrollToLine(line);
          }}
          source={result.source.exists ? result.source.source : result.target.source}
          workspaceId={workspaceId}
        />
      ) : null}

      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
        ref={containerRef}
      >
        {loading && !result ? (
          showDiffSkeleton ? (
            <div data-slot="cross-env-loading">
              <SapDiffSkeleton count={6} label="Загрузка сравнения контуров" />
            </div>
          ) : (
            <div data-slot="cross-env-loading" />
          )
        ) : error ? (
          <div data-slot="cross-env-error">
            <SapAlert
              action={
                <SapButton
                  onClick={() => setReloadNonce((n) => n + 1)}
                  pending={loading}
                  pendingLabel="Загружаем…"
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              size="compact"
              title="Ошибка сравнения контуров"
              tone="warning"
            >
              {error}
            </SapAlert>
          </div>
        ) : result ? (
          <>
            {missingBanner ? (
              <div data-slot="cross-env-missing-banner">
                <SapAlert
                  size="compact"
                  title="Объект отсутствует на одном из контуров"
                  tone="info"
                >
                  {missingBanner}
                </SapAlert>
              </div>
            ) : null}

            {result.identical && result.source.exists && result.target.exists ? (
              <div
                className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3"
                data-slot="cross-env-identical-banner"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-sans text-xs text-foreground">
                    {`Объект идентичен в ${sourceLabel} и ${targetLabel}`}
                  </span>
                  {identicalSourceText ? (
                    <SapButton
                      onClick={() => setShowIdenticalSource((prev) => !prev)}
                      size="xs"
                      variant="outline"
                    >
                      <Code2Icon aria-hidden="true" className="size-3.5" />
                      {showIdenticalSource ? "Скрыть исходник" : "Показать исходник"}
                    </SapButton>
                  ) : null}
                </div>
                {showIdenticalSource && identicalSourceText ? (
                  <pre className="max-h-[55dvh] overflow-auto rounded-md border border-border/60 bg-code p-3 font-mono text-2xs leading-5 text-foreground">
                    {identicalSourceText}
                  </pre>
                ) : null}
              </div>
            ) : fileDiff ? (
              <section
                className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border bg-code"
                data-slot="cross-env-diff-viewer"
              >
                <FileDiffComponent fileDiff={fileDiff} options={diffOptions} />
              </section>
            ) : !missingBanner ? (
              <div className="rounded-lg border border-border bg-muted/25 p-3 text-xs text-muted-foreground">
                Нет различий для отображения.
              </div>
            ) : null}
          </>
        ) : null}

        <SapCodeNavigationTooltip
          anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
          preview={codeNav.hoverTarget?.preview ?? null}
          richCard={codeNav.hoverTarget?.richCard ?? null}
        />
      </div>
    </div>
  );
}

export interface CrossEnvDiffModalProps extends Omit<CrossEnvDiffPaneProps, "className"> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function CrossEnvDiffModal({
  open,
  onOpenChange,
  objectType,
  objectName,
  method,
  ...paneProps
}: CrossEnvDiffModalProps) {
  const code = objectTypeCode(objectType);
  const subtitle = `${code} ${objectName.toUpperCase()}${method ? ` · ${method.toUpperCase()}` : ""}`;
  return (
    <SapModal
      flushBody
      maxWidth="2xl"
      onOpenChange={onOpenChange}
      open={open}
      subtitle={subtitle}
      title="Сравнение контуров"
    >
      {open ? (
        <CrossEnvDiffPane
          {...paneProps}
          method={method}
          objectName={objectName}
          objectType={objectType}
        />
      ) : null}
    </SapModal>
  );
}

export interface CrossEnvCompareButtonProps {
  readonly sourceEnv?: SapEnvironment | undefined;
  readonly selectedTargetEnv?: SapEnvironment | undefined;
  readonly availableEnvs?: readonly SapEnvironment[] | undefined;
  readonly environments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly onSelectTargetEnv: (targetEnv: SapEnvironment) => void;
  readonly disabled?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
}

export function CrossEnvCompareButton({
  sourceEnv = "DEV",
  selectedTargetEnv,
  availableEnvs,
  environments,
  onSelectTargetEnv,
  disabled = false,
  defaultOpen = false,
  className,
}: CrossEnvCompareButtonProps) {
  const [open, setOpen] = useState(defaultOpen);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const candidates = useMemo(
    () => resolveCandidateTargetEnvs(sourceEnv, availableEnvs),
    [availableEnvs, sourceEnv],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the compare environment popover on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div
      className={cn("relative inline-flex", className)}
      data-slot="cross-env-compare-button"
      ref={rootRef}
    >
      <SapButton
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        size="xs"
        variant="outline"
      >
        <ArrowUpDownIcon aria-hidden="true" className="size-3.5" />
        <span>Сравнить</span>
        <ChevronDownIcon aria-hidden="true" className="size-3 opacity-75" />
      </SapButton>

      {open ? (
        <div
          className="dropdown-glass absolute top-full right-0 z-50 mt-1.5 min-w-[210px] rounded-lg border border-border/60 p-1.5 text-popover-foreground shadow-md"
          data-slot="cross-env-compare-menu"
          role="menu"
        >
          <div className="px-2 py-1 font-sans text-3xs text-muted-foreground">
            {`Сравнить ${formatEnvLabel(sourceEnv)} со средой`}
          </div>
          <div className="flex flex-col gap-0.5">
            {candidates.map((env) => {
              const availability = environments
                ? evaluateSapEnvAvailability({ env, environments, capability: "readSource" })
                : null;
              const isDisabled = availability ? !availability.available : false;
              const isSelected = selectedTargetEnv === env;
              const item = (
                <button
                  className={cn(
                    "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45",
                    isSelected && "bg-muted/60",
                  )}
                  data-compare-env={env}
                  disabled={isDisabled}
                  key={env}
                  onClick={() => {
                    setOpen(false);
                    onSelectTargetEnv(env);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <EnvPill env={env} />
                    <span className="truncate font-sans text-2xs text-muted-foreground">
                      {ENV_ACCESS_DESCRIPTION[env]}
                    </span>
                  </span>
                  {isSelected ? (
                    <CheckIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                </button>
              );
              return availability?.disabledReason ? (
                <SapTooltip key={env} label={availability.disabledReason}>
                  {item}
                </SapTooltip>
              ) : (
                item
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
