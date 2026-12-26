import { describe, expect, it } from "@effect/vitest";

import { cleanupSapProfile, type JsonObject, type SapRpcFn } from "./sap-ade-e2e-helpers.ts";

interface RpcCall {
  readonly method: string;
  readonly params: JsonObject | undefined;
  readonly caller: JsonObject | undefined;
}

function makeMockRpc(opts: {
  profiles: Array<{ id: string; label: string }>;
  boundThreads?: string[];
  summary?: Record<string, unknown>;
  boundTransport?: string;
  openPrIds?: string[];
  stickyBlocker?: boolean;
  bindingSetErrorByThread?: Record<string, string>;
}) {
  const calls: RpcCall[] = [];
  const threads = [...(opts.boundThreads ?? [])];
  const openPrs = [...(opts.openPrIds ?? [])];
  let boundTransport = opts.boundTransport;
  let revision = 3;

  const sapRpc: SapRpcFn = async <T = unknown>(
    method: string,
    params?: JsonObject,
    caller?: JsonObject,
  ): Promise<T> => {
    calls.push({ method, params, caller });
    if (method === "sap.settings") return { revision, profiles: [...opts.profiles] } as T;
    if (method === "sap.bindings.summary") return (opts.summary ?? {}) as T;
    if (method === "sap.context")
      return { transports: boundTransport ? [{ number: boundTransport }] : [] } as T;
    if (method === "sap.pr.list") return { prs: openPrs.map((id) => ({ id, state: "open" })) } as T;
    if (method === "sap.pr.close") {
      const idx = openPrs.indexOf(String(params?.prId ?? ""));
      if (idx >= 0) openPrs.splice(idx, 1);
      return { ok: true } as T;
    }
    if (method === "sap.unbindTransport") {
      if (params?.number === boundTransport) boundTransport = undefined;
      return { ok: true } as T;
    }
    if (method === "sap.settingsDetach") {
      if (boundTransport)
        throw new Error(
          "SAP RPC sap.settingsDetach failed (BINDING_TRANSPORT_OPEN): open transport",
        );
      if (opts.summary && typeof params?.workspaceId === "string")
        delete opts.summary[params.workspaceId];
      revision += 1;
      return { detached: true } as T;
    }
    if (method === "sap.binding.set") {
      const tid = String(params?.threadId ?? "");
      const forcedErr = opts.bindingSetErrorByThread?.[tid];
      if (forcedErr) throw new Error(forcedErr);
      if (params?.profileId === "" && !opts.stickyBlocker) {
        const idx = threads.indexOf(tid);
        if (idx >= 0) {
          threads.splice(idx, 1);
          revision += 1;
        }
      }
      return { threadId: tid, profileId: "" } as T;
    }
    if (method === "sap.settingsDeleteProfile") {
      const targetId = String(params?.id ?? "");
      const nextThread = threads.find((t) => !t.includes("::") || t.startsWith(`${targetId}::`));
      if (nextThread) {
        const displayTid = nextThread.includes("::") ? nextThread.split("::")[1]! : nextThread;
        const msg = displayTid.startsWith("scenario:")
          ? `Profile is in use by thread "${displayTid}". Unbind it first.`
          : `Профиль используется в треде «${displayTid}». Сначала отвяжите его в настройках треда.`;
        throw new Error(`SAP RPC sap.settingsDeleteProfile failed (rpc_error): ${msg}`);
      }
      const idx = opts.profiles.findIndex((p) => p.id === targetId);
      if (idx >= 0) opts.profiles.splice(idx, 1);
      revision += 1;
      return { revision, profiles: [...opts.profiles] } as T;
    }
    throw new Error(`Unexpected RPC method: ${method}`);
  };
  return { sapRpc, calls, threads, openPrs, getBoundTransport: () => boundTransport };
}

