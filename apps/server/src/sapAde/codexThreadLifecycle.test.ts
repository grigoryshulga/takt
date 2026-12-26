import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import {
  attachLoadMeta,
  mergeLoadMeta,
  readLoadMeta,
  recoverMissingMcpServer,
  reloadIfStale,
  shouldReloadOnResume,
  shouldSkipCodexMcpApp,
  skipMissingMcpServer,
  type CodexLoadedThreadConfig,
} from "./codexThreadLifecycle.ts";

describe("codexThreadLifecycle", () => {
  it("attaches, reads, and merges load metadata without mutating config objects", () => {
    const cfg = {};
    attachLoadMeta(
      { config: cfg },
      { tools: { fingerprint: "fp1" } } as never,
      { cwd: "/w", env: {} } as never,
    );
    const meta = readLoadMeta(cfg);
    expect(meta).toMatchObject({ hasRuntimePolicy: true, cwd: "/w", mcpFingerprint: "fp1" });

    const pinned: CodexLoadedThreadConfig = {
      ...meta,
      servers: new Set(["sap"]),
      backgroundCompaction: false,
      hasT3Mcp: true,
    };
    expect(
      mergeLoadMeta(pinned, {
        hasRuntimePolicy: false,
        cwd: "/other",
        envKey: undefined,
        mcpFingerprint: "fp2",
      }),
    ).toMatchObject({ cwd: "/w", mcpFingerprint: "fp1" });
    expect(shouldReloadOnResume(pinned, { ...meta, mcpFingerprint: "fp2" }, true, false)).toBe(
      true,
    );
    expect(shouldReloadOnResume(pinned, meta, true, false)).toBe(false);
    expect(shouldReloadOnResume(pinned, meta, true, true)).toBe(true);
  });

  it.effect("unsubscribes stale loaded threads and short-circuits missing MCP servers", () =>
    Effect.gen(function* () {
      const loaded = new Map<string, CodexLoadedThreadConfig>([
        [
          "t1",
          {
            hasRuntimePolicy: false,
            mcpFingerprint: "old",
            servers: new Set(),
            backgroundCompaction: false,
            hasT3Mcp: false,
          },
        ],
      ]);
      const unsubscribed: Array<string> = [];
      yield* reloadIfStale(loaded, {
        nativeThreadId: "t1",
        mcpSession: { tools: { fingerprint: "new" } } as never,
        asyncCompaction: false,
        unsubscribe: (id) =>
          Effect.sync(() => {
            unsubscribed.push(id);
          }),
      });
      expect(unsubscribed).toEqual(["t1"]);
      expect(loaded.has("t1")).toBe(false);

      const fallback = yield* Effect.succeed([undefined, { all: ["other"] }] as const).pipe(
        skipMissingMcpServer({ serverName: "sap-ade", onMissingServer: "skipped" }),
        Effect.as("loaded"),
        recoverMissingMcpServer({ serverName: "sap-ade", onMissingServer: "skipped" }),
      );
      expect(fallback).toBe("skipped");
      expect(shouldSkipCodexMcpApp({ arguments: { suppressWidget: true } })).toBe(true);
    }),
  );
});
