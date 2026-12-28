import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import {
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== "authorization") continue;
    const m = /^DPoP\s+(\S+)$/i.exec(v.trim());
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export async function postSapRpcJson(
  connection: SapConnectionConfig,
  method: string,
  payload: unknown,
  opts?: { readonly fetchImpl?: typeof fetch; readonly signal?: AbortSignal },
): Promise<unknown> {
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const url = `${connection.httpBaseUrl.replace(/\/+$/, "")}/api/sap-ade/rpc/${method}`;
  const body = JSON.stringify(payload);
  let headers: Record<string, string> = {};
  try {
    headers = (await connection.getAuthHeaders?.({ method: "POST", url })) ?? {};
  } catch {
    return null;
  }
  let res: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      res = await fetchImpl(url, {
        method: "POST",
        credentials:
          connection.credentials ?? (Object.keys(headers).length > 0 ? "omit" : "include"),
        headers: { "content-type": "application/json", accept: "application/json", ...headers },
        body,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
    } catch {
      return null;
    }
    if (res.status === 401 && attempt === 0 && !opts?.signal?.aborted) {
      const rejectedAccessToken = extractDpopAccessToken(headers);
      if (rejectedAccessToken !== undefined) {
        try {
          const refreshed =
            (await connection.getAuthHeaders?.({ method: "POST", url, rejectedAccessToken })) ?? {};
          const nextToken = extractDpopAccessToken(refreshed);
          if (nextToken !== undefined && nextToken !== rejectedAccessToken) {
            headers = refreshed;
            continue;
          }
        } catch {
          return null;
        }
      }
    }
    break;
  }
  return res?.ok ? res.json().catch(() => null) : null;
}

function rebaseRequestUrl(rawUrl: string, prevBaseUrl: string, nextBaseUrl: string): string {
  const [prev, next] = [prevBaseUrl.replace(/\/+$/, ""), nextBaseUrl.replace(/\/+$/, "")];
  if (!prev || !next || prev === next || !rawUrl.startsWith(prev)) return rawUrl;
  const rest = rawUrl.slice(prev.length);
  return rest === "" || /^[/?#]/.test(rest) ? `${next}${rest}` : rawUrl;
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
  if (authorization === null)
    return { url: input.url, httpBaseUrl, headers: {} } satisfies SapResolvedAuthRequest;
  if (authorization._tag === "Bearer")
    return {
      url: input.url,
      httpBaseUrl,
      headers: { Authorization: `Bearer ${authorization.token}` },
    } satisfies SapResolvedAuthRequest;
  if (remote) {
    if (authorization.directConnection !== undefined) {
      const refreshed = yield* remote
        .authorizeDirectDpopHttp(authorization.directConnection, input.rejectedAccessToken)
        .pipe(Effect.option);
      if (Option.isSome(refreshed)) authorization = refreshed.value;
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
        if (input.prepared.target._tag === "RelayConnectionTarget")
          httpBaseUrl = refreshed.value.httpBaseUrl;
        authorization = refreshed.value.httpAuthorization;
      }
    }
  }
  const effectiveUrl =
    input.rebaseRelayUrl === false
      ? input.url
      : rebaseRequestUrl(input.url, input.prepared.httpBaseUrl, httpBaseUrl);
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  if (Option.isNone(signer))
    return { url: effectiveUrl, httpBaseUrl, headers: {} } satisfies SapResolvedAuthRequest;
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

const requestAuthHeaders = async (
  environmentId: EnvironmentId,
  method: "GET" | "POST",
  url: string,
  rejectedAccessToken?: string,
): Promise<Record<string, string>> => {
  const r = await runAtomCommand(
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
  return r._tag === "Success" ? r.value : {};
};

const requestSapAdeWsUrl = async (
  environmentId: EnvironmentId,
  httpBaseUrl: string,
): Promise<string> => {
  const r = await runAtomCommand(appAtomRegistry, sapAdeWsUrlCommand, environmentId, {
    reportFailure: false,
    reportDefect: false,
  });
  return r._tag === "Success" && r.value !== null
    ? r.value
    : `${httpBaseUrl.replace(/^http/i, "ws")}/ws/sap-ade`;
};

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
      if (readSapActiveWorkspaceId(environmentId) === workspaceId)
        recordSapActiveWorkspace(environmentId, null);
    } else activeWorkspaceMountCounts.set(key, next);
  };
}

export function recordSapActiveWorkspace(
  environmentId: EnvironmentId,
  workspaceId: string | null,
  threadId: string | null = null,
): void {
  appAtomRegistry.set(sapActiveWorkspaceAtom(environmentId), workspaceId);
  appAtomRegistry.set(sapActiveThreadAtom(environmentId), workspaceId === null ? null : threadId);
  if (workspaceId !== null && threadId)
    bindSapWorkspaceThread(workspaceId, scopeThreadRef(environmentId, ThreadId.make(threadId)));
}

