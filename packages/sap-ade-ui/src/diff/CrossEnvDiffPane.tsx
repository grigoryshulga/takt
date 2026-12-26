import { parseDiffFromFile, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import type { FileDiff } from "@pierre/diffs/react";
import { ArrowLeftRightIcon, ArrowUpDownIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  formatEnvLabel,
  formatSapLandscapeError,
  objectTypeCode,
  type SapEnvironment,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapCompareEnvsResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import {
  evaluateSapEnvAvailability,
  type SapLandscapeEnvironmentsMap,
} from "../core/ui/SapEnvSwitcher";
import { SapModal } from "../core/ui/SapModal";
import { SapDiffSkeleton } from "../core/ui/SapSkeleton";
import { cn } from "../core/ui/cn";
import { SapDiffCodeView } from "./SapDiffCodeView";

const ALL_ENVS: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];
const COMPARABLE = new Set([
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

export const isCrossEnvComparableObjectType = (t: string | null | undefined): boolean =>
  Boolean(t && COMPARABLE.has(t.trim().toUpperCase()));

export function buildFileDiffFromCompareResult(
  result: SapCompareEnvsResult,
  filename: string,
): FileDiffMetadata | null {
  const oldText = result.target.exists ? result.target.source : "";
  const newText = result.source.exists ? result.source.source : "";
  if (oldText || newText)
    return parseDiffFromFile(
      { name: filename, contents: oldText, lang: "abap" },
      { name: filename, contents: newText, lang: "abap" },
    );
  try {
    return result.unifiedDiff.trim()
      ? (parsePatchFiles(result.unifiedDiff, { throwOnError: false })[0]?.files[0] ?? null)
      : null;
  } catch {
    return null;
  }
}

export function resolveCandidateTargetEnvs(
  sourceEnv: SapEnvironment,
  availableEnvs?: readonly SapEnvironment[],
): SapEnvironment[] {
  const pick = (list: readonly SapEnvironment[]) => [
    ...new Set(list.filter((e) => e !== sourceEnv && e !== "DEV_DATA")),
  ];
  const out = pick(availableEnvs?.length ? availableEnvs : ALL_ENVS);
  return out.length ? out : pick(ALL_ENVS);
}

export const swapCrossEnvPair = (sourceEnv: SapEnvironment, targetEnv: SapEnvironment) => ({
  sourceEnv: targetEnv,
  targetEnv: sourceEnv,
});

export interface CrossEnvDiffPaneProps {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly client: SapApiClient;
  readonly nav?: SapLaneNavigation | undefined;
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

export function CrossEnvDiffPane(p: CrossEnvDiffPaneProps) {
  const initSrc = p.initialSourceEnv ?? "DEV";
  const [pair, setPair] = useState<{ src: SapEnvironment; tgt: SapEnvironment }>(() => {
    const c = resolveCandidateTargetEnvs(initSrc, p.availableEnvs);
    const tgt =
      p.initialTargetEnv && p.initialTargetEnv !== initSrc
        ? p.initialTargetEnv
        : c.includes("TEST")
          ? "TEST"
          : c.includes("PRD")
            ? "PRD"
            : (c[0] ?? "TEST");
    return { src: initSrc, tgt };
  });
  const [layout, setLayout] = useState<"unified" | "split">(p.initialLayout ?? "unified");
  const [showSource, setShowSource] = useState(false);
  const [state, setState] = useState<{
    res: SapCompareEnvsResult | null;
    loading: boolean;
    err: string;
  }>({ res: p.initialResult ?? null, loading: !p.initialResult, err: "" });
  const [nonce, setNonce] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches cross-env diff
  useEffect(() => {
    if (nonce === 0 && p.initialResult) return;
    const ctrl = new AbortController();
    void (async () => {
      setState((s) => ({ ...s, loading: true, err: "" }));
      try {
        const res = await p.client.request(
          "sap.compare.envs",
          {
            ...(p.workspaceId ? { workspaceId: p.workspaceId } : {}),
            ...(p.profileId ? { profileId: p.profileId } : {}),
            sourceEnv: pair.src,
            targetEnv: pair.tgt,
            objectType: p.objectType,
            objectName: p.objectName,
            ...(p.method ? { method: p.method } : {}),
          },
          { signal: ctrl.signal, timeoutMs: 60_000 },
        );
        if (!ctrl.signal.aborted) setState({ res, loading: false, err: "" });
      } catch (c: unknown) {
        if (!ctrl.signal.aborted)
          setState({
            res: null,
            loading: false,
            err: formatSapLandscapeError(c, pair.tgt, "Ошибка сравнения контуров."),
          });
      }
    })();
    return () => ctrl.abort();
  }, [
    nonce,
    p.client,
    p.initialResult,
    p.method,
    p.objectName,
    p.objectType,
    p.profileId,
    p.workspaceId,
    pair.src,
    pair.tgt,
  ]);

  const code = objectTypeCode(p.objectType);
  const ext =
    code === "CLAS" ? "clas" : code === "INTF" ? "intf" : code === "FUNC" ? "fugr" : "prog";
  const filename = `${p.objectName.trim().toLowerCase() || "object"}.${ext}.abap`;
  const fileDiff = state.res ? buildFileDiffFromCompareResult(state.res, filename) : null;
  const files = fileDiff
    ? [
        {
          path: filename,
          fileDiff,
          object: { type: code, name: p.objectName.toUpperCase() },
          block: p.method,
        },
      ]
    : [];
  const srcLbl = formatEnvLabel(pair.src);
  const tgtLbl = formatEnvLabel(pair.tgt);
  const res = state.res;
  const identical = Boolean(res?.identical && res.source.exists && res.target.exists);
  const missing = !res
    ? null
    : !res.source.exists && !res.target.exists
      ? `Объект отсутствует в ${srcLbl} и ${tgtLbl}.`
      : !res.source.exists
        ? `Объект отсутствует в ${srcLbl} (есть в ${tgtLbl}).`
        : !res.target.exists
          ? `Объект отсутствует в ${tgtLbl} (есть в ${srcLbl}).`
          : null;

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", p.className)}
      data-slot="cross-env-diff-pane"
      data-source-env={pair.src}
      data-target-env={pair.tgt}
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-muted/25 px-3 py-2"
        data-slot="cross-env-diff-header"
      >
        <div className="flex items-center gap-2">
          <span
            className="font-mono text-xs font-medium"
            data-slot="cross-env-pair"
          >{`${tgtLbl} → ${srcLbl}`}</span>
          <div
            className="inline-flex rounded-md border border-border/60 bg-muted/45 p-0.5"
            data-slot="cross-env-target-switcher"
            role="group"
          >
            {resolveCandidateTargetEnvs(pair.src, p.availableEnvs).map((env) => (
              <button
                className={cn(
                  "cursor-pointer rounded px-2 py-0.5 font-mono text-3xs disabled:opacity-45",
                  env === pair.tgt ? "bg-popover text-foreground" : "text-muted-foreground",
                )}
                data-target-option={env}
                disabled={
                  p.environments
                    ? !evaluateSapEnvAvailability({
                        env,
                        environments: p.environments,
                        capability: "readSource",
                      }).available
                    : false
                }
                key={env}
                onClick={() => setPair((x) => ({ ...x, tgt: env }))}
                type="button"
              >
                {formatEnvLabel(env)}
              </button>
            ))}
          </div>
          {res ? (
            identical ? (
              <span
                className="rounded border border-border/60 bg-muted/60 px-2 py-0.5 text-3xs text-muted-foreground"
                data-slot="cross-env-identical-badge"
              >
                Идентично
              </span>
            ) : (
              <span
                className="inline-flex gap-1.5 font-mono text-2xs tabular-nums"
                data-slot="cross-env-diff-stats"
              >
                <span className="text-diff-addition-foreground">{`+${res.additions}`}</span>
                <span className="text-diff-deletion-foreground">{`-${res.deletions}`}</span>
              </span>
            )
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <div
            className="inline-flex rounded-md border border-border/60 bg-muted/45 p-0.5"
            role="group"
          >
            {(["unified", "split"] as const).map((m) => (
              <button
                aria-pressed={layout === m}
                className={cn(
                  "cursor-pointer rounded px-2 py-0.5 text-3xs",
                  layout === m ? "bg-popover text-foreground" : "text-muted-foreground",
                )}
                key={m}
                onClick={() => setLayout(m)}
                type="button"
              >
                {m === "unified" ? "Unified" : "Split"}
              </button>
            ))}
          </div>
          <SapButton
            aria-label="Поменять контуры"
            data-slot="cross-env-swap-button"
            disabled={state.loading}
            onClick={() => setPair((x) => ({ src: x.tgt, tgt: x.src }))}
            size="xs"
            variant="outline"
          >
            <ArrowLeftRightIcon aria-hidden className="size-3.5" />
          </SapButton>
          <SapButton
            aria-label="Обновить"
            data-slot="cross-env-refresh-button"
            disabled={state.loading}
            onClick={() => setNonce((n) => n + 1)}
            pending={state.loading}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
        {state.loading && !res ? (
          <SapDiffSkeleton count={5} data-slot="cross-env-loading" />
        ) : state.err ? (
          <SapAlert
            action={
              <SapButton onClick={() => setNonce((n) => n + 1)} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            data-slot="cross-env-error"
            size="compact"
            tone="warning"
          >
            {state.err}
          </SapAlert>
        ) : res ? (
          <>
            {missing ? (
              <div data-slot="cross-env-missing-banner">
                <SapAlert size="compact" tone="info">
                  {missing}
                </SapAlert>
              </div>
            ) : null}
            {identical ? (
              <div
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs"
                data-slot="cross-env-identical-banner"
              >
                <span>{`Объект идентичен в ${srcLbl} и ${tgtLbl}`}</span>
                <SapButton onClick={() => setShowSource((v) => !v)} size="xs" variant="outline">
                  {showSource ? "Скрыть исходник" : "Показать исходник"}
                </SapButton>
              </div>
            ) : null}
            {(!identical || showSource) && files.length > 0 ? (
              <div className="flex min-h-0 flex-1 flex-col" data-slot="cross-env-diff-viewer">
                <SapDiffCodeView
                  FileDiffComponent={p.FileDiffComponent}
                  className="p-0"
                  client={p.client}
                  files={files}
                  layout={layout}
                  nav={p.nav}
                  targetEnv={pair.src}
                  workspaceId={p.workspaceId}
                />
              </div>
            ) : !identical && !missing ? (
              <div className="rounded-lg border border-border bg-muted/25 p-3 text-xs text-muted-foreground">
                Нет различий.
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

export type CrossEnvDiffModalProps = Omit<CrossEnvDiffPaneProps, "className"> & {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
};
export const CrossEnvDiffModal = ({ open, onOpenChange, ...p }: CrossEnvDiffModalProps) => (
  <SapModal
    flushBody
    maxWidth="2xl"
    onOpenChange={onOpenChange}
    open={open}
    subtitle={`${objectTypeCode(p.objectType)} ${p.objectName.toUpperCase()}`}
    title="Сравнение контуров"
  >
    {open ? <CrossEnvDiffPane {...p} /> : null}
  </SapModal>
);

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

export function CrossEnvCompareButton(p: CrossEnvCompareButtonProps) {
  const [open, setOpen] = useState(Boolean(p.defaultOpen));
  const src = p.sourceEnv ?? "DEV";
  return (
    <div className={cn("relative inline-flex", p.className)} data-slot="cross-env-compare-button">
      <SapButton
        aria-expanded={open}
        disabled={p.disabled}
        onClick={() => setOpen((v) => !v)}
        size="xs"
        variant="outline"
      >
        <ArrowUpDownIcon aria-hidden className="size-3.5" />
        Сравнить
      </SapButton>
      {open ? (
        <div
          className="dropdown-glass absolute top-full right-0 z-50 mt-1 min-w-[170px] rounded-lg border border-border/60 p-1 shadow-md"
          data-slot="cross-env-compare-menu"
          role="menu"
        >
          <div className="px-2 py-1 text-3xs text-muted-foreground">{`Сравнить ${formatEnvLabel(src)} со средой`}</div>
          {resolveCandidateTargetEnvs(src, p.availableEnvs).map((env) => (
            <button
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left font-mono text-2xs hover:bg-accent"
              data-compare-env={env}
              key={env}
              onClick={() => (setOpen(false), p.onSelectTargetEnv(env))}
              role="menuitem"
              type="button"
            >
              <span>{formatEnvLabel(env)}</span>
              <span className="font-sans text-3xs text-muted-foreground">
                {env === "TEST" ? "Только чтение" : env === "PRD" ? "Ограничено" : ""}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
