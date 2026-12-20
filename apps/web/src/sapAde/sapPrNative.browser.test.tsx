import {
  DEFAULT_SAP_PR_LIST_FILTERS,
  EMPTY_DRAFT_TRANSPORT_HINT,
  SapPrActivityComments,
  SapPrListPanel,
  SapPrRecoveryCard,
  SapPrVersionCompareCard,
  type SapPrListFilterState,
  type SapPrListItemView,
} from "@sap-ade/ui";
import { SourceControlProviderKind } from "@t3tools/contracts";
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
import { getSourceControlPresentationForKind } from "../sourceControlPresentation";
import { render } from "../../test/render";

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
});
