import type {
  PullRequestCheckStatus,
  PullRequestCommentKind,
  PullRequestDiffSide,
  PullRequestOmittedFileStat,
  PullRequestReviewCommentDraft,
  PullRequestReviewDecision,
  PullRequestReviewVerdict,
} from "@t3tools/contracts/pullRequest";

import { SAP_PR_REPOSITORY_PREFIX } from "../shared/definition.ts";

export type SapPrEnvTier = "DEV" | "TEST" | "PRD";
export type SapPrState =
  | "open"
  | "merging"
  | "reconciling"
  | "checkpoint_pending"
  | "needs_attention"
  | "merged"
  | "closed";
export type SapBackgroundJobKind = "pr_merge" | "pr_checks" | "pr_reconcile" | "pr_commit_prepare";
export type SapBackgroundJobState = "queued" | "running" | "succeeded" | "failed" | "superseded";
export type SapPrRecoveryBlockReason = string;

export interface SapPrActor {
  readonly login: string;
  readonly name?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly isBot?: boolean | undefined;
}
export interface SapPrObjectRef {
  readonly pgmid?: string | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly packageName?: string | undefined;
}
export interface SapPrCommit {
  readonly oid: string;
  readonly contentHash?: string | undefined;
  readonly seq: number;
  readonly parentOid?: string | null | undefined;
  readonly title: string;
  readonly body?: string | undefined;
  readonly timestamp: string;
  readonly author: SapPrActor | null;
  readonly touchedObjects?: ReadonlyArray<SapPrObjectRef> | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}
export interface SapPrCheck {
  readonly id?: string | undefined;
  readonly name: string;
  readonly status: PullRequestCheckStatus;
  readonly description?: string | null | undefined;
  readonly url?: string | null | undefined;
  readonly required?: boolean | undefined;
  readonly log?: string | null | undefined;
  readonly rerunnable?: boolean | undefined;
}
export interface SapPrComment {
  readonly id: string;
  readonly kind?: PullRequestCommentKind | undefined;
  readonly author: SapPrActor | null;
  readonly body: string;
  readonly createdAt: string;
  readonly editedAt?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly reviewState?: string | null | undefined;
}
export interface SapPrReviewThreadComment {
  readonly id: string;
  readonly author: SapPrActor | null;
  readonly body: string;
  readonly createdAt: string;
  readonly editedAt?: string | null | undefined;
}
export interface SapPrReviewThread {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
  readonly side: PullRequestDiffSide;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly comments: ReadonlyArray<SapPrReviewThreadComment>;
  readonly canResolve?: boolean | undefined;
}
export interface SapPrMergeJob {
  readonly jobId: string;
  readonly state: SapBackgroundJobState;
  readonly phase?: string | undefined;
  readonly label?: string | undefined;
  readonly completedSteps?: number | undefined;
  readonly totalSteps?: number | undefined;
  readonly pct?: number | undefined;
  readonly resumeAttempt?: number | undefined;
  readonly maxResumeAttempts?: number | undefined;
  readonly createdTransport?: string | null | undefined;
  readonly pendingTransportCreate?: boolean | undefined;
  readonly transportCreateAttemptedAt?: string | undefined;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
}
export interface SapPrRecoveryBlock {
  readonly active: boolean;
  readonly reason?: SapPrRecoveryBlockReason | undefined;
  readonly errorCode?: string | undefined;
  readonly summary?: string | undefined;
}
export interface SapPrReconcileReport {
  readonly outcome?: string | undefined;
  readonly summary?: string | undefined;
  readonly recordedSteps?: number | undefined;
  readonly remainingSteps?: number | undefined;
  readonly unknownSteps?: number | undefined;
  readonly conflictReason?: string | null | undefined;
  readonly checkedAt?: string | undefined;
}
export interface SapBackgroundJob {
  readonly id: string;
  readonly kind: SapBackgroundJobKind;
  readonly workspaceId: string;
  readonly profileId: string;
  readonly prId: string;
  readonly prNumber: number;
  readonly commitOid: string;
  readonly state: SapBackgroundJobState;
  readonly phase: string;
  readonly label: string;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly pct: number;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string | null | undefined;
}
export interface SapPullRequestRecord {
  readonly id: string;
  readonly number: number;
  readonly repository: string;
  readonly workspaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly baseEnv: string;
  readonly profileId: string;
  readonly dependsOnPrId?: string | null | undefined;
  readonly title: string;
  readonly body: string;
  readonly state: SapPrState;
  readonly isDraft: boolean;
  readonly transport?: string | null | undefined;
  readonly resolvedTransport?: string | null | undefined;
  readonly pendingTransportCreate?: boolean | undefined;
  readonly transportCreateAttemptedAt?: string | undefined;
  readonly recoveryBlock?: SapPrRecoveryBlock | null | undefined;
  readonly pendingPublication?: boolean | SapPrRecoveryBlock | null | undefined;
  readonly headCommitOid: string;
  readonly commits: ReadonlyArray<SapPrCommit>;
  readonly checks: ReadonlyArray<SapPrCheck>;
  readonly comments?: ReadonlyArray<SapPrComment> | undefined;
  readonly reviewThreads?: ReadonlyArray<SapPrReviewThread> | undefined;
  readonly activeJobId?: string | null | undefined;
  readonly mergeJob?: SapPrMergeJob | null | undefined;
  readonly reconcileReport?: SapPrReconcileReport | null | undefined;
  readonly author: SapPrActor | null;
  readonly mergedBy?: SapPrActor | null | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly changedFiles?: number | undefined;
  readonly reviewDecision?: PullRequestReviewDecision | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt?: string | null | undefined;
  readonly closedAt?: string | null | undefined;
}
export type SapPrEvent =
  | {
      readonly type: "sap.pr.changed";
      readonly repository?: string | undefined;
      readonly profileId?: string | undefined;
      readonly workspaceId?: string | undefined;
      readonly worktreePath?: string | undefined;
      readonly branch?: string | undefined;
      readonly prId?: string | undefined;
      readonly prNumber?: number | undefined;
      readonly state?: SapPrState | undefined;
      readonly pr?: SapPullRequestRecord | undefined;
    }
  | { readonly type: "sap.job.changed"; readonly job: SapBackgroundJob }
  | {
      readonly type: "sap.pr.mergeProgress";
      readonly repository?: string | undefined;
      readonly profileId?: string | undefined;
      readonly prId?: string | undefined;
      readonly prNumber?: number | undefined;
      readonly jobId?: string | undefined;
      readonly phase?: string | undefined;
      readonly pct?: number | undefined;
    };

