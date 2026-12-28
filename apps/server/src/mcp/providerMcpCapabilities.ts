import type { AgentMcpServer, ThreadToolOverrides } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { resolveAgentTools } from "./resolveAgentTools.ts";

const tilde = (file: string, homeDir: string | undefined) =>
  homeDir !== undefined && (file === homeDir || file.startsWith(`${homeDir}/`))
    ? `~${file.slice(homeDir.length)}`
    : file;

/**
 * Returns sorted, deduplicated enabled MCP server names available to a provider:
 * T3-managed servers (with project and thread overrides) plus enabled provider-native
 * servers discovered from that driver's config files.
 */
export function resolveProviderMcpServers(input: {
  readonly provider: Pick<ServerProvider, "driver">;
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly threadOverrides: ThreadToolOverrides | undefined;
  readonly agentMcpServers: ReadonlyArray<AgentMcpServer>;
  readonly cwd?: string | undefined;
  readonly homeDir?: string | undefined;
}): ReadonlyArray<string> {
  const tools = resolveAgentTools(input.settings, input.projectId, input.threadOverrides);
  const disabledNative = new Set(tools.disabledAgentMcpServers ?? []);
  const names = new Set<string>(tools.servers.map((server) => server.name));
  const tildeCwd = input.cwd === undefined ? undefined : tilde(input.cwd, input.homeDir);
  for (const server of input.agentMcpServers) {
    if (disabledNative.has(server.name)) continue;
    const matchesDriver = server.sources.some(
      (source) =>
        source.driver === input.provider.driver &&
        !source.disabled &&
        (source.project === undefined ||
          (input.cwd !== undefined &&
            (source.project === input.cwd || source.project === tildeCwd))),
    );
    if (matchesDriver) {
      names.add(server.name);
    }
  }
  return [...names].toSorted((left, right) => left.localeCompare(right));
}
