import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { buildProfileInput, type SettingsProfile } from "../core/models";
import { createSapApiClient, type SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsSnapshot,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  useSapStore,
} from "../core/sapStore";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { ProfileListCard } from "./ProfileListCard";
import {
  SAP_PROJECT_PROFILE_NONE,
  buildSapProjectSettingsPayload,
  formatSapProfileOptionLabel,
  isMissingDefaultSapProfile,
  nextSettingsForAutoAttachToggle,
  nextSettingsForProfileChange,
  sapProjectSettingsDraftFrom,
} from "./projectSettingsState";
import {
  ProfileCreateScreen,
  SapProfileDetailScreen,
  buildContourTestRequest,
  createContourDraft,
  runContourSettingsTest,
} from "./SapLandscapeScreens";
import { SapSettingsPage, buildAtcProfileSyncPayload } from "./SapSettingsPage";
import { SapSyncSection } from "./SapSyncSection";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";

const render = (node: Parameters<typeof renderRaw>[0]) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = () => {};

const makeProfile = (overrides: Partial<SettingsProfile> = {}): SettingsProfile => ({
  id: "prof-erp",
  label: "SAP ERP",
  system: "S4D",
  client: "100",
  baseUrl: "https://sap-dev.example.invalid",
  git: { projectId: "proj-1", baseBranch: "main" },
  verification: "verified",
  credentialMode: "stored",
  environments: {
    DEV: {
      env: "DEV",
      system: "S4D",
      client: "100",
      baseUrl: "https://sap-dev.example.invalid",
      user: "ABAP_DEV",
      enabled: true,
      accessMode: "read-write",
      writable: true,
      credentialMode: "stored",
      capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
    },
    TEST: {
      env: "TEST",
      system: "S4T",
      client: "200",
      baseUrl: "https://sap-test.example.invalid",
      user: "ABAP_TEST",
      enabled: true,
      accessMode: "read-only",
      writable: false,
      credentialMode: "stored",
      capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
    },
    PRD: {
      env: "PRD",
      system: "S4P",
      client: "300",
      baseUrl: "https://sap-prd.example.invalid",
      user: "ABAP_PRD",
      enabled: true,
      accessMode: "restricted",
      writable: false,
      credentialMode: "stored",
      capabilities: { st22Dumps: true, stmsStatus: false, se16Read: true, readSource: true },
    },
  },
  ...overrides,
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

describe("secret protection policy & banner", () => {
  it("evaluates keychain/safeStorage/1password, file-0600 (PRD blocked), and none/absent", () => {
    expect(credentialStoragePolicy({ backend: "keychain", protected: true }, false)).toBe(
      "allowed",
    );
    expect(credentialStoragePolicy({ backend: "1password", protected: true }, false)).toBe(
      "allowed",
    );
    expect(credentialStoragePolicy({ backend: "file-0600", protected: false }, false)).toBe(
      "file-fallback",
    );
    expect(credentialStoragePolicy({ backend: "none", protected: false }, true)).toBe("blocked");
    expect(credentialStoragePolicy(undefined, false)).toBe("blocked");
    expect(storedCredentialsAllowed("file-fallback", true, false)).toBe(true);
    expect(storedCredentialsAllowed("file-fallback", true, true)).toBe(false);
    expect(storedCredentialsAllowed("blocked", true, false)).toBe(false);
  });

  it("renders green, amber, and red secret protection states", () => {
    expect(
      render(
        <SecretProtectionBanner
          fileFallbackAccepted={false}
          keyringAvailable
          onFileFallbackChange={noop}
          protection={{ backend: "safeStorage", protected: true }}
        />,
      ),
    ).toContain("Реквизиты защищены");
    expect(
      render(
        <SecretProtectionBanner
          fileFallbackAccepted={false}
          keyringAvailable={false}
          onFileFallbackChange={noop}
          protection={{ backend: "file-0600", protected: false }}
        />,
      ),
    ).toContain("Разрешить хранение реквизитов в файле");
    expect(
      render(
        <SecretProtectionBanner
          fileFallbackAccepted={false}
          keyringAvailable={false}
          onFileFallbackChange={noop}
          protection={{ backend: "none", protected: false }}
        />,
      ),
    ).toContain("Защита реквизитов недоступна");
  });
});

describe("project SAP settings state helpers", () => {
  it("manages defaultProfileId, autoAttachWorktrees, missing profiles, and labels", () => {
    const init = sapProjectSettingsDraftFrom(null);
    const chosen = nextSettingsForProfileChange(init, "prof-erp");
    expect(chosen.autoAttachWorktrees).toBe(true);
    expect(nextSettingsForAutoAttachToggle(chosen, false).autoAttachWorktrees).toBe(false);
    expect(nextSettingsForProfileChange(chosen, SAP_PROJECT_PROFILE_NONE)).toEqual({
      isSapRepository: false,
      defaultProfileId: null,
      autoAttachWorktrees: false,
    });
    expect(
      buildSapProjectSettingsPayload({ projectId: "p1", workspaceRoot: "/w" }, chosen)
        .defaultProfileId,
    ).toBe("prof-erp");
    expect(isMissingDefaultSapProfile([makeProfile()], "deleted-id")).toBe(true);
    expect(formatSapProfileOptionLabel(makeProfile({ verification: "unverified" }))).toContain(
      "не проверен",
    );
  });
});

describe("landscape, profile create/detail, workflow, and sections S1-S5", () => {
  it("renders LandscapeProfileCard with DEV → TEST → PRD, 4 PRD checkboxes, and zero thick left borders", () => {
    const html = render(
      <LandscapeProfileCard
        disabled={false}
        onConfigureEnv={noop}
        onToggleProdCapability={noop}
        profile={makeProfile()}
      />,
    );
    expect(html).toContain("DEV → TEST → PRD");
    expect(html).toContain("ST22 дампы");
    expect(html).toContain("STMS статусы");
    expect(html).toContain("SE16 таблицы");
    expect(html).toContain("Исходный код");
    expect(html).not.toContain("border-l-2");
    expect(html).not.toContain("border-l-4");
  });

  it("renders ProfileCreateScreen cleanly without credential file selectors", () => {
    const html = render(
      <ProfileCreateScreen
        client={makeClient()}
        credentialPolicy="allowed"
        disabled={false}
        onBack={noop}
        onError={noop}
        onFeedback={noop}
        onSnapshot={noop}
        snapshot={makeSnapshot()}
        storedAllowed
      />,
    );
    expect(html).toContain("Новый профиль SAP");
    expect(html).toContain("Выбрать из каталога");
    expect(html).toContain("Создать профиль");
    expect(html).not.toContain("Файлы реквизитов");
  });

  it("renders SapWorkflowSettingsSections with ATC policy, ABAP Unit, automation, and interface controls", () => {
    const wf: SapWorkflowSettings = {
      ...DEFAULT_SAP_WORKFLOW_SETTINGS,
      atcGateThreshold: "p2",
      atcGateAction: "block",
    };
    const ui: SapUiPreferences = { ...DEFAULT_SAP_UI_PREFERENCES };
    const html = render(
      <SapWorkflowSettingsSections
        atcVariants={[{ name: "DEFAULT", isDefault: true }]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={ui}
        workflow={wf}
      />,
    );
    expect(html).toContain("ATC после публикации");
    expect(html).toContain("ABAP Unit");
    expect(html).toContain("Автогруппировка чатов");
    expect(html).toContain("Сравнение кода и SE16");

    const offHtml = render(
      <SapWorkflowSettingsSections
        atcVariants={[]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={ui}
        workflow={{ ...wf, atcGateThreshold: "off", atcGateMode: "off" }}
      />,
    );
    expect(offHtml).not.toContain("Реакция проверки ATC");
  });

  it("hydrates legacy workflow settings and builds Go profile ATC sync payload", () => {
    useSapStore.getState().setWorkflowSettings({
      ...DEFAULT_SAP_WORKFLOW_SETTINGS,
      atcGateMode: "warn",
      atcGateThreshold: "p3",
      atcGateAction: "warn",
    });
    expect(useSapStore.getState().workflowSettings.atcGateThreshold).toBe("p3");
    const payload = buildAtcProfileSyncPayload(makeProfile(), 4, {
      ...DEFAULT_SAP_WORKFLOW_SETTINGS,
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcCheckVariant: "Z_CUSTOM",
    });
    expect(payload.profile.atcGateThreshold).toBe("p2");
    expect(payload.profile.defaultCheckVariant).toBe("Z_CUSTOM");
  });

  it("renders S1-S5 settings sections, profile detail, empty/not-found states, and diagnostics", () => {
    const snap = makeSnapshot();
    const envStates = [
      {
        environmentId: "env-1",
        label: "Local",
        isLocal: true,
        online: true,
        kind: "local" as const,
        snapshot: snap,
        workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
        ui: DEFAULT_SAP_UI_PREFERENCES,
        selectedProfileId: "prof-erp",
      },
    ];
    const conn = { environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" };

    expect(
      render(
        <ProfileListCard
          defaultGit={snap.defaultGit}
          disabled={false}
          legacyCount={0}
          legacyError={null}
          onCreate={noop}
          onDelete={noop}
          onDuplicate={noop}
          onEdit={noop}
          onImport={noop}
          onSetDefault={noop}
          profiles={snap.profiles}
        />,
      ),
    ).toContain("SAP ERP");
    expect(
      render(
        <SapSettingsPage
          connection={conn}
          initialEnvironmentStates={envStates}
          profileId="unknown"
          section="landscape"
        />,
      ),
    ).toContain("Профиль не найден");
    expect(
      render(
        <SapSettingsPage connection={conn} initialEnvironmentStates={envStates} section="checks" />,
      ),
    ).toContain("Проверки SAP PR");
    expect(
      render(
        <SapSettingsPage
          connection={conn}
          initialEnvironmentStates={envStates}
          section="automation"
        />,
      ),
    ).toContain("Автоматизация и агент");
    expect(
      render(
        <SapSettingsPage
          connection={conn}
          initialEnvironmentStates={envStates}
          section="reporting"
        />,
      ),
    ).toContain("Делиться ошибками");
    const advHtml = render(
      <SapSettingsPage connection={conn} initialEnvironmentStates={envStates} section="advanced" />,
    );
    expect(advHtml).toContain("Диагностика");
    expect(advHtml).toContain("Перенос снимка настроек");
    expect(render(<SapSettingsPage connection={conn} initialEnvironmentStates={[]} />)).toContain(
      "Диагностика",
    );
    expect(
      render(<SapSyncSection client={makeClient()} profiles={snap.profiles} revision={3} />),
    ).toContain("Перенос снимка настроек");
  });

  it("renders SapProfileDetailScreen, hides DEV_DATA by default, prefills DEV_DATA from DEV, and builds single-env test requests", async () => {
    const profile = makeProfile();
    const snap = makeSnapshot([profile]);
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
    expect(detailHtml).toContain("Добавить DEV Данные");
    expect(detailHtml).not.toContain('data-sap-landscape-env="DEV_DATA"');

    const devDataDraft = createContourDraft(profile, "DEV_DATA", null, true);
    expect(devDataDraft.baseUrl).toBe("https://sap-dev.example.invalid");
    expect(devDataDraft.system).toBe("S4D");
    expect(devDataDraft.client).toBe("");

    const initialDev = createContourDraft(profile, "DEV", profile.environments!.DEV!, true);
    const reqStored = buildContourTestRequest({
      profile,
      env: "DEV",
      draft: initialDev,
      initial: initialDev,
      hasStoredSecret: true,
    });
    expect(reqStored.profileId).toBe("prof-erp");
    expect(reqStored.environment?.credentials).toBeUndefined();

    const reqReplaced = buildContourTestRequest({
      profile,
      env: "DEV",
      draft: { ...initialDev, replaceSecret: true, user: "NEW_U", password: "secret" },
      initial: initialDev,
      hasStoredSecret: true,
    });
    expect(reqReplaced.environment?.credentials).toEqual({ user: "NEW_U", password: "secret" });

    const okRes = await runContourSettingsTest(
      makeClient(() => ({ connected: true })),
      reqStored,
      initialDev.baseUrl,
    );
    expect(okRes).toEqual({ busy: false, ok: true, error: null });
    const errRes = await runContourSettingsTest(
      makeClient(() => ({ connected: false })),
      reqStored,
      initialDev.baseUrl,
    );
    expect(errRes.ok).toBe(false);

    const legacyProfile = makeProfile({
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
    const legacyDraft = createContourDraft(
      legacyProfile,
      "DEV",
      legacyProfile.environments!.DEV!,
      true,
    );
    const legacyReq = buildContourTestRequest({
      profile: legacyProfile,
      env: "DEV",
      draft: legacyDraft,
      initial: legacyDraft,
      hasStoredSecret: false,
    });
    expect(legacyReq.environment?.userFile).toBe("/u");

    const builtExisting = buildProfileInput(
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
    );
    expect(builtExisting.id).toBe("prof-erp");
    expect(builtExisting.credentials).toBeUndefined();
  });

  it("calls settings RPC contracts cleanly", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const method = url.split("/api/sap-ade/rpc/").at(-1);
      const data =
        method === "sap.atc.variants"
          ? { variants: [{ name: "DEFAULT", isDefault: true }], defaultVariant: "DEFAULT" }
          : method === "sap.projectSettings.get"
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
            : makeSnapshot();
      return new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = createSapApiClient({
        environmentId: "env-1",
        httpBaseUrl: "https://t3.example.invalid",
      });
      expect((await client.request("sap.settings", {})).revision).toBe(3);
      expect(
        (await client.request("sap.atc.variants", { profileId: "prof-erp" })).defaultVariant,
      ).toBe("DEFAULT");
      expect(
        (await client.request("sap.projectSettings.get", { projectId: "p1" })).isSapRepository,
      ).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
