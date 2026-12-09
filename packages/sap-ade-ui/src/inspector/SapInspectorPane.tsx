import { ArrowLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapInspectorPaneProps } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapRepositoryOpenSourceRequest, SapViewOpenSourceRequest } from "../core/sapRpcTypes";
import {
  normalizeInspectorDocument,
  objectTypeCode,
  type ClassPoolPart,
  type InspectorViewDocument,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTooltip } from "../core/ui/SapTooltip";
import { AbapUnitPane } from "./AbapUnitPane";
import { ClassOverviewPane } from "./ClassOverviewPane";
import { FmDiagnosticsPane } from "./FmDiagnosticsPane";
import { WhereUsedPane } from "./WhereUsedPane";

export type InspectorOpenSourceTarget =
  | string
  | {
      readonly method?: string | undefined;
      readonly part?: ClassPoolPart | undefined;
      readonly line?: number | undefined;
    };

export async function requestInspectorOpenSource(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly viewId?: string | undefined;
    readonly object: { readonly type: string; readonly name: string };
    readonly method?: string | undefined;
    readonly part?: ClassPoolPart | undefined;
    readonly signal: AbortSignal;
  },
): Promise<{ readonly path?: string | undefined } | null> {
  const send = async (includePart: boolean) => {
    const partField = includePart && input.part ? { part: input.part } : {};
    if (input.viewId) {
      const payload: SapViewOpenSourceRequest & { readonly part?: ClassPoolPart } = {
        viewId: input.viewId,
        object: input.object,
        ...(input.method ? { method: input.method } : {}),
        ...partField,
      };
      return (await client.request("sap.view.openSource", payload, {
        signal: input.signal,
        timeoutMs: 75_000,
        caller: {
          surface: "editor",
          contributionId: "sap-inspect",
          workspaceId: input.workspaceId,
        },
      })) as { readonly path?: string | undefined } | null;
    }
    const payload: SapRepositoryOpenSourceRequest & { readonly part?: ClassPoolPart } = {
      workspaceId: input.workspaceId,
      object: input.object,
      ...(input.method ? { method: input.method } : {}),
      ...partField,
    };
    return (await client.request("sap.repository.openSource", payload, {
      signal: input.signal,
      timeoutMs: 75_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
    })) as { readonly path?: string | undefined } | null;
  };

  if (!input.part) {
    return send(false);
  }
  try {
    return await send(true);
  } catch (error) {
    if (input.signal.aborted) throw error;
    return send(false);
  }
}

export function inspectorBreadcrumbLabel(doc: InspectorViewDocument): string {
  const name = (doc.objectName ?? doc.functionName ?? "").trim();
  if (doc.viewKind === "unit") return name ? `${name} · Unit` : "ABAP Unit";
  if (doc.viewKind === "whereUsed") return name ? `${name} · Где исп.` : "Где используется";
  return name || viewKindLabels[doc.viewKind] || doc.viewKind;
}

const viewKindLabels: Readonly<Record<string, string>> = {
  class: "Класс",
  whereUsed: "Где используется",
  unit: "ABAP Unit",
  fm: "SE37",
};

function documentKey(document: InspectorViewDocument): string {
  return (
    document.viewId ??
    `${document.viewKind}:${document.objectType ?? ""}:${document.objectName ?? ""}:${document.functionName ?? ""}`
  );
}

export function SapInspectorPane(props: SapInspectorPaneProps) {
  const { document } = props;
  if (!document) {
    return <SapEmptyState compact title="Инспектор SAP" />;
  }
  const normalized = normalizeInspectorDocument(document);
  return (
    <InspectorSession
      key={`${props.workspaceId}|${documentKey(normalized)}`}
      {...props}
      document={normalized}
    />
  );
}

