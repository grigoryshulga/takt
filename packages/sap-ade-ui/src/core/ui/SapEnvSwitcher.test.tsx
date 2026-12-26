import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { TestSapHostProvider } from "../../host/testHost.test-util";
import {
  evaluateSapEnvAvailability,
  SapEnvSwitcher,
  type SapLandscapeEnvironmentsMap,
} from "./SapEnvSwitcher";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);

const ENVS: SapLandscapeEnvironmentsMap = {
  DEV: {
    env: "DEV",
    system: "D1",
    client: "100",
    baseUrl: "https://d",
    enabled: true,
    accessMode: "read-write",
    writable: true,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
  },
  DEV_DATA: {
    env: "DEV_DATA",
    system: "D2",
    client: "110",
    baseUrl: "https://dd",
    enabled: true,
    accessMode: "read-only",
    writable: false,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: false, se16Read: true, readSource: true },
  },
  TEST: {
    env: "TEST",
    system: "T1",
    client: "200",
    baseUrl: "https://t",
    enabled: true,
    accessMode: "read-only",
    writable: false,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
  },
  PRD: {
    env: "PRD",
    system: "P1",
    client: "300",
    baseUrl: "https://p",
    enabled: true,
    accessMode: "restricted",
    writable: false,
    credentialMode: "stored",
    capabilities: { st22Dumps: true, stmsStatus: true, se16Read: false, readSource: false },
  },
};

describe("SapEnvSwitcher", () => {
  it("evaluates availability, renders DEV|TEST|PRD without clients/QAS, and gates DEV-D by includeDevData", () => {
    expect(
      evaluateSapEnvAvailability({ env: "PRD", environments: ENVS, capability: "se16Read" })
        .available,
    ).toBe(false);
    const html = render(
      <SapEnvSwitcher capability="se16Read" environments={ENVS} onChange={() => {}} value="DEV" />,
    );
    expect(html).toContain("DEV");
    expect(html).toContain("TEST");
    expect(html).toContain("PRD");
    expect(html).not.toContain("DEV-D");
    expect(html).not.toContain("100");
    expect(html).not.toContain("QAS");

    const withDD = render(
      <SapEnvSwitcher
        capability="se16Read"
        environments={ENVS}
        includeDevData
        onChange={() => {}}
        value="DEV_DATA"
      />,
    );
    expect(withDD).toContain("DEV-D");

    const diffBase = render(
      <SapEnvSwitcher
        environments={ENVS}
        includeGitBase
        onChange={() => {}}
        prefixLabel="База"
        value="GIT"
      />,
    );
    expect(diffBase).toContain("Git");
    expect(diffBase).toContain("TEST");
    expect(diffBase).toContain("PRD");
  });
});
