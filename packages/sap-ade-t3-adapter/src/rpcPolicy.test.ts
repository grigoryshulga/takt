import { describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_HOST_OWNED_RPC_MANIFEST,
  SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS,
  SAP_ADE_OPERATE_RPC_METHODS,
  SAP_ADE_READ_ONLY_RPC_METHODS,
  SAP_ADE_RPC_METHODS,
  type SapAdeRpcManifestEntry,
  classifySapAdeRpc,
  createDynamicSapAdeRpcPolicy,
  createStaticSapAdeRpcPolicy,
  isAgentCallerSurface,
  isSapAdeHumanOnlyRpc,
  isSapAdeRpcMethod,
  isStaticStatefulReviewRpc,
} from "./rpcPolicy.ts";

describe("SAP ADE RPC policy", () => {
  it("covers exactly the 175 seam RPCs", () => {
    expect(SAP_ADE_RPC_METHODS).toHaveLength(175);
    expect(new Set(SAP_ADE_RPC_METHODS).size).toBe(175);
  });

  it("splits the allowlist from the mutations with no overlap", () => {
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size).toBe(74);
    expect(SAP_ADE_OPERATE_RPC_METHODS.size).toBe(101);
    expect(SAP_ADE_READ_ONLY_RPC_METHODS.size + SAP_ADE_OPERATE_RPC_METHODS.size).toBe(175);
    for (const method of SAP_ADE_READ_ONLY_RPC_METHODS) {
      expect(SAP_ADE_OPERATE_RPC_METHODS.has(method)).toBe(false);
      expect(isSapAdeRpcMethod(method)).toBe(true);
    }
  });

  it("keeps read-only settings reads separate from settings mutations", () => {
    expect(classifySapAdeRpc("sap.diagnostics.collect")).toBe("read-only");
    expect(createDynamicSapAdeRpcPolicy([]).classify("sap.diagnostics.collect")).toBe("read-only");
    expect(createDynamicSapAdeRpcPolicy([]).isStateful("sap.diagnostics.collect")).toBe(false);
    expect(classifySapAdeRpc("sap.settings")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsArchitectureGet")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsArchitectureSave")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsCatalog")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsBranches")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsTest")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSaveProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSaveEnvironment")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDuplicateProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDeleteProfile")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDeleteEnvironment")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsImport")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetDefault")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetAdapter")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetAgentMcp")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetBugReporting")).toBe("operate");
  });

  it("classifies v1.2.6 bug reporting RPCs into read-only vs operate", () => {
    expect(classifySapAdeRpc("sap.bugReports.list")).toBe("read-only");
    expect(classifySapAdeRpc("sap.bugReports.get")).toBe("read-only");
    expect(classifySapAdeRpc("sap.bugReports.checkGlab")).toBe("read-only");
    expect(classifySapAdeRpc("sap.bugReports.confirm")).toBe("operate");
    expect(classifySapAdeRpc("sap.bugReports.reject")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsSetBugReporting")).toBe("operate");
    for (const method of [
      "sap.bugReports.list",
      "sap.bugReports.get",
      "sap.bugReports.checkGlab",
      "sap.bugReports.confirm",
      "sap.bugReports.reject",
      "sap.settingsSetBugReporting",
    ]) {
      expect(isSapAdeRpcMethod(method)).toBe(true);
    }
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
      "sap.publications.objectDiff",
    ]) {
      expect(classifySapAdeRpc(method)).toBe("operate");
    }
    expect(classifySapAdeRpc("sap.objectDetails")).toBe("read-only");
  });

  it("treats readSnapshot, bindings.summary, publications.history, and projectSettings.get as reads and publications.objectDiff / projectSettings.set as operate", () => {
    expect(classifySapAdeRpc("sap.diff.readSnapshot")).toBe("read-only");
    expect(classifySapAdeRpc("sap.binding.get")).toBe("read-only");
    expect(classifySapAdeRpc("sap.binding.set")).toBe("operate");
    expect(classifySapAdeRpc("sap.binding.assignOwner")).toBe("operate");
    expect(isSapAdeHumanOnlyRpc("sap.binding.assignOwner")).toBe(true);
    expect(isSapAdeHumanOnlyRpc("sap.binding.set")).toBe(false);
    expect(isSapAdeHumanOnlyRpc("sap.binding.get")).toBe(false);
    expect(classifySapAdeRpc("sap.bindings.summary")).toBe("read-only");
    expect(classifySapAdeRpc("sap.publications.history")).toBe("read-only");
    expect(classifySapAdeRpc("sap.publications.objectDiff")).toBe("operate");
    expect(classifySapAdeRpc("sap.projectSettings.get")).toBe("read-only");
    expect(classifySapAdeRpc("sap.projectSettings.set")).toBe("operate");
    expect(classifySapAdeRpc("sap.uiContext.get")).toBe("read-only");
    expect(classifySapAdeRpc("sap.uiContext.set")).toBe("operate");
  });

  it("classifies audit, dry-run, and envPolicy RPCs cleanly", () => {
    expect(classifySapAdeRpc("sap.audit.list")).toBe("read-only");
    expect(classifySapAdeRpc("sap.operations.dryRun")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.status")).toBe("read-only");
    expect(classifySapAdeRpc("sap.policy.approveRelaxation")).toBe("operate");
    expect(classifySapAdeRpc("sap.policy.rejectRelaxation")).toBe("operate");
  });

  it("classifies v0.10.0 STMS importHistory, ST22 dumps, and transport tracker RPCs", () => {
    expect(classifySapAdeRpc("sap.transport.importHistory")).toBe("read-only");
    expect(classifySapAdeRpc("sap.dumps.list")).toBe("read-only");
    expect(classifySapAdeRpc("sap.dumps.read")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.trackerScopes")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.trackerList")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.trackerGet")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.trackerCreate")).toBe("operate");
  });

  it("classifies v1.1.0 landscape environment, extended CTS, and ATC RPCs", () => {
    expect(classifySapAdeRpc("sap.atc.check")).toBe("read-only");
    expect(classifySapAdeRpc("sap.atc.variants")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.inspect")).toBe("read-only");
    expect(classifySapAdeRpc("sap.transports.search")).toBe("read-only");
    expect(classifySapAdeRpc("sap.settingsSaveEnvironment")).toBe("operate");
    expect(classifySapAdeRpc("sap.settingsDeleteEnvironment")).toBe("operate");
    for (const method of [
      "sap.atc.check",
      "sap.atc.variants",
      "sap.transports.inspect",
      "sap.transports.search",
      "sap.settingsSaveEnvironment",
      "sap.settingsDeleteEnvironment",
    ]) {
      expect(isSapAdeRpcMethod(method)).toBe(true);
    }
  });

  it("classifies v1.2.0 navigation, lock status, cross-env diff, and hover decode RPCs as read-only and non-stateful", () => {
    const policy = createStaticSapAdeRpcPolicy();
    for (const method of [
      "sap.navigation.outline",
      "sap.navigation.resolve",
      "sap.navigation.typeMetadata",
      "sap.locks.status",
      "sap.compare.envs",
      "sap.hover.decode",
    ]) {
      expect(isSapAdeRpcMethod(method)).toBe(true);
      expect(classifySapAdeRpc(method)).toBe("read-only");
      expect(policy.classify(method)).toBe("read-only");
      expect(policy.isStateful(method)).toBe(false);
    }
  });

  it("classifies v1.2.0 package management RPCs (info read-only, change operate)", () => {
    const policy = createStaticSapAdeRpcPolicy();
    expect(isSapAdeRpcMethod("sap.package.info")).toBe(true);
    expect(classifySapAdeRpc("sap.package.info")).toBe("read-only");
    expect(policy.classify("sap.package.info")).toBe("read-only");
    expect(policy.isStateful("sap.package.info")).toBe(false);

    expect(isSapAdeRpcMethod("sap.package.change")).toBe(true);
    expect(classifySapAdeRpc("sap.package.change")).toBe("operate");
    expect(policy.classify("sap.package.change")).toBe("operate");
    expect(policy.isStateful("sap.package.change")).toBe(false);
  });

  it("classifies v1.2.0 descriptions RPCs (read-only vs operate)", () => {
    const policy = createStaticSapAdeRpcPolicy();
    expect(isSapAdeRpcMethod("sap.descriptions.read")).toBe(true);
    expect(classifySapAdeRpc("sap.descriptions.read")).toBe("read-only");
    expect(policy.classify("sap.descriptions.read")).toBe("read-only");
    expect(policy.isStateful("sap.descriptions.read")).toBe(false);

    for (const method of ["sap.descriptions.prepare", "sap.descriptions.save"]) {
      expect(isSapAdeRpcMethod(method)).toBe(true);
      expect(classifySapAdeRpc(method)).toBe("operate");
      expect(policy.classify(method)).toBe("operate");
      expect(policy.isStateful(method)).toBe(false);
    }
  });

  it("classifies v1.2.1 settings/profiles sync RPCs (exportSnapshot read-only, importSnapshot operate)", () => {
    const policy = createStaticSapAdeRpcPolicy();
    expect(isSapAdeRpcMethod("sap.sync.exportSnapshot")).toBe(true);
    expect(classifySapAdeRpc("sap.sync.exportSnapshot")).toBe("read-only");
    expect(policy.classify("sap.sync.exportSnapshot")).toBe("read-only");
    expect(policy.isStateful("sap.sync.exportSnapshot")).toBe(false);

    expect(isSapAdeRpcMethod("sap.sync.importSnapshot")).toBe(true);
    expect(classifySapAdeRpc("sap.sync.importSnapshot")).toBe("operate");
    expect(policy.classify("sap.sync.importSnapshot")).toBe("operate");
    expect(policy.isStateful("sap.sync.importSnapshot")).toBe(false);
  });

  it("rejects methods outside the 141 including removed sap.taskClose.*", () => {
    expect(classifySapAdeRpc("sap.deleteEverything")).toBe("unknown");
    expect(classifySapAdeRpc("sap.taskClose.prepare")).toBe("unknown");
    expect(classifySapAdeRpc("sap.taskClose.confirm")).toBe("unknown");
    expect(classifySapAdeRpc("sap.taskClose.list")).toBe("unknown");
    expect(classifySapAdeRpc("sap.taskClose.get")).toBe("unknown");
    expect(classifySapAdeRpc("sap.taskClose.postToJira")).toBe("unknown");
    expect(classifySapAdeRpc("")).toBe("unknown");
    expect(isSapAdeRpcMethod("sap.context")).toBe(true);
    expect(isSapAdeRpcMethod("sap.publications.history")).toBe(true);
    expect(isSapAdeRpcMethod("sap.publications.objectDiff")).toBe(true);
    expect(isSapAdeRpcMethod("sap.taskClose.prepare")).toBe(false);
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

  it("marks only the 4 mutating review/publish RPCs as static stateful", () => {
    const policy = createStaticSapAdeRpcPolicy();
    const expectedStateful = new Set([
      "sap.agent.submitReview",
      "sap.publish.submit",
      "sap.source.submit",
      "sap.diff.approve",
    ]);

    const actualStateful = SAP_ADE_RPC_METHODS.filter((method) => policy.isStateful(method));
    expect(new Set(actualStateful)).toEqual(expectedStateful);

    for (const method of [
      "sap.agent.prepareReview",
      "sap.agent.reviewDiff",
      "sap.agent.reconcileReview",
      "sap.agent.dismiss",
      "sap.publish.prepare",
      "sap.publish.diff",
      "sap.publish.reconcile",
      "sap.source.prepare",
      "sap.source.diff",
      "sap.source.reconcile",
      "sap.diff.openSource",
      "sap.diff.refresh",
      "sap.diff.rendered",
      "sap.diff.reject",
      "sap.diff.readSnapshot",
    ]) {
      expect(isStaticStatefulReviewRpc(method)).toBe(false);
      expect(policy.isStateful(method)).toBe(false);
    }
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

    const legacyManifestPolicy = createDynamicSapAdeRpcPolicy([
      { method: "sap.agent.reconcileReview", access: "operate", stateful: true },
      { method: "sap.agent.prepareReview", access: "operate", stateful: true },
      { method: "sap.agent.submitReview", access: "operate", stateful: true },
    ]);
    expect(legacyManifestPolicy.isStateful("sap.agent.reconcileReview")).toBe(false);
    expect(legacyManifestPolicy.isStateful("sap.agent.prepareReview")).toBe(false);
    expect(legacyManifestPolicy.isStateful("sap.agent.submitReview")).toBe(true);

    expect(policy.methods).toEqual(
      new Set([
        "sap.context",
        "sap.diff.approve",
        "sap.custom.read",
        "sap.custom.mutate",
        "sap.projectSettings.get",
        "sap.projectSettings.set",
        "sap.sync.exportSnapshot",
        "sap.sync.importSnapshot",
        "sap.uiContext.get",
        "sap.uiContext.set",
        "sap.diagnostics.collect",
      ]),
    );
  });

  it("includes host-owned RPCs by default, allows overriding hostEntries, and blocks legacy sap.taskClose.* from old manifests", () => {
    expect(SAP_ADE_HOST_OWNED_RPC_MANIFEST).toEqual([
      { method: "sap.projectSettings.get", access: "read-only", stateful: false },
      { method: "sap.projectSettings.set", access: "operate", stateful: false },
      { method: "sap.sync.exportSnapshot", access: "read-only", stateful: false },
      { method: "sap.sync.importSnapshot", access: "operate", stateful: false },
      { method: "sap.uiContext.get", access: "read-only", stateful: false },
      { method: "sap.uiContext.set", access: "operate", stateful: false },
      { method: "sap.diagnostics.collect", access: "read-only", stateful: false },
    ]);

    const withDefaults = createDynamicSapAdeRpcPolicy([
      { method: "sap.context", access: "read-only" },
      { method: "sap.publications.history", access: "read-only", stateful: false },
      { method: "sap.projectSettings.set", access: "read-only", stateful: true },
      { method: "sap.taskClose.prepare", access: "operate", stateful: false },
      { method: "sap.taskClose.list", access: "read-only", stateful: false },
      { method: "sap.taskClose.get", access: "read-only", stateful: false },
      { method: "sap.taskClose.confirm", access: "operate", stateful: false },
      { method: "sap.taskClose.postToJira", access: "operate", stateful: false },
    ]);
    expect(withDefaults.classify("sap.publications.history")).toBe("read-only");
    expect(withDefaults.classify("sap.projectSettings.set")).toBe("operate");
    expect(withDefaults.isStateful("sap.projectSettings.set")).toBe(false);
    expect(withDefaults.classify("sap.taskClose.prepare")).toBe("unknown");
    expect(withDefaults.classify("sap.taskClose.list")).toBe("unknown");
    expect(withDefaults.classify("sap.taskClose.get")).toBe("unknown");
    expect(withDefaults.classify("sap.taskClose.confirm")).toBe("unknown");
    expect(withDefaults.classify("sap.taskClose.postToJira")).toBe("unknown");
    expect(withDefaults.methods.has("sap.taskClose.prepare")).toBe(false);

    const withoutHostEntries = createDynamicSapAdeRpcPolicy(
      [{ method: "sap.context", access: "read-only" }],
      [],
    );
    expect(withoutHostEntries.classify("sap.projectSettings.set")).toBe("unknown");
    expect(withoutHostEntries.isStateful("sap.projectSettings.set")).toBe(false);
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

  it("classifies all 18 v1.3.0 SAP PR, Jobs, and prWritingStyle RPCs and enforces ADR-0003 human-only classification", () => {
    const readOnlyV130 = [
      "sap.pr.list",
      "sap.pr.get",
      "sap.pr.activity",
      "sap.pr.diff",
      "sap.pr.diffFileContents",
      "sap.jobs.list",
    ];
    const operateV130 = [
      "sap.pr.recheck",
      "sap.pr.update",
      "sap.pr.comment",
      "sap.pr.submitReview",
      "sap.pr.replyThread",
      "sap.pr.resolveThread",
      "sap.pr.close",
      "sap.pr.merge",
      "sap.pr.reconcile",
      "sap.pr.resumeMerge",
      "sap.pr.acceptSapState",
      "sap.pr.syncBaseline",
      "sap.settingsSetPrWritingStyle",
    ];

    for (const method of readOnlyV130) {
      expect(classifySapAdeRpc(method)).toBe("read-only");
      expect(isSapAdeRpcMethod(method)).toBe(true);
      expect(isSapAdeHumanOnlyRpc(method)).toBe(false);
    }
    for (const method of operateV130) {
      expect(classifySapAdeRpc(method)).toBe("operate");
      expect(isSapAdeRpcMethod(method)).toBe(true);
    }

    expect(SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS).toEqual(
      new Set([
        "sap.pr.merge",
        "sap.pr.reconcile",
        "sap.pr.resumeMerge",
        "sap.pr.acceptSapState",
        "sap.pr.syncBaseline",
      ]),
    );
    for (const method of SAP_ADE_HUMAN_ONLY_PR_RPC_METHODS) {
      expect(isSapAdeHumanOnlyRpc(method)).toBe(true);
      expect(isStaticStatefulReviewRpc(method)).toBe(false);
    }
    expect(isSapAdeHumanOnlyRpc("sap.pr.comment")).toBe(false);
    expect(isSapAdeHumanOnlyRpc("sap.pr.update")).toBe(false);

    // Dynamic policy must never mark async sap.pr.merge as a legacy stateful diff review RPC.
    const dynamic = createDynamicSapAdeRpcPolicy([
      { method: "sap.pr.merge", access: "operate", stateful: true },
      { method: "sap.pr.reconcile", access: "operate", stateful: true },
    ]);
    expect(dynamic.isStateful("sap.pr.merge")).toBe(false);
    expect(dynamic.isStateful("sap.pr.reconcile")).toBe(false);

    expect(isAgentCallerSurface({ surface: "agent" })).toBe(true);
    expect(isAgentCallerSurface({ surface: "AGENT" })).toBe(true);
    expect(isAgentCallerSurface({ surface: "panel" })).toBe(false);
    expect(isAgentCallerSurface({ surface: "settings" })).toBe(false);
    expect(isAgentCallerSurface(null)).toBe(false);
  });
});
