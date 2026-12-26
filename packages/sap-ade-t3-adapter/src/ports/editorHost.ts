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
  readonly contentDigest: string;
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

const parseDiff = (rawText: string): Record<string, unknown> | null => {
  const sep = /\r?\n\r?\n/.exec(rawText);
  if (sep?.index === undefined) return null;
  try {
    const meta: unknown = JSON.parse(rawText.slice(0, sep.index));
    return typeof meta === "object" && meta !== null
      ? {
          ...(meta as Record<string, unknown>),
          patch: rawText.slice(sep.index + sep[0].length),
          rawText,
        }
      : null;
  } catch {
    return null;
  }
};

export function createSapAdeEditorHostPort(options: SapAdeEditorHostOptions): SapAdeEditorHost {
  const viewRecords = new Map<string, SapAdeOpenViewRecord>();
  const touched = new Map<string, number>();
  const maxRecords = Math.max(1, options.maxRecords ?? 50);
  const maxAgeMs = Math.max(0, options.maxRecordAgeMs ?? 30 * 60 * 1000);
  const now = options.now ?? (() => Date.now()); // oxlint-disable-line effecttsgo/global-date -- view token TTL clock
  const readFile = options.readFile ?? ((p: string) => NodeFS.readFileSync(p));

  const del = (k: string) => {
    viewRecords.delete(k);
    touched.delete(k);
  };
  const prune = (ts: number) => {
    if (maxAgeMs > 0) for (const [k, t] of touched) if (ts - t > maxAgeMs) del(k);
  };
  const touch = (k: string, rec: SapAdeOpenViewRecord, ts: number) => {
    del(k);
    viewRecords.set(k, rec);
    touched.set(k, ts);
  };

  return {
    viewRecords,
    clearWorkspace(workspaceId) {
      let n = 0;
      for (const [k, r] of viewRecords)
        if (r.workspaceId === workspaceId) {
          del(k);
          n += 1;
        }
      return n;
    },
    findView(workspaceId, ref) {
      const ts = now();
      prune(ts);
      for (const [k, r] of viewRecords) {
        if (
          r.workspaceId === workspaceId &&
          (r.token === ref || r.viewId === ref || r.snapshotPath === ref)
        ) {
          touch(k, r, ts);
          return r;
        }
      }
      return undefined;
    },
    async openLocalFile(workspaceId, relativePath) {
      options.publish("sap.openLocalFile", { workspaceId, relativePath });
      return { opened: true };
    },
    async openSapView(input) {
      try {
        let p = input.snapshotPath;
        if (!NodePath.isAbsolute(p) && options.resolveWorkspacePath) {
          const root = await options.resolveWorkspacePath(input.workspaceId);
          if (!root) return { opened: false };
          const absRoot = NodePath.resolve(root);
          const cand = NodePath.resolve(absRoot, p);
          const rel = NodePath.relative(absRoot, cand);
          if (rel.startsWith("..") || NodePath.isAbsolute(rel)) return { opened: false };
          p = cand;
        }
        const bytes = readFile(p);
        const contentDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        const rawText = new TextDecoder().decode(bytes);
        const diffDoc = input.viewKind === "diff" ? parseDiff(rawText) : null;
        let jsonDoc: unknown = null;
        if (
          input.document === undefined &&
          (input.viewKind === "inspector" ||
            input.viewKind === "table" ||
            input.viewKind === "history")
        ) {
          try {
            const parsed: unknown = JSON.parse(rawText);
            if (typeof parsed === "object" && parsed !== null) jsonDoc = parsed;
          } catch {}
        }
        const token =
          input.token ?? (typeof diffDoc?.token === "string" ? diffDoc.token : undefined);
        const document =
          input.document ??
          diffDoc ??
          jsonDoc ??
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
        const ts = now();
        prune(ts);
        touch(
          `${input.workspaceId}:${input.viewId ?? input.token ?? input.snapshotPath}`,
          record,
          ts,
        );
        while (viewRecords.size > maxRecords) {
          const oldest = viewRecords.keys().next().value;
          if (oldest === undefined) break;
          del(oldest);
        }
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
