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
  SapSe16DefaultRowLimit,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTabs } from "../core/ui/SapTabs";
import {
  ATC_ACTION_ITEMS,
  ATC_THRESHOLD_OPTIONS,
  applyAtcActionChange,
  applyAtcThresholdChange,
  resolveAtcGatePolicy,
} from "./atcGatePolicy";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldsMap, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

const ABAP_UNIT_GATE_ITEMS = [
  { id: "off", label: "Выкл" },
  { id: "warn", label: "Предупр." },
  { id: "block", label: "Блок" },
] as const;

const AUTO_GROUP_MODE_OPTIONS = [
  { value: "jira_cts", label: "Jira + CTS" },
  { value: "jira", label: "Jira" },
  { value: "cts", label: "CTS" },
  { value: "off", label: "Выкл" },
] as const;

const AUTO_SETTLE_TRIGGER_OPTIONS = [
  { value: "off", label: "Выкл" },
  { value: "after_test", label: "После TEST (RC ≤ 4)" },
  { value: "after_prod", label: "После PROD (RC ≤ 4)" },
] as const;

const AUTO_SETTLE_ACTION_ITEMS = [
  { id: "settle", label: "Завершить" },
  { id: "settle_archive", label: "В архив" },
] as const;

const CONCURRENT_EDIT_OPTIONS = [
  { value: "pause_warn", label: "Пауза и предупреждение" },
  { value: "warn_only", label: "Только предупреждение" },
  { value: "off", label: "Выкл" },
] as const;

const DIFF_LAYOUT_ITEMS = [
  { id: "unified", label: "Единый" },
  { id: "split", label: "Рядом" },
] as const;

const SE16_ROW_LIMIT_OPTIONS = [
  { value: "50", label: "SE16: 50 строк" },
  { value: "100", label: "SE16: 100 строк" },
  { value: "200", label: "SE16: 200 строк" },
  { value: "500", label: "SE16: 500 строк" },
] as const;

export interface SapWorkflowSettingsSectionsProps {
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
  readonly onOpenArchitectureRules?: ((path: string) => void) | undefined;
}

