// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- SAP ADE UI owns debounce timers and wall-clock timestamps in the browser renderer, outside the Effect runtime.
import {
  AUTO_NOTIFY_CHAT_STORAGE_KEY,
  formatApprovalChatMessage,
  formatFailedUnitTestsChatMessage,
  formatReconciliationChatMessage,
  formatSapDiffUri,
  formatSapObjectUri,
  formatSapTransportUri,
  isSyntheticSapTargetType,
  normalizeSapTransportCode,
  type ApprovalChatStatus,
} from "./chatBridge";
import type { SapDiffCommentDraft } from "../diff/diffComments";
import { formatSapDiffCommentsMarkdown } from "../diff/diffComments";
import type { SapLaneNavigation } from "./laneContracts";
import {
  normalizeAbapObjectTarget,
  objectTypeCode,
  type AbapUnitTest,
  type BranchOverlapOwnerMetadata,
  type BranchOverlapReason,
  type BranchOverlapSeverity,
  type BranchOverlapTransition,
  type BugReportStatus,
  type Collision,
} from "./models";
import type { WorkspaceSapSlice } from "./sapStore";
import { parseSapViewKey, type SapViewDescriptor } from "./sapViews";
import type { ReconciliationSummary } from "../worktree/reconciliationModel";

export type SapAgentDeliveryMode = "immediate" | "errors_only" | "draft";

export type SapLandscapeEnv = "DEV" | "TEST" | "PRD";

export const AGENT_DELIVERY_MODE_STORAGE_KEY = "sap-ade:agent-delivery-mode";

export const DEFAULT_SAP_AGENT_DELIVERY_MODE: SapAgentDeliveryMode = "immediate";

export function normalizeSapAgentDeliveryMode(value: unknown): SapAgentDeliveryMode | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "immediate") return "immediate";
  if (normalized === "errors_only") return "errors_only";
  if (normalized === "draft" || normalized === "manual") return "draft";
  return null;
}

export function readAgentDeliveryModePreference(): SapAgentDeliveryMode {
  if (typeof globalThis.localStorage === "undefined") return DEFAULT_SAP_AGENT_DELIVERY_MODE;
  try {
    const stored = normalizeSapAgentDeliveryMode(
      globalThis.localStorage.getItem(AGENT_DELIVERY_MODE_STORAGE_KEY),
    );
    if (stored !== null) return stored;
    const legacy = globalThis.localStorage.getItem(AUTO_NOTIFY_CHAT_STORAGE_KEY);
    if (legacy === "0") return "draft";
    return DEFAULT_SAP_AGENT_DELIVERY_MODE;
  } catch {
    return DEFAULT_SAP_AGENT_DELIVERY_MODE;
  }
}

export function writeAgentDeliveryModePreference(mode: SapAgentDeliveryMode): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(AGENT_DELIVERY_MODE_STORAGE_KEY, mode);
    globalThis.localStorage.setItem(AUTO_NOTIFY_CHAT_STORAGE_KEY, mode === "draft" ? "0" : "1");
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

export interface SapProfileLike {
  readonly system?: string | null | undefined;
  readonly client?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly id?: string | null | undefined;
  readonly environment?: string | null | undefined;
}

/** Normalizes any SAP landscape hint to pure DEV / TEST / PRD (never QAS, never mandant). */
export function normalizeSapLandscapeEnv(
  rawOrProfile: string | SapProfileLike | null | undefined,
  fallbackProfile?: SapProfileLike | null | undefined,
): SapLandscapeEnv | undefined {
  const raw = typeof rawOrProfile === "string" ? rawOrProfile : undefined;
  const profile =
    typeof rawOrProfile === "object" && rawOrProfile !== null ? rawOrProfile : fallbackProfile;
  const candidates: Array<string | null | undefined> = [
    raw,
    profile?.environment,
    profile?.system,
    profile?.label,
    profile?.id,
  ];

  for (const item of candidates) {
    const candidate = (item ?? "").trim().toUpperCase();
    if (!candidate) continue;
    if (
      candidate === "PRD" ||
      candidate === "PROD" ||
      candidate.includes("PROD") ||
      /\bPRD\b/.test(candidate)
    ) {
      return "PRD";
    }
    if (
      candidate === "TEST" ||
      candidate === "TST" ||
      candidate === "QA" ||
      candidate === "QAS" ||
      candidate.includes("TEST") ||
      /\b(?:QAS|TST|QA)\b/.test(candidate)
    ) {
      return "TEST";
    }
    if (candidate === "DEV" || candidate.includes("DEV")) return "DEV";
  }
  return undefined;
}

export interface SapAtcFindingSummary {
  readonly priority?: "P1" | "P2" | "P3" | undefined;
  readonly rule?: string | undefined;
  readonly message: string;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line?: number | undefined;
  readonly severity?: "error" | "warning" | "info" | undefined;
  readonly sapUri?: string | undefined;
}

export interface SapDumpActionSummary {
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | null | undefined;
  readonly exception?: string | null | undefined;
  readonly program?: string | null | undefined;
  readonly objectType?: string | null | undefined;
  readonly objectName?: string | null | undefined;
}

interface SapAgentActionBase {
  readonly eventKey?: string | undefined;
  readonly explicit?: boolean | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
}

