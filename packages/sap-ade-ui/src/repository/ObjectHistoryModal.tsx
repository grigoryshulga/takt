import { useEffect, useRef, useState } from "react";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import type { ObjectHistoryModalProps } from "../core/laneContracts";
import { objectTypeCode } from "../core/models";
import type { SapHistoryVersion } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapModal } from "../core/ui/SapModal";
import { SapPagination } from "../core/ui/SapPagination";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { pageOffset } from "./repositoryModel";
const historyPageSize = 20;

function formatAt(at: string): string {
  const digits = at.replace(/\D/g, "");
  if (digits.length < 14) return at;
  return `${digits.slice(6, 8)}.${digits.slice(4, 6)}.${digits.slice(0, 4)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}`;
}

function versionKey(version: SapHistoryVersion): string {
  return `${version.at}:${version.trkorr ?? ""}`;
}

export function ObjectHistoryModal(props: ObjectHistoryModalProps) {
  const { target, onClose } = props;
  const [nonce, setNonce] = useState(0);
  return (
    <SapModal
      maxWidth="lg"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={target !== null}
      subtitle={
        target ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <SapBadge variant="outline">{target.type}</SapBadge>
            <span className="min-w-0 truncate font-mono text-xs">{target.name}</span>
            {props.profile ? <SapTargetBadge profile={props.profile} /> : null}
          </span>
        ) : null
      }
      title="История версий"
    >
      {target ? (
        <HistoryBody
          client={props.client}
          key={`${props.workspaceId}:${target.type}:${target.name}:${nonce}`}
          nav={props.nav}
          onClose={onClose}
          onReload={() => setNonce((value) => value + 1)}
          target={target}
          workspaceId={props.workspaceId}
        />
      ) : null}
    </SapModal>
  );
}

interface HistoryBodyProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string };
  readonly client: SapApiClient;
  readonly nav: ObjectHistoryModalProps["nav"];
  readonly onClose: () => void;
  readonly onReload: () => void;
}

