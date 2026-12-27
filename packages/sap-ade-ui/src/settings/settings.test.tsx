import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  buildProfileInput,
  type BugReportCheckGlabStatus,
  type SapAtcGateAction,
  type SapAtcGateThreshold,
  type SapBugReportCheckGlabResult,
  type SettingsProfile,
} from "../core/models";
import { createSapApiClient, type SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsSnapshot,
  SapSyncImportResult,
  SapSyncSnapshot,
} from "../core/sapRpcTypes";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  useSapStore,
} from "../core/sapStore";
import { TestSapHostProvider } from "../host/testHost.test-util";
import * as ag from "./atcGatePolicy";
import * as as from "./autoSettlePolicy";
import { BugReportingSettingsSection } from "./BugReportingSettingsSection";
import * as br from "./bugReportingSettingsModel";
import * as dg from "./DiagnosticsSettingsRow";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { ProfileListCard } from "./ProfileListCard";
import * as ps from "./projectSettingsState";
import {
  ProfileCreateScreen,
  SapProfileDetailScreen,
  buildContourTestRequest,
  createContourDraft,
  runContourSettingsTest,
} from "./SapLandscapeScreens";
import { SapMixedIndicator, SapMixedValuesPopoverContent } from "./SapMixedIndicator";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import {
  SapSettingsPage,
  buildAtcProfileSyncPayload,
  formatForceDeleteDescription,
  requestDeleteProfile,
} from "./SapSettingsPage";
import { SapSettingsScopeBar } from "./SapSettingsScopeBar";
import { SapSyncSection, prepareSyncImportSnapshot } from "./SapSyncSection";
import * as sm from "./sapSyncModel";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};
const mkEnv = (
  env: "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD",
  system: string,
  client: string,
  accessMode: "read-write" | "read-only" | "restricted",
) => ({
  env,
  system,
  client,
  baseUrl: `https://sap-${env.toLowerCase()}.example.invalid`,
  user: `ABAP_${env}`,
  enabled: true,
  accessMode,
  writable: accessMode === "read-write",
  credentialMode: "stored" as const,
  capabilities: {
    st22Dumps: true,
    stmsStatus: env !== "PRD" && env !== "DEV_DATA",
    se16Read: true,
    readSource: true,
  },
});
const makeProfile = (o: Partial<SettingsProfile> = {}): SettingsProfile => ({
  id: "prof-erp",
  label: "SAP ERP",
  system: "S4D",
  client: "100",
  baseUrl: "https://sap-dev.example.invalid",
  git: { projectId: "proj-1", baseBranch: "main" },
  verification: "verified",
  credentialMode: "stored",
  environments: {
    DEV: mkEnv("DEV", "S4D", "100", "read-write"),
    TEST: mkEnv("TEST", "S4T", "200", "read-only"),
    PRD: mkEnv("PRD", "S4P", "300", "restricted"),
  },
  ...o,
});
const makeSnapshot = (
  profiles: readonly SettingsProfile[] = [makeProfile()],
): SapSettingsSnapshot => ({
  revision: 3,
  timeoutSeconds: 45,
  agentMcp: true,
  keyringAvailable: true,
  defaultGit: { projectId: "proj-1", baseBranch: "main" },
  legacyCount: 0,
  legacyError: null,
  projects: [{ id: "proj-1", name: "ERP", path: "/repo/erp" }],
  projectsTruncated: false,
  profiles,
  protection: { backend: "safeStorage", protected: true },
});
const makeClient = (fn?: (m: string, p?: unknown) => unknown): SapApiClient => ({
  environmentId: "env-1",
  getHealth: vi.fn() as never,
  subscribeEvents: () => noop,
  request: ((m: string, p?: unknown) =>
    Promise.resolve(fn?.(m, p) ?? {})) as SapApiClient["request"],
});
const makeEnvState = (
  id: string,
  label = id,
  o: Partial<sm.SapEnvironmentSettingsState> = {},
): sm.SapEnvironmentSettingsState => ({
  environmentId: id,
  label,
  isLocal: id === "env-local",
  online: true,
  kind: id === "env-local" ? "local" : "remote",
  snapshot: makeSnapshot(),
  workflow: { ...DEFAULT_SAP_WORKFLOW_SETTINGS },
  ui: { ...DEFAULT_SAP_UI_PREFERENCES },
  selectedProfileId: "prof-erp",
  ...o,
});

