import { useAtomValue } from "@effect/atom-react";
import { type AnyRouter, useNavigate } from "@tanstack/react-router";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import {
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { SapLogoIcon, type SapConnectionConfig, type SapUiNotification } from "@sap-ade/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from "react";

import { connectionAtomRuntime } from "./connection/runtime";
import { useOptionalSettingsScope } from "./components/settings/SettingsScopeContext";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/ui/sidebar";
import { toastManager } from "./components/ui/toast";
import { useRightPanelStore } from "./rightPanelStore";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { subscribeSapEnvironmentEvents, useSapBindingSummary } from "./sapAde/sapBindingsStore";
import {
  isSapMarkdownHref as checkSapMarkdownHref,
  parseSapUri,
  SapMarkdownLinkChip,
} from "./sapAde/sapLinks";
import { startSapNotificationsWithAdapter } from "./sapAde/sapNotifications";
import { SapSidebarHoverRowsContent, SapSidebarThreadBadge } from "./sapAde/sapSidebarBadge";
import { usePrimaryEnvironmentId } from "./state/environments";
import { environmentSession, readPreparedConnection } from "./state/session";

const SapBadgeSlot = lazy(() =>
  import("./sapAdePanels").then((module) => ({ default: module.SapBadgeSlot })),
);
const SapRightPanel = lazy(() =>
  import("./sapAdePanels").then((module) => ({ default: module.SapRightPanelHost })),
);

type SapAdeAvailability = "checking" | "enabled" | "disabled";

type SapAuthRequest = {
  readonly environmentId: EnvironmentId;
  readonly method: "GET" | "POST";
  readonly url: string;
};

export type SapSurfaceAction = {
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly shortcut: string;
  readonly available: boolean;
  readonly disabledReason: string;
  readonly onClick: () => void;
};

const declaredAuthHeaders = Effect.fn("sapAde.authHeaders")(function* (input: {
  readonly prepared: NonNullable<ReturnType<typeof readPreparedConnection>>;
  readonly method: "GET" | "POST";
  readonly url: string;
}) {
  const authorization = input.prepared.httpAuthorization;
  if (authorization === null) return {};
  if (authorization._tag === "Bearer") {
    return { Authorization: `Bearer ${authorization.token}` };
  }
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  if (Option.isNone(signer)) return {};
  const proof = yield* signer.value.createProof({
    method: input.method,
    url: input.url,
    accessToken: authorization.accessToken,
  });
  return { Authorization: `DPoP ${authorization.accessToken}`, DPoP: proof };
});

const sapAdeHeadersCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "sap-ade-auth-headers",
  execute: Effect.fn("sapAde.headersCommand")(function* (input: SapAuthRequest) {
    const prepared = readPreparedConnection(input.environmentId);
    if (prepared === null) return {};
    return yield* declaredAuthHeaders({
      prepared,
      method: input.method,
      url: input.url,
    });
  }),
});

const sapAdeWsUrlCommand = createRuntimeCommand(connectionAtomRuntime, {
  label: "sap-ade-ws-url",
  execute: Effect.fn("sapAde.wsUrlCommand")(function* (environmentId: EnvironmentId) {
    const prepared = readPreparedConnection(environmentId);
    if (prepared === null) return null;
    const access = yield* resolveDeviceHubAccess({ prepared, hubBasePath: "/api/sap-ade" });
    return withDeviceHubQuery(`${access.wsBase}/ws`, access);
  }),
});

async function requestAuthHeaders(
  environmentId: EnvironmentId,
  method: "GET" | "POST",
  url: string,
): Promise<Record<string, string>> {
  const result = await runAtomCommand(
    appAtomRegistry,
    sapAdeHeadersCommand,
    { environmentId, method, url },
    { reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success" ? result.value : {};
}

async function requestSapAdeWsUrl(
  environmentId: EnvironmentId,
  httpBaseUrl: string,
): Promise<string> {
  const result = await runAtomCommand(appAtomRegistry, sapAdeWsUrlCommand, environmentId, {
    reportFailure: false,
    reportDefect: false,
  });
  if (result._tag === "Success" && result.value !== null) return result.value;
  return `${httpBaseUrl.replace(/^http/i, "ws")}/ws/sap-ade`;
}

const sapActiveWorkspaceAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`sap-ade-active-workspace:${environmentId}`),
  ),
);

const sapActiveThreadAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<string | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`sap-ade-active-thread:${environmentId}`),
  ),
);

const EMPTY_ACTIVE_WORKSPACE_ATOM = Atom.make<string | null>(null);

export function recordSapActiveWorkspace(
  environmentId: EnvironmentId,
  workspaceId: string | null,
  threadId: string | null = null,
): void {
  appAtomRegistry.set(sapActiveWorkspaceAtom(environmentId), workspaceId);
  appAtomRegistry.set(sapActiveThreadAtom(environmentId), workspaceId === null ? null : threadId);
}

export function readSapActiveWorkspaceId(environmentId: EnvironmentId): string | null {
  return appAtomRegistry.get(sapActiveWorkspaceAtom(environmentId));
}

export function readSapActiveThreadId(environmentId: EnvironmentId): string | null {
  return appAtomRegistry.get(sapActiveThreadAtom(environmentId));
}

function readSapAdeConnection(environmentId: EnvironmentId): SapConnectionConfig | null {
  return appAtomRegistry.get(sapAdeConnectionAtom(environmentId));
}

const sapAdeConnectionAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): SapConnectionConfig | null => {
    const prepared = Option.getOrNull(
      get(environmentSession.preparedConnectionValueAtom(environmentId)),
    );
    if (prepared === null) return null;
    const httpBaseUrl = prepared.httpBaseUrl.replace(/\/+$/, "");
    return {
      environmentId,
      httpBaseUrl,
      credentials: prepared.httpAuthorization === null ? "include" : "omit",
      getAuthHeaders: (request) => requestAuthHeaders(environmentId, request.method, request.url),
      getWsUrl: () => requestSapAdeWsUrl(environmentId, httpBaseUrl),
      getFocusedWorkspaceId: () => readSapActiveWorkspaceId(environmentId),
      getFocusedThreadId: () => readSapActiveThreadId(environmentId),
    };
  }).pipe(Atom.withLabel(`sap-ade-connection:${environmentId}`)),
);

const EMPTY_CONNECTION_ATOM = Atom.make<SapConnectionConfig | null>(null);

const sapAdeHealthAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) =>
      Effect.gen(function* () {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        if (prepared === null) return false;
        const url = `${prepared.httpBaseUrl.replace(/\/+$/, "")}/api/sap-ade/health`;
        const headers = yield* declaredAuthHeaders({ prepared, method: "GET", url });
        const response = yield* Effect.promise(() =>
          // @effect-diagnostics-next-line globalFetchInEffect:off -- the availability probe targets the SAP endpoint, not the T3 HTTP API.
          fetch(url, {
            credentials: prepared.httpAuthorization === null ? "include" : "omit",
            headers,
          }).catch(() => null),
        );
        return response?.ok === true;
      }).pipe(Effect.orElseSucceed(() => false)),
    )
    .pipe(Atom.withLabel(`sap-ade-health:${environmentId}`)),
);

const EMPTY_HEALTH_ATOM = Atom.make(AsyncResult.initial<boolean>());

export function useSapActiveWorkspaceId(environmentId: EnvironmentId | null): string | null {
  return useAtomValue(
    environmentId === null ? EMPTY_ACTIVE_WORKSPACE_ATOM : sapActiveWorkspaceAtom(environmentId),
  );
}

export function useSapAdeConnection(
  environmentId: EnvironmentId | null,
): SapConnectionConfig | null {
  return useAtomValue(
    environmentId === null ? EMPTY_CONNECTION_ATOM : sapAdeConnectionAtom(environmentId),
  );
}