export type SapAgentActionEvent =
  | (SapAgentActionBase & {
      readonly kind: "batch_confirmed";
      readonly state?: "confirmed" | "partial_stopped" | "failed_preflight" | undefined;
      readonly proposalId?: string | undefined;
      readonly displayRef?: string | undefined;
      readonly title?: string | undefined;
      readonly target?: { readonly type: string; readonly name: string } | null | undefined;
      readonly transport?: string | null | undefined;
      readonly createdTransport?: string | null | undefined;
      readonly diffKind?: "review" | "operation" | "publish" | "object" | undefined;
      readonly detail?: string | undefined;
      readonly syntaxErrors?: readonly string[] | undefined;
      readonly activationErrors?: readonly string[] | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "batch_rejected";
      readonly proposalId?: string | undefined;
      readonly displayRef?: string | undefined;
      readonly title?: string | undefined;
      readonly target?: { readonly type: string; readonly name: string } | null | undefined;
      readonly transport?: string | null | undefined;
      readonly diffKind?: "review" | "operation" | "publish" | "object" | undefined;
      readonly reason?: string | undefined;
      readonly comments?: readonly SapDiffCommentDraft[] | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "diff_comments";
      readonly proposalId?: string | undefined;
      readonly title?: string | undefined;
      readonly target?: { readonly type: string; readonly name: string } | null | undefined;
      readonly transport?: string | null | undefined;
      readonly comments: readonly SapDiffCommentDraft[];
      readonly markdown?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "worktree_collision";
      readonly collisions: readonly Collision[];
    })
  | (SapAgentActionBase &
      BranchOverlapOwnerMetadata & {
        readonly kind: "worktree_collision_ownership";
        readonly transition: BranchOverlapTransition;
        readonly severity: BranchOverlapSeverity | "none";
        readonly reason: BranchOverlapReason;
        readonly objectKey: string;
        readonly objectType: string;
        readonly objectName: string;
        readonly methods?: readonly string[] | undefined;
        readonly agentSignal: string;
      })
  | (SapAgentActionBase & {
      readonly kind: "st22_analyze";
      readonly dump?: SapDumpActionSummary | undefined;
      readonly markdown: string;
    })
  | (SapAgentActionBase & {
      readonly kind: "unit_fix";
      readonly objectType: string;
      readonly objectName: string;
      readonly failedTests?: readonly AbapUnitTest[] | undefined;
      readonly markdown?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "reconcile_report";
      readonly planId?: string | undefined;
      readonly summary?: ReconciliationSummary | undefined;
      readonly title?: string | undefined;
      readonly target?: { readonly type: string; readonly name: string } | null | undefined;
      readonly transport?: string | null | undefined;
      readonly markdown?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "transport_bound";
      readonly transport: string;
      readonly title?: string | undefined;
      readonly detail?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "atc_fix";
      readonly objectType: string;
      readonly objectName: string;
      readonly trkorr?: string | undefined;
      readonly packageName?: string | undefined;
      readonly variant?: string | undefined;
      readonly findings: readonly SapAtcFindingSummary[];
      readonly markdown?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "bug_report_decision";
      readonly reportId: string;
      readonly status: BugReportStatus;
      readonly title?: string | undefined;
      readonly issueIid?: number | undefined;
      readonly issueUrl?: string | undefined;
      readonly reason?: string | undefined;
      readonly error?: string | undefined;
      readonly updatedAt?: string | undefined;
      readonly agentSignal: string;
    })
  | (SapAgentActionBase & {
      readonly kind: "sap_pr_review_submitted";
      readonly prId: string;
      readonly prNumber?: number | undefined;
      readonly verdict: "comment" | "approve" | "request-changes";
      readonly body?: string | undefined;
      readonly inlineComments?:
        | readonly {
            readonly path: string;
            readonly line: number;
            readonly body: string;
          }[]
        | undefined;
      readonly reviewId?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "sap_pr_state_changed";
      readonly prId: string;
      readonly prNumber?: number | undefined;
      readonly state: "merged" | "needs_attention" | "closed";
      readonly actorKind?: "agent" | "user" | "system" | undefined;
      readonly title?: string | undefined;
      readonly transport?: string | undefined;
      readonly reason?: string | undefined;
      readonly errorCode?: string | undefined;
      readonly errorMessage?: string | undefined;
    })
  | (SapAgentActionBase & {
      readonly kind: "sap_pr_checks_failed";
      readonly prId: string;
      readonly prNumber?: number | undefined;
      readonly commitId?: string | undefined;
      readonly failedChecks: readonly {
        readonly name: string;
        readonly summary?: string | undefined;
      }[];
    })
  | (SapAgentActionBase & {
      readonly kind: "custom";
      readonly title?: string | undefined;
      readonly markdown: string;
      readonly isError?: boolean | undefined;
    });

export type SapAgentDispatchStatus =
  | "sent"
  | "drafted"
  | "fallback_draft"
  | "context_only"
  | "deduplicated"
  | "empty";

export interface SapAgentDispatchResult {
  readonly status: SapAgentDispatchStatus;
  readonly text: string;
  readonly eventKey?: string | undefined;
  readonly dispatchMode?: "auto" | "queue" | "start" | undefined;
  readonly reason?: string | undefined;
}

export interface SapUiModelContext {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
  readonly profileId?: string | undefined;
  readonly profileLabel?: string | undefined;
  readonly transport?: string | undefined;
  readonly activeSurface: "worktree" | "diff" | "repository" | "operations" | "view";
  readonly worktreeTab?: string | undefined;
  readonly activeObject?:
    | {
        readonly type: string;
        readonly name: string;
        readonly method?: string | undefined;
      }
    | undefined;
  readonly activeTable?:
    | {
        readonly tableName: string;
        readonly mode?: "data" | "struct" | undefined;
        readonly where?: string | undefined;
      }
    | undefined;
  readonly activeDump?:
    | {
        readonly date: string;
        readonly time: string;
        readonly user: string;
        readonly runtimeError?: string | undefined;
        readonly program?: string | undefined;
      }
    | undefined;
  readonly activeDiff?:
    | {
        readonly proposalId?: string | undefined;
        readonly title?: string | undefined;
        readonly transport?: string | undefined;
      }
    | undefined;
  readonly lastAction?:
    | {
        readonly kind: SapAgentActionEvent["kind"];
        readonly summary: string;
        readonly at: string;
      }
    | undefined;
  readonly updatedAt?: string | undefined;
}

