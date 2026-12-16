// oxlint-disable effecttsgo/node-builtin-import -- Unit tests inspect persisted JSON files in temp directories.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { classifySapContextBinding, createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  MAX_SAP_PR_WRITING_STYLE_RUNES,
  normalizeSapPrWritingStyle,
  resolveEffectiveSapPrWritingStyle,
  sanitizeSapPrWritingStyle,
} from "./prWritingStyle.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];

const makeDir = (): string => {
  const dir = makeTestTempDir("sap-ade-project-settings-");
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("createSapAdeProjectSettingsStore", () => {
  it("returns defaults without creating the backing file on read", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.get({ projectId: "proj-1", workspaceRoot: root })).toEqual({
      projectId: "proj-1",
      workspaceRoot: canonicalWorkspacePath(root),
      isSapRepository: false,
      defaultProfileId: null,
      autoAttachWorktrees: false,
      updatedAt: null,
    });
    expect(NodeFS.existsSync(filePath)).toBe(false);
  });

  it("persists project settings atomically and resolves by either projectId or workspaceRoot", () => {
    const root = makeDir();
    const repoDir = NodePath.join(root, "repo-a");
    NodeFS.mkdirSync(repoDir, { recursive: true });
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    const saved = store.set({
      projectId: "proj-a",
      workspaceRoot: repoDir,
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
    expect(saved.isSapRepository).toBe(true);
    expect(saved.defaultProfileId).toBe("prof-dev-100");
    expect(saved.autoAttachWorktrees).toBe(true);
    expect(saved.updatedAt).not.toBeNull();
    expect(NodeFS.existsSync(filePath)).toBe(true);

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ projectId: "proj-a" })).toMatchObject({
      projectId: "proj-a",
      workspaceRoot: canonicalWorkspacePath(repoDir),
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
    expect(reloaded.get({ workspaceRoot: repoDir })).toMatchObject({
      projectId: "proj-a",
      workspaceRoot: canonicalWorkspacePath(repoDir),
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
  });

  it("persists and clears detached worktree markers by workspaceId and worktreePath", () => {
    const root = makeDir();
    const wtDir = NodePath.join(root, "wt-1");
    NodeFS.mkdirSync(wtDir, { recursive: true });
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.isWorktreeDetached("wt:1", wtDir)).toBe(false);
    store.markWorktreeDetached("wt:1", wtDir);
    expect(store.isWorktreeDetached("wt:1")).toBe(true);
    expect(store.isWorktreeDetached("wt:other", wtDir)).toBe(true);

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.isWorktreeDetached("wt:1", wtDir)).toBe(true);

    reloaded.clearWorktreeDetached("wt:1", wtDir);
    expect(reloaded.isWorktreeDetached("wt:1", wtDir)).toBe(false);

    const afterClear = createSapAdeProjectSettingsStore({ filePath });
    expect(afterClear.isWorktreeDetached("wt:1", wtDir)).toBe(false);
  });

  it("recovers cleanly from a corrupt JSON file", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "project-settings.json");
    NodeFS.writeFileSync(filePath, "{broken-json", "utf8");
    const store = createSapAdeProjectSettingsStore({ filePath });

    expect(store.get({ projectId: "proj-1" }).isSapRepository).toBe(false);
    const saved = store.set({
      projectId: "proj-1",
      isSapRepository: true,
      defaultProfileId: "p1",
      autoAttachWorktrees: false,
    });
    expect(saved.isSapRepository).toBe(true);
  });

  it("matches settings across symlinked and canonical workspaceRoot paths", () => {
    const root = makeDir();
    const realRepo = NodePath.join(root, "archive", "sap-mobile-picking");
    const linkParent = NodePath.join(root, "work");
    const symlinkRepo = NodePath.join(linkParent, "sap-mobile-picking");
    NodeFS.mkdirSync(realRepo, { recursive: true });
    NodeFS.mkdirSync(linkParent, { recursive: true });
    NodeFS.symlinkSync(realRepo, symlinkRepo, "dir");

    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });
    store.set({
      projectId: "proj-sym",
      workspaceRoot: symlinkRepo,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ workspaceRoot: realRepo })).toMatchObject({
      projectId: "proj-sym",
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });
    expect(reloaded.get({ workspaceRoot: symlinkRepo })).toMatchObject({
      projectId: "proj-sym",
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });
  });

  it("persists workflow and ui preferences backwards-compatibly with safe defaults and merges", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    const saved = store.set({
      projectId: "proj-workflow",
      workspaceRoot: root,
      isSapRepository: true,
      defaultProfileId: "prof-erp",
      autoAttachWorktrees: true,
      workflow: {
        atcGateMode: "block",
        atcCheckVariant: "Z_TAKT_STRICT",
        abapUnitGateMode: "warn",
        autoGroupEnabled: true,
        autoGroupMode: "jira_cts",
        autoSettleTrigger: "after_test",
        autoSettleAction: "settle_archive",
        agentSyncEnabled: true,
        concurrentEditMode: "pause_warn",
      },
      ui: {
        diffLayout: "split",
        se16RowLimit: 200,
        collapsePublicationSteps: false,
      },
    });

    expect(saved.workflow).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcCheckVariant: "Z_TAKT_STRICT",
      architectureRulesEnabled: true,
      architectureRulesPath: "sap-architecture.json",
      abapUnitGateMode: "warn",
      autoGroupEnabled: true,
      autoGroupMode: "jira_cts",
      autoSettleTrigger: "after_test",
      autoSettleAction: "settle_archive",
      agentSyncEnabled: true,
      concurrentEditMode: "pause_warn",
    });
    expect(saved.ui).toEqual({
      diffLayout: "split",
      se16RowLimit: 200,
      collapsePublicationSteps: false,
    });

    // Updating base settings without workflow/ui preserves previously saved workflow/ui.
    const updatedBase = store.set({
      projectId: "proj-workflow",
      workspaceRoot: root,
      isSapRepository: true,
      defaultProfileId: "prof-erp",
      autoAttachWorktrees: false,
    });
    expect(updatedBase.workflow?.atcCheckVariant).toBe("Z_TAKT_STRICT");
    expect(updatedBase.ui?.se16RowLimit).toBe(200);

    // Reloading from disk preserves workflow & ui and sanitizes invalid values on update.
    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ projectId: "proj-workflow" }).workflow?.autoSettleTrigger).toBe(
      "after_test",
    );
    expect(reloaded.get({ projectId: "proj-workflow" }).ui?.diffLayout).toBe("split");
  });

  it("migrates legacy project-settings.json with only atcGateMode and preserves action across partial patches", () => {
    const root = makeDir();
    const filePath = NodePath.join(root, "sap-ade", "project-settings.json");
    NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
    NodeFS.writeFileSync(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        projectsById: {
          "proj-legacy": {
            projectId: "proj-legacy",
            workspaceRoot: root,
            isSapRepository: true,
            defaultProfileId: "prof-dev",
            autoAttachWorktrees: true,
            workflow: {
              atcGateMode: "warn",
              atcCheckVariant: "Z_STD",
            },
            updatedAt: "2026-12-10T10:00:00.000Z",
          },
        },
        projectsByRoot: {},
        detachedWorkspaces: {},
      }),
      "utf8",
    );

    const store = createSapAdeProjectSettingsStore({ filePath });
    const loaded = store.get({ projectId: "proj-legacy" });
    expect(loaded.workflow?.atcGateThreshold).toBe("p3");
    expect(loaded.workflow?.atcGateAction).toBe("warn");
    expect(loaded.workflow?.atcGateMode).toBe("warn");

    // Partial patch changing action to block and threshold to p2
    const p2Block = store.set({
      projectId: "proj-legacy",
      workspaceRoot: root,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "p2", atcGateAction: "block" },
    });
    expect(p2Block.workflow?.atcGateThreshold).toBe("p2");
    expect(p2Block.workflow?.atcGateAction).toBe("block");
    expect(p2Block.workflow?.atcGateMode).toBe("block");

    // Turning off remembers block action while setting legacy mode to off
    const turnedOff = store.set({
      projectId: "proj-legacy",
      workspaceRoot: root,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "off" },
    });
    expect(turnedOff.workflow?.atcGateThreshold).toBe("off");
    expect(turnedOff.workflow?.atcGateAction).toBe("block");
    expect(turnedOff.workflow?.atcGateMode).toBe("off");

    // Re-enabling to p1 restores remembered block action
    const restored = store.set({
      projectId: "proj-legacy",
      workspaceRoot: root,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "p1" },
    });
    expect(restored.workflow?.atcGateThreshold).toBe("p1");
    expect(restored.workflow?.atcGateAction).toBe("block");
    expect(restored.workflow?.atcGateMode).toBe("block");
  });
});

