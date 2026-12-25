import { useAtomValue } from "@effect/atom-react";
import { type AnyRouter, useNavigate } from "@tanstack/react-router";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type ProjectId, type ScopedThreadRef } from "@t3tools/contracts";
import { createSapApiClient, loadDiffSnapshotPayload } from "@sap-ade/ui/api-client";
import type { DiffSnapshotPayload } from "@sap-ade/ui/models";
import { useSapStore } from "@sap-ade/ui/store";
import { SapLogoIcon } from "@sap-ade/ui/ui";
import { applySapViewOpenedEvent } from "@sap-ade/ui/views";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import {
  BlocksIcon,
  BotIcon,
  BugIcon,
  Code2Icon,
  FlaskConicalIcon,
  HistoryIcon,
  LayersIcon,
  PackageIcon,
  Settings2Icon,
  ShieldCheckIcon,
  TableIcon,
  WaypointsIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";

import { connectionAtomRuntime } from "./connection/runtime";
import { useOptionalSettingsScope } from "./components/settings/SettingsScopeContext";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/ui/sidebar";
import { useRightPanelStore, type RightPanelSurface } from "./rightPanelStore";
import { T3SapHostProvider } from "./sapAde/host/T3SapHostProvider";
import { sapSurface, type SapRightPanelSurface } from "./sapAde/rightPanelSurface";
import { subscribeSapEnvironmentEvents, useSapBindingSummary } from "./sapAde/sapBindingsStore";
import {
  createSapLinkDispatchContext,
  declaredAuthHeaders,
  declaredAuthRequest,
  extractDpopAccessToken,
  invalidateSapWorkspaceIdCache,
  notifySap,
  readRegisteredSapRouter,
  readSapActiveThreadId,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  resolveSapAuthHeaders,
  resolveSapAuthRequest,
  retainSapActiveWorkspace,
  setRegisteredSapRouter,
  useSapActiveWorkspaceId,
  useSapAdeConnection,
  useSapAdeConnections,
} from "./sapAde/sapRuntime";
import {
  bindSapWorkspaceThread,
  openSapViewRightPanelTab,
  readSapBoundWorkspaceId,
} from "./sapAde/sapViewRightPanelBridge";
import {
  isSapMarkdownHref as checkSapMarkdownHref,
  parseSapUri,
  SapMarkdownLinkChip,
} from "./sapAde/sapLinks";
import { registerSapPrWorkspaceRenderer } from "./sapAde/prRendererBoundary";
import { SapPrWorkspaceHost } from "./sapAde/sapPrWorkspaceHost";
import { startSapNotificationsWithAdapter } from "./sapAde/sapNotifications";
import { SapProfileSlot, type SapProfileContext } from "./sapAde/SapProfileSlot";
import { SapSidebarHoverRowsContent } from "./sapAde/sapSidebarBadge";
import { SapSubagentBadgeContent } from "./sapAde/sapSubagentBadge";
import { environmentAtomList, environmentIdsKey } from "./state/environmentAtomList";
import { useEnvironments, usePrimaryEnvironmentId } from "./state/environments";
import { localEnvironmentIdAtom } from "./state/primaryEnvironment";
import { environmentSession } from "./state/session";

const SapBadgeSlot = lazy(() =>
  import("./sapAdePanels").then((module) => ({ default: module.SapBadgeSlot })),
);
const SapRightPanel = lazy(() =>
  import("./sapAdePanels").then((module) => ({ default: module.SapRightPanelHost })),
);
const SapViewPanel = lazy(() =>
  import("./sapAdePanels").then((module) => ({ default: module.SapViewPanelHost })),
);

type SapAdeAvailability = "checking" | "enabled" | "disabled";

export interface SapEnvironmentSelectionInput {
  readonly explicitEnvironmentId: EnvironmentId | null;
  readonly preferredEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly availabilityByEnvironmentId: ReadonlyMap<EnvironmentId, SapAdeAvailability>;
}

export interface SapEnvironmentSelection {
  readonly environmentId: EnvironmentId | null;
  readonly availability: SapAdeAvailability;
  readonly enabledEnvironmentIds: ReadonlyArray<EnvironmentId>;
}

function isSapAdeHealthPayload(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const candidate = payload as Readonly<Record<string, unknown>>;
  return candidate.ok === true && candidate.enabled === true;
}

export async function isSapAdeHealthResponse(response: Response | null): Promise<boolean> {
  if (response === null || !response.ok) return false;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("text/html")) return false;
  const payload = await response.json().catch(() => null);
  return isSapAdeHealthPayload(payload);
}

