/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE native MCP App widget copy is domain copy outside T3Code's English i18n catalog */
import { AtcSummaryCard, filterAtcFindings, type AtcPriorityFilter } from "@sap-ade/ui/atc";
import type { SapAtcFinding } from "@sap-ade/ui/rpc-types";
import { SapBadge } from "@sap-ade/ui/ui";
import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { SapChatWidgetCard, SapStmsStagePills } from "./SapChatWidgetCard";
import {
  extractSapToolResultRecord,
  formatSapTableCsv,
  parseSapBenchmarkPayload,
  type SapAbapUnitPayload,
  type SapAtcReportPayload,
  type SapBenchmarkPayload,
  type SapCodeExecPayload,
  type SapEnhancementsPayload,
  type SapLocksQueuePayload,
  type SapMcpTablePayload,
  type SapSt22DumpPayload,
  type SapTransportStatusBatchPayload,
  type SapVersionTimelinePayload,
  type SapWhereUsedPayload,
} from "./sapMcpApps";
import type { SapMcpAppSummary } from "./sapMcpAppSummary";

export type SapAppToolCaller = (
  name: string,
  args: Record<string, unknown>,
) => Promise<McpAppCallToolResult>;

interface CommonWidgetProps {
  readonly summary: SapMcpAppSummary;
  readonly state: "loading" | "ready" | "empty" | "error";
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenLink: (href: string) => void;
  readonly onSendMessage?: ((text: string) => Promise<void>) | undefined;
  readonly callAppTool?: SapAppToolCaller | undefined;
  readonly notice?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export function SapAtcReportWidget(
  props: CommonWidgetProps & { readonly payload: SapAtcReportPayload | null },
) {
  const [priority, setPriority] = useState<AtcPriorityFilter>("all");
  const [fixBusy, setFixBusy] = useState(false);

  const result = props.payload?.result;
  const filteredFindings = result ? filterAtcFindings(result.findings, priority) : [];
  const filteredResult = result ? { ...result, findings: filteredFindings } : undefined;

  const handleOpenFinding = (finding: SapAtcFinding) => {
    const linePart = finding.line ? `#L${finding.line}` : "";
    props.onOpenLink(
      `sap://object/${encodeURIComponent(finding.objectType)}/${encodeURIComponent(finding.objectName)}${linePart}`,
    );
  };

  const handleFixWithAgent = async (findings: readonly SapAtcFinding[]) => {
    if (!props.onSendMessage || findings.length === 0) return;
    setFixBusy(true);
    try {
      const lines = findings
        .slice(0, 10)
        .map(
          (f) =>
            `- [${f.priority}] ${f.objectType} ${f.objectName}${f.line ? `:${f.line}` : ""}: ${f.message}`,
        );
      await props.onSendMessage(`Исправь замечания ATC:\n${lines.join("\n")}`);
    } finally {
      setFixBusy(false);
    }
  };

  return (
    <SapChatWidgetCard
      emptyMessage="Замечаний ATC не найдено."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="atc-report"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {filteredResult ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1" data-slot="sap-atc-priority-filters">
            {(["all", "P1", "P2", "P3"] as const).map((tier) => (
              <Button
                key={tier}
                onClick={() => setPriority(tier)}
                size="xs"
                variant={priority === tier ? "secondary" : "ghost"}
              >
                {tier === "all" ? "Все" : tier}
              </Button>
            ))}
          </div>
          <AtcSummaryCard
            fixBusy={fixBusy}
            maxFindings={10}
            onFixWithAgent={props.onSendMessage ? (f) => void handleFixWithAgent(f) : undefined}
            onOpenFinding={handleOpenFinding}
            result={filteredResult}
            targetLabel={props.payload?.targetLabel}
          />
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function SapBenchmarkWidget(
  props: CommonWidgetProps & { readonly payload: SapBenchmarkPayload | null },
) {
  const [livePayload, setLivePayload] = useState<SapBenchmarkPayload | null>(null);
  const [rerunning, setRerunning] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);
  const payload = livePayload ?? props.payload;

  const handleRerun = async () => {
    if (!props.callAppTool || !payload) return;
    setRerunning(true);
    setRerunError(null);
    try {
      const res = await props.callAppTool("sap_ui_benchmark_rerun", payload.rerunArgs ?? {});
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setRerunError(
          typeof rec?.message === "string" ? rec.message : "Не удалось повторить замер.",
        );
      } else {
        const next = parseSapBenchmarkPayload(res, payload.rerunArgs);
        if (next) setLivePayload(next);
      }
    } catch (err) {
      setRerunError(err instanceof Error ? err.message : "Ошибка повторного замера.");
    } finally {
      setRerunning(false);
    }
  };

  return (
    <SapChatWidgetCard
      emptyMessage="Нет вариантов замера."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      headerActions={
        props.callAppTool && payload ? (
          <Button
            disabled={rerunning}
            onClick={() => void handleRerun()}
            size="xs"
            variant="outline"
          >
            <RefreshCw className={cn("size-3", rerunning && "animate-spin")} />
            <span>Повторить</span>
          </Button>
        ) : null
      }
      kind="benchmark"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {rerunError ? (
        <div className="rounded-md border border-error/40 bg-error-surface px-2 py-1 text-2xs text-error-foreground">
          {rerunError}
        </div>
      ) : null}
      {payload ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-2xs">
            <thead>
              <tr className="border-border/60 border-b text-muted-foreground">
                <th className="py-1 pr-2 font-medium">Вариант</th>
                <th className="py-1 pr-2 text-right font-medium">p50</th>
                <th className="py-1 pr-2 text-right font-medium">p95</th>
                <th className="py-1 pr-2 text-right font-medium">Ускорение</th>
                <th className="py-1 font-medium">Индекс DD12L</th>
              </tr>
            </thead>
            <tbody>
              {payload.variants.map((v) => (
                <tr className="border-border/40 border-b last:border-b-0" key={v.name}>
                  <td className="py-1 pr-2 font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      <span>{v.name}</span>
                      {v.isWinner ? (
                        <SapBadge className="h-4 px-1 text-3xs" variant="secondary">
                          быстрее
                        </SapBadge>
                      ) : null}
                    </span>
                  </td>
                  <td className="py-1 pr-2 text-right font-mono tabular-nums">
                    {v.p50Ms.toFixed(1)} мс
                  </td>
                  <td className="py-1 pr-2 text-right font-mono tabular-nums text-muted-foreground">
                    {v.p95Ms !== undefined ? `${v.p95Ms.toFixed(1)} мс` : "-"}
                  </td>
                  <td className="py-1 pr-2 text-right font-mono tabular-nums">
                    {v.speedup !== undefined ? `${v.speedup.toFixed(2)}×` : "-"}
                  </td>
                  <td className="py-1 font-mono text-muted-foreground">{v.indexCoverage ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function SapCodeExecHitlWidget(
  props: CommonWidgetProps & { readonly payload: SapCodeExecPayload | null },
) {
  const payload = props.payload;
  const [grantObjectAllowance, setGrantObjectAllowance] = useState(false);
  const [acknowledgeDbCommit, setAcknowledgeDbCommit] = useState(false);
  const [busyAction, setBusyAction] = useState<"confirm" | "dismiss" | null>(null);
  const [localStatus, setLocalStatus] = useState<"executed" | "dismissed" | null>(null);
  const [execOutput, setExecOutput] = useState<unknown>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);

  const effectiveStatus = localStatus ?? payload?.status ?? "pending_confirmation";
  const canAct =
    effectiveStatus === "pending_confirmation" &&
    Boolean(payload?.executionId && payload?.confirmationToken && payload?.effectiveCodeDigest) &&
    Boolean(props.callAppTool);
  const confirmDisabled =
    !canAct || busyAction !== null || (Boolean(payload?.commit) && !acknowledgeDbCommit);

  const handleConfirm = async () => {
    if (!props.callAppTool || !payload?.executionId || !payload.confirmationToken) return;
    setBusyAction("confirm");
    setActionError(null);
    try {
      const args: Record<string, unknown> = {
        executionId: payload.executionId,
        effectiveCodeDigest: payload.effectiveCodeDigest,
        confirmationToken: payload.confirmationToken,
        ...(payload.commit ? { acknowledgeDbCommit: true } : { grantObjectAllowance }),
      };
      const res = await props.callAppTool("sap_ui_confirm_code_execute", args);
      const rec = extractSapToolResultRecord(res);
      if (res.isError) {
        setActionError(
          typeof rec?.message === "string" ? rec.message : "Ошибка выполнения ABAP в DEV.",
        );
      } else {
        setLocalStatus("executed");
        setExecOutput(rec?.result ?? rec?.output ?? rec);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Ошибка подтверждения запуска.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDismiss = async () => {
    if (!props.callAppTool || !payload?.executionId || !payload.confirmationToken) return;
    setBusyAction("dismiss");
    setActionError(null);
    try {
      const res = await props.callAppTool("sap_ui_dismiss_code_execute", {
        executionId: payload.executionId,
        confirmationToken: payload.confirmationToken,
      });
      if (res.isError) {
        const rec = extractSapToolResultRecord(res);
        setActionError(
          typeof rec?.message === "string" ? rec.message : "Не удалось отклонить запуск.",
        );
      } else {
        setLocalStatus("dismissed");
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Ошибка отклонения запуска.");
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <SapChatWidgetCard
      emptyMessage="Нет данных плана выполнения ABAP."
      errorMessage={props.errorMessage ?? payload?.errorMessage}
      expanded={props.expanded}
      kind="code-exec"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {payload ? (
        <div className="space-y-2.5 text-2xs" data-slot="sap-code-exec-card">
          <div className="flex flex-wrap items-center gap-1.5">
            <SapBadge className="h-4.5 rounded-sm px-1.5 font-mono text-3xs" variant="secondary">
              mode: {payload.mode}
            </SapBadge>
            {payload.commit ? (
              <SapBadge
                className="h-4.5 gap-1 rounded-sm border-transparent bg-error-surface px-1.5 text-3xs text-error-foreground"
                data-slot="sap-code-exec-commit-badge"
                variant="outline"
              >
                <ShieldAlert aria-hidden className="size-3" />
                <span>DB COMMIT</span>
              </SapBadge>
            ) : (
              <SapBadge
                className="h-4.5 gap-1 rounded-sm border-transparent bg-success/12 px-1.5 text-3xs text-success-foreground"
                data-slot="sap-code-exec-rollback-badge"
                variant="outline"
              >
                <ShieldCheck aria-hidden className="size-3" />
                <span>ROLLBACK-only</span>
              </SapBadge>
            )}
            {payload.functionName ? (
              <span className="font-mono font-medium text-foreground">{payload.functionName}</span>
            ) : null}
          </div>

          <p className="text-xs text-foreground">{payload.purpose}</p>

          {payload.codeFragment ? (
            <pre className="max-h-36 overflow-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-2xs">
              {payload.codeFragment}
            </pre>
          ) : payload.steps.length > 0 ? (
            <ol className="list-inside list-decimal space-y-0.5 rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-2xs">
              {payload.steps.map((s) => (
                <li key={`${s.kind ?? "step"}-${s.target}-${s.method ?? ""}`}>
                  {s.target}
                  {s.method ? `->${s.method}` : ""}
                </li>
              ))}
            </ol>
          ) : null}

          {payload.effectiveCodeDigest ? (
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <span>Digest:</span>
              <code className="truncate font-mono text-foreground" data-slot="sap-code-exec-digest">
                {payload.effectiveCodeDigest}
              </code>
            </div>
          ) : null}

          {payload.commit && effectiveStatus === "pending_confirmation" ? (
            <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-2 text-error-foreground">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
                <span>Внимание: изменения будут зафиксированы в БД DEV (DB COMMIT).</span>
              </div>
            </div>
          ) : null}

          {actionError ? (
            <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-1.5 text-error-foreground">
              {actionError}
            </div>
          ) : null}

          {effectiveStatus === "pending_confirmation" ? (
            <div className="space-y-2 border-border/60 border-t pt-2">
              {!payload.commit ? (
                <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
                  <input
                    checked={grantObjectAllowance}
                    data-slot="sap-code-exec-allowance-checkbox"
                    onChange={(e) => setGrantObjectAllowance(e.target.checked)}
                    type="checkbox"
                  />
                  <span>Разрешить повторы этого объекта на 15 мин (только ROLLBACK)</span>
                </label>
              ) : (
                <label className="flex cursor-pointer items-center gap-2 font-medium text-error-foreground">
                  <input
                    checked={acknowledgeDbCommit}
                    data-slot="sap-code-exec-commit-checkbox"
                    onChange={(e) => setAcknowledgeDbCommit(e.target.checked)}
                    type="checkbox"
                  />
                  <span>Подтверждаю запись в БД DEV (acknowledgeDbCommit)</span>
                </label>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  data-slot="sap-code-exec-confirm"
                  disabled={confirmDisabled}
                  onClick={() => void handleConfirm()}
                  size="xs"
                  variant={payload.commit ? "destructive" : "default"}
                >
                  {busyAction === "confirm" ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Play className="size-3" />
                  )}
                  <span>Выполнить</span>
                </Button>
                <Button
                  data-slot="sap-code-exec-dismiss"
                  disabled={!canAct || busyAction !== null}
                  onClick={() => void handleDismiss()}
                  size="xs"
                  variant="outline"
                >
                  {busyAction === "dismiss" ? <Loader2 className="size-3 animate-spin" /> : null}
                  <span>Отклонить</span>
                </Button>
              </div>
            </div>
          ) : effectiveStatus === "executed" ? (
            <div
              className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2"
              data-slot="sap-code-exec-executed"
            >
              <div className="flex items-center gap-1.5 font-medium text-success-foreground">
                <CheckCircle2 aria-hidden className="size-3.5" />
                <span>Выполнено в DEV ({payload.commit ? "DB COMMIT" : "ROLLBACK WORK"})</span>
              </div>
              {(execOutput ?? payload.output) !== undefined ? (
                <pre className="max-h-40 overflow-auto font-mono text-2xs text-foreground">
                  {JSON.stringify(execOutput ?? payload.output, null, 2)}
                </pre>
              ) : null}
            </div>
          ) : effectiveStatus === "dismissed" ? (
            <div
              className="flex items-center gap-1.5 text-muted-foreground"
              data-slot="sap-code-exec-dismissed"
            >
              <XCircle aria-hidden className="size-3.5" />
              <span>Запуск отклонён пользователем.</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function SapTablePreviewWidget(
  props: CommonWidgetProps & { readonly payload: SapMcpTablePayload | null },
) {
  const [filter, setFilter] = useState("");
  const payload = props.payload;
  const q = filter.trim().toLowerCase();
  const rows = (payload?.rows ?? []).filter((r) =>
    q.length === 0
      ? true
      : Object.values(r).some((v) =>
          String(v ?? "")
            .toLowerCase()
            .includes(q),
        ),
  );

  return (
    <SapChatWidgetCard
      emptyMessage="Таблица пуста."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      filterPlaceholder="Фильтр строк…"
      filterValue={filter}
      headerActions={
        payload ? (
          <div className="flex items-center gap-1">
            <Button
              aria-label="Копировать CSV"
              onClick={() =>
                void navigator.clipboard?.writeText(formatSapTableCsv(payload.columns, rows))
              }
              size="icon-xs"
              variant="ghost"
            >
              <Copy className="size-3" />
            </Button>
            {payload.sapUri ? (
              <Button
                aria-label="Открыть в панели"
                onClick={() => props.onOpenLink(payload.sapUri!)}
                size="icon-xs"
                variant="ghost"
              >
                <ExternalLink className="size-3" />
              </Button>
            ) : null}
          </div>
        ) : null
      }
      kind="table-preview"
      notice={props.notice}
      onFilterChange={payload && payload.rows.length > 0 ? setFilter : undefined}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {payload ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full border-collapse text-left text-2xs">
            <thead>
              <tr className="border-border/60 border-b text-muted-foreground">
                {payload.columns.map((c) => (
                  <th className="whitespace-nowrap py-1 pr-2 font-mono font-medium" key={c.name}>
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 100).map((row) => (
                <tr
                  className="border-border/40 border-b last:border-b-0"
                  key={payload.columns.map((c) => String(row[c.name] ?? "")).join("|")}
                >
                  {payload.columns.map((c) => (
                    <td className="max-w-52 truncate py-1 pr-2 font-mono" key={c.name}>
                      {String(row[c.name] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function SapTransportStatusWidget(
  props: CommonWidgetProps & { readonly payload: SapTransportStatusBatchPayload | null },
) {
  return (
    <SapChatWidgetCard
      emptyMessage="Нет данных о переносах."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="transport-status"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="divide-y divide-border/50 text-2xs">
        {(props.payload?.items ?? []).map((item) => (
          <div
            className="flex flex-wrap items-center justify-between gap-2 py-1.5"
            key={item.trkorr}
          >
            <div className="min-w-0 flex-1">
              <button
                className="font-mono font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() =>
                  props.onOpenLink(`sap://transport/${encodeURIComponent(item.trkorr)}`)
                }
                type="button"
              >
                {item.trkorr}
              </button>
              {item.description ? (
                <span className="ml-2 truncate text-muted-foreground">{item.description}</span>
              ) : null}
            </div>
            <SapStmsStagePills stages={item.stages} />
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapAbapUnitWidget(
  props: CommonWidgetProps & { readonly payload: SapAbapUnitPayload | null },
) {
  const payload = props.payload;
  return (
    <SapChatWidgetCard
      emptyMessage="Тесты ABAP Unit не найдены."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="abap-unit"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {payload ? (
        <div className="space-y-1.5 text-2xs">
          <div className="flex flex-wrap items-center gap-2 tabular-nums text-muted-foreground">
            <span className="text-success-foreground">Пройдено: {payload.passed}</span>
            <span className={payload.failed > 0 ? "font-medium text-error-foreground" : undefined}>
              Упало: {payload.failed}
            </span>
            {payload.skipped > 0 ? <span>Пропущено: {payload.skipped}</span> : null}
          </div>
          <div className="divide-y divide-border/50">
            {payload.entries.slice(0, 50).map((e) => (
              <div
                className="flex items-start justify-between gap-2 py-1"
                key={`${e.className}-${e.methodName}-${e.status}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono">
                    {e.className ? `${e.className}=>` : ""}
                    {e.methodName}
                  </div>
                  {e.message ? <div className="text-error-foreground">{e.message}</div> : null}
                </div>
                <SapBadge
                  className="h-4 shrink-0 px-1 text-3xs"
                  variant={e.status === "failed" ? "error" : "secondary"}
                >
                  {e.status}
                </SapBadge>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </SapChatWidgetCard>
  );
}

export function SapSt22DumpWidget(
  props: CommonWidgetProps & { readonly payload: SapSt22DumpPayload | null },
) {
  return (
    <SapChatWidgetCard
      emptyMessage="Дампы ST22 не найдены."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="st22-dump"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="divide-y divide-border/50 text-2xs">
        {(props.payload?.entries ?? []).slice(0, 30).map((d) => (
          <div className="flex flex-wrap items-center justify-between gap-2 py-1.5" key={d.id}>
            <div className="min-w-0 flex-1">
              <button
                className="font-mono font-medium text-error-foreground underline-offset-2 hover:underline"
                onClick={() =>
                  props.onOpenLink(d.sapUri ?? `sap://dump/${encodeURIComponent(d.id)}`)
                }
                type="button"
              >
                {d.errorId}
              </button>
              {d.program ? (
                <span className="ml-2 font-mono text-muted-foreground">{d.program}</span>
              ) : null}
              {d.shortText ? (
                <div className="truncate text-muted-foreground">{d.shortText}</div>
              ) : null}
            </div>
            {d.timestamp ? (
              <span className="shrink-0 font-mono text-muted-foreground">{d.timestamp}</span>
            ) : null}
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapWhereUsedWidget(
  props: CommonWidgetProps & { readonly payload: SapWhereUsedPayload | null },
) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const items = (props.payload?.items ?? []).filter((it) =>
    q.length === 0
      ? true
      : it.objectName.toLowerCase().includes(q) ||
        it.objectType.toLowerCase().includes(q) ||
        (it.snippet?.toLowerCase().includes(q) ?? false),
  );

  return (
    <SapChatWidgetCard
      emptyMessage="Использования не найдены."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      filterPlaceholder="Фильтр объектов…"
      filterValue={filter}
      kind="where-used"
      notice={props.notice}
      onFilterChange={(props.payload?.items.length ?? 0) > 0 ? setFilter : undefined}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="max-h-72 divide-y divide-border/50 overflow-auto text-2xs">
        {items.slice(0, 100).map((it) => (
          <div
            className="flex items-start justify-between gap-2 py-1"
            key={`${it.objectType}-${it.objectName}-${it.line ?? 0}`}
          >
            <div className="min-w-0 flex-1">
              <button
                className="inline-flex items-center gap-1.5 font-mono font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() => props.onOpenLink(it.sapUri)}
                type="button"
              >
                <SapBadge className="h-4 px-1 text-3xs" variant="secondary">
                  {it.objectType}
                </SapBadge>
                <span className="truncate">{it.objectName}</span>
                {it.line ? <span className="text-muted-foreground">:{it.line}</span> : null}
              </button>
              {it.snippet ? (
                <div className="truncate font-mono text-muted-foreground">{it.snippet}</div>
              ) : null}
            </div>
            {it.packageName ? (
              <span className="shrink-0 font-mono text-muted-foreground">{it.packageName}</span>
            ) : null}
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapEnhancementsWidget(
  props: CommonWidgetProps & { readonly payload: SapEnhancementsPayload | null },
) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const items = (props.payload?.items ?? []).filter((it) =>
    q.length === 0
      ? true
      : it.name.toLowerCase().includes(q) || (it.className?.toLowerCase().includes(q) ?? false),
  );

  return (
    <SapChatWidgetCard
      emptyMessage="Реализации расширений не найдены."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      filterPlaceholder="Фильтр реализаций…"
      filterValue={filter}
      kind="enhancements"
      notice={props.notice}
      onFilterChange={(props.payload?.items.length ?? 0) > 0 ? setFilter : undefined}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="max-h-72 divide-y divide-border/50 overflow-auto text-2xs">
        {items.slice(0, 100).map((it) => (
          <div className="flex items-center justify-between gap-2 py-1" key={it.name}>
            <div className="min-w-0 flex-1">
              {it.sapUri ? (
                <button
                  className="truncate font-mono font-medium underline-offset-2 hover:underline"
                  onClick={() => props.onOpenLink(it.sapUri!)}
                  type="button"
                >
                  {it.name}
                </button>
              ) : (
                <span className="truncate font-mono font-medium">{it.name}</span>
              )}
              {it.className ? (
                <span className="ml-2 font-mono text-muted-foreground">{it.className}</span>
              ) : null}
            </div>
            <SapBadge
              className="h-4 shrink-0 px-1 text-3xs"
              variant={it.active ? "secondary" : "outline"}
            >
              {it.active ? "активна" : "неактивна"}
            </SapBadge>
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapVersionTimelineWidget(
  props: CommonWidgetProps & { readonly payload: SapVersionTimelinePayload | null },
) {
  return (
    <SapChatWidgetCard
      emptyMessage="История версий пуста."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="version-timeline"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="max-h-72 divide-y divide-border/50 overflow-auto text-2xs">
        {(props.payload?.versions ?? []).map((v) => (
          <div className="flex flex-wrap items-center justify-between gap-2 py-1" key={v.version}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-mono font-medium">v{v.version}</span>
              <SapBadge
                className="h-4 px-1 text-3xs"
                variant={v.status === "active" ? "secondary" : "outline"}
              >
                {v.status}
              </SapBadge>
              {v.trkorr ? (
                <button
                  className="font-mono text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() =>
                    props.onOpenLink(`sap://transport/${encodeURIComponent(v.trkorr!)}`)
                  }
                  type="button"
                >
                  {v.trkorr}
                </button>
              ) : null}
              {v.description ? (
                <span className="truncate text-muted-foreground">{v.description}</span>
              ) : null}
            </div>
            <span className="shrink-0 font-mono text-muted-foreground">
              {[v.author, v.date].filter(Boolean).join(" ")}
            </span>
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapLocksQueueWidget(
  props: CommonWidgetProps & { readonly payload: SapLocksQueuePayload | null },
) {
  return (
    <SapChatWidgetCard
      emptyMessage="Активных блокировок нет."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="locks-queue"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      <div className="max-h-72 divide-y divide-border/50 overflow-auto text-2xs">
        {(props.payload?.items ?? []).map((it) => (
          <div
            className="flex flex-wrap items-center justify-between gap-2 py-1.5"
            key={`${it.trkorr}-${it.objectName ?? ""}-${it.lockedBy ?? ""}`}
          >
            <div className="min-w-0 flex-1">
              {it.trkorr ? (
                <button
                  className="font-mono font-medium underline-offset-2 hover:underline"
                  onClick={() =>
                    props.onOpenLink(`sap://transport/${encodeURIComponent(it.trkorr)}`)
                  }
                  type="button"
                >
                  {it.trkorr}
                </button>
              ) : null}
              {it.objectName ? <span className="ml-2 font-mono">{it.objectName}</span> : null}
              {it.description ? (
                <span className="ml-2 truncate text-muted-foreground">{it.description}</span>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {(it.lockedBy ?? it.owner) ? (
                <span className="font-mono text-muted-foreground">{it.lockedBy ?? it.owner}</span>
              ) : null}
              {it.stages.length > 0 ? <SapStmsStagePills stages={it.stages} /> : null}
            </div>
          </div>
        ))}
      </div>
    </SapChatWidgetCard>
  );
}

export function SapGenericWidget(
  props: CommonWidgetProps & { readonly payload: Record<string, unknown> | null },
) {
  return (
    <SapChatWidgetCard
      emptyMessage="Нет данных для отображения."
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      kind="generic"
      notice={props.notice}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {props.payload ? (
        <pre className="max-h-60 overflow-auto rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-2xs">
          {JSON.stringify(props.payload, null, 2)}
        </pre>
      ) : null}
    </SapChatWidgetCard>
  );
}
