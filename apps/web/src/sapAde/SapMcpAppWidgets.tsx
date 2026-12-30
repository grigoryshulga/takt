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
import { useState, type ReactNode } from "react";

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
  type SapMcpAppKind,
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

export interface CommonWidgetProps {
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

export interface SapDeclarativeListRow {
  readonly key: string;
  readonly searchText?: string | undefined;
  readonly badge?:
    | { readonly text: string; readonly variant?: "secondary" | "outline" | "error" }
    | undefined;
  readonly title: string;
  readonly titleHref?: string | undefined;
  readonly titleTone?: "error" | undefined;
  readonly inlineMeta?: string | undefined;
  readonly subtext?: string | undefined;
  readonly subtextTone?: "error" | undefined;
  readonly right?: ReactNode;
}

export function SapDeclarativeListWidget(
  props: CommonWidgetProps & {
    readonly kind: SapMcpAppKind;
    readonly emptyMessage: string;
    readonly rows: readonly SapDeclarativeListRow[];
    readonly filterPlaceholder?: string | undefined;
    readonly headerStrip?: ReactNode;
    readonly footerStrip?: ReactNode;
    readonly limit?: number | undefined;
  },
) {
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const visible = (
    q
      ? props.rows.filter((r) =>
          (r.searchText ?? `${r.title} ${r.inlineMeta ?? ""} ${r.subtext ?? ""}`)
            .toLowerCase()
            .includes(q),
        )
      : props.rows
  ).slice(0, props.limit ?? 100);
  return (
    <SapChatWidgetCard
      emptyMessage={props.emptyMessage}
      errorMessage={props.errorMessage}
      expanded={props.expanded}
      filterPlaceholder={props.filterPlaceholder}
      filterValue={filter}
      kind={props.kind}
      notice={props.notice}
      onFilterChange={props.filterPlaceholder && props.rows.length > 0 ? setFilter : undefined}
      onToggle={props.onToggle}
      state={props.state}
      summary={props.summary}
    >
      {props.headerStrip}
      <div className="max-h-72 divide-y divide-border/50 overflow-auto text-2xs">
        {visible.map((r) => (
          <div className="flex flex-wrap items-start justify-between gap-2 py-1" key={r.key}>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {r.badge ? (
                  <SapBadge
                    className="h-4 shrink-0 px-1 text-3xs"
                    variant={r.badge.variant ?? "secondary"}
                  >
                    {r.badge.text}
                  </SapBadge>
                ) : null}
                {r.titleHref ? (
                  <button
                    className={cn(
                      "truncate font-mono font-medium underline-offset-2 hover:underline",
                      r.titleTone === "error" ? "text-error-foreground" : "text-foreground",
                    )}
                    onClick={() => props.onOpenLink(r.titleHref!)}
                    type="button"
                  >
                    {r.title}
                  </button>
                ) : (
                  <span className="truncate font-mono font-medium">{r.title}</span>
                )}
                {r.inlineMeta ? (
                  <span className="truncate font-mono text-muted-foreground">{r.inlineMeta}</span>
                ) : null}
              </div>
              {r.subtext ? (
                <div
                  className={cn(
                    "truncate",
                    r.subtextTone === "error"
                      ? "text-error-foreground"
                      : "font-mono text-muted-foreground",
                  )}
                >
                  {r.subtext}
                </div>
              ) : null}
            </div>
            {r.right ? <div className="flex shrink-0 items-center gap-2">{r.right}</div> : null}
          </div>
        ))}
      </div>
      {props.footerStrip}
    </SapChatWidgetCard>
  );
}

export function SapAtcReportWidget(
  props: CommonWidgetProps & { readonly payload: SapAtcReportPayload | null },
) {
  const [priority, setPriority] = useState<AtcPriorityFilter>("all");
  const [fixBusy, setFixBusy] = useState(false);
  const result = props.payload?.result;
  const filteredResult = result
    ? { ...result, findings: filterAtcFindings(result.findings, priority) }
    : undefined;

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
            onOpenFinding={(f) =>
              props.onOpenLink(
                `sap://object/${encodeURIComponent(f.objectType)}/${encodeURIComponent(f.objectName)}${f.line ? `#L${f.line}` : ""}`,
              )
            }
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
    Boolean(
      payload?.executionId &&
      payload?.confirmationToken &&
      payload?.effectiveCodeDigest &&
      props.callAppTool,
    );
  const confirmDisabled =
    !canAct || busyAction !== null || (Boolean(payload?.commit) && !acknowledgeDbCommit);

  const runAction = async (kind: "confirm" | "dismiss") => {
    if (!props.callAppTool || !payload?.executionId || !payload.confirmationToken) return;
    setBusyAction(kind);
    setActionError(null);
    try {
      const tool =
        kind === "confirm" ? "sap_ui_confirm_code_execute" : "sap_ui_dismiss_code_execute";
      const args =
        kind === "confirm"
          ? {
              executionId: payload.executionId,
              effectiveCodeDigest: payload.effectiveCodeDigest,
              confirmationToken: payload.confirmationToken,
              ...(payload.commit ? { acknowledgeDbCommit: true } : { grantObjectAllowance }),
            }
          : { executionId: payload.executionId, confirmationToken: payload.confirmationToken };
      const res = await props.callAppTool(tool, args);
      const rec = extractSapToolResultRecord(res);
      if (res.isError)
        setActionError(
          typeof rec?.message === "string"
            ? rec.message
            : kind === "confirm"
              ? "Ошибка выполнения ABAP в DEV."
              : "Не удалось отклонить запуск.",
        );
      else {
        setLocalStatus(kind === "confirm" ? "executed" : "dismissed");
        if (kind === "confirm") setExecOutput(rec?.result ?? rec?.output ?? rec);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Ошибка выполнения действия.");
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
            <div className="flex items-center gap-1.5 rounded-md border border-error/40 bg-error-surface px-2.5 py-2 font-medium text-error-foreground">
              <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
              <span>Внимание: изменения будут зафиксированы в БД DEV (DB COMMIT).</span>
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
                  onClick={() => void runAction("confirm")}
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
                  onClick={() => void runAction("dismiss")}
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
  const rows = (payload?.rows ?? []).filter(
    (r) =>
      !q ||
      Object.values(r).some((v) =>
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

export const SapTransportStatusWidget = (
  props: CommonWidgetProps & { readonly payload: SapTransportStatusBatchPayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Нет данных о переносах."
    kind="transport-status"
    rows={(props.payload?.items ?? []).map((it) => ({
      key: it.trkorr,
      title: it.trkorr,
      titleHref: `sap://transport/${encodeURIComponent(it.trkorr)}`,
      inlineMeta: it.description || undefined,
      right: <SapStmsStagePills stages={it.stages} />,
    }))}
  />
);

export const SapAbapUnitWidget = (
  props: CommonWidgetProps & { readonly payload: SapAbapUnitPayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Тесты ABAP Unit не найдены."
    headerStrip={
      props.payload ? (
        <div className="flex flex-wrap items-center gap-2 text-2xs tabular-nums text-muted-foreground">
          <span className="text-success-foreground">Пройдено: {props.payload.passed}</span>
          <span
            className={props.payload.failed > 0 ? "font-medium text-error-foreground" : undefined}
          >
            Упало: {props.payload.failed}
          </span>
          {props.payload.skipped > 0 ? <span>Пропущено: {props.payload.skipped}</span> : null}
        </div>
      ) : null
    }
    kind="abap-unit"
    limit={50}
    rows={(props.payload?.entries ?? []).map((e) => ({
      key: `${e.className}-${e.methodName}-${e.status}`,
      title: `${e.className ? `${e.className}=>` : ""}${e.methodName}`,
      subtext: e.message,
      subtextTone: "error",
      right: (
        <SapBadge
          className="h-4 shrink-0 px-1 text-3xs"
          variant={e.status === "failed" ? "error" : "secondary"}
        >
          {e.status}
        </SapBadge>
      ),
    }))}
  />
);

export const SapSt22DumpWidget = (
  props: CommonWidgetProps & { readonly payload: SapSt22DumpPayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Дампы ST22 не найдены."
    kind="st22-dump"
    limit={30}
    rows={(props.payload?.entries ?? []).map((d) => ({
      key: d.id,
      title: d.errorId,
      titleHref: d.sapUri ?? `sap://dump/${encodeURIComponent(d.id)}`,
      titleTone: "error",
      inlineMeta: d.program,
      subtext: d.shortText,
      right: d.timestamp ? (
        <span className="font-mono text-muted-foreground">{d.timestamp}</span>
      ) : null,
    }))}
  />
);

export const SapWhereUsedWidget = (
  props: CommonWidgetProps & { readonly payload: SapWhereUsedPayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Использования не найдены."
    filterPlaceholder="Фильтр объектов…"
    kind="where-used"
    rows={(props.payload?.items ?? []).map((it) => ({
      key: `${it.objectType}-${it.objectName}-${it.line ?? 0}`,
      badge: { text: it.objectType },
      title: `${it.objectName}${it.line ? `:${it.line}` : ""}`,
      titleHref: it.sapUri,
      subtext: it.snippet,
      searchText: `${it.objectType} ${it.objectName} ${it.snippet ?? ""}`,
      right: it.packageName ? (
        <span className="font-mono text-muted-foreground">{it.packageName}</span>
      ) : null,
    }))}
  />
);

export const SapEnhancementsWidget = (
  props: CommonWidgetProps & { readonly payload: SapEnhancementsPayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Реализации расширений не найдены."
    filterPlaceholder="Фильтр реализаций…"
    kind="enhancements"
    rows={(props.payload?.items ?? []).map((it) => ({
      key: it.name,
      title: it.name,
      titleHref: it.sapUri,
      inlineMeta: it.className,
      searchText: `${it.name} ${it.className ?? ""}`,
      right: (
        <SapBadge
          className="h-4 shrink-0 px-1 text-3xs"
          variant={it.active ? "secondary" : "outline"}
        >
          {it.active ? "активна" : "неактивна"}
        </SapBadge>
      ),
    }))}
  />
);

export const SapVersionTimelineWidget = (
  props: CommonWidgetProps & { readonly payload: SapVersionTimelinePayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="История версий пуста."
    kind="version-timeline"
    rows={(props.payload?.versions ?? []).map((v) => ({
      key: v.version,
      badge: { text: v.status, variant: v.status === "active" ? "secondary" : "outline" },
      title: v.trkorr ? `v${v.version} ${v.trkorr}` : `v${v.version}`,
      titleHref: v.trkorr ? `sap://transport/${encodeURIComponent(v.trkorr)}` : undefined,
      inlineMeta: v.description,
      right: (
        <span className="font-mono text-muted-foreground">
          {[v.author, v.date].filter(Boolean).join(" ")}
        </span>
      ),
    }))}
  />
);

export const SapLocksQueueWidget = (
  props: CommonWidgetProps & { readonly payload: SapLocksQueuePayload | null },
) => (
  <SapDeclarativeListWidget
    {...props}
    emptyMessage="Активных блокировок нет."
    kind="locks-queue"
    rows={(props.payload?.items ?? []).map((it) => ({
      key: `${it.trkorr}-${it.objectName ?? ""}-${it.lockedBy ?? ""}`,
      title: it.trkorr || it.objectName || "",
      titleHref: it.trkorr ? `sap://transport/${encodeURIComponent(it.trkorr)}` : undefined,
      inlineMeta:
        [it.trkorr ? it.objectName : undefined, it.description].filter(Boolean).join(" ") ||
        undefined,
      right: (
        <>
          {(it.lockedBy ?? it.owner) ? (
            <span className="font-mono text-muted-foreground">{it.lockedBy ?? it.owner}</span>
          ) : null}
          {it.stages.length > 0 ? <SapStmsStagePills stages={it.stages} /> : null}
        </>
      ),
    }))}
  />
);

export const SapGenericWidget = (
  props: CommonWidgetProps & { readonly payload: Record<string, unknown> | null },
) => (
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
