import { McpServerTransport, type AgentMcpServer } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveProviderMcpServers } from "./providerMcpCapabilities.ts";

const makeStdioServer = (name: string): McpServerTransport => ({
  type: "stdio",
  command: "node",
  args: [`${name}.js`],
  env: [],
});

const makeAgentServer = (name: string, sources: AgentMcpServer["sources"]): AgentMcpServer => ({
  name,
  transport: makeStdioServer(name),
  valuesToEnter: [],
  dropped: [],
  sources,
});

describe("resolveProviderMcpServers", () => {
  it("combines T3-managed servers and enabled provider-native servers sorted and deduplicated", () => {
    const projectId = ProjectId.make("project-1");
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        "sap-ade": { enabled: true, transport: makeStdioServer("sap-ade") },
        disabled: { enabled: false, transport: makeStdioServer("disabled") },
      },
      disabledAgentMcpServers: ["figma"],
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            "project-docs": { enabled: true, transport: makeStdioServer("project-docs") },
          },
        },
      },
    };
    const agentMcpServers: ReadonlyArray<AgentMcpServer> = [
      makeAgentServer("figma", [
        { agent: "Claude", driver: ProviderDriverKind.make("claudeAgent"), file: "~/.claude.json" },
      ]),
      makeAgentServer("github", [
        { agent: "Claude", driver: ProviderDriverKind.make("claudeAgent"), file: "~/.claude.json" },
        {
          agent: "Codex",
          driver: ProviderDriverKind.make("codex"),
          file: "~/.codex/config.toml",
          disabled: true,
        },
      ]),
      makeAgentServer("sap-ade", [
        { agent: "Claude", driver: ProviderDriverKind.make("claudeAgent"), file: "~/.claude.json" },
      ]),
      makeAgentServer("local-tool", [
        {
          agent: "Claude",
          driver: ProviderDriverKind.make("claudeAgent"),
          file: "~/.claude.json",
          project: "~/work/app",
        },
      ]),
    ];

    expect(
      resolveProviderMcpServers({
        provider: { driver: ProviderDriverKind.make("claudeAgent") },
        settings,
        projectId,
        threadOverrides: undefined,
        agentMcpServers,
        cwd: "/home/dev/work/app",
        homeDir: "/home/dev",
      }),
    ).toEqual(["github", "local-tool", "project-docs", "sap-ade"]);

    expect(
      resolveProviderMcpServers({
        provider: { driver: ProviderDriverKind.make("codex") },
        settings,
        projectId,
        threadOverrides: undefined,
        agentMcpServers,
        cwd: "/home/dev/other",
        homeDir: "/home/dev",
      }),
    ).toEqual(["project-docs", "sap-ade"]);
  });

  it("respects thread tool overrides when disabling a T3-managed server", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        "sap-ade": { enabled: true, transport: makeStdioServer("sap-ade") },
        tracker: { enabled: true, transport: makeStdioServer("tracker") },
      },
    };

    expect(
      resolveProviderMcpServers({
        provider: { driver: ProviderDriverKind.make("claudeAgent") },
        settings,
        projectId: null,
        threadOverrides: { mcpServers: { tracker: false } },
        agentMcpServers: [],
      }),
    ).toEqual(["sap-ade"]);
  });
});
