import { Code2Icon, FlaskConicalIcon, RefreshCwIcon } from "lucide-react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { MethodActionBar } from "./MethodActionBar";
import { ObjectHeaderCompact } from "./ObjectHeaderCompact";
import { ObjectOverflowMenu } from "./ObjectOverflowMenu";
import { ObjectTabsRow } from "./ObjectTabsRow";
import { SapBadge } from "./SapBadge";
import { SapButton, SapIconButton } from "./SapButton";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

describe("compact object UI primitives (#116)", () => {
  it("renders ObjectHeaderCompact as a single-row header with inline description and meta slots", () => {
    const html = renderToStaticMarkup(
      <ObjectHeaderCompact
        description="Расчёт контрактных скидок SD"
        envSlot={<span data-slot="env-slot">DEV</span>}
        metaSlot={
          <>
            <span data-slot="pkg">ZSD_PRICING</span>
            <SapBadge size="sm" variant="secondary">
              FINAL
            </SapBadge>
          </>
        }
        primaryAction={
          <SapButton size="xs" variant="accent">
            <Code2Icon aria-hidden />
            Открыть код
          </SapButton>
        }
        refreshAction={<SapIconButton icon={RefreshCwIcon} label="Обновить" size="icon-xs" />}
        title="ZCL_DISCOUNT_CALC"
      />,
    );

    expect(html).toContain('data-slot="object-header-compact"');
    expect(html).toContain("data-surface-subheader");
    expect(html).toContain("h-10 min-h-10");
    expect(html).toContain("ZCL_DISCOUNT_CALC");
    expect(html).toContain("Расчёт контрактных скидок SD");
    expect(html).toContain("ZSD_PRICING");
    expect(html).toContain("FINAL");
    expect(html).toContain("Открыть код");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("hides title in ObjectHeaderCompact when hideTitle is enabled", () => {
    const html = renderToStaticMarkup(<ObjectHeaderCompact hideTitle title="ZCL_DISCOUNT_CALC" />);
    expect(html).not.toContain('data-slot="object-header-title"');
  });

  it("renders ObjectOverflowMenu trigger with aria-label and omits itself when empty", () => {
    const emptyHtml = renderToStaticMarkup(
      <ObjectOverflowMenu sections={[{ id: "empty", items: [] }]} />,
    );
    expect(emptyHtml).toBe("");

    const html = renderToStaticMarkup(
      <ObjectOverflowMenu
        sections={[
          {
            id: "parts",
            label: "Части класса",
            items: [{ id: "full", label: "Весь код", icon: Code2Icon, onSelect: () => {} }],
          },
          {
            id: "actions",
            items: [
              {
                id: "unit",
                label: "ABAP Unit",
                icon: FlaskConicalIcon,
                badge: "12/12",
                badgeTone: "success",
                onSelect: () => {},
              },
            ],
          },
        ]}
        triggerLabel="Действия с объектом"
      />,
    );

    expect(html).toContain('data-slot="object-overflow-menu-trigger"');
    expect(html).toContain('aria-label="Действия с объектом"');
  });

  it("renders ObjectTabsRow with counts, active underline state, and trailing slot", () => {
    const html = renderToStaticMarkup(
      <ObjectTabsRow
        ariaLabel="Секции класса"
        items={[
          { id: "methods", label: "Методы", count: 11 },
          { id: "types", label: "Типы", count: 20 },
          { id: "events", label: "События", count: 0 },
        ]}
        onValueChange={() => {}}
        trailing={<span data-slot="relations">Наследники 3</span>}
        value="methods"
      />,
    );

    expect(html).toContain('data-slot="object-tabs-row"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-tab-id="methods"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('data-active="true"');
    expect(html).toContain("Методы");
    expect(html).toContain("11");
    expect(html).toContain("Типы");
    expect(html).toContain("20");
    expect(html).toContain("События");
    expect(html).toContain('data-slot="object-tabs-row-trailing"');
    expect(html).toContain("Наследники 3");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders MethodActionBar with description, leading, trailing, and action controls", () => {
    const html = renderToStaticMarkup(
      <MethodActionBar
        description="Расчёт контрактной скидки по позиции заказа"
        leadingSlot={<span data-slot="expand-left">»</span>}
        trailingSlot={<span data-slot="expand-right">«</span>}
      >
        <SapButton size="xs" variant="ghost">
          В чат
        </SapButton>
      </MethodActionBar>,
    );

    expect(html).toContain('data-slot="method-action-bar"');
    expect(html).toContain('data-slot="method-action-bar-description"');
    expect(html).toContain("Расчёт контрактной скидки по позиции заказа");
    expect(html).toContain('data-slot="expand-left"');
    expect(html).toContain('data-slot="expand-right"');
    expect(html).toContain("В чат");
    expect(html).not.toMatch(/border-l-[234]/);
  });
});
