import { BugIcon, Code2Icon, MessageSquareShareIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { objectTypeCode, type TargetProfile } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapDumpDetailResult, SapDumpStackFrame } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";

const UNSUPPORTED_RE = /unknown sap ade rpc method|method not found|not_found|unsupported/i;

export function pluralizeStackFrames(count: number): string {
  const n = Math.abs(Math.trunc(count));
  return `${n} ${n % 100 >= 11 && n % 100 <= 14 ? "кадров" : n % 10 === 1 ? "кадр" : n % 10 >= 2 && n % 10 <= 4 ? "кадра" : "кадров"}`;
}

export function resolveDumpFrameTarget(
  frame: Pick<SapDumpStackFrame, "program" | "include" | "method" | "objectType" | "objectName">,
) {
  const name = (frame.objectName || frame.program || frame.include || "").trim().toUpperCase();
  return name
    ? {
        type: frame.objectType
          ? objectTypeCode(frame.objectType)
          : name.endsWith("=CP")
            ? "CLAS"
            : "PROG",
        name: name.replace(/=+CP$/i, ""),
      }
    : null;
}
export function resolveDumpFrameSourceTarget(
  frame: Pick<
    SapDumpStackFrame,
    "program" | "include" | "method" | "line" | "objectType" | "objectName"
  >,
) {
  const target = resolveDumpFrameTarget(frame);
  if (!target) return null;
  const line = typeof frame.line === "number" && frame.line > 0 ? frame.line : undefined;
  const method = frame.method?.trim() || undefined;
  return { ...target, ...(method ? { method } : {}), ...(line ? { line } : {}) };
}

export function resolveEffectiveDumpStack(
  detail: SapDumpDetailResult | null | undefined,
): readonly SapDumpStackFrame[] {
  if (!detail) return [];
  if (Array.isArray(detail.stack) && detail.stack.length > 0) return detail.stack;
  return detail.program
    ? [
        {
          index: 0,
          eventType: "EVENT",
          eventName: detail.program,
          program: detail.program,
          include: detail.program,
          objectType: detail.objectType,
          objectName: detail.objectName,
          method: null,
          line: null,
          isCustom: /^Z|^Y|^\/[A-Z0-9_]+\//i.test(detail.program),
        },
      ]
    : [];
}

export const resolveDefaultDumpFrame = (
  stack: readonly SapDumpStackFrame[],
): SapDumpStackFrame | null => stack.find((f) => f.isCustom) ?? stack[0] ?? null;

export interface BuildDumpAgentContextOptions {
  readonly profile?: TargetProfile | undefined;
}
export const buildFallbackDumpMarkdown = (
  d: SapDumpDetailResult,
  _o?: BuildDumpAgentContextOptions,
): string =>
  [
    `## ST22 Dump: ${d.runtimeError || d.exception || "ABAP Runtime Error"}`,
    `- **Дата/время:** ${d.date} ${d.time} (${d.user})`,
    ...(d.program ? [`- **Программа:** \`${d.program}\``] : []),
    ...(d.whatHappened ? ["", "### Что произошло", d.whatHappened] : []),
  ].join("\n");