export interface SapWorkspaceProfileRef {
  readonly profileId: string;
  readonly workspaceId?: string | undefined;
}
export interface SapPrListResult {
  readonly items: ReadonlyArray<SapPullRequestRecord>;
  readonly viewer?: string | null | undefined;
  readonly truncated?: boolean | undefined;
}
export interface SapPrActivityResult {
  readonly author?: SapPrActor | null | undefined;
  readonly comments: ReadonlyArray<SapPrComment>;
  readonly commentCount?: number | undefined;
  readonly commentsTruncated?: boolean | undefined;
  readonly reviewThreads: ReadonlyArray<SapPrReviewThread>;
  readonly commits: ReadonlyArray<SapPrCommit>;
}
export interface SapPrDiffResult {
  readonly patch: string;
  readonly truncated: boolean;
  readonly nextCursor: string | null;
  readonly files?:
    | ReadonlyArray<{ readonly oldPath: string; readonly newPath: string }>
    | undefined;
  readonly omittedFileStats?: ReadonlyArray<PullRequestOmittedFileStat> | undefined;
  readonly withheldFilesReadable?: boolean | undefined;
}
export interface SapPrDiffFileContentsResult {
  readonly oldContents: string;
  readonly newContents: string;
}
export interface SapPrRecheckResult {
  readonly jobId?: string | undefined;
  readonly checks?: ReadonlyArray<SapPrCheck> | undefined;
}
export interface SapPrMutationResult {
  readonly pr?: SapPullRequestRecord | undefined;
  readonly jobId?: string | undefined;
}
export interface SapPrRef {
  readonly cwd: string;
  readonly repository: string;
  readonly number: number;
}
export interface SapPullRequestBridge {
  readonly getViewer: (i: {
    readonly cwd: string;
    readonly repository?: string | undefined;
  }) => Promise<string | null>;
  readonly getAuthStatus?: () => Promise<{
    readonly authenticated: boolean;
    readonly account?: string | null | undefined;
    readonly detail?: string | null | undefined;
  }>;
  readonly listPrs: (i: {
    readonly cwd: string;
    readonly repository: string;
    readonly state?: "all" | "open" | "closed" | "merged" | undefined;
    readonly query?: string | undefined;
    readonly limit?: number | undefined;
  }) => Promise<SapPrListResult>;
  readonly getPr: (i: SapPrRef) => Promise<SapPullRequestRecord | null>;
  readonly getActivity: (i: SapPrRef) => Promise<SapPrActivityResult>;
  readonly getDiff: (
    i: SapPrRef & {
      readonly commit?: string | undefined;
      readonly path?: string | undefined;
      readonly cursor?: string | undefined;
    },
  ) => Promise<SapPrDiffResult>;
  readonly getDiffFilePaths?: (
    i: SapPrRef & { readonly commit?: string | undefined; readonly cursor?: string | undefined },
  ) => Promise<{
    readonly files: ReadonlyArray<{ readonly oldPath: string; readonly newPath: string }>;
    readonly nextCursor: string | null;
  }>;
  readonly getDiffFileContents: (
    i: SapPrRef & {
      readonly commit?: string | undefined;
      readonly changeType: "change" | "rename-pure" | "rename-changed" | "new" | "deleted";
      readonly oldPath: string;
      readonly newPath: string;
    },
  ) => Promise<SapPrDiffFileContentsResult>;
  readonly recheck: (
    i: SapPrRef & { readonly checkNames?: ReadonlyArray<string> | undefined },
  ) => Promise<SapPrRecheckResult>;
  readonly updatePr: (
    i: SapPrRef & {
      readonly title?: string | undefined;
      readonly body?: string | undefined;
      readonly isDraft?: boolean | undefined;
      readonly transport?: string | null | undefined;
      readonly dependsOnPrId?: string | null | undefined;
    },
  ) => Promise<SapPrMutationResult | void>;
  readonly comment: (i: SapPrRef & { readonly body: string }) => Promise<void>;
  readonly submitReview: (
    i: SapPrRef & {
      readonly verdict: PullRequestReviewVerdict;
      readonly body: string;
      readonly comments: ReadonlyArray<PullRequestReviewCommentDraft>;
      readonly expectedHeadSha?: string | undefined;
    },
  ) => Promise<void>;
  readonly replyThread: (
    i: SapPrRef & { readonly threadId: string; readonly body: string },
  ) => Promise<void>;
  readonly resolveThread: (
    i: SapPrRef & { readonly threadId: string; readonly resolved: boolean },
  ) => Promise<void>;
  readonly merge: (
    i: SapPrRef & { readonly expectedHeadSha?: string | undefined },
  ) => Promise<SapPrMutationResult | void>;
  readonly reconcile: (i: SapPrRef) => Promise<SapPrMutationResult | void>;
  readonly resumeMerge: (
    i: SapPrRef & { readonly expectedHeadSha?: string | undefined },
  ) => Promise<SapPrMutationResult | void>;
  readonly acceptSapState: (i: SapPrRef) => Promise<SapPrMutationResult | void>;
  readonly close: (i: SapPrRef) => Promise<SapPrMutationResult | void>;
  readonly listJobs: (i: {
    readonly cwd?: string | undefined;
    readonly repository?: string | undefined;
    readonly profileId?: string | undefined;
    readonly prId?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly includeFinished?: boolean | undefined;
  }) => Promise<ReadonlyArray<SapBackgroundJob>>;
  readonly resolveProfilesForWorkspace?: (i: {
    readonly projectId?: string | undefined;
    readonly workspaceRoot: string;
  }) => Promise<ReadonlyArray<SapWorkspaceProfileRef>>;
  readonly subscribePrEvents?: (listener: (event: SapPrEvent) => void) => () => void;
}

