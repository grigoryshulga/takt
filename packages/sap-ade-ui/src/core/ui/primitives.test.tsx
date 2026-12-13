import { SettingsIcon, TableIcon } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { copyToClipboard, downloadJsonFile, downloadTextFile } from "./fileActions";
import { SapAlert } from "./SapAlert";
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

  it("Issue #44: renders DEV/TEST/PRD target badges without QAS, accent CTA button, and semantic object icon tones", () => {
    const devHtml = renderToStaticMarkup(
      <SapTargetBadge profile={{ system: "DEV", client: "100" }} statusDotClassName="bg-success" />,
    );
    const testHtml = renderToStaticMarkup(
      <SapTargetBadge profile={{ system: "TEST", client: "200" }} />,
    );
    const prdHtml = renderToStaticMarkup(
      <SapTargetBadge emphasizePrd profile={{ system: "PRD", client: "300" }} />,
    );

    expect(devHtml).toContain('data-sap-env="dev"');
    expect(devHtml).toContain("DEV/100");
    expect(devHtml).toContain("bg-success");
    expect(testHtml).toContain('data-sap-env="test"');
    expect(testHtml).toContain("TEST/200");
    expect(prdHtml).toContain('data-sap-env="prd"');
    expect(prdHtml).toContain("PRD/300");
    expect(`${devHtml}${testHtml}${prdHtml}`).not.toContain("QAS");

    const accentBtnHtml = renderToStaticMarkup(<SapButton variant="accent">Подтвердить</SapButton>);
    expect(accentBtnHtml).toContain("bg-[var(--sap-cta-batch)]");
    expect(accentBtnHtml).toContain("rounded-[var(--control-radius)]");

    expect(sapObjectToneClass("CLAS")).toContain("--sap-obj-clas");
    expect(sapObjectToneClass("INTF")).toContain("--sap-obj-intf");
    expect(sapObjectToneClass("PROG")).toContain("--sap-obj-prog");
    expect(sapObjectToneClass("TABL")).toContain("--sap-obj-tabl");
    expect(sapObjectToneClass("FUGR")).toContain("--sap-obj-fugr");
  });
});
