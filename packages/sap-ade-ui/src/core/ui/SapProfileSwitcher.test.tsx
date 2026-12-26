import { describe, expect, it } from "vite-plus/test";
import type { SettingsProfile } from "../models";
import { SapRpcError } from "../sapApiClient";
import {
  describeSapBindingError,
  projectProfileChoices,
  remainingUndoMs,
  SAP_PROFILE_UNDO_MS,
  shouldInvalidateUndoOnBinding,
} from "./SapProfileSwitcher";

const prof = (over: Partial<SettingsProfile> = {}): SettingsProfile => ({
  id: "p1",
  label: "ERP DEV",
  system: "DEV",
  client: "100",
  baseUrl: "https://sap.example",
  git: null,
  verification: "verified",
  credentialMode: "stored",
  availableEnvs: ["DEV", "TEST"],
  ...over,
});

describe("SapProfileSwitcher helpers", () => {
  it("projects verified profiles and disambiguates duplicate labels", () => {
    const choices = projectProfileChoices([
      prof({ id: "p1", label: "ERP", system: "SYS1" }),
      prof({ id: "p2", label: "ERP", system: "SYS2" }),
      prof({ id: "p3", label: "ERP", system: "SYS2", verification: "unverified" }),
    ]);
    expect(choices[0]?.disambiguator).toBe("SYS1");
    expect(choices[1]?.disambiguator).toBe("SYS2 / p2");
    expect(choices[2]?.verified).toBe(false);
  });

  it("maps binding hard blocks, read-only errors, undo errors, and unsupported server", () => {
    expect(
      describeSapBindingError(
        new SapRpcError({
          code: "BINDING_PR_ACTIVE",
          message: "",
          httpStatus: 409,
          deterministicRejection: true,
        }),
        "set",
      ),
    ).toMatchObject({
      isHardBlock: true,
      actionKind: "open_pr",
      showNewThread: true,
    });
    expect(
      describeSapBindingError(
        new SapRpcError({
          code: "TEST_READ_ONLY",
          message: "",
          httpStatus: 403,
          deterministicRejection: true,
        }),
        "set",
      ).message,
    ).toContain("TEST");
    expect(
      describeSapBindingError(
        new SapRpcError({
          code: "PRD_READ_ONLY",
          message: "",
          httpStatus: 403,
          deterministicRejection: true,
        }),
        "set",
      ).message,
    ).toContain("PRD");
    expect(
      describeSapBindingError(
        new SapRpcError({
          code: "BINDING_STALE",
          message: "",
          httpStatus: 409,
          deterministicRejection: true,
        }),
        "undo",
      ).shouldRefreshBinding,
    ).toBe(true);
    expect(
      describeSapBindingError(
        new SapRpcError({
          code: "unknown_method",
          message: "",
          httpStatus: 404,
          deterministicRejection: true,
        }),
        "read_binding",
      ).disableWrites,
    ).toBe(true);
  });

  it("enforces monotonic 5s undo deadline and version invalidation", () => {
    const undo = {
      environmentId: "e1",
      threadId: "t1",
      previousProfileId: "p0",
      nextProfileId: "p1",
      nextLabel: "ERP",
      version: 2,
      receivedAtMs: 1_000,
      deadlineMs: 1_000 + SAP_PROFILE_UNDO_MS,
    };
    expect(remainingUndoMs(undo, 5_999)).toBe(1);
    expect(remainingUndoMs(undo, 6_000)).toBe(0);
    expect(
      shouldInvalidateUndoOnBinding(undo, {
        threadId: "t1",
        profileId: "p1",
        mode: "bound",
        source: "manual",
        mixed: false,
        version: 2,
      }),
    ).toBe(false);
    expect(
      shouldInvalidateUndoOnBinding(undo, {
        threadId: "t1",
        profileId: "p1",
        mode: "bound",
        source: "manual",
        mixed: false,
        version: 3,
      }),
    ).toBe(true);
  });
});
