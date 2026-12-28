import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
  ThreadPullRequestSnapshot,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";

import { resolveLinkedPullRequest } from "./linkedPullRequest.ts";

const projectId = ProjectId.make("proj-linked-pr");

const makeSnapshot = (
  state: ThreadPullRequestSnapshot["state"],
  updatedAt: string | null,
): ThreadPullRequestSnapshot => ({
  state,
  title: `PR (${state})`,
  headBranch: "feat/branch",
  baseBranch: "main",
  isDraft: false,
  updatedAt,
  syncedAt: "2026-12-22T00:00:00.000Z",
});

const makeWatch = (): ThreadPullRequestWatch => ({
  startedAt: "2026-12-22T00:00:00.000Z",
  headSha: "deadbeef",
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: "2026-12-22T00:00:00.000Z",
  remarkIds: [],
  conflicting: false,
  wakes: 0,
});

const makeLink = (
  number: number,
  options: {
    readonly source?: ThreadPullRequestLink["source"];
    readonly linkedAt?: string;
    readonly snapshot?: ThreadPullRequestSnapshot | null;
    readonly watch?: ThreadPullRequestWatch;
    readonly repository?: string;
    readonly host?: string;
  } = {},
): ThreadPullRequestLink => {
  const host = options.host ?? "example.com";
  const repository = options.repository ?? "org/repo";
  return {
    host,
    repository,
    number,
    url: `https://${host}/${repository}/pull/${number}`,
    source: options.source ?? "created",
    linkedAt: options.linkedAt ?? "2026-12-21T01:00:00.000Z",
    snapshot: options.snapshot === undefined ? makeSnapshot("open", null) : options.snapshot,
    stack: null,
    ...(options.watch === undefined ? {} : { watch: options.watch }),
  };
};

describe("resolveLinkedPullRequest", () => {
  it("returns null when neither legacy nor linked pull requests exist", () => {
    expect(resolveLinkedPullRequest({ projectId })).toBeNull();
    expect(
      resolveLinkedPullRequest({ projectId, linkedPullRequest: null, pullRequests: [] }),
    ).toBeNull();
    expect(
      resolveLinkedPullRequest({
        projectId,
        linkedPullRequest: undefined,
        pullRequests: undefined,
      }),
    ).toBeNull();
  });

  it("prefers a legacy linkedPullRequest even when newer watched pullRequests exist", () => {
    const legacy: ThreadLinkedPullRequest = {
      projectId: ProjectId.make("proj-legacy"),
      repository: "org/legacy-repo",
      number: 1,
      url: "https://example.com/org/legacy-repo/pull/1",
    };

    expect(
      resolveLinkedPullRequest({
        projectId,
        linkedPullRequest: legacy,
        pullRequests: [
          makeLink(2, {
            snapshot: makeSnapshot("open", "2026-12-22T12:00:00.000Z"),
            watch: makeWatch(),
          }),
        ],
      }),
    ).toBe(legacy);
  });

  it("ignores stack-dismissed tombstones and returns null when none remain visible", () => {
    expect(
      resolveLinkedPullRequest({
        projectId,
        linkedPullRequest: null,
        pullRequests: [
          makeLink(10, { source: "stack-dismissed", watch: makeWatch() }),
          makeLink(11, {
            source: "stack-dismissed",
            snapshot: makeSnapshot("open", "2026-12-22T10:00:00.000Z"),
          }),
        ],
      }),
    ).toBeNull();
  });

  it("prioritizes watched links over open and newer links regardless of state", () => {
    expect(
      resolveLinkedPullRequest({
        projectId,
        pullRequests: [
          makeLink(1, { snapshot: makeSnapshot("open", "2026-12-22T12:00:00.000Z") }),
          makeLink(2, {
            snapshot: makeSnapshot("merged", "2026-12-20T01:00:00.000Z"),
            watch: makeWatch(),
          }),
          makeLink(3, {
            snapshot: makeSnapshot("closed", "2026-12-21T01:00:00.000Z"),
            watch: makeWatch(),
          }),
        ],
      }),
    ).toEqual({
      projectId,
      repository: "org/repo",
      number: 3,
      url: "https://example.com/org/repo/pull/3",
    });
  });

  it("prioritizes open links (including null snapshot) over merged and closed links", () => {
    expect(
      resolveLinkedPullRequest({
        projectId,
        pullRequests: [
          makeLink(1, { snapshot: makeSnapshot("merged", "2026-12-22T12:00:00.000Z") }),
          makeLink(2, { snapshot: makeSnapshot("closed", "2026-12-22T11:00:00.000Z") }),
          makeLink(3, { snapshot: null, linkedAt: "2026-12-20T01:00:00.000Z" }),
        ],
      }),
    ).toEqual({
      projectId,
      repository: "org/repo",
      number: 3,
      url: "https://example.com/org/repo/pull/3",
    });
  });

  it("orders ties by updatedAt descending (snapshot.updatedAt then linkedAt)", () => {
    expect(
      resolveLinkedPullRequest({
        projectId,
        pullRequests: [
          makeLink(1, {
            linkedAt: "2026-12-22T05:00:00.000Z",
            snapshot: makeSnapshot("open", "2026-12-21T01:00:00.000Z"),
          }),
          makeLink(2, {
            linkedAt: "2026-12-21T12:00:00.000Z",
            snapshot: makeSnapshot("open", null),
          }),
          makeLink(3, {
            linkedAt: "2026-12-20T00:00:00.000Z",
            snapshot: makeSnapshot("open", "2026-12-22T02:00:00.000Z"),
          }),
        ],
      }),
    ).toEqual({
      projectId,
      repository: "org/repo",
      number: 3,
      url: "https://example.com/org/repo/pull/3",
    });
  });

  it("breaks full ties by input order and handles invalid dates as epoch 0", () => {
    const links = [
      makeLink(10, { linkedAt: "not-a-date", snapshot: null }),
      makeLink(20, { linkedAt: "not-a-date", snapshot: null }),
    ];

    expect(resolveLinkedPullRequest({ projectId, pullRequests: links })).toEqual({
      projectId,
      repository: "org/repo",
      number: 10,
      url: "https://example.com/org/repo/pull/10",
    });
    expect(links.map((link) => link.number)).toEqual([10, 20]);
  });

  it("prefers watch, then open, then updatedAt among multiple watched links", () => {
    expect(
      resolveLinkedPullRequest({
        projectId,
        pullRequests: [
          makeLink(1, {
            snapshot: makeSnapshot("closed", "2026-12-22T15:00:00.000Z"),
            watch: makeWatch(),
          }),
          makeLink(2, {
            snapshot: makeSnapshot("open", "2026-12-22T01:00:00.000Z"),
            watch: makeWatch(),
          }),
          makeLink(3, {
            snapshot: makeSnapshot("open", "2026-12-22T02:00:00.000Z"),
            watch: makeWatch(),
          }),
          makeLink(4, {
            snapshot: makeSnapshot("open", "2026-12-22T20:00:00.000Z"),
          }),
        ],
      }),
    ).toEqual({
      projectId,
      repository: "org/repo",
      number: 3,
      url: "https://example.com/org/repo/pull/3",
    });
  });
});
