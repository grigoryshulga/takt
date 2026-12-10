import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  SapApiClient,
  SapConnectionConfig,
  SapProjectSettings,
  SapSettingsSnapshot,
  SettingsProfile,
} from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import {
  SapProjectSettingsCard,
  SapProjectSettingsSection,
  type SapProjectCheckoutDescriptor,
} from "./sapProjectSettings";

const sapAdeState = vi.hoisted(() => ({
  availabilityByEnv: new Map<string, "checking" | "enabled" | "disabled">(),
  connectionByEnv: new Map<string, SapConnectionConfig>(),
  navigateMock: vi.fn(),
  connectedEnvs: new Set<string>(),
  canOperateEnvs: new Set<string>(),
  fetchByEnv: new Map<string, typeof fetch>(),
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => sapAdeState.navigateMock,
}));

vi.mock(import("../sapAde"), async (original) => ({
  ...(await original()),
  useSapAdeAvailability: (environmentId: EnvironmentId | null) =>
    environmentId ? (sapAdeState.availabilityByEnv.get(environmentId) ?? "disabled") : "disabled",
  useSapAdeConnection: (environmentId: EnvironmentId | null) =>
    environmentId ? (sapAdeState.connectionByEnv.get(environmentId) ?? null) : null,
}));

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: Array.from(sapAdeState.connectedEnvs).map((environmentId) => ({
      environmentId,
      connection: { phase: "connected" },
    })),
  })) as never,
}));

vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (environmentId: EnvironmentId | null) =>
    environmentId !== null && sapAdeState.canOperateEnvs.has(environmentId),
}));

function makeFakeApiClient(input: {
  readonly environmentId: string;
  readonly initialSettings: SapProjectSettings;
  readonly profiles: readonly SettingsProfile[];
  readonly onSet?: (params: Record<string, unknown>) => SapProjectSettings;
}): {
  readonly apiClient: SapApiClient;
  readonly calls: Array<{ readonly method: string; readonly params: unknown }>;
} {
  let currentSettings = input.initialSettings;
  const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
  const apiClient: SapApiClient = {
    environmentId: input.environmentId,
    request: (async (method: string, params: unknown) => {
      calls.push({ method, params });
      if (method === "sap.projectSettings.get") {
        return currentSettings;
      }
      if (method === "sap.settings") {
        const snapshot: SapSettingsSnapshot = {
          revision: 1,
          timeoutSeconds: 45,
          keyringAvailable: true,
          profiles: input.profiles,
          projects: [],
          projectsTruncated: false,
          defaultGit: null,
          legacyCount: 0,
          legacyError: null,
        };
        return snapshot;
      }
      if (method === "sap.projectSettings.set") {
        const p = (params ?? {}) as Record<string, unknown>;
        currentSettings = input.onSet
          ? input.onSet(p)
          : {
              projectId: (p.projectId as string) ?? currentSettings.projectId,
              workspaceRoot: (p.workspaceRoot as string) ?? currentSettings.workspaceRoot,
              isSapRepository: Boolean(p.isSapRepository),
              defaultProfileId: (p.defaultProfileId as string | null) ?? null,
              autoAttachWorktrees: Boolean(p.autoAttachWorktrees),
              updatedAt: "2026-12-09T12:00:00.000Z",
            };
        return currentSettings;
      }
      throw new Error(`Unexpected RPC: ${method}`);
    }) as SapApiClient["request"],
    getHealth: vi.fn() as never,
    subscribeEvents: () => () => {},
  };
  return { apiClient, calls };
}

const makeMember = (
  overrides: Partial<SapProjectCheckoutDescriptor> = {},
): SapProjectCheckoutDescriptor => ({
  id: ProjectId.make("proj-erp"),
  environmentId: EnvironmentId.make("env-callibri"),
  environmentLabel: "callibri",
  workspaceRoot: "/repos/erp-abap",
  physicalProjectKey: "env-callibri::proj-erp",
  isScratch: false,
  ...overrides,
});

