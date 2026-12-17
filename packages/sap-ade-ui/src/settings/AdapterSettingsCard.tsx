import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAdeHealthResponse, SapSettingsSnapshot } from "../core/sapRpcTypes";
import { maxTimeoutSeconds } from "../core/models";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapInput } from "../core/ui/SapInput";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { BridgeStatusCard } from "../operations/BridgeStatusCard";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldsMap, SapSettingFieldKey } from "./sapSyncModel";
import { SapSettingsRow, SapSettingsSection } from "./SettingsLayout";

function adapterTimeoutError(value: string): string | undefined {
  if (!/^\d+$/u.test(value.trim())) {
    return `Введите целое число от 1 до ${maxTimeoutSeconds}.`;
  }
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > maxTimeoutSeconds) {
    return `Введите целое число от 1 до ${maxTimeoutSeconds}.`;
  }
  return undefined;
}

export function validAdapterTimeout(value: string): boolean {
  return adapterTimeoutError(value) === undefined;
}

export interface AdapterSettingsCardProps {
  readonly client: SapApiClient;
  readonly snapshot: SapSettingsSnapshot;
  readonly health: SapAdeHealthResponse | null;
  readonly activeWorkspaceId?: string | null | undefined;
  readonly mixedFields?: SapMixedFieldsMap | undefined;
  readonly mixedBusyField?: SapSettingFieldKey | null | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onAgentMcpChanged?: ((enabled: boolean) => Promise<void> | void) | undefined;
  readonly onTimeoutChanged?: ((timeoutSeconds: number) => Promise<void> | void) | undefined;
  readonly onSnapshot: (snapshot: SapSettingsSnapshot) => void;
  readonly onDetached?: (() => void) | undefined;
  readonly onFeedback?: ((message: string) => void) | undefined;
}

