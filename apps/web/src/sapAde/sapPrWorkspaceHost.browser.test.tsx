import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { SapUiNotification } from "@sap-ade/ui/lane-contracts";
import type { SapPullRequest, SapTransportsInspectResult } from "@sap-ade/ui/rpc-types";
import { useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";
import { useRightPanelStore } from "../rightPanelStore";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import type { SapPrWorkspaceRendererProps } from "./prRendererBoundary";
import { invalidateVerifiedProfilesCache } from "./sapLinks";
import { SapPrWorkspaceHost } from "./sapPrWorkspaceHost";
import { recordSapActiveWorkspace } from "./sapRuntime";

const ENV_ID = EnvironmentId.make("env-pr-host");
const PROJECT_ID = ProjectId.make("proj-pr-host");
const REPO = "sap-pr/dev-main";
const MISSING_PROFILE_UUID = "550e8400-e29b-41d4-a716-446655440000";

const DEFAULT_PROFILES = [
  { id: "prof-active", label: "DEV", system: "DEV", client: "100", baseUrl: "https://sap.local" },
  { id: "prof-pr", label: "TEST", system: "TEST", client: "200", baseUrl: "https://sap.local" },
] as const;

const INSPECT_RESULT: SapTransportsInspectResult = {
  viewer: "DEVELOPER",
  env: "DEV",
  writable: true,
  trkorr: "DEVK900142",
  description: "Fix transport navigation",
  owner: "DEVELOPER",
  status: "D",
  statusCode: "D",
  type: "K",
  requestType: "K",
  requestTypeLabel: "Workbench",
  targetSystem: "TEST",
  createdAt: "2026-12-26T10:00:00.000Z",
  changedAt: "2026-12-26T10:00:00.000Z",
  isOwn: true,
  objectCount: 1,
  objectsTruncated: false,
  route: [],
  tasks: [],
  objects: [
    {
      pgmid: "R3TR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SVC",
      description: "Order service",
      lockFlag: false,
      navigable: true,
      sapUri: "sap://object/CLAS/ZCL_ORDER_SVC",
      taskTrkorr: "",
    },
  ],
};

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-99",
    number: 99,
    repository: REPO,
    workspaceId: "ws-pr",
    profileId: "prof-pr",
    baseEnv: "DEV",
    title: "PR #99 transport link",
    state: "open",
    transport: "DEVK900142",
    commits: [
      {
        oid: "abc1234",
        contentHash: "hash-abc1234",
        title: "feat: transport link",
        createdAt: "2026-12-26T10:00:00.000Z",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
      },
    ],
    createdAt: "2026-12-26T10:00:00.000Z",
    updatedAt: "2026-12-26T10:00:00.000Z",
    ...overrides,
  };
}

function createFakeClient(opts?: {
  readonly profiles?: readonly Record<string, unknown>[];
  readonly rpcCalls?: Array<{
    readonly method: string;
    readonly params: unknown;
    readonly options?: unknown;
  }>;
  readonly diffFiles?: readonly Record<string, unknown>[];
}): SapApiClient {
  const profiles = opts?.profiles ?? DEFAULT_PROFILES;
  const rpcCalls = opts?.rpcCalls ?? [];
  return {
    request: async (method: string, params: unknown, options?: unknown) => {
      rpcCalls.push({ method, params, options });
      if (method === "sap.settings") return { profiles };
      if (method === "sap.transports.inspect") return INSPECT_RESULT;
      if (method === "sap.transport.importHistory") return { available: false, systems: [] };
      if (method === "sap.classOverview") return { name: "ZCL_ORDER_SVC", methods: [] };
      if (method === "sap.pr.diff") return { files: opts?.diffFiles ?? [], unifiedDiff: "" };
      if (method === "sap.pr.activity") return { comments: [], reviewThreads: [] };
      if (method === "sap.pr.get") return {};
      if (method === "sap.unit.run")
        return {
          status: "passed",
          summary: { total: 1, passed: 1, failed: 0, errors: 0, skipped: 0 },
          classes: [],
        };
      if (method === "sap.atc.check")
        return { findings: [], summary: { total: 0, p1: 0, p2: 0, p3: 0 } };
      return {};
    },
  } as unknown as SapApiClient;
}

function makeHostProps(
  overrides: Partial<SapPrWorkspaceRendererProps> = {},
): SapPrWorkspaceRendererProps {
  const reference = {
    projectId: PROJECT_ID,
    host: "sap-pr.local",
    repository: REPO,
    number: 99,
  };
  return {
    environmentId: ENV_ID,
    reference,
    resolvedReference: reference,
    decision: { renderer: "sap-workspace", isSap: true, reason: "reference-host" },
    onFallbackToUpstream: vi.fn(),
    shortcutsEnabled: false,
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: false,
      isWeb: true,
      isDesktop: false,
    }),
    initialTab: "code",
    ...overrides,
  };
}

