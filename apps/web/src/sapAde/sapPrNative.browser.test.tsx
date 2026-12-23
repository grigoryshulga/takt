import {
  DEFAULT_SAP_PR_LIST_FILTERS,
  EMPTY_DRAFT_TRANSPORT_HINT,
  SapPrActivityComments,
  SapPrListFilters,
  SapPrListPanel,
  SapPrRecoveryCard,
  SapPrVersionCompareCard,
  type SapPrListFilterState,
  type SapPrListItemView,
} from "@sap-ade/ui";
import { SourceControlProviderKind } from "@t3tools/contracts";
import {
  parsePullRequestAnchor,
  pullRequestAnchorMatchesUrl,
  resolvePullRequestReviewAnchor,
} from "@t3tools/shared/pullRequestAnchor";
import { Plug2Icon } from "lucide-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { PullRequestCompactFilterMenu } from "../components/pullRequest/PullRequestCompactFilterMenu";
import {
  pullRequestHostLabel,
  type PullRequestFilterOption,
} from "../components/pullRequest/PullRequestListFilters";
import {
  migratePersistedRightPanelState,
  pullRequestSurface,
  pullRequestSurfaceId,
} from "../rightPanelStore";
import { getSourceControlPresentationForKind } from "../sourceControlPresentation";
import { applyThemePalette } from "../themePalette";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw } from "../../test/render";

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

const sampleItems: readonly SapPrListItemView[] = [
  {
    id: "pr-42",
    number: 42,
    repository: "sap-pr/erp-dev",
    workspaceId: "ws-1",
    profileId: "erp-dev",
    baseEnv: "DEV",
    title: "Расчёт скидок по контракту",
    state: "open",
    resolvedTransport: "DEVK900123",
    author: { kind: "user", name: "Анна К.", login: "anna" },
    checks: [{ id: "atc", kind: "atc", status: "success" }],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T12:40:00.000Z",
    commits: [
      {
        oid: "abc1234",
        seq: 1,
        title: "Init",
        additions: 12,
        deletions: 3,
        changedFiles: 1,
        touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_DISCOUNT_CALC" }],
      },
    ],
    unitSummary: "Unit 12/12",
  },
  {
    id: "pr-39",
    number: 39,
    repository: "sap-pr/erp-dev",
    workspaceId: "ws-1",
    profileId: "erp-dev",
    baseEnv: "DEV",
    title: "Обновление прайс-листа",
    state: "needs_attention",
    resolvedTransport: "DEVK900118",
    author: { kind: "user", name: "Дмитрий В.", login: "dmitry" },
    checks: [{ id: "syntax", kind: "syntax", status: "failure" }],
    createdAt: "2026-12-20T09:00:00.000Z",
    updatedAt: "2026-12-20T11:15:00.000Z",
    commits: [],
    progressLabel: "2 из 3 шагов",
  },
  {
    id: "pr-45",
    number: 45,
    repository: "sap-pr/erp-dev",
    workspaceId: "ws-1",
    profileId: "erp-dev",
    baseEnv: "DEV",
    title: "Новый черновик без изменений",
    state: "open",
    isDraft: true,
    transport: "$NEW_TRANSPORT",
    author: { kind: "user", name: "Анна К.", login: "anna" },
    createdAt: "2026-12-20T12:55:00.000Z",
    updatedAt: "2026-12-20T12:55:00.000Z",
    commits: [],
  },
  {
    id: "pr-34",
    number: 34,
    repository: "sap-pr/erp-dev",
    workspaceId: "ws-1",
    profileId: "erp-dev",
    baseEnv: "DEV",
    title: "Импорт курсов валют",
    state: "merged",
    resolvedTransport: "DEVK900104",
    stmsRoute: [
      {
        env: "DEV",
        state: "ok",
        rc: 0,
        importedAt: "2026-12-19T12:00:00.000Z",
        system: "ERP",
        available: true,
        capabilityBlocked: false,
      },
      {
        env: "TEST",
        state: "warning",
        rc: 4,
        importedAt: "2026-12-19T13:00:00.000Z",
        system: "ERQ",
        available: true,
        capabilityBlocked: false,
      },
      {
        env: "PRD",
        state: "error",
        rc: 8,
        importedAt: "2026-12-19T14:00:00.000Z",
        system: "ERP",
        available: true,
        capabilityBlocked: false,
      },
    ],
    createdAt: "2026-12-19T10:00:00.000Z",
    updatedAt: "2026-12-19T14:00:00.000Z",
    commits: [],
  },
];

