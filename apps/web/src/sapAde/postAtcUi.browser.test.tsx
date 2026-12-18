import {
  PostAtcSummaryCard,
  PrPendingCard,
  PublicationsHistorySection,
  SapPrChatAnchorCard,
  SapPrMergeStatusBanner,
  SapWorkflowSettingsSections,
  TransportDetailPane,
  WorktreeObjectsTab,
  WorktreeTransportsTab,
  useSapStore,
  type SapApiClient,
  type SapAtcFinding,
  type SapPostAtcResult,
  type SapPublicationHistoryEntry,
  type SapPublicationsHistoryResult,
  type SapPullRequest,
  type SapUiPreferences,
  type SapWorkflowSettings,
} from "@sap-ade/ui";

const UI_PREFS: SapUiPreferences = {
  diffLayout: "unified",
  se16RowLimit: 50,
  collapsePublicationSteps: true,
};

const WORKFLOW_SETTINGS: SapWorkflowSettings = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
  atcCheckVariant: "",
  architectureRulesEnabled: true,
  architectureRulesPath: "sap-architecture.json",
  abapUnitGateMode: "warn",
  autoGroupEnabled: true,
  autoGroupMode: "jira_cts",
  autoSettleTrigger: "off",
  autoSettleAction: "settle_archive",
  agentSyncEnabled: true,
  concurrentEditMode: "pause_warn",
};
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { TooltipProvider } from "../components/ui/tooltip";

const FINDINGS: readonly SapAtcFinding[] = [
  {
    priority: "P1",
    checkTitle: "CI_LOOP_SELECT",
    checkId: "CI_LOOP_SELECT",
    message: "SELECT внутри LOOP",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 118,
    column: 4,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P1",
    checkTitle: "CI_SUBRC",
    message: "Нет проверки SY-SUBRC после READ TABLE",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 142,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P2",
    checkTitle: "CI_EXCEPTION",
    message: "Не перехвачено исключение ZCX_PRICING_ERROR",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 84,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P2",
    checkTitle: "CI_UNUSED_VAR",
    message: "Неиспользуемая переменная LV_OLD",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 11,
    column: 1,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P3",
    checkTitle: "CI_ABAPDOC",
    message: "Отсутствует ABAP Doc для метода CALCULATE",
    objectType: "INTF",
    objectName: "ZIF_PRICING_ENGINE",
    line: 19,
    column: 2,
    sapUri: "",
    suppressible: false,
  },
];

function makePostAtc(overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult {
  return {
    status: "action_required",
    threshold: "p1",
    action: "block",
    summary: { p1: 2, p2: 2, p3: 1, total: 5 },
    violatingSummary: { p1: 2, p2: 0, p3: 0, total: 2 },
    violatingCount: 2,
    variant: "Z_TAKT_STRICT",
    scope: { kind: "transport", trkorr: "$TMP" },
    env: "DEV",
    findings: FINDINGS,
    ...overrides,
  };
}

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-2",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Проверка лимита",
    state: "merged",
    resolvedTransport: "DEVK900184",
    commits: [],
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:10:00.000Z",
    postAtc: makePostAtc({ scope: { kind: "transport", trkorr: "DEVK900184" } }),
    ...overrides,
  };
}

function makeHistory(
  workspaceId: string,
  entries: readonly SapPublicationHistoryEntry[],
): SapPublicationsHistoryResult {
  return {
    workspaceId,
    worktreeName: "wt",
    branch: "feat",
    system: "DEV",
    client: "100",
    summary: {
      publishedCount: entries.length,
      errorCount: 0,
      rejectedCount: 0,
      objectCount: 0,
      objects: [],
      transports: [],
      markdown: "",
    },
    entries,
  };
}

function makeHistoryEntry(
  overrides: Partial<SapPublicationHistoryEntry> = {},
): SapPublicationHistoryEntry {
  return {
    id: "entry-1",
    kind: "operation",
    status: "published",
    timestamp: "2026-12-16T09:00:00.000Z",
    title: "Публикация ZCL_ORDER_SERVICE",
    description: "DEVK900184",
    operation: "sap_publish",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    method: null,
    blocks: [],
    transport: "DEVK900184",
    task: null,
    localPath: null,
    diffPlanId: null,
    diffAvailable: false,
    diffStats: null,
    errorMessage: null,
    steps: [],
    ...overrides,
  };
}

const nav = {
  openDiff: () => {},
  openInspector: () => {},
  openTable: () => {},
  openHistory: () => {},
  openObjectDefinition: () => {},
  openTransport: () => {},
  openAtc: () => {},
  openWorktreeTab: () => {},
  openOperations: () => {},
  openRepository: () => {},
  openLocalFile: () => {},
  openSettings: () => {},
  insertChatReference: () => {},
  requestMaximize: () => {},
  refreshShellMetrics: async () => {},
};

