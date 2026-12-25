// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates Block C first-thread workspace resolution recovery without booting a live server.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { SapRightPanelHost } from "../sapAdePanels";

const envId = EnvironmentId.make("env-first-thread");
const projectId = ProjectId.make("proj-first-thread");
const draftThreadRef = scopeThreadRef(envId, ThreadId.make("draft-thread-1"));
const workspaceId = "ws-first-1";

const mockState = vi.hoisted(() => ({
  readWorkspaceImpl: vi.fn<() => Promise<string | null>>(async () => null),
  eventListeners: new Set<
    (event: { readonly topic: string; readonly payload: Record<string, unknown> }) => void
  >(),
  connection: {
    environmentId: "env-first-thread",
    httpBaseUrl: "http://sap-first-thread.test",
  } satisfies SapConnectionConfig,
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => vi.fn(),
}));

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: () => null as never,
}));

vi.mock(import("../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: () => vi.fn() as never,
}));

vi.mock(import("../sapAde"), async (original) => ({
  ...(await original()),
  useSapAdeConnection: () => mockState.connection,
  readSapWorkspaceId: () => mockState.readWorkspaceImpl(),
  invalidateSapWorkspaceIdCache: () => {},
  recordSapActiveWorkspace: () => {},
  retainSapActiveWorkspace: () => () => {},
  notifySap: () => {},
}));

vi.mock(import("./sapBindingsStore"), async (original) => ({
  ...(await original()),
  subscribeSapEnvironmentEvents: (
    _envId: unknown,
    _connection: unknown,
    listener: (event: {
      readonly topic: string;
      readonly payload: Record<string, unknown>;
    }) => void,
  ) => {
    mockState.eventListeners.add(listener);
    return () => {
      mockState.eventListeners.delete(listener);
    };
  },
}));

class SilentWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close() {}
}

describe("takt #47 Block C: right SAP panel auto-refresh after first thread creation", () => {
  it("recovers automatically from initial null workspace resolution without manual page refresh when sap.binding.changed arrives or serverThreadId promotes", async () => {
    const originalFetch = globalThis.fetch;
    const originalWebSocket = globalThis.WebSocket;
    mockState.eventListeners.clear();
    mockState.readWorkspaceImpl.mockReset();

    let ready = false;
    mockState.readWorkspaceImpl.mockImplementation(async () => (ready ? workspaceId : null));

    globalThis.WebSocket = SilentWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://sap-first-thread.test/api/sap-ade/rpc/")) {
        const method = decodeURIComponent(
          url.slice("http://sap-first-thread.test/api/sap-ade/rpc/".length).split("?")[0] ?? "",
        );
        const data =
          method === "sap.context"
            ? {
                workspace: {
                  workspaceId,
                  profile: { id: "prof-erp", label: "ERP", system: "DEV", client: "110" },
                  transports: ["DEVK900101"],
                },
                attachable: null,
                canOperate: true,
              }
            : method === "sap.local.list"
              ? {
                  files: [],
                  offset: 0,
                  pageSize: 50,
                  total: 0,
                  hasUncommitted: false,
                  uncommittedCount: 0,
                  enabled: true,
                  attempts: {},
                  classes: {},
                  sourceAttempts: {},
                  sources: {},
                }
              : method === "sap.workspacePackages"
                ? {
                    total: 0,
                    incomplete: false,
                    hierarchyIncomplete: false,
                    pageSize: 50,
                    groupOffset: 0,
                    groupTotal: 0,
                    groups: [],
                    contents: null,
                    version: 1,
                    generation: 1,
                    failures: [],
                    stale: [],
                    summaries: [],
                  }
                : method === "sap.operations.list" || method === "sap.operations.recovery.list"
                  ? []
                  : {};
        return new Response(JSON.stringify({ ok: true, data }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return originalFetch(input);
    }) as typeof fetch;

    try {
      await using screen = await render(
        <div className="h-[640px] w-[480px]">
          <SapRightPanelHost
            environmentId={envId}
            onOpenFile={() => {}}
            projectId={projectId}
            serverThreadId={null}
            threadRef={draftThreadRef}
            visible
            workspaceRoot="/tmp/first-sap-worktree"
          />
        </div>,
      );

      // Initially unresolved before backend finishes attaching/initializing the first thread's worktree.
      // Use toHaveBeenCalled() rather than an exact count: bounded retries in useResolvedSapPanelWorkspace
      // (WORKSPACE_RESOLVE_RETRY_DELAYS_MS) can fire again before this wait settles under CI load.
      await vi.waitFor(() => {
        expect(mockState.readWorkspaceImpl).toHaveBeenCalled();
        expect(screen.container.textContent).toContain("Каталог не выбран");
      });

      // Backend finishes binding the first worktree and emits sap.binding.changed
      ready = true;
      for (const listener of mockState.eventListeners) {
        listener({ topic: "sap.binding.changed", payload: { workspaceId } });
      }

      // Panel auto-resolves without manual refresh and exits "Каталог не выбран"
      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
        expect(screen.container.textContent).not.toContain("Каталог не выбран");
      });
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.WebSocket = originalWebSocket;
      useSapStore.getState().disposeWorkspace(workspaceId);
      mockState.eventListeners.clear();
    }
  });
});
