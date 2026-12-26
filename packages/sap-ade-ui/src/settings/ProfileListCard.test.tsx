import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SettingsProfile } from "../core/models";
import { ProfileListCard } from "./ProfileListCard";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function makeProfile(overrides: Partial<SettingsProfile> = {}): SettingsProfile {
  return {
    id: "erp-1",
    label: "SAP ERP",
    system: "S4D",
    client: "100",
    baseUrl: "https://sap.example.invalid",
    git: null,
    verification: "verified",
    credentialMode: "files",
    defaultEnv: "DEV",
    availableEnvs: ["DEV"],
    ...overrides,
  };
}

describe("ProfileListCard duplicate label warning", () => {
  it("shows a flat warning banner for duplicate labels and falls back to id when label+system collide or label is empty", () => {
    const html = renderToStaticMarkup(
      <ProfileListCard
        defaultGit={null}
        disabled={false}
        legacyCount={0}
        legacyError={null}
        onCreate={vi.fn()}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onEdit={vi.fn()}
        onImport={vi.fn()}
        onSetDefault={vi.fn()}
        profiles={[
          makeProfile({ id: "erp-1", label: "SAP ERP", system: "S4D" }),
          makeProfile({ id: "erp-2", label: " sap erp ", system: "S4D" }),
          makeProfile({ id: "blank-id", label: "   ", system: "EWM" }),
        ]}
      />,
    );

    expect(html).toContain('data-slot="sap-profile-duplicate-warning"');
    expect(html).toContain("SAP ERP");
    expect(html).toContain("S4D (erp-1)");
    expect(html).toContain("S4D (erp-2)");
    expect(html).toContain("blank-id");
    expect(html).not.toContain("border-l-");
    expect(html).not.toContain("·");
    expect(html).not.toContain("Файлы реквизитов");
  });

  it("omits duplicate warning when profile labels are unique and renders connection error status", () => {
    const html = renderToStaticMarkup(
      <ProfileListCard
        defaultGit={null}
        disabled={false}
        legacyCount={0}
        legacyError={null}
        onCreate={vi.fn()}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onEdit={vi.fn()}
        onImport={vi.fn()}
        onSetDefault={vi.fn()}
        profiles={[
          makeProfile({ id: "erp-1", label: "SAP ERP", system: "S4D" }),
          makeProfile({ id: "ewm-1", label: "SAP EWM", system: "EWM", verification: "unverified" }),
        ]}
      />,
    );

    expect(html).not.toContain('data-slot="sap-profile-duplicate-warning"');
    expect(html).toContain("Ошибка подключения");
    expect(html).not.toContain("Настроить");
    expect(html).not.toContain("·");
  });

  it("renders outlined DEV-D contour badge with database icon when DEV_DATA is configured and hides it by default", () => {
    const html = renderToStaticMarkup(
      <ProfileListCard
        defaultGit={null}
        disabled={false}
        legacyCount={0}
        legacyError={null}
        onCreate={vi.fn()}
        onDelete={vi.fn()}
        onDuplicate={vi.fn()}
        onEdit={vi.fn()}
        onImport={vi.fn()}
        onSetDefault={vi.fn()}
        profiles={[
          makeProfile({
            id: "erp-with-data",
            label: "SAP ERP",
            system: "ERP-DEV",
            client: "110",
            availableEnvs: ["DEV", "DEV_DATA", "TEST"],
            environments: {
              DEV: {
                env: "DEV",
                system: "ERP-DEV",
                client: "110",
                baseUrl: "https://sap-dev.example.invalid",
                enabled: true,
                accessMode: "read-write",
                writable: true,
                credentialMode: "stored",
                capabilities: {
                  st22Dumps: true,
                  stmsStatus: true,
                  se16Read: true,
                  readSource: true,
                },
              },
              DEV_DATA: {
                env: "DEV_DATA",
                system: "ERP-DEV",
                client: "210",
                baseUrl: "https://sap-dev.example.invalid",
                enabled: true,
                accessMode: "read-only",
                writable: false,
                credentialMode: "stored",
                capabilities: {
                  st22Dumps: true,
                  stmsStatus: false,
                  se16Read: true,
                  readSource: true,
                },
              },
              TEST: {
                env: "TEST",
                system: "ERP-TEST",
                client: "220",
                baseUrl: "https://sap-test.example.invalid",
                enabled: true,
                accessMode: "read-only",
                writable: false,
                credentialMode: "stored",
                capabilities: {
                  st22Dumps: true,
                  stmsStatus: true,
                  se16Read: true,
                  readSource: true,
                },
              },
            },
          }),
          makeProfile({
            id: "sbx-only-dev",
            label: "SAP Sandbox",
            system: "SBX-DEV",
            client: "100",
          }),
        ]}
      />,
    );

    expect(html).toContain('data-sap-env="dev_data"');
    expect(html).toContain('data-readonly="true"');
    expect(html).toContain("DEV-D");
    expect(html).toContain("DEV Данные (только чтение)");
    expect(html).toContain("lucide-database");
    expect(html).toContain("border-[var(--sap-env-dev)]/50");
    expect(html).not.toContain("border-l-");
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toContain("110");
    expect(visibleText).not.toContain("210");
    expect(visibleText).not.toContain("220");
    expect(html.match(/DEV-D/g)?.length).toBe(1);
  });
});
