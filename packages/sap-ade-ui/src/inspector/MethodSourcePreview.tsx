import { File } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintVirtualFile } from "../abaplint/abaplintTypes";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { AbapOutlineHeader } from "../navigation/AbapBreadcrumbsBar";
import { SapCodeNavigationTooltip } from "../navigation/SapCodeNavigationTooltip";
import {
  PIERRE_CODE_NAV_UNSAFE_CSS,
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

  if (state.status === "idle") {
    return null;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-code" data-slot="method-source-preview">
      {state.status === "loading" ? (
        <div className="flex-1 p-3" data-slot="method-source-loading">
          <SapInspectorTabSkeleton count={5} label={`Загружаем код метода ${methodName}`} />
        </div>
      ) : null}

      {state.status === "empty" ? (
        <div className="p-3 text-2xs text-muted-foreground" data-slot="method-source-empty">
          {emptyImplementationLabel(state.reason)}
        </div>
      ) : null}

      {state.status === "error" ? (
        <div className="p-3">
          <SapAlert
            action={
              <SapButton onClick={onRetry} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            size="compact"
            title="Не удалось загрузить код метода"
            tone="danger"
          >
            {state.message}
          </SapAlert>
        </div>
      ) : null}

      {state.status === "ready" ? (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {client ? (
            <AbapOutlineHeader
              className="border-border/50 border-b px-2 py-1"
              client={client}
              containerRef={codeContainerRef}
              env={targetEnv}
              fallbackSymbol={methodName}
              filename={fileName}
              objectName={objectName}
              objectType={objectType}
              onJumpToLine={(line) => {
                codeNav.scrollToLine(line);
              }}
              source={readyCode}
              workspaceId={workspaceId}
            />
          ) : null}
          <div
            className="min-h-0 min-w-0 flex-1 overflow-auto bg-code font-mono text-2xs tabular-nums"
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
              className="shrink-0 border-border/50 border-t px-2.5 py-1 text-3xs text-muted-foreground"
              data-slot="sap-code-nav-status"
              role="status"
            >
              {codeNav.statusMessage}
            </p>
          ) : null}
          {state.truncated ? (
            <p className="shrink-0 border-border/50 border-t px-2.5 py-1 text-3xs text-muted-foreground">
              Показана часть кода. Нажмите «Открыть код», чтобы открыть полную реализацию в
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
