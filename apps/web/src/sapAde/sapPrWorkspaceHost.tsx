/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SapAgentActionEvent } from "@sap-ade/ui/agent-bridge";
import {
  createSapApiClient,
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import { useSapClient } from "@sap-ade/ui/client";
import { useOptionalSapHost, useSapHost } from "@sap-ade/ui/host";
import type { SapLaneNavigation, SapUiNotification } from "@sap-ade/ui/lane-contracts";
import { SapPrWorkspace, type SapPrWorkspaceTab } from "@sap-ade/ui/pr";
import { selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider } from "@sap-ade/ui/ui";
import { TransportDetailPane } from "@sap-ade/ui/worktree";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { useRenderedAppearance } from "../hooks/useTheme";
import { DIFF_THEME_NAMES, useDiffThemeName } from "../lib/diffRendering";
import { useRightPanelStore } from "../rightPanelStore";
import { useThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import type { SapPrWorkspaceRendererProps } from "./prRendererBoundary";
import { findSapBindingByWorktreePath } from "./sapBindingsStore";
import { dispatchSapActionToAgent } from "./sapChatBridge";
import {
  dispatchSapLink,
  parseSapUri,
  resolveSapProfileOverride,
  type SapLinkDispatchContext,
} from "./sapLinks";
import { openSapPrAtcFinding } from "./sapPrActions";
import {
  createSapLinkDispatchContext,
  notifySap,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
  readSapWorkspaceId,
  useSapActiveWorkspaceId,
  useSapAdeConnection,
} from "./sapRuntime";
import { bindSapWorkspaceThread, readSapBoundThreadRef } from "./sapViewRightPanelBridge";

function mapInitialTab(tab: SapPrWorkspaceRendererProps["initialTab"]): SapPrWorkspaceTab {
  if (tab === "summary" || tab === "code" || tab === "commits") return tab;
  return "code";
}

interface PrScopedClientContext {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly worktreePath?: string | undefined;
}

const PR_CHECK_METHODS = new Set([
  "sap.unit.run",
  "sap.atc.check",
  "sap.atc.variants",
  "sap.pr.postAtcRerun",
  "sap.pr.recheck",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wrapPrScopedClient(client: SapApiClient, scope: PrScopedClientContext): SapApiClient {
  if (!scope.workspaceId && !scope.profileId && !scope.worktreePath) return client;
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return (method: string, params?: unknown, options?: Record<string, unknown>) => {
        if (!PR_CHECK_METHODS.has(method)) {
          return (target.request as (...args: unknown[]) => unknown)(method, params, options);
        }
        const nextParams: Record<string, unknown> = isPlainRecord(params) ? { ...params } : {};
        const hasProfile =
          typeof nextParams.profileId === "string" && nextParams.profileId.trim().length > 0;
        const hasWorkspace =
          typeof nextParams.workspaceId === "string" && nextParams.workspaceId.trim().length > 0;
        if (method === "sap.unit.run") {
          if (scope.profileId && !hasProfile) {
            // Route read-only ABAP Unit through PR profileId so cross-thread/page runs do not require focused worktree.
            nextParams.workspaceId = "";
            nextParams.profileId = scope.profileId;
          } else if (scope.workspaceId && !hasWorkspace) {
            nextParams.workspaceId = scope.workspaceId;
          }
        } else {
          if (scope.profileId && !hasProfile) nextParams.profileId = scope.profileId;
          if (scope.workspaceId && !hasWorkspace) nextParams.workspaceId = scope.workspaceId;
          if (
            (method === "sap.pr.postAtcRerun" || method === "sap.pr.recheck") &&
            scope.worktreePath &&
            !(
              typeof nextParams.workspaceRoot === "string" &&
              nextParams.workspaceRoot.trim().length > 0
            )
          ) {
            nextParams.workspaceRoot = scope.worktreePath;
          }
        }
        let nextOptions = options;
        if (scope.workspaceId && isPlainRecord(options) && isPlainRecord(options.caller)) {
          nextOptions = {
            ...options,
            caller: { ...options.caller, workspaceId: scope.workspaceId },
          };
        }
        return (target.request as (...args: unknown[]) => unknown)(method, nextParams, nextOptions);
      };
    },
  });
}

interface EmbeddedPrTransportDetailProps {
  readonly environmentId: EnvironmentId;
  readonly prNumber: number;
  readonly trkorr: string;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly threadRef: ScopedThreadRef | null;
  readonly connection: SapConnectionConfig;
  readonly createClient?: ((connection: SapConnectionConfig) => SapApiClient) | undefined;
  readonly readConnection: SapLinkDispatchContext["readConnection"];
  readonly readActiveWorkspaceId: SapLinkDispatchContext["readActiveWorkspaceId"];
  readonly readWorkspaceId: SapLinkDispatchContext["readWorkspaceId"];
  readonly notify: SapLinkDispatchContext["notify"];
  readonly onClose: () => void;
  readonly onSelectTransport: (trkorr: string, profileId?: string | undefined) => void;
}

function EmbeddedPrTransportDetail({
  environmentId,
  prNumber,
  trkorr,
  workspaceId,
  profileId,
  cwd,
  threadRef,
  connection,
  createClient,
  readConnection,
  readActiveWorkspaceId,
  readWorkspaceId,
  notify,
  onClose,
  onSelectTransport,
}: EmbeddedPrTransportDetailProps) {
  const host = useSapHost();
  const pooledClient = useSapClient(connection);
  const client =
    createClient && createClient !== createSapApiClient ? createClient(connection) : pooledClient;
  const workspace = useSapStore((state) => state.byWorkspaceId[workspaceId]?.workspace ?? null);

  const makeDispatchContext = (overrideProfileId?: string | null) =>
    createSapLinkDispatchContext({
      environmentId,
      threadRef: threadRef ?? undefined,
      cwd,
      workspaceId,
      profileId: overrideProfileId?.trim() || profileId,
      readConnection,
      readActiveWorkspaceId,
      readWorkspaceId,
      notify,
      createClient,
    });

  const nav: SapLaneNavigation = {
    openDiff(payload) {
      if (threadRef) bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openDiff(workspaceId, payload);
      if (threadRef) useRightPanelStore.getState().open(threadRef, "sap");
    },
    openInspector(document) {
      if (threadRef) bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openInspector(workspaceId, {
        ...document,
        ...(profileId && !document.profileId ? { profileId } : {}),
      });
    },
    openTable(document) {
      const targetProfile = document.profileId ?? profileId;
      void dispatchSapLink(
        {
          kind: "table",
          table: document.tableName.trim().toUpperCase(),
          mode: document.mode === "struct" ? "struct" : "data",
          maxRows: document.maxRows ?? 200,
          ...(document.where ? { where: document.where } : {}),
          ...(targetProfile ? { profile: targetProfile } : {}),
        },
        makeDispatchContext(targetProfile),
      );
    },
    openHistory(target) {
      if (threadRef) bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().setHistoryTarget(workspaceId, target, profileId);
    },
    openAtc(target) {
      if (threadRef) {
        bindSapWorkspaceThread(workspaceId, threadRef);
        useSapStore.getState().openAtc(workspaceId, {
          ...target,
          ...(profileId && !target.profileId ? { profileId } : {}),
        });
        return;
      }
      notify({
        title: "SAP ADE",
        body: "Откройте связанный тред, чтобы запустить проверку ATC.",
        tone: "error",
      });
    },
    openTransport(target) {
      const nextTrkorr = target.trkorr.trim().toUpperCase();
      if (!nextTrkorr) return;
      onSelectTransport(nextTrkorr, target.profileId?.trim() || profileId);
    },
    openObjectDefinition(target) {
      const targetProfile = target.profileId ?? profileId;
      void dispatchSapLink(
        {
          kind: "object",
          objectType: target.type.trim().toUpperCase(),
          objectName: target.name.trim(),
          view: "definition",
          ...(targetProfile ? { profile: targetProfile } : {}),
        },
        makeDispatchContext(targetProfile),
      );
    },
    openWorktreeTab(tab, filterObject, opts) {
      useSapStore.getState().navigateWorktreeTab(workspaceId, tab, filterObject ?? "", opts);
      if (threadRef) useRightPanelStore.getState().open(threadRef, "sap");
    },
    openPullRequests(filter) {
      host.navigation.openPullRequests?.(filter);
    },
    openOperations() {
      host.navigation.openSettings?.();
    },
    openRepository(initialQuery) {
      useSapStore.getState().navigateRepository(workspaceId, {
        ...(initialQuery !== undefined ? { query: initialQuery } : {}),
        ...(profileId ? { readProfileId: profileId } : {}),
      });
      if (threadRef) useRightPanelStore.getState().open(threadRef, "sap");
    },
    openLocalFile(relativePath, line) {
      if (threadRef) useRightPanelStore.getState().openFile(threadRef, relativePath, line);
    },
    openSettings(opts) {
      host.navigation.openSettings?.(opts);
    },
    openThread(targetThreadId) {
      host.navigation.openThread?.(targetThreadId, environmentId);
    },
    insertChatReference(text) {
      host.agent.insertComposerText?.(text);
    },
    notify,
    requestMaximize(maximized) {
      if (threadRef) useRightPanelStore.getState().setMaximized(threadRef, maximized);
    },
    async refreshShellMetrics() {
      await useSapStore
        .getState()
        .loadWorkspaceContext(client, workspaceId, {
          ...(cwd ? { workspaceRoot: cwd } : {}),
          ...(threadRef?.threadId ? { threadId: threadRef.threadId } : {}),
        })
        .catch(() => {});
    },
  };

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-slot="sap-pr-transport-detail"
    >
      <header className="flex h-9 min-w-0 shrink-0 flex-nowrap items-center gap-2 border-border/60 border-b bg-background px-3">
        <Button
          data-slot="sap-pr-transport-back"
          onClick={onClose}
          size="xs"
          type="button"
          variant="ghost"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          <span>{`PR #${prNumber}`}</span>
        </Button>
        <span aria-hidden className="text-border">
          /
        </span>
        <span className="truncate font-mono text-xs text-muted-foreground">
          {`Транспорт ${trkorr}`}
        </span>
      </header>
      <TransportDetailPane
        client={client}
        nav={nav}
        onClose={onClose}
        profileId={profileId}
        trkorr={trkorr}
        workspace={workspace}
        workspaceId={workspaceId}
      />
    </div>
  );
}

