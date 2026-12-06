import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapSecretProtection } from "../core/sapRpcTypes";
import { validAdapterTimeout } from "./AdapterSettingsCard";
import { SecretProtectionBanner, credentialStoragePolicy } from "./SecretProtectionBanner";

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

  it("falls back to the keyring flag when the health status is absent", () => {
    expect(credentialStoragePolicy(undefined, true)).toBe("allowed");
    expect(credentialStoragePolicy(undefined, false)).toBe("file-fallback");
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

  it("renders the green keyring and 1Password states", () => {
    expect(render({ backend: "keychain", protected: true })).toContain("Реквизиты защищены");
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