describe("classifySapContextBinding", () => {
  it("distinguishes bound, detached, and unbound payloads across JS and Go shapes", () => {
    expect(classifySapContextBinding(null)).toBe("unbound");
    expect(classifySapContextBinding({ bound: false, workspaceId: "wt:1" })).toBe("unbound");
    expect(classifySapContextBinding({ workspace: { id: "wt:1", kind: "worktree" } })).toBe(
      "unbound",
    );
    expect(classifySapContextBinding({ bound: true, workspaceId: "wt:1" })).toBe("bound");
    expect(classifySapContextBinding({ profile: { id: "p1" } })).toBe("bound");
    expect(classifySapContextBinding({ workspace: { profile: { id: "p1" } } })).toBe("bound");
    expect(classifySapContextBinding({ detached: true })).toBe("detached");
    expect(classifySapContextBinding({ workspace: { detached: true } })).toBe("detached");
  });
});

describe("SapPrWritingStyle validation, persistence, and inherit resolution", () => {
  it("accepts 4000 Cyrillic code points, rejects 4001, rejects NUL/ESC and embedded secrets, and allows normal prose", () => {
    const cyrillic4000 = "Ж".repeat(MAX_SAP_PR_WRITING_STYLE_RUNES);
    expect(
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: `  ${cyrillic4000}\r\n` }),
    ).toEqual({
      mode: "custom",
      customInstructions: cyrillic4000,
    });

    const cyrillic4001 = "Ж".repeat(MAX_SAP_PR_WRITING_STYLE_RUNES + 1);
    expect(() =>
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: cyrillic4001 }),
    ).toThrow(/4000/);

    expect(() =>
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: "ok\u0000bad" }),
    ).toThrow(/NUL|ESC/i);
    expect(() =>
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: "ok\u001b[31m" }),
    ).toThrow(/NUL|ESC/i);

    const secretPayloads = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload",
      "Use glpat-abcdef1234567890 for calls",
      "Connect to https://admin:supersecret@sap.example.local/adt",
      "-----BEGIN RSA PRIVATE KEY-----\nabc",
      "sap-password=MySecretPassword123",
      "PRIVATE-TOKEN: tok_9876543210",
    ];
    for (const payload of secretPayloads) {
      expect(() =>
        normalizeSapPrWritingStyle({ mode: "custom", customInstructions: payload }),
      ).toThrow(/secret|token|credential/i);
    }

    // Normal technical prose must NOT trigger false positives.
    const safeProse = [
      "Authorization: verify AUTHORITY-CHECK for every RFC endpoint.",
      "password: never include raw values in PR descriptions or logs.",
      "Mention secret handling and token rotation rules without real values.",
    ].join("\n");
    expect(normalizeSapPrWritingStyle({ mode: "custom", customInstructions: safeProse })).toEqual({
      mode: "custom",
      customInstructions: safeProse,
    });
  });

  it("persists prWritingStyle per project and falls back safely for malformed legacy storage", () => {
    const dir = makeDir();
    const filePath = NodePath.join(dir, "project-settings.json");
    const store = createSapAdeProjectSettingsStore({ filePath });

    const saved = store.set({
      projectId: "proj-style",
      workspaceRoot: dir,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      prWritingStyle: {
        mode: "custom",
        customInstructions: "Write SAP PR titles in Russian with Jira key prefix.",
      },
    });
    expect(saved.prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Write SAP PR titles in Russian with Jira key prefix.",
    });

    const reloaded = createSapAdeProjectSettingsStore({ filePath });
    expect(reloaded.get({ projectId: "proj-style" }).prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Write SAP PR titles in Russian with Jira key prefix.",
    });

    // Corrupt on-disk prWritingStyle must fall back to DEFAULT_SAP_PR_WRITING_STYLE without crashing.
    const rawDoc = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const projectsById = rawDoc.projectsById as Record<string, Record<string, unknown>>;
    projectsById["proj-style"]!.prWritingStyle = { mode: "broken", customInstructions: 123 };
    NodeFS.writeFileSync(filePath, JSON.stringify(rawDoc), "utf8");

    reloaded.reload();
    expect(reloaded.get({ projectId: "proj-style" }).prWritingStyle).toEqual(
      DEFAULT_SAP_PR_WRITING_STYLE,
    );
    expect(sanitizeSapPrWritingStyle(null)).toEqual(DEFAULT_SAP_PR_WRITING_STYLE);
  });

  it("resolves effective writing style across custom, inherited, secret-redacted, and empty fallbacks", () => {
    expect(
      resolveEffectiveSapPrWritingStyle(
        { mode: "custom", customInstructions: "SAP-specific style" },
        { mode: "custom", customInstructions: "Global T3 style" },
      ),
    ).toEqual({
      mode: "custom",
      source: "custom",
      instructions: "SAP-specific style",
      customInstructions: "SAP-specific style",
    });

    expect(
      resolveEffectiveSapPrWritingStyle(
        { mode: "inherit", customInstructions: "" },
        { mode: "custom", customInstructions: "Use Russian bullet points." },
      ),
    ).toEqual({
      mode: "inherit",
      source: "inherited",
      instructions: "Use Russian bullet points.",
      customInstructions: "",
      inheritedMode: "custom",
    });

    expect(
      resolveEffectiveSapPrWritingStyle(
        { mode: "inherit", customInstructions: "" },
        { mode: "repo_conventions", customInstructions: "" },
      ),
    ).toEqual({
      mode: "inherit",
      source: "none",
      instructions: "",
      customInstructions: "",
      inheritedMode: "repo_conventions",
    });

    const redacted = resolveEffectiveSapPrWritingStyle(
      { mode: "inherit", customInstructions: "" },
      {
        mode: "custom",
        customInstructions: [
          "Authorization: Bearer supersecret123456",
          "glpat-abcdef1234567890",
          "sap_password=MySecretPassword123",
          "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
        ].join("\n"),
      },
    );
    expect(redacted.instructions).not.toContain("supersecret123456");
    expect(redacted.instructions).not.toContain("glpat-abcdef1234567890");
    expect(redacted.instructions).not.toContain("MySecretPassword123");
    expect(redacted.instructions).not.toContain("BEGIN RSA PRIVATE KEY");
    expect(redacted.instructions).toContain("[redacted]");
  });
});
