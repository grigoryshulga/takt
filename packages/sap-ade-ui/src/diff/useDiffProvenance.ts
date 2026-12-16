import {
  hydratePartialDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapDiffDecisionResult } from "../core/sapRpcTypes";
import { confirmOperationTimeoutMs, SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  isAgentTerminalProposal,
  isFatalPreMutationCode,
  orderedDiffFiles,
  pickProposalLifecycleFields,
  readDiffDocument,
  reviewIdentity,
  type DiffApproval,
  type DiffDocument,
  type DiffFileEntry,
  type DiffReviewIdentity,
  type DiffSnapshotPayload,
} from "../core/models";
import { computeRenderedDiffDigest } from "../core/provenance";
import {
  normalizeTerminalApprovalState,
  useSapStore,
  type TerminalApprovalState,
} from "../core/sapStore";
import {
  clearPlanDiffTokensForWorkspace,
  clearRenderedProof,
  clearRenderedProofsForWorkspace,
  prunePlanDiffTokens,
  pruneRenderedProofs,
  recordRenderedProof,
} from "./renderedProofRegistry";
import { isStaleActionError } from "../worktree/worktreeHelpers";

export const uncertainDiffMessage = "Итог операции неизвестен. Проверьте состояние в SAP и CTS.";
export const partialStoppedDiffMessage =
  "Загрузка остановлена до изменения. Проверьте оставшиеся объекты в «Публикации».";
export const failedPreflightDiffMessage = "Ошибка проверки до записи в SAP.";
export const missingApprovalDiffMessage =
  "Заявка на публикацию больше не существует на сервере. Карточка удалена.";

function appendNextAction(message: string, nextAction?: string | undefined): string {
  const base = message.trim();
  const action = nextAction?.trim() ?? "";
  if (!action) return base;
  if (!base) return action;
  if (base.toLowerCase().includes(action.toLowerCase())) return base;
  return `${base} ${action}`;
}

export function shouldAutoCloseDiffAfterDecision(state: string): boolean {
  return state === "confirmed" || state === "rejected" || state === "dismissed";
}

export interface TerminalDiffBanner {
  readonly state: TerminalApprovalState;
  readonly label: string;
  readonly reason?: string | undefined;
  readonly tone: "danger" | "success" | "neutral" | "info" | "warning";
  readonly openPlanId?: string | undefined;
  readonly openPlanLabel?: string | undefined;
  readonly readOnlyBadge?: string | undefined;
}

export interface TerminalDiffBannerContext {
  readonly displayRef?: string | undefined;
  readonly supersededBy?: string | undefined;
  readonly supersededByRef?: string | undefined;
  readonly withdrawReason?: string | undefined;
}

export function resolveTerminalDiffBatchState(input: {
  readonly provenanceStatus?: DiffProvenanceStatus | undefined;
  readonly decisionAction?: "approve" | "reject" | null | undefined;
  readonly outcomeTone?: DiffProvenanceOutcome["tone"] | undefined;
  readonly missing?: boolean | undefined;
  readonly matchedPlanState?: string | null | undefined;
  readonly settledApprovalState?: TerminalApprovalState | null | undefined;
  readonly isSettledInStore?: boolean | undefined;
  readonly payloadState?: string | null | undefined;
  readonly canApprove?: boolean | undefined;
  readonly supersededBy?: string | null | undefined;
  readonly withdrawnByAgent?: boolean | undefined;
  readonly dismissedBy?: string | null | undefined;
}): TerminalApprovalState | null {
  if (input.supersededBy?.trim()) return "superseded";
  if (isAgentTerminalProposal(input)) return "withdrawn";
  if (input.provenanceStatus === "decided") {
    if (input.decisionAction === "reject") return "rejected";
    if (input.outcomeTone === "success") return "confirmed";
  }
  const planTerminal = normalizeTerminalApprovalState(input.matchedPlanState);
  if (planTerminal) return planTerminal;
  if (input.settledApprovalState) return input.settledApprovalState;
  if (input.isSettledInStore) return "dismissed";
  if (input.missing || input.provenanceStatus === "missing") return "dismissed";
  const payloadTerminal = normalizeTerminalApprovalState(input.payloadState);
  if (
    payloadTerminal === "rejected" ||
    payloadTerminal === "dismissed" ||
    payloadTerminal === "superseded" ||
    payloadTerminal === "withdrawn" ||
    payloadTerminal === "failed_preflight"
  ) {
    return payloadTerminal;
  }
  if (payloadTerminal === "confirmed" && input.canApprove !== true) return "confirmed";
  return null;
}

export function formatTerminalDiffBanner(
  state: TerminalApprovalState,
  context?: TerminalDiffBannerContext,
): TerminalDiffBanner {
  const reason = context?.withdrawReason?.trim() || undefined;
  if (state === "superseded") {
    const targetRef = context?.supersededByRef?.trim();
    const targetId = context?.supersededBy?.trim() || undefined;
    return {
      state,
      label: targetRef ? `Заменено на ${targetRef}` : "Заменено на новую версию",
      ...(reason ? { reason } : {}),
      tone: "info",
      ...(targetId ? { openPlanId: targetId } : {}),
      openPlanLabel: targetRef ? `Открыть ${targetRef} →` : "Открыть новую версию →",
    };
  }
  if (state === "withdrawn") {
    const ref = context?.displayRef?.trim();
    return {
      state,
      label: ref ? `${ref} отозван агентом` : "Предложение отозвано агентом",
      ...(reason ? { reason } : {}),
      tone: "warning",
      readOnlyBadge: "Только чтение",
    };
  }
  if (state === "failed_preflight") {
    return {
      state,
      label: "Ошибка проверки до записи в SAP: просмотр только для чтения",
      ...(reason ? { reason } : {}),
      tone: "danger",
      readOnlyBadge: "Ошибка проверки",
    };
  }
  if (state === "rejected") {
    return {
      state,
      label: "Батч отклонён: просмотр только для чтения",
      tone: "danger",
    };
  }
  if (state === "confirmed") {
    return {
      state,
      label: "Батч опубликован: просмотр только для чтения",
      tone: "success",
    };
  }
  return {
    state,
    label: "Батч закрыт: просмотр только для чтения",
    tone: "neutral",
  };
}

