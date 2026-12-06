import { describe, expect, it } from "vite-plus/test";
import {
  createSapApiClient,
  SapRpcError,
  type SapConnectionConfig,
  type SapWebSocketLike,
} from "./sapApiClient";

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
    expect(headers.get("x-sap-ade-surface")).toBe("editor");
    expect(headers.get("x-sap-ade-contribution")).toBe("sap-diff");
    expect(headers.get("x-sap-ade-focused-workspace")).toBe("focused-1");
    expect(JSON.parse(String(call.init?.body))).toEqual({
      params: { workspaceRoot: "/work/tree" },
      caller: { surface: "editor", contributionId: "sap-diff", workspaceId: "w1" },
    });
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

  it("reads the health endpoint", async () => {
    const recorder = recordingFetch(() =>
      jsonResponse({
        ok: true,
        enabled: true,
        version: "0.5.0",
        canOperate: true,
        secretProtection: { protected: true, backend: "keychain" },
        goSidecar: { available: true, executable: "/opt/sap-headless-mcp" },
      }),
    );
    const client = createSapApiClient(connection, { fetch: recorder.fetch });

    const health = await client.getHealth();

    expect(health.version).toBe("0.5.0");
    expect(health.secretProtection.backend).toBe("keychain");
    expect(recorder.calls[0]?.url).toBe("https://t3.example/api/sap-ade/health");
    expect(recorder.calls[0]?.init?.method).toBe("GET");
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
});
