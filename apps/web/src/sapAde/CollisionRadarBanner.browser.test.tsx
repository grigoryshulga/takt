import { CollisionRadarBanner, type Collision } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";

import "~/index.css";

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

describe("CollisionRadarBanner interactions", () => {
  it("collapses the error list while keeping header, counter and agent badge, then expands it back", async () => {
    await using screen = await render(
      <CollisionRadarBanner
        collisions={[errorCollision, secondErrorCollision]}
        environment="DEV"
      />,
    );

    const errorBlock = () =>
      screen.container.querySelector('[data-slot="sap-collision-radar-error"]');
    const items = () => screen.container.querySelectorAll('[data-slot="sap-collision-radar-item"]');
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-collision-toggle"]')!;

    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(2);
    expect(screen.container.textContent).toContain("Объект занят подготовленной публикацией");
    expect(screen.container.textContent).toContain("Агент уведомлён");
    expect(screen.container.textContent).toContain("2");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Свернуть");
    expect(toggle().getAttribute("aria-controls")).toBe("sap-collision-radar-error-body");
    expect(toggle().getAttribute("title")).toBeNull();

    await userEvent.click(toggle());

    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(0);
    expect(screen.container.querySelector("#sap-collision-radar-error-body")).toBeNull();
    expect(screen.container.textContent).toContain("Объект занят подготовленной публикацией");
    expect(screen.container.textContent).toContain("Агент уведомлён");
    expect(screen.container.textContent).toContain("2");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().getAttribute("aria-label")).toBe("Развернуть");

    await userEvent.click(toggle());

    expect(items()).toHaveLength(2);
    expect(screen.container.querySelector("#sap-collision-radar-error-body")).not.toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Свернуть");
  });

  it("dismisses the error block in one click without calling callbacks", async () => {
    const onOpenThread = vi.fn();
    const onWarnAgent = vi.fn();
    await using screen = await render(
      <CollisionRadarBanner
        collisions={[errorCollision, secondErrorCollision]}
        environment="DEV"
        onOpenThread={onOpenThread}
        onWarnAgent={onWarnAgent}
      />,
    );

    const errorBlock = () =>
      screen.container.querySelector('[data-slot="sap-collision-radar-error"]');
    const dismiss = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-collision-dismiss"]')!;

    expect(errorBlock()).not.toBeNull();
    expect(dismiss().getAttribute("aria-label")).toBe("Закрыть уведомление");
    expect(dismiss().getAttribute("title")).toBeNull();

    await userEvent.click(dismiss());

    expect(errorBlock()).toBeNull();
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(onWarnAgent).not.toHaveBeenCalled();

    // The same collision set with fresh objects stays dismissed.
    await screen.rerender(
      <CollisionRadarBanner
        collisions={[{ ...errorCollision }, { ...secondErrorCollision }]}
        environment="DEV"
        onOpenThread={onOpenThread}
        onWarnAgent={onWarnAgent}
      />,
    );
    expect(errorBlock()).toBeNull();
  });

  it("shows the banner expanded again for a new collision, a changed owner batch, and after A → B → A", async () => {
    await using screen = await render(
      <CollisionRadarBanner collisions={[errorCollision]} environment="DEV" />,
    );

    const errorBlock = () =>
      screen.container.querySelector('[data-slot="sap-collision-radar-error"]');
    const items = () => screen.container.querySelectorAll('[data-slot="sap-collision-radar-item"]');
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-collision-toggle"]')!;
    const dismiss = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-collision-dismiss"]')!;

    await userEvent.click(dismiss());
    expect(errorBlock()).toBeNull();

    // B: new object and owner batch -> banner returns expanded.
    await screen.rerender(
      <CollisionRadarBanner collisions={[secondErrorCollision]} environment="DEV" />,
    );
    expect(errorBlock()).not.toBeNull();
    expect(screen.container.textContent).toContain("ZCL_SECOND_LOCK");
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // Close B, then change only ownerBatchId for the same object -> returns expanded.
    await userEvent.click(dismiss());
    expect(errorBlock()).toBeNull();
    const changedBatch: Collision = { ...secondErrorCollision, ownerBatchId: "batch-101" };
    await screen.rerender(<CollisionRadarBanner collisions={[changedBatch]} environment="DEV" />);
    expect(errorBlock()).not.toBeNull();
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");

    // Close changedBatch, then return to A: the previous dismissal is forgotten and A is expanded.
    await userEvent.click(dismiss());
    await screen.rerender(<CollisionRadarBanner collisions={[errorCollision]} environment="DEV" />);
    expect(errorBlock()).not.toBeNull();
    expect(screen.container.textContent).toContain("ZCL_ORDER_PROCESSOR");
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("resets a collapsed banner when the collision set changes", async () => {
    await using screen = await render(
      <CollisionRadarBanner collisions={[errorCollision]} environment="DEV" />,
    );

    const items = () => screen.container.querySelectorAll('[data-slot="sap-collision-radar-item"]');
    const toggle = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-collision-toggle"]')!;

    await userEvent.click(toggle());
    expect(items()).toHaveLength(0);

    const changedMethods: Collision = { ...errorCollision, methods: ["CALC_NEW"] };
    await screen.rerender(<CollisionRadarBanner collisions={[changedMethods]} environment="DEV" />);
    expect(items()).toHaveLength(1);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
});
