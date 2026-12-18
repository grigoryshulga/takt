import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState } from "./sapSyncModel";

const noop = () => {};

const mixedAtc: SapMixedFieldState = {
  fieldKey: "atcCheck",
  title: "ATC проверка",
  isMixed: true,
  entries: [
    {
      environmentId: "dev-host",
      environmentLabel: "dev-host",
      isLocal: true,
      online: true,
      kind: "local",
      displayValue: "DEFAULT · P1 · Блок",
      canonicalKey: "p1\0block\0DEFAULT",
    },
    {
      environmentId: "build-node",
      environmentLabel: "build-node",
      isLocal: false,
      online: true,
      kind: "remote",
      displayValue: "DEFAULT · P3 · Предупреждение",
      canonicalKey: "p3\0warn\0DEFAULT",
    },
  ],
};

describe("SapMixedIndicator", () => {
  it("renders an icon-only yellow trigger without visible Mixed text, background, or border", () => {
    const html = renderToStaticMarkup(
      <SapMixedIndicator
        mixed={mixedAtc}
        onApplyToAll={noop}
        onResetDifferences={noop}
        onSelectEnvironment={noop}
      />,
    );

    const triggerMatch = html.match(
      /<button[^>]*data-slot="sap-mixed-indicator"[^>]*>.*?<\/button>/su,
    );
    expect(triggerMatch).not.toBeNull();
    const trigger = triggerMatch![0];
    const triggerTag = trigger.slice(0, trigger.indexOf(">") + 1);

    expect(triggerTag).toContain('data-sap-mixed-trigger="atcCheck"');
    expect(triggerTag).toContain('aria-haspopup="dialog"');
    expect(triggerTag).toContain('aria-expanded="false"');
    expect(triggerTag).toContain("значения различаются на окружениях");
    expect(triggerTag).toContain("Mixed");
    expect(triggerTag).toContain("size-6");
    expect(triggerTag).toContain("p-1");
    expect(triggerTag).toContain("text-warning");
    expect(triggerTag).toContain("cursor-pointer");
    expect(triggerTag).toContain("focus-visible:ring-2");
    expect(triggerTag).not.toMatch(/\bborder(?:-|\s|")/u);
    expect(triggerTag).not.toMatch(/\bbg-/u);
    expect(trigger).toContain("lucide-layers");
    const visibleText = trigger.replace(/<[^>]+>/gu, "").trim();
    expect(visibleText).toBe("");
  });

  it("keeps the popover with per-environment values, apply-to-all, reset, and environment selection", () => {
    const html = renderToStaticMarkup(
      <SapMixedIndicator
        defaultOpen
        mixed={mixedAtc}
        onApplyToAll={noop}
        onResetDifferences={noop}
        onSelectEnvironment={noop}
      />,
    );

    expect(html).toContain('data-slot="sap-mixed-popover"');
    expect(html).toContain('data-sap-mixed-popover="atcCheck"');
    expect(html).toContain("dev-host");
    expect(html).toContain("build-node");
    expect(html).toContain("(текущее)");
    expect(html).toContain("Ко всем");
    expect(html).toContain("Сбросить различия");
    expect(html).toContain('data-sap-mixed-apply="dev-host"');
    expect(html).toContain('data-sap-mixed-reset="atcCheck"');
    expect(html).not.toMatch(/border-l-[234]/u);
  });

  it("disables the trigger while busy and hides itself when values match or have too few entries", () => {
    const busyHtml = renderToStaticMarkup(<SapMixedIndicator busy mixed={mixedAtc} />);
    const triggerTag = busyHtml.match(/<button[^>]*data-slot="sap-mixed-indicator"[^>]*>/u)?.[0];
    expect(triggerTag).toContain('disabled=""');
    expect(busyHtml).toContain("opacity-64");

    const notMixed = renderToStaticMarkup(
      <SapMixedIndicator mixed={{ ...mixedAtc, isMixed: false }} />,
    );
    expect(notMixed).toBe("");

    const oneEntry = renderToStaticMarkup(
      <SapMixedIndicator mixed={{ ...mixedAtc, entries: [mixedAtc.entries[0]!] }} />,
    );
    expect(oneEntry).toBe("");
  });
});
