import {
  PullRequestOperationError,
  PullRequestUnavailableError,
  type OrchestrationProjectShell,
  type ProjectId,
  type PullRequestChecksState,
  type PullRequestListInput,
  type PullRequestListResult,
  type PullRequestMergeability,
  type ThreadPullRequestSnapshot,
  type ThreadPullRequestStack,
} from "@t3tools/contracts";
import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER_KIND,
  SAP_PR_REPOSITORY_PREFIX,
  getActiveSapPullRequestBridge,
  getSapPrParentMergeBlock,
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
  type SapPrCheck,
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
import * as PullRequestProviderRegistry from "./PullRequestProviderRegistry.ts";
import type { PullRequestService, SupportedProject } from "./PullRequestService.ts";
import type { ResolvedTarget } from "./pullRequestTarget.ts";

const ADR_0003_MCP_MERGE_FORBIDDEN_DETAIL =
  "ADR-0003: публикацию SAP PR может запускать только человек из UI Takt.";
const ADR_0003_AUTO_MERGE_FORBIDDEN_DETAIL =
  "ADR-0003: auto-merge для SAP PR запрещён политикой безопасности.";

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

const MAX_LINK_SIGNATURES = 500;

export interface SapPullRequestThreadLinker {
  readonly linkAndSync: (input: SapPullRequestThreadLinkInput) => Effect.Effect<boolean>;
}

let activeThreadLinker: SapPullRequestThreadLinker | null = null;

export function registerActiveSapPullRequestThreadLinker(
  linker: SapPullRequestThreadLinker | null,
): void {
  activeThreadLinker = linker;
}

export function getActiveSapPullRequestThreadLinker(): SapPullRequestThreadLinker | null {
  return activeThreadLinker;
}

function safeBridgeCall<A>(fn: () => Promise<A>, fallback: A): Effect.Effect<A> {
  return Effect.promise(() =>
    Promise.resolve()
      .then(fn)
      .catch(() => fallback),
  );
}

function listCursorKey(host: string, repository: string): string {
  return `${host} ${repository.toLowerCase()}`;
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

function computeMergeability(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): PullRequestMergeability {
  if (pr.state === "needs_attention") return "conflicting";
  if (pr.state !== "open") return "unknown";
  if (getSapPrParentMergeBlock(pr, allPrs) !== null) return "unknown";
  if (computeChecksState(pr.checks) === "failing") return "unknown";
  return "mergeable";
}

function computeTotals(pr: SapPullRequestRecord): {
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

function buildThreadSnapshotAndStack(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  syncedAtIso: string,
): {
  readonly url: string;
  readonly snapshot: ThreadPullRequestSnapshot;
  readonly stack: ThreadPullRequestStack | null;
} {
  const repository = normalizeSapPrRepository(
    pr.repository || sapPrRepositoryForProfile(pr.profileId),
  );
  const url =
    sapPullRequestUrl(repository, pr.number) ??
    `https://${SAP_PR_HOST}/${repository}/pull/${pr.number}`;
  const branches = resolveSapPrBranches(pr, allPrs);
  const resolvedStack = resolveSapPrStack(pr, allPrs, SAP_PR_HOST);
  const totals = computeTotals(pr);
  const checksState = computeChecksState(pr.checks);
  const mergeability = computeMergeability(pr, allPrs);
  const author =
    pr.author && pr.author.login.trim().length > 0
      ? {
          login: pr.author.login.trim(),
          name: pr.author.name ?? null,
          avatarUrl: pr.author.avatarUrl ?? null,
          ...(pr.author.isBot === undefined ? {} : { isBot: pr.author.isBot }),
        }
      : null;

  const snapshot: ThreadPullRequestSnapshot = {
    state: mapSapPrStateToPullRequestState(pr.state),
    title: pr.title.trim() || `SAP PR #${pr.number}`,
    headBranch: branches.headBranch,
    baseBranch: branches.baseBranch,
    isDraft: pr.isDraft,
    updatedAt: pr.updatedAt || null,
    syncedAt: syncedAtIso,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    author,
    additions: totals.additions,
    deletions: totals.deletions,
    changedFiles: totals.changedFiles,
    reviewDecision: pr.reviewDecision ?? null,
    checksState,
    mergeability,
  };

  const stack: ThreadPullRequestStack | null =
    resolvedStack === null
      ? null
      : {
          kind: "native",
          id: resolvedStack.stack.id,
          number: resolvedStack.stack.number,
          url: resolvedStack.stack.url,
          base: resolvedStack.stack.base,
          layers: resolvedStack.stack.layers.map((layer) => ({
            number: layer.number,
            headBranch: layer.headBranch,
            state: layer.state,
          })),
        };

  return { url, snapshot, stack };
}

function normalizeComparablePath(value: string | undefined): string {
  return value ? value.trim().replaceAll("\\", "/").replace(/\/+$/u, "") : "";
}

function isOpenSapPrRecord(pr: SapPullRequestRecord): boolean {
  return pr.state !== "merged" && pr.state !== "closed";
}

function extractExplicitProfileFromRepository(repository: string | undefined): string | null {
  if (!repository) return null;
  const trimmed = repository.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s\\]/u.test(trimmed) || trimmed.includes("..")) {
    return null;
  }
  const fromPrefixed = parseSapPrProfileId(trimmed);
  if (fromPrefixed) return fromPrefixed;
  if (!trimmed.includes("/") && trimmed !== "." && trimmed !== "..") {
    return trimmed;
  }
  return null;
}

