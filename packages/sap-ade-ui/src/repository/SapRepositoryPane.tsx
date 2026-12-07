import { useEffect, useRef, useState } from "react";
import type { SapRepositoryPaneProps } from "../core/laneContracts";
import { objectTypeCode, type SourceGroup } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapTabs } from "../core/ui/SapTabs";
import { ObjectActionsFooter } from "./ObjectActionsFooter";
import { ObjectDefinitionView } from "./ObjectDefinitionView";
import { RepositoryCodeSearchTab } from "./RepositoryCodeSearchTab";
import { RepositoryReferenceBox } from "./RepositoryReferenceBox";
import { RepositorySearchTab } from "./RepositorySearchTab";
import { canViewDefinition, isSourceObject, type RepoEntry } from "./repositoryModel";

type RepositoryMode = "search" | "code";

const modeTabs = [
  { id: "search", label: "Поиск объектов" },
  { id: "code", label: "Поиск по коду" },
];

function targetKey(target: { readonly type: string; readonly name: string } | null): string {
  return target ? `${target.type}:${target.name}` : "";
}

export function SapRepositoryPane(props: SapRepositoryPaneProps) {
  return (
    <RepositorySession
      key={`${props.workspaceId}|${targetKey(props.inspectObject ?? null)}|${props.initialQuery ?? ""}`}
      {...props}
    />
  );
}

function RepositorySession({
  workspaceId,
  workspace,
  client,
  nav,
  initialQuery,
  inspectObject,
}: SapRepositoryPaneProps) {
  const [mode, setMode] = useState<RepositoryMode>("search");
  const [selected, setSelected] = useState<RepoEntry | null>(null);
  const [inspectTarget, setInspectTarget] = useState<{
    readonly type: string;
    readonly name: string;
  } | null>(inspectObject ?? null);
  const [error, setError] = useState("");
  const sourceController = useRef<AbortController | null>(null);
  const sourcePending = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP source open when the repository pane unmounts
  useEffect(
    () => () => {
      sourceController.current?.abort();
      sourceController.current = null;
    },
    [],
  );

  const openSource = async (objectType: string, objectName: string) => {
    if (sourcePending.current) return;
    sourceController.current?.abort();
    const controller = new AbortController();
    sourceController.current = controller;
    sourcePending.current = true;
    setError("");
    try {
      await client.request(
        "sap.repository.openSource",
        { workspaceId, object: { type: objectTypeCode(objectType), name: objectName } },
        {
          signal: controller.signal,
          timeoutMs: 75_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник SAP в редакторе.",
      );
    } finally {
      if (sourceController.current === controller) {
        sourceController.current = null;
        sourcePending.current = false;
      }
    }
  };

  const openSourceInEditor = (group: SourceGroup) => openSource(group.objectType, group.objectName);

  const openEntry = (entry: RepoEntry) => {
    setSelected(entry);
    if (canViewDefinition(entry)) {
      setInspectTarget({ type: entry.type, name: entry.name });
      return;
    }
    if (isSourceObject(entry)) void openSource(entry.type, entry.name);
  };

  const suggestions = Array.from(
    new Set([
      ...(selected?.packageName ? [selected.packageName] : []),
      ...(selected?.type === "DEVC" && selected.name ? [selected.name] : []),
    ]),
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
      {inspectTarget ? (
        <ObjectDefinitionView
          client={client}
          key={targetKey(inspectTarget)}
          onClose={() => setInspectTarget(null)}
          target={inspectTarget}
          workspaceId={workspaceId}
        />
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-background px-2.5 py-1.5">
            <SapTabs
              ariaLabel="Репозиторий SAP"
              className="min-w-0 flex-1"
              items={modeTabs}
              onValueChange={(id) => setMode(id as RepositoryMode)}
              size="sm"
              value={mode}
            />
          </div>

          {error ? (
            <div className="shrink-0 px-2.5 pt-2">
              <SapAlert title="Действие не выполнено" tone="danger">
                {error}
              </SapAlert>
            </div>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2.5">
            {mode === "search" ? (
              <RepositorySearchTab
                client={client}
                initialQuery={initialQuery ?? ""}
                onOpen={openEntry}
                onSelect={setSelected}
                selectedKey={selected ? `${selected.type}:${selected.name}` : ""}
                workspaceId={workspaceId}
              />
            ) : (
              <RepositoryCodeSearchTab
                client={client}
                onOpenSourceInEditor={openSourceInEditor}
                suggestedPackages={suggestions}
                workspaceId={workspaceId}
              />
            )}
          </div>

          {selected ? (
            <div className="flex shrink-0 flex-col gap-2 border-border/60 border-t bg-card/60 p-2.5 surface-glass">
              <ObjectActionsFooter
                client={client}
                entry={selected}
                key={`${selected.type}:${selected.name}`}
                nav={nav}
                onInspect={openEntry}
                {...(workspace?.profile ? { profile: workspace.profile } : {})}
                workspaceId={workspaceId}
              />
              <RepositoryReferenceBox
                entry={selected}
                key={`ref:${selected.type}:${selected.name}`}
                onInsert={(text) => nav.insertChatReference(text)}
                {...(workspace?.profile ? { profile: workspace.profile } : {})}
              />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