describe("cleanupSapProfile", () => {
  it("unbinds RU/EN blocking threads reported by sap.settingsDeleteProfile and retries deletion", async () => {
    const mock = makeMockRpc({
      profiles: [{ id: "prof-1", label: "ERP DEV 100 Workbench" }],
      boundThreads: ["mcp:first-thread", "scenario:sap-ade:second-thread"],
    });
    await cleanupSapProfile(mock.sapRpc, { label: "ERP DEV 100 Workbench" });
    expect(mock.threads).toEqual([]);
    expect(mock.calls.filter((c) => c.method === "sap.binding.set")).toEqual([
      {
        method: "sap.binding.set",
        params: { threadId: "mcp:first-thread", profileId: "" },
        caller: { surface: "panel", contributionId: "sap", threadId: "mcp:first-thread" },
      },
      {
        method: "sap.binding.set",
        params: { threadId: "scenario:sap-ade:second-thread", profileId: "" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          threadId: "scenario:sap-ade:second-thread",
        },
      },
    ]);
    expect(mock.calls.filter((c) => c.method === "sap.settingsDeleteProfile")).toHaveLength(3);
  });

  it("explicitly clears options.threadId before sap.settingsDeleteProfile", async () => {
    const mock = makeMockRpc({
      profiles: [{ id: "prof-3", label: "ERP DEV 100 Workbench" }],
      boundThreads: ["mcp:explicit-thread"],
    });
    await cleanupSapProfile(mock.sapRpc, {
      label: "ERP DEV 100 Workbench",
      threadId: "mcp:explicit-thread",
    });
    const bindIdx = mock.calls.findIndex((c) => c.method === "sap.binding.set");
    const delIdx = mock.calls.findIndex((c) => c.method === "sap.settingsDeleteProfile");
    expect(bindIdx).toBeGreaterThan(-1);
    expect(delIdx).toBeGreaterThan(bindIdx);
    expect(mock.calls.filter((c) => c.method === "sap.settingsDeleteProfile")).toHaveLength(1);
  });

  it("releases open transports/PRs on BINDING_TRANSPORT_OPEN and cleans all labelPrefix profiles across retries (#307)", async () => {
    const profiles = [
      { id: "prof-a1", label: "DEV PR Lifecycle E2E #111111" },
      { id: "prof-a2", label: "DEV PR Lifecycle E2E #222222" },
      { id: "prof-other", label: "Other Profile" },
    ];
    const mock = makeMockRpc({
      profiles,
      summary: { "/tmp/wt-1": { workspaceId: "/tmp/wt-1", profileId: "prof-a1" } },
      boundTransport: "DEVK900101",
      openPrIds: ["pr-open-1"],
    });
    await cleanupSapProfile(mock.sapRpc, { labelPrefix: "DEV PR Lifecycle E2E #" });
    expect(profiles).toEqual([{ id: "prof-other", label: "Other Profile" }]);
    expect(mock.getBoundTransport()).toBeUndefined();
    expect(mock.openPrs).toEqual([]);
    expect(mock.calls.some((c) => c.method === "sap.unbindTransport")).toBe(true);
    expect(mock.calls.some((c) => c.method === "sap.pr.close")).toBe(true);
  });

  it("fails loudly if the same blocking thread still blocks deletion after unbind retry", async () => {
    const mock = makeMockRpc({
      profiles: [{ id: "prof-stuck", label: "ERP DEV 100 Stuck" }],
      boundThreads: ["mcp:stuck"],
      stickyBlocker: true,
    });
    await expect(cleanupSapProfile(mock.sapRpc, { id: "prof-stuck" })).rejects.toThrow(
      /Failed to delete SAP profile "prof-stuck".*mcp:stuck/,
    );
    expect(mock.calls.filter((c) => c.method === "sap.settingsDeleteProfile")).toHaveLength(2);
  });

  it("skips profiles with unreachable mock BINDING_STATE_UNKNOWN when ignoreStaleBindingErrors is set", async () => {
    const profiles = [
      { id: "prof-dead", label: "DEV PR Lifecycle E2E #dead01" },
      { id: "prof-live", label: "DEV PR Lifecycle E2E #live02" },
    ];
    const mock = makeMockRpc({
      profiles,
      boundThreads: ["prof-dead::thread-attempt-1"],
      bindingSetErrorByThread: {
        "thread-attempt-1":
          "SAP RPC sap.binding.set failed (BINDING_STATE_UNKNOWN): mock server stopped",
      },
    });
    await cleanupSapProfile(mock.sapRpc, {
      labelPrefix: "DEV PR Lifecycle E2E #",
      ignoreStaleBindingErrors: true,
    });
    expect(profiles).toEqual([{ id: "prof-dead", label: "DEV PR Lifecycle E2E #dead01" }]);
  });
});