function pickUniqueProfileId(records: ReadonlyArray<SapPullRequestRecord>): string | null {
  const uniqueProfiles = new Set<string>();
  for (const record of records) {
    const profileId = record.profileId.trim();
    if (profileId) uniqueProfiles.add(profileId);
  }
  if (uniqueProfiles.size === 1) {
    return uniqueProfiles.values().next().value ?? null;
  }
  return null;
}

const resolveSapPullRequestUrlTarget = Effect.fn(
  "PullRequestService.sapCoexistence.resolveSapPullRequestUrlTarget",
)(function* (
  input: {
    readonly url?: string | undefined;
    readonly repository?: string | undefined;
    readonly number?: number | undefined;
    readonly host?: string | undefined;
  },
  project: OrchestrationProjectShell | undefined,
): Effect.fn.Return<ResolvedTarget | "invalid" | null> {
  if (input.url === undefined || !input.url.trim().toLowerCase().startsWith("sap://")) {
    return null;
  }

  const parsed = parseSapPrUri(input.url);
  if (parsed === null) {
    return "invalid";
  }

  let profileId = parsed.profileId ?? extractExplicitProfileFromRepository(input.repository);

  if (profileId === null) {
    const bridge = getActiveSapPullRequestBridge();
    if (bridge === null) {
      return "invalid";
    }
    const workspaceRoot = project?.workspaceRoot ?? "";
    const normalizedRoot = normalizeComparablePath(workspaceRoot);
    const profiles =
      project !== undefined && bridge.resolveProfilesForWorkspace !== undefined
        ? yield* safeBridgeCall(
            () =>
              bridge.resolveProfilesForWorkspace!({
                projectId: project.id,
                workspaceRoot: project.workspaceRoot,
              }),
            [],
          )
        : [];

    if (profiles.length === 1 && profiles[0]?.profileId.trim()) {
      profileId = profiles[0].profileId.trim();
    } else {
      const candidateRecords: Array<SapPullRequestRecord> = [];
      if (profiles.length > 1) {
        const listed = yield* Effect.forEach(
          profiles,
          (entry) =>
            safeBridgeCall(
              () =>
                bridge.listPrs({
                  cwd: workspaceRoot,
                  repository: sapPrRepositoryForProfile(entry.profileId),
                  state: "all",
                }),
              { items: [] as ReadonlyArray<SapPullRequestRecord> },
            ),
          { concurrency: 4 },
        );
        for (const result of listed) {
          for (const item of result.items) {
            if (item.number === parsed.number) candidateRecords.push(item);
          }
        }
      } else {
        const listed = yield* safeBridgeCall(
          () => bridge.listPrs({ cwd: workspaceRoot, repository: "", state: "all" }),
          { items: [] as ReadonlyArray<SapPullRequestRecord> },
        );
        for (const item of listed.items) {
          if (item.number === parsed.number) candidateRecords.push(item);
        }
      }

      const openCandidates = candidateRecords.filter(isOpenSapPrRecord);
      const rootMatches = (items: ReadonlyArray<SapPullRequestRecord>) =>
        normalizedRoot.length > 0
          ? items.filter((item) => normalizeComparablePath(item.worktreePath) === normalizedRoot)
          : [];

      const buckets: ReadonlyArray<ReadonlyArray<SapPullRequestRecord>> = [
        rootMatches(openCandidates),
        openCandidates,
        rootMatches(candidateRecords),
        candidateRecords,
      ];
      for (const bucket of buckets) {
        if (bucket.length === 0) continue;
        profileId = pickUniqueProfileId(bucket);
        break;
      }
    }
  }

  if (!profileId) {
    return "invalid";
  }

  const repository = sapPrRepositoryForProfile(profileId);
  const url = sapPullRequestUrl(repository, parsed.number);
  if (!repository || url === null) {
    return "invalid";
  }

  return {
    ...normalizeThreadPullRequestKey({
      host: SAP_PR_HOST,
      repository,
      number: parsed.number,
      url,
    }),
    url,
  } satisfies ResolvedTarget;
});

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
    const resolved = yield* resolveSapPullRequestUrlTarget(input, project);
    if (resolved === "invalid") return yield* Effect.fail(new InvalidUrlError({}));
    return resolved;
  }

  const normalizedHost = input.host?.trim().toLowerCase();
  if (normalizedHost !== undefined && normalizedHost !== "" && normalizedHost !== SAP_PR_HOST) {
    return null;
  }

  const isSapHost = normalizedHost === SAP_PR_HOST;
  const isSapRepo =
    input.repository !== undefined &&
    input.repository.trim().toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX);
  if ((!isSapHost && !isSapRepo) || input.number === undefined) {
    return null;
  }

  const profileId = isSapRepo
    ? parseSapPrProfileId(input.repository!)
    : extractExplicitProfileFromRepository(input.repository);
  if (!profileId) {
    return null;
  }

  const repository = sapPrRepositoryForProfile(profileId);
  const url = sapPullRequestUrl(repository, input.number);
  if (!repository || url === null) {
    return null;
  }

  return {
    ...normalizeThreadPullRequestKey({
      host: SAP_PR_HOST,
      repository,
      number: input.number,
      url,
    }),
    url,
  } satisfies ResolvedTarget;
});

