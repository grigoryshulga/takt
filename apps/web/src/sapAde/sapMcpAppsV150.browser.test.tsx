import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { SapMcpAppEnhancementsCard } from "./SapMcpAppEnhancements";
import { SapMcpAppLocksQueueCard } from "./SapMcpAppLocksQueue";
import type {
  SapEnhancementsPayload,
  SapLocksQueuePayload,
  SapVersionTimelinePayload,
  SapWhereUsedPayload,
} from "./sapMcpApps";
import { SapMcpAppVersionTimelineCard } from "./SapMcpAppVersionTimeline";
import { SapMcpAppWhereUsedCard } from "./SapMcpAppWhereUsed";

const WHERE_USED_SAMPLE: SapWhereUsedPayload = {
  objectName: "ZCL_ORDER_VALIDATOR",
  objectType: "CLAS",
  env: "DEV",
  totalCount: 5,
  items: [
    {
      id: "1",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      member: "validate_order()",
      line: 42,
      snippet: "DATA(lv_ok) = mo_validator->validate_order( iv_order_id = iv_vbeln ).",
    },
    {
      id: "2",
      objectType: "CLAS",
      objectName: "ZCL_BILLING_SYNC",
      member: "check_before_post()",
      line: 87,
      snippet: "DATA(lv_ok) = lo_val->validate_order( iv_order_id = iv_vbeln it_items = it_pos ).",
    },
    {
      id: "3",
      objectType: "PROG",
      objectName: "ZREP_ORDER_BATCH",
      member: "START-OF-SELECTION",
      line: 118,
      snippet: "lo_val = NEW zcl_order_validator( iv_bukrs = p_bukrs ).",
    },
    {
      id: "4",
      objectType: "FUGR",
      objectName: "Z_ORDER_RFC",
      member: "Z_RFC_CREATE_ORDER",
      line: 64,
      snippet: "CALL METHOD zcl_order_validator=>check_header EXPORTING is_header = ls_hdr.",
    },
    {
      id: "5",
      objectType: "TABL",
      objectName: "ZT_ORDER_AUDIT",
      member: "Поле VALIDATOR_CLASS",
      line: 14,
      snippet: "DATA ELEMENT z_validator_class — ссылка на ZCL_ORDER_VALIDATOR",
    },
  ],
};

const ENHANCEMENTS_SAMPLE: SapEnhancementsPayload = {
  spotName: "ES_ORDER_PROCESSING",
  objectType: "ENHS",
  env: "DEV",
  badis: [
    {
      id: "badi-1",
      name: "BADI_ORDER_VALIDATE",
      packageName: "ZORDER_ENH",
      description: "Проверка позиций заказа перед сохранением документа",
      implementations: [
        {
          id: "impl-1",
          name: "ZIMPL_ORDER_CREDIT_CHK",
          packageName: "ZORDER_FIN",
          description: "Контроль кредитного лимита клиента при проведении заказа",
          active: true,
          objectType: "ENHO",
        },
        {
          id: "impl-2",
          name: "ZIMPL_ORDER_TAX_CALC",
          packageName: "ZORDER_TAX",
          description: "Пересчёт НДС для региональных складов и акцизных групп",
          active: true,
          objectType: "ENHO",
        },
        {
          id: "impl-3",
          name: "ZIMPL_ORDER_LEGACY",
          packageName: "ZORDER_OLD",
          description: "Устаревшая сверка прайс-листа (отключена в DEV)",
          active: false,
          objectType: "ENHO",
        },
      ],
    },
    {
      id: "badi-2",
      name: "BADI_ORDER_POST_SAVE",
      packageName: "ZORDER_ENH",
      description: "Пост-обработка документа после записи в БД",
      implementations: [
        {
          id: "impl-4",
          name: "ZIMPL_ORDER_NOTIFY",
          packageName: "ZORDER_MSG",
          description: "Отправка события после сохранения заказа",
          active: true,
          objectType: "ENHO",
        },
      ],
    },
  ],
};