export function canSubmitDiffComments(input: {
  readonly terminalState: TerminalApprovalState | null;
  readonly sending: boolean;
  readonly commentCount: number;
  readonly approvalSettledInStore?: boolean | undefined;
}): boolean {
  if (input.terminalState !== null) return false;
  if (input.approvalSettledInStore) return false;
  if (input.sending || input.commentCount <= 0) return false;
  return true;
}

export type DiffProvenanceStatus =
  | "initial"
  | "verifying"
  | "ready"
  | "stale"
  | "uncertain"
  | "missing"
  | "error"
  | "decided";

export interface ParsedDiffFile {
  readonly entry: DiffFileEntry;
  readonly metadata: FileDiffMetadata;
}

export interface ParsedDiffPayload {
  readonly document: DiffDocument;
  readonly rawText: string;
  readonly files: readonly ParsedDiffFile[];
  readonly identity: DiffReviewIdentity | undefined;
  readonly approval: DiffApproval | null | undefined;
  readonly stale: boolean;
  readonly payloadState?: string | undefined;
}

export interface DiffGateDecision {
  readonly canApprove: boolean;
  readonly canReject: boolean;
  readonly reason: string;
}

export interface DiffProvenanceOutcome {
  readonly tone: "success" | "warning" | "danger";
  readonly message: string;
  readonly createdTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly displayRef?: string | undefined;
}

export interface DiffProvenanceController {
  readonly status: DiffProvenanceStatus;
  readonly renderedDigest: string | null;
  readonly message: string;
  readonly errorCode: string | null;
  readonly decisionAction: "approve" | "reject" | null;
  readonly outcome: DiffProvenanceOutcome | null;
  readonly busy: boolean;
  readonly sourceBusy: "openSource" | "refresh" | null;
  readonly stale: boolean;
  readonly uncertain: boolean;
  readonly missing: boolean;
  readonly gate: DiffGateDecision;
  readonly markRendered: () => void;
  readonly approve: () => void;
  readonly reject: () => void;
  readonly openSource: () => void;
  readonly refresh: () => void;
  readonly markReconciled: (message?: string | undefined) => void;
  readonly clearUncertain: (message?: string | undefined) => void;
  readonly recordReconcileDiagnostic: (message: string, code?: string | null | undefined) => void;
  readonly markMissing: (message?: string | undefined) => void;
}

export interface DecisionTransition {
  readonly status: "decided" | "stale" | "uncertain";
  readonly tone?: "success" | "warning" | "danger" | undefined;
  readonly message: string;
  readonly errorCode?: string | undefined;
  readonly settled: boolean;
}

const GENERIC_RPC_CODES = new Set(["rpc_error", "worker_error", "http_error"]);
const SAP_ERROR_CODE_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/;

export function extractSapErrorCode(
  error: unknown,
  fallbackMessage?: string | undefined,
): string | undefined {
  if (error instanceof SapRpcError) {
    const code = error.code.trim();
    if (code && !GENERIC_RPC_CODES.has(code.toLowerCase())) {
      return code.toUpperCase();
    }
    const fromMessage = SAP_ERROR_CODE_RE.exec(error.message)?.[1];
    if (fromMessage) return fromMessage;
    if (error.httpStatus >= 400) return `HTTP_${error.httpStatus}`;
  }
  if (error instanceof Error) {
    const fromError = SAP_ERROR_CODE_RE.exec(error.message)?.[1];
    if (fromError) return fromError;
  }
  if (fallbackMessage) {
    const fromFallback = SAP_ERROR_CODE_RE.exec(fallbackMessage)?.[1];
    if (fromFallback) return fromFallback;
  }
  return undefined;
}

const staleMessage =
  "Снимок сравнения устарел. Обновите его из SAP или заново откройте предпросмотр.";
export const staleMethodMessage =
  "Версия в SAP изменилась. Вернитесь во вкладку «Публикация» и нажмите «Проверить» повторно.";

export function formatStaleDiffMessage(
  approvalKind: DiffApproval["kind"] | undefined,
  rawMessage?: string | undefined,
): string {
  const trimmed = rawMessage?.trim() ?? "";
  if (approvalKind !== "method") {
    return trimmed || staleMessage;
  }
  if (!trimmed || trimmed === staleMessage) {
    return staleMethodMessage;
  }
  if (trimmed.includes("Публикация") && trimmed.includes("Проверить")) {
    return trimmed;
  }
  return `${trimmed} ${staleMethodMessage}`;
}
const doneMessages: Readonly<Record<"approve" | "reject", string>> = {
  approve: "Подтверждено в SAP.",
  reject: "План отклонён.",
};

const MISSING_APPROVAL_MESSAGE_RE =
  /operation not found|not found in this worktree and route|unknown operation/iu;

export function isMissingDiffApprovalMessage(message: string | undefined): boolean {
  return typeof message === "string" && MISSING_APPROVAL_MESSAGE_RE.test(message);
}

/**
 * A rejected diff whose operation disappeared from the server is not an
 * uncertain SAP write: the card itself is gone, so the UI drops it locally.
 */
export function isMissingDiffApprovalError(error: unknown): boolean {
  if (error instanceof SapRpcError) {
    if (error.code === "not_found" || error.httpStatus === 404) return true;
    return isMissingDiffApprovalMessage(error.message);
  }
  return error instanceof Error && isMissingDiffApprovalMessage(error.message);
}

/**
 * The server is authoritative about pending proposals. `operationIds` is the
 * full list of active (unresolved) operation IDs from `sap.operations.list`;
 * `pendingApprovals` is the status-bar count used when only the aggregate
 * number is known.
 */
const SETTLED_OPERATION_STATES = new Set([
  "confirmed",
  "dismissed",
  "rejected",
  "cancelled",
  "canceled",
  "expired",
]);

