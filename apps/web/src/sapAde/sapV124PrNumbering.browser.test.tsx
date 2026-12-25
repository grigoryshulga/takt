import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { SapDiffToolbar } from "@sap-ade/ui/diff";
import type { DiffSnapshotPayload } from "@sap-ade/ui/models";
import { SapRightPanel } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw, stubGlobal } from "../../test/render";

import { TooltipProvider } from "../components/ui/tooltip";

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

const reviewDigest = "d".repeat(64);
const samplePatch = [
  "diff --git a/zcl_discount.clas.abap b/zcl_discount.clas.abap",
  "--- a/zcl_discount.clas.abap",
  "+++ b/zcl_discount.clas.abap",
  "@@ -1,3 +1,3 @@",
  " METHOD calc_discount.",
  "-  rv_amount = iv_amount * '0.90'.",
  "+  rv_amount = iv_amount * '0.85'.",
  " ENDMETHOD.",
  "",
].join("\n");

function buildDiffPayload(input: {
  readonly workspaceId: string;
  readonly id: string;
  readonly displayRef?: string;
  readonly body?: string;
  readonly canApprove?: boolean;
  readonly supersededBy?: string;
  readonly supersededByRef?: string;
  readonly withdrawnByAgent?: boolean;
  readonly withdrawReason?: string;
}): DiffSnapshotPayload {
  const metadata = {
    version: 1 as const,
    workspaceId: input.workspaceId,
    token: `tok-${input.id}`,
    reviewDigest,
    title: "CLAS ZCL_DISCOUNT",
    target: { type: "CLAS", name: "ZCL_DISCOUNT" },
    files: [{ path: "zcl_discount.clas.abap", status: "modified", added: 1, deleted: 1 }],
    warnings: [],
    ...(input.displayRef ? { displayRef: input.displayRef } : {}),
    ...(input.body !== undefined ? { body: input.body } : {}),
    ...(input.supersededBy ? { supersededBy: input.supersededBy } : {}),
    ...(input.supersededByRef ? { supersededByRef: input.supersededByRef } : {}),
    ...(input.withdrawnByAgent ? { withdrawnByAgent: true } : {}),
    ...(input.withdrawReason ? { withdrawReason: input.withdrawReason } : {}),
    approval: {
      kind: "operation" as const,
      id: input.id,
      systemLabel: "DEV",
      environmentTone: "dev" as const,
      transport: "DEVK900777",
      canApprove: input.canApprove ?? true,
      ...(input.displayRef ? { displayRef: input.displayRef } : {}),
      ...(input.supersededBy ? { supersededBy: input.supersededBy } : {}),
      ...(input.supersededByRef ? { supersededByRef: input.supersededByRef } : {}),
      ...(input.withdrawnByAgent ? { withdrawnByAgent: true } : {}),
      ...(input.withdrawReason ? { withdrawReason: input.withdrawReason } : {}),
    },
  };
  return {
    ...metadata,
    rawText: `${JSON.stringify(metadata)}\n\n${samplePatch}`,
  };
}

