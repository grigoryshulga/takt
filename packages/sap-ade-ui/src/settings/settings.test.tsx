import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapSecretProtection, SapSettingsSnapshot } from "../core/sapRpcTypes";
import { createSapApiClient } from "../core/sapApiClient";
import type { SettingsEditor } from "../core/models";
import { AdapterSettingsCard, validAdapterTimeout } from "./AdapterSettingsCard";
import {
  SAP_PROJECT_PROFILE_NONE,
  formatSapProfileOptionLabel,
  isMissingDefaultSapProfile,
  nextSettingsForAutoAttachToggle,
  nextSettingsForProfileChange,
  nextSettingsForRepositoryToggle,
  sapProjectSettingsDraftFrom,
} from "./projectSettingsState";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";
import { ProfileEditorForm } from "./ProfileEditorForm";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { EnvironmentEditorForm } from "./EnvironmentEditorForm";
import { SapSyncSection } from "./SapSyncSection";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  buildProfileInput,
  defaultEnvCapabilities,
  resolveProfileEnvironment,
} from "../core/models";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  SAP_WORKFLOW_SETTINGS_STORAGE_KEY,
  createSapStore,
} from "../core/sapStore";
import {
  SapSettingsPage,
  buildAtcProfileSyncPayload,
  buildEnvTestRequest,
} from "./SapSettingsPage";
import { ProfileListCard } from "./ProfileListCard";
import {
  SapProfileDetailScreen,
  buildContourTestRequest,
  createContourDraft,
  runContourSettingsTest,
} from "./SapLandscapeScreens";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const noop = () => {};

describe("secret protection policy", () => {
  it("allows OS keyring and 1Password storage", () => {
    expect(credentialStoragePolicy({ backend: "keychain", protected: true }, true)).toBe("allowed");
    expect(credentialStoragePolicy({ backend: "safeStorage", protected: true }, true)).toBe(
      "allowed",
    );
    expect(credentialStoragePolicy({ backend: "1password", protected: true }, true)).toBe(
      "allowed",
    );
  });

  it("requires an explicit opt-in for the headless 0600 file and blocks none", () => {
    expect(credentialStoragePolicy({ backend: "file-0600", protected: false }, false)).toBe(
      "file-fallback",
    );
    expect(credentialStoragePolicy({ backend: "none", protected: false }, false)).toBe("blocked");
  });

  it("fails closed when the health status is absent and the keyring is unavailable", () => {
    expect(credentialStoragePolicy(undefined, true)).toBe("allowed");
    expect(credentialStoragePolicy(undefined, false)).toBe("blocked");
  });

  it("blocks stored credentials for PRD profiles under the 0600 fallback", () => {
    expect(storedCredentialsAllowed("file-fallback", true, false)).toBe(true);
    expect(storedCredentialsAllowed("file-fallback", true, true)).toBe(false);
    expect(storedCredentialsAllowed("file-fallback", false, false)).toBe(false);
    expect(storedCredentialsAllowed("blocked", true, false)).toBe(false);
  });
});

describe("secret protection banner", () => {
  function render(protection: SapSecretProtection | undefined, accepted = false) {
    return renderToStaticMarkup(
      <SecretProtectionBanner
        fileFallbackAccepted={accepted}
        hasStoredProfiles={false}
        keyringAvailable={protection?.protected === true}
        onFileFallbackChange={noop}
        protection={protection}
      />,
    );
  }

  it("renders the green keyring, T3Code safeStorage, and 1Password states", () => {
    expect(render({ backend: "keychain", protected: true })).toContain("Реквизиты защищены");
    const safeStorage = render({ backend: "safeStorage", protected: true });
    expect(safeStorage).toContain("Реквизиты защищены");
    expect(safeStorage).toContain("Хранилище T3Code");
    const password = render({ backend: "1password", protected: true });
    expect(password).toContain("1Password (op://)");
    expect(password).toContain("op://");
  });

  it("renders the amber file-0600 warning with an opt-in checkbox", () => {
    const html = render({ backend: "file-0600", protected: false });
    expect(html).toContain("Хранилище ОС недоступно");
    expect(html).toContain("Разрешить хранение реквизитов в файле");
    expect(html).toContain("sap-checkbox");
  });

  it("renders the red none alert without credential file selection copy", () => {
    const html = render({ backend: "none", protected: false });
    expect(html).toContain("Защита реквизитов недоступна");
    expect(html).toContain("Сохранение паролей в хранилище заблокировано");
    expect(html).not.toContain("файлы реквизитов");
    expect(html).not.toContain("Файлы реквизитов");
  });
});

describe("adapter timeout", () => {
  it("accepts only 1 through 300 seconds", () => {
    expect(validAdapterTimeout("")).toBe(false);
    expect(validAdapterTimeout("0")).toBe(false);
    expect(validAdapterTimeout("abc")).toBe(false);
    expect(validAdapterTimeout("1")).toBe(true);
    expect(validAdapterTimeout("300")).toBe(true);
    expect(validAdapterTimeout("301")).toBe(false);
  });

  it("renders adapter controls without the executable path field", () => {
    const client = createSapApiClient({ environmentId: "test", httpBaseUrl: "https://t3.example" });
    const html = renderToStaticMarkup(
      <AdapterSettingsCard client={client} health={null} onSnapshot={noop} snapshot={snapshot} />,
    );
    expect(html).toContain("MCP для агентов");
    expect(html).toContain("Таймаут запросов SAP");
    expect(html).not.toContain("Исполняемый файл");
  });
});

const snapshot: SapSettingsSnapshot = {
  defaultGit: null,
  keyringAvailable: false,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: [],
  revision: 1,
  timeoutSeconds: 45,
};

const prdEditor: SettingsEditor = {
  credentialMode: "stored",
  draft: {
    baseUrl: "https://sap.example.com",
    client: "100",
    git: null,
    label: "PRD клиент",
    system: "PRD",
  },
  files: { passwordFile: "", userFile: "" },
  fromOutside: false,
  manual: true,
  systems: null,
  tested: false,
};

