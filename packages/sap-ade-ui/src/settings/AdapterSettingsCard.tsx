import { SaveIcon } from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAdeHealthResponse, SapSettingsSnapshot } from "../core/sapRpcTypes";
import { maxTimeoutSeconds } from "../core/models";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapInput } from "../core/ui/SapInput";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { BridgeStatusCard } from "../operations/BridgeStatusCard";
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
  readonly onSnapshot: (snapshot: SapSettingsSnapshot) => void;
  readonly onDetached?: (() => void) | undefined;
  readonly onFeedback?: ((message: string) => void) | undefined;
}

export function AdapterSettingsCard({
  client,
  snapshot,
  health,
  activeWorkspaceId,
  onSnapshot,
  onDetached,
  onFeedback,
}: AdapterSettingsCardProps) {
  const [timeoutInput, setTimeoutInput] = useState(String(snapshot.timeoutSeconds));
  const [executable, setExecutable] = useState(snapshot.adapterExecutable ?? "");
  const [busy, setBusy] = useState<"agent" | "adapter" | "detach" | null>(null);
  const [error, setError] = useState("");
  const [detachOpen, setDetachOpen] = useState(false);
  const timeoutProblem = adapterTimeoutError(timeoutInput);
  const savedExecutable = snapshot.adapterExecutable ?? "";
  const unchanged =
    timeoutInput === String(snapshot.timeoutSeconds) && executable === savedExecutable;
  const sidecar = health?.goSidecar;

  const setAgentMcp = (enabled: boolean) => {
    if (busy) return;
    setBusy("agent");
    setError("");
    void (async () => {
      try {
        const result = await client.request("sap.settingsSetAgentMcp", { enabled });
        onSnapshot({ ...snapshot, agentMcp: result.enabled });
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
        description="MCP для агентов, Go-адаптер и мост ZMCP_BRIDGE"
        title="Адаптер и мост SAP"
        titleAction={
          <SapBadge variant={sidecar?.available ? "success" : "warning"}>
            {sidecar?.available ? "готов" : "нет бинарника"}
          </SapBadge>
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
          description="Разрешает агентам вызывать SAP через MCP-инструменты в этом окружении."
          title="MCP для агентов"
        />

        <SapSettingsRow
          control={
            <div className="w-full @min-[32rem]/sap-settings-row:w-72">
              <SapInput
                aria-label="Путь к Go-адаптеру"
                className="font-mono"
                disabled={busy !== null}
                onChange={(event) => setExecutable(event.currentTarget.value)}
                placeholder={sidecar?.executable ?? "/usr/local/bin/sap-headless-mcp"}
                size="compact"
                value={executable}
              />
            </div>
          }
          description={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Пустое значение использует путь по умолчанию.</span>
              {sidecar?.executable ? (
                <span className="font-mono text-2xs">{sidecar.executable}</span>
              ) : null}
            </span>
          }
          title="Путь к исполняемому файлу"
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
                  loading={busy === "adapter"}
                  onClick={saveAdapter}
                  size="sm"
                  variant="default"
                >
                  <SaveIcon aria-hidden />
                  Сохранить адаптер
                </SapButton>
              </div>
              {timeoutProblem ? (
                <p className="text-destructive-foreground text-xs">{timeoutProblem}</p>
              ) : null}
            </div>
          }
          description={`От 1 до ${maxTimeoutSeconds} секунд.`}
          title="Таймаут запросов SAP"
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
                Отвязать профиль от worktree…
              </SapButton>
            }
            description="Отвязывает маршрут SAP, планы и подтверждения от активного worktree."
            title="Привязка активного worktree"
          />
        ) : (
          <SapSettingsRow
            description="Откройте worktree, чтобы проверить мост ZMCP_BRIDGE или отвязать профиль."
            title="Мост ZMCP_BRIDGE"
          />
        )}

        {error ? (
          <div className="px-3 py-3 sm:px-4">
            <SapAlert tone="danger">{error}</SapAlert>
          </div>
        ) : null}
      </SapSettingsSection>

      {activeWorkspaceId ? (
        <BridgeStatusCard client={client} workspaceId={activeWorkspaceId} />
      ) : null}

      <SapConfirmDialog
        busy={busy === "detach"}
        confirmLabel="Отвязать"
        description="Worktree потеряет маршрут SAP, планы и подтверждения этого профиля."
        onConfirm={detach}
        onOpenChange={setDetachOpen}
        open={detachOpen}
        title="Отвязать профиль SAP?"
        tone="danger"
      />
    </div>
  );
}
