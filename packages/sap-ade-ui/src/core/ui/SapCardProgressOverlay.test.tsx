import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import { clampProgressPercent, SapCardProgressOverlay } from "./SapCardProgressOverlay";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

describe("SapCardProgressOverlay", () => {
  it("renders single-object determinate mode with accessibility attributes and fixed geometry", () => {
    const html = renderToStaticMarkup(
      <SapCardProgressOverlay
        percent={65}
        status="Проверка синтаксиса..."
        subtitle="Проверка синтаксиса и правил · ZCL_ORDER_PROCESSOR"
        title="Запуск ATC (DEFAULT)..."
      />,
    );

    expect(html).toContain('data-slot="sap-card-progress-overlay"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("absolute inset-0");
    expect(html).toContain("Запуск ATC (DEFAULT)...");
    expect(html).toContain("Проверка синтаксиса и правил · ZCL_ORDER_PROCESSOR");
    expect(html).toContain("Проверка синтаксиса...");
    expect(html).toContain("65%");
    expect(html).toContain('data-mode="determinate"');
    expect(html).toContain("width:65%");
    expect(html).not.toContain('data-slot="sap-card-progress-step"');
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders multi-step mode with step badge and monospace subtitle", () => {
    const html = renderToStaticMarkup(
      <SapCardProgressOverlay
        monoSubtitle
        percent={50}
        status="Поверх карточки · без сдвига соседних блоков"
        step={{ current: 2, total: 4 }}
        subtitle="TABL ZTAKT_ORD_HDR · preflight + ABAP Unit"
        title="Проверка зависимостей 2/4..."
      />,
    );

    expect(html).toContain('data-slot="sap-card-progress-step"');
    expect(html).toContain("2 / 4");
    expect(html).toContain("TABL ZTAKT_ORD_HDR · preflight + ABAP Unit");
    expect(html).toContain("font-mono");
    expect(html).toContain("50%");
    expect(html).toContain("width:50%");
  });

  it("renders indeterminate progress bar when percent is undefined", () => {
    const html = renderToStaticMarkup(
      <SapCardProgressOverlay
        status="Выполнение модульных тестов..."
        subtitle="CLAS ZCL_ORDER_PROCESSOR · режим A"
        title="Запуск ABAP Unit..."
      />,
    );

    expect(html).toContain('data-mode="indeterminate"');
    expect(html).toContain("sap-card-progress-indeterminate");
    expect(html).not.toContain('data-slot="sap-card-progress-percent"');
  });

  it("clamps percent values to 0..100 and ignores non-finite values", () => {
    expect(clampProgressPercent(-15)).toBe(0);
    expect(clampProgressPercent(0)).toBe(0);
    expect(clampProgressPercent(65.4)).toBe(65);
    expect(clampProgressPercent(145)).toBe(100);
    expect(clampProgressPercent(Number.NaN)).toBeUndefined();
    expect(clampProgressPercent(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(clampProgressPercent(undefined)).toBeUndefined();

    const lowHtml = renderToStaticMarkup(
      <SapCardProgressOverlay percent={-20} title="Проверка..." />,
    );
    expect(lowHtml).toContain("0%");
    expect(lowHtml).toContain("width:0%");

    const highHtml = renderToStaticMarkup(
      <SapCardProgressOverlay percent={150} title="Проверка..." />,
    );
    expect(highHtml).toContain("100%");
    expect(highHtml).toContain("width:100%");
  });
});
