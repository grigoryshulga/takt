import { SapSettingsPage } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw, stubGlobal } from "../../test/render";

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

const DEFAULT_SAP_WORKFLOW_SETTINGS = {
  atcGateMode: "block" as const,
  atcGateThreshold: "p1" as const,
  atcGateAction: "block" as const,
  atcCheckVariant: "DEFAULT",
  architectureRulesEnabled: true,
  architectureRulesPath: "sap-architecture.json",
  abapUnitGateMode: "warn" as const,
  autoGroupEnabled: true,
  autoGroupMode: "jira_cts" as const,
  autoSettleTrigger: "after_test" as const,
  autoSettleAction: "settle" as const,
  agentSyncEnabled: true,
  concurrentEditMode: "pause_warn" as const,
};

const DEFAULT_SAP_UI_PREFERENCES = {
  diffLayout: "unified" as const,
  se16RowLimit: 100 as const,
  collapsePublicationSteps: true,
};

class SilentWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly readyState = SilentWebSocket.OPEN;
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

const sampleProfiles = [
  {
    id: "prof-erp",
    label: "SAP ERP",
    system: "ERP",
    client: "100",
    baseUrl: "https://sap-dev.internal.example:44300",
    git: { projectId: "proj-erp", baseBranch: "main" },
    verification: "verified" as const,
    credentialMode: "stored" as const,
    environments: {
      DEV: {
        env: "DEV" as const,
        system: "ERP-DEV",
        client: "100",
        baseUrl: "https://sap-dev.internal.example:44300",
        user: "ABAP_DEV",
        enabled: true,
        accessMode: "read-write" as const,
        writable: true,
        credentialMode: "stored" as const,
        capabilities: {
          st22Dumps: true,
          stmsStatus: true,
          se16Read: true,
          readSource: true,
        },
      },
      TEST: {
        env: "TEST" as const,
        system: "ERP-TEST",
        client: "200",
        baseUrl: "https://sap-test.internal.example:44300",
        user: "ABAP_TEST",
        enabled: true,
        accessMode: "read-only" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: {
          st22Dumps: true,
          stmsStatus: true,
          se16Read: true,
          readSource: true,
        },
      },
      PRD: {
        env: "PRD" as const,
        system: "ERP-PRD",
        client: "300",
        baseUrl: "https://sap-prd.internal.example:44300",
        user: "ABAP_RO",
        enabled: true,
        accessMode: "restricted" as const,
        writable: false,
        credentialMode: "stored" as const,
        capabilities: {
          st22Dumps: true,
          stmsStatus: false,
          se16Read: true,
          readSource: true,
        },
      },
    },
  },
  {
    id: "prof-ewm",
    label: "SAP EWM",
    system: "Warehouse",
    client: "100",
    baseUrl: "https://sap-ewm.internal.example:44300",
    git: null,
    verification: "unverified" as const,
    credentialMode: "stored" as const,
  },
];

const snapshot = {
  revision: 3,
  timeoutSeconds: 45,
  agentMcp: true,
  keyringAvailable: true,
  defaultGit: { projectId: "proj-erp", baseBranch: "main" },
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: sampleProfiles,
  protection: { backend: "safeStorage" as const, protected: true },
};

const initialEnvironmentStates = [
  {
    environmentId: "env-1",
    label: "Локальная машина",
    isLocal: true,
    online: true,
    kind: "local" as const,
    snapshot,
    workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
    ui: DEFAULT_SAP_UI_PREFERENCES,
    selectedProfileId: "prof-erp",
  },
];