export function unresolvedOperationIds(
  plans: readonly { readonly id: string; readonly state?: string | undefined }[],
): readonly string[] {
  return plans
    .filter((plan) => !plan.state || !SETTLED_OPERATION_STATES.has(plan.state.toLowerCase()))
    .map((plan) => plan.id);
}

export function isApprovalMissingFromServer(input: {
  readonly approvalId?: string | undefined;
  readonly kind?: string | undefined;
  readonly pendingApprovals?: number | null | undefined;
  readonly operationIds?: readonly string[] | null | undefined;
}): boolean {
  if (!input.approvalId || input.kind !== "operation") return false;
  if (Array.isArray(input.operationIds)) return !input.operationIds.includes(input.approvalId);
  return input.pendingApprovals === 0;
}

export function normalizeDiffPath(path: string): string {
  return path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/^\/+/u, "")
    .replace(/^[ab]\//u, "")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/^\/+/u, "");
}

interface NormalizedDiffSourcePair {
  readonly oldFile: { readonly contents: string; readonly name: string };
  readonly newFile: { readonly contents: string; readonly name: string };
}

function hydrateDiffWithSource(
  parsed: FileDiffMetadata,
  source: NormalizedDiffSourcePair,
): FileDiffMetadata {
  if (!parsed.isPartial) return parsed;
  try {
    if (parsed.type === "change" || parsed.type === "rename-changed") {
      const hydrated = hydratePartialDiff("merge", parsed, source);
      if (!hydrated.isPartial) return hydrated;
    } else if (parsed.type === "rename-pure") {
      const hydrated = hydratePartialDiff("merge", parsed, {
        oldFile: null,
        newFile: source.newFile,
      });
      if (!hydrated.isPartial) return hydrated;
    }
  } catch {
    // Fall through to full re-diff from the complete before/after sources.
  }
  return parseDiffFromFile(source.oldFile, source.newFile);
}

function collectHunkSideContents(
  hunk: FileDiffMetadata["hunks"][number],
  lines: readonly string[],
  side: "addition" | "deletion",
): string | null {
  const parts: string[] = [];
  for (const content of hunk.hunkContent) {
    if (content.type === "context") {
      const start = side === "addition" ? content.additionLineIndex : content.deletionLineIndex;
      const end = start + content.lines;
      if (start < 0 || end > lines.length) return null;
      for (let i = start; i < end; i += 1) {
        parts.push(lines[i]!);
      }
      continue;
    }
    const count = side === "addition" ? content.additions : content.deletions;
    const oppositeCount = side === "addition" ? content.deletions : content.additions;
    if (oppositeCount > 0) return null;
    if (count === 0) continue;
    const start = side === "addition" ? content.additionLineIndex : content.deletionLineIndex;
    const end = start + count;
    if (start < 0 || end > lines.length) return null;
    for (let i = start; i < end; i += 1) {
      parts.push(lines[i]!);
    }
  }
  return parts.join("");
}

function reconstructWholeFileFromPartial(parsed: FileDiffMetadata): FileDiffMetadata | null {
  if (!parsed.isPartial || parsed.hunks.length !== 1) return null;
  const hunk = parsed.hunks[0]!;
  const isWholeNew =
    (parsed.type === "new" || (parsed.prevName === undefined && hunk.deletionCount === 0)) &&
    hunk.deletionCount === 0 &&
    hunk.deletionStart === 0 &&
    hunk.additionStart === 1;
  if (isWholeNew) {
    const contents = collectHunkSideContents(hunk, parsed.additionLines, "addition");
    if (contents === null) return null;
    return parseDiffFromFile({ name: parsed.name, contents: "" }, { name: parsed.name, contents });
  }
  const isWholeDeleted =
    (parsed.type === "deleted" || (parsed.prevName === undefined && hunk.additionCount === 0)) &&
    hunk.additionCount === 0 &&
    hunk.additionStart === 0 &&
    hunk.deletionStart === 1;
  if (isWholeDeleted) {
    const contents = collectHunkSideContents(hunk, parsed.deletionLines, "deletion");
    if (contents === null) return null;
    return parseDiffFromFile({ name: parsed.name, contents }, { name: parsed.name, contents: "" });
  }
  return null;
}

function countHunkLines(metadata: FileDiffMetadata): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const hunk of metadata.hunks) {
    for (const content of hunk.hunkContent) {
      if (content.type === "change") {
        added += content.additions;
        deleted += content.deletions;
      }
    }
  }
  return { added, deleted };
}

function entryFromMetadata(metadata: FileDiffMetadata): DiffFileEntry {
  const stats = countHunkLines(metadata);
  const status =
    metadata.type === "new"
      ? "added"
      : metadata.type === "deleted"
        ? "deleted"
        : metadata.type === "rename-pure"
          ? "renamed"
          : "modified";
  return {
    path: normalizeDiffPath(metadata.name),
    status,
    added: stats.added,
    deleted: stats.deleted,
  };
}

/**
 * ADR-0004: the payload is the canonical `.sap-review.diff` document. Files are
 * kept in the dependency order written by the server; `orderedDiffFiles` only
 * drops header entries without a parsed body and never re-sorts.
 */
