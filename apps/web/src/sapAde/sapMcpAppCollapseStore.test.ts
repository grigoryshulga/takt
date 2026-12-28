import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSapMcpAppCollapseStore,
  isLatestCollapsibleSapMcpApp,
  makeSapMcpAppCollapseKey,
} from "./sapMcpAppCollapseStore";

function makeProjectedMcpAppItem(input: {
  readonly sourceItemId: string;
  readonly attachmentId: string;
  readonly resourceUri: string;
  readonly server?: string;
  readonly tool?: string;
}): OrchestrationV2ProjectedTurnItem {
  const server = input.server ?? "sap-ade";
  const tool = input.tool ?? "sap_table_data";
  return {
    sourceThreadId: "thread-1",
    sourceItemId: input.sourceItemId,
    item: {
      id: input.sourceItemId,
      type: "dynamic_tool",
      toolName: `${server}.${tool}`,
      status: "completed",
      ordinal: 1,
      runId: "run-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      output: {
        [MCP_APP_OUTPUT_KEY]: {
          attachmentId: input.attachmentId,
          server,
          tool,
          resourceUri: input.resourceUri,
        },
      },
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

describe("sapMcpAppCollapseStore", () => {
  it("builds stable composite keys from environment, thread, item, and attachment", () => {
    expect(
      makeSapMcpAppCollapseKey({
        environmentId: "env-1",
        conversationThreadId: "thread-2",
        itemId: "item-3",
        attachmentId: "att-4",
      }),
    ).toBe("env-1:thread-2:item-3:att-4");
  });

  it("supports get/set/delete/clear/subscribe and enforces FIFO eviction at max=500 without shifting existing keys", () => {
    const store = createSapMcpAppCollapseStore(3);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set("k1", true);
    store.set("k2", false);
    store.set("k3", true);
    expect(store.size()).toBe(3);
    expect(listener).toHaveBeenCalledTimes(3);

    // Updating an existing key preserves its original FIFO insertion order.
    store.set("k1", false);
    expect(store.get("k1")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(4);

    // Setting the same value is a no-op.
    store.set("k1", false);
    expect(listener).toHaveBeenCalledTimes(4);

    // Inserting a 4th key evicts k1 (the oldest inserted), not k2.
    store.set("k4", true);
    expect(store.size()).toBe(3);
    expect(store.get("k1")).toBeUndefined();
    expect(store.get("k2")).toBe(false);
    expect(store.get("k3")).toBe(true);
    expect(store.get("k4")).toBe(true);

    store.delete("k2");
    expect(store.get("k2")).toBeUndefined();
    expect(store.size()).toBe(2);

    unsubscribe();
    store.clear();
    expect(store.size()).toBe(0);
    expect(listener).toHaveBeenCalledTimes(6);

    // Default max capacity is 500 entries.
    const defaultStore = createSapMcpAppCollapseStore();
    for (let i = 0; i < 505; i += 1) {
      defaultStore.set(`entry-${i}`, i % 2 === 0);
    }
    expect(defaultStore.size()).toBe(500);
    expect(defaultStore.get("entry-0")).toBeUndefined();
    expect(defaultStore.get("entry-4")).toBeUndefined();
    expect(defaultStore.get("entry-5")).toBe(false);
    expect(defaultStore.get("entry-504")).toBe(true);
  });

  it("identifies only the latest collapsible SAP MCP App and ignores sap-pr-card and non-SAP apps", () => {
    // Empty timeline or unknown target safely falls back to expanded (true).
    expect(isLatestCollapsibleSapMcpApp([], { itemId: "item-1", attachmentId: "att-1" })).toBe(
      true,
    );

    const items = [
      makeProjectedMcpAppItem({
        sourceItemId: "item-1",
        attachmentId: "att-1",
        resourceUri: "ui://sap-ade/table-preview",
      }),
      makeProjectedMcpAppItem({
        sourceItemId: "item-2",
        attachmentId: "att-2",
        resourceUri: "ui://sap-ade/benchmark",
      }),
      // Trailing native PR card must NOT displace item-2 as latest collapsible iframe widget.
      makeProjectedMcpAppItem({
        sourceItemId: "item-3",
        attachmentId: "att-3",
        resourceUri: "ui://sap-ade/sap-pr-card",
      }),
      // Trailing non-SAP MCP App must also be ignored.
      makeProjectedMcpAppItem({
        sourceItemId: "item-4",
        attachmentId: "att-4",
        resourceUri: "ui://other-server/chart",
        server: "other-server",
      }),
    ];

    expect(isLatestCollapsibleSapMcpApp(items, { itemId: "item-1", attachmentId: "att-1" })).toBe(
      false,
    );
    expect(isLatestCollapsibleSapMcpApp(items, { itemId: "item-2", attachmentId: "att-2" })).toBe(
      true,
    );
    expect(
      isLatestCollapsibleSapMcpApp(items, { itemId: "item-missing", attachmentId: "att-missing" }),
    ).toBe(true);
  });
});
