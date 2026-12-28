import {
  SapPrBridgeError,
  type SapBackgroundJob as AdapterBgJob,
  type SapPrBridge,
  type SapPrBridgeEvent,
} from "@sap-ade/t3-adapter";
import type {
  PullRequestCheckStatus,
  PullRequestCommentKind,
  PullRequestReviewDecision,
} from "@t3tools/contracts/pullRequest";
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
  type SapPrReviewThread,
  type SapPrState,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
  type SapWorkspaceProfileRef,
} from "@t3tools/source-control-sap";

type AdapterPr = Awaited<ReturnType<SapPrBridge["listPrs"]>>["prs"][number];
type AdapterActor = NonNullable<AdapterPr["author"]>;

const HUMAN_CALLER = { surface: "panel", contributionId: "sap" } as const;
const AGENT_CALLER = { surface: "agent", contributionId: "sap" } as const;
const PANEL_LOGINS = new Set(["panel", "user"]);
const FALLBACK_ISO = "1970-01-01T00:00:00.000Z";
const CHECK_STATUSES = new Set([
  "pending",
  "action-required",
  "success",
  "failure",
  "skipped",
  "neutral",
  "cancelled",
]);
const PR_STATES = new Set([
  "open",
  "merging",
  "reconciling",
  "checkpoint_pending",
  "needs_attention",
  "merged",
  "closed",
]);
const JOB_KINDS = new Set(["pr_merge", "pr_checks", "pr_reconcile", "pr_commit_prepare"]);
const JOB_STATES = new Set(["queued", "running", "succeeded", "failed", "superseded"]);
const REVIEW_DECISIONS = new Set(["approved", "changes-requested", "review-required"]);
const COMMENT_KINDS = new Set(["issue-comment", "review-comment", "review"]);

