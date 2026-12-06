import { CalendarClockIcon, DownloadIcon, GitCompareArrowsIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { ObjectHistoryModalProps } from "../core/laneContracts";
import type { SapHistoryVersion } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapModal } from "../core/ui/SapModal";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { diffPayloadFromSnapshot } from "./ObjectActionsFooter";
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
          key={`${target.type}:${target.name}:${nonce}`}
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
  const { type: objectType, name: objectName } = target;
  const [versions, setVersions] = useState<readonly SapHistoryVersion[]>([]);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [action, setAction] = useState<"export" | "compare" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exported, setExported] = useState("");
  const [offset, setOffset] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP version history for the modal target from the RPC service
  useEffect(() => {
    let active = true;
    void client
      .request(
        "sap.history.list",
        { workspaceId, type: objectType, name: objectName },
        { timeoutMs: 45_000, caller: { surface: "panel", contributionId: "repository" } },
      )
      .then((data) => {
        if (!active) return;
        const list = data.versions ?? [];
        setVersions(list);
        const first = list[0];
        setSelectedKey((previous) =>
          list.some((version) => versionKey(version) === previous)
            ? previous
            : first
              ? versionKey(first)
              : "",
        );
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось прочитать историю версий SAP.",
        );
        setPending(false);
      });
    return () => {
      active = false;
    };
  }, [client, workspaceId, objectType, objectName]);

  const selected = versions.find((version) => versionKey(version) === selectedKey) ?? null;
  const pageCount = Math.max(1, Math.ceil(versions.length / historyPageSize));
  const safeOffset = Math.min(offset, (pageCount - 1) * historyPageSize);
  const page = versions.slice(safeOffset, safeOffset + historyPageSize);
  const disabled = pending || action !== null;

  const act = async (kind: "export" | "compare", version: SapHistoryVersion) => {
    if (disabled) return;
    setAction(kind);
    setActionError(null);
    setExported("");
    try {
      if (kind === "export") {
        const result = await client.request(
          "sap.history.export",
          { workspaceId, type: objectType, name: objectName, at: version.at },
          { timeoutMs: 120_000, caller: { surface: "panel", contributionId: "repository" } },
        );
        setExported(result.path ? `Версия сохранена в ${result.path}` : "Версия выгружена.");
      } else {
        const snapshot = await client.request(
          "sap.history.compare",
          { workspaceId, type: objectType, name: objectName, at: version.at },
          { timeoutMs: 120_000, caller: { surface: "panel", contributionId: "repository" } },
        );
        nav.openDiff(diffPayloadFromSnapshot(snapshot, { type: objectType, name: objectName }));
        onClose();
      }
    } catch (cause) {
      setActionError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Операция с версией SAP не выполнена.",
      );
    } finally {
      setAction(null);
    }
  };

  if (pending) {
    return <SapSkeleton className="h-3 w-48" label="Читаем историю версий SAP" />;
  }

  if (error) {
    return (
      <SapAlert
        action={
          <SapButton onClick={onReload} size="xs" variant="outline">
            Повторить
          </SapButton>
        }
        title="Не удалось прочитать историю версий"
        tone="danger"
      >
        {error}
      </SapAlert>
    );
  }

  if (versions.length === 0) {
    return (
      <SapEmptyState
        compact
        description="У объекта пока нет сохранённых версий SAP."
        icon={CalendarClockIcon}
        title="Версий нет"
      />
    );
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
                "flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                active ? "bg-accent" : "hover:bg-accent/60",
              ].join(" ")}
              key={key}
              onClick={() => {
                setSelectedKey(key);
                setExported("");
                setActionError(null);
              }}
              type="button"
            >
              <CalendarClockIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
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
          onPageChange={setOffset}
          page={Math.floor(safeOffset / historyPageSize)}
          pageCount={pageCount}
          pageSize={historyPageSize}
          total={versions.length}
        />
      ) : null}

      {selected ? (
        <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-2.5">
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
              size="sm"
              variant="ghost"
            >
              <DownloadIcon aria-hidden />
              {action === "export" ? "Выгружаем…" : "Выгрузить"}
            </SapButton>
            <SapButton
              disabled={disabled}
              onClick={() => void act("compare", selected)}
              size="sm"
              variant="default"
            >
              <GitCompareArrowsIcon aria-hidden />
              {action === "compare" ? "Сравниваем…" : "Сравнить"}
            </SapButton>
          </div>
          {actionError ? (
            <SapAlert title="Операция с версией не выполнена" tone="danger">
              {actionError}
            </SapAlert>
          ) : null}
          {exported ? <p className="text-success-foreground text-xs">{exported}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