export function useSapAdeAvailability(environmentId: EnvironmentId | null): SapAdeAvailability {
  const result = useAtomValue(
    environmentId === null ? EMPTY_HEALTH_ATOM : sapAdeHealthAtom(environmentId),
  );
  if (result.waiting) return "checking";
  return result._tag === "Success" && result.value ? "enabled" : "disabled";
}

export function notifySap(notification: SapUiNotification): void {
  toastManager.add({
    title: notification.title,
    ...(notification.body === undefined ? {} : { description: notification.body }),
    ...(notification.tone === undefined ? {} : { type: notification.tone }),
  });
}

const workspaceIdRequests = new Map<string, Promise<string | null>>();

export function readSapWorkspaceId(
  connection: SapConnectionConfig,
  workspaceRoot: string,
  threadId: string | undefined,
): Promise<string | null> {
  const key = `${connection.environmentId}\n${workspaceRoot}\n${threadId ?? ""}`;
  const cached = workspaceIdRequests.get(key);
  if (cached !== undefined) return cached;
  const pending = resolveSapWorkspaceId(connection, workspaceRoot, threadId).then((workspaceId) => {
    if (workspaceId === null) workspaceIdRequests.delete(key);
    return workspaceId;
  });
  workspaceIdRequests.set(key, pending);
  return pending;
}

async function resolveSapWorkspaceId(
  connection: SapConnectionConfig,
  workspaceRoot: string,
  threadId: string | undefined,
): Promise<string | null> {
  const url = `${connection.httpBaseUrl}/api/sap-ade/rpc/sap.context`;
  const headers = (await connection.getAuthHeaders?.({ method: "POST", url })) ?? {};
  const response = await fetch(url, {
    method: "POST",
    ...(connection.credentials === undefined ? {} : { credentials: connection.credentials }),
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      params: { workspaceRoot, threadId },
      caller: {
        surface: "panel",
        contributionId: "sap",
        workspaceId: workspaceRoot,
        threadId,
      },
    }),
  }).catch(() => null);
  if (response?.ok !== true) return null;
  const envelope = (await response.json().catch(() => null)) as {
    readonly ok?: boolean;
    readonly data?: {
      readonly workspaceId?: string;
      readonly workspace?: { readonly workspaceId?: string } | null;
      readonly attachable?: { readonly workspaceId?: string } | null;
    } | null;
  } | null;
  const data = envelope?.ok === true ? envelope.data : null;
  const candidate =
    data?.workspaceId ?? data?.workspace?.workspaceId ?? data?.attachable?.workspaceId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

export function sapSurfaceProps(
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadRef: ScopedThreadRef;
    readonly visible: boolean;
    readonly activeSurfaceId: string | null;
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
    workspaceRoot: input.files.workspaceRoot,
    projectId: input.files.projectId,
    visible: input.visible && input.activeSurfaceId === surfaceId,
    onOpenFile: input.files.onOpenFile,
  };
}

export function renderSapRightPanelSurface(
  input: Parameters<typeof sapSurfaceProps>[0],
  surfaceId: string,
) {
  return (
    <Suspense fallback={null}>
      <SapRightPanel {...sapSurfaceProps(input, surfaceId)} />
    </Suspense>
  );
}