export const buildDumpAgentContext = (
  detail: SapDumpDetailResult,
  options?: BuildDumpAgentContextOptions,
): string => detail.agentMarkdown?.trim() || buildFallbackDumpMarkdown(detail, options);
export async function openDumpCodeAtLine(i: {
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly workspaceId: string;
  readonly object: { readonly type: string; readonly name: string };
  readonly line?: number | undefined;
  readonly method?: string | undefined;
  readonly profileId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}) {
  const res = await i.client.request(
    "sap.repository.openSource",
    {
      workspaceId: i.workspaceId,
      object: { type: objectTypeCode(i.object.type), name: i.object.name },
      ...(i.profileId ? { profileId: i.profileId } : {}),
    },
    { signal: i.signal },
  );
  if (res?.path) i.nav.openLocalFile(res.path, i.line);
}
export async function openDumpStackFrame(i: {
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly workspaceId: string;
  readonly frame: SapDumpStackFrame;
  readonly profileId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}) {
  const t = resolveDumpFrameSourceTarget(i.frame);
  if (t)
    await openDumpCodeAtLine({
      ...i,
      object: { type: t.type, name: t.name },
      line: t.line,
      method: t.method,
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
export function SapDumpPane(p: SapDumpPaneProps) {
  const {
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
  } = p;
  const [detail, setDetail] = useState<SapDumpDetailResult | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(initialDetail === undefined);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const showSkeleton = useDelayedLoading(loading && !detail);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ST22 dump detail from SAP
  useEffect(() => {
    if (nonce === 0 && initialDetail !== undefined) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    void (async () => {
      setLoading(true);
      setError("");
      try {
        const res = await client.request(
          "sap.dumps.read",
          { workspaceId, ...(profileId ? { profileId } : {}), date, time, user, includeSnap: true },
          { signal: ctrl.signal, timeoutMs: 60_000 },
        );
        if (!ctrl.signal.aborted) {
          setDetail(res);
          setLoading(false);
        }
      } catch (cause) {
        if (ctrl.signal.aborted) return;
        setDetail(null);
        setLoading(false);
        const unsupported =
          (cause instanceof SapRpcError &&
            (cause.httpStatus === 404 || cause.code === "not_found")) ||
          UNSUPPORTED_RE.test(cause instanceof Error ? cause.message : String(cause ?? ""));
        setError(
          unsupported
            ? "Чтение дампа ST22 недоступно на текущем сервере SAP ADE."
            : cause instanceof Error
              ? cause.message
              : "Не удалось прочитать дамп ST22.",
        );
      }
    })();
    return () => ctrl.abort();
  }, [client, date, initialDetail, nonce, profileId, time, user, workspaceId]);

  const stack = resolveEffectiveDumpStack(detail);
  const stackSeen = new Map<string, number>();
  const keyedStack = stack.map((frame) => {
    const base = `${frame.index}:${frame.program}:${frame.include}:${frame.line}`;
    const n = stackSeen.get(base) ?? 0;
    stackSeen.set(base, n + 1);
    return { frame, key: `${base}#${n}` };
  });
  const title = detail?.runtimeError || runtimeError || detail?.exception || "Дамп ST22";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-slot="sap-dump-pane">
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2")}
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <BugIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
          <span className="truncate font-mono font-medium text-xs">{title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {detail ? (
            <SapButton
              onClick={() => nav.insertChatReference(buildDumpAgentContext(detail, { profile }))}
              size="xs"
              variant="outline"
            >
              <MessageSquareShareIcon aria-hidden className="size-3" />
              Агенту
            </SapButton>
          ) : null}
          <SapButton
            disabled={loading}
            onClick={() => setNonce((n) => n + 1)}
            pending={loading}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
        {showSkeleton ? (
          <SapTreeListSkeleton count={5} label="Загрузка дампа ST22" />
        ) : error ? (
          <SapAlert size="compact" title="Ошибка ST22" tone="danger">
            {error}
          </SapAlert>
        ) : !detail ? (
          <SapEmptyState compact title="Данные дампа отсутствуют" />
        ) : (
          <>
            <div className="rounded-md border border-border/60 bg-card/40 p-2.5 text-xs">
              <div className="font-medium text-foreground">{detail.runtimeError || title}</div>
              <div className="mt-1 flex flex-wrap gap-3 font-mono text-2xs text-muted-foreground">
                <span>{`${detail.date} ${detail.time}`}</span>
                <span>{detail.user}</span>
                {detail.program ? <span>{detail.program}</span> : null}
              </div>
              {detail.whatHappened ? (
                <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">
                  {detail.whatHappened}
                </p>
              ) : null}
            </div>
            {detail.sourceExtract?.length ? (
              <pre className="overflow-x-auto rounded-md border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5">
                {detail.sourceExtract
                  .map(
                    (l) =>
                      `${l.highlight ? ">" : " "} ${String(l.line).padStart(5, " ")}  ${l.text}`,
                  )
                  .join("\n")}
              </pre>
            ) : null}
            {stack.length > 0 ? (
              <div className="rounded-md border border-border/60">
                <div className="flex items-center justify-between border-b border-border/50 px-2.5 py-1.5 text-2xs font-medium text-muted-foreground">
                  <span>Стек вызовов</span>
                  <span className="font-mono tabular-nums">
                    {pluralizeStackFrames(stack.length)}
                  </span>
                </div>
                <div className="divide-y divide-border/40">
                  {keyedStack.map(({ frame, key }) => (
                    <div
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                      key={key}
                    >
                      <div className="min-w-0 flex-1 font-mono text-2xs">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium">
                            {frame.method || frame.program}
                          </span>
                          {frame.isCustom ? (
                            <SapBadge size="sm" variant="info">
                              Z
                            </SapBadge>
                          ) : null}
                        </div>
                        <div className="truncate text-muted-foreground">{`${frame.program}${frame.line ? `:${frame.line}` : ""}`}</div>
                      </div>
                      <SapButton
                        onClick={() =>
                          void openDumpStackFrame({
                            client,
                            nav,
                            workspaceId,
                            frame,
                            profileId,
                          }).catch((e) =>
                            setError(e instanceof Error ? e.message : "Не удалось открыть код."),
                          )
                        }
                        size="xs"
                        variant="ghost"
                      >
                        <Code2Icon aria-hidden className="size-3.5" />
                      </SapButton>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
