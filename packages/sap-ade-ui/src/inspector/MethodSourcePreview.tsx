// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { File } from "@pierre/diffs/react";
import { CheckIcon, CopyIcon, ListTreeIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { loadAbaplintEngine, type AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintOutlineNode, AbaplintVirtualFile } from "../abaplint/abaplintTypes";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { copyToClipboard } from "../core/ui/fileActions";
import { AbapBreadcrumbsBar } from "../navigation/AbapBreadcrumbsBar";
import { AbapOutlinePopover } from "../navigation/AbapOutlinePopover";
import {
  isOutlineShortcutEvent,
  resolveOutlineBreadcrumbs,
  type AbapBreadcrumbSegment,
  type AbapOutlineEntry,
} from "../navigation/abapOutline";
import { SapCodeNavigationTooltip } from "../navigation/SapCodeNavigationTooltip";
import {
  PIERRE_CODE_NAV_UNSAFE_CSS,
  highlightLineInPierreContainer,
  usePierreCodeNavigation,
  type PierreNavigableFileContext,
} from "../navigation/usePierreCodeNavigation";
import type { MethodSourceState } from "./methodSourceLoader";

const abapCodeUnsafeCss = `
:host {
  --diffs-bg: var(--code-background, var(--background));
  --diffs-fg: var(--code-foreground, var(--foreground));
  --diffs-font-family: var(--font-mono);
  --diffs-header-font-family: var(--font-sans);
  --diffs-font-size: 12px;
  --diffs-line-height: 19px;
}
[data-code]:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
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

function safeAbapFileName(objectName: string, methodName: string): string {
  const clean = `${objectName}-${methodName}`
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${clean || "method"}.clas.abap`;
}

function emptyImplementationLabel(reason: "interface" | "abstract" | "empty"): string {
  if (reason === "interface") return "У метода интерфейса нет тела реализации.";
  if (reason === "abstract") return "Реализация отсутствует (абстрактный метод).";
  return "Реализация метода отсутствует.";
}

function wrapMethodSnippetForAbaplint(
  objectName: string,
  methodName: string,
  code: string,
  superClass?: string | undefined,
): string {
  const trimmed = code.trimStart();
  if (/^(?:CLASS|INTERFACE|REPORT|PROGRAM)\b/i.test(trimmed)) {
    return code;
  }
  const cleanClass = objectName.trim().toLowerCase() || "zcl_preview";
  const cleanMethod = methodName.trim().toLowerCase() || "execute";
  const superClause = superClass?.trim()
    ? ` INHERITING FROM ${superClass.trim().toLowerCase()}`
    : "";
  const methodDecl = cleanMethod.includes("~")
    ? `INTERFACES ${cleanMethod.slice(0, cleanMethod.indexOf("~"))}.`
    : `METHODS ${cleanMethod}.`;
  // Keeping the synthetic shell on line 1 preserves exact 1-based line numbers for all body lines.
  const hasMethodHeader = /^METHOD\b/i.test(trimmed);
  if (hasMethodHeader) {
    return `CLASS ${cleanClass} DEFINITION PUBLIC${superClause}. PUBLIC SECTION. ${methodDecl} ENDCLASS. CLASS ${cleanClass} IMPLEMENTATION. ${code}\nENDCLASS.`;
  }
  return `CLASS ${cleanClass} DEFINITION PUBLIC${superClause}. PUBLIC SECTION. ${methodDecl} ENDCLASS. CLASS ${cleanClass} IMPLEMENTATION. METHOD ${cleanMethod}. ${code}\nENDMETHOD.\nENDCLASS.`;
}

export interface MethodSourcePreviewProps {
  readonly objectName: string;
  readonly objectType?: string | undefined;
  readonly methodName: string;
  readonly superClass?: string | undefined;
  readonly state: MethodSourceState;
  readonly onRetry: () => void;
  readonly workspaceId?: string | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav?: SapLaneNavigation | undefined;
  readonly abaplintClient?: AbaplintClient | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly profileId?: string | undefined;
  readonly viewKey?: string | undefined;
  readonly highlightLine?: number | undefined;
  readonly FileComponent?: typeof File | undefined;
}

