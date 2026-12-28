import type {
  PullRequestActor,
  PullRequestCapabilities,
  PullRequestViewerPermissions,
} from "@t3tools/contracts/pullRequest";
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
  type SapPrEvent,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "./bridge.ts";
import {
  computeSapPrChecksState,
  computeSapPrMergeability,
  computeSapPrTotals,
  getSapPrParentMergeBlock,
  mapSapPrStateToPullRequestState,
  resolveSapPrBranches,
  resolveSapPrStack,
  sapPrCanonicalUrl,
} from "./stack.ts";

const ADR_0003_MCP_MERGE = "ADR-0003: публикацию SAP PR может запускать только человек из UI Takt.";
const ADR_0003_AUTO_MERGE = "ADR-0003: auto-merge для SAP PR запрещён политикой безопасности.";
const BRIDGE_UNAVAILABLE = "Подключите профиль SAP в настройках SAP ADE.";

export class SapPrMcpInvocationMarker extends Context.Service<SapPrMcpInvocationMarker, unknown>()(
  // oxlint-disable-next-line effecttsgo/deterministic-keys -- Must match apps/server/src/mcp/McpInvocationContext.ts key verbatim without importing apps/server.
  "t3/mcp/McpInvocationContext",
) {}

export const isCurrentFiberMcpInvocation = (): boolean => {
  const f = Fiber.getCurrent();
  return (
    f !== undefined && Context.getOrUndefined(f.context, SapPrMcpInvocationMarker) !== undefined
  );
};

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
  reviewers: { request: false, listCandidates: false },
  edit: { changeRequest: true, comment: false },
};

export interface SapPullRequestProviderOptions {
  readonly getBridge?: () => SapPullRequestBridge | null;
  readonly isMcpInvocation?: () => boolean;
}

const isPrErr = Schema.is(PullRequestProviderError);
const prErr = (
  operation: string,
  reason: PullRequestProviderError["reason"],
  detail: string,
  cause?: unknown,
  retryAt?: number,
) =>
  new PullRequestProviderError({
    provider: SAP_PR_PROVIDER_KIND,
    operation,
    reason,
    detail,
    ...(retryAt === undefined ? {} : { retryAt }),
    ...(cause === undefined ? {} : { cause }),
  });

const ERROR_CODE_MAP: Record<string, readonly [PullRequestProviderError["reason"], string]> = {
  SAP_PR_NOT_FOUND: ["not-found", "SAP PR не найден."],
  NOT_FOUND: ["not-found", "SAP PR не найден."],
  FORBIDDEN: [
    "forbidden",
    "Операция SAP PR запрещена политикой безопасности или состоянием стека.",
  ],
  SAP_PR_PARENT_NOT_MERGED: [
    "forbidden",
    "Операция SAP PR запрещена политикой безопасности или состоянием стека.",
  ],
  LANDSCAPE_WRITE_FORBIDDEN: [
    "forbidden",
    "Операция SAP PR запрещена политикой безопасности или состоянием стека.",
  ],
  UNAUTHENTICATED: ["unauthenticated", BRIDGE_UNAVAILABLE],
  SAP_NOT_CONFIGURED: ["unauthenticated", BRIDGE_UNAVAILABLE],
  RATE_LIMITED: ["rate-limited", "Превышен лимит запросов к SAP PR. Повторите позже."],
  SAP_PR_BINARY_FILE: ["failed", "Неизменённые строки недоступны для бинарного файла."],
  SAP_PR_CONTENT_TRUNCATED: [
    "failed",
    "Исходный файл слишком большой и был усечён; неизменённые строки недоступны.",
  ],
};

