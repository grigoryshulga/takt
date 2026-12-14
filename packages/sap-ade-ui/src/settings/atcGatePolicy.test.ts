import { describe, expect, it } from "vite-plus/test";

import type { SettingsProfile } from "../core/models";
import type { SapSettingsSnapshot } from "../core/sapRpcTypes";
import { DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import {
  applyAtcActionChange,
  applyAtcThresholdChange,
  atcGateCanonicalKey,
  createAtcProfileSyncController,
  formatAtcGatePolicyLabel,
} from "./atcGatePolicy";

describe("atcGatePolicy (UI)", () => {
  it("preserves remembered action when toggling threshold Off -> P2 -> Warn", () => {
    const start = {
      atcGateThreshold: "p1" as const,
      atcGateAction: "block" as const,
      atcGateMode: "block" as const,
    };

    const turnedOff = applyAtcThresholdChange(start, "off");
    expect(turnedOff).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });

    const restored = applyAtcThresholdChange(turnedOff, "p2");
    expect(restored).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });

    const switchedToWarn = applyAtcActionChange(restored, "warn");
    expect(switchedToWarn).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("formats policy labels cleanly for Mixed indicator and summaries", () => {
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "off", atcGateAction: "block" })).toBe(
      "Выкл",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p1", atcGateAction: "block" })).toBe(
      "P1 · Блок",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p2", atcGateAction: "warn" })).toBe(
      "P2 · Предупреждение",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p3", atcGateAction: "block" })).toBe(
      "P3 · Блок",
    );
  });

  it("computes canonical keys that ignore hidden action when off and distinguish P1 vs P2 when active", () => {
    const offWarn = atcGateCanonicalKey({
      atcGateThreshold: "off",
      atcGateAction: "warn",
      atcGateMode: "off",
      atcCheckVariant: "DEFAULT",
    });
    const offBlock = atcGateCanonicalKey({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
      atcCheckVariant: "DEFAULT",
    });
    expect(offWarn).toBe("off\0DEFAULT");
    expect(offBlock).toBe(offWarn);

    const p1Block = atcGateCanonicalKey({
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcGateMode: "block",
      atcCheckVariant: "DEFAULT",
    });
    const p2Block = atcGateCanonicalKey({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
      atcCheckVariant: "DEFAULT",
    });
    expect(p1Block).toBe("p1\0block\0DEFAULT");
    expect(p2Block).toBe("p2\0block\0DEFAULT");
    expect(p1Block).not.toBe(p2Block);
  });

  it("serializes rapid Go profile ATC sync calls and advances optimistic revision", async () => {
    const sentRevisions: number[] = [];
    const receivedSnapshots: number[] = [];
    let currentRev = 5;

    const fakeClient = {
      request: async (_method: string, params: unknown) => {
        const req = params as { revision: number };
        sentRevisions.push(req.revision);
        currentRev = req.revision + 1;
        return {
          revision: currentRev,
          timeoutSeconds: 45,
          profiles: [],
          projects: [],
          keyringAvailable: true,
          projectsTruncated: false,
          defaultGit: null,
          legacyCount: 0,
          legacyError: null,
        } satisfies SapSettingsSnapshot;
      },
    };

    const profile: SettingsProfile = {
      id: "prof-erp",
      label: "ERP DEV",
      system: "DEV01",
      client: "100",
      baseUrl: "https://sap-dev.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "stored",
      defaultEnv: "DEV",
    };

    const initialSnapshot: SapSettingsSnapshot = {
      revision: 5,
      timeoutSeconds: 45,
      profiles: [profile],
      projects: [],
      keyringAvailable: true,
      projectsTruncated: false,
      defaultGit: null,
      legacyCount: 0,
      legacyError: null,
    };

    const controller = createAtcProfileSyncController();
    const first = controller.enqueue(
      [
        {
          envId: "local",
          client: fakeClient as never,
          snapshot: initialSnapshot,
          profile,
          workflow: {
            ...DEFAULT_SAP_WORKFLOW_SETTINGS,
            atcGateThreshold: "p2",
            atcGateAction: "warn",
            atcGateMode: "warn",
          },
        },
      ],
      (_envId, snap) => receivedSnapshots.push(snap.revision),
    );
    const second = controller.enqueue(
      [
        {
          envId: "local",
          client: fakeClient as never,
          snapshot: initialSnapshot,
          profile,
          workflow: {
            ...DEFAULT_SAP_WORKFLOW_SETTINGS,
            atcGateThreshold: "p3",
            atcGateAction: "block",
            atcGateMode: "block",
          },
        },
      ],
      (_envId, snap) => receivedSnapshots.push(snap.revision),
    );

    await Promise.all([first, second]);
    expect(sentRevisions).toEqual([5, 6]);
    expect(receivedSnapshots).toEqual([6, 7]);
  });
});
