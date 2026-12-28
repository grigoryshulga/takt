import { it as effectIt } from "@effect/vitest";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  resolveSapAuthHeaders,
  resolveSapAuthRequest,
  isSapAdeHealthResponse,
  readSapActiveThreadId,
  readSapActiveWorkspaceId,
  recordSapActiveWorkspace,
  selectSapEnvironment,
} from "../sapAde";

describe("SAP active focus atoms", () => {
  const envId = EnvironmentId.make("env-sap-focus-keepalive");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    recordSapActiveWorkspace(envId, null);
    vi.useRealTimers();
  });

  it("retains focused workspaceId and threadId across idle TTL with no subscribers", () => {
    recordSapActiveWorkspace(envId, "wt:abc123", "thread-focused-1");

    expect(readSapActiveWorkspaceId(envId)).toBe("wt:abc123");
    expect(readSapActiveThreadId(envId)).toBe("thread-focused-1");

    // Effect Reactivity collects unsubscribed writable atoms without Atom.keepAlive on idle timers.
    vi.advanceTimersByTime(1_000);

    expect(readSapActiveWorkspaceId(envId)).toBe("wt:abc123");
    expect(readSapActiveThreadId(envId)).toBe("thread-focused-1");

    recordSapActiveWorkspace(envId, null);
    expect(readSapActiveWorkspaceId(envId)).toBeNull();
    expect(readSapActiveThreadId(envId)).toBeNull();
  });
});