function mapBridgeError(op: string, cause: unknown): PullRequestProviderError {
  if (isPrErr(cause)) return cause;
  const rec =
    typeof cause === "object" && cause !== null ? (cause as Record<string, unknown>) : null;
  const code = typeof rec?.code === "string" ? rec.code.trim().toUpperCase() : "";
  const retryAt =
    typeof rec?.retryAt === "number" && Number.isFinite(rec.retryAt) ? rec.retryAt : undefined;
  const [reason, fb] = code.startsWith("ADR_0003_")
    ? ([
        "forbidden",
        "Операция SAP PR запрещена политикой безопасности или состоянием стека.",
      ] as const)
    : (ERROR_CODE_MAP[code] ?? (["failed", `Ошибка SAP PR в операции ${op}.`] as const));
  return prErr(op, reason, userFacingSourceControlDetail(cause) ?? fb, cause, retryAt);
}

const toActor = (a: SapPrActor | null | undefined): PullRequestActor | null => {
  const login = a?.login.trim();
  return login
    ? {
        login,
        name: a?.name ?? null,
        avatarUrl: a?.avatarUrl ?? null,
        ...(a?.isBot === undefined ? {} : { isBot: a.isBot }),
      }
    : null;
};

const toCheck = (c: SapPrCheck): ProviderCheck => ({
  name: c.name,
  status: c.status,
  description: c.description ?? null,
  url: c.url ?? null,
  ...(c.required === undefined ? {} : { required: c.required }),
  ...(c.id === undefined ? {} : { nativeId: c.id }),
});

const TR_UNRESOLVED_RE =
  /^(?:transport_lookup_failed|ambiguous_created_transport|transport_adopt_failed|transport_create_outcome_unknown|transport_unresolved)$/u;
const REC_CTS_RE =
  /^(?:reconcile_unknown|reconcile_start_failed|reconcile_required|sap_pr_pending_publication|cts_missing|cts_transport_mismatch|cts_unknown|cts_transport_unverified|cts_transport_missing|cts_not_required_rejected|cts_unverified)(?:$|[ :])/u;
const hasCode = (raw: string | null | undefined, re: RegExp) =>
  Boolean(raw?.split(";").some((p) => re.test(p.trim().toLowerCase())));

function hasSafetyBlock(pr: SapPullRequestRecord): boolean {
  if (pr.state !== "open" && pr.state !== "needs_attention") return false;
  if (
    pr.recoveryBlock?.active ||
    pr.pendingPublication === true ||
    (typeof pr.pendingPublication === "object" && pr.pendingPublication?.active)
  )
    return true;
  const hasTr = Boolean(pr.resolvedTransport?.trim());
  const rec = pr.reconcileReport;
  if (
    rec &&
    ((rec.unknownSteps ?? 0) > 0 ||
      rec.outcome === "unknown" ||
      hasCode(rec.conflictReason, REC_CTS_RE) ||
      (!hasTr && hasCode(rec.conflictReason, TR_UNRESOLVED_RE)))
  )
    return true;
  if (hasCode(pr.mergeJob?.errorCode, REC_CTS_RE)) return true;
  return (
    !hasTr &&
    Boolean(
      pr.pendingTransportCreate ||
      pr.transportCreateAttemptedAt?.trim() ||
      pr.mergeJob?.pendingTransportCreate ||
      pr.mergeJob?.transportCreateAttemptedAt?.trim() ||
      pr.mergeJob?.phase?.trim().toLowerCase() === "creating_transport" ||
      hasCode(pr.mergeJob?.errorCode, TR_UNRESOLVED_RE),
    )
  );
}