export function SapTabSurfaceIcon(props: {
  readonly environmentId?: EnvironmentId | null;
  readonly className?: string;
}) {
  const workspaceId = useSapActiveWorkspaceId(props.environmentId ?? null);
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center">
      <SapLogoIcon className={props.className ?? "size-3.5 shrink-0"} />
      {workspaceId === null ? null : (
        <Suspense fallback={null}>
          <SapBadgeSlot workspaceId={workspaceId} />
        </Suspense>
      )}
    </span>
  );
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
    if (
      availability !== "enabled" ||
      environmentId === null ||
      connection === null ||
      ref === null
    ) {
      return;
    }
    return subscribeSapEnvironmentEvents(environmentId, connection, (event) => {
      if (event.topic !== "sap.panel.open") return;
      const targetThreadId =
        typeof event.payload.threadId === "string" ? event.payload.threadId : undefined;
      const targetWorkspaceId =
        typeof event.payload.workspaceId === "string" ? event.payload.workspaceId : undefined;
      const activeWorkspaceId = readSapActiveWorkspaceId(environmentId);
      if (targetThreadId && targetThreadId !== ref.threadId) return;
      if (
        !targetThreadId &&
        targetWorkspaceId &&
        activeWorkspaceId &&
        targetWorkspaceId !== activeWorkspaceId
      ) {
        return;
      }
      useRightPanelStore.getState().open(ref, "sap");
    });
  }, [availability, environmentId, connection, ref]);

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
    <SapMarkdownLinkChip
      href={href}
      parsed={parsed}
      context={{
        environmentId,
        threadRef,
        cwd,
        readConnection: readSapAdeConnection,
        readActiveWorkspaceId: readSapActiveWorkspaceId,
        readWorkspaceId: readSapWorkspaceId,
        notify: notifySap,
      }}
    >
      {children}
    </SapMarkdownLinkChip>
  );
}

export function useSapBadge(
  threadRef: ScopedThreadRef,
  worktreePath: string | null | undefined,
  variant: "card" | "slim" | "folder" | "folder-multiline",
  onThreadActivate: (threadRef: ScopedThreadRef) => void,
): ReactNode {
  const availability = useSapAdeAvailability(threadRef.environmentId);
  const connection = useSapAdeConnection(threadRef.environmentId);
  const summary = useSapBindingSummary(
    threadRef.environmentId,
    worktreePath,
    availability === "enabled",
    connection,
  );
  if (summary === null) return null;
  const multiline = variant === "card" || variant === "folder-multiline";
  return (
    <SapSidebarThreadBadge
      summary={summary}
      threadRef={threadRef}
      multiline={multiline}
      onThreadActivate={onThreadActivate}
    />
  );
}

export function withSapBadge(sapBadge: ReactNode, issueBadge: ReactNode): ReactNode {
  return (
    <>
      {sapBadge}
      {issueBadge}
    </>
  );
}

export function SapSidebarHoverRows(props: {
  readonly environmentId: EnvironmentId;
  readonly worktreePath: string | null | undefined;
}): ReactNode {
  const availability = useSapAdeAvailability(props.environmentId);
  const connection = useSapAdeConnection(props.environmentId);
  const summary = useSapBindingSummary(
    props.environmentId,
    props.worktreePath,
    availability === "enabled",
    connection,
  );
  if (summary === null) return null;
  return <SapSidebarHoverRowsContent summary={summary} />;
}

export function startSapNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  return startSapNotificationsWithAdapter(registry, router, {
    readConnection: readSapAdeConnection,
    isEnabled: (reg, envId) => {
      const result = reg.get(sapAdeHealthAtom(envId));
      return result._tag === "Success" && result.value;
    },
    subscribeEnabled: (reg, envId, onChange) =>
      reg.subscribe(sapAdeHealthAtom(envId), () => onChange()),
  });
}

export function SapSettingsNavSlot(props: {
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const settingsEnvironmentId = useOptionalSettingsScope()?.environment?.environmentId ?? null;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsEnvironmentId ?? primaryEnvironmentId;
  const availability = useSapAdeAvailability(environmentId);
  const navigate = useNavigate();
  if (availability !== "enabled") return null;
  const isActive = props.activePath === "/settings/sap";
  return (
    <SidebarMenu className="mt-1">
      <SidebarMenuItem>
        <SidebarMenuButton
          aria-current={isActive ? "page" : undefined}
          isActive={isActive}
          onClick={() => void navigate({ to: "/settings/sap" })}
        >
          <SapLogoIcon className="size-4 shrink-0" />
          <span className={props.compactSearchOpen ? undefined : "max-md:sr-only"}>SAP</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
