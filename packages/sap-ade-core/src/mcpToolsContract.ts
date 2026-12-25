import type { McpToolAnnotations, SapAdeMcpRoleProfile } from "./contracts/index.d.mts";
import mcpToolsContractJson from "./contracts/mcp-tools-contract.json" with { type: "json" };

export interface SapAdeMcpToolsContractLimits {
  readonly prCommitMaxSteps: number;
  readonly prCommitMaxPaths: number;
  readonly prCommitMaxTitleChars: number;
  readonly prCommitMaxCommitBodyChars: number;
  readonly prCommitMaxPrBodyChars: number;
  readonly prCommitMaxMessageChars: number;
  readonly prCommitMaxPathChars: number;
  readonly prCommitMaxTransportDescChars: number;
  readonly codeExecMaxCallSteps: number;
  readonly codeExecMinPurposeRunes: number;
  readonly codeExecMaxPurposeRunes: number;
  readonly codeExecMinTimeoutMs: number;
  readonly codeExecMaxTimeoutMs: number;
  readonly codeExecDefaultTimeoutMs: number;
  readonly maxFrameBytes: number;
  readonly structuredContentLimitBytes: number;
}

export interface SapAdeMcpToolsContractTool {
  readonly name: string;
  readonly description: string;
  readonly source: "built-in" | "passthrough" | "code-exec" | "context-read" | string;
  readonly audience: "agent" | "app-only" | string;
  readonly readOnly: boolean;
  readonly supportsDryRun?: boolean;
  readonly eager?: boolean;
  readonly taskSupport?: "optional" | "required" | "forbidden";
  readonly roleProfiles: ReadonlyArray<SapAdeMcpRoleProfile>;
  readonly annotations: McpToolAnnotations & {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
  };
  readonly meta?: Record<string, unknown>;
  readonly inputSchema: Record<string, unknown>;
}

export interface SapAdeMcpToolsContract {
  readonly schemaVersion: number;
  readonly limits: SapAdeMcpToolsContractLimits;
  readonly forbiddenForAgent: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<SapAdeMcpToolsContractTool>;
}

export const SAP_ADE_MCP_TOOLS_CONTRACT: SapAdeMcpToolsContract =
  mcpToolsContractJson as unknown as SapAdeMcpToolsContract;
