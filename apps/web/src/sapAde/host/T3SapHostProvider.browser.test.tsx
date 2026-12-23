import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  SapBadge,
  SapButton,
  SapIconButton,
  SapTargetBadge,
  TestSapHostProvider,
  createTestSapHost,
  resetSapPrCoordinatorCachesForTests,
  useSapHost,
  useSapPrWorkspaceData,
  useSapStore,
  type SapApiClient,
  type SapConnectionConfig,
  type SapHostAdapter,
  type UseSapPrWorkspaceDataResult,
} from "@sap-ade/ui";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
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
