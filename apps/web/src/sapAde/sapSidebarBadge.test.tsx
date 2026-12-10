import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  useSapStore,
  type SapBindingsSummaryMap,
  type SapConnectionConfig,
  type SapSidebarBindingSummary,
} from "@sap-ade/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "../rightPanelStore";
import {
  findSapBindingByWorktreePath,
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
  subscribeSapBindingsSummary,
  type SapBindingsWsLike,
} from "./sapBindingsStore";
import { SapSidebarHoverRowsContent, SapSidebarThreadBadge } from "./sapSidebarBadge";

function makeSummary(overrides: Partial<SapSidebarBindingSummary> = {}): SapSidebarBindingSummary {
  return {
    workspaceId: "ws-s4d-1",
    worktreePath: "/worktrees/s4d-order",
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
    pendingApprovals: 0,
    collisionCount: 0,
    collisionTargets: [],
    ...overrides,
  };
}

describe("sapBindingsStore hydration & WS invalidation", () => {
  const envId = EnvironmentId.make("env-bindings");
  const connection: SapConnectionConfig = {
    environmentId: envId,
    httpBaseUrl: "http://localhost:3773",
  };

  beforeEach(() => {
    resetSapBindingsStoreForTests();
  });

  afterEach(() => {
    resetSapBindingsStoreForTests();
  });

  it("hydrates once via sap.bindings.summary and re-fetches on WS invalidation", async () => {
    let fetchCount = 0;
    let activeSocket: SapBindingsWsLike | null = null;
    const summaryV1: SapBindingsSummaryMap = {
      "/worktrees/s4d-order/": makeSummary({ pendingApprovals: 0 }),
    };
    const summaryV2: SapBindingsSummaryMap = {
      "/worktrees/s4d-order": makeSummary({ pendingApprovals: 2 }),
    };

    setSapBindingsStoreDepsForTests({
      debounceMs: 5,
      fetch: vi.fn(async () => {
        fetchCount += 1;
        const data = fetchCount === 1 ? summaryV1 : summaryV2;
        return new Response(JSON.stringify({ ok: true, data }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
      createWebSocket: () => {
        activeSocket = {
          close: vi.fn(),
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
        };
        return activeSocket;
      },
    });

    const onChange = vi.fn();
    const unsubscribe = subscribeSapBindingsSummary(envId, connection, onChange);
    await vi.waitFor(() => {
      expect(findSapBindingByWorktreePath(envId, "/worktrees/s4d-order")?.pendingApprovals).toBe(0);
    });
    expect(fetchCount).toBe(1);

    activeSocket!.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "event",
          topic: "sap.agent.changed",
          payload: { workspaceId: "ws-s4d-1" },
          timestamp: 1_700_000_000_000,
        }),
      }),
    );

    await vi.waitFor(() => {
      expect(findSapBindingByWorktreePath(envId, "/worktrees/s4d-order")?.pendingApprovals).toBe(2);
    });
    expect(fetchCount).toBe(2);
    expect(onChange).toHaveBeenCalled();

    unsubscribe();
  });
});

