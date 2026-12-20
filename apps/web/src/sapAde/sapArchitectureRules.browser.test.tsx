import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  SapArchitectureRulesModal,
  SapMixedIndicator,
  SapSettingsPage,
  type SapApiClient,
  type SapMachineKind,
  type SapMixedFieldState,
  type SapSettingsArchitectureGetResult,
  type SapSettingsArchitectureSaveResult,
} from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

const architecturePath = "~/.sap-ade/profiles/prof-erp-01/sap-architecture.json";
const EMPTY_SCOPE_PROJECTS = [] as const;
const templateContent = '{\n  "rules": []\n}\n';

const mixedAtc: SapMixedFieldState = {
  fieldKey: "atcCheck",
  title: "ATC проверка",
  isMixed: true,
  entries: [
    {
      environmentId: "dev-host",
      environmentLabel: "dev-host",
      isLocal: true,
      online: true,
      kind: "local" satisfies SapMachineKind,
      displayValue: "DEFAULT · P1 · Блок",
      canonicalKey: "p1\0block\0DEFAULT",
    },
    {
      environmentId: "build-node",
      environmentLabel: "build-node",
      isLocal: false,
      online: true,
      kind: "remote" satisfies SapMachineKind,
      displayValue: "DEFAULT · P3 · Предупреждение",
      canonicalKey: "p3\0warn\0DEFAULT",
    },
  ],
};

function mixedClient(
  handler: (method: string, params: unknown) => Promise<unknown> | unknown,
): Pick<SapApiClient, "request"> {
  return {
    request: vi.fn(
      async (method: string, params: unknown) => await handler(method, params),
    ) as unknown as SapApiClient["request"],
  };
}

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function jsonRaw(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function jsonError(error: string): Response {
  return new Response(JSON.stringify({ ok: false, code: "rpc_error", error }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
}

const snapshot = (architecturePathValue?: string) => ({
  revision: 4,
  timeoutSeconds: 45,
  agentMcp: true,
  keyringAvailable: true,
  defaultGit: null,
  legacyCount: 0,
  legacyError: null,
  projects: [],
  projectsTruncated: false,
  profiles: [
    {
      id: "prof-erp-01",
      label: "ERP DEV",
      system: "DEV01",
      client: "100",
      baseUrl: "https://sap-dev.example.invalid",
      git: null,
      verification: "verified",
      credentialMode: "stored",
      defaultEnv: "DEV",
      ...(architecturePathValue ? { architecturePath: architecturePathValue } : {}),
    },
  ],
});

function stubPageBackend(
  options: {
    readonly failProfileSync?: boolean;
    readonly initialProfilePath?: string;
    readonly initialWorkflowPath?: string;
  } = {},
) {
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  let currentProfilePath: string | undefined = options.initialProfilePath;
  let currentArchitectureContent = "";
  let currentArchitectureExists = false;
  let projectSettings = {
    projectId: "__global__",
    workspaceRoot: null,
    isSapRepository: true,
    defaultProfileId: "prof-erp-01",
    autoAttachWorktrees: false,
    workflow: {
      architectureRulesEnabled: true,
      architectureRulesPath: options.initialWorkflowPath ?? "sap-architecture.json",
      atcGateMode: "block",
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcCheckVariant: "DEFAULT",
    },
    ui: {},
    updatedAt: null,
  };
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/sap-ade/health")) {
      return jsonRaw({
        ok: true,
        enabled: true,
        version: "1.3.5",
        canOperate: true,
        secretProtection: { backend: "safeStorage", protected: true },
        goSidecar: { available: true, executable: "sap-ade" },
      });
    }
    const method = url.split("/api/sap-ade/rpc/").at(-1) ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as { params?: Record<string, unknown> };
    const params = body.params ?? {};
    calls.push({ method, params });
    switch (method) {
      case "sap.settings":
        return jsonOk(snapshot(currentProfilePath));
      case "sap.projectSettings.get":
        return jsonOk(projectSettings);
      case "sap.projectSettings.set":
        projectSettings = {
          ...projectSettings,
          workflow: { ...projectSettings.workflow, ...(params.workflow as object) },
          ui: { ...projectSettings.ui, ...(params.ui as object) },
        };
        return jsonOk(projectSettings);
      case "sap.atc.variants":
        return jsonOk({ variants: [], defaultVariant: "" });
      case "sap.settingsSaveProfile": {
        if (options.failProfileSync) {
          return jsonError("Профиль занят другим процессом");
        }
        const profile = params.profile as { architecturePath?: string } | undefined;
        if (profile && Object.hasOwn(profile, "architecturePath")) {
          currentProfilePath = profile.architecturePath || undefined;
        }
        return jsonOk({ ...snapshot(currentProfilePath), revision: 5 });
      }
      case "sap.settingsArchitectureGet":
        return jsonOk({
          profileId: params.profileId,
          path: architecturePath,
          exists: currentArchitectureExists,
          content: currentArchitectureContent,
          template: templateContent,
        });
      case "sap.settingsArchitectureSave": {
        currentArchitectureExists = true;
        currentArchitectureContent = String(params.content ?? "");
        return jsonOk({
          path: architecturePath,
          exists: true,
          content: currentArchitectureContent,
          digest: "sha256:abc123",
        });
      }
      default:
        return jsonError(`Unexpected method ${method}`);
    }
  });
  return { calls, fetchStub };
}