export const appendSapPullRequestProjects = Effect.fn(
  "PullRequestService.sapCoexistence.appendSapPullRequestProjects",
)(function* (
  rawShells: ReadonlyArray<OrchestrationProjectShell>,
  filter: Pick<PullRequestListInput, "projectId" | "projectIds" | "host">,
  acc: SapPullRequestProjectsAccumulator,
): Effect.fn.Return<void> {
  if (filter.host !== undefined && filter.host.trim().toLowerCase() !== SAP_PR_HOST) {
    return;
  }

  const bridge = getActiveSapPullRequestBridge();
  if (bridge === null || bridge.resolveProfilesForWorkspace === undefined) {
    return;
  }

  const registered = yield* acc.registry.get(SAP_PR_PROVIDER_KIND);
  if (registered === null || registered.servesHost?.(SAP_PR_HOST) === false) {
    return;
  }

  const resolveProfiles = bridge.resolveProfilesForWorkspace;
  const candidateShells = rawShells.filter(
    (project) =>
      (filter.projectId === undefined || project.id === filter.projectId) &&
      (filter.projectIds === undefined || filter.projectIds.includes(project.id)),
  );
  const resolvedByShell = yield* Effect.forEach(
    candidateShells,
    (project) =>
      safeBridgeCall(
        () => resolveProfiles({ projectId: project.id, workspaceRoot: project.workspaceRoot }),
        [],
      ).pipe(Effect.map((profiles) => ({ project, profiles }))),
    { concurrency: 8 },
  );

  for (const { project, profiles } of resolvedByShell) {
    for (const entry of profiles) {
      const repository = sapPrRepositoryForProfile(entry.profileId);
      if (repository.length === 0) continue;

      const host = SAP_PR_HOST;
      const key = listCursorKey(host, repository);

      const roots = acc.viewerRoots.get(host);
      if (roots === undefined) acc.viewerRoots.set(host, [project.workspaceRoot]);
      else if (!roots.includes(project.workspaceRoot)) roots.push(project.workspaceRoot);

      const repoProjects = acc.projectIdsByRepoKey.get(key);
      if (repoProjects === undefined) acc.projectIdsByRepoKey.set(key, [project.id]);
      else if (!repoProjects.includes(project.id)) repoProjects.push(project.id);

      const projectRepos = acc.reposByProjectId.get(project.id);
      const repoEntry: SapPullRequestIndexedRepo = {
        key,
        host,
        repository,
        canonicalKey: null,
      };
      if (projectRepos === undefined) acc.reposByProjectId.set(project.id, [repoEntry]);
      else if (!projectRepos.some((existing) => existing.key === key)) {
        projectRepos.push(repoEntry);
      }

      if (acc.seen.has(key)) continue;
      acc.seen.add(key);
      acc.supported.push({
        cursorKey: key,
        project,
        api: registered,
        kind: SAP_PR_PROVIDER_KIND,
        repository,
        host,
        remote: `${host}/${repository}`,
        repositoryKey: null,
      });
    }
  }
});

