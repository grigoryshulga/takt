import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import { BugReportAutoBanner, BugReportCard } from "@sap-ade/ui/bugreport";
import {
  TestSapHostProvider,
  createTestSapHost,
  useSapHost,
  type SapHostAdapter,
} from "@sap-ade/ui/host";
import {
  resetSapPrCoordinatorCachesForTests,
  useSapPrWorkspaceData,
  type UseSapPrWorkspaceDataResult,
} from "@sap-ade/ui/pr";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  SapSettingsScopeBar,
} from "@sap-ade/ui/settings";
import { useSapStore } from "@sap-ade/ui/store";
import {
  SapBadge,
  SapButton,
  SapCheckbox,
  SapEmptyState,
  SapField,
  SapIconButton,
  SapInput,
  SapSearchInput,
  SapSelect,
  SapSwitch,
  SapTabs,
  SapTargetBadge,
  SapTextarea,
} from "@sap-ade/ui/ui";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { createWorkspaceFocusController } from "~/lib/workspaceFocus";
import { render } from "../../../test/render";
import { McpAppFrameMinimal } from "../SapMcpAppMinimal";
import { T3SapHostProvider, toSapPrActionDeps } from "./T3SapHostProvider";

function HostControlsProbe(props: {
  readonly onCaptured?: ((host: SapHostAdapter) => void) | undefined;
  readonly onTabChange?: ((value: string) => void) | undefined;
  readonly onMenuSelect?: (() => void) | undefined;
}) {
  const host = useSapHost();
  const [dialogOpen, setDialogOpen] = useState(true);
  const { onCaptured } = props;
  useEffect(() => {
    onCaptured?.(host);
  }, [host, onCaptured]);
  const {
    Button,
    Badge,
    Input,
    Textarea,
    Checkbox,
    Switch,
    Select,
    Tooltip,
    DropdownMenu,
    ToggleGroup,
    Dialog,
    ConfirmDialog,
  } = host.controls;
  return (
    <div className="flex flex-col gap-2 p-4" data-locale={host.i18n.locale}>
      <Tooltip label="Подсказка">
        <Button data-testid="t3-host-btn" size="sm" variant="outline">
          {host.i18n.translate("Проверить #{number}", { number: 42 })}
        </Button>
      </Tooltip>
      <Badge data-testid="t3-host-badge" variant="success">
        DEV
      </Badge>
      <Input aria-label="Поиск" data-testid="t3-host-input" onChange={() => {}} value="ZCL_DEMO" />
      <Textarea
        aria-label="Заметка"
        data-testid="t3-host-textarea"
        onChange={() => {}}
        value="Текст"
      />
      <Checkbox
        aria-label="Флаг"
        checked
        data-testid="t3-host-checkbox"
        onCheckedChange={() => {}}
      />
      <Switch
        aria-label="Переключатель"
        checked
        data-testid="t3-host-switch"
        onCheckedChange={() => {}}
      />
      <Select
        aria-label="Среда"
        data-testid="t3-host-select"
        onValueChange={() => {}}
        options={[
          { value: "DEV", label: "DEV" },
          { value: "TEST", label: "TEST" },
        ]}
        value="DEV"
      />
      <DropdownMenu
        items={[
          {
            id: "open-thread",
            label: "Открыть в треде",
            onSelect: () => props.onMenuSelect?.(),
          },
          {
            id: "close-pr",
            label: "Закрыть PR",
            tone: "destructive",
            separatorBefore: true,
            onSelect: () => {},
          },
        ]}
        trigger={
          <Button data-testid="t3-host-menu-trigger" size="icon-xs" variant="ghost">
            ⋯
          </Button>
        }
      />
      <ToggleGroup
        aria-label="Вкладки PR"
        data-testid="t3-host-toggle-group"
        items={[
          { value: "overview", label: "Обзор" },
          { value: "code", label: "Код" },
          { value: "commits", label: "Коммиты" },
        ]}
        onValueChange={(next) => props.onTabChange?.(next)}
        value="overview"
      />
      <Dialog
        description="Описание диалога"
        footer={<span>Готово</span>}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        title="Диалог хоста"
      >
        <span>Тело диалога</span>
      </Dialog>
      <ConfirmDialog
        confirmLabel="Подтвердить"
        description="Выполнить операцию?"
        onConfirm={() => {}}
        onOpenChange={() => {}}
        open={false}
        title="Подтверждение"
      />
    </div>
  );
}

function HostTooltipProbe({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactElement;
}) {
  const { controls } = useSapHost();
  const HostTooltip = controls.Tooltip;
  return (
    <HostTooltip data-slot="sap-tooltip" label={label}>
      {children}
    </HostTooltip>
  );
}

