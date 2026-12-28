import type { ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import { resolveProviderMcpServers } from "../mcp/providerMcpCapabilities.ts";

export interface ProviderMcpThreadContext {
  readonly projectId: ProjectId | null;
  readonly toolOverrides?: ThreadToolOverrides | undefined;
}

export const loadProviderMcpServerResolver = Effect.fn("sap.loadProviderMcpServerResolver")(
  function* (
    settings: ServerSettings,
    thread: ProviderMcpThreadContext | undefined,
    cwd: string | undefined,
  ) {
    const svc = yield* Effect.serviceOption(AgentMcpServers.AgentMcpServers);
    const agentMcpServers = Option.isSome(svc) ? (yield* svc.value.list).servers : [];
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
