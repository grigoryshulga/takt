import { describe, expect, it } from "vite-plus/test";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { SAP_PR_HOST } from "@t3tools/source-control-sap";

import { locateSapPr } from "./sapPullRequestTools.ts";

const project = {
  id: ProjectId.make("p1"),
  title: "Hybrid",
  workspaceRoot: "/w/p1",
} as unknown as OrchestrationProjectShell;
const thread = {
  id: ThreadId.make("t1"),
  projectId: project.id,
} as unknown as OrchestrationV2ThreadShell;
const mkLink = (over: Partial<ThreadPullRequestLink> = {}): ThreadPullRequestLink =>
  ({
    host: SAP_PR_HOST,
    repository: "sap-pr/dev",
    number: 5,
    url: `https://${SAP_PR_HOST}/sap-pr/dev/pull/5`,
    source: "created",
    linkedAt: "2026-07-01T00:00:00Z",
    ...over,
  }) as ThreadPullRequestLink;

describe("locateSapPr", () => {
  it("routes explicit sap-pr/<profileId> repository with or without PR number", () => {
    const direct = locateSapPr(
      { repository: "sap-pr/dev", number: 12 },
      thread,
      project,
      [],
      null,
      [],
    );
    expect(direct?.ref).toEqual({
      projectId: project.id,
      host: SAP_PR_HOST,
      repository: "sap-pr/dev",
      number: 12,
    });

    const inferred = locateSapPr(
      { repository: "sap-pr/dev" },
      thread,
      project,
      [mkLink({ number: 5 })],
      null,
      [],
    );
    expect(inferred?.ref.number).toBe(5);
    expect(
      locateSapPr(
        { repository: "org/gitlab-repo", number: 5 },
        thread,
        project,
        [mkLink()],
        null,
        [],
      ),
    ).toBeNull();
  });

  it("routes by number or branch PR without hijacking GitLab/GitHub PRs, and disambiguates open vs closed", () => {
    const byNum = locateSapPr({ number: 5 }, thread, project, [mkLink({ number: 5 })], null, []);
    expect(byNum?.ref.number).toBe(5);

    // Yields to non-SAP matchedLinks or non-SAP branch PR.
    expect(
      locateSapPr({ number: 5 }, thread, project, [mkLink({ number: 5 })], null, [
        mkLink({ host: "gitlab.example.com", repository: "org/repo", number: 5 }),
      ]),
    ).toBeNull();
    expect(
      locateSapPr(
        {},
        thread,
        project,
        [mkLink()],
        {
          repository: "org/repo",
          number: 2,
          url: "https://gitlab.example.com/org/repo/-/merge_requests/2",
        },
        [],
      ),
    ).toBeNull();

    const sapBranch = locateSapPr(
      {},
      thread,
      project,
      [],
      { repository: "sap-pr/dev", number: 9, url: `https://${SAP_PR_HOST}/sap-pr/dev/pull/9` },
      [],
    );
    expect(sapBranch?.ref.number).toBe(9);

    const openOnly = locateSapPr(
      {},
      thread,
      project,
      [
        mkLink({ number: 1, snapshot: { state: "merged" } as ThreadPullRequestLink["snapshot"] }),
        mkLink({ number: 2, snapshot: { state: "open" } as ThreadPullRequestLink["snapshot"] }),
      ],
      null,
      [],
    );
    expect(openOnly?.ref.number).toBe(2);
  });
});
