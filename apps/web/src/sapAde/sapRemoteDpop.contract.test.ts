import { it } from "@effect/vitest";
import { createSapApiClient } from "@sap-ade/ui";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, vi } from "vite-plus/test";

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
});