export function MethodSourcePreview({
  objectName,
  objectType = "CLAS",
  methodName,
  superClass,
  state,
  onRetry,
  workspaceId,
  client,
  nav,
  abaplintClient,
  targetEnv = "DEV",
  profileId,
  viewKey,
  highlightLine,
  FileComponent = File,
}: MethodSourcePreviewProps) {
  const [copiedKey, setCopiedKey] = useState("");
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineState, setOutlineState] = useState<{
    readonly key: string;
    readonly nodes: readonly AbaplintOutlineNode[];
  }>({ key: "", nodes: [] });
  const [activeLine, setActiveLine] = useState<number>(highlightLine ?? 1);
  const codeContainerRef = useRef<HTMLDivElement | null>(null);
  const abapThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );

  const readyCode = state.status === "ready" ? state.code : "";
  const fileName = safeAbapFileName(objectName, methodName);
  const readyLines = useMemo(() => (readyCode ? readyCode.split(/\r?\n/) : []), [readyCode]);

  const virtualFiles = useMemo<readonly AbaplintVirtualFile[]>(() => {
    if (!readyCode) return [];
    return [
      {
        filename: fileName,
        content: wrapMethodSnippetForAbaplint(objectName, methodName, readyCode, superClass),
        objectType,
        objectName,
      },
    ];
  }, [fileName, methodName, objectName, objectType, readyCode, superClass]);

  const fileContext = useMemo<PierreNavigableFileContext>(
    () => ({
      filename: fileName,
      objectType,
      objectName,
      method: methodName,
      lines: readyLines,
    }),
    [fileName, methodName, objectName, objectType, readyLines],
  );

  const resolveFileForNode = useCallback(
    (): PierreNavigableFileContext => fileContext,
    [fileContext],
  );

  const originEntry = useMemo(
    () => ({
      kind: "view" as const,
      ...(viewKey ? { viewKey } : {}),
      objectType,
      objectName,
      method: methodName,
      targetEnv,
      label: methodName ? `${objectName}=>${methodName}` : objectName,
    }),
    [methodName, objectName, objectType, targetEnv, viewKey],
  );

  const codeNav = usePierreCodeNavigation({
    enabled: Boolean(readyCode && workspaceId && client && nav),
    workspaceId,
    apiClient: client,
    nav,
    abaplintClient,
    files: virtualFiles,
    targetEnv,
    profileId,
    inDiff: false,
    originEntry,
    highlightLine,
    containerRef: codeContainerRef,
    resolveFileForNode,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved scroll offset when stepping Back/Forward into a method preview
  useEffect(() => {
    if (state.status !== "ready" || !workspaceId || !codeContainerRef.current) return;
    const scrollTop = useSapStore.getState().consumePendingNavigationScroll(workspaceId);
    if (scrollTop !== null) {
      codeContainerRef.current.scrollTop = scrollTop;
    }
  }, [state.status, workspaceId]);

  const outlineCacheKey = `${fileName}:${readyCode.length}`;
  const outlineNodes = outlineState.key === outlineCacheKey ? outlineState.nodes : [];
  const outlineLoading =
    outlineOpen &&
    state.status === "ready" &&
    virtualFiles.length > 0 &&
    outlineState.key !== outlineCacheKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for Cmd+Shift+O / Ctrl+Shift+O to toggle the ABAP outline popover
  useEffect(() => {
    if (state.status !== "ready" || !readyCode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isOutlineShortcutEvent(event, { allowInEditable: outlineOpen })) return;
      event.preventDefault();
      setOutlineOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [outlineOpen, readyCode, state.status]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazily computes ABAP outline nodes when the user opens the Outline popover
  useEffect(() => {
    if (!outlineOpen || state.status !== "ready" || virtualFiles.length === 0) return;
    if (outlineState.key === outlineCacheKey) return;

    let cancelled = false;

    const load = async () => {
      try {
        let nodes: readonly AbaplintOutlineNode[];
        if (abaplintClient) {
          await abaplintClient.syncFiles(virtualFiles, { replaceAll: false });
          nodes = await abaplintClient.getOutline(fileName);
        } else {
          const engine = await loadAbaplintEngine();
          engine.syncFiles(virtualFiles, { replaceAll: true });
          nodes = engine.getOutline(fileName);
          engine.reset();
        }
        if (!cancelled) {
          setOutlineState({ key: outlineCacheKey, nodes });
        }
      } catch {
        if (!cancelled) {
          setOutlineState({ key: outlineCacheKey, nodes: [] });
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    abaplintClient,
    fileName,
    outlineCacheKey,
    outlineOpen,
    outlineState.key,
    state.status,
    virtualFiles,
  ]);

  const effectiveActiveLine = highlightLine ?? activeLine;
  const breadcrumbSegments = useMemo<readonly AbapBreadcrumbSegment[]>(() => {
    if (outlineNodes.length > 0) {
      return resolveOutlineBreadcrumbs(outlineNodes, effectiveActiveLine, {
        objectType,
        objectName,
      });
    }
    const segments: AbapBreadcrumbSegment[] = [];
    if (objectName) {
      segments.push({
        id: `object:${objectType}:${objectName}`,
        label: objectName.toUpperCase(),
        kind: "object",
        objectType,
        line: 1,
      });
    }
    if (methodName) {
      segments.push({
        id: `symbol:${methodName}`,
        label: methodName.toUpperCase(),
        kind: "symbol",
        line: effectiveActiveLine,
      });
    }
    return segments;
  }, [effectiveActiveLine, methodName, objectName, objectType, outlineNodes]);

  const jumpToOutlineLine = useCallback(
    (targetLine: number) => {
      if (targetLine < 1) return;
      setActiveLine(targetLine);
      if (!codeNav.scrollToLine(targetLine)) {
        highlightLineInPierreContainer(codeContainerRef.current, targetLine);
      }
    },
    [codeNav],
  );

  const handleSelectOutlineSymbol = useCallback(
    (entry: AbapOutlineEntry) => {
      jumpToOutlineLine(entry.implementationLine ?? entry.line);
    },
    [jumpToOutlineLine],
  );

  if (state.status === "idle") {
    return null;
  }

  const copyKey = `${objectName}:${methodName}:${readyCode.length}`;
  const copied = copiedKey === copyKey;
  const lineCount = readyLines.length;

  const handleCopy = () => {
    if (!readyCode) return;
    void copyToClipboard(readyCode).then((ok) => {
      if (!ok) return;
      setCopiedKey(copyKey);
      setTimeout(() => {
        setCopiedKey((current) => (current === copyKey ? "" : current));
      }, 1500);
    });
  };

  return (
    <div
      className="flex min-h-[200px] min-w-0 flex-1 flex-col gap-1.5"
      data-slot="method-source-preview"
    >
      <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate font-medium text-2xs text-muted-foreground">
            Исходный код метода
          </span>
          {state.status === "ready" ? (
            <SapBadge className="shrink-0 font-mono tabular-nums" size="sm" variant="outline">
              {lineCount} стр.
            </SapBadge>
          ) : null}
          {state.status === "ready" && state.truncated ? (
            <SapBadge className="shrink-0" size="sm" variant="warning">
              Обрезано
            </SapBadge>
          ) : null}
        </div>
        {state.status === "ready" ? (
          <div className="flex shrink-0 items-center gap-1">
            <SapTooltip label="Структура символов (Cmd+Shift+O / Ctrl+Shift+O)">
              <SapButton
                aria-expanded={outlineOpen}
                aria-haspopup="dialog"
                aria-label="Открыть Outline символов"
                className="shrink-0"
                data-slot="method-source-outline-button"
                onClick={() => setOutlineOpen((prev) => !prev)}
                size="xs"
                variant="ghost"
              >
                <ListTreeIcon aria-hidden />
                Outline
              </SapButton>
            </SapTooltip>
            <SapTooltip label="Копировать исходный код метода">
              <SapButton
                aria-label="Копировать исходный код метода"
                className="shrink-0"
                onClick={handleCopy}
                size="xs"
                variant="ghost"
              >
                {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                {copied ? "Скопировано" : "Копировать"}
              </SapButton>
            </SapTooltip>
          </div>
        ) : null}
      </div>

      {state.status === "loading" ? (
        <div
          className="rounded-lg border border-border/60 bg-code/60 px-3 py-2.5"
          data-slot="method-source-loading"
        >
          <SapSkeleton className="h-3 w-48" label={`Загружаем код метода ${methodName}`} />
        </div>
      ) : null}

      {state.status === "empty" ? (
        <div
          className="rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-2xs text-muted-foreground"
          data-slot="method-source-empty"
        >
          {emptyImplementationLabel(state.reason)}
        </div>
      ) : null}

      {state.status === "error" ? (
        <SapAlert
          action={
            <SapButton onClick={onRetry} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          title="Не удалось загрузить код метода"
          tone="danger"
        >
          {state.message}
        </SapAlert>
      ) : null}

      {state.status === "ready" ? (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-1">
          <AbapBreadcrumbsBar
            env={targetEnv}
            objectType={objectType}
            onSelectSegment={(segment) => {
              if (segment.line !== undefined) {
                jumpToOutlineLine(segment.line);
              } else {
                setOutlineOpen(true);
              }
            }}
            onToggleOutline={() => setOutlineOpen((prev) => !prev)}
            outlineOpen={outlineOpen}
            segments={breadcrumbSegments}
          />
          {outlineOpen ? (
            <div className="absolute top-9 right-2 z-50">
              <AbapOutlinePopover
                activeLine={effectiveActiveLine}
                loading={outlineLoading}
                nodes={outlineNodes}
                onClose={() => setOutlineOpen(false)}
                onSelectSymbol={handleSelectOutlineSymbol}
                open={outlineOpen}
              />
            </div>
          ) : null}
          <div
            className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border border-border/60 bg-code font-mono text-2xs tabular-nums"
            data-slot="method-source-code"
            onScroll={(event) => {
              nav?.updateNavigationScroll?.(event.currentTarget.scrollTop);
            }}
            ref={codeContainerRef}
            tabIndex={0}
          >
            <FileComponent
              file={{
                name: fileName,
                contents: state.code,
                lang: "abap",
                cacheKey: `${objectName}:${methodName}:${state.code.length}`,
              }}
              options={{
                disableFileHeader: true,
                disableLineNumbers: false,
                overflow: "scroll",
                theme: abapThemes,
                themeType,
                preferredHighlighter: "highlights",
                unsafeCSS: abapCodeUnsafeCss,
                onPostRender: (node, _instance, phase) => {
                  if (phase !== "unmount") {
                    codeNav.attachShadowRoot(node as HTMLElement | null);
                  }
                },
              }}
            />
          </div>
          {codeNav.statusMessage ? (
            <p
              className="shrink-0 text-3xs text-muted-foreground"
              data-slot="sap-code-nav-status"
              role="status"
            >
              {codeNav.statusMessage}
            </p>
          ) : null}
          {state.truncated ? (
            <p className="shrink-0 text-3xs text-muted-foreground">
              Показана часть кода. Нажмите «Код метода», чтобы открыть полную реализацию в
              редакторе.
            </p>
          ) : null}
          <SapCodeNavigationTooltip
            anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
            preview={codeNav.hoverTarget?.preview ?? null}
          />
        </div>
      ) : null}
    </div>
  );
}
