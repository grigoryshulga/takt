import { useState, type KeyboardEvent } from "react";
import type {
  BugReportingConfig,
  BugReportingMode,
  SapBugReportCheckGlabResult,
} from "../core/models";
import { SapButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapTabs } from "../core/ui/SapTabs";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { cn } from "../core/ui/cn";
import {
  BUG_REPORTING_MODE_ITEMS,
  DEFAULT_BUG_REPORTING_CONFIG,
  bugReportingModeDescription,
  describeGlabCheckResult,
  normalizeBugReportingMode,
  sanitizeGitlabHostInput,
  sanitizeGitlabProjectInput,
} from "./bugReportingSettingsModel";
import { SapSettingsSection } from "./SettingsLayout";

export interface BugReportingSettingsSectionProps {
  readonly config?: BugReportingConfig | undefined;
  readonly initialCheckResult?: SapBugReportCheckGlabResult | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly saving?: boolean | undefined;
  readonly onSave: (next: BugReportingConfig) => Promise<void> | void;
  readonly onCheckGlab: (params: {
    readonly gitlabHost?: string | undefined;
    readonly gitlabProject?: string | undefined;
  }) => Promise<SapBugReportCheckGlabResult>;
}

function statusBoxClass(tone: "idle" | "ok" | "warning" | "error"): string {
  switch (tone) {
    case "warning":
      return "border-warning/35 bg-warning-surface";
    case "error":
      return "border-error/35 bg-error-surface";
    case "ok":
    case "idle":
      return "border-border/70 bg-background/60";
  }
}

function statusDotClass(tone: "idle" | "ok" | "warning" | "error"): string {
  switch (tone) {
    case "ok":
      return "bg-success";
    case "warning":
      return "bg-warning";
    case "error":
      return "bg-error";
    case "idle":
      return "bg-muted-foreground/50";
  }
}

