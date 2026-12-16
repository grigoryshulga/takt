import type { PullRequestStackMembership, PullRequestState } from "@t3tools/contracts";
import type {
  ProviderChangeRequestStack,
  ProviderChangeRequestStackLayer,
} from "@t3tools/source-control-core/server/PullRequestProvider";

import { SAP_PR_HOST, sapPullRequestUrl } from "../shared/definition.ts";
import {
  normalizeSapPrEnvTier,
  normalizeSapPrRepository,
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

export function mapSapPrStateToPullRequestState(state: SapPrState): PullRequestState {
  if (state === "merged") return "merged";
  if (state === "closed") return "closed";
  return "open";
}

export function sapPrHeadBranch(number: number): string {
  return `sap-pr/${number}`;
}

export function sapPrCanonicalUrl(
  pr: Pick<SapPullRequestRecord, "repository" | "number">,
  host: string = SAP_PR_HOST,
): string {
  return (
    sapPullRequestUrl(pr.repository, pr.number) ??
    `https://${host}/${normalizeSapPrRepository(pr.repository)}/pull/${pr.number}`
  );
}

export function resolveSapPrBranches(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): SapPrBranches {
  const headBranch = sapPrHeadBranch(pr.number);
  const parentId = pr.dependsOnPrId?.trim();
  if (parentId && parentId !== pr.id) {
    const parent = allPrs.find((item) => item.id === parentId);
    if (parent !== undefined && parent.state !== "merged") {
      return {
        headBranch,
        baseBranch: sapPrHeadBranch(parent.number),
      };
    }
  }
  return {
    headBranch,
    baseBranch: normalizeSapPrEnvTier(pr.baseEnv),
  };
}

export function getSapPrParentMergeBlock(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): SapPrParentMergeBlock | null {
  const parentId = pr.dependsOnPrId?.trim();
  if (!parentId) return null;

  const parent = allPrs.find((item) => item.id === parentId);
  if (parent === undefined) {
    return {
      parentId,
      parentNumber: null,
      parentState: "missing",
      detail: `Нельзя опубликовать SAP PR #${pr.number}: родительский PR (${parentId}) не найден в стеке.`,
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

function toStackLayer(pr: SapPullRequestRecord): ProviderChangeRequestStackLayer {
  const headSha = pr.headCommitOid.trim();
  return {
    number: pr.number,
    title: pr.title,
    isDraft: pr.isDraft,
    ...(headSha.length > 0 ? { headSha } : {}),
    headBranch: sapPrHeadBranch(pr.number),
    state: mapSapPrStateToPullRequestState(pr.state),
  };
}

export function resolveSapPrStack(
  target: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
  host: string = SAP_PR_HOST,
): SapPrStackResolution | null {
  const byId = new Map<string, SapPullRequestRecord>();
  const childrenByParentId = new Map<string, Array<SapPullRequestRecord>>();

  for (const item of allPrs) {
    byId.set(item.id, item);
  }
  byId.set(target.id, target);

  for (const item of byId.values()) {
    const parentId = item.dependsOnPrId?.trim();
    if (!parentId || parentId === item.id) continue;
    const list = childrenByParentId.get(parentId);
    if (list === undefined) {
      childrenByParentId.set(parentId, [item]);
    } else {
      list.push(item);
    }
  }
  for (const children of childrenByParentId.values()) {
    children.sort((left, right) => left.number - right.number);
  }

  const visited = new Set<string>([target.id]);
  const ancestors: Array<SapPullRequestRecord> = [];
  let cursor: SapPullRequestRecord = target;

  while (ancestors.length < MAX_STACK_DEPTH - 1) {
    const parentId = cursor.dependsOnPrId?.trim();
    if (!parentId) break;
    const parent = byId.get(parentId);
    if (parent === undefined || visited.has(parent.id)) break;
    visited.add(parent.id);
    ancestors.push(parent);
    cursor = parent;
  }
  ancestors.reverse();

  const descendants: Array<SapPullRequestRecord> = [];
  const queue: Array<{ readonly pr: SapPullRequestRecord; readonly depth: number }> = [
    { pr: target, depth: ancestors.length },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= MAX_STACK_DEPTH - 1) continue;
    const children = childrenByParentId.get(current.pr.id);
    if (children === undefined) continue;
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      descendants.push(child);
      queue.push({ pr: child, depth: current.depth + 1 });
    }
  }

  if (ancestors.length === 0 && descendants.length === 0) {
    return null;
  }

  const ordered = [...ancestors, target, ...descendants];
  const root = ordered[0]!;
  const base = normalizeSapPrEnvTier(root.baseEnv);
  const layers = ordered.map(toStackLayer);
  const url = sapPrCanonicalUrl(root, host);

  return {
    stack: {
      id: `sap-stack:${root.id}`,
      number: root.number,
      url,
      base,
      layers,
    },
    membership: {
      number: root.number,
      position: ancestors.length + 1,
      size: layers.length,
      base,
    },
  };
}
