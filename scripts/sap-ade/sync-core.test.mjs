import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const SCRIPT_PATH = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "sync-core.mjs",
);

const runSync = (args) =>
  NodeChildProcess.spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
  });

NodeTest.test(
  "sync-core.mjs mirrors bin/ and src/*.d.{ts,mts} only and removes legacy vendor/",
  () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-core-"));
    try {
      const source = NodePath.join(tmp, "source-core");
      const dest = NodePath.join(tmp, "dest-core");

      NodeFS.mkdirSync(NodePath.join(source, "src", "ui-models"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(source, "bin", "linux-x64"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "ports.d.ts"),
        "export interface DemoPort {\n  readonly id: string\n  readonly kind?: 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'j' | string\n}\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "index.d.mts"),
        "export type {\n  DemoPort\n} from './ports.js'\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "ui-models", "index.mjs"),
        "export const ignored = true\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "bin", "linux-x64", "sap-ade-sidecar"),
        "binary-v1",
        { mode: 0o755 },
      );

      NodeFS.mkdirSync(NodePath.join(dest, "vendor"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dest, "vendor", "stale.mjs"), "export default 1;\n");
      NodeFS.mkdirSync(NodePath.join(dest, "bin"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dest, "bin", ".gitkeep"), "");

      const preCheck = runSync(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(preCheck.status, 1);
      NodeAssert.match(preCheck.stderr, /vendor\/stale\.mjs/);

      const synced = runSync(["--source", source, "--dest", dest]);
      NodeAssert.equal(synced.status, 0, synced.stderr);

      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dest, "vendor")), false);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dest, "bin", ".gitkeep")), true);
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "bin", "linux-x64", "sap-ade-sidecar"), "utf8"),
        "binary-v1",
      );
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dest, "src", "contracts", "ports.d.ts")),
        true,
      );
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dest, "src", "contracts", "index.d.mts")),
        true,
      );
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dest, "src", "contracts", "ui-models")),
        false,
      );

      const postCheck = runSync(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(postCheck.status, 0, postCheck.stderr);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