function ListHarness({ layoutMode }: { readonly layoutMode: "wide" | "narrow" }) {
  const [filters, setFilters] = useState<SapPrListFilterState>(DEFAULT_SAP_PR_LIST_FILTERS);
  return (
    <div style={{ width: layoutMode === "narrow" ? 380 : 620 }}>
      <SapPrListPanel
        filters={filters}
        items={sampleItems}
        layoutMode={layoutMode}
        onCreateDraft={() => {}}
        onFiltersChange={setFilters}
        onRefresh={() => {}}
      />
    </div>
  );
}

describe("Native SAP PR UI browser tests (Figma 72a/72b/73/74)", () => {
  it("renders wide (>=512px) filters menu with all §3.6 sections, chips, and reset", async () => {
    await using screen = await render(<ListHarness layoutMode="wide" />);

    await expect.element(screen.getByText(EMPTY_DRAFT_TRANSPORT_HINT)).toBeVisible();
    expect(screen.container.textContent).not.toContain("при мерже");

    const trigger = screen.getByRole("button", { name: "Фильтры" });
    await userEvent.click(trigger);

    const menu = page.getByText("Без транспорта (черновики)");
    await expect.element(menu).toBeVisible();
    await expect.element(page.getByText("Записанные")).toBeVisible();
    await expect.element(page.getByText("Пройдены")).toBeVisible();
    await expect.element(page.getByText("С ошибками")).toBeVisible();

    await userEvent.click(menu);
    await expect.element(screen.getByText("Транспорт:")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Сбросить" })).toBeVisible();
    await expect.element(screen.getByText("Новый черновик без изменений")).toBeVisible();

    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Сбросить" }));
    await expect.element(screen.getByText("Расчёт скидок по контракту")).toBeVisible();
  });

  it("renders narrow (380px) layout with quick state trigger and zero horizontal overflow", async () => {
    await using screen = await render(<ListHarness layoutMode="narrow" />);

    const panel = screen.container.querySelector('[data-slot="sap-pr-list-panel"]') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1);

    await expect.element(screen.getByRole("button", { name: "Фильтр по состоянию" })).toBeVisible();
    await expect.element(screen.getByText("Сорт.")).toBeVisible();
  });

  it("handles recovery actions, archive unavailable state, and direct reply submission", async () => {
    const onReconcile = vi.fn();
    const onResume = vi.fn();
    const onSubmitComment = vi.fn();

    await using screen = await render(
      <div className="flex flex-col gap-3 p-3" style={{ width: 400 }}>
        <SapPrRecoveryCard
          environment="DEV"
          onAcceptSapState={() => {}}
          onReconcile={onReconcile}
          onResume={onResume}
          sourceSystem="ERP-DEV"
          steps={[
            { id: "1", label: "Сохранение исходного кода", status: "recorded" },
            { id: "2", label: "Активация в DEVK900118", status: "remaining" },
          ]}
        />
        <SapPrVersionCompareCard
          errorCode="PR_ARCHIVE_VERSION_UNAVAILABLE"
          fromLabel="v2"
          systemLabel="ERP-DEV"
          toLabel="v3"
        />
        <SapPrActivityComments
          comments={[
            {
              id: "c1",
              kind: "issue-comment",
              author: { kind: "user", name: "Анна К." },
              body: "Нужно ли округлять скидку?",
              createdAt: "2026-12-20T12:35:00.000Z",
              replyToCommentId: null,
            },
            {
              id: "legacy",
              kind: "issue-comment",
              author: { kind: "user", name: "Архив (v1.3)" },
              body: "Старый комментарий",
              createdAt: "2026-12-14T10:00:00.000Z",
            },
          ]}
          onSubmitComment={onSubmitComment}
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Сверить с SAP" }));
    expect(onReconcile).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Продолжить остаток" }));
    expect(onResume).toHaveBeenCalledTimes(1);

    await expect
      .element(
        screen.getByText(
          "Сохранённый снимок запрошенной версии недоступен. Подмена текущим исходником запрещена.",
        ),
      )
      .toBeVisible();

    const firstReplyBtn = screen.container.querySelector(
      '[data-comment-id="c1"] [data-slot="sap-pr-comment-reply-btn"]',
    ) as HTMLButtonElement;
    await userEvent.click(firstReplyBtn);
    await userEvent.fill(screen.getByRole("textbox"), "Да, до двух знаков.");
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));

    expect(onSubmitComment).toHaveBeenCalledWith({
      body: "Да, до двух знаков.",
      replyToCommentId: "c1",
    });
  });

  it("exposes SAP PR option in Filter by provider for sap-pr.local at desktop and 390px widths", async () => {
    const entries = [
      { host: "gl.example.com", kind: SourceControlProviderKind.make("gitlab") },
      { host: "sap-pr.local", kind: SourceControlProviderKind.make("sap-ade") },
    ];
    const options: ReadonlyArray<PullRequestFilterOption<string>> = [
      { value: "", label: "All", Icon: Plug2Icon },
      ...entries.map((entry) => ({
        value: entry.host,
        label: pullRequestHostLabel(entries, entry),
        Icon: getSourceControlPresentationForKind(entry.kind).Icon,
      })),
    ];
    const onChange = vi.fn();

    await page.viewport(390, 844);
    await using screen = await render(
      <div className="flex w-full items-center gap-2 p-3">
        <PullRequestCompactFilterMenu
          iconOnly
          label="Filter by provider"
          onChange={onChange}
          options={options}
          outlined
          triggerIcon={<Plug2Icon aria-hidden className="size-4" />}
          triggerLabel="All"
          value="sap-pr.local"
        />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: /Filter by provider: SAP PR/i });
    await expect.element(trigger).toBeVisible();
    await userEvent.click(trigger);

    await expect.element(screen.getByRole("menuitemradio", { name: "All" })).toBeVisible();
    await expect.element(screen.getByRole("menuitemradio", { name: "GitLab" })).toBeVisible();
    const sapItem = screen.getByRole("menuitemradio", { name: "SAP PR" });
    await expect.element(sapItem).toBeVisible();
    await userEvent.click(sapItem);
    expect(onChange).toHaveBeenCalledWith("sap-pr.local");
  });

  it("[D2-04] restores a persisted SAP PR right-panel tab after reload and drops transient revealUrl", () => {
    const threadKey = "env-d2:thread-d2-04";
    const surface = pullRequestSurface({
      environmentId: "env-d2",
      projectId: "proj-d2",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
      url: "https://sap-pr.local/sap-pr/dev-main/pull/42",
      detailTab: "commits",
    });

    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        [threadKey]: {
          isOpen: true,
          activeSurfaceId: surface.id,
          surfaces: [
            {
              ...surface,
              revealUrl: "https://sap-pr.local/sap-pr/dev-main/pull/42#issuecomment-77",
            },
          ],
        },
      },
    });

    const restored = migrated.byThreadKey[threadKey];
    expect(restored?.isOpen).toBe(true);
    expect(restored?.activeSurfaceId).toBe(pullRequestSurfaceId(surface));
    expect(restored?.surfaces).toHaveLength(1);
    const restoredTab = restored?.surfaces[0];
    expect(restoredTab).toMatchObject({
      kind: "pull-request",
      environmentId: "env-d2",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
      detailTab: "commits",
    });
    expect(restoredTab && "revealUrl" in restoredTab ? restoredTab.revealUrl : undefined).toBe(
      undefined,
    );
  });

  it("[D2-05] resolves sap-pr.local comment anchors and targets specific comment nodes in SapPrActivityComments", async () => {
    const commentUrl = "https://sap-pr.local/sap-pr/dev-main/pull/42#issuecomment-123";
    expect(parsePullRequestAnchor(commentUrl)).toEqual({
      kind: "timeline",
      anchor: "issuecomment-123",
    });
    expect(pullRequestAnchorMatchesUrl("issuecomment-123", commentUrl)).toBe(true);
    expect(
      pullRequestAnchorMatchesUrl(
        "issuecomment-456",
        "https://sap-pr.local/sap-pr/dev-main/pull/42#issuecomment-123",
      ),
    ).toBe(false);
    expect(
      resolvePullRequestReviewAnchor(
        "pullrequestreview-10",
        [],
        [
          {
            comments: [
              {
                url: "https://sap-pr.local/sap-pr/dev-main/pull/42#discussion_r55",
                createdAt: "2026-12-20T12:00:00.000Z",
                reviewUrl: "https://sap-pr.local/sap-pr/dev-main/pull/42#pullrequestreview-10",
              },
              {
                url: "https://sap-pr.local/sap-pr/dev-main/pull/42#discussion_r56",
                createdAt: "2026-12-20T12:01:00.000Z",
                reviewUrl: "https://sap-pr.local/sap-pr/dev-main/pull/42#pullrequestreview-10",
              },
            ],
          },
        ],
      ),
    ).toBe("discussion_r55");

    await using screen = await render(
      <div className="p-3" style={{ width: 420 }}>
        <SapPrActivityComments
          comments={[
            {
              id: "c1",
              kind: "issue-comment",
              author: { kind: "user", name: "Анна К." },
              body: "Первый комментарий",
              createdAt: "2026-12-20T12:30:00.000Z",
              replyToCommentId: null,
            },
            {
              id: "c2",
              kind: "issue-comment",
              author: { kind: "user", name: "Дмитрий В." },
              body: "Целевой ответ по скидке",
              createdAt: "2026-12-20T12:35:00.000Z",
              replyToCommentId: "c1",
            },
          ]}
        />
      </div>,
    );

    const target = screen.container.querySelector('[data-comment-id="c2"]') as HTMLElement | null;
    expect(target).not.toBeNull();
    expect(target?.getAttribute("data-reply-to")).toBe("c1");
    expect(target?.textContent).toContain("Целевой ответ по скидке");
  });

  it("[D2-15] keeps SAP PR UI readable without overflow across Takt Classic and T3 Code Light/Dark themes", async () => {
    const parseColorToRgb = (cssColor: string): readonly [number, number, number] => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas context unavailable");
      ctx.fillStyle = "#000000";
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0];
    };
    const relativeLuminance = ([r, g, b]: readonly [number, number, number]): number => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrastRatio = (
      a: readonly [number, number, number],
      b: readonly [number, number, number],
    ): number => {
      const l1 = relativeLuminance(a);
      const l2 = relativeLuminance(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    try {
      await using screen = await render(
        <div
          className="flex flex-col gap-3 bg-background p-3 text-foreground"
          data-testid="d2-theme-root"
          style={{ width: 420 }}
        >
          <ListHarness layoutMode="narrow" />
          <SapPrRecoveryCard
            environment="DEV"
            onAcceptSapState={() => {}}
            onReconcile={() => {}}
            onResume={() => {}}
            sourceSystem="ERP-DEV"
            steps={[
              { id: "1", label: "Сохранение исходного кода", status: "recorded" },
              { id: "2", label: "Активация в DEVK900118", status: "remaining" },
            ]}
          />
          <SapPrActivityComments
            comments={[
              {
                id: "t1",
                kind: "issue-comment",
                author: { kind: "user", name: "Анна К." },
                body: "Проверка контраста темы",
                createdAt: "2026-12-20T12:35:00.000Z",
                replyToCommentId: null,
              },
            ]}
          />
        </div>,
      );

      const root = screen.getByTestId("d2-theme-root").element() as HTMLElement;
      const listPanel = root.querySelector('[data-slot="sap-pr-list-panel"]') as HTMLElement;
      const sampleText = root.querySelector(
        '[data-slot="sap-pr-activity-comments"] p',
      ) as HTMLElement;

      const modes = [
        { theme: "takt-classic", appearance: "light", expectThemeId: "takt-classic" },
        { theme: "takt-classic", appearance: "dark", expectThemeId: "takt-classic" },
        { theme: "system", appearance: "light", expectThemeId: undefined },
        { theme: "system", appearance: "dark", expectThemeId: undefined },
      ] as const;

      for (const mode of modes) {
        document.documentElement.classList.toggle("dark", mode.appearance === "dark");
        applyThemePalette(mode.theme, mode.appearance);
        expect(document.documentElement.dataset.themeId).toBe(mode.expectThemeId);
        expect(document.documentElement.classList.contains("dark")).toBe(
          mode.appearance === "dark",
        );

        await expect.element(screen.getByText("Расчёт скидок по контракту")).toBeVisible();
        await expect.element(screen.getByText("Проверка контраста темы")).toBeVisible();
        expect(listPanel.scrollWidth).toBeLessThanOrEqual(listPanel.clientWidth + 1);
        expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);

        const bg = parseColorToRgb(getComputedStyle(root).backgroundColor);
        const fg = parseColorToRgb(getComputedStyle(sampleText).color);
        const bgLum = relativeLuminance(bg);
        if (mode.appearance === "light") {
          expect(bgLum).toBeGreaterThan(0.5);
        } else {
          expect(bgLum).toBeLessThan(0.25);
        }
        expect(contrastRatio(bg, fg)).toBeGreaterThanOrEqual(4.5);
      }
    } finally {
      document.documentElement.classList.remove("dark");
      applyThemePalette("system", "light");
    }
  });

  it("renders blocked SapPrRecoveryCard at 360px across Takt Classic and T3 themes without overflow or resume CTA (#229)", async () => {
    try {
      await using screen = await render(
        <div
          className="flex flex-col gap-3 bg-background p-3 text-foreground"
          data-testid="recovery-360-root"
          style={{ width: 360 }}
        >
          <SapPrRecoveryCard
            environment="DEV"
            onAcceptSapState={() => {}}
            onReconcile={() => {}}
            onResume={() => {}}
            pendingTransportCreate
            recordedCount={2}
            remainingCount={3}
            sourceSystem="ERP-DEV"
            steps={[
              { id: "1", label: "Сохранение исходного кода", status: "recorded" },
              { id: "2", label: "Создание транспорта", status: "unknown" },
              { id: "3", label: "Активация в DEV", status: "remaining" },
            ]}
            unknownCount={1}
          />
        </div>,
      );

      const root = screen.getByTestId("recovery-360-root").element() as HTMLElement;
      const card = root.querySelector('[data-slot="sap-pr-recovery-card"]') as HTMLElement;
      const modes = [
        { theme: "takt-classic", appearance: "light" },
        { theme: "takt-classic", appearance: "dark" },
        { theme: "system", appearance: "light" },
        { theme: "system", appearance: "dark" },
      ] as const;

      for (const mode of modes) {
        document.documentElement.classList.toggle("dark", mode.appearance === "dark");
        applyThemePalette(mode.theme, mode.appearance);
        await expect.element(screen.getByRole("button", { name: "Сверить с SAP" })).toBeVisible();
        await expect.element(screen.getByText(/SE09\/SE10/)).toBeVisible();
        expect(root.querySelector('[data-slot="sap-pr-recovery-resume"]')).toBeNull();
        expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
        expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);
        const leftBorderWidth = Number.parseFloat(
          getComputedStyle(card.parentElement!).borderLeftWidth || "0",
        );
        expect(leftBorderWidth).toBeLessThanOrEqual(1);
      }
    } finally {
      document.documentElement.classList.remove("dark");
      applyThemePalette("system", "light");
    }
  });

  it("defers SapPrListFilters ResizeObserver layout updates to requestAnimationFrame and cancels on unmount", async () => {
    const OriginalResizeObserver = globalThis.ResizeObserver;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancelRaf = globalThis.cancelAnimationFrame;

    const observedCallbacks: ResizeObserverCallback[] = [];
    const queuedRafs = new Map<number, FrameRequestCallback>();
    const cancelledRafIds: number[] = [];
    let nextRafId = 1;

    class CapturingResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    globalThis.ResizeObserver = CapturingResizeObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queuedRafs.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      cancelledRafIds.push(id);
      queuedRafs.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      await using screen = await render(
        <div style={{ width: 640 }}>
          <SapPrListFilters
            filters={DEFAULT_SAP_PR_LIST_FILTERS}
            layoutMode="auto"
            onChange={() => {}}
            options={{ transports: [], objects: [], authors: [] }}
          />
        </div>,
      );

      const filtersEl = () =>
        screen.container.querySelector<HTMLElement>('[data-slot="sap-pr-list-filters"]');
      await vi.waitFor(() => {
        expect(observedCallbacks.length).toBeGreaterThan(0);
        expect(filtersEl()?.getAttribute("data-layout-mode")).toBe("wide");
      });

      const cb = observedCallbacks[observedCallbacks.length - 1]!;
      cb([{ contentRect: { width: 380 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);

      expect(queuedRafs.size).toBe(1);
      expect(filtersEl()?.getAttribute("data-layout-mode")).toBe("wide");

      const [pendingId] = Array.from(queuedRafs.keys());
      const pendingCbs = Array.from(queuedRafs.values());
      queuedRafs.clear();
      for (const frame of pendingCbs) {
        frame(16);
      }

      await vi.waitFor(() => {
        expect(filtersEl()?.getAttribute("data-layout-mode")).toBe("narrow");
      });

      cb([{ contentRect: { width: 640 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      expect(queuedRafs.size).toBe(1);
      const [unmountRafId] = Array.from(queuedRafs.keys());
      expect(unmountRafId).not.toBe(pendingId);
      await screen.unmount();
      expect(cancelledRafIds).toContain(unmountRafId);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancelRaf;
    }
  });
});
