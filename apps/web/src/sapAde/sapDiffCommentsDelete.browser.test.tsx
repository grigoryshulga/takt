import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { DiffSnapshotPayload } from "@sap-ade/ui/models";
import { SapRightPanel } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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

const workspaceId = "ws-diff-comments-del";
const reviewDigest = "c".repeat(64);

const twoLinePatch = [
  "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
  "--- a/zcl_order.clas.abap",
  "+++ b/zcl_order.clas.abap",
  "@@ -2,3 +2,3 @@",
  " DATA lv_a TYPE i.",
  "-lv_total = 1.",
  "+lv_total = 2.",
  " RETURN.",
  "@@ -10,3 +10,3 @@",
  " DATA lv_b TYPE i.",
  "-lv_check = abap_true.",
  "+lv_check = abap_false.",
  " ENDMETHOD.",
  "",
].join("\n");

function createDiffPayload(idSuffix: string): DiffSnapshotPayload {
  const header = {
    version: 1 as const,
    files: [
      {
        added: 2,
        deleted: 2,
        object: { name: "ZCL_ORDER", type: "CLAS" },
        block: "CALC_TOTAL",
        path: "zcl_order.clas.abap",
        status: "modified" as const,
      },
    ],
    warnings: [],
    approval: {
      canApprove: true,
      environmentTone: "dev" as const,
      id: `plan-comments-${idSuffix}`,
      kind: "operation" as const,
      systemLabel: "DEV/100",
      transport: "DEVK900123",
    },
    path: "src/zcl_order.clas.abap",
    reviewDigest,
    target: { name: "ZCL_ORDER", type: "CLAS" },
    title: "CLAS ZCL_ORDER",
    token: `tok-comments-${idSuffix}`,
    workspaceId,
  };
  return {
    ...header,
    rawText: `${JSON.stringify(header, null, 2)}\n\n${twoLinePatch}`,
    state: "confirmed",
  };
}

class SilentWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close() {}
}

