import { ArrowLeftIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import type { SapDiffPaneProps } from "../core/laneContracts";
import type { DiffFileEntry } from "../core/models";
import type { SapOperationProgressEvent } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { downloadTextFile } from "../core/ui/fileActions";
import { SapDiffApprovalBar } from "./SapDiffApprovalBar";
import { SapDiffCodeView } from "./SapDiffCodeView";
import { SapDiffFileSidebar } from "./SapDiffFileSidebar";
import { SapDiffToolbar } from "./SapDiffToolbar";
import { parseDiffPayload, useDiffProvenance, type ParsedDiffPayload } from "./useDiffProvenance";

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

  if (!props.payload) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background" hidden={!props.visible}>
        {props.onBack ? (
          <div
            className="flex shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2.5 py-1.5"
            data-surface-subheader
          >
            <SapButton onClick={props.onBack} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span>{props.backLabel ?? "Назад"}</span>
            </SapButton>
          </div>
        ) : null}
        <SapEmptyState compact title="Нет активного сравнения" />
      </div>
    );
  }

  if (!parsedState || parsedState.error || !parsedState.parsed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background" hidden={!props.visible}>
        {props.onBack ? (
          <div
            className="flex shrink-0 items-center gap-2 border-border/60 border-b bg-background px-2.5 py-1.5"
            data-surface-subheader
          >
            <SapButton onClick={props.onBack} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span>{props.backLabel ?? "Назад"}</span>
            </SapButton>
          </div>
        ) : null}
        <div className="p-2.5">
          <SapAlert title="Снимок сравнения недоступен" tone="danger">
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
  readonly onDecisionSettled?: (() => void) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
}