describe("SapSidebarThreadBadge & SapSidebarHoverRowsContent", () => {
  const envId = EnvironmentId.make("env-badge");
  const threadRef = scopeThreadRef(envId, ThreadId.make("thread-badge"));

  beforeEach(() => {
    useSapStore.setState({ activeWorkspaceId: null, byWorkspaceId: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
  });

  it("renders DEV/TEST/PRD tones, modifiable D vs released R, multi-transport +N, approvals, and collisions", () => {
    const devHtml = renderToStaticMarkup(
      <SapSidebarThreadBadge
        summary={makeSummary({
          environmentTone: "dev",
          transports: [
            {
              trkorr: "S4DK900142",
              status: "D",
              description: "Fix",
              objectCount: 3,
              isPrimary: true,
            },
            {
              trkorr: "S4DK900143",
              status: "D",
              description: "Extra",
              objectCount: 1,
              isPrimary: false,
            },
          ],
          pendingApprovals: 3,
          collisionCount: 1,
          collisionTargets: ["CLAS ZCL_ORDER"],
        })}
        threadRef={threadRef}
        multiline={true}
        onThreadActivate={vi.fn()}
      />,
    );
    expect(devHtml).toContain("bg-success");
    expect(devHtml).toContain("S4D Dev");
    expect(devHtml).toContain("S4DK900142");
    expect(devHtml).toContain("text-success-foreground");
    expect(devHtml).toContain("+1");
    expect(devHtml).toContain("●3");
    expect(devHtml).toContain("sap-sidebar-collision-icon");

    const prdReleasedSlimHtml = renderToStaticMarkup(
      <SapSidebarThreadBadge
        summary={makeSummary({
          environmentTone: "prd",
          systemId: "S4P",
          client: "800",
          transports: [
            {
              trkorr: "S4PK900555",
              status: "R",
              description: "Released",
              objectCount: 2,
              isPrimary: true,
            },
          ],
        })}
        threadRef={threadRef}
        multiline={false}
        onThreadActivate={vi.fn()}
      />,
    );
    expect(prdReleasedSlimHtml).toContain("bg-error");
    expect(prdReleasedSlimHtml).toContain("S4PK900555✓");
    expect(prdReleasedSlimHtml).not.toContain(">S4P/800<");

    const testNoTransportSlimHtml = renderToStaticMarkup(
      <SapSidebarThreadBadge
        summary={makeSummary({
          environmentTone: "test",
          profileLabel: "S4T",
          systemId: "S4T",
          client: "200",
          transports: [],
        })}
        threadRef={threadRef}
        multiline={false}
        onThreadActivate={vi.fn()}
      />,
    );
    expect(testNoTransportSlimHtml).toContain("bg-warning");
    expect(testNoTransportSlimHtml).toContain('data-sap-tone="test"');
    expect(testNoTransportSlimHtml).toContain("S4T");
    expect(testNoTransportSlimHtml).not.toContain(">S4T/200<");

    // Backward compatibility: legacy "qas" tone from older sidecar normalizes to "test".
    const legacyQasHtml = renderToStaticMarkup(
      <SapSidebarThreadBadge
        summary={makeSummary({
          environmentTone: "qas" as unknown as SapSidebarBindingSummary["environmentTone"],
          profileLabel: "S4Q",
          systemId: "S4Q",
          client: "200",
          transports: [],
        })}
        threadRef={threadRef}
        multiline={false}
        onThreadActivate={vi.fn()}
      />,
    );
    expect(legacyQasHtml).toContain("bg-warning");
    expect(legacyQasHtml).toContain('data-sap-tone="test"');
  });

  it("opens approvals tab when pendingApprovals > 0 and transports tab when 0", () => {
    const onActivate = vi.fn();
    const withApprovals = SapSidebarThreadBadge({
      summary: makeSummary({ pendingApprovals: 2 }),
      threadRef,
      multiline: true,
      onThreadActivate: onActivate,
    });
    withApprovals.props.onClick({ stopPropagation: vi.fn() });

    expect(onActivate).toHaveBeenCalledWith(threadRef);
    expect(
      useRightPanelStore.getState().byThreadKey[`${envId}:thread-badge`]?.activeSurfaceId,
    ).toBe("sap");
    expect(useSapStore.getState().byWorkspaceId["ws-s4d-1"]?.worktreeTab).toBe("approvals");

    const withoutApprovals = SapSidebarThreadBadge({
      summary: makeSummary({ pendingApprovals: 0 }),
      threadRef,
      multiline: false,
      onThreadActivate: onActivate,
    });
    withoutApprovals.props.onClick({ stopPropagation: vi.fn() });
    expect(useSapStore.getState().byWorkspaceId["ws-s4d-1"]?.worktreeTab).toBe("transports");
  });

  it("renders SapSidebarHoverRowsContent with route, transports, and alert summary", () => {
    const html = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          readOnly: true,
          pendingApprovals: 1,
          collisionCount: 2,
          collisionTargets: ["CLAS ZCL_A", "CLAS ZCL_B"],
        })}
      />,
    );
    expect(html).toContain("S4D Dev · S4D/100 (только чтение)");
    expect(html).toContain("S4DK900142");
    expect(html).toContain("изменяемый");
    expect(html).toContain("4 об.");
    expect(html).toContain("Ожидают публикации: 1");
    expect(html).toContain("Коллизии (2): CLAS ZCL_A, CLAS ZCL_B");
  });
});
