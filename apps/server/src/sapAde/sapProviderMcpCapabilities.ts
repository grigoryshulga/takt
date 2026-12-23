import type {
  ProjectId,
  ServerProvider,
  ServerSettings,
  ThreadToolOverrides,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import { resolveProviderMcpServers } from "../mcp/providerMcpCapabilities.ts";

export interface ProviderMcpThreadContext {
  readonly projectId: ProjectId | null;
  readonly toolOverrides?: ThreadToolOverrides | undefined;
}

/**
 * Captures host MCP discovery and home directory once per capabilities request
 * and returns a synchronous per-provider resolver for `orchestrator_capabilities`.
 */
export const loadProviderMcpServerResolver = Effect.fn("sap.loadProviderMcpServerResolver")(
  function* (
    settings: ServerSettings,
    thread: ProviderMcpThreadContext | undefined,
    cwd: string | undefined,
  ) {
    const agentMcpService = yield* Effect.serviceOption(AgentMcpServers.AgentMcpServers);
    const agentMcpServers = Option.isSome(agentMcpService)
      ? (yield* agentMcpService.value.list).servers
      : [];
    const homeDir = Option.getOrUndefined(yield* Effect.serviceOption(HostProcess.HomeDirectory));
    const projectId = thread?.projectId ?? null;
    const threadOverrides = thread?.toolOverrides;
    return (provider: Pick<ServerProvider, "driver">): ReadonlyArray<string> =>
      resolveProviderMcpServers({
        provider,
        settings,
        projectId,
        threadOverrides,
        agentMcpServers,
        cwd,
        homeDir,
      });
  },
);
