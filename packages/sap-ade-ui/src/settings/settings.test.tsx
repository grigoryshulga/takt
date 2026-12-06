import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapSecretProtection, SapSettingsSnapshot } from "../core/sapRpcTypes";
import type { SettingsEditor } from "../core/models";
import { validAdapterTimeout } from "./AdapterSettingsCard";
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
