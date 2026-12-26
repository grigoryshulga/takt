import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapAtcGateAction, SapAtcGateThreshold } from "../core/models";
import { DEFAULT_SAP_UI_PREFERENCES, DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  ATC_BLOCK_ACTION_TOOLTIP,
  ATC_POST_PUBLISH_BASE_HINT,
  describeAtcGatePolicy,
  formatAtcGatePolicyLabel,
} from "./atcGatePolicy";
import { computeSapMixedFields, type SapEnvironmentSettingsState } from "./sapSyncModel";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const noop = () => {};

function renderSettings(workflowPatch: Partial<typeof DEFAULT_SAP_WORKFLOW_SETTINGS> = {}): string {
  return renderToStaticMarkup(
    <SapWorkflowSettingsSections
      atcDefaultVariant="DEFAULT"
      atcVariants={[
        { name: "DEFAULT", isDefault: true },
        { name: "Z_ATC_CORE", isDefault: false },
      ]}
      disabled={false}
      onUiChange={noop}
      onWorkflowChange={noop}
      ui={DEFAULT_SAP_UI_PREFERENCES}
      workflow={{ ...DEFAULT_SAP_WORKFLOW_SETTINGS, ...workflowPatch }}
    />,
  );
}

describe("post-publish ATC settings", () => {
  it("renders the new title, keeps control aria-labels/values, and shows base hint plus dynamic description", () => {
    const active = renderSettings({ atcGateThreshold: "p2", atcGateAction: "warn" });
    expect(active).toContain("ATC после публикации");
    expect(active).not.toContain("ATC проверка");
    expect(active).not.toContain("Запускается перед публикацией");
    expect(active).toContain(ATC_POST_PUBLISH_BASE_HINT);
    expect(active).toContain(
      "Порог P1–P2: показываем критические и важные замечания. Исправлять не обязательно, продвижение не блокируется.",
    );
    expect(active).toContain('aria-label="Вариант ATC"');
    expect(active).toContain('aria-label="Порог проверки ATC"');
    expect(active).toContain('aria-label="Реакция проверки ATC"');
    expect(active).toContain("Предупреждение");
    expect(active).toContain("Блок");
    expect(active).toContain("flex-wrap");

    const off = renderSettings({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });
    expect(off).toContain(ATC_POST_PUBLISH_BASE_HINT);
    expect(off).toContain(
      "Автозапуск выключен. Доступен ручной запуск «Проверить ATC» на опубликованной публикации, транспорте и в поиске по репозиторию.",
    );
    expect(off).not.toContain('aria-label="Реакция проверки ATC"');
    expect(off).toMatch(
      /aria-label="Вариант ATC"[^>]*disabled=""|disabled=""[^>]*aria-label="Вариант ATC"/u,
    );
  });

  it("provides exact dynamic descriptions for every threshold and action combination", () => {
    const thresholds: readonly SapAtcGateThreshold[] = ["off", "p1", "p2", "p3"];
    const actions: readonly SapAtcGateAction[] = ["warn", "block"];
    const expected: Record<string, string> = {
      off: "Автозапуск выключен. Доступен ручной запуск «Проверить ATC» на опубликованной публикации, транспорте и в поиске по репозиторию.",
      "warn:p1":
        "Порог P1: показываем только критические замечания. Исправлять не обязательно, продвижение не блокируется.",
      "warn:p2":
        "Порог P1–P2: показываем критические и важные замечания. Исправлять не обязательно, продвижение не блокируется.",
      "warn:p3":
        "Порог P1–P3: показываем все замечания. Исправлять не обязательно, продвижение не блокируется.",
      "block:p1":
        "Порог P1: при критических замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.",
      "block:p2":
        "Порог P1–P2: при критических и важных замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.",
      "block:p3":
        "Порог P1–P3: при любых замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.",
    };
    for (const threshold of thresholds) {
      for (const action of actions) {
        const text = describeAtcGatePolicy({
          atcGateThreshold: threshold,
          atcGateAction: action,
        });
        expect(text).toBe(threshold === "off" ? expected.off : expected[`${action}:${threshold}`]);
        if (threshold !== "off") {
          expect(renderSettings({ atcGateThreshold: threshold, atcGateAction: action })).toContain(
            text,
          );
        }
      }
    }
    expect(ATC_BLOCK_ACTION_TOOLTIP).toBe(
      "Требует исправить замечания до дальнейшего продвижения. Запись в SAP и повторная публикация исправлений не блокируются.",
    );
  });

  it("keeps legacy persisted policy values compatible and renames the synced field label", () => {
    expect(formatAtcGatePolicyLabel({ atcGateMode: "off" })).toBe("Выкл");
    expect(formatAtcGatePolicyLabel({ atcGateMode: "warn" })).toBe("P3 · Предупреждение");
    expect(formatAtcGatePolicyLabel({ atcGateMode: "block" })).toBe("P1 · Блок");
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p2", atcGateAction: "block" })).toBe(
      "P2 · Блок",
    );

    const makeEnv = (
      environmentId: string,
      workflowPatch: Partial<typeof DEFAULT_SAP_WORKFLOW_SETTINGS>,
    ): SapEnvironmentSettingsState => ({
      environmentId,
      label: environmentId,
      snapshot: {
        revision: 1,
        timeoutSeconds: 45,
        keyringAvailable: true,
        profiles: [],
        projects: [],
        projectsTruncated: false,
        defaultGit: null,
        legacyCount: 0,
        legacyError: null,
      },
      workflow: { ...DEFAULT_SAP_WORKFLOW_SETTINGS, ...workflowPatch },
      ui: DEFAULT_SAP_UI_PREFERENCES,
    });
    const mixed = computeSapMixedFields([
      makeEnv("dev", { atcGateThreshold: "p1", atcGateAction: "block", atcGateMode: "block" }),
      makeEnv("test", { atcGateThreshold: "p2", atcGateAction: "warn", atcGateMode: "warn" }),
    ]);
    expect(mixed.atcCheck?.title).toBe("ATC после публикации");
    expect(mixed.atcCheck?.isMixed).toBe(true);
    expect(mixed.atcCheck?.entries.map((entry) => entry.displayValue)).toEqual([
      "DEFAULT · P1 · Блок",
      "DEFAULT · P2 · Предупреждение",
    ]);
  });
});
