import { CheckCircle2Icon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { AgentReview, Plan, RecoveryReview, TargetProfile, Workspace } from "../core/models";
import {
  destructiveImpact,
  planOutcomes,
  proposalSummary,
  relativeTimeRu,
  splitOperationPayload,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapPublishPreview, SapRpcMethodMap } from "../core/sapRpcTypes";
import { AgentReviewCard } from "./AgentReviewCard";
import { BatchApprovalCard } from "./BatchApprovalCard";
import { MrApprovalCard } from "./MrApprovalCard";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  asDiffPayload,
  errorText,
  operationConfirmGate,
  operationTarget,
  operationTransport,
  payloadFromRawText,
  proofOf,
  publishGate,
  type ApprovalProof,
} from "./worktreeHelpers";

export interface WorktreeApprovalsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
}

interface AgentPrepared {
  readonly preview: SapPublishPreview;
  readonly diffOpened: boolean;
}

const unresolved = (plan: Plan): boolean =>
  plan.state === "pending" ||
  plan.state === "submitted" ||
  plan.state === "unknown" ||
  plan.state === "partial_stopped";

export function WorktreeApprovalsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeApprovalsTabProps) {
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [orphans, setOrphans] = useState<ReadonlySet<string>>(new Set());
  const [proofs, setProofs] = useState<Record<string, ApprovalProof>>({});
  const [inspections, setInspections] = useState<Record<string, RecoveryReview>>({});
  const [checkedId, setCheckedId] = useState("");
  const [rejecting, setRejecting] = useState("");
  const [busyId, setBusyId] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [agentPrepared, setAgentPrepared] = useState<Record<string, AgentPrepared>>({});
  const [agentTransport, setAgentTransport] = useState<Record<string, string>>({});
  const [agentRejecting, setAgentRejecting] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const action = useWorktreeAction();
  const setActionError = action.setError;

  const load = useCallback(async () => {
    setError("");
    try {
      const [local, recovery] = await Promise.allSettled([
        client.request("sap.operations.list", { workspaceId }),
        client.request("sap.operations.recovery.list", { workspaceId }),
      ]);
      const next: Plan[] = [];
      const orphanIds = new Set<string>();
      if (local.status === "fulfilled") {
        next.push(...local.value.plans.filter(unresolved));
      } else {
        setError(errorText(local.reason, "Не удалось прочитать планы операций."));
      }
      if (recovery.status === "fulfilled") {
        for (const plan of recovery.value.plans) {
          if (!plan.orphaned || !unresolved(plan)) continue;
          next.push(plan);
          orphanIds.add(plan.id);
        }
      } else {
        setActionError(errorText(recovery.reason, "Не удалось прочитать журнал восстановления."));
      }
      setPlans(next);
      setOrphans(orphanIds);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [client, setActionError, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads operation plans and the recovery journal from the RPC service
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void load();
  }, [load]);

  const act = async (id: string, task: () => Promise<string | undefined>) => {
    setBusyId(id);
    setError("");
    setNotice("");
    try {
      const message = await task();
      if (message) setNotice(message);
    } catch (cause) {
      setError(errorText(cause));
      await load();
    } finally {
      setBusyId("");
    }
  };

  const openPlanDiff = (plan: Plan) =>
    act(plan.id, async () => {
      const result = await client.request("sap.operations.diff", {
        workspaceId,
        id: plan.id,
      });
      if (!result.token || !result.reviewDigest) return "Нет токена сравнения.";
      const payload = payloadFromRawText(result.rawText ?? "");
      if (!payload) return "Снимок сравнения недоступен.";
      setProofs((current) => ({
        ...current,
        [plan.id]: { token: result.token ?? "", reviewDigest: result.reviewDigest ?? "" },
      }));
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const confirmPlan = (plan: Plan) =>
    act(plan.id, async () => {
      const proof = proofs[plan.id];
      const gate = operationConfirmGate(plan, proof ?? null);
      if (!gate.canConfirm || !proof) return gate.reason;
      const result = await client.request("sap.operations.confirm", {
        workspaceId,
        id: plan.id,
        token: proof.token,
        reviewDigest: proof.reviewDigest,
        confirmed: true,
      });
      setRejecting("");
      await load();
      return result.state === "confirmed"
        ? result.plan.kind === "batch"
          ? "Пакетная загрузка подтверждена в SAP."
          : "Операция подтверждена в SAP."
        : result.state === "partial_stopped"
          ? "Загрузка остановлена перед ошибкой. Подготовьте оставшиеся объекты."
          : result.state === "unknown"
            ? "Итог загрузки неизвестен. Сверьте шаг с SAP и CTS."
            : `Состояние: ${result.state}.`;
    });

  const dismissPlan = (plan: Plan) =>
    act(plan.id, async () => {
      setRejecting("");
      if (orphans.has(plan.id)) {
        await client.request("sap.operations.recovery.discard", {
          workspaceId,
          id: plan.id,
        });
      } else {
        await client.request("sap.operations.dismiss", {
          workspaceId,
          id: plan.id,
          confirmed: true,
        });
      }
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return "План отклонён.";
    });

  const prepareRemaining = (plan: Plan) =>
    act(plan.id, async () => {
      const result = await client.request("sap.operations.prepareRemaining", {
        workspaceId,
        id: plan.id,
      });
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return `Подготовлен новый план для оставшихся объектов (${result.plan.steps.length}).`;
    });

  const closeBatch = (plan: Plan) =>
    act(plan.id, async () => {
      await client.request("sap.operations.dismiss", {
        workspaceId,
        id: plan.id,
        confirmed: true,
      });
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return "Пакетная загрузка закрыта.";
    });

  const inspectPlan = (plan: Plan) =>
    act(plan.id, async () => {
      const result = await client.request("sap.operations.recovery.inspect", {
        workspaceId,
        id: plan.id,
      });
      setInspections((current) => ({ ...current, [plan.id]: result }));
      setCheckedId("");
      return "Данные сверки прочитаны.";
    });

  const resolvePlan = (plan: Plan) =>
    act(plan.id, async () => {
      const review = inspections[plan.id];
      if (!review?.token || checkedId !== plan.id) return "Подтвердите результат сверки.";
      await client.request("sap.operations.recovery.dismiss", {
        workspaceId,
        id: plan.id,
        reconciled: true,
      });
      setInspections((current) => {
        const next = { ...current };
        delete next[plan.id];
        return next;
      });
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return "Сверка завершена.";
    });

  const dismissAgent = (id: string) =>
    act(id, async () => {
      await client.request("sap.agent.dismiss", { workspaceId, id });
      setAgentRejecting("");
      await nav.refreshShellMetrics();
      await load();
      return "Предложение агента отклонено.";
    });

  const createAgentTransport = (id: string, text: string, packageName: string) =>
    act(id, async () => {
      const result = await client.request("sap.createTransport", {
        workspaceId,
        text,
        packageName,
      });
      await client.request("sap.agent.dismiss", { workspaceId, id });
      await nav.refreshShellMetrics();
      await data.refreshTransports();
      await load();
      return result.number
        ? `Запрос ${result.number} создан и привязан.`
        : "Запрос создан и привязан.";
    });

  const defaultAgentTransport = (reviewTransport: string | null | undefined): string => {
    const modifiable = (data.transports ?? []).filter((transport) => transport.status === "D");
    if (reviewTransport && modifiable.some((transport) => transport.number === reviewTransport)) {
      return reviewTransport;
    }
    return modifiable[0]?.number ?? "";
  };

  const prepareAgentReview = (id: string) =>
    act(id, async () => {
      const review = (workspace.agentRequests ?? []).find(
        (request): request is AgentReview => request.id === id && request.kind === "review",
      );
      const chosen = agentTransport[id] ?? defaultAgentTransport(review?.transport);
      const params: SapRpcMethodMap["sap.agent.prepareReview"]["input"] & {
        transport?: string;
      } = {
        workspaceId,
        id,
        ...(chosen ? { transport: chosen } : {}),
      };
      const preview = await client.request("sap.agent.prepareReview", params);
      const snapshot = await client.request("sap.agent.reviewDiff", { workspaceId, id });
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      setAgentPrepared((current) => ({
        ...current,
        [id]: { preview, diffOpened: true },
      }));
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const openAgentDiff = (id: string) =>
    act(id, async () => {
      const prepared = agentPrepared[id];
      if (!prepared) return "Сначала подготовьте проверку.";
      const snapshot = await client.request("sap.agent.reviewDiff", { workspaceId, id });
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      setAgentPrepared((current) => ({
        ...current,
        [id]: { ...prepared, diffOpened: true },
      }));
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const submitAgentReview = (id: string) =>
    act(id, async () => {
      const prepared = agentPrepared[id];
      if (!prepared) return "Сначала подготовьте проверку.";
      const gate = publishGate(proofOf(prepared.preview), prepared.diffOpened, false);
      if (!gate.canSubmit) return gate.reason;
      const result = await client.request("sap.agent.submitReview", {
        workspaceId,
        id,
        reviewDigest: prepared.preview.reviewDigest,
        confirmed: true,
      });
      await nav.refreshShellMetrics();
      await load();
      return result.message ?? "Изменение метода подтверждено в SAP.";
    });

  const reconcileAgentReview = (id: string) =>
    act(id, async () => {
      const result = await client.request("sap.agent.reconcileReview", {
        workspaceId,
        id,
      });
      await nav.refreshShellMetrics();
      await load();
      return result.message ?? "Результат сверен с SAP и CTS.";
    });

  const query = filter.trim().toLocaleLowerCase();
  const profile: TargetProfile = workspace.profile;
  const requests = workspace.agentRequests ?? [];
  const transports = data.transports ?? [];
  const visible = (plans ?? []).filter((plan) => {
    if (closed.has(plan.id)) return false;
    if (!query) return true;
    const { title, description } = proposalSummary(plan);
    const target = operationTarget(plan);
    return [title ?? "", description ?? "", plan.name, target.name, operationTransport(plan)]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query);
  });
  const transportProposal = requests.find((request) => request.kind === "transport");
  const reviewProposal = requests.find((request) => request.kind === "review");
  const prepared = reviewProposal ? agentPrepared[reviewProposal.id] : undefined;
  const reviewProof = prepared ? proofOf(prepared.preview) : null;
  const reviewGate = publishGate(reviewProof, prepared?.diffOpened === true, Boolean(busyId));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto scrollbar-gutter-both p-2">
      {error ? (
        <SapAlert
          action={
            <SapIconButton
              icon={RefreshCwIcon}
              label="Обновить подтверждения"
              onClick={() => void load()}
              size="icon-sm"
            />
          }
          title="Подтверждения SAP"
          tone="danger"
        >
          {error}
        </SapAlert>
      ) : null}
      {action.error ? (
        <SapAlert title="Действие не выполнено" tone="warning">
          {action.error}
        </SapAlert>
      ) : null}
      {notice ? <SapAlert tone="success">{notice}</SapAlert> : null}
      {busyId ? <SapSkeleton className="h-6" label="Выполняем действие SAP" /> : null}

      {transportProposal ? (
        <MrApprovalCard
          actions={
            <>
              <SapButton
                disabled={Boolean(busyId)}
                onClick={() =>
                  setAgentRejecting(
                    agentRejecting === transportProposal.id ? "" : transportProposal.id,
                  )
                }
                size="xs"
                variant="destructive-outline"
              >
                Отклонить
              </SapButton>
              <SapButton
                disabled={Boolean(busyId)}
                onClick={() =>
                  void createAgentTransport(
                    transportProposal.id,
                    transportProposal.text,
                    transportProposal.packageName,
                  )
                }
                size="xs"
              >
                Создать и привязать
              </SapButton>
            </>
          }
          description={
            transportProposal.packageName
              ? `Пакет ${transportProposal.packageName}`
              : "Агент предлагает создать транспортный запрос."
          }
          meta={[{ label: "Описание", value: transportProposal.text }]}
          profile={profile}
          showTarget
          title="Запрос предложен агентом"
        >
          {agentRejecting === transportProposal.id ? (
            <SapAlert title="Отклонить предложение?" tone="warning">
              <div className="flex justify-end gap-1">
                <SapButton onClick={() => setAgentRejecting("")} size="xs" variant="ghost">
                  Отмена
                </SapButton>
                <SapButton
                  disabled={Boolean(busyId)}
                  onClick={() => void dismissAgent(transportProposal.id)}
                  size="xs"
                  variant="destructive"
                >
                  Отклонить предложение
                </SapButton>
              </div>
            </SapAlert>
          ) : null}
        </MrApprovalCard>
      ) : null}

      {reviewProposal ? (
        <AgentReviewCard
          canSubmit={reviewGate.canSubmit}
          chosenTransport={
            agentTransport[reviewProposal.id] ?? defaultAgentTransport(reviewProposal.transport)
          }
          onCancelReject={() => setAgentRejecting("")}
          onChooseTransport={(number) =>
            setAgentTransport((current) => ({ ...current, [reviewProposal.id]: number }))
          }
          onDismiss={() => {
            if (agentRejecting !== reviewProposal.id) setAgentRejecting(reviewProposal.id);
            else void dismissAgent(reviewProposal.id);
          }}
          onOpenDiff={() => void openAgentDiff(reviewProposal.id)}
          onPrepare={() => void prepareAgentReview(reviewProposal.id)}
          onReconcile={() => void reconcileAgentReview(reviewProposal.id)}
          onSubmit={() => void submitAgentReview(reviewProposal.id)}
          pending={Boolean(busyId)}
          prepared={Boolean(prepared)}
          profile={profile}
          reason={reviewGate.reason}
          rejecting={agentRejecting === reviewProposal.id}
          review={reviewProposal}
          transports={transports.filter((transport) => transport.status === "D")}
        />
      ) : null}

      {plans === null ? (
        <SapSkeleton className="h-12" label="Загружаем подтверждения" />
      ) : visible.length === 0 && !transportProposal && !reviewProposal && !error ? (
        <SapEmptyState
          compact
          description="Новые планы операций и предложения агентов появятся здесь."
          icon={CheckCircle2Icon}
          title="Нет ожидающих подтверждений"
        />
      ) : (
        visible.map((plan) => {
          if (plan.kind === "batch") {
            return (
              <BatchApprovalCard
                busy={busyId === plan.id}
                checked={checkedId === plan.id}
                inspection={inspections[plan.id] ?? null}
                key={plan.id}
                onCancelReject={() => setRejecting("")}
                onCheckedChange={(checked) => setCheckedId(checked ? plan.id : "")}
                onCloseBatch={() => void closeBatch(plan)}
                onConfirm={() => void confirmPlan(plan)}
                onDiff={() => void openPlanDiff(plan)}
                onInspect={() => void inspectPlan(plan)}
                onPrepareRemaining={() => void prepareRemaining(plan)}
                onReject={() => void dismissPlan(plan)}
                onResolve={() => void resolvePlan(plan)}
                plan={plan}
                profile={profile}
                proof={proofs[plan.id] ?? null}
                rejecting={rejecting === plan.id}
              />
            );
          }
          const proof = proofs[plan.id] ?? null;
          const gate = operationConfirmGate(plan, proof);
          const removed = splitOperationPayload(plan.preview).removedColumns;
          const impact = destructiveImpact(plan);
          const target = operationTarget(plan);
          const summary = proposalSummary(plan);
          const transport = operationTransport(plan);
          const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
          const inspection = inspections[plan.id];
          return (
            <MrApprovalCard
              key={plan.id}
              actions={
                rejecting === plan.id ? (
                  <>
                    <SapButton
                      disabled={busyId === plan.id}
                      onClick={() => void dismissPlan(plan)}
                      size="xs"
                      variant="destructive"
                    >
                      Отклонить план
                    </SapButton>
                    <SapButton onClick={() => setRejecting("")} size="xs" variant="ghost">
                      Отмена
                    </SapButton>
                  </>
                ) : plan.state === "pending" ? (
                  <>
                    <SapButton
                      disabled={busyId === plan.id}
                      onClick={() => setRejecting(plan.id)}
                      size="xs"
                      variant="destructive-outline"
                    >
                      Отклонить
                    </SapButton>
                    <SapButton
                      disabled={busyId === plan.id}
                      onClick={() => void openPlanDiff(plan)}
                      size="xs"
                      variant="outline"
                    >
                      Diff
                    </SapButton>
                    <SapButton
                      disabled={busyId === plan.id || !gate.canConfirm}
                      onClick={() => void confirmPlan(plan)}
                      size="xs"
                    >
                      Подтвердить
                    </SapButton>
                  </>
                ) : plan.state === "unknown" ? (
                  <SapButton
                    disabled={busyId === plan.id}
                    onClick={() => void inspectPlan(plan)}
                    size="xs"
                    variant="outline"
                  >
                    Сверить с SAP и CTS
                  </SapButton>
                ) : (
                  <SapBadgeState label={planOutcomes[plan.state].label} />
                )
              }
              description={summary.description}
              meta={[
                ...(target.name ? [{ label: "Объект", value: target.name }] : []),
                ...(transport ? [{ label: "Запрос", value: transport, mono: true }] : []),
                ...(Number.isFinite(createdAt)
                  ? [{ label: "Создано", value: relativeTimeRu(createdAt) }]
                  : []),
              ]}
              planName={plan.name}
              profile={profile}
              showTarget
              state={plan.state}
              stats={plan.diffStats}
              title={summary.title ?? plan.name}
            >
              {removed.length ? (
                <SapAlert title="Удаление столбцов может привести к потере данных" tone="danger">
                  {removed.join(", ")}
                </SapAlert>
              ) : null}
              {impact.destructive ? (
                <SapAlert title="Удаление объекта SAP" tone="danger">
                  <div className="flex flex-col gap-0.5">
                    {impact.whereUsed ? <span>Использование в SAP: {impact.whereUsed}</span> : null}
                    {impact.tableHasRows ? <span>В таблице есть данные.</span> : null}
                    {impact.tableUnverified ? (
                      <span>Данные таблицы не удалось проверить.</span>
                    ) : null}
                  </div>
                </SapAlert>
              ) : null}
              {plan.state === "unknown" ? (
                <>
                  {inspection?.token ? (
                    <>
                      <pre className="max-h-40 overflow-auto scrollbar-gutter-both rounded-md bg-code p-2 font-mono text-2xs">
                        {(inspection.comparison
                          ? JSON.stringify(inspection.comparison, null, 2)
                          : JSON.stringify(inspection.reads, null, 2)
                        ).slice(0, 6000)}
                      </pre>
                      <SapCheckbox
                        checked={checkedId === plan.id}
                        label="Результат сверен в SAP и CTS"
                        onCheckedChange={(checked) => setCheckedId(checked ? plan.id : "")}
                      />
                      <div className="flex justify-end">
                        <SapButton
                          disabled={busyId === plan.id || checkedId !== plan.id}
                          onClick={() => void resolvePlan(plan)}
                          size="xs"
                        >
                          Завершить сверку
                        </SapButton>
                      </div>
                    </>
                  ) : inspection ? (
                    <SapAlert tone="warning">
                      Сверка не завершена. Проверьте результаты чтения.
                    </SapAlert>
                  ) : null}
                </>
              ) : null}
              {plan.state === "pending" && !gate.canConfirm ? (
                <p className="text-2xs text-warning-foreground">{gate.reason}</p>
              ) : null}
            </MrApprovalCard>
          );
        })
      )}
    </div>
  );
}

function SapBadgeState({ label }: { label: string }) {
  return <span className="text-2xs text-muted-foreground">{label}</span>;
}
