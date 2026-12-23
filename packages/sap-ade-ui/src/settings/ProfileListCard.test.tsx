import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost";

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
});
