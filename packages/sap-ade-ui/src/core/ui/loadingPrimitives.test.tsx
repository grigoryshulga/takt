import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapBackgroundJob } from "../sapRpcTypes";
import { SapButton, SapIconButton } from "./SapButton";
import { SapPhasedProgressBar } from "./SapPhasedProgressBar";
import {
  SapDiffSkeleton,
  SapInspectorTabSkeleton,
  SapPrCommitsSkeleton,
  SapPrListSkeleton,
  SapSkeleton,
  SapTableGridSkeleton,
  SapTreeListSkeleton,
} from "./SapSkeleton";
import { SettingsIcon } from "lucide-react";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const RAW_TAILWIND_COLORS = /\b(?:emerald|amber|rose|green|red|yellow)-\d{2,3}\b/;
const THICK_LEFT_BORDER = /\bborder-l-[234]\b/;

function sampleJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-1",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev",
    prId: "pr-12",
    prNumber: 12,
    commitOid: "8f3a1c2000000000000000000000000000000000",
    state: "running",
    phase: "activating",
    label: "Активация объектов в SAP (3 из 5)",
    completedSteps: 3,
    totalSteps: 5,
    pct: 60,
    startedAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:01:00.000Z",
    ...overrides,
  };
}

describe("loading primitives (Takt v1.3.0)", () => {
  it("renders SapButton pending state with aria-busy, disabled lock, CLS=0 grid stack, and unified spinner", () => {
    const idleWithPendingLabelHtml = renderToStaticMarkup(
      <SapButton pendingLabel="Публикуем…">Опубликовать в SAP</SapButton>,
    );
    expect(idleWithPendingLabelHtml).toContain('data-action-status="idle"');
    expect(idleWithPendingLabelHtml).toContain("inline-grid");
    expect(idleWithPendingLabelHtml).toContain("Публикуем…");
    expect(idleWithPendingLabelHtml).not.toContain("sap-spinner");

    const pendingHtml = renderToStaticMarkup(
      <SapButton pending pendingLabel="Публикуем…">
        Опубликовать в SAP
      </SapButton>,
    );
    expect(pendingHtml).toContain('aria-busy="true"');
    expect(pendingHtml).toContain("disabled");
    expect(pendingHtml).toContain('data-action-status="pending"');
    expect(pendingHtml).toContain("sap-spinner");
    expect(pendingHtml).toContain("inline-grid");
    expect(pendingHtml).toContain("Опубликовать в SAP");
    expect(pendingHtml).toContain("Публикуем…");
    expect(pendingHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(pendingHtml).not.toMatch(THICK_LEFT_BORDER);

    const successHtml = renderToStaticMarkup(
      <SapButton actionStatus="success" statusLabel="Опубликовано">
        Опубликовать в SAP
      </SapButton>,
    );
    expect(successHtml).toContain('data-action-status="success"');
    expect(successHtml).toContain("bg-success/8");
    expect(successHtml).toContain("[:active,[data-pressed]]:bg-success/16");
    expect(successHtml).toContain("dark:[:active,[data-pressed]]:bg-success/24");
    expect(successHtml).toContain("Опубликовано");
    expect(successHtml).not.toMatch(RAW_TAILWIND_COLORS);

    const errorHtml = renderToStaticMarkup(
      <SapButton actionStatus="error" statusLabel="Ошибка">
        Опубликовать в SAP
      </SapButton>,
    );
    expect(errorHtml).toContain('data-action-status="error"');
    expect(errorHtml).toContain("bg-error/8");
    expect(errorHtml).toContain("[:active,[data-pressed]]:bg-error/16");
    expect(errorHtml).toContain("dark:[:active,[data-pressed]]:bg-error/24");
    expect(errorHtml).toContain("Ошибка");
    expect(errorHtml).not.toMatch(RAW_TAILWIND_COLORS);

    const iconPendingHtml = renderToStaticMarkup(
      <SapIconButton icon={SettingsIcon} label="Обновить" pending />,
    );
    expect(iconPendingHtml).toContain('aria-busy="true"');
    expect(iconPendingHtml).toContain("sap-spinner");
  });

  it("renders calm shimmer SapSkeleton and all 6 proportional CLS=0 presets", () => {
    const html = renderToStaticMarkup(
      <div>
        <SapSkeleton label="Базовый" />
        <SapPrListSkeleton count={2} />
        <SapPrCommitsSkeleton count={2} />
        <SapDiffSkeleton count={4} />
        <SapInspectorTabSkeleton count={3} />
        <SapTableGridSkeleton count={3} />
        <SapTreeListSkeleton count={4} />
      </div>,
    );

    expect(html).toContain("sap-shimmer");
    expect(html).toContain('data-slot="sap-pr-list-skeleton"');
    expect(html).toContain('data-slot="sap-pr-commits-skeleton"');
    expect(html).toContain('data-slot="sap-diff-skeleton"');
    expect(html).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(html).toContain('data-slot="sap-table-grid-skeleton"');
    expect(html).toContain('data-slot="sap-tree-list-skeleton"');
    expect(html).not.toMatch(RAW_TAILWIND_COLORS);
    expect(html).not.toMatch(THICK_LEFT_BORDER);
  });

  it("renders SapPhasedProgressBar across all 3 scales (compact, card, detail) from SapBackgroundJob", () => {
    const job = sampleJob();
    const compactHtml = renderToStaticMarkup(<SapPhasedProgressBar job={job} variant="compact" />);
    const cardHtml = renderToStaticMarkup(<SapPhasedProgressBar job={job} variant="card" />);
    const detailHtml = renderToStaticMarkup(
      <SapPhasedProgressBar job={job} rightLabel="Продолжаем публикацию…" variant="detail" />,
    );

    expect(compactHtml).toContain('data-variant="compact"');
    expect(compactHtml).toContain("sap-spinner");
    expect(compactHtml).toContain("Активация объектов в SAP (3 из 5)");

    expect(cardHtml).toContain('data-variant="card"');
    expect(cardHtml).toContain('role="progressbar"');
    expect(cardHtml).toContain('aria-valuenow="60"');
    expect(cardHtml).toContain("60%");

    expect(detailHtml).toContain('data-variant="detail"');
    expect(detailHtml).toContain("Продолжаем публикацию…");
    expect(detailHtml).toContain("Подготовка");
    expect(detailHtml).toContain("Запись");
    expect(detailHtml).toContain("Активация");
    expect(detailHtml).toContain("Валидация");
    expect(detailHtml).toContain('data-step-id="preflight" data-step-state="succeeded"');
    expect(detailHtml).toContain('data-step-id="activating" data-step-state="running"');
    expect(detailHtml).toContain('data-step-id="reconciling" data-step-state="pending"');

    const combined = `${compactHtml}${cardHtml}${detailHtml}`;
    expect(combined).not.toMatch(RAW_TAILWIND_COLORS);
    expect(combined).not.toMatch(THICK_LEFT_BORDER);
  });
});
