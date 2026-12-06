import { GitCompareArrowsIcon } from "lucide-react";
import { useCallback, useMemo, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { SapDiffPaneProps } from "../core/laneContracts";
import type { DiffFileEntry } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { downloadTextFile } from "../core/ui/fileActions";
import { cn } from "../core/ui/cn";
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
      <div className="flex min-h-0 flex-1 flex-col" hidden={!props.visible}>
        <SapEmptyState
          description="Откройте сравнение из дерева объектов, операций или подтверждений."
          icon={GitCompareArrowsIcon}
          title="Diff SAP"
        />
      </div>
    );
  }

  if (!parsedState || parsedState.error || !parsedState.parsed) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2" hidden={!props.visible}>
        <SapAlert title="Снимок сравнения недоступен" tone="danger">
          {parsedState?.error ?? "Не удалось прочитать снимок сравнения."}
        </SapAlert>
      </div>
    );
  }

  const identity = parsedState.parsed.identity;
  const key =
    props.payload.contentDigest ??
    `${props.payload.viewId ?? "none"}:${identity?.token ?? "none"}:${identity?.reviewDigest ?? ""}:${props.payload.rawText}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" hidden={!props.visible}>
      <DiffWorkspace
        client={props.client}
        key={key}
        nav={props.nav}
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
}

function DiffWorkspace({
  workspaceId,
  client,
  nav,
  parsed,
  onDecisionSettled,
}: DiffWorkspaceProps) {
  const [layout, setLayout] = useState<"split" | "unified">("split");
  const [wrap, setWrap] = useState(false);
  const [lineNumbers, setLineNumbers] = useState(true);
  const [expandContext, setExpandContext] = useState(false);
  const [query, setQuery] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [collapsedPaths, setCollapsedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [activeHunk, setActiveHunk] = useState(0);
  const narrow = useSyncExternalStore(subscribeNarrow, getNarrowSnapshot, () => false);
  const effectiveLayout = narrow ? "unified" : layout;
  const provenance = useDiffProvenance({ client, nav, onDecisionSettled, parsed, workspaceId });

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
    if (isTypingTarget(event.target)) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "f") {
      event.preventDefault();
      document.getElementById("sap-diff-find")?.focus();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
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

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
      onKeyDown={handleKeyDown}
      tabIndex={0}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-border/64 border-b px-2 py-1.5">
        <GitCompareArrowsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-semibold text-xs">{title}</span>
        <SapBadge
          variant={
            tone === "prd"
              ? "error"
              : tone === "qas"
                ? "warning"
                : tone === "dev"
                  ? "success"
                  : "outline"
          }
        >
          {tone === "neutral" ? "SAP" : tone.toUpperCase()}
        </SapBadge>
        {parsed.files.length > 1 ? (
          <SapBadge variant="outline">{parsed.files.length} файлов</SapBadge>
        ) : null}
      </div>

      {parsed.approval ? (
        <SapDiffApprovalBar
          approval={parsed.approval}
          busy={provenance.busy}
          gate={provenance.gate}
          message={provenance.message}
          onApprove={provenance.approve}
          onReject={provenance.reject}
          outcome={provenance.outcome}
          stale={provenance.stale}
          uncertain={provenance.uncertain}
        />
      ) : (
        <div className="shrink-0 px-2 pt-2">
          <SapAlert tone="info">Сравнение доступно только для просмотра.</SapAlert>
        </div>
      )}

      {parsed.document.warnings.length > 0 ? (
        <div className="shrink-0 px-2 pt-2">
          <SapAlert title="Предупреждения сравнения" tone="warning">
            <ul className="list-disc pl-4">
              {parsed.document.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </SapAlert>
        </div>
      ) : null}

      <SapDiffToolbar
        activeHunk={activeBlock}
        busy={provenance.busy || provenance.sourceBusy !== null}
        canOpenSource={Boolean(parsed.identity && parsed.document.path)}
        canRefresh={Boolean(parsed.identity)}
        expandContext={expandContext}
        fileCount={matchingFiles.length}
        hunkCount={blocks.length}
        layout={effectiveLayout}
        lineNumbers={lineNumbers}
        matchCount={matchCount}
        onExpandContextChange={setExpandContext}
        onExportPatch={() => {
          const name = parsed.document.target?.name?.trim() || "sap-diff";
          downloadTextFile({
            filename: `${name}.patch`,
            mime: "text/x-patch;charset=utf-8",
            text: parsed.document.patch,
          });
        }}
        onLayoutChange={setLayout}
        onLineNumbersChange={setLineNumbers}
        onNextHunk={() => goToBlock(Math.min(activeBlock + 1, blocks.length - 1))}
        onOpenSource={provenance.openSource}
        onPreviousHunk={() => goToBlock(Math.max(activeBlock - 1, 0))}
        onQueryChange={setQuery}
        onRefresh={provenance.refresh}
        onWrapChange={setWrap}
        query={query}
        wrap={wrap}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        {parsed.files.length > 1 ? (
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
          className={cn(parsed.files.length > 1 ? "pl-2" : undefined)}
          expandContext={expandContext}
          files={parsed.files.map((file) => ({ fileDiff: file.metadata, path: file.entry.path }))}
          hiddenPaths={hiddenPaths}
          layout={effectiveLayout}
          lineNumbers={lineNumbers}
          onRendered={provenance.markRendered}
          requiredPaths={requiredPaths}
          reviewDetails={parsed.document.reviewDetails}
          wrap={wrap}
        />
      </div>
    </div>
  );
}