describe("profile editor secret fields", () => {
  it("renders the password as a password field, hides credential files/storage selector, and blocks PRD file fallback", () => {
    const html = renderToStaticMarkup(
      <ProfileEditorForm
        branchSearch=""
        branches={{}}
        catalogLoading={false}
        catalogTruncated={false}
        credentialPolicy="file-fallback"
        disabled={false}
        editor={prdEditor}
        fieldErrors={{}}
        login={{ password: "secret", user: "DEVELOPER" }}
        onBack={noop}
        onBranchSearchChange={noop}
        onCancelTest={noop}
        onCredentialModeChange={noop}
        onDelete={noop}
        onDraftChange={noop}
        onDuplicate={noop}
        onLoadBranches={noop}
        onLoadCatalog={noop}
        onLoginChange={noop}
        onManualChange={noop}
        onNamespacesChange={noop}
        onProjectSearchChange={noop}
        onSave={noop}
        onSystemSearchChange={noop}
        onTest={noop}
        projectSearch=""
        snapshot={snapshot}
        storedAllowed={false}
        systemSearch=""
        testBusy
      />,
    );
    expect(html).toContain("Новый профиль SAP");
    expect(html).toContain('type="password"');
    expect(html).toMatch(/autocomplete="new-password"/iu);
    expect(html).toMatch(/autocomplete="username"/iu);
    expect(html).toContain("Выбрать из каталога");
    expect(html).toContain("Создать профиль");
    expect(html).toContain("Дополнительно");
    expect(html).toContain("Для PRD-профилей сохранение пароля в файл 0600 запрещено");
    expect(html).toContain("Отменить проверку");
    expect(html).not.toContain("Файлы реквизитов");
    expect(html).not.toContain("файлы реквизитов");
    expect(html).not.toContain("Источник реквизитов");
    expect(html).not.toContain("Хранилище учётных");
    expect(html).not.toContain("Файл логина");
    expect(html).not.toContain("Файл пароля");
    expect(html).not.toContain("·");
  });

  it("masks existing legacy file-based profile credentials without exposing file paths", () => {
    const legacyProfile = {
      id: "prof-legacy",
      label: "Legacy ERP",
      system: "S4D",
      client: "100",
      baseUrl: "https://sap-dev.example.com",
      git: null,
      verification: "verified" as const,
      credentialMode: "files" as const,
      userFile: "/secret/user.txt",
      passwordFile: "/secret/pass.txt",
    };
    const html = renderToStaticMarkup(
      <ProfileEditorForm
        branchSearch=""
        branches={{}}
        catalogLoading={false}
        catalogTruncated={false}
        credentialPolicy="allowed"
        disabled={false}
        editor={{
          credentialMode: "files",
          draft: { ...legacyProfile },
          files: { userFile: "/secret/user.txt", passwordFile: "/secret/pass.txt" },
          fromOutside: false,
          manual: true,
          original: legacyProfile,
          systems: null,
          tested: false,
        }}
        fieldErrors={{}}
        login={{ password: "", user: "" }}
        onBack={noop}
        onBranchSearchChange={noop}
        onCancelTest={noop}
        onCredentialModeChange={noop}
        onDelete={noop}
        onDraftChange={noop}
        onDuplicate={noop}
        onLoadBranches={noop}
        onLoadCatalog={noop}
        onLoginChange={noop}
        onManualChange={noop}
        onNamespacesChange={noop}
        onProjectSearchChange={noop}
        onSave={noop}
        onSystemSearchChange={noop}
        onTest={noop}
        projectSearch=""
        snapshot={snapshot}
        storedAllowed
        systemSearch=""
        testBusy={false}
      />,
    );
    expect(html).toContain("sap-secret-masked");
    expect(html).toContain("Заменить");
    expect(html).not.toContain("/secret/user.txt");
    expect(html).not.toContain("/secret/pass.txt");
    expect(html).not.toContain("Файлы реквизитов");
    expect(html).not.toContain("Файл логина");
  });
});