function InspectorSession({
  workspaceId,
  document,
  client,
  nav,
}: SapInspectorPaneProps & { readonly document: InspectorViewDocument }) {
  const [current, setCurrent] = useState<InspectorViewDocument>(document);
  const [stack, setStack] = useState<readonly InspectorViewDocument[]>([]);
  const [tab, setTab] = useState<"overview" | "where">(
    document.viewKind === "whereUsed" ? "where" : "overview",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const requestController = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP inspector navigation when the pane unmounts
  useEffect(
    () => () => {
      requestController.current?.abort();
      requestController.current = null;
    },
    [],
  );

  const trackRequest = () => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    return controller;
  };

  const objectType = current.objectType ?? "CLAS";
  const objectName = current.objectName ?? current.functionName ?? "";

  const navigate = (next: InspectorViewDocument) => {
    setStack((previous) => [...previous, current].slice(-8));
    setCurrent(next);
    setTab(next.viewKind === "whereUsed" ? "where" : "overview");
    setError("");
  };

  const goBack = () => {
    const previous = stack[stack.length - 1];
    if (!previous) return;
    setStack((entries) => entries.slice(0, -1));
    setCurrent(previous);
    setTab(previous.viewKind === "whereUsed" ? "where" : "overview");
    setError("");
  };

  const goToBreadcrumb = (index: number) => {
    const targetDoc = stack[index];
    if (!targetDoc) return;
    setStack((entries) => entries.slice(0, index));
    setCurrent(targetDoc);
    setTab(targetDoc.viewKind === "whereUsed" ? "where" : "overview");
    setError("");
  };

  const openSource = async (target?: InspectorOpenSourceTarget) => {
    if (busy) return;
    const method = typeof target === "string" ? target : target?.method;
    const part = typeof target === "object" ? target?.part : undefined;
    const line = typeof target === "object" ? target?.line : undefined;
    const controller = trackRequest();
    setBusy(true);
    setError("");
    try {
      const object = { type: objectTypeCode(objectType), name: objectName };
      if (line !== undefined) {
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
            nav.openLocalFile(local.path, line);
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      const result = await requestInspectorOpenSource(client, {
        workspaceId,
        viewId: current.viewId,
        object,
        method,
        part,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (result?.path) {
        nav.openLocalFile(result.path, line);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message =
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник SAP.";
      if (nav.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setError(message);
      }
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
        setBusy(false);
      }
    }
  };

  const navigateObject = async (type: "CLAS" | "INTF", name: string) => {
    if (busy) return;
    const controller = trackRequest();
    setBusy(true);
    setError("");
    try {
      const overview = current.viewId
        ? await client.request(
            "sap.view.classOverview",
            { viewId: current.viewId, name },
            {
              signal: controller.signal,
              timeoutMs: 60_000,
              caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
            },
          )
        : await client.request(
            "sap.classOverview",
            { workspaceId, name },
            {
              signal: controller.signal,
              timeoutMs: 60_000,
              caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
            },
          );
      if (controller.signal.aborted) return;
      const resolvedType = overview?.objectType ? objectTypeCode(overview.objectType) : type;
      setStack((previous) => [...previous, current].slice(-8));
      setCurrent({
        viewKind: "class",
        ...(current.viewId ? { viewId: current.viewId } : {}),
        objectType: resolvedType,
        objectName: name,
        ...(overview ? { overview } : {}),
      });
      setTab("overview");
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message =
        cause instanceof Error && cause.message ? cause.message : "Не удалось прочитать класс SAP.";
      if (nav.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setError(message);
      }
    } finally {
      if (requestController.current === controller) {
        requestController.current = null;
        setBusy(false);
      }
    }
  };

  const openUnit = () =>
    navigate({
      viewKind: "unit",
      ...(current.viewId ? { viewId: current.viewId } : {}),
      objectType,
      objectName,
    });

  const classView = current.viewKind === "class";
  const breadcrumbOffset = stack.length > 3 ? stack.length - 2 : 0;
  const visibleBreadcrumbs = stack.slice(breadcrumbOffset);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      <div className="flex shrink-0 min-w-0 flex-wrap items-center gap-2.5 border-border/60 border-b bg-muted/20 px-5 py-2.5">
        {stack.length > 0 ? (
          <SapIconButton icon={ArrowLeftIcon} label="Назад" onClick={goBack} size="icon-sm" />
        ) : null}

        <nav aria-label="История навигации" className="flex min-w-0 items-center gap-1 text-xs">
          {breadcrumbOffset > 0 ? (
            <>
              <span className="text-muted-foreground/70">…</span>
              <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
            </>
          ) : null}
          {visibleBreadcrumbs.map((entry, idx) => {
            const targetIndex = breadcrumbOffset + idx;
            const label = inspectorBreadcrumbLabel(entry);
            return (
              <span className="flex min-w-0 items-center gap-1" key={`${targetIndex}:${label}`}>
                <SapTooltip label={label}>
                  <button
                    className="max-w-36 cursor-pointer truncate rounded px-1 py-0.5 font-mono text-2xs text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => goToBreadcrumb(targetIndex)}
                    type="button"
                  >
                    {label}
                  </button>
                </SapTooltip>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground/60"
                />
              </span>
            );
          })}
          <div className="flex min-w-0 items-center gap-1.5">
            <SapObjectIcon type={objectType} />
            <span className="min-w-0 truncate font-mono font-medium text-foreground text-xs">
              {objectName}
            </span>
          </div>
        </nav>

        {classView ? (
          <SapTabs
            ariaLabel="Вид инспектора SAP"
            items={[
              { id: "overview", label: "Структура" },
              { id: "where", label: "Где используется" },
            ]}
            onValueChange={(id) => setTab(id === "where" ? "where" : "overview")}
            size="sm"
            value={tab}
          />
        ) : (
          <SapBadge size="sm" variant="outline">
            {viewKindLabels[current.viewKind] ?? current.viewKind}
          </SapBadge>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {objectType === "CLAS" && current.viewKind !== "unit" ? (
            <SapButton disabled={busy} onClick={openUnit} size="xs" variant="ghost">
              ABAP Unit
            </SapButton>
          ) : null}
          {current.viewKind !== "fm" ? (
            <SapButton
              disabled={busy}
              onClick={() => void openSource()}
              size="xs"
              variant="outline"
            >
              Открыть код
            </SapButton>
          ) : null}
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить представление"
            onClick={() => {
              setError("");
              setReloadToken((token) => token + 1);
            }}
            size="icon-sm"
          />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4">
        {error ? (
          <SapAlert title="Действие не выполнено" tone="danger">
            {error}
          </SapAlert>
        ) : null}

        {classView && tab === "overview" ? (
          <ClassOverviewPane
            client={client}
            document={current}
            key={`${workspaceId}:${objectType}:${objectName}`}
            onNavigateObject={(type, name) => void navigateObject(type, name)}
            onOpenSource={(target) => void openSource(target)}
            onOpenUnit={openUnit}
            onSendToChat={(text) => nav.insertChatReference(text)}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        ) : classView || current.viewKind === "whereUsed" ? (
          <WhereUsedPane
            client={client}
            document={current}
            key={`${workspaceId}:${objectType}:${objectName}`}
            onOpenLocalFile={(relativePath, line) => nav.openLocalFile(relativePath, line)}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        ) : current.viewKind === "unit" ? (
          <AbapUnitPane
            client={client}
            document={current}
            key={`${workspaceId}:${objectType}:${objectName}`}
            onOpenSource={(target) => void openSource(target)}
            onSendToChat={(text) => nav.insertChatReference(text)}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        ) : (
          <FmDiagnosticsPane
            client={client}
            document={current}
            key={`${workspaceId}:${current.functionName ?? objectName}`}
            nav={nav}
            reloadToken={reloadToken}
            workspaceId={workspaceId}
          />
        )}
      </div>
    </div>
  );
}