export const WORKTREE_COLLISION_DEDUP_WINDOW_MS = 60_000;

const MAX_ATTENTION_ERROR_MESSAGE_LENGTH = 320;

function normalizeAttentionErrorMessage(
  rawMessage: string | undefined,
  errorCode: string | undefined,
): string | undefined {
  if (!rawMessage) return undefined;
  let normalized = rawMessage.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;

  const httpMatch = errorCode?.match(/^HTTP_(\d{3})$/u);
  if (httpMatch?.[1]) {
    normalized = normalized
      .replace(
        new RegExp(`^SAP\\s+REST\\s+request\\s+returned\\s+HTTP\\s+${httpMatch[1]}\\s*:\\s*`, "iu"),
        "",
      )
      .trim();
  }
  if (!normalized) return undefined;
  if (errorCode && normalized.toUpperCase() === errorCode.toUpperCase()) {
    return undefined;
  }
  if (normalized.length > MAX_ATTENTION_ERROR_MESSAGE_LENGTH) {
    normalized = `${normalized.slice(0, MAX_ATTENTION_ERROR_MESSAGE_LENGTH - 1).trimEnd()}…`;
  }
  return normalized;
}

function formatAttentionReason(input: {
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}): string | undefined {
  const code = input.errorCode?.trim().toUpperCase() || undefined;
  const message = normalizeAttentionErrorMessage(input.errorMessage, code);
  if (code && message) {
    // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — errorMessage" in Russian wake copy.
    return `${code} — ${message}`;
  }
  const explicitReason = normalizeAttentionErrorMessage(input.reason, code);
  if (code && explicitReason) {
    // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — reason" in Russian wake copy.
    return `${code} — ${explicitReason}`;
  }
  return explicitReason ?? message ?? code;
}

function envTag(env: SapLandscapeEnv | undefined): string {
  return env ? `[${env}] ` : "";
}

function extractWorktreeBasename(rawPath: string | null | undefined): string {
  const trimmed = (rawPath ?? "").trim().replace(/[\\/]+$/u, "");
  if (!trimmed) return "";
  const segments = trimmed.split(/[\\/]+/u).filter(Boolean);
  return segments.at(-1) ?? "";
}

function looksLikeLocalFilesystemPath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith("\\\\");
}

function resolveCollisionOwnerLocation(event: BranchOverlapOwnerMetadata): string {
  for (const candidate of [event.ownerBranch, event.ownerName]) {
    const trimmed = candidate?.trim() ?? "";
    if (!trimmed) continue;
    return looksLikeLocalFilesystemPath(trimmed) ? extractWorktreeBasename(trimmed) : trimmed;
  }
  return extractWorktreeBasename(event.ownerWorktreePath);
}

