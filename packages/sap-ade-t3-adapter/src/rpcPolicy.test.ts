import { describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_OPERATE_RPC_METHODS,
  SAP_ADE_READ_ONLY_RPC_METHODS,
  SAP_ADE_RPC_METHODS,
  type SapAdeRpcManifestEntry,
  classifySapAdeRpc,
  createDynamicSapAdeRpcPolicy,
  createStaticSapAdeRpcPolicy,
  isSapAdeRpcMethod,
  isStaticStatefulReviewRpc,
} from "./rpcPolicy.ts";

describe("SAP ADE RPC policy", () => {
  it("covers exactly the 117 seam RPCs", () => {
    expect(SAP_ADE_RPC_METHODS).toHaveLength(117);
    expect(new Set(SAP_ADE_RPC_METHODS).size).toBe(117);
  });

  it("splits the allowlist from the mutations with no overlap", () => {
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size).toBe(43);
    expect(SAP_ADE_OPERATE_RPC_METHODS.size).toBe(74);
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size + SAP_ADE_OPERATE_RPC_METHODS.size).toBe(117);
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
      "sap.local.allDiff",
      "sap.local.diff",
      "sap.local.objectDiff",
    ]) {
      expect(classifySapAdeRpc(method)).toBe("operate");
    }
    expect(classifySapAdeRpc("sap.objectDetails")).toBe("read-only");
  });

  it("treats the adapter-owned readSnapshot, bindings.summary, and projectSettings.get as reads and projectSettings.set/postToJira as operate", () => {
    expect(classifySapAdeRpc("sap.diff.readSnapshot")).toBe("read-only");
    expect(classifySapAdeRpc("sap.bindings.summary")).toBe("read-only");
    expect(classifySapAdeRpc("sap.projectSettings.get")).toBe("read-only");
    expect(classifySapAdeRpc("sap.projectSettings.set")).toBe("operate");
    expect(classifySapAdeRpc("sap.taskClose.postToJira")).toBe("operate");
  });

  it("classifies audit, dry-run, and envPolicy RPCs cleanly", () => {
    expect(classifySapAdeRpc("sap.audit.list")).toBe("read-only");
    expect(classifySapAdeRpc("sap.operations.dryRun")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.status")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.approveRelaxation")).toBe("operate");
    expect(classifySapAdeRpc("sap.policy.rejectRelaxation")).toBe("operate");
  });

  it("rejects methods outside the 117", () => {
    expect(classifySapAdeRpc("sap.deleteEverything")).toBe("unknown");
    expect(classifySapAdeRpc("")).toBe("unknown");
    expect(isSapAdeRpcMethod("sap.context")).toBe(true);
    expect(isSapAdeRpcMethod("toString")).toBe(false);
  });

  it("matches static exports in createStaticSapAdeRpcPolicy", () => {
    const policy = createStaticSapAdeRpcPolicy();
    expect(policy.methods.size).toBe(SAP_ADE_RPC_METHODS.length);
    for (const method of SAP_ADE_RPC_METHODS) {
      expect(policy.methods.has(method)).toBe(true);
      expect(policy.classify(method)).toBe(classifySapAdeRpc(method));
      expect(policy.isStateful(method)).toBe(isStaticStatefulReviewRpc(method));
    }
    expect(policy.isStateful("sap.diff.approve")).toBe(true);
    expect(policy.isStateful("sap.agent.submitReview")).toBe(true);
    expect(policy.isStateful("sap.publish.submit")).toBe(true);
    expect(policy.isStateful("sap.source.submit")).toBe(true);
    expect(policy.isStateful("sap.context")).toBe(false);
    expect(policy.classify("sap.unknown")).toBe("unknown");
    expect(policy.classify("toString")).toBe("unknown");
    expect(policy.isStateful("constructor")).toBe(false);
  });

  it("resolves custom manifest entries and stateful flags in createDynamicSapAdeRpcPolicy", () => {
    const manifest: readonly SapAdeRpcManifestEntry[] = [
      { method: "sap.context", access: "read-only", stateful: false },
      { method: "sap.diff.approve", access: "operate", stateful: true },
      { method: "sap.custom.read", access: "read-only" },
      { method: "sap.custom.mutate", access: "operate" },
    ];
    const policy = createDynamicSapAdeRpcPolicy(manifest);

    expect(policy.classify("sap.context")).toBe("read-only");
    expect(policy.isStateful("sap.context")).toBe(false);

    expect(policy.classify("sap.diff.approve")).toBe("operate");
    expect(policy.isStateful("sap.diff.approve")).toBe(true);

    expect(policy.classify("sap.custom.read")).toBe("read-only");
    expect(policy.isStateful("sap.custom.read")).toBe(false);

    expect(policy.classify("sap.custom.mutate")).toBe("operate");
    expect(policy.isStateful("sap.custom.mutate")).toBe(false);

    expect(policy.methods).toEqual(
      new Set([
        "sap.context",
        "sap.diff.approve",
        "sap.custom.read",
        "sap.custom.mutate",
        "sap.projectSettings.get",
        "sap.projectSettings.set",
        "sap.taskClose.postToJira",
      ]),
    );
  });

  it("includes host-owned RPCs by default and allows overriding hostEntries", () => {
    expect(SAP_ADE_HOST_OWNED_RPC_MANIFEST).toEqual([
      { method: "sap.projectSettings.get", access: "read-only", stateful: false },
      { method: "sap.projectSettings.set", access: "operate", stateful: false },
      { method: "sap.taskClose.postToJira", access: "operate", stateful: false },
    ]);

    const withDefaults = createDynamicSapAdeRpcPolicy([
      { method: "sap.context", access: "read-only" },
      { method: "sap.taskClose.postToJira", access: "read-only", stateful: true },
    ]);
    expect(withDefaults.classify("sap.taskClose.postToJira")).toBe("operate");
    expect(withDefaults.isStateful("sap.taskClose.postToJira")).toBe(false);
    expect(withDefaults.methods.has("sap.taskClose.postToJira")).toBe(true);

    const withoutHostEntries = createDynamicSapAdeRpcPolicy(
      [{ method: "sap.context", access: "read-only" }],
      [],
    );
    expect(withoutHostEntries.classify("sap.taskClose.postToJira")).toBe("unknown");
    expect(withoutHostEntries.isStateful("sap.taskClose.postToJira")).toBe(false);
    expect(withoutHostEntries.methods).toEqual(new Set(["sap.context"]));
  });

  it("handles unknown methods, prototype keys, and malformed entries safely", () => {
    const malformed = [
      { method: "", access: "read-only" },
      { method: "   ", access: "operate" },
      { method: "sap.invalid.access", access: "admin" },
      { method: "sap.valid.read", access: "read-only" },
      null,
      undefined,
      { method: 42, access: "operate" },
    ] as unknown as readonly SapAdeRpcManifestEntry[];

    const policy = createDynamicSapAdeRpcPolicy(malformed, []);

    expect(policy.methods).toEqual(new Set(["sap.valid.read"]));
    expect(policy.classify("sap.valid.read")).toBe("read-only");
    expect(policy.classify("sap.invalid.access")).toBe("unknown");
    expect(policy.classify("")).toBe("unknown");
    expect(policy.classify("   ")).toBe("unknown");

    for (const key of ["toString", "constructor", "__proto__", "valueOf", "hasOwnProperty"]) {
      expect(policy.classify(key)).toBe("unknown");
      expect(policy.isStateful(key)).toBe(false);
    }
  });
});
