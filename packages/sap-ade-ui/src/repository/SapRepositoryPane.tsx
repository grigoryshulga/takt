import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapRepositoryPaneProps } from "../core/laneContracts";
import type { SourceGroup } from "../core/models";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import {
  SapReadProfileSwitcher,
  useAvailableReadProfiles,
} from "../core/ui/SapReadProfileSwitcher";
import { SapTabs } from "../core/ui/SapTabs";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useScopedBanner } from "../core/ui/useScopedBanner";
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
const targetKey = (t: { readonly type: string; readonly name: string } | null) =>
  t ? `${t.type}:${t.name}` : "";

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
    (s) => selectWorkspaceSlice(s, workspaceId)?.repositoryState.readProfileId ?? null,
  );
  const [mode, setMode] = useState<RepositoryMode>(
    () => useSapStore.getState().byWorkspaceId[workspaceId]?.repositoryState.mode ?? "search",
  );
  const [selected, setSelected] = useState<RepoEntry | null>(null);
  const [inspectTarget, setInspectTarget] = useState(inspectObject ?? null);
  const [worktreePackages, setWorktreePackages] = useState<readonly string[]>([]);
  const errorBanner = useScopedBanner(`${workspaceId}\0${mode}`);
  const [openingSourceKey, setOpeningSourceKey] = useState<string | null>(null);
  const availableProfiles = useAvailableReadProfiles(client, workspaceId);
  const sourceCtrl = useRef<AbortController | null>(null);
  const readProfileId =
    storedReadProfileId && storedReadProfileId !== workspace?.profile.id
      ? storedReadProfileId
      : null;
  const activeProfile =
    (readProfileId ? availableProfiles.find((p) => p.id === readProfileId) : undefined) ??
    workspace?.profile;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound worktree packages to prefill code search
  useEffect(() => {
    if (!workspace) return;
    const c = new AbortController();
    void client
      .request("sap.workspacePackages", { workspaceId }, { signal: c.signal })
      .then((res) => {
        if (c.signal.aborted) return;
        const pkgs = Array.isArray(res?.groups)
          ? res.groups
              .map((g) => (typeof g?.name === "string" ? g.name.trim().toUpperCase() : ""))
              .filter(Boolean)
          : [];
        setWorktreePackages(Array.from(new Set(pkgs)).slice(0, 10));
      })
      .catch(() => {});
    return () => c.abort();
  }, [client, workspace, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight source open on unmount
  useEffect(
    () => () => {
      sourceCtrl.current?.abort();
      sourceCtrl.current = null;
    },
    [],
  );

  const openSource = async (type: string, name: string, line?: number, sourceKey?: string) => {
    if (sourceCtrl.current) return;
    const c = new AbortController();
    sourceCtrl.current = c;
    setOpeningSourceKey(sourceKey ?? `${type}:${name}`);
    errorBanner.set("");
    try {
      await openRepositoryObjectSource(client, workspaceId, { type, name }, nav, c.signal, {
        ...(line !== undefined ? { line } : {}),
        ...(readProfileId ? { profileId: readProfileId } : {}),
      });
    } catch (cause) {
      if (c.signal.aborted) return;
      const body =
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник SAP в редакторе.";
      if (nav.notify) nav.notify({ title: "Действие не выполнено", body, tone: "error" });
      else errorBanner.set(body);
    } finally {
      if (sourceCtrl.current === c) {
        sourceCtrl.current = null;
        setOpeningSourceKey(null);
      }
    }
  };

  const openEntry = (entry: RepoEntry) => {
    setSelected(entry);
    if (isDdicDefinitionObject(entry)) {
      nav.openObjectDefinition({
        type: isStructureObject(entry) ? "STRU" : entry.type,
        name: entry.name,
        ...(readProfileId ? { profileId: readProfileId } : {}),
      });
    } else if (canViewDefinition(entry)) setInspectTarget({ type: entry.type, name: entry.name });
    else if (isSourceObject(entry)) void openSource(entry.type, entry.name);
  };

  if (inspectTarget) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
        <ObjectDefinitionView
          client={client}
          key={targetKey(inspectTarget)}
          nav={nav}
          onClose={() => setInspectTarget(null)}
          onNavigateObject={(next) =>
            nav.openObjectDefinition({
              ...next,
              ...(readProfileId ? { profileId: readProfileId } : {}),
            })
          }
          onOpenTable={(tableName) =>
            nav.openTable({ tableName, ...(readProfileId ? { profileId: readProfileId } : {}) })
          }
          profile={activeProfile}
          profileId={readProfileId}
          target={inspectTarget}
          workspaceId={workspaceId}
        />
      </div>
    );
  }

  const suggestions = Array.from(
    new Set([
      ...worktreePackages,
      ...(selected?.packageName ? [selected.packageName] : []),
      ...(selected?.type === "DEVC" && selected.name ? [selected.name] : []),
    ]),
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground">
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
            onValueChange={(id) => {
              const next = id as RepositoryMode;
              setMode(next);
              useSapStore.getState().patchRepositoryState(workspaceId, { mode: next });
            }}
            size="sm"
            value={mode}
          />
        </div>
        <SapReadProfileSwitcher
          boundProfile={workspace?.profile ?? null}
          onChange={(next) =>
            useSapStore.getState().patchRepositoryState(workspaceId, { readProfileId: next })
          }
          profiles={availableProfiles}
          readProfileId={readProfileId}
        />
      </div>
      {errorBanner.value ? (
        <div className="shrink-0 px-3.5 pt-2.5">
          <SapAlert
            onDismiss={errorBanner.clear}
            size="compact"
            title="Действие не выполнено"
            tone="danger"
          >
            {errorBanner.value}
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
            readProfileId={readProfileId}
            selectedKey={selected ? `${selected.type}:${selected.name}` : ""}
            workspaceId={workspaceId}
          />
        ) : (
          <RepositoryCodeSearchTab
            client={client}
            defaultPackages={worktreePackages}
            nav={nav}
            onOpenSourceInEditor={(g: SourceGroup, line?: number) =>
              openSource(g.objectType, g.objectName, line, g.key)
            }
            openingSourceKey={openingSourceKey}
            readProfileId={readProfileId}
            suggestedPackages={suggestions}
            workspaceId={workspaceId}
          />
        )}
      </div>
    </div>
  );
}
