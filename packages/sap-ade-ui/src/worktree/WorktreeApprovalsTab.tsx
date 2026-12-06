import { CheckCircle2Icon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type {
  AgentReview,
  Plan,
  RecoveryPlan,
  RecoveryReview,
  TargetProfile,
  Workspace,
} from "../core/models";
import {
  destructiveImpact,
  planOutcomes,
  proposalSummary,
  relativeTimeRu,
  splitOperationPayload,
} from "../core/models";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapPublishPreview, SapRpcMethodMap } from "../core/sapRpcTypes";
import { AgentReviewCard } from "./AgentReviewCard";
import { BatchApprovalCard } from "./BatchApprovalCard";
import { MrApprovalCard } from "./MrApprovalCard";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  asDiffPayload,
  argsFileMissing,
  errorText,
  isUncertainFailure,
  isUncertainState,
  operationConfirmGate,
  operationTarget,
  operationTransport,
  payloadFromRawText,
  proofFromPayload,
  proofFromSnapshot,
  proofOf,
  publishGate,
  uncertainOutcomeMessage,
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
  readonly proof: ApprovalProof | null;
}

const isRecoveryPlan = (plan: Plan): plan is RecoveryPlan => "routeProven" in plan;

const unresolved = (plan: Plan): boolean =>
  plan.state === "pending" ||
  plan.state === "submitted" ||
  plan.state === "unknown" ||
  plan.state === "partial_stopped";