describe("SAP settings: protection, project state, landscape, sections & RPC", () => {
  it("evaluates secret protection policies, renders banners, and manages project settings state", () => {
    expect([
      credentialStoragePolicy({ backend: "keychain", protected: true }, false),
      credentialStoragePolicy({ backend: "1password", protected: true }, false),
      credentialStoragePolicy({ backend: "file-0600", protected: false }, false),
      credentialStoragePolicy({ backend: "none", protected: false }, true),
      credentialStoragePolicy(undefined, false),
    ]).toEqual(["allowed", "allowed", "file-fallback", "blocked", "blocked"]);
    expect([
      storedCredentialsAllowed("file-fallback", true, false),
      storedCredentialsAllowed("file-fallback", true, true),
      storedCredentialsAllowed("blocked", true, false),
    ]).toEqual([true, false, false]);

    for (const [prot, kr, txt] of [
      [{ backend: "safeStorage" as const, protected: true }, true, "Реквизиты защищены"],
      [
        { backend: "file-0600" as const, protected: false },
        false,
        "Разрешить хранение реквизитов в файле",
      ],
      [{ backend: "none" as const, protected: false }, false, "Защита реквизитов недоступна"],
    ] as const)
      expect(
        render(
          <SecretProtectionBanner
            fileFallbackAccepted={false}
            keyringAvailable={kr}
            onFileFallbackChange={noop}
            protection={prot}
          />,
        ),
      ).toContain(txt);

    const chosen = ps.nextSettingsForProfileChange(
      ps.sapProjectSettingsDraftFrom(null),
      "prof-erp",
    );
    expect(chosen.autoAttachWorktrees).toBe(true);
    expect(ps.nextSettingsForAutoAttachToggle(chosen, false).autoAttachWorktrees).toBe(false);
    expect(ps.nextSettingsForProfileChange(chosen, ps.SAP_PROJECT_PROFILE_NONE)).toEqual({
      isSapRepository: false,
      defaultProfileId: null,
      autoAttachWorktrees: false,
    });
    expect(
      ps.buildSapProjectSettingsPayload({ projectId: "p1", workspaceRoot: "/w" }, chosen)
        .defaultProfileId,
    ).toBe("prof-erp");
    expect(ps.isMissingDefaultSapProfile([makeProfile()], "deleted")).toBe(true);
    expect(ps.formatSapProfileOptionLabel(makeProfile({ verification: "unverified" }))).toContain(
      "не проверен",
    );
  });

  it("renders LandscapeProfileCard, ProfileCreateScreen, ProfileListCard, SapProfileDetailScreen, and S1-S5 sections", async () => {
    const profile = makeProfile(),
      snap = makeSnapshot([profile]);
    const lc = render(
      <LandscapeProfileCard
        disabled={false}
        onConfigureEnv={noop}
        onToggleProdCapability={noop}
        profile={profile}
      />,
    );
    for (const s of [
      "DEV → TEST → PRD",
      'data-sap-landscape-env="SAND"',
      "ST22 дампы",
      "STMS статусы",
      "SE16 таблицы",
      "Исходный код",
    ])
      expect(lc).toContain(s);
    expect(lc).not.toMatch(/border-l-[234]/);

    const createHtml = render(
      <ProfileCreateScreen
        client={makeClient()}
        credentialPolicy="allowed"
        disabled={false}
        onBack={noop}
        onError={noop}
        onFeedback={noop}
        onSnapshot={noop}
        snapshot={snap}
        storedAllowed
      />,
    );
    expect(
      createHtml.includes("Новый профиль SAP") &&
        createHtml.includes("Выбрать из каталога") &&
        !createHtml.includes("Файлы реквизитов"),
    ).toBe(true);

    const listProps = {
      defaultGit: null,
      disabled: false,
      legacyCount: 0,
      legacyError: null,
      onCreate: noop,
      onDelete: noop,
      onDuplicate: noop,
      onEdit: noop,
      onImport: noop,
      onSetDefault: noop,
    };
    const dupHtml = render(
      <ProfileListCard
        {...listProps}
        profiles={[
          makeProfile({ id: "erp-1", label: "SAP ERP", system: "S4D" }),
          makeProfile({ id: "erp-2", label: " sap erp ", system: "S4D" }),
          makeProfile({ id: "blank-id", label: "  ", system: "EWM" }),
        ]}
      />,
    );
    for (const s of [
      'data-slot="sap-profile-duplicate-warning"',
      "S4D (erp-1)",
      "S4D (erp-2)",
      "blank-id",
    ])
      expect(dupHtml).toContain(s);
    expect(dupHtml).not.toMatch(/border-l-|·|Файлы реквизитов/);

    const errList = render(
      <ProfileListCard
        {...listProps}
        profiles={[
          makeProfile({ id: "erp-1" }),
          makeProfile({ id: "ewm-1", label: "SAP EWM", system: "EWM", verification: "unverified" }),
        ]}
      />,
    );
    expect(
      !errList.includes('data-slot="sap-profile-duplicate-warning"') &&
        errList.includes("Ошибка подключения"),
    ).toBe(true);

    const devDList = render(
      <ProfileListCard
        {...listProps}
        profiles={[
          makeProfile({
            id: "erp-d",
            system: "ERP-DEV",
            client: "110",
            environments: {
              DEV: mkEnv("DEV", "ERP-DEV", "110", "read-write"),
              DEV_DATA: mkEnv("DEV_DATA", "ERP-DEV", "210", "read-only"),
              SAND: mkEnv("SAND", "ERP-SAND", "120", "read-write"),
              TEST: mkEnv("TEST", "ERP-TEST", "220", "read-only"),
            },
          }),
          makeProfile({ id: "sbx", label: "SBX", environments: {} }),
        ]}
      />,
    );
    for (const s of [
      'data-sap-env="dev_data"',
      'data-sap-env="sand"',
      'data-readonly="true"',
      "DEV-D",
      "SAND",
      "lucide-database",
    ])
      expect(devDList).toContain(s);
    expect(devDList.replace(/<[^>]+>/g, " ")).not.toMatch(/110|120|210|220/);

    const envStates = [makeEnvState("env-1", "Local")];
    const conn = { environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" };
    for (const [sec, extra, txt] of [
      ["landscape", { profileId: "unknown" }, "Профиль не найден"],
      ["checks", {}, "Проверки SAP PR"],
      ["automation", {}, "Автоматизация и агент"],
      ["reporting", {}, "Делиться ошибками"],
      ["advanced", {}, "Перенос снимка настроек"],
    ] as const)
      expect(
        render(
          <SapSettingsPage
            connection={conn}
            initialEnvironmentStates={envStates}
            section={sec}
            {...extra}
          />,
        ),
      ).toContain(txt);
    expect(render(<SapSettingsPage connection={conn} initialEnvironmentStates={[]} />)).toContain(
      "Диагностика",
    );

    const detailHtml = render(
      <SapProfileDetailScreen
        client={makeClient()}
        credentialPolicy="allowed"
        defaultGit={snap.defaultGit}
        disabled={false}
        onBack={noop}
        onDeleteContour={noop}
        onDeleteProfile={noop}
        onDuplicate={noop}
        onError={noop}
        onFeedback={noop}
        onSetDefault={noop}
        onSnapshot={noop}
        profile={profile}
        savingEnv={null}
        snapshot={snap}
        storedAllowed
      />,
    );
    expect(
      detailHtml.includes("Добавить DEV Данные") &&
        !detailHtml.includes('data-sap-landscape-env="DEV_DATA"') &&
        detailHtml.includes('data-sap-landscape-env="SAND"'),
    ).toBe(true);
    expect(createContourDraft(profile, "DEV_DATA", null, true)).toMatchObject({
      baseUrl: "https://sap-dev.example.invalid",
      system: "S4D",
      client: "",
    });

    const initDev = createContourDraft(profile, "DEV", profile.environments!.DEV!, true);
    const reqStored = buildContourTestRequest({
      profile,
      env: "DEV",
      draft: initDev,
      initial: initDev,
      hasStoredSecret: true,
    });
    expect(reqStored.environment?.credentials).toBeUndefined();
    expect(
      buildContourTestRequest({
        profile,
        env: "DEV",
        draft: { ...initDev, replaceSecret: true, user: "U", password: "P" },
        initial: initDev,
        hasStoredSecret: true,
      }).environment?.credentials,
    ).toEqual({ user: "U", password: "P" });
    expect(
      await runContourSettingsTest(
        makeClient(() => ({ connected: true })),
        reqStored,
        initDev.baseUrl,
      ),
    ).toEqual({ busy: false, ok: true, error: null });
    expect(
      (
        await runContourSettingsTest(
          makeClient(() => ({ connected: false })),
          reqStored,
          initDev.baseUrl,
        )
      ).ok,
    ).toBe(false);

    const legacy = makeProfile({
      credentialMode: "files",
      userFile: "/u",
      passwordFile: "/p",
      environments: {
        DEV: {
          ...profile.environments!.DEV!,
          credentialMode: "files",
          userFile: "/u",
          passwordFile: "/p",
        },
      },
    });
    const ld = createContourDraft(legacy, "DEV", legacy.environments!.DEV!, true);
    expect(
      buildContourTestRequest({
        profile: legacy,
        env: "DEV",
        draft: ld,
        initial: ld,
        hasStoredSecret: false,
      }).environment?.userFile,
    ).toBe("/u");
    expect(
      buildProfileInput(
        {
          credentialMode: "stored",
          draft: {
            label: profile.label,
            system: profile.system,
            client: profile.client,
            baseUrl: profile.baseUrl,
            git: profile.git ?? null,
          },
          files: { userFile: "", passwordFile: "" },
          fromOutside: false,
          manual: true,
          namespaces: "",
          original: profile,
          systems: null,
          tested: false,
        },
        { user: "", password: "" },
      ).credentials,
    ).toBeUndefined();

    const fetchMock = vi.fn(async (url: string) => {
      const m = url.split("/api/sap-ade/rpc/").at(-1);
      const data =
        m === "sap.atc.variants"
          ? { variants: [{ name: "DEFAULT", isDefault: true }], defaultVariant: "DEFAULT" }
          : m === "sap.projectSettings.get"
            ? {
                projectId: "p1",
                workspaceRoot: null,
                isSapRepository: true,
                defaultProfileId: "prof-erp",
                autoAttachWorktrees: false,
                workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
                ui: DEFAULT_SAP_UI_PREFERENCES,
                updatedAt: null,
              }
            : snap;
      return new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const orig = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const c = createSapApiClient(conn);
      expect((await c.request("sap.settings", {})).revision).toBe(3);
      expect((await c.request("sap.atc.variants", { profileId: "prof-erp" })).defaultVariant).toBe(
        "DEFAULT",
      );
      expect(
        (await c.request("sap.projectSettings.get", { projectId: "p1" })).isSapRepository,
      ).toBe(true);
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe("ATC gate policy, architecture rules & workflow sections", () => {
  it("resolves ATC thresholds, descriptions, architecture paths, and serialized profile sync", async () => {
    const off = ag.applyAtcThresholdChange(
      { atcGateThreshold: "p1", atcGateAction: "block", atcGateMode: "block" },
      "off",
    );
    const p2 = ag.applyAtcThresholdChange(off, "p2");
    expect(ag.applyAtcActionChange(p2, "warn")).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
    expect([
      ag.formatAtcGatePolicyLabel({ atcGateMode: "off" }),
      ag.formatAtcGatePolicyLabel({ atcGateMode: "warn" }),
      ag.formatAtcGatePolicyLabel({ atcGateMode: "block" }),
      ag.formatAtcGatePolicyLabel({ atcGateThreshold: "p2", atcGateAction: "block" }),
    ]).toEqual(["Выкл", "P3 · Предупреждение", "P1 · Блок", "P2 · Блок"]);
    expect(
      ag.atcGateCanonicalKey({
        atcGateThreshold: "off",
        atcGateAction: "warn",
        atcCheckVariant: "DEFAULT",
      }),
    ).toBe(
      ag.atcGateCanonicalKey({
        atcGateThreshold: "off",
        atcGateAction: "block",
        atcCheckVariant: "DEFAULT",
      }),
    );
    expect(
      ag.atcGateCanonicalKey({
        atcGateThreshold: "p1",
        atcGateAction: "block",
        atcCheckVariant: "DEFAULT",
      }),
    ).not.toBe(
      ag.atcGateCanonicalKey({
        atcGateThreshold: "p2",
        atcGateAction: "block",
        atcCheckVariant: "DEFAULT",
      }),
    );

    for (const t of ["off", "p1", "p2", "p3"] as readonly SapAtcGateThreshold[])
      for (const a of ["warn", "block"] as readonly SapAtcGateAction[])
        expect(ag.describeAtcGatePolicy({ atcGateThreshold: t, atcGateAction: a })).toContain(
          t === "off" ? "Автозапуск выключен" : "Порог",
        );
    expect(ag.ATC_BLOCK_ACTION_TOOLTIP).toContain("Запись в SAP");

    const wfHtml = render(
      <SapWorkflowSettingsSections
        atcDefaultVariant="DEFAULT"
        atcVariants={[{ name: "DEFAULT", isDefault: true }]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={{
          ...DEFAULT_SAP_WORKFLOW_SETTINGS,
          atcGateThreshold: "p2",
          atcGateAction: "warn",
        }}
      />,
    );
    for (const s of [
      "ATC после публикации",
      ag.ATC_POST_PUBLISH_BASE_HINT,
      "ABAP Unit",
      "Автогруппировка чатов",
      "Сравнение кода и SE16",
    ])
      expect(wfHtml).toContain(s);
    const offHtml = render(
      <SapWorkflowSettingsSections
        atcVariants={[]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={{ ...DEFAULT_SAP_WORKFLOW_SETTINGS, atcGateThreshold: "off", atcGateMode: "off" }}
      />,
    );
    expect(offHtml).not.toContain("Реакция проверки ATC");

    useSapStore.getState().setWorkflowSettings({
      ...DEFAULT_SAP_WORKFLOW_SETTINGS,
      atcGateMode: "warn",
      atcGateThreshold: "p3",
      atcGateAction: "warn",
    });
    expect(useSapStore.getState().workflowSettings.atcGateThreshold).toBe("p3");
    expect(
      buildAtcProfileSyncPayload(makeProfile(), 4, {
        ...DEFAULT_SAP_WORKFLOW_SETTINGS,
        atcGateThreshold: "p2",
        atcGateAction: "warn",
        atcCheckVariant: "Z_C",
      }).profile,
    ).toMatchObject({ atcGateThreshold: "p2", defaultCheckVariant: "Z_C" });
    expect([
      ag.architecturePathForProfile("sap-architecture.json"),
      ag.resolveEffectiveArchitecturePath(undefined, undefined),
      ag.resolveEffectiveArchitecturePath("custom/p.json", "custom/w.json"),
    ]).toEqual(["", "sap-architecture.json", "custom/p.json"]);

    const sent: number[] = [],
      revs: number[] = [],
      profile = makeProfile(),
      snap = makeSnapshot([profile]);
    const ctrl = ag.createAtcProfileSyncController();
    const fake = {
      request: async (_m: string, p: unknown) => {
        const r = (p as { revision: number }).revision;
        sent.push(r);
        return { ...snap, revision: r + 1 };
      },
    };
    await Promise.all([
      ctrl.enqueue(
        [
          {
            envId: "local",
            client: fake as never,
            snapshot: snap,
            profile,
            workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
          },
        ],
        (_e, s) => revs.push(s.revision),
      ),
      ctrl.enqueue(
        [
          {
            envId: "local",
            client: fake as never,
            snapshot: snap,
            profile,
            workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
          },
        ],
        (_e, s) => revs.push(s.revision),
      ),
    ]);
    expect([sent, revs]).toEqual([
      [3, 4],
      [4, 5],
    ]);
    const fails: ag.AtcProfileSyncFailure[] = [];
    await ctrl.enqueue(
      [
        {
          envId: "dev",
          client: {
            request: async () => {
              throw new Error("fail");
            },
          },
          snapshot: snap,
          profile,
          workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
          architecturePath: "custom.json",
        },
      ],
      undefined,
      (f) => fails.push(f),
    );
    expect(fails).toHaveLength(1);
  });
});

describe("Sync, Scope bar, Mixed indicator, Auto-settle, Bug reporting & Diagnostics", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("handles scope bar, mixed fields/popover, and sync snapshot sanitization/preview", () => {
    const envs = [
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
    expect(
      render(
        <SapSettingsScopeBar
          environments={envs}
          onSelectEnvironment={noop}
          onSelectProject={noop}
          projects={[{ id: "proj-1", label: "ERP" }]}
          selectedEnvironmentId={sm.SAP_SCOPE_ALL_ENVIRONMENTS}
          selectedProjectId={sm.SAP_SCOPE_ALL_PROJECTS}
        />,
      ),
    ).toContain('data-sap-scope-mode="all-environments"');
    expect(
      render(
        <SapSettingsScopeBar
          environments={envs}
          onSelectEnvironment={noop}
          onSelectProject={noop}
          projects={[{ id: "proj-1", label: "ERP" }]}
          selectedEnvironmentId="env-vps"
          selectedProjectId="proj-1"
        />,
      ),
    ).toContain('data-sap-scope-mode="single-environment"');

    const a = makeEnvState("env-local", "MacBook"),
      b = makeEnvState("env-vps", "VPS", {
        workflow: {
          ...DEFAULT_SAP_WORKFLOW_SETTINGS,
          atcGateThreshold: "p2",
          atcGateAction: "block",
        },
      });
    expect(sm.countMixedFields(sm.computeSapMixedFields([a, makeEnvState("env-vps", "VPS")]))).toBe(
      0,
    );
    const mixed = sm.computeSapMixedFields([a, b]);
    expect(mixed.atcCheck?.isMixed).toBe(true);
    expect(
      sm.computeSapMixedFields([
        makeEnvState("a", "A", {
          snapshot: makeSnapshot([makeProfile({ architecturePath: "a.json" })]),
        }),
        makeEnvState("b", "B", {
          snapshot: makeSnapshot([makeProfile({ architecturePath: "b.json" })]),
        }),
      ]).architectureRules?.isMixed,
    ).toBe(true);

    const ind = render(
      <SapMixedIndicator
        defaultOpen
        mixed={mixed.atcCheck}
        onApplyToAll={noop}
        onResetDifferences={noop}
        onSelectEnvironment={noop}
      />,
    );
    for (const s of [
      'data-sap-mixed-trigger="atcCheck"',
      'data-slot="sap-mixed-popover"',
      "MacBook",
      "VPS",
      "Ко всем",
      "Сбросить различия",
    ])
      expect(ind).toContain(s);
    expect(render(<SapMixedIndicator mixed={{ ...mixed.atcCheck!, isMixed: false }} />)).toBe("");
    expect(
      render(<SapMixedValuesPopoverContent mixed={mixed.atcCheck!} onApplyToAll={noop} />),
    ).toContain("Ко всем");
    expect(
      render(
        <SapSettingsPage
          connection={{ environmentId: "env-local", httpBaseUrl: "https://t3.example.invalid" }}
          initialEnvironmentStates={[a, b]}
          scopeEnvironments={envs}
          section="checks"
        />,
      ),
    ).toContain('data-sap-mixed-trigger="atcCheck"');

    const rawSync: SapSyncSnapshot = {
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
    };
    expect(sm.formatSyncDigest(rawSync.digest)).toBe("sha256:abcdef123456");
    const clean = sm.sanitizeSyncSnapshotForExport(rawSync);
    expect([
      clean.digest,
      clean.projectSettings?.map((p) => p.projectId),
      prepareSyncImportSnapshot(clean, false).profiles,
    ]).toEqual(["sha256:abcdef1234567890", ["proj-1"], []]);
    const preview: SapSyncImportResult = {
      schemaVersion: 1,
      strategy: "merge",
      dryRun: true,
      changed: true,
      revisionBefore: 4,
      revisionAfter: 5,
      digestBefore: "sha256:0",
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
    const syncHtml = render(
      <SapSyncSection
        client={makeClient()}
        defaultOpen
        initialPreview={preview}
        initialSyncSnapshot={rawSync}
        profiles={makeSnapshot().profiles}
        revision={4}
      />,
    );
    expect(
      syncHtml.includes("Предпросмотр (dry-run)") &&
        syncHtml.includes("применено входящее") &&
        !syncHtml.includes("sha256:sha256:"),
    ).toBe(true);
    expect(
      render(
        <SapSyncSection client={makeClient()} initialError="NetErr" profiles={[]} revision={1} />,
      ),
    ).toContain("NetErr");
  });

  it("evaluates auto-settle STMS triggers, safety guards, and one-shot undo", async () => {
    const testRoute: readonly as.AutoSettleStmsStage[] = [
      { env: "DEV", state: "ok", rc: 0 },
      { env: "TEST", state: "warning", rc: 4 },
      { env: "PRD", state: "pending", rc: null },
    ];
    const prdRoute: readonly as.AutoSettleStmsStage[] = [
      { env: "DEV", state: "ok", rc: 0 },
      { env: "TEST", state: "ok", rc: 0 },
      { env: "PRD", state: "ok", rc: 0 },
    ];
    expect([
      as.evaluateAutoSettleStmsTrigger("off", testRoute).reason,
      as.evaluateAutoSettleStmsTrigger("after_test", testRoute).satisfied,
      as.evaluateAutoSettleStmsTrigger("after_prod", testRoute).reason,
      as.evaluateAutoSettleStmsTrigger("after_prod", prdRoute).satisfied,
      as.evaluateAutoSettleStmsTrigger("after_test", [{ env: "TEST", state: "error", rc: 8 }])
        .reason,
    ]).toEqual(["trigger_off", true, "stms_not_reached", true, "stms_rc_exceeded"]);
    const t = (o: Partial<as.AutoSettleThreadSnapshot> = {}): as.AutoSettleThreadSnapshot => ({
      threadId: "t-1",
      groupId: "g-1",
      trkorr: "DEVK900142",
      agentState: "idle",
      pendingApprovals: 0,
      dirtyWorktree: false,
      status: "open",
      ...o,
    });
    expect(
      as.evaluateAutoSettleForThread(
        { trigger: "after_test", action: "settle" },
        t({ agentState: "running" }),
        testRoute,
      ).eligible,
    ).toBe(false);
    expect(
      as.evaluateAutoSettleForGroup(
        { trigger: "after_test", action: "settle" },
        [t({ threadId: "t-1" }), t({ threadId: "t-2", dirtyWorktree: true, pendingApprovals: 1 })],
        testRoute,
      ).eligible,
    ).toBe(false);

    const dec = as.evaluateAutoSettleForGroup(
      { trigger: "after_prod", action: "settle_archive" },
      [t({ threadId: "t-1" }), t({ threadId: "t-2", status: "archived", dirtyWorktree: true })],
      prdRoute,
    );
    expect(dec.eligible && dec.threadIds.length === 1).toBe(true);
    if (!dec.eligible) return;
    const coord = as.createAutoSettleCoordinator({
      now: () => "2026-12-13T12:00:00Z",
      createToken: () => "tok-1",
    });
    const rec = await coord.execute(dec, noop);
    expect((await coord.undo(rec.token, noop)).ok).toBe(true);
    expect((await coord.undo(rec.token, noop)).reason).toBe("already_undone");
  });

  it("renders BugReportingSettingsSection modes/glab statuses and tests DiagnosticsCopyController", async () => {
    const noopCheck = async (): Promise<SapBugReportCheckGlabResult> => ({
      ok: true,
      status: "ok",
      username: "dev",
      gitlabHost: "gitlab.example.com",
    });
    expect([
      br.sanitizeGitlabHostInput("https://u:p@gitlab.example.com/g/p"),
      br.sanitizeGitlabProjectInput(" /team/takt/?tab=issues "),
    ]).toEqual(["gitlab.example.com", "team/takt"]);
    for (const mode of ["consent", "auto", "off"] as const) {
      const h = render(
        <BugReportingSettingsSection
          config={{ mode, gitlabHost: "gitlab.example.com", gitlabProject: "team/takt" }}
          onCheckGlab={noopCheck}
          onSave={noop}
        />,
      );
      expect(h).toContain(br.bugReportingModeDescription(mode));
      expect(h).not.toMatch(/border-l-[234]/);
    }
    for (const [status, tone] of [
      ["ok", "ok"],
      ["glab_not_authenticated", "warning"],
      ["glab_not_installed", "warning"],
      ["not_configured", "warning"],
      ["project_inaccessible", "error"],
      ["network_error", "error"],
      ["timeout", "error"],
      ["rate_limited", "warning"],
    ] as readonly [BugReportCheckGlabStatus, string][]) {
      const res: SapBugReportCheckGlabResult = {
        ok: status === "ok",
        status,
        gitlabHost: "gitlab.example.com",
        username: "dev",
      };
      expect(br.describeGlabCheckResult(res, "gitlab.example.com").tone).toBe(tone);
      expect(
        render(
          <BugReportingSettingsSection
            config={{ mode: "consent" }}
            initialCheckResult={res}
            onCheckGlab={noopCheck}
            onSave={noop}
          />,
        ),
      ).toContain(`data-status="${status}"`);
    }

    const md = "Takt: 0.1.16";
    expect(
      render(
        <dg.DiagnosticsSettingsRowView
          onCopy={noop}
          onDismissError={noop}
          onRetry={noop}
          onToggleExpanded={noop}
          state={{ ...dg.INITIAL_DIAGNOSTICS_COPY_STATE, expanded: true, markdown: md }}
        />,
      ),
    ).toContain('data-slot="sap-diagnostics-preview"');
    const clip: string[] = [];
    let fail = false;
    const ctrl = dg.createDiagnosticsCopyController({
      collect: async () => ({ markdown: md }),
      writeClipboard: async (x) => {
        if (fail) throw new Error("err");
        clip.push(x);
      },
      onChange: noop,
    });
    await ctrl.copy();
    expect([ctrl.getState().status, clip[0]]).toEqual(["copied", md]);
    vi.advanceTimersByTime(dg.DIAGNOSTICS_COPIED_RESET_MS);
    expect(ctrl.getState().status).toBe("idle");
    fail = true;
    await ctrl.copy();
    expect(ctrl.getState().errorMessage).toBe(dg.DIAGNOSTICS_COPY_ERROR);
    fail = false;
    await ctrl.retry();
    expect(ctrl.getState().status).toBe("copied");
    await ctrl.toggleExpanded();
    expect(ctrl.getState().expanded).toBe(true);
    ctrl.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles PROFILE_IN_USE by switching to force-delete confirmation ('Отвязать и удалить') and retries with force: true", async () => {
    const profileA = makeProfile({ id: "prof-a", label: "SAP Dev A" });
    const profileB = makeProfile({ id: "prof-b", label: "SAP Dev B" });
    const afterDeleteSnap: SapSettingsSnapshot = {
      revision: 4,
      profiles: [profileB],
      projects: [],
      defaultGit: null,
      timeoutSeconds: 120,
      agentMcp: true,
      legacyCount: 0,
      legacyError: "",
      keyringAvailable: true,
      projectsTruncated: false,
    };
    const requests: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { params?: Record<string, unknown> };
      const params = body.params ?? {};
      requests.push(params);
      if (params.force !== true) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: "PROFILE_IN_USE",
            error:
              "Профиль используется в 2 тредах и 1 worktree. Отвяжите его или выполните принудительное удаление.",
            details: { profileId: "prof-a", boundThreads: 2, boundWorkspaces: 1 },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: afterDeleteSnap }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const client = createSapApiClient(
      { environmentId: "env-local", httpBaseUrl: "http://127.0.0.1:0" },
      { fetch: fetchMock as unknown as typeof fetch },
    );

    const first = await requestDeleteProfile(client, { id: "prof-a", revision: 3, force: false });
    expect(first).toEqual({
      status: "needs_force",
      details: { boundThreads: 2, boundWorkspaces: 1 },
    });

    const desc = formatForceDeleteDescription(
      profileA.label,
      first.status === "needs_force" ? first.details : { boundThreads: 0, boundWorkspaces: 0 },
    );
    expect(desc).toBe(
      "Профиль «SAP Dev A» привязан к 2 тредам и 1 worktree. Отвязать везде и удалить?",
    );
    expect(
      formatForceDeleteDescription(profileA.label, { boundThreads: 0, boundWorkspaces: 0 }),
    ).toBe("Профиль «SAP Dev A» привязан к старым тредам/worktree. Отвязать везде и удалить?");

    const dialogHtml = render(
      <SapConfirmDialog
        confirmLabel="Отвязать и удалить"
        description={desc}
        onConfirm={noop}
        onOpenChange={noop}
        open
        title="Профиль используется в привязках"
        tone="danger"
      />,
    );
    expect(dialogHtml).toContain("Отвязать и удалить");
    expect(dialogHtml).toContain("Отмена");
    expect(dialogHtml).toContain(desc);

    const second = await requestDeleteProfile(client, { id: "prof-a", revision: 3, force: true });
    expect(second.status).toBe("deleted");
    if (second.status === "deleted") {
      expect(second.snapshot.profiles.map((p) => p.id)).toEqual(["prof-b"]);
    }
    expect(requests).toEqual([
      { confirmed: true, id: "prof-a", revision: 3 },
      { confirmed: true, id: "prof-a", revision: 3, force: true },
    ]);
  });
});
