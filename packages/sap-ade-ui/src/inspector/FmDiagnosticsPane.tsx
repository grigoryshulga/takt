import { useEffect, useRef, useState } from "react";
import { loadDiffSnapshotPayload, SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  canDeleteBuffer,
  canRevert,
  fmStats,
  type FmDiagnostics,
  type FmDiagnosticsStat,
  type InspectorViewDocument,
} from "../core/models";
import type { SapEditorBufferResult } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { AbapOutlineHeader } from "../navigation/AbapBreadcrumbsBar";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";

const statToneClass: Readonly<Record<FmDiagnosticsStat["tone"], string>> = {
  ok: "text-success-foreground",
  warn: "text-warning-foreground",
  "": "text-muted-foreground",
};

const uncertainMessage =
  "Итог операции неизвестен. Проверьте состояние в SAP и CTS и обновите диагностику.";

export type FmActionRisk = "uncertain" | "stale" | "none";

export function classifyFmActionError(cause: unknown): FmActionRisk {
  if (!(cause instanceof SapRpcError)) return "none";
  if (!cause.deterministicRejection || cause.reviewState === "unknown") return "uncertain";
  if (cause.reviewState === "stale") return "stale";
  return "none";
}

export interface FmActionGating {
  readonly revertEtag: string;
  readonly deleteEtag: string;
  readonly disableRevert: boolean;
  readonly disableDelete: boolean;
}

export function fmActionGating(
  diagnostics: FmDiagnostics | null | undefined,
  state: { readonly stale: boolean; readonly uncertain: boolean },
): FmActionGating {
  const revertEtag = diagnostics?.inactive?.etag ?? "";
  const deleteEtag = diagnostics?.buffer?.etag ?? "";
  const locked = diagnostics?.lock?.locks?.locked === true || diagnostics?.lock?.locked === true;
  return {
    revertEtag,
    deleteEtag,
    disableRevert:
      !canRevert(diagnostics) || !revertEtag || locked || state.stale || state.uncertain,
    disableDelete:
      !canDeleteBuffer(diagnostics) || !deleteEtag || locked || state.stale || state.uncertain,
  };
}

export interface FmDiagnosticsPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly nav: SapLaneNavigation;
  readonly reloadToken: number;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось прочитать диагностику функционального модуля.";
}

function sourceLines(source: string): readonly string[] {
  return source.replace(/\r\n?/g, "\n").split("\n");
}

interface DiagnosticsLoad {
  readonly diagnostics: FmDiagnostics | null;
  readonly bufferSource: string;
  readonly activeSource: string;
}

async function loadDiagnostics(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  functionName: string,
  signal: AbortSignal,
  preloaded: FmDiagnostics | undefined,
): Promise<DiagnosticsLoad> {
  const caller = {
    surface: "editor" as const,
    contributionId: "sap-inspect" as const,
    workspaceId,
  };
  let diagnostics: FmDiagnostics | null = preloaded ?? null;
  let diagnosticsError: unknown = null;
  if (!diagnostics && viewId) {
    try {
      diagnostics = await client.request(
        "sap.view.fmDiagnostics",
        { viewId, name: functionName },
        { signal, timeoutMs: 90_000, caller },
      );
    } catch (cause) {
      diagnosticsError = cause;
    }
  }

  let buffer: SapEditorBufferResult | null = null;
  try {
    buffer = await client.request(
      "sap.editorBuffer",
      { workspaceId, name: functionName },
      { signal, timeoutMs: 45_000, caller },
    );
  } catch (cause) {
    buffer = null;
    if (!diagnostics) diagnosticsError = diagnosticsError ?? cause;
  }

  if (!diagnostics && buffer) {
    diagnostics = {
      buffer: {
        status: buffer.status ?? (buffer.exists ? "present" : "empty"),
        exists: buffer.exists,
        savedAt: buffer.savedAt ?? null,
        etag: buffer.etag ?? null,
      },
    };
  }
  if (!diagnostics) {
    throw diagnosticsError ?? new Error("Не удалось прочитать диагностику SE37.");
  }
  if (buffer?.etag && !diagnostics.buffer?.etag) {
    diagnostics = {
      ...diagnostics,
      buffer: { ...diagnostics.buffer, etag: buffer.etag },
    };
  }

  let activeSource = "";
  try {
    const active = await client.request(
      "sap.repository.source",
      { workspaceId, object: { type: "FUNC", name: functionName } },
      { signal, timeoutMs: 75_000, caller },
    );
    activeSource = active.code ?? "";
  } catch {
    activeSource = "";
  }

  const bufferSource = Array.isArray(buffer?.lines) ? buffer.lines.join("\n") : "";
  return { diagnostics, bufferSource, activeSource };
}

