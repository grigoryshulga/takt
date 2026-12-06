import { UploadIcon } from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Plan, PlanState } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapSelect } from "../core/ui/SapSelect";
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
  localFileName,
  payloadFromRawText,
  proofOf,
  publishGate,
  publishKindFor,
  resolvePublishTransport,
  type ApprovalProof,
} from "./worktreeHelpers";

export interface WorktreePublishWizardProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly files: readonly SapLocalChange[];
  readonly transports: readonly SapTransportDetails[];
  onClose(): void;
  onPublished(): void;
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
  onClose,
  onPublished,
}: WorktreePublishWizardProps) {
  const kind = publishKindFor(files);
  const action = useWorktreeAction();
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

  const prepare = () =>
    action.run(async () => {
      if (modifiable.length === 0) {
        return "Привяжите изменяемый запрос на вкладке «Транспорты».";
      }
      const missing = routes.find((route) => !route.transport);
      if (missing) return `Выберите запрос для ${missing.file.path}.`;
      setResult(null);
      setBatchState(null);
      setDiffOpened(false);
      if (kind === "batch") {
        const steps: SapBatchStepRequest[] = routes.map((route) => ({
          tool: "sap_write_source",
          args: { localSource: { path: route.file.path, transport: route.transport } },
          transport: route.transport,
        }));
        const created = await client.request("sap.operations.prepareBatch", {
          workspaceId,
          steps,
        });
        setPlan(created.plan);
        const diff = await client.request("sap.operations.diff", {
          workspaceId,
          id: created.plan.id,
        });
        setProof(
          diff.token && diff.reviewDigest
            ? { token: diff.token, reviewDigest: diff.reviewDigest }
            : null,
        );
        setPreview(null);
        return "Пакет подготовлен к проверке.";
      }
      const route = routes[0];
      if (!route) return "Выберите файл для загрузки.";
      const next =
        kind === "method"
          ? await client.request("sap.publish.prepare", {
              workspaceId,
              path: route.file.path,
              transport: route.transport,
            })
          : await client.request("sap.source.prepare", {
              workspaceId,
              path: route.file.path,
              transport: route.transport,
            });
      setPreview(next);
      setProof(proofOf(next));
      setPlan(null);
      return "Загрузка подготовлена к проверке.";
    });

  const openDiff = () =>
    action.run(async () => {
      if (kind === "batch") {
        if (!plan) return "Сначала подготовьте пакет.";
        const diff = await client.request("sap.operations.diff", {
          workspaceId,
          id: plan.id,
        });
        if (diff.token && diff.reviewDigest) {
          setProof({ token: diff.token, reviewDigest: diff.reviewDigest });
        }
        const payload = payloadFromRawText(diff.rawText ?? "");
        if (!payload) return "Снимок сравнения недоступен.";
        nav.openDiff(payload);
        setDiffOpened(true);
        return "Diff SAP открыт.";
      }
      if (!preview) return "Сначала подготовьте загрузку.";
      const snapshot =
        kind === "method"
          ? await client.request("sap.publish.diff", {
              workspaceId,
              token: preview.token,
            })
          : await client.request("sap.source.diff", {
              workspaceId,
              token: preview.token,
            });
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      nav.openDiff(payload);
      setDiffOpened(true);
      return "Diff SAP открыт.";
    });

  const submit = () =>
    action.run(async () => {
      if (!proof || !gate.canSubmit) return gate.reason || "Подтверждение недоступно.";
      if (kind === "batch") {
        if (!plan) return "Пакет не подготовлен.";
        const confirmed = await client.request("sap.operations.confirm", {
          workspaceId,
          id: plan.id,
          token: proof.token,
          reviewDigest: proof.reviewDigest,
          confirmed: true,
        });
        setBatchState(confirmed.state);
        onPublished();
        return confirmed.state === "confirmed"
          ? "Пакетная загрузка подтверждена в SAP."
          : confirmed.state === "partial_stopped"
            ? "Загрузка остановлена. Часть объектов подтверждена."
            : "Итог загрузки неизвестен. Проверьте шаги в «Подтверждениях».";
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
          ? await client.request("sap.publish.submit", request)
          : await client.request("sap.source.submit", request);
      setResult(next);
      onPublished();
      return next.message ?? `Состояние загрузки: ${next.state}.`;
    });

  const reconcile = () =>
    action.run(async () => {
      if (kind === "batch") return "Сверьте шаги пакета на вкладке «Подтверждения».";
      if (!preview) return "Загрузка не подготовлена.";
      const next =
        kind === "method"
          ? await client.request("sap.publish.reconcile", {
              workspaceId,
              token: preview.token,
            })
          : await client.request("sap.source.reconcile", {
              workspaceId,
              token: preview.token,
            });
      setResult(next);
      onPublished();
      return "Результат сверен с SAP и CTS.";
    });

  return (
    <SapCard padding="sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <UploadIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium text-xs">{kindLabels[kind]}</span>
        <SapButton onClick={onClose} size="xs" variant="ghost">
          Закрыть
        </SapButton>
      </div>

      {action.error ? (
        <SapAlert className="mt-2" title="Загрузка не выполнена" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {action.notice ? (
        <SapAlert className="mt-2" tone="success">
          {action.notice}
        </SapAlert>
      ) : null}

      <div className="mt-2 flex flex-col gap-1.5">
        {routes.map(({ file, transport }) => {
          const baseReleased =
            file.baseTransport !== undefined &&
            transports.some(
              (candidate) => candidate.number === file.baseTransport && candidate.status === "R",
            );
          return (
            <div className="flex min-w-0 flex-col gap-1" key={file.path}>
              <div className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 flex-1 truncate text-xs">{localFileName(file.path)}</span>
                <span className="text-2xs text-muted-foreground">
                  {file.objectType && file.objectName
                    ? `${file.objectType} ${file.objectName}`
                    : ""}
                </span>
              </div>
              <SapSelect
                ariaLabel={`Запрос для ${file.path}`}
                disabled={action.busy}
                onValueChange={(value) =>
                  setChoices((current) => ({ ...current, [file.path]: value }))
                }
                options={modifiable.map((candidate) => ({
                  value: candidate.number,
                  label: candidate.text
                    ? `${candidate.number} · ${candidate.text}`
                    : candidate.number,
                }))}
                placeholder="Выберите запрос"
                value={transport}
              />
              {file.baseTransport ? (
                <span className="text-2xs text-muted-foreground">
                  База выгрузки · {file.baseTransport} ·{" "}
                  {baseReleased ? "запрос выпущен" : "запрос отвязан"}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>

      {plan ? (
        <p className="mt-2 text-2xs text-muted-foreground">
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

      <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
        <SapButton
          disabled={action.busy || routes.some((route) => !route.transport)}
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
        <SapButton disabled={!gate.canSubmit} onClick={() => void submit()} size="xs">
          Подтвердить в SAP
        </SapButton>
        {result || batchState ? (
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
      {!gate.canSubmit && action.notice ? (
        <p className="mt-1 text-2xs text-muted-foreground">{gate.reason}</p>
      ) : null}
    </SapCard>
  );
}