describe("settings RPC contracts", () => {
  it("matches real core flat snapshot, test, agentMcp, catalog, and detach contracts", async () => {
    const requests: { url: string; params: unknown }[] = [];
    const client = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          requests.push({ url, params: body.params });
          const method = url.split("/").at(-1);
          const data =
            method === "sap.settingsTest"
              ? { connected: true, user: "DEV" }
              : method === "sap.settingsSetAgentMcp"
                ? { enabled: true }
                : method === "sap.settingsCatalog"
                  ? { baseUrl: "https://sap.example.com", systems: [], truncated: false }
                  : method === "sap.settingsDetach"
                    ? { detached: true }
                    : snapshot;
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const catalog = await client.request("sap.settingsCatalog", {
      baseUrl: "https://sap.example.com",
    });
    expect(catalog.systems).toEqual([]);

    const testResult = await client.request("sap.settingsTest", {
      profile: {
        baseUrl: "https://sap.example.com",
        client: "100",
        label: "DEV",
        system: "DEV",
      },
    });
    expect(testResult.connected).toBe(true);

    const saved = await client.request("sap.settingsSaveProfile", {
      revision: 1,
      profile: {
        baseUrl: "https://sap.example.com",
        client: "100",
        label: "DEV",
        system: "DEV",
      },
    });
    expect(saved.revision).toBe(1);
    expect(saved.profiles).toEqual([]);

    const deleted = await client.request("sap.settingsDeleteProfile", {
      revision: 1,
      id: "p1",
      confirmed: true,
    });
    expect(deleted.revision).toBe(1);

    const imported = await client.request("sap.settingsImport", { revision: 1 });
    expect(imported.revision).toBe(1);

    const gitChoice = { projectId: "proj-1", baseBranch: "main" };
    const defaulted = await client.request("sap.settingsSetDefault", {
      revision: 1,
      git: gitChoice,
    });
    expect(defaulted.revision).toBe(1);

    const mcp = await client.request("sap.settingsSetAgentMcp", { enabled: true });
    expect(mcp.enabled).toBe(true);

    const detached = await client.request("sap.settingsDetach", {
      workspaceId: "ws-1",
      profileId: "p1",
      confirmed: true,
    });
    expect(detached.detached).toBe(true);
    expect(requests.map((r) => r.params)).toEqual([
      { baseUrl: "https://sap.example.com" },
      {
        profile: {
          baseUrl: "https://sap.example.com",
          client: "100",
          label: "DEV",
          system: "DEV",
        },
      },
      {
        revision: 1,
        profile: {
          baseUrl: "https://sap.example.com",
          client: "100",
          label: "DEV",
          system: "DEV",
        },
      },
      { revision: 1, id: "p1", confirmed: true },
      { revision: 1 },
      { revision: 1, git: gitChoice },
      { enabled: true },
      { workspaceId: "ws-1", profileId: "p1", confirmed: true },
    ]);
  });

  it("supports sap.projectSettings.get and sap.projectSettings.set RPCs", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = createSapApiClient(
      { environmentId: "env-callibri", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = url.split("/").at(-1) ?? "";
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          calls.push({ method, params: body.params });
          const data =
            method === "sap.projectSettings.get"
              ? {
                  projectId: "proj-1",
                  workspaceRoot: "/repos/sap-erp",
                  isSapRepository: false,
                  defaultProfileId: null,
                  autoAttachWorktrees: false,
                  updatedAt: null,
                }
              : {
                  projectId: "proj-1",
                  workspaceRoot: "/repos/sap-erp",
                  isSapRepository: true,
                  defaultProfileId: "prof-dev-100",
                  autoAttachWorktrees: true,
                  updatedAt: "2026-12-09T10:00:00.000Z",
                };
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const initial = await client.request("sap.projectSettings.get", {
      projectId: "proj-1",
      workspaceRoot: "/repos/sap-erp",
    });
    expect(initial.isSapRepository).toBe(false);

    const updated = await client.request("sap.projectSettings.set", {
      projectId: "proj-1",
      workspaceRoot: "/repos/sap-erp",
      isSapRepository: true,
      defaultProfileId: "prof-dev-100",
      autoAttachWorktrees: true,
    });
    expect(updated.isSapRepository).toBe(true);
    expect(updated.defaultProfileId).toBe("prof-dev-100");
    expect(updated.autoAttachWorktrees).toBe(true);
    expect(calls).toEqual([
      {
        method: "sap.projectSettings.get",
        params: { projectId: "proj-1", workspaceRoot: "/repos/sap-erp" },
      },
      {
        method: "sap.projectSettings.set",
        params: {
          projectId: "proj-1",
          workspaceRoot: "/repos/sap-erp",
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: true,
        },
      },
    ]);
  });
});

describe("project SAP settings state helpers", () => {
  it("enables autoAttachWorktrees by default when choosing a profile and clears it on reset", () => {
    const empty = sapProjectSettingsDraftFrom(null);
    expect(empty).toEqual({
      isSapRepository: false,
      defaultProfileId: null,
      autoAttachWorktrees: false,
    });

    const repoEnabled = nextSettingsForRepositoryToggle(empty, true);
    expect(repoEnabled.isSapRepository).toBe(true);

    const withProfile = nextSettingsForProfileChange(repoEnabled, "prof-dev");
    expect(withProfile).toEqual({
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });

    const manualOff = nextSettingsForAutoAttachToggle(withProfile, false);
    expect(manualOff.autoAttachWorktrees).toBe(false);

    // Switching to another profile preserves explicit autoAttachWorktrees choice.
    const switched = nextSettingsForProfileChange(manualOff, "prof-test");
    expect(switched).toEqual({
      isSapRepository: true,
      defaultProfileId: "prof-test",
      autoAttachWorktrees: false,
    });

    const cleared = nextSettingsForProfileChange(withProfile, SAP_PROJECT_PROFILE_NONE);
    expect(cleared).toEqual({
      isSapRepository: true,
      defaultProfileId: null,
      autoAttachWorktrees: false,
    });
  });

  it("detects missing/deleted default profiles and formats option labels", () => {
    const profiles = [
      {
        id: "prof-dev",
        label: "ERP DEV",
        system: "DEV",
        client: "100",
        baseUrl: "https://sap.example",
        git: null,
        verification: "verified" as const,
        credentialMode: "stored" as const,
      },
      {
        id: "prof-unverified",
        label: "ERP TEST",
        system: "TEST",
        client: "200",
        baseUrl: "https://sap.example",
        git: null,
        verification: "unverified" as const,
        credentialMode: "stored" as const,
      },
    ];
    expect(isMissingDefaultSapProfile(profiles, "prof-dev")).toBe(false);
    expect(isMissingDefaultSapProfile(profiles, "prof-deleted")).toBe(true);
    expect(isMissingDefaultSapProfile(profiles, null)).toBe(false);
    expect(formatSapProfileOptionLabel(profiles[0]!)).toBe("ERP DEV (DEV/100)");
    expect(formatSapProfileOptionLabel(profiles[1]!)).toBe("ERP TEST (TEST/200) · не проверен");
  });
});

describe("takt #47 landscape settings & workflow sections", () => {
  const landscapeProfile = {
    id: "prof-erp",
    label: "ERP",
    system: "DEV",
    client: "110",
    baseUrl: "https://sap-dev.local",
    git: null,
    verification: "verified" as const,
    credentialMode: "stored" as const,
    environments: {
      DEV: {
        env: "DEV" as const,
        system: "DEV",
        client: "110",
        baseUrl: "https://sap-dev.local",
        user: "DEVUSER",
        enabled: true,
        accessMode: "read-write" as const,
        writable: true,
        credentialMode: "stored" as const,
        capabilities: defaultEnvCapabilities("DEV"),
      },
      TEST: {
        env: "TEST" as const,
        system: "TEST",
        client: "220",
        baseUrl: "https://sap-test.local",
        user: "TESTUSER",
        enabled: true,
        accessMode: "read-only" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: defaultEnvCapabilities("TEST"),
      },
      PRD: {
        env: "PRD" as const,
        system: "PRD",
        client: "330",
        baseUrl: "https://sap-prd.local",
        user: "PRDREAD",
        enabled: true,
        accessMode: "restricted" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: {
          st22Dumps: true,
          stmsStatus: true,
          se16Read: false,
          readSource: false,
        },
      },
    },
  };

  it("renders LandscapeProfileCard with DEV → TEST → PRD, 4 PRD checkboxes, zero mandants, zero QAS, zero thick left borders", () => {
    const html = renderToStaticMarkup(
      <LandscapeProfileCard
        disabled={false}
        onConfigureEnv={noop}
        onToggleProdCapability={noop}
        profile={landscapeProfile}
      />,
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    const inlineText = html.replace(/<[^>]+>/g, "");
    expect(html).toContain("<span>Ландшафт (<span>ERP</span>)</span>");
    expect(inlineText).toContain("Ландшафт (ERP)");
    expect(visibleText).toContain("DEV → TEST → PRD");
    expect(visibleText).toContain("Чтение и запись");
    expect(visibleText).toContain("Только чтение");
    expect(visibleText).toContain("Ограничено");
    expect(visibleText).toContain("ST22 дампы");
    expect(visibleText).toContain("STMS статусы");
    expect(visibleText).toContain("SE16 таблицы");
    expect(visibleText).toContain("Исходный код");
    // Hard design invariants
    expect(visibleText).not.toContain("110");
    expect(visibleText).not.toContain("220");
    expect(visibleText).not.toContain("330");
    expect(html).not.toContain("QAS");
    expect(html).not.toMatch(/border-l-[234]/u);
    expect(html).not.toMatch(/\b(emerald|amber|rose)-/u);
  });

  it("renders EnvironmentEditorForm with compact fields, no file selector, 4 PRD switches, and delete button for TEST/PRD", () => {
    const html = renderToStaticMarkup(
      <EnvironmentEditorForm
        credentialPolicy="allowed"
        disabled={false}
        editor={{
          profileId: landscapeProfile.id,
          profileLabel: landscapeProfile.label,
          env: "PRD",
          existing: landscapeProfile.environments.PRD,
          system: "PRD",
          client: "330",
          baseUrl: "https://sap-prd.local",
          credentialMode: "stored",
          files: { userFile: "", passwordFile: "" },
          login: { user: "PRDREAD", password: "" },
          capabilities: landscapeProfile.environments.PRD.capabilities,
          tested: false,
        }}
        fieldErrors={{}}
        onBack={noop}
        onCancelTest={noop}
        onChange={noop}
        onDelete={noop}
        onSave={noop}
        onTest={noop}
        storedAllowed
        testBusy={false}
      />,
    );
    expect(html).toContain("Контур PRD");
    expect(html).toContain("URL системы");
    expect(html).toContain("Система");
    expect(html).toContain("Мандант");
    expect(html).toContain("330");
    expect(html).toContain("sap-secret-masked");
    expect(html).toContain("Заменить");
    expect(html).toContain("Чтение таблиц (SE16)");
    expect(html).toContain("Просмотр дампов (ST22)");
    expect(html).toContain("Статусы переносов (STMS)");
    expect(html).toContain("Чтение исходного кода");
    expect(html).toContain("Удалить контур PRD");
    expect(html).not.toContain("Источник реквизитов");
    expect(html).not.toContain("Файлы реквизитов");
    expect(html).not.toContain("Файл логина");
    expect(html).not.toContain("Файл пароля");
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("·");
  });

  it("renders Quality Gates, Automation & Agent, and Interface sections", () => {
    const html = renderToStaticMarkup(
      <SapWorkflowSettingsSections
        atcDefaultVariant="DEFAULT"
        atcVariants={[
          { name: "DEFAULT", isDefault: true },
          { name: "Z_ATC_CORE", isDefault: false },
        ]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={DEFAULT_SAP_WORKFLOW_SETTINGS}
      />,
    );
    expect(html).toContain("Проверки SAP PR");
    expect(html).toContain("ATC после публикации");
    expect(html).toContain("Z_ATC_CORE");
    expect(html).toContain("Архитектурные правила");
    expect(html).toContain("ABAP Unit");
    expect(html).toContain("Автоматизация и агент");
    expect(html).toContain("Автогруппировка чатов");
    expect(html).toContain("Автозавершение ветки");
    expect(html).toContain("После TEST (RC ≤ 4)");
    expect(html).toContain("После PRD (RC ≤ 4)");
    expect(html).toContain("sm:min-w-60");
    expect(html).toContain("Синхронизация с агентом");
    expect(html).toContain("Параллельная правка объекта");
    expect(html).toContain("Интерфейс");
    expect(html).toContain("Сравнение кода и SE16");
    expect(html).toContain("Сворачивать шаги публикации");
    expect(html).not.toMatch(/border-l-[234]/u);
    expect(html).not.toMatch(/\b(emerald|amber|rose)-/u);
  });

  it("supports sap.settingsSaveEnvironment, sap.settingsDeleteEnvironment, and sap.atc.variants RPCs", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = createSapApiClient(
      { environmentId: "env-test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = url.split("/").at(-1) ?? "";
          const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
          calls.push({ method, params: body.params });
          const data =
            method === "sap.atc.variants"
              ? { variants: ["DEFAULT", "Z_SECURITY"], defaultCheckVariant: "DEFAULT" }
              : snapshot;
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const savedEnv = await client.request("sap.settingsSaveEnvironment", {
      revision: 1,
      profileId: "prof-erp",
      env: "PRD",
      environment: {
        system: "PRD",
        client: "330",
        baseUrl: "https://sap-prd.local",
        capabilities: { st22Dumps: true, stmsStatus: true, se16Read: false, readSource: false },
      },
    });
    expect(savedEnv.revision).toBe(1);

    const deletedEnv = await client.request("sap.settingsDeleteEnvironment", {
      revision: 1,
      profileId: "prof-erp",
      env: "TEST",
      confirmed: true,
    });
    expect(deletedEnv.revision).toBe(1);

    const variants = await client.request("sap.atc.variants", { workspaceId: "ws-1" });
    expect(variants.variants).toEqual(["DEFAULT", "Z_SECURITY"]);
    expect(calls.map((c) => c.method)).toEqual([
      "sap.settingsSaveEnvironment",
      "sap.settingsDeleteEnvironment",
      "sap.atc.variants",
    ]);
  });

  it("renders folded SapSyncSection with clean DEV/TEST/PRD copy and without thick left borders", () => {
    const client = createSapApiClient({
      environmentId: "dev-host",
      httpBaseUrl: "https://t3.example.invalid",
    });
    const html = renderToStaticMarkup(
      <SapSyncSection
        client={client}
        defaultOpen
        keyringAvailable
        profiles={[]}
        protection={{ backend: "safeStorage", protected: true }}
        revision={1}
      />,
    );
    expect(html).toContain("Перенос снимка настроек");
    expect(html).toContain("Профили DEV / TEST / PRD");
    expect(html).not.toContain("QAS");
    expect(html).not.toMatch(/border-l-[234]/u);
    expect(html).not.toContain("sha256:sha256:");
  });

  it("renders flexible ATC settings controls when active and hides action toggle while disabling variant when off", () => {
    const activeHtml = renderToStaticMarkup(
      <SapWorkflowSettingsSections
        atcDefaultVariant="DEFAULT"
        atcVariants={[
          { name: "DEFAULT", isDefault: true },
          { name: "Z_ATC_CORE", isDefault: false },
        ]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={{
          ...DEFAULT_SAP_WORKFLOW_SETTINGS,
          atcGateThreshold: "p2",
          atcGateAction: "warn",
          atcGateMode: "warn",
        }}
      />,
    );
    expect(activeHtml).toContain('aria-label="Вариант ATC"');
    expect(activeHtml).toContain('aria-label="Порог проверки ATC"');
    expect(activeHtml).toContain('aria-label="Реакция проверки ATC"');
    expect(activeHtml).toContain("P2");
    expect(activeHtml).toContain("Предупреждение");
    expect(activeHtml).toContain("Блок");
    expect(activeHtml).not.toMatch(/border-l-[234]/u);

    // Off state: variant control is disabled, threshold shows Выкл, action toggle is hidden
    const offHtml = renderToStaticMarkup(
      <SapWorkflowSettingsSections
        atcDefaultVariant="DEFAULT"
        atcVariants={[]}
        disabled={false}
        onUiChange={noop}
        onWorkflowChange={noop}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={{
          ...DEFAULT_SAP_WORKFLOW_SETTINGS,
          atcGateThreshold: "off",
          atcGateAction: "block",
          atcGateMode: "off",
          atcCheckVariant: "DEFAULT",
        }}
      />,
    );
    expect(offHtml).toContain('aria-label="Порог проверки ATC"');
    expect(offHtml).toContain("Выкл");
    expect(offHtml).not.toContain('aria-label="Реакция проверки ATC"');
    expect(offHtml).toContain("Автозапуск выключен");
    expect(offHtml).toMatch(
      /aria-label="Вариант ATC"[^>]*disabled=""|disabled=""[^>]*aria-label="Вариант ATC"/u,
    );
    expect(offHtml).not.toMatch(/border-l-[234]/u);
  });

  it("hydrates legacy localStorage workflow settings (atcGateMode: 'warn') into p3/warn in sapStore", () => {
    const storageMap = new Map<string, string>([
      [
        SAP_WORKFLOW_SETTINGS_STORAGE_KEY,
        JSON.stringify({ atcGateMode: "warn", atcCheckVariant: "Z_OLD" }),
      ],
    ]);
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => storageMap.set(key, value),
        removeItem: (key: string) => storageMap.delete(key),
      },
    });
    try {
      const store = createSapStore();
      expect(store.getState().workflowSettings).toMatchObject({
        atcGateMode: "warn",
        atcGateThreshold: "p3",
        atcGateAction: "warn",
        atcCheckVariant: "Z_OLD",
      });

      // Partial patch keeps action consistent and persists triple
      store.getState().setWorkflowSettings({ atcGateThreshold: "p2", atcGateAction: "block" });
      expect(store.getState().workflowSettings).toMatchObject({
        atcGateMode: "block",
        atcGateThreshold: "p2",
        atcGateAction: "block",
      });
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it("builds sap.settingsSaveProfile payload with flexible ATC policy fields for Go profile sync", () => {
    const profile = {
      id: "prof-erp-01",
      label: "ERP DEV",
      system: "DEV01",
      client: "100",
      baseUrl: "https://sap-dev.example.invalid",
      git: null,
      verification: "verified" as const,
      credentialMode: "stored" as const,
      defaultEnv: "DEV" as const,
    };
    const payload = buildAtcProfileSyncPayload(profile, 7, {
      ...DEFAULT_SAP_WORKFLOW_SETTINGS,
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcGateMode: "warn",
      atcCheckVariant: "Z_CUSTOM",
    });
    expect(payload).toEqual({
      revision: 7,
      verify: false,
      profile: expect.objectContaining({
        id: "prof-erp-01",
        label: "ERP DEV",
        system: "DEV01",
        client: "100",
        baseUrl: "https://sap-dev.example.invalid",
        atcGateMode: "warn",
        atcGateThreshold: "p2",
        atcGateAction: "warn",
        defaultCheckVariant: "Z_CUSTOM",
      }),
    });
  });
});

describe("SAP settings diagnostics placement", () => {
  it("places the Диагностика section between Интерфейс and Дополнительно", () => {
    const snapshot: SapSettingsSnapshot = {
      defaultGit: null,
      keyringAvailable: true,
      legacyCount: 0,
      legacyError: null,
      projects: [],
      projectsTruncated: false,
      profiles: [],
      revision: 1,
      timeoutSeconds: 45,
      protection: { backend: "safeStorage", protected: true },
    };
    const html = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[
          {
            environmentId: "dev-host",
            label: "dev-host",
            isLocal: true,
            online: true,
            kind: "local",
            snapshot,
            workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
            ui: DEFAULT_SAP_UI_PREFERENCES,
          },
        ]}
      />,
    );
    const interfaceIndex = html.indexOf(">Интерфейс<");
    const diagnosticsIndex = html.indexOf(">Диагностика<");
    const advancedIndex = html.indexOf(">Дополнительно<");
    expect(interfaceIndex).toBeGreaterThan(-1);
    expect(diagnosticsIndex).toBeGreaterThan(interfaceIndex);
    expect(advancedIndex).toBeGreaterThan(diagnosticsIndex);
    expect(html).toContain("Скопировать диагностику");
  });

  it("still renders the Диагностика section when settings snapshot is unavailable", () => {
    const html = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[]}
      />,
    );
    expect(html).toContain("Настройки недоступны");
    expect(html).toContain(">Диагностика<");
    expect(html).toContain("Скопировать диагностику");
  });
});

describe("takt #115 settings sections S1-S5", () => {
  const sampleProfile = {
    id: "prof-erp",
    label: "SAP ERP",
    system: "ERP Core",
    client: "100",
    baseUrl: "https://sap-dev.internal.example:44300",
    git: { projectId: "proj-erp", baseBranch: "main" },
    verification: "verified" as const,
    credentialMode: "stored" as const,
    environments: {
      DEV: {
        env: "DEV" as const,
        system: "ERP Core",
        client: "100",
        baseUrl: "https://sap-dev.internal.example:44300",
        user: "ABAP_DEV",
        enabled: true,
        accessMode: "read-write" as const,
        writable: true,
        credentialMode: "stored" as const,
        capabilities: defaultEnvCapabilities("DEV"),
      },
      TEST: {
        env: "TEST" as const,
        system: "ERP Test",
        client: "200",
        baseUrl: "https://sap-test.internal.example:44300",
        user: "ABAP_TEST",
        enabled: true,
        accessMode: "read-only" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: defaultEnvCapabilities("TEST"),
      },
      PRD: {
        env: "PRD" as const,
        system: "ERP Prd",
        client: "300",
        baseUrl: "https://sap-prd.internal.example:44300",
        user: "ABAP_RO",
        enabled: true,
        accessMode: "restricted" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: {
          st22Dumps: true,
          stmsStatus: false,
          se16Read: true,
          readSource: true,
        },
      },
    },
  };

  const fullSnapshot: SapSettingsSnapshot = {
    defaultGit: { projectId: "proj-erp", baseBranch: "main" },
    keyringAvailable: true,
    legacyCount: 0,
    legacyError: null,
    projects: [],
    projectsTruncated: false,
    profiles: [sampleProfile],
    revision: 3,
    timeoutSeconds: 45,
    protection: { backend: "safeStorage", protected: true },
  };

  const envStates = [
    {
      environmentId: "dev-host",
      label: "dev-host",
      isLocal: true,
      online: true,
      kind: "local" as const,
      snapshot: fullSnapshot,
      workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
      ui: DEFAULT_SAP_UI_PREFERENCES,
      selectedProfileId: "prof-erp",
    },
  ];

  it("renders flat S1 profile list without inline landscape checkboxes, mandants, or QAS", () => {
    const html = renderToStaticMarkup(
      <ProfileListCard
        defaultGit={fullSnapshot.defaultGit}
        disabled={false}
        legacyCount={0}
        legacyError={null}
        onCreate={noop}
        onDelete={noop}
        onDuplicate={noop}
        onEdit={noop}
        onImport={noop}
        onSetDefault={noop}
        profiles={[sampleProfile]}
      />,
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).toContain("SAP ERP");
    expect(visibleText).toContain("По умолчанию");
    expect(visibleText).toContain("DEV");
    expect(visibleText).toContain("TEST");
    expect(visibleText).toContain("PRD");
    expect(visibleText).toContain("Подключено");
    expect(visibleText).not.toContain("Настроить");
    expect(visibleText).not.toContain("100");
    expect(visibleText).not.toContain("200");
    expect(visibleText).not.toContain("300");
    expect(html).not.toContain("sap-prod-capabilities");
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("·");
    expect(html).not.toMatch(/border-l-[234]/u);
  });

  it("renders S1 empty list state without duplicate controls or healthy keyring banner", () => {
    const html = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={[
          {
            ...envStates[0]!,
            snapshot: { ...fullSnapshot, profiles: [] },
          },
        ]}
        section="landscape"
      />,
    );
    expect(html).toContain("Профили и ландшафт");
    expect(html).toContain("Учётные данные хранятся в системном Keyring.");
    expect(html).toContain("Нет настроенных профилей SAP");
    expect(html).not.toContain("sap-secret-status");
    expect(html.match(/Добавить профиль/gu)?.length).toBe(1);
  });

  it("renders S1 profile detail subpage simplified without duplicate saves, tool chips, or file selectors", () => {
    const client = createSapApiClient({
      environmentId: "dev-host",
      httpBaseUrl: "https://t3.example.invalid",
    });
    const html = renderToStaticMarkup(
      <SapProfileDetailScreen
        client={client}
        credentialPolicy="allowed"
        defaultGit={fullSnapshot.defaultGit}
        disabled={false}
        onBack={noop}
        onDeleteContour={noop}
        onDeleteProfile={noop}
        onDuplicate={noop}
        onError={noop}
        onFeedback={noop}
        onSetDefault={noop}
        onSnapshot={noop}
        profile={sampleProfile}
        savingEnv={null}
        snapshot={fullSnapshot}
        storedAllowed
      />,
    );
    expect(html).toContain("Профили и ландшафт");
    expect(html).toContain("SAP ERP");
    expect(html).toContain("Сохранить");
    expect(html).toContain("Проверить");
    expect(html).toContain("Чтение и запись");
    expect(html).toContain("Только чтение");
    expect(html).toContain("Ограничено");
    expect(html).toContain("••••••••••");
    expect(html).toContain("Заменить");
    expect(html).toContain("sap-prod-capabilities");
    expect(html).toContain("Разрешения в PRD");
    expect(html).toContain("Чтение таблиц (SE16)");
    expect(html).toContain("Просмотр дампов (ST22)");
    expect(html).toContain("Статусы переносов (STMS)");
    expect(html).toContain("Чтение исходного кода");
    expect(html).toContain("Удалить контур PRD");
    expect(html).toContain("sap-profile-advanced-trigger");
    expect(html).toContain("Дополнительно");
    expect(html).not.toContain("Проверить подключение");
    expect(html).not.toContain("Сохранить DEV");
    expect(html).not.toContain("Сохранить TEST");
    expect(html).not.toContain("Сохранить PRD");
    expect(html).not.toContain("sap-contour-tools");
    expect(html).not.toContain("Режим и доступные инструменты");
    expect(html).not.toContain("Файлы реквизитов");
    expect(html).not.toContain("Хранилище");
    expect(html).not.toContain("Файл логина");
    expect(html).not.toContain("Файл пароля");
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("·");
    expect(html).not.toMatch(/border-l-[234]/u);
  });

  it("keeps legacy file credentials hidden in UI while preserving them in test requests until replaced", () => {
    const legacyProfile = {
      id: "prof-legacy",
      label: "Legacy ERP",
      system: "S4D",
      client: "100",
      baseUrl: "https://sap-dev.example.invalid",
      git: null,
      verification: "verified" as const,
      credentialMode: "files" as const,
      userFile: "/secret/user.txt",
      passwordFile: "/secret/pass.txt",
    };
    const client = createSapApiClient({
      environmentId: "dev-host",
      httpBaseUrl: "https://t3.example.invalid",
    });
    const html = renderToStaticMarkup(
      <SapProfileDetailScreen
        client={client}
        credentialPolicy="allowed"
        defaultGit={null}
        disabled={false}
        onBack={noop}
        onDeleteContour={noop}
        onDeleteProfile={noop}
        onDuplicate={noop}
        onError={noop}
        onFeedback={noop}
        onSetDefault={noop}
        onSnapshot={noop}
        profile={legacyProfile}
        savingEnv={null}
        snapshot={{ ...fullSnapshot, profiles: [legacyProfile] }}
        storedAllowed
      />,
    );
    expect(html).toContain("sap-secret-masked");
    expect(html).not.toContain("/secret/user.txt");
    expect(html).not.toContain("/secret/pass.txt");
    expect(html).not.toContain("Файлы реквизитов");

    const initial = createContourDraft(legacyProfile, "DEV", null, true);
    const preserved = buildContourTestRequest({
      profile: legacyProfile,
      env: "DEV",
      draft: initial,
      initial,
      hasStoredSecret: false,
    });
    expect(preserved.environment).toMatchObject({
      userFile: "/secret/user.txt",
      passwordFile: "/secret/pass.txt",
    });
    expect(preserved.environment).not.toHaveProperty("credentials");

    const replaced = buildContourTestRequest({
      profile: legacyProfile,
      env: "DEV",
      draft: {
        ...initial,
        replaceSecret: true,
        credentialMode: "stored",
        user: "NEW_USER",
        password: "new-password",
      },
      initial,
      hasStoredSecret: false,
    });
    expect(replaced.environment?.credentials).toEqual({
      user: "NEW_USER",
      password: "new-password",
    });
    expect(replaced.environment).not.toHaveProperty("userFile");
    expect(replaced.environment).not.toHaveProperty("passwordFile");
  });

  it("renders S1 not-found state for unknown profileId", () => {
    const html = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={envStates}
        profileId="missing-id"
        section="landscape"
      />,
    );
    expect(html).toContain("Профиль не найден");
    expect(html).toContain("Профили и ландшафт");
  });

  it("renders S2 checks, S3 automation, S4 reporting, and flat S5 advanced screens cleanly", () => {
    const checksHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={envStates}
        section="checks"
      />,
    );
    expect(checksHtml).toContain("Проверки SAP PR");
    expect(checksHtml).toContain("ATC после публикации");
    expect(checksHtml).toContain("Архитектурные правила");
    expect(checksHtml).toContain("ABAP Unit");
    expect(checksHtml).not.toContain("sap-folded-settings-section");

    const automationHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={envStates}
        section="automation"
      />,
    );
    expect(automationHtml).toContain("Автоматизация и агент");
    expect(automationHtml).toContain("Инструкции для текстов SAP PR");
    expect(automationHtml).not.toContain("ATC после публикации");

    const reportingHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={envStates}
        section="reporting"
      />,
    );
    expect(reportingHtml).toContain("Отчётность об ошибках");
    expect(reportingHtml).toContain("Делиться ошибками");

    const advancedHtml = renderToStaticMarkup(
      <SapSettingsPage
        connection={{ environmentId: "dev-host", httpBaseUrl: "https://t3.example.invalid" }}
        initialEnvironmentStates={envStates}
        section="advanced"
      />,
    );
    expect(advancedHtml).toContain("Дополнительно");
    expect(advancedHtml).toContain("Адаптер");
    expect(advancedHtml).toContain("Перенос снимка настроек");
    expect(advancedHtml).not.toContain("sap-folded-settings-section");
    expect(advancedHtml).not.toContain("sap-profile-list");
  });
});

