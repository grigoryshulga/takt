import { describe, expect, it } from "vite-plus/test";
import {
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_HUMAN_ONLY_BINDING_RPC_METHODS,
  SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS,
  createDynamicSapAdeRpcPolicy,
  createStaticSapAdeRpcPolicy,
  isAgentCallerSurface,
  isSapAdeHumanOnlyRpc,
} from "./rpcPolicy.ts";

describe("rpcPolicy", () => {
  it("fails closed before Go handshake and only exposes host-owned RPCs", () => {
    const policy = createStaticSapAdeRpcPolicy();
    expect(policy.methods.size).toBe(SAP_ADE_HOST_OWNED_RPC_MANIFEST.length);
    expect(policy.classify("sap.projectSettings.get")).toBe("read-only");
    expect(policy.classify("sap.projectSettings.set")).toBe("operate");
    expect(policy.classify("sap.context")).toBe("unknown");
    expect(policy.classify("sap.pr.merge")).toBe("unknown");
  });

  it("classifies dynamic Go manifest entries, blocks sap.taskClose.*, and protects NEVER_STATEFUL RPCs", () => {
    const policy = createDynamicSapAdeRpcPolicy([
      { method: "sap.context", access: "read-only", stateful: false },
      { method: "sap.publish.submit", access: "operate", stateful: true },
      { method: "sap.pr.merge", access: "operate", stateful: true },
      { method: "sap.taskClose.prepare", access: "read-only", stateful: false },
      { method: "sap.invalid", access: "admin" as "operate" },
    ]);
    expect(policy.classify("sap.context")).toBe("read-only");
    expect(policy.classify("sap.publish.submit")).toBe("operate");
    expect(policy.isStateful("sap.publish.submit")).toBe(true);
    expect(policy.isStateful("sap.pr.merge")).toBe(false);
    expect(policy.classify("sap.taskClose.prepare")).toBe("unknown");
    expect(policy.classify("sap.invalid")).toBe("unknown");
    expect(policy.classify("__proto__")).toBe("unknown");
    expect(policy.classify("sap.diagnostics.collect")).toBe("read-only");
  });

  it("enforces ADR-0003 human-only PR & binding methods and detects agent caller surface", () => {
    for (const m of [
      ...SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS,
      ...SAP_ADE_HUMAN_ONLY_BINDING_RPC_METHODS,
    ]) {
      expect(isSapAdeHumanOnlyRpc(m)).toBe(true);
    }
    expect(isSapAdeHumanOnlyRpc("sap.pr.list")).toBe(false);
    expect(isAgentCallerSurface({ surface: "agent" })).toBe(true);
    expect(isAgentCallerSurface({ surface: " AGENT " })).toBe(true);
    expect(isAgentCallerSurface({ surface: "panel" })).toBe(false);
    expect(isAgentCallerSurface(null)).toBe(false);
  });
});
