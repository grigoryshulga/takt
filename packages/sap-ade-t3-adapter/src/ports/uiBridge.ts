import type {
  RpcContext,
  RpcEnvelope,
  SapUiTopic,
  StatusBarItemUpdate,
  UiBridgePort,
} from "@sap-ade/core/ports";

import type { SapAdePushTopic } from "../protocol.ts";
import { redactSapSecrets } from "./eventBus.ts";

export type SapAdeReviewState = "stale" | "unknown";

export type SapAdeRpcOutcome = RpcEnvelope & {
  readonly reviewState?: SapAdeReviewState | undefined;
};

export type SapAdeRpcHandler = (input: unknown, ctx: RpcContext) => Promise<SapAdeRpcOutcome>;

export interface SapAdeUiBridgeOptions {
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly now?: (() => number) | undefined;
}

export interface SapAdeUiBridge {
  readonly port: UiBridgePort;
  readonly handlers: ReadonlyMap<string, SapAdeRpcHandler>;
  readonly statusItems: (workspaceId: string) => ReadonlyArray<StatusBarItemUpdate>;
  /** The RPC caller's workspace, so status frames are not dropped for lacking one. */
  setFocusedWorkspace(workspaceId: string | undefined): void;
  invoke(method: string, input: unknown, ctx: RpcContext): Promise<SapAdeRpcOutcome>;
  runCommand(name: string, args: unknown, ctx: { readonly signal?: AbortSignal }): Promise<unknown>;
}

const errorMessage = (error: unknown): string =>
  redactSapSecrets(error instanceof Error ? error.message : "SAP ADE request failed.");

const reviewStateOf = (error: unknown): SapAdeReviewState | undefined => {
  const state = (error as { reviewState?: unknown } | null | undefined)?.reviewState;
  return state === "stale" || state === "unknown" ? state : undefined;
};

const numericText = (item: StatusBarItemUpdate | undefined): number | undefined => {
  if (item?.text === undefined) return undefined;
  const parsed = Number.parseInt(item.text, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const itemWorkspaceId = (item: StatusBarItemUpdate): string | undefined => {
  const value = (item as StatusBarItemUpdate & { readonly workspaceId?: unknown }).workspaceId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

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
        body: input.body,
        message: input.body ?? input.title,
        tone: input.tone,
        ...(focusedWorkspaceId === undefined ? {} : { workspaceId: focusedWorkspaceId }),
      });
    },
    async updateStatusBar(items) {
      let allSucceeded = true;
      const workspaceId =
        focusedWorkspaceId ?? items.map(itemWorkspaceId).find((value) => value !== undefined);
      const pendingApprovals = numericText(items.find((item) => item.id === "sap-approvals"));
      const activeAgentRequests = numericText(items.find((item) => item.id === "agent-mcp"));
      for (const item of items) {
        try {
          publish("sap.status.changed", {
            ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(pendingApprovals === undefined ? {} : { pendingApprovals }),
            ...(activeAgentRequests === undefined ? {} : { activeAgentRequests }),
            id: item.id,
            item,
          });
        } catch {
          allSucceeded = false;
        }
      }
      if (items.length > 0) statusByWorkspace.set(workspaceId ?? "latest", items);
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
    setFocusedWorkspace(workspaceId) {
      focusedWorkspaceId = workspaceId;
    },
    async invoke(method, input, ctx) {
      const handler = handlers.get(method);
      if (handler === undefined) return { error: `Unknown SAP ADE RPC: ${method}` };
      try {
        return await handler(input, ctx);
      } catch (error) {
        const reviewState = reviewStateOf(error);
        return {
          error: errorMessage(error),
          ...(reviewState === undefined ? {} : { reviewState }),
        };
      }
    },
    async runCommand(name, args, ctx) {
      const handler = commands.get(name);
      if (handler === undefined) throw new Error(`Unknown SAP ADE command: ${name}`);
      return await handler(args, ctx);
    },
  };
}