function buildLinkSignature(input: {
  readonly url: string;
  readonly worktreePath: string | undefined;
  readonly branch: string | undefined;
  readonly snapshot: ThreadPullRequestSnapshot;
  readonly stack: ThreadPullRequestStack | null;
}): string {
  const stackPart =
    input.stack === null
      ? "null"
      : [
          input.stack.id,
          String(input.stack.number),
          input.stack.base,
          input.stack.layers
            .map((layer) => `${layer.number}:${layer.headBranch}:${layer.state}`)
            .join(","),
        ].join("|");
  return [
    input.url,
    input.worktreePath ?? "",
    input.branch ?? "",
    input.snapshot.state,
    input.snapshot.title,
    input.snapshot.headBranch,
    input.snapshot.baseBranch,
    String(input.snapshot.isDraft),
    input.snapshot.updatedAt ?? "",
    input.snapshot.closedAt ?? "",
    input.snapshot.mergedAt ?? "",
    String(input.snapshot.additions ?? ""),
    String(input.snapshot.deletions ?? ""),
    String(input.snapshot.changedFiles ?? ""),
    input.snapshot.reviewDecision ?? "",
    input.snapshot.checksState ?? "",
    input.snapshot.mergeability ?? "",
    stackPart,
  ].join("\u001f");
}

function setBoundedSignature(map: Map<string, string>, key: string, value: string): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_LINK_SIGNATURES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
  map.set(key, value);
}

function safeUnsubscribe(fn: (() => void) | null): void {
  if (fn === null) return;
  try {
    fn();
  } catch {
    // Isolate unsubscribe failures so teardown and bridge replacement always complete.
  }
}

function extractEventIdentity(event: SapPrEvent): {
  readonly repository: string | null;
  readonly profileId: string | null;
  readonly prNumber: number | null;
  readonly shouldAutoLink: boolean;
} {
  if (event.type === "sap.job.changed") {
    const profileId = event.job.profileId.trim() || null;
    const repository = profileId === null ? null : sapPrRepositoryForProfile(profileId);
    const prNumber =
      Number.isSafeInteger(event.job.prNumber) && event.job.prNumber > 0
        ? event.job.prNumber
        : null;
    const terminal =
      event.job.state === "succeeded" ||
      event.job.state === "failed" ||
      event.job.state === "superseded";
    return { repository, profileId, prNumber, shouldAutoLink: terminal };
  }

  const rawProfileId = event.profileId?.trim() || null;
  const rawRepository =
    event.repository?.trim() ||
    (rawProfileId !== null ? sapPrRepositoryForProfile(rawProfileId) : "");
  const repository = rawRepository.length > 0 ? normalizeSapPrRepository(rawRepository) : null;
  const profileId = rawProfileId ?? (repository === null ? null : parseSapPrProfileId(repository));
  const prNumber =
    event.prNumber !== undefined && Number.isSafeInteger(event.prNumber) && event.prNumber > 0
      ? event.prNumber
      : null;

  return {
    repository,
    profileId,
    prNumber,
    shouldAutoLink: event.type === "sap.pr.changed",
  };
}