function stubMultiEnvPageBackend() {
  const hostState: Record<string, { profilePath: string; workflow: Record<string, unknown> }> = {
    "dev-host.test": {
      profilePath: "custom/dev-architecture.json",
      workflow: {
        architectureRulesEnabled: true,
        architectureRulesPath: "sap-architecture.json",
        atcGateMode: "block",
        atcGateThreshold: "p1",
        atcGateAction: "block",
        atcCheckVariant: "DEFAULT",
      },
    },
    "build-node.test": {
      profilePath: "custom/build-architecture.json",
      workflow: {
        architectureRulesEnabled: true,
        architectureRulesPath: "sap-architecture.json",
        atcGateMode: "block",
        atcGateThreshold: "p1",
        atcGateAction: "block",
        atcCheckVariant: "DEFAULT",
      },
    },
  };
  const calls: Array<{
    readonly host: string;
    readonly method: string;
    readonly params: Record<string, unknown>;
  }> = [];
  const snapshotFor = (host: string) => {
    const state = hostState[host]!;
    return {
      revision: 4,
      timeoutSeconds: 45,
      agentMcp: true,
      keyringAvailable: true,
      defaultGit: null,
      legacyCount: 0,
      legacyError: null,
      projects: [],
      projectsTruncated: false,
      profiles: [
        {
          id: "prof-erp-01",
          label: "ERP DEV",
          system: "DEV01",
          client: "100",
          baseUrl: `https://${host}`,
          git: null,
          verification: "verified",
          credentialMode: "stored",
          defaultEnv: "DEV",
          ...(state.profilePath ? { architecturePath: state.profilePath } : {}),
        },
      ],
    };
  };
  const projectSettingsFor = (host: string) => {
    const state = hostState[host]!;
    return {
      projectId: "__global__",
      workspaceRoot: null,
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: false,
      workflow: state.workflow,
      ui: {},
      updatedAt: null,
    };
  };
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/api/sap-ade/health")) {
      return jsonRaw({
        ok: true,
        enabled: true,
        version: "1.3.5",
        canOperate: true,
        secretProtection: { backend: "safeStorage", protected: true },
        goSidecar: { available: true, executable: "sap-ade" },
      });
    }
    const host = url.host;
    const state = hostState[host];
    if (!state) return jsonError(`Unknown host ${host}`);
    const method = url.pathname.split("/api/sap-ade/rpc/").at(-1) ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as { params?: Record<string, unknown> };
    const params = body.params ?? {};
    calls.push({ host, method, params });
    switch (method) {
      case "sap.settings":
        return jsonOk(snapshotFor(host));
      case "sap.projectSettings.get":
        return jsonOk(projectSettingsFor(host));
      case "sap.projectSettings.set":
        state.workflow = { ...state.workflow, ...(params.workflow as Record<string, unknown>) };
        return jsonOk(projectSettingsFor(host));
      case "sap.atc.variants":
        return jsonOk({ variants: [], defaultVariant: "" });
      case "sap.settingsSaveProfile": {
        const profile = params.profile as { architecturePath?: string } | undefined;
        if (profile && Object.hasOwn(profile, "architecturePath")) {
          state.profilePath = profile.architecturePath || "";
        }
        return jsonOk(snapshotFor(host));
      }
      default:
        return jsonError(`Unexpected method ${method}`);
    }
  });
  return { calls, fetchStub };
}