let activeBridge: SapPullRequestBridge | null = null;
const listeners = new Set<(bridge: SapPullRequestBridge | null) => void>();

export function registerActiveSapPullRequestBridge(bridge: SapPullRequestBridge | null): void {
  activeBridge = bridge;
  for (const l of Array.from(listeners)) {
    try {
      l(bridge);
    } catch {
      /* isolate sibling subscribers */
    }
  }
}
export const getActiveSapPullRequestBridge = () => activeBridge;
export function subscribeActiveSapPullRequestBridge(
  l: (bridge: SapPullRequestBridge | null) => void,
): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function normalizeSapPrEnvTier(raw?: string | null): SapPrEnvTier {
  const token = (raw ?? "")
    .trim()
    .toUpperCase()
    .split(/[\s/_:-]+/u)[0];
  if (token === "PRD" || token === "PROD" || token === "PRODUCTION") return "PRD";
  return token === "TEST" || token === "TST" ? "TEST" : "DEV";
}
export function normalizeSapPrRepository(repository: string): string {
  const t = repository
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .toLowerCase();
  return !t ? "" : t.startsWith(SAP_PR_REPOSITORY_PREFIX) ? t : `${SAP_PR_REPOSITORY_PREFIX}${t}`;
}
export const sapPrRepositoryForProfile = (profileId: string) => normalizeSapPrRepository(profileId);
export function parseSapPrProfileId(repository: string): string | null {
  const t = repository
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .toLowerCase();
  if (!t.startsWith(SAP_PR_REPOSITORY_PREFIX)) return null;
  const p = t.slice(SAP_PR_REPOSITORY_PREFIX.length).trim();
  return p && !p.includes("/") ? p : null;
}
