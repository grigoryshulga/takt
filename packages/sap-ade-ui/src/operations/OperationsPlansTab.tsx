import { CheckCircle2Icon, GitCompareArrowsIcon, RefreshCwIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import {
  hasDeferredDiff,
  operationName,
  planDescription,
  planOutcomes,
  planTransport,
  readDiffDocument,
  type DiffSnapshotPayload,
  type Plan,
  type Profile,
  type RecoveryReview,
} from "../core/models";
import type { SapOperationsPreviewResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn } from "../core/ui/cn";
import { operationErrorMessage as errorMessage } from "./errorText";

interface DiffProof {
  readonly id: string;
  readonly token: string;
  readonly reviewDigest: string;
}

const storedProofs = new Map<string, DiffProof>();

function proofKey(workspaceId: string, planId: string): string {
  return `${workspaceId}:${planId}`;
}

export function payloadFromPreview(preview: SapOperationsPreviewResult): DiffSnapshotPayload {
  if (!preview.rawText) throw new Error("Предпросмотр не содержит сравнения.");
  const document = readDiffDocument(preview.rawText);
  return {
    ...document,
    rawText: preview.rawText,
    state: "confirmed",
    viewKind: "diff",
    ...(preview.token ? { token: preview.token } : {}),
    ...(preview.reviewDigest ? { reviewDigest: preview.reviewDigest } : {}),
  };
}

function PlanPreview({ preview }: { readonly preview: unknown }) {
  return (
    <SapCollapsible title="Предпросмотр">
      <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
        {JSON.stringify(preview, null, 2)}
      </pre>
    </SapCollapsible>
  );
}

export interface OperationsPlansTabProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly nav: SapLaneNavigation;
  readonly plans: readonly Plan[] | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly profile: Profile;
  readonly onRefresh: () => void;
}

