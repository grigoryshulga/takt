import {
  CalendarClockIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  GitCompareArrowsIcon,
  LayersIcon,
  LayoutDashboardIcon,
  PlayIcon,
  PlusIcon,
  SearchCodeIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeUnitObjectType,
  objectTypeCode,
} from "../core/models";
import type { Checkout, InspectorViewDocument, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import {
  isClassObject,
  isCustomerFunction,
  isDirectory,
  isSourceObject,
  isTableObject,
  isUnitObject,
  type RepoEntry,
} from "./repositoryModel";

function checkoutSummary(checkout: Checkout): string {
  return checkout.status === "ready"
    ? checkout.created
      ? "Объект добавлен в worktree."
      : "Объект уже есть в worktree."
    : checkout.message;
}

export interface ObjectActionsFooterProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly entry: RepoEntry;
  readonly profile?: TargetProfile | undefined;
  readonly nav: SapLaneNavigation;
  readonly onInspect: (entry: RepoEntry) => void;
}

export function ObjectActionsFooter({
  workspaceId,
  client,
  entry,
  profile,
  nav,
  onInspect,
}: ObjectActionsFooterProps) {
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const objectType = objectTypeCode(entry.type);
  const source = isSourceObject(entry);
  const table = isTableObject(entry);
  const structure = objectType === "STRU";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP object action when the footer unmounts or the selection changes
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  const run = async (key: string, task: (signal: AbortSignal) => Promise<void>) => {
    if (pending) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setPending(key);
    setError(null);
    try {
      await task(current.signal);
    } catch (cause) {
      if (current.signal.aborted) return;
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось выполнить действие с объектом SAP.",
      );
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setPending("");
      }
    }
  };

  const openSource = () =>
    run("source", async (signal) => {
      await client.request(
        "sap.repository.openSource",
        { workspaceId, object: { type: objectType, name: entry.name } },
        {
          signal,
          timeoutMs: 75_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
    });

  const checkoutObject = () =>
    run("checkout", async (signal) => {
      setCheckout(null);
      const outcome = await client.request(
        "sap.repository.checkout",
        { workspaceId, object: { type: objectType, name: entry.name } },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      setCheckout(outcome);
    });

  const openDiff = () =>
    run("diff", async (signal) => {
      const opened = await client.request(
        "sap.openDiff",
        { workspaceId, object: { type: objectType, name: entry.name } },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      const payload = await loadDiffSnapshotPayload(
        client,
        workspaceId,
        { path: opened.path },
        { signal },
      ).catch(() => null);
      if (signal.aborted) return;
      if (payload) nav.openDiff(payload);
    });

  const openTable = () =>
    run("table", async (signal) => {
      const result = await client.request(
        "sap.view.openTable",
        {
          workspaceId,
          name: entry.name,
          mode: structure ? "struct" : "data",
          maxRows: 100,
        },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      if (result.document) {
        nav.openTable(normalizeTableDocument(result.document, result.viewId));
        return;
      }
      nav.openTable({
        tableName: entry.name,
        ...(structure ? { kind: "structure" } : {}),
      });
    });

  const openInspector = (viewKind: InspectorViewDocument["viewKind"]) =>
    run(viewKind, async (signal) => {
      const result = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          kind: viewKind,
          name: entry.name,
          objectType: viewKind === "unit" ? normalizeUnitObjectType(objectType) : objectType,
        },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      if (result.document) {
        nav.openInspector(normalizeInspectorDocument(result.document, result.viewId));
        return;
      }
      nav.openInspector({
        viewKind,
        objectType,
        objectName: entry.name,
        ...(viewKind === "fm" ? { functionName: entry.name } : {}),
      });
    });

  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <SapObjectIcon type={objectType} />
        <SapBadge className="font-mono" size="sm" variant="outline">
          {objectType}
        </SapBadge>
        <span className="min-w-0 truncate font-mono font-semibold text-xs">{entry.name}</span>
        {entry.description ? (
          <span className="min-w-0 flex-1 truncate text-muted-foreground text-2xs">
            {entry.description}
          </span>
        ) : (
          <span className="min-w-0 flex-1" />
        )}
        {profile ? (
          <span className="shrink-0 font-mono text-muted-foreground text-2xs">
            {`${profile.system}/${profile.client}`}
          </span>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        {isClassObject(entry) ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openInspector("class")}
            size="xs"
            variant="ghost"
          >
            <LayoutDashboardIcon aria-hidden />
            Обзор класса
          </SapButton>
        ) : null}
        {isUnitObject(entry) ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openInspector("unit")}
            size="xs"
            variant="ghost"
          >
            <PlayIcon aria-hidden />
            ABAP Unit
          </SapButton>
        ) : null}
        {table ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openTable()}
            size="xs"
            variant="ghost"
          >
            <DatabaseIcon aria-hidden />
            {structure ? "Структура" : "Данные"}
          </SapButton>
        ) : null}
        {isCustomerFunction(entry) ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openInspector("fm")}
            size="xs"
            variant="ghost"
          >
            <LayersIcon aria-hidden />
            Черновик SE37
          </SapButton>
        ) : null}
        {isDirectory(entry) ? null : (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openInspector("whereUsed")}
            size="xs"
            variant="ghost"
          >
            <SearchCodeIcon aria-hidden />
            Где используется
          </SapButton>
        )}
        {source ? (
          <SapButton disabled={Boolean(pending)} onClick={openDiff} size="xs" variant="ghost">
            <GitCompareArrowsIcon aria-hidden />
            Diff SAP
          </SapButton>
        ) : null}
        {source ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => nav.openHistory({ type: objectType, name: entry.name })}
            size="xs"
            variant="ghost"
          >
            <CalendarClockIcon aria-hidden />
            История
          </SapButton>
        ) : null}
        {source ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void checkoutObject()}
            size="xs"
            variant={checkout?.status === "ready" ? "ghost" : "outline"}
          >
            <PlusIcon aria-hidden />
            {pending === "checkout" ? "Добавляем…" : "В worktree"}
          </SapButton>
        ) : null}
        {source ? (
          <SapButton
            disabled={Boolean(pending)}
            onClick={() => void openSource()}
            size="xs"
            variant="outline"
          >
            <ExternalLinkIcon aria-hidden />
            Открыть код
          </SapButton>
        ) : null}
        <SapButton
          disabled={Boolean(pending)}
          onClick={() => void run("inspect", async () => onInspect(entry))}
          size="xs"
          variant="default"
        >
          Открыть
        </SapButton>
      </div>

      {error ? (
        <SapAlert title="Действие не выполнено" tone="danger">
          {error}
        </SapAlert>
      ) : null}

      {checkout ? (
        <SapAlert
          title={checkout.status === "ready" ? "Выгрузка в worktree" : "Выгрузка недоступна"}
          tone={checkout.status === "ready" ? "success" : "warning"}
        >
          {checkoutSummary(checkout)}
          {(checkout.warnings ?? []).length > 0 ? (
            <span className="mt-1 block">{(checkout.warnings ?? []).join(" · ")}</span>
          ) : null}
        </SapAlert>
      ) : null}
    </div>
  );
}
