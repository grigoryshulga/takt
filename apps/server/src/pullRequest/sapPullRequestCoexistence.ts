import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type PullRequestListInput,
  type PullRequestListResult,
} from "@t3tools/contracts/pullRequest";
import type {
  ThreadPullRequestSnapshot,
  ThreadPullRequestStack,
} from "@t3tools/contracts/threadPullRequest";
import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER_KIND,
  SAP_PR_REPOSITORY_PREFIX,
  computeSapPrChecksState,
  computeSapPrMergeability,
  computeSapPrTotals,
  getActiveSapPullRequestBridge,
  isCurrentFiberMcpInvocation,
  mapSapPrStateToPullRequestState,
  normalizeSapPrRepository,
  parseSapPrProfileId,
  parseSapPrUri,
  resolveSapPrBranches,
  resolveSapPrStack,
  sapPrRepositoryForProfile,
  sapPullRequestUrl,
  subscribeActiveSapPullRequestBridge,
  type SapPrEvent,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "@t3tools/source-control-sap";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { normalizeThreadPullRequestKey } from "../sourceControl/threadPullRequests.ts";
import type * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";
import type { PullRequestService, SupportedProject } from "./PullRequestService.ts";
import type { ResolvedTarget } from "./pullRequestTarget.ts";

const ADR_0003_MCP_MERGE = "ADR-0003: публикацию SAP PR может запускать только человек из UI Takt.";
const ADR_0003_AUTO_MERGE = "ADR-0003: auto-merge для SAP PR запрещён политикой безопасности.";
const MAX_LINK_SIGS = 500;

export interface SapPullRequestIndexedRepo {
  readonly key: string;
  readonly host: string;
  readonly repository: string;
  readonly canonicalKey: string | null;
}

export interface SapPullRequestProjectsAccumulator {
  readonly registry: PullRequestProviderRegistry.PullRequestProviderRegistry["Service"];
  readonly supported: Array<Omit<SupportedProject, "credentialScope">>;
  readonly viewerRoots: Map<string, Array<string>>;
  readonly projectIdsByRepoKey: Map<string, Array<ProjectId>>;
  readonly reposByProjectId: Map<ProjectId, Array<SapPullRequestIndexedRepo>>;
  readonly seen: Set<string>;
}

export interface SapPullRequestThreadLinkInput {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly profileId: string;
  readonly projectId?: ProjectId | undefined;
  readonly projectIds?: ReadonlyArray<ProjectId> | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly snapshot: ThreadPullRequestSnapshot;
  readonly stack: ThreadPullRequestStack | null;
}

export interface SapPullRequestThreadLinker {
  readonly linkAndSync: (input: SapPullRequestThreadLinkInput) => Effect.Effect<boolean>;
}

let activeLinker: SapPullRequestThreadLinker | null = null;
export const registerActiveSapPullRequestThreadLinker = (l: SapPullRequestThreadLinker | null) => {
  activeLinker = l;
};
export const getActiveSapPullRequestThreadLinker = () => activeLinker;

const safeCall = <A>(fn: () => Promise<A>, fallback: A) =>
  Effect.promise(() =>
    Promise.resolve()
      .then(fn)
      .catch(() => fallback),
  );
const normPath = (v?: string) => (v ? v.trim().replaceAll("\\", "/").replace(/\/+$/u, "") : "");
const safeUnsub = (fn: (() => void) | null) => {
  try {
    fn?.();
  } catch {
    /* noop */
  }
};

