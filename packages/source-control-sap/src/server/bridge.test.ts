import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  getActiveSapPullRequestBridge,
  normalizeSapPrEnvTier,
  normalizeSapPrRepository,
  parseSapPrProfileId,
  registerActiveSapPullRequestBridge,
  sapPrRepositoryForProfile,
  type SapPullRequestBridge,
} from "./bridge.ts";

describe("SAP PR bridge helpers", () => {
  afterEach(() => {
    registerActiveSapPullRequestBridge(null);
  });

  it("registers and clears the active in-process bridge", () => {
    expect(getActiveSapPullRequestBridge()).toBeNull();
    const fakeBridge = {
      getViewer: async () => "DEVUSER",
    } as unknown as SapPullRequestBridge;

    registerActiveSapPullRequestBridge(fakeBridge);
    expect(getActiveSapPullRequestBridge()).toBe(fakeBridge);

    registerActiveSapPullRequestBridge(null);
    expect(getActiveSapPullRequestBridge()).toBeNull();
  });

  it("normalizes SAP PR repository and profile identifiers", () => {
    expect(sapPrRepositoryForProfile("dev-main")).toBe("sap-pr/dev-main");
    expect(sapPrRepositoryForProfile("sap-pr/DEV-MAIN/")).toBe("sap-pr/dev-main");
    expect(normalizeSapPrRepository("/DEV-MAIN/")).toBe("sap-pr/dev-main");
    expect(parseSapPrProfileId("sap-pr/dev-main")).toBe("dev-main");
    expect(parseSapPrProfileId("sap-pr/DEV-MAIN/")).toBe("dev-main");
    expect(parseSapPrProfileId("other/dev-main")).toBeNull();
    expect(parseSapPrProfileId("sap-pr/nested/path")).toBeNull();
  });

  it("normalizes environment tiers strictly to DEV, TEST, or PRD without clients", () => {
    expect(normalizeSapPrEnvTier("DEV")).toBe("DEV");
    expect(normalizeSapPrEnvTier("dev 100")).toBe("DEV");
    expect(normalizeSapPrEnvTier("test")).toBe("TEST");
    expect(normalizeSapPrEnvTier("TST/200")).toBe("TEST");
    expect(normalizeSapPrEnvTier("prd")).toBe("PRD");
    expect(normalizeSapPrEnvTier("production:300")).toBe("PRD");
    expect(normalizeSapPrEnvTier("unknown")).toBe("DEV");
    expect(normalizeSapPrEnvTier(null)).toBe("DEV");
    expect(normalizeSapPrEnvTier(undefined)).toBe("DEV");
  });
});