export interface SapPullRequestBridgeAdapterDeps {
  readonly prBridge: SapPrBridge;
  readonly resolveProfilesForWorkspace?: (i: {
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

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const rawLogin = (a?: AdapterActor | null) => (a ? str(a.login) || str(a.id) || str(a.name) : "");
const isPanelActor = (a?: AdapterActor | null) =>
  Boolean(a && !a.isBot && PANEL_LOGINS.has(rawLogin(a).toLowerCase()));
const mapActor = (a?: AdapterActor | null, viewer?: string | null): SapPrActor | null => {
  const raw = rawLogin(a);
  if (!a || !raw) return null;
  const v = str(viewer);
  return {
    login: v && isPanelActor(a) ? v : raw,
    name: a.name ?? null,
    avatarUrl: a.avatarUrl ?? null,
    ...(a.isBot === undefined ? {} : { isBot: a.isBot }),
  };
};
const mapPrState = (s?: string): SapPrState => (s && PR_STATES.has(s) ? (s as SapPrState) : "open");
const mapJobState = (s: string): SapBackgroundJobState =>
  JOB_STATES.has(s) ? (s as SapBackgroundJobState) : "running";
const mapCheck = (c: NonNullable<AdapterPr["checks"]>[number]): SapPrCheck => ({
  ...c,
  name: str(c.name) || str(c.kind) || str(c.id) || "check",
  status: CHECK_STATUSES.has(c.status)
    ? (c.status as PullRequestCheckStatus)
    : c.status === "warning"
      ? "neutral"
      : "pending",
  description: c.description ?? c.summary ?? c.reason ?? undefined,
  required: c.required ?? c.blocking,
});
const mapCommit = (c: AdapterPr["commits"][number], i: number): SapPrCommit => ({
  ...c,
  seq: c.seq ?? i + 1,
  title: str(c.title) || str(c.message) || c.oid.slice(0, 12),
  timestamp: c.timestamp ?? c.createdAt ?? FALLBACK_ISO,
  author: mapActor(c.author),
  touchedObjects: c.touchedObjects?.map((o) => ({ ...o, packageName: o.packageName ?? o.package })),
});
const mapComment = (
  c: NonNullable<AdapterPr["comments"]>[number],
  viewer?: string | null,
): SapPrComment => ({
  ...c,
  kind: c.kind && COMMENT_KINDS.has(c.kind) ? (c.kind as PullRequestCommentKind) : undefined,
  author: mapActor(c.author, viewer),
});
const mapThread = (
  t: NonNullable<AdapterPr["reviewThreads"]>[number],
  viewer?: string | null,
): SapPrReviewThread => ({
  ...t,
  line: t.line ?? null,
  side: t.side?.toLowerCase() === "left" ? "left" : "right",
  isResolved: t.isResolved ?? t.resolved ?? false,
  isOutdated: t.isOutdated ?? false,
  comments: (t.comments ?? []).map((c) => ({ ...c, author: mapActor(c.author, viewer) })),
});
const mapBgJob = (j: AdapterBgJob): SapBackgroundJob => ({
  ...j,
  kind: JOB_KINDS.has(j.kind) ? (j.kind as SapBackgroundJobKind) : "pr_merge",
  state: mapJobState(j.state),
});
const stepCnt = (v: unknown) =>
  typeof v === "number" ? v : Array.isArray(v) ? v.length : undefined;

function mapPr(pr: AdapterPr, fallbackRepo?: string): SapPullRequestRecord {
  const repository = normalizeSapPrRepository(
    str(pr.repository) || str(fallbackRepo) || sapPrRepositoryForProfile(pr.profileId),
  );
  const commits = pr.commits ?? [];
  const mj = pr.mergeJob ?? pr.lastMergeJob;
  const rc = pr.reconcileReport ?? pr.lastReconcile;
  return {
    ...(pr as unknown as SapPullRequestRecord),
    repository,
    baseEnv: normalizeSapPrEnvTier(pr.baseEnv),
    dependsOnPrId: pr.dependsOnPrId ?? pr.dependsOn ?? null,
    body: pr.body ?? "",
    state: mapPrState(pr.state),
    isDraft: pr.isDraft ?? false,
    transport: pr.transport ?? pr.requestedTransport,
    headCommitOid: str(pr.headCommitOid) || commits.at(-1)?.oid || "",
    commits: commits.map(mapCommit),
    checks: (pr.checks ?? []).map(mapCheck),
    comments: pr.comments?.map((c) => mapComment(c)),
    reviewThreads: pr.reviewThreads?.map((t) => mapThread(t)),
    mergeJob: mj
      ? {
          ...mj,
          state: mapJobState(mj.state),
          createdTransport: mj.createdTransport ?? mj.transport,
        }
      : undefined,
    reconcileReport: rc
      ? {
          ...rc,
          recordedSteps: stepCnt(rc.recordedSteps),
          remainingSteps: stepCnt(rc.remainingSteps),
        }
      : undefined,
    author: mapActor(pr.author),
    mergedBy: pr.mergedBy !== undefined ? mapActor(pr.mergedBy) : undefined,
    reviewDecision:
      pr.reviewDecision && REVIEW_DECISIONS.has(pr.reviewDecision)
        ? (pr.reviewDecision as PullRequestReviewDecision)
        : undefined,
  };
}

const getTransportScopes = () =>
  getActiveSapTransportTrackerBridge()
    ?.getScopes()
    .catch(() => ({ configured: false, scopes: [] })) ?? Promise.resolve(null);

async function resolveCanonicalProfileId(raw?: string) {
  const t = raw?.trim();
  if (!t) return undefined;
  const l = t.toLowerCase();
  const m = (await getTransportScopes())?.scopes.find(
    (e) => e.profileId.trim().toLowerCase() === l || e.scope.trim().toLowerCase() === l,
  );
  return m?.profileId.trim() || t;
}

async function refParams(i: { readonly repository: string; readonly number: number }) {
  const repository = normalizeSapPrRepository(i.repository);
  const profileId = await resolveCanonicalProfileId(parseSapPrProfileId(repository) ?? undefined);
  return { repository, ...(profileId ? { profileId } : {}), prNumber: i.number, number: i.number };
}

async function defaultResolveProfiles(i: {
  readonly projectId?: string | undefined;
  readonly workspaceRoot: string;
}) {
  const b = getActiveSapTransportTrackerBridge();
  if (!b?.getProjectScopes || !i.projectId) return [];
  const [res, keys] = await Promise.all([
    b.getScopes().catch(() => ({ configured: false, scopes: [] })),
    b.getProjectScopes({ id: i.projectId, workspaceRoot: i.workspaceRoot }).catch(() => []),
  ]);
  if (!res.configured || !keys.length) return [];
  const wanted = new Set(keys.map(normalizeSapTransportScope));
  const seen = new Set<string>();
  return res.scopes
    .filter(
      (e) =>
        wanted.has(normalizeSapTransportScope(e.scope)) ||
        wanted.has(normalizeSapTransportScope(e.system)) ||
        wanted.has(normalizeSapTransportScope(e.profileId)),
    )
    .map((e) => str(e.profileId) || str(e.scope))
    .filter((id) => id && !seen.has(id.toLowerCase()) && Boolean(seen.add(id.toLowerCase())))
    .map((profileId) => ({ profileId }));
}

async function defaultViewerLogin(profileId?: string): Promise<string | null> {
  const res = await getTransportScopes();
  if (!res) return "sap-user";
  if (!res.configured || !res.scopes.length) return null;
  if (profileId) {
    const l = profileId.trim().toLowerCase();
    const m = res.scopes.find(
      (e) => e.profileId.trim().toLowerCase() === l || e.scope.trim().toLowerCase() === l,
    );
    if (m) return m.user.trim() || m.profileId.trim() || "sap-user";
  }
  return (
    res.scopes.find((e) => e.user.trim())?.user.trim() ||
    res.scopes[0]?.profileId.trim() ||
    "sap-user"
  );
}

function mapBridgeEvent(event: SapPrBridgeEvent): SapPrEvent | null {
  if (event.topic === "sap.job.changed")
    return { type: "sap.job.changed", job: mapBgJob(event.payload.job) };
  if (
    event.topic !== "sap.pr.changed" &&
    event.topic !== "sap.pr.mergeProgress" &&
    event.topic !== "sap.pr.reviewSubmitted"
  )
    return null;
  const p = event.payload as Record<string, unknown>;
  const rawPr = event.topic === "sap.pr.changed" ? event.payload.pr : undefined;
  const profileId = str(p.profileId) || str(rawPr?.profileId) || undefined;
  const rawRepo =
    str(p.repository) ||
    str(rawPr?.repository) ||
    (profileId ? sapPrRepositoryForProfile(profileId) : "");
  const repository = rawRepo ? normalizeSapPrRepository(rawRepo) : undefined;
  if (event.topic === "sap.pr.mergeProgress") {
    return {
      type: "sap.pr.mergeProgress",
      repository,
      profileId,
      prId: event.payload.prId,
      prNumber: event.payload.prNumber,
      jobId: event.payload.jobId,
      phase: event.payload.phase ?? event.payload.progress?.phase,
      pct: event.payload.pct ?? event.payload.progress?.pct,
    };
  }
  const pr = rawPr ? mapPr(rawPr, repository) : undefined;
  return {
    type: "sap.pr.changed",
    repository,
    profileId,
    workspaceId: typeof p.workspaceId === "string" ? p.workspaceId : undefined,
    worktreePath: str(p.worktreePath) || pr?.worktreePath,
    branch: str(p.branch) || pr?.branch,
    prId: typeof p.prId === "string" ? p.prId : undefined,
    prNumber: (typeof p.prNumber === "number" ? p.prNumber : undefined) ?? pr?.number,
    state: typeof p.state === "string" ? mapPrState(p.state) : pr?.state,
    pr,
  };
}

export function createSapPullRequestBridgeAdapter(
  deps: SapPullRequestBridgeAdapterDeps,
): SapPullRequestBridge {
  const isMcp = deps.isMcpInvocation ?? isCurrentFiberMcpInvocation;
  const getViewerLogin = deps.getViewerLogin ?? defaultViewerLogin;
  const caller = () => ({ caller: isMcp() ? AGENT_CALLER : HUMAN_CALLER });
  const assertHuman = (op: string) => {
    if (isMcp())
      throw new SapPrBridgeError(
        "ADR_0003_HUMAN_APPROVAL_REQUIRED",
        `ADR-0003: "${op}" requires direct human confirmation and cannot be invoked from an MCP agent fiber.`,
        { details: { operation: op, surface: "mcp" } },
      );
  };
  const mapMut = (
    res: { readonly pr?: AdapterPr; readonly pullRequest?: AdapterPr; readonly jobId?: string },
    repo: string,
  ) => {
    const pr = res.pr ?? res.pullRequest;
    return {
      ...(res.jobId !== undefined ? { jobId: res.jobId } : {}),
      ...(pr ? { pr: mapPr(pr, repo) } : {}),
    };
  };

  return {
    getViewer: (i) =>
      getViewerLogin(i.repository ? (parseSapPrProfileId(i.repository) ?? undefined) : undefined),
    getAuthStatus:
      deps.getAuthStatus ??
      (async () => {
        const res = await getTransportScopes();
        if (!res) return { authenticated: true, account: null };
        return {
          authenticated: res.configured,
          account: res.scopes.find((e) => e.user.trim())?.user.trim() ?? null,
          ...(res.configured ? {} : { detail: "Подключите профиль SAP в настройках SAP ADE." }),
        };
      }),
    resolveProfilesForWorkspace:
      deps.resolveProfilesForWorkspace ??
      deps.prBridge.resolveProfilesForWorkspace ??
      defaultResolveProfiles,

    listPrs: async (i) => {
      const repository = normalizeSapPrRepository(i.repository);
      const profileId = await resolveCanonicalProfileId(
        parseSapPrProfileId(repository) ?? undefined,
      );
      const r = await deps.prBridge.listPrs(
        {
          repository,
          ...(profileId ? { profileId } : {}),
          ...(i.state ? { state: i.state } : {}),
          ...(i.query !== undefined ? { query: i.query, search: i.query } : {}),
          ...(i.limit !== undefined ? { limit: i.limit } : {}),
        },
        caller(),
      );
      const raw = r.items?.length
        ? r.items
        : r.prs?.length
          ? r.prs
          : (r.pullRequests ?? r.items ?? r.prs ?? []);
      return {
        items: raw.map((p) => mapPr(p, repository)),
        viewer: r.viewer ?? (await getViewerLogin(profileId)),
        ...(r.truncated !== undefined ? { truncated: r.truncated } : {}),
      };
    },
    getPr: async (i) => {
      try {
        const r = await deps.prBridge.getPr(await refParams(i), caller());
        const raw = r.pr ?? r.pullRequest;
        return raw ? mapPr(raw, i.repository) : null;
      } catch (e) {
        if (
          e instanceof SapPrBridgeError &&
          (e.code.toUpperCase() === "NOT_FOUND" || e.code.toUpperCase() === "SAP_PR_NOT_FOUND")
        )
          return null;
        throw e;
      }
    },
    getActivity: async (i): Promise<SapPrActivityResult> => {
      const rp = await refParams(i);
      const r = await deps.prBridge.getActivity(rp, caller());
      const pr = r.pr ?? r.pullRequest;
      const rawComments = r.comments ?? pr?.comments ?? [];
      const rawThreads = r.reviewThreads ?? pr?.reviewThreads ?? [];
      const needsApproval =
        pr?.reviewDecision === "approved" &&
        !rawComments.some(
          (c) => c.kind === "review" && c.reviewState?.toUpperCase() === "APPROVED",
        );
      const hasPanel =
        rawComments.some((c) => isPanelActor(c.author)) ||
        rawThreads.some((t) => (t.comments ?? []).some((c) => isPanelActor(c.author)));
      const viewer = hasPanel || needsApproval ? await getViewerLogin(rp.profileId) : null;
      const comments = rawComments.map((c) => mapComment(c, viewer));
      if (needsApproval && viewer !== null) {
        comments.push({
          id: `sap-pr-approval-${pr.id}`,
          kind: "review",
          author: { login: viewer, name: viewer, isBot: false },
          body: "",
          createdAt: pr.updatedAt || pr.createdAt || FALLBACK_ISO,
          reviewState: "APPROVED",
        });
      }
      return {
        author: mapActor(r.author ?? pr?.author),
        comments,
        commentCount: r.commentCount ?? comments.length,
        commentsTruncated: r.commentsTruncated ?? false,
        reviewThreads: rawThreads.map((t) => mapThread(t, viewer)),
        commits: (r.commits ?? pr?.commits ?? []).map(mapCommit),
      };
    },
    getDiff: async (i) => {
      const r = await deps.prBridge.getDiff(
        {
          ...(await refParams(i)),
          ...(i.commit !== undefined ? { commit: i.commit, commitOid: i.commit } : {}),
          ...(i.path !== undefined ? { path: i.path } : {}),
          ...(i.cursor !== undefined ? { cursor: i.cursor } : {}),
        },
        caller(),
      );
      return {
        patch: r.patch || r.unifiedDiff || "",
        truncated: r.truncated ?? false,
        nextCursor: r.nextCursor ?? null,
        files: r.files?.map((f) => ({
          oldPath: str(f.oldPath) || str(f.path),
          newPath: str(f.newPath) || str(f.path),
        })),
      };
    },
    getDiffFileContents: async (i) => {
      const r = await deps.prBridge.getDiffFileContents(
        {
          ...(await refParams(i)),
          ...(i.commit !== undefined ? { commit: i.commit, commitOid: i.commit } : {}),
          path: i.newPath || i.oldPath,
          oldPath: i.oldPath,
          newPath: i.newPath,
          changeType: i.changeType,
        },
        caller(),
      );
      if (r.binary || r.isBinary)
        throw new SapPrBridgeError(
          "SAP_PR_BINARY_FILE",
          "Неизменённые строки недоступны для бинарного файла.",
        );
      if (r.truncated)
        throw new SapPrBridgeError(
          "SAP_PR_CONTENT_TRUNCATED",
          "Исходный файл слишком большой и был усечён; неизменённые строки недоступны.",
        );
      return {
        oldContents: r.oldContents ?? r.oldContent ?? r.beforeContent ?? "",
        newContents: r.newContents ?? r.newContent ?? r.afterContent ?? "",
      };
    },
    recheck: async (i) => {
      const r = await deps.prBridge.recheck(
        {
          ...(await refParams(i)),
          ...(i.checkNames ? { checks: i.checkNames, checkNames: i.checkNames } : {}),
        },
        caller(),
      );
      return {
        ...(r.jobId !== undefined ? { jobId: r.jobId } : {}),
        ...(r.checks !== undefined ? { checks: r.checks.map(mapCheck) } : {}),
      };
    },
    updatePr: async (i) =>
      mapMut(
        await deps.prBridge.updatePr(
          {
            ...(await refParams(i)),
            ...(i.title !== undefined ? { title: i.title } : {}),
            ...(i.body !== undefined ? { body: i.body } : {}),
            ...(i.isDraft !== undefined ? { isDraft: i.isDraft } : {}),
            ...(i.transport !== undefined ? { transport: i.transport } : {}),
            ...(i.dependsOnPrId !== undefined
              ? { dependsOnPrId: i.dependsOnPrId, dependsOn: i.dependsOnPrId }
              : {}),
          },
          caller(),
        ),
        i.repository,
      ),
    comment: async (i) => {
      await deps.prBridge.comment({ ...(await refParams(i)), body: i.body }, caller());
    },
    submitReview: async (i) => {
      await deps.prBridge.submitReview(
        {
          ...(await refParams(i)),
          verdict: i.verdict,
          decision: i.verdict,
          body: i.body,
          ...(i.expectedHeadSha !== undefined
            ? { expectedHeadSha: i.expectedHeadSha, commitOid: i.expectedHeadSha }
            : {}),
          comments: i.comments.map((d) => {
            const p = d.position;
            return {
              path: d.path,
              side: p.kind === "added" ? "right" : p.kind === "deleted" ? "left" : p.side,
              line:
                p.kind === "added"
                  ? p.newLine
                  : p.kind === "deleted"
                    ? p.oldLine
                    : p.side === "left"
                      ? p.oldLine
                      : p.newLine,
              body: d.body,
              position: p,
            };
          }),
        },
        caller(),
      );
    },
    replyThread: async (i) => {
      await deps.prBridge.replyThread(
        { ...(await refParams(i)), threadId: i.threadId, body: i.body },
        caller(),
      );
    },
    resolveThread: async (i) => {
      await deps.prBridge.resolveThread(
        { ...(await refParams(i)), threadId: i.threadId, resolved: i.resolved },
        caller(),
      );
    },
    merge: async (i) => {
      assertHuman("sap.pr.merge");
      return mapMut(
        await deps.prBridge.merge(
          {
            ...(await refParams(i)),
            ...(i.expectedHeadSha !== undefined
              ? { expectedHeadSha: i.expectedHeadSha, expectedHeadCommitOid: i.expectedHeadSha }
              : {}),
          },
          { caller: HUMAN_CALLER },
        ),
        i.repository,
      );
    },
    reconcile: async (i) => {
      assertHuman("sap.pr.reconcile");
      return mapMut(
        await deps.prBridge.reconcile(await refParams(i), { caller: HUMAN_CALLER }),
        i.repository,
      );
    },
    resumeMerge: async (i) => {
      assertHuman("sap.pr.resumeMerge");
      return mapMut(
        await deps.prBridge.resumeMerge(
          {
            ...(await refParams(i)),
            ...(i.expectedHeadSha !== undefined
              ? { expectedHeadSha: i.expectedHeadSha, expectedHeadCommitOid: i.expectedHeadSha }
              : {}),
          },
          { caller: HUMAN_CALLER },
        ),
        i.repository,
      );
    },
    acceptSapState: async (i) => {
      assertHuman("sap.pr.acceptSapState");
      return mapMut(
        await deps.prBridge.acceptSapState(await refParams(i), { caller: HUMAN_CALLER }),
        i.repository,
      );
    },
    close: async (i) =>
      mapMut(await deps.prBridge.close(await refParams(i), caller()), i.repository),
    listJobs: async (i) => {
      const repository =
        i.repository !== undefined ? normalizeSapPrRepository(i.repository) : undefined;
      const profileId = await resolveCanonicalProfileId(
        i.profileId ?? (repository ? (parseSapPrProfileId(repository) ?? undefined) : undefined),
      );
      const r = await deps.prBridge.listJobs(
        {
          ...(repository ? { repository } : {}),
          ...(profileId ? { profileId } : {}),
          ...(i.prId ? { prId: i.prId } : {}),
          ...(i.prNumber !== undefined ? { prNumber: i.prNumber } : {}),
          ...(i.includeFinished !== undefined ? { includeFinished: i.includeFinished } : {}),
        },
        caller(),
      );
      return (r.jobs ?? []).map(mapBgJob);
    },
    subscribePrEvents: (l) =>
      deps.prBridge.subscribePrEvents((raw) => {
        const m = mapBridgeEvent(raw);
        if (m) l(m);
      }),
  };
}