describe("SapProjectSettingsCard", () => {
  it("toggles SAP repository, selects default profile (auto-enabling autoAttachWorktrees), and toggles auto-attach", async () => {
    const member = makeMember();
    const { apiClient, calls } = makeFakeApiClient({
      environmentId: member.environmentId,
      initialSettings: {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: false,
        defaultProfileId: null,
        autoAttachWorktrees: false,
        updatedAt: null,
      },
      profiles: [
        {
          id: "prof-dev-100",
          label: "ERP DEV",
          system: "DEV",
          client: "100",
          baseUrl: "https://sap.example",
          git: null,
          verification: "verified",
          credentialMode: "stored",
        },
        {
          id: "prof-test-200",
          label: "ERP TEST",
          system: "TEST",
          client: "200",
          baseUrl: "https://sap.example",
          git: null,
          verification: "unverified",
          credentialMode: "stored",
        },
      ],
    });
    const onNavigate = vi.fn();

    await using screen = await render(
      <SapProjectSettingsCard
        member={member}
        connection={{ environmentId: member.environmentId, httpBaseUrl: "http://callibri.local" }}
        apiClient={apiClient}
        isConnected
        canOperate
        showCheckout={false}
        onNavigateSapSettings={onNavigate}
      />,
    );

    const repoSwitch = screen.getByRole("switch", { name: "SAP-репозиторий" });
    await expect.element(repoSwitch).toBeVisible();
    await expect.element(repoSwitch).toHaveAttribute("aria-checked", "false");

    // Toggle SAP repository ON.
    await userEvent.click(repoSwitch);
    await expect.element(repoSwitch).toHaveAttribute("aria-checked", "true");

    const profileTrigger = screen.getByRole("combobox", { name: "Профиль SAP по умолчанию" });
    const autoAttachSwitch = screen.getByRole("switch", {
      name: "Автоматически привязывать новые worktree",
    });
    await expect.element(profileTrigger).toBeVisible();
    await expect.element(autoAttachSwitch).toBeDisabled();

    // Select ERP DEV -> autoAttachWorktrees turns ON automatically by default.
    await userEvent.click(profileTrigger);
    await userEvent.click(screen.getByRole("option", { name: "ERP DEV (DEV/100)" }));
    await expect.element(autoAttachSwitch).toBeEnabled();
    await expect.element(autoAttachSwitch).toHaveAttribute("aria-checked", "true");

    // Turn autoAttachWorktrees OFF explicitly.
    await userEvent.click(autoAttachSwitch);
    await expect.element(autoAttachSwitch).toHaveAttribute("aria-checked", "false");

    const setCalls = calls.filter((c) => c.method === "sap.projectSettings.set");
    expect(setCalls.map((c) => c.params)).toEqual([
      {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: true,
        defaultProfileId: null,
        autoAttachWorktrees: false,
      },
      {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: true,
        defaultProfileId: "prof-dev-100",
        autoAttachWorktrees: true,
      },
      {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: true,
        defaultProfileId: "prof-dev-100",
        autoAttachWorktrees: false,
      },
    ]);
  });

  it("shows a link button to /settings/sap when the environment has no SAP profiles configured", async () => {
    const member = makeMember({
      environmentId: EnvironmentId.make("env-phoenix"),
      environmentLabel: "phoenix",
    });
    const { apiClient } = makeFakeApiClient({
      environmentId: member.environmentId,
      initialSettings: {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: true,
        defaultProfileId: null,
        autoAttachWorktrees: false,
        updatedAt: "2026-12-09T12:00:00.000Z",
      },
      profiles: [],
    });
    const onNavigate = vi.fn();

    await using screen = await render(
      <SapProjectSettingsCard
        member={member}
        connection={{ environmentId: member.environmentId, httpBaseUrl: "http://phoenix.local" }}
        apiClient={apiClient}
        isConnected
        canOperate
        showCheckout
        onNavigateSapSettings={onNavigate}
      />,
    );

    const configureBtn = screen.getByRole("button", { name: /Настроить профили SAP/ });
    await expect.element(configureBtn).toBeVisible();
    await expect.element(screen.getByText(/phoenix · \/repos\/erp-abap/)).toBeVisible();

    await userEvent.click(configureBtn);
    expect(onNavigate).toHaveBeenCalledWith(member.environmentId);
  });

  it("warns cleanly when the saved defaultProfileId was deleted from the environment", async () => {
    const member = makeMember();
    const { apiClient } = makeFakeApiClient({
      environmentId: member.environmentId,
      initialSettings: {
        projectId: member.id,
        workspaceRoot: member.workspaceRoot,
        isSapRepository: true,
        defaultProfileId: "prof-deleted",
        autoAttachWorktrees: true,
        updatedAt: "2026-12-09T12:00:00.000Z",
      },
      profiles: [
        {
          id: "prof-dev-100",
          label: "ERP DEV",
          system: "DEV",
          client: "100",
          baseUrl: "https://sap.example",
          git: null,
          verification: "verified",
          credentialMode: "stored",
        },
      ],
    });

    await using screen = await render(
      <SapProjectSettingsCard
        member={member}
        connection={{ environmentId: member.environmentId, httpBaseUrl: "http://callibri.local" }}
        apiClient={apiClient}
        isConnected
        canOperate
        showCheckout={false}
        onNavigateSapSettings={vi.fn()}
      />,
    );

    await expect
      .element(screen.getByText(/Выбранный ранее профиль удалён или недоступен/))
      .toBeVisible();
    const autoAttachSwitch = screen.getByRole("switch", {
      name: "Автоматически привязывать новые worktree",
    });
    await expect.element(autoAttachSwitch).toBeDisabled();
  });
});

