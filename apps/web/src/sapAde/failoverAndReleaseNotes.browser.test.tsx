// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates ThreadErrorBanner failover wrapper and SidebarUpdateReleaseNotes without booting a live server.
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CHATGPT_WORKSPACE_USAGE_LIMIT_CODE } from "@t3tools/shared/usageLimits";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { ThreadErrorBanner } from "~/components/chat/ThreadErrorBanner";
import { SidebarUpdateReleaseNotes } from "~/components/sidebar/SidebarUpdateReleaseNotes";
import { render } from "../../test/render";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

const harness = vi.hoisted(() => ({
  providers: [] as ReadonlyArray<ServerProvider>,
  providersAtom: null as Atom.Atom<ReadonlyArray<ServerProvider>> | null,
  canOperate: true,
  thread: null as {
    readonly thread: {
      readonly modelSelection: { readonly instanceId: ProviderInstanceId; readonly model: string };
      readonly runtimeMode: "full-access";
      readonly interactionMode: "default";
    };
    readonly messages: ReadonlyArray<{
      readonly id: MessageId;
      readonly role: "user" | "assistant";
      readonly text: string;
    }>;
    readonly runs: ReadonlyArray<{ readonly status: string; readonly userMessageId: MessageId }>;
  } | null,
  setModelSelection: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<{ _tag: "Success" }>>(),
  startTurn: vi.fn<(...args: ReadonlyArray<unknown>) => Promise<{ _tag: "Success" }>>(),
}));

vi.mock(import("~/state/server"), () => ({
  serverEnvironment: {
    providersValueAtom: (() => harness.providersAtom!) as never,
  } as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => harness.canOperate,
}));
vi.mock(import("~/state/threads"), async (original) => ({
  ...(await original()),
  threadEnvironment: {
    setModelSelection: "setModelSelection" as never,
    startTurn: "startTurn" as never,
  } as never,
  useEnvironmentThread: (() => ({
    data: harness.thread ? Option.some(harness.thread) : Option.none(),
  })) as never,
}));
vi.mock(import("~/state/use-orchestration-command"), () => ({
  useOrchestrationCommand: ((command: unknown) =>
    command === "setModelSelection" ? harness.setModelSelection : harness.startTurn) as never,
}));

function makeProviders(): ReadonlyArray<ServerProvider> {
  return [
    {
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      status: "ready",
      availability: "available",
      auth: { status: "authenticated" },
      models: [
        { slug: "model-current", name: "Model Current", isLegacy: false },
        { slug: "model-alt-1", name: "Model Alt 1", isLegacy: false },
        { slug: "model-alt-2", name: "Model Alt 2", isLegacy: false },
      ],
    } as unknown as ServerProvider,
  ];
}

const baseUpdateState: DesktopUpdateState = {
  enabled: true,
  status: "downloaded",
  channel: "latest",
  currentVersion: "1.3.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: "1.3.1",
  downloadedVersion: "1.3.1",
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: 100,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: true,
};

function configureHarness(next: {
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly canOperate?: boolean;
  readonly thread?: (typeof harness)["thread"];
}): Disposable {
  harness.providers = next.providers ?? [];
  harness.providersAtom = Atom.make(harness.providers);
  harness.canOperate = next.canOperate ?? true;
  harness.thread = next.thread ?? null;
  harness.setModelSelection.mockReset();
  harness.startTurn.mockReset();
  return {
    [Symbol.dispose]() {
      harness.providers = [];
      harness.providersAtom = null;
      harness.canOperate = true;
      harness.thread = null;
      harness.setModelSelection.mockReset();
      harness.startTurn.mockReset();
    },
  };
}

