import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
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
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";

export interface LocatedSapPullRequest {
  readonly thread: OrchestrationV2ThreadShell;
  readonly project: OrchestrationProjectShell;
  readonly target: ResolvedTarget;
  readonly ref: PullRequestRef;
}

type BranchPr = { readonly repository: string; readonly number: number; readonly url: string };
const isSapRepo = (r?: string) =>
  Boolean(r?.trim().toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX));
const isSapLink = (l: Pick<ThreadPullRequestLink, "host" | "repository">) =>
  l.host.trim().toLowerCase() === SAP_PR_HOST || isSapRepo(l.repository);
const isSapBranch = (b: BranchPr) =>
  parseSapPullRequestUrl(b.url) !== null || isSapRepo(b.repository);
const pickUnique = (xs: ReadonlyArray<ThreadPullRequestLink>) => {
  if (xs.length <= 1) return xs[0] ?? null;
  const open = xs.filter((l) => l.snapshot?.state !== "merged" && l.snapshot?.state !== "closed");
  return open.length === 1 ? open[0]! : null;
};

function buildLocated(
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell,
  repo: string,
  number: number,
): LocatedSapPullRequest | null {
  const pid = Number.isSafeInteger(number) && number >= 1 ? parseSapPrProfileId(repo) : null;
  const repository = pid ? sapPrRepositoryForProfile(pid) : null;
  const url = repository ? sapPullRequestUrl(repository, number) : null;
  if (!repository || !url) return null;
  const target: ResolvedTarget = {
    ...normalizeThreadPullRequestKey({ host: SAP_PR_HOST, repository, number, url }),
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

export function locateSapPr(
  input: ThreadPullRequestInput,
  thread: OrchestrationV2ThreadShell,
  project: OrchestrationProjectShell,
  links: ReadonlyArray<ThreadPullRequestLink> = threadPullRequestsOf(thread),
  branchPr: BranchPr | null = null,
  matchedLinks: ReadonlyArray<ThreadPullRequestLink> = [],
): LocatedSapPullRequest | null {
  const sapLinks = visibleThreadPullRequests(links).filter(isSapLink);
  if (input.repository !== undefined) {
    const pid = isSapRepo(input.repository) ? parseSapPrProfileId(input.repository) : null;
    if (!pid) return null;
    const repo = sapPrRepositoryForProfile(pid);
    if (input.number !== undefined) return buildLocated(thread, project, repo, input.number);
    const c = pickUnique(sapLinks.filter((l) => normalizeSapPrRepository(l.repository) === repo));
    return c ? buildLocated(thread, project, repo, c.number) : null;
  }
  if (input.number !== undefined) {
    if (
      matchedLinks.length > 0 ||
      (branchPr && !isSapBranch(branchPr) && branchPr.number === input.number)
    )
      return null;
    const c = pickUnique(sapLinks.filter((l) => l.number === input.number));
    return c ? buildLocated(thread, project, c.repository, c.number) : null;
  }
  if (branchPr)
    return isSapBranch(branchPr)
      ? buildLocated(thread, project, branchPr.repository, branchPr.number)
      : null;
  const c = pickUnique(sapLinks);
  return c ? buildLocated(thread, project, c.repository, c.number) : null;
}
