// oxlint-disable effecttsgo/node-builtin-import -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "../testing/tempDir.ts";

import { createSapAdeSqliteStorage } from "./storageSqlite.ts";
import type { SapAdeSqliteStorage } from "./storageSqlite.ts";

const tempDirs: string[] = [];
const openStores: SapAdeSqliteStorage[] = [];

const makeStore = (): SapAdeSqliteStorage => {
  const directory = makeTestTempDir("sap-ade-sqlite-");
  tempDirs.push(directory);
  const store = createSapAdeSqliteStorage({
    dbPath: NodePath.join(directory, "nested", "state.sqlite"),
  });
  openStores.push(store);
  return store;
};

afterEach(() => {
  for (const store of openStores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE SQLite storage port", () => {
  it("round-trips JSON values and lists keys in order", async () => {
    const store = makeStore();
    await store.set("b", { nested: [1, 2, 3] });
    await store.set("a", "text");
    await store.set("b", { replaced: true });
    expect(await store.get("a")).toBe("text");
    expect(await store.get("b")).toEqual({ replaced: true });
    expect(await store.get("missing")).toBeUndefined();
    expect(await store.keys()).toEqual(["a", "b"]);
  });

  it("deletes keys and reports whether a row changed", async () => {
    const store = makeStore();
    await store.set("key", 1);
    expect(await store.delete?.("key")).toBe(true);
    expect(await store.delete?.("key")).toBe(false);
    expect(await store.get("key")).toBeUndefined();
  });

  it("creates a WAL database with private modes", () => {
    const store = makeStore();
    const journal = store.database.prepare("PRAGMA journal_mode").get() as {
      journal_mode?: string;
    };
    expect(journal.journal_mode).toBe("wal");
    expect(store.database.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 1 });
    if (NodePath.sep !== "\\") {
      expect(NodeFS.statSync(store.dbPath).mode & 0o777).toBe(0o600);
      expect(NodeFS.statSync(NodePath.dirname(store.dbPath)).mode & 0o777).toBe(0o700);
    }
  });

  it("keeps the STRICT schema declaration", () => {
    const store = makeStore();
    const schema = store.database
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sap_ade_kv'")
      .get() as { sql?: string };
    expect(schema.sql).toContain("STRICT");
  });
});