function assertNoOverflow(root: Element): void {
  const element = root as HTMLElement;
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
  for (const control of element.querySelectorAll<HTMLElement>("button, [data-slot=sap-select]")) {
    const rect = control.getBoundingClientRect();
    const rootRect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    expect(rect.right).toBeLessThanOrEqual(rootRect.right + 1);
  }
}

function applyTheme(mode: "light" | "dark"): Disposable {
  document.documentElement.dataset.themeId = "takt-classic";
  document.documentElement.classList.toggle("dark", mode === "dark");
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    },
  };
}

describe("post-publish ATC UI in Chromium", () => {
  it("supports $TMP inline expansion and keeps 360/420 Light/Dark layouts free of overflow", async () => {
    for (const mode of ["light", "dark"] as const) {
      using _theme = applyTheme(mode);
      for (const width of [360, 420] as const) {
        await using screen = await render(
          <TooltipProvider>
            <div
              className="bg-background p-2 text-foreground"
              data-testid="post-atc-root"
              style={{ width: `${width}px` }}
            >
              <PostAtcSummaryCard
                nav={nav}
                postAtc={makePostAtc()}
                pr={{ id: "pr-2", number: 2, workspaceId: "ws-1", profileId: "dev-main" }}
                profile={{ system: "DEV", client: "100", label: "DEV" }}
                source="pr"
                workspaceId="ws-1"
              />
              <SapPrMergeStatusBanner
                onOpenAtcFinding={() => {}}
                onPostAtcRerun={() => {}}
                pr={makePr({
                  postAtc: makePostAtc({
                    scope: { kind: "transport", trkorr: "DEVK900184" },
                  }),
                })}
              />
              <SapPrChatAnchorCard onOpenPr={() => {}} pr={makePr()} />
              <PrPendingCard
                onOpenBlockedPr={() => {}}
                onOpenDiff={() => {}}
                onOpenPr={() => {}}
                pr={makePr({
                  state: "open",
                  blockedByPostAtc: {
                    prId: "pr-1",
                    prNumber: 1,
                    summary: { p1: 2, p2: 1, p3: 0, total: 3 },
                    violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
                    status: "action_required",
                  },
                })}
              />
              <PublicationsHistorySection
                filter=""
                history={makeHistory("ws-1", [
                  makeHistoryEntry({
                    postAtc: makePostAtc({
                      scope: { kind: "transport", trkorr: "DEVK900184" },
                    }),
                  }),
                ])}
                nav={nav}
                onOpenDiff={() => {}}
                view="confirmed"
                workspaceId="ws-1"
              />
            </div>
          </TooltipProvider>,
        );
        const root = screen.container.querySelector('[data-testid="post-atc-root"]')!;
        assertNoOverflow(root);
        expect(root.textContent).toContain("Объекты публикации");
        expect(root.textContent).not.toContain("$TMP");
        expect(root.textContent).toContain("Требует исправления ATC");
        expect(root.textContent).toContain("Ждёт исправления ATC в #1");

        if (width === 360 && mode === "light") {
          const openAll = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
            (button) => button.textContent?.includes("Открыть все 5"),
          );
          expect(openAll).toBeTruthy();
          await userEvent.click(openAll!);
          expect(root.textContent).toContain("Свернуть");
          expect(root.textContent).toContain("ZIF_PRICING_ENGINE:19");
          expect(root.textContent).toContain("Отсутствует ABAP Doc для метода CALCULATE");
          const collapse = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
            (button) => button.textContent?.includes("Свернуть"),
          );
          await userEvent.click(collapse!);
          expect(root.textContent).not.toContain("ZIF_PRICING_ENGINE:19");
        }
      }
    }
  });

  it("retries post-ATC via RPC with the same variant, keeps counters during run, and shows error on failure", async () => {
    let resolveRequest!: (value: { postAtc: SapPostAtcResult }) => void;
    const request = vi.fn(
      () =>
        new Promise<{ postAtc: SapPostAtcResult }>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const client = {
      environmentId: "test",
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
      request,
    } as unknown as SapApiClient;
    await using screen = await render(
      <TooltipProvider>
        <div className="bg-background p-2" style={{ width: "400px" }}>
          <PublicationsHistorySection
            client={client}
            filter=""
            history={makeHistory("ws-1", [
              makeHistoryEntry({
                postAtc: makePostAtc({
                  status: "action_required",
                  scope: { kind: "transport", trkorr: "DEVK900184" },
                }),
              }),
            ])}
            nav={nav}
            onOpenDiff={() => {}}
            view="confirmed"
            workspaceId="ws-1"
          />
        </div>
      </TooltipProvider>,
    );
    const retry = Array.from(screen.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Повторить ATC"),
    );
    expect(retry).toBeTruthy();
    await userEvent.click(retry!);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Проверяем…");
      expect(retry!.disabled).toBe(true);
    });
    expect(screen.container.textContent).toContain("2 P1");
    expect(request).toHaveBeenCalledWith("sap.publications.postAtcRerun", {
      workspaceId: "ws-1",
      entryId: "entry-1",
      variant: "Z_TAKT_STRICT",
    });
    resolveRequest({ postAtc: makePostAtc({ status: "passed", findings: [] }) });
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("ATC пройдена");
    });

    const rejectingRequest = vi.fn().mockRejectedValue(new Error("SAP ATC failed"));
    const failingClient = {
      environmentId: "test",
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
      request: rejectingRequest,
    } as unknown as SapApiClient;
    await screen.rerender(
      <TooltipProvider>
        <div className="bg-background p-2" style={{ width: "400px" }}>
          <PublicationsHistorySection
            client={failingClient}
            filter=""
            history={makeHistory("ws-1", [
              makeHistoryEntry({
                id: "entry-2",
                postAtc: makePostAtc({
                  status: "action_required",
                  scope: { kind: "transport", trkorr: "DEVK900184" },
                }),
              }),
            ])}
            nav={nav}
            onOpenDiff={() => {}}
            view="confirmed"
            workspaceId="ws-1"
          />
        </div>
      </TooltipProvider>,
    );
    const failRetry = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("Повторить ATC"));
    await userEvent.click(failRetry!);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Не удалось выполнить ATC после публикации");
      expect(screen.container.textContent).toContain("SAP ATC failed");
      expect(screen.container.textContent).toContain("Повторить ATC");
    });
  });

  it("renders quiet Публикации row and runs Проверить ATC for legacy published entries", async () => {
    const request = vi.fn().mockResolvedValue({
      postAtc: makePostAtc({
        status: "passed",
        findings: [],
        scope: { kind: "transport", trkorr: "DEVK900184" },
      }),
    });
    const client = {
      environmentId: "test",
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
      request,
    } as unknown as SapApiClient;
    await using screen = await render(
      <TooltipProvider>
        <div className="bg-background p-2" style={{ width: "400px" }}>
          <PublicationsHistorySection
            client={client}
            filter=""
            history={makeHistory("ws-1", [makeHistoryEntry()])}
            nav={nav}
            onOpenDiff={() => {}}
            view="confirmed"
            workspaceId="ws-1"
          />
        </div>
      </TooltipProvider>,
    );
    expect(screen.container.textContent).toContain("ATC не запускалась");
    const check = Array.from(screen.container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent?.includes("Проверить ATC"),
    );
    await userEvent.click(check!);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("ATC пройдена");
    });
    expect(request).toHaveBeenCalledWith("sap.publications.postAtcRerun", {
      workspaceId: "ws-1",
      entryId: "entry-1",
    });
  });

  it("hides Проверить ATC in the worktree object menu and shows the publication hint only for ATC types", async () => {
    const client = {
      environmentId: "test",
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
      request: vi.fn().mockResolvedValue({}),
    } as unknown as SapApiClient;
    for (const mode of ["light", "dark"] as const) {
      using _theme = applyTheme(mode);
      await using screen = await render(
        <TooltipProvider>
          <div className="bg-background p-2" style={{ width: "360px" }}>
            <WorktreeObjectsTab
              client={client}
              data={{
                collisions: [],
                hierarchyIncomplete: false,
                objectChanges: {},
                packageFailures: [],
                packageTransport: {},
                packages: [
                  {
                    name: "ZPKG",
                    type: "DEVC",
                    children: [
                      { name: "ZCL_ORDER", type: "CLAS" },
                      { name: "ZTAB", type: "TABL" },
                    ],
                  },
                ],
                packagesError: "",
                packagesIncomplete: false,
                refreshCollisions: async () => {},
                refreshObjectChanges: async () => {},
                refreshPackages: async () => {},
                refreshTransports: async () => {},
                transports: [],
                transportsError: "",
              }}
              filter="Z"
              nav={nav}
              workspace={{
                workspaceId: "ws-1",
                profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
                transports: [],
              }}
              workspaceId="ws-1"
            />
          </div>
        </TooltipProvider>,
      );
      const triggers = screen.container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="sap-object-action-menu-trigger"]',
      );
      expect(triggers.length).toBe(2);
      await userEvent.click(triggers[0]!);
      await vi.waitFor(() => {
        const menu = document.body.querySelector('[data-slot="sap-object-action-menu"]');
        expect(menu?.textContent).toContain("ATC доступна после публикации в DEV");
        expect(menu?.textContent).not.toContain("Проверить ATC");
      });
      await userEvent.click(triggers[0]!);
      await userEvent.click(triggers[1]!);
      await vi.waitFor(() => {
        const hint = document.body.querySelector('[data-slot="sap-object-action-menu-hint"]');
        expect(hint).toBeNull();
      });
    }
  });

  it("hides transport ATC actions for a pending batch transport until publication", async () => {
    const workspaceId = "ws-tr-pending";
    useSapStore.setState({
      byWorkspaceId: {
        [workspaceId]: {
          unresolvedPlans: [
            {
              id: "plan-pending",
              kind: "batch",
              name: "sap_propose_publish_batch",
              state: "pending",
              preview: {},
              createdTransport: "DEVK900123",
              steps: [],
            },
          ],
        } as never,
      },
    });
    try {
      const client = {
        environmentId: "test",
        getHealth: vi.fn(),
        subscribeEvents: () => () => {},
        request: vi.fn().mockResolvedValue({}),
      } as unknown as SapApiClient;
      await using screen = await render(
        <TooltipProvider>
          <div className="flex flex-col gap-2 bg-background p-2" style={{ width: "400px" }}>
            <div data-testid="transports-tab">
              <WorktreeTransportsTab
                client={client}
                data={{
                  collisions: [],
                  hierarchyIncomplete: false,
                  objectChanges: {},
                  packageFailures: [],
                  packageTransport: {},
                  packages: [],
                  packagesError: "",
                  packagesIncomplete: false,
                  refreshCollisions: async () => {},
                  refreshObjectChanges: async () => {},
                  refreshPackages: async () => {},
                  refreshTransports: async () => {},
                  transports: [
                    {
                      number: "DEVK900123",
                      status: "D",
                      text: "Запрос",
                      objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
                      offset: 0,
                      total: 1,
                      pageSize: 30,
                    },
                  ],
                  transportsError: "",
                }}
                filter="DEVK900123"
                nav={nav}
                workspace={{
                  workspaceId,
                  profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
                  transports: ["DEVK900123"],
                }}
                workspaceId={workspaceId}
              />
            </div>
            <div data-testid="transport-detail">
              <TransportDetailPane
                client={client}
                initialInspect={{
                  viewer: "DEVUSER",
                  env: "DEV",
                  writable: true,
                  trkorr: "DEVK900123",
                  description: "Запрос",
                  owner: "DEVUSER",
                  status: "Modifiable",
                  statusCode: "D",
                  type: "workbench",
                  requestType: "K",
                  requestTypeLabel: "Workbench",
                  targetSystem: "DEV",
                  createdAt: "2026-12-16T08:00:00.000Z",
                  changedAt: "2026-12-16T08:00:00.000Z",
                  isOwn: true,
                  tasks: [],
                  objects: [],
                  objectCount: 0,
                  objectsTruncated: false,
                  route: [],
                }}
                nav={nav}
                trkorr="DEVK900123"
                workspace={{
                  workspaceId,
                  profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
                  transports: ["DEVK900123"],
                }}
                workspaceId={workspaceId}
              />
            </div>
          </div>
        </TooltipProvider>,
      );
      expect(screen.container.querySelector('[data-slot="sap-cts-check-atc"]')).toBeNull();
      expect(screen.container.querySelector('[data-slot="sap-cts-collapsed-atc"]')).toBeNull();
      expect(screen.container.querySelector('[data-slot="sap-cts-detail-run-atc"]')).toBeNull();
      expect(screen.container.textContent).not.toContain("Запустить ATC");
    } finally {
      useSapStore.setState({ byWorkspaceId: {} });
    }
  });

  it("keeps ATC settings controls wrapped without overflow at 360/420 Light/Dark", async () => {
    for (const mode of ["light", "dark"] as const) {
      using _theme = applyTheme(mode);
      for (const width of [360, 420] as const) {
        await using screen = await render(
          <TooltipProvider>
            <div
              className="bg-background p-2 text-foreground"
              data-testid="settings-root"
              style={{ width: `${width}px` }}
            >
              <SapWorkflowSettingsSections
                atcDefaultVariant="DEFAULT"
                atcVariants={[
                  { name: "DEFAULT", isDefault: true },
                  { name: "Z_ATC_CORE", isDefault: false },
                ]}
                disabled={false}
                onUiChange={() => {}}
                onWorkflowChange={() => {}}
                ui={UI_PREFS}
                workflow={{
                  ...WORKFLOW_SETTINGS,
                  atcGateThreshold: "p2",
                  atcGateAction: "warn",
                }}
              />
            </div>
          </TooltipProvider>,
        );
        const root = screen.container.querySelector('[data-testid="settings-root"]')!;
        assertNoOverflow(root);
        expect(root.textContent).toContain("ATC после публикации");
        expect(root.textContent).toContain("Проверяет код в SAP после публикации в DEV.");
        expect(root.textContent).toContain(
          "Порог P1–P2: показываем критические и важные замечания.",
        );
      }
    }
  });
});
