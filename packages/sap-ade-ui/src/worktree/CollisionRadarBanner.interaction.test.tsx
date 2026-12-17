// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Collision } from "../core/models";
import { CollisionRadarBanner } from "./CollisionRadarBanner";

const errorCollision: Collision = {
  objectType: "CLAS",
  objectName: "ZCL_ORDER_PROCESSOR",
  objectKey: "CLASS:ZCL_ORDER_PROCESSOR",
  methods: ["CALC_VAT"],
  paths: ["src/zcl_order_processor.clas.abap"],
  siblingWorkspaceId: "ws-owner",
  siblingName: "Расчёт НДС в заказах",
  siblingBranch: "feat/vat-calc",
  severity: "error",
  ownerThreadId: "thread-owner-1",
  ownerWorkspaceId: "ws-owner",
  ownerWorktreePath: "/worktrees/vat-calc",
  ownerBatchId: "batch-99",
  ownerBranch: "feat/vat-calc",
  ownerName: "Расчёт НДС в заказах",
};

const secondErrorCollision: Collision = {
  ...errorCollision,
  objectName: "ZCL_SECOND_LOCK",
  objectKey: "CLASS:ZCL_SECOND_LOCK",
  methods: ["CALC_TOTAL"],
  ownerBatchId: "batch-100",
};

type BannerProps = ComponentProps<typeof CollisionRadarBanner>;

describe("CollisionRadarBanner interactions", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  const renderBanner = async (props: BannerProps) => {
    await act(async () => {
      root.render(<CollisionRadarBanner {...props} />);
    });
  };

  const errorBlock = () => host.querySelector('[data-slot="sap-collision-radar-error"]');
  const items = () => host.querySelectorAll('[data-slot="sap-collision-radar-item"]');
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-slot="sap-collision-toggle"]')!;
  const dismiss = () =>
    host.querySelector<HTMLButtonElement>('[data-slot="sap-collision-dismiss"]')!;

  it("collapses the error list while keeping header, counter and agent badge, then expands it back", async () => {
    await renderBanner({ collisions: [errorCollision, secondErrorCollision], environment: "DEV" });

    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(2);
    expect(host.textContent).toContain("Объект занят подготовленной публикацией");
    expect(host.textContent).toContain("Агент уведомлён");
    expect(host.textContent).toContain("2");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Свернуть");
    expect(toggle().getAttribute("aria-controls")).toBe("sap-collision-radar-error-body");
    expect(toggle().getAttribute("title")).toBeNull();

    await act(async () => {
      toggle().click();
    });

    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(0);
    expect(host.querySelector("#sap-collision-radar-error-body")).toBeNull();
    expect(host.textContent).toContain("Объект занят подготовленной публикацией");
    expect(host.textContent).toContain("Агент уведомлён");
    expect(host.textContent).toContain("2");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-label")).toBe("Развернуть");

    await act(async () => {
      toggle().click();
    });

    expect(items()).toHaveLength(2);
    expect(host.querySelector("#sap-collision-radar-error-body")).not.toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Свернуть");
  });

  it("dismisses the error block in one click without calling callbacks", async () => {
    const onOpenThread = vi.fn();
    const onWarnAgent = vi.fn();
    await renderBanner({
      collisions: [errorCollision, secondErrorCollision],
      environment: "DEV",
      onOpenThread,
      onWarnAgent,
    });

    expect(errorBlock()).not.toBeNull();
    expect(dismiss().getAttribute("aria-label")).toBe("Закрыть уведомление");
    expect(dismiss().getAttribute("title")).toBeNull();

    await act(async () => {
      dismiss().click();
    });

    expect(errorBlock()).toBeNull();
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(onWarnAgent).not.toHaveBeenCalled();

    // The same collision set with a fresh array reference stays dismissed.
    await renderBanner({
      collisions: [{ ...errorCollision }, { ...secondErrorCollision }],
      environment: "DEV",
      onOpenThread,
      onWarnAgent,
    });
    expect(errorBlock()).toBeNull();
  });

  it("shows the banner expanded again for a new collision, a changed owner batch, and after A → B → A", async () => {
    await renderBanner({ collisions: [errorCollision], environment: "DEV" });
    await act(async () => {
      dismiss().click();
    });
    expect(errorBlock()).toBeNull();

    // B: new object and owner batch -> banner returns expanded.
    await renderBanner({ collisions: [secondErrorCollision], environment: "DEV" });
    expect(errorBlock()).not.toBeNull();
    expect(host.textContent).toContain("ZCL_SECOND_LOCK");
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // Close B, then change only ownerBatchId for the same object -> returns expanded.
    await act(async () => {
      dismiss().click();
    });
    expect(errorBlock()).toBeNull();
    const changedBatch: Collision = { ...secondErrorCollision, ownerBatchId: "batch-101" };
    await renderBanner({ collisions: [changedBatch], environment: "DEV" });
    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // Close changedBatch, collapse would also reset on return to A: A → B → A is expanded.
    await act(async () => {
      dismiss().click();
    });
    await renderBanner({ collisions: [errorCollision], environment: "DEV" });
    expect(errorBlock()).not.toBeNull();
    expect(host.textContent).toContain("ZCL_ORDER_PROCESSOR");
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("resets a collapsed banner when the collision set changes", async () => {
    await renderBanner({ collisions: [errorCollision], environment: "DEV" });
    await act(async () => {
      toggle().click();
    });
    expect(items()).toHaveLength(0);

    const changedMethods: Collision = { ...errorCollision, methods: ["CALC_NEW"] };
    await renderBanner({ collisions: [changedMethods], environment: "DEV" });
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
});
