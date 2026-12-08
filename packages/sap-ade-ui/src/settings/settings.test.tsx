import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapSecretProtection, SapSettingsSnapshot } from "../core/sapRpcTypes";
import { createSapApiClient } from "../core/sapApiClient";
import type { SettingsEditor } from "../core/models";
import { AdapterSettingsCard, validAdapterTimeout } from "./AdapterSettingsCard";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";
import { ProfileEditorForm } from "./ProfileEditorForm";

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

  it("renders the red none alert", () => {
    const html = render({ backend: "none", protected: false });
    expect(html).toContain("Защита реквизитов недоступна");
    expect(html).toContain("Сохранение паролей в хранилище заблокировано");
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
  it("renders the password as a password field and blocks PRD file fallback", () => {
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
        onFilesChange={noop}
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
    expect(html).toContain('type="password"');
    expect(html).toMatch(/autocomplete="new-password"/iu);
    expect(html).toMatch(/autocomplete="username"/iu);
    expect(html).toContain("Для PRD-профилей сохранение пароля в файл 0600 запрещено");
    expect(html).toContain("Отменить проверку");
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
});
