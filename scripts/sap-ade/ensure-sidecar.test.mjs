import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";

import {
  hasGoInPath,
  isBuildMetaFresh,
  main as ensureSidecarMain,
  parseEnsureArgs,
  readBuildMeta,
} from "./ensure-sidecar.mjs";

const withTempDir = async (prefix, fn) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  try {
    await fn(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

const runInProcess = async (args, env = {}) => {
  let stdout = "";
  let stderr = "";
  const status = await ensureSidecarMain(
    args,
    { ...NodeProcess.env, ...env },
    {
      stdout: {
        write(chunk) {
          stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
      stderr: {
        write(chunk) {
          stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          return true;
        },
      },
    },
  );
  return { status, stdout, stderr };
};

const createFakeCore = (
  root,
  { version = "2.1.0", goSource = "package main\nfunc main() {}\n" } = {},
) => {
  const coreDir = NodePath.join(root, "core");
  const sidecarDir = NodePath.join(coreDir, "sidecar");
  const scriptsDir = NodePath.join(coreDir, "scripts");
  const fakeBinDir = NodePath.join(root, "fake-path");
  const buildLogPath = NodePath.join(root, "build-invocations.log");

  NodeFS.mkdirSync(NodePath.join(sidecarDir, "cmd/sap-ade-sidecar"), { recursive: true });
  NodeFS.mkdirSync(scriptsDir, { recursive: true });
  NodeFS.mkdirSync(fakeBinDir, { recursive: true });

  NodeFS.writeFileSync(
    NodePath.join(coreDir, "package.json"),
    `${JSON.stringify({ name: "@sap-ade/core", version }, null, 2)}\n`,
  );
  NodeFS.writeFileSync(
    NodePath.join(sidecarDir, "go.mod"),
    "module example.com/sidecar\n\ngo 1.24\n",
  );
  NodeFS.writeFileSync(NodePath.join(sidecarDir, "cmd/sap-ade-sidecar/main.go"), goSource);

  const fakeGoName = NodeProcess.platform === "win32" ? "go.exe" : "go";
  NodeFS.writeFileSync(NodePath.join(fakeBinDir, fakeGoName), "#!/bin/sh\necho go1.24\n", {
    mode: 0o755,
  });

  const buildScript = `
import * as FS from "node:fs";
import * as Path from "node:path";
const args = process.argv.slice(2);
const get = (flag) => args[args.indexOf(flag) + 1];
const target = get("--target");
const version = get("--version");
const outDir = get("--out-dir");
const exe = target.startsWith("win32-") ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
const dest = Path.join(outDir, target, exe);
FS.mkdirSync(Path.dirname(dest), { recursive: true });
FS.writeFileSync(dest, \`#!/bin/sh\\necho "sap-ade-sidecar \${version} (\${target}) CGO=\${process.env.CGO_ENABLED}"\\n\`, { mode: 0o755 });
FS.appendFileSync(${JSON.stringify(buildLogPath)}, \`\${target}|\${version}|CGO=\${process.env.CGO_ENABLED}\\n\`);
`;
  NodeFS.writeFileSync(NodePath.join(scriptsDir, "build-sidecar.mjs"), buildScript);

  return { coreDir, sidecarDir, fakeBinDir, buildLogPath };
};

NodeTest.test("parseEnsureArgs supports monorepo flags and softly ignores legacy --source", () => {
  NodeAssert.deepEqual(
    parseEnsureArgs([
      "--target",
      "linux-x64",
      "--version",
      "2.0.1",
      "--force",
      "--check",
      "--json",
      "--source",
      "auto",
    ]),
    {
      help: false,
      force: true,
      check: true,
      json: true,
      target: "linux-x64",
      version: "2.0.1",
      source: "auto",
    },
  );
  NodeAssert.throws(
    () => parseEnsureArgs(["--target", "darwin-x64"]),
    /Unsupported sidecar target/,
  );
  NodeAssert.throws(() => parseEnsureArgs(["--version", "bad version"]), /Invalid sidecar version/);
  NodeAssert.throws(() => parseEnsureArgs(["--unknown-flag"]), /Unknown option/);
});

NodeTest.test(
  "ensure-sidecar builds on cold cache, hits cache on repeat, rebuilds on source/version change or --force",
  async () => {
    await withTempDir("sap-ade-ensure-build-", async (root) => {
      const { coreDir, sidecarDir, fakeBinDir, buildLogPath } = createFakeCore(root);
      const outDir = NodePath.join(root, "bin");
      const env = { PATH: fakeBinDir };

      // --check fails when binary is missing
      const coldCheck = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--check", "--json"],
        env,
      );
      NodeAssert.equal(coldCheck.status, 1);
      NodeAssert.equal(JSON.parse(coldCheck.stdout).ok, false);
      NodeAssert.match(coldCheck.stderr, /missing/i);

      // First build invokes build-sidecar.mjs with CGO_ENABLED=0 and writes .build-meta.json
      const first = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--json"],
        env,
      );
      NodeAssert.equal(first.status, 0, first.stderr);
      const firstPayload = JSON.parse(first.stdout);
      NodeAssert.equal(firstPayload.ok, true);
      NodeAssert.equal(firstPayload.source, "build");
      NodeAssert.equal(firstPayload.version, "2.1.0");
      NodeAssert.equal(firstPayload.target, "linux-x64");
      const metaPath = NodePath.join(outDir, "linux-x64/.build-meta.json");
      const meta = readBuildMeta(metaPath);
      NodeAssert.equal(meta?.version, "2.1.0");
      NodeAssert.equal(meta?.target, "linux-x64");
      NodeAssert.equal(meta?.sourceHash, firstPayload.sourceHash);
      NodeAssert.equal(
        isBuildMetaFresh(meta, {
          target: "linux-x64",
          version: "2.1.0",
          sourceHash: firstPayload.sourceHash,
          size: firstPayload.size,
        }),
        true,
      );

      // Repeat run hits cache without invoking build-sidecar.mjs
      const second = await runInProcess(
        [
          "--target",
          "linux-x64",
          "--core-dir",
          coreDir,
          "--out-dir",
          outDir,
          "--source",
          "auto",
          "--json",
        ],
        env,
      );
      NodeAssert.equal(second.status, 0, second.stderr);
      NodeAssert.equal(JSON.parse(second.stdout).source, "cache");

      // --check passes on fresh cache
      const warmCheck = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--check", "--json"],
        env,
      );
      NodeAssert.equal(warmCheck.status, 0, warmCheck.stderr);
      NodeAssert.equal(JSON.parse(warmCheck.stdout).source, "cache");

      // Modifying Go source invalidates cache -> --check fails, ensure rebuilds
      NodeFS.writeFileSync(
        NodePath.join(sidecarDir, "cmd/sap-ade-sidecar/main.go"),
        "package main\nfunc main() { println(1) }\n",
      );
      const staleCheck = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--check"],
        env,
      );
      NodeAssert.equal(staleCheck.status, 1);
      NodeAssert.match(staleCheck.stderr, /stale/i);

      const rebuilt = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--json"],
        env,
      );
      NodeAssert.equal(rebuilt.status, 0, rebuilt.stderr);
      const rebuiltPayload = JSON.parse(rebuilt.stdout);
      NodeAssert.equal(rebuiltPayload.source, "build");
      NodeAssert.notEqual(rebuiltPayload.sourceHash, firstPayload.sourceHash);

      // --force rebuilds even when cache is fresh
      const forced = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--force", "--json"],
        env,
      );
      NodeAssert.equal(forced.status, 0, forced.stderr);
      NodeAssert.equal(JSON.parse(forced.stdout).source, "build");

      // Explicit --version overrides package.json version and rebuilds
      const customVer = await runInProcess(
        [
          "--target",
          "linux-x64",
          "--version",
          "2.2.0",
          "--core-dir",
          coreDir,
          "--out-dir",
          outDir,
          "--json",
        ],
        env,
      );
      NodeAssert.equal(customVer.status, 0, customVer.stderr);
      NodeAssert.equal(JSON.parse(customVer.stdout).version, "2.2.0");

      const buildLines = NodeFS.readFileSync(buildLogPath, "utf8").trim().split("\n");
      NodeAssert.deepEqual(buildLines, [
        "linux-x64|2.1.0|CGO=0",
        "linux-x64|2.1.0|CGO=0",
        "linux-x64|2.1.0|CGO=0",
        "linux-x64|2.2.0|CGO=0",
      ]);
    });
  },
);

