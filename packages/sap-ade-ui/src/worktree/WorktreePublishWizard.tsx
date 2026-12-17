import { useEffect, useRef, useState } from "react";
import {
  SapRpcError,
  confirmOperationTimeoutMs,
  loadDiffSnapshotPayload,
  type SapApiClient,
} from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Plan, PlanState, TargetProfile } from "../core/models";
import { objectTypeCode } from "../core/models";
import { useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn } from "../core/ui/cn";
import {
  DEFAULT_PACKAGE_CREATION_NOTE,
  extractBatchPackageCreationSummary,
  extractBatchStepPackageMeta,
  resolveBatchStepActionLabel,
} from "./BatchApprovalCard";
import type {
  SapBatchStepRequest,
  SapLocalFileChange,
  SapMethodPublishAttempt,
  SapMethodPublishPreview,
  SapSourcePublishAttempt,
  SapSourcePublishPreview,
  SapTransportDetails,
} from "../core/sapRpcTypes";
import { useWorktreeAction } from "./useWorktreeAction";
import {
  errorText,
  extractFailedPreflightMessage,
  isPrdProfile,
  isUncertainState,
  localFileName,
  parseObjectKey,
  proofFromPayload,
  proofFromReviewDiff,
  publishGate,
  publishKindFor,
  resolvePublishTransport,
  uncertainOutcomeMessage,
  type ApprovalProof,
} from "./worktreeHelpers";

export interface WorktreePublishWizardProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly files: readonly SapLocalFileChange[];
  readonly transports: readonly SapTransportDetails[];
  readonly profile: TargetProfile;
  readonly initialPlan?: Plan | null | undefined;
  onClose(): void;
  onPublished(): void;
}

export interface PublishSafetyAlertsProps {
  readonly profile: TargetProfile;
  readonly plan?: Plan | null | undefined;
  readonly preview?: { readonly warnings?: readonly string[] | undefined } | null | undefined;
}

