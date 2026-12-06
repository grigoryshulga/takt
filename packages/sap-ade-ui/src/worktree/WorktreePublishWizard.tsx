import { UploadIcon } from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Plan, PlanState, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import type {
  SapBatchStepRequest,
  SapLocalChange,
  SapPublishPreview,
  SapPublishResult,
  SapTransportDetails,
} from "../core/sapRpcTypes";
import { useWorktreeAction } from "./useWorktreeAction";
import {
  asDiffPayload,
  isPrdProfile,
  isUncertainState,
  localFileName,
  payloadFromRawText,
  proofFromPayload,
  proofFromSnapshot,
  proofOf,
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
  readonly files: readonly SapLocalChange[];
  readonly transports: readonly SapTransportDetails[];
  readonly profile: TargetProfile;
  onClose(): void;
  onPublished(): void;
  onPrepared?(info: {
    readonly kind: "method" | "source" | "batch";
    readonly path: string;
    readonly token: string;
  }): void;
}

export interface PublishSafetyAlertsProps {
  readonly profile: TargetProfile;
  readonly plan?: Plan | null | undefined;
  readonly preview?: SapPublishPreview | null | undefined;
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

export function WorktreePublishWizard({
  workspaceId,
  client,
  nav,
  files,
  transports,
  profile,
  onClose,
  onPublished,
  onPrepared,
}: WorktreePublishWizardProps) {
  const kind = publishKindFor(files);
  const action = useWorktreeAction(workspaceId);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<SapPublishPreview | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [proof, setProof] = useState<ApprovalProof | null>(null);
  const [diffOpened, setDiffOpened] = useState(false);
  const [result, setResult] = useState<SapPublishResult | null>(null);
  const [batchState, setBatchState] = useState<PlanState | null>(null);
  const modifiable = transports.filter((transport) => transport.status === "D");
  const gate = publishGate(proof, diffOpened, action.busy);
  const routes = files.map((file) => ({
    file,
    transport: resolvePublishTransport(file, choices, transports),
  }));
  const uncertain =
    action.uncertain !== "" ||
    (result !== null && isUncertainState(result.state)) ||
    (batchState !== null && isUncertainState(batchState));

  const invalidate = () => {
    setPreview(null);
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
          tool: "sap_write_source",
          args: { localSource: { path: route.file.path, transport: route.transport } },
          transport: route.transport,
        }));
        const created = await client.request(
          "sap.operations.prepareBatch",
          { workspaceId, steps },
          { signal },
        );
        if (!isCurrent()) return;
        setPlan(created.plan);
        const diff = await client.request(
          "sap.operations.diff",
          { workspaceId, id: created.plan.id },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = payloadFromRawText(diff.rawText ?? "");
        setProof(
          payload
            ? proofFromPayload(payload)
            : diff.token && diff.reviewDigest
              ? { token: diff.token, reviewDigest: diff.reviewDigest, canApprove: true }
              : null,
        );
        setPreview(null);
        return "Пакет подготовлен к проверке.";
      }
      const route = routes[0];
      if (!route) return "Выберите файл для загрузки.";
      const next =
        kind === "method"
          ? await client.request(
              "sap.publish.prepare",
              { workspaceId, path: route.file.path, transport: route.transport },
              { signal },
            )
          : await client.request(
              "sap.source.prepare",
              { workspaceId, path: route.file.path, transport: route.transport },
              { signal },
            );
      if (!isCurrent()) return;
      setPreview(next);
      setProof(proofOf(next));
      setPlan(null);
      onPrepared?.({ kind, path: route.file.path, token: next.token });
      return "Загрузка подготовлена к проверке.";
    });

  const openDiff = () =>
    action.run(async ({ isCurrent, signal }) => {
      if (kind === "batch") {
        if (!plan) return "Сначала подготовьте пакет.";
        const diff = await client.request(
          "sap.operations.diff",
          { workspaceId, id: plan.id },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = payloadFromRawText(diff.rawText ?? "");
        if (!payload) return "Снимок сравнения недоступен.";
        setProof(proofFromPayload(payload));
        nav.openDiff(payload);
        setDiffOpened(true);
        return "Diff SAP открыт.";
      }
      if (!preview) return "Сначала подготовьте загрузку.";
      const snapshot =
        kind === "method"
          ? await client.request(
              "sap.publish.diff",
              { workspaceId, token: preview.token },
              { signal },
            )
          : await client.request(
              "sap.source.diff",
              { workspaceId, token: preview.token },
              { signal },
            );
      if (!isCurrent()) return;
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      setProof(proofFromSnapshot(snapshot));
      nav.openDiff(payload);
      setDiffOpened(true);
      return "Diff SAP открыт.";
    });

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
            { signal },
          );
          if (!isCurrent()) return;
          setBatchState(confirmed.state);
          onPublished();
          setProof(null);
          setDiffOpened(false);
          if (confirmed.state !== "confirmed" && isUncertainState(confirmed.state)) {
            return uncertainOutcomeMessage;
          }
          return "Пакетная загрузка подтверждена в SAP.";
        }
        if (!preview) return "Загрузка не подготовлена.";
        const request = {
          workspaceId,
          token: preview.token,
          reviewDigest: proof.reviewDigest,
          confirmed: true as const,
        };
        const next =
          kind === "method"
            ? await client.request("sap.publish.submit", request, { signal })
            : await client.request("sap.source.submit", request, { signal });
        if (!isCurrent()) return;
        setResult(next);
        onPublished();
        setProof(null);
        setDiffOpened(false);
        if (next.state !== "confirmed" && isUncertainState(next.state)) {
          return uncertainOutcomeMessage;
        }
        return next.message ?? `Состояние загрузки: ${next.state}.`;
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
        return "Откройте шаги пакета на вкладке «Подтверждения».";
      }
      if (!preview) return "Загрузка не подготовлена.";
      const next =
        kind === "method"
          ? await client.request(
              "sap.publish.reconcile",
              { workspaceId, token: preview.token },
              { signal },
            )
          : await client.request(
              "sap.source.reconcile",
              { workspaceId, token: preview.token },
              { signal },
            );
      if (!isCurrent()) return;
      setResult(next);
      onPublished();
      return "Результат сверен с SAP и CTS.";
    });

  return (
    <SapCard className="border-border/60 bg-card/60 dark:bg-card" padding="sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <UploadIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-semibold text-xs">{kindLabels[kind]}</span>
        <SapTargetBadge emphasizePrd profile={profile} />
        <SapButton onClick={onClose} size="xs" variant="ghost">
          Закрыть
        </SapButton>
      </div>

      <PublishSafetyAlerts plan={plan} preview={preview} profile={profile} />
      {action.error ? (
        <SapAlert className="mt-2" title="Загрузка не выполнена" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {uncertain ? (
        <SapAlert className="mt-2" title="Требуется сверка" tone="danger">
          {uncertainOutcomeMessage}
        </SapAlert>
      ) : null}
      {action.notice && !uncertain ? (
        <SapAlert className="mt-2" tone="success">
          {action.notice}
        </SapAlert>
      ) : null}

      <div className="mt-2 flex flex-col gap-1.5">
        {routes.map(({ file, transport }) => {
          const baseInModifiable =
            file.baseTransport !== undefined &&
            modifiable.some((candidate) => candidate.number === file.baseTransport);
          return (
            <div className="flex min-w-0 flex-col gap-1" key={file.path}>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  {localFileName(file.path)}
                </span>
                <span className="font-mono text-2xs text-muted-foreground">
                  {file.objectType && file.objectName
                    ? `${file.objectType} ${file.objectName}`
                    : ""}
                </span>
              </div>
              <SapSelect
                ariaLabel={`Запрос для ${file.path}`}
                disabled={action.busy}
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

      {plan ? (
        <p className="mt-2 text-2xs text-muted-foreground tabular-nums">
          Пакет · шагов: {plan.steps?.length ?? 0} · состояние: {plan.state}
        </p>
      ) : null}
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
        <SapAlert className="mt-2" tone="warning">
          Сравнение неполное. Проверьте изменения перед подтверждением.
        </SapAlert>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
        <SapButton
          disabled={action.busy || uncertain || routes.some((route) => !route.transport)}
          onClick={() => void prepare()}
          size="xs"
          variant="outline"
        >
          К проверке
        </SapButton>
        <SapButton
          disabled={action.busy || !proof}
          onClick={() => void openDiff()}
          size="xs"
          variant="outline"
        >
          Открыть Diff SAP
        </SapButton>
        <SapButton
          disabled={!gate.canSubmit}
          onClick={() => void submit()}
          size="xs"
          variant={isPrdProfile(profile) ? "destructive" : "default"}
        >
          Подтвердить в SAP
        </SapButton>
        {uncertain || result || batchState ? (
          <SapButton
            disabled={action.busy}
            onClick={() => void reconcile()}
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
