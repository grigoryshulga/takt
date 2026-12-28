import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_SIDEBAR_ROW_LAYOUT } from "@t3tools/client-runtime/thread-row-layout";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { SapBindingsSummaryMap, SapSidebarBindingSummary } from "@sap-ade/ui/types";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render, stubGlobal } from "../../test/render";
import { SidebarThreadRow } from "../components/sidebar/SidebarThreadRow";
import { TooltipProvider } from "../components/ui/tooltip";
import { useRightPanelStore } from "../rightPanelStore";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import {
  findSapBindingByWorktreePath,
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
  subscribeSapBindingsSummary,
  type SapBindingsWsLike,
} from "./sapBindingsStore";

// Match the other browser tests using installFakeEnvironment so transportSessionAtom resolves.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Browser test uses fakeDriver so transportSessionAtom resolves without a live WebSocket server.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const worktreePath = "/worktrees/s4d-order";

function makeBindingSummary(): SapSidebarBindingSummary {
  return {
    workspaceId: "ws-s4d-row",
    worktreePath,
    profileId: "prof-s4d",
    profileLabel: "S4D Dev",
    systemId: "S4D",
    client: "100",
    environmentTone: "dev",
    readOnly: false,
    transports: [
      {
        trkorr: "S4DK900142",
        status: "D",
        description: "Order pricing fix",
        objectCount: 4,
        isPrimary: true,
      },
    ],
    pendingApprovals: 1,
    collisionCount: 0,
    collisionTargets: [],
  };
}

function setupSapRowTest(): Disposable {
  useRightPanelStore.setState({ byThreadKey: {} });
  resetSapBindingsStoreForTests();

  const fakeEnv = installFakeEnvironment([]);

  const summaryMap: SapBindingsSummaryMap = {
    [worktreePath]: makeBindingSummary(),
  };

  setSapBindingsStoreDepsForTests({
    debounceMs: 5,
    fetch: vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, data: summaryMap }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch,
    createWebSocket: () =>
      ({
        close: vi.fn(),
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      }) satisfies SapBindingsWsLike,
  });

  const envFetch = globalThis.fetch;
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/api/sap-ade/health")) {
      return new Response(JSON.stringify({ ok: true, enabled: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return envFetch(input, init);
  });

  const unsubscribe = subscribeSapBindingsSummary(
    ENVIRONMENT_ID,
    { environmentId: ENVIRONMENT_ID, httpBaseUrl: window.location.origin },
    () => {},
  );

  return {
    [Symbol.dispose]() {
      unsubscribe();
      fetchStub[Symbol.dispose]();
      fakeEnv[Symbol.dispose]();
      resetSapBindingsStoreForTests();
      useRightPanelStore.setState({ byThreadKey: {} });
    },
  };
}

const project: Project = {
  id: PROJECT_ID,
  environmentId: ENVIRONMENT_ID,
  title: "sap-orders",
  workspaceRoot: "/projects/sap-orders",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

// Keep 1 representative Chromium variant; other row variants share the same native issueBadge wiring.
const ROW_VARIANTS = ["card"] as const;

describe("SidebarThreadRow SAP badge removal & native issueBadge + hover rows", () => {
  it.each(ROW_VARIANTS)(
    "renders native issueBadge without duplicate sap-sidebar-badge and preserves SapSidebarHoverRows for variant=%s",
    async (variant) => {
      using _setup = setupSapRowTest();
      await vi.waitFor(() => {
        expect(findSapBindingByWorktreePath(ENVIRONMENT_ID, worktreePath)?.workspaceId).toBe(
          "ws-s4d-row",
        );
      });

      const threadId = ThreadId.make(`thread-sap-${variant}`);
      const threadRef: ScopedThreadRef = scopeThreadRef(ENVIRONMENT_ID, threadId);
      const thread = makeThreadFixture({
        environmentId: ENVIRONMENT_ID,
        id: threadId,
        projectId: PROJECT_ID,
        title: `Order pricing (${variant})`,
        branch: "feat/s4d-order",
        worktreePath,
        issues: [
          {
            tracker: IssueTrackerKind.make("sap-transport"),
            host: "sap-transport.local",
            scope: "s4d-dev-100",
            key: "S4DK900142",
            projectId: PROJECT_ID,
            url: "https://sap-transport.local/transport/s4d-dev-100/S4DK900142",
            source: "manual",
            linkedAt: "2026-01-01T00:00:00.000Z",
            displayKey: "S4DK900142",
            title: "Order pricing fix",
          },
        ],
      });

      const onThreadClick = vi.fn();
      const onThreadActivate = vi.fn();

      await using screen = await render(
        <TooltipProvider delay={0}>
          <div className="w-72 bg-sidebar p-2 text-sidebar-foreground">
            <ul role="presentation">
              <SidebarThreadRow
                thread={thread}
                variant={variant}
                layout={DEFAULT_SIDEBAR_ROW_LAYOUT}
                variantAction="settle"
                settlementSupported
                snoozeSupported
                pinningSupported
                multiplePullRequestsSupported={false}
                isPinned={false}
                dropVerb={null}
                dragOverPinned={false}
                sweepAction={null}
                snoozedUntil={null}
                wokeAt={null}
                isActive={false}
                isRouteThread={false}
                readOpensPullRequestsInRightPanel={() => false}
                jumpLabel={null}
                environmentLabel="Local"
                environmentMachine="server"
                project={project}
                projectDisplayName={project.title}
                providerEntryByInstanceId={new Map()}
                timestampFormat="locale"
                onThreadClick={onThreadClick}
                onThreadActivate={onThreadActivate}
                onStartRename={vi.fn()}
                onRenameTitleChange={vi.fn()}
                onCommitRename={vi.fn()}
                onCancelRename={vi.fn()}
                isRenaming={false}
                renamingTitle=""
                onContextMenu={vi.fn()}
                onSettle={vi.fn()}
                onActionSweepStart={vi.fn()}
                onUnsettle={vi.fn()}
                onSnooze={vi.fn()}
                onUnsnooze={vi.fn()}
                onUnpin={vi.fn()}
                onAcknowledgeWoke={vi.fn()}
              />
            </ul>
          </div>
        </TooltipProvider>,
      );

      const issueBadge = screen.getByRole("button", { name: /Issue S4DK900142/ });
      await expect.element(issueBadge).toBeVisible();
      await expect.element(issueBadge).toHaveTextContent("S4DK900142");

      // 1. Duplicate left SAP badge must not render in the DOM.
      expect(screen.container.querySelectorAll('[data-testid="sap-sidebar-badge"]')).toHaveLength(
        0,
      );

      // 2. Native issueBadge opens linked items and activates thread without propagating row click.
      await userEvent.click(issueBadge);
      expect(onThreadActivate).toHaveBeenCalledWith(threadRef);
      expect(onThreadClick).not.toHaveBeenCalled();
      expect(
        useRightPanelStore.getState().byThreadKey[`${ENVIRONMENT_ID}:${threadId}`]?.activeSurfaceId,
      ).toBe("pull-requests");

      // 3. SapSidebarHoverRows remains wired inside the row hover card.
      // Hover the thread title rather than the row center so single-line variants don't land on issueBadge's own tooltip trigger.
      await userEvent.hover(screen.getByText(`Order pricing (${variant})`));
      await expect.element(page.getByTestId("sap-hover-route")).toBeVisible();
      await expect
        .element(page.getByTestId("sap-hover-route"))
        .toHaveTextContent("S4D Dev · S4D/100");
      await expect.element(page.getByTestId("sap-hover-transport-S4DK900142")).toBeVisible();
    },
  );
});
