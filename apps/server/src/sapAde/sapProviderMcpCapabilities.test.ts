import { it } from "@effect/vitest";
import { McpServerTransport, type AgentMcpServer } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import * as AgentMcpServers from "../mcp/AgentMcpServers.ts";
import { loadProviderMcpServerResolver } from "./sapProviderMcpCapabilities.ts";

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

describe("loadProviderMcpServerResolver", () => {
  it.effect(
    "loads AgentMcpServers once and resolves per-provider servers with tilde cwd and thread overrides",
    () =>
      Effect.gen(function* () {
        const projectId = ProjectId.make("project-220");
        let listCalls = 0;
        const settings: ServerSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          mcpServers: {
            "sap-ade": { enabled: true, transport: makeStdioServer("sap-ade") },
            tracker: { enabled: true, transport: makeStdioServer("tracker") },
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
        const servers: ReadonlyArray<AgentMcpServer> = [
          makeAgentServer("figma", [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
          ]),
          makeAgentServer("github", [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
            {
              agent: "Codex",
              driver: ProviderDriverKind.make("codex"),
              file: "~/.codex/config.toml",
            },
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

        const resolve = yield* loadProviderMcpServerResolver(
          settings,
          { projectId, toolOverrides: { mcpServers: { tracker: false } } },
          "/home/dev/work/app",
        ).pipe(
          Effect.provideService(HostProcess.HomeDirectory, "/home/dev"),
          Effect.provideService(AgentMcpServers.AgentMcpServers, {
            list: Effect.sync(() => {
              listCalls += 1;
              return { servers };
            }),
          }),
        );

        expect(resolve({ driver: ProviderDriverKind.make("claudeAgent") })).toEqual([
          "github",
          "local-tool",
          "project-docs",
          "sap-ade",
        ]);
        expect(resolve({ driver: ProviderDriverKind.make("codex") })).toEqual([
          "github",
          "project-docs",
          "sap-ade",
        ]);
        expect(listCalls).toBe(1);
      }),
  );

  it.effect("falls back to T3-managed servers when AgentMcpServers is not provided", () =>
    Effect.gen(function* () {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          "sap-ade": { enabled: true, transport: makeStdioServer("sap-ade") },
          disabled: { enabled: false, transport: makeStdioServer("disabled") },
        },
      };

      const resolve = yield* loadProviderMcpServerResolver(settings, undefined, undefined);
      expect(resolve({ driver: ProviderDriverKind.make("claudeAgent") })).toEqual(["sap-ade"]);
    }),
  );

  it.effect("excludes project-scoped native servers when thread and cwd are omitted", () =>
    Effect.gen(function* () {
      const settings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          "sap-ade": { enabled: true, transport: makeStdioServer("sap-ade") },
        },
      };
      const servers: ReadonlyArray<AgentMcpServer> = [
        makeAgentServer("global-tool", [
          {
            agent: "Claude",
            driver: ProviderDriverKind.make("claudeAgent"),
            file: "~/.claude.json",
          },
        ]),
        makeAgentServer("project-only", [
          {
            agent: "Claude",
            driver: ProviderDriverKind.make("claudeAgent"),
            file: "~/.claude.json",
            project: "~/work/app",
          },
        ]),
      ];

      const resolve = yield* loadProviderMcpServerResolver(settings, undefined, undefined).pipe(
        Effect.provideService(HostProcess.HomeDirectory, "/home/dev"),
        Effect.provideService(AgentMcpServers.AgentMcpServers, {
          list: Effect.succeed({ servers }),
        }),
      );

      expect(resolve({ driver: ProviderDriverKind.make("claudeAgent") })).toEqual([
        "global-tool",
        "sap-ade",
      ]);
    }),
  );
});
