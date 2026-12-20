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
  DEFAULT_ARCHITECTURE_RULES_FILE,
  applyAtcActionChange,
  applyAtcThresholdChange,
  architecturePathForProfile,
  normalizeArchitectureRulesPath,
  resolveAtcGatePolicy,
  resolveEffectiveArchitecturePath,
} from "./atcGatePolicy";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldsMap, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsGroup, SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

const ABAP_UNIT_GATE_ITEMS = [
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

function atcPolicyDescription(threshold: SapAtcGateThreshold, action: SapAtcGateAction): string {
  if (threshold === "off") {
    return "Автозапуск выключен. Запись в SAP не блокируется, доступен ручной запуск «Проверить ATC».";
  }
  const scope =
    threshold === "p1"
      ? "Порог P1: только критические замечания."
      : threshold === "p2"
        ? "Порог P1-P2: критические и важные замечания."
        : "Порог P1-P3: все замечания.";
  if (action === "warn") {
    return `${scope} Запись в SAP не блокируется. Результаты ATC показываются в карточке SAP PR после активации в DEV.`;
  }
  return `${scope} Запись в SAP не блокируется. Результаты ATC показываются в карточке SAP PR после активации в DEV. Продвижение блокируется до исправления.`;
}

function abapUnitDescription(mode: SapAbapUnitGateMode): string {
  if (mode === "off") {
    return "Выкл: автоматический запуск модульных тестов после активации в DEV отключён.";
  }
  if (mode === "block") {
    return "Блок: запускать модульные тесты после активации в DEV и блокировать продвижение SAP PR при сбоях.";
  }
  return "Предупреждение: запускать модульные тесты после активации в DEV и показывать сводку в карточке SAP PR.";
}

const AUTO_GROUP_MODE_OPTIONS = [
  { value: "jira_cts", label: "Jira + CTS" },
  { value: "jira", label: "Jira" },
  { value: "cts", label: "CTS" },
  { value: "off", label: "Выкл" },
] as const;

const AUTO_SETTLE_TRIGGER_OPTIONS = [
  { value: "off", label: "Выкл" },
  { value: "after_test", label: "После TEST (RC ≤ 4)" },
  { value: "after_prod", label: "После PRD (RC ≤ 4)" },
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

const PR_WRITING_STYLE_MAX_RUNES = 4000;

const PR_WRITING_STYLE_MODE_ITEMS = [
  { id: "inherit", label: "Наследовать общие" },
  { id: "custom", label: "Свои для SAP PR" },
] as const;

const EMBEDDED_SECRET_PATTERNS: readonly RegExp[] = [
  /\bauthorization\s*:\s*bearer\s+[A-Za-z0-9._~+/=-]{6,}/iu,
  /\bauthorization\s*:\s*basic\s+[A-Za-z0-9+/=]{8,}/iu,
  /\bprivate-token\s*:\s*[A-Za-z0-9._~+/=-]{6,}/iu,
  /\bglpat-[A-Za-z0-9_-]{8,}\b/u,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@(?=[^\s/]+)/iu,
  /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/u,
  /\b(?:sap[-_]?password|password|passwd|api[-_]?key|access[-_]?token|client[-_]?secret)\s*=\s*(?!["']?(?:never|do\s+not|redacted|placeholder|<|\{\{|\$))["']?[A-Za-z0-9._~+/!@#$%^&*()-]{6,}["']?/iu,
];

function validatePrWritingStyleInstructions(raw: string): string | null {
  if (raw.includes("\u0000") || raw.includes("\u001b")) {
    return "Инструкции не должны содержать управляющие символы (NUL/ESC).";
  }
  const runeCount = Array.from(raw).length;
  if (runeCount > PR_WRITING_STYLE_MAX_RUNES) {
    return `Превышен лимит длины: ${runeCount} из ${PR_WRITING_STYLE_MAX_RUNES} символов.`;
  }
  if (EMBEDDED_SECRET_PATTERNS.some((pattern) => pattern.test(raw))) {
    return "Инструкции не должны содержать пароли, токены или приватные ключи.";
  }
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
  readonly onOpenArchitectureRules?: ((path: string) => void) | undefined;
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

export function SapWorkflowSettingsSections({
  group = "all",
  checksFlat = false,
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
  onArchitecturePathCommit,
  prWritingStyle,
  effectivePrWritingStyle,
  onSavePrWritingStyle,
  onOpenGeneralPrSettings,
}: SapWorkflowSettingsSectionsProps) {
  const [archPathOpen, setArchPathOpen] = useState(false);
  const [archPathDraft, setArchPathDraft] = useState("");
  const persistedStyleMode: SapPrWritingStyleMode = prWritingStyle?.mode ?? "inherit";
  const persistedStyleText = prWritingStyle?.customInstructions ?? "";
  const [styleModeDraft, setStyleModeDraft] = useState<SapPrWritingStyleMode>(persistedStyleMode);
  const [styleTextDraft, setStyleTextDraft] = useState<string>(persistedStyleText);
  const [styleSaveError, setStyleSaveError] = useState<string>("");
  const [lastSyncedStyleKey, setLastSyncedStyleKey] = useState<string>(
    `${persistedStyleMode}\0${persistedStyleText}`,
  );
  const currentStyleKey = `${persistedStyleMode}\0${persistedStyleText}`;
  if (currentStyleKey !== lastSyncedStyleKey) {
    setLastSyncedStyleKey(currentStyleKey);
    setStyleModeDraft(persistedStyleMode);
    setStyleTextDraft(persistedStyleText);
    setStyleSaveError("");
  }

  const styleRuneCount = Array.from(styleTextDraft).length;
  const styleValidationError =
    styleModeDraft === "custom" ? validatePrWritingStyleInstructions(styleTextDraft) : null;
  const styleIsDirty =
    styleModeDraft !== persistedStyleMode ||
    (styleModeDraft === "custom" && styleTextDraft.trim() !== persistedStyleText.trim());

  const saveStyleAction = useAsyncAction(async (next: SapPrWritingStyleConfig) => {
    setStyleSaveError("");
    try {
      await onSavePrWritingStyle?.(next);
    } catch (cause) {
      const msg =
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось сохранить инструкции для SAP PR.";
      setStyleSaveError(msg);
      throw cause;
    }
  });

  const resetStyleAction = useAsyncAction(async () => {
    setStyleSaveError("");
    try {
      await onSavePrWritingStyle?.({
        mode: "inherit",
        customInstructions: "",
      });
      setStyleModeDraft("inherit");
      setStyleTextDraft("");
    } catch (cause) {
      const msg =
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось сбросить инструкции для SAP PR.";
      setStyleSaveError(msg);
      throw cause;
    }
  });

  const handleStyleModeChange = (nextMode: SapPrWritingStyleMode) => {
    setStyleModeDraft(nextMode);
    setStyleSaveError("");
    if (nextMode === "inherit" && onSavePrWritingStyle && persistedStyleMode !== "inherit") {
      void saveStyleAction.run({
        mode: "inherit",
        customInstructions: persistedStyleText,
      });
    }
  };

  const handleSaveCustomStyle = () => {
    if (!onSavePrWritingStyle || styleValidationError) return;
    void saveStyleAction.run({
      mode: styleModeDraft,
      customInstructions: styleTextDraft.replace(/\r\n?/g, "\n").trim(),
    });
  };

  const handleResetCustomStyle = () => {
    if (onSavePrWritingStyle) {
      void resetStyleAction.run();
      return;
    }
    setStyleModeDraft("inherit");
    setStyleTextDraft("");
    setStyleSaveError("");
  };

  const atcPolicy = resolveAtcGatePolicy(workflow);
  const isAtcOff = atcPolicy.atcGateThreshold === "off";
  const effectiveAtcVariant = workflow.atcCheckVariant || atcDefaultVariant || "";
  const effectiveArchPath = resolveEffectiveArchitecturePath(
    profileArchitecturePath,
    workflow.architectureRulesPath,
  );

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

  const commitArchitecturePathValue = async (path: string, close: boolean): Promise<boolean> => {
    const normalized = normalizeArchitectureRulesPath(path);
    const profilePath = architecturePathForProfile(profileArchitecturePath);
    const desiredProfilePath = architecturePathForProfile(normalized);
    if (normalized !== effectiveArchPath || profilePath !== desiredProfilePath) {
      if (onArchitecturePathCommit) {
        const saved = await onArchitecturePathCommit(normalized);
        if (saved === false) return false;
      } else {
        onWorkflowChange({ architectureRulesPath: normalized });
      }
    }
    setArchPathDraft(normalized);
    if (close) setArchPathOpen(false);
    return true;
  };

  const handleOpenArchitecture = () => {
    const targetPath = archPathOpen
      ? normalizeArchitectureRulesPath(archPathDraft)
      : effectiveArchPath || DEFAULT_ARCHITECTURE_RULES_FILE;
    if (!onOpenArchitectureRules) {
      if (archPathOpen) {
        void commitArchitecturePathValue(archPathDraft, true);
      } else {
        setArchPathOpen(true);
      }
      return;
    }
    const desiredProfilePath = architecturePathForProfile(targetPath);
    const profilePath = architecturePathForProfile(profileArchitecturePath);
    const shouldPersist = archPathOpen
      ? targetPath !== effectiveArchPath || profilePath !== desiredProfilePath
      : desiredProfilePath !== "" && profilePath !== desiredProfilePath;
    if (shouldPersist) {
      void commitArchitecturePathValue(targetPath, true).then((saved) => {
        if (saved) onOpenArchitectureRules(targetPath);
      });
      return;
    }
    if (archPathOpen) {
      setArchPathDraft(targetPath);
      setArchPathOpen(false);
    }
    onOpenArchitectureRules(targetPath);
  };

  const toggleArchitecturePathEditor = () => {
    if (archPathOpen) {
      void commitArchitecturePathValue(archPathDraft, true);
      return;
    }
    setArchPathDraft(effectiveArchPath);
    setArchPathOpen(true);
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

  const showChecks = group === "all" || group === "checks";
  const showAutomation = group === "all" || group === "automation";

  const atcControls = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {variantOptions.length > 0 ? (
        <div className="min-w-0 max-w-full sm:w-auto sm:min-w-60 sm:max-w-80">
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
          className="h-8 w-32 font-mono text-xs sm:h-8 sm:w-36"
          disabled={disabled || isAtcOff}
          onBlur={() => onAtcVariantCommit?.(workflow.atcCheckVariant)}
          onChange={(event) => onWorkflowChange({ atcCheckVariant: event.currentTarget.value })}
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
      <SapTabs
        ariaLabel="Порог проверки ATC"
        className="h-8 border border-border/60"
        items={
          disabled
            ? ATC_THRESHOLD_TABS.map((item) => ({ ...item, disabled: true }))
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
  );

  const abapUnitControls = (
    <SapTabs
      ariaLabel="Режим запуска ABAP Unit"
      className="h-8 border border-border/60"
      items={
        disabled
          ? ABAP_UNIT_GATE_ITEMS.map((item) => ({ ...item, disabled: true }))
          : ABAP_UNIT_GATE_ITEMS
      }
      onValueChange={(id) => onWorkflowChange({ abapUnitGateMode: id as SapAbapUnitGateMode })}
      selectionMode="toggle"
      size="default"
      value={workflow.abapUnitGateMode}
    />
  );

  const checksRows = (
    <>
      <div className="space-y-2 px-3 py-3 sm:px-4" data-slot="sap-settings-row">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground text-sm">
            <span>ATC после активации</span>
            {renderMixed("atcCheck")}
          </div>
          {atcControls}
        </div>
        <p className="text-pretty text-muted-foreground text-xs leading-normal">
          {atcPolicyDescription(atcPolicy.atcGateThreshold, atcPolicy.atcGateAction)}
        </p>
      </div>

      <SapSettingsRow
        control={
          <div className="flex items-center gap-2">
            <SapButton
              disabled={disabled}
              onClick={handleOpenArchitecture}
              size="xs"
              variant="outline"
            >
              Открыть
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </SapButton>
            <SapButton
              data-slot="sap-architecture-path-toggle"
              disabled={disabled}
              onClick={toggleArchitecturePathEditor}
              size="xs"
              variant="ghost"
            >
              {archPathOpen ? "Готово" : "Путь"}
            </SapButton>
            <SapSwitch
              checked={workflow.architectureRulesEnabled}
              disabled={disabled}
              onCheckedChange={(checked) => onWorkflowChange({ architectureRulesEnabled: checked })}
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
          <div className="flex min-w-0 flex-wrap items-center gap-2 pt-1">
            <SapInput
              aria-label="Путь к sap-architecture.json"
              className="min-w-0 flex-1 font-mono text-xs sm:min-w-48"
              disabled={disabled}
              onChange={(event) => setArchPathDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void commitArchitecturePathValue(archPathDraft, true);
                }
              }}
              placeholder={DEFAULT_ARCHITECTURE_RULES_FILE}
              size="compact"
              value={archPathDraft}
            />
            <SapButton
              disabled={disabled}
              onClick={() => void commitArchitecturePathValue(archPathDraft, true)}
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
          {abapUnitControls}
        </div>
        <p className="text-pretty text-muted-foreground text-xs leading-normal">
          {abapUnitDescription(workflow.abapUnitGateMode)}
        </p>
      </div>
    </>
  );

  return (
    <>
      {showChecks ? (
        checksFlat ? (
          <SapSettingsGroup>{checksRows}</SapSettingsGroup>
        ) : (
          <SapSettingsSection title="Проверки SAP PR">{checksRows}</SapSettingsSection>
        )
      ) : null}

      {showAutomation ? (
        <>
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

          <SapSettingsSection title="Инструкции для текстов SAP PR">
            <SapSettingsRow
              control={
                <SapTabs
                  ariaLabel="Источник правил оформления заголовка и тела SAP PR"
                  items={
                    disabled || saveStyleAction.pending
                      ? PR_WRITING_STYLE_MODE_ITEMS.map((item) => ({ ...item, disabled: true }))
                      : PR_WRITING_STYLE_MODE_ITEMS
                  }
                  onValueChange={(id) => handleStyleModeChange(id as SapPrWritingStyleMode)}
                  selectionMode="toggle"
                  size="sm"
                  value={styleModeDraft}
                />
              }
              description="Источник правил оформления заголовка и тела SAP PR."
              title="Стиль заголовков и описаний"
              titleAction={renderMixed("prWritingStyle")}
            >
              <div className="flex flex-col gap-2 pt-2" data-slot="sap-pr-writing-style-editor">
                {styleModeDraft === "inherit" ? (
                  <div className="flex flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-background/60 px-3 py-2 text-xs">
                    {effectivePrWritingStyle?.source === "inherited" &&
                    effectivePrWritingStyle.instructions ? (
                      <p className="whitespace-pre-wrap text-foreground leading-relaxed">
                        {effectivePrWritingStyle.instructions}
                      </p>
                    ) : (
                      <p className="text-muted-foreground">
                        Используются общие инструкции оформления PR из настроек T3Code.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                      <span>Синхронизируется через Settings Sync (без секретов)</span>
                      {onOpenGeneralPrSettings ? (
                        <SapButton onClick={onOpenGeneralPrSettings} size="xs" variant="ghost">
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
                      disabled={disabled || saveStyleAction.pending}
                      invalid={Boolean(styleValidationError)}
                      onChange={(event) => {
                        setStyleTextDraft(event.currentTarget.value);
                        setStyleSaveError("");
                      }}
                      placeholder="Пиши заголовок SAP PR в повелительном наклонении на русском. В описании указывай затронутый бизнес-процесс, результаты ABAP Unit и статус проверки ATC."
                      rows={4}
                      value={styleTextDraft}
                    />

                    {styleValidationError ? (
                      <SapAlert size="compact" tone="danger">
                        {styleValidationError}
                      </SapAlert>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                        <span>Синхронизируется через Settings Sync (без секретов)</span>
                        <span
                          className={
                            styleRuneCount > PR_WRITING_STYLE_MAX_RUNES
                              ? "font-mono text-error-foreground tabular-nums"
                              : "font-mono tabular-nums"
                          }
                          data-slot="sap-pr-writing-style-counter"
                        >
                          {`${styleRuneCount} / ${PR_WRITING_STYLE_MAX_RUNES}`}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <SapButton
                          actionStatus={resetStyleAction.status}
                          disabled={
                            disabled ||
                            saveStyleAction.pending ||
                            resetStyleAction.pending ||
                            (!styleIsDirty && persistedStyleMode === "inherit")
                          }
                          errorLabel="Ошибка"
                          onClick={handleResetCustomStyle}
                          pending={resetStyleAction.pending}
                          pendingLabel="Сбрасываем…"
                          size="xs"
                          successLabel="Сброшено"
                          variant="outline"
                        >
                          Сбросить
                        </SapButton>
                        <SapButton
                          actionStatus={saveStyleAction.status}
                          disabled={
                            disabled ||
                            resetStyleAction.pending ||
                            !onSavePrWritingStyle ||
                            Boolean(styleValidationError) ||
                            !styleIsDirty
                          }
                          errorLabel="Ошибка"
                          onClick={handleSaveCustomStyle}
                          pending={saveStyleAction.pending}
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
                {styleSaveError ? (
                  <SapAlert onDismiss={() => setStyleSaveError("")} size="compact" tone="danger">
                    {styleSaveError}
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
