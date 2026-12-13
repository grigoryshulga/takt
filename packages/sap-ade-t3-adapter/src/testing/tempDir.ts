// oxlint-disable effecttsgo/node-builtin-import -- Tests own a real directory and clean it up.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/** Tests write under the home cache; a small tmpfs can exhaust its quota mid-run. */
const baseDirectory = NodePath.join(NodeOS.homedir(), ".cache", "sap-ade-tests");

export const makeTestTempDir = (prefix: string): string => {
  NodeFS.mkdirSync(baseDirectory, { recursive: true, mode: 0o700 });
  return NodeFS.mkdtempSync(NodePath.join(baseDirectory, prefix));
};