export const readSapActiveWorkspaceId = (environmentId: EnvironmentId): string | null =>
  appAtomRegistry.get(sapActiveWorkspaceAtom(environmentId));
export const readSapActiveThreadId = (environmentId: EnvironmentId): string | null =>
  appAtomRegistry.get(sapActiveThreadAtom(environmentId));
export const readSapAdeConnection = (environmentId: EnvironmentId): SapConnectionConfig | null =>
  appAtomRegistry.get(sapAdeConnectionAtom(environmentId));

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
      getAuthHeaders: (req) =>
        requestAuthHeaders(environmentId, req.method, req.url, req.rejectedAccessToken),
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

export const useSapActiveWorkspaceId = (environmentId: EnvironmentId | null): string | null =>
  useAtomValue(
    environmentId === null ? EMPTY_ACTIVE_WORKSPACE_ATOM : sapActiveWorkspaceAtom(environmentId),
  );
export const useSapAdeConnection = (
  environmentId: EnvironmentId | null,
): SapConnectionConfig | null =>
  useAtomValue(
    environmentId === null ? EMPTY_CONNECTION_ATOM : sapAdeConnectionAtom(environmentId),
  );

export function useSapAdeConnections(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<EnvironmentId, SapConnectionConfig> {
  const results = useAtomValue(sapAdeConnectionListAtom(environmentIdsKey(environmentIds)));
  const map = new Map<EnvironmentId, SapConnectionConfig>();
  environmentIds.forEach((id, i) => {
    if (results[i]) map.set(id, results[i]!);
  });
  return map;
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
  environmentId?: EnvironmentId,
  workspaceRoot?: string,
): void {
  if (environmentId === undefined) {
    workspaceIdRequests.clear();
    return;
  }
  const prefix =
    workspaceRoot !== undefined ? `${environmentId}\n${workspaceRoot}\n` : `${environmentId}\n`;
  for (const key of workspaceIdRequests.keys())
    if (key.startsWith(prefix)) workspaceIdRequests.delete(key);
}

export function readSapWorkspaceId(
  connection: SapConnectionConfig,
  workspaceRoot: string,
  threadId: string | undefined,
  projectId?: string,
): Promise<string | null> {
  const key = `${connection.environmentId}\n${workspaceRoot}\n${threadId ?? ""}\n${projectId ?? ""}`;
  const cached = workspaceIdRequests.get(key);
  if (cached !== undefined) return cached;
  const pending = postSapRpcJson(connection, "sap.context", {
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
  }).then((env) => {
    const e = env as {
      ok?: boolean;
      data?: {
        workspaceId?: string;
        workspace?: { workspaceId?: string; id?: string } | null;
        attachable?: { workspaceId?: string } | null;
      } | null;
    } | null;
    const d = e?.ok === true ? e.data : null;
    const cand =
      d?.workspaceId ?? d?.workspace?.workspaceId ?? d?.workspace?.id ?? d?.attachable?.workspaceId;
    const id = typeof cand === "string" && cand.length > 0 ? cand : null;
    if (id === null) workspaceIdRequests.delete(key);
    return id;
  });
  workspaceIdRequests.set(key, pending);
  return pending;
}

let registeredSapRouter: AnyRouter | null = null;
export const setRegisteredSapRouter = (router: AnyRouter | null): void => {
  registeredSapRouter = router;
};
export const readRegisteredSapRouter = (): AnyRouter | null => registeredSapRouter;

export function createSapLinkDispatchContext(input: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly readConnection?: SapLinkDispatchContext["readConnection"] | undefined;
  readonly readActiveWorkspaceId?: SapLinkDispatchContext["readActiveWorkspaceId"] | undefined;
  readonly readWorkspaceId?: SapLinkDispatchContext["readWorkspaceId"] | undefined;
  readonly notify?: SapLinkDispatchContext["notify"] | undefined;
  readonly createClient?: SapLinkDispatchContext["createClient"] | undefined;
}): SapLinkDispatchContext {
  return {
    environmentId: input.environmentId,
    threadRef: input.threadRef,
    cwd: input.cwd,
    ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    ...(input.profileId !== undefined ? { profileId: input.profileId } : {}),
    readConnection: input.readConnection ?? readSapAdeConnection,
    readActiveWorkspaceId: input.readActiveWorkspaceId ?? readSapActiveWorkspaceId,
    readWorkspaceId: input.readWorkspaceId ?? readSapWorkspaceId,
    notify: input.notify ?? notifySap,
    ...(input.createClient !== undefined ? { createClient: input.createClient } : {}),
    openPullRequests: (filter) => {
      void registeredSapRouter?.navigate({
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
