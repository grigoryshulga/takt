// oxlint-disable effecttsgo/node-builtin-import -- temp snapshot files in editor host port tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createSapAdeEditorHostPort } from "./editorHost.ts";
import { makeTestTempDir } from "../testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-editor-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("editorHost", () => {
  it("opens diff views with SHA-256 provenance, blocks path traversal, and evicts expired records", async () => {
    const dir = tmpDir();
    const diffPath = NodePath.join(dir, "rev.sap-review.diff");
    NodeFS.writeFileSync(diffPath, '{"token":"tok-1"}\n\n+WRITE / \'hi\'.', "utf8");
    const published: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    let clock = 1_000;
    const editor = createSapAdeEditorHostPort({
      publish: (topic, payload) => published.push({ topic, payload }),
      resolveWorkspacePath: () => dir,
      maxRecordAgeMs: 100,
      now: () => clock,
    });

    expect(
      await editor.openSapView({
        workspaceId: "ws1",
        viewKind: "diff",
        snapshotPath: "../escape.diff",
      }),
    ).toEqual({ opened: false });
    expect(
      await editor.openSapView({
        workspaceId: "ws1",
        viewKind: "diff",
        snapshotPath: "rev.sap-review.diff",
      }),
    ).toEqual({ opened: true });
    expect(published[0]?.topic).toBe("sap.view.opened");
    expect(editor.findView("ws1", "tok-1")?.contentDigest).toHaveLength(64);

    clock = 1_200;
    expect(editor.findView("ws1", "tok-1")).toBeUndefined();
    await editor.openLocalFile("ws1", "src/zcl.abap");
    expect(published.at(-1)?.topic).toBe("sap.openLocalFile");
  });
});