function stubSettingsBackend(options?: { readonly failTestEnv?: string }) {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  let currentSnapshot = snapshot;
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/api/sap-ade/")) {
      return new Response(JSON.stringify({}), { status: 404 });
    }
    if (url.endsWith("/api/sap-ade/health")) {
      return new Response(
        JSON.stringify({
          ok: true,
          enabled: true,
          version: "1.4.0",
          canOperate: true,
          secretProtection: { backend: "safeStorage", protected: true },
          goSidecar: { available: true, executable: "sap-ade" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const method = url.split("/api/sap-ade/rpc/").at(-1) ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as { params?: Record<string, unknown> };
    const params = body.params ?? {};
    calls.push({ method, params });
    if (method === "sap.settings") {
      return new Response(JSON.stringify({ ok: true, data: currentSnapshot }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "sap.projectSettings.get" || method === "sap.projectSettings.set") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            projectId: "__global__",
            workspaceRoot: null,
            isSapRepository: true,
            defaultProfileId: "prof-erp",
            autoAttachWorktrees: false,
            workflow: DEFAULT_SAP_WORKFLOW_SETTINGS,
            ui: DEFAULT_SAP_UI_PREFERENCES,
            updatedAt: null,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.atc.variants") {
      return new Response(
        JSON.stringify({
          ok: true,
          data: { variants: [{ name: "DEFAULT", isDefault: true }], defaultVariant: "DEFAULT" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (method === "sap.settingsTest") {
      if (options?.failTestEnv && params.env === options.failTestEnv) {
        return new Response(
          JSON.stringify({
            ok: false,
            code: "connection_failed",
            error: "ECONNREFUSED https://sap-dev.internal.example:44300",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, data: { connected: true, user: "ABAP_DEV" } }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (method === "sap.settingsSaveProfile") {
      const incoming = params.profile as Record<string, unknown> | undefined;
      currentSnapshot = {
        ...currentSnapshot,
        revision: Number(params.revision ?? currentSnapshot.revision) + 1,
        profiles: currentSnapshot.profiles.map((item) =>
          item.id === incoming?.id
            ? { ...item, label: String(incoming?.label ?? item.label) }
            : item,
        ),
      };
      return new Response(JSON.stringify({ ok: true, data: currentSnapshot }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, data: snapshot }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { calls, fetchStub };
}

describe("SAP settings sections S1-S5 browser behavior", () => {
  it("renders simplified profile detail at 390px in Dark mode with expandable TEST, replace/cancel secret, zero legacy controls, and zero overflow", async () => {
    await page.viewport(390, 844);
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.add("dark");
    const backend = stubSettingsBackend();
    const onNavigateSection = vi.fn();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[390px] max-w-[390px] overflow-x-auto bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            onNavigateSection={onNavigateSection}
            profileId="prof-erp"
            section="landscape"
          />
        </div>,
      );

      await expect.element(screen.getByRole("heading", { name: "SAP ERP" })).toBeVisible();
      expect(screen.container.querySelectorAll('[data-slot="sap-secret-masked"]').length).toBe(2);
      expect(screen.container.querySelector('[data-slot="sap-contour-tools"]')).toBeNull();
      expect(screen.container.textContent).not.toContain("Файлы реквизитов");
      expect(screen.container.textContent).not.toContain("Хранилище");
      expect(screen.container.textContent).not.toContain("Проверить подключение");

      // Expand TEST contour
      await userEvent.click(screen.getByRole("button", { name: "Развернуть контур TEST" }));
      await expect.element(screen.getByLabelText("URL системы TEST")).toBeVisible();

      // Toggle Replace -> Cancel secret input on DEV
      await userEvent.click(screen.getByRole("button", { name: "Заменить" }).first());
      await expect.element(screen.getByLabelText("Пароль DEV")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
      expect(screen.container.querySelectorAll('[data-slot="sap-secret-masked"]').length).toBe(3);

      // Editing username while password is masked unlocks replace mode; Cancel restores username and mask
      const devUserInput = screen.getByLabelText("Пользователь DEV");
      await userEvent.fill(devUserInput, "OTHER_USER");
      await expect.element(screen.getByLabelText("Пароль DEV")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
      await expect.element(devUserInput).toHaveValue("ABAP_DEV");
      expect(screen.container.querySelectorAll('[data-slot="sap-secret-masked"]').length).toBe(3);

      const wrapper = screen.container.firstElementChild as HTMLElement;
      expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth + 1);

      // Back button returns to profile list
      await userEvent.click(screen.getByRole("button", { name: /Профили и ландшафт/ }));
      expect(onNavigateSection).toHaveBeenCalledWith("landscape", undefined);
    } finally {
      backend.fetchStub[Symbol.dispose]();
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    }
  });

  it("saves profile metadata from collapsed Advanced section via unified header Save and shows retry on contour test error", async () => {
    await page.viewport(1440, 900);
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    const backend = stubSettingsBackend({ failTestEnv: "DEV" });
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[1440px] max-w-[1440px] bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            profileId="prof-erp"
            section="landscape"
          />
        </div>,
      );

      // Test DEV triggers error state and Повторить button
      const testButtons = screen.getByRole("button", { name: "Проверить" });
      await userEvent.click(testButtons.first());
      await expect
        .element(screen.getByText(/ECONNREFUSED https:\/\/sap-dev\.internal\.example:44300/))
        .toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Повторить" })).toBeVisible();

      // Expand Дополнительно, rename profile, and save via unified header Сохранить button
      await userEvent.click(screen.getByRole("button", { name: /Дополнительно/ }));
      const labelInput = screen.getByLabelText("Название профиля");
      await userEvent.clear(labelInput);
      await userEvent.fill(labelInput, "SAP ERP Core");
      await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));

      await expect.element(screen.getByRole("heading", { name: "SAP ERP Core" })).toBeVisible();
      expect(
        backend.calls.map((c) => `${c.method}:${JSON.stringify(c.params.profile ?? "")}`),
      ).toContainEqual(expect.stringContaining("SAP ERP Core"));
      const h1Text = screen.container.querySelector("h1")?.textContent;
      const alerts = [...screen.container.querySelectorAll('[data-slot="sap-alert"]')].map(
        (el) => el.textContent,
      );
      expect({ h1Text, alerts }).toEqual({ h1Text: "SAP ERP Core", alerts: ["Профиль сохранён."] });
      expect(
        backend.calls.some(
          (call) =>
            call.method === "sap.settingsSaveProfile" &&
            (call.params.profile as Record<string, unknown> | undefined)?.label === "SAP ERP Core",
        ),
      ).toBe(true);
    } finally {
      backend.fetchStub[Symbol.dispose]();
      delete document.documentElement.dataset.themeId;
    }
  });

  it("opens the simplified New Profile screen from the profile list without file selectors", async () => {
    await page.viewport(1440, 900);
    const backend = stubSettingsBackend();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[1440px] max-w-[1440px] bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            section="landscape"
          />
        </div>,
      );

      await expect
        .element(screen.getByRole("heading", { name: "Профили и ландшафт" }))
        .toBeVisible();
      expect(screen.container.querySelector('[data-slot="sap-secret-status"]')).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Добавить профиль" }));
      await expect
        .element(screen.getByRole("heading", { name: "Новый профиль SAP" }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Выбрать из каталога" }))
        .toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Создать профиль" })).toBeVisible();
      expect(screen.container.textContent).not.toContain("Файлы реквизитов");
      expect(screen.container.textContent).not.toContain("Хранилище учётных");
      expect(screen.container.querySelectorAll("h1").length).toBe(1);
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });
});
