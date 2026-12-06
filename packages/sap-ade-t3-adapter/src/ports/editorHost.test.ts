// @effect-diagnostics nodeBuiltinImport:off -- The test computes the same SHA-256 the port does.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";

import { createSapAdeEditorHostPort } from "./editorHost.ts";
import type { SapAdePushTopic } from "../protocol.ts";

describe("SAP ADE editor host port", () => {
  it("publishes SAP views with the snapshot digest and bytes", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const bytes = new TextEncoder().encode("BEGIN METHOD.\nENDMETHOD.");
    const expectedDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
      readFile: () => bytes,
    });
    const result = await port.openSapView({
      workspaceId: "wt-1",
      viewKind: "diff",
      viewId: "view-1",
      snapshotPath: "/tmp/snapshot.sap-diff.json",
      document: { before: "a", after: "b" },
    });
    expect(result).toEqual({ opened: true });
    expect(events[0]?.[0]).toBe("sap.view.opened");
    expect(events[0]?.[1]).toMatchObject({
      workspaceId: "wt-1",
      viewKind: "diff",
      contentBytes: bytes.byteLength,
      contentDigest: expectedDigest,
    });
    expect(port.viewRecords.get("wt-1:view-1")?.contentDigest).toBe(expectedDigest);
  });

  it("reports a closed view when the snapshot cannot be read", async () => {
    const port = createSapAdeEditorHostPort({
      publish: () => undefined,
      readFile: () => {
        throw new Error("missing");
      },
    });
    expect(
      await port.openSapView({
        workspaceId: "wt-1",
        viewKind: "inspector",
        snapshotPath: "/missing",
      }),
    ).toEqual({ opened: false });
  });

  it("publishes local file opens", async () => {
    const events: Array<[SapAdePushTopic, Record<string, unknown>]> = [];
    const port = createSapAdeEditorHostPort({
      publish: (topic, payload) => events.push([topic, payload]),
    });
    expect(await port.openLocalFile("wt-1", "src/zcl_test.clas.abap")).toEqual({ opened: true });
    expect(events[0]).toEqual([
      "sap.openLocalFile",
      { workspaceId: "wt-1", relativePath: "src/zcl_test.clas.abap" },
    ]);
  });
});