export function selectSapEnvironment(input: SapEnvironmentSelectionInput): SapEnvironmentSelection {
  const candidates: EnvironmentId[] = [];
  const seen = new Set<EnvironmentId>();
  const addCandidate = (environmentId: EnvironmentId | null) => {
    if (environmentId === null || seen.has(environmentId)) return;
    seen.add(environmentId);
    candidates.push(environmentId);
  };
  addCandidate(input.explicitEnvironmentId);
  for (const environmentId of input.preferredEnvironmentIds) {
    addCandidate(environmentId);
  }
  const availabilityOf = (environmentId: EnvironmentId): SapAdeAvailability =>
    input.availabilityByEnvironmentId.get(environmentId) ?? "disabled";
  const enabledEnvironmentIds = candidates.filter((id) => availabilityOf(id) === "enabled");

  if (input.explicitEnvironmentId !== null) {
    const explicitAvailability = availabilityOf(input.explicitEnvironmentId);
    if (explicitAvailability === "enabled") {
      return {
        environmentId: input.explicitEnvironmentId,
        availability: "enabled",
        enabledEnvironmentIds,
      };
    }
    if (enabledEnvironmentIds.length > 0) {
      return {
        environmentId: enabledEnvironmentIds[0]!,
        availability: "enabled",
        enabledEnvironmentIds,
      };
    }
    const anyChecking =
      explicitAvailability === "checking" ||
      candidates.some((id) => availabilityOf(id) === "checking");
    return {
      environmentId: input.explicitEnvironmentId,
      availability: anyChecking ? "checking" : "disabled",
      enabledEnvironmentIds,
    };
  }

  if (enabledEnvironmentIds.length > 0) {
    return {
      environmentId: enabledEnvironmentIds[0]!,
      availability: "enabled",
      enabledEnvironmentIds,
    };
  }
  const checkingEnvironmentId = candidates.find((id) => availabilityOf(id) === "checking") ?? null;
  if (checkingEnvironmentId !== null) {
    return {
      environmentId: checkingEnvironmentId,
      availability: "checking",
      enabledEnvironmentIds,
    };
  }
  return {
    environmentId: candidates[0] ?? null,
    availability: "disabled",
    enabledEnvironmentIds,
  };
}

export type SapSurfaceAction = {
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly shortcut: string;
  readonly available: boolean;
  readonly disabledReason: string;
  readonly onClick: () => void;
};

export {
  bindSapWorkspaceThread,
  createSapLinkDispatchContext,
  declaredAuthHeaders,
  invalidateSapWorkspaceIdCache,
  notifySap,
  openSapViewRightPanelTab,
  readRegisteredSapRouter,
  readSapActiveThreadId,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  resolveSapAuthHeaders,
  resolveSapAuthRequest,
  retainSapActiveWorkspace,
  useSapActiveWorkspaceId,
  useSapAdeConnection,
  useSapAdeConnections,
};

const SAP_HEALTH_TIMEOUT_MS = 10_000;
const SAP_HEALTH_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;

