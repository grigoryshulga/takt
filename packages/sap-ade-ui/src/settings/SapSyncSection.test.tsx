import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { defaultEnvCapabilities, type SettingsProfile } from "../core/models";
import { createSapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsSnapshot,
  SapSyncImportResult,
  SapSyncSnapshot,
} from "../core/sapRpcTypes";
import { DEFAULT_SAP_UI_PREFERENCES, DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import { SapMixedIndicator } from "./SapMixedIndicator";
import { SapSettingsPage } from "./SapSettingsPage";
import { SapSettingsScopeBar } from "./SapSettingsScopeBar";
import {
  SapSyncSection,
  formatSyncDigest,
  prepareSyncImportSnapshot,
  sanitizeSyncSnapshotForExport,
} from "./SapSyncSection";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  computeSapMixedFields,
  countMixedFields,
  type SapEnvironmentSettingsState,
  type SapScopeEnvironmentOption,
  type SapScopeProjectOption,
} from "./sapSyncModel";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const syntheticProfiles: readonly SettingsProfile[] = [
  {
    id: "prof-erp-01",
    label: "ERP Landscape",
    system: "DEV01",
    client: "110",
    baseUrl: "https://sap.example.invalid:8443",
    credentialMode: "stored",
    defaultEnv: "DEV",
    git: null,
    verification: "verified",
    environments: {
      DEV: {
        env: "DEV",
        system: "DEV01",
        client: "110",
        baseUrl: "https://sap.example.invalid:8443",
        enabled: true,
        credentialMode: "stored",
        accessMode: "read-write",
        writable: true,
        capabilities: defaultEnvCapabilities("DEV"),
      },
      TEST: {
        env: "TEST",
        system: "TST01",
        client: "220",
        baseUrl: "https://sap.example.invalid:8444",
        enabled: true,
        credentialMode: "stored",
        accessMode: "read-only",
        writable: false,
        capabilities: defaultEnvCapabilities("TEST"),
      },
      PRD: {
        env: "PRD",
        system: "PRD01",
        client: "330",
        baseUrl: "https://sap.example.invalid:8445",
        enabled: true,
        credentialMode: "stored",
        accessMode: "restricted",
        writable: false,
        capabilities: defaultEnvCapabilities("PRD"),
      },
    },
  },
];

const syntheticSettingsSnapshot = (
  overrides: Partial<SapSettingsSnapshot> = {},
): SapSettingsSnapshot => ({
  defaultGit: null,
  keyringAvailable: true,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: syntheticProfiles,
  revision: 4,
  timeoutSeconds: 45,
  agentMcp: true,
  protection: { backend: "safeStorage", protected: true },
  ...overrides,
});

const syntheticSyncSnapshot: SapSyncSnapshot = {
  schemaVersion: 1,
  revision: 4,
  updatedAt: "2026-12-14T10:00:00.000Z",
  digest: "sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90",
  settings: {
    agentMcp: true,
    timeoutSeconds: 45,
    mcpRoleProfile: "full",
    mcpSpillThresholdBytes: 8192,
    defaultGit: null,
  },
  profiles: [],
  projectSettings: [
    { projectId: "__global__", atcGateMode: "block" },
    { projectId: "proj-erp", profileId: "prof-erp-01", atcGateMode: "warn" },
  ],
};

const scopeProjects: readonly SapScopeProjectOption[] = [
  { id: "proj-erp", label: "sap-erp", secondary: "/repos/sap-erp" },
  { id: "proj-ewm", label: "sap-ewm", secondary: "/repos/sap-ewm" },
];

const scopeEnvironments: readonly SapScopeEnvironmentOption[] = [
  {
    environmentId: "dev-host",
    label: "dev-host",
    isLocal: true,
    online: true,
    kind: "local",
  },
  {
    environmentId: "build-node",
    label: "build-node",
    isLocal: false,
    online: true,
    kind: "remote",
  },
];

const noop = () => {};

function assertDesignInvariants(html: string): void {
  const visibleText = html.replace(/<[^>]+>/gu, " ");
  expect(visibleText).not.toMatch(/\b(110|220|330)\b/u);
  expect(html).not.toContain("QAS");
  expect(html).not.toMatch(/border-l-[234]/u);
  expect(html).not.toContain("border-left-width");
  expect(html).not.toMatch(/\b(emerald|amber|rose)-/u);
  expect(html).not.toContain("sha256:sha256:");
}

