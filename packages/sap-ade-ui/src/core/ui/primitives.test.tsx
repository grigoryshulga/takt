import { SettingsIcon, TableIcon } from "lucide-react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { TestSapHostProvider } from "../../host/testHost";
import type { SapHostTooltipProps } from "../../host/types";

import { targetLabel, targetTitle } from "../models";
import { copyToClipboard, downloadJsonFile, downloadTextFile } from "./fileActions";
import {
  DEFAULT_SAP_STATUS_AUTO_DISMISS_MS,
  SapAlert,
  shouldAutoDismissSapAlert,
} from "./SapAlert";
import { SapBadge } from "./SapBadge";
import { SapButton, SapIconButton } from "./SapButton";
import { SapCard } from "./SapCard";
import { SapCheckbox, SapSwitch } from "./SapCheckbox";
import { SapCollapsible } from "./SapCollapsible";
import { SapConfirmDialog } from "./SapConfirmDialog";
import { SapEmptyState } from "./SapEmptyState";
import { SapField, SapInput, SapSearchInput, SapTextarea } from "./SapInput";
import { SapKeyValue } from "./SapKeyValue";
import { SapModal } from "./SapModal";
import { SapObjectIcon, sapObjectToneClass } from "./SapObjectIcon";
import { SapPagination } from "./SapPagination";
import { SapSelect } from "./SapSelect";
import { SapSkeleton } from "./SapSkeleton";
import { SapTabs } from "./SapTabs";
import { SapTargetBadge } from "./SapTargetBadge";
import { SapTooltip } from "./SapTooltip";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

