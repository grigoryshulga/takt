import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { SapBindingsSummaryMap, SapSidebarBindingSummary } from "@sap-ade/ui/types";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  findSapBindingByThreadId,
  findSapBindingByWorktreePath,
  resetSapBindingsStoreForTests,
  setSapBindingsStoreDepsForTests,
  subscribeSapBindingsSummary,
  type SapBindingsWsLike,
} from "./sapBindingsStore";
import { SapSidebarHoverRowsContent } from "./sapSidebarBadge";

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
          topic: "sap.pr.changed",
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

  it("indexes thread-scoped bindings by explicit threadId and non-path map key", async () => {
    const summaryMap: SapBindingsSummaryMap = {
      "thread-key-only": makeSummary({
        workspaceId: "ws-thread-1",
        worktreePath: "/worktrees/shared-wt",
        profileLabel: "Key Thread Profile",
      }),
      "/worktrees/with-explicit-thread": makeSummary({
        threadId: "  thread-explicit-2  ",
        workspaceId: "ws-thread-2",
        worktreePath: "/worktrees/with-explicit-thread",
        profileLabel: "Explicit Thread Profile",
      }),
    };

    setSapBindingsStoreDepsForTests({
      debounceMs: 5,
      fetch: vi.fn(async () => {
        return new Response(JSON.stringify({ ok: true, data: summaryMap }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch,
      createWebSocket: () => ({
        close: vi.fn(),
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      }),
    });

    const unsubscribe = subscribeSapBindingsSummary(envId, connection, vi.fn());
    await vi.waitFor(() => {
      expect(findSapBindingByThreadId(envId, "thread-key-only")?.profileLabel).toBe(
        "Key Thread Profile",
      );
    });
    expect(findSapBindingByThreadId(envId, "thread-explicit-2")?.profileLabel).toBe(
      "Explicit Thread Profile",
    );
    expect(findSapBindingByWorktreePath(envId, "/worktrees/shared-wt")?.profileLabel).toBe(
      "Key Thread Profile",
    );
    expect(findSapBindingByThreadId(envId, "/worktrees/with-explicit-thread")).toBeNull();
    expect(findSapBindingByThreadId(envId, "missing-thread")).toBeNull();

    unsubscribe();
  });
});

describe("SapSidebarHoverRowsContent", () => {
  it("renders dev/test/prd tones and normalizes legacy qas tone to test", () => {
    const devHtml = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          environmentTone: "dev",
          profileLabel: "S4D Dev",
          systemId: "S4D",
          client: "100",
        })}
      />,
    );
    expect(devHtml).toContain("bg-success");
    expect(devHtml).toContain("S4D Dev · S4D/100");

    const testHtml = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          environmentTone: "test",
          profileLabel: "S4T Test",
          systemId: "S4T",
          client: "200",
        })}
      />,
    );
    expect(testHtml).toContain("bg-warning");
    expect(testHtml).toContain("S4T Test · S4T/200");

    const prdHtml = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          environmentTone: "prd",
          profileLabel: "S4P Prod",
          systemId: "S4P",
          client: "300",
        })}
      />,
    );
    expect(prdHtml).toContain("bg-error");
    expect(prdHtml).toContain("S4P Prod · S4P/300");

    // Backward compatibility: legacy "qas" tone from older sidecar normalizes to "test".
    const legacyQasHtml = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          environmentTone: "qas" as unknown as SapSidebarBindingSummary["environmentTone"],
          profileLabel: "S4Q",
          systemId: "S4Q",
          client: "200",
        })}
      />,
    );
    expect(legacyQasHtml).toContain("bg-warning");
  });

  it("renders modifiable D and released R transports, readOnly flag, approvals, and collisions", () => {
    const html = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          readOnly: true,
          transports: [
            {
              trkorr: "S4DK900142",
              status: "D",
              description: "Order pricing fix",
              objectCount: 4,
              isPrimary: true,
            },
            {
              trkorr: "S4DK900143",
              status: "R",
              description: "Released transport",
              objectCount: 2,
              isPrimary: false,
            },
          ],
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
    expect(html).toContain("Order pricing fix");
    expect(html).toContain("S4DK900143");
    expect(html).toContain("выпущен");
    expect(html).toContain("2 об.");
    expect(html).toContain("Released transport");
    expect(html).toContain("Ожидают публикации: 1");
    expect(html).toContain("Коллизии (2): CLAS ZCL_A, CLAS ZCL_B");

    const collisionWithoutTargetsHtml = renderToStaticMarkup(
      <SapSidebarHoverRowsContent
        summary={makeSummary({
          pendingApprovals: 0,
          collisionCount: 1,
          collisionTargets: [],
        })}
      />,
    );
    expect(collisionWithoutTargetsHtml).toContain("Коллизии (1)");
    expect(collisionWithoutTargetsHtml).not.toContain("Коллизии (1):");
  });
});
