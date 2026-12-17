import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapRepositoryPaneProps } from "../core/laneContracts";
import type { SourceGroup } from "../core/models";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapButton } from "../core/ui/SapButton";
import {
  SapReadProfileSwitcher,
  useAvailableReadProfiles,
} from "../core/ui/SapReadProfileSwitcher";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { ObjectDefinitionView } from "./ObjectDefinitionView";
import { RepositoryCodeSearchTab } from "./RepositoryCodeSearchTab";
import { RepositorySearchTab, openRepositoryObjectSource } from "./RepositorySearchTab";
import {
  canViewDefinition,
  isDdicDefinitionObject,
  isSourceObject,
  isStructureObject,
  type RepoEntry,
} from "./repositoryModel";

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
  const storedReadProfileId = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.repositoryState.readProfileId ?? null,
  );
  const [mode, setMode] = useState<RepositoryMode>(
    () => useSapStore.getState().byWorkspaceId[workspaceId]?.repositoryState.mode ?? "search",
  );
  const [selected, setSelected] = useState<RepoEntry | null>(null);
  const [inspectTarget, setInspectTarget] = useState<{
    readonly type: string;
    readonly name: string;
  } | null>(inspectObject ?? null);
  const [worktreePackages, setWorktreePackages] = useState<readonly string[]>([]);
  const errorBanner = useScopedBanner(`${workspaceId}\0${mode}`);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const [openingSourceKey, setOpeningSourceKey] = useState<string | null>(null);
  const availableProfiles = useAvailableReadProfiles(client, workspaceId);
  const sourceController = useRef<AbortController | null>(null);
  const sourcePending = useRef(false);

  const effectiveReadProfileId =
    storedReadProfileId && storedReadProfileId !== workspace?.profile.id
      ? storedReadProfileId
      : null;
  const activeProfile =
    (effectiveReadProfileId
      ? availableProfiles.find((item) => item.id === effectiveReadProfileId)
      : undefined) ?? workspace?.profile;

  const changeMode = (nextMode: RepositoryMode) => {
    setMode(nextMode);
    useSapStore.getState().patchRepositoryState(workspaceId, { mode: nextMode });
  };

  const changeReadProfile = (nextProfileId: string | null) => {
    useSapStore.getState().patchRepositoryState(workspaceId, { readProfileId: nextProfileId });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound worktree packages to prefill code search by default
  useEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    void client
      .request("sap.workspacePackages", { workspaceId }, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const fromGroups = Array.isArray(result?.groups)
          ? result.groups
              .map((group) =>
                typeof group?.name === "string" ? group.name.trim().toUpperCase() : "",
              )
              .filter(Boolean)
          : [];
        const unique = Array.from(new Set(fromGroups)).slice(0, 10);
        setWorktreePackages(unique);
      })
      .catch(() => {
        // Non-fatal: code search still works with manual packages.
      });
    return () => controller.abort();
  }, [client, workspace, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP source open when the repository pane unmounts
  useEffect(
    () => () => {
      sourceController.current?.abort();
      sourceController.current = null;
      sourcePending.current = false;
    },
    [],
  );

  const openSource = async (
    objectType: string,
    objectName: string,
    line?: number | undefined,
    sourceKey?: string | undefined,
  ) => {
    if (sourcePending.current) return;
    sourceController.current?.abort();
    const controller = new AbortController();
    sourceController.current = controller;
    sourcePending.current = true;
    setOpeningSourceKey(sourceKey ?? `${objectType}:${objectName}`);
    setError("");
    try {
      await openRepositoryObjectSource(
        client,
        workspaceId,
        { type: objectType, name: objectName },
        nav,
        controller.signal,
        {
          ...(line !== undefined ? { line } : {}),
          ...(effectiveReadProfileId ? { profileId: effectiveReadProfileId } : {}),
        },
      );
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message =
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник SAP в редакторе.";
      if (nav.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setError(message);
      }
    } finally {
      if (sourceController.current === controller) {
        sourceController.current = null;
        sourcePending.current = false;
        setOpeningSourceKey(null);
      }
    }
  };

  const openSourceInEditor = (group: SourceGroup, line?: number | undefined) =>
    openSource(group.objectType, group.objectName, line, group.key);

  const openEntry = (entry: RepoEntry) => {
    setSelected(entry);
    if (isDdicDefinitionObject(entry)) {
      nav.openObjectDefinition({
        type: isStructureObject(entry) ? "STRU" : entry.type,
        name: entry.name,
        ...(effectiveReadProfileId ? { profileId: effectiveReadProfileId } : {}),
      });
      return;
    }
    if (canViewDefinition(entry)) {
      setInspectTarget({ type: entry.type, name: entry.name });
      return;
    }
    if (isSourceObject(entry)) void openSource(entry.type, entry.name);
  };

  const suggestions = Array.from(
    new Set([
      ...worktreePackages,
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
          nav={nav}
          onClose={() => setInspectTarget(null)}
          onNavigateObject={(next) =>
            nav.openObjectDefinition({
              ...next,
              ...(effectiveReadProfileId ? { profileId: effectiveReadProfileId } : {}),
            })
          }
          onOpenTable={(tableName) =>
            nav.openTable({
              tableName,
              ...(effectiveReadProfileId ? { profileId: effectiveReadProfileId } : {}),
            })
          }
          profile={activeProfile}
          profileId={effectiveReadProfileId}
          target={inspectTarget}
          workspaceId={workspaceId}
        />
      ) : (
        <>
          <div
            className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2 overflow-hidden")}
            data-surface-subheader
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {nav.goBack ? (
                <SapButton
                  className="shrink-0 px-1.5"
                  data-slot="sap-repository-back-button"
                  onClick={() => nav.goBack?.()}
                  size="xs"
                  variant="ghost"
                >
                  <ArrowLeftIcon aria-hidden className="size-3.5" />
                  <span>Назад</span>
                </SapButton>
              ) : null}
              <SapTabs
                ariaLabel="Репозиторий SAP"
                className="min-w-0"
                items={modeTabs}
                onValueChange={(id) => changeMode(id as RepositoryMode)}
                size="sm"
                value={mode}
              />
            </div>
            <SapReadProfileSwitcher
              boundProfile={workspace?.profile ?? null}
              onChange={(nextProfileId) => changeReadProfile(nextProfileId)}
              profiles={availableProfiles}
              readProfileId={effectiveReadProfileId}
            />
          </div>

          {error ? (
            <div className="shrink-0 px-3.5 pt-2.5">
              <SapAlert
                onDismiss={errorBanner.clear}
                size="compact"
                title="Действие не выполнено"
                tone="danger"
              >
                {error}
              </SapAlert>
            </div>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-3.5">
            {mode === "search" ? (
              <RepositorySearchTab
                client={client}
                initialQuery={initialQuery ?? ""}
                nav={nav}
                onOpen={openEntry}
                onSelect={setSelected}
                {...(activeProfile ? { profile: activeProfile } : {})}
                readProfileId={effectiveReadProfileId}
                selectedKey={selected ? `${selected.type}:${selected.name}` : ""}
                workspaceId={workspaceId}
              />
            ) : (
              <RepositoryCodeSearchTab
                client={client}
                defaultPackages={worktreePackages}
                nav={nav}
                onOpenSourceInEditor={openSourceInEditor}
                openingSourceKey={openingSourceKey}
                readProfileId={effectiveReadProfileId}
                suggestedPackages={suggestions}
                workspaceId={workspaceId}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
