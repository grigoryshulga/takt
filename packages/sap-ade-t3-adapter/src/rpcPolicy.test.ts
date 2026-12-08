import { describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_OPERATE_RPC_METHODS,
  SAP_ADE_READ_ONLY_RPC_METHODS,
  SAP_ADE_RPC_METHODS,
  classifySapAdeRpc,
  isSapAdeRpcMethod,
} from "./rpcPolicy.ts";

describe("SAP ADE RPC policy", () => {
  it("covers exactly the 114 seam RPCs", () => {
    expect(SAP_ADE_RPC_METHODS).toHaveLength(114);
    expect(new Set(SAP_ADE_RPC_METHODS).size).toBe(114);
  });

  it("splits the allowlist from the mutations with no overlap", () => {
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size).toBe(41);
    expect(SAP_ADE_OPERATE_RPC_METHODS.size).toBe(73);
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size + SAP_ADE_OPERATE_RPC_METHODS.size).toBe(114);
    for (const method of SAP_ADE_READ_ONLY_RPC_METHODS) {
      expect(SAP_ADE_OPERATE_RPC_METHODS.has(method)).toBe(false);
      expect(isSapAdeRpcMethod(method)).toBe(true);
    }
  });

  it("keeps read-only settings reads separate from settings mutations", () => {
    expect(classifySapAdeRpc("sap.settings")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsCatalog")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsBranches")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsTest")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSaveProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDuplicateProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDeleteProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsImport")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetDefault")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetAdapter")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetAgentMcp")).toBe("operate");
  });

  it("classifies review and write RPCs as operate", () => {
    for (const method of [
      "sap.operations.prepare",
      "sap.operations.confirm",
      "sap.operations.dismiss",
      "sap.operations.recovery.discard",
      "sap.publish.submit",
      "sap.source.submit",
      "sap.createTransport",
      "sap.agent.submitReview",
      "sap.local.merge",
      "sap.diff.approve",
      "sap.diff.reject",
      "sap.attach",
      "sap.create",
      "sap.local.diff",
      "sap.local.objectDiff",
      "sap.objectDetails",
    ]) {
      expect(classifySapAdeRpc(method)).toBe("operate");
    }
  });

  it("treats the adapter-owned readSnapshot and bindings.summary as reads and postToJira as operate", () => {
    expect(classifySapAdeRpc("sap.diff.readSnapshot")).toBe("read-only");
    expect(classifySapAdeRpc("sap.bindings.summary")).toBe("read-only");
    expect(classifySapAdeRpc("sap.taskClose.postToJira")).toBe("operate");
  });

  it("classifies audit, dry-run, and envPolicy RPCs cleanly", () => {
    expect(classifySapAdeRpc("sap.audit.list")).toBe("read-only");
    expect(classifySapAdeRpc("sap.operations.dryRun")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.status")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.approveRelaxation")).toBe("operate");
    expect(classifySapAdeRpc("sap.policy.rejectRelaxation")).toBe("operate");
  });

  it("rejects methods outside the 114", () => {
    expect(classifySapAdeRpc("sap.deleteEverything")).toBe("unknown");
    expect(classifySapAdeRpc("")).toBe("unknown");
    expect(isSapAdeRpcMethod("sap.context")).toBe(true);
    expect(isSapAdeRpcMethod("toString")).toBe(false);
  });
});