export function FmDiagnosticsPane({
  workspaceId,
  client,
  document,
  nav,
  reloadToken,
}: FmDiagnosticsPaneProps) {
  const [nonce, setNonce] = useState(0);
  const functionName = document.functionName ?? document.objectName ?? "";
  const preloaded =
    reloadToken === 0 && nonce === 0 ? (document.diagnostics ?? document.fm) : undefined;
  return (
    <FmDiagnosticsBody
      client={client}
      document={document}
      key={`${workspaceId}:${functionName}:${reloadToken}:${nonce}`}
      nav={nav}
      onRetry={() => setNonce((value) => value + 1)}
      preloaded={preloaded}
      workspaceId={workspaceId}
    />
  );
}

interface FmDiagnosticsBodyProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly nav: SapLaneNavigation;
  readonly onRetry: () => void;
  readonly preloaded: FmDiagnostics | undefined;
}

function FmDiagnosticsBody({
  workspaceId,
  client,
  document,
  nav,
  onRetry,
  preloaded,
}: FmDiagnosticsBodyProps) {
  const functionName = document.functionName ?? document.objectName ?? "";
  const [load, setLoad] = useState<DiagnosticsLoad | null>(
    preloaded ? { diagnostics: preloaded, bufferSource: "", activeSource: "" } : null,
  );
  const [pending, setPending] = useState(preloaded === undefined);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevert, setConfirmRevert] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const actionPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const sourceContainerRef = useRef<HTMLDivElement | null>(null);
  const actionErrorBanner = useScopedBanner(`${workspaceId}\0${functionName}`);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const [stale, setStale] = useState(false);
  const [uncertain, setUncertain] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime so long-running SE37 actions do not update state after unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionPendingRef.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads SE37 buffer diagnostics for the inspected function module from the RPC service
  useEffect(() => {
    const controller = new AbortController();
    void loadDiagnostics(
      client,
      workspaceId,
      document.viewId,
      functionName,
      controller.signal,
      preloaded,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setLoad(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause));
        setPending(false);
      });
    return () => controller.abort();
  }, [client, workspaceId, document.viewId, functionName, preloaded]);

  const diagnostics = load?.diagnostics ?? null;
  const gating = fmActionGating(diagnostics, { stale, uncertain });
  const stats = fmStats(diagnostics);

  const refresh = () => {
    setStale(false);
    setUncertain(false);
    setActionError("");
    onRetry();
  };

  const prepare = async (kind: "revert" | "delete") => {
    if (actionPendingRef.current) return;
    const etag = kind === "revert" ? gating.revertEtag : gating.deleteEtag;
    if (!etag) return;
    const viewId = document.viewId;
    if (!viewId) {
      setStale(true);
      setActionError("Представление SE37 устарело. Откройте его заново из панели SAP.");
      return;
    }
    actionPendingRef.current = true;
    setActionPending(true);
    setActionError("");
    try {
      const prepared = await useSapStore
        .getState()
        .runGuarded(workspaceId, "inspector", async ({ signal, isCurrent }) => {
          const options = {
            signal,
            timeoutMs: 240_000,
            caller: {
              surface: "editor" as const,
              contributionId: "sap-inspect" as const,
              workspaceId,
            },
          };
          const result =
            kind === "revert"
              ? await client.request(
                  "sap.view.prepareRevert",
                  { viewId, name: functionName, expectedEtag: etag },
                  options,
                )
              : await client.request(
                  "sap.view.prepareDeleteEditorBuffer",
                  { viewId, name: functionName, expectedEtag: etag },
                  options,
                );
          if (!isCurrent()) return null;
          const payload = await loadDiffSnapshotPayload(client, workspaceId, result.review, {
            signal,
          }).catch(() => null);
          return isCurrent() ? payload : null;
        });
      if (!mountedRef.current) return;
      if (prepared) nav.openDiff(prepared);
      setStale(false);
      setUncertain(false);
    } catch (cause) {
      if (!mountedRef.current) return;
      const risk = classifyFmActionError(cause);
      if (risk === "uncertain") {
        setUncertain(true);
        setActionError(uncertainMessage);
      } else if (risk === "stale") {
        setStale(true);
        setActionError(
          "Версия черновика в SAP изменилась. Обновите диагностику и повторите действие.",
        );
      } else {
        setActionError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось подготовить изменение черновика SE37.",
        );
      }
    } finally {
      actionPendingRef.current = false;
      if (mountedRef.current) {
        setConfirmRevert(false);
        setConfirmDelete(false);
        setActionPending(false);
      }
    }
  };

  if (pending) {
    return <SapInspectorTabSkeleton label="Читаем диагностику SE37" />;
  }

  if (error) {
    return (
      <SapAlert
        action={
          <SapButton
            disabled={pending}
            onClick={refresh}
            pending={pending}
            pendingLabel="Обновляем…"
            size="xs"
            variant="outline"
          >
            Обновить диагностику
          </SapButton>
        }
        size="compact"
        title="Диагностика недоступна"
        tone="danger"
      >
        {error}
      </SapAlert>
    );
  }

  if (!diagnostics) {
    return <SapEmptyState compact title="Нет данных" />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="grid min-w-0 grid-cols-3 gap-2">
        {stats.map((stat) => (
          <div
            className="min-w-0 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2.5"
            key={stat.label}
          >
            <div className="truncate text-muted-foreground text-2xs">{stat.label}</div>
            <div className={`mt-1 truncate font-medium text-xs ${statToneClass[stat.tone]}`}>
              {stat.value}
            </div>
          </div>
        ))}
      </div>

      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {stale || uncertain ? (
          <SapButton
            disabled={pending}
            onClick={refresh}
            pending={pending}
            pendingLabel="Обновляем…"
            size="xs"
            variant="outline"
          >
            Обновить диагностику
          </SapButton>
        ) : null}
        {gating.disableRevert ? null : (
          <SapButton
            disabled={actionPending}
            onClick={() => setConfirmRevert(true)}
            pending={actionPending && confirmRevert}
            pendingLabel="Подготовка…"
            size="xs"
            variant="destructive-outline"
          >
            Сбросить черновик…
          </SapButton>
        )}
        {gating.disableDelete ? null : (
          <SapButton
            disabled={actionPending}
            onClick={() => setConfirmDelete(true)}
            pending={actionPending && confirmDelete}
            pendingLabel="Подготовка…"
            size="xs"
            variant="destructive-outline"
          >
            Удалить буфер SE37…
          </SapButton>
        )}
      </div>

      {uncertain ? (
        <SapAlert size="compact" title="Итог операции неизвестен" tone="warning">
          {uncertainMessage}
        </SapAlert>
      ) : null}

      {actionError && !uncertain ? (
        <SapAlert
          onDismiss={actionErrorBanner.clear}
          size="compact"
          title="Изменение не подготовлено"
          tone="danger"
        >
          {actionError}
        </SapAlert>
      ) : null}

      {load?.activeSource ? (
        <AbapOutlineHeader
          client={client}
          containerRef={sourceContainerRef}
          filename={`${functionName.toLowerCase()}.fugr.abap`}
          objectName={functionName}
          objectType="FUNC"
          onJumpToLine={(line) => {
            sourceContainerRef.current
              ?.querySelector<HTMLElement>(`[data-line="${line}"]`)
              ?.scrollIntoView?.({ block: "center" });
          }}
          source={load.activeSource}
          workspaceId={workspaceId}
        />
      ) : null}

      <div
        className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1"
        ref={sourceContainerRef}
      >
        {diagnostics.buffer?.status === "unavailable" ? (
          <p className="mb-2 text-muted-foreground text-xs">
            Буфер SE37 недоступен в этой системе.
          </p>
        ) : load?.bufferSource ? (
          <SourceBlock title="Буфер SE37" source={load.bufferSource} />
        ) : null}

        {diagnostics.active?.inactive === true ? (
          <SapAlert className="mb-2" size="compact" title="В SAP лежит черновик" tone="warning">
            Активная версия отличается от неактивного черновика. Сброс откроет Diff SAP.
          </SapAlert>
        ) : null}

        {diagnostics.inactive?.unavailable === true ? (
          <SapAlert
            className="mb-2"
            size="compact"
            title="Неактивная версия недоступна"
            tone="warning"
          >
            Сервер не смог прочитать неактивный черновик функционального модуля.
          </SapAlert>
        ) : null}

        {load?.activeSource ? (
          <SourceBlock title="Активная версия" source={load.activeSource} />
        ) : (
          <p className="text-muted-foreground text-xs">Активный исходник не прочитан.</p>
        )}
      </div>

      <SapConfirmDialog
        busy={actionPending}
        confirmLabel="Открыть Diff SAP"
        description="Неактивный черновик будет удалён. Перед отправкой в SAP откроется Diff SAP с проверкой версии по ETag."
        onConfirm={() => void prepare("revert")}
        onOpenChange={setConfirmRevert}
        open={confirmRevert}
        title="Сбросить черновик SE37?"
        tone="danger"
      />
      <SapConfirmDialog
        busy={actionPending}
        confirmLabel="Открыть Diff SAP"
        description="Буфер редактора SE37 будет удалён после подтверждения в Diff SAP. Версия сверяется по ETag."
        onConfirm={() => void prepare("delete")}
        onOpenChange={setConfirmDelete}
        open={confirmDelete}
        title="Удалить буфер SE37?"
        tone="danger"
      />
    </div>
  );
}

interface SourceBlockProps {
  readonly title: string;
  readonly source: string;
}

function numberedLines(source: string): readonly {
  readonly key: string;
  readonly number: number;
  readonly text: string;
}[] {
  const seen = new Map<string, number>();
  return sourceLines(source).map((text, offset) => {
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { key: `${text}:${count}`, number: offset + 1, text };
  });
}

function SourceBlock({ title, source }: SourceBlockProps) {
  const lines = numberedLines(source);
  return (
    <section className="mb-2.5 min-w-0">
      <h3 className="mb-1 font-medium text-xs">{title}</h3>
      <pre className="min-w-0 overflow-x-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs tabular-nums">
        {lines.map((line) => (
          <div data-line={line.number} key={line.key}>
            <span className="mr-2 inline-block w-8 text-right text-muted-foreground tabular-nums">
              {line.number}
            </span>
            {line.text}
          </div>
        ))}
      </pre>
    </section>
  );
}
