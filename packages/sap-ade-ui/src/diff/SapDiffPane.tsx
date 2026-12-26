import { useEffect, useState } from "react";
import type { SapDiffPaneProps } from "../core/laneContracts";
import { formatEnvLabel, formatSapLandscapeError, objectTypeCode } from "../core/models";
import { normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { useLandscapeEnvironments } from "../core/ui/SapEnvSwitcher";
import { SapDiffSkeleton } from "../core/ui/SapSkeleton";
import { canExpandDiffFile, SapDiffCodeView } from "./SapDiffCodeView";
import { SapDiffToolbar, type SapDiffCompareBase } from "./SapDiffToolbar";
import { buildDiffHunkTargets, collectDiffSearchMatches } from "./diffNavigation";
import { parseDiffPayload, type ParsedDiffPayload } from "./useDiffProvenance";

const EMPTY_SET = new Set<string>();

export function SapDiffPane(props: SapDiffPaneProps) {
  let parsed: ParsedDiffPayload | null = null;
  let parseError = "";
  if (props.payload)
    try {
      parsed = parseDiffPayload(props.payload);
    } catch (e) {
      parseError = e instanceof Error && e.message ? e.message : "Ошибка чтения снимка.";
    }
  if (!props.payload || !parsed)
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background p-2.5" hidden={!props.visible}>
        {props.payload || props.fallback ? (
          <SapAlert
            size="compact"
            title={props.payload ? "Снимок сравнения недоступен" : "Снимок сравнения устарел"}
            tone={props.payload ? "danger" : "warning"}
          >
            {props.payload ? parseError : props.fallback?.message}
          </SapAlert>
        ) : (
          <SapEmptyState compact title="Нет активного сравнения" />
        )}
      </div>
    );
  const key =
    props.payload.contentDigest ??
    `${props.payload.viewId ?? "none"}:${parsed.identity?.token ?? "none"}:${props.payload.rawText}`;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" hidden={!props.visible}>
      <TrueSapDiffWorkspace {...props} key={key} parsed={parsed} />
    </div>
  );
}