describe("ThreadErrorBanner SAP failover seam", () => {
  it("delegates regular errors to the upstream error banner", async () => {
    using _harness = configureHarness({});
    await using screen = await render(
      <ThreadErrorBanner
        environmentId={envId}
        error="Plain upstream failure"
        errorCode="timeout"
        onDismiss={vi.fn()}
        threadId={threadId}
      />,
    );

    const alert = screen.container.querySelector('[data-variant="error"]');
    expect(alert).not.toBeNull();
    expect(screen.container.textContent).toContain("Plain upstream failure");
    expect(screen.container.querySelector('[data-slot="model-failover-retry-action"]')).toBeNull();
  });

  it("gives ChatGPT workspace usage limit precedence over FAILED_PRECONDITION text", async () => {
    using _harness = configureHarness({
      providers: makeProviders(),
      thread: {
        thread: {
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "model-current",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        messages: [{ id: MessageId.make("m-1"), role: "user", text: "Retry me" }],
        runs: [{ status: "failed", userMessageId: MessageId.make("m-1") }],
      },
    });

    await using screen = await render(
      <ThreadErrorBanner
        environmentId={envId}
        error="FAILED_PRECONDITION workspace limit"
        errorCode={CHATGPT_WORKSPACE_USAGE_LIMIT_CODE}
        onDismiss={vi.fn()}
        threadId={threadId}
      />,
    );

    expect(screen.container.querySelector('[data-variant="warning"]')).not.toBeNull();
    expect(screen.container.textContent).toContain("ChatGPT usage limit reached");
    expect(screen.container.querySelector('[data-slot="model-failover-retry-action"]')).toBeNull();
  });

  it("renders warning variant without retry CTA when thread context is absent", async () => {
    using _harness = configureHarness({});
    const onDismiss = vi.fn();
    await using screen = await render(
      <ThreadErrorBanner
        error="HTTP 400 FAILED_PRECONDITION: blocked"
        errorCode="FAILED_PRECONDITION"
        onDismiss={onDismiss}
      />,
    );

    expect(screen.container.querySelector('[data-variant="warning"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-slot="model-failover-retry-action"]')).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss error" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("switches to the chosen alternative model, retries the failed message, and dismisses", async () => {
    using _harness = configureHarness({
      providers: makeProviders(),
      thread: {
        thread: {
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "model-current",
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        messages: [
          { id: MessageId.make("m-1"), role: "user", text: "Original failed prompt" },
          { id: MessageId.make("m-2"), role: "assistant", text: "Partial" },
        ],
        runs: [{ status: "failed", userMessageId: MessageId.make("m-1") }],
      },
    });
    harness.setModelSelection.mockResolvedValue({ _tag: "Success" });
    harness.startTurn.mockResolvedValue({ _tag: "Success" });
    const onDismiss = vi.fn();

    await using screen = await render(
      <ThreadErrorBanner
        environmentId={envId}
        error="HTTP 400 FAILED_PRECONDITION: user location not supported"
        errorCode="FAILED_PRECONDITION"
        onDismiss={onDismiss}
        threadId={threadId}
      />,
    );

    expect(screen.container.querySelector('[data-variant="warning"]')).not.toBeNull();
    const select = screen.container.querySelector(
      '[data-slot="model-failover-select"]',
    ) as HTMLSelectElement;
    expect(select).not.toBeNull();

    await userEvent.selectOptions(select, "antigravity::model-alt-2");
    await userEvent.click(screen.getByRole("button", { name: "Switch model and retry" }));

    expect(harness.setModelSelection).toHaveBeenCalledWith({
      environmentId: envId,
      input: {
        threadId,
        modelSelection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "model-alt-2",
        },
      },
    });
    expect(harness.startTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: envId,
        input: expect.objectContaining({
          threadId,
          message: expect.objectContaining({
            role: "user",
            text: "Original failed prompt",
          }),
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "model-alt-2",
          },
        }),
      }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("SidebarUpdateReleaseNotes SAP releaseTag seam", () => {
  it("renders composite releaseTag URL and falls back to v<version> on invalid tag", async () => {
    const openExternal = vi.fn().mockResolvedValue(true);
    await using screen = await render(
      <SidebarUpdateReleaseNotes
        shell={{ openExternal }}
        state={{
          ...baseUpdateState,
          releaseNotes: [
            {
              version: "1.3.1",
              items: ["fix: valid tag"],
              totalItems: 1,
              releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
            },
            {
              version: "1.3.0",
              items: ["fix: invalid tag"],
              totalItems: 1,
              releaseTag: "bad tag?query=1",
            },
          ],
        }}
      />,
    );

    const links = Array.from(screen.container.querySelectorAll("a")).map((a) =>
      a.getAttribute("href"),
    );
    expect(links[0]).toMatch(/\/releases\/tag\/sap-ade-v1\.3\.1-t3\.0\.1\.16$/);
    expect(links[1]).toMatch(/\/releases\/tag\/v1\.3\.0$/);
  });
});
