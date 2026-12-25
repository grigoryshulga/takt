import {
  SapPrBridgeError,
  type SapBackgroundJob as AdapterBackgroundJob,
  type SapPrBridge,
  type SapPrBridgeEvent,
} from "@sap-ade/t3-adapter";
import type {
  PullRequestCheckStatus,
  PullRequestCommentKind,
  PullRequestDiffSide,
  PullRequestReviewDecision,
} from "@t3tools/contracts";
import {
  getActiveSapTransportTrackerBridge,
  normalizeSapTransportScope,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import {
  isCurrentFiberMcpInvocation,
  normalizeSapPrEnvTier,
  normalizeSapPrRepository,
  parseSapPrProfileId,
  sapPrRepositoryForProfile,
  type SapBackgroundJob,
  type SapBackgroundJobKind,
  type SapBackgroundJobState,
  type SapPrActivityResult,
  type SapPrActor,
  type SapPrCheck,
  type SapPrComment,
  type SapPrCommit,
  type SapPrEvent,
  type SapPrMergeJob,
  type SapPrObjectRef,
  type SapPrReconcileReport,
  type SapPrReviewThread,
  type SapPrState,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
  type SapWorkspaceProfileRef,
} from "@t3tools/source-control-sap";

type AdapterPrListResult = Awaited<ReturnType<SapPrBridge["listPrs"]>>;
type AdapterPr = AdapterPrListResult["prs"][number];
type AdapterPrActor = NonNullable<AdapterPr["author"]>;
type AdapterPrCheck = NonNullable<AdapterPr["checks"]>[number];
type AdapterPrCommit = AdapterPr["commits"][number];
type AdapterPrComment = NonNullable<AdapterPr["comments"]>[number];
type AdapterPrThread = NonNullable<AdapterPr["reviewThreads"]>[number];
type AdapterPrMergeJob = NonNullable<AdapterPr["mergeJob"]>;
type AdapterPrReconcileReport = NonNullable<AdapterPr["reconcileReport"]>;

const HUMAN_PANEL_CALLER = { surface: "panel", contributionId: "sap" } as const;
const AGENT_MCP_CALLER = { surface: "agent", contributionId: "sap" } as const;
const PANEL_ACTOR_LOGINS = new Set(["panel", "user"]);
const FALLBACK_ISO = "1970-01-01T00:00:00.000Z";

export interface SapPullRequestBridgeAdapterDeps {
  readonly prBridge: SapPrBridge;
  readonly resolveProfilesForWorkspace?: (input: {
    readonly projectId?: string | undefined;
    readonly workspaceRoot: string;
  }) => Promise<ReadonlyArray<SapWorkspaceProfileRef>>;
  readonly getViewerLogin?: (profileId?: string) => Promise<string | null>;
  readonly getAuthStatus?: () => Promise<{
    readonly authenticated: boolean;
    readonly account?: string | null | undefined;
    readonly detail?: string | null | undefined;
  }>;
  readonly isMcpInvocation?: () => boolean;
}

function normalizeString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function rawActorLogin(actor: AdapterPrActor | null | undefined): string {
  if (!actor) return "";
  return normalizeString(actor.login) || normalizeString(actor.id) || normalizeString(actor.name);
}

function isPanelActor(actor: AdapterPrActor | null | undefined): boolean {
  if (!actor || actor.isBot) return false;
  const login = rawActorLogin(actor);
  return login.length > 0 && PANEL_ACTOR_LOGINS.has(login.toLowerCase());
}

function mapActor(
  actor: AdapterPrActor | null | undefined,
  viewerLogin?: string | null,
): SapPrActor | null {
  if (!actor) return null;
  const rawLogin = rawActorLogin(actor);
  if (rawLogin.length === 0) return null;
  const normalizedViewer = normalizeString(viewerLogin);
  // Sidecar records panel-submitted reviews under caller surface ("panel"/"user") instead of the SAP profile login.
  const login = normalizedViewer.length > 0 && isPanelActor(actor) ? normalizedViewer : rawLogin;
  return {
    login,
    name: actor.name ?? null,
    avatarUrl: actor.avatarUrl ?? null,
    ...(actor.isBot === undefined ? {} : { isBot: actor.isBot }),
  };
}

function mapCheckStatus(status: string): PullRequestCheckStatus {
  switch (status) {
    case "pending":
    case "action-required":
    case "success":
    case "failure":
    case "skipped":
    case "neutral":
    case "cancelled":
      return status;
    case "running":
      return "pending";
    case "warning":
      return "neutral";
    default:
      return "pending";
  }
}

function mapPrState(state: string | undefined): SapPrState {
  switch (state) {
    case "open":
    case "merging":
    case "reconciling":
    case "checkpoint_pending":
    case "needs_attention":
    case "merged":
    case "closed":
      return state;
    default:
      return "open";
  }
}

function mapJobKind(kind: string): SapBackgroundJobKind {
  switch (kind) {
    case "pr_merge":
    case "pr_checks":
    case "pr_reconcile":
    case "pr_commit_prepare":
      return kind;
    default:
      return "pr_merge";
  }
}

function mapJobState(state: string): SapBackgroundJobState {
  switch (state) {
    case "queued":
    case "running":
    case "succeeded":
    case "failed":
    case "superseded":
      return state;
    default:
      return "running";
  }
}

function mapReviewDecision(value: string | undefined): PullRequestReviewDecision | null {
  switch (value) {
    case "approved":
    case "changes-requested":
    case "review-required":
      return value;
    default:
      return null;
  }
}

function mapDiffSide(side: string | undefined): PullRequestDiffSide {
  return side?.toLowerCase() === "left" ? "left" : "right";
}

function mapCommentKind(kind: string | undefined): PullRequestCommentKind | undefined {
  if (kind === "issue-comment" || kind === "review-comment" || kind === "review") {
    return kind;
  }
  return undefined;
}

function mapCheck(check: AdapterPrCheck): SapPrCheck {
  const name =
    normalizeString(check.name) ||
    normalizeString(check.kind) ||
    normalizeString(check.id) ||
    "check";
  const description = check.description ?? check.summary ?? check.reason ?? null;
  return {
    ...(check.id === undefined ? {} : { id: check.id }),
    name,
    status: mapCheckStatus(check.status),
    ...(description === null ? {} : { description }),
    ...(check.url === undefined ? {} : { url: check.url }),
    ...(check.required !== undefined
      ? { required: check.required }
      : check.blocking !== undefined
        ? { required: check.blocking }
        : {}),
    ...(check.log === undefined ? {} : { log: check.log }),
    ...(check.rerunnable === undefined ? {} : { rerunnable: check.rerunnable }),
  };
}

function mapCommit(commit: AdapterPrCommit, index: number): SapPrCommit {
  const touchedObjects: ReadonlyArray<SapPrObjectRef> | undefined = commit.touchedObjects?.map(
    (obj) => ({
      ...(obj.pgmid === undefined ? {} : { pgmid: obj.pgmid }),
      objectType: obj.objectType,
      objectName: obj.objectName,
      ...(obj.packageName !== undefined
        ? { packageName: obj.packageName }
        : obj.package !== undefined
          ? { packageName: obj.package }
          : {}),
    }),
  );
  return {
    oid: commit.oid,
    ...(commit.contentHash === undefined ? {} : { contentHash: commit.contentHash }),
    seq: commit.seq ?? index + 1,
    ...(commit.parentOid === undefined ? {} : { parentOid: commit.parentOid }),
    title:
      normalizeString(commit.title) || normalizeString(commit.message) || commit.oid.slice(0, 12),
    ...(commit.body === undefined ? {} : { body: commit.body }),
    timestamp: commit.timestamp ?? commit.createdAt ?? FALLBACK_ISO,
    author: mapActor(commit.author),
    ...(touchedObjects === undefined ? {} : { touchedObjects }),
    additions: commit.additions,
    deletions: commit.deletions,
    changedFiles: commit.changedFiles,
  };
}

function mapComment(comment: AdapterPrComment, viewerLogin?: string | null): SapPrComment {
  const kind = mapCommentKind(comment.kind);
  return {
    id: comment.id,
    ...(kind === undefined ? {} : { kind }),
    author: mapActor(comment.author, viewerLogin),
    body: comment.body,
    createdAt: comment.createdAt,
    ...(comment.editedAt === undefined ? {} : { editedAt: comment.editedAt }),
    ...(comment.path === undefined ? {} : { path: comment.path }),
    ...(comment.reviewState === undefined ? {} : { reviewState: comment.reviewState }),
  };
}

function mapReviewThread(thread: AdapterPrThread, viewerLogin?: string | null): SapPrReviewThread {
  return {
    id: thread.id,
    path: thread.path,
    line: thread.line ?? null,
    side: mapDiffSide(thread.side),
    isResolved: thread.isResolved ?? thread.resolved ?? false,
    isOutdated: thread.isOutdated ?? false,
    comments: (thread.comments ?? []).map((comment) => ({
      id: comment.id,
      author: mapActor(comment.author, viewerLogin),
      body: comment.body,
      createdAt: comment.createdAt,
      ...(comment.editedAt === undefined ? {} : { editedAt: comment.editedAt }),
    })),
    ...(thread.canResolve === undefined ? {} : { canResolve: thread.canResolve }),
  };
}

function mapMergeJob(job: AdapterPrMergeJob | undefined): SapPrMergeJob | null {
  if (!job) return null;
  return {
    jobId: job.jobId,
    state: mapJobState(job.state),
    ...(job.phase === undefined ? {} : { phase: job.phase }),
    ...(job.label === undefined ? {} : { label: job.label }),
    ...(job.completedSteps === undefined ? {} : { completedSteps: job.completedSteps }),
    ...(job.totalSteps === undefined ? {} : { totalSteps: job.totalSteps }),
    ...(job.pct === undefined ? {} : { pct: job.pct }),
    ...(job.resumeAttempt === undefined ? {} : { resumeAttempt: job.resumeAttempt }),
    ...(job.maxResumeAttempts === undefined ? {} : { maxResumeAttempts: job.maxResumeAttempts }),
    ...(job.createdTransport !== undefined
      ? { createdTransport: job.createdTransport }
      : job.transport !== undefined
        ? { createdTransport: job.transport }
        : {}),
    ...(job.pendingTransportCreate === undefined
      ? {}
      : { pendingTransportCreate: job.pendingTransportCreate }),
    ...(job.transportCreateAttemptedAt === undefined
      ? {}
      : { transportCreateAttemptedAt: job.transportCreateAttemptedAt }),
    ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
    ...(job.errorMessage === undefined ? {} : { errorMessage: job.errorMessage }),
  };
}

function mapReconcileReport(
  report: AdapterPrReconcileReport | undefined,
): SapPrReconcileReport | null {
  if (!report) return null;
  const rawRecorded: unknown = report.recordedSteps;
  const recordedSteps =
    typeof rawRecorded === "number"
      ? rawRecorded
      : Array.isArray(rawRecorded)
        ? rawRecorded.length
        : undefined;
  const rawRemaining: unknown = report.remainingSteps;
  const remainingSteps =
    typeof rawRemaining === "number"
      ? rawRemaining
      : Array.isArray(rawRemaining)
        ? rawRemaining.length
        : undefined;
  return {
    ...(report.outcome === undefined ? {} : { outcome: report.outcome }),
    ...(report.summary === undefined ? {} : { summary: report.summary }),
    ...(recordedSteps === undefined ? {} : { recordedSteps }),
    ...(remainingSteps === undefined ? {} : { remainingSteps }),
    ...(report.unknownSteps === undefined ? {} : { unknownSteps: report.unknownSteps }),
    ...(report.conflictReason === undefined ? {} : { conflictReason: report.conflictReason }),
    checkedAt: report.checkedAt,
  };
}

function mapBackgroundJob(job: AdapterBackgroundJob): SapBackgroundJob {
  return {
    id: job.id,
    kind: mapJobKind(job.kind),
    workspaceId: job.workspaceId,
    profileId: job.profileId,
    prId: job.prId,
    prNumber: job.prNumber,
    commitOid: job.commitOid,
    state: mapJobState(job.state),
    phase: job.phase,
    label: job.label,
    completedSteps: job.completedSteps,
    totalSteps: job.totalSteps,
    pct: job.pct,
    ...(job.stepStates === undefined ? {} : { stepStates: job.stepStates }),
    ...(job.resumeAttempt === undefined ? {} : { resumeAttempt: job.resumeAttempt }),
    ...(job.maxResumeAttempts === undefined ? {} : { maxResumeAttempts: job.maxResumeAttempts }),
    ...(job.nextRetryAt === undefined ? {} : { nextRetryAt: job.nextRetryAt }),
    ...(job.createdTransport === undefined ? {} : { createdTransport: job.createdTransport }),
    ...(job.errorCode === undefined ? {} : { errorCode: job.errorCode }),
    ...(job.errorMessage === undefined ? {} : { errorMessage: job.errorMessage }),
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
  };
}

function mapPullRequestRecord(pr: AdapterPr, fallbackRepository?: string): SapPullRequestRecord {
  const repository = normalizeSapPrRepository(
    normalizeString(pr.repository) ||
      normalizeString(fallbackRepository) ||
      sapPrRepositoryForProfile(pr.profileId),
  );
  const commits = pr.commits ?? [];
  const headCommitOid = normalizeString(pr.headCommitOid) || commits[commits.length - 1]?.oid || "";
  const dependsOnPrId = pr.dependsOnPrId ?? pr.dependsOn ?? null;
  const mergeJob = mapMergeJob(pr.mergeJob ?? pr.lastMergeJob);
  const reconcileReport = mapReconcileReport(pr.reconcileReport ?? pr.lastReconcile);
  const reviewDecision = mapReviewDecision(pr.reviewDecision);
  const legacyRecovery = pr as AdapterPr & {
    readonly recoveryBlock?: SapPullRequestRecord["recoveryBlock"];
    readonly pendingPublication?: SapPullRequestRecord["pendingPublication"];
  };

  return {
    ...(pr.schemaVersion === undefined ? {} : { schemaVersion: pr.schemaVersion }),
    id: pr.id,
    number: pr.number,
    repository,
    workspaceId: pr.workspaceId,
    ...(pr.worktreePath === undefined ? {} : { worktreePath: pr.worktreePath }),
    ...(pr.branch === undefined ? {} : { branch: pr.branch }),
    baseEnv: normalizeSapPrEnvTier(pr.baseEnv),
    profileId: pr.profileId,
    dependsOnPrId,
    title: pr.title,
    body: pr.body ?? "",
    state: mapPrState(pr.state),
    isDraft: pr.isDraft ?? false,
    ...(pr.transport !== undefined
      ? { transport: pr.transport }
      : pr.requestedTransport !== undefined
        ? { transport: pr.requestedTransport }
        : {}),
    ...(pr.resolvedTransport === undefined ? {} : { resolvedTransport: pr.resolvedTransport }),
    ...(pr.pendingTransportCreate === undefined
      ? {}
      : { pendingTransportCreate: pr.pendingTransportCreate }),
    ...(pr.transportCreateAttemptedAt === undefined
      ? {}
      : { transportCreateAttemptedAt: pr.transportCreateAttemptedAt }),
    ...(legacyRecovery.recoveryBlock === undefined
      ? {}
      : { recoveryBlock: legacyRecovery.recoveryBlock }),
    ...(legacyRecovery.pendingPublication === undefined
      ? {}
      : { pendingPublication: legacyRecovery.pendingPublication }),
    headCommitOid,
    commits: commits.map(mapCommit),
    checks: (pr.checks ?? []).map(mapCheck),
    ...(pr.comments === undefined
      ? {}
      : { comments: pr.comments.map((comment) => mapComment(comment)) }),
    ...(pr.reviewThreads === undefined
      ? {}
      : { reviewThreads: pr.reviewThreads.map((thread) => mapReviewThread(thread)) }),
    ...(pr.activeJobId === undefined ? {} : { activeJobId: pr.activeJobId }),
    ...(mergeJob === null ? {} : { mergeJob }),
    ...(reconcileReport === null ? {} : { reconcileReport }),
    author: mapActor(pr.author),
    ...(pr.mergedBy === undefined ? {} : { mergedBy: mapActor(pr.mergedBy) }),
    ...(pr.additions === undefined ? {} : { additions: pr.additions }),
    ...(pr.deletions === undefined ? {} : { deletions: pr.deletions }),
    ...(pr.changedFiles === undefined ? {} : { changedFiles: pr.changedFiles }),
    ...(reviewDecision === null ? {} : { reviewDecision }),
    createdAt: pr.createdAt,
    updatedAt: pr.updatedAt,
    ...(pr.mergedAt === undefined ? {} : { mergedAt: pr.mergedAt }),
    ...(pr.closedAt === undefined ? {} : { closedAt: pr.closedAt }),
  };
}

function isNotFoundBridgeError(error: unknown): boolean {
  if (!(error instanceof SapPrBridgeError)) return false;
  const code = error.code.toUpperCase();
  return code === "NOT_FOUND" || code === "SAP_PR_NOT_FOUND";
}

async function resolveCanonicalProfileId(
  rawProfileId: string | undefined,
): Promise<string | undefined> {
  const trimmed = rawProfileId?.trim();
  if (!trimmed) return undefined;
  const transportBridge = getActiveSapTransportTrackerBridge();
  if (transportBridge === null) return trimmed;
  const scopesResult = await transportBridge
    .getScopes()
    .catch(() => ({ configured: false, scopes: [] }));
  const lower = trimmed.toLowerCase();
  const match = scopesResult.scopes.find(
    (entry) =>
      entry.profileId.trim().toLowerCase() === lower || entry.scope.trim().toLowerCase() === lower,
  );
  if (match && match.profileId.trim().length > 0) {
    return match.profileId.trim();
  }
  return trimmed;
}

async function buildPrRefParams(input: { readonly repository: string; readonly number: number }) {
  const repository = normalizeSapPrRepository(input.repository);
  const profileId = await resolveCanonicalProfileId(parseSapPrProfileId(repository) ?? undefined);
  return {
    repository,
    ...(profileId === undefined ? {} : { profileId }),
    prNumber: input.number,
    number: input.number,
  };
}

async function resolveDefaultProfilesForWorkspace(input: {
  readonly projectId?: string | undefined;
  readonly workspaceRoot: string;
}): Promise<ReadonlyArray<SapWorkspaceProfileRef>> {
  const transportBridge = getActiveSapTransportTrackerBridge();
  if (transportBridge === null) return [];

  const scopesResult = await transportBridge
    .getScopes()
    .catch(() => ({ configured: false, scopes: [] }));
  if (!scopesResult.configured || scopesResult.scopes.length === 0) {
    return [];
  }

  let matchedScopeKeys: ReadonlyArray<string> = [];
  if (input.projectId !== undefined && transportBridge.getProjectScopes !== undefined) {
    matchedScopeKeys = await transportBridge
      .getProjectScopes({ id: input.projectId, workspaceRoot: input.workspaceRoot })
      .catch(() => []);
  }
  if (matchedScopeKeys.length === 0) {
    return [];
  }

  const wanted = new Set(matchedScopeKeys.map((scope) => normalizeSapTransportScope(scope)));
  const seenProfiles = new Set<string>();
  const resolved: Array<SapWorkspaceProfileRef> = [];

  for (const entry of scopesResult.scopes) {
    const scopeKey = normalizeSapTransportScope(entry.scope);
    const systemKey = normalizeSapTransportScope(entry.system);
    const profileKey = normalizeSapTransportScope(entry.profileId);
    if (!wanted.has(scopeKey) && !wanted.has(systemKey) && !wanted.has(profileKey)) {
      continue;
    }
    const profileId = normalizeString(entry.profileId) || normalizeString(entry.scope);
    if (profileId.length === 0) continue;
    const dedupe = profileId.toLowerCase();
    if (seenProfiles.has(dedupe)) continue;
    seenProfiles.add(dedupe);
    resolved.push({ profileId });
  }

  return resolved;
}

async function resolveDefaultViewerLogin(profileId?: string): Promise<string | null> {
  const transportBridge = getActiveSapTransportTrackerBridge();
  if (transportBridge === null) return "sap-user";
  const scopesResult = await transportBridge
    .getScopes()
    .catch(() => ({ configured: false, scopes: [] }));
  if (!scopesResult.configured || scopesResult.scopes.length === 0) {
    return null;
  }
  if (profileId) {
    const normalized = profileId.trim().toLowerCase();
    const match = scopesResult.scopes.find(
      (entry) =>
        entry.profileId.trim().toLowerCase() === normalized ||
        entry.scope.trim().toLowerCase() === normalized,
    );
    if (match) {
      return match.user.trim() || match.profileId.trim() || "sap-user";
    }
  }
  const firstWithUser = scopesResult.scopes.find((entry) => entry.user.trim().length > 0);
  return firstWithUser
    ? firstWithUser.user.trim()
    : scopesResult.scopes[0]?.profileId.trim() || "sap-user";
}

async function resolveDefaultAuthStatus() {
  const transportBridge = getActiveSapTransportTrackerBridge();
  if (transportBridge === null) {
    return { authenticated: true, account: null };
  }
  const scopesResult = await transportBridge
    .getScopes()
    .catch(() => ({ configured: false, scopes: [] }));
  const firstWithUser = scopesResult.scopes.find((entry) => entry.user.trim().length > 0);
  return {
    authenticated: scopesResult.configured,
    account: firstWithUser ? firstWithUser.user.trim() : null,
    ...(scopesResult.configured ? {} : { detail: "Подключите профиль SAP в настройках SAP ADE." }),
  };
}

function mapBridgeEvent(event: SapPrBridgeEvent): SapPrEvent | null {
  switch (event.topic) {
    case "sap.pr.changed": {
      const payload = event.payload;
      const rawPr = payload.pr;
      const profileId =
        normalizeString(payload.profileId) || normalizeString(rawPr?.profileId) || undefined;
      const rawRepository =
        normalizeString(payload.repository) ||
        normalizeString(rawPr?.repository) ||
        (profileId !== undefined ? sapPrRepositoryForProfile(profileId) : "");
      const repository =
        rawRepository.length > 0 ? normalizeSapPrRepository(rawRepository) : undefined;
      const pr = rawPr ? mapPullRequestRecord(rawPr, repository) : undefined;
      const worktreePath =
        typeof payload.worktreePath === "string" && payload.worktreePath.trim().length > 0
          ? payload.worktreePath.trim()
          : pr?.worktreePath;
      const branch =
        typeof payload.branch === "string" && payload.branch.trim().length > 0
          ? payload.branch.trim()
          : pr?.branch;
      return {
        type: "sap.pr.changed",
        ...(repository === undefined ? {} : { repository }),
        ...(profileId === undefined ? {} : { profileId }),
        ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
        ...(worktreePath === undefined ? {} : { worktreePath }),
        ...(branch === undefined ? {} : { branch }),
        prId: payload.prId,
        ...(payload.prNumber !== undefined
          ? { prNumber: payload.prNumber }
          : pr !== undefined
            ? { prNumber: pr.number }
            : {}),
        ...(payload.state !== undefined
          ? { state: mapPrState(payload.state) }
          : pr !== undefined
            ? { state: pr.state }
            : {}),
        ...(pr === undefined ? {} : { pr }),
      };
    }
    case "sap.job.changed": {
      return {
        type: "sap.job.changed",
        job: mapBackgroundJob(event.payload.job),
      };
    }
    case "sap.pr.mergeProgress": {
      const payload = event.payload;
      const profileId = normalizeString(payload.profileId) || undefined;
      const rawRepository =
        normalizeString(payload.repository) ||
        (profileId !== undefined ? sapPrRepositoryForProfile(profileId) : "");
      const repository =
        rawRepository.length > 0 ? normalizeSapPrRepository(rawRepository) : undefined;
      const phase = payload.phase ?? payload.progress?.phase;
      const pct = payload.pct ?? payload.progress?.pct;
      return {
        type: "sap.pr.mergeProgress",
        ...(repository === undefined ? {} : { repository }),
        ...(profileId === undefined ? {} : { profileId }),
        prId: payload.prId,
        ...(payload.prNumber === undefined ? {} : { prNumber: payload.prNumber }),
        jobId: payload.jobId,
        ...(phase === undefined ? {} : { phase }),
        ...(pct === undefined ? {} : { pct }),
      };
    }
    case "sap.pr.reviewSubmitted": {
      const payload = event.payload;
      const profileId = normalizeString(payload.profileId) || undefined;
      const rawRepository =
        normalizeString(payload.repository) ||
        (profileId !== undefined ? sapPrRepositoryForProfile(profileId) : "");
      const repository =
        rawRepository.length > 0 ? normalizeSapPrRepository(rawRepository) : undefined;
      return {
        type: "sap.pr.changed",
        ...(repository === undefined ? {} : { repository }),
        ...(profileId === undefined ? {} : { profileId }),
        ...(payload.workspaceId === undefined ? {} : { workspaceId: payload.workspaceId }),
        prId: payload.prId,
        ...(payload.prNumber === undefined ? {} : { prNumber: payload.prNumber }),
      };
    }
    default:
      return null;
  }
}

export function createSapPullRequestBridgeAdapter(
  deps: SapPullRequestBridgeAdapterDeps,
): SapPullRequestBridge {
  const isMcp = deps.isMcpInvocation ?? isCurrentFiberMcpInvocation;
  const resolveProfiles =
    deps.resolveProfilesForWorkspace ??
    deps.prBridge.resolveProfilesForWorkspace ??
    resolveDefaultProfilesForWorkspace;
  const getViewerLogin = deps.getViewerLogin ?? resolveDefaultViewerLogin;
  const getAuthStatus = deps.getAuthStatus ?? resolveDefaultAuthStatus;

  const resolveCaller = () => (isMcp() ? AGENT_MCP_CALLER : HUMAN_PANEL_CALLER);

  const assertHumanCaller = (operation: string): void => {
    if (isMcp()) {
      throw new SapPrBridgeError(
        "ADR_0003_HUMAN_APPROVAL_REQUIRED",
        `ADR-0003: "${operation}" requires direct human confirmation and cannot be invoked from an MCP agent fiber.`,
        { details: { operation, surface: "mcp" } },
      );
    }
  };

  return {
    getViewer: async (input) => {
      const profileId =
        input.repository === undefined
          ? undefined
          : (parseSapPrProfileId(input.repository) ?? undefined);
      return getViewerLogin(profileId);
    },

    getAuthStatus,

    resolveProfilesForWorkspace: resolveProfiles,

    listPrs: async (input) => {
      const repository = normalizeSapPrRepository(input.repository);
      const profileId = await resolveCanonicalProfileId(
        parseSapPrProfileId(repository) ?? undefined,
      );
      const result = await deps.prBridge.listPrs(
        {
          repository,
          ...(profileId === undefined ? {} : { profileId }),
          ...(input.state === undefined ? {} : { state: input.state }),
          ...(input.query === undefined ? {} : { query: input.query, search: input.query }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        },
        { caller: resolveCaller() },
      );
      const rawItems =
        Array.isArray(result.items) && result.items.length > 0
          ? result.items
          : Array.isArray(result.prs) && result.prs.length > 0
            ? result.prs
            : Array.isArray(result.pullRequests)
              ? result.pullRequests
              : (result.items ?? result.prs ?? []);
      return {
        items: rawItems.map((pr) => mapPullRequestRecord(pr, repository)),
        viewer: result.viewer ?? (await getViewerLogin(profileId)),
        ...(result.truncated === undefined ? {} : { truncated: result.truncated }),
      };
    },

    getPr: async (input) => {
      try {
        const result = await deps.prBridge.getPr(await buildPrRefParams(input), {
          caller: resolveCaller(),
        });
        const raw = result.pr ?? result.pullRequest;
        return raw ? mapPullRequestRecord(raw, input.repository) : null;
      } catch (error) {
        if (isNotFoundBridgeError(error)) return null;
        throw error;
      }
    },

    getActivity: async (input): Promise<SapPrActivityResult> => {
      const refParams = await buildPrRefParams(input);
      const result = await deps.prBridge.getActivity(refParams, {
        caller: resolveCaller(),
      });
      const pr = result.pr ?? result.pullRequest;
      const rawComments = result.comments ?? pr?.comments ?? [];
      const rawThreads = result.reviewThreads ?? pr?.reviewThreads ?? [];
      const hasApprovedReviewComment = rawComments.some(
        (comment) => comment.kind === "review" && comment.reviewState?.toUpperCase() === "APPROVED",
      );
      const needsSyntheticApproval = pr?.reviewDecision === "approved" && !hasApprovedReviewComment;
      const hasPanelActor =
        rawComments.some((comment) => isPanelActor(comment.author)) ||
        rawThreads.some((thread) =>
          (thread.comments ?? []).some((comment) => isPanelActor(comment.author)),
        );
      const viewerLogin =
        hasPanelActor || needsSyntheticApproval ? await getViewerLogin(refParams.profileId) : null;
      const comments = rawComments.map((comment) => mapComment(comment, viewerLogin));
      if (needsSyntheticApproval && viewerLogin !== null) {
        // Sidecar v1.4.4 records empty-body Approve verdicts on pr.reviewDecision without emitting a review comment.
        comments.push({
          id: `sap-pr-approval-${pr.id}`,
          kind: "review",
          author: { login: viewerLogin, name: viewerLogin, isBot: false },
          body: "",
          createdAt: pr.updatedAt || pr.createdAt || FALLBACK_ISO,
          reviewState: "APPROVED",
        });
      }
      const reviewThreads = rawThreads.map((thread) => mapReviewThread(thread, viewerLogin));
      const commits = (result.commits ?? pr?.commits ?? []).map(mapCommit);
      return {
        author: mapActor(result.author ?? pr?.author),
        comments,
        commentCount: result.commentCount ?? comments.length,
        commentsTruncated: result.commentsTruncated ?? false,
        reviewThreads,
        commits,
      };
    },

    getDiff: async (input) => {
      const result = await deps.prBridge.getDiff(
        {
          ...(await buildPrRefParams(input)),
          ...(input.commit === undefined ? {} : { commit: input.commit, commitOid: input.commit }),
          ...(input.path === undefined ? {} : { path: input.path }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        },
        { caller: resolveCaller() },
      );
      const files = result.files?.map((file) => ({
        oldPath: normalizeString(file.oldPath) || normalizeString(file.path),
        newPath: normalizeString(file.newPath) || normalizeString(file.path),
      }));
      return {
        patch: result.patch || result.unifiedDiff || "",
        truncated: result.truncated ?? false,
        nextCursor: result.nextCursor ?? null,
        ...(files === undefined ? {} : { files }),
      };
    },

    getDiffFileContents: async (input) => {
      const result = await deps.prBridge.getDiffFileContents(
        {
          ...(await buildPrRefParams(input)),
          ...(input.commit === undefined ? {} : { commit: input.commit, commitOid: input.commit }),
          path: input.newPath || input.oldPath,
          oldPath: input.oldPath,
          newPath: input.newPath,
          changeType: input.changeType,
        },
        { caller: resolveCaller() },
      );
      if (result.binary === true || result.isBinary === true) {
        throw new SapPrBridgeError(
          "SAP_PR_BINARY_FILE",
          "Неизменённые строки недоступны для бинарного файла.",
        );
      }
      if (result.truncated === true) {
        throw new SapPrBridgeError(
          "SAP_PR_CONTENT_TRUNCATED",
          "Исходный файл слишком большой и был усечён; неизменённые строки недоступны.",
        );
      }
      return {
        oldContents: result.oldContents ?? result.oldContent ?? result.beforeContent ?? "",
        newContents: result.newContents ?? result.newContent ?? result.afterContent ?? "",
      };
    },

    recheck: async (input) => {
      const result = await deps.prBridge.recheck(
        {
          ...(await buildPrRefParams(input)),
          ...(input.checkNames === undefined
            ? {}
            : { checks: input.checkNames, checkNames: input.checkNames }),
        },
        { caller: resolveCaller() },
      );
      return {
        ...(result.jobId === undefined ? {} : { jobId: result.jobId }),
        ...(result.checks === undefined ? {} : { checks: result.checks.map(mapCheck) }),
      };
    },

    updatePr: async (input) => {
      const result = await deps.prBridge.updatePr(
        {
          ...(await buildPrRefParams(input)),
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.isDraft === undefined ? {} : { isDraft: input.isDraft }),
          ...(input.transport === undefined ? {} : { transport: input.transport }),
          ...(input.dependsOnPrId === undefined
            ? {}
            : { dependsOnPrId: input.dependsOnPrId, dependsOn: input.dependsOnPrId }),
        },
        { caller: resolveCaller() },
      );
      const pr = result.pr ?? result.pullRequest;
      return pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {};
    },

    comment: async (input) => {
      await deps.prBridge.comment(
        {
          ...(await buildPrRefParams(input)),
          body: input.body,
        },
        { caller: resolveCaller() },
      );
    },

    submitReview: async (input) => {
      await deps.prBridge.submitReview(
        {
          ...(await buildPrRefParams(input)),
          verdict: input.verdict,
          decision: input.verdict,
          body: input.body,
          ...(input.expectedHeadSha === undefined
            ? {}
            : { expectedHeadSha: input.expectedHeadSha, commitOid: input.expectedHeadSha }),
          comments: input.comments.map((draft) => {
            const position = draft.position;
            const side =
              position.kind === "added"
                ? "right"
                : position.kind === "deleted"
                  ? "left"
                  : position.side;
            const line =
              position.kind === "added"
                ? position.newLine
                : position.kind === "deleted"
                  ? position.oldLine
                  : position.side === "left"
                    ? position.oldLine
                    : position.newLine;
            return {
              path: draft.path,
              line,
              side,
              body: draft.body,
              position,
            };
          }),
        },
        { caller: resolveCaller() },
      );
    },

    replyThread: async (input) => {
      await deps.prBridge.replyThread(
        {
          ...(await buildPrRefParams(input)),
          threadId: input.threadId,
          body: input.body,
        },
        { caller: resolveCaller() },
      );
    },

    resolveThread: async (input) => {
      await deps.prBridge.resolveThread(
        {
          ...(await buildPrRefParams(input)),
          threadId: input.threadId,
          resolved: input.resolved,
        },
        { caller: resolveCaller() },
      );
    },

    merge: async (input) => {
      assertHumanCaller("sap.pr.merge");
      const result = await deps.prBridge.merge(
        {
          ...(await buildPrRefParams(input)),
          ...(input.expectedHeadSha === undefined
            ? {}
            : {
                expectedHeadSha: input.expectedHeadSha,
                expectedHeadCommitOid: input.expectedHeadSha,
              }),
        },
        { caller: HUMAN_PANEL_CALLER },
      );
      const pr = result.pr ?? result.pullRequest;
      return {
        jobId: result.jobId,
        ...(pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {}),
      };
    },

    reconcile: async (input) => {
      assertHumanCaller("sap.pr.reconcile");
      const result = await deps.prBridge.reconcile(await buildPrRefParams(input), {
        caller: HUMAN_PANEL_CALLER,
      });
      const pr = result.pr ?? result.pullRequest;
      return {
        ...(result.jobId === undefined ? {} : { jobId: result.jobId }),
        ...(pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {}),
      };
    },

    resumeMerge: async (input) => {
      assertHumanCaller("sap.pr.resumeMerge");
      const result = await deps.prBridge.resumeMerge(
        {
          ...(await buildPrRefParams(input)),
          ...(input.expectedHeadSha === undefined
            ? {}
            : {
                expectedHeadSha: input.expectedHeadSha,
                expectedHeadCommitOid: input.expectedHeadSha,
              }),
        },
        { caller: HUMAN_PANEL_CALLER },
      );
      const pr = result.pr ?? result.pullRequest;
      return {
        jobId: result.jobId,
        ...(pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {}),
      };
    },

    acceptSapState: async (input) => {
      assertHumanCaller("sap.pr.acceptSapState");
      const result = await deps.prBridge.acceptSapState(await buildPrRefParams(input), {
        caller: HUMAN_PANEL_CALLER,
      });
      const pr = result.pr ?? result.pullRequest;
      return pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {};
    },

    close: async (input) => {
      const result = await deps.prBridge.close(await buildPrRefParams(input), {
        caller: resolveCaller(),
      });
      const pr = result.pr ?? result.pullRequest;
      return pr ? { pr: mapPullRequestRecord(pr, input.repository) } : {};
    },

    listJobs: async (input) => {
      const repository =
        input.repository === undefined ? undefined : normalizeSapPrRepository(input.repository);
      const rawProfileId =
        input.profileId ??
        (repository === undefined ? undefined : (parseSapPrProfileId(repository) ?? undefined));
      const profileId = await resolveCanonicalProfileId(rawProfileId);
      const result = await deps.prBridge.listJobs(
        {
          ...(repository === undefined ? {} : { repository }),
          ...(profileId === undefined ? {} : { profileId }),
          ...(input.prId === undefined ? {} : { prId: input.prId }),
          ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
          ...(input.includeFinished === undefined
            ? {}
            : { includeFinished: input.includeFinished }),
        },
        { caller: resolveCaller() },
      );
      return (result.jobs ?? []).map(mapBackgroundJob);
    },

    subscribePrEvents: (listener) =>
      deps.prBridge.subscribePrEvents((rawEvent) => {
        const mapped = mapBridgeEvent(rawEvent);
        if (mapped !== null) {
          listener(mapped);
        }
      }),
  };
}