function makeConnection(): SapConnectionConfig {
  return { environmentId: ENV_ID, httpBaseUrl: "http://127.0.0.1:0" };
}

function useTransportHostTestScope(): Disposable {
  const reset = () => {
    invalidateVerifiedProfilesCache();
    recordSapActiveWorkspace(ENV_ID, null);
    useRightPanelStore.setState({ byThreadKey: {} });
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {}, sapPrByKey: {} });
  };
  reset();
  return { [Symbol.dispose]: reset };
}

describe("SapPrWorkspaceHost transport navigation (#310)", () => {
  it("opens CTS tab directly without an empty SAP tab in thread mode when SAP tab was never mounted (scenarios 1, 5, 6)", async () => {
    using _scope = useTransportHostTestScope();
    const threadRef = { environmentId: ENV_ID, threadId: ThreadId.make("t-1") };
    const notify = vi.fn<(n: SapUiNotification) => void>();
    const client = createFakeClient();
    useSapStore.getState().hydratePrs([makePr({ workspaceId: "ws-pr", profileId: "prof-pr" })], {
      environmentId: ENV_ID,
    });

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => null,
            readWorkspaceId: async () => null,
          }}
          environmentId={ENV_ID}
          isConnected
          navigation={{ notify }}
          threadRef={threadRef}
        >
          <SapPrWorkspaceHost {...makeHostProps({ context: "thread", threadRef })} />
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    const link = screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]');
    expect(link).not.toBeNull();
    await userEvent.click(link!);

    const threadKey = scopedThreadKey(threadRef);
    await vi.waitFor(() => {
      const panel = useRightPanelStore.getState().byThreadKey[threadKey];
      expect(panel?.activeSurfaceId).toBe("sap-view:transport:DEVK900142@prof-pr");
    });

    const panel = useRightPanelStore.getState().byThreadKey[threadKey];
    expect(panel?.surfaces.some((s) => s.kind === "sap")).toBe(false);
    expect(panel?.surfaces).toHaveLength(1);
    expect(
      useSapStore.getState().byWorkspaceId["ws-pr"]?.openViews["transport:DEVK900142@prof-pr"],
    ).toMatchObject({ kind: "transport", trkorr: "DEVK900142", profileId: "prof-pr" });
    expect(notify).not.toHaveBeenCalled();

    useRightPanelStore.getState().open(threadRef, "files");
    expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).not.toBe(
      "sap-view:transport:DEVK900142@prof-pr",
    );

    await userEvent.click(link!);
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
        "sap-view:transport:DEVK900142@prof-pr",
      );
    });
    expect(
      useRightPanelStore
        .getState()
        .byThreadKey[threadKey]?.surfaces.filter(
          (s) => s.id === "sap-view:transport:DEVK900142@prof-pr",
        ),
    ).toHaveLength(1);
  });

  it("uses PR workspaceId instead of another active SAP workspace in thread mode (scenario 2)", async () => {
    using _scope = useTransportHostTestScope();
    const threadRef = { environmentId: ENV_ID, threadId: ThreadId.make("t-2") };
    const client = createFakeClient();
    recordSapActiveWorkspace(ENV_ID, "ws-other");
    useSapStore.getState().setActiveWorkspace("ws-other");
    useSapStore.getState().hydratePrs([makePr({ workspaceId: "ws-pr", profileId: "prof-pr" })], {
      environmentId: ENV_ID,
    });

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => "ws-other",
            readWorkspaceId: async () => "ws-other",
          }}
          environmentId={ENV_ID}
          isConnected
          threadRef={threadRef}
        >
          <SapPrWorkspaceHost {...makeHostProps({ context: "thread", threadRef })} />
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );

    await vi.waitFor(() => {
      expect(
        useSapStore.getState().byWorkspaceId["ws-pr"]?.openViews["transport:DEVK900142@prof-pr"],
      ).toBeDefined();
    });
    expect(useSapStore.getState().byWorkspaceId["ws-other"]?.openViews ?? {}).toEqual({});
  });

  it("renders local TransportDetailPane on /pull-requests even when ownerThreadId exists, preserves PR state on back, and navigates objects with PR context (scenario 3)", async () => {
    using _scope = useTransportHostTestScope();
    const ownerThreadRef = { environmentId: ENV_ID, threadId: ThreadId.make("t-owner") };
    const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const client = createFakeClient({ rpcCalls });
    useSapStore.getState().hydratePrs(
      [
        makePr({
          workspaceId: "ws-pr",
          profileId: "prof-pr",
          ownerThreadId: ownerThreadRef.threadId,
        }),
      ],
      { environmentId: ENV_ID },
    );

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => "ws-other",
          }}
          environmentId={ENV_ID}
          isConnected
        >
          <div className="flex h-[700px] w-[600px] flex-col">
            <SapPrWorkspaceHost {...makeHostProps({ context: "page", threadRef: null })} />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    const commitsTab = screen.getByRole("tab", { name: /Коммиты/i });
    await userEvent.click(commitsTab);
    expect(commitsTab.element().getAttribute("aria-selected")).toBe("true");

    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-slot="sap-pr-transport-detail"]'),
      ).not.toBeNull();
      expect(
        screen.container.querySelector('[data-slot="sap-transport-detail-pane"]'),
      ).not.toBeNull();
      expect(screen.container.textContent).toContain("ZCL_ORDER_SVC");
    });

    expect(
      useRightPanelStore.getState().byThreadKey[scopedThreadKey(ownerThreadRef)],
    ).toBeUndefined();
    expect(rpcCalls).toContainEqual(
      expect.objectContaining({
        method: "sap.transports.inspect",
        params: { workspaceId: "ws-pr", profileId: "prof-pr", trkorr: "DEVK900142" },
      }),
    );

    const objBtn = screen.getByRole("button", { name: /CLAS ZCL_ORDER_SVC/i });
    await userEvent.click(objBtn);
    await vi.waitFor(() => {
      expect(rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "sap.classOverview",
          params: { workspaceId: "ws-pr", name: "ZCL_ORDER_SVC", profileId: "prof-pr" },
        }),
      );
    });

    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-transport-back"]')!);

    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-pr-transport-detail"]')).toBeNull();
    });
    expect(commitsTab.element().getAttribute("aria-selected")).toBe("true");
  });

  it("renders local TransportDetailPane on /pull-requests when ownerThreadId is absent (scenario 4)", async () => {
    using _scope = useTransportHostTestScope();
    const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const client = createFakeClient({ rpcCalls });
    useSapStore
      .getState()
      .hydratePrs(
        [makePr({ workspaceId: "ws-pr", profileId: "prof-pr", ownerThreadId: undefined })],
        { environmentId: ENV_ID },
      );

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => null,
          }}
          environmentId={ENV_ID}
          isConnected
        >
          <div className="flex h-[700px] w-[600px] flex-col">
            <SapPrWorkspaceHost {...makeHostProps({ context: "page", threadRef: null })} />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-slot="sap-pr-transport-detail"]'),
      ).not.toBeNull();
      expect(screen.container.textContent).toContain("Транспорт DEVK900142");
      expect(screen.container.textContent).toContain("Fix transport navigation");
    });
    expect(rpcCalls).toContainEqual(
      expect.objectContaining({
        method: "sap.transports.inspect",
        params: { workspaceId: "ws-pr", profileId: "prof-pr", trkorr: "DEVK900142" },
      }),
    );
  });

  it("notifies without raw UUID and keeps active workspace intact when PR profile fails resolution (scenario 7)", async () => {
    using _scope = useTransportHostTestScope();
    const notify = vi.fn<(n: SapUiNotification) => void>();
    const client = createFakeClient();
    useSapStore.getState().setActiveWorkspace("ws-existing");
    useSapStore
      .getState()
      .hydratePrs([makePr({ workspaceId: "ws-pr", profileId: MISSING_PROFILE_UUID })], {
        environmentId: ENV_ID,
      });

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => "ws-existing",
          }}
          environmentId={ENV_ID}
          isConnected
          navigation={{ notify }}
        >
          <SapPrWorkspaceHost {...makeHostProps({ context: "page", threadRef: null })} />
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );

    await vi.waitFor(() => {
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ tone: "error", body: expect.any(String) }),
      );
    });
    const body = String(notify.mock.calls[0]?.[0]?.body ?? "");
    expect(body).not.toContain(MISSING_PROFILE_UUID);
    expect(useSapStore.getState().activeWorkspaceId).toBe("ws-existing");
    expect(screen.container.querySelector('[data-slot="sap-pr-transport-detail"]')).toBeNull();
  });

  it("notifies explicitly and never opens a foreign workspace when PR workspaceId is missing (scenario 8)", async () => {
    using _scope = useTransportHostTestScope();
    const notify = vi.fn<(n: SapUiNotification) => void>();
    const client = createFakeClient();
    useSapStore.getState().setActiveWorkspace("ws-other");
    useSapStore
      .getState()
      .hydratePrs([makePr({ workspaceId: "", profileId: "prof-pr" })], { environmentId: ENV_ID });

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => "ws-other",
            readWorkspaceId: async () => null,
          }}
          environmentId={ENV_ID}
          isConnected
          navigation={{ notify }}
        >
          <SapPrWorkspaceHost {...makeHostProps({ context: "page", threadRef: null })} />
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    await userEvent.click(
      screen.container.querySelector('[data-slot="sap-pr-header-transport-link"]')!,
    );

    await vi.waitFor(() => {
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ tone: "error", body: expect.any(String) }),
      );
    });
    expect(screen.container.querySelector('[data-slot="sap-pr-transport-detail"]')).toBeNull();
    expect(useSapStore.getState().byWorkspaceId["ws-other"]?.openViews ?? {}).toEqual({});
  });

  it("opens review popover and overflow menu when clicking header triggers through real Base UI host controls", async () => {
    using _scope = useTransportHostTestScope();
    const client = createFakeClient();
    useSapStore
      .getState()
      .hydratePrs([makePr({ workspaceId: "ws-pr", profileId: "prof-pr", state: "open" })], {
        environmentId: ENV_ID,
      });

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            hasOperateScope: () => true,
            readActiveWorkspaceId: () => "ws-pr",
          }}
          environmentId={ENV_ID}
          isConnected
        >
          <div className="flex h-[700px] w-[600px] flex-col">
            <SapPrWorkspaceHost {...makeHostProps({ context: "page", threadRef: null })} />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    const reviewTrigger = screen.container.querySelector('[data-slot="sap-pr-review-trigger"]');
    expect(reviewTrigger).not.toBeNull();
    await userEvent.click(reviewTrigger!);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-pr-review-form"]')).not.toBeNull();
    });

    const overflowTrigger = screen.container.querySelector('[data-slot="sap-pr-overflow-trigger"]');
    expect(overflowTrigger).not.toBeNull();
    await userEvent.click(overflowTrigger!);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="sap-pr-overflow-menu"]')).not.toBeNull();
    });
  });

  it("runs ABAP Unit using PR profileId and workspaceId when opened from another thread (#318)", async () => {
    using _scope = useTransportHostTestScope();
    const otherThreadRef = { environmentId: ENV_ID, threadId: ThreadId.make("t-other") };
    const rpcCalls: Array<{
      readonly method: string;
      readonly params: unknown;
      readonly options?: unknown;
    }> = [];
    const client = createFakeClient({
      rpcCalls,
      diffFiles: [
        {
          path: "src/zcl_order_svc.clas.abap",
          status: "modified",
          additions: 2,
          deletions: 0,
          patch: '@@ -1,1 +1,3 @@\n CLASS zcl_order_svc DEFINITION.\n+  " test\n ENDCLASS.',
        },
      ],
    });
    recordSapActiveWorkspace(ENV_ID, "ws-other");
    useSapStore.getState().setActiveWorkspace("ws-other");
    useSapStore.getState().hydratePrs(
      [
        makePr({
          workspaceId: "ws-pr",
          profileId: "prof-pr",
          worktreePath: "/tmp/wt-pr",
          ownerThreadId: "t-owner",
          commits: [
            {
              oid: "abc1234",
              contentHash: "hash-abc1234",
              title: "feat: order svc",
              createdAt: "2026-12-26T10:00:00.000Z",
              additions: 2,
              deletions: 0,
              changedFiles: 1,
              touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_ORDER_SVC" }],
            },
          ],
        }),
      ],
      { environmentId: ENV_ID },
    );

    await using screen = await render(
      <TooltipProvider>
        <T3SapHostProvider
          availability="enabled"
          environment={{
            readConnection: () => makeConnection(),
            createClient: () => client,
            readActiveWorkspaceId: () => "ws-other",
          }}
          environmentId={ENV_ID}
          isConnected
          threadRef={otherThreadRef}
        >
          <div className="flex h-[700px] w-[700px] flex-col">
            <SapPrWorkspaceHost
              {...makeHostProps({ context: "thread", threadRef: otherThreadRef })}
            />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    const testsTab = screen.getByRole("tab", { name: /Тесты/i });
    await userEvent.click(testsTab);

    let runBtn: Element | null = null;
    await vi.waitFor(() => {
      runBtn = screen.container.querySelector('[data-slot="sap-pr-tests-run-all"]');
      expect(runBtn).not.toBeNull();
    });
    await userEvent.click(runBtn!);

    await vi.waitFor(() => {
      expect(rpcCalls).toContainEqual(
        expect.objectContaining({
          method: "sap.unit.run",
          params: expect.objectContaining({
            workspaceId: "",
            profileId: "prof-pr",
            name: "ZCL_ORDER_SVC",
          }),
          options: expect.objectContaining({
            caller: expect.objectContaining({
              workspaceId: "ws-pr",
              threadId: otherThreadRef.threadId,
            }),
          }),
        }),
      );
    });
  });
});