describe("sap.settingsTest single-env keyring regression (#172)", () => {
  const storedProfile = {
    id: "prof-keyring",
    label: "Sandbox ERP",
    system: "sbx-dev",
    client: "100",
    baseUrl: "https://sap-dev.example.invalid",
    credentialMode: "stored" as const,
    user: "USER_DEV",
    git: null,
    verification: "verified" as const,
    environments: {
      DEV: {
        env: "DEV" as const,
        system: "sbx-dev",
        client: "100",
        baseUrl: "https://sap-dev.example.invalid",
        enabled: true,
        credentialMode: "stored" as const,
        user: "USER_DEV",
        verification: "verified" as const,
        accessMode: "read-write" as const,
        writable: true,
        capabilities: defaultEnvCapabilities("DEV"),
      },
      TEST: {
        env: "TEST" as const,
        system: "sbx-test",
        client: "200",
        baseUrl: "https://sap-test.example.invalid",
        enabled: true,
        credentialMode: "stored" as const,
        user: "USER_TEST",
        verification: "verified" as const,
        accessMode: "read-only" as const,
        writable: false,
        capabilities: defaultEnvCapabilities("TEST"),
      },
      PRD: {
        env: "PRD" as const,
        system: "sbx-prd",
        client: "300",
        baseUrl: "https://sap-prd.example.invalid",
        enabled: true,
        credentialMode: "stored" as const,
        user: "USER_PRD",
        verification: "verified" as const,
        accessMode: "restricted" as const,
        writable: false,
        capabilities: defaultEnvCapabilities("PRD"),
      },
    },
  };

  it("sends profileId, env, and environment without credentials for stored DEV/TEST/PRD contours", async () => {
    for (const env of ["DEV", "TEST", "PRD"] as const) {
      const existing = resolveProfileEnvironment(storedProfile, env);
      const initial = createContourDraft(storedProfile, env, existing, true);
      const request = buildContourTestRequest({
        profile: storedProfile,
        env,
        draft: initial,
        initial,
        hasStoredSecret: true,
      });

      expect(request).toEqual({
        profileId: "prof-keyring",
        env,
        environment: {
          env,
          system: existing!.system,
          client: existing!.client,
          baseUrl: existing!.baseUrl,
        },
      });
      expect(request.environment).not.toHaveProperty("credentials");
      expect(request.environment).not.toHaveProperty("userFile");
      expect(request.environment).not.toHaveProperty("passwordFile");

      const sentPayloads: unknown[] = [];
      const client = createSapApiClient(
        { environmentId: "test", httpBaseUrl: "https://t3.example.invalid" },
        {
          fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body ?? "{}")) as { params?: unknown };
            sentPayloads.push(body.params);
            return new Response(JSON.stringify({ ok: true, data: { connected: true } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }) as typeof fetch,
        },
      );

      const outcome = await runContourSettingsTest(client, request, initial.baseUrl);
      expect(sentPayloads).toEqual([request]);
      expect(outcome).toEqual({ busy: false, ok: true, error: null });
    }
  });

  it("sends newly entered credentials in environment.credentials when replacing stored secret", () => {
    const existing = resolveProfileEnvironment(storedProfile, "TEST");
    const initial = createContourDraft(storedProfile, "TEST", existing, true);
    const updated = {
      ...initial,
      replaceSecret: true,
      user: "  NEW_USER  ",
      password: "new-secret-value",
    };

    const request = buildContourTestRequest({
      profile: storedProfile,
      env: "TEST",
      draft: updated,
      initial,
      hasStoredSecret: true,
    });

    expect(request).toEqual({
      profileId: "prof-keyring",
      env: "TEST",
      environment: {
        env: "TEST",
        system: "sbx-test",
        client: "200",
        baseUrl: "https://sap-test.example.invalid",
        credentials: {
          user: "NEW_USER",
          password: "new-secret-value",
        },
      },
    });
  });

  it("returns ok: false with error on unknown_system or connected: false", async () => {
    const existing = resolveProfileEnvironment(storedProfile, "PRD");
    const initial = createContourDraft(storedProfile, "PRD", existing, true);
    const request = buildContourTestRequest({
      profile: storedProfile,
      env: "PRD",
      draft: initial,
      initial,
      hasStoredSecret: true,
    });

    const rejectedClient = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example.invalid" },
      {
        fetch: (async () =>
          new Response(
            JSON.stringify({
              ok: false,
              code: "unknown_system",
              error: "Система не найдена в настройках шлюза.",
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          )) as typeof fetch,
      },
    );

    const rejectedOutcome = await runContourSettingsTest(rejectedClient, request, initial.baseUrl);
    expect(rejectedOutcome.ok).toBe(false);
    expect(rejectedOutcome.busy).toBe(false);
    expect(rejectedOutcome.error).toContain("Система не найдена");

    const disconnectedClient = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example.invalid" },
      {
        fetch: (async () =>
          new Response(JSON.stringify({ ok: true, data: { connected: false } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
      },
    );

    const disconnectedOutcome = await runContourSettingsTest(
      disconnectedClient,
      request,
      initial.baseUrl,
    );
    expect(disconnectedOutcome.ok).toBe(false);
    expect(disconnectedOutcome.busy).toBe(false);
    expect(disconnectedOutcome.error).toContain(initial.baseUrl);
  });

  it("builds single-env payload in buildEnvTestRequest for stored, replaced, and file modes", () => {
    const baseEnvEditor = {
      profileId: "prof-keyring",
      profileLabel: "Sandbox ERP",
      env: "TEST" as const,
      existing: storedProfile.environments.TEST,
      system: " sbx-test ",
      client: " 200 ",
      baseUrl: " https://sap-test.example.invalid ",
      credentialMode: "stored" as const,
      files: { userFile: "", passwordFile: "" },
      login: { user: "", password: "" },
      capabilities: defaultEnvCapabilities("TEST"),
      tested: false,
    };

    const storedReq = buildEnvTestRequest(baseEnvEditor);
    expect(storedReq).toEqual({
      profileId: "prof-keyring",
      env: "TEST",
      environment: {
        env: "TEST",
        system: "sbx-test",
        client: "200",
        baseUrl: "https://sap-test.example.invalid",
      },
    });
    expect(storedReq.environment).not.toHaveProperty("credentials");
    expect(storedReq.environment).not.toHaveProperty("userFile");
    expect(storedReq.environment).not.toHaveProperty("passwordFile");

    const replacedReq = buildEnvTestRequest({
      ...baseEnvEditor,
      login: { user: " NEW_TEST_USER ", password: "updated-password" },
    });
    expect(replacedReq.environment?.credentials).toEqual({
      user: "NEW_TEST_USER",
      password: "updated-password",
    });

    const filesReq = buildEnvTestRequest({
      ...baseEnvEditor,
      credentialMode: "files",
      files: { userFile: " /secrets/user ", passwordFile: " /secrets/pass " },
    });
    expect(filesReq.environment?.userFile).toBe("/secrets/user");
    expect(filesReq.environment?.passwordFile).toBe("/secrets/pass");
    expect(filesReq.environment).not.toHaveProperty("credentials");
  });

  it("includes profile id and omits credentials in buildProfileInput for existing stored profile", () => {
    const editor: SettingsEditor = {
      original: storedProfile,
      draft: {
        label: storedProfile.label,
        system: storedProfile.system,
        client: storedProfile.client,
        baseUrl: storedProfile.baseUrl,
        git: null,
      },
      credentialMode: "stored",
      files: { userFile: "", passwordFile: "" },
      fromOutside: false,
      manual: false,
      namespaces: "",
      tested: false,
      systems: null,
    };

    const payload = buildProfileInput(editor, { user: "", password: "" });
    expect(payload.id).toBe("prof-keyring");
    expect(payload).not.toHaveProperty("credentials");
    expect(payload).not.toHaveProperty("userFile");
    expect(payload).not.toHaveProperty("passwordFile");
  });

  it("prefills DEV_DATA draft URL and system from DEV, keeps client empty, and hides DEV_DATA by default until configured", () => {
    const devDataDraft = createContourDraft(storedProfile, "DEV_DATA", null, true);
    expect(devDataDraft.baseUrl).toBe(storedProfile.environments.DEV.baseUrl);
    expect(devDataDraft.system).toBe(storedProfile.environments.DEV.system);
    expect(devDataDraft.client).toBe("");
    expect(devDataDraft.capabilities.stmsStatus).toBe(false);
    expect(devDataDraft.capabilities.se16Read).toBe(true);
    expect(devDataDraft.capabilities.st22Dumps).toBe(true);

    const baseSnapshot: SapSettingsSnapshot = {
      revision: 1,
      timeoutSeconds: 45,
      agentMcp: true,
      keyringAvailable: true,
      defaultGit: null,
      legacyCount: 0,
      legacyError: null,
      projects: [],
      projectsTruncated: false,
      profiles: [storedProfile],
      protection: { backend: "safeStorage", protected: true },
    };

    const testClient = createSapApiClient({
      environmentId: "test",
      httpBaseUrl: "https://t3.example.invalid",
    });

    const hiddenHtml = renderToStaticMarkup(
      <SapProfileDetailScreen
        client={testClient}
        credentialPolicy="allowed"
        disabled={false}
        onBack={() => {}}
        onDeleteContour={() => {}}
        onDeleteProfile={() => {}}
        onDuplicate={() => {}}
        onError={() => {}}
        onFeedback={() => {}}
        onSetDefault={() => {}}
        onSnapshot={() => {}}
        profile={storedProfile}
        savingEnv={null}
        snapshot={baseSnapshot}
        storedAllowed
      />,
    );
    expect(hiddenHtml).toContain('data-slot="sap-add-dev-data-button"');
    expect(hiddenHtml).toContain("Добавить DEV Данные");
    expect(hiddenHtml).not.toContain('data-sap-landscape-env="DEV_DATA"');
    expect(hiddenHtml).toContain('data-slot="sap-profile-stms-route"');
    const stmsMatch = hiddenHtml.match(/data-slot="sap-profile-stms-route"[\s\S]*?<\/div>/);
    expect(stmsMatch?.[0]).toContain("DEV");
    expect(stmsMatch?.[0]).toContain("TEST");
    expect(stmsMatch?.[0]).toContain("PRD");
    expect(stmsMatch?.[0]).not.toContain("DEV-D");

    const profileWithDevData = {
      ...storedProfile,
      environments: {
        ...storedProfile.environments,
        DEV_DATA: {
          env: "DEV_DATA" as const,
          system: "sbx-dev",
          client: "210",
          baseUrl: "https://sap-dev.example.invalid",
          enabled: true,
          credentialMode: "stored" as const,
          user: "DATA_RO_USER",
          verification: "verified" as const,
          accessMode: "read-only" as const,
          writable: false,
          capabilities: defaultEnvCapabilities("DEV_DATA"),
        },
      },
    };
    const configuredHtml = renderToStaticMarkup(
      <SapProfileDetailScreen
        client={testClient}
        credentialPolicy="allowed"
        disabled={false}
        onBack={() => {}}
        onDeleteContour={() => {}}
        onDeleteProfile={() => {}}
        onDuplicate={() => {}}
        onError={() => {}}
        onFeedback={() => {}}
        onSetDefault={() => {}}
        onSnapshot={() => {}}
        profile={profileWithDevData}
        savingEnv={null}
        snapshot={{ ...baseSnapshot, profiles: [profileWithDevData] }}
        storedAllowed
      />,
    );
    expect(configuredHtml).toContain('data-sap-landscape-env="DEV_DATA"');
    expect(configuredHtml).toContain('data-slot="sap-dev-data-readonly-badge"');
    expect(configuredHtml).toContain("Только чтение");
    expect(configuredHtml).toContain("Удалить контур DEV Данные");
    expect(configuredHtml).not.toContain('data-slot="sap-add-dev-data-button"');
    const configuredStms = configuredHtml.match(
      /data-slot="sap-profile-stms-route"[\s\S]*?<\/div>/,
    );
    expect(configuredStms?.[0]).not.toContain("DEV-D");
  });
});