export function PublishSafetyAlerts({ profile, plan, preview }: PublishSafetyAlertsProps) {
  return (
    <>
      {isPrdProfile(profile) ? (
        <SapAlert className="mt-2" title="Маршрут PRD" tone="danger">
          Загрузка изменит продуктивную систему. Проверьте Diff SAP и подтверждение в CTS.
        </SapAlert>
      ) : null}
      {plan?.destructiveWarning ? (
        <SapAlert
          className="mt-2"
          title="Удаление столбцов может привести к потере данных"
          tone="danger"
        >
          {plan.destructiveWarning}
        </SapAlert>
      ) : null}
      {preview?.warnings?.length ? (
        <SapAlert className="mt-2" title="Предупреждения SAP" tone="warning">
          <ul className="flex flex-col gap-0.5">
            {preview.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </SapAlert>
      ) : null}
    </>
  );
}

const kindLabels = {
  method: "Загрузка метода",
  source: "Загрузка исходников",
  batch: "Пакетная загрузка",
} as const;

type PreparedPublish =
  | { readonly kind: "method"; readonly preview: SapMethodPublishPreview }
  | { readonly kind: "source"; readonly preview: SapSourcePublishPreview };

type PublishOutcome = SapMethodPublishAttempt | SapSourcePublishAttempt;

function classNameOfFile(file: SapLocalFileChange): string {
  const parsed = parseObjectKey(file.object);
  if (parsed?.name) return parsed.name;
  return localFileName(file.path)
    .replace(/\.clas\.abap$/i, "")
    .toUpperCase();
}

export function WorktreePublishWizard({
  workspaceId,
  client,
  nav,
  files,
  transports,
  profile,
  initialPlan = null,
  onClose,
  onPublished,
}: WorktreePublishWizardProps) {
  const kind = publishKindFor(files);
  const action = useWorktreeAction(workspaceId);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [prepared, setPrepared] = useState<PreparedPublish | null>(null);
  const [plan, setPlan] = useState<Plan | null>(initialPlan);
  const [proof, setProof] = useState<ApprovalProof | null>(null);
  const [diffOpened, setDiffOpened] = useState(false);
  const [diffBusy, setDiffBusy] = useState(false);
  const [result, setResult] = useState<PublishOutcome | null>(null);
  const [batchState, setBatchState] = useState<PlanState | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle for store-guarded diff RPC completion
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const modifiable = transports.filter((transport) => transport.status === "D");
  const busy = action.busy || diffBusy;
  const gate = publishGate(proof, diffOpened, busy);
  const routes = files.map((file) => ({
    file,
    transport: resolvePublishTransport(file, choices, transports),
  }));
  const uncertain =
    action.uncertain !== "" ||
    (result !== null && isUncertainState(result.state)) ||
    (batchState !== null && isUncertainState(batchState));

  const invalidate = () => {
    setPrepared(null);
    setPlan(null);
    setProof(null);
    setDiffOpened(false);
    setResult(null);
    setBatchState(null);
  };

  const chooseTransport = (path: string, value: string) => {
    setChoices((current) => ({ ...current, [path]: value }));
    invalidate();
    action.clear();
  };

  const [activeAction, setActiveAction] = useState<
    "prepare" | "diff" | "submit" | "reconcile" | null
  >(null);

  const runWizardAction = <T,>(
    kind: "prepare" | "diff" | "submit" | "reconcile",
    fn: () => Promise<T>,
  ) => {
    setActiveAction(kind);
    return fn().finally(() => {
      setActiveAction((current) => (current === kind ? null : current));
    });
  };

  const prepare = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (modifiable.length === 0) {
        return "Привяжите изменяемый запрос на вкладке «Запросы».";
      }
      const missing = routes.find((route) => !route.transport);
      if (missing) return `Выберите запрос для ${missing.file.path}.`;
      invalidate();
      if (kind === "batch") {
        const steps: SapBatchStepRequest[] = routes.map((route) => ({
          localSource: { path: route.file.path, transport: route.transport },
        }));
        const created = await client.request(
          "sap.operations.prepareBatch",
          { workspaceId, steps },
          { signal },
        );
        if (!isCurrent()) return;
        setPlan(created);
        setPrepared(null);
        return "Пакет подготовлен к проверке.";
      }
      const route = routes[0];
      if (!route) return "Выберите файл для загрузки.";
      if (kind === "method") {
        const next = await client.request(
          "sap.publish.prepare",
          { workspaceId, name: classNameOfFile(route.file), transport: route.transport },
          { signal },
        );
        if (!isCurrent()) return;
        setPrepared({ kind: "method", preview: next });
        setPlan(null);
        return "Загрузка подготовлена к проверке.";
      }
      const next = await client.request(
        "sap.source.prepare",
        { workspaceId, path: route.file.path, transport: route.transport },
        { signal },
      );
      if (!isCurrent()) return;
      setPrepared({ kind: "source", preview: next });
      setPlan(null);
      return "Загрузка подготовлена к проверке.";
    });

  const openDiff = async () => {
    if (kind === "batch" && !plan) {
      action.setNotice("Сначала подготовьте пакет.");
      return;
    }
    if (kind !== "batch" && !prepared) {
      action.setNotice("Сначала подготовьте загрузку.");
      return;
    }
    action.clear();
    setDiffBusy(true);
    try {
      await useSapStore
        .getState()
        .runGuarded(workspaceId, "publish", async ({ isCurrent, signal }) => {
          const diff =
            kind === "batch"
              ? await client.request(
                  "sap.operations.diff",
                  { workspaceId, id: plan!.id },
                  { signal },
                )
              : prepared!.kind === "method"
                ? await client.request(
                    "sap.publish.diff",
                    { workspaceId, previewId: prepared!.preview.id },
                    { signal },
                  )
                : await client.request(
                    "sap.source.diff",
                    { workspaceId, previewId: prepared!.preview.id },
                    { signal },
                  );
          if (!isCurrent()) return;
          const payload = await loadDiffSnapshotPayload(client, workspaceId, diff, {
            signal,
          }).catch(() => null);
          if (!isCurrent()) return;
          const nextProof =
            (payload ? proofFromPayload(payload) : null) ?? proofFromReviewDiff(diff);
          if (!nextProof) {
            if (mounted.current) action.setNotice("Снимок сравнения недоступен.");
            return;
          }
          if (mounted.current) {
            setProof(nextProof);
            setDiffOpened(true);
            action.setNotice("Diff SAP открыт.");
          }
          if (payload) nav.openDiff(payload);
        });
    } catch (cause) {
      if (mounted.current) {
        action.setError(errorText(cause));
      }
    } finally {
      if (mounted.current) setDiffBusy(false);
    }
  };

  const submit = () =>
    action.run(
      async ({ isCurrent, signal }) => {
        if (!proof || !gate.canSubmit) return gate.reason || "Подтверждение недоступно.";
        if (kind === "batch") {
          if (!plan) return "Пакет не подготовлен.";
          const confirmed = await client.request(
            "sap.operations.confirm",
            {
              workspaceId,
              id: plan.id,
              token: proof.token,
              reviewDigest: proof.reviewDigest,
              confirmed: true,
            },
            { signal, timeoutMs: confirmOperationTimeoutMs(plan.steps?.length) },
          );
          if (!isCurrent()) return;
          setBatchState(confirmed.state);
          onPublished();
          setProof(null);
          setDiffOpened(false);
          if (confirmed.state === "failed_preflight") {
            throw new SapRpcError({
              message: extractFailedPreflightMessage(confirmed.error),
              code: "FAILED_PREFLIGHT",
              httpStatus: 400,
              deterministicRejection: true,
            });
          }
          if (confirmed.state !== "confirmed" && isUncertainState(confirmed.state)) {
            return uncertainOutcomeMessage;
          }
          return "Пакетная загрузка подтверждена в SAP.";
        }
        if (!prepared) return "Загрузка не подготовлена.";
        const next =
          prepared.kind === "method"
            ? await client.request(
                "sap.publish.submit",
                { workspaceId, previewId: prepared.preview.id },
                { signal },
              )
            : await client.request(
                "sap.source.submit",
                { workspaceId, previewId: prepared.preview.id },
                { signal },
              );
        if (!isCurrent()) return;
        setResult(next);
        onPublished();
        setProof(null);
        setDiffOpened(false);
        if (next.state !== "confirmed" && isUncertainState(next.state)) {
          return uncertainOutcomeMessage;
        }
        return next.diagnostic ?? `Состояние загрузки: ${next.state}.`;
      },
      {
        onUncertain: () => {
          setProof(null);
          setDiffOpened(false);
        },
      },
    );

  const reconcile = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (kind === "batch") {
        nav.openWorktreeTab("approvals");
        return "Откройте шаги пакета на вкладке «Публикация».";
      }
      if (!prepared) return "Загрузка не подготовлена.";
      const next =
        prepared.kind === "method"
          ? await client.request(
              "sap.publish.reconcile",
              { workspaceId, name: prepared.preview.name },
              { signal },
            )
          : await client.request(
              "sap.source.reconcile",
              { workspaceId, type: prepared.preview.type, name: prepared.preview.name },
              { signal },
            );
      if (!isCurrent()) return;
      setResult(next);
      onPublished();
      return "Результат сверен с SAP и CTS.";
    });

  return (
    <SapCard padding="sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-semibold text-xs">{kindLabels[kind]}</span>
        {isPrdProfile(profile) ? <SapTargetBadge emphasizePrd profile={profile} /> : null}
        <SapButton onClick={onClose} size="xs" variant="ghost">
          Закрыть
        </SapButton>
      </div>

      <PublishSafetyAlerts plan={plan} profile={profile} />
      {action.error ? (
        <SapAlert
          className="mt-2"
          onDismiss={action.clearError}
          title="Загрузка не выполнена"
          tone="danger"
        >
          {action.error}
        </SapAlert>
      ) : null}
      {uncertain ? (
        <SapAlert className="mt-2" title="Требуется сверка" tone="danger">
          {uncertainOutcomeMessage}
        </SapAlert>
      ) : null}
      {action.notice && !uncertain ? (
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          className="mt-2"
          dismissKey={action.noticeSeq}
          onDismiss={action.clearNotice}
          tone="success"
        >
          {action.notice}
        </SapAlert>
      ) : null}

      <div className="mt-2 flex flex-col gap-1.5">
        {routes.map(({ file, transport }) => {
          const parsed = parseObjectKey(file.object);
          const baseInModifiable =
            file.baseTransport != null &&
            modifiable.some((candidate) => candidate.number === file.baseTransport);
          return (
            <div className="flex min-w-0 flex-col gap-1" key={file.path}>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {localFileName(file.path)}
                </span>
                <span className="font-mono text-2xs text-muted-foreground">
                  {parsed ? `${parsed.type} ${parsed.name}` : ""}
                </span>
              </div>
              <SapSelect
                ariaLabel={`Запрос для ${file.path}`}
                disabled={busy}
                onValueChange={(value) => chooseTransport(file.path, value)}
                options={modifiable.map((candidate) => ({
                  value: candidate.number,
                  label: candidate.text
                    ? `${candidate.number} · ${candidate.text}`
                    : candidate.number,
                }))}
                placeholder="Выберите запрос"
                value={transport}
              />
              {file.baseTransport && !baseInModifiable ? (
                <span className="text-2xs text-muted-foreground">
                  База выгрузки · <span className="font-mono">{file.baseTransport}</span> · запрос
                  нельзя использовать
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {plan
        ? (() => {
            const packageSummary = extractBatchPackageCreationSummary(plan);
            const planSteps = plan.steps ?? [];
            if (packageSummary.hasPackageCreation && planSteps.length > 0) {
              return (
                <div
                  className="mt-2 flex flex-col gap-1.5 rounded-lg border border-border bg-muted/20 p-2.5"
                  data-slot="sap-publish-devc-preview"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-2xs text-foreground">Превью публикации</span>
                    <span className="text-3xs text-muted-foreground tabular-nums">
                      {`Шагов: ${planSteps.length}`}
                    </span>
                  </div>
                  <ol className="flex flex-col divide-y divide-border/45 border-border/45 border-t pt-1">
                    {planSteps.map((step, idx) => {
                      const meta = extractBatchStepPackageMeta(step, idx);
                      const actionLabel = resolveBatchStepActionLabel(step, meta.isPackageCreation);
                      const rawType = meta.isPackageCreation
                        ? "DEVC"
                        : step.target?.type
                          ? objectTypeCode(step.target.type)
                          : "";
                      const displayName =
                        meta.isPackageCreation && meta.targetPackage
                          ? meta.targetPackage
                          : step.target?.name || step.name;
                      return (
                        <li
                          className="flex min-w-0 items-center justify-between gap-2 py-1.5 first:pt-1 last:pb-0.5 text-2xs"
                          data-slot="sap-publish-devc-step"
                          key={step.id ?? `${step.index}:${step.name}`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                              {idx + 1}
                            </span>
                            {rawType ? (
                              <span
                                className={cn(
                                  "inline-flex h-4.5 shrink-0 items-center rounded-sm px-1.5 font-semibold font-mono text-3xs leading-none",
                                  rawType === "CLAS"
                                    ? "bg-[var(--sap-obj-clas-surface)]"
                                    : "bg-muted",
                                  sapObjectToneClass(rawType),
                                )}
                              >
                                {rawType}
                              </span>
                            ) : null}
                            {actionLabel ? (
                              <SapBadge
                                size="sm"
                                variant={actionLabel === "Создать" ? "info" : "warning"}
                              >
                                {actionLabel}
                              </SapBadge>
                            ) : null}
                            <span className="min-w-0 truncate font-medium font-mono text-foreground">
                              {displayName}
                            </span>
                            {meta.isPackageCreation && meta.description ? (
                              <span className="min-w-0 truncate text-muted-foreground">
                                {meta.description}
                              </span>
                            ) : null}
                          </span>
                          <span className="shrink-0">
                            {meta.isPackageCreation && meta.firstStep ? (
                              <SapBadge size="sm" variant="warning">
                                Первый шаг
                              </SapBadge>
                            ) : !meta.isPackageCreation && meta.targetPackage ? (
                              <span className="font-mono text-3xs text-muted-foreground">
                                {`Пакет ${meta.targetPackage}`}
                              </span>
                            ) : null}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                  <p
                    className="border-border/45 border-t pt-1.5 text-2xs text-muted-foreground"
                    data-slot="sap-publish-devc-note"
                  >
                    {packageSummary.packageCreationNote ?? DEFAULT_PACKAGE_CREATION_NOTE}
                  </p>
                </div>
              );
            }
            return (
              <p className="mt-2 text-2xs text-muted-foreground tabular-nums">
                Пакет · шагов: {planSteps.length} · состояние: {plan.state}
              </p>
            );
          })()
        : null}
      {result ? (
        <p className="mt-2 text-2xs text-muted-foreground">
          {result.transport ? `Запрос ${result.transport} · ` : ""}
          {result.task ? `задача ${result.task} · ` : ""}
          состояние: {result.state}
        </p>
      ) : null}
      {batchState ? (
        <p className="mt-2 text-2xs text-muted-foreground">Состояние пакета: {batchState}</p>
      ) : null}
      {proof && !proof.canApprove ? (
        <SapAlert className="mt-2" size="compact" tone="warning">
          Сравнение неполное. Проверьте изменения перед подтверждением.
        </SapAlert>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
        <SapButton
          disabled={busy || uncertain || routes.some((route) => !route.transport)}
          onClick={() => void runWizardAction("prepare", prepare)}
          pending={busy && activeAction === "prepare"}
          pendingLabel="Проверяем…"
          size="xs"
          variant="outline"
        >
          К проверке
        </SapButton>
        <SapButton
          disabled={busy || (!plan && !prepared)}
          onClick={() => void runWizardAction("diff", openDiff)}
          pending={busy && activeAction === "diff"}
          pendingLabel="Diff…"
          size="xs"
          variant="outline"
        >
          Открыть Diff SAP
        </SapButton>
        <SapButton
          disabled={!gate.canSubmit}
          onClick={() => void runWizardAction("submit", submit)}
          pending={busy && activeAction === "submit"}
          pendingLabel="Публикуем…"
          size="xs"
          variant={isPrdProfile(profile) ? "destructive" : "default"}
        >
          Подтвердить в SAP
        </SapButton>
        {uncertain || result || batchState ? (
          <SapButton
            disabled={busy}
            onClick={() => void runWizardAction("reconcile", reconcile)}
            pending={busy && activeAction === "reconcile"}
            pendingLabel="Сверяем…"
            size="xs"
            variant="ghost"
          >
            Сверить
          </SapButton>
        ) : null}
      </div>
      {proof && !gate.canSubmit && !proof.canApprove ? (
        <p className="mt-1 text-2xs text-warning-foreground">{gate.reason}</p>
      ) : null}
    </SapCard>
  );
}