describe("takt #62 native SAP settings sync UX (Figma 7.1 & 7.2)", () => {
  it("renders scope bar 7.1 with All projects / All environments and switches to single-environment scope 7.2", () => {
    const allHtml = renderToStaticMarkup(
      <SapSettingsScopeBar
        environments={scopeEnvironments}
        onSelectEnvironment={noop}
        onSelectProject={noop}
        projects={scopeProjects}
        selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
        selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
      />,
    );

    expect(allHtml).toContain("Применять настройки для");
    expect(allHtml).toContain("Все проекты");
    expect(allHtml).toContain("Все окружения");
    expect(allHtml).toContain('data-sap-scope-mode="all-environments"');
    assertDesignInvariants(allHtml);

    const singleHtml = renderToStaticMarkup(
      <SapSettingsScopeBar
        environments={scopeEnvironments}
        onSelectEnvironment={noop}
        onSelectProject={noop}
        projects={scopeProjects}
        selectedEnvironmentId="build-node"
        selectedProjectId="proj-erp"
      />,
    );

    expect(singleHtml).toContain("Применять настройки для");
    expect(singleHtml).toContain("sap-erp");
    expect(singleHtml).toContain("build-node");
    expect(singleHtml).toContain('data-sap-scope-mode="single-environment"');
    assertDesignInvariants(singleHtml);
  });

  it("renders zero noise when environments match and shows amber Layers + Mixed only on diverging rows", () => {
    const devHostState: SapEnvironmentSettingsState = {
      environmentId: "dev-host",
      label: "dev-host",
      isLocal: true,
      online: true,
      kind: "local",
      snapshot: syntheticSettingsSnapshot({ timeoutSeconds: 45 }),
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateMode: "block",
        abapUnitGateMode: "warn",
      },
      ui: { ...DEFAULT_SAP_UI_PREFERENCES },
    };
    const matchingBuildNode: SapEnvironmentSettingsState = {
      ...devHostState,
      environmentId: "build-node",
      label: "build-node",
      isLocal: false,
      kind: "remote",
    };

    const matchedFields = computeSapMixedFields([devHostState, matchingBuildNode]);
    expect(countMixedFields(matchedFields)).toBe(0);

    const cleanPageHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[devHostState, matchingBuildNode]}
        scopeEnvironments={scopeEnvironments}
        scopeProjects={scopeProjects}
        selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
        selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
      />,
    );

    expect(cleanPageHtml).toContain("Применять настройки для");
    expect(cleanPageHtml).toContain("Все проекты");
    expect(cleanPageHtml).toContain("Все окружения");
    expect(cleanPageHtml).not.toContain('data-slot="sap-mixed-indicator"');
    // Old bulky sync card is completely removed from the main page.
    expect(cleanPageHtml).not.toContain("Синхронизация настроек и профилей SAP");
    expect(cleanPageHtml).not.toContain("Канал синхронизации активен");
    expect(cleanPageHtml).toContain("Дополнительно");
    assertDesignInvariants(cleanPageHtml);

    const divergingBuildNode: SapEnvironmentSettingsState = {
      ...matchingBuildNode,
      snapshot: syntheticSettingsSnapshot({ timeoutSeconds: 90 }),
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateMode: "warn",
        atcGateThreshold: "p3",
        atcGateAction: "warn",
        abapUnitGateMode: "off",
      },
    };

    const mixedFields = computeSapMixedFields([devHostState, divergingBuildNode]);
    expect(mixedFields.atcCheck?.isMixed).toBe(true);
    expect(mixedFields.abapUnitGateMode?.isMixed).toBe(true);
    expect(mixedFields.timeoutSeconds?.isMixed).toBe(true);
    expect(mixedFields.agentSyncEnabled?.isMixed).toBe(false);
    expect(countMixedFields(mixedFields)).toBe(3);

    const mixedPageHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[devHostState, divergingBuildNode]}
        scopeEnvironments={scopeEnvironments}
        scopeProjects={scopeProjects}
        selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
        selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
      />,
    );

    expect(mixedPageHtml).toContain('data-sap-mixed-trigger="atcCheck"');
    expect(mixedPageHtml).toContain('data-sap-mixed-trigger="abapUnitGateMode"');
    expect(mixedPageHtml).not.toContain('data-sap-mixed-trigger="agentSyncEnabled"');
    expect(mixedPageHtml).toContain("Mixed");
    assertDesignInvariants(mixedPageHtml);

    // Switching scope to a single machine hides cross-env Mixed indicators.
    const singleEnvPageHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "build-node", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[devHostState, divergingBuildNode]}
        scopeEnvironments={scopeEnvironments}
        scopeProjects={scopeProjects}
        selectedEnvironmentId="build-node"
        selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
      />,
    );

    expect(singleEnvPageHtml).toContain("build-node");
    expect(singleEnvPageHtml).not.toContain('data-slot="sap-mixed-indicator"');
    assertDesignInvariants(singleEnvPageHtml);
  });

  it("renders Mixed Values Popover (7.2) with dialog-glass, per-machine values, 'Ко всем', and 'Сбросить различия'", () => {
    const devHostState: SapEnvironmentSettingsState = {
      environmentId: "dev-host",
      label: "dev-host",
      isLocal: true,
      online: true,
      kind: "local",
      snapshot: syntheticSettingsSnapshot(),
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateMode: "block",
        atcCheckVariant: "Z_CORE",
      },
      ui: { ...DEFAULT_SAP_UI_PREFERENCES },
    };
    const buildNodeState: SapEnvironmentSettingsState = {
      environmentId: "build-node",
      label: "build-node",
      isLocal: false,
      online: true,
      kind: "remote",
      snapshot: syntheticSettingsSnapshot(),
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateMode: "warn",
        atcGateThreshold: "p3",
        atcGateAction: "warn",
        atcCheckVariant: "DEFAULT",
      },
      ui: { ...DEFAULT_SAP_UI_PREFERENCES },
    };

    const mixedFields = computeSapMixedFields([devHostState, buildNodeState]);
    const popoverHtml = renderToStaticMarkup(
      <SapMixedIndicator
        defaultOpen
        mixed={mixedFields.atcCheck}
        onApplyToAll={noop}
        onResetDifferences={noop}
        onSelectEnvironment={noop}
      />,
    );

    expect(popoverHtml).toContain("Mixed");
    expect(popoverHtml).toContain("dropdown-glass");
    expect(popoverHtml).toContain("ATC после публикации");
    expect(popoverHtml).toContain("dev-host");
    expect(popoverHtml).toContain("(текущее)");
    expect(popoverHtml).toContain("Z_CORE · P1 · Блок");
    expect(popoverHtml).toContain("build-node");
    expect(popoverHtml).toContain("DEFAULT · P3 · Предупреждение");
    expect(popoverHtml).toContain("Ко всем");
    expect(popoverHtml).toContain("Сбросить различия");
    assertDesignInvariants(popoverHtml);
  });

  it("treats P1+Блок vs P2+Блок as Mixed and treats Off(warn) vs Off(block) as non-Mixed", () => {
    const p1BlockEnv: SapEnvironmentSettingsState = {
      environmentId: "dev-host",
      label: "dev-host",
      isLocal: true,
      online: true,
      kind: "local",
      snapshot: syntheticSettingsSnapshot(),
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "p1",
        atcGateAction: "block",
        atcGateMode: "block",
        atcCheckVariant: "DEFAULT",
      },
      ui: { ...DEFAULT_SAP_UI_PREFERENCES },
    };
    const p2BlockEnv: SapEnvironmentSettingsState = {
      ...p1BlockEnv,
      environmentId: "build-node",
      label: "build-node",
      isLocal: false,
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "p2",
        atcGateAction: "block",
        atcGateMode: "block",
        atcCheckVariant: "DEFAULT",
      },
    };

    const p1VsP2 = computeSapMixedFields([p1BlockEnv, p2BlockEnv]);
    expect(p1VsP2.atcCheck?.isMixed).toBe(true);
    expect(p1VsP2.atcCheck?.entries.map((entry) => entry.displayValue)).toEqual([
      "DEFAULT · P1 · Блок",
      "DEFAULT · P2 · Блок",
    ]);

    const offWarnEnv: SapEnvironmentSettingsState = {
      ...p1BlockEnv,
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "off",
        atcGateAction: "warn",
        atcGateMode: "off",
        atcCheckVariant: "DEFAULT",
      },
    };
    const offBlockEnv: SapEnvironmentSettingsState = {
      ...p2BlockEnv,
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "off",
        atcGateAction: "block",
        atcGateMode: "off",
        atcCheckVariant: "DEFAULT",
      },
    };

    const offVsOff = computeSapMixedFields([offWarnEnv, offBlockEnv]);
    expect(offVsOff.atcCheck?.isMixed).toBe(false);
    expect(offVsOff.atcCheck?.entries.map((entry) => entry.displayValue)).toEqual([
      "DEFAULT · Выкл",
      "DEFAULT · Выкл",
    ]);
  });
});

