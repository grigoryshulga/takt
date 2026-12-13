// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { EditorHostPort, OpenSapViewInput } from "@sap-ade/core/ports";

import type { SapAdePushTopic } from "../protocol.ts";

export interface SapAdeOpenViewRecord {
  readonly workspaceId: string;
  readonly viewKind: OpenSapViewInput["viewKind"];
  readonly viewId?: string | undefined;
  readonly token?: string | undefined;
  readonly snapshotPath: string;
  readonly contentBytes: number;
  /** SHA-256 of the canonical on-disk snapshot, the same digest the core scored. */
  readonly contentDigest: string;
  /** UTF-8 snapshot text, needed to compute the browser-side rendered digest. */
  readonly rawText: string;
  readonly document: unknown;
}

export interface SapAdeEditorHostOptions {
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly readFile?: ((snapshotPath: string) => Uint8Array) | undefined;
  readonly resolveWorkspacePath?:
    | ((workspaceId: string) => Promise<string | undefined> | string | undefined)
    | undefined;
  readonly maxRecords?: number | undefined;
  readonly maxRecordAgeMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface SapAdeEditorHost extends EditorHostPort {
  readonly viewRecords: ReadonlyMap<string, SapAdeOpenViewRecord>;
  findView(workspaceId: string, reference: string): SapAdeOpenViewRecord | undefined;
  clearWorkspace(workspaceId: string): number;
}

const DEFAULT_MAX_VIEW_RECORDS = 50;
const DEFAULT_MAX_VIEW_RECORD_AGE_MS = 30 * 60 * 1000;

const recordKey = (workspaceId: string, input: OpenSapViewInput): string =>
  `${workspaceId}:${input.viewId ?? input.token ?? input.snapshotPath}`;

/** Parses the `.sap-review.diff` header + patch format into the UI's `DiffSnapshotPayload`. */
const parseDiffSnapshot = (rawText: string): Record<string, unknown> | null => {
  const separator = /\r?\n\r?\n/.exec(rawText);
  if (separator?.index === undefined) return null;
  try {
    const metadata: unknown = JSON.parse(rawText.slice(0, separator.index));
    if (typeof metadata !== "object" || metadata === null) return null;
    return {
      ...(metadata as Record<string, unknown>),
      patch: rawText.slice(separator.index + separator[0].length),
      rawText,
    };
  } catch {
    return null;
  }
};

/** Parses a JSON view snapshot (`inspector` or `table`) when the core omits `document`. */
const parseJsonSnapshot = (rawText: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(rawText);
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
};

/** Opens files through the host UI and forwards SAP views with their snapshot provenance. */
export function createSapAdeEditorHostPort(options: SapAdeEditorHostOptions): SapAdeEditorHost {
  const viewRecords = new Map<string, SapAdeOpenViewRecord>();
  const lastAccessedAt = new Map<string, number>();
  const maxRecords = Math.max(1, options.maxRecords ?? DEFAULT_MAX_VIEW_RECORDS);
  const maxRecordAgeMs = Math.max(0, options.maxRecordAgeMs ?? DEFAULT_MAX_VIEW_RECORD_AGE_MS);
  const now =
    options.now ??
    (() => {
      // oxlint-disable-next-line effecttsgo/global-date -- Editor host port is a plain Node boundary managing TTL eviction.
      return Date.now();
    });
  const readFile =
    options.readFile ?? ((snapshotPath: string) => NodeFS.readFileSync(snapshotPath));

  const deleteKey = (key: string): void => {
    viewRecords.delete(key);
    lastAccessedAt.delete(key);
  };

  const pruneExpired = (currentMs: number): void => {
    if (maxRecordAgeMs <= 0) return;
    for (const [key, touchedAt] of lastAccessedAt) {
      if (currentMs - touchedAt > maxRecordAgeMs) {
        deleteKey(key);
      }
    }
  };

  const evictOverflow = (): void => {
    while (viewRecords.size > maxRecords) {
      const oldestKey = viewRecords.keys().next().value;
      if (oldestKey === undefined) break;
      deleteKey(oldestKey);
    }
  };

  const touchRecord = (key: string, record: SapAdeOpenViewRecord, currentMs: number): void => {
    viewRecords.delete(key);
    viewRecords.set(key, record);
    lastAccessedAt.delete(key);
    lastAccessedAt.set(key, currentMs);
  };

  return {
    viewRecords,
    clearWorkspace(workspaceId) {
      let removed = 0;
      for (const [key, record] of viewRecords) {
        if (record.workspaceId === workspaceId) {
          deleteKey(key);
          removed += 1;
        }
      }
      return removed;
    },
    findView(workspaceId, reference) {
      const currentMs = now();
      pruneExpired(currentMs);
      for (const [key, record] of viewRecords) {
        if (record.workspaceId !== workspaceId) continue;
        if (
          record.token === reference ||
          record.viewId === reference ||
          record.snapshotPath === reference
        ) {
          touchRecord(key, record, currentMs);
          return record;
        }
      }
      return undefined;
    },
    async openLocalFile(workspaceId, relativePath) {
      options.publish("sap.openLocalFile", { workspaceId, relativePath });
      return { opened: true };
    },
    async openSapView(input: OpenSapViewInput) {
      try {
        let resolvedSnapshotPath = input.snapshotPath;
        if (!NodePath.isAbsolute(resolvedSnapshotPath) && options.resolveWorkspacePath) {
          const workspaceRoot = await options.resolveWorkspacePath(input.workspaceId);
          if (!workspaceRoot) return { opened: false };
          const root = NodePath.resolve(workspaceRoot);
          const candidate = NodePath.resolve(root, resolvedSnapshotPath);
          const rel = NodePath.relative(root, candidate);
          if (rel.startsWith("..") || NodePath.isAbsolute(rel)) return { opened: false };
          resolvedSnapshotPath = candidate;
        }
        const bytes = readFile(resolvedSnapshotPath);
        const contentDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        const rawText = new TextDecoder().decode(bytes);
        const diffDocument = input.viewKind === "diff" ? parseDiffSnapshot(rawText) : null;
        const jsonDocument =
          input.document === undefined &&
          (input.viewKind === "inspector" ||
            input.viewKind === "table" ||
            input.viewKind === "history")
            ? parseJsonSnapshot(rawText)
            : null;
        const token =
          input.token ?? (typeof diffDocument?.token === "string" ? diffDocument.token : undefined);
        const document =
          input.document ??
          diffDocument ??
          jsonDocument ??
          (input.viewKind === "diff" ? { rawText, viewKind: "diff" } : null);
        const record: SapAdeOpenViewRecord = {
          workspaceId: input.workspaceId,
          viewKind: input.viewKind,
          viewId: input.viewId,
          token,
          snapshotPath: input.snapshotPath,
          contentBytes: bytes.byteLength,
          contentDigest,
          rawText,
          document,
        };
        const currentMs = now();
        pruneExpired(currentMs);
        touchRecord(recordKey(input.workspaceId, input), record, currentMs);
        evictOverflow();
        options.publish("sap.view.opened", {
          workspaceId: input.workspaceId,
          viewKind: input.viewKind,
          viewId: input.viewId ?? token ?? "",
          token: token ?? null,
          snapshotPath: input.snapshotPath,
          document,
          rawText,
          contentBytes: record.contentBytes,
          contentDigest,
        });
        return { opened: true };
      } catch {
        return { opened: false };
      }
    },
  };
}
