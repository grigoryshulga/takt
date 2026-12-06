import { SaveIcon, ServerIcon } from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAdeHealthResponse, SapSettingsSnapshot } from "../core/sapRpcTypes";
import { maxTimeoutSeconds } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard, SapCardHeader } from "../core/ui/SapCard";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { BridgeStatusCard } from "../operations/BridgeStatusCard";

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
        const next = await client.request("sap.settingsSetAgentMcp", { enabled });
        onSnapshot(next);
        onFeedback?.(enabled ? "MCP для агентов включён." : "MCP для агентов выключен.");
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
        const trimmedExecutable = executable.trim();
        const next = await client.request("sap.settingsSetAdapter", {
          revision: snapshot.revision,
          timeoutSeconds: Number(timeoutInput),
          ...(trimmedExecutable !== savedExecutable ? { executable: trimmedExecutable } : {}),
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
        await client.request("sap.settingsDetach", { workspaceId: activeWorkspaceId });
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
    <SapCard padding="sm">
      <SapCardHeader
        actions={
          <SapBadge variant={sidecar?.available ? "success" : "warning"}>
            {sidecar?.available ? "готов" : "нет бинарника"}
          </SapBadge>
        }
        subtitle="MCP для агентов, Go-адаптер и мост ZMCP_BRIDGE"
        title="Адаптер и мост SAP"
      />
      <div className="mt-2 flex min-w-0 flex-col gap-3">
        <SapSwitch
          checked={snapshot.agentMcp === true}
          description="Разрешает агентам вызывать SAP через MCP-инструменты в этом окружении."
          disabled={busy !== null}
          label="MCP для агентов"
          onCheckedChange={setAgentMcp}
        />

        <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/64 p-2">
          <span className="flex items-center gap-1 font-medium text-xs">
            <ServerIcon aria-hidden className="size-3.5 text-muted-foreground" />
            Go-адаптер sap-headless-mcp
          </span>
          <SapKeyValue
            dense
            items={[
              {
                label: "Статус",
                value: sidecar?.available ? "Найден" : "Не найден",
                tone: sidecar?.available ? "success" : "warning",
              },
              { label: "Путь", mono: true, value: sidecar?.executable ?? "-" },
            ]}
          />
          <SapField
            hint="Пустое значение использует путь по умолчанию."
            label="Путь к исполняемому файлу"
          >
            <SapInput
              aria-label="Путь к Go-адаптеру"
              disabled={busy !== null}
              onChange={(event) => setExecutable(event.currentTarget.value)}
              placeholder={sidecar?.executable ?? "/usr/local/bin/sap-headless-mcp"}
              value={executable}
            />
          </SapField>
          <SapField
            error={timeoutProblem}
            hint={`От 1 до ${maxTimeoutSeconds} секунд.`}
            label="Таймаут запросов SAP, с"
          >
            <SapInput
              aria-label="Таймаут запросов SAP"
              disabled={busy !== null}
              invalid={Boolean(timeoutProblem)}
              maxLength={3}
              onChange={(event) => setTimeoutInput(event.currentTarget.value)}
              value={timeoutInput}
            />
          </SapField>
          <div className="flex justify-end">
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
        </div>

        {activeWorkspaceId ? (
          <SapButton
            disabled={busy !== null}
            onClick={() => setDetachOpen(true)}
            size="sm"
            variant="destructive-outline"
          >
            Отвязать профиль от worktree…
          </SapButton>
        ) : null}

        {activeWorkspaceId ? (
          <BridgeStatusCard client={client} workspaceId={activeWorkspaceId} />
        ) : (
          <p className="text-muted-foreground text-2xs">
            Откройте worktree, чтобы проверить мост ZMCP_BRIDGE.
          </p>
        )}

        {error ? <SapAlert tone="danger">{error}</SapAlert> : null}
      </div>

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
    </SapCard>
  );
}