export function parseDiffPayload(payload: DiffSnapshotPayload): ParsedDiffPayload {
  const document = readDiffDocument(payload.rawText);
  const parsedFiles = parsePatchFiles(document.patch, { throwOnError: true }).flatMap(
    (patch) => patch.files,
  );
  const normalizedFiles: FileDiffMetadata[] = parsedFiles.map((file) => {
    const name = normalizeDiffPath(file.name);
    const prevName = file.prevName ? normalizeDiffPath(file.prevName) : undefined;
    if (name === file.name && prevName === file.prevName) return file;
    const normalizedPrevName = prevName && prevName !== name ? prevName : undefined;
    const normalizedType =
      file.type === "rename-changed" && !normalizedPrevName ? "change" : file.type;
    const { prevName: _droppedPrevName, ...rest } = file;
    return {
      ...rest,
      name,
      type: normalizedType,
      ...(normalizedPrevName ? { prevName: normalizedPrevName } : {}),
    };
  });
  const headerFiles =
    document.files.length > 0
      ? document.files.map((entry) => {
          const path = normalizeDiffPath(entry.path);
          return path === entry.path ? entry : { ...entry, path };
        })
      : normalizedFiles.map(entryFromMetadata);
  const { byPath, ordered } = orderedDiffFiles(headerFiles, normalizedFiles);
  if (ordered.length !== normalizedFiles.length) {
    throw new Error("Имена файлов в файле .patch и в сводке различаются.");
  }
  const rawSources = document.sources ?? payload.sources ?? [];
  const sourcesByPath = new Map<string, NormalizedDiffSourcePair>();
  const sourcesByLowerPath = new Map<string, NormalizedDiffSourcePair>();
  for (const [path, before, after] of rawSources) {
    const normalized = normalizeDiffPath(path);
    const pair: NormalizedDiffSourcePair = {
      newFile: { contents: after, name: normalized },
      oldFile: { contents: before, name: normalized },
    };
    sourcesByPath.set(normalized, pair);
    const lower = normalized.toLowerCase();
    if (!sourcesByLowerPath.has(lower)) {
      sourcesByLowerPath.set(lower, pair);
    }
  }
  const files = ordered.flatMap((entry) => {
    const parsed = byPath.get(entry.path);
    const prevPath = parsed?.prevName ? normalizeDiffPath(parsed.prevName) : undefined;
    const source =
      sourcesByPath.get(entry.path) ??
      (prevPath ? sourcesByPath.get(prevPath) : undefined) ??
      sourcesByLowerPath.get(entry.path.toLowerCase()) ??
      (prevPath ? sourcesByLowerPath.get(prevPath.toLowerCase()) : undefined);
    if (parsed?.isPartial && source) {
      return [{ entry, metadata: hydrateDiffWithSource(parsed, source) }];
    }
    if (parsed?.isPartial) {
      const reconstructed = reconstructWholeFileFromPartial(parsed);
      if (reconstructed) return [{ entry, metadata: reconstructed }];
    }
    if (parsed) return [{ entry, metadata: parsed }];
    if (!source) return [];
    return [{ entry, metadata: parseDiffFromFile(source.oldFile, source.newFile) }];
  });
  const identity = reviewIdentity(document) ?? reviewIdentity(payload);
  const mergedDocument: DiffDocument = {
    ...document,
    ...pickProposalLifecycleFields(payload),
  };
  const approval =
    document.approval && payload.approval
      ? { ...document.approval, ...pickProposalLifecycleFields(payload.approval) }
      : (document.approval ?? payload.approval);
  const stale = payload.stale === true || document.stale === true || payload.state === "stale";
  return {
    document: mergedDocument,
    rawText: payload.rawText,
    files,
    identity,
    approval,
    stale,
    ...(payload.state ? { payloadState: payload.state } : {}),
  };
}

export function evaluateDiffGate(input: {
  readonly rendered: boolean;
  readonly stale: boolean;
  readonly canApprove: boolean;
  readonly hasApproval: boolean;
  readonly hasIdentity: boolean;
  readonly busy: boolean;
  readonly settled: boolean;
  readonly fatalError?: boolean | undefined;
  readonly uncertain?: boolean | undefined;
  readonly missing?: boolean | undefined;
  readonly approvalKind?: DiffApproval["kind"] | undefined;
}): DiffGateDecision {
  if (!input.hasApproval) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Подтверждение для этого снимка недоступно.",
    };
  }
  if (input.missing) {
    return {
      canApprove: false,
      canReject: !input.busy,
      reason: missingApprovalDiffMessage,
    };
  }
  if (input.uncertain) {
    return { canApprove: false, canReject: false, reason: uncertainDiffMessage };
  }
  if (input.settled) {
    return { canApprove: false, canReject: false, reason: "" };
  }
  if (input.fatalError) {
    return { canApprove: false, canReject: !input.busy, reason: "" };
  }
  if (input.stale) {
    return {
      canApprove: false,
      canReject: !input.busy,
      reason: input.approvalKind === "method" ? staleMethodMessage : staleMessage,
    };
  }
  if (!input.hasIdentity) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Подтверждение для этого снимка недоступно.",
    };
  }
  if (!input.rendered) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Проверяем отображаемый снимок сравнения.",
    };
  }
  const enabled = !input.busy;
  return {
    canApprove: input.canApprove && enabled,
    canReject: enabled,
    reason: input.canApprove ? "" : "Подтверждение для этого снимка недоступно.",
  };
}

export function classifyDecisionState(
  state: string,
  action: "approve" | "reject",
  message?: string | undefined,
  nextAction?: string | undefined,
): DecisionTransition {
  if (state === "confirmed") {
    return {
      message: message ?? doneMessages[action],
      settled: true,
      status: "decided",
      tone: "success",
    };
  }
  if (state === "dismissed" || state === "rejected") {
    return {
      message: message ?? doneMessages.reject,
      settled: true,
      status: "decided",
      tone: "success",
    };
  }
  if (state === "failed_preflight") {
    return {
      message: appendNextAction(message?.trim() || failedPreflightDiffMessage, nextAction),
      settled: true,
      status: "decided",
      tone: "danger",
    };
  }
  if (state === "partial_stopped") {
    return {
      message: message ?? partialStoppedDiffMessage,
      settled: true,
      status: "decided",
      tone: "warning",
    };
  }
  if (state === "stale") {
    return {
      message: message ?? staleMessage,
      settled: false,
      status: "stale",
    };
  }
  const errorCode = extractSapErrorCode(undefined, message);
  return {
    message: message?.trim() || uncertainDiffMessage,
    ...(errorCode ? { errorCode } : {}),
    settled: false,
    status: "uncertain",
    tone: "danger",
  };
}