export const sapAdeHealthAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) =>
      Effect.gen(function* () {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        // Probe only once a transport session is established, and re-probe on
        // reconnect so a transient failure cannot latch SAP ADE disabled.
        const session = AsyncResult.getOrElse(
          get(environmentSession.transportSessionAtom(environmentId)),
          () => Option.none(),
        );
        if (prepared === null || Option.isNone(session)) {
          return yield* Effect.never;
        }
        const credentials: RequestCredentials =
          prepared.httpAuthorization === null ? "include" : "omit";
        const initialUrl = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/api/sap-ade/health`;
        for (let attempt = 0; attempt <= SAP_HEALTH_RETRY_DELAYS_MS.length; attempt += 1) {
          const auth = yield* declaredAuthRequest({ prepared, method: "GET", url: initialUrl });
          let url = auth.url;
          let headers = auth.headers;
          let response = yield* Effect.promise(() =>
            // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- the availability probe targets the SAP endpoint, not the T3 HTTP API.
            fetch(url, {
              credentials,
              headers: { accept: "application/json", ...headers },
              signal: AbortSignal.timeout(SAP_HEALTH_TIMEOUT_MS),
            }).catch(() => null),
          );
          if (response?.status === 401) {
            const rejectedAccessToken = extractDpopAccessToken(headers);
            if (rejectedAccessToken !== undefined) {
              const refreshed = yield* declaredAuthRequest({
                prepared,
                method: "GET",
                url: initialUrl,
                rejectedAccessToken,
              });
              const refreshedToken = extractDpopAccessToken(refreshed.headers);
              if (refreshedToken !== undefined && refreshedToken !== rejectedAccessToken) {
                url = refreshed.url;
                headers = refreshed.headers;
                response = yield* Effect.promise(() =>
                  // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- retry once after refreshing an expired DPoP access token.
                  fetch(url, {
                    credentials,
                    headers: { accept: "application/json", ...headers },
                    signal: AbortSignal.timeout(SAP_HEALTH_TIMEOUT_MS),
                  }).catch(() => null),
                );
              }
            }
          }
          const transient = response === null || response.status >= 500;
          if (!transient) {
            return yield* Effect.promise(() => isSapAdeHealthResponse(response));
          }
          const delayMs = SAP_HEALTH_RETRY_DELAYS_MS[attempt];
          if (delayMs === undefined) {
            return false;
          }
          yield* Effect.sleep(`${delayMs} millis`);
        }
        return false;
      }).pipe(Effect.orElseSucceed(() => false)),
    )
    .pipe(Atom.withLabel(`sap-ade-health:${environmentId}`)),
);

const sapAdeHealthListAtom = environmentAtomList("sap-ade-health-list", sapAdeHealthAtom);

const EMPTY_HEALTH_ATOM = Atom.make(AsyncResult.initial<boolean>());

function healthResultToAvailability(
  result: AsyncResult.AsyncResult<boolean, unknown>,
): SapAdeAvailability {
  if (result.waiting) return "checking";
  return result._tag === "Success" && result.value ? "enabled" : "disabled";
}

export function useSapAdeAvailability(environmentId: EnvironmentId | null): SapAdeAvailability {
  const result = useAtomValue(
    environmentId === null ? EMPTY_HEALTH_ATOM : sapAdeHealthAtom(environmentId),
  );
  return healthResultToAvailability(result);
}

function useResolvedSapEnvironment(input: {
  readonly explicitEnvironmentId: EnvironmentId | null;
  readonly preferredEnvironmentIds: ReadonlyArray<EnvironmentId | null>;
}): SapEnvironmentSelection {
  const { environments } = useEnvironments();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const candidateIds: EnvironmentId[] = [];
  const seen = new Set<EnvironmentId>();
  const addId = (environmentId: EnvironmentId | null) => {
    if (environmentId === null || seen.has(environmentId)) return;
    seen.add(environmentId);
    candidateIds.push(environmentId);
  };
  addId(input.explicitEnvironmentId);
  addId(localEnvironmentId);
  addId(primaryEnvironmentId);
  for (const preferred of input.preferredEnvironmentIds) {
    addId(preferred);
  }
  for (const environment of environments) {
    if (environment.connection.phase === "connected") {
      addId(environment.environmentId);
    }
  }
  for (const environment of environments) {
    addId(environment.environmentId);
  }

  const phaseByEnvironmentId = new Map(
    environments.map((environment) => [environment.environmentId, environment.connection.phase]),
  );
  const healthResults = useAtomValue(sapAdeHealthListAtom(environmentIdsKey(candidateIds)));
  const availabilityByEnvironmentId = new Map<EnvironmentId, SapAdeAvailability>();
  for (let index = 0; index < candidateIds.length; index += 1) {
    const id = candidateIds[index]!;
    const result = healthResults[index];
    const phase = phaseByEnvironmentId.get(id);
    const isActivelyConnecting =
      phase === undefined ||
      phase === "connected" ||
      phase === "connecting" ||
      phase === "reconnecting";
    const availability = result === undefined ? "disabled" : healthResultToAvailability(result);
    availabilityByEnvironmentId.set(
      id,
      availability === "checking" && !isActivelyConnecting ? "disabled" : availability,
    );
  }

  return selectSapEnvironment({
    explicitEnvironmentId: input.explicitEnvironmentId,
    preferredEnvironmentIds: candidateIds,
    availabilityByEnvironmentId,
  });
}

export function useResolvedSapSettingsEnvironment(): SapEnvironmentSelection {
  const settingsScope = useOptionalSettingsScope();
  const explicitEnvironmentId =
    settingsScope?.scope.kind === "environment"
      ? (settingsScope.environment?.environmentId ?? null)
      : null;
  return useResolvedSapEnvironment({
    explicitEnvironmentId,
    preferredEnvironmentIds: [
      settingsScope?.environment?.environmentId ?? null,
      ...(settingsScope?.connectedEnvironments.map((environment) => environment.environmentId) ??
        []),
    ],
  });
}

export function useResolvedSapDefaultEnvironment(): SapEnvironmentSelection {
  return useResolvedSapEnvironment({
    explicitEnvironmentId: null,
    preferredEnvironmentIds: [],
  });
}

export function sapSurfaceProps(
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadRef: ScopedThreadRef;
    readonly serverThreadRef?: ScopedThreadRef | null | undefined;
    readonly visible: boolean;
    readonly activeSurfaceId: string | null;
    readonly onCloseSurface?: ((surface: RightPanelSurface) => void) | undefined;
    readonly files: {
      readonly workspaceRoot?: string | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly onOpenFile: (relativePath: string) => void;
    };
  },
  surfaceId: string,
) {
  return {
    environmentId: input.environmentId,
    threadRef: input.threadRef,
    serverThreadId: input.serverThreadRef?.threadId ?? null,
    workspaceRoot: input.files.workspaceRoot,
    projectId: input.files.projectId,
    visible: input.visible && input.activeSurfaceId === surfaceId,
    onOpenFile: (relativePath: string) => {
      input.files.onOpenFile(relativePath);
    },
  };
}

function renderSapRightPanelSurface(
  input: Parameters<typeof sapSurfaceProps>[0],
  surface: Extract<RightPanelSurface, { kind: "sap" | "sap-view" }> | string,
) {
  if (typeof surface === "object" && surface.kind === "sap-view") {
    return (
      <Suspense fallback={null}>
        <SapViewPanel
          {...sapSurfaceProps(input, surface.id)}
          onCloseSurface={() => {
            if (input.onCloseSurface) {
              input.onCloseSurface(surface);
            } else {
              useRightPanelStore.getState().closeSurface(input.threadRef, surface.id);
            }
          }}
          surfaceId={surface.id}
        />
      </Suspense>
    );
  }
  const surfaceId = typeof surface === "string" ? surface : surface.id;
  return (
    <Suspense fallback={null}>
      <SapRightPanel {...sapSurfaceProps(input, surfaceId)} />
    </Suspense>
  );
}

export function SapTabSurfaceIcon(props: {
  readonly surface?: RightPanelSurface | undefined;
  readonly environmentId?: EnvironmentId | null;
  readonly className?: string;
}) {
  const workspaceId = useSapActiveWorkspaceId(props.environmentId ?? null);
  const iconClass = props.className ?? "size-3 shrink-0";
  const surface = props.surface;
  if (surface?.kind === "sap-view") {
    const id = surface.id;
    if (id.startsWith("sap-view:table:")) {
      return <TableIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:whereUsed:")) {
      return <WaypointsIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:history:")) {
      return <HistoryIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:unit:")) {
      return <FlaskConicalIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:fm:")) {
      return <BlocksIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:transport:")) {
      return <PackageIcon aria-hidden className={iconClass} />;
    }
    if (
      id === "sap-view:dumps" ||
      id.startsWith("sap-view:dumps:") ||
      id.startsWith("sap-view:dumps@") ||
      id.startsWith("sap-view:dump:")
    ) {
      return <BugIcon aria-hidden className={iconClass} />;
    }
    if (id.startsWith("sap-view:class:INTF:")) {
      return <LayersIcon aria-hidden className={iconClass} />;
    }
    return <Code2Icon aria-hidden className={iconClass} />;
  }
  const logoClass = props.className ?? "size-3.5 shrink-0";
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center">
      <SapLogoIcon className={logoClass} />
      {workspaceId === null ? null : (
        <Suspense fallback={null}>
          <SapBadgeSlot environmentId={props.environmentId ?? null} workspaceId={workspaceId} />
        </Suspense>
      )}
    </span>
  );
}

export const sapPanelSurface = {
  ...sapSurface,
  icon: (surface: SapRightPanelSurface, environmentId: EnvironmentId | null) => (
    <SapTabSurfaceIcon surface={surface} environmentId={environmentId} />
  ),
  render: renderSapRightPanelSurface,
} as const;

type SharedSapSurfaceListener = (
  event: Parameters<Parameters<typeof subscribeSapEnvironmentEvents>[2]>[0],
) => void;

const sharedSapSurfaceSubscriptions = new WeakMap<
  object,
  Map<
    string,
    {
      readonly listeners: SharedSapSurfaceListener[];
      readonly unsubscribe: () => void;
    }
  >
>();

// RightPanelTabs and RightPanelEmptyState can both call useSapSurfaceActions for the same
// thread when activeSurfaceId is null; keep one WS handler per connection and thread scope.
function subscribeSapSurfaceEventsShared(
  environmentId: EnvironmentId,
  connection: Parameters<typeof subscribeSapEnvironmentEvents>[1],
  scopeKey: string,
  listener: SharedSapSurfaceListener,
): () => void {
  let byScope = sharedSapSurfaceSubscriptions.get(connection);
  if (byScope === undefined) {
    byScope = new Map();
    sharedSapSurfaceSubscriptions.set(connection, byScope);
  }
  const key = `${environmentId}\n${scopeKey}`;
  let entry = byScope.get(key);
  if (entry === undefined) {
    const listeners: SharedSapSurfaceListener[] = [];
    const unsubscribe = subscribeSapEnvironmentEvents(environmentId, connection, (event) => {
      listeners.at(-1)?.(event);
    });
    entry = { listeners, unsubscribe };
    byScope.set(key, entry);
  }
  entry.listeners.push(listener);
  return () => {
    const current = byScope.get(key);
    if (!current) return;
    const index = current.listeners.lastIndexOf(listener);
    if (index >= 0) current.listeners.splice(index, 1);
    if (current.listeners.length === 0) {
      byScope.delete(key);
      current.unsubscribe();
    }
  };
}

function useSapSurfaceAction(
  environmentId: EnvironmentId | null,
  selectionScope: string | null | undefined,
): SapSurfaceAction | null {
  const availability = useSapAdeAvailability(environmentId);
  const connection = useSapAdeConnection(environmentId);
  const ref = selectionScope == null ? null : parseScopedThreadKey(selectionScope);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to shared SAP WS events so sap.panel.open opens the SAP right panel for the active thread
  useEffect(() => {
    const scopedRef = selectionScope == null ? null : parseScopedThreadKey(selectionScope);
    if (
      availability !== "enabled" ||
      environmentId === null ||
      connection === null ||
      selectionScope == null ||
      scopedRef === null
    ) {
      return;
    }
    return subscribeSapSurfaceEventsShared(environmentId, connection, selectionScope, (event) => {
      if (
        event.topic !== "sap.panel.open" &&
        event.topic !== "sap.navigation" &&
        event.topic !== "sap.view.opened"
      ) {
        return;
      }
      const targetThreadId =
        typeof event.payload.threadId === "string" ? event.payload.threadId : undefined;
      const targetWorkspaceId =
        typeof event.payload.workspaceId === "string" ? event.payload.workspaceId : undefined;
      const activeWorkspaceId = readSapActiveWorkspaceId(environmentId);
      const boundWorkspaceId = readSapBoundWorkspaceId(scopedRef);
      const expectedWorkspaceId = activeWorkspaceId ?? boundWorkspaceId;
      if (targetThreadId && targetThreadId !== scopedRef.threadId) return;
      if (!targetThreadId && targetWorkspaceId) {
        if (!expectedWorkspaceId || targetWorkspaceId !== expectedWorkspaceId) {
          return;
        }
      }
      const resolvedWorkspaceId = targetWorkspaceId ?? activeWorkspaceId;
      if (event.topic === "sap.view.opened") {
        if (!resolvedWorkspaceId) return;
        bindSapWorkspaceThread(resolvedWorkspaceId, scopedRef);
        const viewKind = typeof event.payload.viewKind === "string" ? event.payload.viewKind : "";
        const viewId =
          typeof event.payload.viewId === "string" && event.payload.viewId.length > 0
            ? event.payload.viewId
            : undefined;
        const document = event.payload.document;
        const store = useSapStore.getState();
        if (viewKind === "diff") {
          useRightPanelStore.getState().open(scopedRef, "sap");
          const token =
            typeof event.payload.token === "string" && event.payload.token.length > 0
              ? event.payload.token
              : undefined;
          if (document && typeof document === "object") {
            const payload = document as DiffSnapshotPayload;
            store.openDiff(resolvedWorkspaceId, {
              ...payload,
              ...(token ? { token } : {}),
            });
          } else {
            store.clearDiff(resolvedWorkspaceId);
            if (token) {
              const client = createSapApiClient(connection);
              void store.runGuarded(resolvedWorkspaceId, "diff", async ({ isCurrent, signal }) => {
                const loaded = await loadDiffSnapshotPayload(
                  client,
                  resolvedWorkspaceId,
                  { token },
                  { signal },
                ).catch(() => null);
                if (!isCurrent() || !loaded) return;
                useSapStore.getState().openDiff(resolvedWorkspaceId, {
                  ...loaded,
                  state: loaded.state ?? "confirmed",
                });
              });
            }
          }
          return;
        }
        if (!document || typeof document !== "object") return;
        if (viewKind === "history") {
          const record = document as Readonly<Record<string, unknown>>;
          const rawName =
            typeof record.objectName === "string"
              ? record.objectName
              : typeof record.name === "string"
                ? record.name
                : "";
          const rawType =
            typeof record.objectType === "string"
              ? record.objectType
              : typeof record.type === "string"
                ? record.type
                : "";
          if (rawName.trim() && rawType.trim()) {
            store.setHistoryTarget(resolvedWorkspaceId, {
              type: rawType.trim(),
              name: rawName.trim(),
            });
          }
          return;
        }
        if (viewKind === "inspector" || viewKind === "table") {
          applySapViewOpenedEvent(store, resolvedWorkspaceId, {
            viewKind,
            viewId,
            document: document as Readonly<Record<string, unknown>>,
          });
        }
        return;
      }
      useRightPanelStore.getState().open(scopedRef, "sap");
      const panel = event.payload.panel;
      if (resolvedWorkspaceId) {
        bindSapWorkspaceThread(resolvedWorkspaceId, scopedRef);
        const store = useSapStore.getState();
        if (panel === "repository") {
          store.navigateRepository(resolvedWorkspaceId);
        } else if (panel === "sap" || panel === "worktree" || panel === "operations") {
          store.setSurface(resolvedWorkspaceId, "worktree");
        }
      }
    });
  }, [availability, environmentId, connection, selectionScope]);

  if (availability !== "enabled" || ref === null) return null;
  return {
    label: "SAP",
    icon: SapTabSurfaceIcon,
    shortcut: "A",
    available: true,
    disabledReason: "",
    onClick: () => useRightPanelStore.getState().open(ref, "sap"),
  };
}

export function useSapSurfaceActions(
  environmentId: EnvironmentId | null,
  selectionScope: string | null | undefined,
): ReadonlyArray<SapSurfaceAction> {
  const action = useSapSurfaceAction(environmentId, selectionScope);
  return action === null ? [] : [action];
}

export const isSapMarkdownHref = checkSapMarkdownHref;

export function renderSapLink(
  href: string | undefined,
  environmentId: EnvironmentId | null | undefined,
  threadRef: ScopedThreadRef | undefined,
  cwd: string | undefined,
  children: ReactNode,
): ReactNode {
  const parsed = href ? parseSapUri(href) : null;
  if (!href || !parsed) return children;
  return (
    <T3SapHostProvider
      environmentId={environmentId ?? null}
      reuseIfPresent
      threadRef={threadRef ?? null}
    >
      <SapMarkdownLinkChip
        href={href}
        parsed={parsed}
        context={createSapLinkDispatchContext({ environmentId, threadRef, cwd })}
      >
        {children}
      </SapMarkdownLinkChip>
    </T3SapHostProvider>
  );
}

export function SapSidebarHoverRows(props: {
  readonly environmentId: EnvironmentId;
  readonly worktreePath: string | null | undefined;
  readonly threadId?: string | null | undefined;
}): ReactNode {
  const availability = useSapAdeAvailability(props.environmentId);
  const connection = useSapAdeConnection(props.environmentId);
  const summary = useSapBindingSummary(
    props.environmentId,
    props.worktreePath,
    availability === "enabled",
    connection,
    props.threadId,
  );
  if (summary === null) return null;
  return (
    <T3SapHostProvider
      availability={availability}
      environmentId={props.environmentId}
      reuseIfPresent
    >
      <SapSidebarHoverRowsContent summary={summary} />
    </T3SapHostProvider>
  );
}

export function SapSubagentBadge(props: {
  readonly threadRef: ScopedThreadRef;
  readonly panelRef?: ScopedThreadRef | undefined;
  readonly child: { readonly worktreePath?: string | null | undefined } | null | undefined;
}): ReactNode {
  const availability = useSapAdeAvailability(props.threadRef.environmentId);
  const connection = useSapAdeConnection(props.threadRef.environmentId);
  const summary = useSapBindingSummary(
    props.threadRef.environmentId,
    props.child?.worktreePath,
    availability === "enabled",
    connection,
    props.threadRef.threadId,
  );
  if (summary === null) return null;
  return (
    <T3SapHostProvider
      availability={availability}
      environmentId={props.threadRef.environmentId}
      reuseIfPresent
      threadRef={props.panelRef ?? props.threadRef}
    >
      <SapSubagentBadgeContent
        summary={summary}
        panelRef={props.panelRef ?? props.threadRef}
        inline={props.panelRef !== undefined}
      />
    </T3SapHostProvider>
  );
}

export function startSapNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  setRegisteredSapRouter(router);
  const unregisterWorkspace = registerSapPrWorkspaceRenderer(SapPrWorkspaceHost);
  const stop = startSapNotificationsWithAdapter(registry, router, {
    readConnection: readSapAdeConnection,
    isEnabled: (reg, envId) => {
      const result = reg.get(sapAdeHealthAtom(envId));
      return healthResultToAvailability(result) === "enabled";
    },
    subscribeEnabled: (reg, envId, onChange) =>
      reg.subscribe(sapAdeHealthAtom(envId), () => onChange()),
  });
  return () => {
    unregisterWorkspace();
    if (readRegisteredSapRouter() === router) setRegisteredSapRouter(null);
    stop();
  };
}

function SapProfileSlotHost(props: SapProfileContext) {
  const availability = useSapAdeAvailability(props.environmentId);
  const connection = useSapAdeConnection(props.environmentId);
  if (availability !== "enabled" || connection === null) return null;
  return (
    <SapProfileSlot
      connection={connection}
      environmentId={props.environmentId}
      projectId={props.projectId}
      threadId={props.threadId}
      worktreePath={props.worktreePath}
    />
  );
}

/** Pure, hook-free seam helper that pins the thread SAP profile row above `blocks.branch`. */
export function withSapProfile(context: SapProfileContext, branch: ReactNode): ReactNode {
  if (!context.isServerThread) return branch;
  return (
    <>
      <SapProfileSlotHost
        key={`${context.environmentId}\n${context.threadId}`}
        environmentId={context.environmentId}
        isServerThread={context.isServerThread}
        projectId={context.projectId}
        threadId={context.threadId}
        worktreePath={context.worktreePath}
      />
      {branch}
    </>
  );
}

/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
const SAP_SETTINGS_NAV_ITEMS = [
  {
    to: "/settings/sap/landscape",
    label: "Профили и ландшафт",
    icon: LayersIcon,
  },
  {
    to: "/settings/sap/checks",
    label: "Проверки SAP PR",
    icon: ShieldCheckIcon,
  },
  {
    to: "/settings/sap/automation",
    label: "Автоматизация и агент",
    icon: BotIcon,
  },
  {
    to: "/settings/sap/reporting",
    label: "Отчётность об ошибках",
    icon: BugIcon,
  },
  {
    to: "/settings/sap/advanced",
    label: "Дополнительно",
    icon: Settings2Icon,
  },
] as const;

export function isSapSettingsNavItemActive(activePath: string, itemTo: string): boolean {
  const normalized = activePath.replace(/\/+$/, "") || "/";
  if (itemTo === "/settings/sap/landscape" && normalized === "/settings/sap") {
    return true;
  }
  return normalized === itemTo || normalized.startsWith(`${itemTo}/`);
}

export function SapSettingsNavSlot(props: {
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const { availability } = useResolvedSapSettingsEnvironment();
  const navigate = useNavigate();
  if (availability !== "enabled") return null;
  return (
    <T3SapHostProvider reuseIfPresent>
      <div className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4">
        <h3
          id="settings-nav-group-sap"
          className={
            props.compactSearchOpen
              ? "px-2 text-xs font-medium text-sidebar-muted-foreground/80"
              : "px-2 text-xs font-medium text-sidebar-muted-foreground/80 max-md:sr-only"
          }
        >
          SAP ADE
        </h3>
        <div role="group" aria-labelledby="settings-nav-group-sap">
          <SidebarMenu>
            {SAP_SETTINGS_NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = isSapSettingsNavItemActive(props.activePath, item.to);
              return (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton
                    data-settings-section={item.to}
                    aria-current={isActive ? "page" : undefined}
                    isActive={isActive}
                    onClick={() =>
                      void navigate({
                        to: item.to,
                        hash: "",
                        replace: true,
                        hashScrollIntoView: false,
                      })
                    }
                  >
                    <Icon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                    <span
                      className={props.compactSearchOpen ? "truncate" : "truncate max-md:sr-only"}
                    >
                      {item.label}
                    </span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              );
            })}
          </SidebarMenu>
        </div>
      </div>
    </T3SapHostProvider>
  );
}
