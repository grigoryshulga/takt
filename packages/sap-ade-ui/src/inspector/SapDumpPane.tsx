// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  BugIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  MessageSquareShareIcon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { objectTypeCode, type TargetProfile } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpDetailResult, SapDumpStackFrame } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { formatSapTimeColon, normalizeSapDateKey } from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";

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

export function resolveDumpFrameTarget(
  frame: Pick<SapDumpStackFrame, "objectType" | "objectName" | "include" | "program">,
): { readonly type: string; readonly name: string } | null {
  if (frame.objectType?.trim() && frame.objectName?.trim()) {
    return {
      type: objectTypeCode(frame.objectType),
      name: frame.objectName.trim().toUpperCase(),
    };
  }
  if (frame.include?.trim()) {
    return { type: "INCL", name: frame.include.trim().toUpperCase() };
  }
  if (frame.program?.trim()) {
    return { type: "PROG", name: frame.program.trim().toUpperCase() };
  }
  return null;
}

export function buildFallbackDumpMarkdown(detail: SapDumpDetailResult): string {
  const lines: string[] = [
    `## ST22 Dump: ${detail.runtimeError}${detail.exception ? ` (${detail.exception})` : ""}`,
    `- Система: ${detail.system}/${detail.client} · Пользователь: ${detail.user} · ${formatDumpDateDisplay(detail.date)} ${formatSapTimeColon(detail.time)}`,
    `- Объект / программа: ${detail.objectType && detail.objectName ? `${detail.objectType} ${detail.objectName}` : detail.program}`,
  ];
  if (detail.whatHappened.trim()) {
    lines.push("", "### Что произошло", detail.whatHappened.trim());
  }
  if (detail.errorAnalysis.trim()) {
    lines.push("", "### Анализ ошибки", detail.errorAnalysis.trim());
  }
  if (detail.stack.length > 0) {
    lines.push("", "### Стек вызовов");
    for (const frame of detail.stack.slice(0, 12)) {
      const target =
        frame.objectType && frame.objectName
          ? `${frame.objectType} ${frame.objectName}`
          : frame.program || frame.include;
      const eventLabel = frame.eventType || frame.eventName;
      const member = frame.method
        ? `=>${frame.method}`
        : frame.eventName && frame.eventName !== eventLabel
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
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [openingFrameKey, setOpeningFrameKey] = useState<string | null>(null);
  const [sendingToAgent, setSendingToAgent] = useState(false);
  const [copied, setCopied] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts pending source open requests on unmount
  useEffect(
    () => () => {
      openAbortRef.current?.abort();
      openAbortRef.current = null;
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads detailed ST22 dump payload from SAP
  useEffect(() => {
    if (reloadNonce < 0) return;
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
  }, [client, date, profileId, reloadNonce, time, user, workspaceId]);

  const openCodeAtLine = useCallback(
    async (
      key: string,
      object: { readonly type: string; readonly name: string } | null,
      method: string | null | undefined,
      line: number | null | undefined,
    ) => {
      if (!object || openingFrameKey !== null) return;
      const targetLine =
        typeof line === "number" && Number.isFinite(line) && line > 0 ? line : undefined;
      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      setOpeningFrameKey(key);
      setActionError("");
      try {
        if (!profileId) {
          try {
            const local = await client.request(
              "sap.openLocal",
              { workspaceId, object },
              {
                signal: controller.signal,
                timeoutMs: 30_000,
                caller: { surface: "panel", contributionId: "sap", workspaceId },
              },
            );
            if (controller.signal.aborted) return;
            if (local?.path) {
              nav.openLocalFile(local.path, targetLine);
              return;
            }
          } catch {
            if (controller.signal.aborted) return;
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
            signal: controller.signal,
            timeoutMs: 75_000,
            caller: { surface: "panel", contributionId: "repository", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        if (remote?.path) {
          nav.openLocalFile(remote.path, targetLine);
          return;
        }
        nav.openObjectDefinition(object);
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
          setOpeningFrameKey(null);
        }
      }
    },
    [client, nav, openingFrameKey, profileId, workspaceId],
  );

  const openStackFrame = (frame: SapDumpStackFrame) => {
    const target = resolveDumpFrameTarget(frame);
    void openCodeAtLine(`frame:${frame.index}`, target, frame.method, frame.line);
  };

  const primaryObject =
    detail?.objectType && detail?.objectName
      ? { type: objectTypeCode(detail.objectType), name: detail.objectName.trim().toUpperCase() }
      : detail?.program?.trim()
        ? { type: "PROG", name: detail.program.trim().toUpperCase() }
        : null;

  const agentMarkdown = detail
    ? detail.agentMarkdown.trim() || buildFallbackDumpMarkdown(detail)
    : "";

  const handleSendToAgent = async () => {
    if (!agentMarkdown || sendingToAgent) return;
    setSendingToAgent(true);
    try {
      await dispatchSapAgentActionViaNav(
        nav,
        {
          kind: "st22_analyze",
          ...(detail
            ? {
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
              }
            : {}),
          markdown: agentMarkdown,
          environment: normalizeSapLandscapeEnv(effectiveProfile),
          explicit: true,
        },
        useSapStore.getState().agentDeliveryMode,
      );
    } finally {
      setSendingToAgent(false);
    }
  };

  const handleInsertToComposer = () => {
    if (!agentMarkdown) return;
    nav.insertChatReference(agentMarkdown);
  };

  const handleCopyMarkdown = async () => {
    if (!agentMarkdown) return;
    const ok = await copyToClipboard(agentMarkdown);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const effectiveProfile =
    detail?.system && detail?.client ? { system: detail.system, client: detail.client } : profile;
  const displayRuntimeError = detail?.runtimeError || runtimeError || "ST22";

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
          <BugIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
          <SapBadge className="font-mono" size="sm" variant="error">
            {displayRuntimeError}
          </SapBadge>
          {detail?.exception ? (
            <SapBadge className="font-mono" size="sm" variant="outline">
              {detail.exception}
            </SapBadge>
          ) : null}
          {effectiveProfile ? <SapTargetBadge profile={effectiveProfile} /> : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {detail?.available ? (
            <>
              <SapButton
                data-slot="sap-dump-send-agent"
                disabled={sendingToAgent || !agentMarkdown}
                onClick={() => void handleSendToAgent()}
                size="xs"
                variant="default"
              >
                <SendIcon aria-hidden className="size-3" />
                {sendingToAgent ? "Отправка…" : "Отдать дамп агенту"}
              </SapButton>
              <SapButton
                data-slot="sap-dump-insert-chat"
                disabled={!agentMarkdown}
                onClick={handleInsertToComposer}
                size="xs"
                variant="outline"
              >
                <MessageSquareShareIcon aria-hidden className="size-3" />
                Вставить в поле ввода
              </SapButton>
              <SapIconButton
                icon={copied ? CheckIcon : CopyIcon}
                label={copied ? "Скопировано" : "Скопировать выжимку дампа"}
                onClick={() => void handleCopyMarkdown()}
                size="icon-sm"
              />
            </>
          ) : null}
          <SapIconButton
            className={loading ? "[&_svg]:animate-spin" : undefined}
            disabled={loading}
            icon={RefreshCwIcon}
            label="Обновить дамп ST22"
            onClick={() => setReloadNonce((n) => n + 1)}
            size="icon-sm"
          />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3">
        {loading && !detail ? (
          <SapSkeleton className="h-3 w-48" label="Загружаем детали дампа ST22" />
        ) : null}

        {error ? (
          <SapAlert
            action={
              <SapButton onClick={() => setReloadNonce((n) => n + 1)} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            title="Не удалось прочитать дамп ST22"
            tone="warning"
          >
            {error}
          </SapAlert>
        ) : null}

        {actionError ? (
          <SapAlert title="Не удалось открыть код" tone="warning">
            {actionError}
          </SapAlert>
        ) : null}

        {detail && !detail.available ? (
          <SapAlert title="Дамп недоступен" tone="warning">
            {detail.error?.trim() || "Подробные данные дампа ST22 недоступны в SAP."}
          </SapAlert>
        ) : null}

        {detail?.available ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-3 py-1.5 text-2xs">
              <span className="font-mono font-medium text-foreground">
                {detail.objectType && detail.objectName
                  ? `${detail.objectType} ${detail.objectName}`
                  : detail.program}
              </span>
              {detail.program && detail.objectName && detail.program !== detail.objectName ? (
                <span className="font-mono text-muted-foreground">{detail.program}</span>
              ) : null}
              <span className="font-mono text-muted-foreground">{`Пользователь: ${detail.user}`}</span>
              <span className="font-mono text-muted-foreground tabular-nums">
                {`${formatDumpDateDisplay(detail.date)} ${formatSapTimeColon(detail.time)}`}
              </span>
              {detail.spillPath ? (
                <button
                  className="inline-flex cursor-pointer items-center gap-1 font-mono text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  data-slot="sap-dump-spill-path"
                  onClick={() => nav.openLocalFile(detail.spillPath!)}
                  type="button"
                >
                  <FileTextIcon aria-hidden className="size-3" />
                  <span>{detail.spillPath}</span>
                </button>
              ) : null}
            </div>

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

            {detail.sourceExtract.length > 0 ? (
              <section className="flex flex-col gap-1.5" data-slot="sap-dump-source">
                <h3 className="font-semibold text-foreground text-2xs">Выдержка исходного кода</h3>
                <pre className="min-w-0 overflow-x-auto rounded-[var(--control-radius)] border border-border/60 bg-code p-2.5 font-mono text-2xs tabular-nums">
                  {detail.sourceExtract.map((srcLine) => (
                    <button
                      className={cn(
                        "flex w-full cursor-pointer items-baseline gap-2.5 rounded-sm px-1.5 py-0.5 text-left leading-4 transition-colors hover:bg-accent/50",
                        srcLine.highlight &&
                          "bg-error-surface font-medium text-error-foreground hover:bg-error-surface",
                      )}
                      data-active-line={srcLine.highlight ? "true" : undefined}
                      key={srcLine.line}
                      onClick={() =>
                        void openCodeAtLine(
                          `src:${srcLine.line}`,
                          primaryObject,
                          undefined,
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
                        {srcLine.highlight ? `→ ${srcLine.line}` : srcLine.line}
                      </span>
                      <span className="min-w-0 whitespace-pre">{srcLine.text}</span>
                    </button>
                  ))}
                </pre>
              </section>
            ) : null}

            {detail.stack.length > 0 || detail.variables.length > 0 ? (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(260px,38%)]">
                {detail.stack.length > 0 ? (
                  <section
                    className="flex min-w-0 flex-col gap-1.5 rounded-[var(--control-radius)] border border-border/60 bg-card/60 p-2.5"
                    data-slot="sap-dump-stack"
                  >
                    <h3 className="font-semibold text-foreground text-2xs">
                      {`Стек вызовов (${detail.stack.length})`}
                    </h3>
                    <div className="flex flex-col gap-1">
                      {detail.stack.map((frame) => {
                        const target = resolveDumpFrameTarget(frame);
                        const frameBusy = openingFrameKey === `frame:${frame.index}`;
                        const objectLabel =
                          frame.objectType && frame.objectName
                            ? `${frame.objectType} ${frame.objectName}`
                            : frame.program || frame.include;
                        const eventBadge = frame.eventType || frame.eventName;
                        const frameLabel = frame.method
                          ? `${objectLabel}=>${frame.method}`
                          : frame.eventName && frame.eventName !== eventBadge
                            ? `${objectLabel} · ${frame.eventName}`
                            : objectLabel;
                        return (
                          <button
                            className={cn(
                              "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-3xs transition-colors outline-none hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                              frame.isCustom && "bg-accent text-foreground",
                            )}
                            data-custom={frame.isCustom ? "true" : "false"}
                            data-slot="sap-dump-stack-frame"
                            disabled={!target || openingFrameKey !== null}
                            key={`${frame.index}:${frame.program}:${frame.include}:${String(frame.line ?? "")}`}
                            onClick={() => openStackFrame(frame)}
                            type="button"
                          >
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                              <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                                {`#${frame.index}`}
                              </span>
                              {frame.isCustom ? (
                                <SapBadge className="font-mono" size="sm" variant="info">
                                  Z/Y
                                </SapBadge>
                              ) : null}
                              {eventBadge ? (
                                <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                                  {eventBadge}
                                </span>
                              ) : null}
                              <span
                                className={cn(
                                  "min-w-0 truncate font-mono",
                                  frame.isCustom
                                    ? "font-medium text-foreground"
                                    : "text-foreground/85",
                                )}
                              >
                                {frameLabel}
                              </span>
                              {frame.include && frame.include !== objectLabel ? (
                                <span className="truncate font-mono text-3xs text-muted-foreground">
                                  {frame.include}
                                </span>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 font-mono text-muted-foreground tabular-nums">
                              {frame.line !== null ? <span>{`:${frame.line}`}</span> : null}
                              <ExternalLinkIcon
                                aria-hidden
                                className={cn("size-3", frameBusy && "opacity-50")}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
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
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