export function classifyDecisionError(error: unknown): {
  readonly status: "stale" | "uncertain" | "error" | "missing";
  readonly retryAllowed: boolean;
  readonly message: string;
  readonly errorCode?: string | undefined;
  readonly nextAction?: string | undefined;
} {
  if (isMissingDiffApprovalError(error)) {
    return {
      message: missingApprovalDiffMessage,
      retryAllowed: false,
      status: "missing",
    };
  }
  const errorCode = extractSapErrorCode(error);
  if (isStaleActionError(error)) {
    return {
      message: error.message || staleMessage,
      ...(errorCode ? { errorCode } : {}),
      retryAllowed: false,
      status: "stale",
    };
  }
  if (error instanceof SapRpcError) {
    if (error.deterministicRejection && error.reviewState !== "unknown") {
      const nextAction =
        typeof error.details?.nextAction === "string" && error.details.nextAction.trim()
          ? error.details.nextAction.trim()
          : undefined;
      return {
        message: error.message || "Не удалось выполнить действие.",
        ...(errorCode ? { errorCode } : {}),
        ...(nextAction ? { nextAction } : {}),
        retryAllowed: !isFatalPreMutationCode(errorCode),
        status: "error",
      };
    }
    const detail = error.message.trim();
    return {
      message: detail || uncertainDiffMessage,
      ...(errorCode ? { errorCode } : {}),
      retryAllowed: false,
      status: "uncertain",
    };
  }
  const detail = error instanceof Error ? error.message.trim() : "";
  return {
    message: detail || uncertainDiffMessage,
    ...(errorCode ? { errorCode } : {}),
    retryAllowed: false,
    status: "uncertain",
  };
}

export function classifyRenderedError(error: unknown): {
  readonly status: "stale" | "error";
  readonly message: string;
} {
  const failure = classifyDecisionError(error);
  if (failure.status === "stale") {
    return { message: failure.message, status: "stale" };
  }
  return {
    message:
      error instanceof Error && error.message
        ? error.message
        : "Не удалось проверить отображаемый снимок сравнения.",
    status: "error",
  };
}

