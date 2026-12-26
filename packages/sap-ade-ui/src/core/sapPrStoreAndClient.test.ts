import { describe, expect, it, vi } from "vite-plus/test";
import {
  createSapApiClient,
  extractSapPr,
  extractSapPrList,
  hasSapPrListPayload,
} from "./sapApiClient";
import type { SapBackgroundJob, SapPullRequest } from "./sapRpcTypes";
import { createSapStore, sapJobStoreKey, sapPrStoreKey, selectSapPrByNumber } from "./sapStore";

const jsonRes = (data: unknown) =>
  new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("sapApiClient singleflight, settings TTL & PR helpers", () => {
  it("deduplicates concurrent reads, isolates AbortSignal, and keeps merge unmount-safe", async () => {
    let resolveFetch!: (r: Response) => void;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolveFetch = r;
        }),
    );
    const client = createSapApiClient(
      { environmentId: "e", httpBaseUrl: "https://takt.example" },
      { fetch: fetchMock },
    );
    const c1 = new AbortController();
    const p1 = client.request(
      "sap.pr.get",
      { prId: "pr-1", workspaceId: "ws-1" },
      { signal: c1.signal },
    );
    const p2 = client.request("sap.pr.get", { workspaceId: "ws-1", prId: "pr-1" });
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    c1.abort(new Error("c1-abort"));
    await expect(p1).rejects.toThrow("c1-abort");
    resolveFetch(jsonRes({ pr: { id: "pr-1" } }));
    expect((await p2).pr.id).toBe("pr-1");

    const mergeCtrl = new AbortController();
    const fetchMerge = vi.fn<typeof fetch>().mockResolvedValue(jsonRes({}));
    const cMerge = createSapApiClient(
      { environmentId: "e", httpBaseUrl: "https://takt.example" },
      { fetch: fetchMerge },
    );
    mergeCtrl.abort();
    await cMerge.request(
      "sap.pr.merge",
      { prId: "pr-1", workspaceId: "ws-1" },
      { signal: mergeCtrl.signal },
    );
    expect(fetchMerge).toHaveBeenCalledTimes(1);
  });

  it("caches sap.settings and invalidates on settings mutations", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => jsonRes({ revision: 1, profiles: [] }));
    const client = createSapApiClient(
      { environmentId: "e", httpBaseUrl: "https://takt.example" },
      { fetch: fetchMock },
    );
    await client.request("sap.settings", {});
    await client.request("sap.settings", {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await client.request("sap.settingsSetAgentMcp", { enabled: true });
    await client.request("sap.settings", {});
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("extracts canonical and legacy PR list/detail payloads", () => {
    expect(hasSapPrListPayload({ items: [] })).toBe(true);
    expect(extractSapPrList({ pullRequests: [{ id: "1" }] })).toHaveLength(1);
    expect(extractSapPr({ pullRequest: { id: "2" } })).toEqual({ id: "2" });
  });
});

describe("global sapStore PR & jobs slices", () => {
  it("protects terminal jobs from stale progress and never overwrites newer PR updates", () => {
    const store = createSapStore();
    const pr = {
      id: "pr-1",
      number: 7,
      repository: "sap-pr/dev-a",
      workspaceId: "ws-1",
      profileId: "dev-a",
      baseEnv: "DEV",
      title: "New",
      body: "",
      state: "open",
      createdAt: "2026-12-20T09:00:00.000Z",
      updatedAt: "2026-12-20T10:05:00.000Z",
      commits: [],
    } as unknown as SapPullRequest;
    const doneJob = {
      id: "job-1",
      kind: "pr_merge",
      workspaceId: "ws-1",
      profileId: "dev-a",
      prId: "pr-1",
      prNumber: 7,
      commitOid: "abc",
      state: "succeeded",
      phase: "done",
      label: "OK",
      completedSteps: 2,
      totalSteps: 2,
      pct: 100,
      startedAt: "2026-12-20T10:00:00.000Z",
      updatedAt: "2026-12-20T10:01:00.000Z",
    } as SapBackgroundJob;

    store.getState().hydratePrs([pr], { environmentId: "e1" });
    store.getState().hydratePrs([{ ...pr, title: "Old", updatedAt: "2026-12-20T10:00:00.000Z" }], {
      environmentId: "e1",
    });
    expect(
      selectSapPrByNumber(store.getState(), 7, { environmentId: "e1", profileId: "dev-a" })?.title,
    ).toBe("New");

    store.getState().hydrateJobs([doneJob], { environmentId: "e1" });
    store.getState().applyMergeProgressEvent({
      environmentId: "e1",
      jobId: "job-1",
      prId: "pr-1",
      prNumber: 7,
      state: "running",
      progress: { phase: "executing", completedSteps: 1, totalSteps: 2, label: "Old", pct: 50 },
    });
    expect(store.getState().jobsById[sapJobStoreKey("job-1", "e1")]?.state).toBe("succeeded");
    expect(store.getState().sapPrByKey[sapPrStoreKey("dev-a", 7, "e1")]?.id).toBe("pr-1");
  });
});
