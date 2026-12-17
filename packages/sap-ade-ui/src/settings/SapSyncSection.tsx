import { DownloadIcon, EyeIcon, LockIcon, UploadIcon } from "lucide-react";
import { useState } from "react";
import type { SettingsProfile } from "../core/models";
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
import { SapFoldedSettingsSection, SapSettingsRow } from "./SettingsLayout";
import { formatSyncDigest, sanitizeSyncSnapshotForExport } from "./sapSyncModel";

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
  readonly defaultOpen?: boolean | undefined;
  readonly initialSyncSnapshot?: SapSyncSnapshot | null | undefined;
  readonly initialPreview?: SapSyncImportResult | null | undefined;
  readonly initialLastSyncedLabel?: string | undefined;
  readonly initialError?: string | undefined;
  readonly onSynced?: (() => void) | undefined;
  readonly onFeedback?: ((message: string) => void) | undefined;
}

export { formatSyncDigest, sanitizeSyncSnapshotForExport } from "./sapSyncModel";

export function prepareSyncImportSnapshot(
  snapshot: SapSyncSnapshot,
  includeProfiles: boolean,
): SapSyncSnapshot {
  const sanitized = sanitizeSyncSnapshotForExport(snapshot);
  return includeProfiles ? sanitized : { ...sanitized, profiles: [] };
}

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

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function credentialSummary(
  protection: SapSecretProtection | undefined,
  keyringAvailable: boolean,
): { readonly text: string; readonly protected: boolean } {
  if (protection?.protected === true || (protection === undefined && keyringAvailable)) {
    return {
      text: "Секреты изолированы в хранилище T3Code",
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
    text: "Секреты не включаются в снимок",
    protected: false,
  };
}

export function SapSyncSection({
  client,
  profiles,
  revision,
  protection,
  keyringAvailable = false,
  disabled = false,
  defaultOpen,
  initialSyncSnapshot = null,
  initialPreview = null,
  initialError = "",
  onSynced,
  onFeedback,
}: SapSyncSectionProps) {
  const sanitizedInitial = initialSyncSnapshot
    ? sanitizeSyncSnapshotForExport(initialSyncSnapshot)
    : null;
  const [syncProfilesEnabled, setSyncProfilesEnabled] = useState(true);
  const [includeProjectSettings, setIncludeProjectSettings] = useState(true);
  const [strategy, setStrategy] = useState<SapSyncMergeStrategy>("merge");
  const [busy, setBusy] = useState<"export" | "preview" | "apply" | null>(null);
  const [syncError, setSyncError] = useState(initialError);
  const [currentRevision, setCurrentRevision] = useState(revision);
  const [exportedSnapshot, setExportedSnapshot] = useState<SapSyncSnapshot | null>(
    sanitizedInitial,
  );
  const [snapshotDraft, setSnapshotDraft] = useState<string>(
    sanitizedInitial ? JSON.stringify(sanitizedInitial, null, 2) : "",
  );
  const [importResult, setImportResult] = useState<SapSyncImportResult | null>(initialPreview);

  const displayRevision = Math.max(revision, currentRevision);
  const credStatus = credentialSummary(protection, keyringAvailable);
  const formattedDigest = formatSyncDigest(exportedSnapshot?.digest);
  const isDisabled = disabled || busy !== null;
  const initialExpanded =
    defaultOpen ??
    Boolean(
      initialError ||
      (initialPreview && (initialPreview.conflicts.length > 0 || initialPreview.dryRun)),
    );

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
        const clean = sanitizeSyncSnapshotForExport(result.snapshot);
        setExportedSnapshot(clean);
        setSnapshotDraft(JSON.stringify(clean, null, 2));
        setCurrentRevision(clean.revision);
        onFeedback?.(`Снимок SAP экспортирован (rev. ${clean.revision}).`);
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
        const cleanSnapshot = sanitizeSyncSnapshotForExport(result.snapshot);
        setImportResult({ ...result, snapshot: cleanSnapshot });
        if (!dryRun) {
          setExportedSnapshot(cleanSnapshot);
          setSnapshotDraft(JSON.stringify(cleanSnapshot, null, 2));
          setCurrentRevision(result.revisionAfter);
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

  const summaryText = formattedDigest
    ? `JSON без секретов · ${formattedDigest}`
    : `JSON без секретов · rev. ${displayRevision}`;

  return (
    <div data-slot="sap-sync-section">
      <SapFoldedSettingsSection
        defaultOpen={initialExpanded}
        summary={summaryText}
        title="Перенос снимка настроек"
      >
        <div className="space-y-3" data-slot="sap-sync-panel">
          {syncError ? (
            <SapAlert onDismiss={() => setSyncError("")} title="Ошибка синхронизации" tone="danger">
              {syncError}
            </SapAlert>
          ) : null}

          <div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/60">
            <SapSettingsRow
              className="py-2.5"
              control={
                <SapSwitch
                  aria-label="Включать профили ландшафта"
                  checked={syncProfilesEnabled}
                  disabled={isDisabled}
                  onCheckedChange={setSyncProfilesEnabled}
                />
              }
              description={`Профили DEV / TEST / PROD (${profiles.length})`}
              title="Профили ландшафта"
            />
            <SapSettingsRow
              className="py-2.5"
              control={
                <SapSwitch
                  aria-label="Включать настройки проектов"
                  checked={includeProjectSettings}
                  disabled={isDisabled}
                  onCheckedChange={setIncludeProjectSettings}
                />
              }
              description="Привязки и правила репозиториев без служебных ключей."
              title="Настройки проектов"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-muted-foreground text-xs sm:px-4">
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
                pending={busy === "export"}
                pendingLabel="Экспорт…"
                size="xs"
                variant="outline"
              >
                <DownloadIcon aria-hidden className="size-3" />
                Экспортировать
              </SapButton>
              <SapButton
                disabled={isDisabled}
                onClick={() => handleImport(true)}
                pending={busy === "preview"}
                pendingLabel="Проверяем…"
                size="xs"
                variant="outline"
              >
                <EyeIcon aria-hidden className="size-3" />
                Предпросмотр
              </SapButton>
              <SapButton
                disabled={isDisabled}
                onClick={() => handleImport(false)}
                pending={busy === "apply"}
                pendingLabel="Применяем…"
                size="xs"
                variant="default"
              >
                <UploadIcon aria-hidden className="size-3" />
                Применить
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
            placeholder="Нажмите «Экспортировать» или вставьте JSON снимка с другой машины (без секретов)..."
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
      </SapFoldedSettingsSection>
    </div>
  );
}