function buildSnapshotAndStack(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  syncedAt: string,
) {
  const repository = normalizeSapPrRepository(
    pr.repository || sapPrRepositoryForProfile(pr.profileId),
  );
  const url =
    sapPullRequestUrl(repository, pr.number) ??
    `https://${SAP_PR_HOST}/${repository}/pull/${pr.number}`;
  const b = resolveSapPrBranches(pr, allPrs);
  const rs = resolveSapPrStack(pr, allPrs, SAP_PR_HOST);
  const totals = computeSapPrTotals(pr);
  const snapshot: ThreadPullRequestSnapshot = {
    state: mapSapPrStateToPullRequestState(pr.state),
    title: pr.title.trim() || `SAP PR #${pr.number}`,
    headBranch: b.headBranch,
    baseBranch: b.baseBranch,
    isDraft: pr.isDraft,
    updatedAt: pr.updatedAt || null,
    syncedAt,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    author: pr.author?.login.trim()
      ? {
          login: pr.author.login.trim(),
          name: pr.author.name ?? null,
          avatarUrl: pr.author.avatarUrl ?? null,
          ...(pr.author.isBot === undefined ? {} : { isBot: pr.author.isBot }),
        }
      : null,
    ...totals,
    reviewDecision: pr.reviewDecision ?? null,
    checksState: computeSapPrChecksState(pr.checks),
    mergeability: computeSapPrMergeability(pr, allPrs),
  };
  const stack: ThreadPullRequestStack | null = rs
    ? {
        kind: "native",
        id: rs.stack.id,
        number: rs.stack.number,
        url: rs.stack.url,
        base: rs.stack.base,
        layers: rs.stack.layers.map((l) => ({
          number: l.number,
          headBranch: l.headBranch,
          state: l.state,
        })),
      }
    : null;
  return { url, snapshot, stack };
}

function extractExplicitProfile(repo?: string): string | null {
  const t = repo?.trim();
  if (!t || /[\u0000-\u001f\u007f\s\\]/u.test(t) || t.includes("..")) return null;
  return parseSapPrProfileId(t) ?? (!t.includes("/") && t !== "." && t !== ".." ? t : null);
}

const makeTarget = (profileId: string, number: number): ResolvedTarget | null => {
  const repository = sapPrRepositoryForProfile(profileId);
  const url = sapPullRequestUrl(repository, number);
  return repository && url
    ? { ...normalizeThreadPullRequestKey({ host: SAP_PR_HOST, repository, number, url }), url }
    : null;
};

export const resolveSapPullRequestTarget = Effect.fn(
  "PullRequestService.sapCoexistence.resolveSapPullRequestTarget",
)(function* <E>(
  input: {
    readonly url?: string | undefined;
    readonly repository?: string | undefined;
    readonly number?: number | undefined;
    readonly host?: string | undefined;
  },
  project: OrchestrationProjectShell | undefined,
  InvalidUrlError: new (args: Record<string, never>) => E,
): Effect.fn.Return<ResolvedTarget | null, E> {
  if (input.url !== undefined) {
    if (!input.url.trim().toLowerCase().startsWith("sap://")) return null;
    const parsed = parseSapPrUri(input.url);
    if (!parsed) return yield* Effect.fail(new InvalidUrlError({}));
    let profileId = parsed.profileId ?? extractExplicitProfile(input.repository);
    if (!profileId) {
      const bridge = getActiveSapPullRequestBridge();
      if (!bridge) return yield* Effect.fail(new InvalidUrlError({}));
      const root = project?.workspaceRoot ?? "";
      const profiles =
        project && bridge.resolveProfilesForWorkspace
          ? yield* safeCall(
              () =>
                bridge.resolveProfilesForWorkspace!({ projectId: project.id, workspaceRoot: root }),
              [],
            )
          : [];
      if (profiles.length === 1 && profiles[0]?.profileId.trim()) {
        profileId = profiles[0].profileId.trim();
      } else {
        const repos =
          profiles.length > 1 ? profiles.map((p) => sapPrRepositoryForProfile(p.profileId)) : [""];
        const listed = yield* Effect.forEach(
          repos,
          (repository) =>
            safeCall(() => bridge.listPrs({ cwd: root, repository, state: "all" }), {
              items: [] as ReadonlyArray<SapPullRequestRecord>,
            }),
          { concurrency: 4 },
        );
        const all = listed.flatMap((r) => r.items).filter((i) => i.number === parsed.number);
        const open = all.filter((i) => i.state !== "merged" && i.state !== "closed");
        const nr = normPath(root);
        const byRoot = (xs: ReadonlyArray<SapPullRequestRecord>) =>
          nr ? xs.filter((x) => normPath(x.worktreePath) === nr) : [];
        const bucket = [byRoot(open), open, byRoot(all), all].find((b) => b.length > 0) ?? [];
        const uniq = new Set(bucket.map((r) => r.profileId.trim()).filter(Boolean));
        profileId = uniq.size === 1 ? (uniq.values().next().value ?? null) : null;
      }
    }
    const target = profileId ? makeTarget(profileId, parsed.number) : null;
    return target ?? (yield* Effect.fail(new InvalidUrlError({})));
  }

  const h = input.host?.trim().toLowerCase();
  if (h && h !== SAP_PR_HOST) return null;
  const isSapRepo = Boolean(
    input.repository?.trim().toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX),
  );
  if ((h !== SAP_PR_HOST && !isSapRepo) || input.number === undefined) return null;
  const profileId = isSapRepo
    ? parseSapPrProfileId(input.repository!)
    : extractExplicitProfile(input.repository);
  return profileId ? makeTarget(profileId, input.number) : null;
});