// Wraps PullRequestService at layer construction; inner operations own their spans.
export const wrapPullRequestService = Effect.fnUntraced(function* (
  base: PullRequestService["Service"],
): Effect.fn.Return<
  PullRequestService["Service"],
  never,
  ProjectService.ProjectService | Scope.Scope
> {
  const projects = yield* ProjectService.ProjectService;
  const eventFibers = yield* FiberSet.make<void, never>();
  const runScopedEventFiber = yield* FiberSet.runtime(eventFibers)<never>();

  let disposed = false;
  let bridgeGeneration = 0;
  let unsubscribeBridge: (() => void) | null = null;
  let unsubscribeEvents: (() => void) | null = null;
  const activeKeys = new Set<string>();
  const pendingByKey = new Map<
    string,
    {
      readonly bridge: SapPullRequestBridge;
      readonly generation: number;
      readonly event: SapPrEvent;
      readonly shouldAutoLink: boolean;
    }
  >();
  const lastLinkSignatures = new Map<string, string>();

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disposed = true;
      bridgeGeneration += 1;
      safeUnsubscribe(unsubscribeBridge);
      unsubscribeBridge = null;
      safeUnsubscribe(unsubscribeEvents);
      unsubscribeEvents = null;
      activeKeys.clear();
      pendingByKey.clear();
      lastLinkSignatures.clear();
    }),
  );

  const findMatchingProjectIds = Effect.fn(
    "PullRequestService.sapCoexistence.findMatchingProjectIds",
  )(function* (bridge: SapPullRequestBridge, profileId: string | null) {
    const resolveProfiles = bridge.resolveProfilesForWorkspace;
    if (profileId === null || resolveProfiles === undefined) return [] as ReadonlyArray<ProjectId>;
    const shells = yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
    const wanted = profileId.trim().toLowerCase();
    const matched: Array<ProjectId> = [];
    const resolvedByShell = yield* Effect.forEach(
      shells,
      (shell) =>
        safeBridgeCall(
          () =>
            resolveProfiles({
              projectId: shell.id,
              workspaceRoot: shell.workspaceRoot,
            }),
          [],
        ).pipe(Effect.map((profiles) => ({ shellId: shell.id, profiles }))),
      { concurrency: 8 },
    );
    for (const { shellId, profiles } of resolvedByShell) {
      if (profiles.some((entry) => entry.profileId.trim().toLowerCase() === wanted)) {
        matched.push(shellId);
      }
    }
    return matched;
  });

  const syncPrToThread = Effect.fn("PullRequestService.sapCoexistence.syncPrToThread")(function* (
    bridge: SapPullRequestBridge,
    generation: number,
    event: SapPrEvent,
    repository: string,
    prNumber: number,
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    if (disposed || generation !== bridgeGeneration) return;
    const linker = getActiveSapPullRequestThreadLinker();
    if (linker === null) return;

    const eventPr = event.type === "sap.pr.changed" ? event.pr : undefined;
    const listResult = yield* safeBridgeCall(
      () => bridge.listPrs({ cwd: "", repository, state: "all" }),
      { items: [] as ReadonlyArray<SapPullRequestRecord> },
    );
    const allPrs = listResult.items;
    const pr =
      eventPr ??
      allPrs.find((item) => item.number === prNumber) ??
      (yield* safeBridgeCall(() => bridge.getPr({ cwd: "", repository, number: prNumber }), null));
    if (pr === null || disposed || generation !== bridgeGeneration) return;

    const nowMs = yield* Clock.currentTimeMillis;
    const syncedAtIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const { url, snapshot, stack } = buildThreadSnapshotAndStack(pr, allPrs, syncedAtIso);
    const worktreePath =
      pr.worktreePath ?? (event.type === "sap.pr.changed" ? event.worktreePath : undefined);
    const branch = pr.branch ?? (event.type === "sap.pr.changed" ? event.branch : undefined);

    const dedupeKey = `${repository}#${pr.number}`;
    const signature = buildLinkSignature({
      url,
      worktreePath,
      branch,
      snapshot,
      stack,
    });
    if (lastLinkSignatures.get(dedupeKey) === signature) {
      return;
    }

    const primaryProjectId = projectIds[0];
    const linked = yield* linker
      .linkAndSync({
        host: SAP_PR_HOST,
        repository,
        number: pr.number,
        url,
        profileId: pr.profileId,
        ...(primaryProjectId === undefined ? {} : { projectId: primaryProjectId }),
        ...(projectIds.length === 0 ? {} : { projectIds }),
        ...(worktreePath === undefined ? {} : { worktreePath }),
        ...(branch === undefined ? {} : { branch }),
        snapshot,
        stack,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(false)));

    if (linked && !disposed && generation === bridgeGeneration) {
      setBoundedSignature(lastLinkSignatures, dedupeKey, signature);
    }
  });

  const drainKey = (key: string): void => {
    if (disposed || activeKeys.has(key)) return;
    const next = pendingByKey.get(key);
    if (next === undefined) return;
    pendingByKey.delete(key);
    if (next.generation !== bridgeGeneration) {
      drainKey(key);
      return;
    }
    activeKeys.add(key);

    const { repository, profileId, prNumber } = extractEventIdentity(next.event);
    const program = Effect.gen(function* () {
      if (disposed || next.generation !== bridgeGeneration) return;
      let projectIds: ReadonlyArray<ProjectId> | undefined;
      if (next.shouldAutoLink) {
        // PR creation/updates/terminal jobs change listing membership and state; unscoped
        // invalidation bumps `listingsEpoch` immediately before workspace discovery runs.
        yield* base.invalidate({}, { notifyReaders: true });
      } else {
        projectIds = yield* findMatchingProjectIds(next.bridge, profileId);
        if (disposed || next.generation !== bridgeGeneration) return;
        if (projectIds.length > 0 && repository !== null && prNumber !== null) {
          for (const projectId of projectIds) {
            yield* base.invalidate(
              {
                reference: {
                  projectId,
                  host: SAP_PR_HOST,
                  repository,
                  number: prNumber,
                },
              },
              { notifyReaders: true },
            );
          }
        } else {
          yield* base.invalidate({}, { notifyReaders: true });
        }
      }

      if (next.shouldAutoLink && repository !== null && prNumber !== null) {
        const resolvedProjectIds =
          projectIds ?? (yield* findMatchingProjectIds(next.bridge, profileId));
        if (disposed || next.generation !== bridgeGeneration) return;
        yield* syncPrToThread(
          next.bridge,
          next.generation,
          next.event,
          repository,
          prNumber,
          resolvedProjectIds,
        );
      }
    }).pipe(
      Effect.ignoreCause,
      Effect.ensuring(
        Effect.sync(() => {
          activeKeys.delete(key);
          if (!disposed) {
            drainKey(key);
          }
        }),
      ),
    );

    runScopedEventFiber(program);
  };

  const handleSapPrEvent = (
    bridge: SapPullRequestBridge,
    generation: number,
    event: SapPrEvent,
  ) => {
    if (disposed || generation !== bridgeGeneration) return;
    const { repository, prNumber, shouldAutoLink } = extractEventIdentity(event);
    const key =
      repository !== null && prNumber !== null ? `${repository}#${prNumber}` : "__global__";
    const existing = pendingByKey.get(key);
    pendingByKey.set(key, {
      bridge,
      generation,
      event,
      shouldAutoLink:
        (existing !== undefined && existing.generation === generation && existing.shouldAutoLink) ||
        shouldAutoLink,
    });
    drainKey(key);
  };

  const attachBridge = (bridge: SapPullRequestBridge | null) => {
    bridgeGeneration += 1;
    const generation = bridgeGeneration;
    safeUnsubscribe(unsubscribeEvents);
    unsubscribeEvents = null;
    pendingByKey.clear();
    lastLinkSignatures.clear();
    if (disposed || bridge === null || bridge.subscribePrEvents === undefined) {
      return;
    }
    try {
      unsubscribeEvents = bridge.subscribePrEvents((event) => {
        handleSapPrEvent(bridge, generation, event);
      });
    } catch {
      unsubscribeEvents = null;
    }
  };

  unsubscribeBridge = subscribeActiveSapPullRequestBridge(attachBridge);
  attachBridge(getActiveSapPullRequestBridge());

  const isSapPullRequestTarget = Effect.fn(
    "PullRequestService.sapCoexistence.isSapPullRequestTarget",
  )(function* (input: {
    readonly projectId: ProjectId;
    readonly host?: string | undefined;
    readonly repository: string;
  }) {
    if (input.host?.trim().toLowerCase() === SAP_PR_HOST) return true;
    const normalizedRepo = input.repository.trim().toLowerCase();
    if (normalizedRepo.startsWith(SAP_PR_REPOSITORY_PREFIX)) return true;

    const bridge = getActiveSapPullRequestBridge();
    const resolveProfiles = bridge?.resolveProfilesForWorkspace;
    if (resolveProfiles === undefined) return false;
    const shell = yield* projects
      .getShell(input.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(shell)) return false;
    const profiles = yield* safeBridgeCall(
      () =>
        resolveProfiles({
          projectId: shell.value.id,
          workspaceRoot: shell.value.workspaceRoot,
        }),
      [],
    );
    return profiles.some(
      (entry) =>
        entry.profileId.trim().toLowerCase() === normalizedRepo ||
        sapPrRepositoryForProfile(entry.profileId).toLowerCase() === normalizedRepo,
    );
  });

  // Thin ADR-0003 guard delegating to base.runAction, which owns the operation span.
  const runAction: PullRequestService["Service"]["runAction"] = Effect.fnUntraced(
    function* (input) {
      if (input.action === "merge" || input.action === "enable-auto-merge") {
        const sapTarget = yield* isSapPullRequestTarget(input);
        if (sapTarget) {
          if (input.action === "enable-auto-merge") {
            return yield* new PullRequestOperationError({
              operation: "runAction",
              detail: ADR_0003_AUTO_MERGE_FORBIDDEN_DETAIL,
            });
          }
          const mcpContext = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
          if (Option.isSome(mcpContext) || isCurrentFiberMcpInvocation()) {
            return yield* new PullRequestOperationError({
              operation: "runAction",
              detail: ADR_0003_MCP_MERGE_FORBIDDEN_DETAIL,
            });
          }
        }
      }
      return yield* base.runAction(input);
    },
  );

  const ensureSapProviderSummary = (
    input: PullRequestListInput,
    result: PullRequestListResult,
  ): PullRequestListResult => {
    if (result.providers.some((provider) => provider.host.toLowerCase() === SAP_PR_HOST)) {
      return result;
    }
    const requestedHost = input.host?.trim().toLowerCase();
    const requestedSap = requestedHost === SAP_PR_HOST;
    if (requestedHost !== undefined && requestedHost !== "" && !requestedSap) {
      return result;
    }
    if (!requestedSap && getActiveSapPullRequestBridge() === null) {
      return result;
    }
    return {
      ...result,
      providers: [
        ...result.providers,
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

  const list: PullRequestService["Service"]["list"] = Effect.fnUntraced(function* (input) {
    return yield* base.list(input).pipe(
      Effect.map((result) => ensureSapProviderSummary(input, result)),
      Effect.mapError((error) => {
        if (!error.listResult) return error;
        const listResult = ensureSapProviderSummary(input, error.listResult);
        if (listResult === error.listResult) return error;
        return error._tag === "PullRequestUnavailableError"
          ? new PullRequestUnavailableError({ ...error, listResult })
          : new PullRequestOperationError({ ...error, listResult });
      }),
    );
  });

  return {
    ...base,
    list,
    runAction,
  };
});
