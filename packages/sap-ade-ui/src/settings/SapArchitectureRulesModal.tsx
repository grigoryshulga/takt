import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsArchitectureGetResult,
  SapSettingsArchitectureSaveResult,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapTextarea } from "../core/ui/SapInput";
import { SapModal } from "../core/ui/SapModal";
import { SapSkeleton } from "../core/ui/SapSkeleton";

export interface SapArchitectureRulesModalProps {
  readonly open: boolean;
  readonly client: Pick<SapApiClient, "request">;
  readonly profileId: string;
  readonly path?: string | undefined;
  readonly onClose: () => void;
  readonly onSaved?: ((result: SapSettingsArchitectureSaveResult) => void) | undefined;
}

interface SapArchitectureRulesModalBodyProps {
  readonly client: Pick<SapApiClient, "request">;
  readonly profileId: string;
  readonly path?: string | undefined;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onSaved?: ((result: SapSettingsArchitectureSaveResult) => void) | undefined;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function trimmedPath(path: string | undefined): string | undefined {
  const normalized = path?.trim();
  return normalized ? normalized : undefined;
}

export function SapArchitectureRulesModal({
  open,
  client,
  profileId,
  path,
  onClose,
  onSaved,
}: SapArchitectureRulesModalProps) {
  const [reloadKey, setReloadKey] = useState(0);

  if (!open) return null;

  return (
    <SapArchitectureRulesModalBody
      client={client}
      key={`${profileId}\0${path ?? ""}\0${reloadKey}`}
      onClose={onClose}
      onRetry={() => setReloadKey((value) => value + 1)}
      onSaved={onSaved}
      path={path}
      profileId={profileId}
    />
  );
}

function SapArchitectureRulesModalBody({
  client,
  profileId,
  path,
  onClose,
  onRetry,
  onSaved,
}: SapArchitectureRulesModalBodyProps) {
  const hasProfile = profileId.trim().length > 0;
  const [loading, setLoading] = useState(hasProfile);
  const [loadError, setLoadError] = useState<string | null>(
    hasProfile ? null : "Не выбран профиль SAP.",
  );
  const [data, setData] = useState<SapSettingsArchitectureGetResult | null>(null);
  const [draft, setDraft] = useState("");
  const [baseline, setBaseline] = useState("");
  const [templateOpen, setTemplateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the profile-level architecture rules file from the SAP RPC service
  useEffect(() => {
    if (!hasProfile) return;
    const controller = new AbortController();
    const effectivePath = trimmedPath(path);
    void client
      .request(
        "sap.settingsArchitectureGet",
        { profileId, ...(effectivePath ? { path: effectivePath } : {}) },
        {
          signal: controller.signal,
          caller: { surface: "settings", contributionId: "sap" },
        },
      )
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        const initialContent = result.exists ? result.content : "";
        setDraft(initialContent);
        setBaseline(initialContent);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(errorMessage(cause, "Не удалось загрузить архитектурные правила профиля."));
        setLoading(false);
      });
    return () => controller.abort();
  }, [client, hasProfile, path, profileId]);

  const dirty = draft !== baseline;
  const showingEmpty = data !== null && !data.exists && !templateOpen;
  const displayPath = data?.path?.trim() || trimmedPath(path) || "";

  const handleCreateTemplate = () => {
    if (!data) return;
    setDraft(data.template);
    setBaseline("");
    setTemplateOpen(true);
    setSaveError(null);
    setSavedNotice(false);
  };

  const handleSave = async () => {
    if (!data || !dirty || saving) return;
    const requestPath = trimmedPath(data.path) ?? trimmedPath(path);
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    try {
      const result = await client.request("sap.settingsArchitectureSave", {
        profileId,
        ...(requestPath ? { path: requestPath } : {}),
        content: draft,
      });
      setData((current) =>
        current
          ? {
              ...current,
              path: result.path,
              exists: true,
              content: result.content,
              digest: result.digest,
              parseError: undefined,
            }
          : current,
      );
      setDraft(result.content);
      setBaseline(result.content);
      setTemplateOpen(false);
      setSavedNotice(true);
      onSaved?.(result);
    } catch (cause) {
      setSaveError(errorMessage(cause, "Не удалось сохранить архитектурные правила профиля."));
    } finally {
      setSaving(false);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !saving) onClose();
  };

  return (
    <SapModal
      footer={
        <>
          <SapButton disabled={saving} onClick={onClose} size="sm" variant="outline">
            {dirty ? "Отмена" : "Закрыть"}
          </SapButton>
          <SapButton
            data-slot="sap-architecture-rules-save"
            disabled={loading || Boolean(loadError) || !data || !dirty || saving}
            onClick={() => void handleSave()}
            pending={saving}
            pendingLabel="Сохраняем…"
            size="sm"
            variant="default"
          >
            Сохранить
          </SapButton>
        </>
      }
      maxWidth="lg"
      onOpenChange={handleOpenChange}
      open
      subtitle={
        displayPath ? <span className="break-all font-mono">{displayPath}</span> : undefined
      }
      title="Архитектурные правила"
    >
      <div className="flex min-w-0 flex-col gap-3" data-slot="sap-architecture-rules-modal">
        {loading ? (
          <SapSkeleton className="h-52" label="Загружаем архитектурные правила" shape="card" />
        ) : loadError ? (
          <div data-slot="sap-architecture-rules-error">
            <SapAlert
              action={
                <SapButton disabled={!hasProfile} onClick={onRetry} size="xs" variant="outline">
                  Повторить
                </SapButton>
              }
              size="compact"
              title="Не удалось открыть файл правил"
              tone="danger"
            >
              {loadError}
            </SapAlert>
          </div>
        ) : data ? (
          <>
            {showingEmpty ? (
              <div
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-muted/20 p-4"
                data-slot="sap-architecture-rules-empty"
              >
                <p className="font-medium text-foreground text-sm">Файл ещё не создан</p>
                <p className="break-all font-mono text-muted-foreground text-xs">{displayPath}</p>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  Создайте файл из минимального шаблона или введите правила вручную после создания
                  шаблона.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <SapButton onClick={handleCreateTemplate} size="xs" variant="default">
                    Создать шаблон
                  </SapButton>
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 flex-col gap-2">
                {data.parseError ? (
                  <SapAlert size="compact" title="Файл содержит ошибку разбора" tone="warning">
                    <span className="break-words">{data.parseError}</span>
                    <span className="mt-1 block text-muted-foreground">
                      Можно исправить содержимое и сохранить файл заново.
                    </span>
                  </SapAlert>
                ) : null}
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span className="min-w-0 break-all font-mono">{displayPath}</span>
                  {!data.exists ? <span>Новый файл</span> : null}
                </div>
                <SapTextarea
                  aria-label="Архитектурные правила sap-architecture.json"
                  className="min-h-56 resize-y font-mono text-xs leading-5"
                  data-slot="sap-architecture-rules-editor"
                  disabled={saving}
                  mono
                  onChange={(event) => {
                    setDraft(event.currentTarget.value);
                    setSaveError(null);
                    setSavedNotice(false);
                  }}
                  rows={16}
                  spellCheck={false}
                  value={draft}
                />
              </div>
            )}
            {savedNotice ? (
              <SapAlert size="compact" tone="success">
                Правила сохранены
              </SapAlert>
            ) : null}
            {saveError ? (
              <div data-slot="sap-architecture-rules-error">
                <SapAlert
                  onDismiss={() => setSaveError(null)}
                  size="compact"
                  title="Не удалось сохранить правила"
                  tone="danger"
                >
                  {saveError}
                </SapAlert>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </SapModal>
  );
}
