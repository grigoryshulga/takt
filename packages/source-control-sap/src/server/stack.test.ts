import { describe, expect, it } from "@effect/vitest";

import type { SapPrState, SapPullRequestRecord } from "./bridge.ts";
import {
  MAX_STACK_DEPTH,
  getSapPrParentMergeBlock,
  resolveSapPrBranches,
  resolveSapPrStack,
} from "./stack.ts";

function makePr(
  overrides: Partial<SapPullRequestRecord> & { readonly id: string; readonly number: number },
): SapPullRequestRecord {
  return {
    repository: "sap-pr/dev-main",
    baseEnv: "DEV",
    profileId: "dev-main",
    title: `PR #${overrides.number}`,
    body: "",
    state: "open",
    isDraft: false,
    headCommitOid: `${overrides.number}`.padStart(40, "0"),
    commits: [],
    checks: [],
    author: { login: "devuser", name: "Dev User", avatarUrl: null },
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("SAP PR stack resolution", () => {
  it("returns null stack and DEV baseBranch for standalone PR", () => {
    const pr = makePr({ id: "pr-1", number: 1 });
    expect(resolveSapPrStack(pr, [pr])).toBeNull();
    expect(resolveSapPrBranches(pr, [pr])).toEqual({
      headBranch: "sap-pr/1",
      baseBranch: "DEV",
    });
    expect(getSapPrParentMergeBlock(pr, [pr])).toBeNull();
  });

  it("resolves linear stack bottom-to-top and promotes child baseBranch when parent is merged", () => {
    const pr1 = makePr({ id: "pr-1", number: 1, state: "open" });
    const pr2 = makePr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
    const pr3 = makePr({ id: "pr-3", number: 3, dependsOnPrId: "pr-2" });
    const all = [pr1, pr2, pr3];

    const resolved2 = resolveSapPrStack(pr2, all);
    expect(resolved2).not.toBeNull();
    expect(resolved2!.stack.id).toBe("sap-stack:pr-1");
    expect(resolved2!.stack.number).toBe(1);
    expect(resolved2!.stack.base).toBe("DEV");
    expect(resolved2!.stack.layers.map((layer) => layer.number)).toEqual([1, 2, 3]);
    expect(resolved2!.membership).toEqual({
      number: 1,
      position: 2,
      size: 3,
      base: "DEV",
    });
    expect(resolved2!.stack.layers[resolved2!.membership.position - 1]!.number).toBe(2);

    expect(resolveSapPrBranches(pr2, all)).toEqual({
      headBranch: "sap-pr/2",
      baseBranch: "sap-pr/1",
    });
    expect(resolveSapPrBranches(pr3, all)).toEqual({
      headBranch: "sap-pr/3",
      baseBranch: "sap-pr/2",
    });

    const mergedPr1 = { ...pr1, state: "merged" as const };
    expect(resolveSapPrBranches(pr2, [mergedPr1, pr2, pr3])).toEqual({
      headBranch: "sap-pr/2",
      baseBranch: "DEV",
    });
  });

  it("keeps sibling branches separate while showing all unlocked branches from the root", () => {
    const pr1 = makePr({ id: "pr-1", number: 1 });
    const pr2 = makePr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
    const pr3 = makePr({ id: "pr-3", number: 3, dependsOnPrId: "pr-1" });
    const pr4 = makePr({ id: "pr-4", number: 4, dependsOnPrId: "pr-2" });
    const all = [pr4, pr3, pr2, pr1];

    const fromRoot = resolveSapPrStack(pr1, all)!;
    expect(fromRoot.stack.layers.map((layer) => layer.number)).toEqual([1, 2, 3, 4]);
    expect(fromRoot.membership).toEqual({ number: 1, position: 1, size: 4, base: "DEV" });

    const fromBranch2 = resolveSapPrStack(pr2, all)!;
    expect(fromBranch2.stack.layers.map((layer) => layer.number)).toEqual([1, 2, 4]);
    expect(fromBranch2.membership).toEqual({ number: 1, position: 2, size: 3, base: "DEV" });

    const fromBranch3 = resolveSapPrStack(pr3, all)!;
    expect(fromBranch3.stack.layers.map((layer) => layer.number)).toEqual([1, 3]);
    expect(fromBranch3.membership).toEqual({ number: 1, position: 2, size: 2, base: "DEV" });
  });

  it("guards against cycles, self-cycles, missing parents, and caps depth at MAX_STACK_DEPTH", () => {
    const pr1 = makePr({ id: "pr-1", number: 1, dependsOnPrId: "pr-2" });
    const pr2 = makePr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
    const resolved = resolveSapPrStack(pr1, [pr1, pr2]);

    expect(resolved).not.toBeNull();
    expect(resolved!.stack.layers.map((layer) => layer.number)).toEqual([2, 1]);
    expect(resolved!.membership.position).toBe(2);
    expect(resolved!.membership.size).toBe(2);

    const selfCycle = makePr({ id: "pr-self", number: 9, dependsOnPrId: "pr-self" });
    expect(resolveSapPrBranches(selfCycle, [selfCycle])).toEqual({
      headBranch: "sap-pr/9",
      baseBranch: "DEV",
    });

    const orphan = makePr({ id: "pr-orphan", number: 15, dependsOnPrId: "pr-missing" });
    const missingBlock = getSapPrParentMergeBlock(orphan, [orphan]);
    expect(missingBlock).not.toBeNull();
    expect(missingBlock!.parentState).toBe("missing");
    expect(missingBlock!.parentNumber).toBeNull();

    const chain = Array.from({ length: 12 }, (_, index) =>
      makePr({
        id: `chain-${index + 1}`,
        number: index + 1,
        ...(index > 0 ? { dependsOnPrId: `chain-${index}` } : {}),
      }),
    );
    const fromRoot = resolveSapPrStack(chain[0]!, chain)!;
    expect(fromRoot.stack.layers).toHaveLength(MAX_STACK_DEPTH);
    const fromLeaf = resolveSapPrStack(chain[11]!, chain)!;
    expect(fromLeaf.stack.layers).toHaveLength(MAX_STACK_DEPTH);
  });

  it("blocks merge for every non-merged parent state and unblocks once merged", () => {
    const blockingStates: ReadonlyArray<SapPrState> = [
      "open",
      "merging",
      "reconciling",
      "needs_attention",
      "closed",
    ];
    for (const parentState of blockingStates) {
      const parent = makePr({ id: "pr-1", number: 1, state: parentState });
      const child = makePr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
      const block = getSapPrParentMergeBlock(child, [parent, child]);
      expect(block).not.toBeNull();
      expect(block!.parentNumber).toBe(1);
      expect(block!.parentState).toBe(parentState);
    }

    const mergedParent = makePr({ id: "pr-1", number: 1, state: "merged" });
    const child = makePr({ id: "pr-2", number: 2, dependsOnPrId: "pr-1" });
    expect(getSapPrParentMergeBlock(child, [mergedParent, child])).toBeNull();
  });
});
