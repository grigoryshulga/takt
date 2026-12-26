import { assertionPair, normalizeAbapObjectTarget, type AbapUnitTest } from "./models";
import type { ReconciliationSummary } from "../worktree/reconciliationModel";

export const AUTO_NOTIFY_CHAT_STORAGE_KEY = "sap-ade:auto-notify-chat";

export function formatSapObjectUri(type: string, name: string): string {
  const t = normalizeAbapObjectTarget(type, name);
  return `sap://object/${encodeURIComponent(t.type)}/${encodeURIComponent(t.name)}`;
}

export function formatSapTransportUri(trkorr: string): string {
  return `sap://transport/${encodeURIComponent((trkorr.trim().split(/\s+/)[0] ?? "").toUpperCase())}`;
}

export function formatSapDiffUri(
  id: string,
  kind?: "review" | "operation" | "publish" | "object",
): string {
  const base = `sap://diff/${encodeURIComponent(id.trim())}`;
  return kind ? `${base}?kind=${kind}` : base;
}

export function formatSapUnitUri(type: string, name: string): string {
  const t = normalizeAbapObjectTarget(type, name);
  return `sap://unit/${encodeURIComponent(t.type)}/${encodeURIComponent(t.name)}`;
}

export type ApprovalChatStatus =
  | "confirmed"
  | "rejected"
  | "partial_stopped"
  | "failed_preflight"
  | "transport_bound"
  | "reconciled";

export interface ApprovalChatMessageInput {
  readonly status: ApprovalChatStatus;
  readonly displayRef?: string | undefined;
  readonly title?: string | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly transport?: string | null | undefined;
  readonly createdTransport?: string | null | undefined;
  readonly proposalId?: string | undefined;
  readonly diffKind?: "review" | "operation" | "publish" | "object" | undefined;
  readonly detail?: string | undefined;
}

const STATUS_PREFIX: Readonly<Record<ApprovalChatStatus, string>> = {
  confirmed: "Подтверждено в SAP",
  rejected: "Отклонено без записи в SAP",
  partial_stopped: "Загрузка остановлена (частично)",
  failed_preflight: "Ошибка проверки до записи в SAP",
  transport_bound: "Запрос привязан к треду",
  reconciled: "Сверка с SAP и CTS завершена",
};

const SYNTHETIC_TYPES = new Set(["BATCH", "OPERATION", "PUBLISH", "TRKORR"]);

export const isSyntheticSapTargetType = (value: string | null | undefined): boolean =>
  SYNTHETIC_TYPES.has((value ?? "").trim().toUpperCase());

export function normalizeSapTransportCode(value: string | null | undefined): string {
  const code = (value ?? "").trim().split(/\s+/)[0] ?? "";
  return !code || code.startsWith("$") ? "" : code.toUpperCase();
}

export function formatApprovalChatMessage(input: ApprovalChatMessageInput): string {
  const parts: string[] = [];
  const displayRef = input.displayRef?.trim() || "";
  const title = input.title?.trim() || "";
  const proposalId = input.proposalId?.trim() || "";
  const tType = input.target?.type?.trim() || "";
  const tName = input.target?.name?.trim() || "";
  const synthetic = isSyntheticSapTargetType(tType);
  const isBatch =
    tType.toUpperCase() === "BATCH" || Boolean(title && /^пакетная\s+загрузка\b/iu.test(title));
  const isBatchOrOp = input.diffKind === "operation" || isBatch || synthetic;
  const isProposalDiff =
    proposalId.length > 0 &&
    (isBatchOrOp || input.diffKind === "review" || input.diffKind === "publish");

  if (isProposalDiff) {
    parts.push(
      `[${displayRef || (isBatch ? "Публикация" : title) || "Публикация"}](${formatSapDiffUri(proposalId, input.diffKind ?? "operation")})`,
    );
  } else if (isBatchOrOp) {
    parts.push(displayRef || (isBatch ? "Публикация" : title) || "Публикация");
  } else if (tType && tName && !synthetic) {
    const n = normalizeAbapObjectTarget(tType, tName);
    parts.push(`[${n.type} ${n.name}](${formatSapObjectUri(n.type, n.name)})`);
  } else if (displayRef || title) {
    const label = displayRef || title;
    parts.push(proposalId ? `[${label}](${formatSapDiffUri(proposalId, input.diffKind)})` : label);
  } else if (proposalId) {
    parts.push(`[Публикация](${formatSapDiffUri(proposalId, input.diffKind)})`);
  }

  const trkorr =
    normalizeSapTransportCode(input.createdTransport) || normalizeSapTransportCode(input.transport);
  if (trkorr) parts.push(`запрос [${trkorr}](${formatSapTransportUri(trkorr)})`);
  const detail = input.detail?.trim() || "";
  if (detail && detail !== trkorr && !detail.startsWith("$")) parts.push(detail);
  if (input.status === "partial_stopped") parts.push("[Pull Requests](sap://worktree/approvals)");
  return parts.length > 0
    ? `${STATUS_PREFIX[input.status]}: ${parts.join(" · ")}`
    : STATUS_PREFIX[input.status];
}

