// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type { EditorHostPort, OpenSapViewInput } from "@sap-ade/core/ports";

import type { SapAdePushTopic } from "../protocol.ts";

export interface SapAdeOpenViewRecord {
  readonly workspaceId: string;
  readonly viewKind: OpenSapViewInput["viewKind"];
  readonly viewId?: string | undefined;
  readonly snapshotPath: string;
  readonly contentBytes: number;
  /** SHA-256 of the canonical on-disk snapshot, the same digest the core scored. */
  readonly contentDigest: string;
}

export interface SapAdeEditorHostOptions {
  readonly publish: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void;
  readonly readFile?: ((snapshotPath: string) => Uint8Array) | undefined;
}

export interface SapAdeEditorHost extends EditorHostPort {
  readonly viewRecords: ReadonlyMap<string, SapAdeOpenViewRecord>;
}

const recordKey = (workspaceId: string, input: OpenSapViewInput): string =>
  `${workspaceId}:${input.viewId ?? input.token ?? input.snapshotPath}`;

/** Opens files through the host UI and forwards SAP views with their snapshot provenance. */
export function createSapAdeEditorHostPort(options: SapAdeEditorHostOptions): SapAdeEditorHost {
  const viewRecords = new Map<string, SapAdeOpenViewRecord>();
  const readFile =
    options.readFile ?? ((snapshotPath: string) => NodeFS.readFileSync(snapshotPath));

  return {
    viewRecords,
    async openLocalFile(workspaceId, relativePath) {
      options.publish("sap.openLocalFile", { workspaceId, relativePath });
      return { opened: true };
    },
    async openSapView(input: OpenSapViewInput) {
      try {
        const bytes = readFile(input.snapshotPath);
        const contentDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        const record: SapAdeOpenViewRecord = {
          workspaceId: input.workspaceId,
          viewKind: input.viewKind,
          viewId: input.viewId,
          snapshotPath: input.snapshotPath,
          contentBytes: bytes.byteLength,
          contentDigest,
        };
        viewRecords.set(recordKey(input.workspaceId, input), record);
        options.publish("sap.view.opened", {
          workspaceId: input.workspaceId,
          viewKind: input.viewKind,
          viewId: input.viewId ?? null,
          token: input.token ?? null,
          snapshotPath: input.snapshotPath,
          document: input.document ?? null,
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
