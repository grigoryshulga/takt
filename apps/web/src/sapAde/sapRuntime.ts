import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import {
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { SapUiNotification } from "@sap-ade/ui/lane-contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import { environmentSession, readPreparedConnection } from "../state/session";
import { bindSapWorkspaceThread } from "./sapViewRightPanelBridge";
import type { SapLinkDispatchContext } from "./sapLinks";

type SapAuthRequest = {
  readonly environmentId: EnvironmentId;
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly rejectedAccessToken?: string | undefined;
};

type SapHeaderInput = {
  readonly prepared: NonNullable<ReturnType<typeof readPreparedConnection>>;
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly rejectedAccessToken?: string | undefined;
  readonly rebaseRelayUrl?: boolean | undefined;
};

type SapResolvedAuthRequest = {
  readonly url: string;
  readonly httpBaseUrl: string;
  readonly headers: Record<string, string>;
};

export function extractDpopAccessToken(
  headers: Readonly<Record<string, string>>,
): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "authorization") continue;
    const match = /^DPoP\s+(\S+)$/i.exec(value.trim());
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function rebaseRequestUrl(rawUrl: string, previousBaseUrl: string, nextBaseUrl: string): string {
  const prevBase = previousBaseUrl.replace(/\/+$/, "");
  const nextBase = nextBaseUrl.replace(/\/+$/, "");
  if (!prevBase || !nextBase || prevBase === nextBase) return rawUrl;
  if (!rawUrl.startsWith(prevBase)) return rawUrl;
  const rest = rawUrl.slice(prevBase.length);
  if (rest !== "" && !/^[/?#]/.test(rest)) return rawUrl;
  return `${nextBase}${rest}`;
}

export const declaredAuthRequest = Effect.fn("sapAde.authRequest")(function* (
  input: SapHeaderInput,
) {
  const remote = yield* Effect.serviceOption(
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  return yield* resolveSapAuthRequest(input, Option.getOrUndefined(remote));
});

export const declaredAuthHeaders = Effect.fn("sapAde.authHeaders")(function* (
  input: SapHeaderInput,
) {
  return (yield* declaredAuthRequest({ ...input, rebaseRelayUrl: false })).headers;
});

export const resolveSapAuthRequest = Effect.fn("sapAde.resolveAuthRequest")(function* (
  input: SapHeaderInput,
  remote?: Pick<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"],
    "authorizeDirectDpopHttp" | "authorizeDpopHttp"
  >,
) {
  let httpBaseUrl = input.prepared.httpBaseUrl;
  let authorization = input.prepared.httpAuthorization;
  if (authorization === null) {
    return { url: input.url, httpBaseUrl, headers: {} } satisfies SapResolvedAuthRequest;
  }
  if (authorization._tag === "Bearer") {
    return {
      url: input.url,
      httpBaseUrl,
      headers: { Authorization: `Bearer ${authorization.token}` },
    } satisfies SapResolvedAuthRequest;
  }
  if (remote) {
    const direct = authorization.directConnection;
    if (direct !== undefined) {
      const refreshed = yield* remote
        .authorizeDirectDpopHttp(direct, input.rejectedAccessToken)
        .pipe(Effect.option);
      if (Option.isSome(refreshed)) {
        authorization = refreshed.value;
      }
    } else {
      const refreshed = yield* remote
        .authorizeDpopHttp({
          expectedEnvironmentId: input.prepared.environmentId,
          ...(input.rejectedAccessToken === undefined
            ? {}
            : { rejectedAccessToken: input.rejectedAccessToken }),
        })
        .pipe(Effect.option);
      if (Option.isSome(refreshed)) {
        if (input.prepared.target._tag === "RelayConnectionTarget") {
          httpBaseUrl = refreshed.value.httpBaseUrl;
        }
        authorization = refreshed.value.httpAuthorization;
      }
    }
  }
  const effectiveUrl =
    input.rebaseRelayUrl === false
      ? input.url
      : rebaseRequestUrl(input.url, input.prepared.httpBaseUrl, httpBaseUrl);
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  if (Option.isNone(signer)) {
    return { url: effectiveUrl, httpBaseUrl, headers: {} } satisfies SapResolvedAuthRequest;
  }
  const proof = yield* signer.value.createProof({
    method: input.method,
    url: effectiveUrl,
    accessToken: authorization.accessToken,
  });
  return {
    url: effectiveUrl,
    httpBaseUrl,
    headers: { Authorization: `DPoP ${authorization.accessToken}`, DPoP: proof },
  } satisfies SapResolvedAuthRequest;
});

export const resolveSapAuthHeaders = Effect.fn("sapAde.resolveAuthHeaders")(function* (
  input: SapHeaderInput,
  remote?: Pick<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"],
    "authorizeDirectDpopHttp" | "authorizeDpopHttp"
  >,
) {
  return (yield* resolveSapAuthRequest({ ...input, rebaseRelayUrl: false }, remote)).headers;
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
      ...(input.rejectedAccessToken === undefined
        ? {}
        : { rejectedAccessToken: input.rejectedAccessToken }),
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
  rejectedAccessToken?: string,
): Promise<Record<string, string>> {
  const result = await runAtomCommand(
    appAtomRegistry,
    sapAdeHeadersCommand,
    {
      environmentId,
      method,
      url,
      ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
    },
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

const activeWorkspaceMountCounts = new Map<string, number>();

export function retainSapActiveWorkspace(
  environmentId: EnvironmentId,
  workspaceId: string,
  threadId: string | null = null,
): () => void {
  const key = `${environmentId}\n${workspaceId}`;
  activeWorkspaceMountCounts.set(key, (activeWorkspaceMountCounts.get(key) ?? 0) + 1);
  recordSapActiveWorkspace(environmentId, workspaceId, threadId);
  return () => {
    const next = (activeWorkspaceMountCounts.get(key) ?? 1) - 1;
    if (next <= 0) {
      activeWorkspaceMountCounts.delete(key);
      if (readSapActiveWorkspaceId(environmentId) === workspaceId) {
        recordSapActiveWorkspace(environmentId, null);
      }
    } else {
      activeWorkspaceMountCounts.set(key, next);
    }
  };
}

export function recordSapActiveWorkspace(
  environmentId: EnvironmentId,
  workspaceId: string | null,
  threadId: string | null = null,
): void {
  appAtomRegistry.set(sapActiveWorkspaceAtom(environmentId), workspaceId);
  appAtomRegistry.set(sapActiveThreadAtom(environmentId), workspaceId === null ? null : threadId);
  if (workspaceId !== null && threadId !== null && threadId.length > 0) {
    bindSapWorkspaceThread(workspaceId, scopeThreadRef(environmentId, ThreadId.make(threadId)));
  }
}

export function readSapActiveWorkspaceId(environmentId: EnvironmentId): string | null {
  return appAtomRegistry.get(sapActiveWorkspaceAtom(environmentId));
}

export function readSapActiveThreadId(environmentId: EnvironmentId): string | null {
  return appAtomRegistry.get(sapActiveThreadAtom(environmentId));
}

export function readSapAdeConnection(environmentId: EnvironmentId): SapConnectionConfig | null {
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
      getAuthHeaders: (request) =>
        requestAuthHeaders(environmentId, request.method, request.url, request.rejectedAccessToken),
      getWsUrl: () => requestSapAdeWsUrl(environmentId, httpBaseUrl),
      getFocusedWorkspaceId: () => readSapActiveWorkspaceId(environmentId),
      getFocusedThreadId: () => readSapActiveThreadId(environmentId),
    };
  }).pipe(Atom.withLabel(`sap-ade-connection:${environmentId}`)),
);

const sapAdeConnectionListAtom = environmentAtomList(
  "sap-ade-connection-list",
  sapAdeConnectionAtom,
);

const EMPTY_CONNECTION_ATOM = Atom.make<SapConnectionConfig | null>(null);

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

export function useSapAdeConnections(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<EnvironmentId, SapConnectionConfig> {
  const results = useAtomValue(sapAdeConnectionListAtom(environmentIdsKey(environmentIds)));
  const connections = new Map<EnvironmentId, SapConnectionConfig>();
  for (let index = 0; index < environmentIds.length; index += 1) {
    const id = environmentIds[index]!;
    const value = results[index];
    if (value !== null && value !== undefined) {
      connections.set(id, value);
    }
  }
  return connections;
}

export function notifySap(notification: SapUiNotification): void {
  if (notification.tone !== "error") return;
  toastManager.add({
    title: notification.title,
    ...(notification.body === undefined ? {} : { description: notification.body }),
    type: "error",
  });
}

const workspaceIdRequests = new Map<string, Promise<string | null>>();

export function invalidateSapWorkspaceIdCache(
  environmentId?: EnvironmentId | undefined,
  workspaceRoot?: string | undefined,
): void {
  if (environmentId === undefined) {
    workspaceIdRequests.clear();
    return;
  }
  const prefix =
    workspaceRoot !== undefined ? `${environmentId}\n${workspaceRoot}\n` : `${environmentId}\n`;
  for (const key of workspaceIdRequests.keys()) {
    if (key.startsWith(prefix)) {
      workspaceIdRequests.delete(key);
    }
  }
}

export function readSapWorkspaceId(
  connection: SapConnectionConfig,
  workspaceRoot: string,
  threadId: string | undefined,
  projectId?: string | undefined,
): Promise<string | null> {
  const key = `${connection.environmentId}\n${workspaceRoot}\n${threadId ?? ""}\n${projectId ?? ""}`;
  const cached = workspaceIdRequests.get(key);
  if (cached !== undefined) return cached;
  const pending = resolveSapWorkspaceId(connection, workspaceRoot, threadId, projectId).then(
    (workspaceId) => {
      if (workspaceId === null) workspaceIdRequests.delete(key);
      return workspaceId;
    },
  );
  workspaceIdRequests.set(key, pending);
  return pending;
}

async function resolveSapWorkspaceId(
  connection: SapConnectionConfig,
  workspaceRoot: string,
  threadId: string | undefined,
  projectId?: string | undefined,
): Promise<string | null> {
  const url = `${connection.httpBaseUrl}/api/sap-ade/rpc/sap.context`;
  const body = JSON.stringify({
    params: {
      workspaceRoot,
      ...(threadId ? { threadId } : {}),
      ...(projectId ? { projectId } : {}),
    },
    caller: {
      surface: "panel",
      contributionId: "sap",
      workspaceId: workspaceRoot,
      ...(threadId ? { threadId } : {}),
    },
  });
  let headers = (await connection.getAuthHeaders?.({ method: "POST", url })) ?? {};
  let response = await fetch(url, {
    method: "POST",
    ...(connection.credentials === undefined ? {} : { credentials: connection.credentials }),
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body,
  }).catch(() => null);
  if (response?.status === 401) {
    const rejectedAccessToken = extractDpopAccessToken(headers);
    if (rejectedAccessToken !== undefined) {
      const refreshed =
        (await connection.getAuthHeaders?.({
          method: "POST",
          url,
          rejectedAccessToken,
        })) ?? {};
      const refreshedToken = extractDpopAccessToken(refreshed);
      if (refreshedToken !== undefined && refreshedToken !== rejectedAccessToken) {
        headers = refreshed;
        response = await fetch(url, {
          method: "POST",
          ...(connection.credentials === undefined ? {} : { credentials: connection.credentials }),
          headers: { "content-type": "application/json", accept: "application/json", ...headers },
          body,
        }).catch(() => null);
      }
    }
  }
  if (response?.ok !== true) return null;
  const envelope = (await response.json().catch(() => null)) as {
    readonly ok?: boolean;
    readonly data?: {
      readonly workspaceId?: string;
      readonly workspace?: { readonly workspaceId?: string; readonly id?: string } | null;
      readonly attachable?: { readonly workspaceId?: string } | null;
    } | null;
  } | null;
  const data = envelope?.ok === true ? envelope.data : null;
  const candidate =
    data?.workspaceId ??
    data?.workspace?.workspaceId ??
    data?.workspace?.id ??
    data?.attachable?.workspaceId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}

let registeredSapRouter: AnyRouter | null = null;

export function setRegisteredSapRouter(router: AnyRouter | null): void {
  registeredSapRouter = router;
}

export function readRegisteredSapRouter(): AnyRouter | null {
  return registeredSapRouter;
}

export function createSapLinkDispatchContext(input: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
}): SapLinkDispatchContext {
  return {
    environmentId: input.environmentId,
    threadRef: input.threadRef,
    cwd: input.cwd,
    readConnection: readSapAdeConnection,
    readActiveWorkspaceId: readSapActiveWorkspaceId,
    readWorkspaceId: readSapWorkspaceId,
    notify: notifySap,
    openPullRequests: (filter) => {
      const router = readRegisteredSapRouter();
      if (!router) return;
      void router.navigate({
        to: "/pull-requests",
        search: {
          involvement: "all",
          state: "open",
          host: "sap-pr.local",
          ...(filter ? { q: filter } : {}),
        },
      });
    },
  };
}
