import type {
  PullRequestChecksState,
  PullRequestMergeability,
  PullRequestStackMembership,
  PullRequestState,
} from "@t3tools/contracts/pullRequest";
import type {
  ProviderChangeRequestStack,
  ProviderChangeRequestStackLayer,
} from "@t3tools/source-control-core/server/PullRequestProvider";

import { SAP_PR_HOST, sapPullRequestUrl } from "../shared/definition.ts";
import {
  normalizeSapPrEnvTier,
  normalizeSapPrRepository,
  type SapPrCheck,
  type SapPrState,
  type SapPullRequestRecord,
} from "./bridge.ts";

export const MAX_STACK_DEPTH = 10;

export interface SapPrStackResolution {
  readonly stack: ProviderChangeRequestStack;
  readonly membership: PullRequestStackMembership;
}
export interface SapPrBranches {
  readonly headBranch: string;
  readonly baseBranch: string;
}
export interface SapPrParentMergeBlock {
  readonly parentId: string;
  readonly parentNumber: number | null;
  readonly parentState: SapPrState | "missing";
  readonly detail: string;
}

export const mapSapPrStateToPullRequestState = (state: SapPrState): PullRequestState =>
  state === "merged" ? "merged" : state === "closed" ? "closed" : "open";

export const sapPrHeadBranch = (number: number) => `sap-pr/${number}`;

export const sapPrCanonicalUrl = (
  pr: Pick<SapPullRequestRecord, "repository" | "number">,
  host: string = SAP_PR_HOST,
) =>
  sapPullRequestUrl(pr.repository, pr.number) ??
  `https://${host}/${normalizeSapPrRepository(pr.repository)}/pull/${pr.number}`;

export function computeSapPrChecksState(
  checks: ReadonlyArray<SapPrCheck>,
): PullRequestChecksState | null {
  if (!checks.length) return null;
  if (
    checks.some(
      (c) => c.status === "failure" || c.status === "cancelled" || c.status === "action-required",
    )
  ) {
    return "failing";
  }
  return checks.some((c) => c.status === "pending") ? "pending" : "passing";
}

export function computeSapPrTotals(pr: SapPullRequestRecord) {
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
  for (const c of pr.commits) {
    additions += Math.max(0, c.additions);
    deletions += Math.max(0, c.deletions);
    changedFiles += Math.max(0, c.changedFiles);
  }
  return {
    additions: pr.additions ?? additions,
    deletions: pr.deletions ?? deletions,
    changedFiles: pr.changedFiles ?? changedFiles,
  };
}

export function computeSapPrMergeability(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  hasSafetyBlock = false,
): PullRequestMergeability {
  if (pr.state === "needs_attention" || hasSafetyBlock) return "conflicting";
  if (pr.state !== "open" || getSapPrParentMergeBlock(pr, allPrs) !== null) return "unknown";
  return computeSapPrChecksState(pr.checks) === "failing" ? "unknown" : "mergeable";
}

export function resolveSapPrBranches(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): SapPrBranches {
  const headBranch = sapPrHeadBranch(pr.number);
  const pid = pr.dependsOnPrId?.trim();
  const parent = pid && pid !== pr.id ? allPrs.find((i) => i.id === pid) : undefined;
  return {
    headBranch,
    baseBranch:
      parent && parent.state !== "merged"
        ? sapPrHeadBranch(parent.number)
        : normalizeSapPrEnvTier(pr.baseEnv),
  };
}

export function getSapPrParentMergeBlock(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): SapPrParentMergeBlock | null {
  const pid = pr.dependsOnPrId?.trim();
  if (!pid) return null;
  const parent = allPrs.find((i) => i.id === pid);
  if (!parent) {
    return {
      parentId: pid,
      parentNumber: null,
      parentState: "missing",
      detail: `Нельзя опубликовать SAP PR #${pr.number}: родительский PR (${pid}) не найден в стеке.`,
    };
  }
  if (parent.state === "merged") return null;
  return {
    parentId: parent.id,
    parentNumber: parent.number,
    parentState: parent.state,
    detail: `Нельзя опубликовать SAP PR #${pr.number}, пока родительский SAP PR #${parent.number} не опубликован (текущий статус: ${parent.state}).`,
  };
}

const toLayer = (pr: SapPullRequestRecord): ProviderChangeRequestStackLayer => {
  const headSha = pr.headCommitOid.trim();
  return {
    number: pr.number,
    title: pr.title,
    isDraft: pr.isDraft,
    ...(headSha ? { headSha } : {}),
    headBranch: sapPrHeadBranch(pr.number),
    state: mapSapPrStateToPullRequestState(pr.state),
  };
};

export function resolveSapPrStack(
  target: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string = SAP_PR_HOST,
): SapPrStackResolution | null {
  const byId = new Map<string, SapPullRequestRecord>(allPrs.map((i) => [i.id, i]));
  byId.set(target.id, target);
  const childrenByParent = new Map<string, Array<SapPullRequestRecord>>();
  for (const item of byId.values()) {
    const pid = item.dependsOnPrId?.trim();
    if (!pid || pid === item.id) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(item);
    childrenByParent.set(pid, list);
  }
  for (const list of childrenByParent.values()) list.sort((a, b) => a.number - b.number);

  const visited = new Set([target.id]);
  const ancestors: Array<SapPullRequestRecord> = [];
  let cur: SapPullRequestRecord = target;
  while (ancestors.length < MAX_STACK_DEPTH - 1) {
    const pid = cur.dependsOnPrId?.trim();
    const p = pid ? byId.get(pid) : undefined;
    if (!p || visited.has(p.id)) break;
    visited.add(p.id);
    ancestors.push(p);
    cur = p;
  }
  ancestors.reverse();

  const descendants: Array<SapPullRequestRecord> = [];
  const queue: Array<{ readonly pr: SapPullRequestRecord; readonly depth: number }> = [
    { pr: target, depth: ancestors.length },
  ];
  while (queue.length > 0) {
    const { pr, depth } = queue.shift()!;
    if (depth >= MAX_STACK_DEPTH - 1) continue;
    for (const child of childrenByParent.get(pr.id) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      descendants.push(child);
      queue.push({ pr: child, depth: depth + 1 });
    }
  }
  if (!ancestors.length && !descendants.length) return null;

  const ordered = [...ancestors, target, ...descendants];
  const root = ordered[0]!;
  const base = normalizeSapPrEnvTier(root.baseEnv);
  const layers = ordered.map(toLayer);
  return {
    stack: {
      id: `sap-stack:${root.id}`,
      number: root.number,
      url: sapPrCanonicalUrl(root, host),
      base,
      layers,
    },
    membership: { number: root.number, position: ancestors.length + 1, size: layers.length, base },
  };
}
