import type {
  PullRequestActor,
  PullRequestCapabilities,
  PullRequestChecksState,
  PullRequestComment,
  PullRequestCommit,
  PullRequestMergeCapabilities,
  PullRequestMergeability,
  PullRequestReviewThread,
  PullRequestViewerPermissions,
} from "@t3tools/contracts";
import { parseDiffFilePaths as parseGitDiffFilePaths } from "@t3tools/source-control-core/server/diffFileRevisions";
import {
  PullRequestProviderError,
  tailLogLines,
  type ProviderChangeRequest,
  type ProviderChangeRequestActivity,
  type ProviderChangeRequestDetail,
  type ProviderChangeRequestPage,
  type ProviderChangeRequestSummary,
  type ProviderCheck,
  type ProviderCheckLog,
  type ProviderCheckRerun,
  type ProviderDiffFilePaths,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { userFacingSourceControlDetail } from "@t3tools/source-control-core/server/SourceControlProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { SAP_PR_HOST, SAP_PR_PROVIDER_KIND, parseSapPullRequestUrl } from "../shared/definition.ts";
import {
  getActiveSapPullRequestBridge,
  normalizeSapPrRepository,
  parseSapPrProfileId,
  type SapPrActor,
  type SapPrCheck,
  type SapPrComment,
  type SapPrCommit,
  type SapPrEvent,
  type SapPrReviewThread,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "./bridge.ts";
import {
  getSapPrParentMergeBlock,
  mapSapPrStateToPullRequestState,
  resolveSapPrBranches,
  resolveSapPrStack,
  sapPrCanonicalUrl,
} from "./stack.ts";

const ADR_0003_MCP_MERGE_FORBIDDEN_DETAIL =
  "ADR-0003: публикацию SAP PR может запускать только человек из UI Takt.";
const ADR_0003_AUTO_MERGE_FORBIDDEN_DETAIL =
  "ADR-0003: auto-merge для SAP PR запрещён политикой безопасности.";
const BRIDGE_UNAVAILABLE_DETAIL = "Подключите профиль SAP в настройках SAP ADE.";

/**
 * Shares the exact service key with `apps/server/src/mcp/McpInvocationContext.ts` so the
 * provider can detect MCP-originated fibers without importing `apps/server`.
 */
export class SapPrMcpInvocationMarker extends Context.Service<SapPrMcpInvocationMarker, unknown>()(
  // oxlint-disable-next-line effecttsgo/deterministic-keys -- Must match apps/server/src/mcp/McpInvocationContext.ts key verbatim without importing apps/server.
  "t3/mcp/McpInvocationContext",
) {}

export function isCurrentFiberMcpInvocation(): boolean {
  const fiber = Fiber.getCurrent();
  return (
    fiber !== undefined &&
    Context.getOrUndefined(fiber.context, SapPrMcpInvocationMarker) !== undefined
  );
}

export const SAP_PR_CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: ["merge", "close", "ready", "draft"],
  mergeMethods: ["merge"],
  deleteBranch: false,
  search: true,
  reactions: false,
  labels: false,
  stacks: true,
  stackActions: false,
  stackAutoMerge: false,
  review: {
    inlineComment: true,
    rangeComment: false,
    reply: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
  },
  reviewers: {
    request: false,
    listCandidates: false,
  },
  edit: {
    changeRequest: true,
    comment: false,
  },
};

export interface SapPullRequestProviderOptions {
  readonly getBridge?: () => SapPullRequestBridge | null;
  readonly isMcpInvocation?: () => boolean;
}

function readErrorProperty(cause: unknown, key: string): unknown {
  return typeof cause === "object" && cause !== null && key in cause
    ? (cause as Record<string, unknown>)[key]
    : undefined;
}

const isPullRequestProviderError = Schema.is(PullRequestProviderError);

function mapBridgeError(operation: string, cause: unknown): PullRequestProviderError {
  if (isPullRequestProviderError(cause)) return cause;

  const rawCode = readErrorProperty(cause, "code");
  const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
  const rawRetryAt = readErrorProperty(cause, "retryAt");
  const retryAt =
    typeof rawRetryAt === "number" && Number.isFinite(rawRetryAt) ? rawRetryAt : undefined;

  let reason: PullRequestProviderError["reason"] = "failed";
  let fallbackDetail = `Ошибка SAP PR в операции ${operation}.`;
  if (code === "SAP_PR_NOT_FOUND" || code === "NOT_FOUND") {
    reason = "not-found";
    fallbackDetail = "SAP PR не найден.";
  } else if (
    code.startsWith("ADR_0003_") ||
    code === "FORBIDDEN" ||
    code === "SAP_PR_PARENT_NOT_MERGED" ||
    code === "LANDSCAPE_WRITE_FORBIDDEN"
  ) {
    reason = "forbidden";
    fallbackDetail = "Операция SAP PR запрещена политикой безопасности или состоянием стека.";
  } else if (code === "UNAUTHENTICATED" || code === "SAP_NOT_CONFIGURED") {
    reason = "unauthenticated";
    fallbackDetail = BRIDGE_UNAVAILABLE_DETAIL;
  } else if (code === "RATE_LIMITED") {
    reason = "rate-limited";
    fallbackDetail = "Превышен лимит запросов к SAP PR. Повторите позже.";
  } else if (code === "SAP_PR_BINARY_FILE") {
    fallbackDetail = "Неизменённые строки недоступны для бинарного файла.";
  } else if (code === "SAP_PR_CONTENT_TRUNCATED") {
    fallbackDetail = "Исходный файл слишком большой и был усечён; неизменённые строки недоступны.";
  }

  return new PullRequestProviderError({
    provider: SAP_PR_PROVIDER_KIND,
    operation,
    reason,
    detail: userFacingSourceControlDetail(cause) ?? fallbackDetail,
    ...(retryAt === undefined ? {} : { retryAt }),
    cause,
  });
}

function toActor(actor: SapPrActor | null | undefined): PullRequestActor | null {
  if (!actor) return null;
  const login = actor.login.trim();
  if (login.length === 0) return null;
  return {
    login,
    name: actor.name ?? null,
    avatarUrl: actor.avatarUrl ?? null,
    ...(actor.isBot === undefined ? {} : { isBot: actor.isBot }),
  };
}

function toCheck(check: SapPrCheck): ProviderCheck {
  return {
    name: check.name,
    status: check.status,
    description: check.description ?? null,
    url: check.url ?? null,
    ...(check.required === undefined ? {} : { required: check.required }),
    ...(check.id === undefined ? {} : { nativeId: check.id }),
  };
}

function computeChecksState(checks: ReadonlyArray<SapPrCheck>): PullRequestChecksState | null {
  if (checks.length === 0) return null;
  if (
    checks.some(
      (check) =>
        check.status === "failure" ||
        check.status === "cancelled" ||
        check.status === "action-required",
    )
  ) {
    return "failing";
  }
  if (checks.some((check) => check.status === "pending")) {
    return "pending";
  }
  return "passing";
}

const TRANSPORT_UNRESOLVED_CODES = new Set([
  "transport_lookup_failed",
  "ambiguous_created_transport",
  "transport_adopt_failed",
  "transport_create_outcome_unknown",
  "transport_unresolved",
]);

function splitRecoveryReasonCodes(raw: string | null | undefined): readonly string[] {
  if (!raw) return [];
  return raw
    .split(";")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
}

function isTransportUnresolvedReasonCode(raw: string | null | undefined): boolean {
  return splitRecoveryReasonCodes(raw).some((token) => TRANSPORT_UNRESOLVED_CODES.has(token));
}

function isReconcileOrCtsBlockedReasonCode(raw: string | null | undefined): boolean {
  return splitRecoveryReasonCodes(raw).some(
    (lower) =>
      lower === "reconcile_unknown" ||
      lower === "reconcile_start_failed" ||
      lower.startsWith("reconcile_start_failed ") ||
      lower.startsWith("reconcile_start_failed:") ||
      lower === "reconcile_required" ||
      lower.startsWith("reconcile_required ") ||
      lower.startsWith("reconcile_required:") ||
      lower === "sap_pr_pending_publication" ||
      lower.startsWith("sap_pr_pending_publication ") ||
      lower.startsWith("sap_pr_pending_publication:") ||
      lower === "cts_missing" ||
      lower.startsWith("cts_missing ") ||
      lower === "cts_transport_mismatch" ||
      lower.startsWith("cts_transport_mismatch ") ||
      lower === "cts_unknown" ||
      lower.startsWith("cts_unknown ") ||
      lower === "cts_transport_unverified" ||
      lower.startsWith("cts_transport_unverified ") ||
      lower === "cts_transport_missing" ||
      lower.startsWith("cts_transport_missing ") ||
      lower === "cts_not_required_rejected" ||
      lower.startsWith("cts_not_required_rejected ") ||
      lower === "cts_unverified" ||
      lower.startsWith("cts_unverified "),
  );
}

function hasSapPrSafetyBlock(pr: SapPullRequestRecord): boolean {
  if (pr.state !== "open" && pr.state !== "needs_attention") return false;
  if (pr.recoveryBlock?.active === true) return true;
  if (pr.pendingPublication === true) return true;
  if (
    pr.pendingPublication &&
    typeof pr.pendingPublication === "object" &&
    pr.pendingPublication.active === true
  ) {
    return true;
  }
  const hasResolvedTransport = Boolean(pr.resolvedTransport?.trim());
  const reconcile = pr.reconcileReport;
  if (reconcile) {
    if (
      (typeof reconcile.unknownSteps === "number" && reconcile.unknownSteps > 0) ||
      reconcile.outcome === "unknown" ||
      isReconcileOrCtsBlockedReasonCode(reconcile.conflictReason) ||
      (!hasResolvedTransport && isTransportUnresolvedReasonCode(reconcile.conflictReason))
    ) {
      return true;
    }
  }
  if (isReconcileOrCtsBlockedReasonCode(pr.mergeJob?.errorCode)) {
    return true;
  }
  if (!hasResolvedTransport) {
    if (
      pr.pendingTransportCreate === true ||
      Boolean(pr.transportCreateAttemptedAt?.trim()) ||
      pr.mergeJob?.pendingTransportCreate === true ||
      Boolean(pr.mergeJob?.transportCreateAttemptedAt?.trim()) ||
      pr.mergeJob?.phase?.trim().toLowerCase() === "creating_transport" ||
      isTransportUnresolvedReasonCode(pr.mergeJob?.errorCode)
    ) {
      return true;
    }
  }
  return false;
}

function computeMergeability(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): PullRequestMergeability {
  if (pr.state === "needs_attention" || hasSapPrSafetyBlock(pr)) return "conflicting";
  if (pr.state !== "open") return "unknown";
  if (getSapPrParentMergeBlock(pr, allPrs) !== null) return "unknown";
  if (computeChecksState(pr.checks) === "failing") return "unknown";
  return "mergeable";
}

function computeViewerPermissions(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  mcpInvocation: boolean,
): PullRequestViewerPermissions {
  const actions: Array<"merge" | "close" | "ready" | "draft"> = [];

  if (pr.state === "open") {
    if (pr.isDraft) {
      actions.push("ready", "close");
    } else {
      if (
        !mcpInvocation &&
        !hasSapPrSafetyBlock(pr) &&
        getSapPrParentMergeBlock(pr, allPrs) === null
      ) {
        actions.push("merge");
      }
      actions.push("draft", "close");
    }
  } else if (pr.state === "needs_attention") {
    actions.push("close");
  }

  return {
    actions,
    comment: true,
    resolve: true,
    verdicts: ["comment", "approve", "request-changes"],
    requestReviewers: false,
    labels: false,
    editChangeRequest: pr.state === "open",
  };
}

function computeMergeCapabilities(
  permissions: PullRequestViewerPermissions,
): PullRequestMergeCapabilities {
  return {
    merge: permissions.actions.includes("merge"),
    squash: false,
    rebase: false,
    "fast-forward": false,
  };
}

function computeCommitTotals(pr: SapPullRequestRecord): {
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
} {
  if (pr.additions !== undefined && pr.deletions !== undefined && pr.changedFiles !== undefined) {
    return {
      additions: Math.max(0, pr.additions),
      deletions: Math.max(0, pr.deletions),
      changedFiles: Math.max(0, pr.changedFiles),
    };
  }
  let additions = 0;
  let deletions = 0;
  let changedFiles = 0;
  for (const commit of pr.commits) {
    additions += Math.max(0, commit.additions);
    deletions += Math.max(0, commit.deletions);
    changedFiles += Math.max(0, commit.changedFiles);
  }
  return {
    additions: pr.additions ?? additions,
    deletions: pr.deletions ?? deletions,
    changedFiles: pr.changedFiles ?? changedFiles,
  };
}

function toProviderChangeRequest(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
): ProviderChangeRequest {
  const branches = resolveSapPrBranches(pr, allPrs);
  const stack = resolveSapPrStack(pr, allPrs, host);
  const totals = computeCommitTotals(pr);
  const checksState = computeChecksState(pr.checks);

  return {
    ...(stack === null ? {} : { stack: stack.membership }),
    number: pr.number,
    title: pr.title,
    url: sapPrCanonicalUrl(pr, host),
    author: toActor(pr.author),
    headBranch: branches.headBranch,
    baseBranch: branches.baseBranch,
    state: mapSapPrStateToPullRequestState(pr.state),
    isDraft: pr.isDraft,
    mergeability: computeMergeability(pr, allPrs),
    additions: totals.additions,
    deletions: totals.deletions,
    createdAt: pr.createdAt,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    updatedAt: pr.updatedAt,
    reviewRequestLogins: [],
    labels: [],
    ...(pr.reviewDecision !== undefined ? { reviewDecision: pr.reviewDecision } : {}),
    ...(checksState !== null ? { checksState } : {}),
  };
}

function toProviderChangeRequestSummary(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
): ProviderChangeRequestSummary {
  const base = toProviderChangeRequest(pr, allPrs, host);
  const totals = computeCommitTotals(pr);
  const headSha = pr.headCommitOid.trim();

  return {
    number: base.number,
    title: base.title,
    url: base.url,
    headBranch: base.headBranch,
    baseBranch: base.baseBranch,
    state: base.state,
    isDraft: base.isDraft,
    closedAt: base.closedAt ?? null,
    mergedAt: base.mergedAt ?? null,
    updatedAt: base.updatedAt,
    author: base.author,
    additions: base.additions,
    deletions: base.deletions,
    changedFiles: totals.changedFiles,
    reviewDecision: base.reviewDecision ?? null,
    checksState: base.checksState ?? null,
    mergeability: base.mergeability,
    stack: base.stack ?? null,
    ...(headSha.length > 0 ? { headSha } : {}),
  };
}

function toProviderChangeRequestDetail(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
  mcpInvocation: boolean,
): ProviderChangeRequestDetail {
  const base = toProviderChangeRequest(pr, allPrs, host);
  const totals = computeCommitTotals(pr);
  const viewerPermissions = computeViewerPermissions(pr, allPrs, mcpInvocation);
  const headSha = pr.headCommitOid.trim();

  return {
    ...base,
    ...(headSha.length > 0 ? { headSha } : {}),
    body: pr.body,
    changedFiles: totals.changedFiles,
    mergedAt: pr.mergedAt ?? null,
    mergedBy: toActor(pr.mergedBy),
    closedAt: pr.closedAt ?? null,
    reviewers: [],
    checks: pr.checks.map(toCheck),
    mergeCapabilities: computeMergeCapabilities(viewerPermissions),
    viewerPermissions,
  };
}

function toPullRequestComment(comment: SapPrComment): PullRequestComment {
  return {
    id: comment.id,
    kind: comment.kind ?? "issue-comment",
    author: toActor(comment.author),
    body: comment.body,
    createdAt: comment.createdAt,
    ...(comment.editedAt !== undefined ? { editedAt: comment.editedAt } : {}),
    url: null,
    path: comment.path ?? null,
    reviewState: comment.reviewState ?? null,
    canEdit: false,
  };
}

function toPullRequestReviewThread(thread: SapPrReviewThread): PullRequestReviewThread {
  return {
    id: thread.id,
    path: thread.path,
    line: thread.line,
    side: thread.side,
    isResolved: thread.isResolved,
    isOutdated: thread.isOutdated,
    comments: thread.comments.map((comment) => ({
      id: comment.id,
      author: toActor(comment.author),
      body: comment.body,
      createdAt: comment.createdAt,
      ...(comment.editedAt !== undefined ? { editedAt: comment.editedAt } : {}),
      url: null,
      canEdit: false,
    })),
    ...(thread.canResolve === undefined ? {} : { canResolve: thread.canResolve }),
  };
}

function toPullRequestCommit(commit: SapPrCommit): PullRequestCommit {
  const author = toActor(commit.author);
  return {
    oid: commit.oid,
    messageHeadline: commit.title,
    committedDate: commit.timestamp,
    additions: Math.max(0, commit.additions),
    deletions: Math.max(0, commit.deletions),
    changedFiles: Math.max(0, commit.changedFiles),
    ...(author === null ? {} : { authors: [author] }),
  };
}

function stripDiffPrefix(path: string): string {
  if (path === "/dev/null") return "";
  return path.replace(/^[ab]\//u, "");
}

function normalizeDiffPathPair(entry: { readonly oldPath: string; readonly newPath: string }): {
  readonly oldPath: string;
  readonly newPath: string;
} {
  const oldPath = stripDiffPrefix(entry.oldPath);
  const newPath = stripDiffPrefix(entry.newPath);
  return {
    oldPath: oldPath || newPath,
    newPath: newPath || oldPath,
  };
}

/** Ensures legacy unified diffs from SAP PR sidecar carry `diff --git` headers so parsers strip `a/`/`b/` prefixes. */
function normalizeSapDiffPatch(patch: string): string {
  if (patch.length === 0) return patch;
  const lines = patch.split(/\r?\n/u);
  const output: Array<string> = [];
  let remainingOld = 0;
  let remainingNew = 0;
  let inHunk = false;
  let sectionHasDiffGit = false;
  let pendingNewFileMode: string | null = null;
  let pendingDeletedFileMode: string | null = null;

  const flushPendingModes = () => {
    if (pendingNewFileMode !== null) {
      output.push(pendingNewFileMode);
      pendingNewFileMode = null;
    }
    if (pendingDeletedFileMode !== null) {
      output.push(pendingDeletedFileMode);
      pendingDeletedFileMode = null;
    }
  };

  const resetSection = () => {
    flushPendingModes();
    sectionHasDiffGit = false;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (inHunk) {
      if (line.startsWith("\\")) {
        output.push(line);
        continue;
      }
      if (line.startsWith(" ")) {
        remainingOld = Math.max(0, remainingOld - 1);
        remainingNew = Math.max(0, remainingNew - 1);
      } else if (line.startsWith("-")) {
        remainingOld = Math.max(0, remainingOld - 1);
      } else if (line.startsWith("+")) {
        remainingNew = Math.max(0, remainingNew - 1);
      } else {
        inHunk = false;
        remainingOld = 0;
        remainingNew = 0;
        resetSection();
      }
      if (inHunk) {
        output.push(line);
        if (remainingOld === 0 && remainingNew === 0) {
          inHunk = false;
          resetSection();
        }
        continue;
      }
    }

    if (line.startsWith("diff --git ")) {
      flushPendingModes();
      sectionHasDiffGit = true;
      output.push(line);
      continue;
    }
    if (line.startsWith("new file mode ")) {
      if (sectionHasDiffGit) {
        output.push(line);
      } else {
        pendingNewFileMode = line;
      }
      continue;
    }
    if (line.startsWith("deleted file mode ")) {
      if (sectionHasDiffGit) {
        output.push(line);
      } else {
        pendingDeletedFileMode = line;
      }
      continue;
    }

    const hunkMatch = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line);
    if (hunkMatch !== null) {
      flushPendingModes();
      remainingOld = hunkMatch[1] === undefined ? 1 : Number(hunkMatch[1]);
      remainingNew = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      inHunk = remainingOld > 0 || remainingNew > 0;
      if (!inHunk) {
        resetSection();
      }
      output.push(line);
      continue;
    }

    if (
      line.startsWith("--- ") &&
      index + 1 < lines.length &&
      lines[index + 1]!.startsWith("+++ ")
    ) {
      const nextLine = lines[index + 1]!;
      if (!sectionHasDiffGit) {
        const rawOld = line.slice(4).split("\t")[0]!.trim();
        const rawNew = nextLine.slice(4).split("\t")[0]!.trim();
        const { oldPath: resolvedOld, newPath: resolvedNew } = normalizeDiffPathPair({
          oldPath: rawOld,
          newPath: rawNew,
        });
        if (resolvedOld.length > 0 || resolvedNew.length > 0) {
          output.push(`diff --git a/${resolvedOld} b/${resolvedNew}`);
          if (pendingNewFileMode !== null) {
            output.push(pendingNewFileMode);
            pendingNewFileMode = null;
          } else if (rawOld === "/dev/null") {
            output.push("new file mode 100644");
          }
          if (pendingDeletedFileMode !== null) {
            output.push(pendingDeletedFileMode);
            pendingDeletedFileMode = null;
          } else if (rawNew === "/dev/null") {
            output.push("deleted file mode 100644");
          }
        }
      }
      output.push(line, nextLine);
      index += 1;
      resetSection();
      continue;
    }

    flushPendingModes();
    output.push(line);
  }

  flushPendingModes();
  return output.join("\n");
}

function parseDiffFilePaths(
  patch: string,
): ReadonlyArray<{ readonly oldPath: string; readonly newPath: string }> {
  const gitEntries = parseGitDiffFilePaths(patch)
    .map(({ oldPath, newPath }) => {
      const resolvedOld = oldPath ?? newPath ?? "";
      const resolvedNew = newPath ?? oldPath ?? "";
      return { oldPath: resolvedOld, newPath: resolvedNew };
    })
    .filter((entry) => entry.oldPath.length > 0 || entry.newPath.length > 0);
  if (gitEntries.length > 0) return gitEntries;

  const files: Array<{ readonly oldPath: string; readonly newPath: string }> = [];
  const seen = new Set<string>();
  const lines = patch.split(/\r?\n/u);
  let remainingOld = 0;
  let remainingNew = 0;
  let inHunk = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (inHunk) {
      if (line.startsWith("\\")) {
        continue;
      }
      if (line.startsWith(" ")) {
        remainingOld = Math.max(0, remainingOld - 1);
        remainingNew = Math.max(0, remainingNew - 1);
      } else if (line.startsWith("-")) {
        remainingOld = Math.max(0, remainingOld - 1);
      } else if (line.startsWith("+")) {
        remainingNew = Math.max(0, remainingNew - 1);
      } else {
        inHunk = false;
        remainingOld = 0;
        remainingNew = 0;
      }
      if (inHunk) {
        if (remainingOld === 0 && remainingNew === 0) {
          inHunk = false;
        }
        continue;
      }
    }

    const hunkMatch = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(line);
    if (hunkMatch !== null) {
      remainingOld = hunkMatch[1] === undefined ? 1 : Number(hunkMatch[1]);
      remainingNew = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      inHunk = remainingOld > 0 || remainingNew > 0;
      continue;
    }

    if (
      line.startsWith("--- ") &&
      index + 1 < lines.length &&
      lines[index + 1]!.startsWith("+++ ")
    ) {
      const rawOld = line.slice(4).split("\t")[0]!.trim();
      const rawNew = lines[index + 1]!.slice(4).split("\t")[0]!.trim();
      const oldPath = stripDiffPrefix(rawOld);
      const newPath = stripDiffPrefix(rawNew);
      const resolvedOld = oldPath || newPath;
      const resolvedNew = newPath || oldPath;
      if (resolvedOld.length > 0 || resolvedNew.length > 0) {
        const key = `${resolvedOld}\0${resolvedNew}`;
        if (!seen.has(key)) {
          seen.add(key);
          files.push({ oldPath: resolvedOld, newPath: resolvedNew });
        }
      }
      index += 1;
    }
  }

  return files;
}

