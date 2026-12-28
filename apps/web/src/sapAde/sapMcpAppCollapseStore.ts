import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import { useSyncExternalStore } from "react";

import { isSapAdeMcpApp, isSapPrCardMcpApp } from "./sapMcpApps";

export interface SapMcpAppCollapseKeyParts {
  readonly environmentId: string;
  readonly conversationThreadId: string;
  readonly itemId: string;
  readonly attachmentId: string;
}

export interface SapMcpAppCollapseTarget {
  readonly itemId: string;
  readonly attachmentId: string;
}

export interface SapMcpAppCollapseStore {
  readonly get: (key: string) => boolean | undefined;
  readonly set: (key: string, expanded: boolean) => void;
  readonly delete: (key: string) => void;
  readonly clear: () => void;
  readonly size: () => number;
  readonly subscribe: (listener: () => void) => () => void;
}

const DEFAULT_MAX_ENTRIES = 500;

export function makeSapMcpAppCollapseKey(parts: SapMcpAppCollapseKeyParts): string {
  return `${parts.environmentId}:${parts.conversationThreadId}:${parts.itemId}:${parts.attachmentId}`;
}

export function createSapMcpAppCollapseStore(
  maxEntries: number = DEFAULT_MAX_ENTRIES,
): SapMcpAppCollapseStore {
  const limit = Math.max(1, Math.floor(maxEntries));
  const entries = new Map<string, boolean>();
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    get: (key) => entries.get(key),
    set: (key, expanded) => {
      const exists = entries.has(key);
      if (exists && entries.get(key) === expanded) return;
      if (!exists && entries.size >= limit) {
        const oldest = entries.keys().next();
        if (!oldest.done) {
          entries.delete(oldest.value);
        }
      }
      // Updating an existing key in Map preserves its original FIFO insertion order.
      entries.set(key, expanded);
      emit();
    },
    delete: (key) => {
      if (!entries.delete(key)) return;
      emit();
    },
    clear: () => {
      if (entries.size === 0) return;
      entries.clear();
      emit();
    },
    size: () => entries.size,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const sapMcpAppCollapseStore: SapMcpAppCollapseStore =
  createSapMcpAppCollapseStore(DEFAULT_MAX_ENTRIES);

export function useSapMcpAppCollapseOverride(
  key: string,
  store: SapMcpAppCollapseStore = sapMcpAppCollapseStore,
): boolean | undefined {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get(key),
    () => undefined,
  );
}

/**
 * Returns whether the target SAP MCP App iframe widget is the latest collapsible
 * widget in the timeline. `sap-pr-card` (native anchor) and non-SAP MCP Apps are ignored.
 * Falls back to `true` when `items` is empty or does not contain the target (e.g. isolated render).
 */
export function isLatestCollapsibleSapMcpApp(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  target: SapMcpAppCollapseTarget,
): boolean {
  let foundTarget = false;
  let lastCollapsible: SapMcpAppCollapseTarget | null = null;

  for (const row of items) {
    if (row.item.type !== "dynamic_tool") continue;
    const mcpApp = mcpAppFromToolItem(row.item);
    if (!mcpApp || !isSapAdeMcpApp(mcpApp) || isSapPrCardMcpApp(mcpApp)) continue;

    lastCollapsible = {
      itemId: row.sourceItemId,
      attachmentId: mcpApp.attachmentId,
    };
    if (row.sourceItemId === target.itemId && mcpApp.attachmentId === target.attachmentId) {
      foundTarget = true;
    }
  }

  if (!foundTarget || lastCollapsible === null) {
    return true;
  }
  return (
    lastCollapsible.itemId === target.itemId && lastCollapsible.attachmentId === target.attachmentId
  );
}
