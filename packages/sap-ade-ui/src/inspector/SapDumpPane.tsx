import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileTextIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatSapObjectUri } from "../core/chatBridge";
import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeAbapObjectTarget, objectTypeCode, type TargetProfile } from "../core/models";
import {
  dispatchSapAgentActionViaNav,
  normalizeSapLandscapeEnv,
  type SapLandscapeEnv,
} from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpDetailResult, SapDumpStackFrame } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { formatSapTimeColon, normalizeSapDateKey } from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";

const UNSUPPORTED_DUMPS_RPC_PATTERN =
  /unknown sap ade rpc method|method not found|not_found|\b404\b/i;

function isUnsupportedDumpError(cause: unknown): boolean {
  if (cause instanceof SapRpcError) {
    if (cause.httpStatus === 404 || cause.code === "not_found") return true;
  }
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return UNSUPPORTED_DUMPS_RPC_PATTERN.test(message);
}

function formatDumpDateDisplay(raw: string): string {
  const digits = normalizeSapDateKey(raw);
  if (!digits) return raw;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export function pluralizeStackFrames(count: number): string {
  const abs = Math.abs(count);
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 19) return `${count} фреймов`;
  if (mod10 === 1) return `${count} фрейм`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} фрейма`;
  return `${count} фреймов`;
}

export function resolveDumpFrameTarget(
  frame: Pick<SapDumpStackFrame, "objectType" | "objectName" | "include" | "program">,
): { readonly type: string; readonly name: string } | null {
  if (frame.objectType?.trim() && frame.objectName?.trim()) {
    const normalized = normalizeAbapObjectTarget(
      frame.objectType,
      frame.objectName.trim().toUpperCase(),
    );
    return {
      type: normalized.type,
      name: normalized.name,
    };
  }
  if (frame.include?.trim()) {
    const normalized = normalizeAbapObjectTarget("INCL", frame.include.trim().toUpperCase());
    return { type: normalized.type, name: normalized.name };
  }
  if (frame.program?.trim()) {
    const normalized = normalizeAbapObjectTarget("PROG", frame.program.trim().toUpperCase());
    return { type: normalized.type, name: normalized.name };
  }
  return null;
}

export function resolveDumpFrameSourceTarget(
  frame: Pick<
    SapDumpStackFrame,
    "objectType" | "objectName" | "include" | "program" | "eventType" | "eventName"
  >,
): { readonly type: string; readonly name: string } | null {
  const normalizedType = frame.objectType?.trim() ? objectTypeCode(frame.objectType) : null;
  if (normalizedType === "FUGR") {
    if (frame.include?.trim()) {
      return { type: "INCL", name: frame.include.trim().toUpperCase() };
    }
    if (frame.eventType?.trim().toUpperCase() === "FUNCTION" && frame.eventName?.trim()) {
      return { type: "FUNC", name: frame.eventName.trim().toUpperCase() };
    }
  }
  return resolveDumpFrameTarget(frame);
}

function isCustomAbapName(name: string): boolean {
  const upper = name.trim().toUpperCase();
  if (!upper) return false;
  if (/^(?:SAPL)?[ZY]/.test(upper)) return true;
  if (upper.startsWith("/")) {
    return !/^\/(?:SAP|SCWM|IWBEP|IWFND|UI2|BOBF|BEV\d|PLMB|SAPSLL)\//.test(upper);
  }
  return false;
}

export function resolveEffectiveDumpStack(
  detail: SapDumpDetailResult | null | undefined,
): readonly SapDumpStackFrame[] {
  if (!detail) return [];
  if (detail.stack.length > 0) return detail.stack;

  const normalizedType = detail.objectType?.trim() ? objectTypeCode(detail.objectType) : null;
  const normalizedName = detail.objectName?.trim() ? detail.objectName.trim().toUpperCase() : null;
  const program = detail.program?.trim().toUpperCase() ?? "";
  if (!program && !(normalizedType && normalizedName)) {
    return [];
  }

  const candidateName = normalizedName ?? program;
  const highlightLine = detail.sourceExtract.find((item) => item.highlight)?.line ?? null;
  return [
    {
      index: 1,
      eventType: normalizedType ?? "PROG",
      eventName: candidateName,
      program,
      include: "",
      line: highlightLine,
      objectType: normalizedType,
      objectName: normalizedName,
      method: null,
      isCustom: isCustomAbapName(candidateName),
    },
  ];
}

export function resolveDefaultDumpFrame(
  stack: readonly SapDumpStackFrame[],
): SapDumpStackFrame | null {
  if (stack.length === 0) return null;
  return stack.find((frame) => frame.isCustom) ?? stack[0] ?? null;
}

function formatFrameDisplayName(frame: SapDumpStackFrame): string {
  const target = resolveDumpFrameTarget(frame);
  const baseName = target?.name || frame.program || frame.include || "UNKNOWN";
  if (frame.method?.trim()) {
    return `${baseName}=>${frame.method.trim().toUpperCase()}`;
  }
  if (frame.eventName?.trim() && frame.eventName.trim().toUpperCase() !== baseName.toUpperCase()) {
    return `${baseName} · ${frame.eventName.trim().toUpperCase()}`;
  }
  return baseName;
}

export interface BuildDumpAgentContextOptions {
  readonly selectedFrame?: SapDumpStackFrame | null | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
}

export function buildFallbackDumpMarkdown(
  detail: SapDumpDetailResult,
  options?: BuildDumpAgentContextOptions,
): string {
  const env = options?.environment ?? normalizeSapLandscapeEnv(detail.system) ?? "DEV";
  const effectiveStack = resolveEffectiveDumpStack(detail);
  const selectedFrame = options?.selectedFrame ?? resolveDefaultDumpFrame(effectiveStack);
  const lines: string[] = [
    `## ST22 Dump: ${detail.runtimeError}${detail.exception ? ` (${detail.exception})` : ""}`,
    `- Контур: ${env} · ID: ${formatDumpDateDisplay(detail.date)} ${formatSapTimeColon(detail.time)} · Пользователь: ${detail.user}`,
    `- Объект / программа: ${detail.objectType && detail.objectName ? `${detail.objectType} ${detail.objectName}` : detail.program}`,
  ];

  if (selectedFrame) {
    const target = resolveDumpFrameTarget(selectedFrame);
    const frameTargetLabel = target
      ? `${target.type} ${target.name}`
      : selectedFrame.program || selectedFrame.include;
    const member = selectedFrame.method ? `=>${selectedFrame.method}` : "";
    const linePart = selectedFrame.line !== null ? ` (L${selectedFrame.line})` : "";
    const uriPart = target
      ? ` · [${target.type} ${target.name}](${formatSapObjectUri(target.type, target.name)})`
      : "";
    lines.push(
      `- Выбранный фрейм: #${selectedFrame.index} \`${frameTargetLabel}${member}\`${linePart}${uriPart}`,
    );
  }

  if (detail.whatHappened.trim()) {
    lines.push("", "### Что произошло", detail.whatHappened.trim());
  }
  if (detail.errorAnalysis.trim()) {
    lines.push("", "### Анализ ошибки", detail.errorAnalysis.trim());
  }
  if (effectiveStack.length > 0) {
    lines.push("", "### Стек вызовов");
    for (const frame of effectiveStack.slice(0, 12)) {
      const target =
        frame.objectType && frame.objectName
          ? `${frame.objectType} ${frame.objectName}`
          : frame.program || frame.include;
      const eventLabel = frame.eventType || frame.eventName;
      const member = frame.method
        ? `=>${frame.method}`
        : frame.eventName &&
            frame.eventName !== eventLabel &&
            frame.eventName.toUpperCase() !== (frame.objectName ?? "").toUpperCase() &&
            frame.eventName.toUpperCase() !== frame.program.toUpperCase()
          ? ` (${frame.eventName})`
          : "";
      const line = frame.line !== null ? `:${frame.line}` : "";
      lines.push(
        `- #${frame.index}${eventLabel ? ` ${eventLabel}` : ""} \`${target}${member}${line}\``,
      );
    }
  }
  if (detail.spillPath) {
    lines.push("", `Полный контекст дампа: \`${detail.spillPath}\``);
  }
  return lines.join("\n");
}