function viewerPerms(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  mcp: boolean,
): PullRequestViewerPermissions {
  const actions: Array<"merge" | "close" | "ready" | "draft"> = [];
  if (pr.state === "open") {
    if (pr.isDraft) actions.push("ready", "close");
    else {
      if (!mcp && !hasSafetyBlock(pr) && getSapPrParentMergeBlock(pr, allPrs) === null)
        actions.push("merge");
      actions.push("draft", "close");
    }
  } else if (pr.state === "needs_attention") actions.push("close");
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

function toCr(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
): ProviderChangeRequest {
  const b = resolveSapPrBranches(pr, allPrs);
  const stack = resolveSapPrStack(pr, allPrs, host);
  const totals = computeSapPrTotals(pr);
  const checksState = computeSapPrChecksState(pr.checks);
  return {
    ...(stack ? { stack: stack.membership } : {}),
    number: pr.number,
    title: pr.title,
    url: sapPrCanonicalUrl(pr, host),
    author: toActor(pr.author),
    headBranch: b.headBranch,
    baseBranch: b.baseBranch,
    state: mapSapPrStateToPullRequestState(pr.state),
    isDraft: pr.isDraft,
    mergeability: computeSapPrMergeability(pr, allPrs, hasSafetyBlock(pr)),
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

function toSummary(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
): ProviderChangeRequestSummary {
  const { reviewRequestLogins: _, labels: __, createdAt: ___, ...rest } = toCr(pr, allPrs, host);
  const headSha = pr.headCommitOid.trim();
  return {
    ...rest,
    closedAt: rest.closedAt ?? null,
    mergedAt: rest.mergedAt ?? null,
    changedFiles: computeSapPrTotals(pr).changedFiles,
    reviewDecision: rest.reviewDecision ?? null,
    checksState: rest.checksState ?? null,
    stack: rest.stack ?? null,
    ...(headSha ? { headSha } : {}),
  };
}

function toDetail(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string,
  mcp: boolean,
): ProviderChangeRequestDetail {
  const base = toCr(pr, allPrs, host);
  const vp = viewerPerms(pr, allPrs, mcp);
  const headSha = pr.headCommitOid.trim();
  return {
    ...base,
    ...(headSha ? { headSha } : {}),
    body: pr.body,
    changedFiles: computeSapPrTotals(pr).changedFiles,
    mergedAt: pr.mergedAt ?? null,
    mergedBy: toActor(pr.mergedBy),
    closedAt: pr.closedAt ?? null,
    reviewers: [],
    checks: pr.checks.map(toCheck),
    mergeCapabilities: {
      merge: vp.actions.includes("merge"),
      squash: false,
      rebase: false,
      "fast-forward": false,
    },
    viewerPermissions: vp,
  };
}

const stripPrefix = (p: string) => (p === "/dev/null" ? "" : p.replace(/^[ab]\//u, ""));
const normPair = (e: { readonly oldPath: string; readonly newPath: string }) => {
  const o = stripPrefix(e.oldPath),
    n = stripPrefix(e.newPath);
  return { oldPath: o || n, newPath: n || o };
};

/** Ensures legacy unified diffs carry `diff --git` headers so upstream parsers strip `a/`/`b/` prefixes. */
function normalizePatch(patch: string): string {
  if (!patch) return patch;
  const lines = patch.split(/\r?\n/u);
  const out: Array<string> = [];
  let remO = 0,
    remN = 0,
    inHunk = false,
    hasHdr = false,
    mode: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i]!;
    if (inHunk) {
      if (l.startsWith("\\")) {
        out.push(l);
        continue;
      }
      if (l.startsWith(" ")) {
        remO = Math.max(0, remO - 1);
        remN = Math.max(0, remN - 1);
      } else if (l.startsWith("-")) remO = Math.max(0, remO - 1);
      else if (l.startsWith("+")) remN = Math.max(0, remN - 1);
      else {
        inHunk = false;
        remO = remN = 0;
        hasHdr = false;
      }
      if (inHunk) {
        out.push(l);
        if (!remO && !remN) {
          inHunk = false;
          hasHdr = false;
        }
        continue;
      }
    }
    if (l.startsWith("diff --git ")) {
      if (mode) {
        out.push(mode);
        mode = null;
      }
      hasHdr = true;
      out.push(l);
      continue;
    }
    if (l.startsWith("new file mode ") || l.startsWith("deleted file mode ")) {
      if (hasHdr) out.push(l);
      else mode = l;
      continue;
    }
    const hm = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u.exec(l);
    if (hm) {
      if (mode) {
        out.push(mode);
        mode = null;
      }
      remO = hm[1] === undefined ? 1 : Number(hm[1]);
      remN = hm[2] === undefined ? 1 : Number(hm[2]);
      inHunk = remO > 0 || remN > 0;
      if (!inHunk) hasHdr = false;
      out.push(l);
      continue;
    }
    if (l.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const next = lines[++i]!;
      if (!hasHdr) {
        const rawO = l.slice(4).split("\t")[0]!.trim(),
          rawN = next.slice(4).split("\t")[0]!.trim();
        const { oldPath, newPath } = normPair({ oldPath: rawO, newPath: rawN });
        if (oldPath || newPath) {
          out.push(`diff --git a/${oldPath} b/${newPath}`);
          if (mode) {
            out.push(mode);
            mode = null;
          } else if (rawO === "/dev/null") out.push("new file mode 100644");
          else if (rawN === "/dev/null") out.push("deleted file mode 100644");
        }
      }
      out.push(l, next);
      hasHdr = false;
      continue;
    }
    if (mode) {
      out.push(mode);
      mode = null;
    }
    out.push(l);
  }
  if (mode) out.push(mode);
  return out.join("\n");
}

function matchesEvent(
  ev: SapPrEvent,
  i: ProviderRepositoryRef & { readonly number: number },
): boolean {
  const repo = normalizeSapPrRepository(i.repository);
  const pid = parseSapPrProfileId(repo);
  if (ev.type === "sap.job.changed") {
    const jp = ev.job.profileId.trim().toLowerCase();
    return (!pid || !jp || jp === pid) && ev.job.prNumber === i.number;
  }
  if (ev.repository && normalizeSapPrRepository(ev.repository) !== repo) return false;
  if (ev.profileId && pid && ev.profileId.trim().toLowerCase() !== pid) return false;
  return ev.type === "sap.pr.changed" || ev.prNumber === undefined || ev.prNumber === i.number;
}

export function makeSapPullRequestProvider(
  options?: SapPullRequestProviderOptions,
): PullRequestProviderApi {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;
  const isMcp = options?.isMcpInvocation ?? isCurrentFiberMcpInvocation;

  const call = <A>(op: string, run: (b: SapPullRequestBridge) => Promise<A>) => {
    const b = getBridge();
    return b
      ? Effect.tryPromise({ try: () => run(b), catch: (c) => mapBridgeError(op, c) })
      : Effect.fail(prErr(op, "unauthenticated", BRIDGE_UNAVAILABLE));
  };

  const loadPr = Effect.fnUntraced(function* (
    op: string,
    i: ProviderRepositoryRef & { readonly number: number },
  ) {
    const { pr, allPrs } = yield* call(op, async (b) => {
      const [found, list] = await Promise.all([
        b.getPr({ cwd: i.cwd, repository: i.repository, number: i.number }),
        b.listPrs({ cwd: i.cwd, repository: i.repository, state: "all" }),
      ]);
      return { pr: found, allPrs: list.items };
    });
    return pr ? { pr, allPrs } : yield* prErr(op, "not-found", `SAP PR #${i.number} не найден.`);
  });

  return {
    kind: SAP_PR_PROVIDER_KIND,
    capabilities: SAP_PR_CAPABILITIES,
    unavailableRequirement: { missing: BRIDGE_UNAVAILABLE, unauthenticated: BRIDGE_UNAVAILABLE },
    servesHost: (h) => h.toLowerCase() === SAP_PR_HOST,
    listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),
    setReviewerRequest: () =>
      Effect.fail(
        prErr(
          "setReviewerRequest",
          "forbidden",
          "Назначение ревьюеров не поддерживается для SAP PR.",
        ),
      ),
    setReaction: () =>
      Effect.fail(prErr("setReaction", "forbidden", "Реакции не поддерживаются для SAP PR.")),

    getViewer: Effect.fn("SapPullRequestProvider.getViewer")(function* (i) {
      return (
        (yield* call("getViewer", (b) => b.getViewer({ cwd: i.cwd })))?.trim() ||
        (yield* prErr("getViewer", "unauthenticated", BRIDGE_UNAVAILABLE))
      );
    }),

    listChangeRequests: Effect.fn("SapPullRequestProvider.listChangeRequests")(function* (i) {
      const res = yield* call("listChangeRequests", (b) =>
        b.listPrs({ cwd: i.cwd, repository: i.repository, state: "all" }),
      );
      const viewer = i.viewer.trim().toLowerCase(),
        q = i.query?.trim().toLowerCase() ?? "",
        f = i.filters;
      const filtered = res.items
        .filter((pr) => {
          const st = mapSapPrStateToPullRequestState(pr.state);
          const login = pr.author?.login.trim().toLowerCase() ?? "";
          if (i.state !== "all" && st !== i.state) return false;
          if (i.involvement === "authored" && (!viewer || login !== viewer)) return false;
          if (i.involvement === "reviewing" && (st !== "open" || (viewer && login === viewer)))
            return false;
          if ((f?.draft === "only" && !pr.isDraft) || (f?.draft === "hide" && pr.isDraft))
            return false;
          if (f?.author !== undefined && login !== f.author.trim().toLowerCase()) return false;
          if (
            f?.review !== undefined &&
            (f.review === "none"
              ? (pr.reviewDecision ?? null) !== null
              : (pr.reviewDecision ?? null) !== f.review)
          )
            return false;
          if (f?.checks !== undefined && computeSapPrChecksState(pr.checks) !== f.checks)
            return false;
          if (
            q &&
            !`#${pr.number}\n${pr.title}\n${pr.body}\n${pr.author?.login ?? ""}\n${pr.author?.name ?? ""}\n${pr.transport ?? ""}\n${pr.resolvedTransport ?? ""}`
              .toLowerCase()
              .includes(q)
          )
            return false;
          return true;
        })
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number);
      const seenAt = new Set(i.cursor?.seenAt ?? []);
      const after = i.cursor
        ? filtered.filter(
            (p) =>
              p.updatedAt < i.cursor!.updatedBefore ||
              (p.updatedAt === i.cursor!.updatedBefore && !seenAt.has(p.number)),
          )
        : filtered;
      const lim = Math.max(1, i.limit);
      return {
        items: after.slice(0, lim).map((p) => toCr(p, res.items, i.host)),
        truncated: Boolean(res.truncated) || after.length > lim,
        continues: after.length > lim,
      } satisfies ProviderChangeRequestPage;
    }),

    getChangeRequest: Effect.fn("SapPullRequestProvider.getChangeRequest")(function* (i) {
      const { pr, allPrs } = yield* loadPr("getChangeRequest", i);
      return toDetail(pr, allPrs, i.host, isMcp());
    }),
    getChangeRequestSummary: Effect.fn("SapPullRequestProvider.getChangeRequestSummary")(
      function* (i) {
        const { pr, allPrs } = yield* loadPr("getChangeRequestSummary", i);
        return toSummary(pr, allPrs, i.host);
      },
    ),
    getChangeRequestChecks: Effect.fn("SapPullRequestProvider.getChangeRequestChecks")(
      function* (i) {
        const pr = yield* call("getChangeRequestChecks", (b) =>
          b.getPr({ cwd: i.cwd, repository: i.repository, number: i.number }),
        );
        if (!pr)
          return yield* prErr(
            "getChangeRequestChecks",
            "not-found",
            `SAP PR #${i.number} не найден.`,
          );
        return { state: mapSapPrStateToPullRequestState(pr.state), checks: pr.checks.map(toCheck) };
      },
    ),
    getChangeRequestActivity: Effect.fn("SapPullRequestProvider.getChangeRequestActivity")(
      function* (i) {
        const a = yield* call("getChangeRequestActivity", (b) =>
          b.getActivity({ cwd: i.cwd, repository: i.repository, number: i.number }),
        );
        const comments = a.comments.map((c) => ({
          id: c.id,
          kind: c.kind ?? ("issue-comment" as const),
          author: toActor(c.author),
          body: c.body,
          createdAt: c.createdAt,
          ...(c.editedAt !== undefined ? { editedAt: c.editedAt } : {}),
          url: null,
          path: c.path ?? null,
          reviewState: c.reviewState ?? null,
          canEdit: false,
        }));
        return {
          ...(a.author !== undefined ? { author: toActor(a.author) } : {}),
          comments,
          commentCount: a.commentCount ?? comments.length,
          commentsTruncated: a.commentsTruncated ?? false,
          reviewThreads: a.reviewThreads.map((t) => ({
            id: t.id,
            path: t.path,
            line: t.line,
            side: t.side,
            isResolved: t.isResolved,
            isOutdated: t.isOutdated,
            comments: t.comments.map((c) => ({
              id: c.id,
              author: toActor(c.author),
              body: c.body,
              createdAt: c.createdAt,
              ...(c.editedAt !== undefined ? { editedAt: c.editedAt } : {}),
              url: null,
              canEdit: false,
            })),
            ...(t.canResolve === undefined ? {} : { canResolve: t.canResolve }),
          })),
          commits: a.commits.map((c) => {
            const auth = toActor(c.author);
            return {
              oid: c.oid,
              messageHeadline: c.title,
              committedDate: c.timestamp,
              additions: Math.max(0, c.additions),
              deletions: Math.max(0, c.deletions),
              changedFiles: Math.max(0, c.changedFiles),
              ...(auth ? { authors: [auth] } : {}),
            };
          }),
        } satisfies ProviderChangeRequestActivity;
      },
    ),
    getChangeRequestStack: Effect.fn("SapPullRequestProvider.getChangeRequestStack")(function* (i) {
      const { pr, allPrs } = yield* loadPr("getChangeRequestStack", i);
      return resolveSapPrStack(pr, allPrs, i.host)?.stack ?? null;
    }),
    getViewerPermissions: Effect.fn("SapPullRequestProvider.getViewerPermissions")(function* (i) {
      const { pr, allPrs } = yield* loadPr("getViewerPermissions", i);
      return viewerPerms(pr, allPrs, isMcp());
    }),
    getDiff: Effect.fn("SapPullRequestProvider.getDiff")(function* (i) {
      const d = yield* call("getDiff", (b) =>
        b.getDiff({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          ...(i.commit !== undefined ? { commit: i.commit } : {}),
          ...(i.path !== undefined ? { path: i.path } : {}),
          ...(i.cursor !== undefined ? { cursor: i.cursor } : {}),
        }),
      );
      return {
        patch: normalizePatch(d.patch),
        truncated: d.truncated,
        nextCursor: d.nextCursor,
        ...(d.omittedFileStats !== undefined ? { omittedFileStats: d.omittedFileStats } : {}),
        ...(d.withheldFilesReadable !== undefined
          ? { withheldFilesReadable: d.withheldFilesReadable }
          : {}),
      };
    }),
    getDiffFilePaths: Effect.fn("SapPullRequestProvider.getDiffFilePaths")(function* (i) {
      return yield* call("getDiffFilePaths", async (b) => {
        const ref = {
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          ...(i.commit !== undefined ? { commit: i.commit } : {}),
          ...(i.cursor !== undefined ? { cursor: i.cursor } : {}),
        };
        if (b.getDiffFilePaths) {
          const r = await b.getDiffFilePaths(ref);
          return {
            files: r.files.map(normPair).filter((e) => e.oldPath || e.newPath),
            nextCursor: r.nextCursor,
          };
        }
        const d = await b.getDiff(ref);
        const raw = d.files?.length
          ? d.files
          : parseGitDiffFilePaths(normalizePatch(d.patch)).map(({ oldPath, newPath }) => ({
              oldPath: oldPath ?? newPath ?? "",
              newPath: newPath ?? oldPath ?? "",
            }));
        return {
          files: raw.map(normPair).filter((e) => e.oldPath || e.newPath),
          nextCursor: d.nextCursor,
        };
      });
    }),
    getDiffFileContents: Effect.fn("SapPullRequestProvider.getDiffFileContents")(function* (i) {
      return yield* call("getDiffFileContents", (b) =>
        b.getDiffFileContents({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          ...(i.commit !== undefined ? { commit: i.commit } : {}),
          changeType: i.changeType,
          oldPath: stripPrefix(i.oldPath),
          newPath: stripPrefix(i.newPath),
        }),
      );
    }),
    getCheckLogs: Effect.fn("SapPullRequestProvider.getCheckLogs")(function* (i) {
      if (!i.checks.length) return [];
      const all = (yield* call("getCheckLogs", (b) =>
        b.listPrs({ cwd: i.cwd, repository: i.repository, state: "all" }),
      )).items.flatMap((p) => p.checks);
      return i.checks.map((req): ProviderCheckLog => {
        const m =
          (req.nativeId !== undefined ? all.find((c) => c.id === req.nativeId) : undefined) ??
          all.find((c) => c.name === req.name && (req.url === null || c.url === req.url)) ??
          all.find((c) => c.name === req.name);
        if (!m?.log)
          return {
            name: req.name,
            url: req.url,
            log: null,
            truncated: false,
            detail: "Лог проверки недоступен.",
          };
        const t = tailLogLines(m.log, Math.max(1, i.tailLines));
        return {
          name: req.name,
          url: req.url ?? m.url ?? null,
          log: t.log,
          truncated: t.truncated,
          detail: null,
        };
      });
    }),
    rerunChecks: Effect.fn("SapPullRequestProvider.rerunChecks")(function* (i) {
      if (!i.checks.length) return [];
      return yield* call("rerunChecks", async (b): Promise<ReadonlyArray<ProviderCheckRerun>> => {
        const { items } = await b.listPrs({ cwd: i.cwd, repository: i.repository, state: "all" });
        const byPr = new Map<number, { names: Array<string>; idx: Array<number> }>();
        const res: Array<ProviderCheckRerun> = i.checks.map((c) => ({
          name: c.name,
          rerun: false,
          detail: "Не удалось перезапустить проверку.",
        }));
        i.checks.forEach((req, idx) => {
          const fromUrl = req.url ? parseSapPullRequestUrl(req.url) : null;
          const pr =
            (fromUrl ? items.find((p) => p.number === fromUrl.number) : undefined) ??
            (req.nativeId !== undefined
              ? items.find((p) => p.checks.some((c) => c.id === req.nativeId))
              : undefined) ??
            items.find((p) => p.checks.some((c) => c.name === req.name));
          if (!pr) {
            res[idx] = {
              name: req.name,
              rerun: false,
              detail: "Не найден SAP PR для перезапуска проверки.",
            };
            return;
          }
          const chk =
            (req.nativeId !== undefined
              ? pr.checks.find((c) => c.id === req.nativeId)
              : undefined) ?? pr.checks.find((c) => c.name === req.name);
          if (chk?.rerunnable === false) {
            res[idx] = {
              name: req.name,
              rerun: false,
              detail: "Перезапуск этой проверки недоступен.",
            };
            return;
          }
          const batch = byPr.get(pr.number) ?? { names: [], idx: [] };
          batch.names.push(req.name);
          batch.idx.push(idx);
          byPr.set(pr.number, batch);
        });
        for (const [number, batch] of byPr) {
          await b.recheck({
            cwd: i.cwd,
            repository: i.repository,
            number,
            checkNames: batch.names,
          });
          for (const idx of batch.idx)
            res[idx] = { name: i.checks[idx]!.name, rerun: true, detail: null };
        }
        return res;
      });
    }),
    updateChangeRequest: (i) =>
      call("updateChangeRequest", (b) =>
        b.updatePr({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          ...(i.title !== undefined ? { title: i.title } : {}),
          ...(i.body !== undefined ? { body: i.body } : {}),
        }),
      ).pipe(Effect.asVoid),
    comment: (i) =>
      call("comment", (b) =>
        b.comment({ cwd: i.cwd, repository: i.repository, number: i.number, body: i.body }),
      ),
    submitReview: (i) =>
      call("submitReview", (b) =>
        b.submitReview({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          verdict: i.verdict,
          body: i.body,
          comments: i.comments,
          ...(i.expectedHeadSha !== undefined ? { expectedHeadSha: i.expectedHeadSha } : {}),
        }),
      ),
    replyToThread: (i) =>
      call("replyToThread", (b) =>
        b.replyThread({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          threadId: i.threadId,
          body: i.body,
        }),
      ),
    setThreadResolution: (i) =>
      call("setThreadResolution", (b) =>
        b.resolveThread({
          cwd: i.cwd,
          repository: i.repository,
          number: i.number,
          threadId: i.threadId,
          resolved: i.resolved,
        }),
      ),

    runAction: Effect.fn("SapPullRequestProvider.runAction")(function* (i) {
      // ADR-0003 Fiber Guard: reject MCP-originated merge/auto-merge before any bridge call.
      if ((i.action === "merge" || i.action === "enable-auto-merge") && isMcp())
        return yield* prErr("runAction", "forbidden", ADR_0003_MCP_MERGE);
      if (i.action === "enable-auto-merge")
        return yield* prErr("runAction", "forbidden", ADR_0003_AUTO_MERGE);
      const { pr, allPrs } = yield* loadPr("runAction", i);
      if (i.action === "merge") {
        if (pr.state !== "open")
          return yield* prErr(
            "runAction",
            "forbidden",
            `Нельзя опубликовать SAP PR #${pr.number} в статусе ${pr.state}.`,
          );
        if (pr.isDraft)
          return yield* prErr(
            "runAction",
            "forbidden",
            `Нельзя опубликовать черновик SAP PR #${pr.number}. Сначала переведите PR в статус готовности.`,
          );
        const pb = getSapPrParentMergeBlock(pr, allPrs);
        if (pb) return yield* prErr("runAction", "forbidden", pb.detail);
        if (hasSafetyBlock(pr))
          return yield* prErr(
            "runAction",
            "forbidden",
            `Нельзя опубликовать SAP PR #${pr.number}: требуется предварительная сверка состояния в SAP.`,
          );
        const r = yield* call("runAction", (b) =>
          b.merge({
            cwd: i.cwd,
            repository: i.repository,
            number: i.number,
            ...(i.expectedHeadSha !== undefined ? { expectedHeadSha: i.expectedHeadSha } : {}),
          }),
        );
        return r?.pr ? toSummary(r.pr, allPrs, i.host) : undefined;
      }
      if (i.action === "close") {
        if (pr.state !== "open" && pr.state !== "needs_attention")
          return yield* prErr(
            "runAction",
            "forbidden",
            `Нельзя закрыть SAP PR #${pr.number} в статусе ${pr.state}.`,
          );
        const r = yield* call("runAction", (b) =>
          b.close({ cwd: i.cwd, repository: i.repository, number: i.number }),
        );
        return r?.pr ? toSummary(r.pr, allPrs, i.host) : undefined;
      }
      if (i.action === "ready" || i.action === "draft") {
        if (pr.state !== "open")
          return yield* prErr(
            "runAction",
            "forbidden",
            `Нельзя изменить статус черновика SAP PR #${pr.number} в состоянии ${pr.state}.`,
          );
        const r = yield* call("runAction", (b) =>
          b.updatePr({
            cwd: i.cwd,
            repository: i.repository,
            number: i.number,
            isDraft: i.action === "draft",
          }),
        );
        return r?.pr ? toSummary(r.pr, allPrs, i.host) : undefined;
      }
      return yield* prErr(
        "runAction",
        "forbidden",
        i.action === "reopen"
          ? "PR_CLOSED_CREATE_NEW: SAP PR закрыт. Создайте новый через sap_pr_commit с createNew: true."
          : `Действие "${i.action}" не поддерживается для SAP PR.`,
      );
    }),

    changeRequestEvents: (i) =>
      Stream.suspend(() => {
        const sub = getBridge()?.subscribePrEvents;
        return !sub
          ? Stream.empty
          : Stream.callback<void>((q) =>
              Effect.acquireRelease(
                Effect.sync(() => {
                  Queue.offerUnsafe(q, undefined);
                  return sub((ev) => {
                    if (matchesEvent(ev, i)) Queue.offerUnsafe(q, undefined);
                  });
                }),
                (unsub) => Effect.sync(unsub),
              ),
            );
      }),
  };
}