function HistoryBody({ workspaceId, target, client, nav, onClose, onReload }: HistoryBodyProps) {
  const objectType = objectTypeCode(target.type);
  const objectName = target.name;
  const [versions, setVersions] = useState<readonly SapHistoryVersion[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [action, setAction] = useState<"export" | "compare" | null>(null);
  const actionErrorBanner = useScopedBanner(
    `${workspaceId}\0${objectType}\0${objectName}\0${selectedKey}`,
  );
  const actionError = actionErrorBanner.value;
  const setActionError = (next: string | null) => actionErrorBanner.set(next ?? "");
  const [exported, setExported] = useState("");
  const [offset, setOffset] = useState(0);
  const actionController = useRef<AbortController | null>(null);
  const actionInFlightRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP version action when the modal closes
  useEffect(
    () => () => {
      actionController.current?.abort();
      actionController.current = null;
      actionInFlightRef.current = false;
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP version history for the modal target from the RPC service
  useEffect(() => {
    const controller = new AbortController();
    void client
      .request(
        "sap.history.list",
        { workspaceId, object: { type: objectType, name: objectName } },
        {
          signal: controller.signal,
          timeoutMs: 45_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      )
      .then((data) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(data.moments) ? data.moments : [];
        setVersions(list);
        const first = list[0];
        setSelectedKey((previous) =>
          list.some((version) => versionKey(version) === previous)
            ? previous
            : first
              ? versionKey(first)
              : "",
        );
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось прочитать историю версий SAP.",
        );
        setPending(false);
      });
    return () => controller.abort();
  }, [client, workspaceId, objectType, objectName]);

  const selected = versions.find((version) => versionKey(version) === selectedKey) ?? null;
  const pageCount = Math.max(1, Math.ceil(versions.length / historyPageSize));
  const safeOffset = Math.min(offset, (pageCount - 1) * historyPageSize);
  const page = versions.slice(safeOffset, safeOffset + historyPageSize);
  const disabled = pending || action !== null;

  const act = async (kind: "export" | "compare", version: SapHistoryVersion) => {
    if (disabled || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    actionController.current?.abort();
    const controller = new AbortController();
    actionController.current = controller;
    setAction(kind);
    setActionError(null);
    setExported("");
    try {
      if (kind === "export") {
        const result = await client.request(
          "sap.history.export",
          { workspaceId, object: { type: objectType, name: objectName }, at: version.at },
          {
            signal: controller.signal,
            timeoutMs: 120_000,
            caller: { surface: "panel", contributionId: "repository", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        setExported(result.path ? `Версия сохранена в ${result.path}` : "Версия выгружена.");
      } else {
        const opened = await client.request(
          "sap.history.compare",
          { workspaceId, object: { type: objectType, name: objectName }, at: version.at },
          {
            signal: controller.signal,
            timeoutMs: 120_000,
            caller: { surface: "panel", contributionId: "repository", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        const payload = await loadDiffSnapshotPayload(
          client,
          workspaceId,
          { path: opened.path },
          { signal: controller.signal },
        ).catch(() => null);
        if (controller.signal.aborted) return;
        if (payload) nav.openDiff(payload);
        onClose();
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setActionError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Операция с версией SAP не выполнена.",
      );
    } finally {
      if (actionController.current === controller) {
        actionController.current = null;
        actionInFlightRef.current = false;
        setAction(null);
      }
    }
  };

  if (pending) {
    return <SapInspectorTabSkeleton label="Читаем историю версий SAP" />;
  }

  if (error) {
    return (
      <SapAlert
        action={
          <SapButton
            disabled={pending}
            onClick={onReload}
            pending={pending}
            pendingLabel="Повторяем…"
            size="xs"
            variant="outline"
          >
            Повторить
          </SapButton>
        }
        size="compact"
        title="Не удалось прочитать историю версий"
        tone="danger"
      >
        {error}
      </SapAlert>
    );
  }

  if (versions.length === 0) {
    return <SapEmptyState compact title="Версий нет" />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2">
      <div className="flex min-h-0 min-w-0 flex-col gap-0.5">
        {page.map((version) => {
          const key = versionKey(version);
          const active = key === selectedKey;
          const parts = version.parts ?? [];
          return (
            <button
              className={[
                "flex min-h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
              ].join(" ")}
              key={key}
              onClick={() => {
                setSelectedKey(key);
                setExported("");
                setActionError(null);
              }}
              type="button"
            >
              <span className="shrink-0 font-mono text-xs">
                {version.trkorr || formatAt(version.at)}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">
                {formatAt(version.at)}
                {version.author ? ` · ${version.author}` : ""}
              </span>
              <span className="shrink-0 text-muted-foreground text-2xs">
                {version.wholeObject ? "Весь объект" : parts.length > 0 ? parts.join(", ") : ""}
              </span>
            </button>
          );
        })}
      </div>

      {versions.length > historyPageSize ? (
        <SapPagination
          onPageChange={(next) => setOffset(pageOffset(next, historyPageSize))}
          page={Math.floor(safeOffset / historyPageSize)}
          pageCount={pageCount}
          pageSize={historyPageSize}
          total={versions.length}
        />
      ) : null}

      {selected ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2.5">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="font-mono font-semibold text-sm">
              {selected.trkorr || formatAt(selected.at)}
            </span>
            <span className="text-muted-foreground text-2xs">{formatAt(selected.at)}</span>
          </div>
          <SapKeyValue
            dense
            items={[
              ...(selected.trkorr ? [{ label: "Запрос", mono: true, value: selected.trkorr }] : []),
              ...(selected.author ? [{ label: "Автор", value: selected.author }] : []),
              {
                label: "Состав версии",
                value: selected.wholeObject
                  ? "Весь объект"
                  : (selected.parts ?? []).length > 0
                    ? (selected.parts ?? []).join(", ")
                    : "-",
              },
            ]}
          />
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
            <SapButton
              disabled={disabled}
              onClick={() => void act("export", selected)}
              pending={action === "export"}
              pendingLabel="Выгружаем…"
              size="sm"
              variant="ghost"
            >
              Выгрузить
            </SapButton>
            <SapButton
              disabled={disabled}
              onClick={() => void act("compare", selected)}
              pending={action === "compare"}
              pendingLabel="Сравниваем…"
              size="sm"
              variant="default"
            >
              Сравнить
            </SapButton>
          </div>
          {actionError ? (
            <SapAlert
              onDismiss={actionErrorBanner.clear}
              size="compact"
              title="Операция с версией не выполнена"
              tone="danger"
            >
              {actionError}
            </SapAlert>
          ) : null}
          {exported ? <p className="text-success-foreground text-xs">{exported}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