export const appendSapPullRequestProjects = Effect.fn(
  "PullRequestService.sapCoexistence.appendSapPullRequestProjects",
)(function* (
  rawShells: ReadonlyArray<OrchestrationProjectShell>,
  filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  acc: SapPullRequestProjectsAccumulator,
): Effect.fn.Return<void> {
  if (filter.host !== undefined && filter.host.trim().toLowerCase() !== SAP_PR_HOST) return;
  const resolveProfiles = getActiveSapPullRequestBridge()?.resolveProfilesForWorkspace;
  if (!resolveProfiles) return;
  const api = yield* acc.registry.get(SAP_PR_PROVIDER_KIND);
  if (!api || api.servesHost?.(SAP_PR_HOST) === false) return;

  const shells = rawShells.filter(
    (p) =>
      (!filter.projectId || p.id === filter.projectId) &&
      (!filter.projectIds || filter.projectIds.includes(p.id)),
  );
  const resolved = yield* Effect.forEach(
    shells,
    (project) =>
      safeCall(
        () => resolveProfiles({ projectId: project.id, workspaceRoot: project.workspaceRoot }),
        [],
      ).pipe(Effect.map((profiles) => ({ project, profiles }))),
    { concurrency: 8 },
  );

  for (const { project, profiles } of resolved) {
    for (const entry of profiles) {
      const repository = sapPrRepositoryForProfile(entry.profileId);
      if (!repository) continue;
      const key = `${SAP_PR_HOST} ${repository.toLowerCase()}`;
      const roots = acc.viewerRoots.get(SAP_PR_HOST) ?? [];
      if (!roots.includes(project.workspaceRoot)) roots.push(project.workspaceRoot);
      acc.viewerRoots.set(SAP_PR_HOST, roots);

      const rps = acc.projectIdsByRepoKey.get(key) ?? [];
      if (!rps.includes(project.id)) rps.push(project.id);
      acc.projectIdsByRepoKey.set(key, rps);

      const prs = acc.reposByProjectId.get(project.id) ?? [];
      if (!prs.some((e) => e.key === key))
        prs.push({ key, host: SAP_PR_HOST, repository, canonicalKey: null });
      acc.reposByProjectId.set(project.id, prs);

      if (!acc.seen.has(key)) {
        acc.seen.add(key);
        acc.supported.push({
          cursorKey: key,
          project,
          api,
          kind: SAP_PR_PROVIDER_KIND,
          repository,
          host: SAP_PR_HOST,
          remote: `${SAP_PR_HOST}/${repository}`,
          repositoryKey: null,
        });
      }
    }
  }
});