export async function requestDiffRefresh(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly workspaceId: string;
  readonly identity?: DiffReviewIdentity | undefined;
  readonly operationId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<{
  readonly status: "confirmed" | "stale" | "missing" | "error";
  readonly message: string;
  readonly reopened: boolean;
}> {
  const { client, workspaceId, identity, operationId, signal } = input;
  const reopenOperationDiff = async (): Promise<boolean> => {
    if (!operationId) return false;
    await client.request(
      "sap.operations.diff",
      { workspaceId, id: operationId, refresh: true },
      {
        signal,
        timeoutMs: 120_000,
        caller: { surface: "panel", contributionId: "sap", workspaceId },
      },
    );
    return true;
  };
  try {
    if (!identity) {
      await reopenOperationDiff();
      return { message: "Открыто обновлённое сравнение.", reopened: true, status: "confirmed" };
    }
    const result = await client.request(
      "sap.diff.refresh",
      {
        workspaceId,
        token: identity.token,
        reviewDigest: identity.reviewDigest,
      },
      {
        signal,
        timeoutMs: 120_000,
        caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
      },
    );
    if (result.state === "stale" && (await reopenOperationDiff())) {
      return { message: "Открыто обновлённое сравнение.", reopened: true, status: "confirmed" };
    }
    if (result.state === "confirmed") {
      return {
        message: result.message ?? "Открыто обновлённое сравнение.",
        reopened: true,
        status: "confirmed",
      };
    }
    if (isMissingDiffApprovalMessage(result.message)) {
      return {
        message: missingApprovalDiffMessage,
        reopened: false,
        status: "missing",
      };
    }
    return {
      message: result.message ?? staleMessage,
      reopened: false,
      status: "stale",
    };
  } catch (error) {
    if (isMissingDiffApprovalError(error)) {
      return { message: missingApprovalDiffMessage, reopened: false, status: "missing" };
    }
    const failure = classifyRenderedError(error);
    if (failure.status === "stale") {
      try {
        if (await reopenOperationDiff()) {
          return { message: "Открыто обновлённое сравнение.", reopened: true, status: "confirmed" };
        }
      } catch (reopenError) {
        if (isMissingDiffApprovalError(reopenError)) {
          return { message: missingApprovalDiffMessage, reopened: false, status: "missing" };
        }
        const reopenFailure = classifyRenderedError(reopenError);
        return { message: reopenFailure.message, reopened: false, status: reopenFailure.status };
      }
      return { message: failure.message, reopened: false, status: "stale" };
    }
    return {
      message:
        error instanceof Error && error.message ? error.message : "Не удалось обновить сравнение.",
      reopened: false,
      status: "error",
    };
  }
}

export interface DiffLifecycleController {
  readonly ensure: () => AbortController;
  readonly install: () => AbortController;
  readonly dispose: (controller: AbortController) => void;
}

/**
 * One request lifetime for the mounted diff. `install` always starts a fresh
 * controller so a StrictMode cleanup cannot poison the remount with an aborted
 * signal, and `dispose` only clears the slot it owns.
 */
export function createDiffLifecycleController(): DiffLifecycleController {
  let current: AbortController | null = null;
  return {
    dispose(controller: AbortController) {
      controller.abort();
      if (current === controller) current = null;
    },
    ensure() {
      if (!current || current.signal.aborted) current = new AbortController();
      return current;
    },
    install() {
      if (current) current.abort();
      current = new AbortController();
      return current;
    },
  };
}

export interface DiffDecisionOutcomeInfo {
  readonly action: "approve" | "reject";
  readonly state: string;
  readonly message: string;
  readonly errorCode?: string | undefined;
  readonly nextAction?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly displayRef?: string | undefined;
}

export function buildDiffDecisionOutcomeInfo(
  action: "approve" | "reject",
  result: SapDiffDecisionResult,
  message: string,
): DiffDecisionOutcomeInfo {
  const errorCode = result.errorCode?.trim() || undefined;
  const nextAction = result.nextAction?.trim() || undefined;
  const resolvedMessage = appendNextAction(message, nextAction);
  const createdTransport = result.createdTransport?.trim() || undefined;
  const transport = result.transport?.trim() || undefined;
  const displayRef = result.displayRef?.trim() || undefined;
  return {
    action,
    state: result.state,
    message: resolvedMessage,
    ...(errorCode ? { errorCode } : {}),
    ...(nextAction ? { nextAction } : {}),
    ...(createdTransport ? { createdTransport } : {}),
    ...(transport ? { transport } : {}),
    ...(displayRef ? { displayRef } : {}),
  };
}

export interface UseDiffProvenanceOptions {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly parsed: ParsedDiffPayload;
  readonly nav: { openLocalFile(relativePath: string, line?: number | undefined): void };
  readonly onDecisionSettled?: (() => void | Promise<void>) | undefined;
  readonly onDecisionOutcome?: ((info: DiffDecisionOutcomeInfo) => void) | undefined;
  readonly onDecisionError?:
    | ((info: {
        readonly action: "approve" | "reject";
        readonly message: string;
        readonly errorCode?: string | undefined;
        readonly nextAction?: string | undefined;
      }) => void)
    | undefined;
  readonly onApprovalMissing?: ((message: string) => void) | undefined;
}

export function useDiffProvenance({
  workspaceId,
  client,
  parsed,
  nav,
  onDecisionSettled,
  onDecisionOutcome,
  onDecisionError,
  onApprovalMissing,
}: UseDiffProvenanceOptions): DiffProvenanceController {
  const [status, setStatus] = useState<DiffProvenanceStatus>("initial");
  const [renderedDigest, setRenderedDigest] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [decisionAction, setDecisionAction] = useState<"approve" | "reject" | null>(null);
  const [outcome, setOutcome] = useState<DiffProvenanceOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [sourceBusy, setSourceBusy] = useState<"openSource" | "refresh" | null>(null);
  const [reportedStale, setReportedStale] = useState(false);
  const [refreshedFresh, setRefreshedFresh] = useState(false);
  const [missing, setMissing] = useState(false);
  const [fatalError, setFatalError] = useState(false);
  const startedRef = useRef(false);
  const startedByRef = useRef<AbortController | null>(null);
  const renderedDigestRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const [lifecycle] = useState(createDiffLifecycleController);
  const identity = parsed.identity;
  const approvalId = parsed.approval?.id;

  const ensureController = useCallback((): AbortController => lifecycle.ensure(), [lifecycle]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the component lifetime to in-flight SAP diff RPCs and clears rendered proofs on SAP change events
  useEffect(() => {
    mountedRef.current = true;
    const controller = lifecycle.install();
    if (!renderedDigestRef.current) {
      startedRef.current = false;
      startedByRef.current = null;
    }
    pruneRenderedProofs(workspaceId);
    prunePlanDiffTokens(workspaceId);
    const unsubscribe = client.subscribeEvents((event) => {
      if (event.topic !== "sap.operations.changed" && event.topic !== "sap.binding.changed") {
        return;
      }
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      clearRenderedProofsForWorkspace(workspaceId);
      clearPlanDiffTokensForWorkspace(workspaceId);
    });
    return () => {
      mountedRef.current = false;
      lifecycle.dispose(controller);
      unsubscribe();
    };
  }, [client, lifecycle, workspaceId]);

  const markMissing = useCallback(
    (reason?: string | undefined) => {
      if (approvalId) {
        useSapStore.getState().markApprovalSettled(workspaceId, approvalId, "dismissed");
      }
      if (identity) clearRenderedProof(workspaceId, identity.token);
      setMissing(true);
      setStatus("missing");
      setErrorCode(null);
      setMessage(reason?.trim() || missingApprovalDiffMessage);
      onApprovalMissing?.(reason?.trim() || missingApprovalDiffMessage);
    },
    [approvalId, identity, onApprovalMissing, workspaceId],
  );

  const markRendered = useCallback(() => {
    if (startedRef.current || !identity || !parsed.approval) return;
    const controller = ensureController();
    if (controller.signal.aborted || !mountedRef.current) {
      if (controller.signal.aborted && startedByRef.current === controller) {
        startedByRef.current = null;
        startedRef.current = false;
      }
      return;
    }
    startedRef.current = true;
    startedByRef.current = controller;
    setStatus("verifying");
    const stopBeforeConfirm = (): boolean => {
      if (!controller.signal.aborted) return false;
      if (startedByRef.current === controller) {
        startedByRef.current = null;
        startedRef.current = false;
      }
      return true;
    };
    void (async () => {
      try {
        const digest = await computeRenderedDiffDigest(parsed.rawText);
        if (!mountedRef.current || stopBeforeConfirm()) return;
        const result = await client.request(
          "sap.diff.rendered",
          {
            workspaceId,
            token: identity.token,
            reviewDigest: identity.reviewDigest,
            renderedDigest: digest,
          },
          {
            signal: controller.signal,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        );
        if (!mountedRef.current || stopBeforeConfirm()) return;
        if (result.state === "confirmed") {
          renderedDigestRef.current = digest;
          setRenderedDigest(digest);
          setStatus("ready");
          if (parsed.approval?.canApprove === true && !parsed.stale) {
            recordRenderedProof({
              canApprove: true,
              renderedDigest: digest,
              reviewDigest: identity.reviewDigest,
              token: identity.token,
              workspaceId,
            });
          }
        } else if (result.state === "stale") {
          setReportedStale(true);
          setStatus("stale");
          setMessage(result.message ?? staleMessage);
          clearRenderedProof(workspaceId, identity.token);
        } else if (isMissingDiffApprovalMessage(result.message)) {
          markMissing();
        } else {
          setStatus("error");
          setMessage(result.message ?? "Не удалось проверить отображаемый снимок сравнения.");
        }
      } catch (error) {
        if (!mountedRef.current || stopBeforeConfirm()) return;
        if (isMissingDiffApprovalError(error)) {
          markMissing();
          return;
        }
        const failure = classifyRenderedError(error);
        if (failure.status === "stale") {
          setReportedStale(true);
          setStatus("stale");
          setMessage(failure.message);
          clearRenderedProof(workspaceId, identity.token);
        } else {
          setStatus("error");
          setMessage(failure.message);
        }
      }
    })();
  }, [
    client,
    ensureController,
    identity,
    markMissing,
    parsed.approval,
    parsed.rawText,
    parsed.stale,
    workspaceId,
  ]);

  const approveStepCount = Math.max(
    parsed.files.length,
    parsed.files.reduce((max, file) => Math.max(max, file.entry.stepIndex ?? 0), 0),
  );

  const rejectLocally = useCallback(
    (reason: string) => {
      if (approvalId) {
        useSapStore.getState().markApprovalSettled(workspaceId, approvalId, "rejected");
      }
      if (identity) clearRenderedProof(workspaceId, identity.token);
      setReportedStale(false);
      setStatus("decided");
      setDecisionAction("reject");
      setOutcome({ message: reason, tone: "success" });
      void (async () => {
        await Promise.resolve(onDecisionSettled?.()).catch(() => undefined);
        if (!mountedRef.current) return;
        onDecisionOutcome?.({ action: "reject", state: "dismissed", message: reason });
        if (approvalId) {
          useSapStore.getState().clearDiffApproval(workspaceId, approvalId);
        }
      })();
    },
    [approvalId, identity, onDecisionOutcome, onDecisionSettled, workspaceId],
  );

  const dismissStaleOperationAndRejectLocally = useCallback(() => {
    const operationId = parsed.approval?.kind === "operation" ? approvalId : undefined;
    if (missing || !operationId) {
      rejectLocally(doneMessages.reject);
      return;
    }
    const controller = ensureController();
    if (controller.signal.aborted) return;
    setBusy(true);
    setOutcome(null);
    setErrorCode(null);
    void (async () => {
      try {
        await client.request(
          "sap.operations.dismiss",
          { workspaceId, id: operationId },
          {
            signal: controller.signal,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        );
      } catch {
        // Stale or already-missing operation on server: still drop the card from UI.
      } finally {
        if (mountedRef.current) setBusy(false);
      }
      if (!mountedRef.current || controller.signal.aborted) return;
      rejectLocally(doneMessages.reject);
    })();
  }, [
    approvalId,
    client,
    ensureController,
    missing,
    parsed.approval?.kind,
    rejectLocally,
    workspaceId,
  ]);

  const decide = useCallback(
    (action: "approve" | "reject") => {
      if (action === "reject" && (missing || parsed.stale || reportedStale)) {
        dismissStaleOperationAndRejectLocally();
        return;
      }
      if (!identity || !renderedDigest) {
        if (action === "reject") dismissStaleOperationAndRejectLocally();
        return;
      }
      const controller = ensureController();
      if (controller.signal.aborted) return;
      setBusy(true);
      setOutcome(null);
      setErrorCode(null);
      void (async () => {
        try {
          const result = await client.request(
            action === "approve" ? "sap.diff.approve" : "sap.diff.reject",
            {
              workspaceId,
              token: identity.token,
              reviewDigest: identity.reviewDigest,
              renderedDigest,
              confirmed: true,
            },
            {
              signal: controller.signal,
              ...(action === "approve"
                ? { timeoutMs: confirmOperationTimeoutMs(approveStepCount) }
                : {}),
              caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
            },
          );
          if (!mountedRef.current || controller.signal.aborted) return;
          const transition = classifyDecisionState(
            result.state,
            action,
            result.message,
            result.nextAction,
          );
          if (transition.status === "decided") {
            const outcomeInfo = buildDiffDecisionOutcomeInfo(action, result, transition.message);
            setStatus("decided");
            setDecisionAction(action);
            if (outcomeInfo.errorCode) setErrorCode(outcomeInfo.errorCode);
            setOutcome({
              message: outcomeInfo.message,
              tone: transition.tone ?? "success",
              ...(outcomeInfo.createdTransport
                ? { createdTransport: outcomeInfo.createdTransport }
                : {}),
              ...(outcomeInfo.transport ? { transport: outcomeInfo.transport } : {}),
              ...(outcomeInfo.displayRef ? { displayRef: outcomeInfo.displayRef } : {}),
            });
            clearRenderedProof(workspaceId, identity.token);
            if (transition.settled) {
              if (
                (shouldAutoCloseDiffAfterDecision(result.state) ||
                  result.state === "failed_preflight") &&
                approvalId
              ) {
                useSapStore
                  .getState()
                  .markApprovalSettled(
                    workspaceId,
                    approvalId,
                    action === "reject" ? "rejected" : result.state,
                  );
              }
              await Promise.resolve(onDecisionSettled?.()).catch(() => undefined);
              if (!mountedRef.current || controller.signal.aborted) return;
              onDecisionOutcome?.(outcomeInfo);
            }
          } else if (transition.status === "stale") {
            if (action === "reject") {
              rejectLocally(doneMessages.reject);
              return;
            }
            setReportedStale(true);
            setRefreshedFresh(false);
            setStatus("stale");
            setMessage(transition.message);
            clearRenderedProof(workspaceId, identity.token);
          } else {
            setStatus("uncertain");
            setMessage(transition.message);
            setErrorCode(transition.errorCode ?? null);
            clearRenderedProof(workspaceId, identity.token);
          }
        } catch (error) {
          if (!mountedRef.current || controller.signal.aborted) return;
          const failure = classifyDecisionError(error);
          if (failure.status === "missing") {
            if (action === "reject") {
              rejectLocally(doneMessages.reject);
            } else {
              markMissing();
            }
            return;
          }
          setMessage(appendNextAction(failure.message, failure.nextAction));
          setErrorCode(failure.errorCode ?? null);
          if (failure.status === "stale") {
            if (action === "reject") {
              rejectLocally(doneMessages.reject);
              return;
            }
            setReportedStale(true);
            setRefreshedFresh(false);
            setStatus("stale");
          } else if (failure.status === "error") {
            setStatus("error");
            if (!failure.retryAllowed) {
              setFatalError(true);
              clearRenderedProof(workspaceId, identity.token);
            }
            onDecisionError?.({
              action,
              message: appendNextAction(failure.message, failure.nextAction),
              ...(failure.errorCode ? { errorCode: failure.errorCode } : {}),
              ...(failure.nextAction ? { nextAction: failure.nextAction } : {}),
            });
          } else {
            setStatus("uncertain");
            clearRenderedProof(workspaceId, identity.token);
          }
        } finally {
          if (mountedRef.current) setBusy(false);
        }
      })();
    },
    [
      approvalId,
      approveStepCount,
      client,
      dismissStaleOperationAndRejectLocally,
      ensureController,
      identity,
      markMissing,
      missing,
      onDecisionError,
      onDecisionOutcome,
      onDecisionSettled,
      parsed.stale,
      rejectLocally,
      renderedDigest,
      reportedStale,
      workspaceId,
    ],
  );

  const openSource = useCallback(() => {
    if (!identity || sourceBusy) return;
    const controller = ensureController();
    if (controller.signal.aborted) return;
    setSourceBusy("openSource");
    void (async () => {
      try {
        const result = await client.request(
          "sap.diff.openSource",
          {
            workspaceId,
            token: identity.token,
            reviewDigest: identity.reviewDigest,
          },
          {
            signal: controller.signal,
            timeoutMs: 120_000,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        );
        if (!mountedRef.current || controller.signal.aborted) return;
        if (result.state === "stale") {
          setReportedStale(true);
          setMessage(result.message ?? staleMessage);
          return;
        }
        const path = result.path ?? parsed.document.path;
        if (result.state === "confirmed" && path) nav.openLocalFile(path);
      } catch (error) {
        if (!mountedRef.current || controller.signal.aborted) return;
        setMessage(
          error instanceof Error && error.message ? error.message : "Не удалось открыть исходник.",
        );
      } finally {
        if (mountedRef.current && !controller.signal.aborted) setSourceBusy(null);
      }
    })();
  }, [client, ensureController, identity, nav, parsed.document.path, sourceBusy, workspaceId]);

  const refresh = useCallback(() => {
    if (parsed.approval?.kind === "method") return;
    const operationId = parsed.approval?.kind === "operation" ? parsed.approval.id : undefined;
    if ((!identity && !operationId) || sourceBusy) return;
    const controller = ensureController();
    if (controller.signal.aborted) return;
    setSourceBusy("refresh");
    void (async () => {
      try {
        const outcome = await requestDiffRefresh({
          client,
          identity,
          operationId,
          signal: controller.signal,
          workspaceId,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        if (outcome.status === "confirmed") {
          setReportedStale(false);
          setRefreshedFresh(true);
          setErrorCode(null);
          setStatus(renderedDigestRef.current ? "ready" : "initial");
          setMessage(outcome.message);
        } else if (outcome.status === "missing") {
          markMissing(outcome.message);
        } else if (outcome.status === "stale") {
          setReportedStale(true);
          setRefreshedFresh(false);
          setStatus("stale");
          setMessage(outcome.message);
          if (identity) {
            clearRenderedProof(workspaceId, identity.token);
          }
        } else {
          setStatus("error");
          setMessage(outcome.message);
        }
      } finally {
        if (mountedRef.current && !controller.signal.aborted) setSourceBusy(null);
      }
    })();
  }, [client, ensureController, identity, markMissing, parsed.approval, sourceBusy, workspaceId]);

  const markReconciled = useCallback(
    (reconcileMessage?: string | undefined) => {
      if (approvalId) {
        useSapStore.getState().markApprovalSettled(workspaceId, approvalId, "confirmed");
      }
      setStatus("decided");
      setErrorCode(null);
      setDecisionAction("approve");
      setOutcome({
        message: reconcileMessage?.trim() || "Сверка с SAP и CTS завершена.",
        tone: "success",
      });
      if (identity) clearRenderedProof(workspaceId, identity.token);
      onDecisionSettled?.();
    },
    [approvalId, identity, onDecisionSettled, workspaceId],
  );

  const clearUncertain = useCallback(
    (reconcileMessage?: string | undefined) => {
      setStatus((current) => {
        if (current !== "uncertain") return current;
        return renderedDigest !== null ? "ready" : "initial";
      });
      setErrorCode(null);
      if (reconcileMessage !== undefined) {
        setMessage(reconcileMessage);
      }
    },
    [renderedDigest],
  );

  const recordReconcileDiagnostic = useCallback(
    (diagnosticMessage: string, code?: string | null | undefined) => {
      setMessage(diagnosticMessage);
      if (code !== undefined) setErrorCode(code);
    },
    [],
  );

  const stale = (!refreshedFresh && parsed.stale) || reportedStale;
  const settled = status === "decided";
  const gate = evaluateDiffGate({
    approvalKind: parsed.approval?.kind,
    busy,
    canApprove: parsed.approval?.canApprove === true,
    fatalError,
    hasApproval: Boolean(parsed.approval),
    hasIdentity: Boolean(identity),
    missing,
    rendered: renderedDigest !== null,
    settled,
    stale: stale || status === "stale",
    uncertain: status === "uncertain",
  });
  const statusMessage =
    outcome?.message ??
    (status === "missing"
      ? message || missingApprovalDiffMessage
      : status === "uncertain"
        ? message || uncertainDiffMessage
        : status === "stale" || stale
          ? formatStaleDiffMessage(parsed.approval?.kind, message)
          : status === "error"
            ? message
            : status === "verifying"
              ? "Проверяем отображаемый снимок сравнения."
              : message || gate.reason);

  return {
    status,
    renderedDigest,
    message: statusMessage,
    errorCode,
    decisionAction,
    outcome,
    busy,
    sourceBusy,
    stale: stale || status === "stale",
    uncertain: status === "uncertain",
    missing,
    gate,
    markRendered,
    approve: () => decide("approve"),
    reject: () => decide("reject"),
    openSource,
    refresh,
    markReconciled,
    clearUncertain,
    recordReconcileDiagnostic,
    markMissing,
  };
}