describe("SapMixedIndicator browser behavior", () => {
  it("renders only a yellow 24px+ Layers icon, opens the popover, runs actions, and closes on Escape/outside click", async () => {
    document.documentElement.dataset.themeId = "takt-classic";
    document.documentElement.classList.remove("dark");
    const onApplyToAll = vi.fn();
    const onResetDifferences = vi.fn();
    const onSelectEnvironment = vi.fn();
    try {
      await using screen = await render(
        <div className="w-[360px] bg-background p-4 text-foreground">
          <SapMixedIndicator
            mixed={mixedAtc}
            onApplyToAll={onApplyToAll}
            onResetDifferences={onResetDifferences}
            onSelectEnvironment={onSelectEnvironment}
          />
        </div>,
      );

      const trigger = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-mixed-indicator"]',
      )!;
      expect(trigger).not.toBeNull();
      expect(trigger.textContent?.trim()).toBe("");
      expect(trigger.getAttribute("data-sap-mixed-trigger")).toBe("atcCheck");
      expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(trigger.getAttribute("aria-label")).toContain("значения различаются на окружениях");
      expect(trigger.getAttribute("aria-label")).toContain("Mixed");
      const rect = trigger.getBoundingClientRect();
      expect(rect.width).toBeGreaterThanOrEqual(24);
      expect(rect.height).toBeGreaterThanOrEqual(24);
      const style = getComputedStyle(trigger);
      expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(style.borderTopWidth).toBe("0px");
      expect(style.cursor).toBe("pointer");

      const probe = document.createElement("span");
      probe.style.color = "var(--warning)";
      document.body.append(probe);
      expect(style.color).toBe(getComputedStyle(probe).color);
      probe.remove();

      await userEvent.click(trigger);
      await expect.element(page.getByRole("dialog")).toBeVisible();
      expect(page.getByRole("dialog").element().getAttribute("data-slot")).toBe(
        "sap-mixed-popover",
      );
      await expect
        .element(page.getByRole("dialog"))
        .toHaveAttribute("data-sap-mixed-popover", "atcCheck");

      await userEvent.click(
        document.querySelector<HTMLElement>('[data-sap-mixed-apply="dev-host"]')!,
      );
      expect(onApplyToAll).toHaveBeenCalledWith("atcCheck", "dev-host");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(trigger);
      await userEvent.click(page.getByRole("button", { name: "build-node" }));
      expect(onSelectEnvironment).toHaveBeenCalledWith("build-node");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(trigger);
      await userEvent.click(
        document.querySelector<HTMLElement>('[data-sap-mixed-reset="atcCheck"]')!,
      );
      expect(onResetDifferences).toHaveBeenCalledWith("atcCheck");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(trigger);
      await userEvent.keyboard("{Escape}");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

      await userEvent.click(trigger);
      await userEvent.click(document.body);
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    }
  });

  it("disables modal close controls while save is pending", async () => {
    let resolveSave!: (result: SapSettingsArchitectureSaveResult) => void;
    const savePromise = new Promise<SapSettingsArchitectureSaveResult>((resolve) => {
      resolveSave = resolve;
    });
    const client = mixedClient((method) => {
      if (method === "sap.settingsArchitectureGet") {
        return {
          profileId: "prof-erp-01",
          path: architecturePath,
          exists: true,
          content: '{"rules": []}',
          template: templateContent,
          digest: "sha256:v1",
        } satisfies SapSettingsArchitectureGetResult;
      }
      if (method === "sap.settingsArchitectureSave") return savePromise;
      throw new Error(`Unexpected ${method}`);
    });
    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={() => {}}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );
    const dialog = page.getByRole("dialog");
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue('{"rules": []}');
    await editor.fill('{"rules": ["saving"]}');
    await userEvent.click(dialog.getByRole("button", { name: "Сохранить" }));
    await expect.element(dialog.getByRole("button", { name: "Закрыть" })).toBeDisabled();
    await expect.element(dialog.getByRole("button", { name: "Отмена" })).toBeDisabled();
    await expect.element(dialog.getByRole("button", { name: "Сохраняем…" })).toBeDisabled();
    resolveSave({
      path: architecturePath,
      exists: true,
      content: '{"rules": ["saving"]}',
      digest: "sha256:v2",
    });
    await expect.element(dialog.getByText("Правила сохранены")).toBeVisible();
  });

  it("returns to the empty state when the template is cleared and blocks invalid JSON locally", async () => {
    const save = vi.fn();
    const client = mixedClient((method, _params) => {
      if (method === "sap.settingsArchitectureGet") {
        return {
          profileId: "prof-erp-01",
          path: architecturePath,
          exists: false,
          content: "",
          template: templateContent,
        } satisfies SapSettingsArchitectureGetResult;
      }
      if (method === "sap.settingsArchitectureSave") {
        save();
      }
      throw new Error(`Unexpected ${method}`);
    });
    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={() => {}}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Файл ещё не создан")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Создать шаблон" }));
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue(templateContent);

    await editor.fill("");
    await expect.element(dialog.getByText("Файл ещё не создан")).toBeVisible();
    await expect.element(editor).not.toBeInTheDocument();
    const saveButton = dialog.getByRole("button", { name: "Сохранить" });
    await expect.element(saveButton).toBeDisabled();

    await userEvent.click(dialog.getByRole("button", { name: "Создать шаблон" }));
    const reopenedEditor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await reopenedEditor.fill("{ bad");
    await expect.element(dialog.getByText("Некорректный JSON")).toBeVisible();
    await expect.element(dialog.getByText(/Строка 1, колонка \d+/)).toBeVisible();
    await expect.element(saveButton).toBeDisabled();
    expect(save).not.toHaveBeenCalled();

    await reopenedEditor.fill('{"rules": []}');
    await expect.element(dialog.getByText("Некорректный JSON")).not.toBeInTheDocument();
    await expect.element(saveButton).toBeEnabled();
  });

  it("confirms closing dirty JSON on Escape and the close buttons", async () => {
    const onClose = vi.fn();
    const client = mixedClient((method) => {
      if (method === "sap.settingsArchitectureGet") {
        return {
          profileId: "prof-erp-01",
          path: architecturePath,
          exists: true,
          content: '{"rules": []}',
          template: templateContent,
        } satisfies SapSettingsArchitectureGetResult;
      }
      throw new Error(`Unexpected ${method}`);
    });
    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={onClose}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );
    const dialog = page.getByRole("dialog");
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue('{"rules": []}');
    await editor.fill('{"rules": ["draft"]}');

    await userEvent.keyboard("{Escape}");
    const confirm = page.getByRole("alertdialog");
    await expect.element(confirm).toBeVisible();
    await expect.element(confirm.getByText("Закрыть без сохранения?")).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Продолжить редактирование" }));
    await expect.element(confirm).not.toBeInTheDocument();
    await expect.element(editor).toHaveValue('{"rules": ["draft"]}');
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Закрыть без сохранения" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends expectedDigest from GET and offers reload on a digest conflict", async () => {
    let getCalls = 0;
    const saveCalls: Array<Record<string, unknown>> = [];
    const client = mixedClient((method, params) => {
      if (method === "sap.settingsArchitectureGet") {
        getCalls += 1;
        return {
          profileId: "prof-erp-01",
          path: architecturePath,
          exists: true,
          content: getCalls === 1 ? '{"rules": ["old"]}' : '{"rules": ["server-new"]}',
          template: templateContent,
          digest: getCalls === 1 ? "sha256:v1" : "sha256:v2",
        } satisfies SapSettingsArchitectureGetResult;
      }
      if (method === "sap.settingsArchitectureSave") {
        saveCalls.push(params as Record<string, unknown>);
        throw new Error("Конфликт версий файла: digest не совпадает");
      }
      throw new Error(`Unexpected ${method}`);
    });
    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={() => {}}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );
    const dialog = page.getByRole("dialog");
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue('{"rules": ["old"]}');
    await editor.fill('{"rules": ["local-edit"]}');
    await userEvent.click(dialog.getByRole("button", { name: "Сохранить" }));
    await expect.element(dialog.getByText("Не удалось сохранить правила")).toBeVisible();
    await expect
      .element(dialog.getByText(/Конфликт версий файла: digest не совпадает/))
      .toBeVisible();
    expect(saveCalls[0]).toMatchObject({
      profileId: "prof-erp-01",
      path: architecturePath,
      content: '{"rules": ["local-edit"]}',
      expectedDigest: "sha256:v1",
    });
    await userEvent.click(dialog.getByRole("button", { name: "Перезагрузить" }));
    await expect
      .element(dialog.getByLabelText(/Редактор архитектурных правил SAP/))
      .toHaveValue('{"rules": ["server-new"]}');
    expect(getCalls).toBe(2);
  });
});

