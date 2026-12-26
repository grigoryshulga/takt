import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";
import type { SapAtcGateAction, SapAtcGateThreshold } from "../core/models";
import type {
  SapAbapUnitGateMode,
  SapAtcVariant,
  SapAutoGroupMode,
  SapAutoSettleActionSetting,
  SapAutoSettleTriggerSetting,
  SapConcurrentEditMode,
  SapDiffDefaultLayout,
  SapEffectivePrWritingStyle,
  SapPrWritingStyleConfig,
  SapPrWritingStyleMode,
  SapSe16DefaultRowLimit,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapInput, SapTextarea } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTabs } from "../core/ui/SapTabs";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  ATC_ACTION_ITEMS,
  ATC_BLOCK_ACTION_TOOLTIP,
  ATC_POST_PUBLISH_BASE_HINT,
  DEFAULT_ARCHITECTURE_RULES_FILE,
  applyAtcActionChange,
  applyAtcThresholdChange,
  architecturePathForProfile,
  describeAtcGatePolicy,
  normalizeArchitectureRulesPath,
  resolveAtcGatePolicy,
  resolveEffectiveArchitecturePath,
} from "./atcGatePolicy";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldsMap, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsGroup, SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

const ABAP_UNIT_ITEMS = [
  { id: "off", label: "Выкл" },
  { id: "warn", label: "Предупреждение" },
  { id: "block", label: "Блок" },
] as const;
const ATC_THRESHOLD_TABS = [
  { id: "off", label: "Выкл" },
  { id: "p1", label: "P1" },
  { id: "p2", label: "P2" },
  { id: "p3", label: "P3" },
] as const;
const ABAP_UNIT_DESC: Readonly<Record<SapAbapUnitGateMode, string>> = {
  off: "Выкл: автоматический запуск модульных тестов после активации в DEV отключён.",
  block:
    "Блок: запускать модульные тесты после активации в DEV и блокировать продвижение SAP PR при сбоях.",
  warn: "Предупреждение: запускать модульные тесты после активации в DEV и показывать сводку в карточке SAP PR.",
};
const AUTO_GROUP_OPTS = [
  { value: "jira_cts", label: "Jira + CTS" },
  { value: "jira", label: "Jira" },
  { value: "cts", label: "CTS" },
  { value: "off", label: "Выкл" },
] as const;
const AUTO_SETTLE_TRIGGER_OPTS = [
  { value: "off", label: "Выкл" },
  { value: "after_test", label: "После TEST (RC ≤ 4)" },
  { value: "after_prod", label: "После PRD (RC ≤ 4)" },
] as const;
const AUTO_SETTLE_ACTION_ITEMS = [
  { id: "settle", label: "Завершить" },
  { id: "settle_archive", label: "В архив" },
] as const;
const CONCURRENT_EDIT_OPTS = [
  { value: "pause_warn", label: "Пауза и предупреждение" },
  { value: "warn_only", label: "Только предупреждение" },
  { value: "off", label: "Выкл" },
] as const;
const DIFF_LAYOUT_ITEMS = [
  { id: "unified", label: "Единый" },
  { id: "split", label: "Рядом" },
] as const;
const SE16_LIMIT_OPTS = [
  { value: "50", label: "SE16: 50 строк" },
  { value: "100", label: "SE16: 100 строк" },
  { value: "200", label: "SE16: 200 строк" },
  { value: "500", label: "SE16: 500 строк" },
] as const;
const PR_STYLE_MAX = 4000;
const PR_STYLE_ITEMS = [
  { id: "inherit", label: "Наследовать общие" },
  { id: "custom", label: "Свои для SAP PR" },
] as const;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bauthorization\s*:\s*(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/iu,
  /\bprivate-token\s*:\s*[A-Za-z0-9._~+/=-]{6,}/iu,
  /\bglpat-[A-Za-z0-9_-]{8,}\b/u,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@(?=[^\s/]+)/iu,
  /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/u,
  /\b(?:sap[-_]?password|password|passwd|api[-_]?key|access[-_]?token|client[-_]?secret)\s*=\s*(?!["']?(?:never|do\s+not|redacted|placeholder|<|\{\{|\$))["']?[A-Za-z0-9._~+/!@#$%^&*()-]{6,}["']?/iu,
];

function validateStyle(raw: string): string | null {
  if (raw.includes("\u0000") || raw.includes("\u001b"))
    return "Инструкции не должны содержать управляющие символы (NUL/ESC).";
  const count = Array.from(raw).length;
  if (count > PR_STYLE_MAX) return `Превышен лимит длины: ${count} из ${PR_STYLE_MAX} символов.`;
  if (SECRET_PATTERNS.some((p) => p.test(raw)))
    return "Инструкции не должны содержать пароли, токены или приватные ключи.";
  return null;
}

export interface SapWorkflowSettingsSectionsProps {
  readonly group?: "all" | "checks" | "automation" | undefined;
  readonly checksFlat?: boolean | undefined;
  readonly workflow: SapWorkflowSettings;
  readonly ui: SapUiPreferences;
  readonly atcVariants: readonly SapAtcVariant[];
  readonly atcDefaultVariant?: string | undefined;
  readonly profileArchitecturePath?: string | undefined;
  readonly disabled: boolean;
  readonly mixedFields?: SapMixedFieldsMap | undefined;
  readonly mixedBusyField?: SapSettingFieldKey | null | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onWorkflowChange: (patch: Partial<SapWorkflowSettings>) => void;
  readonly onAtcVariantCommit?: ((variant: string) => void) | undefined;
  readonly onUiChange: (patch: Partial<SapUiPreferences>) => void;
  readonly onArchitecturePathCommit?:
    | ((path: string) => Promise<boolean> | boolean | void)
    | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly effectivePrWritingStyle?: SapEffectivePrWritingStyle | undefined;
  readonly onSavePrWritingStyle?:
    | ((next: SapPrWritingStyleConfig) => Promise<void> | void)
    | undefined;
  readonly onOpenGeneralPrSettings?: (() => void) | undefined;
}

export function SapWorkflowSettingsSections(props: SapWorkflowSettingsSectionsProps) {
  const {
    group = "all",
    checksFlat = false,
    workflow,
    ui,
    atcVariants,
    disabled,
    onWorkflowChange,
    onUiChange,
  } = props;
  const [archPathOpen, setArchPathOpen] = useState(false);
  const [archPathDraft, setArchPathDraft] = useState("");
  const persistedMode: SapPrWritingStyleMode = props.prWritingStyle?.mode ?? "inherit";
  const persistedText = props.prWritingStyle?.customInstructions ?? "";
  const [styleMode, setStyleMode] = useState<SapPrWritingStyleMode>(persistedMode);
  const [styleText, setStyleText] = useState(persistedText);
  const [styleErr, setStyleErr] = useState("");
  const [syncedKey, setSyncedKey] = useState(`${persistedMode}\0${persistedText}`);
  const curKey = `${persistedMode}\0${persistedText}`;
  if (curKey !== syncedKey) {
    setSyncedKey(curKey);
    setStyleMode(persistedMode);
    setStyleText(persistedText);
    setStyleErr("");
  }

  const styleRunes = Array.from(styleText).length;
  const styleValErr = styleMode === "custom" ? validateStyle(styleText) : null;
  const styleDirty =
    styleMode !== persistedMode ||
    (styleMode === "custom" && styleText.trim() !== persistedText.trim());

  const saveStyle = useAsyncAction(async (next: SapPrWritingStyleConfig) => {
    setStyleErr("");
    try {
      await props.onSavePrWritingStyle?.(next);
    } catch (e) {
      setStyleErr(
        e instanceof Error && e.message ? e.message : "Не удалось сохранить инструкции для SAP PR.",
      );
      throw e;
    }
  });
  const resetStyle = useAsyncAction(async () => {
    setStyleErr("");
    try {
      await props.onSavePrWritingStyle?.({ mode: "inherit", customInstructions: "" });
      setStyleMode("inherit");
      setStyleText("");
    } catch (e) {
      setStyleErr(
        e instanceof Error && e.message ? e.message : "Не удалось сбросить инструкции для SAP PR.",
      );
      throw e;
    }
  });

  const atcPolicy = resolveAtcGatePolicy(workflow);
  const isAtcOff = atcPolicy.atcGateThreshold === "off";
  const atcActionItems = ATC_ACTION_ITEMS.map((i) => ({
    ...i,
    ...(i.id === "block" ? { tooltip: ATC_BLOCK_ACTION_TOOLTIP } : {}),
    ...(disabled ? { disabled: true } : {}),
  }));
  const effVariant = workflow.atcCheckVariant || props.atcDefaultVariant || "";
  const effArchPath = resolveEffectiveArchitecturePath(
    props.profileArchitecturePath,
    workflow.architectureRulesPath,
  );

  const variantOptions = (() => {
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [];
    for (const v of atcVariants) {
      const n = v.name.trim();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      opts.push({ value: n, label: v.isDefault ? `${n} (по умолчанию)` : n });
    }
    if (effVariant && !seen.has(effVariant)) opts.unshift({ value: effVariant, label: effVariant });
    return opts;
  })();

  const commitArchPath = async (path: string) => {
    const norm = normalizeArchitectureRulesPath(path);
    if (
      norm !== effArchPath ||
      architecturePathForProfile(props.profileArchitecturePath) !== architecturePathForProfile(norm)
    ) {
      if (props.onArchitecturePathCommit) {
        if ((await props.onArchitecturePathCommit(norm)) === false) return;
      } else {
        onWorkflowChange({ architectureRulesPath: norm });
      }
    }
    setArchPathDraft(norm);
    setArchPathOpen(false);
  };

  const renderMixed = (key: SapSettingFieldKey) => (
    <SapMixedIndicator
      busy={disabled || props.mixedBusyField === key}
      mixed={props.mixedFields?.[key]}
      onApplyToAll={props.onApplyMixedToAll}
      onResetDifferences={props.onResetMixed}
      onSelectEnvironment={props.onSelectScopeEnvironment}
    />
  );

  const checksRows = (
    <>
      <div className="space-y-2 px-3 py-3 sm:px-4" data-slot="sap-settings-row">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground text-sm">
            <span>ATC после публикации</span>
            {renderMixed("atcCheck")}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {variantOptions.length > 0 ? (
              <div className="min-w-0 max-w-full sm:w-auto sm:min-w-60 sm:max-w-80">
                <SapSelect
                  ariaLabel="Вариант ATC"
                  disabled={disabled || isAtcOff}
                  onValueChange={(v) => {
                    onWorkflowChange({ atcCheckVariant: v });
                    props.onAtcVariantCommit?.(v);
                  }}
                  options={variantOptions}
                  size="compact"
                  triggerClassName="h-8 font-mono text-xs"
                  value={effVariant}
                />
              </div>
            ) : (
              <SapInput
                aria-label="Вариант ATC"
                className="h-8 w-32 font-mono text-xs sm:h-8 sm:w-36"
                disabled={disabled || isAtcOff}
                onBlur={() => props.onAtcVariantCommit?.(workflow.atcCheckVariant)}
                onChange={(e) => onWorkflowChange({ atcCheckVariant: e.currentTarget.value })}
                onKeyDown={(e) =>
                  e.key === "Enter" && props.onAtcVariantCommit?.(e.currentTarget.value)
                }
                placeholder={props.atcDefaultVariant || "DEFAULT"}
                size="compact"
                value={workflow.atcCheckVariant}
              />
            )}
            <SapTabs
              ariaLabel="Порог проверки ATC"
              className="h-8 border border-border/60"
              items={
                disabled
                  ? ATC_THRESHOLD_TABS.map((i) => ({ ...i, disabled: true }))
                  : ATC_THRESHOLD_TABS
              }
              onValueChange={(id) =>
                onWorkflowChange(applyAtcThresholdChange(atcPolicy, id as SapAtcGateThreshold))
              }
              selectionMode="toggle"
              size="default"
              value={atcPolicy.atcGateThreshold}
            />
            {!isAtcOff ? (
              <SapTabs
                ariaLabel="Реакция проверки ATC"
                className="h-8 max-w-full border border-border/60"
                items={atcActionItems}
                onValueChange={(id) =>
                  onWorkflowChange(applyAtcActionChange(atcPolicy, id as SapAtcGateAction))
                }
                selectionMode="toggle"
                size="default"
                value={atcPolicy.atcGateAction}
              />
            ) : null}
          </div>
        </div>
        <div className="flex flex-col gap-0.5 text-pretty text-muted-foreground text-xs leading-normal">
          <span>{ATC_POST_PUBLISH_BASE_HINT}</span>
          <span>{describeAtcGatePolicy(atcPolicy)}</span>
        </div>
      </div>

      <SapSettingsRow
        control={
          <div className="flex items-center gap-2">
            <SapButton
              data-slot="sap-architecture-path-toggle"
              disabled={disabled}
              onClick={() => {
                if (archPathOpen) void commitArchPath(archPathDraft);
                else {
                  setArchPathDraft(effArchPath);
                  setArchPathOpen(true);
                }
              }}
              size="xs"
              variant="ghost"
            >
              {archPathOpen ? "Готово" : "Путь"}
            </SapButton>
            <SapSwitch
              checked={workflow.architectureRulesEnabled}
              disabled={disabled}
              onCheckedChange={(c) => onWorkflowChange({ architectureRulesEnabled: c })}
            />
          </div>
        }
        description={
          effArchPath ? `Файл правил: ${effArchPath}` : "Файл sap-architecture.json не настроен."
        }
        title="Архитектурные правила"
        titleAction={renderMixed("architectureRules")}
      >
        {archPathOpen ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 pt-1">
            <SapInput
              aria-label="Путь к sap-architecture.json"
              className="min-w-0 flex-1 font-mono text-xs sm:min-w-48"
              disabled={disabled}
              onChange={(e) => setArchPathDraft(e.currentTarget.value)}
              onKeyDown={(e) => e.key === "Enter" && void commitArchPath(archPathDraft)}
              placeholder={DEFAULT_ARCHITECTURE_RULES_FILE}
              size="compact"
              value={archPathDraft}
            />
            <SapButton
              disabled={disabled}
              onClick={() => void commitArchPath(archPathDraft)}
              size="xs"
              variant="outline"
            >
              Сохранить путь
            </SapButton>
          </div>
        ) : null}
      </SapSettingsRow>

      <div className="space-y-2 px-3 py-3 sm:px-4" data-slot="sap-settings-row">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground text-sm">
            <span>ABAP Unit</span>
            {renderMixed("abapUnitGateMode")}
          </div>
          <SapTabs
            ariaLabel="Режим запуска ABAP Unit"
            className="h-8 border border-border/60"
            items={
              disabled ? ABAP_UNIT_ITEMS.map((i) => ({ ...i, disabled: true })) : ABAP_UNIT_ITEMS
            }
            onValueChange={(id) =>
              onWorkflowChange({ abapUnitGateMode: id as SapAbapUnitGateMode })
            }
            selectionMode="toggle"
            size="default"
            value={workflow.abapUnitGateMode}
          />
        </div>
        <p className="text-pretty text-muted-foreground text-xs leading-normal">
          {ABAP_UNIT_DESC[workflow.abapUnitGateMode]}
        </p>
      </div>
    </>
  );

  return (
    <>
      {group === "all" || group === "checks" ? (
        checksFlat ? (
          <SapSettingsGroup>{checksRows}</SapSettingsGroup>
        ) : (
          <SapSettingsSection title="Проверки SAP PR">{checksRows}</SapSettingsSection>
        )
      ) : null}
      {group === "all" || group === "automation" ? (
        <>
          <SapSettingsSection title="Автоматизация и агент">
            <SapSettingsRow
              control={
                <div className="flex items-center gap-2">
                  <SapSelect
                    ariaLabel="Режим автогруппировки чатов"
                    className="w-32"
                    disabled={disabled || !workflow.autoGroupEnabled}
                    onValueChange={(v) =>
                      onWorkflowChange({ autoGroupMode: v as SapAutoGroupMode })
                    }
                    options={AUTO_GROUP_OPTS}
                    size="compact"
                    value={workflow.autoGroupMode}
                  />
                  <SapSwitch
                    checked={workflow.autoGroupEnabled}
                    disabled={disabled}
                    onCheckedChange={(c) => onWorkflowChange({ autoGroupEnabled: c })}
                  />
                </div>
              }
              description="Группировать чаты ERP/EWM по ключу задачи и номеру CTS."
              title="Автогруппировка чатов"
              titleAction={renderMixed("autoGroup")}
            />
            <SapSettingsRow
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <SapSelect
                    ariaLabel="Триггер автозавершения ветки"
                    className="w-44"
                    disabled={disabled}
                    onValueChange={(v) =>
                      onWorkflowChange({ autoSettleTrigger: v as SapAutoSettleTriggerSetting })
                    }
                    options={AUTO_SETTLE_TRIGGER_OPTS}
                    size="compact"
                    value={workflow.autoSettleTrigger}
                  />
                  <SapTabs
                    ariaLabel="Действие автозавершения ветки"
                    items={AUTO_SETTLE_ACTION_ITEMS}
                    onValueChange={(id) =>
                      onWorkflowChange({ autoSettleAction: id as SapAutoSettleActionSetting })
                    }
                    selectionMode="toggle"
                    size="sm"
                    value={workflow.autoSettleAction}
                  />
                </div>
              }
              description="Закрывать рабочую копию, когда запрос CTS перенесён в выбранный контур."
              title="Автозавершение ветки"
              titleAction={renderMixed("autoSettle")}
            />
            <SapSettingsRow
              control={
                <SapSwitch
                  checked={workflow.agentSyncEnabled}
                  disabled={disabled}
                  onCheckedChange={(c) => onWorkflowChange({ agentSyncEnabled: c })}
                />
              }
              description="Передавать итоги публикаций, изменения и дампы DEV/TEST в чат без копирования."
              title="Синхронизация с агентом"
              titleAction={renderMixed("agentSyncEnabled")}
            />
            <SapSettingsRow
              control={
                <SapSelect
                  ariaLabel="Политика параллельной правки объекта"
                  className="w-52"
                  disabled={disabled}
                  onValueChange={(v) =>
                    onWorkflowChange({ concurrentEditMode: v as SapConcurrentEditMode })
                  }
                  options={CONCURRENT_EDIT_OPTS}
                  size="compact"
                  value={workflow.concurrentEditMode}
                />
              }
              description="Если другой чат уже меняет тот же ABAP-объект в DEV."
              title="Параллельная правка объекта"
              titleAction={renderMixed("concurrentEditMode")}
            />
          </SapSettingsSection>

          <SapSettingsSection title="Интерфейс">
            <SapSettingsRow
              control={
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <SapTabs
                    ariaLabel="Режим сравнения кода по умолчанию"
                    items={DIFF_LAYOUT_ITEMS}
                    onValueChange={(id) => onUiChange({ diffLayout: id as SapDiffDefaultLayout })}
                    selectionMode="toggle"
                    size="sm"
                    value={ui.diffLayout}
                  />
                  <SapSelect
                    ariaLabel="Лимит строк SE16 по умолчанию"
                    className="w-36"
                    disabled={disabled}
                    onValueChange={(v) =>
                      onUiChange({ se16RowLimit: Number(v) as SapSe16DefaultRowLimit })
                    }
                    options={SE16_LIMIT_OPTS}
                    size="compact"
                    value={String(ui.se16RowLimit)}
                  />
                </div>
              }
              description="Режим сравнения по умолчанию и лимит строк таблицы."
              title="Сравнение кода и SE16"
              titleAction={renderMixed("diffAndSe16")}
            />
            <SapSettingsRow
              control={
                <SapSwitch
                  checked={ui.collapsePublicationSteps}
                  disabled={disabled}
                  onCheckedChange={(c) => onUiChange({ collapsePublicationSteps: c })}
                />
              }
              description="Показывать выполненные шаги публикации компактной строкой."
              title="Сворачивать шаги публикации"
              titleAction={renderMixed("collapsePublicationSteps")}
            />
          </SapSettingsSection>

          <SapSettingsSection title="Инструкции для текстов SAP PR">
            <SapSettingsRow
              control={
                <SapTabs
                  ariaLabel="Источник правил оформления заголовка и тела SAP PR"
                  items={
                    disabled || saveStyle.pending
                      ? PR_STYLE_ITEMS.map((i) => ({ ...i, disabled: true }))
                      : PR_STYLE_ITEMS
                  }
                  onValueChange={(id) => {
                    const next = id as SapPrWritingStyleMode;
                    setStyleMode(next);
                    setStyleErr("");
                    if (
                      next === "inherit" &&
                      props.onSavePrWritingStyle &&
                      persistedMode !== "inherit"
                    ) {
                      void saveStyle.run({ mode: "inherit", customInstructions: persistedText });
                    }
                  }}
                  selectionMode="toggle"
                  size="sm"
                  value={styleMode}
                />
              }
              description="Источник правил оформления заголовка и тела SAP PR."
              title="Стиль заголовков и описаний"
              titleAction={renderMixed("prWritingStyle")}
            >
              <div className="flex flex-col gap-2 pt-2" data-slot="sap-pr-writing-style-editor">
                {styleMode === "inherit" ? (
                  <div className="flex flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-background/60 px-3 py-2 text-xs">
                    {props.effectivePrWritingStyle?.source === "inherited" &&
                    props.effectivePrWritingStyle.instructions ? (
                      <p className="whitespace-pre-wrap text-foreground leading-relaxed">
                        {props.effectivePrWritingStyle.instructions}
                      </p>
                    ) : (
                      <p className="text-muted-foreground">
                        Используются общие инструкции оформления PR из настроек T3Code.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <span>Синхронизируется через Settings Sync (без секретов)</span>
                      {props.onOpenGeneralPrSettings ? (
                        <SapButton
                          onClick={props.onOpenGeneralPrSettings}
                          size="xs"
                          variant="ghost"
                        >
                          <span>Общие настройки PR</span>
                          <ArrowUpRightIcon aria-hidden className="size-3" />
                        </SapButton>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  <>
                    <SapTextarea
                      aria-label="Свои инструкции для текстов SAP PR"
                      disabled={disabled || saveStyle.pending}
                      invalid={Boolean(styleValErr)}
                      onChange={(e) => {
                        setStyleText(e.currentTarget.value);
                        setStyleErr("");
                      }}
                      placeholder="Пиши заголовок SAP PR в повелительном наклонении на русском. В описании указывай затронутый бизнес-процесс, результаты ABAP Unit и статус проверки ATC."
                      rows={4}
                      value={styleText}
                    />
                    {styleValErr ? (
                      <SapAlert size="compact" tone="danger">
                        {styleValErr}
                      </SapAlert>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                        <span>Синхронизируется через Settings Sync (без секретов)</span>
                        <span
                          className={
                            styleRunes > PR_STYLE_MAX
                              ? "font-mono text-error-foreground tabular-nums"
                              : "font-mono tabular-nums"
                          }
                          data-slot="sap-pr-writing-style-counter"
                        >
                          {`${styleRunes} / ${PR_STYLE_MAX}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <SapButton
                          actionStatus={resetStyle.status}
                          disabled={
                            disabled ||
                            saveStyle.pending ||
                            resetStyle.pending ||
                            (!styleDirty && persistedMode === "inherit")
                          }
                          errorLabel="Ошибка"
                          onClick={() => {
                            if (props.onSavePrWritingStyle) void resetStyle.run();
                            else {
                              setStyleMode("inherit");
                              setStyleText("");
                              setStyleErr("");
                            }
                          }}
                          pending={resetStyle.pending}
                          pendingLabel="Сбрасываем…"
                          size="xs"
                          successLabel="Сброшено"
                          variant="outline"
                        >
                          Сбросить
                        </SapButton>
                        <SapButton
                          actionStatus={saveStyle.status}
                          disabled={
                            disabled ||
                            resetStyle.pending ||
                            !props.onSavePrWritingStyle ||
                            Boolean(styleValErr) ||
                            !styleDirty
                          }
                          errorLabel="Ошибка"
                          onClick={() =>
                            props.onSavePrWritingStyle &&
                            !styleValErr &&
                            void saveStyle.run({
                              mode: styleMode,
                              customInstructions: styleText.replace(/\r\n?/g, "\n").trim(),
                            })
                          }
                          pending={saveStyle.pending}
                          pendingLabel="Сохраняем…"
                          size="xs"
                          successLabel="Сохранено"
                          variant="default"
                        >
                          Сохранить
                        </SapButton>
                      </div>
                    </div>
                  </>
                )}
                {styleErr ? (
                  <SapAlert onDismiss={() => setStyleErr("")} size="compact" tone="danger">
                    {styleErr}
                  </SapAlert>
                ) : null}
              </div>
            </SapSettingsRow>
          </SapSettingsSection>
        </>
      ) : null}
    </>
  );
}
