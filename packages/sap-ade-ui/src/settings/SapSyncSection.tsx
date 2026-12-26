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
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapTextarea } from "../core/ui/SapInput";
import { SapTabs } from "../core/ui/SapTabs";
import { formatSyncDigest, sanitizeSyncSnapshotForExport } from "./sapSyncModel";
import {
  SapFoldedSettingsSection,
  SapSettingsRow,
  SapSettingsSection,
  settingsErrorMessage as messageOf,
} from "./SettingsLayout";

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
  readonly flat?: boolean | undefined;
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
  const clean = sanitizeSyncSnapshotForExport(snapshot);
  return includeProfiles ? clean : { ...clean, profiles: [] };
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

export function SapSyncSection({
  client,
  profiles,
  revision,
  protection,
  keyringAvailable = false,
  disabled = false,
  defaultOpen,
  flat = false,
  initialSyncSnapshot = null,
  initialPreview = null,
  initialError = "",
  onSynced,
  onFeedback,
}: SapSyncSectionProps) {
  const initClean = initialSyncSnapshot ? sanitizeSyncSnapshotForExport(initialSyncSnapshot) : null;
  const [syncProfiles, setSyncProfiles] = useState(true);
  const [includeProjects, setIncludeProjects] = useState(true);
  const [strategy, setStrategy] = useState<SapSyncMergeStrategy>("merge");
  const [busy, setBusy] = useState<"export" | "preview" | "apply" | null>(null);
  const [syncError, setSyncError] = useState(initialError);
  const [curRev, setCurRev] = useState(revision);
  const [exported, setExported] = useState<SapSyncSnapshot | null>(initClean);
  const [draft, setDraft] = useState(initClean ? JSON.stringify(initClean, null, 2) : "");
  const [importRes, setImportRes] = useState<SapSyncImportResult | null>(initialPreview);

  const isDisabled = disabled || busy !== null;
  const credProtected =
    protection?.protected === true || (protection === undefined && keyringAvailable);
  const credText = credProtected
    ? "Секреты изолированы в хранилище T3Code"
    : protection?.backend === "file-0600"
      ? "Файл 0600 · секреты не включаются в снимок"
      : "Секреты не включаются в снимок";
  const digest = formatSyncDigest(exported?.digest);
  const summaryText = digest
    ? `JSON без секретов · ${digest}`
    : `JSON без секретов · rev. ${Math.max(revision, curRev)}`;

  const parseDraft = (): SapSyncSnapshot | null => {
    const trimmed = draft.trim();
    if (!trimmed) {
      if (exported) return exported;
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

  const handleExport = () => {
    if (isDisabled) return;
    setBusy("export");
    setSyncError("");
    void client
      .request("sap.sync.exportSnapshot", {
        includeProjectSettings: includeProjects,
        includePolicies: true,
      })
      .then((res) => {
        const clean = sanitizeSyncSnapshotForExport(res.snapshot);
        setExported(clean);
        setDraft(JSON.stringify(clean, null, 2));
        setCurRev(clean.revision);
        onFeedback?.(`Снимок SAP экспортирован (rev. ${clean.revision}).`);
      })
      .catch((err) =>
        setSyncError(messageOf(err, "Не удалось экспортировать снимок настроек SAP.")),
      )
      .finally(() => setBusy(null));
  };

  const handleImport = (dryRun: boolean) => {
    if (isDisabled) return;
    const candidate = parseDraft();
    if (!candidate) return;
    setBusy(dryRun ? "preview" : "apply");
    setSyncError("");
    void client
      .request("sap.sync.importSnapshot", {
        snapshot: prepareSyncImportSnapshot(candidate, syncProfiles),
        strategy,
        dryRun,
      })
      .then((res) => {
        const clean = sanitizeSyncSnapshotForExport(res.snapshot);
        setImportRes({ ...res, snapshot: clean });
        if (!dryRun) {
          setExported(clean);
          setDraft(JSON.stringify(clean, null, 2));
          setCurRev(res.revisionAfter);
          onSynced?.();
          onFeedback?.(
            res.changed
              ? `Изменения применены (rev. ${res.revisionAfter}).`
              : "Изменений не требуется, настройки уже синхронизированы.",
          );
        }
      })
      .catch((err) =>
        setSyncError(
          messageOf(
            err,
            dryRun
              ? "Не удалось выполнить предпросмотр импорта."
              : "Не удалось применить снимок настроек SAP.",
          ),
        ),
      )
      .finally(() => setBusy(null));
  };

  const body = (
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
              checked={syncProfiles}
              disabled={isDisabled}
              onCheckedChange={setSyncProfiles}
            />
          }
          description={`Профили DEV / TEST / PRD (${profiles.length})`}
          title="Профили ландшафта"
        />
        <SapSettingsRow
          className="py-2.5"
          control={
            <SapSwitch
              aria-label="Включать настройки проектов"
              checked={includeProjects}
              disabled={isDisabled}
              onCheckedChange={setIncludeProjects}
            />
          }
          description="Привязки и правила репозиториев без служебных ключей."
          title="Настройки проектов"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-muted-foreground text-xs sm:px-4">
          <span data-slot="sap-sync-secret-status">{credText}</span>
          <LockIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              credProtected ? "text-success-foreground" : "text-warning-foreground",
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
            onClick={handleExport}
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

      <SapTextarea
        aria-label="JSON снимка синхронизации SAP"
        className="h-28 resize-y font-mono text-2xs"
        disabled={isDisabled}
        mono
        onChange={(e) => {
          setDraft(e.currentTarget.value);
          setSyncError("");
        }}
        placeholder="Нажмите «Экспортировать» или вставьте JSON снимка с другой машины (без секретов)..."
        value={draft}
      />

      {importRes ? (
        <div
          className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-2.5 text-xs"
          data-slot="sap-sync-import-summary"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              {importRes.dryRun ? "Предпросмотр (dry-run)" : "Результат импорта"}
            </span>
            <div className="flex flex-wrap items-center gap-2 font-mono text-2xs text-muted-foreground tabular-nums">
              <span>{`Применено: ${importRes.summary.appliedCount}`}</span>
              <span>{`Пропущено: ${importRes.summary.skippedCount}`}</span>
              <span
                className={
                  importRes.summary.conflictCount > 0
                    ? "font-medium text-warning-foreground"
                    : undefined
                }
              >
                {`Конфликты: ${importRes.summary.conflictCount}`}
              </span>
            </div>
          </div>
          {importRes.conflicts.length > 0 ? (
            <ul
              className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/60"
              data-slot="sap-sync-conflicts-list"
            >
              {importRes.conflicts.map((c) => (
                <li
                  className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-2xs"
                  key={`${c.scope}:${c.id}:${c.field ?? ""}:${c.resolution}:${c.reason ?? ""}`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-muted px-1 py-0.5 font-medium text-foreground">
                      {SCOPE_LABELS[c.scope] ?? c.scope}
                    </span>
                    <span className="font-mono text-foreground">{c.id}</span>
                    {c.field ? (
                      <span className="font-mono text-muted-foreground">{`.${c.field}`}</span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {RESOLUTION_LABELS[c.resolution]}
                    </span>
                    {c.reason ? <span className="font-mono">{`(${c.reason})`}</span> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <div data-slot="sap-sync-section">
      {flat ? (
        <SapSettingsSection description={summaryText} title="Перенос снимка настроек">
          <div className="px-3 py-4 sm:px-4">{body}</div>
        </SapSettingsSection>
      ) : (
        <SapFoldedSettingsSection
          defaultOpen={
            defaultOpen ??
            Boolean(
              initialError ||
              (initialPreview && (initialPreview.conflicts.length > 0 || initialPreview.dryRun)),
            )
          }
          summary={summaryText}
          title="Перенос снимка настроек"
        >
          {body}
        </SapFoldedSettingsSection>
      )}
    </div>
  );
}