describe("T3SapHostProvider", () => {
  const environmentId = EnvironmentId.make("env-host-test");
  const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread-host-test"));

  it("renders upstream T3 Code controls and wires SapPrActionDeps overrides", async () => {
    const connection: SapConnectionConfig = {
      environmentId,
      httpBaseUrl: "http://127.0.0.1:4100",
    };
    const fakeClient: SapApiClient = {
      environmentId,
      request: vi.fn(),
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
    };
    const readConnection = vi.fn(() => connection);
    const createClient = vi.fn(() => fakeClient);
    const hasOperateScope = vi.fn(() => true);
    const sendTurn = vi.fn(async () => ({ _tag: "Success" as const }));
    const openSettings = vi.fn();
    const toastAdd = vi.fn(() => "toast-1");
    const toastClose = vi.fn();
    const onTabChange = vi.fn();
    const onMenuSelect = vi.fn();

    let capturedHost: SapHostAdapter | null = null;

    await using screen = await render(
      <T3SapHostProvider
        agent={{ sendTurn }}
        availability="enabled"
        environment={{ readConnection, createClient, hasOperateScope }}
        environmentId={environmentId}
        isConnected
        navigation={{ openSettings }}
        threadRef={threadRef}
        toast={{ add: toastAdd, close: toastClose }}
      >
        <HostControlsProbe
          onCaptured={(host) => (capturedHost = host)}
          onMenuSelect={onMenuSelect}
          onTabChange={onTabChange}
        />
      </T3SapHostProvider>,
    );

    await expect.element(page.getByText("Диалог хоста")).toBeVisible();
    await expect.element(page.getByText("Тело диалога")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Close" }));
    await expect.element(screen.getByTestId("t3-host-btn")).toHaveTextContent("Проверить #42");
    await expect.element(screen.getByTestId("t3-host-badge")).toHaveTextContent("DEV");
    await expect.element(screen.getByTestId("t3-host-input")).toHaveValue("ZCL_DEMO");
    await expect.element(screen.getByTestId("t3-host-textarea")).toHaveValue("Текст");
    await expect.element(screen.getByTestId("t3-host-checkbox")).toBeVisible();
    await expect.element(screen.getByTestId("t3-host-switch")).toBeVisible();
    await expect.element(screen.getByTestId("t3-host-select")).toBeVisible();
    await expect.element(screen.getByTestId("t3-host-menu-trigger")).toBeVisible();
    await expect.element(screen.getByTestId("t3-host-toggle-group")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Код" }));
    expect(onTabChange).toHaveBeenCalledWith("code");

    await userEvent.click(screen.getByTestId("t3-host-menu-trigger"));
    await userEvent.click(page.getByRole("menuitem", { name: "Открыть в треде" }));
    expect(onMenuSelect).toHaveBeenCalledTimes(1);

    expect(capturedHost).not.toBeNull();
    expect(capturedHost!.environment.environmentId).toBe(environmentId);
    expect(capturedHost!.environment.availability).toBe("enabled");
    expect(capturedHost!.environment.isConnected).toBe(true);
    expect(capturedHost!.i18n.locale).toBe("en");

    const toastId = capturedHost!.toast.add({ type: "success", title: "Готово" });
    expect(toastId).toBe("toast-1");
    capturedHost!.toast.close(toastId);
    expect(toastAdd).toHaveBeenCalledWith({ type: "success", title: "Готово" });
    expect(toastClose).toHaveBeenCalledWith("toast-1");

    capturedHost!.navigation.openSettings?.({ section: "checks" });
    expect(openSettings).toHaveBeenCalledWith({ section: "checks" });

    const deps = toSapPrActionDeps(capturedHost!);
    expect(deps.readConnection?.(environmentId)).toBe(connection);
    expect(deps.createClient?.(connection)).toBe(fakeClient);
    expect(deps.hasOperateScope?.(environmentId)).toBe(true);
  });

  it("reuses an outer host provider when reuseIfPresent is enabled (including MCP Apps)", async () => {
    const outerHost = createTestSapHost({
      environment: { environmentId: "outer-env" },
    });
    const onCapturedEnv = vi.fn();

    function InnerProbe() {
      const host = useSapHost();
      useEffect(() => {
        onCapturedEnv(host.environment.environmentId);
      }, [host.environment.environmentId]);
      return <span data-testid="inner-env">{host.environment.environmentId}</span>;
    }

    await using screen = await render(
      <TestSapHostProvider host={outerHost}>
        <McpAppFrameMinimal kind="table-preview" title="MARA">
          <InnerProbe />
        </McpAppFrameMinimal>
      </TestSapHostProvider>,
    );

    await expect.element(screen.getByTestId("inner-env")).toHaveTextContent("outer-env");
    expect(onCapturedEnv).toHaveBeenCalledWith("outer-env");
  });

  it("merges explicit overrides on reuseIfPresent and creates a fresh host for a different environmentId", async () => {
    const outerOpenSettings = vi.fn();
    const overrideOpenSettings = vi.fn();
    const outerHost = createTestSapHost({
      environment: { environmentId: "env-a" },
      navigation: { openSettings: outerOpenSettings },
    });

    function Probe({ testId }: { readonly testId: string }) {
      const host = useSapHost();
      return (
        <host.controls.Button
          data-env={host.environment.environmentId}
          data-testid={testId}
          onClick={() => host.navigation.openSettings?.({ section: "checks" })}
          size="xs"
          variant="outline"
        >
          {host.environment.environmentId}
        </host.controls.Button>
      );
    }

    await using screen = await render(
      <TestSapHostProvider host={outerHost}>
        <T3SapHostProvider
          environmentId="env-a"
          navigation={{ openSettings: overrideOpenSettings }}
          reuseIfPresent
        >
          <Probe testId="same-env-probe" />
        </T3SapHostProvider>
        <T3SapHostProvider environmentId="env-b" reuseIfPresent>
          <Probe testId="other-env-probe" />
        </T3SapHostProvider>
      </TestSapHostProvider>,
    );

    const sameEnvBtn = screen.getByTestId("same-env-probe");
    const otherEnvBtn = screen.getByTestId("other-env-probe");
    await expect.element(sameEnvBtn).toHaveAttribute("data-env", "env-a");
    await expect.element(otherEnvBtn).toHaveAttribute("data-env", "env-b");

    await userEvent.click(sameEnvBtn);
    expect(overrideOpenSettings).toHaveBeenCalledWith({ section: "checks" });
    expect(outerOpenSettings).not.toHaveBeenCalled();
  });

  it("blocks Escape dismissal in T3Dialog when closeDisabled is true", async () => {
    const onOpenChange = vi.fn();

    function LockedDialogProbe() {
      const { controls } = useSapHost();
      return (
        <controls.Dialog
          closeDisabled
          onOpenChange={onOpenChange}
          open
          title="Заблокированный диалог"
        >
          <span>Выполняется операция</span>
        </controls.Dialog>
      );
    }

    await using screen = await render(
      <T3SapHostProvider>
        <LockedDialogProbe />
      </T3SapHostProvider>,
    );

    await expect.element(page.getByText("Заблокированный диалог")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
    await expect.element(screen.getByText("Заблокированный диалог")).toBeVisible();
  });

  it("provides a live host adapter to standalone McpAppFrameMinimal without an outer provider", async () => {
    const onCapturedHost = vi.fn<(host: SapHostAdapter) => void>();

    function StandaloneProbe() {
      const host = useSapHost();
      useEffect(() => {
        onCapturedHost(host);
      }, [host]);
      return (
        <host.controls.Button
          data-testid="standalone-mcp-btn"
          onClick={() => host.navigation.openSettings?.()}
          size="xs"
          variant="outline"
        >
          Открыть
        </host.controls.Button>
      );
    }

    await using screen = await render(
      <McpAppFrameMinimal kind="table-preview" title="SFLIGHT">
        <StandaloneProbe />
      </McpAppFrameMinimal>,
    );

    const btn = screen.getByTestId("standalone-mcp-btn");
    await expect.element(btn).toBeVisible();
    await userEvent.click(btn);
    expect(onCapturedHost).toHaveBeenCalled();
    const capturedHost = onCapturedHost.mock.calls.at(-1)?.[0];
    expect(capturedHost).toBeDefined();
    expect(typeof capturedHost!.environment.readConnection).toBe("function");
    expect(typeof capturedHost!.environment.createClient).toBe("function");
    expect(typeof capturedHost!.environment.hasOperateScope).toBe("function");
    expect(typeof capturedHost!.agent.sendTurn).toBe("function");
  });

  it("delegates SapButton, SapIconButton, SapBadge, and SapTooltip across all 4 themes at 360px width", async () => {
    function parseRgba(color: string): [number, number, number, number] {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 255) / 255];
    }

    function compositeOver(
      fg: [number, number, number, number],
      bg: [number, number, number, number],
    ): [number, number, number, number] {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
        1,
      ];
    }

    function luminance([r, g, b]: [number, number, number, number]): number {
      const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    }

    function contrastRatio(el: HTMLElement, baseBg: [number, number, number, number]): number {
      const style = getComputedStyle(el);
      const bg = compositeOver(parseRgba(style.backgroundColor), baseBg);
      const fg = compositeOver(parseRgba(style.color), bg);
      const l1 = Math.max(luminance(fg), luminance(bg));
      const l2 = Math.min(luminance(fg), luminance(bg));
      return (l1 + 0.05) / (l2 + 0.05);
    }

    const root = document.documentElement;
    const prevThemeId = root.dataset.themeId;
    const prevDark = root.classList.contains("dark");
    const prevColorScheme = root.style.colorScheme;
    const prevInlineVars = root.style.cssText;

    const themes = [
      { id: "takt-classic" as const, mode: "light" as const },
      { id: "takt-classic" as const, mode: "dark" as const },
      { id: "system" as const, mode: "light" as const },
      { id: "system" as const, mode: "dark" as const },
    ];

    try {
      for (const theme of themes) {
        applyThemePalette(theme.id, theme.mode);
        root.classList.toggle("dark", theme.mode === "dark");
        root.style.colorScheme = theme.mode;

        await using screen = await render(
          <T3SapHostProvider>
            <div
              className="flex w-[360px] flex-col gap-2 bg-background p-3 text-foreground"
              data-testid={`matrix-${theme.id}-${theme.mode}`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <SapButton
                  aria-haspopup="menu"
                  data-history-back="true"
                  data-testid="btn-outline"
                  size="compact"
                  variant="outline"
                >
                  Outline
                </SapButton>
                <SapButton data-testid="btn-default" size="xs" variant="default">
                  Default
                </SapButton>
                <SapButton data-testid="btn-warning" size="xs" variant="warning">
                  Warning
                </SapButton>
                <SapButton data-testid="btn-accent" size="xs" variant="accent">
                  Publish
                </SapButton>
                <SapButton
                  actionStatus="success"
                  data-testid="btn-success"
                  size="xs"
                  statusLabel="Done"
                >
                  Save
                </SapButton>
                <SapButton
                  actionStatus="error"
                  data-testid="btn-error"
                  size="xs"
                  statusLabel="Failed"
                >
                  Save
                </SapButton>
                <SapButton
                  data-testid="btn-pending"
                  pending
                  pendingLabel="Saving…"
                  size="xs"
                  variant="outline"
                >
                  Save
                </SapButton>
                <SapIconButton
                  data-testid="btn-icon"
                  icon={RefreshCwIcon}
                  label="Обновить данные"
                  size="icon-sm"
                  variant="outline"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <SapBadge
                  data-sap-env="dev"
                  data-testid="badge-success"
                  size="sm"
                  variant="success"
                >
                  OK
                </SapBadge>
                <SapBadge
                  data-stms-env="TEST"
                  data-stms-status="warning"
                  data-testid="badge-warning"
                  size="sm"
                  variant="warning"
                >
                  WARN
                </SapBadge>
                <SapBadge data-testid="badge-error" size="sm" variant="error">
                  ERR
                </SapBadge>
                <SapBadge data-testid="badge-info" size="sm" variant="info">
                  INFO
                </SapBadge>
                <SapTargetBadge profile={{ system: "DEV", client: "100" }} />
                <SapTargetBadge profile={{ system: "QAS", client: "200" }} />
                <SapTargetBadge emphasizePrd profile={{ system: "PRD", client: "300" }} />
                <HostTooltipProbe label="Подсказка на кнопке">
                  <SapButton data-testid="btn-tooltip-trigger" size="xs" variant="ghost">
                    Tip
                  </SapButton>
                </HostTooltipProbe>
                <HostTooltipProbe label="">
                  <SapBadge data-testid="badge-empty-tip" variant="secondary">
                    NoTip
                  </SapBadge>
                </HostTooltipProbe>
              </div>
            </div>
          </T3SapHostProvider>,
        );

        const surface = screen
          .getByTestId(`matrix-${theme.id}-${theme.mode}`)
          .element() as HTMLElement;
        expect(surface.scrollWidth).toBeLessThanOrEqual(surface.clientWidth);

        const baseBg = parseRgba(getComputedStyle(surface).backgroundColor);
        const outlineBtn = screen.getByTestId("btn-outline").element() as HTMLButtonElement;
        expect(outlineBtn.getAttribute("data-slot")).toBe("sap-button");
        expect(outlineBtn.getAttribute("aria-haspopup")).toBe("menu");
        expect(outlineBtn.getAttribute("data-history-back")).toBe("true");
        expect(getComputedStyle(outlineBtn).borderRadius).not.toBe("0px");

        const pendingBtn = screen.getByTestId("btn-pending").element() as HTMLButtonElement;
        expect(pendingBtn.disabled).toBe(true);
        expect(pendingBtn.getAttribute("aria-busy")).toBe("true");
        expect(pendingBtn.getAttribute("data-action-status")).toBe("pending");

        for (const testId of [
          "btn-outline",
          "btn-default",
          "btn-warning",
          "btn-accent",
          "btn-success",
          "btn-error",
          "badge-success",
          "badge-warning",
          "badge-error",
          "badge-info",
          "badge-empty-tip",
        ]) {
          const el = screen.getByTestId(testId).element() as HTMLElement;
          const ratio = contrastRatio(el, baseBg);
          expect(
            ratio,
            `${theme.id}/${theme.mode} ${testId} contrast ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(4.5);
        }

        const iconBtn = screen.getByTestId("btn-icon").element() as HTMLButtonElement;
        expect(iconBtn.getAttribute("data-slot")).toBe("sap-icon-button");
        expect(iconBtn.getAttribute("aria-label")).toBe("Обновить данные");

        const badgeSuccess = screen.getByTestId("badge-success").element() as HTMLElement;
        expect(badgeSuccess.getAttribute("data-sap-env")).toBe("dev");
        expect(badgeSuccess.querySelector(".sap-cap-trim")).not.toBeNull();

        if (theme.id === "takt-classic" && theme.mode === "light") {
          await userEvent.hover(iconBtn);
          await vi.waitFor(() => {
            const tip = document.querySelector<HTMLElement>('[data-slot="sap-tooltip"][data-open]');
            expect(tip).not.toBeNull();
            expect(tip?.textContent).toBe("Обновить данные");
            expect(contrastRatio(tip!, baseBg)).toBeGreaterThanOrEqual(4.5);
          });

          const tipBtn = screen.getByTestId("btn-tooltip-trigger").element() as HTMLElement;
          await userEvent.hover(tipBtn);
          await vi.waitFor(() => {
            const tips = Array.from(
              document.querySelectorAll<HTMLElement>('[data-slot="sap-tooltip"][data-open]'),
            );
            expect(tips.some((tip) => tip.textContent === "Подсказка на кнопке")).toBe(true);
          });
        }
      }
    } finally {
      root.style.cssText = prevInlineVars;
      if (prevThemeId === undefined) {
        delete root.dataset.themeId;
      } else {
        root.dataset.themeId = prevThemeId;
      }
      root.classList.toggle("dark", prevDark);
      root.style.colorScheme = prevColorScheme;
    }
  });

  it("handles auto-hydration on reconnect, independent diff/activity aborts, and A->B->A loading reset in useSapPrWorkspaceData", async () => {
    resetSapPrCoordinatorCachesForTests();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });

    const envId = "env-data-hook";
    let online = false;
    let resolveActivity!: (value: {
      entries: Array<{ id: string; kind: string; createdAt: string }>;
    }) => void;
    let activitySignal: AbortSignal | undefined;
    let diffCalls = 0;

    const fakeRequest = vi.fn(
      (method: string, _params: unknown, options?: { signal?: AbortSignal }) => {
        if (method === "sap.pr.get") {
          return Promise.resolve({
            pr: {
              id: "pr-hook-42",
              number: 42,
              repository: "sap-pr/dev-main",
              workspaceId: "ws-hook",
              profileId: "dev-main",
              baseEnv: "DEV",
              title: "Hook test PR",
              state: "open",
              commits: [],
              createdAt: "2026-12-20T09:00:00.000Z",
              updatedAt: "2026-12-20T10:00:00.000Z",
            },
          });
        }
        if (method === "sap.jobs.list") return Promise.resolve({ jobs: [] });
        if (method === "sap.pr.activity") {
          activitySignal = options?.signal;
          return new Promise((resolve) => {
            resolveActivity = resolve;
          });
        }
        if (method === "sap.pr.diff") {
          diffCalls += 1;
          return new Promise(() => {});
        }
        return Promise.resolve({});
      },
    ) as unknown as SapApiClient["request"];

    const fakeClient: SapApiClient = {
      environmentId: envId,
      request: fakeRequest,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
    };

    let latest!: UseSapPrWorkspaceDataResult;
    function WorkspaceProbe(props: { readonly commitOid: string; readonly isConnected: boolean }) {
      const data = useSapPrWorkspaceData({
        repository: "sap-pr/dev-main",
        prNumber: 42,
        commitOid: props.commitOid,
      });
      useEffect(() => {
        latest = data;
      }, [data]);
      return (
        <div
          data-activity-count={String(data.activity?.entries.length ?? 0)}
          data-connected={String(props.isConnected && data.isConnected)}
          data-diff-loading={String(data.diffLoading)}
          data-title={data.view?.metadata.title ?? ""}
        />
      );
    }

    function Harness(props: { readonly commitOid: string; readonly isConnected: boolean }) {
      return (
        <TestSapHostProvider
          environment={{
            environmentId: envId,
            isConnected: props.isConnected,
            readConnection: () =>
              online ? { environmentId: envId, httpBaseUrl: "http://127.0.0.1:4100" } : null,
            createClient: () => fakeClient,
          }}
        >
          <WorkspaceProbe commitOid={props.commitOid} isConnected={props.isConnected} />
        </TestSapHostProvider>
      );
    }

    await using screen = await render(<Harness commitOid="commit-a" isConnected={false} />);
    expect(fakeRequest).not.toHaveBeenCalled();

    // Reconnect triggers auto-hydration cleanly.
    online = true;
    await screen.rerender(<Harness commitOid="commit-a" isConnected />);
    await vi.waitFor(() => {
      expect(latest.view?.metadata.title).toBe("Hook test PR");
    });

    // Start both activity and diff requests; switching commitOid A -> B must NOT abort activity,
    // and switching B -> A must NOT leave diffLoading stuck true.
    void latest.refreshActivity();
    void latest.refreshDiff();
    await vi.waitFor(() => {
      expect(latest.diffLoading).toBe(true);
      expect(latest.activityLoading).toBe(true);
      expect(diffCalls).toBe(1);
    });

    await screen.rerender(<Harness commitOid="commit-b" isConnected />);
    expect(activitySignal?.aborted).toBe(false);

    await screen.rerender(<Harness commitOid="commit-a" isConnected />);
    expect(latest.diffLoading).toBe(false);
    expect(latest.activityLoading).toBe(true);

    resolveActivity({
      entries: [{ id: "act-1", kind: "comment", createdAt: "2026-12-20T10:00:00.000Z" }],
    });
    await vi.waitFor(() => {
      expect(latest.activity?.entries).toHaveLength(1);
      expect(latest.activityLoading).toBe(false);
    });
  });
});

function FormControlsMatrixProbe() {
  const [query, setQuery] = useState("ZCL_DEMO");
  const [where, setWhere] = useState("AUART = 'OR'");
  const [env, setEnv] = useState("");
  const [project, setProject] = useState("");
  const [checkedWithId, setCheckedWithId] = useState(false);
  const [checkedNoId, setCheckedNoId] = useState(true);

  return (
    <div className="flex w-full min-w-0 flex-col gap-3 bg-background p-3 text-foreground">
      <SapField error="Неверный URL" label="URL системы">
        <SapInput
          aria-label="URL системы"
          data-testid="fc-input-invalid"
          invalid
          onChange={() => {}}
          value="http://"
        />
      </SapField>
      <SapInput
        aria-label="Пароль"
        autoComplete="new-password"
        data-testid="fc-input-password"
        maxLength={32}
        onChange={() => {}}
        type="password"
        value="secret"
      />
      <SapInput
        aria-label="Дата"
        className="h-7 rounded-md font-mono text-xs sm:h-7"
        data-testid="fc-input-date"
        onChange={() => {}}
        type="date"
        value="2026-12-23"
      />
      <SapInput
        aria-label="Неактивно"
        data-testid="fc-input-disabled"
        disabled
        onChange={() => {}}
        value="readonly"
      />
      <SapSearchInput
        aria-label="Поиск объектов"
        className="h-6 rounded-md text-xs"
        data-testid="fc-search-input"
        onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder="Поиск..."
        size="compact"
        value={query}
      />
      <div
        className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-background px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring"
        data-testid="fc-where-wrapper"
      >
        <span className="shrink-0 font-mono text-3xs">WHERE</span>
        <SapInput
          aria-label="WHERE условие"
          className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-2xs shadow-none focus-visible:ring-0 sm:h-full dark:bg-transparent"
          data-testid="fc-where-input"
          onChange={(event) => setWhere(event.currentTarget.value)}
          size="compact"
          value={where}
        />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <SapSelect
          ariaLabel="Среда без выбора"
          className="min-w-0 flex-1"
          onValueChange={setEnv}
          options={[
            { value: "DEV", label: "DEV" },
            { value: "TEST", label: "TEST" },
          ]}
          placeholder="Выберите профиль SAP"
          value={env}
        />
        <SapSelect
          ariaLabel="Лимит"
          className="w-24 shrink-0"
          onValueChange={() => {}}
          options={[
            { value: "100", label: "100" },
            { value: "500", label: "500" },
          ]}
          size="compact"
          value="100"
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <label className="font-medium text-xs" htmlFor="fc-project-select">
          Git-проект
        </label>
        <SapSelect
          ariaLabel="Git-проект"
          id="fc-project-select"
          onValueChange={setProject}
          options={[
            { value: "", label: "По умолчанию" },
            { value: "takt", label: "Takt" },
          ]}
          placeholder="Выберите проект"
          value={project}
        />
      </div>
      <SapSelect
        ariaLabel="Неизвестное значение"
        onValueChange={() => {}}
        options={[
          { value: "", label: "По умолчанию" },
          { value: "takt", label: "Takt" },
        ]}
        placeholder="Выберите проект"
        value="stale-id"
      />
      <SapInput
        aria-label="Префиксный класс"
        className="focus:border-0 sm:h-7"
        data-testid="fc-input-prefixed"
        onChange={() => {}}
        value="ok"
      />
      <SapSelect
        ariaLabel="Отключенный список"
        disabled
        onValueChange={() => {}}
        options={[{ value: "DEV", label: "DEV" }]}
        value="DEV"
      />
      <SapCheckbox
        checked={checkedWithId}
        description="Сохранит текущие версии в worktree"
        id="fc-check-id"
        label="С идентификатором"
        onCheckedChange={setCheckedWithId}
      />
      <SapCheckbox
        checked={checkedNoId}
        label="Без идентификатора"
        onCheckedChange={setCheckedNoId}
      />
      <SapCheckbox
        checked
        disabled
        id="fc-check-disabled"
        label="Отключённый флаг"
        onCheckedChange={() => {}}
      />
    </div>
  );
}

describe("SapInput, SapSelect, SapCheckbox via T3SapHostProvider", () => {
  it("preserves form semantics, keyboard navigation, placeholder vs empty-value option, and single disabled opacity", async () => {
    await using screen = await render(
      <T3SapHostProvider>
        <FormControlsMatrixProbe />
      </T3SapHostProvider>,
    );

    const invalidInput = screen.getByTestId("fc-input-invalid");
    await expect.element(invalidInput).toHaveAttribute("aria-invalid", "true");

    const pwdInput = screen.getByTestId("fc-input-password");
    await expect.element(pwdInput).toHaveAttribute("autocomplete", "new-password");
    await expect.element(pwdInput).toHaveAttribute("maxlength", "32");
    await expect.element(pwdInput).toHaveAttribute("type", "password");

    const disabledInput = screen.getByTestId("fc-input-disabled");
    await expect.element(disabledInput).toBeDisabled();

    // Inner input must fit inside explicit h-7 / h-6 wrappers without vertical overflow.
    for (const testId of ["fc-input-date", "fc-search-input"]) {
      const inputEl = screen.container.querySelector<HTMLInputElement>(
        `[data-testid="${testId}"]`,
      )!;
      const wrapperEl = inputEl.closest<HTMLElement>('[data-slot="input-control"]')!;
      expect(inputEl.getBoundingClientRect().height).toBeLessThanOrEqual(
        wrapperEl.getBoundingClientRect().height + 1,
      );
    }

    // Inline WHERE input stays unstyled (no duplicate border inside parent wrapper).
    const whereInputEl = screen.container.querySelector<HTMLInputElement>(
      '[data-testid="fc-where-input"]',
    )!;
    const whereControlEl = whereInputEl.closest<HTMLElement>('[data-slot="input-control"]')!;
    expect(getComputedStyle(whereControlEl).borderTopWidth).toBe("0px");

    // SearchIcon stays visible above Input's relative bg-background wrapper.
    const searchEl = screen.container.querySelector<HTMLInputElement>(
      '[data-testid="fc-search-input"]',
    )!;
    const searchIcon = searchEl
      .closest('[data-slot="input-control"]')!
      .parentElement!.querySelector("svg")!;
    expect(Number(getComputedStyle(searchIcon).zIndex)).toBeGreaterThanOrEqual(1);

    // SapSelect: unmatched value="" renders placeholder; explicit { value: "" } option renders its label.
    const envTrigger = screen.getByRole("combobox", { name: "Среда без выбора" });
    await expect.element(envTrigger).toHaveTextContent("Выберите профиль SAP");

    const projectTrigger = screen.getByRole("combobox", { name: "Git-проект" });
    await expect.element(projectTrigger).toHaveTextContent("По умолчанию");
    await expect.element(projectTrigger).toHaveAttribute("id", "fc-project-select");
    const envValueEl = envTrigger
      .element()
      .querySelector<HTMLElement>('[data-slot="select-value"]')!;
    const projectValueEl = projectTrigger
      .element()
      .querySelector<HTMLElement>('[data-slot="select-value"]')!;
    expect(getComputedStyle(projectValueEl).color).not.toBe(getComputedStyle(envValueEl).color);

    // Keyboard navigation on SapSelect: ArrowDown opens/selects, Enter commits, Escape closes.
    const envTriggerEl = envTrigger.element() as HTMLButtonElement;
    envTriggerEl.focus();
    await expect.element(envTrigger).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("option", { name: "DEV" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("option", { name: "DEV" })).not.toBeInTheDocument();

    await userEvent.click(envTrigger);
    await userEvent.click(page.getByRole("option", { name: "TEST" }));
    await expect.element(envTrigger).toHaveTextContent("TEST");

    // Narrow w-24 SapSelect overrides upstream min-w-36 cleanly.
    const limitTrigger = screen.getByRole("combobox", { name: "Лимит" }).element();
    expect(limitTrigger.getBoundingClientRect().width).toBeLessThanOrEqual(100);

    // Unmatched non-empty value shows placeholder instead of aliasing onto { value: "" }.
    await expect
      .element(screen.getByRole("combobox", { name: "Неизвестное значение" }))
      .toHaveTextContent("Выберите проект");

    // Variant-prefixed classes (focus:border-0, sm:h-7) do not trigger base unstyled/h-full overrides.
    const prefixedInputEl = screen.container.querySelector<HTMLInputElement>(
      '[data-testid="fc-input-prefixed"]',
    )!;
    const prefixedControlEl = prefixedInputEl.closest<HTMLElement>('[data-slot="input-control"]')!;
    expect(getComputedStyle(prefixedControlEl).borderTopWidth).not.toBe("0px");
    expect(prefixedControlEl.className).not.toContain("[&>input]:h-full");

    // Disabled SapSelect.
    await expect
      .element(screen.getByRole("combobox", { name: "Отключенный список" }))
      .toBeDisabled();

    // SapCheckbox: label click toggles both with id and without id; Space toggles via keyboard.
    const checkWithId = screen.getByRole("checkbox", { name: /С идентификатором/ });
    await expect.element(checkWithId).not.toBeChecked();
    await userEvent.click(screen.getByText("С идентификатором"));
    await expect.element(checkWithId).toBeChecked();
    await userEvent.keyboard(" ");
    await expect.element(checkWithId).not.toBeChecked();

    const checkNoId = screen.getByRole("checkbox", { name: "Без идентификатора" });
    await expect.element(checkNoId).toBeChecked();
    await userEvent.click(screen.getByText("Без идентификатора"));
    await expect.element(checkNoId).not.toBeChecked();

    // Disabled SapCheckbox applies opacity once (~0.64), not double-multiplied (~0.41).
    const disabledLabel = screen.getByText("Отключённый флаг").element().closest("label")!;
    const disabledCheckbox = disabledLabel.querySelector<HTMLElement>('[data-slot="checkbox"]')!;
    expect(Number(getComputedStyle(disabledLabel).opacity)).toBe(1);
    expect(Number(getComputedStyle(disabledCheckbox).opacity)).toBeGreaterThan(0.55);
  });

  it("renders cleanly at 360px and 420px across all 4 themes with zero horizontal overflow", async () => {
    const themes = [
      { theme: "takt-classic", appearance: "light", expectThemeId: "takt-classic" },
      { theme: "takt-classic", appearance: "dark", expectThemeId: "takt-classic" },
      { theme: "system", appearance: "light", expectThemeId: undefined },
      { theme: "system", appearance: "dark", expectThemeId: undefined },
    ] as const;

    const container = document.createElement("div");
    await using _screen = await render(
      <T3SapHostProvider>
        <FormControlsMatrixProbe />
      </T3SapHostProvider>,
      { container },
    );

    const prevTheme = document.documentElement.dataset.themeId;
    const prevDark = document.documentElement.classList.contains("dark");
    try {
      for (const mode of themes) {
        document.documentElement.classList.toggle("dark", mode.appearance === "dark");
        applyThemePalette(mode.theme, mode.appearance);
        expect(document.documentElement.dataset.themeId).toBe(mode.expectThemeId);

        for (const width of [360, 420]) {
          container.style.width = `${width}px`;
          await vi.waitFor(() => {
            expect(
              container.scrollWidth,
              `overflow in ${mode.theme}/${mode.appearance} @ ${width}px`,
            ).toBeLessThanOrEqual(container.clientWidth + 1);
            const rootRect = container.getBoundingClientRect();
            for (const el of container.querySelectorAll<HTMLElement>(
              '[data-slot="input-control"], [data-slot="sap-select"], [data-slot="sap-checkbox"]',
            )) {
              const rect = el.getBoundingClientRect();
              expect(rect.right).toBeLessThanOrEqual(rootRect.right + 1);
            }
          });
        }
      }
    } finally {
      applyThemePalette("system", prevDark ? "dark" : "light");
      if (prevTheme === undefined) {
        delete document.documentElement.dataset.themeId;
      } else {
        document.documentElement.dataset.themeId = prevTheme;
      }
      document.documentElement.classList.toggle("dark", prevDark);
    }
  });

  it("blocks Cancel, Confirm, Escape, and backdrop dismissal in T3ConfirmDialog while busy=true", async () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();

    function BusyConfirmProbe({ busy }: { readonly busy: boolean }) {
      const { controls } = useSapHost();
      return (
        <controls.ConfirmDialog
          busy={busy}
          cancelLabel="Отмена"
          confirmLabel="Удалить профиль"
          data-slot="sap-confirm-dialog"
          description="Профиль будет удалён без возможности отмены."
          onConfirm={onConfirm}
          onOpenChange={onOpenChange}
          open
          title="Удалить профиль SAP?"
          tone="danger"
        />
      );
    }

    await using screen = await render(
      <T3SapHostProvider>
        <BusyConfirmProbe busy />
      </T3SapHostProvider>,
    );

    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    expect(document.querySelector('[data-slot="sap-confirm-dialog"]')).not.toBeNull();

    const cancelButton = page.getByRole("button", { name: "Отмена" });
    const confirmButton = page.getByRole("button", { name: "Удалить профиль" });
    await expect.element(cancelButton).toBeDisabled();
    await expect.element(confirmButton).toBeDisabled();
    await expect.element(confirmButton).toHaveAttribute("aria-busy", "true");

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();

    const backdrop = document.querySelector<HTMLElement>('[data-slot="alert-dialog-backdrop"]');
    expect(backdrop).not.toBeNull();
    backdrop!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    backdrop!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
    await expect.element(dialog).toBeVisible();

    await screen.rerender(
      <T3SapHostProvider>
        <BusyConfirmProbe busy={false} />
      </T3SapHostProvider>,
    );
    await expect.element(cancelButton).toBeEnabled();
    await expect.element(confirmButton).toBeEnabled();
    await expect.element(confirmButton).not.toHaveAttribute("aria-busy");

    await userEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("delegates T3Dialog focus trap, Escape, headerBadge naming, maxWidth, and flushBody to upstream Dialog", async () => {
    const onOpenChange = vi.fn();

    function ModalProbe(props: { readonly open: boolean; readonly flushBody?: boolean }) {
      const { controls } = useSapHost();
      return (
        <div>
          <button data-testid="outside-trigger" type="button">
            Открыть
          </button>
          <controls.Dialog
            className="max-h-full sm:max-h-[85dvh] sm:max-w-[60rem]"
            data-slot="sap-modal"
            description="Подзаголовок сверки"
            flushBody={props.flushBody}
            footer={<button type="button">Готово</button>}
            headerBadge={<span>DEV</span>}
            onOpenChange={onOpenChange}
            open={props.open}
            title="Сверка с SAP"
          >
            <input aria-label="Комментарий" data-testid="modal-input" type="text" />
          </controls.Dialog>
        </div>
      );
    }

    await page.viewport(1280, 800);
    await using screen = await render(
      <T3SapHostProvider>
        <ModalProbe open />
      </T3SapHostProvider>,
    );

    const dialog = page.getByRole("dialog", { name: "Сверка с SAP" });
    await expect.element(dialog).toBeVisible();
    const popup = document.querySelector<HTMLElement>('[data-slot="dialog-popup"]');
    expect(popup).not.toBeNull();
    expect(popup!.querySelector('[data-slot="sap-modal"]')).not.toBeNull();
    expect(popup!.getBoundingClientRect().width).toBeGreaterThan(512);

    const input = page.getByTestId("modal-input");
    await userEvent.click(input);
    for (let i = 0; i < 6; i += 1) {
      await userEvent.tab();
      await vi.waitFor(() => {
        const active = document.activeElement;
        expect(
          popup!.contains(active),
          `Tab #${i + 1} escaped dialog popup to: ${active?.tagName} (${active?.getAttribute("data-slot") ?? active?.getAttribute("data-base-ui-focus-guard") ?? active?.textContent?.slice(0, 30) ?? "none"})`,
        ).toBe(true);
      });
    }

    await screen.rerender(
      <T3SapHostProvider>
        <ModalProbe flushBody open />
      </T3SapHostProvider>,
    );
    expect(document.querySelector('[data-slot="dialog-panel"]')).toBeNull();

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("delegates SapTabs tabs/toggle roles, keyboard skipping, and non-deselecting toggle clicks", async () => {
    const onTabChange = vi.fn();
    const onToggleChange = vi.fn();

    function TabsProbe() {
      const [tab, setTab] = useState("overview");
      const [mode, setMode] = useState("all");
      return (
        <div className="flex flex-col gap-3 p-4">
          <SapTabs
            ariaLabel="Разделы"
            dataSlot="probe-tabs"
            items={[
              { id: "overview", label: "Обзор", badge: 2 },
              { id: "locked", label: "Закрыто", disabled: true },
              { id: "code", label: "Код" },
            ]}
            onValueChange={(next) => {
              setTab(next);
              onTabChange(next);
            }}
            size="sm"
            value={tab}
          />
          <SapTabs
            ariaLabel="Фильтр"
            dataSlot="probe-toggle"
            items={[
              { id: "all", label: "Все" },
              { id: "mine", label: "Мои", ariaLabel: "Мои (DEV)", tooltip: "Только мои записи" },
            ]}
            onValueChange={(next) => {
              setMode(next);
              onToggleChange(next);
            }}
            selectionMode="toggle"
            size="sm"
            value={mode}
          />
        </div>
      );
    }

    await using screen = await render(
      <T3SapHostProvider>
        <TabsProbe />
      </T3SapHostProvider>,
    );

    const tablist = screen.container.querySelector<HTMLElement>('[data-slot="probe-tabs"]')!;
    expect(tablist.getAttribute("role")).toBe("tablist");
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(3);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs[0]!.hasAttribute("aria-pressed")).toBe(false);
    expect(tabs[1]!.getAttribute("aria-disabled")).toBe("true");

    tabs[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("false");
    expect(onTabChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{ArrowRight}");
    const codeTab = screen.getByRole("tab", { name: "Код" });
    await expect.element(codeTab).toHaveFocus();
    await expect.element(codeTab).toHaveAttribute("aria-selected", "false");
    expect(onTabChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    await expect.element(codeTab).toHaveAttribute("aria-selected", "true");
    expect(onTabChange).toHaveBeenCalledWith("code");

    const toggleGroup = screen.container.querySelector<HTMLElement>('[data-slot="probe-toggle"]')!;
    expect(toggleGroup.getAttribute("role")).toBe("group");
    const allBtn = toggleGroup.querySelector<HTMLButtonElement>("button:first-child")!;
    expect(allBtn.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(allBtn);
    expect(allBtn.getAttribute("aria-pressed")).toBe("true");
    expect(onToggleChange).not.toHaveBeenCalled();

    const mineBtn = screen.getByRole("button", { name: "Мои (DEV)" });
    await userEvent.hover(mineBtn);
    await expect.element(page.getByText("Только мои записи")).toBeVisible();
  });

  it("does not switch SapTabs when workspace focus recovery focuses an inactive tab after a submit button becomes disabled", async () => {
    const controller = createWorkspaceFocusController(document);
    const onTabChange = vi.fn();

    function RepositorySearchFocusProbe() {
      const [surface, setSurface] = useState<"worktree" | "repository">("repository");
      const [pending, setPending] = useState(false);

      return (
        <div data-workspace-area="panel">
          <div data-right-panel-surface-content>
            <SapTabs
              ariaLabel="Разделы SAP"
              dataSlot="panel-tabs"
              items={[
                { id: "objects", label: "Объекты" },
                { id: "transports", label: "Транспорты" },
              ]}
              onValueChange={(next) => {
                onTabChange(next);
                setSurface("worktree");
              }}
              size="sm"
              value={surface === "worktree" ? "objects" : ""}
            />
            {surface === "repository" ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  setPending(true);
                }}
              >
                <SapButton disabled={pending} pending={pending} pendingLabel="Ищем…" type="submit">
                  Найти
                </SapButton>
              </form>
            ) : (
              <div data-testid="worktree-fallback">Worktree</div>
            )}
          </div>
        </div>
      );
    }

    try {
      await using screen = await render(
        <T3SapHostProvider>
          <RepositorySearchFocusProbe />
        </T3SapHostProvider>,
      );

      const objectsTab = screen.getByRole("tab", { name: "Объекты" });
      await expect.element(objectsTab).toHaveAttribute("aria-selected", "false");

      const submitBtn = screen.getByRole("button", { name: "Найти" });
      await userEvent.click(submitBtn);
      await expect.element(screen.getByRole("button", { name: "Ищем…" })).toBeDisabled();

      // Wait for focusout -> requestAnimationFrame focus recovery in workspaceFocus.
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(objectsTab.element());
      });
      expect(onTabChange).not.toHaveBeenCalled();
      expect(screen.container.querySelector('[data-testid="worktree-fallback"]')).toBeNull();
    } finally {
      controller.dispose();
    }
  });

  it("renders SapTabs, T3Dialog, and T3ConfirmDialog cleanly across 4 themes at narrow and desktop widths", async () => {
    const themes = [
      { themeId: "takt-classic", dark: false },
      { themeId: "takt-classic", dark: true },
      { themeId: undefined, dark: false },
      { themeId: undefined, dark: true },
    ] as const;

    function ThemeMatrixProbe({ width }: { readonly width: 360 | 420 | 1280 }) {
      const { controls } = useSapHost();
      return (
        <div className="bg-background p-3 text-foreground" style={{ width }}>
          <SapTabs
            ariaLabel="Режимы"
            dataSlot="theme-tabs"
            items={[
              { id: "objects", label: "Объекты" },
              { id: "transports", label: "Транспорты", badge: 4 },
            ]}
            onValueChange={() => {}}
            size="sm"
            value="objects"
          />
          <controls.Dialog
            className="max-h-full sm:max-h-[85dvh] sm:max-w-[60rem]"
            data-slot="sap-modal"
            description="Проверка темы и геометрии"
            footer={<span>Подвал</span>}
            headerBadge={<span>DEV</span>}
            onOpenChange={() => {}}
            open={width !== 420}
            title="Очень длинный заголовок модального окна публикации SAP"
          >
            <p>Содержимое окна</p>
          </controls.Dialog>
          <controls.ConfirmDialog
            confirmLabel="Удалить"
            data-slot="sap-confirm-dialog"
            description="Подтвердите действие."
            onConfirm={() => {}}
            onOpenChange={() => {}}
            open={width === 420}
            title="Подтверждение"
            tone="danger"
          />
        </div>
      );
    }

    const assertSurface = (root: HTMLElement, label: string) => {
      expect(root.scrollWidth, `${label} horizontal overflow`).toBeLessThanOrEqual(
        root.clientWidth + 1,
      );
      for (const el of root.querySelectorAll<HTMLElement>("*")) {
        expect(
          Number.parseFloat(getComputedStyle(el).borderLeftWidth),
          `${label} thick left border`,
        ).toBeLessThanOrEqual(1);
      }
    };

    try {
      for (const theme of themes) {
        if (theme.themeId) {
          document.documentElement.dataset.themeId = theme.themeId;
        } else {
          delete document.documentElement.dataset.themeId;
        }
        document.documentElement.classList.toggle("dark", theme.dark);

        for (const width of [360, 420, 1280] as const) {
          await page.viewport(width, 844);
          await using screen = await render(
            <T3SapHostProvider>
              <ThemeMatrixProbe width={width} />
            </T3SapHostProvider>,
          );

          const tabs = screen.container.querySelector<HTMLElement>('[data-slot="theme-tabs"]')!;
          assertSurface(
            tabs,
            `${theme.themeId ?? "default"}-${theme.dark ? "dark" : "light"}-${width}-tabs`,
          );

          const activeTab = tabs.querySelector<HTMLElement>('[aria-selected="true"]')!;
          const tabStyle = getComputedStyle(activeTab);
          expect(tabStyle.color).not.toBe(tabStyle.backgroundColor);

          const popupSelector =
            width === 420 ? '[data-slot="alert-dialog-popup"]' : '[data-slot="dialog-popup"]';
          const popup = document.querySelector<HTMLElement>(popupSelector)!;
          expect(popup).not.toBeNull();
          assertSurface(
            popup,
            `${theme.themeId ?? "default"}-${theme.dark ? "dark" : "light"}-${width}-popup`,
          );

          if (width === 360) {
            const titleEl = popup.querySelector<HTMLElement>('[data-slot="dialog-title"]')!;
            const closeEl = popup.querySelector<HTMLElement>('button[aria-label="Close"]')!;
            expect(titleEl.getBoundingClientRect().right).toBeLessThanOrEqual(
              closeEl.getBoundingClientRect().left + 1,
            );
          }
        }
      }
    } finally {
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    }
  });

  it("renders cleaned theme-only controls and bug report surfaces across 4 themes at narrow and desktop widths (#235)", async () => {
    const root = document.documentElement;
    const prevThemeId = root.dataset.themeId;
    const prevDark = root.classList.contains("dark");
    const prevColorScheme = root.style.colorScheme;
    const prevInlineVars = root.style.cssText;

    const themes = [
      { id: "takt-classic" as const, mode: "light" as const },
      { id: "takt-classic" as const, mode: "dark" as const },
      { id: "system" as const, mode: "light" as const },
      { id: "system" as const, mode: "dark" as const },
    ];

    const record = {
      reportId: "rep-235",
      status: "pending_consent" as const,
      mode: "consent" as const,
      fingerprint: "fp-235",
      draft: {
        title: "Таймаут активации при проверке ATC",
        summary: "Preflight вернул 504.",
        stepsToReproduce: "1. Запустить публикацию в DEV.",
        expected: "Проверка завершается.",
        actual: "HTTP 504.",
        severity: "high" as const,
        component: "sidecar" as const,
      },
      metadata: {
        taktVersion: "1.5.0",
        sidecarVersion: "1.5.0",
        os: "Linux x86_64",
        environment: "DEV" as const,
      },
      redactionsApplied: [],
      createdAt: "2026-12-23T10:00:00.000Z",
      updatedAt: "2026-12-23T10:00:00.000Z",
    };

    const parseRgba = (color: string): [number, number, number, number] => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) return [0, 0, 0, 1];
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, (data[3] ?? 255) / 255];
    };
    const compositeOver = (
      fg: [number, number, number, number],
      bg: [number, number, number, number],
    ): [number, number, number, number] => {
      const a = fg[3];
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
        1,
      ];
    };
    const relLuminance = ([r, g, b]: [number, number, number, number]) => {
      const ch = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
    };
    const contrastRatio = (el: HTMLElement): number => {
      const chain: HTMLElement[] = [];
      let node: HTMLElement | null = el;
      while (node) {
        chain.push(node);
        node = node.parentElement;
      }
      let bg: [number, number, number, number] = [255, 255, 255, 1];
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        bg = compositeOver(parseRgba(getComputedStyle(chain[i]!).backgroundColor), bg);
      }
      const fg = compositeOver(parseRgba(getComputedStyle(el).color), bg);
      const l1 = relLuminance(fg);
      const l2 = relLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    try {
      for (const theme of themes) {
        applyThemePalette(theme.id, theme.mode);
        root.classList.toggle("dark", theme.mode === "dark");
        root.style.colorScheme = theme.mode;

        for (const width of [360, 420, 1280, 1440] as const) {
          await page.viewport(width, 900);
          await using screen = await render(
            <T3SapHostProvider>
              <div
                className="flex flex-col gap-3 bg-background p-3 text-foreground"
                data-testid={`css-cleanup-${theme.id}-${theme.mode}-${width}`}
                style={{ width }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <SapTargetBadge profile={{ system: "DEV", client: "100" }} />
                  <SapTargetBadge profile={{ system: "TEST", client: "200" }} />
                  <SapTargetBadge emphasizePrd profile={{ system: "PRD", client: "300" }} />
                  <SapTargetBadge profile={{ system: "CUSTOM", client: "100" }} />
                </div>
                <SapTextarea
                  aria-label="JSON правил"
                  className="min-h-24 resize-y"
                  mono
                  onChange={() => {}}
                  rows={3}
                  spellCheck={false}
                  value='{"rules":[]}'
                />
                <SapSwitch
                  aria-label="Включить правила"
                  checked
                  label="Архитектурные правила"
                  onCheckedChange={() => {}}
                />
                <SapSettingsScopeBar
                  environments={[
                    { environmentId: "local", label: "local", isLocal: true, online: true },
                  ]}
                  onSelectEnvironment={() => {}}
                  onSelectProject={() => {}}
                  projects={[{ id: "erp", label: "sap-erp" }]}
                  selectedEnvironmentId={SAP_SCOPE_ALL_ENVIRONMENTS}
                  selectedProjectId={SAP_SCOPE_ALL_PROJECTS}
                />
                <BugReportAutoBanner
                  gitlabProject="team/takt"
                  onOpenSettings={() => {}}
                  record={{
                    ...record,
                    status: "submitted",
                    mode: "auto",
                    issueIid: 235,
                    issueUrl: "https://gitlab.example.com/team/takt/-/issues/235",
                  }}
                />
                <BugReportCard
                  gitlabProject="team/takt"
                  onConfirm={() => {}}
                  onReject={() => {}}
                  record={record}
                />
                <SapEmptyState
                  description="Добавьте пакет или объект для анализа."
                  icon={RefreshCwIcon}
                  title="Нет данных"
                />
              </div>
            </T3SapHostProvider>,
          );

          const label = `${theme.id}-${theme.mode}-${width}`;
          const hostEl = screen.container.querySelector<HTMLElement>(
            `[data-testid="css-cleanup-${theme.id}-${theme.mode}-${width}"]`,
          )!;
          expect(hostEl.scrollWidth, `${label} overflow`).toBeLessThanOrEqual(
            hostEl.clientWidth + 1,
          );
          for (const el of hostEl.querySelectorAll<HTMLElement>("*")) {
            expect(
              Number.parseFloat(getComputedStyle(el).borderLeftWidth),
              `${label} thick left border`,
            ).toBeLessThanOrEqual(1);
          }

          const textareaControl = hostEl.querySelector<HTMLElement>(
            '[data-slot="textarea-control"]',
          )!;
          const textarea = textareaControl.querySelector<HTMLTextAreaElement>(
            '[data-slot="sap-textarea"]',
          )!;
          expect(textarea).not.toBeNull();
          expect(getComputedStyle(textarea).resize, `${label} textarea resize`).toBe("vertical");
          expect(getComputedStyle(textarea).fontFamily, `${label} textarea mono`).toBe(
            getComputedStyle(textareaControl).fontFamily,
          );
          expect(getComputedStyle(textarea).fontSize, `${label} textarea text-xs`).toBe("12px");
          expect(hostEl.querySelector('[data-slot="switch"]')?.getAttribute("aria-label")).toBe(
            "Включить правила",
          );
          expect(
            hostEl
              .querySelector('[data-slot="sap-settings-scope-bar"] button')
              ?.getAttribute("data-slot"),
          ).toBe("sap-scope-project");

          const autoLink = hostEl.querySelector<HTMLElement>(
            '[data-slot="sap-bug-report-auto-banner"] a',
          )!;
          expect(
            contrastRatio(autoLink),
            `${label} auto banner link contrast`,
          ).toBeGreaterThanOrEqual(3);

          for (const env of ["dev", "test", "prd"] as const) {
            const badge = hostEl.querySelector<HTMLElement>(
              `[data-sap-env="${env}"] [data-slot="sap-badge"]`,
            )!;
            expect(contrastRatio(badge), `${label} ${env} badge contrast`).toBeGreaterThanOrEqual(
              3,
            );
          }
        }
      }
    } finally {
      root.style.cssText = prevInlineVars;
      root.style.colorScheme = prevColorScheme;
      root.classList.toggle("dark", prevDark);
      if (prevThemeId !== undefined) {
        root.dataset.themeId = prevThemeId;
      } else {
        delete root.dataset.themeId;
      }
    }
  });
});