NodeTest.test(
  "ensure-sidecar accepts prebuilt CI artifact when go is absent from PATH",
  async () => {
    await withTempDir("sap-ade-ensure-nogo-", async (root) => {
      const { coreDir } = createFakeCore(root);
      const outDir = NodePath.join(root, "bin");
      const emptyPathDir = NodePath.join(root, "empty-path");
      NodeFS.mkdirSync(emptyPathDir, { recursive: true });
      const env = { PATH: emptyPathDir };

      NodeAssert.equal(hasGoInPath(env), false);

      // Without binary and without go -> fails clearly
      const missing = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--json"],
        env,
      );
      NodeAssert.equal(missing.status, 1);
      NodeAssert.match(missing.stderr, /Go toolchain/);

      // With prebuilt binary artifact (even without .build-meta.json) -> fast-path exit 0
      const binPath = NodePath.join(outDir, "linux-x64/sap-ade-sidecar");
      NodeFS.mkdirSync(NodePath.dirname(binPath), { recursive: true });
      NodeFS.writeFileSync(binPath, "#!/bin/sh\necho prebuilt\n", { mode: 0o755 });

      const prebuilt = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--json"],
        env,
      );
      NodeAssert.equal(prebuilt.status, 0, prebuilt.stderr);
      NodeAssert.equal(JSON.parse(prebuilt.stdout).source, "prebuilt");

      const prebuiltCheck = await runInProcess(
        ["--target", "linux-x64", "--core-dir", coreDir, "--out-dir", outDir, "--check", "--json"],
        env,
      );
      NodeAssert.equal(prebuiltCheck.status, 0, prebuiltCheck.stderr);
      NodeAssert.equal(JSON.parse(prebuiltCheck.stdout).source, "prebuilt");
    });
  },
);
