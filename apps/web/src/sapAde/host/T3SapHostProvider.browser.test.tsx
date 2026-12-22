import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  TestSapHostProvider,
  createTestSapHost,
  useSapHost,
  type SapApiClient,
  type SapConnectionConfig,
  type SapHostAdapter,
} from "@sap-ade/ui";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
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
});
