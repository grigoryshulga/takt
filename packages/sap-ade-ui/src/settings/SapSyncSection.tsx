import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  EyeIcon,
  LockIcon,
  RefreshCwIcon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import {
  formatEnvLabel,
  resolveProfileEnvironment,
  type SapEnvironment,
  type SettingsProfile,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapSecretProtection,
  SapSyncImportResult,
  SapSyncMergeStrategy,
  SapSyncSnapshot,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapTabs } from "../core/ui/SapTabs";
import { cn } from "../core/ui/cn";

export interface SapSyncPeerEnvironment {
  readonly name: string;
  readonly online?: boolean | undefined;
}

export interface SapSyncSectionProps {
  readonly client: SapApiClient;
  readonly profiles: readonly SettingsProfile[];
  readonly revision: number;
  readonly protection?: SapSecretProtection | undefined;
  readonly keyringAvailable?: boolean | undefined;
  readonly localEnvironmentName?: string | undefined;
  readonly peerEnvironment?: SapSyncPeerEnvironment | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly initialSyncSnapshot?: SapSyncSnapshot | null | undefined;
  readonly initialPreview?: SapSyncImportResult | null | undefined;
  readonly initialLastSyncedLabel?: string | undefined;
  readonly initialError?: string | undefined;
  readonly onSynced?: (() => void) | undefined;
  readonly onFeedback?: ((message: string) => void) | undefined;
}

const INTERNAL_PROJECT_SETTING_KEYS: ReadonlySet<string> = new Set([
  "projectsbyid",
  "projectsbyroot",
  "detachedworkspaces",
  "schemaversion",
  "version",
  "metadata",
  "__proto__",
]);

function isInternalProjectSettingId(projectId: string): boolean {
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("_") || trimmed.startsWith("$")) return true;
  return INTERNAL_PROJECT_SETTING_KEYS.has(trimmed.toLowerCase());
}

function stripInternalKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripInternalKeys(item));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith("_") || key.startsWith("$")) continue;
    cleaned[key] = stripInternalKeys(entry);
  }
  return cleaned;
}

function normalizeDigestForExport(digest: string): string {
  const trimmed = digest.trim();
  if (trimmed.length === 0) return "";
  if (!/^sha256:/i.test(trimmed)) return trimmed;
  const stripped = trimmed.replace(/^(?:sha256:)+/i, "");
  return stripped.length > 0 ? `sha256:${stripped}` : "";
}

export function formatSyncDigest(digest: string, hexLength = 12): string {
  const stripped = digest.trim().replace(/^(?:sha256:)+/i, "");
  if (stripped.length === 0) return "";
  return `sha256:${stripped.slice(0, hexLength)}`;
}

export function sanitizeSyncSnapshotForExport(snapshot: SapSyncSnapshot): SapSyncSnapshot {
  const cleaned = stripInternalKeys(snapshot) as SapSyncSnapshot;
  const rawProjectSettings = Array.isArray(cleaned.projectSettings) ? cleaned.projectSettings : [];
  return {
    ...cleaned,
    digest: typeof cleaned.digest === "string" ? normalizeDigestForExport(cleaned.digest) : "",
    projectSettings: rawProjectSettings.filter(
      (item) => typeof item?.projectId === "string" && !isInternalProjectSettingId(item.projectId),
    ),
  };
}

export function prepareSyncImportSnapshot(
  snapshot: SapSyncSnapshot,
  includeProfiles: boolean,
): SapSyncSnapshot {
  return includeProfiles ? snapshot : { ...snapshot, profiles: [] };
}

const ENV_BADGE_ORDER: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];

const ENV_DOT_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const ENV_PILL_CLASS: Readonly<Record<SapEnvironment, string>> = {
  DEV: "bg-[var(--sap-env-dev-bg,var(--color-info)/8%)] text-[var(--sap-env-dev-fg)]",
  TEST: "bg-[var(--sap-env-test-bg,var(--color-warning)/8%)] text-[var(--sap-env-test-fg)]",
  PRD: "bg-[var(--sap-env-prd-bg,var(--color-error)/8%)] text-[var(--sap-env-prd-fg)]",
};

