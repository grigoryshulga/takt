import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SettingsProfile } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import { architecturePathForProfile, buildAtcProfileSyncPayload } from "./atcGatePolicy";
import {
  SapArchitectureRulesModal,
  validateArchitectureRulesJson,
} from "./SapArchitectureRulesModal";

const noop = () => {};

const fakeClient = {
  request: (async () => {
    throw new Error("not called when closed");
  }) as SapApiClient["request"],
};

const profile: SettingsProfile = {
  id: "prof-erp-01",
  label: "ERP DEV",
  system: "DEV01",
  client: "100",
  baseUrl: "https://sap-dev.example.invalid",
  git: null,
  verification: "verified",
  credentialMode: "stored",
  defaultEnv: "DEV",
};

describe("SapArchitectureRulesModal", () => {
  it("renders nothing while closed", () => {
    const html = renderToStaticMarkup(
      <SapArchitectureRulesModal
        client={fakeClient}
        onClose={noop}
        open={false}
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );
    expect(html).toBe("");
  });

  it("validates JSON locally with line and column information", () => {
    expect(validateArchitectureRulesJson('{"rules": []}')).toBeNull();
    const error = validateArchitectureRulesJson('{\n  "rules": [],\n}');
    expect(error).toMatch(/^Строка 3, колонка 1:/u);
    expect(validateArchitectureRulesJson('{"rules": [}')).toContain("JSON");
    expect(validateArchitectureRulesJson("   ")).toBe("Содержимое JSON пустое.");
  });

  it("normalizes profile architecturePath: default file omits the override while custom paths persist", () => {
    expect(architecturePathForProfile("")).toBe("");
    expect(architecturePathForProfile("   ")).toBe("");
    expect(architecturePathForProfile("sap-architecture.json")).toBe("");
    expect(architecturePathForProfile("custom/sap-architecture.json")).toBe(
      "custom/sap-architecture.json",
    );

    const defaultPayload = buildAtcProfileSyncPayload(
      profile,
      3,
      { ...DEFAULT_SAP_WORKFLOW_SETTINGS, architectureRulesPath: "sap-architecture.json" },
      "sap-architecture.json",
    );
    expect(defaultPayload.profile).toMatchObject({ architecturePath: "" });

    const customPayload = buildAtcProfileSyncPayload(
      profile,
      3,
      { ...DEFAULT_SAP_WORKFLOW_SETTINGS, architectureRulesPath: "rules/custom.json" },
      "rules/custom.json",
    );
    expect(customPayload.profile).toMatchObject({ architecturePath: "rules/custom.json" });
  });

  it("preserves an existing profile architecturePath when no path override is supplied", () => {
    const payload = buildAtcProfileSyncPayload(
      { ...profile, architecturePath: "legacy/rules.json" },
      4,
      DEFAULT_SAP_WORKFLOW_SETTINGS,
    );
    expect(payload.profile).toMatchObject({ architecturePath: "legacy/rules.json" });
  });

  it("accepts complex architecture rule objects and reports empty or malformed JSON", () => {
    const valid = JSON.stringify({
      version: 1,
      rules: [{ id: "no-direct-select", target: "ZTAB_ORDERS", severity: "warn" }],
    });
    expect(validateArchitectureRulesJson(valid)).toBeNull();
    expect(validateArchitectureRulesJson("")).toBe("Содержимое JSON пустое.");
    expect(validateArchitectureRulesJson('{\n  "rules": [\n    { "id": }\n  ]\n}')).toContain(
      "JSON",
    );
  });
});
