import { it } from "@effect/vitest";
import { createSapApiClient, SapRpcError } from "@sap-ade/ui/api-client";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

import { pullRequestSurfaceId } from "../rightPanelStore";
import { resolveSapAuthRequest } from "../sapAde.tsx";

const ENV_ID = EnvironmentId.make("env-remote-dpop-160");

function makeRelayPrepared(httpBaseUrl: string, accessToken: string) {
  return {
    environmentId: ENV_ID,
    httpBaseUrl,
    target: { _tag: "RelayConnectionTarget" as const },
    httpAuthorization: {
      _tag: "Dpop" as const,
      accessToken,
      directConnection: undefined,
    },
  } as unknown as Parameters<typeof resolveSapAuthRequest>[0]["prepared"];
}

describe("Remote SAP DPoP refresh & relay URL rebase contract", () => {
  it.effect(
    "rebases relay URLs in resolveSapAuthRequest and retries 401 once in createSapApiClient",
    () =>
      Effect.gen(function* () {
        const proofInputs: Array<{
          readonly method: string;
          readonly url: string;
          readonly accessToken: string;
        }> = [];
        const authorizeCalls: Array<string | undefined> = [];
        const fetchCalls: Array<{
          readonly url: string;
          readonly authorization: string;
          readonly dpop: string;
        }> = [];

        const remote = {
          authorizeDirectDpopHttp: vi.fn(() => Effect.die("unused")),
          authorizeDpopHttp: vi.fn((input: { readonly rejectedAccessToken?: string }) => {
            authorizeCalls.push(input.rejectedAccessToken);
            const refreshed = input.rejectedAccessToken === "stale-token";
            return Effect.succeed({
              httpBaseUrl: refreshed
                ? "https://relay-new.example.test/env/remote-1"
                : "https://relay-old.example.test/env/remote-1",
              httpAuthorization: {
                _tag: "Dpop" as const,
                accessToken: refreshed ? "fresh-token" : "stale-token",
                directConnection: undefined,
              },
            });
          }),
        } as unknown as Parameters<typeof resolveSapAuthRequest>[1];

        const signerLayer = {
          createProof: (args: {
            readonly method: string;
            readonly url: string;
            readonly accessToken: string;
          }) =>
            Effect.sync(() => {
              proofInputs.push(args);
              return `proof:${args.accessToken}:${new URL(args.url).host}`;
            }),
        } as unknown as ManagedRelay.ManagedRelayDpopSigner["Service"];

        const prepared = makeRelayPrepared(
          "https://relay-old.example.test/env/remote-1",
          "stale-token",
        );

        const resolveRequest = (input: {
          readonly method: "GET" | "POST";
          readonly url: string;
          readonly rejectedAccessToken?: string;
          readonly rebaseRelayUrl?: boolean;
        }) =>
          resolveSapAuthRequest({ prepared, ...input }, remote).pipe(
            Effect.provideService(ManagedRelay.ManagedRelayDpopSigner, signerLayer),
          );

        // 1. Direct resolveSapAuthRequest check: rebases URL & signs proof against rebased relay host
        const rebased = yield* resolveRequest({
          method: "POST",
          url: "https://relay-old.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
          rejectedAccessToken: "stale-token",
        });
        expect(rebased.url).toBe(
          "https://relay-new.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
        );
        expect(rebased.httpBaseUrl).toBe("https://relay-new.example.test/env/remote-1");
        expect(rebased.headers).toEqual({
          Authorization: "DPoP fresh-token",
          DPoP: "proof:fresh-token:relay-new.example.test",
        });

        // 2. End-to-end through createSapApiClient: 401 -> single DPoP rotation retry -> 200
        const preserveTest = yield* resolveRequest({
          method: "POST",
          url: "https://relay-old.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
          rejectedAccessToken: "stale-token",
          rebaseRelayUrl: false,
        });
        expect(preserveTest.url).toBe(
          "https://relay-old.example.test/env/remote-1/api/sap-ade/rpc/sap.pr.list?env=DEV",
        );
        expect(preserveTest.headers.Authorization).toBe("DPoP fresh-token");

        authorizeCalls.length = 0;
        const staleHeaders = yield* resolveRequest({
          method: "GET",
          url: "https://relay-old.example.test/env/remote-1/api/sap-ade/health",
        });
        const freshHeaders = yield* resolveRequest({
          method: "GET",
          url: "https://relay-old.example.test/env/remote-1/api/sap-ade/health",
          rejectedAccessToken: "stale-token",
        });

        const client = createSapApiClient(
          {
            environmentId: ENV_ID,
            httpBaseUrl: "https://relay-old.example.test/env/remote-1",
            getAuthHeaders: async (req) => {
              if (req.rejectedAccessToken === "stale-token") {
                return freshHeaders.headers;
              }
              return staleHeaders.headers;
            },
          },
          {
            fetch: async (input, init) => {
              const headers = new Headers(init?.headers);
              const authorization = headers.get("Authorization") ?? "";
              const dpop = headers.get("DPoP") ?? "";
              fetchCalls.push({ url: String(input), authorization, dpop });
              if (authorization === "DPoP stale-token") {
                return new Response(JSON.stringify({ ok: false, code: "auth_invalid" }), {
                  status: 401,
                  headers: { "content-type": "application/json" },
                });
              }
              return new Response(
                JSON.stringify({
                  ok: true,
                  enabled: true,
                  version: "1.4.0",
                  canOperate: true,
                  secretProtection: { backend: "safeStorage", protected: true },
                  goSidecar: { available: true, executable: "sap-ade" },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            },
          },
        );

        const health = yield* Effect.promise(() => client.getHealth());
        expect(health.ok).toBe(true);
        expect(authorizeCalls).toEqual([undefined, "stale-token"]);
        expect(fetchCalls).toHaveLength(2);
        expect(fetchCalls[0]?.authorization).toBe("DPoP stale-token");
        expect(fetchCalls[1]?.authorization).toBe("DPoP fresh-token");
        expect(fetchCalls[1]?.dpop).toBe("proof:fresh-token:relay-new.example.test");
        expect(proofInputs.at(-1)?.url).toContain("https://relay-new.example.test/env/remote-1/");
      }),
  );

  it("[D2-13] keeps remote SAP PR client requests and tab keys isolated across two environments with identical PR numbers", async () => {
    const envA = EnvironmentId.make("env-remote-a");
    const envB = EnvironmentId.make("env-remote-b");
    const seenUrls: string[] = [];

    const makeRemoteClient = (environmentId: EnvironmentId, httpBaseUrl: string) =>
      createSapApiClient(
        {
          environmentId,
          httpBaseUrl,
          getAuthHeaders: async () => ({
            Authorization: `Bearer token-${environmentId}`,
          }),
        },
        {
          fetch: async (input) => {
            const url = String(input);
            seenUrls.push(url);
            return new Response(
              JSON.stringify({
                ok: true,
                data: {
                  pr: {
                    id: environmentId === envA ? "pr-a-42" : "pr-b-42",
                    number: 42,
                    repository: "sap-pr/dev-main",
                    workspaceId: "ws-shared",
                    profileId: "dev-main",
                    baseEnv: "DEV",
                    title: environmentId === envA ? "Alpha PR 42" : "Beta PR 42",
                    state: "open",
                    commits: [],
                    createdAt: "2026-12-20T10:00:00.000Z",
                    updatedAt: "2026-12-20T10:00:00.000Z",
                  },
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          },
        },
      );

    const clientA = makeRemoteClient(envA, "https://env-a.example.test");
    const clientB = makeRemoteClient(envB, "https://env-b.example.test");

    const [resA, resB] = await Promise.all([
      clientA.request("sap.pr.get", { prNumber: 42, workspaceId: "ws-shared" }),
      clientB.request("sap.pr.get", { prNumber: 42, workspaceId: "ws-shared" }),
    ]);

    expect(resA.pr?.id).toBe("pr-a-42");
    expect(resB.pr?.id).toBe("pr-b-42");
    expect(seenUrls).toEqual([
      "https://env-a.example.test/api/sap-ade/rpc/sap.pr.get",
      "https://env-b.example.test/api/sap-ade/rpc/sap.pr.get",
    ]);

    const sharedRef = {
      projectId: "proj-shared",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    };
    expect(pullRequestSurfaceId({ ...sharedRef, environmentId: envA })).not.toBe(
      pullRequestSurfaceId({ ...sharedRef, environmentId: envB }),
    );
  });

  it("[D2-16] fails sap.pr.merge immediately as non-deterministic network_error on disconnect without silent retry and recovers via reconcile", async () => {
    let online = false;
    const calls: string[] = [];

    const client = createSapApiClient(
      {
        environmentId: ENV_ID,
        httpBaseUrl: "https://relay-disconnect.example.test/env/remote-1",
      },
      {
        fetch: async (input) => {
          calls.push(String(input));
          if (!online) {
            throw new TypeError("Failed to fetch");
          }
          return new Response(
            JSON.stringify({
              ok: true,
              data: {
                pr: {
                  id: "pr-disconnect-1",
                  number: 42,
                  repository: "sap-pr/dev-main",
                  workspaceId: "ws-1",
                  profileId: "dev-main",
                  baseEnv: "DEV",
                  title: "Disconnect PR",
                  state: "needs_attention",
                  commits: [],
                  createdAt: "2026-12-20T10:00:00.000Z",
                  updatedAt: "2026-12-20T10:05:00.000Z",
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    );

    let caught: unknown;
    try {
      await client.prMerge?.({
        prId: "pr-disconnect-1",
        prNumber: 42,
        workspaceId: "ws-1",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SapRpcError);
    expect(caught).toMatchObject({
      code: "network_error",
      httpStatus: 0,
      deterministicRejection: false,
    });
    expect(calls).toHaveLength(1);

    online = true;
    const recovered = await client.prReconcile?.({
      prId: "pr-disconnect-1",
      prNumber: 42,
      workspaceId: "ws-1",
    });
    expect(recovered?.pr?.state).toBe("needs_attention");
    expect(calls).toHaveLength(2);
  });
});
