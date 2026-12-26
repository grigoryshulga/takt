import { describe, expect, it } from "@effect/vitest";

import { cleanupSapProfile, type JsonObject, type SapRpcFn } from "./sap-ade-e2e-helpers.ts";

interface RpcCall {
  readonly method: string;
  readonly params: JsonObject | undefined;
  readonly caller: JsonObject | undefined;
}

describe("cleanupSapProfile", () => {
  it("unbinds a blocking thread reported by sap.settingsDeleteProfile and retries deletion", async () => {
    const calls: RpcCall[] = [];
    const boundThreads = new Set(["mcp:0edb0c78-7148-4475-aff0-6342d06caf3e"]);
    let deleted = false;
    let revision = 3;

    const sapRpc: SapRpcFn = async <T = unknown>(
      method: string,
      params?: JsonObject,
      caller?: JsonObject,
    ): Promise<T> => {
      calls.push({ method, params, caller });
      if (method === "sap.settings") {
        return {
          revision,
          profiles: deleted ? [] : [{ id: "prof-1", label: "ERP DEV 100 Workbench" }],
        } as T;
      }
      if (method === "sap.bindings.summary") {
        return {} as T;
      }
      if (method === "sap.binding.set") {
        const threadId = typeof params?.threadId === "string" ? params.threadId : "";
        const profileId = typeof params?.profileId === "string" ? params.profileId : "";
        expect(caller).toEqual({
          surface: "panel",
          contributionId: "sap",
          threadId,
        });
        if (profileId === "") {
          boundThreads.delete(threadId);
          revision += 1;
        }
        return { threadId, profileId, mode: "unbound" } as T;
      }
      if (method === "sap.settingsDeleteProfile") {
        const blockingThread = boundThreads.values().next().value;
        if (blockingThread !== undefined) {
          throw new Error(
            `SAP RPC sap.settingsDeleteProfile failed (rpc_error): Профиль используется в треде «${blockingThread}». Сначала отвяжите его в настройках треда.`,
          );
        }
        deleted = true;
        return { revision: revision + 1, profiles: [] } as T;
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    };

    await cleanupSapProfile(sapRpc, { label: "ERP DEV 100 Workbench" });

    expect(deleted).toBe(true);
    expect(boundThreads.size).toBe(0);
    expect(calls.filter((entry) => entry.method === "sap.binding.set")).toEqual([
      {
        method: "sap.binding.set",
        params: {
          threadId: "mcp:0edb0c78-7148-4475-aff0-6342d06caf3e",
          profileId: "",
        },
        caller: {
          surface: "panel",
          contributionId: "sap",
          threadId: "mcp:0edb0c78-7148-4475-aff0-6342d06caf3e",
        },
      },
    ]);
    expect(calls.filter((entry) => entry.method === "sap.settingsDeleteProfile")).toHaveLength(2);
  });

  it("unbinds multiple blocking threads across retries including English thread errors", async () => {
    const boundThreads = ["mcp:first-thread", "scenario:sap-ade:second-thread"];
    let deleted = false;
    let revision = 1;

    const sapRpc: SapRpcFn = async <T = unknown>(
      method: string,
      params?: JsonObject,
    ): Promise<T> => {
      if (method === "sap.settings") {
        return {
          revision,
          profiles: deleted ? [] : [{ id: "prof-2", label: "ERP DEV 100 Views" }],
        } as T;
      }
      if (method === "sap.bindings.summary") {
        return {} as T;
      }
      if (method === "sap.binding.set") {
        const threadId = typeof params?.threadId === "string" ? params.threadId : "";
        const idx = boundThreads.indexOf(threadId);
        if (idx >= 0 && params?.profileId === "") {
          boundThreads.splice(idx, 1);
          revision += 1;
        }
        return { threadId, profileId: "" } as T;
      }
      if (method === "sap.settingsDeleteProfile") {
        const nextThread = boundThreads[0];
        if (nextThread === "mcp:first-thread") {
          throw new Error(
            `SAP RPC sap.settingsDeleteProfile failed (rpc_error): Профиль используется в треде «${nextThread}». Сначала отвяжите его в настройках треда.`,
          );
        }
        if (nextThread !== undefined) {
          throw new Error(
            `SAP RPC sap.settingsDeleteProfile failed (rpc_error): Profile is in use by thread "${nextThread}". Unbind it first.`,
          );
        }
        deleted = true;
        return { revision: revision + 1, profiles: [] } as T;
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    };

    await cleanupSapProfile(sapRpc, { id: "prof-2" });

    expect(deleted).toBe(true);
    expect(boundThreads).toEqual([]);
  });

  it("explicitly clears options.threadId via sap.binding.set before sap.settingsDeleteProfile", async () => {
    const calls: RpcCall[] = [];
    const boundThreads = new Set(["mcp:explicit-thread"]);
    let deleted = false;
    let revision = 5;

    const sapRpc: SapRpcFn = async <T = unknown>(
      method: string,
      params?: JsonObject,
      caller?: JsonObject,
    ): Promise<T> => {
      calls.push({ method, params, caller });
      if (method === "sap.settings") {
        return {
          revision,
          profiles: deleted ? [] : [{ id: "prof-3", label: "ERP DEV 100 Workbench" }],
        } as T;
      }
      if (method === "sap.bindings.summary") {
        return {} as T;
      }
      if (method === "sap.binding.set") {
        const threadId = typeof params?.threadId === "string" ? params.threadId : "";
        if (params?.profileId === "") {
          boundThreads.delete(threadId);
          revision += 1;
        }
        return { threadId, profileId: "" } as T;
      }
      if (method === "sap.settingsDeleteProfile") {
        if (boundThreads.size > 0) {
          throw new Error(
            `SAP RPC sap.settingsDeleteProfile failed (rpc_error): Профиль используется в треде «${[...boundThreads][0]}». Сначала отвяжите его в настройках треда.`,
          );
        }
        expect(params?.revision).toBe(6);
        deleted = true;
        return { revision: revision + 1, profiles: [] } as T;
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    };

    await cleanupSapProfile(sapRpc, {
      label: "ERP DEV 100 Workbench",
      threadId: "mcp:explicit-thread",
    });

    expect(deleted).toBe(true);
    const bindingIdx = calls.findIndex((entry) => entry.method === "sap.binding.set");
    const deleteIdx = calls.findIndex((entry) => entry.method === "sap.settingsDeleteProfile");
    expect(bindingIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(bindingIdx);
    expect(calls[bindingIdx]).toEqual({
      method: "sap.binding.set",
      params: { threadId: "mcp:explicit-thread", profileId: "" },
      caller: {
        surface: "panel",
        contributionId: "sap",
        threadId: "mcp:explicit-thread",
      },
    });
    expect(calls.filter((entry) => entry.method === "sap.settingsDeleteProfile")).toHaveLength(1);
  });

  it("fails loudly if the same blocking thread still blocks deletion after unbind retry", async () => {
    let deleteAttempts = 0;

    const sapRpc: SapRpcFn = async <T = unknown>(method: string): Promise<T> => {
      if (method === "sap.settings") {
        return {
          revision: 1,
          profiles: [{ id: "prof-stuck", label: "ERP DEV 100 Stuck" }],
        } as T;
      }
      if (method === "sap.bindings.summary") {
        return {} as T;
      }
      if (method === "sap.binding.set") {
        return { threadId: "mcp:stuck", profileId: "" } as T;
      }
      if (method === "sap.settingsDeleteProfile") {
        deleteAttempts += 1;
        throw new Error(
          "SAP RPC sap.settingsDeleteProfile failed (rpc_error): Профиль используется в треде «mcp:stuck». Сначала отвяжите его в настройках треда.",
        );
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    };

    await expect(cleanupSapProfile(sapRpc, { id: "prof-stuck" })).rejects.toThrow(
      /Failed to delete SAP profile "prof-stuck".*mcp:stuck/,
    );
    expect(deleteAttempts).toBe(2);
  });
});
