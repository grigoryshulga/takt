import { describe, expect, it } from "vite-plus/test";
import {
  getSharedClientEntry,
  releaseSharedClientEntry,
  retainSharedClientEntry,
} from "../shell/useSapClient";
import {
  confirmOperationTimeoutMs,
  createSapApiClient,
  loadDiffSnapshotPayload,
  SapRpcError,
  type SapConnectionConfig,
  type SapWebSocketLike,
} from "./sapApiClient";
import { writeDiffDocument, type DiffDocumentMetadata } from "./models";
import type { SapServerEvent } from "./sapRpcTypes";

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function recordingFetch(handler: (call: FetchCall) => Response | Promise<Response>): {
  readonly fetch: typeof fetch;
  readonly calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fetchImpl as typeof fetch, calls };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

class FakeSocket implements SapWebSocketLike {
  static instances: FakeSocket[] = [];

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  emit(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }

  drop(): void {
    this.onclose?.({} as CloseEvent);
  }
}

const connection: SapConnectionConfig = {
  environmentId: "test-env",
  httpBaseUrl: "https://t3.example",
};

describe("sapApiClient HTTP", () => {
  it("posts the RPC envelope with caller and auth headers", async () => {
    const recorder = recordingFetch(() => jsonResponse({ ok: true, data: { workspace: null } }));
    const client = createSapApiClient(
      {
        ...connection,
        getAuthHeaders: async ({ method }) =>
          method === "POST" ? { authorization: "Bearer token" } : {},
        getFocusedWorkspaceId: () => "focused-1",
      },
      { fetch: recorder.fetch },
    );

    const result = await client.request(
      "sap.context",
      { workspaceRoot: "/work/tree" },
      { caller: { surface: "editor", contributionId: "sap-diff", workspaceId: "w1" } },
    );

    expect(result).toEqual({ workspace: null });
    expect(recorder.calls).toHaveLength(1);
    const call = recorder.calls[0]!;
    expect(call.url).toBe("https://t3.example/api/sap-ade/rpc/sap.context");
    expect(call.init?.method).toBe("POST");
    expect(call.init?.credentials).toBe("omit");
    const headers = new Headers(call.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer token");
    expect([...headers.keys()].filter((name) => name.startsWith("x-sap-ade-"))).toEqual([]);
    expect(JSON.parse(String(call.init?.body))).toEqual({
      params: { workspaceRoot: "/work/tree" },
      caller: { surface: "editor", contributionId: "sap-diff", workspaceId: "w1" },
    });
  });

  it("falls back to the focused workspace in the JSON body and emits no custom headers", async () => {
    const recorder = recordingFetch(() => jsonResponse({ ok: true, data: { workspace: null } }));
    const client = createSapApiClient(
      {
        ...connection,
        getFocusedWorkspaceId: () => "focused-1",
      },
      { fetch: recorder.fetch },
    );

    await client.request("sap.context", {});

    const call = recorder.calls[0]!;
    const headers = new Headers(call.init?.headers);
    expect([...headers.keys()].filter((name) => name.startsWith("x-sap-ade-"))).toEqual([]);
    expect(JSON.parse(String(call.init?.body))).toEqual({
      params: {},
      caller: { surface: "panel", contributionId: "sap", workspaceId: "focused-1" },
    });
  });

  it("dispatches sap.local.allDiff with workspaceId and returns the snapshot path", async () => {
    const recorder = recordingFetch(() =>
      jsonResponse({ ok: true, data: { path: ".sap-ade-diffs/all.sap-review.diff" } }),
    );
    const client = createSapApiClient(connection, { fetch: recorder.fetch });

    const result = await client.request("sap.local.allDiff", { workspaceId: "ws-all" });

    expect(result).toEqual({ path: ".sap-ade-diffs/all.sap-review.diff" });
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0]?.url).toBe("https://t3.example/api/sap-ade/rpc/sap.local.allDiff");
    expect(JSON.parse(String(recorder.calls[0]?.init?.body))).toMatchObject({
      params: { workspaceId: "ws-all" },
    });
  });

  it("falls back to getFocusedThreadId and preserves explicit caller.threadId", async () => {
    const recorder = recordingFetch(() => jsonResponse({ ok: true, data: { workspace: null } }));
    const client = createSapApiClient(
      {
        ...connection,
        getFocusedWorkspaceId: () => "focused-ws",
        getFocusedThreadId: () => "focused-thread-1",
      },
      { fetch: recorder.fetch },
    );

    await client.request("sap.context", {});
    expect(JSON.parse(String(recorder.calls[0]?.init?.body))).toEqual({
      params: {},
      caller: {
        surface: "panel",
        contributionId: "sap",
        workspaceId: "focused-ws",
        threadId: "focused-thread-1",
      },
    });

    await client.request(
      "sap.context",
      {},
      { caller: { surface: "editor", contributionId: "sap-diff", threadId: "explicit-thread" } },
    );
    expect(JSON.parse(String(recorder.calls[1]?.init?.body))).toEqual({
      params: {},
      caller: {
        surface: "editor",
        contributionId: "sap-diff",
        workspaceId: "focused-ws",
        threadId: "explicit-thread",
      },
    });
  });

  it("appends ticket query parameters and honors explicit credentials", async () => {
    const recorder = recordingFetch(() => jsonResponse({ ok: true, data: { workspace: null } }));
    const client = createSapApiClient(
      {
        ...connection,
        credentials: "include",
        query: { wsTicket: "ticket-1" },
      },
      { fetch: recorder.fetch },
    );

    await client.request("sap.context", {});

    expect(recorder.calls[0]?.url).toBe(
      "https://t3.example/api/sap-ade/rpc/sap.context?wsTicket=ticket-1",
    );
    expect(recorder.calls[0]?.init?.credentials).toBe("include");
  });

  it("normalizes a forbidden RPC into a deterministic SapRpcError", async () => {
    const recorder = recordingFetch(() =>
      jsonResponse(
        {
          ok: false,
          code: "insufficient_scope",
          error: "Insufficient permissions",
          requiredScope: "orchestration:operate",
        },
        403,
      ),
    );
    const client = createSapApiClient(connection, { fetch: recorder.fetch });

    const error = await client
      .request("sap.diff.approve", {
        workspaceId: "w1",
        token: "review",
        reviewDigest: "a".repeat(64),
        confirmed: true,
      })
      .catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(SapRpcError);
    const rpcError = error as SapRpcError;
    expect(rpcError.code).toBe("insufficient_scope");
    expect(rpcError.httpStatus).toBe(403);
    expect(rpcError.requiredScope).toBe("orchestration:operate");
    expect(rpcError.deterministicRejection).toBe(true);
  });

  it("marks a lost connection and a 5xx as non-deterministic", async () => {
    const lost = createSapApiClient(connection, {
      fetch: (async () => {
        throw new TypeError("socket closed");
      }) as typeof fetch,
    });
    const networkError = await lost
      .request("sap.operations.list", { workspaceId: "w1" })
      .catch((cause: unknown) => cause);
    expect(networkError).toBeInstanceOf(SapRpcError);
    expect((networkError as SapRpcError).code).toBe("network_error");
    expect((networkError as SapRpcError).deterministicRejection).toBe(false);

    const gateway = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse({ ok: false, code: "rpc_error", error: "Bad gateway" }, 502)) as typeof fetch,
    });
    const gatewayError = await gateway
      .request("sap.diff.approve", {
        workspaceId: "w1",
        token: "review",
        reviewDigest: "a".repeat(64),
        confirmed: true,
      })
      .catch((cause: unknown) => cause);
    expect((gatewayError as SapRpcError).deterministicRejection).toBe(false);
  });

  it("classifies structured rpc_error and uncertain responses under ADR-0003", async () => {
    const rpcError = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse(
          { ok: false, code: "rpc_error", error: "Invalid object name" },
          200,
        )) as typeof fetch,
    });
    const deterministic = await rpcError
      .request("sap.operations.prepare", {
        workspaceId: "w1",
        name: "sap_write_source",
      })
      .catch((cause: unknown) => cause);
    expect((deterministic as SapRpcError).deterministicRejection).toBe(true);

    const uncertain = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse(
          { ok: false, code: "rpc_error", error: "Outcome unknown", uncertain: true },
          200,
        )) as typeof fetch,
    });
    const uncertainError = await uncertain
      .request("sap.operations.prepare", {
        workspaceId: "w1",
        name: "sap_write_source",
      })
      .catch((cause: unknown) => cause);
    expect((uncertainError as SapRpcError).deterministicRejection).toBe(false);

    const staleReview = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse(
          { ok: false, code: "rpc_error", error: "Review unknown", reviewState: "unknown" },
          200,
        )) as typeof fetch,
    });
    const staleError = await staleReview
      .request("sap.diff.approve", {
        workspaceId: "w1",
        token: "review",
        reviewDigest: "a".repeat(64),
        confirmed: true,
      })
      .catch((cause: unknown) => cause);
    expect((staleError as SapRpcError).deterministicRejection).toBe(false);
  });

  it("treats structured domain errors over HTTP 200 as deterministic and preserves details", async () => {
    const blockerDetails = {
      blocker: {
        kind: "operation_plan",
        id: "plan-9",
        workspaceId: "w2",
        title: "Обновление класса",
        displayRef: "#9",
        state: "unknown",
        diagnostic: "Сбой подтверждения в CTS.",
        uncertainStepIndex: 0,
      },
    };
    const unresolvedClient = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse(
          {
            ok: false,
            code: "SAP_OPERATION_UNRESOLVED",
            error: "Сначала сверьте заявку #9.",
            details: blockerDetails,
          },
          200,
        )) as typeof fetch,
    });
    const unresolvedError = await unresolvedClient
      .request("sap.agent.prepareReview", { workspaceId: "w1", id: "rev-1" })
      .catch((cause: unknown) => cause);
    expect(unresolvedError).toBeInstanceOf(SapRpcError);
    expect((unresolvedError as SapRpcError).code).toBe("SAP_OPERATION_UNRESOLVED");
    expect((unresolvedError as SapRpcError).deterministicRejection).toBe(true);
    expect((unresolvedError as SapRpcError).details).toEqual(blockerDetails);

    for (const code of [
      "ATC_GATE_BLOCKED",
      "ENV_POLICY_DENIED",
      "SAP_AGENT_REVIEW_NOT_FOUND",
      "LANDSCAPE_WRITE_FORBIDDEN",
    ]) {
      const domainClient = createSapApiClient(connection, {
        fetch: (async () =>
          jsonResponse({ ok: false, code, error: `Blocked by ${code}` }, 200)) as typeof fetch,
      });
      const domainError = await domainClient
        .request("sap.agent.prepareReview", { workspaceId: "w1", id: "rev-1" })
        .catch((cause: unknown) => cause);
      expect(domainError).toBeInstanceOf(SapRpcError);
      expect((domainError as SapRpcError).deterministicRejection).toBe(true);
    }

    for (const payload of [
      { ok: false, code: "SAP_OPERATION_UNRESOLVED", error: "Uncertain", reviewState: "unknown" },
      { ok: false, code: "ATC_GATE_BLOCKED", error: "Uncertain", uncertain: true },
      { ok: false, code: "http_error", error: "Gateway error" },
      { ok: false, code: "auth_unavailable", error: "Auth unavailable" },
    ]) {
      const uncertainClient = createSapApiClient(connection, {
        fetch: (async () => jsonResponse(payload, 200)) as typeof fetch,
      });
      const uncertainError = await uncertainClient
        .request("sap.agent.prepareReview", { workspaceId: "w1", id: "rev-1" })
        .catch((cause: unknown) => cause);
      expect(uncertainError).toBeInstanceOf(SapRpcError);
      expect((uncertainError as SapRpcError).deterministicRejection).toBe(false);
    }
  });

  it("treats HTTP 408 and non-JSON proxy responses as uncertain", async () => {
    const timeout = createSapApiClient(connection, {
      fetch: (async () =>
        jsonResponse(
          { ok: false, code: "rpc_error", error: "Proxy timeout" },
          408,
        )) as typeof fetch,
    });
    const timeoutError = await timeout
      .request("sap.operations.confirm", {
        workspaceId: "w1",
        id: "plan-1",
        confirmed: true,
      })
      .catch((cause: unknown) => cause);
    expect((timeoutError as SapRpcError).deterministicRejection).toBe(false);

    const html = createSapApiClient(connection, {
      fetch: (async () =>
        new Response("<html>gateway</html>", {
          status: 400,
          headers: { "content-type": "text/html" },
        })) as typeof fetch,
    });
    const invalidJson = await html.request("sap.context", {}).catch((cause: unknown) => cause);
    expect((invalidJson as SapRpcError).code).toBe("invalid_json");
    expect((invalidJson as SapRpcError).deterministicRejection).toBe(false);
  });

  it("checks response.ok before trusting a success envelope", async () => {
    const client = createSapApiClient(connection, {
      fetch: (async () => jsonResponse({ ok: true, data: { stale: true } }, 500)) as typeof fetch,
    });
    const error = await client.request("sap.context", {}).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SapRpcError);
    expect((error as SapRpcError).code).toBe("http_error");
    expect((error as SapRpcError).deterministicRejection).toBe(false);
  });

  it("wraps auth and health JSON failures as uncertain SapRpcError", async () => {
    const authFailure = createSapApiClient(
      {
        ...connection,
        getAuthHeaders: async () => {
          throw new Error("device hub unavailable");
        },
      },
      { fetch: (async () => jsonResponse({ ok: true, data: {} })) as typeof fetch },
    );
    const authError = await authFailure.request("sap.context", {}).catch((cause: unknown) => cause);
    expect((authError as SapRpcError).code).toBe("auth_unavailable");
    expect((authError as SapRpcError).deterministicRejection).toBe(false);

    const health = createSapApiClient(connection, {
      fetch: (async () =>
        new Response("<html>login</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch,
    });
    const healthError = await health.getHealth().catch((cause: unknown) => cause);
    expect((healthError as SapRpcError).code).toBe("invalid_json");
    expect((healthError as SapRpcError).deterministicRejection).toBe(false);
  });

  it("reads the health endpoint", async () => {
    const recorder = recordingFetch(() =>
      jsonResponse({
        ok: true,
        enabled: true,
        version: "0.5.0",
        canOperate: true,
        secretProtection: { protected: true, backend: "keychain" },
        goSidecar: { available: true, executable: "/opt/sap-ade-sidecar" },
      }),
    );
    const client = createSapApiClient(connection, { fetch: recorder.fetch });

    const health = await client.getHealth();

    expect(health.version).toBe("0.5.0");
    expect(health.secretProtection.backend).toBe("keychain");
    expect(recorder.calls[0]?.url).toBe("https://t3.example/api/sap-ade/health");
    expect(recorder.calls[0]?.init?.method).toBe("GET");
    const headers = new Headers(recorder.calls[0]?.init?.headers);
    expect([...headers.keys()].filter((name) => name.startsWith("x-sap-ade-"))).toEqual([]);
  });

  it("propagates an external abort instead of reporting a network error", async () => {
    const client = createSapApiClient(connection, {
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const fail = () => reject(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            fail();
            return;
          }
          signal?.addEventListener("abort", fail, { once: true });
        });
      }) as typeof fetch,
    });
    const controller = new AbortController();
    const pending = client.request("sap.context", {}, { signal: controller.signal });
    controller.abort();
    const error = await pending.catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe("AbortError");
  });

  it("hydrates a diff snapshot via sap.diff.readSnapshot using token or path", async () => {
    const metadata: DiffDocumentMetadata = {
      version: 1,
      files: [],
      warnings: [],
      reviewDigest: "a".repeat(64),
      token: "review-token-1",
      workspaceId: "w1",
    };
    const rawText = writeDiffDocument(metadata, "");
    const recorder = recordingFetch(() =>
      jsonResponse({
        ok: true,
        data: {
          rawText,
          contentBytes: rawText.length,
          contentDigest: "b".repeat(64),
          document: { ...metadata, rawText },
        },
      }),
    );
    const client = createSapApiClient(connection, { fetch: recorder.fetch });

    const byPath = await loadDiffSnapshotPayload(client, "w1", { path: "/tmp/review.sapdiff" });
    expect(byPath).not.toBeNull();
    expect(byPath?.rawText).toBe(rawText);
    expect(byPath?.contentDigest).toBe("b".repeat(64));
    expect(byPath?.token).toBe("review-token-1");
    expect(byPath?.path).toBe("/tmp/review.sapdiff");
    expect(JSON.parse(String(recorder.calls[0]?.init?.body)).params).toEqual({
      workspaceId: "w1",
      token: "/tmp/review.sapdiff",
    });

    const missing = await loadDiffSnapshotPayload(client, "w1", {});
    expect(missing).toBeNull();
  });

  it("retries a 401 once after refreshing a rejected DPoP access token", async () => {
    const authRequests: Array<{
      readonly method: string;
      readonly url: string;
      readonly rejectedAccessToken?: string | undefined;
    }> = [];
    let attempt = 0;
    const recorder = recordingFetch(() => {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse(
          { ok: false, code: "auth_invalid", error: "Authentication required." },
          401,
        );
      }
      return jsonResponse({ ok: true, data: { settings: true } });
    });
    const client = createSapApiClient(
      {
        ...connection,
        getAuthHeaders: async (req) => {
          authRequests.push(req);
          const token = req.rejectedAccessToken ? "fresh-token" : "stale-token";
          return { Authorization: `DPoP ${token}`, DPoP: `proof-${token}` };
        },
      },
      { fetch: recorder.fetch },
    );

    const data = await client.request("sap.settings", {});
    expect(data).toEqual({ settings: true });
    expect(recorder.calls).toHaveLength(2);
    expect(authRequests).toEqual([
      { method: "POST", url: "https://t3.example/api/sap-ade/rpc/sap.settings" },
      {
        method: "POST",
        url: "https://t3.example/api/sap-ade/rpc/sap.settings",
        rejectedAccessToken: "stale-token",
      },
    ]);
    expect(new Headers(recorder.calls[1]?.init?.headers).get("authorization")).toBe(
      "DPoP fresh-token",
    );
  });

  it("does not loop on 401 when the auth provider returns the same DPoP token", async () => {
    const recorder = recordingFetch(() =>
      jsonResponse({ ok: false, code: "auth_invalid", error: "Authentication required." }, 401),
    );
    const client = createSapApiClient(
      {
        ...connection,
        getAuthHeaders: async () => ({ Authorization: "DPoP same-token", DPoP: "proof" }),
      },
      { fetch: recorder.fetch },
    );

    await expect(client.getHealth()).rejects.toMatchObject({ httpStatus: 401 });
    expect(recorder.calls).toHaveLength(1);
  });
});