export function formatReconciliationChatMessage(
  summary: ReconciliationSummary,
  planId?: string,
): string {
  const statusText =
    summary.status === "match"
      ? "совпадает"
      : summary.status === "mismatch"
        ? "есть расхождения"
        : "ошибка чтения";
  const header: string[] = [`Сверка SAP/CTS (${statusText}):`];
  if (summary.targetLabel) {
    const [rt, ...rest] = summary.targetLabel.trim().split(/\s+/);
    const rn = rest.join(" ");
    if (rt && rn && !isSyntheticSapTargetType(rt)) {
      const n = normalizeAbapObjectTarget(rt, rn);
      header.push(`[${n.type} ${n.name}](${formatSapObjectUri(n.type, n.name)})`);
    } else header.push(summary.targetLabel);
  } else header.push(summary.operationTitle);
  const tr = normalizeSapTransportCode(summary.transportLabel);
  if (tr) header.push(`· запрос [${tr}](${formatSapTransportUri(tr)})`);
  if (planId?.trim()) header.push(`· [Diff](${formatSapDiffUri(planId, "operation")})`);

  const lines: string[] = [header.join(" ")];
  if (summary.planDiagnostic) lines.push(`Причина: ${summary.planDiagnostic}`);
  if (summary.batchStepLabel) lines.push(`Шаг: ${summary.batchStepLabel}`);
  const notable = summary.items.filter((i) => i.status !== "match");
  if (notable.length === 0) {
    lines.push(`Проверок: ${summary.totalItems}, все совпадают.`);
  } else {
    for (const item of notable.slice(0, 6)) {
      if (item.error) {
        lines.push(
          `- ${item.title}: ${item.error.code ? `[${item.error.code}] ` : ""}${item.error.message}`,
        );
        continue;
      }
      const mismatches = item.fields.filter((f) => f.status === "mismatch");
      if (mismatches.length > 0) {
        lines.push(
          `- ${item.title}${item.subtitle ? ` (${item.subtitle})` : ""}: ${mismatches
            .slice(0, 4)
            .map((f) => `${f.label}: ожидалось ${f.expected}, в SAP ${f.actual}`)
            .join("; ")}`,
        );
      } else if (item.summaryText) {
        lines.push(`- ${item.title}: ${item.summaryText}`);
      }
    }
  }
  return lines.join("\n");
}

export function extractUnitTestLine(test: AbapUnitTest): number | undefined {
  if (typeof test.lineNumber === "number" && test.lineNumber > 0) return test.lineNumber;
  if (typeof test.line === "number" && test.line > 0) return test.line;
  for (const a of test.assertions ?? []) {
    if (typeof a.lineNumber === "number" && a.lineNumber > 0) return a.lineNumber;
    if (typeof a.line === "number" && a.line > 0) return a.line;
  }
  for (const text of [test.message ?? "", ...(test.assertions ?? []).map((a) => a.message ?? "")]) {
    const m = /(?:line|строка)\s*[:=#]?\s*(\d{1,6})/i.exec(text) ?? /:(\d{1,6})(?:\b|$)/.exec(text);
    const parsed = m?.[1] ? Number.parseInt(m[1], 10) : 0;
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function extractUnitTestMethod(test: AbapUnitTest): string | undefined {
  if (test.method?.trim()) return test.method.trim();
  const raw = test.name.trim();
  if (!raw) return undefined;
  const sep = raw.lastIndexOf("=>") >= 0 ? raw.lastIndexOf("=>") + 2 : raw.lastIndexOf(".") + 1;
  return (sep > 0 ? raw.slice(sep).trim() : raw) || undefined;
}

export function formatFailedUnitTestsChatMessage(
  objectType: string,
  objectName: string,
  failedTests: readonly AbapUnitTest[],
): string {
  const t = normalizeAbapObjectTarget(objectType, objectName);
  const link = `[ABAP Unit ${t.type} ${t.name}](${formatSapUnitUri(t.type, t.name)})`;
  if (failedTests.length === 0) return `${link}: упавших тестов нет.`;
  const lines = [`${link}: упало тестов: ${failedTests.length}. Проверь и исправь:`];
  for (const test of failedTests.slice(0, 10)) {
    const line = extractUnitTestLine(test);
    const details: string[] = [];
    if (test.message?.trim()) details.push(test.message.trim());
    for (const a of (test.assertions ?? []).slice(0, 2)) {
      const pair = assertionPair(a.message);
      if (pair) details.push(`ожидалось ${pair.expected}, получено ${pair.received}`);
      else if (a.expected !== undefined || a.actual !== undefined)
        details.push(`ожидалось ${String(a.expected ?? "")}, получено ${String(a.actual ?? "")}`);
      else if (a.message?.trim()) details.push(a.message.trim());
    }
    lines.push(
      `- \`${test.name}\`${line ? ` (строка ${line})` : ""}${details.length ? `: ${details.join(" · ")}` : ""}`,
    );
  }
  if (failedTests.length > 10) lines.push(`- …и ещё ${failedTests.length - 10}`);
  return lines.join("\n");
}
