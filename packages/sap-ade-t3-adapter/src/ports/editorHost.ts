// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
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
}

export interface SapAdeEditorHost extends EditorHostPort {
  readonly viewRecords: ReadonlyMap<string, SapAdeOpenViewRecord>;
  findView(workspaceId: string, reference: string): SapAdeOpenViewRecord | undefined;
}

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
  const readFile =
    options.readFile ?? ((snapshotPath: string) => NodeFS.readFileSync(snapshotPath));

  return {
    viewRecords,
    findView(workspaceId, reference) {
      for (const record of viewRecords.values()) {
        if (record.workspaceId !== workspaceId) continue;
        if (
          record.token === reference ||
          record.viewId === reference ||
          record.snapshotPath === reference
        ) {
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
          (input.viewKind === "inspector" || input.viewKind === "table")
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
        viewRecords.set(recordKey(input.workspaceId, input), record);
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