export function SapWorkflowSettingsSections({
  workflow,
  ui,
  atcVariants,
  atcDefaultVariant,
  profileArchitecturePath,
  disabled,
  mixedFields,
  mixedBusyField = null,
  onApplyMixedToAll,
  onResetMixed,
  onSelectScopeEnvironment,
  onWorkflowChange,
  onAtcVariantCommit,
  onUiChange,
  onOpenArchitectureRules,
}: SapWorkflowSettingsSectionsProps) {
  const [archPathOpen, setArchPathOpen] = useState(false);

  const atcPolicy = resolveAtcGatePolicy(workflow);
  const isAtcOff = atcPolicy.atcGateThreshold === "off";
  const effectiveAtcVariant = workflow.atcCheckVariant || atcDefaultVariant || "";
  const effectiveArchPath = (
    profileArchitecturePath?.trim() ||
    workflow.architectureRulesPath.trim() ||
    ""
  ).trim();

  const variantOptions = (() => {
    const names = new Set<string>();
    const options: Array<{ readonly value: string; readonly label: string }> = [];
    for (const variant of atcVariants) {
      const name = variant.name.trim();
      if (!name || names.has(name)) continue;
      names.add(name);
      options.push({
        value: name,
        label: variant.isDefault ? `${name} (по умолчанию)` : name,
      });
    }
    if (effectiveAtcVariant && !names.has(effectiveAtcVariant)) {
      options.unshift({ value: effectiveAtcVariant, label: effectiveAtcVariant });
    }
    return options;
  })();

  const handleOpenArchitecture = () => {
    if (onOpenArchitectureRules && effectiveArchPath) {
      onOpenArchitectureRules(effectiveArchPath);
      return;
    }
    setArchPathOpen((open) => !open);
  };

  const renderMixed = (fieldKey: SapSettingFieldKey) => (
    <SapMixedIndicator
      busy={disabled || mixedBusyField === fieldKey}
      mixed={mixedFields?.[fieldKey]}
      onApplyToAll={onApplyMixedToAll}
      onResetDifferences={onResetMixed}
      onSelectEnvironment={onSelectScopeEnvironment}
    />
  );

  return (
    <>
      <SapSettingsSection title="Проверки публикации">
        <SapSettingsRow
          control={
            <div className="flex flex-wrap items-center justify-end gap-2">
              {variantOptions.length > 0 ? (
                <div className="w-44 shrink-0">
                  <SapSelect
                    ariaLabel="Вариант ATC"
                    disabled={disabled || isAtcOff}
                    onValueChange={(value) => {
                      onWorkflowChange({ atcCheckVariant: value });
                      onAtcVariantCommit?.(value);
                    }}
                    options={variantOptions}
                    size="compact"
                    triggerClassName="h-8 font-mono text-xs"
                    value={effectiveAtcVariant}
                  />
                </div>
              ) : (
                <SapInput
                  aria-label="Вариант ATC"
                  className="h-8 w-40 font-mono text-xs sm:h-8"
                  disabled={disabled || isAtcOff}
                  onBlur={() => onAtcVariantCommit?.(workflow.atcCheckVariant)}
                  onChange={(event) =>
                    onWorkflowChange({ atcCheckVariant: event.currentTarget.value })
                  }
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      onAtcVariantCommit?.(event.currentTarget.value);
                    }
                  }}
                  placeholder={atcDefaultVariant || "DEFAULT"}
                  size="compact"
                  value={workflow.atcCheckVariant}
                />
              )}
              <div className="w-[5.5rem] shrink-0">
                <SapSelect
                  ariaLabel="Порог проверки ATC"
                  disabled={disabled}
                  onValueChange={(value) =>
                    onWorkflowChange(
                      applyAtcThresholdChange(atcPolicy, value as SapAtcGateThreshold),
                    )
                  }
                  options={ATC_THRESHOLD_OPTIONS}
                  size="compact"
                  triggerClassName="h-8 font-medium text-xs"
                  value={atcPolicy.atcGateThreshold}
                />
              </div>
              {!isAtcOff ? (
                <SapTabs
                  ariaLabel="Реакция проверки ATC"
                  className="h-8 border border-border/60"
                  items={
                    disabled
                      ? ATC_ACTION_ITEMS.map((item) => ({ ...item, disabled: true }))
                      : ATC_ACTION_ITEMS
                  }
                  onValueChange={(id) =>
                    onWorkflowChange(applyAtcActionChange(atcPolicy, id as SapAtcGateAction))
                  }
                  selectionMode="toggle"
                  size="default"
                  value={atcPolicy.atcGateAction}
                />
              ) : null}
            </div>
          }
          description="Запускается перед публикацией в DEV."
          title="ATC проверка"
          titleAction={renderMixed("atcCheck")}
        />

        <SapSettingsRow
          control={
            <div className="flex items-center gap-2">
              <SapButton
                disabled={disabled}
                onClick={handleOpenArchitecture}
                size="xs"
                variant="ghost"
              >
                Открыть
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </SapButton>
              <SapSwitch
                checked={workflow.architectureRulesEnabled}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onWorkflowChange({ architectureRulesEnabled: checked })
                }
              />
            </div>
          }
          description={
            effectiveArchPath
              ? `Файл правил: ${effectiveArchPath}`
              : "Файл sap-architecture.json не настроен."
          }
          title="Архитектурные правила"
          titleAction={renderMixed("architectureRules")}
        >
          {archPathOpen ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <SapInput
                aria-label="Путь к sap-architecture.json"
                className="min-w-48 flex-1 font-mono text-xs"
                disabled={disabled}
                onChange={(event) =>
                  onWorkflowChange({ architectureRulesPath: event.currentTarget.value })
                }
                placeholder="sap-architecture.json"
                size="compact"
                value={workflow.architectureRulesPath}
              />
              <SapButton onClick={() => setArchPathOpen(false)} size="xs" variant="outline">
                Готово
              </SapButton>
            </div>
          ) : null}
        </SapSettingsRow>

        <SapSettingsRow
          control={
            <SapTabs
              ariaLabel="Режим запуска ABAP Unit"
              items={ABAP_UNIT_GATE_ITEMS}
              onValueChange={(id) =>
                onWorkflowChange({ abapUnitGateMode: id as SapAbapUnitGateMode })
              }
              selectionMode="toggle"
              size="sm"
              value={workflow.abapUnitGateMode}
            />
          }
          description="Запускать модульные тесты после активации в DEV."
          title="ABAP Unit"
          titleAction={renderMixed("abapUnitGateMode")}
        />
      </SapSettingsSection>

      <SapSettingsSection title="Автоматизация и агент">
        <SapSettingsRow
          control={
            <div className="flex items-center gap-2">
              <SapSelect
                ariaLabel="Режим автогруппировки чатов"
                className="w-32"
                disabled={disabled || !workflow.autoGroupEnabled}
                onValueChange={(value) =>
                  onWorkflowChange({ autoGroupMode: value as SapAutoGroupMode })
                }
                options={AUTO_GROUP_MODE_OPTIONS}
                size="compact"
                value={workflow.autoGroupMode}
              />
              <SapSwitch
                checked={workflow.autoGroupEnabled}
                disabled={disabled}
                onCheckedChange={(checked) => onWorkflowChange({ autoGroupEnabled: checked })}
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
                onValueChange={(value) =>
                  onWorkflowChange({ autoSettleTrigger: value as SapAutoSettleTriggerSetting })
                }
                options={AUTO_SETTLE_TRIGGER_OPTIONS}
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
              onCheckedChange={(checked) => onWorkflowChange({ agentSyncEnabled: checked })}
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
              onValueChange={(value) =>
                onWorkflowChange({ concurrentEditMode: value as SapConcurrentEditMode })
              }
              options={CONCURRENT_EDIT_OPTIONS}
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
                onValueChange={(value) =>
                  onUiChange({ se16RowLimit: Number(value) as SapSe16DefaultRowLimit })
                }
                options={SE16_ROW_LIMIT_OPTIONS}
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
              onCheckedChange={(checked) => onUiChange({ collapsePublicationSteps: checked })}
            />
          }
          description="Показывать выполненные шаги публикации компактной строкой."
          title="Сворачивать шаги публикации"
          titleAction={renderMixed("collapsePublicationSteps")}
        />
      </SapSettingsSection>
    </>
  );
}