describe("sapApiClient WebSocket", () => {
  it("streams events and dispatches a synthetic reconcile after reconnect", async () => {
    FakeSocket.instances = [];
    const scheduled: { task: () => void; delay: number }[] = [];
    const events: string[] = [];
    const client = createSapApiClient(
      { ...connection, getWsUrl: () => "/api/sap-ade/ws?wsTicket=ticket-1" },
      {
        createWebSocket: (url) => new FakeSocket(url),
        scheduleReconnect: (task, delay) => {
          scheduled.push({ task, delay });
          return () => {};
        },
      },
    );

    const unsubscribe = client.subscribeEvents((event) => {
      events.push(event.topic);
    });
    await flushMicrotasks();

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]?.url).toBe("wss://t3.example/api/sap-ade/ws?wsTicket=ticket-1");

    const socket = FakeSocket.instances[0]!;
    socket.emit({ type: "ready", canOperate: true, timestamp: 1 });
    socket.emit({
      type: "event",
      topic: "sap.status.changed",
      payload: { workspaceId: "w1", pendingApprovals: 3 },
      timestamp: 2,
    });
    expect(events).toEqual(["sap.status.changed"]);

    socket.drop();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.delay).toBe(500);
    scheduled[0]?.task();
    await flushMicrotasks();

    expect(FakeSocket.instances).toHaveLength(2);
    const reconnected = FakeSocket.instances[1]!;
    reconnected.emit({ type: "ready", canOperate: true, timestamp: 3 });
    expect(events.slice(-2)).toEqual(["sap.binding.changed", "sap.operations.changed"]);

    reconnected.emit({
      type: "event",
      topic: "sap.view.opened",
      payload: {
        workspaceId: "w1",
        viewKind: "table",
        viewId: "table-1",
        document: { tableName: "T000", kind: "table" },
      },
      timestamp: 4,
    });
    expect(events.at(-1)).toBe("sap.view.opened");

    unsubscribe();
    expect(reconnected.closed).toBe(true);
    reconnected.emit({
      type: "event",
      topic: "sap.agent.changed",
      payload: { workspaceId: "w1" },
      timestamp: 5,
    });
    expect(events.at(-1)).toBe("sap.view.opened");
  });

  it("uses the default /ws/sap-ade path for same-origin connections", async () => {
    FakeSocket.instances = [];
    const client = createSapApiClient(
      { ...connection, httpBaseUrl: "" },
      { createWebSocket: (url) => new FakeSocket(url) },
    );
    const unsubscribe = client.subscribeEvents(() => {});
    await flushMicrotasks();
    expect(FakeSocket.instances[0]?.url).toBe("ws://localhost/ws/sap-ade");
    unsubscribe();
  });

  it("normalizes notification body and id/item status payloads", async () => {
    FakeSocket.instances = [];
    const events: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;

    socket.emit({
      type: "event",
      topic: "sap.notification",
      payload: { title: "SAP", body: "Готово", tone: "success" },
      timestamp: 1,
    });
    socket.emit({
      type: "event",
      topic: "sap.status.changed",
      payload: { id: "evt-1", workspaceId: "w1", item: { pendingApprovals: 7 } },
      timestamp: 2,
    });
    socket.emit({
      type: "event",
      topic: "sap.view.opened",
      payload: {
        workspaceId: "w1",
        viewKind: "diff",
        viewId: "diff-1",
        token: "token-1",
        contentBytes: 42,
        contentDigest: "c".repeat(64),
        document: null,
      },
      timestamp: 3,
    });

    expect(events[0]).toMatchObject({
      topic: "sap.notification",
      title: "SAP",
      message: "Готово",
      tone: "success",
    });
    expect(events[1]).toMatchObject({
      topic: "sap.status.changed",
      id: "evt-1",
      workspaceId: "w1",
      pendingApprovals: 7,
    });
    expect(events[2]).toMatchObject({
      topic: "sap.view.opened",
      viewKind: "diff",
      token: "token-1",
      contentBytes: 42,
      contentDigest: "c".repeat(64),
      document: null,
    });
    unsubscribe();
  });

  it("shares one WebSocket across all subscribers of a client", async () => {
    FakeSocket.instances = [];
    const first: SapServerEvent[] = [];
    const second: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribeFirst = client.subscribeEvents((event) => first.push(event));
    const unsubscribeSecond = client.subscribeEvents((event) => second.push(event));
    await flushMicrotasks();

    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.instances[0]!;
    socket.emit({
      type: "event",
      topic: "sap.notification",
      payload: { message: "Общее" },
      timestamp: 1,
    });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);

    unsubscribeFirst();
    expect(socket.closed).toBe(false);
    socket.emit({
      type: "event",
      topic: "sap.notification",
      payload: { message: "Второй" },
      timestamp: 2,
    });
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);

    unsubscribeSecond();
    expect(socket.closed).toBe(true);
  });

  it("appends ticket query parameters to the WebSocket URL", async () => {
    FakeSocket.instances = [];
    const client = createSapApiClient(
      { ...connection, query: { wsTicket: "ticket-2" } },
      { createWebSocket: (url) => new FakeSocket(url) },
    );
    const unsubscribe = client.subscribeEvents(() => {});
    await flushMicrotasks();
    expect(FakeSocket.instances[0]?.url).toBe("wss://t3.example/ws/sap-ade?wsTicket=ticket-2");
    unsubscribe();
  });

  it("parses sap.operations.progress frames and drops incomplete ones", async () => {
    FakeSocket.instances = [];
    const events: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;

    socket.emit({
      type: "event",
      topic: "sap.operations.progress",
      payload: {
        workspaceId: "w1",
        planId: "plan-7",
        kind: "batch",
        phase: "step_running",
        state: "submitting",
        stepIndex: 1,
        totalSteps: 3,
        objectType: "CLAS",
        objectName: "ZCL_ORDER",
        stepStates: ["confirmed", "running", "pending"],
        pct: 45,
        task: "DEVK900101",
      },
      timestamp: 10,
    });
    socket.emit({
      type: "event",
      topic: "sap.operations.progress",
      payload: {
        workspaceId: "w1",
        planId: "plan-7",
        kind: "invalid",
      },
      timestamp: 11,
    });

    expect(events).toEqual([
      {
        topic: "sap.operations.progress",
        workspaceId: "w1",
        planId: "plan-7",
        kind: "batch",
        phase: "step_running",
        state: "submitting",
        stepIndex: 1,
        totalSteps: 3,
        objectType: "CLAS",
        objectName: "ZCL_ORDER",
        stepStates: ["confirmed", "running", "pending"],
        pct: 45,
        task: "DEVK900101",
      },
    ]);

    socket.emit({
      type: "event",
      topic: "sap.operations.progress",
      payload: {
        workspaceId: "w1",
        planId: "plan-8",
        kind: "operation",
        phase: "settled",
        state: "failed_preflight",
        stepIndex: 0,
        totalSteps: 1,
        pct: 100,
        errorMessage: "Операция не поддерживается.",
      },
      timestamp: 12,
    });
    expect(events.at(-1)).toEqual({
      topic: "sap.operations.progress",
      workspaceId: "w1",
      planId: "plan-8",
      kind: "operation",
      phase: "settled",
      state: "failed_preflight",
      stepIndex: 0,
      totalSteps: 1,
      pct: 100,
      errorMessage: "Операция не поддерживается.",
    });
    unsubscribe();
  });

  it("parses sap.panel.open as sap.navigation and preserves viewKind history on sap.view.opened", async () => {
    FakeSocket.instances = [];
    const events: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;

    socket.emit({
      type: "event",
      topic: "sap.panel.open",
      payload: { panel: "repository", workspaceId: "w1", threadId: "t1" },
      timestamp: 20,
    });
    socket.emit({
      type: "event",
      topic: "sap.panel.open",
      payload: { panel: "operations", workspaceId: "w1" },
      timestamp: 21,
    });
    socket.emit({
      type: "event",
      topic: "sap.view.opened",
      payload: {
        workspaceId: "w1",
        viewKind: "history",
        viewId: "hist-1",
        snapshotPath: ".sap-ade-history/zcl_demo.json",
        document: { objectType: "CLAS", objectName: "ZCL_DEMO" },
      },
      timestamp: 22,
    });

    expect(events).toEqual([
      { topic: "sap.navigation", panel: "repository", workspaceId: "w1" },
      { topic: "sap.navigation", panel: "operations", workspaceId: "w1" },
      {
        topic: "sap.view.opened",
        workspaceId: "w1",
        viewKind: "history",
        viewId: "hist-1",
        snapshotPath: ".sap-ade-history/zcl_demo.json",
        document: { objectType: "CLAS", objectName: "ZCL_DEMO" },
      },
    ]);
    unsubscribe();
  });

  it("keeps shared useSapClient entry alive across React StrictMode mount/unmount/remount without duplicating clients", async () => {
    const strictConnection: SapConnectionConfig = {
      environmentId: "env-strictmode",
      httpBaseUrl: "https://t3.example",
    };
    const key = `${strictConnection.environmentId}\u0000${strictConnection.httpBaseUrl}`;

    const entryA = getSharedClientEntry(key, strictConnection);
    expect(retainSharedClientEntry(key, entryA)).toEqual({ canonical: entryA, switched: false });
    // StrictMode cleanup followed synchronously by remount before microtask eviction runs
    releaseSharedClientEntry(key, entryA);
    expect(retainSharedClientEntry(key, entryA)).toEqual({ canonical: entryA, switched: false });
    await flushMicrotasks();

    // A second consumer mounting afterwards must reuse the exact same SapApiClient
    const entryB = getSharedClientEntry(key, strictConnection);
    expect(entryB).toBe(entryA);
    expect(entryB.client).toBe(entryA.client);
    expect(retainSharedClientEntry(key, entryB)).toEqual({ canonical: entryA, switched: false });

    // Only once all consumers truly unmount does the entry get evicted
    releaseSharedClientEntry(key, entryA);
    releaseSharedClientEntry(key, entryB);
    await flushMicrotasks();

    const entryAfterEvict = getSharedClientEntry(key, strictConnection);
    expect(entryAfterEvict).not.toBe(entryA);
    releaseSharedClientEntry(key, entryAfterEvict);
    await flushMicrotasks();
  });

  it("parses sap.collision.ownershipChanged events for claimed and released transitions and drops invalid frames", async () => {
    FakeSocket.instances = [];
    const events: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;

    socket.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "claimed",
        severity: "error",
        reason: "batch_prepared",
        workspaceId: "ws-sibling",
        targetThreadId: "thread-sibling",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        methods: ["CALC_VAT", ""],
        ownerWorkspaceId: "ws-owner",
        ownerThreadId: "thread-owner",
        ownerWorktreePath: "/worktrees/vat",
        ownerBatchId: "batch-1",
        ownerDisplayRef: "PR#5",
        ownerBranch: "feat/vat",
        ownerName: "Расчёт НДС",
        agentSignal: "Объект CLAS ZCL_ORDER_PROCESSOR занят подготовленной публикацией.",
      },
      timestamp: 30,
    });
    socket.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "released",
        severity: "none",
        reason: "published",
        workspaceId: "ws-sibling",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        agentSignal: "Публикация ZCL_ORDER_PROCESSOR завершена, блокировка снята.",
      },
      timestamp: 31,
    });
    // Invalid payload missing required agentSignal must be ignored
    socket.emit({
      type: "event",
      topic: "sap.collision.ownershipChanged",
      payload: {
        transition: "claimed",
        severity: "error",
        reason: "batch_prepared",
        workspaceId: "ws-sibling",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
      },
      timestamp: 32,
    });

    expect(events).toEqual([
      {
        topic: "sap.collision.ownershipChanged",
        transition: "claimed",
        severity: "error",
        reason: "batch_prepared",
        workspaceId: "ws-sibling",
        targetThreadId: "thread-sibling",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        methods: ["CALC_VAT"],
        ownerWorkspaceId: "ws-owner",
        ownerThreadId: "thread-owner",
        ownerWorktreePath: "/worktrees/vat",
        ownerBatchId: "batch-1",
        ownerDisplayRef: "PR#5",
        ownerBranch: "feat/vat",
        ownerName: "Расчёт НДС",
        agentSignal: "Объект CLAS ZCL_ORDER_PROCESSOR занят подготовленной публикацией.",
      },
      {
        topic: "sap.collision.ownershipChanged",
        transition: "released",
        severity: "none",
        reason: "published",
        workspaceId: "ws-sibling",
        objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        agentSignal: "Публикация ZCL_ORDER_PROCESSOR завершена, блокировка снята.",
      },
    ]);
    unsubscribe();
  });

  it("scales confirmOperationTimeoutMs by step count within [180s, 600s]", () => {
    expect(confirmOperationTimeoutMs()).toBe(180_000);
    expect(confirmOperationTimeoutMs(0)).toBe(180_000);
    expect(confirmOperationTimeoutMs(1)).toBe(180_000);
    expect(confirmOperationTimeoutMs(2)).toBe(180_000);
    expect(confirmOperationTimeoutMs(3)).toBe(270_000);
    expect(confirmOperationTimeoutMs(5)).toBe(450_000);
    expect(confirmOperationTimeoutMs(10)).toBe(600_000);
  });

  it("parses sap.bugReport.* WebSocket frames into typed SapServerEvent payloads and ignores malformed ones safely", async () => {
    FakeSocket.instances = [];
    const events: SapServerEvent[] = [];
    const client = createSapApiClient(connection, {
      createWebSocket: (url) => new FakeSocket(url),
    });
    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances[0]!;

    // Malformed frame missing reportId is ignored safely
    socket.emit({
      type: "event",
      topic: "sap.bugReport.pending",
      payload: { workspaceId: "w1", status: "pending_consent", mode: "consent" },
      timestamp: 39,
    });
    expect(events).toEqual([]);

    socket.emit({
      type: "event",
      topic: "sap.bugReport.pending",
      payload: {
        workspaceId: "w1",
        threadId: "t1",
        reportId: "rep-1",
        status: "pending_consent",
        mode: "consent",
        title: "Таймаут активации класса",
        component: "sidecar",
        severity: "high",
        metadata: {
          taktVersion: "1.2.6",
          sidecarVersion: "1.2.6",
          os: "Linux x86_64",
          environment: "DEV",
        },
        redactionsApplied: ["secrets"],
      },
      timestamp: 40,
    });

    socket.emit({
      type: "event",
      topic: "sap.bugReport.submitted",
      payload: {
        workspaceId: "w1",
        reportId: "rep-2",
        status: "submitted",
        mode: "auto",
        title: "Автоотчёт",
        component: "sidecar",
        severity: "medium",
        issueIid: 74,
        issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
        metadata: {
          taktVersion: "1.2.6",
          sidecarVersion: "1.2.6",
          os: "Linux x86_64",
          environment: "DEV",
        },
      },
      timestamp: 41,
    });

    socket.emit({
      type: "event",
      topic: "sap.bugReport.updated",
      payload: {
        workspaceId: "w1",
        reportId: "rep-1",
        status: "failed",
        mode: "consent",
        error: "glab not authenticated",
        errorCode: "glab_not_authenticated",
        hint: "glab auth login --hostname gitlab.example.com",
        agentSignal: "Bug report failed",
        metadata: { taktVersion: "1.2.6", sidecarVersion: "1.2.6", os: "Linux x86_64" },
      },
      timestamp: 42,
    });

    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      topic: "sap.bugReport.pending",
      reportId: "rep-1",
      status: "pending_consent",
      mode: "consent",
      workspaceId: "w1",
      threadId: "t1",
      component: "sidecar",
      severity: "high",
    });
    expect(events[1]).toMatchObject({
      topic: "sap.bugReport.submitted",
      reportId: "rep-2",
      status: "submitted",
      mode: "auto",
      issueIid: 74,
      issueUrl: "https://gitlab.example.com/team/takt/-/issues/74",
    });
    expect(events[2]).toMatchObject({
      topic: "sap.bugReport.updated",
      reportId: "rep-1",
      status: "failed",
      errorCode: "glab_not_authenticated",
      hint: "glab auth login --hostname gitlab.example.com",
      agentSignal: "Bug report failed",
    });

    socket.emit({
      type: "event",
      topic: "sap.status.changed",
      payload: { workspaceId: "w1", pendingApprovals: 1 },
      timestamp: 43,
    });
    expect(events[3]).toEqual({
      topic: "sap.status.changed",
      workspaceId: "w1",
      pendingApprovals: 1,
    });
    unsubscribe();
  });

  it("exposes typed bug-reporting helper methods on SapApiClient", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ ok: true, data: { ok: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const client = createSapApiClient(connection, { fetch: fetchMock });
    await client.settingsSetBugReporting!({
      revision: 2,
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    await client.bugReportsList!({});
    await client.bugReportsGet!({ reportId: "rep-1" });
    await client.bugReportsConfirm!({ reportId: "rep-1" });
    await client.bugReportsReject!({ reportId: "rep-1", reason: "dup" });
    await client.bugReportsCheckGlab!({
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/api/sap-ade/rpc/sap.settingsSetBugReporting",
      "/api/sap-ade/rpc/sap.bugReports.list",
      "/api/sap-ade/rpc/sap.bugReports.get",
      "/api/sap-ade/rpc/sap.bugReports.confirm",
      "/api/sap-ade/rpc/sap.bugReports.reject",
      "/api/sap-ade/rpc/sap.bugReports.checkGlab",
    ]);
  });

  it("decodes 3-field sap.binding.changed events including empty profileId unbind and skips focus fallback on sap.binding.*", async () => {
    const events: unknown[] = [];
    const client = createSapApiClient(
      {
        ...connection,
        getFocusedWorkspaceId: () => "ws-focused",
        getFocusedThreadId: () => "thread-focused",
      },
      {
        createWebSocket: (url) => new FakeSocket(url),
        fetch: async (input, init) => {
          const url = String(input);
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          if (url.endsWith("/sap.binding.get")) {
            return new Response(
              JSON.stringify({
                ok: true,
                data: {
                  threadId: body.params?.threadId,
                  version: 1,
                  profileId: "",
                  source: "manual",
                  mode: "unbound",
                  mixed: false,
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ ok: true, data: { ok: true } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );

    const unsubscribe = client.subscribeEvents((event) => events.push(event));
    await flushMicrotasks();
    const socket = FakeSocket.instances.at(-1)!;
    socket.emit({
      type: "event",
      topic: "sap.binding.changed",
      payload: { threadId: "t-1", profileId: "erp-dev", source: "manual" },
      timestamp: 10,
    });
    socket.emit({
      type: "event",
      topic: "sap.binding.changed",
      payload: { threadId: "t-1", profileId: "", source: "manual" },
      timestamp: 11,
    });
    socket.emit({
      type: "event",
      topic: "sap.binding.changed",
      payload: { workspaceId: "ws-legacy" },
      timestamp: 12,
    });

    expect(events).toEqual([
      { topic: "sap.binding.changed", threadId: "t-1", profileId: "erp-dev", source: "manual" },
      { topic: "sap.binding.changed", threadId: "t-1", profileId: "", source: "manual" },
      { topic: "sap.binding.changed", workspaceId: "ws-legacy" },
    ]);
    unsubscribe();

    const capturedCallers: Array<Record<string, unknown>> = [];
    let getCalls = 0;
    const isolatedClient = createSapApiClient(
      {
        ...connection,
        getFocusedWorkspaceId: () => "ws-wrong",
        getFocusedThreadId: () => "thread-wrong",
      },
      {
        fetch: async (_input, init) => {
          getCalls += 1;
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          capturedCallers.push((body.caller ?? {}) as Record<string, unknown>);
          return new Response(
            JSON.stringify({
              ok: true,
              data: {
                threadId: "t-card",
                version: getCalls,
                profileId: "erp-dev",
                source: "auto",
                mode: "bound",
                mixed: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );

    const [first, second] = await Promise.all([
      isolatedClient.bindingGet!(
        { threadId: "t-card" },
        { caller: { surface: "panel", contributionId: "sap", threadId: "t-card" } },
      ),
      isolatedClient.bindingGet!(
        { threadId: "t-card" },
        { caller: { surface: "panel", contributionId: "sap", threadId: "t-card" } },
      ),
    ]);

    expect(getCalls).toBe(1);
    expect(first.version).toBe(second.version);
    expect(capturedCallers[0]).toEqual({
      surface: "panel",
      contributionId: "sap",
      threadId: "t-card",
    });

    const third = await isolatedClient.bindingGet!(
      { threadId: "t-card" },
      { caller: { surface: "panel", contributionId: "sap", threadId: "t-card" } },
    );
    expect(getCalls).toBe(2);
    expect(third.version).not.toBe(first.version);
  });

  it("parses optional v1.6.0 CoreFailure payloads and keeps deterministicRejection false for unknown/partial effects (#263, #267)", async () => {
    const unknownEffectClient = createSapApiClient(connection, {
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: "SAP_READBACK_UNVERIFIABLE",
            error: "Readback could not confirm object state.",
            failure: {
              code: "SAP_READBACK_UNVERIFIABLE",
              phase: "verify_readback",
              effect: "unknown",
              retry: "after_reconcile",
              message: "Readback could not confirm object state.",
              details: { objectName: "ZCL_DEMO" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    await expect(
      unknownEffectClient.request("sap.pr.merge", { prId: "pr-1" }),
    ).rejects.toMatchObject({
      name: "SapRpcError",
      code: "SAP_READBACK_UNVERIFIABLE",
      deterministicRejection: false,
      failure: {
        code: "SAP_READBACK_UNVERIFIABLE",
        phase: "verify_readback",
        effect: "unknown",
        retry: "after_reconcile",
        details: { objectName: "ZCL_DEMO" },
      },
    });

    const confirmedEffectClient = createSapApiClient(connection, {
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: "CHECKPOINT_SYNC_FAILED",
            error: "SAP publish confirmed, local checkpoint failed.",
            failure: {
              code: "CHECKPOINT_SYNC_FAILED",
              phase: "checkpoint_pending",
              effect: "confirmed",
              retry: "safe",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    await expect(
      confirmedEffectClient.request("sap.pr.merge", { prId: "pr-1" }),
    ).rejects.toMatchObject({
      name: "SapRpcError",
      code: "CHECKPOINT_SYNC_FAILED",
      deterministicRejection: false,
      failure: {
        code: "CHECKPOINT_SYNC_FAILED",
        phase: "checkpoint_pending",
        effect: "confirmed",
        retry: "safe",
      },
    });

    const deterministicClient = createSapApiClient(connection, {
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: "LANDSCAPE_ENV_UNKNOWN",
            error: "Unknown environment.",
            failure: {
              code: "LANDSCAPE_ENV_UNKNOWN",
              effect: "none",
              retry: "after_user_action",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    await expect(
      deterministicClient.request("sap.context", { workspaceId: "ws-1" }),
    ).rejects.toMatchObject({
      name: "SapRpcError",
      code: "LANDSCAPE_ENV_UNKNOWN",
      deterministicRejection: true,
      failure: {
        code: "LANDSCAPE_ENV_UNKNOWN",
        effect: "none",
        retry: "after_user_action",
      },
    });

    // Legacy v1.5.0 envelope without `failure` preserves exact prior behavior
    const legacyClient = createSapApiClient(connection, {
      fetch: async () =>
        new Response(
          JSON.stringify({
            ok: false,
            code: "ENV_POLICY_DENIED",
            error: "Blocked by policy.",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    await expect(
      legacyClient.request("sap.context", { workspaceId: "ws-1" }),
    ).rejects.toMatchObject({
      name: "SapRpcError",
      code: "ENV_POLICY_DENIED",
      deterministicRejection: true,
      failure: undefined,
    });
  });
});
