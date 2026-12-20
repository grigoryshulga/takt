import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsArchitectureGetResult,
  SapSettingsArchitectureSaveResult,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapTextarea } from "../core/ui/SapInput";
import { SapModal } from "../core/ui/SapModal";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { architecturePathForProfile } from "./atcGatePolicy";
import { settingsErrorMessage } from "./settingsError";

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

export function validateArchitectureRulesJson(content: string): string | null {
  if (content.trim().length === 0) {
    return "Содержимое JSON пустое.";
  }
  try {
    JSON.parse(content);
    return null;
  } catch (cause) {
    const rawMessage =
      cause instanceof Error && cause.message ? cause.message : "Некорректный JSON.";
    const lineColumn = /line (\d+) column (\d+)/iu.exec(rawMessage);
    if (lineColumn) {
      return `Строка ${lineColumn[1]}, колонка ${lineColumn[2]}: ${rawMessage}`;
    }
    const position = /position (\d+)/iu.exec(rawMessage);
    if (position) {
      const offset = Number(position[1]);
      const before = content.slice(0, offset);
      const lines = before.split(/\r\n|\r|\n/u);
      const line = lines.length;
      const column = (lines.at(-1)?.length ?? 0) + 1;
      return `Строка ${line}, колонка ${column}: ${rawMessage}`;
    }
    return rawMessage;
  }
}

function architectureRulesEditorLabel(displayPath: string): string {
  const normalized = displayPath.replace(/[\\/]+$/u, "");
  const baseName = normalized.split(/[\\/]/u).at(-1)?.trim();
  return baseName
    ? `Редактор архитектурных правил SAP (${baseName})`
    : "Редактор архитектурных правил SAP";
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
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);
  const showLoadingSkeleton = useDelayedLoading(loading);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the profile-level architecture rules file from the SAP RPC service
  useEffect(() => {
    if (!hasProfile) return;
    const controller = new AbortController();
    const customPath = architecturePathForProfile(path);
    void client
      .request(
        "sap.settingsArchitectureGet",
        { profileId, ...(customPath ? { path: customPath } : {}) },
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
        setLoadError(
          settingsErrorMessage(cause, "Не удалось загрузить архитектурные правила профиля."),
        );
        setLoading(false);
      });
    return () => controller.abort();
  }, [client, hasProfile, path, profileId]);

  const dirty = draft !== baseline;
  const showingEmpty = data !== null && !data.exists && (!templateOpen || draft.length === 0);
  const displayPath = data?.path?.trim() || path?.trim() || "";
  const localValidationError =
    data !== null && !showingEmpty ? validateArchitectureRulesJson(draft) : null;
  const editorLabel = architectureRulesEditorLabel(displayPath);

  const handleCreateTemplate = () => {
    if (!data) return;
    setDraft(data.template);
    setBaseline("");
    setTemplateOpen(true);
    setSaveError(null);
    setSavedNotice(false);
  };

  const saveAction = useAsyncAction(async () => {
    if (!data || !dirty) return;
    setSaveError(null);
    setSavedNotice(false);
    try {
      const result = await client.request("sap.settingsArchitectureSave", {
        profileId,
        path: data.path,
        content: draft,
        expectedDigest: data.digest ?? "",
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
      setSaveError(
        settingsErrorMessage(cause, "Не удалось сохранить архитектурные правила профиля."),
      );
      throw cause;
    }
  });
  const saving = saveAction.pending;

  const requestClose = () => {
    if (saving) return;
    if (dirty) {
      setConfirmCloseOpen(true);
      return;
    }
    onClose();
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) requestClose();
  };

  return (
    <>
      <SapModal
        footer={
          <>
            <SapButton disabled={saving} onClick={requestClose} size="sm" variant="outline">
              {dirty ? "Отмена" : "Закрыть"}
            </SapButton>
            <SapButton
              data-slot="sap-architecture-rules-save"
              disabled={
                loading ||
                Boolean(loadError) ||
                !data ||
                !dirty ||
                saving ||
                Boolean(localValidationError)
              }
              onClick={() => void saveAction.run()}
              pending={saving}
              pendingLabel="Сохраняем…"
              size="sm"
              variant="default"
            >
              Сохранить
            </SapButton>
          </>
        }
        closeDisabled={saving}
        maxWidth="lg"
        onOpenChange={handleOpenChange}
        open
        subtitle={
          displayPath ? (
            <SapTooltip className="max-w-md break-all font-mono" label={displayPath} side="bottom">
              <span className="block truncate font-mono">{displayPath}</span>
            </SapTooltip>
          ) : undefined
        }
        title="Архитектурные правила"
      >
        <div className="flex min-w-0 flex-col gap-3" data-slot="sap-architecture-rules-modal">
          {showLoadingSkeleton ? (
            <SapSkeleton className="h-52" label="Загружаем архитектурные правила" shape="card" />
          ) : loading ? null : loadError ? (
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
                    aria-label={editorLabel}
                    className="min-h-56 resize-y font-mono text-xs leading-5"
                    data-slot="sap-architecture-rules-editor"
                    disabled={saving}
                    invalid={Boolean(localValidationError)}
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
                  {dirty && localValidationError ? (
                    <div data-slot="sap-architecture-rules-validation-error">
                      <SapAlert size="compact" title="Некорректный JSON" tone="danger">
                        {localValidationError}
                      </SapAlert>
                    </div>
                  ) : null}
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
                    action={
                      <SapButton onClick={onRetry} size="xs" variant="outline">
                        Перезагрузить
                      </SapButton>
                    }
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
      <SapConfirmDialog
        busy={saving}
        cancelLabel="Продолжить редактирование"
        confirmLabel="Закрыть без сохранения"
        description="Несохранённые изменения архитектурных правил будут потеряны."
        onConfirm={() => {
          setConfirmCloseOpen(false);
          onClose();
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setConfirmCloseOpen(false);
        }}
        open={confirmCloseOpen}
        title="Закрыть без сохранения?"
        tone="danger"
      />
    </>
  );
}
