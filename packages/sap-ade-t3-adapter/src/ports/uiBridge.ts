import type {
  RpcContext,
  RpcEnvelope,
  SapUiTopic,
  StatusBarItemUpdate,
  UiBridgePort,
} from "@sap-ade/core/ports";

import type { SapAdePushTopic } from "../protocol.ts";
import { redactSapSecrets } from "./eventBus.ts";

export type SapAdeRpcHandler = (input: unknown, ctx: RpcContext) => Promise<RpcEnvelope>;

export interface SapAdeUiBridgeOptions {
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly now?: (() => number) | undefined;
}

export interface SapAdeUiBridge {
  readonly port: UiBridgePort;
  readonly handlers: ReadonlyMap<string, SapAdeRpcHandler>;
  readonly statusItems: (workspaceId: string) => ReadonlyArray<StatusBarItemUpdate>;
  invoke(method: string, input: unknown, ctx: RpcContext): Promise<RpcEnvelope>;
  runCommand(name: string, args: unknown, ctx: { readonly signal?: AbortSignal }): Promise<unknown>;
}

const errorMessage = (error: unknown): string =>
  redactSapSecrets(error instanceof Error ? error.message : "SAP ADE request failed.");

/**
 * Registers every core RPC handler and turns core pushes into the single WebSocket event
 * stream. The HTTP seam looks handlers up by method; nothing else in the core knows about HTTP.
 */
export function createSapAdeUiBridge(options: SapAdeUiBridgeOptions): SapAdeUiBridge {
  const handlers = new Map<string, SapAdeRpcHandler>();
  const commands = new Map<
    string,
    (args: unknown, ctx: { readonly signal?: AbortSignal }) => Promise<unknown>
  >();
  const statusByWorkspace = new Map<string, ReadonlyArray<StatusBarItemUpdate>>();
  const now = options.now ?? Date.now;
  let focusedWorkspaceId: string | undefined;

  const publish = (topic: SapAdePushTopic, payload: Record<string, unknown>): void => {
    options.publish(topic, payload);
  };

  const port: UiBridgePort = {
    handleRpc(method, handler) {
      handlers.set(method, handler);
    },
    postEvent(topic: SapUiTopic, payload) {
      if (typeof payload.workspaceId === "string") focusedWorkspaceId = payload.workspaceId;
      publish(topic, payload);
    },
    async notify(input) {
      publish("sap.notification", {
        title: input.title,
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.tone === undefined ? {} : { tone: input.tone }),
      });
    },
    async updateStatusBar(items) {
      let allSucceeded = true;
      for (const item of items) {
        try {
          publish("sap.status.changed", { id: item.id, item });
        } catch {
          allSucceeded = false;
        }
      }
      if (items.length > 0) statusByWorkspace.set(focusedWorkspaceId ?? "latest", items);
      return { allSucceeded };
    },
    registerCommand(name, handler) {
      commands.set(name, handler);
    },
    async openPanel(panel) {
      publish("sap.navigation", { panel, openedAt: now() });
      return { opened: true };
    },
  };

  return {
    port,
    handlers,
    statusItems: (workspaceId) => statusByWorkspace.get(workspaceId) ?? [],
    async invoke(method, input, ctx) {
      const handler = handlers.get(method);
      if (handler === undefined) return { error: `Unknown SAP ADE RPC: ${method}` };
      try {
        return await handler(input, ctx);
      } catch (error) {
        return { error: errorMessage(error) };
      }
    },
    async runCommand(name, args, ctx) {
      const handler = commands.get(name);
      if (handler === undefined) throw new Error(`Unknown SAP ADE command: ${name}`);
      return await handler(args, ctx);
    },
  };
}