export function buildDumpAgentContext(
  detail: SapDumpDetailResult,
  options?: BuildDumpAgentContextOptions,
): string {
  const base = detail.agentMarkdown.trim();
  if (!base) {
    return buildFallbackDumpMarkdown(detail, options);
  }
  const selectedFrame =
    options?.selectedFrame === undefined
      ? resolveDefaultDumpFrame(resolveEffectiveDumpStack(detail))
      : options.selectedFrame;
  if (!selectedFrame) return base;
  const target = resolveDumpFrameTarget(selectedFrame);
  const frameLabel = target
    ? `${target.type} ${target.name}`
    : selectedFrame.program || selectedFrame.include;
  const member = selectedFrame.method ? `=>${selectedFrame.method}` : "";
  const linePart = selectedFrame.line !== null ? ` (L${selectedFrame.line})` : "";
  const uriPart = target
    ? ` · [${target.type} ${target.name}](${formatSapObjectUri(target.type, target.name)})`
    : "";
  return `${base}\n\nВыбранный фрейм стека: #${selectedFrame.index} \`${frameLabel}${member}\`${linePart}${uriPart}`;
}

export async function openDumpCodeAtLine(input: {
  readonly client: SapApiClient;
  readonly nav: Pick<SapLaneNavigation, "openLocalFile" | "openObjectDefinition">;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly object: { readonly type: string; readonly name: string };
  readonly method?: string | null | undefined;
  readonly line?: number | null | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const { client, nav, workspaceId, profileId, object, method, line, signal } = input;
  const targetLine =
    typeof line === "number" && Number.isFinite(line) && line > 0 ? line : undefined;
  if (!profileId) {
    try {
      const local = await client.request(
        "sap.openLocal",
        { workspaceId, object },
        {
          ...(signal ? { signal } : {}),
          timeoutMs: 30_000,
          caller: { surface: "panel", contributionId: "sap", workspaceId },
        },
      );
      if (signal?.aborted) return;
      if (local?.path) {
        nav.openLocalFile(local.path, targetLine);
        return;
      }
    } catch {
      if (signal?.aborted) return;
    }
  }
  const remote = await client.request(
    "sap.repository.openSource",
    {
      workspaceId,
      object,
      ...(method?.trim() ? { method: method.trim() } : {}),
      ...(profileId ? { profileId } : {}),
    },
    {
      ...(signal ? { signal } : {}),
      timeoutMs: 75_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  if (signal?.aborted) return;
  if (remote?.path) {
    nav.openLocalFile(remote.path, targetLine);
    return;
  }
  nav.openObjectDefinition(object);
}

export async function openDumpStackFrame(input: {
  readonly client: SapApiClient;
  readonly nav: Pick<SapLaneNavigation, "openLocalFile" | "openObjectDefinition">;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly frame: SapDumpStackFrame;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const target = resolveDumpFrameSourceTarget(input.frame);
  if (!target) return;
  await openDumpCodeAtLine({
    client: input.client,
    nav: input.nav,
    workspaceId: input.workspaceId,
    profileId: input.profileId,
    object: target,
    method: input.frame.method,
    line: input.frame.line,
    signal: input.signal,
  });
}

export interface SapDumpPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | undefined;
  readonly profileId?: string | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly initialDetail?: SapDumpDetailResult | undefined;
}

export function SapDumpPane({
  workspaceId,
  client,
  nav,
  date,
  time,
  user,
  runtimeError,
  profileId,
  profile,
  initialDetail,
}: SapDumpPaneProps) {
  const [detail, setDetail] = useState<SapDumpDetailResult | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(initialDetail === undefined);
  const showDelayedSkeleton = useDelayedLoading(loading);
  const dumpScopeKey = `${workspaceId}\0${date}\0${time}\0${user}`;
  const errorBanner = useScopedBanner(dumpScopeKey);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const actionErrorBanner = useScopedBanner(dumpScopeKey);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const [openingFrameKey, setOpeningFrameKey] = useState<string | null>(null);
  const openingFrameRef = useRef<string | null>(null);
  const [selectedFrameIndex, setSelectedFrameIndex] = useState<number | null>(() => {
    const def = initialDetail
      ? resolveDefaultDumpFrame(resolveEffectiveDumpStack(initialDetail))
      : null;
    return def ? def.index : null;
  });
  const [stackOpen, setStackOpen] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts pending source open requests on unmount
  useEffect(
    () => () => {
      openAbortRef.current?.abort();
      openAbortRef.current = null;
      openingFrameRef.current = null;
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads detailed ST22 dump payload from SAP
  useEffect(() => {
    if (reloadNonce === 0 && initialDetail !== undefined) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    // oxlint-disable-next-line react/set-state-in-effect -- initiates RPC fetch owned by this dump pane
    setLoading(true);
    setError("");
    void client
      .request(
        "sap.dumps.read",
        {
          workspaceId,
          ...(profileId ? { profileId } : {}),
          date,
          time,
          user,
          includeSnap: true,
        },
        {
          signal: controller.signal,
          timeoutMs: 60_000,
          caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
        },
      )
      .then((response) => {
        if (controller.signal.aborted) return;
        setDetail(response);
        const def = resolveDefaultDumpFrame(resolveEffectiveDumpStack(response));
        setSelectedFrameIndex(def ? def.index : null);
        setLoading(false);
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setDetail(null);
        setError(
          isUnsupportedDumpError(cause)
            ? "Чтение дампа ST22 недоступно на текущем сервере SAP ADE."
            : cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось прочитать дамп ST22.",
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [client, date, initialDetail, profileId, reloadNonce, setError, time, user, workspaceId]);

  const openCodeAtLine = useCallback(
    async (
      key: string,
      object: { readonly type: string; readonly name: string } | null,
      method: string | null | undefined,
      line: number | null | undefined,
    ) => {
      if (!object || openingFrameRef.current !== null) return;
      const targetLine =
        typeof line === "number" && Number.isFinite(line) && line > 0 ? line : undefined;
      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      openingFrameRef.current = key;
      setOpeningFrameKey(key);
      setActionError("");
      try {
        await openDumpCodeAtLine({
          client,
          nav,
          workspaceId,
          profileId,
          object,
          method,
          line: targetLine,
          signal: controller.signal,
        });
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (targetLine === undefined) {
          nav.openObjectDefinition(object);
          return;
        }
        const message =
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось открыть исходник в редакторе.";
        setActionError(message);
      } finally {
        if (openAbortRef.current === controller) {
          openAbortRef.current = null;
          openingFrameRef.current = null;
          setOpeningFrameKey(null);
        }
      }
    },
    [client, nav, profileId, setActionError, workspaceId],
  );

  const openStackFrame = (frame: SapDumpStackFrame) => {
    setSelectedFrameIndex(frame.index);
    const target = resolveDumpFrameSourceTarget(frame);
    void openCodeAtLine(`frame:${frame.index}`, target, frame.method, frame.line);
  };

  const stack = resolveEffectiveDumpStack(detail);
  const selectedFrame =
    stack.find((frame) => frame.index === selectedFrameIndex) ?? resolveDefaultDumpFrame(stack);
  const crashFrame = stack[0] ?? null;

  const primaryObject =
    detail?.objectType && detail?.objectName
      ? { type: objectTypeCode(detail.objectType), name: detail.objectName.trim().toUpperCase() }
      : detail?.program?.trim()
        ? { type: "PROG", name: detail.program.trim().toUpperCase() }
        : null;

  const effectiveProfile =
    detail?.system && detail?.client ? { system: detail.system, client: detail.client } : profile;
  const effectiveEnv = normalizeSapLandscapeEnv(effectiveProfile);

  const agentMarkdown = detail
    ? buildDumpAgentContext(detail, {
        selectedFrame,
        environment: effectiveEnv,
      })
    : "";

  const sendToAgentAction = useAsyncAction(async () => {
    if (!detail || !agentMarkdown) return;
    await dispatchSapAgentActionViaNav(
      nav,
      {
        kind: "st22_analyze",
        eventKey: `st22_analyze:${detail.date}:${detail.time}:${detail.user}:${selectedFrame?.index ?? 0}`,
        dump: {
          date: detail.date,
          time: detail.time,
          user: detail.user,
          runtimeError: detail.runtimeError,
          exception: detail.exception,
          program: detail.program,
          objectType: detail.objectType,
          objectName: detail.objectName,
        },
        markdown: agentMarkdown,
        environment: effectiveEnv,
        explicit: true,
      },
      useSapStore.getState().agentDeliveryMode,
    );
  });

  const copyMarkdownAction = useAsyncAction(
    async () => {
      if (!agentMarkdown) return;
      const ok = await copyToClipboard(agentMarkdown);
      if (!ok) throw new Error("copy failed");
    },
    { resetDelayMs: 1800 },
  );

  const handleOpenActiveLine = () => {
    if (selectedFrame) {
      openStackFrame(selectedFrame);
      return;
    }
    if (primaryObject) {
      const highlightLine = detail?.sourceExtract.find((item) => item.highlight)?.line;
      void openCodeAtLine("primary", primaryObject, undefined, highlightLine);
    }
  };

  const displayRuntimeError = detail?.runtimeError || runtimeError || "ST22";
  const displayUser = detail?.user || user;
  const displayTime = formatSapTimeColon(detail?.time || time);

  const activeLine =
    selectedFrame?.line ?? detail?.sourceExtract.find((item) => item.highlight)?.line ?? null;
  const contextLocation = selectedFrame
    ? `${formatFrameDisplayName(selectedFrame)}${selectedFrame.line !== null ? ` (L${selectedFrame.line})` : ""}`
    : primaryObject
      ? `${primaryObject.name}${activeLine !== null ? ` (L${activeLine})` : ""}`
      : "";
  const contextParts = [detail?.exception?.trim(), contextLocation].filter(Boolean);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-dump-pane"
    >
      <div
        className={cn(
          SAP_SURFACE_SUBHEADER_CLASS,
          "justify-between overflow-x-auto [scrollbar-width:none]",
        )}
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <SapBadge className="font-mono" size="sm" variant="outline">
            ST22
          </SapBadge>
          <span
            className="min-w-0 truncate font-mono font-semibold text-xs text-error-foreground"
            data-slot="sap-dump-runtime-error"
          >
            {displayRuntimeError}
          </span>
          {effectiveProfile ? <SapTargetBadge profile={effectiveProfile} /> : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-dump-meta"
          >
            {`${displayUser} · ${displayTime}`}
          </span>
          {detail?.available ? (
            <SapIconButton
              icon={copyMarkdownAction.status === "success" ? CheckIcon : CopyIcon}
              label={
                copyMarkdownAction.status === "success"
                  ? "Скопировано"
                  : "Скопировать выжимку дампа"
              }
              onClick={() => void copyMarkdownAction.run()}
              pending={copyMarkdownAction.pending}
              size="icon-xs"
            />
          ) : null}
          <SapIconButton
            disabled={loading}
            icon={RefreshCwIcon}
            label="Обновить дамп ST22"
            onClick={() => setReloadNonce((n) => n + 1)}
            pending={loading}
            size="icon-xs"
          />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3">
        {(loading && !detail) || (showDelayedSkeleton && Boolean(detail)) ? (
          <SapInspectorTabSkeleton count={detail ? 3 : 5} label="Загружаем детали дампа ST22" />
        ) : null}

        {error ? (
          <SapAlert
            action={
              <SapButton
                disabled={loading}
                onClick={() => setReloadNonce((n) => n + 1)}
                pending={loading}
                pendingLabel="Повторяем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            onDismiss={errorBanner.clear}
            size="compact"
            title="Не удалось прочитать дамп ST22"
            tone="warning"
          >
            {error}
          </SapAlert>
        ) : null}

        {actionError ? (
          <SapAlert
            onDismiss={actionErrorBanner.clear}
            size="compact"
            title="Не удалось открыть код"
            tone="warning"
          >
            {actionError}
          </SapAlert>
        ) : null}

        {detail && !detail.available ? (
          <SapAlert size="compact" title="Дамп недоступен" tone="warning">
            {detail.error?.trim() || "Подробные данные дампа ST22 недоступны в SAP."}
          </SapAlert>
        ) : null}

        {detail?.available ? (
          <>
            {contextParts.length > 0 || detail.spillPath ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
                data-slot="sap-dump-context"
              >
                <div className="min-w-0 break-words font-mono text-foreground tabular-nums">
                  {contextParts.join(" · ")}
                </div>
                {detail.spillPath ? (
                  <button
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-mono text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    data-slot="sap-dump-spill-path"
                    onClick={() => nav.openLocalFile(detail.spillPath!)}
                    type="button"
                  >
                    <FileTextIcon aria-hidden className="size-3" />
                    <span>{detail.spillPath}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {stack.length > 0 ? (
              <section
                className="flex min-w-0 flex-col gap-1.5 rounded-[var(--control-radius)] border border-border/60 bg-card/50 p-2.5"
                data-slot="sap-dump-stack"
              >
                <button
                  aria-expanded={stackOpen}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  data-slot="sap-dump-stack-toggle"
                  onClick={() => setStackOpen((current) => !current)}
                  type="button"
                >
                  <span className="inline-flex items-center gap-1 font-semibold text-2xs text-foreground">
                    {stackOpen ? (
                      <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    )}
                    <span>Стек вызовов</span>
                  </span>
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {pluralizeStackFrames(stack.length)}
                  </span>
                </button>

                {stackOpen ? (
                  <div className="flex flex-col gap-0.5 pt-0.5">
                    {stack.map((frame) => {
                      const target = resolveDumpFrameTarget(frame);
                      const isSelected = selectedFrame?.index === frame.index;
                      const frameBusy = openingFrameKey === `frame:${frame.index}`;
                      const typeBadge = target?.type ?? "PROG";
                      const frameDisplayName = formatFrameDisplayName(frame);

                      return (
                        <button
                          aria-busy={frameBusy || undefined}
                          className={cn(
                            "group flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[var(--control-radius)] border px-2 py-1.5 text-left text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                            isSelected
                              ? "border-border/70 bg-accent text-foreground"
                              : "border-transparent hover:bg-accent/55",
                          )}
                          data-custom={frame.isCustom ? "true" : "false"}
                          data-selected={isSelected ? "true" : "false"}
                          data-slot="sap-dump-stack-frame"
                          disabled={!target || openingFrameKey !== null}
                          key={`${frame.index}:${frame.program}:${frame.include}:${String(frame.line ?? "")}`}
                          onClick={() => openStackFrame(frame)}
                          type="button"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="w-6 shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                              {`#${frame.index}`}
                            </span>
                            <span
                              className={cn(
                                "inline-flex h-4.5 min-w-9 shrink-0 items-center justify-center rounded-sm bg-muted/70 px-1 font-mono font-medium text-3xs leading-none",
                                sapObjectToneClass(typeBadge),
                              )}
                            >
                              {typeBadge}
                            </span>
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate font-mono text-2xs",
                                isSelected || frame.isCustom
                                  ? "font-medium text-foreground"
                                  : "text-foreground/85",
                              )}
                            >
                              {frameDisplayName}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
                            {frame.line !== null ? (
                              <span
                                className={cn(
                                  isSelected
                                    ? "font-medium text-foreground"
                                    : "text-muted-foreground",
                                )}
                              >
                                {`L${frame.line}`}
                              </span>
                            ) : null}
                            {frameBusy ? (
                              <LoaderCircleIcon
                                aria-hidden
                                className="size-3 shrink-0 text-muted-foreground sap-spinner"
                              />
                            ) : (
                              <ArrowUpRightIcon
                                aria-hidden
                                className={cn(
                                  "size-3 transition-opacity",
                                  isSelected
                                    ? "opacity-100 text-foreground"
                                    : "opacity-0 text-muted-foreground group-hover:opacity-100",
                                )}
                              />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null}

            {detail.sourceExtract.length > 0 ? (
              <section className="flex flex-col gap-1.5" data-slot="sap-dump-source">
                <h3 className="font-semibold text-foreground text-2xs">Выдержка исходного кода</h3>
                <pre className="min-w-0 overflow-x-auto rounded-[var(--control-radius)] border border-border/60 bg-code p-2.5 font-mono text-2xs tabular-nums">
                  {detail.sourceExtract.map((srcLine) => {
                    const lineKey = `src:${srcLine.line}`;
                    const lineBusy = openingFrameKey === lineKey;
                    return (
                      <button
                        aria-busy={lineBusy || undefined}
                        className={cn(
                          "flex w-full cursor-pointer items-baseline gap-2.5 rounded-sm px-1.5 py-0.5 text-left leading-4 outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                          srcLine.highlight &&
                            "bg-error-surface font-medium text-error-foreground hover:bg-error-surface",
                        )}
                        data-active-line={srcLine.highlight ? "true" : undefined}
                        disabled={openingFrameKey !== null}
                        key={srcLine.line}
                        onClick={() =>
                          void openCodeAtLine(
                            lineKey,
                            crashFrame ? resolveDumpFrameSourceTarget(crashFrame) : primaryObject,
                            crashFrame?.method,
                            srcLine.line,
                          )
                        }
                        type="button"
                      >
                        <span
                          className={cn(
                            "inline-block w-10 shrink-0 select-none text-right tabular-nums",
                            srcLine.highlight
                              ? "font-medium text-error-foreground"
                              : "text-placeholder",
                          )}
                        >
                          {lineBusy ? (
                            <LoaderCircleIcon
                              aria-hidden
                              className="inline size-3 text-muted-foreground sap-spinner"
                            />
                          ) : srcLine.highlight ? (
                            `→ ${srcLine.line}`
                          ) : (
                            srcLine.line
                          )}
                        </span>
                        <span className="min-w-0 whitespace-pre">{srcLine.text}</span>
                      </button>
                    );
                  })}
                </pre>
              </section>
            ) : null}

            {detail.whatHappened || detail.errorAnalysis ? (
              <section
                className="grid grid-cols-1 gap-2.5 md:grid-cols-2"
                data-slot="sap-dump-summary"
              >
                {detail.whatHappened ? (
                  <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-2">
                    <h3 className="mb-1 font-semibold text-foreground text-2xs">Что произошло</h3>
                    <p className="whitespace-pre-wrap break-words text-2xs text-muted-foreground leading-relaxed">
                      {detail.whatHappened}
                    </p>
                  </div>
                ) : null}
                {detail.errorAnalysis ? (
                  <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-2">
                    <h3 className="mb-1 font-semibold text-foreground text-2xs">Анализ ошибки</h3>
                    <p className="whitespace-pre-wrap break-words text-2xs text-muted-foreground leading-relaxed">
                      {detail.errorAnalysis}
                    </p>
                  </div>
                ) : null}
              </section>
            ) : null}

            {detail.variables.length > 0 ? (
              <section
                className="flex min-w-0 flex-col gap-1.5 rounded-[var(--control-radius)] border border-border/60 bg-card/60 p-2.5"
                data-slot="sap-dump-variables"
              >
                <h3 className="font-semibold text-foreground text-2xs">
                  {`Переменные SNAP (${detail.variables.length})`}
                </h3>
                <div className="flex flex-col gap-1">
                  {detail.variables.map((variable) => {
                    const isInitial = /^<?initial>?$/i.test(variable.value.trim());
                    return (
                      <div
                        className="flex min-w-0 items-start justify-between gap-2 rounded-sm bg-background/85 px-2 py-1 font-mono text-3xs"
                        key={`${variable.name}:${variable.type ?? ""}:${variable.value.slice(0, 32)}`}
                      >
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate font-medium text-foreground">
                            {variable.name}
                          </span>
                          {variable.type ? (
                            <span className="truncate text-3xs text-placeholder">
                              {variable.type}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1 text-right">
                          <span
                            className={cn(
                              "break-all",
                              isInitial
                                ? "font-medium text-error-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {variable.value}
                          </span>
                          {variable.truncated ? (
                            <SapBadge size="sm" variant="warning">
                              усечено
                            </SapBadge>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </>
        ) : null}
      </div>

      {detail?.available ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-t bg-card/40 px-3.5 py-2"
          data-slot="sap-dump-footer"
        >
          <span className="text-2xs text-muted-foreground">
            Клик по фрейму открывает строку дампа
          </span>

          <div className="flex shrink-0 items-center gap-1.5">
            {selectedFrame || primaryObject ? (
              <SapButton
                data-slot="sap-dump-open-code"
                disabled={openingFrameKey !== null}
                onClick={handleOpenActiveLine}
                pending={openingFrameKey !== null}
                pendingLabel="Открываем…"
                size="xs"
                variant="outline"
              >
                {activeLine !== null ? `Открыть L${activeLine}` : "Открыть код"}
              </SapButton>
            ) : null}
            <SapButton
              actionStatus={sendToAgentAction.status}
              data-slot="sap-dump-send-agent"
              disabled={sendToAgentAction.pending || !agentMarkdown}
              errorLabel="Ошибка"
              onClick={() => void sendToAgentAction.run()}
              pending={sendToAgentAction.pending}
              pendingLabel="Отправка…"
              size="xs"
              successLabel="Отправлено"
              variant="default"
            >
              <SparklesIcon aria-hidden className="size-3" />
              Разобрать с агентом
            </SapButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
