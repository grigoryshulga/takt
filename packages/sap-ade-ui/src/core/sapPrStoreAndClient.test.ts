import { describe, expect, it } from "vite-plus/test";
import { createSapApiClient, stableStringify } from "./sapApiClient";
import type { SapBackgroundJob, SapPullRequest } from "./sapRpcTypes";
import {
  createSapStore,
  sapPrStoreKey,
  selectActiveJobForPr,
  selectJobsForPr,
  selectLatestJobForPr,
  selectSapPrByNumber,
  selectSapPrsForWorkspace,
} from "./sapStore";

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function samplePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-10",
    number: 10,
    repository: "sap-pr/dev",
    workspaceId: "ws-1",
    profileId: "dev",
    baseEnv: "DEV",
    title: "Test PR",
    state: "open",
    commits: [],
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:05:00.000Z",
    ...overrides,
  };
}

function sampleJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-10",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev",
    prId: "pr-10",
    prNumber: 10,
    commitOid: "abc1234",
    state: "running",
    phase: "executing",
    label: "Публикация (2/5)",
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    startedAt: "2026-12-16T08:05:00.000Z",
    updatedAt: "2026-12-16T08:06:00.000Z",
    ...overrides,
  };
}

describe("sapApiClient singleflight & unmount-safe merge (Zone B: P1.6)", () => {
  it("deduplicates concurrent read-only RPCs with deterministic key order", async () => {
    let fetchCalls = 0;
    const gate = deferred<Response>();
    const fetched = deferred<void>();
    const client = createSapApiClient(
      { environmentId: "env-1", httpBaseUrl: "http://localhost:3774" },
      {
        fetch: async () => {
          fetchCalls += 1;
          fetched.resolve();
          return gate.promise;
        },
      },
    );

    const p1 = client.request("sap.pr.list", { workspaceId: "ws-1", includeClosed: true });
    const p2 = client.request("sap.pr.list", { includeClosed: true, workspaceId: "ws-1" });
    await fetched.promise;

    expect(fetchCalls).toBe(1);
    expect(stableStringify({ b: 2, a: 1 })).toBe(stableStringify({ a: 1, b: 2 }));

    gate.resolve(jsonOk({ prs: [samplePr()] }));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.prs).toHaveLength(1);
    expect(r2.prs).toHaveLength(1);
  });

  it("isolates AbortSignal: aborting one caller lets the sibling caller succeed", async () => {
    let fetchCalls = 0;
    let underlyingAborted = false;
    const gate = deferred<Response>();
    const fetched = deferred<void>();
    const client = createSapApiClient(
      { environmentId: "env-1", httpBaseUrl: "http://localhost:3774" },
      {
        fetch: async (_url, init) => {
          fetchCalls += 1;
          init?.signal?.addEventListener("abort", () => {
            underlyingAborted = true;
          });
          fetched.resolve();
          return gate.promise;
        },
      },
    );

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = client.request("sap.jobs.list", { workspaceId: "ws-1" }, { signal: ac1.signal });
    const p2 = client.request("sap.jobs.list", { workspaceId: "ws-1" }, { signal: ac2.signal });
    await fetched.promise;

    expect(fetchCalls).toBe(1);
    ac1.abort(new Error("caller1 aborted"));
    await expect(p1).rejects.toThrow("caller1 aborted");
    expect(underlyingAborted).toBe(false);

    gate.resolve(jsonOk({ jobs: [sampleJob()] }));
    const res2 = await p2;
    expect(res2.jobs).toHaveLength(1);
  });

  it("cleans up failed in-flight read-only RPCs so a retry issues a fresh fetch", async () => {
    let fetchCalls = 0;
    const client = createSapApiClient(
      { environmentId: "env-1", httpBaseUrl: "http://localhost:3774" },
      {
        fetch: async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            return new Response(
              JSON.stringify({ ok: false, code: "rpc_error", error: "transient" }),
              {
                status: 500,
                headers: { "content-type": "application/json" },
              },
            );
          }
          return jsonOk({ prs: [samplePr()] });
        },
      },
    );

    await expect(client.request("sap.pr.list", { workspaceId: "ws-1" })).rejects.toThrow(
      "transient",
    );
    const retry = await client.request("sap.pr.list", { workspaceId: "ws-1" });
    expect(fetchCalls).toBe(2);
    expect(retry.prs).toHaveLength(1);
  });

  it("never deduplicates mutating RPCs and keeps sap.pr.merge / sap.pr.resumeMerge unmount-safe", async () => {
    let fetchCalls = 0;
    let mergeSignalAborted = false;
    const gate = deferred<Response>();
    const bothFetched = deferred<void>();
    const client = createSapApiClient(
      { environmentId: "env-1", httpBaseUrl: "http://localhost:3774" },
      {
        fetch: async (_url, init) => {
          fetchCalls += 1;
          init?.signal?.addEventListener("abort", () => {
            mergeSignalAborted = true;
          });
          if (fetchCalls === 2) bothFetched.resolve();
          return (await gate.promise).clone();
        },
      },
    );

    const unmountController = new AbortController();
    const m1 = client.request(
      "sap.pr.merge",
      { prNumber: 10 },
      { signal: unmountController.signal },
    );
    const m2 = client.request(
      "sap.pr.resumeMerge",
      { prNumber: 10 },
      { signal: unmountController.signal },
    );
    await bothFetched.promise;
    expect(fetchCalls).toBe(2);

    unmountController.abort(new Error("tab unmounted"));
    expect(mergeSignalAborted).toBe(false);

    gate.resolve(jsonOk({ jobId: "job-10" }));
    const [res1, res2] = await Promise.all([m1, m2]);
    expect(res1.jobId).toBe("job-10");
    expect(res2.jobId).toBe("job-10");
  });

  it("removes aborted singleflight entry synchronously when last waiter aborts so next caller runs fresh", async () => {
    let fetchCalls = 0;
    const gate1 = deferred<Response>();
    const fetched1 = deferred<void>();
    const client = createSapApiClient(
      { environmentId: "env-1", httpBaseUrl: "http://localhost:3774" },
      {
        fetch: async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            fetched1.resolve();
            return gate1.promise;
          }
          return jsonOk({ prs: [samplePr()] });
        },
      },
    );

    const ac = new AbortController();
    const first = client.request("sap.pr.list", { workspaceId: "ws-1" }, { signal: ac.signal });
    await fetched1.promise;
    ac.abort(new Error("cancelled"));
    await expect(first).rejects.toThrow("cancelled");

    const second = await client.request("sap.pr.list", { workspaceId: "ws-1" });
    expect(fetchCalls).toBe(2);
    expect(second.prs).toHaveLength(1);
  });
});