export function BugReportingSettingsSection({
  config = DEFAULT_BUG_REPORTING_CONFIG,
  initialCheckResult = null,
  disabled = false,
  saving = false,
  onSave,
  onCheckGlab,
}: BugReportingSettingsSectionProps) {
  const mode = normalizeBugReportingMode(config.mode);
  const propHost = config.gitlabHost ?? "";
  const propProject = config.gitlabProject ?? "";

  const [hostDraft, setHostDraft] = useState<string | null>(null);
  const [projectDraft, setProjectDraft] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<SapBugReportCheckGlabResult | null>(
    initialCheckResult,
  );

  const effectiveHost = hostDraft ?? propHost;
  const effectiveProject = projectDraft ?? propProject;
  const controlsDisabled = disabled || saving;

  const commitConfig = async (nextMode: BugReportingMode, rawHost: string, rawProject: string) => {
    const cleanHost = sanitizeGitlabHostInput(rawHost);
    const cleanProject = sanitizeGitlabProjectInput(rawProject);
    if (nextMode === mode && cleanHost === propHost && cleanProject === propProject) {
      setHostDraft(null);
      setProjectDraft(null);
      return;
    }
    await onSave({
      mode: nextMode,
      gitlabHost: cleanHost,
      gitlabProject: cleanProject,
    });
    setHostDraft(null);
    setProjectDraft(null);
  };

  const handleModeChange = (nextId: string) => {
    const nextMode = normalizeBugReportingMode(nextId);
    void commitConfig(nextMode, effectiveHost, effectiveProject);
  };

  const handleFieldBlur = () => {
    void commitConfig(mode, effectiveHost, effectiveProject);
  };

  const handleFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void commitConfig(mode, effectiveHost, effectiveProject);
    }
  };

  const checkGlabAction = useAsyncAction(async () => {
    const cleanHost = sanitizeGitlabHostInput(effectiveHost);
    const cleanProject = sanitizeGitlabProjectInput(effectiveProject);
    let result: SapBugReportCheckGlabResult;
    try {
      result = await onCheckGlab({
        ...(cleanHost ? { gitlabHost: cleanHost } : {}),
        ...(cleanProject ? { gitlabProject: cleanProject } : {}),
      });
    } catch (error) {
      setCheckResult({
        ok: false,
        status: "network_error",
        ...(cleanHost ? { gitlabHost: cleanHost } : {}),
        ...(cleanProject ? { gitlabProject: cleanProject } : {}),
        message: error instanceof Error ? error.message : "Не удалось проверить glab.",
      });
      throw error;
    }
    setCheckResult(result);
    if (!result.ok) {
      throw new Error(result.message ?? "Нет входа в glab");
    }
    return result;
  });

  const statusView = describeGlabCheckResult(checkResult, effectiveHost);

  return (
    <div id="bug-reporting" data-slot="sap-bug-reporting-settings">
      <SapSettingsSection
        description="Отправка санитизированных отчётов о сбоях Takt в GitLab через локальный CLI glab (agent-report)"
        divided
        title="Делиться ошибками"
      >
        {/* Row 1: Режим отправки */}
        <div className="space-y-2 px-3 py-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-medium text-foreground text-sm">Режим отправки</div>
            <SapTabs
              ariaLabel="Режим отправки отчётов об ошибках"
              className="flex-wrap overflow-visible max-sm:[&>button]:grow max-sm:[&>button]:justify-center max-sm:[&>button]:px-2 max-sm:[&>button]:text-2xs sm:flex-nowrap sm:overflow-x-auto"
              dataSlot="bug-reporting-mode-tabs"
              items={BUG_REPORTING_MODE_ITEMS.map((item) => ({
                ...item,
                disabled: controlsDisabled,
              }))}
              onValueChange={handleModeChange}
              selectionMode="toggle"
              value={mode}
            />
          </div>
          <p className="text-muted-foreground text-xs" data-slot="bug-reporting-mode-description">
            {bugReportingModeDescription(mode)}
          </p>
        </div>

        {/* Row 2: Подключение к GitLab через glab */}
        <div className="space-y-3 px-3 py-3.5 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-foreground text-sm">
              Подключение к GitLab через glab
            </div>
            <span className="inline-flex items-center rounded-md border border-border/70 bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
              Токен хранится в glab
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="block text-muted-foreground text-xs">Хост GitLab</span>
              <SapInput
                aria-label="Хост GitLab"
                className="font-mono text-xs"
                disabled={controlsDisabled}
                onBlur={handleFieldBlur}
                onChange={(event) => setHostDraft(event.target.value)}
                onKeyDown={handleFieldKeyDown}
                placeholder="gitlab.example.com"
                value={effectiveHost}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-muted-foreground text-xs">Проект GitLab</span>
              <SapInput
                aria-label="Проект GitLab"
                className="font-mono text-xs"
                disabled={controlsDisabled}
                onBlur={handleFieldBlur}
                onChange={(event) => setProjectDraft(event.target.value)}
                onKeyDown={handleFieldKeyDown}
                placeholder="team/takt"
                value={effectiveProject}
              />
            </label>
          </div>

          <p className="text-muted-foreground text-xs">
            Без токенов и секретов. Синхронизируется между связанными окружениями через Settings
            Sync.
          </p>

          {/* Live glab status row */}
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs",
              statusBoxClass(statusView.tone),
            )}
            data-slot="bug-reporting-glab-status"
            data-status={statusView.status}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-full", statusDotClass(statusView.tone))}
              />
              <span
                className={cn(
                  "font-medium",
                  statusView.tone === "warning"
                    ? "text-warning-foreground"
                    : statusView.tone === "error"
                      ? "text-error-foreground"
                      : "text-foreground",
                )}
              >
                {statusView.title}
              </span>
              {statusView.username ? (
                <code className="rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {statusView.username}
                </code>
              ) : null}
              {statusView.host && statusView.tone === "ok" ? (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {statusView.host}
                </span>
              ) : null}
              {statusView.command ? (
                <code className="rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {statusView.command}
                </code>
              ) : null}
              {statusView.hint && !statusView.command ? (
                <span className="text-muted-foreground">{statusView.hint}</span>
              ) : null}
            </div>

            <SapButton
              actionStatus={checkGlabAction.status}
              disabled={disabled}
              errorLabel="Нет входа"
              onClick={() => {
                void checkGlabAction.run();
              }}
              pending={checkGlabAction.pending}
              pendingLabel="Проверяем…"
              size="sm"
              successLabel="Подключён"
              type="button"
              variant="outline"
            >
              Проверить
            </SapButton>
          </div>
        </div>
      </SapSettingsSection>
    </div>
  );
}