const STRATEGY_ITEMS = [
  { id: "merge", label: "Объединить" },
  { id: "prefer-incoming", label: "Входящие" },
  { id: "prefer-local", label: "Локальные" },
] as const;

const SCOPE_LABELS: Readonly<Record<string, string>> = {
  settings: "Настройки",
  profile: "Профиль",
  environment: "Контур",
  projectSetting: "Проект",
  policy: "Политика",
};

const RESOLUTION_LABELS: Readonly<Record<"kept_local" | "applied_incoming", string>> = {
  kept_local: "оставлено локальное",
  applied_incoming: "применено входящее",
};

function formatProfilesCount(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} профилей`;
  if (mod10 === 1) return `${count} профиль`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} профиля`;
  return `${count} профилей`;
}

function collectConfiguredEnvs(profiles: readonly SettingsProfile[]): ReadonlySet<SapEnvironment> {
  const configured = new Set<SapEnvironment>();
  for (const profile of profiles) {
    for (const env of ENV_BADGE_ORDER) {
      const entry = resolveProfileEnvironment(profile, env);
      if (entry !== null && entry.enabled !== false) {
        configured.add(env);
      }
    }
  }
  return configured;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function credentialStatusText(
  protection: SapSecretProtection | undefined,
  keyringAvailable: boolean,
): { readonly text: string; readonly protected: boolean } {
  if (protection?.protected === true || (protection === undefined && keyringAvailable)) {
    return {
      text: "Шифрованное хранилище T3Code · без открытого текста",
      protected: true,
    };
  }
  if (protection?.backend === "file-0600") {
    return {
      text: "Файл 0600 · секреты не включаются в снимок",
      protected: false,
    };
  }
  return {
    text: "Хранилище недоступно · секреты не синхронизируются",
    protected: false,
  };
}

export function SapSyncSection({
  client,
  profiles,
  revision,
  protection,
  keyringAvailable = false,
  localEnvironmentName = "workstation",
  peerEnvironment = null,
  disabled = false,
  initialSyncSnapshot = null,
  initialPreview = null,
  initialLastSyncedLabel,
  initialError = "",
  onSynced,
  onFeedback,
}: SapSyncSectionProps) {
  const [syncProfilesEnabled, setSyncProfilesEnabled] = useState(true);
  const [includeProjectSettings, setIncludeProjectSettings] = useState(true);
  const [strategy, setStrategy] = useState<SapSyncMergeStrategy>("merge");
  const [busy, setBusy] = useState<"sync" | "export" | "preview" | "apply" | null>(null);
  const [syncError, setSyncError] = useState(initialError);
  const [currentRevision, setCurrentRevision] = useState(revision);
  const [lastSyncedLabel, setLastSyncedLabel] = useState<string | null>(
    initialLastSyncedLabel ?? (initialSyncSnapshot ? "только что" : null),
  );
  const initialSanitizedSnapshot = initialSyncSnapshot
    ? sanitizeSyncSnapshotForExport(initialSyncSnapshot)
    : null;
  const [exportedSnapshot, setExportedSnapshot] = useState<SapSyncSnapshot | null>(
    initialSanitizedSnapshot,
  );
  const [snapshotDraft, setSnapshotDraft] = useState<string>(
    initialSanitizedSnapshot ? JSON.stringify(initialSanitizedSnapshot, null, 2) : "",
  );
  const [importResult, setImportResult] = useState<SapSyncImportResult | null>(initialPreview);
  const [panelOpen, setPanelOpen] = useState(
    Boolean(initialPreview && (initialPreview.conflicts.length > 0 || initialPreview.dryRun)),
  );

  const displayRevision = Math.max(revision, currentRevision);
  const configuredEnvs = collectConfiguredEnvs(profiles);
  const credStatus = credentialStatusText(protection, keyringAvailable);
  const conflictCount = importResult?.summary.conflictCount ?? 0;
  const isDisabled = disabled || busy !== null;

  const parseDraftSnapshot = (): SapSyncSnapshot | null => {
    const trimmed = snapshotDraft.trim();
    if (!trimmed) {
      if (exportedSnapshot !== null) return exportedSnapshot;
      setSyncError("Вставьте JSON снимка или сначала выполните экспорт.");
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setSyncError("Некорректный формат JSON снимка.");
        return null;
      }
      return parsed as SapSyncSnapshot;
    } catch {
      setSyncError("Не удалось разобрать JSON снимка.");
      return null;
    }
  };

  const handleManualSync = () => {
    if (isDisabled) return;
    setBusy("sync");
    setSyncError("");
    void (async () => {
      try {
        const result = await client.request("sap.sync.exportSnapshot", {
          includeProjectSettings,
          includePolicies: true,
        });
        const cleanSnapshot = sanitizeSyncSnapshotForExport(result.snapshot);
        setExportedSnapshot(cleanSnapshot);
        setSnapshotDraft(JSON.stringify(cleanSnapshot, null, 2));
        setCurrentRevision(cleanSnapshot.revision);
        setLastSyncedLabel("только что");
        onFeedback?.(`Снимок SAP синхронизирован (rev. ${cleanSnapshot.revision}).`);
      } catch (failure) {
        setSyncError(messageOf(failure, "Не удалось выполнить синхронизацию настроек SAP."));
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleExportSnapshot = () => {
    if (isDisabled) return;
    setBusy("export");
    setSyncError("");
    void (async () => {
      try {
        const result = await client.request("sap.sync.exportSnapshot", {
          includeProjectSettings,
          includePolicies: true,
        });
        const cleanSnapshot = sanitizeSyncSnapshotForExport(result.snapshot);
        setExportedSnapshot(cleanSnapshot);
        setSnapshotDraft(JSON.stringify(cleanSnapshot, null, 2));
        setCurrentRevision(cleanSnapshot.revision);
        setLastSyncedLabel("только что");
        setPanelOpen(true);
      } catch (failure) {
        setSyncError(messageOf(failure, "Не удалось экспортировать снимок настроек SAP."));
      } finally {
        setBusy(null);
      }
    })();
  };

  const handleImport = (dryRun: boolean) => {
    if (isDisabled) return;
    const candidate = parseDraftSnapshot();
    if (candidate === null) return;
    setBusy(dryRun ? "preview" : "apply");
    setSyncError("");
    void (async () => {
      try {
        const result = await client.request("sap.sync.importSnapshot", {
          snapshot: prepareSyncImportSnapshot(candidate, syncProfilesEnabled),
          strategy,
          dryRun,
        });
        setImportResult(result);
        setPanelOpen(true);
        if (!dryRun) {
          const cleanSnapshot = sanitizeSyncSnapshotForExport(result.snapshot);
          setExportedSnapshot(cleanSnapshot);
          setSnapshotDraft(JSON.stringify(cleanSnapshot, null, 2));
          setCurrentRevision(result.revisionAfter);
          setLastSyncedLabel("только что");
          onSynced?.();
          onFeedback?.(
            result.changed
              ? `Изменения применены (rev. ${result.revisionAfter}).`
              : "Изменений не требуется, настройки уже синхронизированы.",
          );
        }
      } catch (failure) {
        setSyncError(
          messageOf(
            failure,
            dryRun
              ? "Не удалось выполнить предпросмотр импорта."
              : "Не удалось применить снимок настроек SAP.",
          ),
        );
      } finally {
        setBusy(null);
      }
    })();
  };

  const statusTone = conflictCount > 0 ? "warning" : lastSyncedLabel !== null ? "synced" : "idle";

  return (
    <section
      className="rounded-xl border border-border/60 bg-card/40 text-foreground shadow-xs/5"
      data-slot="sap-sync-section"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="font-semibold text-foreground text-sm tracking-tight">
            Синхронизация настроек и профилей SAP
          </h2>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-xs font-medium",
              statusTone === "warning"
                ? "text-warning-foreground"
                : statusTone === "synced"
                  ? "text-success-foreground"
                  : "text-muted-foreground",
            )}
            data-slot="sap-sync-status"
          >
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                statusTone === "warning"
                  ? "bg-warning"
                  : statusTone === "synced"
                    ? "bg-success"
                    : "bg-muted-foreground/50",
              )}
            />
            {conflictCount > 0
              ? `Конфликты: ${conflictCount}`
              : lastSyncedLabel !== null
                ? `Синхронизировано · ${lastSyncedLabel}`
                : "Не синхронизировано"}
          </span>
          <span
            className="font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-sync-revision"
          >
            {`rev. ${displayRevision}`}
          </span>
        </div>

        <SapButton disabled={isDisabled} onClick={handleManualSync} size="xs" variant="outline">
          <RefreshCwIcon aria-hidden className={cn("size-3", busy === "sync" && "animate-spin")} />
          Синхронизировать
        </SapButton>
      </div>

      {/* Environment channel bar */}
      <div className="space-y-2.5 px-3 pb-3 sm:px-4">
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs"
          data-slot="sap-sync-channel"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono text-foreground">
            <span>{`${localEnvironmentName} (текущее)`}</span>
            {peerEnvironment ? (
              <>
                <span aria-hidden className="text-muted-foreground">
                  ↔
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      peerEnvironment.online !== false ? "bg-success" : "bg-muted-foreground/50",
                    )}
                  />
                  <span>
                    {`${peerEnvironment.name} (${peerEnvironment.online !== false ? "онлайн" : "офлайн"})`}
                  </span>
                </span>
              </>
            ) : null}
          </div>
          <span
            className={cn(
              "text-xs font-medium",
              peerEnvironment && peerEnvironment.online !== false
                ? "text-success-foreground"
                : "text-muted-foreground",
            )}
          >
            {peerEnvironment && peerEnvironment.online !== false
              ? "Канал синхронизации активен"
              : "Локальный узел готов к обмену"}
          </span>
        </div>

        {syncError ? (
          <SapAlert title="Ошибка синхронизации" tone="danger">
            {syncError}
          </SapAlert>
        ) : null}
      </div>

      {/* Three divided rows */}
      <div className="divide-y divide-border/50 border-t border-border/50">
        {/* Row 1: Landscape profiles */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4"
          data-slot="sap-sync-row-profiles"
        >
          <span className="font-medium text-foreground text-xs sm:text-sm">Профили ландшафта</span>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5" data-slot="sap-sync-env-badges">
              {ENV_BADGE_ORDER.map((env) => {
                const active = configuredEnvs.has(env) || profiles.length === 0;
                return (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-2xs font-medium",
                      active ? ENV_PILL_CLASS[env] : "bg-muted/40 text-muted-foreground opacity-60",
                    )}
                    data-sap-sync-env={env}
                    key={env}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        active ? ENV_DOT_CLASS[env] : "bg-muted-foreground/40",
                      )}
                    />
                    {formatEnvLabel(env)}
                  </span>
                );
              })}
            </div>
            <span className="text-muted-foreground text-xs tabular-nums">
              {formatProfilesCount(profiles.length)}
            </span>
            <SapSwitch
              aria-label="Синхронизировать профили ландшафта"
              checked={syncProfilesEnabled}
              disabled={isDisabled}
              onCheckedChange={setSyncProfilesEnabled}
            />
          </div>
        </div>

        {/* Row 2: SAP ADE settings */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4"
          data-slot="sap-sync-row-settings"
        >
          <span className="font-medium text-foreground text-xs sm:text-sm">Настройки SAP ADE</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-2xs text-muted-foreground">
              settings.json · project-settings.json
            </span>
            <SapSwitch
              aria-label="Синхронизировать настройки SAP ADE"
              checked={includeProjectSettings}
              disabled={isDisabled}
              onCheckedChange={setIncludeProjectSettings}
            />
          </div>
        </div>

        {/* Row 3: Credentials and tokens */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4"
          data-slot="sap-sync-row-credentials"
        >
          <span className="font-medium text-foreground text-xs sm:text-sm">
            Учётные данные и токены
          </span>
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <span data-slot="sap-sync-secret-status">{credStatus.text}</span>
            <LockIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                credStatus.protected ? "text-success-foreground" : "text-warning-foreground",
              )}
              data-slot="sap-sync-secret-lock"
            />
          </div>
        </div>
      </div>

      {/* Expandable snapshot, dry-run & conflicts panel */}
      <div className="border-t border-border/50 px-3 py-2 sm:px-4">
        <button
          className="flex w-full items-center justify-between gap-2 py-0.5 text-left text-muted-foreground text-xs transition-colors hover:text-foreground"
          data-slot="sap-sync-panel-toggle"
          onClick={() => setPanelOpen((open) => !open)}
          type="button"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            {panelOpen ? (
              <ChevronDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5" />
            )}
            Снимок и конфликты
          </span>
          {exportedSnapshot && formatSyncDigest(exportedSnapshot.digest) ? (
            <span className="font-mono text-2xs text-muted-foreground">
              {formatSyncDigest(exportedSnapshot.digest)}
            </span>
          ) : null}
        </button>

        {panelOpen ? (
          <div className="mt-2.5 space-y-3 pb-1" data-slot="sap-sync-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SapTabs
                ariaLabel="Стратегия разрешения конфликтов"
                items={STRATEGY_ITEMS}
                onValueChange={(id) => setStrategy(id as SapSyncMergeStrategy)}
                selectionMode="toggle"
                size="sm"
                value={strategy}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <SapButton
                  disabled={isDisabled}
                  onClick={handleExportSnapshot}
                  size="xs"
                  variant="outline"
                >
                  <DownloadIcon aria-hidden className="size-3" />
                  Экспортировать снимок
                </SapButton>
                <SapButton
                  disabled={isDisabled}
                  onClick={() => handleImport(true)}
                  size="xs"
                  variant="outline"
                >
                  <EyeIcon aria-hidden className="size-3" />
                  Предпросмотр (dry-run)
                </SapButton>
                <SapButton
                  disabled={isDisabled}
                  onClick={() => handleImport(false)}
                  size="xs"
                  variant="default"
                >
                  <UploadIcon aria-hidden className="size-3" />
                  Применить изменения
                </SapButton>
              </div>
            </div>

            <textarea
              aria-label="JSON снимка синхронизации SAP"
              className="h-28 w-full resize-y rounded-lg border border-border/60 bg-background px-2.5 py-2 font-mono text-2xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              disabled={isDisabled}
              onChange={(event) => {
                setSnapshotDraft(event.currentTarget.value);
                setSyncError("");
              }}
              placeholder="Нажмите «Экспортировать снимок» или вставьте JSON снимка с другой машины (без секретов)..."
              value={snapshotDraft}
            />

            {importResult ? (
              <div
                className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs"
                data-slot="sap-sync-import-summary"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    {importResult.dryRun ? "Предпросмотр (dry-run)" : "Результат импорта"}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-2xs text-muted-foreground tabular-nums">
                    <span>{`Применено: ${importResult.summary.appliedCount}`}</span>
                    <span>{`Пропущено: ${importResult.summary.skippedCount}`}</span>
                    <span
                      className={
                        importResult.summary.conflictCount > 0
                          ? "font-medium text-warning-foreground"
                          : undefined
                      }
                    >
                      {`Конфликты: ${importResult.summary.conflictCount}`}
                    </span>
                  </div>
                </div>

                {importResult.conflicts.length > 0 ? (
                  <ul
                    className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/60"
                    data-slot="sap-sync-conflicts-list"
                  >
                    {importResult.conflicts.map((conflict) => (
                      <li
                        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-2xs"
                        key={`${conflict.scope}:${conflict.id}:${conflict.field ?? ""}:${conflict.resolution}:${conflict.reason ?? ""}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-muted px-1 py-0.5 font-medium text-foreground">
                            {SCOPE_LABELS[conflict.scope] ?? conflict.scope}
                          </span>
                          <span className="font-mono text-foreground">{conflict.id}</span>
                          {conflict.field ? (
                            <span className="font-mono text-muted-foreground">
                              {`.${conflict.field}`}
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5 text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {RESOLUTION_LABELS[conflict.resolution]}
                          </span>
                          {conflict.reason ? (
                            <span className="font-mono">{`(${conflict.reason})`}</span>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