export function SapPrWorkspaceHost({
  environmentId,
  resolvedReference,
  threadRef = null,
  context,
  initialTab,
  onTabChange,
  onBack,
  onSelectPullRequest,
  onActed,
}: SapPrWorkspaceRendererProps) {
  const outerHost = useOptionalSapHost();
  const resolvedAppearance = useRenderedAppearance();
  const activeDiffThemeName = useDiffThemeName(resolvedAppearance);
  const codeThemes = {
    light: resolvedAppearance === "light" ? activeDiffThemeName : DIFF_THEME_NAMES.light,
    dark: resolvedAppearance === "dark" ? activeDiffThemeName : DIFF_THEME_NAMES.dark,
  };
  const isEmbeddedPageMode = context === "page" || threadRef === null;
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId) ?? undefined;
  const sapPr = useSapStore((state) =>
    selectSapPrByNumber(state, resolvedReference.number, {
      environmentId,
      repository: resolvedReference.repository,
    }),
  );
  const prWorkspaceId = sapPr?.workspaceId?.trim() || undefined;
  const prProfileId = sapPr?.profileId?.trim() || undefined;
  const prWorktreePath = sapPr?.worktreePath?.trim() || undefined;
  const prBoundWorkspaceId = prWorktreePath
    ? (findSapBindingByWorktreePath(environmentId, prWorktreePath)?.workspaceId ?? undefined)
    : undefined;
  const prOwnedWorkspaceId = prWorkspaceId ?? prBoundWorkspaceId;
  const effectiveWorkspaceId = prOwnedWorkspaceId ?? activeWorkspaceId ?? undefined;
  const ownerThreadId = sapPr?.ownerThreadId?.trim() || undefined;
  const boundThreadRef = effectiveWorkspaceId ? readSapBoundThreadRef(effectiveWorkspaceId) : null;
  const effectiveThreadRef: ScopedThreadRef | null =
    threadRef ??
    (ownerThreadId
      ? scopeThreadRef(environmentId, ThreadId.make(ownerThreadId))
      : boundThreadRef && boundThreadRef.environmentId === environmentId
        ? boundThreadRef
        : null);
  const threadShell = useThreadShell(effectiveThreadRef);
  const prCwd = prWorktreePath ?? threadShell?.worktreePath ?? undefined;
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const prScopeKey = `${environmentId}:${resolvedReference.repository}#${resolvedReference.number}`;
  const [activeTransportState, setActiveTransportState] = useState<{
    readonly scopeKey: string;
    readonly trkorr: string;
    readonly workspaceId: string;
    readonly profileId?: string | undefined;
  } | null>(null);
  const activeTransport =
    activeTransportState?.scopeKey === prScopeKey ? activeTransportState : null;

  const readConnection: SapLinkDispatchContext["readConnection"] = (envId) =>
    outerHost?.environment.readConnection?.(envId) ?? readSapAdeConnection(envId);
  const readActiveWorkspace: SapLinkDispatchContext["readActiveWorkspaceId"] = (envId) =>
    outerHost?.environment.readActiveWorkspaceId?.(envId) ?? readSapActiveWorkspaceId(envId);
  const readWorkspace: SapLinkDispatchContext["readWorkspaceId"] = (conn, workspaceRoot, tid) =>
    outerHost?.environment.readWorkspaceId?.(conn, workspaceRoot, tid) ??
    readSapWorkspaceId(conn, workspaceRoot, tid);
  const notify: SapLinkDispatchContext["notify"] = (notification: SapUiNotification) => {
    (outerHost?.navigation.notify ?? notifySap)(notification);
  };
  const createClient = outerHost?.environment.createClient;
  const atomConnection = useSapAdeConnection(environmentId);
  const resolvedConnection = atomConnection ?? readConnection(environmentId);

  const dispatchAction = async (event: SapAgentActionEvent) => {
    if (!effectiveThreadRef) {
      return {
        status: "empty" as const,
        text: "",
        reason: "Связанный тред не найден.",
      };
    }
    return dispatchSapActionToAgent(effectiveThreadRef, event, {
      workspaceId: effectiveWorkspaceId ?? null,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: effectiveThreadRef.environmentId, input }),
    });
  };

  const openEmbeddedTransport = async (trkorr: string, requestedProfile?: string) => {
    const connection = readConnection(environmentId);
    if (!connection) {
      notify({
        title: "SAP ADE",
        body: "Подключение к серверу SAP ADE недоступно.",
        tone: "error",
      });
      return;
    }
    let targetWorkspaceId =
      prWorkspaceId ??
      (prCwd
        ? (findSapBindingByWorktreePath(environmentId, prCwd)?.workspaceId ?? undefined)
        : undefined);
    if (!targetWorkspaceId && prCwd) {
      targetWorkspaceId =
        (await readWorkspace(connection, prCwd, effectiveThreadRef?.threadId)) ?? undefined;
    }
    if (!targetWorkspaceId) {
      notify({
        title: "SAP ADE",
        body: "Не удалось определить SAP workspace для этого PR. Дождитесь загрузки PR или откройте связанный worktree.",
        tone: "error",
      });
      return;
    }
    const client = (createClient ?? createSapApiClient)(connection);
    const resolved = await resolveSapProfileOverride(
      client,
      environmentId,
      targetWorkspaceId,
      requestedProfile,
    );
    if (!resolved.ok) {
      notify({ title: "SAP ADE", body: resolved.message, tone: "error" });
      return;
    }
    setActiveTransportState({
      scopeKey: prScopeKey,
      trkorr,
      workspaceId: targetWorkspaceId,
      ...(resolved.profileId ? { profileId: resolved.profileId } : {}),
    });
  };

  const openLink = async (href: string) => {
    const parsed = parseSapUri(href);
    if (!parsed) return;
    if (parsed.kind === "transport" && isEmbeddedPageMode) {
      await openEmbeddedTransport(parsed.trkorr, parsed.profile ?? prProfileId);
      return;
    }
    const targetWorkspaceId = prWorkspaceId ?? effectiveWorkspaceId;
    if (!sapPr && !targetWorkspaceId && !prCwd) {
      notify({
        title: "SAP ADE",
        body: "Не удалось определить SAP workspace для этого PR. Дождитесь загрузки PR или откройте связанный worktree.",
        tone: "error",
      });
      return;
    }
    const linkContext = createSapLinkDispatchContext({
      environmentId,
      threadRef: effectiveThreadRef ?? undefined,
      cwd: prCwd,
      workspaceId: targetWorkspaceId,
      profileId: prProfileId,
      readConnection,
      readActiveWorkspaceId: readActiveWorkspace,
      readWorkspaceId: readWorkspace,
      notify,
      createClient,
    });
    await dispatchSapLink(parsed, linkContext);
  };

  const prHostEnvironment = {
    readConnection: (envId: string) => {
      const conn = readConnection(envId as EnvironmentId);
      if (!conn || envId !== environmentId) return conn;
      return {
        ...conn,
        getFocusedWorkspaceId: () => prOwnedWorkspaceId ?? conn.getFocusedWorkspaceId?.() ?? null,
        getFocusedThreadId: () =>
          ownerThreadId ?? effectiveThreadRef?.threadId ?? conn.getFocusedThreadId?.() ?? null,
      };
    },
    readActiveWorkspaceId: (envId: string) =>
      envId === environmentId && prOwnedWorkspaceId
        ? prOwnedWorkspaceId
        : readActiveWorkspace(envId as EnvironmentId),
    createClient: (conn: SapConnectionConfig) =>
      wrapPrScopedClient((createClient ?? createSapApiClient)(conn), {
        workspaceId: prOwnedWorkspaceId,
        profileId: prProfileId,
        worktreePath: prWorktreePath,
      }),
  };

  return (
    <T3SapHostProvider
      agent={{ dispatchAction }}
      availability="enabled"
      environment={prHostEnvironment}
      environmentId={environmentId}
      navigation={{ openLink }}
      reuseIfPresent
      threadRef={effectiveThreadRef}
    >
      <SapCodeThemeProvider value={codeThemes}>
        {activeTransport && resolvedConnection ? (
          <EmbeddedPrTransportDetail
            connection={resolvedConnection}
            createClient={createClient}
            cwd={prCwd}
            environmentId={environmentId}
            notify={notify}
            onClose={() => setActiveTransportState(null)}
            onSelectTransport={(nextTrkorr, nextProfileId) =>
              setActiveTransportState({
                scopeKey: prScopeKey,
                trkorr: nextTrkorr,
                workspaceId: activeTransport.workspaceId,
                ...(nextProfileId ? { profileId: nextProfileId } : {}),
              })
            }
            prNumber={resolvedReference.number}
            profileId={activeTransport.profileId}
            readActiveWorkspaceId={readActiveWorkspace}
            readConnection={readConnection}
            readWorkspaceId={readWorkspace}
            threadRef={effectiveThreadRef}
            trkorr={activeTransport.trkorr}
            workspaceId={activeTransport.workspaceId}
          />
        ) : null}
        <div className={activeTransport ? "hidden" : "flex h-full min-h-0 min-w-0 flex-1 flex-col"}>
          <SapPrWorkspace
            autoRunChecks
            environmentId={environmentId}
            initialTab={mapInitialTab(initialTab)}
            key={prScopeKey}
            onActed={(action) => {
              if (action === "close") {
                onActed?.("close", "done");
              } else {
                // Async sap.pr.merge only starts StartMerge; refresh without forcing state: "merged".
                onActed?.();
              }
            }}
            onBack={onBack}
            onOpenAtcFinding={
              effectiveWorkspaceId
                ? (finding) => {
                    void openSapPrAtcFinding({
                      environmentId,
                      workspaceId: effectiveWorkspaceId,
                      profileId: sapPr?.profileId,
                      finding,
                      threadRef: effectiveThreadRef,
                    });
                  }
                : undefined
            }
            onOpenParentPr={
              onSelectPullRequest
                ? (parentPrNumber) => {
                    onSelectPullRequest({
                      projectId: resolvedReference.projectId,
                      host: resolvedReference.host,
                      repository: resolvedReference.repository,
                      number: parentPrNumber,
                    });
                  }
                : undefined
            }
            onTabChange={(tab) => {
              if (tab === "summary" || tab === "code" || tab === "commits") {
                onTabChange?.(tab);
              }
            }}
            prNumber={resolvedReference.number}
            reference={resolvedReference}
            repository={resolvedReference.repository}
            threadId={effectiveThreadRef?.threadId}
            workspaceId={effectiveWorkspaceId}
          />
        </div>
      </SapCodeThemeProvider>
    </T3SapHostProvider>
  );
}
