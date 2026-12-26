import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsSnapshot,
  SapSyncImportResult,
  SapSyncSnapshot,
} from "../core/sapRpcTypes";
import { DEFAULT_SAP_UI_PREFERENCES, DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapMixedValuesPopoverContent } from "./SapMixedIndicator";
import { SapSettingsPage } from "./SapSettingsPage";
import { SapSettingsScopeBar } from "./SapSettingsScopeBar";
import { SapSyncSection, prepareSyncImportSnapshot } from "./SapSyncSection";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  computeSapMixedFields,
  countMixedFields,
  formatSyncDigest,
  sanitizeSyncSnapshotForExport,
  type SapEnvironmentSettingsState,
} from "./sapSyncModel";

const render = (node: Parameters<typeof renderRaw>[0]) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};

const baseSnapshot = (overrides: Partial<SapSettingsSnapshot> = {}): SapSettingsSnapshot => ({
  revision: 4,
  timeoutSeconds: 45,
  agentMcp: true,
  keyringAvailable: true,
  defaultGit: null,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: [
    {
      id: "p1",
      label: "ERP",
      system: "S4D",
      client: "100",
      baseUrl: "https://sap.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "stored",
    },
  ],
  protection: { backend: "safeStorage", protected: true },
  ...overrides,
});

const makeEnv = (
  id: string,
  label: string,
  overrides: Partial<SapEnvironmentSettingsState> = {},
): SapEnvironmentSettingsState => ({
  environmentId: id,
  label,
  isLocal: id === "env-local",
  online: true,
  kind: id === "env-local" ? "local" : "remote",
  snapshot: baseSnapshot(),
  workflow: { ...DEFAULT_SAP_WORKFLOW_SETTINGS },
  ui: { ...DEFAULT_SAP_UI_PREFERENCES },
  selectedProfileId: "p1",
  ...overrides,
});

const makeSyncSnapshot = (overrides: Partial<SapSyncSnapshot> = {}): SapSyncSnapshot => ({
  schemaVersion: 1,
  revision: 4,
  updatedAt: "2026-12-26T00:00:00Z",
  digest: "sha256:sha256:abcdef1234567890",
  settings: { timeoutSeconds: 45, agentMcp: true, mcpRoleProfile: "full", defaultGit: null },
  profiles: [
    {
      id: "p1",
      label: "ERP",
      system: "S4D",
      client: "100",
      baseUrl: "https://sap.example.invalid",
      git: null,
      defaultEnv: "DEV",
      environments: {},
    },
  ],
  projectSettings: [{ projectId: "__global__" }, { projectId: "proj-1" }],
  ...overrides,
});

