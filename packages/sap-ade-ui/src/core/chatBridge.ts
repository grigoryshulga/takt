import { assertionPair, normalizeAbapObjectTarget, type AbapUnitTest } from "./models";
import type { ReconciliationSummary } from "../worktree/reconciliationModel";

export const AUTO_NOTIFY_CHAT_STORAGE_KEY = "sap-ade:auto-notify-chat";

export function readAutoNotifyChatPreference(): boolean {
  if (typeof globalThis.localStorage === "undefined") return true;
  try {
    return globalThis.localStorage.getItem(AUTO_NOTIFY_CHAT_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeAutoNotifyChatPreference(enabled: boolean): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(AUTO_NOTIFY_CHAT_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

export function formatSapObjectUri(type: string, name: string): string {
  const target = normalizeAbapObjectTarget(type, name);
  return `sap://object/${encodeURIComponent(target.type)}/${encodeURIComponent(target.name)}`;
}

export function formatSapTransportUri(trkorr: string): string {
  const primary = trkorr.trim().split(/\s+/)[0] ?? "";
  return `sap://transport/${encodeURIComponent(primary.toUpperCase())}`;
}

export function formatSapDiffUri(
  id: string,
  kind?: "review" | "operation" | "publish" | "object" | undefined,
): string {
  const base = `sap://diff/${encodeURIComponent(id.trim())}`;
  return kind ? `${base}?kind=${kind}` : base;
}

export function formatSapUnitUri(type: string, name: string): string {
  const target = normalizeAbapObjectTarget(type, name);
  return `sap://unit/${encodeURIComponent(target.type)}/${encodeURIComponent(target.name)}`;
}

export type ApprovalChatStatus =
  | "confirmed"
  | "rejected"
  | "partial_stopped"
  | "transport_bound"
  | "reconciled";

export interface ApprovalChatMessageInput {
  readonly status: ApprovalChatStatus;
  readonly title?: string | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly transport?: string | null | undefined;
  readonly proposalId?: string | undefined;
  readonly diffKind?: "review" | "operation" | "publish" | "object" | undefined;
  readonly detail?: string | undefined;
}

const statusPrefix: Readonly<Record<ApprovalChatStatus, string>> = {
  confirmed: "Подтверждено в SAP",
  rejected: "Отклонено без записи в SAP",
  partial_stopped: "Загрузка остановлена (частично)",
  transport_bound: "Запрос привязан к worktree",
  reconciled: "Сверка с SAP и CTS завершена",
};

function primaryTransportCode(value: string | null | undefined): string {
  const code = (value ?? "").trim().split(/\s+/)[0] ?? "";
  if (!code || code === "$TMP") return "";
  return code.toUpperCase();
}

export function formatApprovalChatMessage(input: ApprovalChatMessageInput): string {
  const parts: string[] = [];
  const targetType = input.target?.type?.trim();
  const targetName = input.target?.name?.trim();
  if (targetType && targetName) {
    const normalized = normalizeAbapObjectTarget(targetType, targetName);
    parts.push(
      `[${normalized.type} ${normalized.name}](${formatSapObjectUri(normalized.type, normalized.name)})`,
    );
  } else if (input.title?.trim()) {
    const cleanTitle = input.title.trim();
    if (input.proposalId?.trim()) {
      parts.push(`[${cleanTitle}](${formatSapDiffUri(input.proposalId, input.diffKind)})`);
    } else {
      parts.push(cleanTitle);
    }
  } else if (input.proposalId?.trim()) {
    parts.push(`[Diff SAP](${formatSapDiffUri(input.proposalId, input.diffKind)})`);
  }

  const trkorr = primaryTransportCode(input.transport);
  if (trkorr) {
    parts.push(`запрос [${trkorr}](${formatSapTransportUri(trkorr)})`);
  }
  if (input.detail?.trim() && input.detail.trim() !== trkorr) {
    parts.push(input.detail.trim());
  }
  if (input.status === "partial_stopped") {
    parts.push("[Публикация](sap://worktree/approvals)");
  }

  const headline =
    parts.length > 0
      ? `${statusPrefix[input.status]}: ${parts.join(" · ")}`
      : statusPrefix[input.status];
  return headline;
}

export function formatReconciliationChatMessage(
  summary: ReconciliationSummary,
  planId?: string | undefined,
): string {
  const statusText =
    summary.status === "match"
      ? "совпадает"
      : summary.status === "mismatch"
        ? "есть расхождения"
        : "ошибка чтения";
  const headerParts: string[] = [`Сверка SAP/CTS (${statusText}):`];
  if (summary.targetLabel) {
    const [rawType, ...rest] = summary.targetLabel.trim().split(/\s+/);
    const rawName = rest.join(" ");
    if (rawType && rawName) {
      const normalized = normalizeAbapObjectTarget(rawType, rawName);
      headerParts.push(
        `[${normalized.type} ${normalized.name}](${formatSapObjectUri(normalized.type, normalized.name)})`,
      );
    } else {
      headerParts.push(summary.targetLabel);
    }
  } else {
    headerParts.push(summary.operationTitle);
  }
  const trkorr = primaryTransportCode(summary.transportLabel);
  if (trkorr) {
    headerParts.push(`· запрос [${trkorr}](${formatSapTransportUri(trkorr)})`);
  }
  if (planId?.trim()) {
    headerParts.push(`· [Diff](${formatSapDiffUri(planId, "operation")})`);
  }

  const lines: string[] = [headerParts.join(" ")];
  if (summary.planDiagnostic) {
    lines.push(`Причина: ${summary.planDiagnostic}`);
  }
  if (summary.batchStepLabel) {
    lines.push(`Шаг: ${summary.batchStepLabel}`);
  }

  const notableItems = summary.items.filter((item) => item.status !== "match");
  if (notableItems.length === 0) {
    lines.push(`Проверок: ${summary.totalItems}, все совпадают.`);
  } else {
    for (const item of notableItems.slice(0, 6)) {
      if (item.error) {
        const codePrefix = item.error.code ? `[${item.error.code}] ` : "";
        lines.push(`- ${item.title}: ${codePrefix}${item.error.message}`);
        continue;
      }
      const mismatches = item.fields.filter((field) => field.status === "mismatch");
      if (mismatches.length > 0) {
        const fieldSummary = mismatches
          .slice(0, 4)
          .map((field) => `${field.label}: ожидалось ${field.expected}, в SAP ${field.actual}`)
          .join("; ");
        lines.push(`- ${item.title}${item.subtitle ? ` (${item.subtitle})` : ""}: ${fieldSummary}`);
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
  for (const assertion of test.assertions ?? []) {
    if (typeof assertion.lineNumber === "number" && assertion.lineNumber > 0) {
      return assertion.lineNumber;
    }
    if (typeof assertion.line === "number" && assertion.line > 0) {
      return assertion.line;
    }
  }
  const texts = [
    test.message ?? "",
    ...(test.assertions ?? []).map((assertion) => assertion.message ?? ""),
  ];
  for (const text of texts) {
    const match =
      /(?:line|строка)\s*[:=#]?\s*(\d{1,6})/i.exec(text) ?? /:(\d{1,6})(?:\b|$)/.exec(text);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return undefined;
}

export function extractUnitTestMethod(test: AbapUnitTest): string | undefined {
  if (test.method?.trim()) return test.method.trim();
  const raw = test.name.trim();
  if (!raw) return undefined;
  const arrowIndex = raw.lastIndexOf("=>");
  if (arrowIndex >= 0) {
    const candidate = raw.slice(arrowIndex + 2).trim();
    return candidate || undefined;
  }
  const dotIndex = raw.lastIndexOf(".");
  if (dotIndex >= 0) {
    const candidate = raw.slice(dotIndex + 1).trim();
    return candidate || undefined;
  }
  return raw;
}

export function formatFailedUnitTestsChatMessage(
  objectType: string,
  objectName: string,
  failedTests: readonly AbapUnitTest[],
): string {
  const target = normalizeAbapObjectTarget(objectType, objectName);
  const unitLink = `[ABAP Unit ${target.type} ${target.name}](${formatSapUnitUri(target.type, target.name)})`;
  if (failedTests.length === 0) {
    return `${unitLink}: упавших тестов нет.`;
  }
  const lines: string[] = [`${unitLink}: упало тестов: ${failedTests.length}. Проверь и исправь:`];
  for (const test of failedTests.slice(0, 10)) {
    const line = extractUnitTestLine(test);
    const location = line ? ` (строка ${line})` : "";
    const detailParts: string[] = [];
    if (test.message?.trim()) detailParts.push(test.message.trim());
    for (const assertion of (test.assertions ?? []).slice(0, 2)) {
      const pair = assertionPair(assertion.message);
      if (pair) {
        detailParts.push(`ожидалось ${pair.expected}, получено ${pair.received}`);
      } else if (assertion.expected !== undefined || assertion.actual !== undefined) {
        detailParts.push(
          `ожидалось ${String(assertion.expected ?? "")}, получено ${String(assertion.actual ?? "")}`,
        );
      } else if (assertion.message?.trim()) {
        detailParts.push(assertion.message.trim());
      }
    }
    const suffix = detailParts.length > 0 ? `: ${detailParts.join(" · ")}` : "";
    lines.push(`- \`${test.name}\`${location}${suffix}`);
  }
  if (failedTests.length > 10) {
    lines.push(`- …и ещё ${failedTests.length - 10}`);
  }
  return lines.join("\n");
}