describe("takt #64 Settings Sync export cleanup & folded SapSyncSection", () => {
  const client = createSapApiClient({
    environmentId: "dev-host",
    httpBaseUrl: "https://t3.example.invalid",
  });

  it("strips duplicate sha256: prefixes and service keys from exported sync snapshots", () => {
    expect(formatSyncDigest("a1b2c3d4e5f60718293a")).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest("sha256:a1b2c3d4e5f60718293a")).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest("sha256:sha256:a1b2c3d4e5f60718293a")).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest("")).toBe("");

    const cleaned = sanitizeSyncSnapshotForExport(syntheticSyncSnapshot);
    expect(cleaned.digest).toBe("sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90");
    expect(cleaned.digest).not.toContain("sha256:sha256:");
    expect(cleaned.projectSettings.map((entry) => entry.projectId)).toEqual(["proj-erp"]);
  });

  it("renders folded snapshot transfer utility cleanly without double sha256: prefix or service keys", () => {
    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        defaultOpen
        initialSyncSnapshot={syntheticSyncSnapshot}
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Перенос снимка настроек");
    expect(html).toContain("sha256:a1b2c3d4e5f6");
    expect(html).not.toContain("sha256:sha256:");
    expect(html).not.toContain("__global__");
    expect(html).toContain("Профили DEV / TEST / PRD (1)");
    expect(html).toContain("Секреты изолированы в хранилище T3Code");
    assertDesignInvariants(html);
  });

  it("renders dry-run preview, strategy selector, conflict list, and strips profiles when disabled", () => {
    const previewWithConflicts: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: true,
      strategy: "merge",
      changed: true,
      revisionBefore: 4,
      revisionAfter: 5,
      digestBefore: "111111111111",
      digestAfter: "222222222222",
      applied: [{ scope: "profile", id: "prof-erp-01", action: "updated" }],
      skipped: [],
      conflicts: [
        {
          scope: "profile",
          id: "prof-erp-01",
          field: "label",
          resolution: "kept_local",
          reason: "local_newer",
        },
      ],
      summary: {
        appliedCount: 1,
        skippedCount: 0,
        conflictCount: 1,
      },
      snapshot: syntheticSyncSnapshot,
    };

    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialPreview={previewWithConflicts}
        initialSyncSnapshot={syntheticSyncSnapshot}
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Предпросмотр (dry-run)");
    expect(html).toContain("Объединить");
    expect(html).toContain("Входящие");
    expect(html).toContain("Локальные");
    expect(html).toContain("prof-erp-01");
    expect(html).toContain("оставлено локальное");
    assertDesignInvariants(html);

    const snapshotWithProfiles: SapSyncSnapshot = {
      ...syntheticSyncSnapshot,
      profiles: [
        {
          id: "prof-erp-01",
          label: "ERP Landscape",
          system: "DEV01",
          client: "100",
          baseUrl: "https://sap.example.invalid:8443",
          defaultEnv: "DEV",
          git: null,
          environments: {},
        },
      ],
    };

    const stripped = prepareSyncImportSnapshot(snapshotWithProfiles, false);
    expect(stripped.profiles).toEqual([]);
    expect(stripped.digest).not.toContain("sha256:sha256:");
    expect(stripped.projectSettings.map((entry) => entry.projectId)).toEqual(["proj-erp"]);

    const kept = prepareSyncImportSnapshot(snapshotWithProfiles, true);
    expect(kept.profiles).toHaveLength(1);
  });

  it("invokes sap.sync.exportSnapshot and sap.sync.importSnapshot RPC contracts cleanly", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const mockClient = createSapApiClient(
      { environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = url.split("/").at(-1) ?? "";
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          calls.push({ method, params: body.params });
          const data =
            method === "sap.sync.exportSnapshot"
              ? { snapshot: syntheticSyncSnapshot }
              : {
                  schemaVersion: 1,
                  dryRun: true,
                  strategy: "prefer-incoming",
                  changed: false,
                  revisionBefore: 4,
                  revisionAfter: 4,
                  digestBefore: syntheticSyncSnapshot.digest,
                  digestAfter: syntheticSyncSnapshot.digest,
                  applied: [],
                  skipped: [{ scope: "settings", id: "global", reason: "unchanged" }],
                  conflicts: [],
                  summary: { appliedCount: 0, skippedCount: 1, conflictCount: 0 },
                  snapshot: syntheticSyncSnapshot,
                };
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const exported = await mockClient.request("sap.sync.exportSnapshot", {
      includeProjectSettings: true,
      includePolicies: true,
    });
    expect(exported.snapshot.revision).toBe(4);

    const dryRun = await mockClient.request("sap.sync.importSnapshot", {
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.changed).toBe(false);
    expect(calls.map((c) => c.method)).toEqual([
      "sap.sync.exportSnapshot",
      "sap.sync.importSnapshot",
    ]);
  });
  it("shows sync error alert when initialError is set", () => {
    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialError="Канал синхронизации временно недоступен"
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );

    expect(html).toContain("Ошибка синхронизации");
    expect(html).toContain("Канал синхронизации временно недоступен");
    assertDesignInvariants(html);
  });

  it("formats digest without duplicating sha256: prefix for raw, single-prefixed, and double-prefixed values", () => {
    const rawHex = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    expect(formatSyncDigest(rawHex)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`sha256:sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest(`SHA256:sha256:${rawHex}`)).toBe("sha256:a1b2c3d4e5f6");
    expect(formatSyncDigest("")).toBe("");

    for (const digest of [rawHex, `sha256:${rawHex}`, `sha256:sha256:${rawHex}`]) {
      const html = renderToStaticMarkup(
        <SapSyncSection
          client={client}
          initialSyncSnapshot={{ ...syntheticSyncSnapshot, digest }}
          keyringAvailable
          profiles={syntheticProfiles}
          protection={{ backend: "safeStorage", protected: true }}
          revision={4}
        />,
      );
      expect(html).toContain("sha256:a1b2c3d4e5f6");
      expect(html).not.toContain("sha256:sha256:");
    }
  });

  it("strips internal projectSettings keys and underscore metadata from exported snapshot and textarea while preserving valid projects", () => {
    const dirtySnapshot = {
      ...syntheticSyncSnapshot,
      digest: "sha256:sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90",
      _internalMeta: "should-be-stripped",
      $schema: "internal",
      projectSettings: [
        { projectId: "projectsById" },
        { projectId: "projectsByRoot" },
        { projectId: "detachedWorkspaces" },
        { projectId: "schemaVersion" },
        { projectId: "_hiddenProject" },
        { projectId: "proj-demo", profileId: "prof-erp-01", _localOnly: true },
      ],
    } as unknown as SapSyncSnapshot;

    const sanitized = sanitizeSyncSnapshotForExport(dirtySnapshot);
    expect(sanitized.digest).toBe("sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90");
    expect(sanitized.projectSettings).toEqual([
      { projectId: "proj-demo", profileId: "prof-erp-01" },
    ]);
    expect("_internalMeta" in sanitized).toBe(false);
    expect("$schema" in sanitized).toBe(false);

    const roundTrip = prepareSyncImportSnapshot(sanitized, true);
    expect(roundTrip.schemaVersion).toBe(1);
    expect(roundTrip.projectSettings).toEqual([
      { projectId: "proj-demo", profileId: "prof-erp-01" },
    ]);
    expect(JSON.stringify(roundTrip)).not.toMatch(/password|token|secret/i);

    const preview: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: true,
      strategy: "merge",
      changed: false,
      revisionBefore: 4,
      revisionAfter: 4,
      digestBefore: sanitized.digest,
      digestAfter: sanitized.digest,
      applied: [],
      skipped: [],
      conflicts: [],
      summary: { appliedCount: 0, skippedCount: 0, conflictCount: 0 },
      snapshot: sanitized,
    };

    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        initialPreview={preview}
        initialSyncSnapshot={dirtySnapshot}
        keyringAvailable
        profiles={syntheticProfiles}
        protection={{ backend: "safeStorage", protected: true }}
        revision={4}
      />,
    );
    expect(html).toContain("proj-demo");
    expect(html).toContain("prof-erp-01");
    expect(html).not.toContain("projectsById");
    expect(html).not.toContain("projectsByRoot");
    expect(html).not.toContain("detachedWorkspaces");
    expect(html).not.toContain("_internalMeta");
    expect(html).not.toContain("sha256:sha256:");
  });
});