function isElementVisible(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

describe("v1.2.4 PR numbering, live terminal read-only transition, and Markdown body in Chromium", () => {
  it.each([420, 480, 560, 640] as const)(
    "renders PR#1 badge in SapDiffToolbar without overlap at %ipx",
    async (width) => {
      const widthClass =
        width === 420
          ? "w-[420px]"
          : width === 480
            ? "w-[480px]"
            : width === 560
              ? "w-[560px]"
              : "w-[640px]";
      const noop = () => {};

      await using screen = await render(
        <TooltipProvider>
          <div className={`${widthClass} bg-background text-foreground`}>
            <SapDiffToolbar
              activeHunk={0}
              activeMatch={0}
              backLabel="Ожидающие"
              busy={false}
              canExpandContext
              canOpenSource
              canRefresh
              canToggleSidebar
              displayRef="PR#1"
              environmentTone="dev"
              expandContext={false}
              fileCount={2}
              findOpen={false}
              hunkCount={3}
              layout="unified"
              lineNumbers
              matchCount={0}
              onBack={noop}
              onExpandContextChange={noop}
              onExportPatch={noop}
              onFindOpenChange={noop}
              onLayoutChange={noop}
              onLineNumbersChange={noop}
              onNextHunk={noop}
              onOpenSource={noop}
              onPreviousHunk={noop}
              onQueryChange={noop}
              onRefresh={noop}
              onSidebarOpenChange={noop}
              onWrapChange={noop}
              query=""
              sidebarOpen={false}
              title="CLAS ZCL_VERY_LONG_ORDER_DISCOUNT_CALCULATION_ENGINE"
              totalAdded={12}
              totalDeleted={4}
              transport="DEVK900777"
              wrap={false}
            />
          </div>
        </TooltipProvider>,
      );

      const subheader = screen.container.querySelector<HTMLElement>("[data-surface-subheader]");
      const badge = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-display-ref"]',
      );
      const back = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-back"]',
      );
      const secondary = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-diff-toolbar-secondary"]',
      );
      expect(subheader).not.toBeNull();
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toContain("PR#1");
      expect(isElementVisible(badge!)).toBe(true);

      const subRect = subheader!.getBoundingClientRect();
      const backRect = back!.getBoundingClientRect();
      const badgeRect = badge!.getBoundingClientRect();
      const secRect = secondary!.getBoundingClientRect();
      expect(backRect.right).toBeLessThanOrEqual(badgeRect.left + 0.5);
      expect(badgeRect.right).toBeLessThanOrEqual(secRect.left + 0.5);
      expect(secRect.right).toBeLessThanOrEqual(subRect.right + 0.5);
    },
  );

  it("switches SapDiffPane to read-only on live store supersede, opens PR#2 on click, and toggles Markdown body", async () => {
    const workspaceId = "ws-v124-live-diff";
    const plan1Id = "1".repeat(64);
    const plan2Id = "2".repeat(64);
    const openedPlanIds: string[] = [];

    const payload1 = buildDiffPayload({
      workspaceId,
      id: plan1Id,
      displayRef: "PR#1",
      body: "## Контекст\n- Обновляем коэффициент скидки\n- Проверяем `ZCL_DISCOUNT`",
      canApprove: true,
    });
    const payload2 = buildDiffPayload({
      workspaceId,
      id: plan2Id,
      displayRef: "PR#2",
      body: "## PR#2\nОбновлённая версия с дополнительной валидацией.",
      canApprove: true,
    });

    let serverPlans: Record<string, unknown>[] = [
      {
        id: plan1Id,
        kind: "batch",
        name: "sap_publish_batch",
        state: "pending",
        displayNumber: 1,
        displayRef: "PR#1",
        preview: {},
      },
    ];

    using _wsStub = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    using _fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const bodyText = typeof init?.body === "string" ? init.body : "{}";
      const parsedBody = JSON.parse(bodyText) as { params?: Record<string, unknown> };
      const method = decodeURIComponent((url.split("/rpc/")[1] ?? "").split("?")[0] ?? "");
      if (method === "sap.context") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              workspace: {
                workspaceId,
                profile: { id: "p-dev", label: "DEV", system: "DEV", client: "100" },
                transports: ["DEVK900777"],
              },
              attachable: null,
              canOperate: true,
              pendingApprovals: serverPlans.filter((p) => p.state === "pending").length,
              unresolvedPlans: serverPlans,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "sap.operations.list") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: serverPlans,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "sap.diff.rendered") {
        return new Response(
          JSON.stringify({ ok: true, data: { canApprove: true, reviewDigest } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "sap.diff.readSnapshot") {
        const token = String(parsedBody.params?.token ?? "");
        return new Response(
          JSON.stringify({
            ok: true,
            data: token === `tok-${plan2Id}` ? payload2 : payload1,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (method === "sap.operations.diff") {
        const targetId = String(parsedBody.params?.id ?? "");
        openedPlanIds.push(targetId);
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              path: "zcl_discount.sap-review.diff",
              token: `tok-${targetId}`,
              reviewDigest,
              canApprove: true,
              payload: targetId === plan2Id ? payload2 : payload1,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    useSapStore.getState().setAutoNotifyChat(false);
    useSapStore.getState().disposeWorkspace(workspaceId);

    const connection: SapConnectionConfig = {
      environmentId: "env-v124",
      httpBaseUrl: "http://sap-v124.test",
    };

    await using screen = await render(
      <TooltipProvider>
        <div className="flex h-[700px] w-[760px] flex-col bg-background text-foreground">
          <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
        </div>
      </TooltipProvider>,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });
    useSapStore.getState().openDiff(workspaceId, payload1);

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-slot="sap-diff-toolbar-display-ref"]')?.textContent,
      ).toContain("PR#1");
      expect(
        screen.container.querySelector('[data-slot="sap-diff-body-toggle"]')?.textContent,
      ).toContain("Описание изменений");
      expect(
        screen.container.querySelector('[data-slot="sap-diff-body-content"]')?.textContent,
      ).toContain("Обновляем коэффициент скидки");
    });

    const bodyToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-diff-body-toggle"]',
    );
    expect(bodyToggle).not.toBeNull();
    await userEvent.click(bodyToggle!);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-diff-body-content"]')).toBeNull();
      expect(
        screen.container.querySelector('[data-slot="sap-diff-body-excerpt"]')?.textContent,
      ).toContain("Обновляем коэффициент скидки");
      expect(bodyToggle?.textContent).toContain("Развернуть");
    });
    await userEvent.click(bodyToggle!);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-diff-body-content"]')).not.toBeNull();
      expect(bodyToggle?.textContent).toContain("Свернуть");
    });

    const supersededPlan1 = {
      id: plan1Id,
      kind: "batch" as const,
      name: "sap_publish_batch",
      state: "dismissed" as const,
      displayNumber: 1,
      displayRef: "PR#1",
      supersededBy: plan2Id,
      supersededByRef: "PR#2",
      dismissedBy: "agent" as const,
      withdrawnByAgent: true,
      withdrawReason: "Агент обновил патч с проверкой границ",
      preview: {},
    };
    const activePlan2 = {
      id: plan2Id,
      kind: "batch" as const,
      name: "sap_publish_batch",
      state: "pending" as const,
      displayNumber: 2,
      displayRef: "PR#2",
      supersedes: plan1Id,
      supersedesRef: "PR#1",
      preview: {},
    };
    serverPlans = [supersededPlan1, activePlan2];
    useSapStore.getState().patchWorkspaceMetrics(workspaceId, {
      unresolvedPlans: [supersededPlan1, activePlan2],
    });

    await vi.waitFor(() => {
      const banner = screen.container.querySelector('[data-slot="sap-diff-readonly-banner"]');
      expect(banner).not.toBeNull();
      expect(banner?.getAttribute("data-terminal-state")).toBe("superseded");
      expect(banner?.textContent).toContain("Заменено на PR#2");
      expect(banner?.textContent).toContain("Агент обновил патч с проверкой границ");
      expect(screen.container.querySelector('[data-slot="sap-diff-approval-bar"]')).toBeNull();
    });

    const openNextBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-diff-open-superseded"]',
    );
    expect(openNextBtn?.textContent).toContain("Открыть PR#2 →");
    await userEvent.click(openNextBtn!);

    await vi.waitFor(() => {
      expect(openedPlanIds).toContain(plan2Id);
      expect(
        screen.container.querySelector('[data-slot="sap-diff-toolbar-display-ref"]')?.textContent,
      ).toContain("PR#2");
      expect(
        screen.container.querySelector('[data-slot="sap-diff-body-content"]')?.textContent,
      ).toContain("Обновлённая версия с дополнительной валидацией.");
    });

    const withdrawnPlan2 = {
      id: plan2Id,
      kind: "batch" as const,
      name: "sap_publish_batch",
      state: "dismissed" as const,
      displayNumber: 2,
      displayRef: "PR#2",
      dismissedBy: "agent" as const,
      withdrawnByAgent: true,
      withdrawReason: "Задача отменена пользователем",
      preview: {},
    };
    serverPlans = [supersededPlan1, withdrawnPlan2];
    useSapStore.getState().patchWorkspaceMetrics(workspaceId, {
      unresolvedPlans: [withdrawnPlan2],
    });

    await vi.waitFor(() => {
      const banner = screen.container.querySelector('[data-slot="sap-diff-readonly-banner"]');
      expect(banner?.getAttribute("data-terminal-state")).toBe("withdrawn");
      expect(banner?.textContent).toContain("PR#2 отозван агентом");
      expect(banner?.textContent).toContain("Только чтение");
      expect(banner?.textContent).toContain("Задача отменена пользователем");
      expect(screen.container.querySelector('[data-slot="sap-diff-approval-bar"]')).toBeNull();
    });
  });

  it("does not render legacy Ожидающие, Подтверждённые, or Сводка tabs in SapRightPanel and falls back from persisted approvals tab", async () => {
    const workspaceId = "ws-v140-no-legacy-tabs";

    using _wsStub = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
    using _fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = decodeURIComponent((url.split("/rpc/")[1] ?? "").split("?")[0] ?? "");
      if (method === "sap.context") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              workspace: {
                workspaceId,
                profile: { id: "p-dev", label: "DEV / 100", system: "DEV", client: "100" },
                transports: [],
              },
              attachable: null,
              canOperate: true,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    useSapStore.getState().setAutoNotifyChat(false);
    useSapStore.getState().disposeWorkspace(workspaceId);
    useSapStore.getState().navigateWorktreeTab(workspaceId, "approvals");

    const connection: SapConnectionConfig = {
      environmentId: "env-v140-no-legacy",
      httpBaseUrl: "http://sap-v140-no-legacy.test",
    };

    await using screen = await render(
      <TooltipProvider>
        <div className="flex h-[700px] w-[760px] flex-col bg-background text-foreground">
          <SapRightPanel connection={connection} visible workspaceId={workspaceId} />
        </div>
      </TooltipProvider>,
    );

    await vi.waitFor(() => {
      const text = screen.container.textContent ?? "";
      expect(text).toContain("Объекты");
      expect(text).toContain("Транспорты");
      expect(text).not.toContain("Ожидающие");
      expect(text).not.toContain("Подтверждённые");
      expect(text).not.toContain("Сводка");
    });

    expect(useSapStore.getState().byWorkspaceId[workspaceId]?.worktreeTab).toBe("objects");
  });
});
