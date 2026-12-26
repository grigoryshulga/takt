import { SettingsIcon, TableIcon } from "lucide-react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { TestSapHostProvider } from "../../host/testHost.test-util";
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
      <TestSapHostProvider>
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
        </SapCard>
      </TestSapHostProvider>,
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
      <TestSapHostProvider>
        <SapInput aria-label="Поле" onChange={() => {}} value="" />
      </TestSapHostProvider>,
    );
    expect(inputHtml).toContain('data-slot="sap-input"');

    const selectChildrenHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapSelect aria-label="Выбор через children" defaultValue="b" onChange={() => {}}>
          <option value="a">Альфа</option>
          <option value="b">Бета</option>
        </SapSelect>
      </TestSapHostProvider>,
    );
    expect(selectChildrenHtml).toContain('data-slot="sap-select"');
    expect(selectChildrenHtml).toContain(
      '<select aria-hidden="true" aria-label="Выбор через children"',
    );
    expect(selectChildrenHtml).toContain("Бета");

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
    expect(emptyHtml).not.toContain("not-dark:bg-clip-padding");
    expect(emptyHtml).not.toContain("before:shadow-[0_1px_--theme(--color-black/4%)]");

    const neutralTargetHtml = renderToStaticMarkup(
      <SapTargetBadge profile={{ system: "CUSTOM", client: "100" }} />,
    );
    expect(neutralTargetHtml).not.toContain("dark:bg-input/32");

    const compactEmptyHtml = renderToStaticMarkup(
      <SapEmptyState compact icon={TableIcon} title="Пусто" />,
    );
    expect(compactEmptyHtml).not.toContain('data-slot="sap-empty-media"');

    const toggleTabsHtml = renderToStaticMarkup(
      <TestSapHostProvider>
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
        />
      </TestSapHostProvider>,
    );
    expect(toggleTabsHtml).toContain('data-slot="sap-dumps-user-toggle"');
    expect(toggleTabsHtml).toContain('role="group"');
    expect(toggleTabsHtml).toContain('aria-pressed="true"');
    expect(toggleTabsHtml).toContain('aria-label="Мои (DEVUSER)"');
    expect(toggleTabsHtml).not.toContain("bg-muted/85");
  });

  it("delegates SapTabs, SapModal, and SapConfirmDialog to the host adapter and requires SapHostProvider", () => {
    expect(() =>
      renderRaw(
        <SapTabs
          ariaLabel="Вкладки"
          items={[{ id: "one", label: "Первая" }]}
          onValueChange={() => {}}
          value="one"
        />,
      ),
    ).toThrow(/useSapHost must be used within a SapHostProvider/);

    expect(() =>
      renderRaw(
        <SapModal onOpenChange={() => {}} open title="Окно">
          Тело
        </SapModal>,
      ),
    ).toThrow(/useSapHost must be used within a SapHostProvider/);

    expect(() =>
      renderRaw(
        <SapConfirmDialog
          confirmLabel="Да"
          description="Подтвердить?"
          onConfirm={() => {}}
          onOpenChange={() => {}}
          open
          title="Проверка"
        />,
      ),
    ).toThrow(/useSapHost must be used within a SapHostProvider/);

    const tabsHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapTabs
          ariaLabel="Режим"
          items={[
            { id: "a", label: "Альфа", badge: 3, badgeTone: "warning" },
            { id: "b", label: "Бета", tooltip: "Подсказка", disabled: true },
          ]}
          onValueChange={() => {}}
          size="sm"
          value="a"
        />
      </TestSapHostProvider>,
    );
    expect(tabsHtml).toContain('data-slot="sap-tabs"');
    expect(tabsHtml).toContain('role="tablist"');
    expect(tabsHtml).toContain('role="tab"');
    expect(tabsHtml).toContain('aria-selected="true"');
    expect(tabsHtml).not.toContain("aria-pressed");
    expect(tabsHtml).toContain(">3<");
    expect(tabsHtml).toContain("disabled");

    const modalHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapModal
          badge={<span>DEV</span>}
          bodyClassName="custom-body"
          closeDisabled
          flushBody
          footer={<span>Готово</span>}
          maxWidth="xl"
          onOpenChange={() => {}}
          open
          subtitle="Подзаголовок"
          title="Публикация"
        >
          <div>Контент</div>
        </SapModal>
      </TestSapHostProvider>,
    );
    expect(modalHtml).toContain('data-slot="sap-modal"');
    expect(modalHtml).toContain('data-slot="host-dialog-title">Публикация<');
    expect(modalHtml).toContain('data-slot="host-dialog-badge"><span>DEV</span><');
    expect(modalHtml).toContain("Подзаголовок");
    expect(modalHtml).toContain('data-flush="true"');
    expect(modalHtml).toContain("custom-body");
    expect(modalHtml).toContain("sm:max-w-[60rem]");
    expect(modalHtml).toContain("disabled");
    expect(modalHtml).toContain("Готово");

    const emptySubtitleModalHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapModal onOpenChange={() => {}} open subtitle="" title="Без подзаголовка">
          <div>Контент</div>
        </SapModal>
      </TestSapHostProvider>,
    );
    expect(emptySubtitleModalHtml).not.toContain('data-slot="host-dialog-footer"');

    const confirmHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapConfirmDialog
          busy
          cancelLabel="Назад"
          confirmLabel="Удалить"
          description="Удалить запись?"
          onConfirm={() => {}}
          onOpenChange={() => {}}
          open
          title="Подтверждение"
          tone="danger"
        />
      </TestSapHostProvider>,
    );
    expect(confirmHtml).toContain('data-slot="sap-confirm-dialog"');
    expect(confirmHtml).toContain('role="alertdialog"');
    expect(confirmHtml).toContain('data-tone="danger"');
    expect(confirmHtml).toContain('aria-busy="true"');
    expect(confirmHtml).toContain("Назад");
    expect(confirmHtml).toContain("Удалить");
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

  it("delegates SapInput, SapSelect, and SapCheckbox through SapHostProvider controls", () => {
    const html = renderRaw(
      <TestSapHostProvider
        controls={{
          Input: (props) => (
            <input
              aria-invalid={props.invalid || undefined}
              autoComplete={props.autoComplete}
              data-host="custom-input"
              data-size={props.size}
              data-slot={props["data-slot"]}
              data-testid={props["data-testid"]}
              disabled={props.disabled}
              maxLength={props.maxLength}
              readOnly={props.readOnly}
              type={props.type}
              value={props.value}
            />
          ),
          Select: (props) => (
            <div
              aria-label={props["aria-label"]}
              data-class={props.className}
              data-host="custom-select"
              data-placeholder={props.placeholder}
              data-size={props.size}
              data-slot={props["data-slot"]}
              data-value={props.value}
            >
              {props.options.map((o) => o.label).join(",")}
            </div>
          ),
          Checkbox: (props) => (
            <span
              aria-checked={props.checked}
              aria-disabled={props.disabled || undefined}
              data-host="custom-checkbox"
              id={props.id}
              role="checkbox"
            />
          ),
        }}
      >
        <SapInput
          aria-invalid
          autoComplete="new-password"
          maxLength={64}
          onChange={() => {}}
          size="compact"
          type="password"
          value="secret"
        />
        <SapInput onChange={() => {}} type="date" value="2026-12-23" />
        <SapSearchInput aria-label="Поиск" onChange={() => {}} value="" />
        <SapSelect
          ariaLabel="Профиль"
          onValueChange={() => {}}
          options={[
            { label: "По умолчанию", value: "" },
            { label: "ERP DEV", value: "erp" },
          ]}
          placeholder="Выберите профиль"
          size="sm"
          triggerClassName="h-8 font-mono"
          value=""
        />
        <SapCheckbox
          checked
          description="Описание"
          disabled
          id="cap-check"
          label="Флаг"
          onCheckedChange={() => {}}
        />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-host="custom-input"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('maxLength="64"');
    expect(html).toContain('type="password"');
    expect(html).toContain('type="date"');
    expect(html).toContain('data-size="compact"');
    expect(html).toContain('data-host="custom-select"');
    expect(html).toContain('data-class="min-w-0 h-8 font-mono"');
    expect(html).toContain('data-value=""');
    expect(html).toContain("По умолчанию,ERP DEV");
    expect(html).toContain('data-host="custom-checkbox"');
    expect(html).toContain('id="cap-check"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain("opacity-64");
    expect(html).toContain("z-10");
  });

  it("throws when SapInput, SapTextarea, SapSelect, SapCheckbox, or SapSwitch are rendered without SapHostProvider", () => {
    expect(() => renderRaw(<SapInput aria-label="Поле" onChange={() => {}} value="" />)).toThrow(
      /useSapHost must be used within a SapHostProvider/,
    );
    expect(() =>
      renderRaw(<SapTextarea aria-label="Текст" onChange={() => {}} value="" />),
    ).toThrow(/useSapHost must be used within a SapHostProvider/);
    expect(() =>
      renderRaw(
        <SapSelect
          ariaLabel="Выбор"
          onValueChange={() => {}}
          options={[{ label: "A", value: "a" }]}
          value="a"
        />,
      ),
    ).toThrow(/useSapHost must be used within a SapHostProvider/);
    expect(() => renderRaw(<SapCheckbox checked onCheckedChange={() => {}} />)).toThrow(
      /useSapHost must be used within a SapHostProvider/,
    );
    expect(() => renderRaw(<SapSwitch checked onCheckedChange={() => {}} />)).toThrow(
      /useSapHost must be used within a SapHostProvider/,
    );
  });

  it("delegates SapTextarea and SapSwitch through SapHostProvider controls without duplicated recipes", () => {
    const html = renderRaw(
      <TestSapHostProvider
        controls={{
          Textarea: (props) => (
            <textarea
              aria-invalid={props.invalid || undefined}
              aria-label={props["aria-label"]}
              autoFocus={props.autoFocus}
              data-class={props.className}
              data-host="custom-textarea"
              data-slot={props["data-slot"]}
              data-testid={props["data-testid"]}
              disabled={props.disabled}
              readOnly={props.readOnly}
              rows={props.rows}
              spellCheck={props.spellCheck}
              value={props.value}
            />
          ),
          Switch: (props) => (
            <button
              aria-checked={props.checked}
              aria-label={props["aria-label"]}
              data-host="custom-switch"
              disabled={props.disabled}
              id={props.id}
              role="switch"
              type="button"
            />
          ),
        }}
      >
        <SapTextarea
          aria-label="Правила"
          autoFocus
          className="min-h-56 resize-y"
          data-slot="sap-architecture-rules-editor"
          data-testid="rules-editor"
          invalid
          mono
          onChange={() => {}}
          rows={8}
          spellCheck={false}
          value="{}"
        />
        <SapSwitch
          aria-label="Включить правила"
          checked
          disabled
          id="rules-toggle"
          label="Правила"
          onCheckedChange={() => {}}
        />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-host="custom-textarea"');
    expect(html).toContain('data-slot="sap-architecture-rules-editor"');
    expect(html).toContain('data-testid="rules-editor"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('data-class="font-mono text-xs min-h-56 resize-y"');
    expect(html).toContain('rows="8"');
    expect(html).toContain('data-host="custom-switch"');
    expect(html).toContain('aria-label="Включить правила"');
    expect(html).toContain('id="rules-toggle"');
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain("cursor-not-allowed opacity-64");
    expect(html).toContain('<span class="min-w-0 opacity-64">');
    expect(html).not.toContain("dark:data-checked:bg-white");
    expect(html).not.toContain("not-dark:bg-clip-padding");
  });

  it("does not emit duplicate empty option values in TestSapHostProvider select and preserves placeholder for unknown values", () => {
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapSelect
          ariaLabel="Git-проект"
          onValueChange={() => {}}
          options={[
            { label: "По умолчанию", value: "" },
            { label: "Takt", value: "takt" },
          ]}
          placeholder="Выберите проект"
          value=""
        />
      </TestSapHostProvider>,
    );
    expect(html).toContain("По умолчанию");
    expect(html).not.toContain('disabled="" value="">Выберите проект');

    const staleHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapSelect
          ariaLabel="Git-проект"
          onValueChange={() => {}}
          options={[
            { label: "По умолчанию", value: "" },
            { label: "Takt", value: "takt" },
          ]}
          placeholder="Выберите проект"
          value="stale-id"
        />
      </TestSapHostProvider>,
    );
    expect(staleHtml).toContain(
      '<option disabled="" value="__sap_select_placeholder__" selected="">Выберите проект</option>',
    );
  });
});