describe("SAP ADE availability, auth refresh, and environment selection", () => {
  it("rejects 200 OK HTML SPA fallback responses and accepts real SAP health JSON", async () => {
    const htmlFallback = new Response("<!doctype html><html><body>T3 Code</body></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    expect(await isSapAdeHealthResponse(htmlFallback)).toBe(false);

    const genericJson = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    expect(await isSapAdeHealthResponse(genericJson)).toBe(false);

    const realHealth = new Response(JSON.stringify({ ok: true, enabled: true, version: "0.5.0" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    expect(await isSapAdeHealthResponse(realHealth)).toBe(true);
    expect(await isSapAdeHealthResponse(new Response(null, { status: 404 }))).toBe(false);
  });

  effectIt.effect(
    "resolves renewed DPoP access tokens via RemoteEnvironmentAuthorization instead of stale prepared tokens",
    () =>
      Effect.gen(function* () {
        const envId = EnvironmentId.make("env-sap-dpop");
        const directCalls: Array<string | undefined> = [];
        const signerCalls: Array<{
          readonly method: string;
          readonly url: string;
          readonly accessToken?: string | undefined;
        }> = [];
        const directConnection = {
          connectionId: "conn-1",
          environmentId: envId,
          httpBaseUrl: "http://127.0.0.1:3774",
          wsBaseUrl: "ws://127.0.0.1:3774",
        };

        const remote: NonNullable<Parameters<typeof resolveSapAuthHeaders>[1]> = {
          authorizeDirectDpopHttp: (_connection, rejectedAccessToken) => {
            directCalls.push(rejectedAccessToken);
            return Effect.succeed({
              _tag: "Dpop" as const,
              accessToken: rejectedAccessToken ? "reissued-token" : "renewed-token",
              expiresAtEpochMs: 1_700_003_600_000,
              directConnection,
            });
          },
          authorizeDpopHttp: () => Effect.die("Expected a direct connection"),
        };
        const layer = Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
          thumbprint: Effect.succeed("thumbprint-1"),
          createProof: (input) => {
            signerCalls.push(input);
            return Effect.succeed(`proof-for-${input.accessToken ?? "none"}`);
          },
        });

        const prepared = {
          environmentId: envId,
          httpBaseUrl: "http://127.0.0.1:3774",
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: "expired-initial-token",
            expiresAtEpochMs: 1_700_000_000_000,
            directConnection,
          },
        } as unknown as Parameters<typeof resolveSapAuthHeaders>[0]["prepared"];

        const first = yield* resolveSapAuthHeaders(
          {
            prepared,
            method: "POST",
            url: "http://127.0.0.1:3774/api/sap-ade/rpc/sap.settings",
          },
          remote,
        ).pipe(Effect.provide(layer));
        expect(first).toEqual({
          Authorization: "DPoP renewed-token",
          DPoP: "proof-for-renewed-token",
        });

        const retried = yield* resolveSapAuthHeaders(
          {
            prepared,
            method: "POST",
            url: "http://127.0.0.1:3774/api/sap-ade/rpc/sap.settings",
            rejectedAccessToken: "renewed-token",
          },
          remote,
        ).pipe(Effect.provide(layer));
        expect(retried).toEqual({
          Authorization: "DPoP reissued-token",
          DPoP: "proof-for-reissued-token",
        });
        expect(directCalls).toEqual([undefined, "renewed-token"]);
        expect(signerCalls.map((call) => call.accessToken)).toEqual([
          "renewed-token",
          "reissued-token",
        ]);
      }),
  );

  it("prefers the local SAP-enabled service over non-SAP remote environments when primaryEnvironmentId is null", () => {
    const phoenix = EnvironmentId.make("env-phoenix");
    const localService = EnvironmentId.make("env-local-sap");
    const remoteSap = EnvironmentId.make("env-remote-sap");

    expect(
      selectSapEnvironment({
        explicitEnvironmentId: null,
        preferredEnvironmentIds: [localService, phoenix],
        availabilityByEnvironmentId: new Map([
          [phoenix, "disabled"],
          [localService, "enabled"],
        ]),
      }),
    ).toEqual({
      environmentId: localService,
      availability: "enabled",
      enabledEnvironmentIds: [localService],
    });

    expect(
      selectSapEnvironment({
        explicitEnvironmentId: phoenix,
        preferredEnvironmentIds: [localService, phoenix],
        availabilityByEnvironmentId: new Map([
          [phoenix, "disabled"],
          [localService, "enabled"],
        ]),
      }),
    ).toEqual({
      environmentId: localService,
      availability: "enabled",
      enabledEnvironmentIds: [localService],
    });

    expect(
      selectSapEnvironment({
        explicitEnvironmentId: remoteSap,
        preferredEnvironmentIds: [localService, remoteSap],
        availabilityByEnvironmentId: new Map([
          [localService, "enabled"],
          [remoteSap, "enabled"],
        ]),
      }),
    ).toEqual({
      environmentId: remoteSap,
      availability: "enabled",
      enabledEnvironmentIds: [remoteSap, localService],
    });

    expect(
      selectSapEnvironment({
        explicitEnvironmentId: phoenix,
        preferredEnvironmentIds: [localService, phoenix],
        availabilityByEnvironmentId: new Map([
          [phoenix, "disabled"],
          [localService, "checking"],
        ]),
      }),
    ).toEqual({
      environmentId: phoenix,
      availability: "checking",
      enabledEnvironmentIds: [],
    });
  });

  effectIt.effect(
    "rebases URL and signs DPoP proof against rotated RelayConnectionTarget httpBaseUrl in a single authorizeDpopHttp call",
    () =>
      Effect.gen(function* () {
        const authorizeCalls: Array<string | undefined> = [];
        const signerCalls: Array<{ readonly url: string; readonly accessToken: string }> = [];
        const remote: NonNullable<Parameters<typeof resolveSapAuthRequest>[1]> = {
          authorizeDirectDpopHttp: () => Effect.die("unexpected direct call"),
          authorizeDpopHttp: (input) => {
            authorizeCalls.push(input.rejectedAccessToken);
            return Effect.succeed({
              environmentId: EnvironmentId.make("env-relay-sap"),
              label: "Relay SAP",
              httpBaseUrl: "https://relay-rotated.example",
              httpAuthorization: {
                _tag: "Dpop" as const,
                accessToken: input.rejectedAccessToken ? "reissued-relay-token" : "relay-token",
                expiresAtEpochMs: 1_700_000_000_000,
              },
            });
          },
        };
        const signerLayer = Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
          createProof: (input: { readonly url: string; readonly accessToken: string }) => {
            signerCalls.push({ url: input.url, accessToken: input.accessToken });
            return Effect.succeed(`proof-for-${input.accessToken}`);
          },
        } as unknown as ManagedRelay.ManagedRelayDpopSigner["Service"]);
        const prepared = {
          environmentId: EnvironmentId.make("env-relay-sap"),
          label: "Relay SAP",
          target: { _tag: "RelayConnectionTarget" as const },
          httpBaseUrl: "https://relay-old.example",
          httpAuthorization: {
            _tag: "Dpop" as const,
            accessToken: "stale-relay-token",
            expiresAtEpochMs: 1_700_000_000_000,
          },
        } as unknown as Parameters<typeof resolveSapAuthRequest>[0]["prepared"];

        const resolved = yield* resolveSapAuthRequest(
          {
            prepared,
            method: "GET",
            url: "https://relay-old.example/api/sap-ade/health",
          },
          remote,
        ).pipe(Effect.provide(signerLayer));

        expect(resolved).toEqual({
          url: "https://relay-rotated.example/api/sap-ade/health",
          httpBaseUrl: "https://relay-rotated.example",
          headers: {
            Authorization: "DPoP relay-token",
            DPoP: "proof-for-relay-token",
          },
        });
        expect(authorizeCalls).toEqual([undefined]);
        expect(signerCalls).toEqual([
          {
            url: "https://relay-rotated.example/api/sap-ade/health",
            accessToken: "relay-token",
          },
        ]);

        signerCalls.length = 0;
        const headersOnly = yield* resolveSapAuthHeaders(
          {
            prepared,
            method: "GET",
            url: "https://relay-old.example/api/sap-ade/prs",
          },
          remote,
        ).pipe(Effect.provide(signerLayer));

        expect(headersOnly).toEqual({
          Authorization: "DPoP relay-token",
          DPoP: "proof-for-relay-token",
        });
        expect(signerCalls).toEqual([
          {
            url: "https://relay-old.example/api/sap-ade/prs",
            accessToken: "relay-token",
          },
        ]);

        const partialPrefix = yield* resolveSapAuthRequest(
          {
            prepared,
            method: "GET",
            url: "https://relay-old.example:8443/api/sap-ade/health",
          },
          remote,
        ).pipe(Effect.provide(signerLayer));

        expect(partialPrefix.url).toBe("https://relay-old.example:8443/api/sap-ade/health");
      }),
  );
});