describe("global sapStore PR & jobs slices", () => {
  it("protects terminal jobs against out-of-order mergeProgress and isolates PR numbers across profiles", () => {
    const store = createSapStore();
    const prProfileA = samplePr({
      id: "pr-a-1",
      number: 1,
      profileId: "prof-a",
      repository: "sap-pr/prof-a",
      workspaceId: "ws-a",
    });
    const prProfileB = samplePr({
      id: "pr-b-1",
      number: 1,
      profileId: "prof-b",
      repository: "sap-pr/prof-b",
      workspaceId: "ws-b",
    });
    store.getState().hydratePrs([prProfileA, prProfileB]);

    // Unknown prId with prNumber: 1 must NOT overwrite prof-a or prof-b PR#1
    store.getState().applyPrEvent({ prId: "pr-unknown-1", prNumber: 1, state: "merged" });
    expect(selectSapPrByNumber(store.getState(), 1, { profileId: "prof-a" })?.state).toBe("open");
    expect(selectSapPrByNumber(store.getState(), 1, { profileId: "prof-b" })?.state).toBe("open");

    // Terminal job must not regress to running on late mergeProgress
    store.getState().applyJobEvent({
      job: sampleJob({ id: "job-term", prId: "pr-a-1", prNumber: 1, state: "succeeded", pct: 100 }),
    });
    store.getState().applyMergeProgressEvent({
      jobId: "job-term",
      prId: "pr-a-1",
      prNumber: 1,
      state: "running",
      progress: { phase: "executing", completedSteps: 2, totalSteps: 5, label: "Late", pct: 40 },
    });
    expect(store.getState().jobsById["job-term"]?.state).toBe("succeeded");
    expect(store.getState().jobsById["job-term"]?.pct).toBe(100);
  });
  it("hydrates PRs and jobs without overwriting newer push events, and resolves selectors", () => {
    const store = createSapStore();
    const newerPr = samplePr({ state: "merging", updatedAt: "2026-12-16T08:10:00.000Z" });
    const olderPr = samplePr({ state: "open", updatedAt: "2026-12-16T08:01:00.000Z" });

    store.getState().applyPrEvent({ prId: newerPr.id, pr: newerPr });
    store.getState().hydratePrs([olderPr]);

    const key = sapPrStoreKey("sap-pr/dev", 10);
    expect(store.getState().sapPrByKey[key]?.state).toBe("merging");
    expect(selectSapPrByNumber(store.getState(), 10, { repository: "sap-pr/dev" })?.state).toBe(
      "merging",
    );
    expect(selectSapPrsForWorkspace(store.getState(), "ws-1")).toHaveLength(1);

    const job = sampleJob();
    store.getState().applyJobEvent({ job });
    expect(selectActiveJobForPr(store.getState(), "pr-10")?.id).toBe("job-10");
    expect(selectJobsForPr(store.getState(), "pr-10")).toHaveLength(1);
    expect(selectLatestJobForPr(store.getState(), "pr-10", "pr_merge")?.pct).toBe(40);
    expect(store.getState().sapPrByKey[key]?.activeJobId).toBe("job-10");

    // Merge progress compatibility event updates both job and PR summary
    store.getState().applyMergeProgressEvent({
      jobId: "job-10",
      prId: "pr-10",
      prNumber: 10,
      state: "running",
      progress: {
        phase: "activating",
        completedSteps: 4,
        totalSteps: 5,
        label: "Активация (4/5)",
        pct: 80,
      },
    });
    expect(selectActiveJobForPr(store.getState(), "pr-10")?.pct).toBe(80);
    expect(store.getState().sapPrByKey[key]?.mergeJob?.pct).toBe(80);
  });
});
