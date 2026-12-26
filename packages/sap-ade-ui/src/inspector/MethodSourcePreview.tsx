import { File } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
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

const abapUnsafeCss = `:host{--diffs-bg:var(--code-background,var(--background));--diffs-fg:var(--code-foreground,var(--foreground));--diffs-font-family:var(--font-mono);--diffs-header-font-family:var(--font-sans);--diffs-font-size:12px;--diffs-line-height:19px;}\n${PIERRE_CODE_NAV_UNSAFE_CSS}`;
const subscribeTheme = (cb: () => void) => {
  if (typeof document === "undefined") return () => {};
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => obs.disconnect();
};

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
  state,
  onRetry,
  workspaceId,
  client,
  nav,
  targetEnv = "DEV",
  profileId,
  viewKey,
  highlightLine,
  FileComponent = File,
}: MethodSourcePreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const abapThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    () =>
      typeof document !== "undefined" && !document.documentElement.classList.contains("dark")
        ? "light"
        : "dark",
    () => "dark",
  );
  const readyCode = state.status === "ready" ? state.code : "";
  const fileName = `${
    `${objectName}-${methodName}`
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "method"
  }.clas.abap`;
  const lines = useMemo(() => (readyCode ? readyCode.split(/\r?\n/) : []), [readyCode]);
  const resolveFileForNode = useCallback(
    (): PierreNavigableFileContext => ({
      filename: fileName,
      objectType,
      objectName,
      method: methodName,
      lines,
    }),
    [fileName, lines, methodName, objectName, objectType],
  );

  const codeNav = usePierreCodeNavigation({
    enabled: Boolean(readyCode && workspaceId && client && nav),
    workspaceId,
    apiClient: client,
    nav,
    targetEnv,
    profileId,
    inDiff: false,
    highlightLine,
    containerRef,
    resolveFileForNode,
    originEntry: useMemo(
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
    ),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores scroll offset on Back/Forward
  useEffect(() => {
    if (state.status !== "ready" || !workspaceId || !containerRef.current) return;
    const top = useSapStore.getState().consumePendingNavigationScroll(workspaceId);
    if (top !== null) containerRef.current.scrollTop = top;
  }, [state.status, workspaceId]);

  if (state.status === "idle") return null;
  if (state.status === "loading")
    return (
      <div className="flex-1 bg-code p-3" data-slot="method-source-loading">
        <SapInspectorTabSkeleton count={5} label={`Загружаем код метода ${methodName}`} />
      </div>
    );
  if (state.status === "empty")
    return (
      <div className="bg-code p-3 text-2xs text-muted-foreground" data-slot="method-source-empty">
        {state.reason === "interface"
          ? "У метода интерфейса нет тела реализации."
          : state.reason === "abstract"
            ? "Реализация отсутствует (абстрактный метод)."
            : "Реализация метода отсутствует."}
      </div>
    );
  if (state.status === "error")
    return (
      <div className="bg-code p-3">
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
    );

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-code"
      data-slot="method-source-preview"
    >
      {client ? (
        <AbapOutlineHeader
          className="border-border/50 border-b px-2 py-1"
          client={client}
          containerRef={containerRef}
          env={targetEnv}
          fallbackSymbol={methodName}
          filename={fileName}
          objectName={objectName}
          objectType={objectType}
          onJumpToLine={(line) => codeNav.scrollToLine(line)}
          source={readyCode}
          workspaceId={workspaceId}
        />
      ) : null}
      <div
        className="min-h-0 min-w-0 flex-1 overflow-auto bg-code font-mono text-2xs tabular-nums"
        data-slot="method-source-code"
        onScroll={(e) => nav?.updateNavigationScroll?.(e.currentTarget.scrollTop)}
        ref={containerRef}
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
            unsafeCSS: abapUnsafeCss,
            onPostRender: (node, _i, phase) =>
              phase !== "unmount" && codeNav.attachShadowRoot(node as HTMLElement | null),
          }}
        />
      </div>
      <SapCodeNavigationTooltip
        anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
        preview={codeNav.hoverTarget?.preview ?? null}
      />
    </div>
  );
}