const VERSIONS_SAMPLE: SapVersionTimelinePayload = {
  objectName: "ZCL_ORDER_VALIDATOR",
  objectType: "CLAS",
  env: "DEV",
  versions: [
    {
      id: "v0004",
      label: "v0004",
      status: "active",
      statusLabel: "Активная",
      trkorr: "DEVK904182",
      author: "Участник команды",
      added: 5,
      deleted: 2,
      timestamp: "22.12 16:40",
    },
    {
      id: "v0003",
      label: "v0003",
      status: "in_request",
      statusLabel: "В запросе",
      trkorr: "DEVK904155",
      author: "Разработчик В",
      added: 12,
      deleted: 4,
      timestamp: "19.12 14:20",
    },
    {
      id: "v0002",
      label: "v0002",
      status: "historical",
      statusLabel: "Историческая",
      trkorr: "DEVK904012",
      author: "Разработчик А",
      added: 28,
      deleted: 9,
      timestamp: "11.12 09:15",
    },
    {
      id: "v0001",
      label: "v0001",
      status: "historical",
      statusLabel: "Историческая",
      trkorr: "DEVK903890",
      author: "Участник команды",
      added: 64,
      deleted: 0,
      timestamp: "02.12 18:05",
    },
  ],
};

const LOCKS_SAMPLE: SapLocksQueuePayload = {
  objectName: "ZCL_ORDER_VALIDATOR",
  objectType: "CLAS",
  env: "DEV",
  locked: true,
  lockOwner: "Участник команды",
  lockTrkorr: "DEVK904182",
  lockObjectCount: 3,
  transports: [
    {
      trkorr: "DEVK904182",
      typeLabel: "Workbench",
      status: "open",
      statusLabel: "Открыт",
      owner: "Участник команды",
      objectCount: 3,
      isLocking: true,
      stages: [
        { env: "DEV", status: "ok", tooltip: "DEV, RC 0, 22.12 16:40" },
        { env: "TEST", status: "pending", tooltip: "TEST, Ожидает импорта" },
        { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
      ],
    },
    {
      trkorr: "DEVK904155",
      typeLabel: "Workbench",
      status: "released",
      statusLabel: "Деблокирован",
      owner: "Разработчик В",
      isLocking: false,
      stages: [
        { env: "DEV", status: "ok", tooltip: "DEV, RC 0" },
        { env: "TEST", status: "warning", tooltip: "TEST, RC 4, 19.12 15:02" },
        { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
      ],
    },
    {
      trkorr: "DEVK904012",
      typeLabel: "Workbench",
      status: "released",
      statusLabel: "Деблокирован",
      owner: "Разработчик А",
      isLocking: false,
      stages: [
        { env: "DEV", status: "ok", tooltip: "DEV, RC 0" },
        { env: "TEST", status: "error", tooltip: "TEST, RC 8, 11.12 10:12" },
        { env: "PRD", status: "pending", tooltip: "PRD, Ожидает импорта" },
      ],
    },
  ],
};

function assertDesignVetoes(root: HTMLElement) {
  const text = root.textContent ?? "";
  expect(text).not.toContain("·");
  expect(text).not.toContain("•");
  expect(text).not.toMatch(/\bQAS\b/);
  expect(text).not.toMatch(/DEV\/100|TEST\/800|PRD\/100/);

  const bordered = root.querySelectorAll<HTMLElement>("*");
  for (const el of bordered) {
    const leftWidth = Number.parseFloat(getComputedStyle(el).borderLeftWidth || "0");
    expect(leftWidth, el.outerHTML.slice(0, 120)).toBeLessThanOrEqual(1.01);
  }
}

describe("sapMcpApps v1.5.0 native cards", () => {
  it("renders Where-Used on desktop, filters live, dispatches links and agent prompts, and supports close/restore", async () => {
    const openLinks: string[] = [];
    const sent: string[] = [];
    await using screen = await render(
      <div className="w-[720px] p-4" data-theme-id="takt-classic">
        <SapMcpAppWhereUsedCard
          onOpenLink={(href) => openLinks.push(href)}
          onSendMessage={(text) => {
            sent.push(text);
          }}
          payload={WHERE_USED_SAMPLE}
        />
      </div>,
    );

    const card = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="where-used"]',
    )!;
    assertDesignVetoes(card);
    expect(card.textContent).toContain("5 использований");
    expect(card.textContent).toContain("4 типа");

    const filterInput = screen.getByPlaceholder("Фильтр...");
    await userEvent.fill(filterInput, "ZCL_BILLING");
    const rows = card.querySelectorAll('[data-slot="sap-where-used-row"]');
    expect(rows).toHaveLength(1);
    expect(card.querySelector('[data-slot="sap-mcp-app-filter-count"]')?.textContent).toBe("1/5");

    const billingRow = rows[0] as HTMLElement;
    await userEvent.hover(billingRow);
    const openBtn = billingRow.querySelector<HTMLButtonElement>(
      '[data-slot="sap-where-used-open-item"]',
    )!;
    await userEvent.click(openBtn);
    expect(openLinks).toContain("sap://object/CLAS/ZCL_BILLING_SYNC?env=DEV#L87");

    const agentBtn = billingRow.querySelector<HTMLButtonElement>(
      '[data-slot="sap-where-used-send-agent"]',
    )!;
    await userEvent.click(agentBtn);
    expect(sent[0]).toContain("ZCL_BILLING_SYNC");
    expect(sent[0]).toContain(":87");

    const firstRow = card.querySelector<HTMLElement>('[data-slot="sap-where-used-row"]')!;
    const firstRowOpen = firstRow.querySelector<HTMLButtonElement>(
      '[data-slot="sap-where-used-open-item"]',
    )!;
    firstRowOpen.focus();
    expect(document.activeElement).toBe(firstRowOpen);
    expect(getComputedStyle(firstRowOpen.parentElement!).opacity).toBe("1");

    const openPanel = card.querySelector<HTMLButtonElement>(
      '[data-slot="sap-where-used-open-panel"]',
    )!;
    await userEvent.click(openPanel);
    expect(openLinks.at(-1)).toBe("sap://where-used/CLAS/ZCL_ORDER_VALIDATOR?env=DEV");

    const closeBtn = card.querySelector<HTMLButtonElement>('[data-slot="sap-mcp-app-close"]')!;
    await userEvent.click(closeBtn);
    expect(screen.container.querySelector('[data-sap-mcp-app-closed="true"]')).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Показать" }));
    expect(screen.container.querySelector('[data-sap-mcp-app-kind="where-used"]')).not.toBeNull();
  });

  it("supports single-row expandable search on narrow 380px width without wrapping to a second row", async () => {
    await using screen = await render(
      <div className="w-[380px]" data-theme-id="takt-classic">
        <SapMcpAppWhereUsedCard
          onOpenLink={() => {}}
          onSendMessage={() => {}}
          payload={WHERE_USED_SAMPLE}
        />
      </div>,
    );

    const card = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="where-used"]',
    )!;
    assertDesignVetoes(card);
    const header = card.querySelector<HTMLElement>("[data-sap-mcp-app-header]")!;
    expect(header.getBoundingClientRect().height).toBeLessThanOrEqual(40);
    expect(card.scrollWidth).toBeLessThanOrEqual(381);

    const searchToggle = card.querySelector<HTMLButtonElement>(
      '[data-slot="sap-mcp-app-search-toggle"]',
    )!;
    await userEvent.click(searchToggle);
    expect(header.getAttribute("data-sap-mcp-app-search-open")).toBe("true");
    expect(header.getBoundingClientRect().height).toBeLessThanOrEqual(40);

    const input = card.querySelector<HTMLInputElement>('[data-slot="sap-mcp-app-filter-input"]')!;
    await userEvent.fill(input, "ZCL_BILLING");
    expect(card.querySelector('[data-slot="sap-mcp-app-filter-count"]')?.textContent).toBe("1/5");

    const closeSearch = card.querySelector<HTMLButtonElement>(
      '[data-slot="sap-mcp-app-search-close"]',
    )!;
    await userEvent.click(closeSearch);
    expect(header.getAttribute("data-sap-mcp-app-search-open")).toBe("false");
    expect(card.querySelectorAll('[data-slot="sap-where-used-row"]')).toHaveLength(5);
  });

  it("renders BAdI tree with expand/collapse and empty-state disabled reveal button", async () => {
    const openLinks: string[] = [];
    const sent: string[] = [];
    await using screen = await render(
      <div className="flex w-[720px] flex-col gap-4 p-4" data-theme-id="takt-classic">
        <SapMcpAppEnhancementsCard
          onOpenLink={(href) => openLinks.push(href)}
          onSendMessage={(text) => {
            sent.push(text);
          }}
          payload={ENHANCEMENTS_SAMPLE}
        />
        <SapMcpAppEnhancementsCard
          onOpenLink={(href) => openLinks.push(href)}
          payload={{
            spotName: "ES_ORDER_ARCHIVE",
            env: "DEV",
            badis: [
              {
                id: "badi-old",
                name: "BADI_ORDER_ARCHIVE",
                implementations: [
                  { id: "i1", name: "ZIMPL_OLD_1", active: false, objectType: "ENHO" },
                  { id: "i2", name: "ZIMPL_OLD_2", active: false, objectType: "ENHO" },
                ],
              },
            ],
          }}
        />
      </div>,
    );

    const cards = screen.container.querySelectorAll<HTMLElement>(
      '[data-sap-mcp-app-kind="enhancements"]',
    );
    const primaryCard = cards[0]!;
    const emptyDisabledCard = cards[1]!;
    assertDesignVetoes(primaryCard);
    assertDesignVetoes(emptyDisabledCard);

    expect(primaryCard.textContent).toContain("2 BAdI");
    expect(primaryCard.textContent).toContain("4 реализации");
    expect(primaryCard.textContent).toContain("3 активны");

    const toggles = primaryCard.querySelectorAll<HTMLButtonElement>(
      '[data-slot="sap-enhancements-badi-toggle"]',
    );
    expect(toggles[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(toggles[1]?.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggles[1]!);
    expect(toggles[1]?.getAttribute("aria-expanded")).toBe("true");

    const firstImpl = primaryCard.querySelector<HTMLElement>(
      '[data-slot="sap-enhancements-impl-row"]',
    )!;
    await userEvent.hover(firstImpl);
    await userEvent.click(
      firstImpl.querySelector<HTMLButtonElement>('[data-slot="sap-enhancements-open-impl"]')!,
    );
    expect(openLinks[0]).toBe("sap://object/ENHO/ZIMPL_ORDER_CREDIT_CHK?env=DEV");
    await userEvent.click(
      firstImpl.querySelector<HTMLButtonElement>('[data-slot="sap-enhancements-send-agent"]')!,
    );
    expect(sent[0]).toContain("ZIMPL_ORDER_CREDIT_CHK");

    expect(emptyDisabledCard.getAttribute("data-sap-mcp-app-state")).toBe("empty");
    const revealBtn = emptyDisabledCard.querySelector<HTMLButtonElement>(
      '[data-slot="sap-enhancements-show-disabled"]',
    )!;
    expect(revealBtn.textContent).toContain("Показать отключённые (2)");
    await userEvent.click(revealBtn);
    expect(emptyDisabledCard.getAttribute("data-sap-mcp-app-state")).toBe("ready");
    expect(
      emptyDisabledCard.querySelectorAll('[data-slot="sap-enhancements-impl-row"]'),
    ).toHaveLength(2);
    const archiveBadiToggle = emptyDisabledCard.querySelector<HTMLButtonElement>(
      '[data-slot="sap-enhancements-badi-toggle"]',
    )!;
    expect(archiveBadiToggle.getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(archiveBadiToggle);
    expect(archiveBadiToggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("rotates version pair selection predictably and handles Compare with Active + Open Diff", async () => {
    const diffs: Array<{ readonly from: string; readonly to: string }> = [];
    await using screen = await render(
      <div className="w-[720px] p-4" data-theme-id="takt-classic">
        <SapMcpAppVersionTimelineCard
          onOpenDiff={(from, to) => diffs.push({ from: from.label, to: to.label })}
          payload={VERSIONS_SAMPLE}
        />
      </div>,
    );

    const card = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="version-timeline"]',
    )!;
    assertDesignVetoes(card);
    expect(
      card.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("v0002 → v0003");

    const v1Checkbox = card.querySelector<HTMLElement>(
      '[data-version-id="v0001"] [role="checkbox"], [data-version-id="v0001"] input[type="checkbox"]',
    )!;
    await userEvent.click(v1Checkbox);
    expect(
      card.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("v0001 → v0003");

    await userEvent.click(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')!,
    );
    expect(diffs[0]).toEqual({ from: "v0001", to: "v0003" });

    await userEvent.click(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-version-compare-active"]')!,
    );
    expect(diffs[1]).toEqual({ from: "v0003", to: "v0004" });

    const v3Checkbox = card.querySelector<HTMLElement>(
      '[data-version-id="v0003"] [role="checkbox"], [data-version-id="v0003"] input[type="checkbox"]',
    )!;
    const v4Checkbox = card.querySelector<HTMLElement>(
      '[data-version-id="v0004"] [role="checkbox"], [data-version-id="v0004"] input[type="checkbox"]',
    )!;
    await userEvent.click(v3Checkbox);
    await userEvent.click(v4Checkbox);
    expect(
      card.querySelectorAll('[data-slot="sap-version-row"][data-selected="true"]'),
    ).toHaveLength(0);
    expect(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')?.disabled,
    ).toBe(true);
  });

  it("renders Locks & Queue with color-only STMS stages (no RC digits), row selection, refresh, transport link, and agent prompt", async () => {
    const openLinks: string[] = [];
    const sent: string[] = [];
    const onRefresh = vi.fn();
    await using screen = await render(
      <div className="w-[720px] p-4" data-theme-id="takt-classic">
        <SapMcpAppLocksQueueCard
          onOpenLink={(href) => openLinks.push(href)}
          onRefresh={onRefresh}
          onSendMessage={(text) => {
            sent.push(text);
          }}
          payload={LOCKS_SAMPLE}
        />
      </div>,
    );

    const card = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="locks-queue"]',
    )!;
    assertDesignVetoes(card);
    expect(card.querySelector('[data-slot="sap-locks-banner"]')?.textContent).toContain(
      "Заблокирован",
    );

    const stmsStages = card.querySelectorAll<HTMLElement>('[data-slot="sap-locks-stms-stage"]');
    expect(stmsStages.length).toBeGreaterThan(0);
    for (const stage of stmsStages) {
      expect(stage.textContent).toMatch(/^(DEV|TEST|PRD)$/);
      expect(stage.textContent).not.toMatch(/\d/);
    }
    expect(
      card
        .querySelector('[data-trkorr="DEVK904155"] [data-stms-env="TEST"]')
        ?.getAttribute("title"),
    ).toContain("RC 4");

    const secondRow = card.querySelector<HTMLElement>('[data-trkorr="DEVK904155"]')!;
    await userEvent.click(secondRow);
    expect(secondRow.getAttribute("aria-selected")).toBe("true");
    expect(card.querySelector('[data-slot="sap-locks-selected-summary"]')?.textContent).toContain(
      "DEVK904155",
    );

    await userEvent.click(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-locks-refresh"]')!,
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await userEvent.click(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-locks-open-transport"]')!,
    );
    expect(openLinks[0]).toBe("sap://transport/DEVK904155");

    await userEvent.click(
      card.querySelector<HTMLButtonElement>('[data-slot="sap-locks-send-agent"]')!,
    );
    expect(sent[0]).toContain("DEVK904155");
  });

  it("renders loading, error with Retry + Profile settings, and narrow 380px overflow cleanly in light and dark themes", async () => {
    const onRetry = vi.fn();
    const onOpenSettings = vi.fn();
    await using screen = await render(
      <div className="flex w-[380px] flex-col gap-3 dark" data-theme-id="takt-classic">
        <SapMcpAppWhereUsedCard payload={WHERE_USED_SAMPLE} state="loading" />
        <SapMcpAppLocksQueueCard
          errorMessage="Сервер разработки временно не отвечает."
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
          payload={LOCKS_SAMPLE}
          state="error"
        />
        <SapMcpAppVersionTimelineCard
          onOpenDiff={() => {}}
          payload={{
            objectName: "ZCL_SD_CUSTOMER_CONTRACT_PRICING_VALIDATOR",
            env: "DEV",
            versions: [
              {
                id: "v0128",
                label: "v0128",
                status: "active",
                statusLabel: "Активная",
                trkorr: "DEVK904182",
                author: "Участник команды разработки биллинга и расчётов",
                added: 1248,
                deleted: 392,
                timestamp: "22.12 16:40",
              },
              {
                id: "v0127",
                label: "v0127",
                status: "in_request",
                statusLabel: "В запросе",
                trkorr: "DEVK904155",
                author: "Разработчик направления ценообразования В",
                added: 84,
                deleted: 16,
                timestamp: "19.12 14:20",
              },
            ],
          }}
        />
      </div>,
    );

    expect(screen.container.querySelector('[data-slot="sap-mcp-app-loading-bar"]')).not.toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Повторить" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await userEvent.click(page.getByRole("button", { name: "Настройки профиля DEV" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    const overflowCard = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="version-timeline"]',
    )!;
    assertDesignVetoes(overflowCard);
    expect(overflowCard.scrollWidth).toBeLessThanOrEqual(381);
  });

  it("isolates duplicate timeline checkbox IDs and recovers from stale payloads on refresh", async () => {
    await using screen = await render(
      <div className="flex w-[720px] flex-col gap-3">
        <SapMcpAppVersionTimelineCard onOpenDiff={() => {}} payload={VERSIONS_SAMPLE} />
        <SapMcpAppVersionTimelineCard onOpenDiff={() => {}} payload={VERSIONS_SAMPLE} />
        <SapMcpAppLocksQueueCard payload={LOCKS_SAMPLE} />
      </div>,
    );

    const timelines = screen.container.querySelectorAll<HTMLElement>(
      '[data-sap-mcp-app-kind="version-timeline"]',
    );
    const firstLabel = timelines[0]!.querySelector<HTMLLabelElement>(
      '[data-version-id="v0004"] label',
    )!;
    const secondLabel = timelines[1]!.querySelector<HTMLLabelElement>(
      '[data-version-id="v0004"] label',
    )!;
    expect(firstLabel.htmlFor).not.toBe(secondLabel.htmlFor);
    await userEvent.click(secondLabel);
    expect(
      timelines[0]!.querySelector('[data-version-id="v0004"]')?.getAttribute("data-selected"),
    ).toBe("false");
    expect(
      timelines[1]!.querySelector('[data-version-id="v0004"]')?.getAttribute("data-selected"),
    ).toBe("true");

    await screen.rerender(
      <div className="flex w-[720px] flex-col gap-3">
        <SapMcpAppVersionTimelineCard
          onOpenDiff={() => {}}
          payload={{
            ...VERSIONS_SAMPLE,
            versions: [
              { id: "v0010", label: "v0010", status: "active", statusLabel: "Активная" },
              { id: "v0009", label: "v0009", status: "historical", statusLabel: "Историческая" },
            ],
          }}
        />
        <SapMcpAppVersionTimelineCard onOpenDiff={() => {}} payload={VERSIONS_SAMPLE} />
        <SapMcpAppLocksQueueCard
          payload={{
            ...LOCKS_SAMPLE,
            lockTrkorr: "DEVK904012",
            transports: LOCKS_SAMPLE.transports.slice(1),
          }}
        />
      </div>,
    );
    expect(
      timelines[0]!.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("v0009 → v0010");
    expect(
      screen.container.querySelector('[data-slot="sap-locks-selected-summary"]')?.textContent,
    ).toContain("DEVK904012");
  });

  it("disables comparison for non-comparable history moments and incompatible class parts", async () => {
    await using screen = await render(
      <div className="flex w-[720px] flex-col gap-3" data-theme-id="takt-classic">
        <SapMcpAppVersionTimelineCard
          onOpenDiff={() => {}}
          payload={{
            objectName: "ZCL_HIST",
            objectType: "CLAS",
            env: "TEST",
            versions: [
              {
                id: "m-1",
                label: "Момент",
                canCompare: false,
                status: "historical",
                statusLabel: "Историческая",
                trkorr: "DEVK900302",
                author: "Разработчик Б",
                timestamp: "22.12 10:00",
              },
              {
                id: "m-2",
                label: "Момент",
                canCompare: false,
                status: "historical",
                statusLabel: "Историческая",
                trkorr: "DEVK900301",
                author: "Разработчик А",
                timestamp: "20.12 10:00",
              },
            ],
          }}
        />
        <SapMcpAppVersionTimelineCard
          onOpenDiff={() => {}}
          payload={{
            objectName: "ZCL_PARTS",
            objectType: "CLAS",
            env: "DEV",
            versions: [
              {
                id: "cpub-2",
                label: "v0002",
                versno: "0002",
                partType: "CPUB",
                canCompare: true,
                status: "historical",
                statusLabel: "Историческая",
                trkorr: "DEVK900902",
                timestamp: "22.12 16:40",
              },
              {
                id: "cpub-1",
                label: "v0001",
                versno: "0001",
                partType: "CPUB",
                canCompare: true,
                status: "historical",
                statusLabel: "Историческая",
                trkorr: "DEVK900901",
                timestamp: "20.12 10:15",
              },
              {
                id: "cpri-1",
                label: "v0001",
                versno: "0001",
                partType: "CPRI",
                canCompare: true,
                status: "historical",
                statusLabel: "Историческая",
                trkorr: "DEVK900900",
                timestamp: "18.12 09:00",
              },
            ],
          }}
        />
      </div>,
    );

    const cards = screen.container.querySelectorAll<HTMLElement>(
      '[data-sap-mcp-app-kind="version-timeline"]',
    );
    const momentsCard = cards[0]!;
    const partsCard = cards[1]!;
    assertDesignVetoes(momentsCard);
    assertDesignVetoes(partsCard);
    expect(momentsCard.querySelectorAll("[title]")).toHaveLength(0);
    expect(partsCard.querySelectorAll("[title]")).toHaveLength(0);

    const momentCheckboxes = momentsCard.querySelectorAll<HTMLButtonElement>(
      '[data-slot="sap-version-row"] button, [data-slot="sap-version-row"] input[type="checkbox"]',
    );
    expect(momentCheckboxes.length).toBe(2);
    for (const checkbox of momentCheckboxes) {
      expect(checkbox.disabled || checkbox.getAttribute("aria-disabled") === "true").toBe(true);
    }
    expect(
      momentsCard.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')?.disabled,
    ).toBe(true);
    expect(
      momentsCard.querySelector<HTMLButtonElement>('[data-slot="sap-version-compare-active"]')
        ?.disabled,
    ).toBe(true);
    expect(
      momentsCard.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("моментов истории");

    expect(
      partsCard.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("v0001 → v0002");
    expect(
      partsCard.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')?.disabled,
    ).toBe(false);
    expect(partsCard.textContent).not.toContain("+0");
    expect(partsCard.textContent).not.toContain("-0");

    const cpub1Check = partsCard.querySelector<HTMLElement>(
      '[data-version-id="cpub-1"] [role="checkbox"], [data-version-id="cpub-1"] input[type="checkbox"]',
    )!;
    const cpri1Check = partsCard.querySelector<HTMLElement>(
      '[data-version-id="cpri-1"] [role="checkbox"], [data-version-id="cpri-1"] input[type="checkbox"]',
    )!;
    await userEvent.click(cpub1Check);
    await userEvent.click(cpri1Check);
    expect(
      partsCard.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')?.disabled,
    ).toBe(true);
    expect(
      partsCard.querySelector('[data-slot="sap-version-comparison-summary"]')?.textContent,
    ).toContain("CPRI и CPUB");

    // Hovering disabled Compare with Active on mismatched active CPUB + CPRI explains part incompatibility (not history moments).
    await screen.rerender(
      <div className="flex w-[720px] flex-col gap-3" data-theme-id="takt-classic">
        <SapMcpAppVersionTimelineCard
          onOpenDiff={() => {}}
          payload={{
            objectName: "ZCL_PARTS_ACTIVE",
            objectType: "CLAS",
            env: "DEV",
            versions: [
              {
                id: "cpub-active",
                label: "v0002",
                versno: "0002",
                partType: "CPUB",
                canCompare: true,
                status: "active",
                statusLabel: "Активная",
                timestamp: "22.12 16:40",
              },
              {
                id: "cpri-old",
                label: "v0001",
                versno: "0001",
                partType: "CPRI",
                canCompare: true,
                status: "historical",
                statusLabel: "Историческая",
                timestamp: "18.12 09:00",
              },
            ],
          }}
        />
      </div>,
    );
    const activePartsCard = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="version-timeline"]',
    )!;
    expect(activePartsCard.querySelectorAll("[title]")).toHaveLength(0);
    const compareActiveBtn = activePartsCard.querySelector<HTMLButtonElement>(
      '[data-slot="sap-version-compare-active"]',
    )!;
    expect(compareActiveBtn.disabled).toBe(true);
    await userEvent.hover(compareActiveBtn.parentElement!);
    await expect.element(page.getByText("Нет совместимой версии для части CPUB")).toBeVisible();
  });
});