describe("SapArchitectureRulesModal browser behavior", () => {
  it("loads, shows the empty state, inserts the template, saves, and closes", async () => {
    let resolveGet!: (result: SapSettingsArchitectureGetResult) => void;
    const getPromise = new Promise<SapSettingsArchitectureGetResult>((resolve) => {
      resolveGet = resolve;
    });
    const saveCalls: Array<Record<string, unknown>> = [];
    const onClose = vi.fn();
    const client = mixedClient((method, params) => {
      if (method === "sap.settingsArchitectureGet") return getPromise;
      if (method === "sap.settingsArchitectureSave") {
        const request = params as Record<string, unknown>;
        saveCalls.push(request);
        return {
          path: architecturePath,
          exists: true,
          content: String(request.content),
          digest: "sha256:new-digest",
        } satisfies SapSettingsArchitectureSaveResult;
      }
      throw new Error(`Unexpected ${method}`);
    });

    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={onClose}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByRole("status")).toBeVisible();

    resolveGet({
      profileId: "prof-erp-01",
      path: architecturePath,
      exists: false,
      content: "",
      template: templateContent,
    });

    const emptyTitle = dialog.getByText("Файл ещё не создан");
    await expect.element(emptyTitle).toBeVisible();
    expect(
      emptyTitle.element().closest('[data-slot="sap-architecture-rules-empty"]'),
    ).not.toBeNull();
    expect(emptyTitle.element().parentElement?.textContent).toContain(architecturePath);
    const saveButton = dialog.getByRole("button", { name: "Сохранить" });
    await expect.element(saveButton).toBeDisabled();
    expect(saveButton.element().getAttribute("data-slot")).toBe("sap-architecture-rules-save");

    await userEvent.click(dialog.getByRole("button", { name: "Создать шаблон" }));
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toBeVisible();
    expect(editor.element().getAttribute("data-slot")).toBe("sap-architecture-rules-editor");
    await expect.element(editor).toHaveValue(templateContent);
    await expect.element(saveButton).toBeEnabled();

    await userEvent.click(saveButton);
    await expect.element(dialog.getByText("Правила сохранены")).toBeVisible();
    await expect.element(saveButton).toBeDisabled();
    expect(saveCalls).toEqual([
      {
        profileId: "prof-erp-01",
        path: architecturePath,
        content: templateContent,
        expectedDigest: "",
      },
    ]);

    await userEvent.click(dialog.getByRole("button", { name: "Закрыть" }).last());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("warns on parse errors, keeps the edited content on validation failure, and saves after correction", async () => {
    let attempts = 0;
    const client = mixedClient((method, params) => {
      if (method === "sap.settingsArchitectureGet") {
        return {
          profileId: "prof-erp-01",
          path: architecturePath,
          exists: true,
          content: '{"rules": [}',
          template: templateContent,
          parseError: "Строка 1, колонка 14: ожидается имя свойства",
        } satisfies SapSettingsArchitectureGetResult;
      }
      if (method === "sap.settingsArchitectureSave") {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Строка 1, колонка 14: невалидный JSON, файл не записан");
        }
        const request = params as { content: string };
        return {
          path: architecturePath,
          exists: true,
          content: request.content,
          digest: "sha256:fixed",
        } satisfies SapSettingsArchitectureSaveResult;
      }
      throw new Error(`Unexpected ${method}`);
    });

    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={() => {}}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("Файл содержит ошибку разбора")).toBeVisible();
    await expect.element(dialog.getByText(/ожидается имя свойства/)).toBeVisible();
    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue('{"rules": [}');

    const corrected = '{\n  "rules": [{"package": "ZORDER"}]\n}\n';
    await editor.fill(corrected);
    const saveButton = dialog.getByRole("button", { name: "Сохранить" });
    await expect.element(saveButton).toBeEnabled();
    await userEvent.click(saveButton);

    const saveError = dialog.getByText("Не удалось сохранить правила");
    await expect.element(saveError).toBeVisible();
    await expect.element(dialog.getByText(/невалидный JSON, файл не записан/)).toBeVisible();
    expect(
      saveError.element().closest('[data-slot="sap-architecture-rules-error"]'),
    ).not.toBeNull();
    await expect.element(editor).toHaveValue(corrected);
    await expect.element(saveButton).toBeEnabled();

    await userEvent.click(saveButton);
    await expect.element(dialog.getByText("Правила сохранены")).toBeVisible();
    await expect.element(dialog.getByText("Файл содержит ошибку разбора")).not.toBeInTheDocument();
  });

  it("shows a load error with retry and closes via Cancel/Escape", async () => {
    let calls = 0;
    const onClose = vi.fn();
    const client = mixedClient((method) => {
      if (method !== "sap.settingsArchitectureGet") throw new Error(`Unexpected ${method}`);
      calls += 1;
      if (calls === 1) throw new Error("Профиль недоступен");
      return {
        profileId: "prof-erp-01",
        path: architecturePath,
        exists: true,
        content: '{"rules": []}',
        template: templateContent,
      } satisfies SapSettingsArchitectureGetResult;
    });

    await using _screen = await render(
      <SapArchitectureRulesModal
        client={client}
        onClose={onClose}
        open
        path="sap-architecture.json"
        profileId="prof-erp-01"
      />,
    );

    const dialog = page.getByRole("dialog");
    const loadError = dialog.getByText("Не удалось открыть файл правил");
    await expect.element(loadError).toBeVisible();
    expect(
      loadError.element().closest('[data-slot="sap-architecture-rules-error"]'),
    ).not.toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Повторить" }));

    const editor = dialog.getByLabelText(/Редактор архитектурных правил SAP/);
    await expect.element(editor).toHaveValue('{"rules": []}');
    await editor.fill('{"rules": [1]}');
    await expect.element(dialog.getByRole("button", { name: "Отмена" })).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Отмена" }));
    const confirm = page.getByRole("alertdialog");
    await expect.element(confirm).toBeVisible();
    await expect.element(confirm.getByText("Закрыть без сохранения?")).toBeVisible();
    await userEvent.click(confirm.getByRole("button", { name: "Закрыть без сохранения" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SapSettingsPage architecture rules integration", () => {
  it("opens the architecture rules modal and persists a custom path to profile and workflow", async () => {
    const backend = stubPageBackend();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <SapSettingsPage
          connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
          initialProfileId="prof-erp-01"
          scopeProjects={EMPTY_SCOPE_PROJECTS}
        />,
      );

      const openButton = screen.getByRole("button", { name: "Открыть" });
      await expect.element(openButton).toBeVisible();
      await userEvent.click(openButton);

      const dialog = page.getByRole("dialog");
      await expect.element(dialog).toBeVisible();
      await expect.element(dialog.getByText("Архитектурные правила")).toBeVisible();
      await expect.element(dialog.getByText("Файл ещё не создан")).toBeVisible();
      const defaultGet = backend.calls.find(
        (call) => call.method === "sap.settingsArchitectureGet",
      );
      expect(defaultGet?.params).not.toHaveProperty("path");
      await userEvent.click(dialog.getByRole("button", { name: "Закрыть" }).last());
      await expect.element(dialog).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Путь" }));
      const pathInput = screen.getByLabelText("Путь к sap-architecture.json");
      await expect.element(pathInput).toHaveValue("sap-architecture.json");
      await pathInput.fill("custom/sap-architecture.json");
      await userEvent.click(screen.getByRole("button", { name: "Сохранить путь" }));

      await vi.waitFor(() => {
        const projectSet = backend.calls.find((call) => call.method === "sap.projectSettings.set");
        expect(
          (projectSet?.params.workflow as { architectureRulesPath?: string })
            ?.architectureRulesPath,
        ).toBe("custom/sap-architecture.json");
        const profileSync = backend.calls.find((call) => call.method === "sap.settingsSaveProfile");
        expect(
          (profileSync?.params.profile as { architecturePath?: string })?.architecturePath,
        ).toBe("custom/sap-architecture.json");
      });

      await userEvent.click(screen.getByRole("button", { name: "Путь" }));
      const nextInput = screen.getByLabelText("Путь к sap-architecture.json");
      await expect.element(nextInput).toHaveValue("custom/sap-architecture.json");
      await nextInput.fill("sap-architecture.json");
      await userEvent.click(screen.getByRole("button", { name: "Сохранить путь" }));

      await vi.waitFor(() => {
        const profileSyncs = backend.calls.filter(
          (call) => call.method === "sap.settingsSaveProfile",
        );
        expect(profileSyncs.length).toBeGreaterThanOrEqual(2);
        expect(
          (profileSyncs.at(-1)?.params.profile as { architecturePath?: string })?.architecturePath,
        ).toBe("");
        const projectSets = backend.calls.filter(
          (call) => call.method === "sap.projectSettings.set",
        );
        expect(
          (projectSets.at(-1)?.params.workflow as { architectureRulesPath?: string })
            ?.architectureRulesPath,
        ).toBe("sap-architecture.json");
      });
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });

  it("uses and saves the unsaved path draft when Open is clicked", async () => {
    const backend = stubPageBackend();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <SapSettingsPage
          connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
          initialProfileId="prof-erp-01"
          scopeProjects={EMPTY_SCOPE_PROJECTS}
        />,
      );
      await expect.element(screen.getByRole("button", { name: "Открыть" })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Путь" }));
      const pathInput = screen.getByLabelText("Путь к sap-architecture.json");
      await pathInput.fill("draft/custom-architecture.json");
      await userEvent.click(screen.getByRole("button", { name: "Открыть" }));
      await expect.element(page.getByRole("dialog")).toBeVisible();
      await vi.waitFor(() => {
        const getCall = backend.calls.find((call) => call.method === "sap.settingsArchitectureGet");
        expect(getCall?.params.path).toBe("draft/custom-architecture.json");
        const profileSync = backend.calls.find((call) => call.method === "sap.settingsSaveProfile");
        expect(
          (profileSync?.params.profile as { architecturePath?: string })?.architecturePath,
        ).toBe("draft/custom-architecture.json");
        const projectSet = backend.calls.find((call) => call.method === "sap.projectSettings.set");
        expect(
          (projectSet?.params.workflow as { architectureRulesPath?: string })
            ?.architectureRulesPath,
        ).toBe("draft/custom-architecture.json");
      });
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });

  it("saves a custom workflow path into the profile before opening the modal", async () => {
    const backend = stubPageBackend({ initialWorkflowPath: "legacy/custom-architecture.json" });
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <SapSettingsPage
          connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
          initialProfileId="prof-erp-01"
          scopeProjects={EMPTY_SCOPE_PROJECTS}
        />,
      );
      await expect.element(screen.getByRole("button", { name: "Открыть" })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Открыть" }));
      await expect.element(page.getByRole("dialog")).toBeVisible();
      await vi.waitFor(() => {
        const profileSyncIndex = backend.calls.findIndex(
          (call) => call.method === "sap.settingsSaveProfile",
        );
        const getIndex = backend.calls.findIndex(
          (call) => call.method === "sap.settingsArchitectureGet",
        );
        expect(profileSyncIndex).toBeGreaterThanOrEqual(0);
        expect(getIndex).toBeGreaterThan(profileSyncIndex);
        expect(
          (
            backend.calls[profileSyncIndex]?.params.profile as
              | { architecturePath?: string }
              | undefined
          )?.architecturePath,
        ).toBe("legacy/custom-architecture.json");
        expect(backend.calls[getIndex]?.params.path).toBe("legacy/custom-architecture.json");
      });
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });

  it("surfaces profile sync failures instead of silently keeping the old path", async () => {
    const backend = stubPageBackend({ failProfileSync: true });
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    try {
      await using screen = await render(
        <SapSettingsPage
          connection={{ environmentId: "env-1", httpBaseUrl: "https://t3.example.invalid" }}
          initialProfileId="prof-erp-01"
          scopeProjects={EMPTY_SCOPE_PROJECTS}
        />,
      );
      await expect.element(screen.getByRole("button", { name: "Открыть" })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Путь" }));
      const pathInput = screen.getByLabelText("Путь к sap-architecture.json");
      await pathInput.fill("custom/failing-architecture.json");
      await userEvent.click(screen.getByRole("button", { name: "Сохранить путь" }));
      await expect
        .element(screen.getByText(/Не удалось синхронизировать профиль SAP/))
        .toBeVisible();
      await expect.element(screen.getByText(/Профиль занят другим процессом/)).toBeVisible();
      const profileSync = backend.calls.find((call) => call.method === "sap.settingsSaveProfile");
      expect((profileSync?.params.profile as { architecturePath?: string })?.architecturePath).toBe(
        "custom/failing-architecture.json",
      );
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });

  it("treats differing profile architecturePath as Mixed across all environments and applies path to workflow and profile on all targets", async () => {
    const backend = stubMultiEnvPageBackend();
    using _ws = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    const activeConnection = { environmentId: "dev-host", httpBaseUrl: "https://dev-host.test" };
    try {
      await using screen = await render(
        <SapSettingsPage
          connection={activeConnection}
          initialProfileId="prof-erp-01"
          scopeEnvironments={[
            {
              environmentId: "dev-host",
              label: "dev-host",
              isLocal: true,
              online: true,
              kind: "local",
              connection: activeConnection,
            },
            {
              environmentId: "build-node",
              label: "build-node",
              isLocal: false,
              online: true,
              kind: "remote",
              connection: {
                environmentId: "build-node",
                httpBaseUrl: "https://build-node.test",
              },
            },
          ]}
          scopeProjects={EMPTY_SCOPE_PROJECTS}
          selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
          selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
        />,
      );
      await expect.element(screen.getByRole("button", { name: /Все окружения/ })).toBeVisible();
      await vi.waitFor(
        () => {
          expect(
            document.querySelector('[data-sap-mixed-trigger="architectureRules"]'),
          ).not.toBeNull();
        },
        { timeout: 5_000 },
      );
      const trigger = document.querySelector<HTMLElement>(
        '[data-sap-mixed-trigger="architectureRules"]',
      )!;
      await userEvent.click(trigger);
      expect(document.querySelector('[data-sap-mixed-popover="architectureRules"]')).not.toBeNull();
      const applyButton = document.querySelector<HTMLElement>('[data-sap-mixed-apply="dev-host"]');
      expect(applyButton).not.toBeNull();
      await userEvent.click(applyButton!);

      await vi.waitFor(
        () => {
          for (const host of ["dev-host.test", "build-node.test"]) {
            const projectSet = backend.calls.find(
              (call) => call.host === host && call.method === "sap.projectSettings.set",
            );
            expect(
              (projectSet?.params.workflow as { architectureRulesPath?: string })
                ?.architectureRulesPath,
            ).toBe("custom/dev-architecture.json");
            const profileSync = backend.calls.find(
              (call) => call.host === host && call.method === "sap.settingsSaveProfile",
            );
            expect(
              (profileSync?.params.profile as { architecturePath?: string })?.architecturePath,
            ).toBe("custom/dev-architecture.json");
          }
          expect(document.querySelector('[data-sap-mixed-trigger="architectureRules"]')).toBeNull();
        },
        { timeout: 5_000 },
      );
    } finally {
      backend.fetchStub[Symbol.dispose]();
    }
  });
});