function extractEventIdentity(ev: SapPrEvent) {
  if (ev.type === "sap.job.changed") {
    const profileId = ev.job.profileId.trim() || null;
    return {
      repository: profileId ? sapPrRepositoryForProfile(profileId) : null,
      profileId,
      prNumber:
        Number.isSafeInteger(ev.job.prNumber) && ev.job.prNumber > 0 ? ev.job.prNumber : null,
      shouldAutoLink:
        ev.job.state === "succeeded" || ev.job.state === "failed" || ev.job.state === "superseded",
    };
  }
  const rawPid = ev.profileId?.trim() || null;
  const rawRepo = ev.repository?.trim() || (rawPid ? sapPrRepositoryForProfile(rawPid) : "");
  const repository = rawRepo ? normalizeSapPrRepository(rawRepo) : null;
  return {
    repository,
    profileId: rawPid ?? (repository ? parseSapPrProfileId(repository) : null),
    prNumber:
      ev.prNumber !== undefined && Number.isSafeInteger(ev.prNumber) && ev.prNumber > 0
        ? ev.prNumber
        : null,
    shouldAutoLink: ev.type === "sap.pr.changed",
  };
}

export const wrapPullRequestService = Effect.fnUntraced(function* (
  base: PullRequestService["Service"],
): Effect.fn.Return<
  PullRequestService["Service"],
  never,
  ProjectService.ProjectService | Scope.Scope
> {
  const projects = yield* ProjectService.ProjectService;
  const eventFibers = yield* FiberSet.make<void, never>();
  const runScoped = yield* FiberSet.runtime(eventFibers)<never>();

  let disposed = false;
  let gen = 0;
  let unsubBridge: (() => void) | null = null;
  let unsubEvents: (() => void) | null = null;
  const activeKeys = new Set<string>();
  const pending = new Map<
    string,
    {
      readonly bridge: SapPullRequestBridge;
      readonly gen: number;
      readonly ev: SapPrEvent;
      readonly autoLink: boolean;
    }
  >();
  const lastSigs = new Map<string, string>();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disposed = true;
      gen += 1;
      safeUnsub(unsubBridge);
      safeUnsub(unsubEvents);
      unsubBridge = unsubEvents = null;
      activeKeys.clear();
      pending.clear();
      lastSigs.clear();
    }),
  );

  const findProjects = Effect.fn("PullRequestService.sapCoexistence.findProjects")(function* (
    bridge: SapPullRequestBridge,
    profileId: string | null,
  ) {
    const rp = bridge.resolveProfilesForWorkspace;
    if (!profileId || !rp) return [] as ReadonlyArray<ProjectId>;
    const shells = yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
    const w = profileId.trim().toLowerCase();
    const res = yield* Effect.forEach(
      shells,
      (s) =>
        safeCall(() => rp({ projectId: s.id, workspaceRoot: s.workspaceRoot }), []).pipe(
          Effect.map((ps) => ({ id: s.id, ps })),
        ),
      { concurrency: 8 },
    );
    return res
      .filter((r) => r.ps.some((p) => p.profileId.trim().toLowerCase() === w))
      .map((r) => r.id);
  });

  const syncPr = Effect.fn("PullRequestService.sapCoexistence.syncPr")(function* (
    bridge: SapPullRequestBridge,
    g: number,
    ev: SapPrEvent,
    repository: string,
    prNumber: number,
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    if (disposed || g !== gen || !activeLinker) return;
    const list = yield* safeCall(() => bridge.listPrs({ cwd: "", repository, state: "all" }), {
      items: [] as ReadonlyArray<SapPullRequestRecord>,
    });
    const pr =
      (ev.type === "sap.pr.changed" ? ev.pr : undefined) ??
      list.items.find((i) => i.number === prNumber) ??
      (yield* safeCall(() => bridge.getPr({ cwd: "", repository, number: prNumber }), null));
    if (!pr || disposed || g !== gen) return;
    const syncedAt = DateTime.formatIso(DateTime.makeUnsafe(yield* Clock.currentTimeMillis));
    const { url, snapshot, stack } = buildSnapshotAndStack(pr, list.items, syncedAt);
    const worktreePath =
      pr.worktreePath ?? (ev.type === "sap.pr.changed" ? ev.worktreePath : undefined);
    const branch = pr.branch ?? (ev.type === "sap.pr.changed" ? ev.branch : undefined);
    const key = `${repository}#${pr.number}`;
    const stackSig = stack
      ? `${stack.id}|${stack.number}|${stack.base}|${stack.layers.map((l) => `${l.number}:${l.headBranch}:${l.state}`).join(",")}`
      : "null";
    const sig = [
      url,
      worktreePath ?? "",
      branch ?? "",
      snapshot.state,
      snapshot.title,
      snapshot.headBranch,
      snapshot.baseBranch,
      String(snapshot.isDraft),
      snapshot.updatedAt ?? "",
      snapshot.closedAt ?? "",
      snapshot.mergedAt ?? "",
      String(snapshot.additions ?? ""),
      String(snapshot.deletions ?? ""),
      String(snapshot.changedFiles ?? ""),
      snapshot.reviewDecision ?? "",
      snapshot.checksState ?? "",
      snapshot.mergeability ?? "",
      stackSig,
    ].join("\u001f");
    if (lastSigs.get(key) === sig) return;
    const ok = yield* activeLinker
      .linkAndSync({
        host: SAP_PR_HOST,
        repository,
        number: pr.number,
        url,
        profileId: pr.profileId,
        ...(projectIds[0] ? { projectId: projectIds[0] } : {}),
        ...(projectIds.length ? { projectIds } : {}),
        ...(worktreePath ? { worktreePath } : {}),
        ...(branch ? { branch } : {}),
        snapshot,
        stack,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(false)));
    if (ok && !disposed && g === gen) {
      lastSigs.delete(key);
      if (lastSigs.size >= MAX_LINK_SIGS) {
        const old = lastSigs.keys().next().value;
        if (old !== undefined) lastSigs.delete(old);
      }
      lastSigs.set(key, sig);
    }
  });

  const drainKey = (key: string): void => {
    if (disposed || activeKeys.has(key)) return;
    const next = pending.get(key);
    if (!next) return;
    pending.delete(key);
    if (next.gen !== gen) {
      drainKey(key);
      return;
    }
    activeKeys.add(key);
    const { repository, profileId, prNumber } = extractEventIdentity(next.ev);
    runScoped(
      Effect.gen(function* () {
        if (disposed || next.gen !== gen) return;
        let pids: ReadonlyArray<ProjectId> | undefined;
        if (next.autoLink) {
          yield* base.invalidate({}, { notifyReaders: true });
        } else {
          pids = yield* findProjects(next.bridge, profileId);
          if (disposed || next.gen !== gen) return;
          if (pids.length && repository && prNumber !== null) {
            for (const projectId of pids)
              yield* base.invalidate(
                { reference: { projectId, host: SAP_PR_HOST, repository, number: prNumber } },
                { notifyReaders: true },
              );
          } else {
            yield* base.invalidate({}, { notifyReaders: true });
          }
        }
        if (next.autoLink && repository && prNumber !== null) {
          const resolvedPids = pids ?? (yield* findProjects(next.bridge, profileId));
          if (!disposed && next.gen === gen)
            yield* syncPr(next.bridge, next.gen, next.ev, repository, prNumber, resolvedPids);
        }
      }).pipe(
        Effect.ignoreCause,
        Effect.ensuring(
          Effect.sync(() => {
            activeKeys.delete(key);
            if (!disposed) drainKey(key);
          }),
        ),
      ),
    );
  };

  const attachBridge = (bridge: SapPullRequestBridge | null) => {
    gen += 1;
    const g = gen;
    safeUnsub(unsubEvents);
    unsubEvents = null;
    pending.clear();
    lastSigs.clear();
    if (disposed || !bridge?.subscribePrEvents) return;
    try {
      unsubEvents = bridge.subscribePrEvents((ev) => {
        if (disposed || g !== gen) return;
        const { repository, prNumber, shouldAutoLink } = extractEventIdentity(ev);
        const key = repository && prNumber !== null ? `${repository}#${prNumber}` : "__global__";
        const prev = pending.get(key);
        pending.set(key, {
          bridge,
          gen: g,
          ev,
          autoLink: (prev?.gen === g && prev.autoLink) || shouldAutoLink,
        });
        drainKey(key);
      });
    } catch {
      unsubEvents = null;
    }
  };

  unsubBridge = subscribeActiveSapPullRequestBridge(attachBridge);
  attachBridge(getActiveSapPullRequestBridge());

  const isSapTarget = Effect.fn("PullRequestService.sapCoexistence.isSapTarget")(function* (i: {
    readonly projectId: ProjectId;
    readonly host?: string | undefined;
    readonly repository: string;
  }) {
    if (i.host?.trim().toLowerCase() === SAP_PR_HOST) return true;
    const nr = i.repository.trim().toLowerCase();
    if (nr.startsWith(SAP_PR_REPOSITORY_PREFIX)) return true;
    const rp = getActiveSapPullRequestBridge()?.resolveProfilesForWorkspace;
    if (!rp) return false;
    const sh = yield* projects
      .getShell(i.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(sh)) return false;
    const ps = yield* safeCall(
      () => rp({ projectId: sh.value.id, workspaceRoot: sh.value.workspaceRoot }),
      [],
    );
    return ps.some(
      (e) =>
        e.profileId.trim().toLowerCase() === nr ||
        sapPrRepositoryForProfile(e.profileId).toLowerCase() === nr,
    );
  });

  const ensureSapSummary = (
    i: PullRequestListInput,
    r: PullRequestListResult,
  ): PullRequestListResult => {
    if (r.providers.some((p) => p.host.toLowerCase() === SAP_PR_HOST)) return r;
    const h = i.host?.trim().toLowerCase();
    if ((h && h !== SAP_PR_HOST) || (!h && !getActiveSapPullRequestBridge())) return r;
    return {
      ...r,
      providers: [
        ...r.providers,
        {
          host: SAP_PR_HOST,
          kind: SAP_PR_PROVIDER_KIND,
          searchesOnHost: false,
          actions: [],
          projectCount: 1,
          configured: true,
          detail: null,
        },
      ],
    };
  };

  return {
    ...base,
    list: Effect.fnUntraced(function* (i) {
      return yield* base.list(i).pipe(
        Effect.map((r) => ensureSapSummary(i, r)),
        Effect.mapError((e) => {
          if (!e.listResult) return e;
          const lr = ensureSapSummary(i, e.listResult);
          return lr === e.listResult
            ? e
            : e._tag === "PullRequestUnavailableError"
              ? new PullRequestUnavailableError({ ...e, listResult: lr })
              : new PullRequestOperationError({ ...e, listResult: lr });
        }),
      );
    }),
    runAction: Effect.fnUntraced(function* (i) {
      if ((i.action === "merge" || i.action === "enable-auto-merge") && (yield* isSapTarget(i))) {
        if (i.action === "enable-auto-merge")
          return yield* new PullRequestOperationError({
            operation: "runAction",
            detail: ADR_0003_AUTO_MERGE,
          });
        if (
          Option.isSome(yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext)) ||
          isCurrentFiberMcpInvocation()
        ) {
          return yield* new PullRequestOperationError({
            operation: "runAction",
            detail: ADR_0003_MCP_MERGE,
          });
        }
      }
      return yield* base.runAction(i);
    }),
  };
});
