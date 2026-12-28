import type {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import {
  threadPullRequestUpdatedAtMs,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";

export interface LinkedPullRequestThread {
  readonly projectId?: ThreadLinkedPullRequest["projectId"] | undefined;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
}

function isOpenPullRequest(link: ThreadPullRequestLink): boolean {
  return link.snapshot?.state !== "merged" && link.snapshot?.state !== "closed";
}

export function resolveLinkedPullRequest(
  thread: LinkedPullRequestThread,
): ThreadLinkedPullRequest | null {
  if (thread.linkedPullRequest != null) return thread.linkedPullRequest;
  const visible = visibleThreadPullRequests(thread.pullRequests ?? []);
  if (visible.length === 0) return null;
  const chosen = visible
    .map((link, index) => ({ link, index, updatedAt: threadPullRequestUpdatedAtMs(link) }))
    .sort(
      (left, right) =>
        Number(right.link.watch !== undefined) - Number(left.link.watch !== undefined) ||
        Number(isOpenPullRequest(right.link)) - Number(isOpenPullRequest(left.link)) ||
        right.updatedAt - left.updatedAt ||
        left.index - right.index,
    )[0]?.link;
  if (!chosen || thread.projectId === undefined) return null;
  return {
    projectId: thread.projectId,
    repository: chosen.repository,
    number: chosen.number,
    url: chosen.url,
  };
}
