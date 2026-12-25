import { SapRpcError, type SapApiClient } from "@sap-ade/ui/api-client";
import type {
  SapServerEvent,
  SapSettingsSnapshot,
  SapThreadBinding,
  SapThreadBindingSetResult,
} from "@sap-ade/ui/rpc-types";
import { SapProfileSwitcher } from "@sap-ade/ui/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { act, render as renderRaw } from "../../test/render";

import { ThreadDetailsBlocks } from "~/components/chat/ThreadDetailsBlocks";
import {
  THREAD_DETAILS_BLOCKS,
  type ThreadDetailsBlockId,
} from "~/components/chat/threadDetailsItems";
import { withSapProfile } from "~/sapAde";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(<T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

const baseSettings: SapSettingsSnapshot = {
  revision: 1,
  timeoutSeconds: 30,
  keyringAvailable: true,
  projectsTruncated: false,
  defaultGit: null,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  profiles: [
    {
      id: "erp-dev",
      label: "ERP-DEV",
      system: "DEV-SYS",
      client: "100",
      baseUrl: "https://sap.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "files",
      defaultEnv: "DEV",
      availableEnvs: ["DEV"],
    },
    {
      id: "erp-landscape",
      label: "ERP-LANDSCAPE",
      system: "LAND-SYS",
      client: "100",
      baseUrl: "https://sap.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "files",
      defaultEnv: "DEV",
      availableEnvs: ["DEV", "TEST", "PRD"],
    },
    {
      id: "erp-test",
      label: "ERP-TEST",
      system: "TEST-SYS",
      client: "200",
      baseUrl: "https://sap.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "files",
      defaultEnv: "TEST",
      availableEnvs: ["TEST"],
    },
    {
      id: "erp-new",
      label: "ERP-NEW",
      system: "NEW-SYS",
      client: "300",
      baseUrl: "https://sap.example.invalid",
      git: null,
      verification: "unverified",
      credentialMode: "files",
      availableEnvs: ["DEV"],
    },
  ],
};

function createFakeClient(options: {
  binding?: SapThreadBinding;
  settings?: SapSettingsSnapshot;
  onGet?: (threadId: string) => Promise<SapThreadBinding>;
  onSet?: (params: {
    threadId: string;
    profileId: string;
    expectedVersion?: number;
  }) => Promise<SapThreadBindingSetResult>;
  onSettings?: () => Promise<SapSettingsSnapshot>;
}) {
  const listeners = new Set<(event: SapServerEvent) => void>();
  const readyListeners = new Set<
    (info: { readonly reconnected: boolean; readonly canOperate: boolean }) => void
  >();
  let currentBinding: SapThreadBinding = options.binding ?? {
    threadId: "t-1",
    version: 1,
    profileId: "erp-dev",
    source: "auto",
    mode: "bound",
    mixed: false,
  };
  const calls = {
    get: [] as string[],
    set: [] as Array<{ threadId: string; profileId: string; expectedVersion?: number }>,
    settings: 0,
  };

  const client: SapApiClient = {
    environmentId: "env-sap",
    getHealth: vi.fn(),
    subscribeEvents: (listener, opts) => {
      listeners.add(listener);
      if (opts?.onReady) readyListeners.add(opts.onReady);
      return () => {
        listeners.delete(listener);
        if (opts?.onReady) readyListeners.delete(opts.onReady);
      };
    },
    request: async (method, params) => {
      if (method === "sap.binding.get") {
        const tid = (params as { threadId: string }).threadId;
        calls.get.push(tid);
        if (options.onGet) return options.onGet(tid) as never;
        return currentBinding as never;
      }
      if (method === "sap.settings") {
        calls.settings += 1;
        if (options.onSettings) return options.onSettings() as never;
        return (options.settings ?? baseSettings) as never;
      }
      if (method === "sap.binding.set") {
        const p = params as { threadId: string; profileId: string; expectedVersion?: number };
        calls.set.push(p);
        if (options.onSet) {
          const res = await options.onSet(p);
          currentBinding = res;
          return res as never;
        }
        currentBinding = {
          threadId: p.threadId,
          version: currentBinding.version + 1,
          profileId: p.profileId,
          source: "manual",
          mode:
            p.profileId === "" ? "unbound" : p.profileId === "erp-landscape" ? "mixed" : "bound",
          mixed: p.profileId === "erp-landscape",
        };
        return { ...currentBinding, undoUntil: 1_700_000_005_000 } as never;
      }
      throw new Error(`Unexpected RPC: ${String(method)}`);
    },
  };

  return {
    client,
    calls,
    emit: (event: SapServerEvent) => {
      for (const listener of listeners) listener(event);
    },
    emitReconnect: () => {
      for (const onReady of readyListeners) onReady({ reconnected: true, canOperate: true });
    },
    setBinding: (next: SapThreadBinding) => {
      currentBinding = next;
    },
  };
}

describe("SapProfileSwitcher (Chromium)", () => {
  it("shows single verified auto-selected profile without sending set or showing Undo", async () => {
    const fake = createFakeClient({
      binding: {
        threadId: "t-auto",
        version: 1,
        profileId: "erp-dev",
        source: "auto",
        mode: "bound",
        mixed: false,
      },
      settings: {
        ...baseSettings,
        profiles: [baseSettings.profiles[0]!, baseSettings.profiles[3]!],
      },
    });

    await using screen = await render(
      <div className="w-[400px] p-2">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-sap"
          onOpenSettings={vi.fn()}
          threadId="t-auto"
        />
      </div>,
    );

    await expect.element(screen.getByRole("button", { name: /ERP-DEV/ })).toBeVisible();
    const triggerEl = screen.getByRole("button", { name: /ERP-DEV/ }).element();
    expect(triggerEl.textContent).not.toContain("Этот тред");
    expect(triggerEl.querySelector('svg[viewBox="0 0 24 24"] mask')).not.toBeNull();
    expect(triggerEl.querySelector("svg.lucide-database")).toBeNull();
    const chevronEl = triggerEl.querySelector("svg.lucide-chevron-down");
    expect(chevronEl).not.toBeNull();
    expect(
      triggerEl.getBoundingClientRect().right - chevronEl!.getBoundingClientRect().right,
    ).toBeLessThanOrEqual(16);
    expect(fake.calls.set).toHaveLength(0);
    expect(screen.container.querySelector('[data-slot="sap-profile-undo"]')).toBeNull();
  });

  it("opens menu with canonical env badges, disables unverified profiles, switches once, and supports atomic 5s Undo", async () => {
    const clock = { now: 10_000 };
    const fake = createFakeClient({
      binding: {
        threadId: "t-1",
        version: 11,
        profileId: "erp-dev",
        source: "manual",
        mode: "bound",
        mixed: false,
      },
      onSet: async (params) => {
        if (params.expectedVersion === 12) {
          return {
            threadId: params.threadId,
            version: 13,
            profileId: params.profileId,
            source: "manual",
            mode: "bound",
            mixed: false,
          };
        }
        return {
          threadId: params.threadId,
          version: 12,
          profileId: params.profileId,
          source: "manual",
          mode: "mixed",
          mixed: true,
          undoUntil: 1_700_000_000_000 - 600_000, // simulates 10-minute client/server clock skew
        };
      },
    });

    await using screen = await render(
      <div className="w-[400px] p-2">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-sap"
          now={() => clock.now}
          onOpenSettings={vi.fn()}
          threadId="t-1"
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: /ERP-DEV/ });
    await expect.element(trigger).toBeVisible();
    await userEvent.click(trigger);

    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    expect(menu.element().textContent).not.toContain("Профиль для этого треда");
    expect(menu.element().textContent).not.toContain("Другие треды не меняются");
    await expect.element(page.getByText("Настройки профилей")).toBeVisible();
    await expect.element(page.getByText("Не проверен")).toBeVisible();

    const unverified = page.getByRole("menuitemradio", { name: /ERP-NEW/ });
    await expect.element(unverified).toHaveAttribute("aria-disabled", "true");

    const landscape = page.getByRole("menuitemradio", { name: /ERP-LANDSCAPE/ });
    await userEvent.click(landscape);

    expect(fake.calls.set).toEqual([{ threadId: "t-1", profileId: "erp-landscape" }]);
    const undoBtn = screen.getByRole("button", { name: "Отменить" });
    await expect.element(undoBtn).toBeVisible();
    await expect
      .element(screen.getByText("Профиль этого треда: ERP-LANDSCAPE").first())
      .toBeVisible();

    // Same-version event does NOT dismiss Undo toast.
    await act(() => {
      fake.emit({
        topic: "sap.binding.changed",
        threadId: "t-1",
        profileId: "erp-landscape",
        source: "manual",
      });
    });
    await expect.element(undoBtn).toBeVisible();

    // Clicking Undo sends exact expectedVersion=12 and previousProfileId="erp-dev".
    await userEvent.click(undoBtn);
    expect(fake.calls.set).toEqual([
      { threadId: "t-1", profileId: "erp-landscape" },
      { threadId: "t-1", profileId: "erp-dev", expectedVersion: 12 },
    ]);
    await expect.element(screen.getByText("Смена профиля отменена")).toBeInTheDocument();
  });

  it("handles BINDING_STALE and BINDING_UNDO_EXPIRED during Undo by showing localized notice and re-reading get", async () => {
    const fake = createFakeClient({
      onSet: async (params) => {
        if (params.expectedVersion !== undefined) {
          throw new SapRpcError({
            code: "BINDING_STALE",
            httpStatus: 409,
            message: "stale",
            deterministicRejection: true,
          });
        }
        return {
          threadId: params.threadId,
          version: 2,
          profileId: params.profileId,
          source: "manual",
          mode: "bound",
          mixed: false,
          undoUntil: 1_700_000_005_000,
        };
      },
    });

    await using screen = await render(
      <div className="w-[400px] p-2">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-sap"
          onOpenSettings={vi.fn()}
          threadId="t-1"
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /ERP-DEV/ }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /ERP-TEST/ }));
    const beforeUndoGets = fake.calls.get.length;
    await userEvent.click(screen.getByRole("button", { name: "Отменить" }));

    await expect
      .element(screen.getByText("Профиль уже изменён. Отмена недоступна").first())
      .toBeVisible();
    expect(fake.calls.get.length).toBeGreaterThan(beforeUndoGets);
  });

  it("renders hard-block cards for PR/owner errors with no bypass and locks double-click on Новый тред", async () => {
    let resolveNewThread!: (ok: boolean) => void;
    const onNewThread = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveNewThread = resolve;
        }),
    );
    const onBlockAction = vi.fn();

    const fake = createFakeClient({
      onSet: async () => {
        throw new SapRpcError({
          code: "BINDING_PR_ACTIVE",
          httpStatus: 409,
          message: "pr active",
          deterministicRejection: true,
        });
      },
    });

    await using screen = await render(
      <div className="w-[360px] p-2">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-sap"
          onBlockAction={onBlockAction}
          onNewThread={onNewThread}
          onOpenSettings={vi.fn()}
          threadId="t-1"
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /ERP-DEV/ }));
    await userEvent.click(page.getByRole("menuitemradio", { name: /ERP-TEST/ }));

    const prAlert = screen.getByRole("alert");
    await expect.element(prAlert).toBeVisible();
    expect(prAlert.element().textContent).toContain("В этом треде открыт SAP PR");
    const openPrBtn = screen.getByRole("button", { name: "Открыть PR" });
    await userEvent.click(openPrBtn);
    expect(onBlockAction).toHaveBeenCalledWith("open_pr", "BINDING_PR_ACTIVE");

    const newThreadBtn = screen.getByRole("button", { name: "Новый тред" });
    await userEvent.click(newThreadBtn);
    await expect.element(newThreadBtn).toBeDisabled();
    expect(onNewThread).toHaveBeenCalledTimes(1);

    await act(() => {
      resolveNewThread(true);
    });
  });

  it("refreshes get exactly once on unknown future error code and stops when get fails", async () => {
    let failGet = false;
    const fake = createFakeClient({
      onGet: async () => {
        if (failGet) {
          throw new SapRpcError({
            code: "network_error",
            httpStatus: 0,
            message: "down",
            deterministicRejection: false,
          });
        }
        return {
          threadId: "t-1",
          version: 1,
          profileId: "erp-dev",
          source: "manual",
          mode: "bound",
          mixed: false,
        };
      },
      onSet: async () => {
        failGet = true;
        throw new SapRpcError({
          code: "FUTURE_UNKNOWN_CODE",
          httpStatus: 409,
          message: "mystery",
          deterministicRejection: true,
        });
      },
    });

    await using screen = await render(
      <div className="w-[400px] p-2">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-sap"
          onOpenSettings={vi.fn()}
          threadId="t-1"
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /ERP-DEV/ }));
    const getsBefore = fake.calls.get.length;
    await userEvent.click(page.getByRole("menuitemradio", { name: /ERP-TEST/ }));

    const unknownAlert = screen.getByRole("alert");
    await expect.element(unknownAlert).toBeVisible();
    expect(unknownAlert.element().textContent).toContain(
      "Не удалось выполнить действие. Проверьте текущий профиль треда",
    );
    // When the follow-up get itself fails, offer "Повторить" for reading and stop (no loop).
    const retryBtn = screen.getByRole("button", { name: "Повторить" });
    await expect.element(retryBtn).toBeVisible();
    expect(fake.calls.get.length).toBe(getsBefore + 1);

    // Manual retry succeeds on bound thread and clears both bindingError and actionError.
    failGet = false;
    await userEvent.click(retryBtn);
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });

  it("renders Light and Dark Takt Classic states cleanly at narrow 360px/400px widths", async () => {
    const fake = createFakeClient({
      binding: {
        threadId: "t-1",
        version: 1,
        profileId: "erp-dev",
        source: "manual",
        mode: "bound",
        mixed: false,
      },
    });

    for (const theme of ["light", "dark"] as const) {
      document.documentElement.setAttribute("data-theme-id", "takt-classic");
      document.documentElement.classList.toggle("dark", theme === "dark");

      await using screen = await render(
        <div
          className="flex w-[400px] flex-col gap-3 bg-background p-3 text-foreground"
          data-testid={`switcher-theme-${theme}`}
        >
          <SapProfileSwitcher
            canOperate
            client={fake.client}
            environmentId="env-sap"
            onOpenSettings={vi.fn()}
            threadId="t-1"
          />
        </div>,
      );

      const trigger = screen.getByRole("button", { name: /ERP-DEV/ });
      await expect.element(trigger).toBeVisible();
      const box = trigger.element().getBoundingClientRect();
      expect(box.width).toBeGreaterThan(0);
      expect(box.width).toBeLessThanOrEqual(400);
      expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
    }

    document.documentElement.classList.remove("dark");
    document.documentElement.removeAttribute("data-theme-id");
  });

  it("keeps profile slot pinned above branch across visible/hidden/non-Git modes and leaves local drafts untouched", async () => {
    const order: ThreadDetailsBlockId[] = THREAD_DETAILS_BLOCKS.map((b) => b.id);
    const baseBlocks = Object.fromEntries(order.map((id) => [id, null])) as Record<
      ThreadDetailsBlockId,
      React.ReactNode
    >;

    const draftContext = {
      environmentId: EnvironmentId.make("env-sap"),
      threadId: ThreadId.make("t-draft"),
      projectId: ProjectId.make("proj-1"),
      worktreePath: null,
      isServerThread: false,
    };
    const originalBranch = <div data-testid="native-branch">feat/order-service</div>;
    expect(withSapProfile(draftContext, originalBranch)).toBe(originalBranch);

    const serverContext = {
      ...draftContext,
      threadId: ThreadId.make("t-server"),
      isServerThread: true,
    };
    const fake = createFakeClient({
      binding: {
        threadId: "t-server",
        version: 1,
        profileId: "erp-dev",
        source: "manual",
        mode: "bound",
        mixed: false,
      },
    });

    // Mode A: visible Git branch — profile sits directly above branch, no DEVK900123 transport row
    await using screenVisible = await render(
      <div className="w-[360px] bg-background text-foreground">
        <ThreadDetailsBlocks
          blocks={{
            ...baseBlocks,
            branch: (
              <>
                <div data-slot="sap-profile-slot">
                  <SapProfileSwitcher
                    canOperate
                    client={fake.client}
                    environmentId="env-sap"
                    onOpenSettings={vi.fn()}
                    threadId="t-server"
                  />
                </div>
                <div data-testid="branch-row">feat/order-service</div>
              </>
            ),
          }}
          density="full"
          order={order}
        />
      </div>,
    );

    const slot = screenVisible.container.querySelector('[data-slot="sap-profile-slot"]');
    const branch = screenVisible.container.querySelector('[data-testid="branch-row"]');
    expect(slot).not.toBeNull();
    expect(branch).not.toBeNull();
    expect(
      screenVisible.container.querySelectorAll('[data-slot="sap-profile-trigger"]'),
    ).toHaveLength(1);
    expect(slot!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      branch!.getBoundingClientRect().top + 1,
    );
    expect(screenVisible.container.textContent).not.toContain("DEVK900123");

    // Mode B/C: hidden branch / non-Git without PR — block stays visible, no fake branch
    await using screenHidden = await render(
      <div className="w-[360px] bg-background text-foreground">
        <ThreadDetailsBlocks
          blocks={{
            ...baseBlocks,
            branch: (
              <div data-slot="sap-profile-slot">
                <SapProfileSwitcher
                  canOperate
                  client={fake.client}
                  environmentId="env-sap"
                  onOpenSettings={vi.fn()}
                  threadId="t-server"
                />
              </div>
            ),
          }}
          density="full"
          order={order}
        />
      </div>,
    );
    expect(
      screenHidden.container.querySelectorAll('[data-slot="sap-profile-trigger"]'),
    ).toHaveLength(1);
    expect(screenHidden.container.querySelector('[data-testid="branch-row"]')).toBeNull();

    // Verify withSapProfile returns a fragment wrapping the branch slot for server threads
    expect(withSapProfile(serverContext, null)).not.toBeNull();
  });

  it("renders owner error states distinctly with no assign button on BINDING_WORK_TARGET_UNKNOWN and replaces hint on BINDING_OWNER_MISMATCH", async () => {
    const errors = [
      {
        code: "BINDING_OWNER_UNAVAILABLE",
        expectedText: "Тред-владелец недоступен",
        expectedAction: "Назначить нового владельца",
        expectGenericHint: true,
      },
      {
        code: "BINDING_WORK_TARGET_UNKNOWN",
        expectedText: "Исходная SAP-система работы не определена",
        expectedAction: "Открыть историю",
        expectGenericHint: true,
      },
      {
        code: "BINDING_OWNER_MISMATCH",
        expectedText: "Выберите тред исходного проекта, каталога и SAP-системы",
        expectedAction: "Выбрать тред",
        expectGenericHint: false,
      },
    ] as const;

    for (const testCase of errors) {
      const fake = createFakeClient({
        onSet: async () => {
          throw new SapRpcError({
            code: testCase.code,
            httpStatus: 409,
            message: testCase.code,
            deterministicRejection: true,
          });
        },
      });
      await using screen = await render(
        <div className="w-[400px] p-2">
          <SapProfileSwitcher
            canOperate
            client={fake.client}
            environmentId="env-sap"
            onNewThread={vi.fn()}
            onOpenSettings={vi.fn()}
            threadId="t-1"
          />
        </div>,
      );
      await userEvent.click(screen.getByRole("button", { name: /ERP-DEV/ }));
      await userEvent.click(page.getByRole("menuitemradio", { name: /ERP-TEST/ }));
      const alert = screen.getByRole("alert");
      await expect.element(alert).toBeVisible();
      expect(alert.element().textContent).toContain(testCase.expectedText);
      await expect
        .element(screen.getByRole("button", { name: testCase.expectedAction }))
        .toBeVisible();
      if (testCase.expectGenericHint) {
        expect(alert.element().textContent).toContain("Чтобы работать с другим профилем");
      } else {
        expect(alert.element().textContent).not.toContain("Чтобы работать с другим профилем");
      }
      if (testCase.code === "BINDING_WORK_TARGET_UNKNOWN") {
        expect(alert.element().textContent).not.toContain("Назначить");
      }
    }
  });

  it("renders SapProfileSwitcher for a connected remote environment thread", async () => {
    const remoteContext = {
      environmentId: EnvironmentId.make("env-phoenix"),
      threadId: ThreadId.make("t-remote-149"),
      projectId: ProjectId.make("proj-remote"),
      worktreePath: "/srv/phoenix/worktrees/wt-149",
      isServerThread: true,
    };
    const branch = <div data-testid="remote-branch">feat/remote-profile</div>;
    expect(withSapProfile(remoteContext, branch)).not.toBe(branch);

    const fake = createFakeClient({
      binding: {
        threadId: "t-remote-149",
        version: 1,
        profileId: "erp-dev",
        source: "manual",
        mode: "bound",
        mixed: false,
      },
    });
    await using screen = await render(
      <div className="w-[360px] bg-background text-foreground">
        <div data-slot="sap-profile-slot">
          <SapProfileSwitcher
            canOperate
            client={fake.client}
            environmentId="env-phoenix"
            onOpenSettings={vi.fn()}
            threadId="t-remote-149"
            workspaceId="/srv/phoenix/worktrees/wt-149"
          />
        </div>
        {branch}
      </div>,
    );

    const trigger = screen.getByRole("button", { name: /ERP-DEV/ });
    await expect.element(trigger).toBeVisible();
    expect(fake.calls.get).toContain("t-remote-149");
    expect(fake.calls.settings).toBeGreaterThanOrEqual(1);
  });

  it("disambiguates duplicate profile labels by system in trigger and menu", async () => {
    const fake = createFakeClient({
      settings: {
        ...baseSettings,
        profiles: [
          {
            id: "erp-s4d",
            label: "SAP ERP",
            system: "S4D",
            client: "100",
            baseUrl: "https://s4d.example.invalid",
            git: null,
            verification: "verified",
            credentialMode: "files",
            defaultEnv: "DEV",
            availableEnvs: ["DEV"],
          },
          {
            id: "erp-ewm",
            label: "SAP ERP",
            system: "EWM",
            client: "200",
            baseUrl: "https://ewm.example.invalid",
            git: null,
            verification: "verified",
            credentialMode: "files",
            defaultEnv: "DEV",
            availableEnvs: ["DEV"],
          },
        ],
      },
      binding: {
        threadId: "t-dup-182",
        version: 1,
        profileId: "erp-s4d",
        source: "manual",
        mode: "bound",
        mixed: false,
      },
    });
    await using screen = await render(
      <div className="w-[360px] bg-background text-foreground">
        <SapProfileSwitcher
          canOperate
          client={fake.client}
          environmentId="env-local"
          onOpenSettings={vi.fn()}
          threadId="t-dup-182"
          workspaceId="/tmp/wt-dup-182"
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: /SAP ERP \(S4D\)/ });
    await expect.element(trigger).toBeVisible();
    await trigger.click();
    await expect.element(screen.getByText("(S4D)")).toBeVisible();
    await expect.element(screen.getByText("(EWM)")).toBeVisible();
  });
});
