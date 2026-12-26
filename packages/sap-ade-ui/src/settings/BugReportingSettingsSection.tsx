import { useState, type KeyboardEvent } from "react";
import type {
  BugReportingConfig,
  BugReportingMode,
  SapBugReportCheckGlabResult,
} from "../core/models";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapTabs } from "../core/ui/SapTabs";
import { useAsyncAction } from "../core/ui/useAsyncAction";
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

const BOX_CLS = {
  warning: "border-warning/35 bg-warning-surface",
  error: "border-error/35 bg-error-surface",
  ok: "border-border/70 bg-background/60",
  idle: "border-border/70 bg-background/60",
} as const;
const DOT_CLS = {
  ok: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  idle: "bg-muted-foreground/50",
} as const;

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

  const host = hostDraft ?? propHost;
  const project = projectDraft ?? propProject;
  const controlsDisabled = disabled || saving;

  const commit = async (nextMode: BugReportingMode, rawHost: string, rawProject: string) => {
    const cleanHost = sanitizeGitlabHostInput(rawHost);
    const cleanProject = sanitizeGitlabProjectInput(rawProject);
    if (nextMode !== mode || cleanHost !== propHost || cleanProject !== propProject) {
      await onSave({ mode: nextMode, gitlabHost: cleanHost, gitlabProject: cleanProject });
    }
    setHostDraft(null);
    setProjectDraft(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commit(mode, host, project);
    }
  };

  const checkAction = useAsyncAction(async () => {
    const cleanHost = sanitizeGitlabHostInput(host);
    const cleanProject = sanitizeGitlabProjectInput(project);
    let res: SapBugReportCheckGlabResult;
    try {
      res = await onCheckGlab({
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
    setCheckResult(res);
    if (!res.ok) throw new Error(res.message ?? "Нет входа в glab");
    return res;
  });

  const view = describeGlabCheckResult(checkResult, host);

  return (
    <div data-slot="sap-bug-reporting-settings" id="bug-reporting">
      <SapSettingsSection
        description="Отправка санитизированных отчётов о сбоях Takt в GitLab через локальный CLI glab (agent-report)"
        divided
        title="Делиться ошибками"
      >
        <div className="space-y-2 px-3 py-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="font-medium text-foreground text-sm">Режим отправки</div>
            <SapTabs
              ariaLabel="Режим отправки отчётов об ошибках"
              className="flex-wrap overflow-visible max-sm:[&>button]:grow max-sm:[&>button]:justify-center max-sm:[&>button]:px-2 max-sm:[&>button]:text-2xs sm:flex-nowrap sm:overflow-x-auto"
              dataSlot="bug-reporting-mode-tabs"
              items={BUG_REPORTING_MODE_ITEMS.map((i) => ({ ...i, disabled: controlsDisabled }))}
              onValueChange={(id) => void commit(normalizeBugReportingMode(id), host, project)}
              selectionMode="toggle"
              value={mode}
            />
          </div>
          <p className="text-muted-foreground text-xs" data-slot="bug-reporting-mode-description">
            {bugReportingModeDescription(mode)}
          </p>
        </div>

        <div className="space-y-3 px-3 py-3.5 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-medium text-foreground text-sm">
              Подключение к GitLab через glab
            </div>
            <span className="inline-flex items-center rounded-md border border-border/70 bg-muted/60 px-2 py-0.5 font-medium text-2xs text-muted-foreground">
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
                onBlur={() => void commit(mode, host, project)}
                onChange={(e) => setHostDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="gitlab.example.com"
                value={host}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-muted-foreground text-xs">Проект GitLab</span>
              <SapInput
                aria-label="Проект GitLab"
                className="font-mono text-xs"
                disabled={controlsDisabled}
                onBlur={() => void commit(mode, host, project)}
                onChange={(e) => setProjectDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="team/takt"
                value={project}
              />
            </label>
          </div>
          <p className="text-muted-foreground text-xs">
            Без токенов и секретов. Синхронизируется между связанными окружениями через Settings
            Sync.
          </p>
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3 py-2 text-xs",
              BOX_CLS[view.tone],
            )}
            data-slot="bug-reporting-glab-status"
            data-status={view.status}
          >
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-full", DOT_CLS[view.tone])}
              />
              <span
                className={cn(
                  "font-medium",
                  view.tone === "warning"
                    ? "text-warning-foreground"
                    : view.tone === "error"
                      ? "text-error-foreground"
                      : "text-foreground",
                )}
              >
                {view.title}
              </span>
              {view.username ? (
                <code className="rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {view.username}
                </code>
              ) : null}
              {view.host && view.tone === "ok" ? (
                <span className="font-mono text-[11px] text-muted-foreground">{view.host}</span>
              ) : null}
              {view.command ? (
                <code className="rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  {view.command}
                </code>
              ) : view.hint ? (
                <span className="text-muted-foreground">{view.hint}</span>
              ) : null}
            </div>
            <SapButton
              actionStatus={checkAction.status}
              disabled={disabled}
              errorLabel="Нет входа"
              onClick={() => void checkAction.run()}
              pending={checkAction.pending}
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