function DiffWorkspace({
  workspaceId,
  client,
  nav,
  parsed,
  onDecisionSettled,
  onBack,
  backLabel,
}: DiffWorkspaceProps) {
  const [layout, setLayout] = useState<"split" | "unified">("split");
  const [wrap, setWrap] = useState(false);
  const [lineNumbers, setLineNumbers] = useState(true);
  const [expandContext, setExpandContext] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [activeHunk, setActiveHunk] = useState(0);
  const [liveProgress, setLiveProgress] = useState<SapOperationProgressEvent | null>(null);
  const narrow = useSyncExternalStore(subscribeNarrow, getNarrowSnapshot, () => false);
  const effectiveLayout = narrow ? "unified" : layout;
  const provenance = useDiffProvenance({ client, nav, onDecisionSettled, parsed, workspaceId });
  const approvalId = parsed.approval?.id;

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

  const matchingFiles = useMemo(
    () => parsed.files.filter((file) => fileMatchesQuery(file.entry, fileFilter)),
    [fileFilter, parsed.files],
  );
  const renderedFiles = useMemo(
    () => matchingFiles.filter((file) => !collapsedPaths.has(file.entry.path)),
    [collapsedPaths, matchingFiles],
  );
  const requiredPaths = useMemo(() => parsed.files.map((file) => file.entry.path), [parsed.files]);
  const hiddenPaths = useMemo(() => {
    const visible = new Set(renderedFiles.map((file) => file.entry.path));
    return new Set(
      parsed.files.map((file) => file.entry.path).filter((path) => !visible.has(path)),
    );
  }, [parsed.files, renderedFiles]);
  const blocks = useMemo(
    () =>
      renderedFiles.flatMap((file) =>
        file.metadata.hunks.map((_hunk, index) => ({ index, path: file.entry.path })),
      ),
    [renderedFiles],
  );
  const activeBlock = blocks.length === 0 ? 0 : Math.min(activeHunk, blocks.length - 1);
  const matchCount = useMemo(() => {
    const term = query.trim();
    if (!term) return 0;
    return parsed.rawText.toLocaleLowerCase().split(term.toLocaleLowerCase()).length - 1;
  }, [parsed.rawText, query]);
  const totals = useMemo(
    () =>
      parsed.files.reduce(
        (acc, file) => ({
          added: acc.added + file.entry.added,
          deleted: acc.deleted + file.entry.deleted,
        }),
        { added: 0, deleted: 0 },
      ),
    [parsed.files],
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
      setActiveHunk(index);
      const path = blocks[index]?.path;
      if (!path) return;
      scrollToFile(path);
    },
    [blocks, scrollToFile],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "f") {
      event.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => document.getElementById("sap-diff-find")?.focus());
      return;
    }
    if (isTypingTarget(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape" && !findOpen && !query && onBack) {
      event.preventDefault();
      onBack();
      return;
    }
    const key = event.key.toLocaleLowerCase();
    if (key === "j" && activeBlock < blocks.length - 1) {
      event.preventDefault();
      goToBlock(activeBlock + 1);
    } else if (key === "k" && activeBlock > 0) {
      event.preventDefault();
      goToBlock(activeBlock - 1);
    }
  };

  const title =
    parsed.document.title ||
    [parsed.document.target?.type, parsed.document.target?.name].filter(Boolean).join(" ") ||
    "Diff SAP";
  const tone = parsed.approval?.environmentTone ?? "neutral";
  const hasMultipleFiles = parsed.files.length > 1;
  const canExpandContext = useMemo(
    () => parsed.files.some((file) => !file.metadata.isPartial),
    [parsed.files],
  );
  const effectiveExpandContext = canExpandContext && expandContext;
  const codeViewFiles = useMemo(
    () => parsed.files.map((file) => ({ fileDiff: file.metadata, path: file.entry.path })),
    [parsed.files],
  );
  const canRefresh = Boolean(
    parsed.identity || (parsed.approval?.kind === "operation" && parsed.approval.id),
  );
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

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      <SapDiffToolbar
        activeHunk={activeBlock}
        backLabel={backLabel}
        busy={provenance.busy || provenance.sourceBusy !== null}
        canExpandContext={canExpandContext}
        canOpenSource={Boolean(parsed.identity && parsed.document.path)}
        canRefresh={canRefresh}
        canToggleSidebar={hasMultipleFiles}
        environmentTone={tone}
        expandContext={effectiveExpandContext}
        fileCount={matchingFiles.length}
        findOpen={findOpen}
        hunkCount={blocks.length}
        layout={effectiveLayout}
        lineNumbers={lineNumbers}
        matchCount={matchCount}
        onBack={onBack}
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
        onLayoutChange={setLayout}
        onLineNumbersChange={setLineNumbers}
        onNextHunk={() => goToBlock(Math.min(activeBlock + 1, blocks.length - 1))}
        onOpenSource={provenance.openSource}
        onPreviousHunk={() => goToBlock(Math.max(activeBlock - 1, 0))}
        onQueryChange={setQuery}
        onRefresh={provenance.refresh}
        onSidebarOpenChange={setSidebarOpen}
        onWrapChange={setWrap}
        query={query}
        sidebarOpen={sidebarOpen}
        title={title}
        totalAdded={totals.added}
        totalDeleted={totals.deleted}
        wrap={wrap}
      />

      {!parsed.approval ? (
        <div
          className="shrink-0 border-border/60 border-b bg-muted/30 px-3 py-1 text-2xs text-muted-foreground"
          role="status"
        >
          Только просмотр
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
              const firstBlock = blocks.findIndex((block) => block.path === path);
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
        <SapDiffCodeView
          expandContext={effectiveExpandContext}
          files={codeViewFiles}
          hiddenPaths={hiddenPaths}
          layout={effectiveLayout}
          lineNumbers={lineNumbers}
          onRendered={provenance.markRendered}
          requiredPaths={requiredPaths}
          reviewDetails={parsed.document.reviewDetails}
          wrap={wrap}
        />
      </div>

      {parsed.approval ? (
        <SapDiffApprovalBar
          approval={parsed.approval}
          busy={provenance.busy}
          gate={provenance.gate}
          message={provenance.message}
          onApprove={provenance.approve}
          onRefresh={canRefresh ? provenance.refresh : undefined}
          onReject={provenance.reject}
          outcome={provenance.outcome}
          progressLabel={progressLabel}
          progressPct={liveProgress?.state === "submitting" ? liveProgress.pct : undefined}
          refreshBusy={provenance.sourceBusy === "refresh"}
          stale={provenance.stale}
          status={provenance.status}
          uncertain={provenance.uncertain}
        />
      ) : null}
    </div>
  );
}