type ConfirmTarget =
  | { readonly kind: "plan"; readonly id: string }
  | { readonly kind: "agent"; readonly id: string }
  | null;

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
  const [routeProven, setRouteProven] = useState<Readonly<Record<string, boolean>>>({});
  const [proofs, setProofs] = useState<Record<string, ApprovalProof>>({});
  const [inspections, setInspections] = useState<Record<string, RecoveryReview>>({});
  const [argsFiles, setArgsFiles] = useState<Record<string, string>>({});
  const [checkedId, setCheckedId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [agentPrepared, setAgentPrepared] = useState<Record<string, AgentPrepared>>({});
  const [agentTransport, setAgentTransport] = useState<Record<string, string>>({});
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState("");
  const [uncertainPlans, setUncertainPlans] = useState<ReadonlySet<string>>(new Set());
  const plansRef = useRef<readonly Plan[]>([]);
  const orphansRef = useRef<ReadonlySet<string>>(new Set());
  const mounted = useRef(true);
  const controllerRef = useRef<AbortController | null>(null);
  const loadAbort = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the unmount guard and aborts in-flight SAP writes
  useEffect(
    () => () => {
      mounted.current = false;
      controllerRef.current?.abort();
      loadAbort.current?.abort();
    },
    [],
  );

  const load = useCallback(async () => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const [local, recovery] = await Promise.allSettled([
      client.request("sap.operations.list", { workspaceId }, { signal: controller.signal }),
      client.request(
        "sap.operations.recovery.list",
        { workspaceId },
        { signal: controller.signal },
      ),
    ]);
    if (controller.signal.aborted) return;
    const previous = plansRef.current;
    const previousOrphans = orphansRef.current;
    const localPlans =
      local.status === "fulfilled"
        ? local.value.plans.filter(unresolved)
        : previous.filter((plan) => !previousOrphans.has(plan.id));
    const orphanPlans: readonly RecoveryPlan[] =
      recovery.status === "fulfilled"
        ? recovery.value.plans.filter((plan) => plan.orphaned && unresolved(plan))
        : previous.filter((plan) => previousOrphans.has(plan.id)).filter(isRecoveryPlan);
    if (local.status === "rejected") {
      setError(errorText(local.reason, "Не удалось прочитать планы операций."));
    } else if (recovery.status === "rejected") {
      setError(errorText(recovery.reason, "Не удалось прочитать журнал восстановления."));
    }
    const orphanIds = new Set(orphanPlans.map((plan) => plan.id));
    const proven: Record<string, boolean> = {};
    for (const plan of orphanPlans) proven[plan.id] = plan.routeProven;
    plansRef.current = [...localPlans, ...orphanPlans];
    orphansRef.current = orphanIds;
    setPlans(plansRef.current);
    setOrphans(orphanIds);
    setRouteProven(proven);
  }, [client, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps operation plans in step with the shell store updated by SAP events
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void load();
  }, [load]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads plans when the SAP operations event updates the store slice
  useEffect(
    () =>
      useSapStore.subscribe((state, previous) => {
        const before = selectWorkspaceSlice(previous, workspaceId);
        const after = selectWorkspaceSlice(state, workspaceId);
        if (
          before?.unresolvedPlans === after?.unresolvedPlans &&
          before?.orphanedRecoveryPlans === after?.orphanedRecoveryPlans
        ) {
          return;
        }
        void load();
      }),
    [load, workspaceId],
  );

  const clearEvidence = (id: string) => {
    setProofs((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setAgentPrepared((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const act = async (
    id: string,
    task: (signal: AbortSignal, isCurrent: () => boolean) => Promise<string | undefined>,
    options?: { readonly uncertain?: (() => void) | undefined } | undefined,
  ) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const isCurrent = () =>
      mounted.current && !controller.signal.aborted && controllerRef.current === controller;
    setBusyId(id);
    setError("");
    setNotice("");
    setUncertain("");
    try {
      const message = await task(controller.signal, isCurrent);
      if (isCurrent() && message) setNotice(message);
    } catch (cause) {
      if (!isCurrent()) return;
      if (isUncertainFailure(cause)) {
        clearEvidence(id);
        options?.uncertain?.();
        setUncertain(uncertainOutcomeMessage);
        await nav.refreshShellMetrics();
        await load();
      } else {
        setError(errorText(cause));
        await load();
      }
    } finally {
      if (isCurrent()) setBusyId("");
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  const openPlanDiff = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      if (orphans.has(plan.id)) return "План принадлежит удалённому worktree.";
      const result = await client.request(
        "sap.operations.diff",
        { workspaceId, id: plan.id },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = payloadFromRawText(result.rawText ?? "");
      if (!payload) return "Снимок сравнения недоступен.";
      const nextProof = proofFromPayload(payload);
      if (nextProof) {
        setProofs((current) => ({ ...current, [plan.id]: nextProof }));
      }
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const confirmPlan = (plan: Plan) =>
    act(
      plan.id,
      async (signal, isCurrent) => {
        if (orphans.has(plan.id)) return "План принадлежит удалённому worktree.";
        const proof = proofs[plan.id];
        const gate = operationConfirmGate(plan, proof ?? null);
        if (!gate.canConfirm || !proof) return gate.reason;
        const result = await client.request(
          "sap.operations.confirm",
          {
            workspaceId,
            id: plan.id,
            token: proof.token,
            reviewDigest: proof.reviewDigest,
            confirmed: true,
          },
          { signal },
        );
        if (!isCurrent()) return;
        clearEvidence(plan.id);
        await nav.refreshShellMetrics();
        await load();
        if (result.state === "confirmed") {
          return result.plan.kind === "batch"
            ? "Пакетная загрузка подтверждена в SAP."
            : "Операция подтверждена в SAP.";
        }
        if (result.state === "partial_stopped") {
          return "Загрузка остановлена перед ошибкой. Подготовьте оставшиеся объекты.";
        }
        if (result.state === "unknown" || result.state === "submitted") {
          setUncertainPlans((current) => new Set([...current, plan.id]));
          setUncertain(uncertainOutcomeMessage);
          return uncertainOutcomeMessage;
        }
        return `Состояние: ${result.state}.`;
      },
      {
        uncertain: () => {
          setUncertainPlans((current) => new Set([...current, plan.id]));
          setProofs((current) => {
            const next = { ...current };
            delete next[plan.id];
            return next;
          });
        },
      },
    );

  const dismissPlan = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      setConfirmTarget(null);
      if (orphans.has(plan.id) && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      if (orphans.has(plan.id)) {
        await client.request(
          "sap.operations.recovery.discard",
          { workspaceId, id: plan.id },
          { signal },
        );
      } else {
        await client.request(
          "sap.operations.dismiss",
          { workspaceId, id: plan.id, confirmed: true },
          { signal },
        );
      }
      if (!isCurrent()) return;
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return "План отклонён.";
    });

  const prepareRemaining = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const result = await client.request(
        "sap.operations.prepareRemaining",
        { workspaceId, id: plan.id },
        { signal },
      );
      if (!isCurrent()) return;
      setClosed((current) => new Set([...current, plan.id]));
      await load();
      return `Подготовлен новый план для оставшихся объектов (${result.plan.steps.length}).`;
    });

  const inspectPlan = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const argsFile = (argsFiles[plan.id] ?? "").trim();
      if (orphans.has(plan.id) && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      if (plan.recoveryArgsFileRequired && !argsFile) {
        return "Укажите путь к копии аргументов JSON.";
      }
      const result = await client.request(
        "sap.operations.recovery.inspect",
        { workspaceId, id: plan.id, ...(argsFile ? { argsFile } : {}) },
        { signal },
      );
      if (!isCurrent()) return;
      setInspections((current) => ({ ...current, [plan.id]: result }));
      setCheckedId("");
      return "Данные сверки прочитаны.";
    });

  const resolvePlan = (plan: Plan) =>
    act(plan.id, async (signal, isCurrent) => {
      const review = inspections[plan.id];
      if (!review?.token || checkedId !== plan.id) return "Подтвердите результат сверки.";
      if (orphans.has(plan.id) && routeProven[plan.id] !== true) {
        return "Выберите исходный профиль SAP для подтверждения шлюза.";
      }
      await client.request(
        "sap.operations.recovery.dismiss",
        { workspaceId, id: plan.id, reconciled: true },
        { signal },
      );
      if (!isCurrent()) return;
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
    act(id, async (signal, isCurrent) => {
      setConfirmTarget(null);
      await client.request("sap.agent.dismiss", { workspaceId, id }, { signal });
      if (!isCurrent()) return;
      setAgentPrepared((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await nav.refreshShellMetrics();
      await load();
      return "Предложение агента отклонено.";
    });

  const createAgentTransport = (id: string, text: string, packageName: string) =>
    act(id, async (signal, isCurrent) => {
      try {
        const result = await client.request(
          "sap.createTransport",
          { workspaceId, text, packageName },
          { signal },
        );
        if (!isCurrent()) return;
        await client.request("sap.agent.dismiss", { workspaceId, id }, { signal });
        if (!isCurrent()) return;
        await nav.refreshShellMetrics();
        await data.refreshTransports();
        await load();
        return result.number
          ? `Запрос ${result.number} создан и привязан.`
          : "Запрос создан и привязан.";
      } finally {
        await nav.refreshShellMetrics();
      }
    });

  const bindTransportCreation = () =>
    act("transport-creation", async (signal, isCurrent) => {
      const number = workspace.transportCreation?.number;
      if (!number) return "Привяжите запрос по номеру на вкладке «Запросы».";
      await client.request("sap.bindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      await data.refreshTransports();
      return `Запрос ${number} привязан.`;
    });

  const resetTransportCreation = () =>
    act("transport-creation", async (signal, isCurrent) => {
      setConfirmTarget(null);
      await client.request("sap.resetTransportCreation", { workspaceId }, { signal });
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      return "Незавершённое создание запроса сброшено.";
    });

  const defaultAgentTransport = (reviewTransport: string | null | undefined): string => {
    const modifiable = (data.transports ?? []).filter((transport) => transport.status === "D");
    if (reviewTransport && modifiable.some((transport) => transport.number === reviewTransport)) {
      return reviewTransport;
    }
    return modifiable[0]?.number ?? "";
  };

  const prepareAgentReview = (id: string) =>
    act(id, async (signal, isCurrent) => {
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
      setAgentPrepared((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      const preview = await client.request("sap.agent.prepareReview", params, { signal });
      const snapshot = await client.request(
        "sap.agent.reviewDiff",
        { workspaceId, id },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      setAgentPrepared((current) => ({
        ...current,
        [id]: {
          preview,
          diffOpened: true,
          proof: proofFromSnapshot(snapshot) ?? proofOf(preview),
        },
      }));
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const openAgentDiff = (id: string) =>
    act(id, async (signal, isCurrent) => {
      const prepared = agentPrepared[id];
      if (!prepared) return "Сначала подготовьте проверку.";
      const snapshot = await client.request(
        "sap.agent.reviewDiff",
        { workspaceId, id },
        { signal },
      );
      if (!isCurrent()) return;
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      setAgentPrepared((current) => ({
        ...current,
        [id]: {
          ...prepared,
          diffOpened: true,
          proof: proofFromSnapshot(snapshot) ?? prepared.proof,
        },
      }));
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    });

  const submitAgentReview = (id: string) =>
    act(
      id,
      async (signal, isCurrent) => {
        const prepared = agentPrepared[id];
        if (!prepared) return "Сначала подготовьте проверку.";
        const gate = publishGate(prepared.proof, prepared.diffOpened, false);
        if (!gate.canSubmit) return gate.reason;
        try {
          const result = await client.request(
            "sap.agent.submitReview",
            {
              workspaceId,
              id,
              reviewDigest: prepared.preview.reviewDigest,
              confirmed: true,
            },
            { signal },
          );
          if (!isCurrent()) return;
          setAgentPrepared((current) => {
            const next = { ...current };
            delete next[id];
            return next;
          });
          await nav.refreshShellMetrics();
          await load();
          if (isUncertainState(result.state) && result.state !== "confirmed") {
            setUncertain(uncertainOutcomeMessage);
          }
          return result.message ?? "Изменение метода подтверждено в SAP.";
        } finally {
          await nav.refreshShellMetrics();
        }
      },
      {
        uncertain: () => {
          setAgentPrepared((current) => {
            const next = { ...current };
            delete next[id];
            return next;
          });
        },
      },
    );

  const reconcileAgentReview = (id: string) =>
    act(id, async (signal, isCurrent) => {
      const result = await client.request(
        "sap.agent.reconcileReview",
        { workspaceId, id },
        { signal },
      );
      if (!isCurrent()) return;
      setAgentPrepared((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await nav.refreshShellMetrics();
      await load();
      return result.message ?? "Результат сверен с SAP и CTS.";
    });

  const reconcileUncertain = () => {
    const pending = [...uncertainPlans];
    const plan = (plans ?? []).find((candidate) => pending.includes(candidate.id));
    if (plan) {
      void inspectPlan(plan);
      return;
    }
    if (reviewProposal) {
      void reconcileAgentReview(reviewProposal.id);
      return;
    }
    void load();
  };

  const query = filter.trim().toLocaleLowerCase();
  const profile: TargetProfile = workspace.profile;
  const requests = workspace.agentRequests ?? [];
  const transports = data.transports ?? [];
  const attempt = workspace.transportCreation;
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
  const transportProposal = attempt
    ? undefined
    : requests.find((request) => request.kind === "transport");
  const reviewProposal = requests.find((request) => request.kind === "review");
  const prepared = reviewProposal ? agentPrepared[reviewProposal.id] : undefined;
  const reviewGate = publishGate(
    prepared?.proof ?? null,
    prepared?.diffOpened === true,
    Boolean(busyId),
  );
  const confirmPlanTarget =
    confirmTarget?.kind === "plan"
      ? (plans ?? []).find((plan) => plan.id === confirmTarget.id)
      : undefined;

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
      {uncertain ? (
        <SapAlert
          action={
            <SapButton disabled={Boolean(busyId)} onClick={reconcileUncertain} size="xs">
              Сверить
            </SapButton>
          }
          title="Требуется сверка"
          tone="danger"
        >
          {uncertain}
        </SapAlert>
      ) : null}
      {notice ? <SapAlert tone="success">{notice}</SapAlert> : null}
      {busyId ? <SapSkeleton className="h-6" label="Выполняем действие SAP" /> : null}

      {attempt ? (
        <SapAlert title="Создание приостановлено до проверки SAP" tone="warning">
          <div className="flex flex-col gap-1">
            <span>
              {attempt.number
                ? `Проверьте запрос ${attempt.number} в SAP.`
                : `Найдите в SAP запрос с описанием «${attempt.text}». Если он появился, привяжите его по номеру.`}
            </span>
            <div className="flex flex-wrap items-center justify-end gap-1">
              <SapButton
                disabled={Boolean(busyId)}
                onClick={() => setConfirmTarget({ id: "transport-creation", kind: "agent" })}
                size="xs"
                variant="ghost"
              >
                Запрос не найден…
              </SapButton>
              {attempt.number ? (
                <SapButton
                  disabled={Boolean(busyId)}
                  onClick={() => void bindTransportCreation()}
                  size="xs"
                >
                  Сверить с SAP и CTS
                </SapButton>
              ) : (
                <SapButton
                  disabled={Boolean(busyId)}
                  onClick={() => nav.openWorktreeTab("transports")}
                  size="xs"
                >
                  Привязать найденный запрос
                </SapButton>
              )}
            </div>
          </div>
        </SapAlert>
      ) : null}

      {transportProposal ? (
        <MrApprovalCard
          actions={
            <>
              <SapButton
                disabled={Boolean(busyId)}
                onClick={() => setConfirmTarget({ id: transportProposal.id, kind: "agent" })}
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
        />
      ) : null}

      {reviewProposal ? (
        <AgentReviewCard
          canSubmit={reviewGate.canSubmit}
          chosenTransport={
            agentTransport[reviewProposal.id] ?? defaultAgentTransport(reviewProposal.transport)
          }
          onCancelReject={() => setConfirmTarget(null)}
          onChooseTransport={(number) =>
            setAgentTransport((current) => ({ ...current, [reviewProposal.id]: number }))
          }
          onDismiss={() => setConfirmTarget({ id: reviewProposal.id, kind: "agent" })}
          onOpenDiff={() => void openAgentDiff(reviewProposal.id)}
          onPrepare={() => void prepareAgentReview(reviewProposal.id)}
          onReconcile={() => void reconcileAgentReview(reviewProposal.id)}
          onSubmit={() => void submitAgentReview(reviewProposal.id)}
          pending={Boolean(busyId)}
          prepared={Boolean(prepared)}
          profile={profile}
          reason={reviewGate.reason}
          rejecting={false}
          review={reviewProposal}
          transports={transports.filter((transport) => transport.status === "D")}
        />
      ) : null}

      {plans === null ? (
        <SapSkeleton className="h-12" label="Загружаем подтверждения" />
      ) : visible.length === 0 && !transportProposal && !reviewProposal && !attempt && !error ? (
        <SapEmptyState
          compact
          description="Новые планы операций и предложения агентов появятся здесь."
          icon={CheckCircle2Icon}
          title="Нет ожидающих подтверждений"
        />
      ) : (
        visible.map((plan) => {
          const orphaned = orphans.has(plan.id);
          const proven = orphaned ? routeProven[plan.id] === true : true;
          if (plan.kind === "batch") {
            return (
              <BatchApprovalCard
                argsFile={argsFiles[plan.id] ?? ""}
                busy={busyId === plan.id}
                checked={checkedId === plan.id}
                inspection={inspections[plan.id] ?? null}
                key={plan.id}
                onArgsFileChange={(value) =>
                  setArgsFiles((current) => ({ ...current, [plan.id]: value }))
                }
                onCheckedChange={(checked) => setCheckedId(checked ? plan.id : "")}
                onCloseBatch={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
                onConfirm={() => void confirmPlan(plan)}
                onDiff={() => void openPlanDiff(plan)}
                onInspect={() => void inspectPlan(plan)}
                onPrepareRemaining={() => void prepareRemaining(plan)}
                onResolve={() => void resolvePlan(plan)}
                onStartReject={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
                orphaned={orphaned}
                plan={plan}
                profile={profile}
                proof={proofs[plan.id] ?? null}
                routeProven={proven}
                uncertain={uncertainPlans.has(plan.id)}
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
          const argsFile = argsFiles[plan.id] ?? "";
          const argsMissing = argsFileMissing(plan, argsFile);
          return (
            <MrApprovalCard
              key={plan.id}
              actions={
                orphaned ? (
                  proven ? (
                    <SapButton
                      disabled={busyId === plan.id}
                      onClick={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
                      size="xs"
                      variant="destructive-outline"
                    >
                      Отклонить план
                    </SapButton>
                  ) : null
                ) : plan.state === "pending" && !uncertainPlans.has(plan.id) ? (
                  <>
                    <SapButton
                      disabled={busyId === plan.id}
                      onClick={() => setConfirmTarget({ id: plan.id, kind: "plan" })}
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
                ) : plan.state === "unknown" || uncertainPlans.has(plan.id) ? null : (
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
              orphaned={orphaned}
              orphanedWorkspaceId={plan.scope?.workspaceId}
              planName={plan.name}
              profile={profile}
              routeProven={proven}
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
              {(plan.state === "unknown" || uncertainPlans.has(plan.id)) &&
              (!orphaned || proven) ? (
                <>
                  {plan.recoveryArgsFileRequired ? (
                    <SapInput
                      aria-label="Путь к копии аргументов JSON"
                      disabled={busyId === plan.id}
                      onChange={(event) =>
                        setArgsFiles((current) => ({
                          ...current,
                          [plan.id]: event.currentTarget.value,
                        }))
                      }
                      placeholder="Путь к JSON внутри worktree"
                      value={argsFile}
                    />
                  ) : null}
                  <SapButton
                    disabled={busyId === plan.id || argsMissing}
                    onClick={() => void inspectPlan(plan)}
                    size="xs"
                    variant="outline"
                  >
                    Сверить с SAP и CTS
                  </SapButton>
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
              {plan.state === "pending" && !uncertainPlans.has(plan.id) && !gate.canConfirm ? (
                <p className="text-2xs text-warning-foreground">{gate.reason}</p>
              ) : null}
            </MrApprovalCard>
          );
        })
      )}

      <SapConfirmDialog
        busy={Boolean(busyId)}
        confirmLabel={
          confirmTarget?.id === "transport-creation" ? "Подтвердить отсутствие" : "Отклонить"
        }
        description={
          confirmTarget?.id === "transport-creation"
            ? "Незавершённое создание запроса будет сброшено. Убедитесь, что запрос отсутствует в SAP."
            : confirmTarget?.kind === "agent"
              ? "Предложение агента будет снято из inbox. Изменения в SAP не отправляются."
              : "План будет отклонён без изменений в SAP."
        }
        onConfirm={() => {
          if (!confirmTarget) return;
          if (confirmTarget.id === "transport-creation") {
            void resetTransportCreation();
            return;
          }
          if (confirmTarget.kind === "agent") {
            void dismissAgent(confirmTarget.id);
            return;
          }
          const plan = confirmPlanTarget;
          if (plan) void dismissPlan(plan);
        }}
        onOpenChange={(next) => {
          if (!next) setConfirmTarget(null);
        }}
        open={confirmTarget !== null}
        title="Отклонить без изменений?"
        tone="danger"
      />
    </div>
  );
}

function SapBadgeState({ label }: { label: string }) {
  return <span className="text-2xs text-muted-foreground">{label}</span>;
}