function TrueSapDiffWorkspace(p: SapDiffPaneProps & { readonly parsed: ParsedDiffPayload }) {
  const { workspaceId, client, nav, parsed, onBack, backLabel } = p;
  const [ui, setUi] = useState(() => ({
    layout: useSapStore.getState().uiPreferences.diffLayout,
    wrap: false,
    lineNumbers: true,
    expandContext: false,
    findOpen: false,
    query: "",
    activeMatch: 0,
    activeHunk: 0,
    hunkNonce: 0,
    base: "GIT" as SapDiffCompareBase,
    cmp: null as ParsedDiffPayload | null,
    busy: false,
    error: "",
  }));
  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const landscapeEnvs = useLandscapeEnvironments(client, slice?.workspace?.profile ?? null);
  const active = ui.base !== "GIT" && ui.cmp ? ui.cmp : parsed;
  const title =
    parsed.document.title ||
    [parsed.document.target?.type, parsed.document.target?.name].filter(Boolean).join(" ") ||
    "Diff SAP";
  const target =
    parsed.document.target?.type && parsed.document.target?.name
      ? parsed.document.target
      : (parsed.files.find((f) => f.entry.object?.type && f.entry.object?.name)?.entry.object ??
        null);

  const runCompare = (base: SapDiffCompareBase, force = false) => {
    if (base === "GIT" && !force)
      return setUi((s) => ({ ...s, base, cmp: null, busy: false, error: "" }));
    if (!target?.type || !target?.name)
      return setUi((s) => ({ ...s, base, cmp: null, busy: false, error: "Нет ABAP-объекта." }));
    setUi((s) => ({ ...s, base, busy: true, error: "" }));
    void client
      .request(
        "sap.compare",
        {
          workspaceId,
          object: { type: objectTypeCode(target.type), name: target.name },
          ...(base !== "GIT" ? { targetEnv: base } : {}),
        },
        { timeoutMs: 60_000 },
      )
      .then((res) =>
        setUi((s) => ({
          ...s,
          base,
          cmp: parseDiffPayload({
            version: 1,
            title,
            target,
            files: res.files,
            warnings: res.warnings,
            rawText: res.patch,
          }),
          busy: false,
          error: "",
        })),
      )
      .catch((e: unknown) =>
        setUi((s) => ({
          ...s,
          base,
          cmp: base === "GIT" ? s.cmp : null,
          busy: false,
          error:
            base === "GIT"
              ? e instanceof Error
                ? e.message
                : "Ошибка обновления."
              : formatSapLandscapeError(e, base, `Ошибка сравнения с ${formatEnvLabel(base)}.`),
        })),
      );
  };

  const codeFiles = active.files.map((f) => ({
    path: f.entry.path,
    fileDiff: f.metadata,
    object: f.entry.object,
    block: f.entry.block,
  }));
  const hunks = buildDiffHunkTargets(codeFiles, EMPTY_SET);
  const matches =
    ui.findOpen && ui.query.trim() ? collectDiffSearchMatches(codeFiles, EMPTY_SET, ui.query) : [];
  const safeHunk = hunks.length ? ui.activeHunk % hunks.length : 0;
  const safeMatch = matches.length ? ui.activeMatch % matches.length : 0;
  const added = active.files.reduce((a, f) => a + f.entry.added, 0);
  const deleted = active.files.reduce((a, f) => a + f.entry.deleted, 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cmd/Ctrl+F and Escape shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setUi((s) => ({ ...s, findOpen: true }));
      } else if (e.key === "Escape" && ui.findOpen)
        setUi((s) => ({ ...s, findOpen: false, query: "" }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ui.findOpen]);

  const openSource = () => {
    if (!target) return;
    setUi((s) => ({ ...s, busy: true }));
    void client
      .request("sap.repository.openSource", {
        workspaceId,
        object: { type: objectTypeCode(target.type), name: target.name },
      })
      .then((res) =>
        res?.path
          ? nav.openLocalFile(res.path)
          : setUi((s) => ({ ...s, error: "Не удалось открыть исходник." })),
      )
      .catch(() => setUi((s) => ({ ...s, error: "Не удалось открыть исходник." })))
      .finally(() => setUi((s) => ({ ...s, busy: false })));
  };

  const stepHunk = (d: number) =>
    hunks.length &&
    setUi((s) => ({
      ...s,
      activeHunk: (s.activeHunk + d + hunks.length) % hunks.length,
      hunkNonce: s.hunkNonce + 1,
    }));
  const stepMatch = (d: number) =>
    matches.length &&
    setUi((s) => ({ ...s, activeMatch: (s.activeMatch + d + matches.length) % matches.length }));

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <SapDiffToolbar
        activeHunk={safeHunk}
        activeMatch={safeMatch}
        backHistoryLabel={nav.backHistoryLabel}
        backLabel={backLabel}
        busy={ui.busy}
        canExpandContext={codeFiles.some((f) => canExpandDiffFile(f.fileDiff))}
        canNavigateBack={nav.canNavigateBack}
        canNavigateForward={nav.canNavigateForward}
        canOpenSource={target !== null}
        canRefresh={target !== null}
        compareBase={target ? ui.base : undefined}
        compareBusy={ui.busy}
        compareEnvironments={landscapeEnvs}
        displayRef={parsed.approval?.displayRef ?? parsed.document.displayRef}
        environmentTone={parsed.approval?.environmentTone ?? "dev"}
        expandContext={ui.expandContext}
        findOpen={ui.findOpen}
        forwardHistoryLabel={nav.forwardHistoryLabel}
        hunkCount={hunks.length}
        layout={ui.layout}
        lineNumbers={ui.lineNumbers}
        matchCount={matches.length}
        onBack={onBack}
        onCompareBaseChange={target ? (b) => runCompare(b, false) : undefined}
        onExpandContextChange={(expandContext) => setUi((s) => ({ ...s, expandContext }))}
        onExportPatch={() => {
          if (typeof document === "undefined" || typeof URL === "undefined") return;
          const url = URL.createObjectURL(
            new Blob([active.rawText], { type: "text/x-diff;charset=utf-8" }),
          );
          Object.assign(document.createElement("a"), {
            href: url,
            download: `${title.replaceAll(/\s+/g, "_")}.patch`,
          }).click();
          URL.revokeObjectURL(url);
        }}
        onFindOpenChange={(findOpen) =>
          setUi((s) => ({ ...s, findOpen, query: findOpen ? s.query : "" }))
        }
        onLayoutChange={(layout) => (
          setUi((s) => ({ ...s, layout })),
          useSapStore.getState().setUiPreferences({ diffLayout: layout })
        )}
        onLineNumbersChange={(lineNumbers) => setUi((s) => ({ ...s, lineNumbers }))}
        onNavigateBack={nav.navigateHistoryBack}
        onNavigateForward={nav.navigateHistoryForward}
        onNextHunk={() => stepHunk(1)}
        onNextMatch={() => stepMatch(1)}
        onOpenSource={openSource}
        onPreviousHunk={() => stepHunk(-1)}
        onPreviousMatch={() => stepMatch(-1)}
        onQueryChange={(query) => setUi((s) => ({ ...s, query, activeMatch: 0 }))}
        onRefresh={() => runCompare(ui.base, true)}
        onWrapChange={(wrap) => setUi((s) => ({ ...s, wrap }))}
        query={ui.query}
        title={title}
        totalAdded={added}
        totalDeleted={deleted}
        transport={parsed.approval?.transport}
        wrap={ui.wrap}
      />
      {ui.error || active.document.warnings?.length ? (
        <SapAlert className="mx-2.5 mt-2" size="compact" tone={ui.error ? "danger" : "warning"}>
          {ui.error || active.document.warnings!.join(" ")}
        </SapAlert>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
        {ui.busy && ui.base !== "GIT" ? (
          <SapDiffSkeleton className="p-3" />
        ) : (
          <SapDiffCodeView
            activeHunkTarget={hunks[safeHunk] ?? null}
            activeMatchIndex={safeMatch}
            client={client}
            expandContext={ui.expandContext}
            files={codeFiles}
            hunkNavNonce={ui.hunkNonce}
            layout={ui.layout}
            lineNumbers={ui.lineNumbers}
            nav={nav}
            query={ui.findOpen ? ui.query : ""}
            searchMatches={matches}
            targetEnv={normalizeSapLandscapeEnv(
              parsed.approval?.environmentTone,
              slice?.workspace?.profile,
            )}
            workspaceId={workspaceId}
            wrap={ui.wrap}
          />
        )}
      </div>
    </div>
  );
}