function setupRpcStub(): Disposable {
  useSapStore.getState().setAutoNotifyChat(false);
  useSapStore.getState().disposeWorkspace(workspaceId);

  const wsStub = stubGlobal("WebSocket", SilentWebSocket as unknown as typeof WebSocket);
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith("http://sap-diff-del.test/api/sap-ade/rpc/")) {
      return new Response(JSON.stringify({ ok: true, data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const method = decodeURIComponent(
      url.slice("http://sap-diff-del.test/api/sap-ade/rpc/".length).split("?")[0] ?? "",
    );
    let data: unknown = {};
    if (method === "sap.context") {
      data = {
        workspace: {
          workspaceId,
          profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
          transports: ["DEVK900123"],
        },
        attachable: null,
        canOperate: true,
      };
    } else if (method === "sap.local.list") {
      data = {
        files: [],
        offset: 0,
        pageSize: 50,
        total: 0,
        hasUncommitted: false,
        uncommittedCount: 0,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      };
    } else if (method === "sap.workspacePackages") {
      data = {
        total: 0,
        incomplete: false,
        hierarchyIncomplete: false,
        pageSize: 50,
        groupOffset: 0,
        groupTotal: 0,
        groups: [],
        contents: null,
        version: 1,
        generation: 1,
        failures: [],
        stale: [],
        summaries: [],
      };
    } else if (method === "sap.local.objectChanges") {
      data = { objects: {}, uncommittedCount: 0 };
    } else if (method === "sap.collisions") {
      data = { collisions: [], scannedWorktrees: 1 };
    } else if (method === "sap.operations.list" || method === "sap.operations.recovery.list") {
      data = [];
    } else if (method === "sap.diff.rendered") {
      data = { state: "confirmed" };
    }
    return new Response(JSON.stringify({ ok: true, data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  return {
    [Symbol.dispose]() {
      fetchStub[Symbol.dispose]();
      wsStub[Symbol.dispose]();
      useSapStore.getState().disposeWorkspace(workspaceId);
    },
  };
}

const connection: SapConnectionConfig = {
  environmentId: "env-diff-del",
  httpBaseUrl: "http://sap-diff-del.test",
};

function getDiffShadowRoot(container: HTMLElement, fileIndex = 0): ShadowRoot {
  const section = container.querySelector(`#sap-diff-file-${fileIndex}`);
  const root = section?.querySelector("diffs-container")?.shadowRoot;
  if (!root) throw new Error(`Missing shadowRoot on #sap-diff-file-${fileIndex}`);
  return root;
}

async function clickDiffLine(
  container: HTMLElement,
  lineNumber: number,
  lineType: "change-addition" | "change-deletion",
) {
  const target = await vi.waitFor(() => {
    const root = getDiffShadowRoot(container, 0);
    const row = root.querySelector<HTMLElement>(
      `[data-line="${lineNumber}"][data-line-type="${lineType}"]`,
    );
    const gutterNum =
      root.querySelector<HTMLElement>(
        `[data-column-number="${lineNumber}"][data-line-type="${lineType}"]`,
      ) ??
      row?.querySelector<HTMLElement>("[data-column-number]") ??
      row;
    expect(gutterNum).toBeTruthy();
    return gutterNum!;
  });
  await userEvent.click(target);
}

async function addCommentAtLine(
  container: HTMLElement,
  lineNumber: number,
  lineType: "change-addition" | "change-deletion",
  text: string,
) {
  await clickDiffLine(container, lineNumber, lineType);
  const textarea = await vi.waitFor(() => {
    const el = container.querySelector<HTMLTextAreaElement>(
      '[data-slot="sap-diff-comment-form"] textarea',
    );
    expect(el).not.toBeNull();
    return el!;
  });
  await userEvent.fill(textarea, text);
  const addBtn = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[data-slot="sap-diff-comment-form"] button'),
  ).find((btn) => btn.textContent?.trim() === "Добавить");
  expect(addBtn).toBeDefined();
  await userEvent.click(addBtn!);
}

function assertCleanAnnotationState(container: HTMLElement) {
  expect(container.querySelectorAll('[data-slot="sap-diff-comment-card"]').length).toBe(0);
  expect(container.querySelector('[data-slot="sap-diff-comment-form"]')).toBeNull();
  expect(container.querySelector('[data-slot="sap-diff-comments-bar"]')).toBeNull();
  const root = getDiffShadowRoot(container, 0);
  expect(root.querySelectorAll('slot[name^="annotation-"]').length).toBe(0);
  expect(root.querySelectorAll("[data-line-annotation]").length).toBe(0);
  expect(root.querySelectorAll("[data-selected-line]").length).toBe(0);
}

async function mountDiffPanel(
  idSuffix: string,
  options?: {
    onClick?: () => void;
    onMouseDown?: () => void;
    onPointerDown?: () => void;
    onDispatchAgentAction?: ComponentProps<typeof SapRightPanel>["onDispatchAgentAction"];
    onInsertChatText?: ComponentProps<typeof SapRightPanel>["onInsertChatText"];
  },
) {
  await using stack = new AsyncDisposableStack();
  stack.use(setupRpcStub());
  const screen = stack.use(
    await render(
      <div
        className="flex h-[700px] w-[900px]"
        onClick={options?.onClick}
        onMouseDown={options?.onMouseDown}
        onPointerDown={options?.onPointerDown}
      >
        <SapRightPanel
          connection={connection}
          onDispatchAgentAction={options?.onDispatchAgentAction}
          onInsertChatText={options?.onInsertChatText}
          visible
          workspaceId={workspaceId}
        />
      </div>,
    ),
  );

  await vi.waitFor(() => {
    expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
  });

  useSapStore.getState().openDiff(workspaceId, createDiffPayload(idSuffix));
  const environment = stack.move();
  return {
    container: screen.container,
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

describe("SapDiffPane real @pierre/diffs inline comment deletion in Chromium", () => {
  it("deletes the single (last) inline comment and completely clears card, toolbar bar, and shadow DOM annotation slot without opening a draft composer or bubbling pointer events", async () => {
    const outerClickSpy = vi.fn();
    const outerPointerDownSpy = vi.fn();
    const outerMouseDownSpy = vi.fn();
    await using screen = await mountDiffPanel("single", {
      onClick: outerClickSpy,
      onMouseDown: outerMouseDownSpy,
      onPointerDown: outerPointerDownSpy,
    });

    await addCommentAtLine(screen.container, 3, "change-addition", "Удаляемое замечание");

    await vi.waitFor(() => {
      const cards = screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"]');
      expect(cards.length).toBe(1);
      expect(cards[0]?.textContent).toContain("Удаляемое замечание");
      const bar = screen.container.querySelector('[data-slot="sap-diff-comments-bar"]');
      expect(bar?.textContent).toContain("Комментариев: 1");
      const root = getDiffShadowRoot(screen.container, 0);
      expect(root.querySelectorAll('slot[name^="annotation-"]').length).toBe(1);
    });

    outerClickSpy.mockClear();
    outerPointerDownSpy.mockClear();
    outerMouseDownSpy.mockClear();

    const deleteBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Удалить комментарий"]',
    );
    expect(deleteBtn).not.toBeNull();
    await userEvent.click(deleteBtn!);

    await vi.waitFor(() => {
      assertCleanAnnotationState(screen.container);
      expect(screen.container.textContent).not.toContain("Удаляемое замечание");
    });

    expect(outerClickSpy).not.toHaveBeenCalled();
    expect(outerPointerDownSpy).not.toHaveBeenCalled();
    expect(outerMouseDownSpy).not.toHaveBeenCalled();
  });

  it("deletes 1st of 2 comments leaving 1 card, then deletes 2nd (last) comment clearing DOM and shadow DOM slot", async () => {
    await using screen = await mountDiffPanel("two");

    await addCommentAtLine(screen.container, 3, "change-addition", "Первое замечание");
    await addCommentAtLine(screen.container, 11, "change-addition", "Второе замечание");

    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"]').length).toBe(
        2,
      );
      expect(
        screen.container.querySelector('[data-slot="sap-diff-comments-bar"]')?.textContent,
      ).toContain("Комментариев: 2");
      expect(
        getDiffShadowRoot(screen.container, 0).querySelectorAll('slot[name^="annotation-"]').length,
      ).toBe(2);
    });

    const firstDeleteBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Удалить комментарий"]',
    );
    expect(firstDeleteBtn).not.toBeNull();
    await userEvent.click(firstDeleteBtn!);

    await vi.waitFor(() => {
      const cards = screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"]');
      expect(cards.length).toBe(1);
      expect(screen.container.textContent).not.toContain("Первое замечание");
      expect(screen.container.textContent).toContain("Второе замечание");
      expect(
        screen.container.querySelector('[data-slot="sap-diff-comments-bar"]')?.textContent,
      ).toContain("Комментариев: 1");
      expect(
        getDiffShadowRoot(screen.container, 0).querySelectorAll('slot[name^="annotation-"]').length,
      ).toBe(1);
      expect(screen.container.querySelector('[data-slot="sap-diff-comment-form"]')).toBeNull();
    });

    const secondDeleteBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Удалить комментарий"]',
    );
    expect(secondDeleteBtn).not.toBeNull();
    await userEvent.click(secondDeleteBtn!);

    await vi.waitFor(() => {
      assertCleanAnnotationState(screen.container);
      expect(screen.container.textContent).not.toContain("Второе замечание");
    });
  });

  it("cancelling a single draft composer removes the form and shadow DOM annotation slot", async () => {
    await using screen = await mountDiffPanel("cancel-draft");

    await clickDiffLine(screen.container, 3, "change-addition");

    const cancelBtn = await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-diff-comment-form"]')).not.toBeNull();
      expect(
        getDiffShadowRoot(screen.container, 0).querySelectorAll('slot[name^="annotation-"]').length,
      ).toBe(1);
      const btn = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>(
          '[data-slot="sap-diff-comment-form"] button',
        ),
      ).find((candidate) => candidate.textContent?.trim() === "Отмена");
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(cancelBtn);

    await vi.waitFor(() => {
      assertCleanAnnotationState(screen.container);
    });
  });

  it("clears comments and shadow DOM slots after inserting to composer, sending to agent, and transitioning to terminal read-only", async () => {
    const dispatchSpy = vi.fn(async () => ({ status: "sent" as const, text: "ok" }));
    const insertChatSpy = vi.fn();
    await using screen = await mountDiffPanel("send-and-readonly", {
      onDispatchAgentAction: dispatchSpy,
      onInsertChatText: insertChatSpy,
    });

    await addCommentAtLine(screen.container, 3, "change-addition", "Вставляемое замечание");

    const insertBtn = await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"]').length).toBe(
        1,
      );
      const btn = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>(
          '[data-slot="sap-diff-comments-bar"] button',
        ),
      ).find((candidate) => candidate.textContent?.includes("Вставить в поле ввода"));
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(insertBtn);

    await vi.waitFor(() => {
      expect(insertChatSpy).toHaveBeenCalledTimes(1);
      assertCleanAnnotationState(screen.container);
    });

    await addCommentAtLine(screen.container, 3, "change-addition", "Отправляемое замечание");

    const sendBtn = await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"]').length).toBe(
        1,
      );
      const btn = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>(
          '[data-slot="sap-diff-comments-bar"] button',
        ),
      ).find((candidate) => candidate.textContent?.includes("На доработку агенту"));
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(sendBtn);

    await vi.waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      assertCleanAnnotationState(screen.container);
    });

    // Open a draft composer and transition the batch to terminal read-only simultaneously
    await clickDiffLine(screen.container, 3, "change-addition");
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-diff-comment-form"]')).not.toBeNull();
      expect(
        getDiffShadowRoot(screen.container, 0).querySelectorAll('slot[name^="annotation-"]').length,
      ).toBe(1);
    });

    useSapStore
      .getState()
      .markApprovalSettled(workspaceId, "plan-comments-send-and-readonly", "rejected");

    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-slot="sap-diff-readonly-banner"]'),
      ).not.toBeNull();
      assertCleanAnnotationState(screen.container);
    });
  });
});