describe("SapProjectSettingsSection multi-environment gating", () => {
  it("renders only for checkouts whose environment has SAP ADE enabled and queries each environment's own endpoint", async () => {
    const envCallibri = EnvironmentId.make("env-callibri");
    const envPhoenix = EnvironmentId.make("env-phoenix");
    sapAdeState.availabilityByEnv.clear();
    sapAdeState.connectionByEnv.clear();
    sapAdeState.connectedEnvs.clear();
    sapAdeState.canOperateEnvs.clear();
    sapAdeState.navigateMock.mockReset();

    sapAdeState.availabilityByEnv.set(envCallibri, "enabled");
    sapAdeState.availabilityByEnv.set(envPhoenix, "disabled");
    sapAdeState.connectedEnvs.add(envCallibri);
    sapAdeState.connectedEnvs.add(envPhoenix);
    sapAdeState.canOperateEnvs.add(envCallibri);
    sapAdeState.connectionByEnv.set(envCallibri, {
      environmentId: envCallibri,
      httpBaseUrl: "http://callibri.test",
    });

    const fetchedUrls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith("/sap.projectSettings.get")) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              projectId: "proj-callibri",
              workspaceRoot: "/repos/callibri-sap",
              isSapRepository: true,
              defaultProfileId: "prof-cal",
              autoAttachWorktrees: true,
              updatedAt: "2026-12-09T12:00:00.000Z",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/sap.settings")) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              revision: 1,
              timeoutSeconds: 45,
              keyringAvailable: true,
              profiles: [
                {
                  id: "prof-cal",
                  label: "Callibri DEV",
                  system: "CAL",
                  client: "100",
                  baseUrl: "https://sap.cal",
                },
              ],
              projects: [],
              projectsTruncated: false,
              defaultGit: null,
              legacyCount: 0,
              legacyError: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: false, error: "not found" }), { status: 404 });
    });

    try {
      const members = [
        makeMember({
          id: ProjectId.make("proj-callibri"),
          environmentId: envCallibri,
          environmentLabel: "callibri",
          workspaceRoot: "/repos/callibri-sap",
          physicalProjectKey: "env-callibri::proj-callibri",
        }),
        makeMember({
          id: ProjectId.make("proj-phoenix"),
          environmentId: envPhoenix,
          environmentLabel: "phoenix",
          workspaceRoot: "/repos/phoenix-sap",
          physicalProjectKey: "env-phoenix::proj-phoenix",
        }),
      ] as unknown as readonly SidebarProjectGroupMember[];

      await using screen = await render(<SapProjectSettingsSection members={members} />);

      await expect.element(screen.getByText("SAP ADE Settings")).toBeVisible();
      await expect.element(screen.getByText(/callibri · \/repos\/callibri-sap/)).toBeVisible();
      await expect.element(screen.getByText(/Callibri DEV \(CAL\/100\)/).first()).toBeVisible();
      await expect.element(screen.getByText(/phoenix/)).not.toBeInTheDocument();
      expect(
        fetchedUrls.every((url) => url.startsWith("http://callibri.test/api/sap-ade/rpc/")),
      ).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