function matchesEvent(
  event: SapPrEvent,
  input: ProviderRepositoryRef & { readonly number: number },
): boolean {
  const normalizedTargetRepo = normalizeSapPrRepository(input.repository);
  const targetProfileId = parseSapPrProfileId(normalizedTargetRepo);

  if (event.type === "sap.job.changed") {
    const jobProfile = event.job.profileId.trim().toLowerCase();
    if (targetProfileId !== null && jobProfile.length > 0 && jobProfile !== targetProfileId) {
      return false;
    }
    return event.job.prNumber === input.number;
  }

  if (event.repository !== undefined) {
    const eventRepo = normalizeSapPrRepository(event.repository);
    if (eventRepo.length > 0 && eventRepo !== normalizedTargetRepo) {
      return false;
    }
  }
  if (event.profileId !== undefined && targetProfileId !== null) {
    const eventProfile = event.profileId.trim().toLowerCase();
    if (eventProfile.length > 0 && eventProfile !== targetProfileId) {
      return false;
    }
  }

  if (event.type === "sap.pr.changed") {
    return true;
  }

  return event.prNumber === undefined || event.prNumber === input.number;
}

export function makeSapPullRequestProvider(
  options?: SapPullRequestProviderOptions,
): PullRequestProviderApi {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;
  const isMcpInvocation = options?.isMcpInvocation ?? isCurrentFiberMcpInvocation;

  const requireBridge = (
    operation: string,
  ): Effect.Effect<SapPullRequestBridge, PullRequestProviderError> => {
    const bridge = getBridge();
    if (bridge === null) {
      return Effect.fail(
        new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation,
          reason: "unauthenticated",
          detail: BRIDGE_UNAVAILABLE_DETAIL,
        }),
      );
    }
    return Effect.succeed(bridge);
  };

  const callBridge = <A>(
    operation: string,
    run: (bridge: SapPullRequestBridge) => Promise<A>,
  ): Effect.Effect<A, PullRequestProviderError> =>
    requireBridge(operation).pipe(
      Effect.flatMap((bridge) =>
        Effect.tryPromise({
          try: () => run(bridge),
          catch: (cause) => mapBridgeError(operation, cause),
        }),
      ),
    );

  // Untraced internal helper: callers already wrap the operation in a named Effect.fn span.
  const loadPrWithContext = Effect.fnUntraced(function* (
    operation: string,
    input: ProviderRepositoryRef & { readonly number: number },
  ) {
    const { pr, allPrs } = yield* callBridge(operation, async (bridge) => {
      const [found, list] = await Promise.all([
        bridge.getPr({ cwd: input.cwd, repository: input.repository, number: input.number }),
        bridge.listPrs({ cwd: input.cwd, repository: input.repository, state: "all" }),
      ]);
      return { pr: found, allPrs: list.items };
    });
    if (pr === null) {
      return yield* new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation,
        reason: "not-found",
        detail: `SAP PR #${input.number} не найден.`,
      });
    }
    return { pr, allPrs };
  });

  const getViewer: PullRequestProviderApi["getViewer"] = Effect.fn(
    "SapPullRequestProvider.getViewer",
  )(function* (input) {
    const viewer = yield* callBridge("getViewer", (bridge) => bridge.getViewer({ cwd: input.cwd }));
    const trimmed = viewer?.trim() ?? "";
    if (trimmed.length === 0) {
      return yield* new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: "getViewer",
        reason: "unauthenticated",
        detail: BRIDGE_UNAVAILABLE_DETAIL,
      });
    }
    return trimmed;
  });

  const listChangeRequests: PullRequestProviderApi["listChangeRequests"] = Effect.fn(
    "SapPullRequestProvider.listChangeRequests",
  )(function* (input) {
    const result = yield* callBridge("listChangeRequests", (bridge) =>
      bridge.listPrs({
        cwd: input.cwd,
        repository: input.repository,
        state: "all",
      }),
    );
    const allPrs = result.items;
    const viewer = input.viewer.trim().toLowerCase();
    const query = input.query?.trim().toLowerCase() ?? "";
    const filters = input.filters;

    const filtered = allPrs
      .filter((pr) => {
        const mappedState = mapSapPrStateToPullRequestState(pr.state);
        if (input.state !== "all" && mappedState !== input.state) return false;

        const authorLogin = pr.author?.login.trim().toLowerCase() ?? "";
        if (input.involvement === "authored" && (viewer.length === 0 || authorLogin !== viewer)) {
          return false;
        }
        if (
          input.involvement === "reviewing" &&
          (mappedState !== "open" || (viewer.length > 0 && authorLogin === viewer))
        ) {
          return false;
        }

        if (filters?.draft === "only" && !pr.isDraft) return false;
        if (filters?.draft === "hide" && pr.isDraft) return false;
        if (filters?.author !== undefined && authorLogin !== filters.author.trim().toLowerCase()) {
          return false;
        }
        if (filters?.review !== undefined) {
          const decision = pr.reviewDecision ?? null;
          if (filters.review === "none") {
            if (decision !== null) return false;
          } else if (decision !== filters.review) {
            return false;
          }
        }
        if (filters?.checks !== undefined) {
          const checksState = computeChecksState(pr.checks);
          if (checksState !== filters.checks) return false;
        }

        if (query.length > 0) {
          const haystack = [
            `#${pr.number}`,
            String(pr.number),
            pr.title,
            pr.body,
            pr.author?.login ?? "",
            pr.author?.name ?? "",
            pr.transport ?? "",
            pr.resolvedTransport ?? "",
          ]
            .join("\n")
            .toLowerCase();
          if (!haystack.includes(query)) return false;
        }

        return true;
      })
      .toSorted((left, right) => {
        const timeDiff = right.updatedAt.localeCompare(left.updatedAt);
        return timeDiff !== 0 ? timeDiff : right.number - left.number;
      });

    const seenAt = new Set(input.cursor?.seenAt ?? []);
    const afterCursor =
      input.cursor === undefined
        ? filtered
        : filtered.filter((pr) => {
            if (pr.updatedAt > input.cursor!.updatedBefore) return false;
            if (pr.updatedAt === input.cursor!.updatedBefore && seenAt.has(pr.number)) {
              return false;
            }
            return true;
          });

    const limit = Math.max(1, input.limit);
    const pageRecords = afterCursor.slice(0, limit);
    const hasMore = afterCursor.length > limit;

    return {
      items: pageRecords.map((pr) => toProviderChangeRequest(pr, allPrs, input.host)),
      truncated: Boolean(result.truncated) || hasMore,
      continues: hasMore,
    } satisfies ProviderChangeRequestPage;
  });

  const getChangeRequest: PullRequestProviderApi["getChangeRequest"] = Effect.fn(
    "SapPullRequestProvider.getChangeRequest",
  )(function* (input) {
    const { pr, allPrs } = yield* loadPrWithContext("getChangeRequest", input);
    return toProviderChangeRequestDetail(pr, allPrs, input.host, isMcpInvocation());
  });

  const getChangeRequestSummary: NonNullable<PullRequestProviderApi["getChangeRequestSummary"]> =
    Effect.fn("SapPullRequestProvider.getChangeRequestSummary")(function* (input) {
      const { pr, allPrs } = yield* loadPrWithContext("getChangeRequestSummary", input);
      return toProviderChangeRequestSummary(pr, allPrs, input.host);
    });

  const getChangeRequestChecks: NonNullable<PullRequestProviderApi["getChangeRequestChecks"]> =
    Effect.fn("SapPullRequestProvider.getChangeRequestChecks")(function* (input) {
      const pr = yield* callBridge("getChangeRequestChecks", (bridge) =>
        bridge.getPr({ cwd: input.cwd, repository: input.repository, number: input.number }),
      );
      if (pr === null) {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "getChangeRequestChecks",
          reason: "not-found",
          detail: `SAP PR #${input.number} не найден.`,
        });
      }
      return {
        state: mapSapPrStateToPullRequestState(pr.state),
        checks: pr.checks.map(toCheck),
      };
    });

  const getChangeRequestActivity: PullRequestProviderApi["getChangeRequestActivity"] = Effect.fn(
    "SapPullRequestProvider.getChangeRequestActivity",
  )(function* (input) {
    const activity = yield* callBridge("getChangeRequestActivity", (bridge) =>
      bridge.getActivity({ cwd: input.cwd, repository: input.repository, number: input.number }),
    );
    const comments = activity.comments.map(toPullRequestComment);
    return {
      ...(activity.author !== undefined ? { author: toActor(activity.author) } : {}),
      comments,
      commentCount: activity.commentCount ?? comments.length,
      commentsTruncated: activity.commentsTruncated ?? false,
      reviewThreads: activity.reviewThreads.map(toPullRequestReviewThread),
      commits: activity.commits.map(toPullRequestCommit),
    } satisfies ProviderChangeRequestActivity;
  });

  const getChangeRequestStack: NonNullable<PullRequestProviderApi["getChangeRequestStack"]> =
    Effect.fn("SapPullRequestProvider.getChangeRequestStack")(function* (input) {
      const { pr, allPrs } = yield* loadPrWithContext("getChangeRequestStack", input);
      const resolved = resolveSapPrStack(pr, allPrs, input.host);
      return resolved?.stack ?? null;
    });

  const getViewerPermissions: PullRequestProviderApi["getViewerPermissions"] = Effect.fn(
    "SapPullRequestProvider.getViewerPermissions",
  )(function* (input) {
    const { pr, allPrs } = yield* loadPrWithContext("getViewerPermissions", input);
    return computeViewerPermissions(pr, allPrs, isMcpInvocation());
  });

  const getDiff: PullRequestProviderApi["getDiff"] = Effect.fn("SapPullRequestProvider.getDiff")(
    function* (input) {
      const diff = yield* callBridge("getDiff", (bridge) =>
        bridge.getDiff({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
          ...(input.commit !== undefined ? { commit: input.commit } : {}),
          ...(input.path !== undefined ? { path: input.path } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        }),
      );
      return {
        patch: normalizeSapDiffPatch(diff.patch),
        truncated: diff.truncated,
        nextCursor: diff.nextCursor,
        ...(diff.omittedFileStats !== undefined ? { omittedFileStats: diff.omittedFileStats } : {}),
        ...(diff.withheldFilesReadable !== undefined
          ? { withheldFilesReadable: diff.withheldFilesReadable }
          : {}),
      };
    },
  );

  const getDiffFilePaths: NonNullable<PullRequestProviderApi["getDiffFilePaths"]> = Effect.fn(
    "SapPullRequestProvider.getDiffFilePaths",
  )(function* (input) {
    return yield* callBridge("getDiffFilePaths", async (bridge): Promise<ProviderDiffFilePaths> => {
      if (bridge.getDiffFilePaths !== undefined) {
        const result = await bridge.getDiffFilePaths({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
          ...(input.commit !== undefined ? { commit: input.commit } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        });
        return {
          files: result.files
            .map(normalizeDiffPathPair)
            .filter((entry) => entry.oldPath.length > 0 || entry.newPath.length > 0),
          nextCursor: result.nextCursor,
        };
      }
      const diff = await bridge.getDiff({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        ...(input.commit !== undefined ? { commit: input.commit } : {}),
        ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
      });
      const rawFiles =
        diff.files && diff.files.length > 0
          ? diff.files
          : parseDiffFilePaths(normalizeSapDiffPatch(diff.patch));
      return {
        files: rawFiles
          .map(normalizeDiffPathPair)
          .filter((entry) => entry.oldPath.length > 0 || entry.newPath.length > 0),
        nextCursor: diff.nextCursor,
      };
    });
  });

  const getDiffFileContents: NonNullable<PullRequestProviderApi["getDiffFileContents"]> = Effect.fn(
    "SapPullRequestProvider.getDiffFileContents",
  )(function* (input) {
    return yield* callBridge("getDiffFileContents", (bridge) =>
      bridge.getDiffFileContents({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        ...(input.commit !== undefined ? { commit: input.commit } : {}),
        changeType: input.changeType,
        oldPath: stripDiffPrefix(input.oldPath),
        newPath: stripDiffPrefix(input.newPath),
      }),
    );
  });

  const getCheckLogs: NonNullable<PullRequestProviderApi["getCheckLogs"]> = Effect.fn(
    "SapPullRequestProvider.getCheckLogs",
  )(function* (input) {
    if (input.checks.length === 0) return [];
    const list = yield* callBridge("getCheckLogs", (bridge) =>
      bridge.listPrs({ cwd: input.cwd, repository: input.repository, state: "all" }),
    );
    const allChecks = list.items.flatMap((pr) => pr.checks);

    return input.checks.map((requested): ProviderCheckLog => {
      const matched =
        (requested.nativeId !== undefined
          ? allChecks.find((candidate) => candidate.id === requested.nativeId)
          : undefined) ??
        allChecks.find(
          (candidate) =>
            candidate.name === requested.name &&
            (requested.url === null || candidate.url === requested.url),
        ) ??
        allChecks.find((candidate) => candidate.name === requested.name);

      if (matched?.log === undefined || matched.log === null || matched.log.length === 0) {
        return {
          name: requested.name,
          url: requested.url,
          log: null,
          truncated: false,
          detail: "Лог проверки недоступен.",
        };
      }

      const tailed = tailLogLines(matched.log, Math.max(1, input.tailLines));
      return {
        name: requested.name,
        url: requested.url ?? matched.url ?? null,
        log: tailed.log,
        truncated: tailed.truncated,
        detail: null,
      };
    });
  });

  const rerunChecks: NonNullable<PullRequestProviderApi["rerunChecks"]> = Effect.fn(
    "SapPullRequestProvider.rerunChecks",
  )(function* (input) {
    if (input.checks.length === 0) return [];

    return yield* callBridge(
      "rerunChecks",
      async (bridge): Promise<ReadonlyArray<ProviderCheckRerun>> => {
        const list = await bridge.listPrs({
          cwd: input.cwd,
          repository: input.repository,
          state: "all",
        });

        const byPrNumber = new Map<
          number,
          { readonly checkNames: Array<string>; readonly indices: Array<number> }
        >();
        const results: Array<ProviderCheckRerun> = input.checks.map((requested) => ({
          name: requested.name,
          rerun: false,
          detail: "Не удалось перезапустить проверку.",
        }));

        for (let index = 0; index < input.checks.length; index += 1) {
          const requested = input.checks[index]!;
          const parsedFromUrl = requested.url ? parseSapPullRequestUrl(requested.url) : null;
          const matchedPr =
            (parsedFromUrl !== null
              ? list.items.find((pr) => pr.number === parsedFromUrl.number)
              : undefined) ??
            (requested.nativeId !== undefined
              ? list.items.find((pr) =>
                  pr.checks.some((candidate) => candidate.id === requested.nativeId),
                )
              : undefined) ??
            list.items.find((pr) =>
              pr.checks.some((candidate) => candidate.name === requested.name),
            );

          if (matchedPr === undefined) {
            results[index] = {
              name: requested.name,
              rerun: false,
              detail: "Не найден SAP PR для перезапуска проверки.",
            };
            continue;
          }

          const matchedCheck =
            (requested.nativeId !== undefined
              ? matchedPr.checks.find((candidate) => candidate.id === requested.nativeId)
              : undefined) ??
            matchedPr.checks.find((candidate) => candidate.name === requested.name);

          if (matchedCheck?.rerunnable === false) {
            results[index] = {
              name: requested.name,
              rerun: false,
              detail: "Перезапуск этой проверки недоступен.",
            };
            continue;
          }

          const existing = byPrNumber.get(matchedPr.number);
          if (existing === undefined) {
            byPrNumber.set(matchedPr.number, {
              checkNames: [requested.name],
              indices: [index],
            });
          } else {
            existing.checkNames.push(requested.name);
            existing.indices.push(index);
          }
        }

        for (const [number, batch] of byPrNumber) {
          await bridge.recheck({
            cwd: input.cwd,
            repository: input.repository,
            number,
            checkNames: batch.checkNames,
          });
          for (const index of batch.indices) {
            results[index] = {
              name: input.checks[index]!.name,
              rerun: true,
              detail: null,
            };
          }
        }

        return results;
      },
    );
  });

  const updateChangeRequest: NonNullable<PullRequestProviderApi["updateChangeRequest"]> = Effect.fn(
    "SapPullRequestProvider.updateChangeRequest",
  )(function* (input) {
    yield* callBridge("updateChangeRequest", (bridge) =>
      bridge.updatePr({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.body !== undefined ? { body: input.body } : {}),
      }),
    );
  });

  const comment: PullRequestProviderApi["comment"] = Effect.fn("SapPullRequestProvider.comment")(
    function* (input) {
      yield* callBridge("comment", (bridge) =>
        bridge.comment({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
          body: input.body,
        }),
      );
    },
  );

  const submitReview: PullRequestProviderApi["submitReview"] = Effect.fn(
    "SapPullRequestProvider.submitReview",
  )(function* (input) {
    yield* callBridge("submitReview", (bridge) =>
      bridge.submitReview({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        verdict: input.verdict,
        body: input.body,
        comments: input.comments,
        ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
      }),
    );
  });

  const replyToThread: PullRequestProviderApi["replyToThread"] = Effect.fn(
    "SapPullRequestProvider.replyToThread",
  )(function* (input) {
    yield* callBridge("replyToThread", (bridge) =>
      bridge.replyThread({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        threadId: input.threadId,
        body: input.body,
      }),
    );
  });

  const setThreadResolution: PullRequestProviderApi["setThreadResolution"] = Effect.fn(
    "SapPullRequestProvider.setThreadResolution",
  )(function* (input) {
    yield* callBridge("setThreadResolution", (bridge) =>
      bridge.resolveThread({
        cwd: input.cwd,
        repository: input.repository,
        number: input.number,
        threadId: input.threadId,
        resolved: input.resolved,
      }),
    );
  });

  const listReviewerCandidates: PullRequestProviderApi["listReviewerCandidates"] = () =>
    Effect.succeed({ candidates: [], truncated: false });

  const setReviewerRequest: PullRequestProviderApi["setReviewerRequest"] = () =>
    Effect.fail(
      new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: "setReviewerRequest",
        reason: "forbidden",
        detail: "Назначение ревьюеров не поддерживается для SAP PR.",
      }),
    );

  const setReaction: PullRequestProviderApi["setReaction"] = () =>
    Effect.fail(
      new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: "setReaction",
        reason: "forbidden",
        detail: "Реакции не поддерживаются для SAP PR.",
      }),
    );

  const runAction: PullRequestProviderApi["runAction"] = Effect.fn(
    "SapPullRequestProvider.runAction",
  )(function* (input) {
    // ADR-0003 Fiber Guard: reject MCP-originated merge/auto-merge before any bridge call.
    if ((input.action === "merge" || input.action === "enable-auto-merge") && isMcpInvocation()) {
      return yield* new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: "runAction",
        reason: "forbidden",
        detail: ADR_0003_MCP_MERGE_FORBIDDEN_DETAIL,
      });
    }

    if (input.action === "enable-auto-merge") {
      return yield* new PullRequestProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: "runAction",
        reason: "forbidden",
        detail: ADR_0003_AUTO_MERGE_FORBIDDEN_DETAIL,
      });
    }

    const { pr, allPrs } = yield* loadPrWithContext("runAction", input);

    if (input.action === "merge") {
      if (pr.state !== "open") {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: `Нельзя опубликовать SAP PR #${pr.number} в статусе ${pr.state}.`,
        });
      }
      if (pr.isDraft) {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: `Нельзя опубликовать черновик SAP PR #${pr.number}. Сначала переведите PR в статус готовности.`,
        });
      }
      const parentBlock = getSapPrParentMergeBlock(pr, allPrs);
      if (parentBlock !== null) {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: parentBlock.detail,
        });
      }
      if (hasSapPrSafetyBlock(pr)) {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: `Нельзя опубликовать SAP PR #${pr.number}: требуется предварительная сверка состояния в SAP.`,
        });
      }
      const result = yield* callBridge("runAction", (bridge) =>
        bridge.merge({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
          ...(input.expectedHeadSha !== undefined
            ? { expectedHeadSha: input.expectedHeadSha }
            : {}),
        }),
      );
      return result?.pr ? toProviderChangeRequestSummary(result.pr, allPrs, input.host) : undefined;
    }

    if (input.action === "close") {
      if (pr.state !== "open" && pr.state !== "needs_attention") {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: `Нельзя закрыть SAP PR #${pr.number} в статусе ${pr.state}.`,
        });
      }
      const result = yield* callBridge("runAction", (bridge) =>
        bridge.close({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
        }),
      );
      return result?.pr ? toProviderChangeRequestSummary(result.pr, allPrs, input.host) : undefined;
    }

    if (input.action === "ready" || input.action === "draft") {
      if (pr.state !== "open") {
        return yield* new PullRequestProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "runAction",
          reason: "forbidden",
          detail: `Нельзя изменить статус черновика SAP PR #${pr.number} в состоянии ${pr.state}.`,
        });
      }
      const nextDraft = input.action === "draft";
      const result = yield* callBridge("runAction", (bridge) =>
        bridge.updatePr({
          cwd: input.cwd,
          repository: input.repository,
          number: input.number,
          isDraft: nextDraft,
        }),
      );
      return result?.pr ? toProviderChangeRequestSummary(result.pr, allPrs, input.host) : undefined;
    }

    return yield* new PullRequestProviderError({
      provider: SAP_PR_PROVIDER_KIND,
      operation: "runAction",
      reason: "forbidden",
      detail:
        input.action === "reopen"
          ? "PR_CLOSED_CREATE_NEW: SAP PR закрыт. Создайте новый через sap_pr_commit с createNew: true."
          : `Действие "${input.action}" не поддерживается для SAP PR.`,
    });
  });

  const changeRequestEvents: NonNullable<PullRequestProviderApi["changeRequestEvents"]> = (input) =>
    Stream.suspend(() => {
      const bridge = getBridge();
      if (bridge === null || bridge.subscribePrEvents === undefined) {
        return Stream.empty;
      }
      const subscribe = bridge.subscribePrEvents;
      return Stream.callback<void>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            Queue.offerUnsafe(queue, undefined);
            return subscribe((event) => {
              if (matchesEvent(event, input)) {
                Queue.offerUnsafe(queue, undefined);
              }
            });
          }),
          (unsubscribe) => Effect.sync(unsubscribe),
        ),
      );
    });

  return {
    kind: SAP_PR_PROVIDER_KIND,
    capabilities: SAP_PR_CAPABILITIES,
    unavailableRequirement: {
      missing: BRIDGE_UNAVAILABLE_DETAIL,
      unauthenticated: BRIDGE_UNAVAILABLE_DETAIL,
    },
    servesHost: (host) => host.toLowerCase() === SAP_PR_HOST,
    getViewer,
    listChangeRequests,
    getChangeRequest,
    getChangeRequestSummary,
    getChangeRequestChecks,
    getChangeRequestActivity,
    getChangeRequestStack,
    getViewerPermissions,
    getDiff,
    getDiffFilePaths,
    getDiffFileContents,
    getCheckLogs,
    rerunChecks,
    updateChangeRequest,
    comment,
    submitReview,
    replyToThread,
    setThreadResolution,
    listReviewerCandidates,
    setReviewerRequest,
    setReaction,
    runAction,
    changeRequestEvents,
  };
}
