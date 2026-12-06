// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { StoragePort } from "@sap-ade/core/ports";

export interface SapAdeSqliteStorage extends StoragePort {
  readonly dbPath: string;
  readonly database: NodeSqlite.DatabaseSync;
  close(): void;
}

export interface SapAdeSqliteStorageOptions {
  readonly dbPath: string;
}

const PRAGMAS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "PRAGMA busy_timeout = 5000",
  "PRAGMA foreign_keys = ON",
];

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS sap_ade_kv (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`;

const ensurePrivateDirectory = (dbPath: string): void => {
  const directory = NodePath.dirname(dbPath);
  NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(directory, 0o700);
  } catch {
    // A shared parent may refuse chmod; the file modes below are the hard guarantee.
  }
};

const tightenFile = (dbPath: string): void => {
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      NodeFS.chmodSync(candidate, 0o600);
    } catch {
      // WAL and SHM files appear only after the first write.
    }
  }
};

/**
 * One WAL database per T3 Code server home, so every worktree sees the same operation journal
 * and recovery records. Node's built-in SQLite keeps the package free of native addons.
 */
export function createSapAdeSqliteStorage(
  options: SapAdeSqliteStorageOptions,
): SapAdeSqliteStorage {
  const dbPath = NodePath.resolve(options.dbPath);
  ensurePrivateDirectory(dbPath);
  const database = new NodeSqlite.DatabaseSync(dbPath);
  tightenFile(dbPath);

  for (const pragma of PRAGMAS) database.exec(pragma);
  database.exec(CREATE_TABLE);

  const select = database.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
  const upsert = database.prepare(
    "INSERT INTO sap_ade_kv (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
  );
  const remove = database.prepare("DELETE FROM sap_ade_kv WHERE key = ?");
  const listKeys = database.prepare("SELECT key FROM sap_ade_kv ORDER BY key ASC");

  return {
    dbPath,
    database,
    get<T = unknown>(key: string): Promise<T | undefined> {
      const row = select.get(key) as { value_json?: string } | undefined;
      if (row?.value_json === undefined) return Promise.resolve(undefined);
      try {
        return Promise.resolve(JSON.parse(row.value_json) as T);
      } catch {
        return Promise.resolve(undefined);
      }
    },
    set<T = unknown>(key: string, value: T): Promise<void> {
      // @effect-diagnostics-next-line globalDate:off -- SQLite rows record wall-clock write time for recovery ordering.
      upsert.run(key, JSON.stringify(value) ?? "null", Date.now());
      tightenFile(dbPath);
      return Promise.resolve();
    },
    delete(key: string): Promise<boolean> {
      const result = remove.run(key);
      return Promise.resolve(Number(result.changes) > 0);
    },
    keys(): Promise<string[]> {
      const rows = listKeys.all() as Array<{ key: string }>;
      return Promise.resolve(rows.map((row) => row.key));
    },
    close(): void {
      database.close();
    },
  };
}
