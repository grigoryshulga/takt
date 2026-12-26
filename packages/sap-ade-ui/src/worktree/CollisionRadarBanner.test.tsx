import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { Collision } from "../core/models";
import { CollisionRadarBanner } from "./CollisionRadarBanner";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

describe("CollisionRadarBanner (v1.2.1 layout 6.3)", () => {
  const warningCollision: Collision = {
    objectType: "CLAS",
    objectName: "ZCL_ORDER_PROCESSOR",
    methods: ["CALC_DISCOUNT"],
    paths: ["src/zcl_order_processor.clas.abap"],
    siblingWorkspaceId: "ws-sibling",
    siblingName: "Рефакторинг скидок",
    siblingBranch: "feat/discounts",
    severity: "warning",
  };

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

  it("renders nothing for owner thread when collisions list is empty", () => {
    expect(renderToStaticMarkup(<CollisionRadarBanner collisions={[]} />)).toBe("");
  });

  it("renders warning banner for explicit warning and legacy collisions without severity", () => {
    const legacyCollision: Collision = {
      objectType: "PROG",
      objectName: "ZDEMO_REPORT",
      paths: ["src/zdemo_report.prog.abap"],
      siblingWorkspaceId: "ws-legacy",
      siblingName: "legacy-wt",
      siblingBranch: "feat/legacy",
    };

    const html = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[warningCollision, legacyCollision]}
        onOpenThread={() => {}}
        onWarnAgent={() => true}
        resolveCollisionThread={() => ({ threadId: "thread-sibling", title: "Рефакторинг скидок" })}
      />,
    );

    expect(html).toContain('data-slot="sap-collision-radar"');
    expect(html).not.toContain('data-slot="sap-collision-radar-error"');
    expect(html).toContain("Пересечение с другой веткой");
    expect(html).toContain("border-warning/35");
    expect(html).toContain('data-slot="sap-collision-warn-agent"');
    expect(html).toContain('data-slot="sap-collision-branch-chip"');
    expect(html).toContain('data-slot="sap-collision-open-thread"');
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders red error banner with uniform 1px border, owner details, agent badge, and fold/close controls", () => {
    const html = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[errorCollision]}
        environment="DEV"
        onOpenThread={() => {}}
      />,
    );

    expect(html).toContain('data-slot="sap-collision-radar"');
    expect(html).toContain('data-slot="sap-collision-radar-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("border border-destructive/35");
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toContain("border-left-width");
    expect(html).toContain("Метод занят подготовленной публикацией");
    expect(html).toContain('data-slot="sap-collision-agent-notified"');
    expect(html).toContain("Агент уведомлён");
    expect(html).toContain("CLAS");
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
    expect(html).toContain("CALC_VAT");
    expect(html).toContain("закреплён за тредом «Расчёт НДС в заказах»");
    expect(html).toContain("активный батч в DEV");
    expect(html).toContain('data-slot="sap-collision-open-thread"');
    expect(html).toContain("Открыть тред");
    expect(html).toContain('data-slot="sap-collision-toggle"');
    expect(html).toContain('aria-label="Свернуть"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="sap-collision-radar-error-body"');
    expect(html).toContain('id="sap-collision-radar-error-body"');
    expect(html).toContain('data-slot="sap-collision-dismiss"');
    expect(html).toContain('aria-label="Закрыть уведомление"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="sap-collision-radar-error-body"');
    expect(html).not.toContain('title="Свернуть"');
    expect(html).not.toContain('title="Закрыть уведомление"');
    expect(html).not.toContain("Zero Human Proxying");
    expect(html).not.toContain("уведомление доставлено агенту");
    expect(html).not.toContain("QAS");
  });

  it("uses ownerBatchId fallback when environment is omitted and resolves thread via ownerThreadId or fallback", () => {
    const htmlWithBatchId = renderToStaticMarkup(
      <CollisionRadarBanner collisions={[errorCollision]} onOpenThread={() => {}} />,
    );
    expect(htmlWithBatchId).toContain("активный батч batch-99");
    expect(htmlWithBatchId).toContain('data-slot="sap-collision-open-thread"');

    const { ownerThreadId: _removed, ...withoutOwnerThreadId } = errorCollision;
    const resolveMock = vi.fn(() => ({
      threadId: "thread-fallback",
      title: "Fallback Owner",
    }));
    const htmlWithFallback = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[withoutOwnerThreadId]}
        onOpenThread={() => {}}
        resolveCollisionThread={resolveMock}
      />,
    );
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(htmlWithFallback).toContain('data-slot="sap-collision-open-thread"');
  });

  it("renders mixed error and warning collisions with red error block first and warning block second", () => {
    const secondError: Collision = {
      ...errorCollision,
      objectName: "ZCL_SECOND",
      objectKey: "CLASS:ZCL_SECOND",
      ownerBatchId: "batch-100",
    };

    const html = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[warningCollision, errorCollision, secondError]}
        environment="DEV"
        onOpenThread={() => {}}
        onWarnAgent={() => true}
        resolveCollisionThread={() => ({ threadId: "thread-sib", title: "Sibling" })}
      />,
    );

    const errorIdx = html.indexOf('data-slot="sap-collision-radar-error"');
    const warningIdx = html.indexOf("Пересечение с другой веткой");
    expect(errorIdx).toBeGreaterThan(-1);
    expect(warningIdx).toBeGreaterThan(errorIdx);
    expect(html).toContain(">2<");
    expect(html).not.toMatch(/border-l-[234]/);
  });
});