const HEX_64_RE = /\b[0-9a-f]{64}\b/gi;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const WINDOWS_ABS_PATH_RE = /\b[A-Za-z]:\\(?:[^\s\\'",;)\]]+\\)+([^\s\\'",;)\]]+)\\?/g;
const UNIX_ABS_PATH_RE = /(?<![:\w/])\/(?:[^\s/'",;)\]]+\/)+([^\s/'",;)\]]+)\/?/g;

function sanitizeCollisionAgentSignal(raw: string): string {
  return raw
    .trim()
    .replace(HEX_64_RE, "публикации")
    .replace(UUID_RE, "публикации")
    .replace(WINDOWS_ABS_PATH_RE, "$1")
    .replace(UNIX_ABS_PATH_RE, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatWorktreeCollisionOwnershipMessage(
  event: Extract<SapAgentActionEvent, { readonly kind: "worktree_collision_ownership" }>,
): string {
  const prefix = envTag(event.environment);
  const rawType = event.objectType.trim();
  const rawName = event.objectName.trim();
  const hasValidObject = Boolean(rawType && rawName && !isSyntheticSapTargetType(rawType));

  if (!hasValidObject) {
    const sanitized = sanitizeCollisionAgentSignal(event.agentSignal);
    if (!sanitized) return "";
    return /^\[(?:DEV|TEST|PROD)\]\s/u.test(sanitized) ? sanitized : `${prefix}${sanitized}`;
  }

  const target = normalizeAbapObjectTarget(rawType, rawName);
  const objectRef = `[${target.type} ${target.name}](${formatSapObjectUri(target.type, target.name)})`;
  const methods = (event.methods ?? []).map((item) => item.trim()).filter(Boolean);
  const methodsSuffix = methods.length > 0 ? ` (методы: ${methods.join(", ")})` : "";
  const ownerDisplayRef = event.ownerDisplayRef?.trim() || "";
  const ownerLocation = resolveCollisionOwnerLocation(event);
  const locationSuffix = ownerLocation ? ` (ветка \`${ownerLocation}\`)` : "";

  if (event.transition === "claimed") {
    const ownerLabel = ownerDisplayRef
      ? `публикацией ${ownerDisplayRef}`
      : "подготовленной публикацией";
    const whereSuffix = locationSuffix || (ownerDisplayRef ? "" : " в соседнем worktree");
    return `${prefix}${objectRef}${methodsSuffix} занят ${ownerLabel}${whereSuffix}. Приостанови правки этого объекта.`;
  }

  const reasonText =
    event.reason === "published" ? "изменения опубликованы" : "публикация отменена";
  const ownerLabel = ownerDisplayRef
    ? `публикации ${ownerDisplayRef}`
    : "подготовленной публикации";
  return `${prefix}Блокировка ${ownerLabel}${locationSuffix} с ${objectRef}${methodsSuffix} снята (${reasonText}).`;
}

function formatCollisionLine(collision: Collision): string {
  const target = normalizeAbapObjectTarget(collision.objectType, collision.objectName);
  const objectLink = `[${target.type} ${target.name}](${formatSapObjectUri(target.type, target.name)})`;
  const methods = collision.methods?.filter(Boolean).join(", ");
  const branch = collision.siblingBranch?.trim() || collision.siblingName.trim();
  const parts = [objectLink];
  if (methods) parts.push(`методы: ${methods}`);
  if (branch) parts.push(`ветка \`${branch}\``);
  return `- ${parts.join(" · ")}`;
}

export function formatWorktreeCollisionMessage(
  collisions: readonly Collision[],
  environment?: SapLandscapeEnv | undefined,
): string {
  if (collisions.length === 0) return "";
  const header = `${envTag(environment)}Обнаружено пересечение с другой веткой (${collisions.length}). Проверь пересекающиеся объекты перед продолжением правок:`;
  const lines = collisions.slice(0, 10).map(formatCollisionLine);
  if (collisions.length > 10) {
    lines.push(`- …и ещё ${collisions.length - 10}`);
  }
  return [header, ...lines].join("\n");
}

export function formatAtcFindingsChatMessage(input: {
  readonly objectType: string;
  readonly objectName: string;
  readonly trkorr?: string | undefined;
  readonly packageName?: string | undefined;
  readonly variant?: string | undefined;
  readonly findings: readonly SapAtcFindingSummary[];
  readonly environment?: SapLandscapeEnv | undefined;
}): string {
  const trkorr = normalizeSapTransportCode(input.trkorr);
  const pkg = input.packageName?.trim().toUpperCase() ?? "";
  const target = normalizeAbapObjectTarget(input.objectType, input.objectName);
  const scopeLabel = trkorr
    ? `[CTS ${trkorr}](${formatSapTransportUri(trkorr)})`
    : pkg && !target.name
      ? `[DEVC ${pkg}](${formatSapObjectUri("DEVC", pkg)})`
      : `[${target.type} ${target.name}](${formatSapObjectUri(target.type, target.name)})`;
  const variantSuffix = input.variant?.trim() ? ` (вариант ${input.variant.trim()})` : "";
  if (input.findings.length === 0) {
    return `${envTag(input.environment)}ATC ${scopeLabel}${variantSuffix}: замечаний нет.`;
  }
  const lines: string[] = [
    `${envTag(input.environment)}ATC ${scopeLabel}${variantSuffix}: найдено замечаний: ${input.findings.length}. Исправь:`,
  ];
  for (const finding of input.findings.slice(0, 12)) {
    const locationParts: string[] = [];
    if (finding.objectName?.trim()) {
      const fName = finding.objectName.trim().toUpperCase();
      locationParts.push(finding.line ? `${fName}:${finding.line}` : fName);
    } else if (finding.line) {
      locationParts.push(`строка ${finding.line}`);
    }
    const location = locationParts.length > 0 ? ` (${locationParts.join(", ")})` : "";
    const priorityPrefix = finding.priority ? `${finding.priority} ` : "";
    const rulePrefix = finding.rule?.trim() ? `[${finding.rule.trim()}] ` : "";
    lines.push(`- ${priorityPrefix}${rulePrefix}${finding.message.trim()}${location}`);
  }
  if (input.findings.length > 12) {
    lines.push(`- …и ещё ${input.findings.length - 12}`);
  }
  return lines.join("\n");
}

export function formatSapAgentActionMessage(event: SapAgentActionEvent): string {
  const prefix = envTag(event.environment);
  switch (event.kind) {
    case "batch_confirmed": {
      const status: ApprovalChatStatus =
        event.state === "partial_stopped"
          ? "partial_stopped"
          : event.state === "failed_preflight"
            ? "failed_preflight"
            : "confirmed";
      const headline = `${prefix}${formatApprovalChatMessage({
        status,
        displayRef: event.displayRef,
        title: event.title,
        target: event.target,
        transport: event.transport,
        createdTransport: event.createdTransport,
        proposalId: event.proposalId,
        diffKind: event.diffKind,
        detail: event.detail?.trim() || undefined,
      })}`;
      const errors = [
        ...(event.syntaxErrors ?? []).map((item) => `- Синтаксис: ${item.trim()}`),
        ...(event.activationErrors ?? []).map((item) => `- Активация: ${item.trim()}`),
      ].filter((line) => line.length > 14);
      if (errors.length === 0) return headline;
      return [headline, "Ошибки проверки/активации:", ...errors.slice(0, 10)].join("\n");
    }
    case "batch_rejected": {
      const cleanTransport = normalizeSapTransportCode(event.transport) || undefined;
      const headline = `${prefix}${formatApprovalChatMessage({
        status: "rejected",
        displayRef: event.displayRef,
        title: event.title,
        target: event.target,
        transport: cleanTransport,
        proposalId: event.proposalId,
        diffKind: event.diffKind,
        detail: event.reason,
      })}`;
      const comments = (event.comments ?? []).filter((comment) => comment.text.trim().length > 0);
      if (comments.length === 0) return headline;
      const commentsMarkdown = formatSapDiffCommentsMarkdown({
        title: event.title,
        target: event.target,
        transport: cleanTransport,
        comments,
      });
      return commentsMarkdown ? `${headline}\n\n${commentsMarkdown}` : headline;
    }
    case "diff_comments": {
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      const rendered = formatSapDiffCommentsMarkdown({
        title: event.title,
        target: event.target,
        transport: event.transport,
        comments: event.comments,
      });
      if (!rendered) return "";
      const diffSuffix = event.proposalId?.trim()
        ? `\n[Открыть Diff](${formatSapDiffUri(event.proposalId, "operation")})`
        : "";
      return `${prefix}${rendered}${diffSuffix}`;
    }
    case "worktree_collision":
      return formatWorktreeCollisionMessage(event.collisions, event.environment);
    case "worktree_collision_ownership":
      return formatWorktreeCollisionOwnershipMessage(event);
    case "st22_analyze":
      return event.markdown.trim();
    case "unit_fix": {
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      return `${prefix}${formatFailedUnitTestsChatMessage(
        event.objectType,
        event.objectName,
        event.failedTests ?? [],
      )}`;
    }
    case "reconcile_report": {
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      if (event.summary) {
        return `${prefix}${formatReconciliationChatMessage(event.summary, event.planId)}`;
      }
      return `${prefix}${formatApprovalChatMessage({
        status: "reconciled",
        title: event.title,
        target: event.target,
        transport: event.transport,
        proposalId: event.planId,
        diffKind: "operation",
      })}`;
    }
    case "transport_bound": {
      const trkorr = normalizeSapTransportCode(event.transport);
      if (!trkorr) return "";
      const base = formatApprovalChatMessage({
        status: "transport_bound",
        title: event.title ?? `Запрос ${trkorr}`,
        transport: trkorr,
        detail: event.detail,
      });
      return `${prefix}${base}`;
    }
    case "atc_fix": {
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      return formatAtcFindingsChatMessage({
        objectType: event.objectType,
        objectName: event.objectName,
        ...(event.trkorr ? { trkorr: event.trkorr } : {}),
        ...(event.packageName ? { packageName: event.packageName } : {}),
        ...(event.variant ? { variant: event.variant } : {}),
        findings: event.findings,
        environment: event.environment,
      });
    }
    case "bug_report_decision": {
      const signal = event.agentSignal.trim();
      if (signal) return signal;
      const issuePart = event.issueIid !== undefined ? ` (#${event.issueIid})` : "";
      if (event.status === "submitted" || event.status === "deduplicated") {
        return `Отчёт об ошибке отправлен${issuePart}.`;
      }
      if (event.status === "rejected") {
        return event.reason?.trim()
          ? `Отчёт об ошибке отклонён разработчиком: ${event.reason.trim()}.`
          : "Отчёт об ошибке отклонён разработчиком.";
      }
      if (event.status === "failed" || event.status === "rate_limited") {
        return event.error?.trim()
          ? `Не удалось отправить отчёт об ошибке: ${event.error.trim()}.`
          : "Не удалось отправить отчёт об ошибке.";
      }
      return "";
    }
    case "sap_pr_review_submitted": {
      const ref =
        event.prNumber !== undefined
          ? `[PR#${event.prNumber}](sap://pr/${event.prNumber})`
          : `SAP PR (${event.prId})`;
      const verdictText =
        event.verdict === "approve"
          ? "одобрено"
          : event.verdict === "request-changes"
            ? "запрошены правки"
            : "оставлен комментарий";
      const lines: string[] = [`Ревью ${ref}: ${verdictText}.`];
      if (event.body?.trim()) {
        lines.push(event.body.trim());
      }
      if (event.inlineComments && event.inlineComments.length > 0) {
        for (const item of event.inlineComments) {
          lines.push(`- ${item.path}:${item.line}: ${item.body.trim()}`);
        }
      }
      return lines.join("\n");
    }
    case "sap_pr_state_changed": {
      if (event.state === "closed" && event.actorKind === "agent") {
        return "";
      }
      const ref =
        event.prNumber !== undefined
          ? `[PR#${event.prNumber}](sap://pr/${event.prNumber})`
          : `SAP PR (${event.prId})`;
      const titleSuffix = event.title?.trim() ? ` «${event.title.trim()}»` : "";
      if (event.state === "merged") {
        const trSuffix = event.transport?.trim() ? ` (транспорт ${event.transport.trim()})` : "";
        return `SAP ${ref}${titleSuffix} опубликован в SAP${trSuffix}.`;
      }
      if (event.state === "needs_attention") {
        const detail = formatAttentionReason({
          reason: event.reason,
          errorCode: event.errorCode,
          errorMessage: event.errorMessage,
        });
        if (!detail) {
          return `SAP ${ref}${titleSuffix} требует внимания.`;
        }
        const punctuation = /[.…]$/u.test(detail) ? "" : ".";
        return `SAP ${ref}${titleSuffix} требует внимания: ${detail}${punctuation}`;
      }
      const reasonSuffix = event.reason?.trim() ? `: ${event.reason.trim()}` : "";
      return `SAP ${ref}${titleSuffix} закрыт без публикации${reasonSuffix}.`;
    }
    case "sap_pr_checks_failed": {
      if (event.failedChecks.length === 0) return "";
      const ref =
        event.prNumber !== undefined
          ? `[PR#${event.prNumber}](sap://pr/${event.prNumber})`
          : `SAP PR (${event.prId})`;
      const items = event.failedChecks
        .map((item) => (item.summary?.trim() ? `${item.name} (${item.summary.trim()})` : item.name))
        .join(", ");
      return `Не пройдены обязательные проверки ${ref}: ${items}.`;
    }
    case "custom":
      return event.markdown.trim();
  }
}

export function isErrorOrActionEvent(event: SapAgentActionEvent): boolean {
  switch (event.kind) {
    case "batch_confirmed":
      return (
        event.state === "partial_stopped" ||
        event.state === "failed_preflight" ||
        (event.syntaxErrors?.length ?? 0) > 0 ||
        (event.activationErrors?.length ?? 0) > 0
      );
    case "batch_rejected":
    case "diff_comments":
    case "worktree_collision":
    case "worktree_collision_ownership":
    case "st22_analyze":
    case "unit_fix":
    case "atc_fix":
    case "bug_report_decision":
    case "sap_pr_review_submitted":
    case "sap_pr_checks_failed":
      return true;
    case "sap_pr_state_changed":
      if (event.state === "closed" && event.actorKind === "agent") return false;
      return event.state === "needs_attention" || event.explicit === true;
    case "reconcile_report":
      return event.explicit === true || event.summary?.status !== "match";
    case "transport_bound":
      return false;
    case "custom":
      return event.isError === true || event.explicit === true;
  }
}

export function resolveSapActionRoute(
  event: SapAgentActionEvent,
  mode: SapAgentDeliveryMode,
): "send" | "draft" | "context_only" {
  if (event.explicit === true) return "send";
  if (mode === "draft") return "draft";
  if (mode === "errors_only") {
    return isErrorOrActionEvent(event) ? "send" : "context_only";
  }
  return "send";
}

function stableHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function deriveSapAgentActionEventKey(
  event: SapAgentActionEvent,
  renderedText: string,
): string {
  if (event.eventKey?.trim()) return event.eventKey.trim();
  const suffix = stableHash(renderedText);
  switch (event.kind) {
    case "batch_confirmed":
      return `batch_confirmed:${event.proposalId ?? event.title ?? ""}:${event.state ?? "confirmed"}:${suffix}`;
    case "batch_rejected":
      return `batch_rejected:${event.proposalId ?? event.title ?? ""}:${suffix}`;
    case "diff_comments":
      return `diff_comments:${event.proposalId ?? event.title ?? ""}:${suffix}`;
    case "worktree_collision":
      return `worktree_collision:${event.collisions
        .map((item) => `${item.siblingWorkspaceId}:${item.objectType}:${item.objectName}`)
        .sort()
        .join(",")}`;
    case "worktree_collision_ownership":
      return `worktree_collision_ownership:${event.transition}:${event.objectKey}:${event.ownerWorkspaceId ?? event.ownerBatchId ?? ""}`;
    case "st22_analyze":
      return `st22_analyze:${event.dump ? `${event.dump.date}:${event.dump.time}:${event.dump.user}` : suffix}`;
    case "unit_fix":
      return `unit_fix:${objectTypeCode(event.objectType)}:${event.objectName.trim().toUpperCase()}:${suffix}`;
    case "reconcile_report":
      return `reconcile_report:${event.planId ?? ""}:${suffix}`;
    case "transport_bound":
      return `transport_bound:${normalizeSapTransportCode(event.transport)}:${suffix}`;
    case "atc_fix":
      return `atc_fix:${objectTypeCode(event.objectType)}:${event.objectName.trim().toUpperCase()}:${suffix}`;
    case "bug_report_decision":
      return event.updatedAt?.trim()
        ? `bug_report_decision:${event.reportId}:${event.status}:${event.issueIid ?? ""}:${event.updatedAt.trim()}`
        : `bug_report_decision:${event.reportId}:${event.status}:${event.issueIid ?? ""}`;
    case "sap_pr_review_submitted":
      return `sap_pr_review_submitted:${event.prId}:${event.reviewId ?? event.verdict}:${suffix}`;
    case "sap_pr_state_changed":
      return `sap_pr_state_changed:${event.prId}:${event.state}:${suffix}`;
    case "sap_pr_checks_failed": {
      const signature = [
        ...new Set(
          event.failedChecks.map((item) => item.name.trim().toLowerCase()).filter(Boolean),
        ),
      ]
        .sort()
        .join(",");
      const commitId = event.commitId?.trim();
      return commitId
        ? `sap_pr_checks_failed:${event.prId}:${commitId}:${signature}`
        : `sap_pr_checks_failed:${event.prId}:${signature}:${suffix}`;
    }
    case "custom":
      return `custom:${suffix}`;
  }
}

export interface SapAgentEventDeduplicator {
  tryAcquire(key: string): boolean;
  complete(key: string, succeeded: boolean): void;
  clear(): void;
}

export function createSapAgentEventDeduplicator(options?: {
  readonly windowMs?: number | undefined;
  readonly collisionWindowMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}): SapAgentEventDeduplicator {
  const defaultWindowMs = options?.windowMs ?? 2_500;
  const collisionWindowMs = options?.collisionWindowMs ?? WORKTREE_COLLISION_DEDUP_WINDOW_MS;
  const now = options?.now ?? (() => Date.now());
  const recentExpiresAt = new Map<string, number>();
  const inFlight = new Set<string>();

  const resolveWindowMs = (key: string): number =>
    key.includes("worktree_collision_ownership:") ||
    key.includes("bug_report_decision:") ||
    key.includes("sap_pr_checks_failed:")
      ? collisionWindowMs
      : defaultWindowMs;

  const prune = (ts: number) => {
    for (const [key, expiresAt] of recentExpiresAt.entries()) {
      if (ts >= expiresAt) {
        recentExpiresAt.delete(key);
      }
    }
  };

  return {
    tryAcquire(key: string): boolean {
      const ts = now();
      prune(ts);
      if (inFlight.has(key)) return false;
      const expiresAt = recentExpiresAt.get(key);
      if (expiresAt !== undefined && ts < expiresAt) {
        return false;
      }
      inFlight.add(key);
      return true;
    },
    complete(key: string, succeeded: boolean): void {
      inFlight.delete(key);
      if (succeeded) {
        recentExpiresAt.set(key, now() + resolveWindowMs(key));
      }
    },
    clear(): void {
      recentExpiresAt.clear();
      inFlight.clear();
    },
  };
}

export function summarizeSapActionForContext(
  event: SapAgentActionEvent,
  renderedText: string,
): { readonly kind: SapAgentActionEvent["kind"]; readonly summary: string; readonly at: string } {
  const firstLine = renderedText.split(/\r?\n/)[0]?.trim() ?? "";
  const compact = firstLine.length > 180 ? `${firstLine.slice(0, 179)}…` : firstLine;
  return {
    kind: event.kind,
    summary: compact,
    at: new Date().toISOString(),
  };
}

export function deriveSapUiModelContext(input: {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly slice: WorkspaceSapSlice | null | undefined;
  readonly activeViewDescriptor?: SapViewDescriptor | null | undefined;
  readonly lastAction?: SapUiModelContext["lastAction"];
}): SapUiModelContext | null {
  const { workspaceId, threadId, slice, activeViewDescriptor, lastAction } = input;
  if (!workspaceId) return null;
  const workspace = slice?.workspace ?? null;
  const profile = workspace?.profile;
  const environment = normalizeSapLandscapeEnv(profile);
  const primaryTransport =
    (activeViewDescriptor?.kind === "atc" && activeViewDescriptor.trkorr
      ? normalizeSapTransportCode(activeViewDescriptor.trkorr)
      : "") || normalizeSapTransportCode(workspace?.transports?.[0]);

  let activeSurface: SapUiModelContext["activeSurface"] = "worktree";
  let activeObject: SapUiModelContext["activeObject"];
  let activeTable: SapUiModelContext["activeTable"];
  let activeDump: SapUiModelContext["activeDump"];
  let activeDiff: SapUiModelContext["activeDiff"];

  const openedView = activeViewDescriptor
    ? slice?.openViews[activeViewDescriptor.viewKey]
    : undefined;

  if (activeViewDescriptor) {
    activeSurface = "view";
    if (activeViewDescriptor.kind === "table") {
      const tableDoc = openedView?.kind === "table" ? openedView.document : undefined;
      const tableMode =
        tableDoc?.mode === "data" || tableDoc?.mode === "struct" ? tableDoc.mode : undefined;
      activeTable = {
        tableName: (tableDoc?.tableName ?? activeViewDescriptor.tableName).trim().toUpperCase(),
        ...(tableMode ? { mode: tableMode } : {}),
        ...(tableDoc?.where?.trim() ? { where: tableDoc.where.trim() } : {}),
      };
    } else if (activeViewDescriptor.kind === "dump") {
      const dumpView = openedView?.kind === "dump" ? openedView : undefined;
      activeDump = {
        date: dumpView?.date ?? activeViewDescriptor.date,
        time: dumpView?.time ?? activeViewDescriptor.time,
        user: dumpView?.user ?? activeViewDescriptor.user,
        ...(dumpView?.runtimeError || activeViewDescriptor.runtimeError
          ? { runtimeError: dumpView?.runtimeError ?? activeViewDescriptor.runtimeError }
          : {}),
      };
    } else if (activeViewDescriptor.kind === "dumpsList") {
      const dumpsView = openedView?.kind === "dumpsList" ? openedView : undefined;
      if (dumpsView?.program?.trim()) {
        activeObject = { type: "PROG", name: dumpsView.program.trim().toUpperCase() };
      }
    } else if (activeViewDescriptor.kind === "history") {
      activeObject = {
        type: objectTypeCode(activeViewDescriptor.objectType),
        name: activeViewDescriptor.objectName.trim().toUpperCase(),
      };
    } else if (activeViewDescriptor.kind === "fm") {
      activeObject = {
        type: "FUNC",
        name: activeViewDescriptor.functionName.trim().toUpperCase(),
      };
    } else if (activeViewDescriptor.kind === "atc") {
      if (activeViewDescriptor.scopeKind === "object" && activeViewDescriptor.objectName) {
        activeObject = {
          type: objectTypeCode(activeViewDescriptor.objectType || "CLAS"),
          name: activeViewDescriptor.objectName.trim().toUpperCase(),
        };
      } else if (activeViewDescriptor.scopeKind === "package" && activeViewDescriptor.packageName) {
        activeObject = {
          type: "DEVC",
          name: activeViewDescriptor.packageName.trim().toUpperCase(),
        };
      }
    } else if (
      (activeViewDescriptor.kind === "class" ||
        activeViewDescriptor.kind === "whereUsed" ||
        activeViewDescriptor.kind === "unit" ||
        activeViewDescriptor.kind === "ddic") &&
      activeViewDescriptor.objectType &&
      activeViewDescriptor.objectName
    ) {
      activeObject = {
        type: objectTypeCode(activeViewDescriptor.objectType),
        name: activeViewDescriptor.objectName.trim().toUpperCase(),
      };
    }
  } else if (slice) {
    activeSurface =
      slice.activeSurface === "worktree" ||
      slice.activeSurface === "diff" ||
      slice.activeSurface === "repository" ||
      slice.activeSurface === "operations"
        ? slice.activeSurface
        : "view";
    if (slice.activeSurface === "diff" && slice.activeDiff) {
      const diff = slice.activeDiff;
      const diffProposalId = diff.approval?.id;
      const diffTransport = normalizeSapTransportCode(diff.approval?.transport);
      activeDiff = {
        ...(diffProposalId ? { proposalId: diffProposalId } : {}),
        ...(diff.title ? { title: diff.title } : {}),
        ...(diffTransport ? { transport: diffTransport } : {}),
      };
      if (diff.target?.type && diff.target?.name) {
        activeObject = {
          type: objectTypeCode(diff.target.type),
          name: diff.target.name.trim().toUpperCase(),
        };
      }
    } else if (slice.activeSurface === "repository" && slice.inspectObjectTarget) {
      activeObject = {
        type: objectTypeCode(slice.inspectObjectTarget.type),
        name: slice.inspectObjectTarget.name.trim().toUpperCase(),
      };
    } else if (slice.lastOpenedViewKey && slice.openViews[slice.lastOpenedViewKey]) {
      const fallbackDesc = parseSapViewKey(slice.lastOpenedViewKey);
      if (fallbackDesc?.kind === "table") {
        activeTable = { tableName: fallbackDesc.tableName.trim().toUpperCase() };
      } else if (fallbackDesc?.kind === "dump") {
        activeDump = {
          date: fallbackDesc.date,
          time: fallbackDesc.time,
          user: fallbackDesc.user,
          ...(fallbackDesc.runtimeError ? { runtimeError: fallbackDesc.runtimeError } : {}),
        };
      } else if (
        fallbackDesc &&
        "objectType" in fallbackDesc &&
        "objectName" in fallbackDesc &&
        fallbackDesc.objectType &&
        fallbackDesc.objectName
      ) {
        activeObject = {
          type: objectTypeCode(fallbackDesc.objectType),
          name: fallbackDesc.objectName.trim().toUpperCase(),
        };
      }
    }
  }

  return {
    workspaceId,
    ...(threadId ? { threadId } : {}),
    ...(environment ? { environment } : {}),
    ...(profile?.id ? { profileId: profile.id } : {}),
    ...(profile?.label?.trim() ? { profileLabel: profile.label.trim() } : {}),
    ...(primaryTransport ? { transport: primaryTransport } : {}),
    activeSurface,
    ...(activeSurface === "worktree" && slice?.worktreeTab
      ? { worktreeTab: slice.worktreeTab }
      : {}),
    ...(activeObject ? { activeObject } : {}),
    ...(activeTable ? { activeTable } : {}),
    ...(activeDump ? { activeDump } : {}),
    ...(activeDiff ? { activeDiff } : {}),
    ...(lastAction ? { lastAction } : {}),
  };
}

export function sapUiModelContextSignature(context: SapUiModelContext | null): string {
  if (!context) return "";
  const { updatedAt: _ignored, ...rest } = context;
  return JSON.stringify(rest);
}

export interface SapContextSynchronizer {
  schedule(context: SapUiModelContext | null): void;
  flush(): Promise<void>;
  dispose(): void;
}

export function createSapContextSynchronizer(options: {
  readonly debounceMs?: number | undefined;
  readonly sync: (context: SapUiModelContext) => Promise<void> | void;
}): SapContextSynchronizer {
  const debounceMs = options.debounceMs ?? 350;
  let lastSyncedSignature = "";
  let pendingContext: SapUiModelContext | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const sendNow = async () => {
    if (disposed) return;
    const context = pendingContext;
    pendingContext = null;
    if (!context) return;
    const signature = sapUiModelContextSignature(context);
    if (!signature || signature === lastSyncedSignature) return;
    lastSyncedSignature = signature;
    try {
      await Promise.resolve(
        options.sync({
          ...context,
          updatedAt: context.updatedAt ?? new Date().toISOString(),
        }),
      );
    } catch {
      // Silent best-effort sync: allow retry if the same context is scheduled again later.
      if (lastSyncedSignature === signature) {
        lastSyncedSignature = "";
      }
    }
  };

  return {
    schedule(context: SapUiModelContext | null): void {
      if (disposed || !context) return;
      const signature = sapUiModelContextSignature(context);
      if (!signature || signature === lastSyncedSignature) return;
      pendingContext = context;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void sendNow();
      }, debounceMs);
    },
    async flush(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await sendNow();
    },
    dispose(): void {
      disposed = true;
      pendingContext = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/**
 * Unified UI helper inside `@sap-ade/ui`: prefers `nav.dispatchAgentAction`,
 * falling back to `nav.sendChatMessage` / `nav.insertChatReference` when a host
 * or test fixture only implements legacy callbacks.
 */
export async function dispatchSapAgentActionViaNav(
  nav: Pick<SapLaneNavigation, "dispatchAgentAction" | "sendChatMessage" | "insertChatReference">,
  event: SapAgentActionEvent,
  mode: SapAgentDeliveryMode = DEFAULT_SAP_AGENT_DELIVERY_MODE,
): Promise<SapAgentDispatchResult> {
  if (nav.dispatchAgentAction) {
    return await Promise.resolve(nav.dispatchAgentAction(event));
  }
  const text = formatSapAgentActionMessage(event);
  if (!text) {
    return { status: "empty", text: "" };
  }
  const route = resolveSapActionRoute(event, mode);
  if (route === "context_only") {
    return { status: "context_only", text };
  }
  if (route === "draft") {
    nav.insertChatReference(text);
    return { status: "drafted", text };
  }
  if (nav.sendChatMessage) {
    const sent = await Promise.resolve(nav.sendChatMessage(text));
    if (sent) {
      return { status: "sent", text };
    }
    nav.insertChatReference(text);
    return { status: "fallback_draft", text };
  }
  nav.insertChatReference(text);
  return { status: "drafted", text };
}

export { formatSapTransportUri };
