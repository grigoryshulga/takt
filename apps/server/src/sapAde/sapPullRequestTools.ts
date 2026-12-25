import type {
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  PullRequestRef,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  SAP_PR_HOST,
  SAP_PR_REPOSITORY_PREFIX,
  normalizeSapPrRepository,
  parseSapPrProfileId,
  parseSapPullRequestUrl,
  sapPrRepositoryForProfile,
  sapPullRequestUrl,
} from "@t3tools/source-control-sap";

import type { ThreadPullRequestInput } from "../mcp/toolkits/pullRequests/tools.ts";
import type { ResolvedTarget } from "../pullRequest/pullRequestTarget.ts";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";

export interface LocatedSapPullRequest {
  readonly thread: OrchestrationV2ThreadShell;
  readonly project: OrchestrationProjectShell;
  readonly target: ResolvedTarget;
  readonly ref: PullRequestRef;
}

type BranchPullRequestLike = {
  readonly repository: string;
  readonly number: number;
  readonly url: string;
};

function isSapPrRepository(repository: string | undefined): boolean {
  return (
    repository !== undefined && repository.trim().toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX)
  );
}

function isSapPrLink(link: Pick<ThreadPullRequestLink, "host" | "repository">): boolean {
  return link.host.trim().toLowerCase() === SAP_PR_HOST || isSapPrRepository(link.repository);
}

function isSapBranchPullRequest(branchPr: BranchPullRequestLike): boolean {
  return parseSapPullRequestUrl(branchPr.url) !== null || isSapPrRepository(branchPr.repository);
}

function isOpenLink(link: ThreadPullRequestLink): boolean {
  return link.snapshot?.state !== "merged" && link.snapshot?.state !== "closed";
}

function pickUniqueSapLink(
  candidates: ReadonlyArray<ThreadPullRequestLink>,
): ThreadPullRequestLink | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;
  const open = candidates.filter(isOpenLink);
  return open.length === 1 ? open[0]! : null;
}

function buildLocated(
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell,
  repository: string,
  number: number,
): LocatedSapPullRequest | null {
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const profileId = parseSapPrProfileId(repository);
  if (profileId === null) return null;
  const normalizedRepository = sapPrRepositoryForProfile(profileId);
  const url = sapPullRequestUrl(normalizedRepository, number);
  if (url === null) return null;
  const target: ResolvedTarget = {
    ...normalizeThreadPullRequestKey({
      host: SAP_PR_HOST,
      repository: normalizedRepository,
      number,
      url,
    }),
    url,
  };
  return {
    thread,
    project,
    target,
    ref: {
      projectId: project.id,
      host: target.host,
      repository: target.repository,
      number: target.number,
    },
  };
}

/**
 * Routes `sap-pr/<profileId>` inputs and linked `sap-pr.local` pull requests in hybrid Git+SAP
 * projects to the SAP PR backend before `projectHost` filtering falls back to GitLab/GitHub CLI.
 */
export function locateSapPr(
  input: ThreadPullRequestInput,
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell,
  links: ReadonlyArray<ThreadPullRequestLink>,
  branchPullRequest: BranchPullRequestLike | null,
  matchedLinks: ReadonlyArray<ThreadPullRequestLink>,
): LocatedSapPullRequest | null {
  const sapLinks = visibleThreadPullRequests(links).filter(isSapPrLink);

  if (input.repository !== undefined) {
    if (!isSapPrRepository(input.repository)) return null;
    const profileId = parseSapPrProfileId(input.repository);
    if (profileId === null) return null;
    const normalizedRepository = sapPrRepositoryForProfile(profileId);
    if (input.number !== undefined) {
      return buildLocated(thread, project, normalizedRepository, input.number);
    }
    const repoMatches = sapLinks.filter(
      (link) => normalizeSapPrRepository(link.repository) === normalizedRepository,
    );
    const chosen = pickUniqueSapLink(repoMatches);
    return chosen === null
      ? null
      : buildLocated(thread, project, normalizedRepository, chosen.number);
  }

  if (input.number !== undefined) {
    if (matchedLinks.length > 0) return null;
    if (
      branchPullRequest !== null &&
      !isSapBranchPullRequest(branchPullRequest) &&
      branchPullRequest.number === input.number
    ) {
      return null;
    }
    const chosen = pickUniqueSapLink(sapLinks.filter((link) => link.number === input.number));
    return chosen === null ? null : buildLocated(thread, project, chosen.repository, chosen.number);
  }

  if (branchPullRequest !== null) {
    if (!isSapBranchPullRequest(branchPullRequest)) return null;
    return buildLocated(thread, project, branchPullRequest.repository, branchPullRequest.number);
  }

  const chosen = pickUniqueSapLink(sapLinks);
  return chosen === null ? null : buildLocated(thread, project, chosen.repository, chosen.number);
}