export function AdapterSettingsCard({
  client,
  snapshot,
  health,
  activeWorkspaceId,
  mixedFields,
  mixedBusyField = null,
  onApplyMixedToAll,
  onResetMixed,
  onSelectScopeEnvironment,
  onAgentMcpChanged,
  onTimeoutChanged,
  onSnapshot,
  onDetached,
  onFeedback,
}: AdapterSettingsCardProps) {
  const [timeoutInput, setTimeoutInput] = useState(String(snapshot.timeoutSeconds));
  const [busy, setBusy] = useState<"agent" | "adapter" | "detach" | null>(null);
  const errorBanner = useScopedBanner(activeWorkspaceId ?? "");
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const [detachOpen, setDetachOpen] = useState(false);
  const timeoutProblem = adapterTimeoutError(timeoutInput);
  const unchanged = timeoutInput === String(snapshot.timeoutSeconds);
  const sidecar = health?.goSidecar;

  const setAgentMcp = (enabled: boolean) => {
    if (busy) return;
    setBusy("agent");
    setError("");
    void (async () => {
      try {
        const result = await client.request("sap.settingsSetAgentMcp", { enabled });
        onSnapshot({ ...snapshot, agentMcp: result.enabled });
        await onAgentMcpChanged?.(result.enabled);
        onFeedback?.(result.enabled ? "MCP для агентов включён." : "MCP для агентов выключен.");
      } catch (failure) {
        setError(
          failure instanceof Error ? failure.message : "Не удалось изменить MCP для агентов.",
        );
      } finally {
        setBusy(null);
      }
    })();
  };

  const saveAdapter = () => {
    if (busy || timeoutProblem) return;
    setBusy("adapter");
    setError("");
    void (async () => {
      try {
        const next = await client.request("sap.settingsSetAdapter", {
          revision: snapshot.revision,
          timeoutSeconds: Number(timeoutInput),
        });
        onSnapshot(next);
        setTimeoutInput(String(next.timeoutSeconds));
        await onTimeoutChanged?.(next.timeoutSeconds);
        onFeedback?.("Настройки адаптера сохранены.");
      } catch (failure) {
        setError(
          failure instanceof Error ? failure.message : "Не удалось сохранить настройки адаптера.",
        );
      } finally {
        setBusy(null);
      }
    })();
  };

  const detach = () => {
    if (!activeWorkspaceId || busy) return;
    setBusy("detach");
    setError("");
    void (async () => {
      try {
        let profileId =
          useSapStore.getState().byWorkspaceId[activeWorkspaceId]?.workspace?.profile.id;
        if (!profileId) {
          const context = await client.request("sap.context", { workspaceId: activeWorkspaceId });
          if (context && typeof context === "object") {
            if ("profile" in context && context.profile && typeof context.profile.id === "string") {
              profileId = context.profile.id;
            } else if (
              "workspace" in context &&
              context.workspace &&
              typeof context.workspace.profile?.id === "string"
            ) {
              profileId = context.workspace.profile.id;
            }
          }
        }
        if (!profileId) {
          setError("Активный worktree не привязан к профилю SAP.");
          return;
        }
        await client.request("sap.settingsDetach", {
          confirmed: true,
          profileId,
          workspaceId: activeWorkspaceId,
        });
        setDetachOpen(false);
        onDetached?.();
        onFeedback?.("Профиль отвязан от worktree.");
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Не удалось отвязать профиль.");
      } finally {
        setBusy(null);
      }
    })();
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <SapSettingsSection
        title="Адаптер"
        titleAction={
          sidecar && !sidecar.available ? (
            <SapBadge variant="warning">нет бинарника</SapBadge>
          ) : undefined
        }
      >
        <SapSettingsRow
          control={
            <SapSwitch
              checked={snapshot.agentMcp === true}
              disabled={busy !== null}
              onCheckedChange={setAgentMcp}
            />
          }
          title="MCP для агентов"
          titleAction={
            <SapMixedIndicator
              busy={busy !== null || mixedBusyField === "agentMcp"}
              mixed={mixedFields?.agentMcp}
              onApplyToAll={onApplyMixedToAll}
              onResetDifferences={onResetMixed}
              onSelectEnvironment={onSelectScopeEnvironment}
            />
          }
        />

        <SapSettingsRow
          control={
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2">
                <SapInput
                  aria-label="Таймаут запросов SAP"
                  className="w-20 font-mono tabular-nums"
                  disabled={busy !== null}
                  invalid={Boolean(timeoutProblem)}
                  maxLength={3}
                  onChange={(event) => setTimeoutInput(event.currentTarget.value)}
                  size="compact"
                  value={timeoutInput}
                />
                <SapButton
                  disabled={busy !== null || Boolean(timeoutProblem) || unchanged}
                  onClick={saveAdapter}
                  pending={busy === "adapter"}
                  pendingLabel="Сохраняем…"
                  size="sm"
                  variant="default"
                >
                  Сохранить
                </SapButton>
              </div>
              {timeoutProblem ? (
                <p className="text-destructive-foreground text-xs">{timeoutProblem}</p>
              ) : null}
            </div>
          }
          description={`1–${maxTimeoutSeconds} с`}
          title="Таймаут запросов SAP"
          titleAction={
            <SapMixedIndicator
              busy={busy !== null || mixedBusyField === "timeoutSeconds"}
              mixed={mixedFields?.timeoutSeconds}
              onApplyToAll={onApplyMixedToAll}
              onResetDifferences={onResetMixed}
              onSelectEnvironment={onSelectScopeEnvironment}
            />
          }
        />

        {activeWorkspaceId ? (
          <SapSettingsRow
            control={
              <SapButton
                disabled={busy !== null}
                onClick={() => setDetachOpen(true)}
                size="sm"
                variant="destructive-outline"
              >
                Отвязать от worktree…
              </SapButton>
            }
            title="Привязка worktree"
          />
        ) : null}

        {error ? (
          <div className="px-3 py-3 sm:px-4">
            <SapAlert onDismiss={errorBanner.clear} tone="danger">
              {error}
            </SapAlert>
          </div>
        ) : null}
      </SapSettingsSection>

      {activeWorkspaceId ? (
        <BridgeStatusCard client={client} workspaceId={activeWorkspaceId} />
      ) : null}

      <SapConfirmDialog
        busy={busy === "detach"}
        confirmLabel="Отвязать"
        description="Worktree потеряет маршрут SAP, планы и публикации этого профиля."
        onConfirm={detach}
        onOpenChange={setDetachOpen}
        open={detachOpen}
        title="Отвязать профиль SAP?"
        tone="danger"
      />
    </div>
  );
}