describe("foundation primitives", () => {
  it("server-renders the shell primitives without a DOM", () => {
    const html = renderToStaticMarkup(
      <SapCard padding="sm">
        <SapAlert title="Проверка" tone="warning">
          Маршрут доступен.
        </SapAlert>
        <SapButton variant="outline">Проверить</SapButton>
        <SapIconButton icon={SettingsIcon} label="Настройки" />
        <SapTabs
          ariaLabel="Вкладки"
          items={[{ id: "one", label: "Первая" }]}
          onValueChange={() => {}}
          value="one"
        />
        <SapField hint="Подсказка" label="Поле">
          <SapInput aria-label="Поле" onChange={() => {}} value="" />
        </SapField>
        <SapSearchInput aria-label="Поиск" onChange={() => {}} value="" />
        <SapTextarea aria-label="Текст" onChange={() => {}} value="" />
        <SapSelect
          ariaLabel="Выбор"
          onValueChange={() => {}}
          options={[{ label: "Первый", value: "one" }]}
          value="one"
        />
        <SapCheckbox checked label="Флаг" onCheckedChange={() => {}} />
        <SapSwitch checked label="Переключатель" onCheckedChange={() => {}} />
        <SapCollapsible title="Детали">
          <div>Тело</div>
        </SapCollapsible>
        <SapKeyValue items={[{ label: "Маршрут", mono: true, value: "DEV/100" }]} />
        <SapPagination onPageChange={() => {}} page={0} pageCount={3} total={30} />
        <SapSkeleton label="Загрузка" />
        <SapObjectIcon label="Класс" type="CLAS" />
        <SapEmptyState icon={TableIcon} title="Пусто" />
      </SapCard>,
    );

    expect(html).toContain("sap-card");
    expect(html).toContain("sap-alert");
    expect(html).toContain("sap-input");
    expect(html).toContain("sap-select");
    expect(html).toContain("sap-pagination");
    expect(html).toContain("sap-empty-state");
  });

  it("exposes overlay and clipboard helpers for lane authors", () => {
    expect(typeof SapModal).toBe("function");
    expect(typeof SapConfirmDialog).toBe("function");
    expect(typeof SapTooltip).toBe("function");
    expect(typeof copyToClipboard).toBe("function");
    expect(typeof downloadTextFile).toBe("function");
    expect(typeof downloadJsonFile).toBe("function");
  });

  it("keeps the empty table cell as an ASCII dash instead of an em dash", async () => {
    const models = await import("../models");
    expect(models.emptyCell).toBe("-");
    expect(models.cellText(null)).toBe("-");
  });

  it("Issue #44/#49: renders clean DEV/TEST/PROD target badges without QAS or mandant, aligned DEV dot, accent CTA, and semantic object icon tones", () => {
    const devHtml = renderToStaticMarkup(
      <SapTargetBadge profile={{ system: "DEV", client: "100" }} />,
    );
    const testHtml = renderToStaticMarkup(
      <SapTargetBadge profile={{ system: "QAS", client: "200" }} />,
    );
    const prdHtml = renderToStaticMarkup(
      <SapTargetBadge emphasizePrd fullRoute profile={{ system: "PRD", client: "300" }} />,
    );

    expect(targetLabel({ system: "DEV", client: "100" })).toBe("DEV");
    expect(targetLabel({ system: "QAS", client: "200" })).toBe("TEST");
    expect(targetLabel({ system: "PRD", client: "300" })).toBe("PRD");
    expect(targetLabel({ system: "DEV", client: "100", label: "DEV/100" })).toBe("DEV");
    expect(targetLabel({ system: "DEV", client: "100", label: "DEV 100" })).toBe("DEV");
    expect(targetLabel({ system: "PRD", client: "300", label: "PRD (300)" })).toBe("PRD");
    expect(targetTitle({ system: "DEV", client: "100" })).toBe("DEV");
    expect(targetTitle({ system: "PRD", client: "300" })).toBe("PRD");
    expect(targetTitle({ system: "DEV", client: "100", label: "ERP DEV" })).toBe("ERP DEV · DEV");

    expect(devHtml).toContain('data-sap-env="dev"');
    expect(devHtml).toContain(">DEV<");
    expect(devHtml).toContain("bg-[var(--sap-env-dev)]");
    expect(devHtml).not.toContain("/100");
    expect(testHtml).toContain('data-sap-env="test"');
    expect(testHtml).toContain(">TEST<");
    expect(testHtml).not.toContain("/200");
    expect(prdHtml).toContain('data-sap-env="prd"');
    expect(prdHtml).toContain(">PRD<");
    expect(prdHtml).not.toContain("/300");
    expect(`${devHtml}${testHtml}${prdHtml}`).not.toContain("QAS");

    const accentBtnHtml = renderToStaticMarkup(<SapButton variant="accent">Подтвердить</SapButton>);
    expect(accentBtnHtml).toContain('data-variant="default"');
    expect(accentBtnHtml).toContain("bg-[var(--sap-cta-batch)]");
    expect(accentBtnHtml).toContain("text-[var(--sap-cta-batch-fg)]");

    expect(sapObjectToneClass("CLAS")).toContain("--sap-obj-clas");
    expect(sapObjectToneClass("INTF")).toContain("--sap-obj-intf");
    expect(sapObjectToneClass("PROG")).toContain("--sap-obj-prog");
    expect(sapObjectToneClass("TABL")).toContain("--sap-obj-tabl");
    expect(sapObjectToneClass("FUGR")).toContain("--sap-obj-fugr");
  });

  it("Issue #49/#217: delegates SapButton, SapBadge, and SapTooltip to host controls while preserving SAP semantics", () => {
    const outlineBtnHtml = renderToStaticMarkup(
      <SapButton aria-haspopup="menu" data-history-back="true" size="compact" variant="outline">
        Outline
      </SapButton>,
    );
    expect(outlineBtnHtml).toContain('data-slot="sap-button"');
    expect(outlineBtnHtml).toContain('data-variant="outline"');
    expect(outlineBtnHtml).toContain('data-size="compact"');
    expect(outlineBtnHtml).toContain('aria-haspopup="menu"');
    expect(outlineBtnHtml).toContain('data-history-back="true"');
    expect(outlineBtnHtml).not.toContain("before:shadow-[0_1px_--theme(--color-black/4%)]");
    expect(outlineBtnHtml).not.toContain("inline-grid");

    const warningBtnHtml = renderToStaticMarkup(<SapButton variant="warning">Внимание</SapButton>);
    expect(warningBtnHtml).toContain('data-variant="warning"');

    const microIconHtml = renderToStaticMarkup(
      <SapIconButton icon={SettingsIcon} label="Микро" size="icon-micro" />,
    );
    expect(microIconHtml).toContain('data-slot="sap-icon-button"');
    expect(microIconHtml).toContain('data-size="icon-micro"');
    expect(microIconHtml).toContain('aria-label="Микро"');

    const badgeSuccessHtml = renderToStaticMarkup(
      <SapBadge data-sap-env="dev" size="sm" variant="success">
        OK
      </SapBadge>,
    );
    const badgeWarningHtml = renderToStaticMarkup(
      <SapBadge data-stms-env="TEST" data-stms-status="warning" variant="warning">
        WARN
      </SapBadge>,
    );
    const badgeErrorHtml = renderToStaticMarkup(<SapBadge variant="error">ERR</SapBadge>);
    expect(badgeSuccessHtml).toContain('data-slot="sap-badge"');
    expect(badgeSuccessHtml).toContain('data-variant="success"');
    expect(badgeSuccessHtml).toContain('data-size="sm"');
    expect(badgeSuccessHtml).toContain('data-sap-env="dev"');
    expect(badgeSuccessHtml).toContain("sap-cap-trim");
    expect(badgeSuccessHtml).not.toContain("dark:bg-success/16");
    expect(badgeWarningHtml).toContain('data-variant="warning"');
    expect(badgeWarningHtml).toContain('data-stms-env="TEST"');
    expect(badgeWarningHtml).toContain('data-stms-status="warning"');
    expect(badgeErrorHtml).toContain('data-variant="error"');

    const tooltipSpy = vi.fn((props: SapHostTooltipProps) => (
      <span
        data-align={props.align}
        data-delay={props.delay}
        data-side={props.side}
        data-tip-class={props.className}
        data-tip-label={String(props.label)}
        data-tip-slot={props["data-slot"]}
      >
        {props.children}
      </span>
    ));
    const tooltipHtml = renderRaw(
      <TestSapHostProvider controls={{ Tooltip: tooltipSpy }}>
        <SapTooltip align="end" className="font-mono" delay={120} label="Подсказка" side="left">
          <span>Цель</span>
        </SapTooltip>
      </TestSapHostProvider>,
    );
    expect(tooltipSpy).toHaveBeenCalledTimes(1);
    expect(tooltipHtml).toContain('data-tip-slot="sap-tooltip"');
    expect(tooltipHtml).toContain('data-tip-label="Подсказка"');
    expect(tooltipHtml).toContain('data-side="left"');
    expect(tooltipHtml).toContain('data-align="end"');
    expect(tooltipHtml).toContain('data-delay="120"');
    expect(tooltipHtml).toContain('data-tip-class="font-mono"');

    const emptyTooltipSpy = vi.fn((props: SapHostTooltipProps) => props.children);
    const emptyTooltipHtml = renderRaw(
      <TestSapHostProvider controls={{ Tooltip: emptyTooltipSpy }}>
        <SapTooltip label="">
          <span>Без подсказки</span>
        </SapTooltip>
      </TestSapHostProvider>,
    );
    expect(emptyTooltipSpy).not.toHaveBeenCalled();
    expect(emptyTooltipHtml).toBe("<span>Без подсказки</span>");

    const inputHtml = renderToStaticMarkup(
      <SapInput aria-label="Поле" onChange={() => {}} value="" />,
    );
    expect(inputHtml).toContain("focus-visible:ring-2 focus-visible:ring-inset");
    expect(inputHtml).not.toContain("ring-[3px]");
    expect(inputHtml).not.toContain("ring-ring/24");

    const selectChildrenHtml = renderToStaticMarkup(
      <SapSelect aria-label="Выбор через children" defaultValue="b" onChange={() => {}}>
        <option value="a">Альфа</option>
        <option value="b">Бета</option>
      </SapSelect>,
    );
    expect(selectChildrenHtml).toContain('role="combobox"');
    expect(selectChildrenHtml).toContain('data-slot="sap-select"');
    expect(selectChildrenHtml).toContain(
      '<select aria-hidden="true" aria-label="Выбор через children"',
    );
    expect(selectChildrenHtml).toContain("Бета");
    expect(selectChildrenHtml).toContain("focus-visible:ring-2 focus-visible:ring-inset");
    expect(selectChildrenHtml).not.toContain("ring-[3px]");

    const compactAlertHtml = renderToStaticMarkup(
      <SapAlert size="compact" title="Компактно" tone="warning">
        Сообщение
      </SapAlert>,
    );
    expect(compactAlertHtml).toContain('data-size="compact"');
    expect(compactAlertHtml).toContain("rounded-lg px-2.5 py-1.5 text-xs");

    const cardHtml = renderToStaticMarkup(<SapCard padding="sm">Контент</SapCard>);
    expect(cardHtml).toContain("bg-card/40");
    expect(cardHtml).toContain("rounded-[var(--control-radius)]");
    expect(cardHtml).not.toContain("dark:bg-card");

    const emptyHtml = renderToStaticMarkup(
      <SapEmptyState description="Добавьте объект" icon={TableIcon} title="Нет данных" />,
    );
    expect(emptyHtml).toContain('data-slot="sap-empty-media"');
    expect(emptyHtml).toContain("-rotate-10");
    expect(emptyHtml).toContain("rotate-10");
    expect(emptyHtml).toContain("size-9");

    const compactEmptyHtml = renderToStaticMarkup(
      <SapEmptyState compact icon={TableIcon} title="Пусто" />,
    );
    expect(compactEmptyHtml).not.toContain('data-slot="sap-empty-media"');

    const toggleTabsHtml = renderToStaticMarkup(
      <SapTabs
        ariaLabel="Быстрый фильтр по пользователю"
        dataSlot="sap-dumps-user-toggle"
        items={[
          { id: "all", label: "Все" },
          { id: "mine", label: "Мои", ariaLabel: "Мои (DEVUSER)" },
        ]}
        onValueChange={() => {}}
        selectionMode="toggle"
        size="sm"
        value="all"
      />,
    );
    expect(toggleTabsHtml).toContain('data-slot="sap-dumps-user-toggle"');
    expect(toggleTabsHtml).toContain('role="group"');
    expect(toggleTabsHtml).toContain('aria-pressed="true"');
    expect(toggleTabsHtml).toContain('aria-label="Мои (DEVUSER)"');
    expect(toggleTabsHtml).toContain("bg-muted/85");
  });

  it("SapAlert renders dismiss control when onDismiss is provided and forbids auto-dismiss for danger tone", () => {
    const dismissibleHtml = renderToStaticMarkup(
      <SapAlert
        action={<SapButton size="xs">Повторить</SapButton>}
        autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
        onDismiss={() => {}}
        title="Статус"
        tone="success"
      >
        План отклонён.
      </SapAlert>,
    );
    expect(dismissibleHtml).toContain('data-slot="sap-alert-dismiss"');
    expect(dismissibleHtml).toContain('aria-label="Закрыть уведомление"');
    expect(dismissibleHtml).toContain("Повторить");
    expect(dismissibleHtml).not.toMatch(/\bborder-l-[234]\b/);

    const customLabelHtml = renderToStaticMarkup(
      <SapAlert dismissLabel="Скрыть ошибку" onDismiss={() => {}} tone="danger">
        Ошибка SAP
      </SapAlert>,
    );
    expect(customLabelHtml).toContain('data-slot="sap-alert-dismiss"');
    expect(customLabelHtml).toContain('aria-label="Скрыть ошибку"');

    const staticHtml = renderToStaticMarkup(
      <SapAlert title="Маршрут PRD" tone="danger">
        Охранный баннер
      </SapAlert>,
    );
    expect(staticHtml).not.toContain('data-slot="sap-alert-dismiss"');

    const noop = () => {};
    expect(DEFAULT_SAP_STATUS_AUTO_DISMISS_MS).toBe(4500);
    expect(
      shouldAutoDismissSapAlert({
        tone: "success",
        onDismiss: noop,
        autoDismissMs: DEFAULT_SAP_STATUS_AUTO_DISMISS_MS,
      }),
    ).toBe(true);
    expect(
      shouldAutoDismissSapAlert({
        tone: "info",
        onDismiss: noop,
        autoDismissMs: 1000,
      }),
    ).toBe(true);
    expect(
      shouldAutoDismissSapAlert({
        tone: "warning",
        onDismiss: noop,
        autoDismissMs: 1000,
      }),
    ).toBe(true);
    expect(
      shouldAutoDismissSapAlert({
        tone: "danger",
        onDismiss: noop,
        autoDismissMs: DEFAULT_SAP_STATUS_AUTO_DISMISS_MS,
      }),
    ).toBe(false);
    expect(
      shouldAutoDismissSapAlert({
        tone: "success",
        onDismiss: undefined,
        autoDismissMs: DEFAULT_SAP_STATUS_AUTO_DISMISS_MS,
      }),
    ).toBe(false);
    expect(
      shouldAutoDismissSapAlert({
        tone: "success",
        onDismiss: noop,
        autoDismissMs: 0,
      }),
    ).toBe(false);
  });
});
