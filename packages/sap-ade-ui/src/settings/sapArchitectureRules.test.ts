import { describe, expect, it } from "vite-plus/test";
import type { SettingsProfile } from "../core/models";
import type { SapSettingsSnapshot } from "../core/sapRpcTypes";
import { DEFAULT_SAP_UI_PREFERENCES, DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import {
  architecturePathForProfile,
  createAtcProfileSyncController,
  resolveEffectiveArchitecturePath,
} from "./atcGatePolicy";
import { computeSapMixedFields, type SapEnvironmentSettingsState } from "./sapSyncModel";

const profileWithPath = (architecturePath?: string): SettingsProfile => ({
  id: "prof-erp-01",
  label: "ERP DEV",
  system: "DEV01",
  client: "100",
  baseUrl: "https://sap-dev.example.invalid",
  git: null,
  verification: "verified",
  credentialMode: "stored",
  defaultEnv: "DEV",
  ...(architecturePath ? { architecturePath } : {}),
});

const snapshotWithProfile = (architecturePath?: string): SapSettingsSnapshot => ({
  defaultGit: null,
  keyringAvailable: true,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: [profileWithPath(architecturePath)],
  revision: 3,
  timeoutSeconds: 45,
});

const environmentState = (
  environmentId: string,
  profilePath?: string,
  workflowPath = "sap-architecture.json",
): SapEnvironmentSettingsState => ({
  environmentId,
  label: environmentId,
  snapshot: snapshotWithProfile(profilePath),
  workflow: { ...DEFAULT_SAP_WORKFLOW_SETTINGS, architectureRulesPath: workflowPath },
  ui: { ...DEFAULT_SAP_UI_PREFERENCES },
  selectedProfileId: "prof-erp-01",
});

describe("sap architecture path resolution", () => {
  it("prefers the profile path over workflow and normalizes empty/default values", () => {
    expect(architecturePathForProfile("sap-architecture.json")).toBe("");
    expect(resolveEffectiveArchitecturePath(undefined, undefined)).toBe("sap-architecture.json");
    expect(resolveEffectiveArchitecturePath("", "rules/workflow.json")).toBe("rules/workflow.json");
    expect(resolveEffectiveArchitecturePath("custom/profile.json", "custom/workflow.json")).toBe(
      "custom/profile.json",
    );
    expect(resolveEffectiveArchitecturePath("sap-architecture.json", "custom/workflow.json")).toBe(
      "custom/workflow.json",
    );
  });

  it("computes Mixed for architectureRules when profile architecturePath differs even with matching workflow", () => {
    const fields = computeSapMixedFields([
      environmentState("dev-host", "custom/dev.json"),
      environmentState("build-node", "custom/build.json"),
    ]);
    expect(fields.architectureRules?.isMixed).toBe(true);
    expect(fields.architectureRules?.entries.map((entry) => entry.displayValue)).toEqual([
      "Вкл (custom/dev.json)",
      "Вкл (custom/build.json)",
    ]);
    expect(
      computeSapMixedFields([
        environmentState("dev-host", "custom/dev.json"),
        environmentState("build-node", "custom/dev.json"),
      ]).architectureRules?.isMixed,
    ).toBe(false);
  });

  it("surfaces profile sync failures through the controller error callback", async () => {
    const failures: Array<{ readonly envId: string; readonly cause: unknown }> = [];
    const controller = createAtcProfileSyncController();
    const failure = new Error("profile storage unavailable");
    await controller.enqueue(
      [
        {
          envId: "dev-host",
          client: {
            request: async () => {
              throw failure;
            },
          },
          snapshot: snapshotWithProfile(),
          profile: profileWithPath("custom/dev.json"),
          workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
          architecturePath: "custom/dev.json",
        },
      ],
      undefined,
      (report) => failures.push(report),
    );
    expect(failures).toEqual([{ envId: "dev-host", cause: failure }]);
  });
});