export function OperationsPlansTab({
  client,
  workspaceId,
  nav,
  plans,
  loading,
  refreshing,
  profile,
  onRefresh,
}: OperationsPlansTabProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Plan | null>(null);
  const [proof, setProof] = useState<DiffProof | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [recoveryArgsFile, setRecoveryArgsFile] = useState("");
  const [recoveryReview, setRecoveryReview] = useState<RecoveryReview | null>(null);
  const [reconciled, setReconciled] = useState(false);

  const selected = useMemo(
    () => plans?.find((plan) => plan.id === selectedId) ?? null,
    [plans, selectedId],
  );
  const effectivePreview =
    preview && selected && preview.id === selected.id ? preview.preview : selected?.preview;
  const deferredDiff = hasDeferredDiff(effectivePreview);
  const reviewed = proof?.id === selected?.id;

  const run = (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    void action().finally(() => setBusy(false));
  };

  const loadPreview = () => {
    if (!selected) return;
    run(async () => {
      try {
        const result = await client.request(
          "sap.operations.preview",
          { id: selected.id, workspaceId },
          { timeoutMs: 120_000 },
        );
        setPreview(result.plan);
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось загрузить сравнение."));
      }
    });
  };

  const openDiff = () => {
    if (!selected) return;
    run(async () => {
      try {
        const result = await client.request(
          "sap.operations.diff",
          { id: selected.id, workspaceId },
          { timeoutMs: 120_000 },
        );
        const payload = payloadFromPreview(result);
        nav.openDiff(payload);
        if (result.token && result.reviewDigest) {
          const nextProof = {
            id: selected.id,
            reviewDigest: result.reviewDigest,
            token: result.token,
          };
          storedProofs.set(proofKey(workspaceId, selected.id), nextProof);
          setProof(nextProof);
        }
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось открыть Diff SAP."));
      }
    });
  };

  const confirm = () => {
    if (!selected || !proof || proof.id !== selected.id) return;
    run(async () => {
      try {
        const result = await client.request("sap.operations.confirm", {
          confirmed: true,
          id: selected.id,
          reviewDigest: proof.reviewDigest,
          token: proof.token,
          workspaceId,
        });
        storedProofs.delete(proofKey(workspaceId, selected.id));
        setProof(null);
        setMessage(`План SAP: ${planOutcomes[result.state].label}.`);
        onRefresh();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось подтвердить план."));
        onRefresh();
      }
    });
  };

  const dismiss = () => {
    if (!selected) return;
    run(async () => {
      try {
        const result = await client.request("sap.operations.dismiss", {
          confirmed: true,
          id: selected.id,
          workspaceId,
        });
        storedProofs.delete(proofKey(workspaceId, selected.id));
        setConfirmDismiss(false);
        setProof(null);
        setMessage(`План SAP: ${planOutcomes[result.state].label}.`);
        onRefresh();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось отклонить план."));
      }
    });
  };

  const prepareRemaining = () => {
    if (!selected) return;
    run(async () => {
      try {
        await client.request(
          "sap.operations.prepareRemaining",
          { id: selected.id, workspaceId },
          { timeoutMs: 120_000 },
        );
        setMessage("Оставшиеся шаги подготовлены.");
        onRefresh();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось подготовить оставшиеся шаги."));
      }
    });
  };

  const inspectUnknown = () => {
    if (!selected) return;
    run(async () => {
      try {
        setReconciled(false);
        const review = await client.request(
          "sap.operations.recovery.inspect",
          {
            id: selected.id,
            workspaceId,
            ...(recoveryArgsFile.trim() ? { argsFile: recoveryArgsFile.trim() } : {}),
          },
          { timeoutMs: 120_000 },
        );
        setRecoveryReview(review);
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось сверить операцию с SAP."));
      }
    });
  };

  const dismissUnknown = () => {
    if (!selected || !reconciled || !recoveryReview?.token) return;
    run(async () => {
      try {
        const result = await client.request("sap.operations.recovery.dismiss", {
          id: selected.id,
          reconciled: true,
          workspaceId,
        });
        setMessage(`Сверка завершена: ${planOutcomes[result.plan.state].label}.`);
        setRecoveryReview(null);
        setReconciled(false);
        setRecoveryArgsFile("");
        onRefresh();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось завершить сверку."));
      }
    });
  };

  if (loading) {
    return <SapEmptyState compact description="Загружаем планы изменений." title="Планы SAP" />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-border/64 border-b px-2 py-1.5">
        <span className="min-w-0 flex-1 font-medium text-xs">
          Планы изменений
          {plans?.length ? (
            <span className="ml-1 text-muted-foreground">{plans.length}</span>
          ) : null}
        </span>
        <SapTargetBadge profile={profile} />
        <SapButton disabled={refreshing} onClick={onRefresh} size="xs" variant="ghost">
          <RefreshCwIcon aria-hidden className={refreshing ? "animate-spin" : undefined} />
          Обновить
        </SapButton>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <ul className="w-56 shrink-0 overflow-y-auto border-border/64 border-r">
          {plans?.length === 0 ? (
            <li className="p-3 text-muted-foreground text-xs">Планов пока нет.</li>
          ) : (
            plans?.map((plan) => {
              const current = plan.id === selected?.id;
              return (
                <li key={plan.id}>
                  <button
                    aria-current={current ? "true" : undefined}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer flex-col gap-1 border-border/32 border-b px-2 py-1.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      current && "bg-accent",
                    )}
                    onClick={() => {
                      setSelectedId(plan.id);
                      setPreview(null);
                      setProof(storedProofs.get(proofKey(workspaceId, plan.id)) ?? null);
                      setError("");
                      setMessage("");
                      setConfirmDismiss(false);
                      setRecoveryReview(null);
                      setRecoveryArgsFile("");
                      setReconciled(false);
                    }}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="min-w-0 flex-1 truncate font-medium text-xs">
                        {operationName(plan.name)}
                      </span>
                      <SapBadge
                        size="sm"
                        variant={
                          planOutcomes[plan.state].tone === "danger"
                            ? "error"
                            : planOutcomes[plan.state].tone === "success"
                              ? "success"
                              : planOutcomes[plan.state].tone === "warning"
                                ? "warning"
                                : "outline"
                        }
                      >
                        {planOutcomes[plan.state].label}
                      </SapBadge>
                    </span>
                    <span className="min-w-0 truncate text-muted-foreground text-2xs">
                      {planDescription(plan)}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2">
          {error ? (
            <SapAlert title="Операция не выполнена" tone="danger">
              {error}
            </SapAlert>
          ) : null}
          {message ? <SapAlert tone="success">{message}</SapAlert> : null}
          {!selected ? (
            <SapEmptyState
              compact
              description="Выберите план в списке, чтобы проверить изменения и подтвердить запись."
              title="План не выбран"
            />
          ) : (
            <SapCard padding="sm">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="min-w-0 flex-1 truncate font-semibold text-sm">
                    {operationName(selected.name)}
                  </span>
                  <SapBadge
                    variant={
                      selected.state === "unknown"
                        ? "error"
                        : selected.state === "pending"
                          ? "warning"
                          : "outline"
                    }
                  >
                    {planOutcomes[selected.state].label}
                  </SapBadge>
                </div>
                <SapKeyValue
                  dense
                  items={[
                    { label: "Операция", mono: true, value: selected.name },
                    { label: "Запрос", mono: true, value: planTransport(selected) },
                    {
                      label: "Объекты",
                      value: selected.steps?.length
                        ? `${selected.steps.length} шагов`
                        : planDescription(selected),
                    },
                  ]}
                />
                {selected.state === "unknown" ? (
                  <SapAlert title="Результат требует проверки" tone="warning">
                    Проверьте объект и запрос в SAP перед повторной подготовкой плана.
                  </SapAlert>
                ) : null}
                {selected.error !== undefined ? (
                  <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
                    {typeof selected.error === "string"
                      ? selected.error
                      : JSON.stringify(selected.error, null, 2)}
                  </pre>
                ) : null}
                {deferredDiff && selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={loadPreview} size="sm" variant="outline">
                    Загрузить сравнение для проверки
                  </SapButton>
                ) : null}
                {selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={openDiff} size="sm" variant="outline">
                    <GitCompareArrowsIcon aria-hidden />
                    Diff SAP
                  </SapButton>
                ) : null}
                {selected.state === "pending" && !reviewed ? (
                  <p className="text-muted-foreground text-2xs">
                    Откройте Diff SAP, чтобы подтвердить план по проверенному снимку.
                  </p>
                ) : null}
                <PlanPreview preview={effectivePreview ?? selected.preview} />
                {selected.result !== undefined ? <PlanPreview preview={selected.result} /> : null}

                {selected.state === "pending" ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SapButton
                      disabled={busy || !reviewed}
                      loading={busy}
                      onClick={confirm}
                      size="sm"
                      variant="default"
                    >
                      <CheckCircle2Icon aria-hidden />
                      Подтвердить
                    </SapButton>
                    {confirmDismiss ? (
                      <>
                        <SapButton
                          disabled={busy}
                          onClick={dismiss}
                          size="sm"
                          variant="destructive"
                        >
                          Отклонить план
                        </SapButton>
                        <SapButton
                          onClick={() => setConfirmDismiss(false)}
                          size="sm"
                          variant="ghost"
                        >
                          Отмена
                        </SapButton>
                      </>
                    ) : (
                      <SapButton
                        disabled={busy}
                        onClick={() => setConfirmDismiss(true)}
                        size="sm"
                        variant="destructive-outline"
                      >
                        Отклонить…
                      </SapButton>
                    )}
                  </div>
                ) : null}

                {selected.state === "partial_stopped" && selected.canPrepareRemaining ? (
                  <SapButton disabled={busy} onClick={prepareRemaining} size="sm" variant="outline">
                    Подготовить оставшиеся ({selected.steps?.length ?? 0})
                  </SapButton>
                ) : null}

                {selected.state === "unknown" ? (
                  <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/32 p-2">
                    <p className="font-medium text-xs">Сверка с SAP и CTS</p>
                    {selected.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Путь к копии аргументов JSON"
                        disabled={busy}
                        onChange={(event) => {
                          setRecoveryArgsFile(event.currentTarget.value);
                          setRecoveryReview(null);
                          setReconciled(false);
                        }}
                        placeholder="Путь к копии аргументов JSON"
                        value={recoveryArgsFile}
                      />
                    ) : null}
                    <SapButton
                      disabled={
                        busy ||
                        Boolean(selected.recoveryArgsFileRequired && !recoveryArgsFile.trim())
                      }
                      onClick={inspectUnknown}
                      size="sm"
                      variant="outline"
                    >
                      Сверить с SAP и CTS
                    </SapButton>
                    {recoveryReview ? (
                      <>
                        <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
                          {JSON.stringify(
                            recoveryReview.comparison ?? recoveryReview.reads,
                            null,
                            2,
                          )}
                        </pre>
                        <SapCheckbox
                          checked={reconciled}
                          description="Подтверждает, что результат операции проверен в SAP и CTS."
                          disabled={busy || !recoveryReview.token}
                          label="Результат сверен в SAP и CTS"
                          onCheckedChange={setReconciled}
                        />
                        <SapButton
                          disabled={busy || !reconciled || !recoveryReview.token}
                          onClick={dismissUnknown}
                          size="sm"
                          variant="outline"
                        >
                          Завершить сверку
                        </SapButton>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </SapCard>
          )}
        </div>
      </div>
    </div>
  );
}