describe("SAP settings sync, scope bar, and mixed indicator", () => {
  it("renders scope bar in all-environments and single-environment modes", () => {
    const projects = [{ id: "proj-1", label: "ERP" }];
    const environments = [
      {
        environmentId: "env-local",
        label: "MacBook",
        isLocal: true,
        online: true,
        kind: "local" as const,
      },
      {
        environmentId: "env-vps",
        label: "VPS",
        isLocal: false,
        online: true,
        kind: "remote" as const,
      },
    ];
    const allHtml = render(
      <SapSettingsScopeBar
        environments={environments}
        onSelectEnvironment={noop}
        onSelectProject={noop}
        projects={projects}
        selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
        selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
      />,
    );
    expect(allHtml).toContain('data-sap-scope-mode="all-environments"');
    expect(allHtml).toContain("Все проекты");
    expect(allHtml).toContain("Все окружения");

    const singleHtml = render(
      <SapSettingsScopeBar
        environments={environments}
        onSelectEnvironment={noop}
        onSelectProject={noop}
        projects={projects}
        selectedEnvironmentId="env-vps"
        selectedProjectId="proj-1"
      />,
    );
    expect(singleHtml).toContain('data-sap-scope-mode="single-environment"');
    expect(singleHtml).toContain("VPS");
  });

  it("computes Mixed fields cleanly, distinguishes ATC thresholds, and renders popover", () => {
    const a = makeEnv("env-local", "MacBook");
    const b = makeEnv("env-vps", "VPS");
    expect(countMixedFields(computeSapMixedFields([a, b]))).toBe(0);

    const bDiff = makeEnv("env-vps", "VPS", {
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "p2",
        atcGateAction: "block",
      },
    });
    const mixed = computeSapMixedFields([a, bDiff]);
    expect(mixed.atcCheck?.isMixed).toBe(true);

    const offWarn = makeEnv("env-local", "MacBook", {
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "off",
        atcGateAction: "warn",
        atcGateMode: "off",
      },
    });
    const offBlock = makeEnv("env-vps", "VPS", {
      workflow: {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "off",
        atcGateAction: "block",
        atcGateMode: "off",
      },
    });
    expect(computeSapMixedFields([offWarn, offBlock]).atcCheck?.isMixed).toBe(false);

    const popHtml = render(
      <SapMixedValuesPopoverContent
        mixed={mixed.atcCheck!}
        onApplyToAll={noop}
        onResetDifferences={noop}
        onSelectEnvironment={noop}
      />,
    );
    expect(popHtml).toContain("Ко всем");
    expect(popHtml).toContain("Сбросить различия");
    expect(popHtml).toContain("MacBook");
    expect(popHtml).toContain("VPS");

    const pageHtml = render(
      <SapSettingsPage
        connection={{ environmentId: "env-local", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[a, bDiff]}
        scopeEnvironments={[
          { environmentId: "env-local", label: "MacBook", isLocal: true, online: true },
          { environmentId: "env-vps", label: "VPS", isLocal: false, online: true },
        ]}
        section="checks"
      />,
    );
    expect(pageHtml).toContain('data-sap-mixed-trigger="atcCheck"');
  });

  it("sanitizes exported sync snapshots, strips duplicate sha256 prefixes, and renders preview/conflicts/errors", () => {
    expect(formatSyncDigest("sha256:sha256:abcdef1234567890")).toBe("sha256:abcdef123456");
    expect(formatSyncDigest("abcdef1234567890")).toBe("sha256:abcdef123456");

    const clean = sanitizeSyncSnapshotForExport(makeSyncSnapshot());
    expect(clean.digest).toBe("sha256:abcdef1234567890");
    expect(clean.projectSettings?.map((p) => p.projectId)).toEqual(["proj-1"]);
    expect(prepareSyncImportSnapshot(clean, false).profiles).toEqual([]);

    const preview: SapSyncImportResult = {
      schemaVersion: 1,
      strategy: "merge",
      dryRun: true,
      changed: true,
      revisionBefore: 4,
      revisionAfter: 5,
      digestBefore: "sha256:000000000000",
      digestAfter: "sha256:abcdef123456",
      snapshot: clean,
      applied: [],
      skipped: [],
      summary: { appliedCount: 1, skippedCount: 0, conflictCount: 1 },
      conflicts: [
        {
          scope: "profile",
          id: "p1",
          field: "label",
          resolution: "applied_incoming",
          reason: "newer",
        },
      ],
    };
    const client = {
      environmentId: "env-1",
      getHealth: vi.fn(),
      subscribeEvents: () => noop,
      request: vi.fn(),
    } as unknown as SapApiClient;
    const html = render(
      <SapSyncSection
        client={client}
        defaultOpen
        initialPreview={preview}
        initialSyncSnapshot={makeSyncSnapshot()}
        profiles={baseSnapshot().profiles}
        revision={4}
      />,
    );
    expect(html).toContain("sha256:abcdef123456");
    expect(html).not.toContain("sha256:sha256:");
    expect(html).toContain("Предпросмотр (dry-run)");
    expect(html).toContain("применено входящее");

    const errHtml = render(
      <SapSyncSection client={client} initialError="Network error" profiles={[]} revision={1} />,
    );
    expect(errHtml).toContain("Network error");
  });
});
