import { SapSettingsPage } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

import "~/index.css";
import { render, stubGlobal } from "../../test/render";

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

function stubSettingsBackend() {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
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
      return new Response(JSON.stringify({ ok: true, data: snapshot }), {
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
      return new Response(
        JSON.stringify({ ok: true, data: { connected: true, user: "ABAP_DEV" } }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    return new Response(JSON.stringify({ ok: true, data: snapshot }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { calls, fetchStub };
}

describe("SAP settings sections S1-S5 browser behavior", () => {
  it("renders flat S1 profile list, navigates on Настроить, and fits 380px without horizontal overflow", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    const backend = stubSettingsBackend();
    const onNavigateSection = vi.fn();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[380px] max-w-[380px] overflow-x-auto bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            onNavigateSection={onNavigateSection}
            section="landscape"
          />
        </div>,
      );

      await expect.element(screen.getByText("Профили и ландшафт")).toBeVisible();
      await expect.element(screen.getByText("SAP ERP")).toBeVisible();
      await expect.element(screen.getByText("SAP EWM")).toBeVisible();

      const wrapper = screen.container.firstElementChild as HTMLElement;
      expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth + 1);

      const firstRow = screen.container.querySelector('[data-sap-profile-row="prof-erp"]')!;
      await userEvent.click(firstRow.querySelector("button")!);
      expect(onNavigateSection).toHaveBeenCalledWith("landscape", { profileId: "prof-erp" });
    } finally {
      backend.fetchStub[Symbol.dispose]();
      delete document.documentElement.dataset.themeId;
    }
  });

  it("renders S1 profile detail subpage at 380px in Dark mode with expandable TEST, masked secret replace, and zero overflow", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.add("dark");
    const backend = stubSettingsBackend();
    const onNavigateSection = vi.fn();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[380px] max-w-[380px] overflow-x-auto bg-background text-foreground">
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

      // Expand TEST contour
      await userEvent.click(screen.getByRole("button", { name: "Развернуть контур TEST" }));
      await expect.element(screen.getByLabelText("URL системы TEST")).toBeVisible();

      // Toggle Replace secret input on DEV
      await userEvent.click(screen.getByRole("button", { name: "Заменить" }).first());
      await expect.element(screen.getByLabelText("Пароль DEV")).toBeVisible();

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

  it("renders S2 Проверки SAP PR (Screen 84) with ATC после публикации, Архитектурные правила, and ABAP Unit", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    const backend = stubSettingsBackend();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[760px] bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            section="checks"
          />
        </div>,
      );

      await expect.element(screen.getByRole("heading", { name: "Проверки SAP PR" })).toBeVisible();
      await expect.element(screen.getByText("ATC после публикации")).toBeVisible();
      await expect.element(screen.getByText("Архитектурные правила")).toBeVisible();
      await expect.element(screen.getByText("ABAP Unit")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Открыть" })).toBeVisible();
      await expect.element(page.getByText(/Запись в SAP не блокируется/)).toBeVisible();
    } finally {
      backend.fetchStub[Symbol.dispose]();
      delete document.documentElement.dataset.themeId;
    }
  });

  it("omits stored credentials when saving a contour without replacing secret and propagates revision on multi-contour save", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    let currentRevision = 3;
    const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
    const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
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
      if (method === "sap.settingsSaveProfile" || method === "sap.settingsSaveEnvironment") {
        currentRevision += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            data: { ...snapshot, revision: currentRevision },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "sap.projectSettings.get") {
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
      return new Response(
        JSON.stringify({ ok: true, data: { ...snapshot, revision: currentRevision } }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[760px] bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            profileId="prof-erp"
            section="landscape"
          />
        </div>,
      );

      // Edit DEV URL without replacing secret
      const devUrl = screen.getByLabelText("URL системы DEV");
      await userEvent.clear(devUrl);
      await userEvent.type(devUrl, "https://sap-dev-new.internal.example:44300");

      // Expand TEST contour and edit TEST URL
      await userEvent.click(screen.getByRole("button", { name: "Развернуть контур TEST" }));
      const testUrl = screen.getByLabelText("URL системы TEST");
      await userEvent.clear(testUrl);
      await userEvent.type(testUrl, "https://sap-test-new.internal.example:44300");

      // Click header Save for multi-contour save
      await userEvent.click(screen.getByRole("button", { name: "Сохранить", exact: true }));

      await vi.waitFor(() => {
        expect(calls.some((call) => call.method === "sap.settingsSaveEnvironment")).toBe(true);
      });

      const devCall = calls.find((call) => call.method === "sap.settingsSaveProfile")!;
      const testCall = calls.find((call) => call.method === "sap.settingsSaveEnvironment")!;
      expect(devCall.params.revision).toBe(3);
      expect(testCall.params.revision).toBe(4);
      expect((devCall.params.profile as Record<string, unknown>).credentials).toBeUndefined();
      expect((testCall.params.environment as Record<string, unknown>).credentials).toBeUndefined();
    } finally {
      fetchStub[Symbol.dispose]();
      delete document.documentElement.dataset.themeId;
    }
  });

  it("validates contour fields inline before saving and navigates back to landscape after deleting current profile", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    const backend = stubSettingsBackend();
    const onNavigateSection = vi.fn();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <div className="w-[760px] bg-background text-foreground">
          <SapSettingsPage
            connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
            initialEnvironmentStates={initialEnvironmentStates}
            onNavigateSection={onNavigateSection}
            profileId="prof-erp"
            section="landscape"
          />
        </div>,
      );

      // Invalid client number blocks save with inline error
      const devClient = screen.getByLabelText("Мандант DEV");
      await userEvent.clear(devClient);
      await userEvent.type(devClient, "12");
      await userEvent.click(screen.getByRole("button", { name: "Сохранить DEV" }));
      await expect.element(screen.getByText("Введите три цифры клиента.")).toBeVisible();
      expect(backend.calls.some((call) => call.method === "sap.settingsSaveProfile")).toBe(false);

      // Deleting current profile from detail subpage returns to landscape list
      await userEvent.click(screen.getByRole("button", { name: "Действия с профилем" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Удалить" }));
      await userEvent.click(screen.getByRole("button", { name: "Удалить профиль" }));

      await vi.waitFor(() => {
        expect(onNavigateSection).toHaveBeenCalledWith("landscape", undefined);
      });
    } finally {
      backend.fetchStub[Symbol.dispose]();
      delete document.documentElement.dataset.themeId;
    }
  });

  it("renders SAP ADE breadcrumb label on /settings/sap", async () => {
    const { SettingsBreadcrumb } = await import("../components/settings/SettingsBreadcrumb");
    await using screen = await render(<SettingsBreadcrumb pathname="/settings/sap" />);
    await expect.element(screen.getByText("SAP ADE")).toBeVisible();
  });
});
