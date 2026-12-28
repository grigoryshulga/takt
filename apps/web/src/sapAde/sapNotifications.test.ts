import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../components/ui/toast";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../hooks/useSettings";
import { createSapNotificationPresenter, SAP_HYDRATE_PR_LIST_LIMIT } from "./sapNotifications";

describe("sapNotifications", () => {
  it("exports hydration limits and suppresses focused info notifications", () => {
    expect(SAP_HYDRATE_PR_LIST_LIMIT).toBe(100);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      inAppNotificationsEnabled: true,
    });
    const registry = AtomRegistry.make();
    const router = {
      state: { matches: [], location: { pathname: "/" } },
      navigate: vi.fn(),
    } as never;
    const addSpy = vi.spyOn(toastManager, "add");
    const presenter = createSapNotificationPresenter(registry, router);

    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true });
    try {
      presenter.present({
        environmentId: EnvironmentId.make("env-1"),
        title: "SAP ADE",
        body: "Info message",
        tone: "info",
      });
      expect(addSpy).not.toHaveBeenCalled();

      presenter.present({
        environmentId: EnvironmentId.make("env-1"),
        workspaceId: "ws-1",
        title: "SAP ADE · Публикация",
        body: "Ожидает публикаций: 1",
        tone: "warning",
        kind: "approval",
      });
      expect(addSpy).toHaveBeenCalledTimes(1);
    } finally {
      presenter.clearPending();
      addSpy.mockRestore();
      __resetClientSettingsPersistenceForTests();
      vi.unstubAllGlobals();
    }
  });
});
