import { describe, expect, it } from "vite-plus/test";
import {
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_FORBIDDEN_AGENT_TOOLS,
  filterSapAdeAgentToolsForCatalog,
  isSapAdeForbiddenAgentTool,
  isSapAdeToolAllowedInCatalog,
  isSapAdeToolAllowedInProfile,
  parseSapAdeMcpRoleProfile,
  resolveSapAdeMcpRoleProfile,
} from "./mcpToolCatalog.ts";

describe("mcpToolCatalog", () => {
  it("blocks forbidden ADR-0003 and legacy tools and restricts sap_bind_system by role profile", () => {
    expect(isSapAdeForbiddenAgentTool("sap_pr_merge")).toBe(true);
    expect(isSapAdeForbiddenAgentTool("sap_propose_publish_batch")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((t) => SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(t.name))).toBe(false);

    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "full")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "abap-author")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "cts-ops")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_pr_merge", "full")).toBe(false);
  });

  it("filters tool catalogs by role profile and validates profile names", () => {
    const sample = [
      { name: "sap_task_context", annotations: { readOnlyHint: true } },
      { name: "sap_pr_commit", annotations: { readOnlyHint: false } },
      { name: "sap_pr_merge", annotations: { readOnlyHint: false } },
      { name: "sap_bind_system", annotations: { readOnlyHint: false } },
    ];
    expect(filterSapAdeAgentToolsForCatalog(sample, "full").map((t) => t.name)).toEqual([
      "sap_task_context",
      "sap_pr_commit",
      "sap_bind_system",
    ]);
    expect(filterSapAdeAgentToolsForCatalog(sample, "read-only").map((t) => t.name)).toEqual([
      "sap_task_context",
    ]);
    expect(isSapAdeToolAllowedInCatalog("sap_pr_commit", sample, "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_task_context", sample, "read-only")).toBe(true);
    expect(parseSapAdeMcpRoleProfile("CTS-OPS")).toBe("cts-ops");
    expect(() => resolveSapAdeMcpRoleProfile("admin")).toThrow(
      /Unsupported SAP ADE MCP role profile/,
    );
  });
});
