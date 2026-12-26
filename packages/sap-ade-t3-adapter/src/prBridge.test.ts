import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import type { SapAdeWorkspacePort } from "./ports/workspaceT3.ts";
import {
  SapPrBridgeError,
  createSapPrBridge,
  createSapPrWorkspaceProfileResolver,
  getActiveSapPrBridge,
  registerActiveSapPrBridge,
} from "./prBridge.ts";
import type { SapAdeProjectSettingsStore } from "./projectSettings.ts";
import type { SapAdePushTopic } from "./protocol.ts";

describe("prBridge", () => {
  it("forwards PR RPCs, enforces ADR-0003 agent ban on human-only mutations, and routes PR events", async () => {
    const calls: string[] = [];
    let emit: ((topic: SapAdePushTopic, payload: Record<string, unknown>) => void) | undefined;
    const bridge = createSapPrBridge({
      goHost: {
        rpcCall: async (method) => {
          calls.push(method);
          return { ok: true, data: { prs: [], ok: true } };
        },
      },
      subscribeTopic: (listener) => {
        emit = listener;
        return () => {
          emit = undefined;
        };
      },
    });

    await bridge.listPrs();
    expect(calls).toEqual(["sap.pr.list"]);

    for (const op of [
      () => bridge.merge({ prId: "1" }, { caller: { surface: "agent" } }),
      () => bridge.reconcile({ prId: "1" }, { caller: { surface: "agent" } }),
      () => bridge.resumeMerge({ prId: "1" }, { caller: { surface: "agent" } }),
      () => bridge.acceptSapState({ prId: "1" }, { caller: { surface: "agent" } }),
    ]) {
      await expect(op()).rejects.toMatchObject({ code: "ADR_0003_HUMAN_APPROVAL_REQUIRED" });
    }
    expect(calls).toEqual(["sap.pr.list"]);

    await bridge.merge({ prId: "1" }, { caller: { surface: "panel" } });
    expect(calls).toContain("sap.pr.merge");

    const received: string[] = [];
    const unsub = bridge.subscribePrEvents((e) => received.push(e.topic));
    emit?.("sap.pr.changed", { prId: "1" });
    emit?.("sap.settings.changed", {});
    unsub();
    expect(received).toEqual(["sap.pr.changed"]);

    registerActiveSapPrBridge(bridge);
    expect(getActiveSapPrBridge()).toBe(bridge);
    registerActiveSapPrBridge(null);
    expect(new SapPrBridgeError("not_found", "missing").code).toBe("not_found");
  });

  it("resolves workspace profiles from projectSettings, bindings summary, and thread bindings", async () => {
    const resolver = createSapPrWorkspaceProfileResolver({
      goHost: {
        rpcCall: async (method) =>
          method === "sap.settings"
            ? { ok: true, data: { profiles: [{ id: "prof-dev" }, { id: "prof-alt" }] } }
            : method === "sap.bindings.summary"
              ? { ok: true, data: { "/repo/wt": { workspaceId: "wt:1", profileId: "prof-alt" } } }
              : { ok: true, data: {} },
      },
      projectSettings: {
        get: () => ({ defaultProfileId: "prof-dev" }),
      } as unknown as SapAdeProjectSettingsStore,
      workspace: {
        listWorkspaces: async () => ({
          workspaces: [{ id: "wt:1", projectId: "p1", path: "/repo/wt" }],
          truncated: false,
        }),
      } as unknown as SapAdeWorkspacePort,
      host: { listActiveThreads: () => Effect.succeed([]) } as unknown as SapAdeHostServicesShape,
    });
    const profiles = await resolver({ projectId: "p1", workspaceRoot: "/repo" });
    expect(profiles.map((p) => p.profileId)).toEqual(["prof-dev", "prof-alt"]);
  });
});
