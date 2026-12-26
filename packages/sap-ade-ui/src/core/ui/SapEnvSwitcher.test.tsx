import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { defaultEnvCapabilities } from "../models";
import { SapContourBadge } from "./SapContourBadge";
import {
  SapEnvSwitcher,
  evaluateSapEnvAvailability,
  isDevDataConfigured,
  resolveDefaultDataEnv,
  type SapLandscapeEnvironmentsMap,
} from "./SapEnvSwitcher";
import { SapTargetBadge } from "./SapTargetBadge";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const fullLandscape: SapLandscapeEnvironmentsMap = {
  DEV: {
    env: "DEV",
    system: "erp-dev",
    client: "100",
    baseUrl: "https://sap-dev.local",
    enabled: true,
    accessMode: "read-write",
    writable: true,
    credentialMode: "stored",
    capabilities: defaultEnvCapabilities("DEV"),
  },
  TEST: {
    env: "TEST",
    system: "erp-test",
    client: "200",
    baseUrl: "https://sap-test.local",
    enabled: true,
    accessMode: "read-only",
    writable: false,
    credentialMode: "stored",
    capabilities: defaultEnvCapabilities("TEST"),
  },
  PRD: {
    env: "PRD",
    system: "erp-prd",
    client: "300",
    baseUrl: "https://sap-prd.local",
    enabled: true,
    accessMode: "restricted",
    writable: false,
    credentialMode: "stored",
    capabilities: {
      st22Dumps: true,
      stmsStatus: true,
      se16Read: false,
      readSource: false,
    },
  },
};

describe("SapEnvSwitcher", () => {
  it("evaluates environment availability and maps PRD to PROD label without mandants or QAS", () => {
    const se16Prod = evaluateSapEnvAvailability({
      env: "PRD",
      environments: fullLandscape,
      capability: "se16Read",
    });
    expect(se16Prod).toEqual({
      env: "PRD",
      label: "PRD",
      available: false,
      configured: true,
      capabilityAllowed: false,
      disabledReason: "SE16 в PRD отключён в настройках ландшафта.",
    });

    const st22Prod = evaluateSapEnvAvailability({
      env: "PRD",
      environments: fullLandscape,
      capability: "st22Dumps",
    });
    expect(st22Prod.available).toBe(true);
    expect(st22Prod.label).toBe("PRD");

    const unconfiguredTest = evaluateSapEnvAvailability({
      env: "TEST",
      environments: fullLandscape.DEV ? { DEV: fullLandscape.DEV } : {},
      capability: "se16Read",
    });
    expect(unconfiguredTest.available).toBe(false);
    expect(unconfiguredTest.disabledReason).toContain("Контур TEST не настроен");
  });

  it("renders DEV | TEST | PROD with lock indicator on disabled PROD SE16 and never renders client or QAS", () => {
    const html = renderToStaticMarkup(
      <SapEnvSwitcher
        capability="se16Read"
        environments={fullLandscape}
        onChange={() => {}}
        value="TEST"
      />,
    );
    expect(html).toContain(">DEV<");
    expect(html).toContain(">TEST<");
    expect(html).toContain(">PRD<");
    expect(html).toContain('data-env-option="TEST"');
    expect(html).toContain('data-active="true"');
    expect(html).toContain('data-env-option="PRD" data-locked="true" disabled=""');
    expect(html).toContain("SE16 в PRD отключён в настройках ландшафта.");
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(html).not.toContain("QAS");
    expect(visibleText).not.toContain("100");
    expect(visibleText).not.toContain("200");
    expect(visibleText).not.toContain("300");
  });

  it("renders Diff comparison base switcher: база: Git | TEST | PROD", () => {
    const html = renderToStaticMarkup(
      <SapEnvSwitcher
        capability="readSource"
        environments={fullLandscape}
        includeGitBase
        onChange={() => {}}
        prefixLabel="база:"
        value="TEST"
      />,
    );
    expect(html).toContain("база:");
    expect(html).toContain(">Git<");
    expect(html).toContain(">TEST<");
    expect(html).toContain(">PRD<");
    expect(html).not.toContain(">DEV<");
    expect(html).toContain('data-env-option="PRD" data-locked="true" disabled=""');
  });

  it("shows outlined DEV-D with database icon only when includeDevData is enabled and DEV_DATA is configured, and hides it in Diff/Inspector by default", () => {
    const withDevData: SapLandscapeEnvironmentsMap = {
      ...fullLandscape,
      DEV_DATA: {
        env: "DEV_DATA",
        system: "erp-dev",
        client: "210",
        baseUrl: "https://sap-dev.local",
        enabled: true,
        accessMode: "read-only",
        writable: false,
        credentialMode: "stored",
        capabilities: defaultEnvCapabilities("DEV_DATA"),
      },
    };

    expect(isDevDataConfigured(fullLandscape)).toBe(false);
    expect(isDevDataConfigured(withDevData)).toBe(true);
    expect(resolveDefaultDataEnv(fullLandscape, "se16Read")).toBe("DEV");
    expect(resolveDefaultDataEnv(withDevData, "se16Read")).toBe("DEV_DATA");
    expect(resolveDefaultDataEnv(withDevData, "st22Dumps")).toBe("DEV_DATA");
    expect(defaultEnvCapabilities("DEV_DATA").stmsStatus).toBe(false);

    // SE16 / ST22 switcher opts into DEV-D
    const se16Html = renderToStaticMarkup(
      <SapEnvSwitcher
        capability="se16Read"
        environments={withDevData}
        includeDevData
        onChange={() => {}}
        value="DEV_DATA"
      />,
    );
    expect(se16Html).toContain('data-env-option="DEV_DATA"');
    expect(se16Html).toContain('data-readonly="true"');
    expect(se16Html).toContain(">DEV-D<");
    expect(se16Html).toContain("lucide-database");
    expect(se16Html).toContain("DEV Данные (только чтение)");
    expect(se16Html.replace(/<[^>]+>/g, " ")).not.toContain("210");

    // Diff / Inspector switchers omit includeDevData -> DEV-D stays hidden
    const diffHtml = renderToStaticMarkup(
      <SapEnvSwitcher
        capability="readSource"
        environments={withDevData}
        onChange={() => {}}
        value="DEV"
      />,
    );
    expect(diffHtml).not.toContain("DEV-D");
    expect(diffHtml).not.toContain('data-env-option="DEV_DATA"');

    // SapContourBadge & SapTargetBadge render outlined DEV-D with DatabaseIcon and read-only tooltip
    const badgeHtml = renderToStaticMarkup(
      <>
        <SapContourBadge env="DEV_DATA" />
        <SapTargetBadge profile={{ env: "DEV_DATA", system: "erp-dev", client: "210" }} />
      </>,
    );
    expect(badgeHtml).toContain('data-sap-env="dev_data"');
    expect(badgeHtml).toContain("DEV-D");
    expect(badgeHtml).toContain("DEV Данные (только чтение)");
    expect(badgeHtml).toContain("lucide-database");
    expect(badgeHtml).not.toContain("border-l-");
    expect(badgeHtml.replace(/<[^>]+>/g, " ")).not.toContain("210");
  });
});
