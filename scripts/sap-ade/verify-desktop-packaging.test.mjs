import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { createGitTemplate, runTemplateGit } from "./test-git-template.mjs";
import { parsePackagingArgs, runPackagingChecks } from "./verify-desktop-packaging.mjs";

const REAL_REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

const sha256 = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const LINUX_BYTES = Buffer.from("fixture-linux-sidecar-binary", "utf8");
const DARWIN_BYTES = Buffer.from("fixture-darwin-sidecar-binary", "utf8");
const WIN_BYTES = Buffer.from("fixture-win-sidecar-binary", "utf8");

const makeLock = (overrides = {}) => ({
  schemaVersion: 1,
  version: "1.3.4",
  sourceHash: "c".repeat(64),
  packageName: "takt-core-sidecar",
  gitlabProjectPath: "agents/sap-ade/takt-core",
  githubReleaseTag: "takt-core-sidecar-v1.3.4",
  targets: {
    "darwin-arm64": {
      file: "darwin-arm64/sap-ade-sidecar",
      packageFileName: "sap-ade-sidecar-darwin-arm64",
      sha256: sha256(DARWIN_BYTES),
      size: DARWIN_BYTES.length,
    },
    "linux-x64": {
      file: "linux-x64/sap-ade-sidecar",
      packageFileName: "sap-ade-sidecar-linux-x64",
      sha256: sha256(LINUX_BYTES),
      size: LINUX_BYTES.length,
    },
    "win32-x64": {
      file: "win32-x64/sap-ade-sidecar.exe",
      packageFileName: "sap-ade-sidecar-win32-x64.exe",
      sha256: sha256(WIN_BYTES),
      size: WIN_BYTES.length,
    },
  },
  ...overrides,
});

const copyFile = (root, relativePath) => {
  const source = NodePath.join(REAL_REPO_ROOT, relativePath);
  const destination = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(destination), { recursive: true });
  NodeFS.copyFileSync(source, destination);
};

const writeFile = (root, relativePath, contents, mode) => {
  const filePath = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents, mode === undefined ? undefined : { mode });
  if (mode !== undefined) NodeFS.chmodSync(filePath, mode);
  return filePath;
};

const DEFAULT_LOCK = makeLock();

const PACKAGING_TEMPLATE = createGitTemplate({
  prefix: "sap-ade-packaging-tpl-",
  setup(root) {
    for (const relativePath of [
      "scripts/build-desktop-artifact.ts",
      "scripts/sap-ade/desktop-resource.ts",
      "packages/sap-ade-t3-adapter/src/sidecarPath.ts",
    ]) {
      copyFile(root, relativePath);
    }
    for (const packageName of ["sap-ade-core", "sap-ade-t3-adapter", "sap-ade-ui"]) {
      copyFile(root, `packages/${packageName}/LICENSE`);
      copyFile(root, `packages/${packageName}/package.json`);
    }
    writeFile(root, "packages/sap-ade-core/bin/.gitkeep", "");
    writeFile(root, "packages/sap-ade-core/bin/.gitignore", "*\n!.gitignore\n!.gitkeep\n");
    writeFile(
      root,
      "packages/sap-ade-core/sidecar.lock.json",
      `${JSON.stringify(DEFAULT_LOCK, null, 2)}\n`,
    );
    runTemplateGit(root, ["add", "."]);
  },
});

NodeTest.after(() => {
  PACKAGING_TEMPLATE.cleanup();
});

const createFixture = (root, options = {}) => {
  if (options.gitignore !== undefined) {
    writeFile(root, "packages/sap-ade-core/bin/.gitignore", options.gitignore);
  }
  const lock = options.lock ?? DEFAULT_LOCK;
  if (options.lock !== undefined) {
    writeFile(
      root,
      "packages/sap-ade-core/sidecar.lock.json",
      `${JSON.stringify(lock, null, 2)}\n`,
    );
  }
  if (options.desktopResourceSource !== undefined) {
    writeFile(root, "scripts/sap-ade/desktop-resource.ts", options.desktopResourceSource);
  }
  if (options.trackedBinary) {
    const binaryPath = writeFile(
      root,
      "packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
      options.trackedBinary,
      0o755,
    );
    const forceAdd = NodeChildProcess.spawnSync(
      "git",
      ["add", "-f", "packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      { cwd: root, encoding: "utf8" },
    );
    if (forceAdd.status !== 0) throw new Error(`git add -f failed: ${forceAdd.stderr}`);
    return { lock, binaryPath };
  }
  return { lock };
};

const checkByName = (report, name) => report.checks.find((entry) => entry.name === name);

const withFixture = (prefix, options, fn) => {
  const root = PACKAGING_TEMPLATE.clone(prefix);
  try {
    const fixture = createFixture(root, options);
    return fn(root, fixture);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

NodeTest.test("static packaging checks pass for a valid 3-target checkout", () => {
  withFixture("sap-ade-packaging-static-", {}, (root) => {
    const report = runPackagingChecks({ repoRoot: root });
    NodeAssert.equal(report.ok, true, JSON.stringify(report.failures));
    NodeAssert.equal(report.mode, "static");
    const names = report.checks.map((entry) => entry.name);
    for (const name of [
      "desktop-extra-resources",
      "sidecar-bin-directory",
      "binary:.gitkeep",
      "binary:.gitignore",
      "sidecar-no-tracked-binaries",
      "sidecar-lock",
      "sidecar-path-parity",
      "license:sap-ade-core",
      "license:sap-ade-t3-adapter",
      "license:sap-ade-ui",
    ]) {
      NodeAssert.ok(names.includes(name), `expected check ${name}`);
    }
    NodeAssert.equal(names.includes("binary:linux-x64"), false);
    const lockCheck = checkByName(report, "sidecar-lock");
    NodeAssert.deepEqual(lockCheck.detail.targets, ["darwin-arm64", "linux-x64", "win32-x64"]);
  });
});

NodeTest.test(
  "static packaging fails when bin/* contains tracked binaries or missing .gitignore rules",
  () => {
    withFixture(
      "sap-ade-packaging-tracked-",
      { trackedBinary: Buffer.from("tracked-binary") },
      (root) => {
        const report = runPackagingChecks({ repoRoot: root });
        NodeAssert.equal(report.ok, false);
        const failure = checkByName(report, "sidecar-no-tracked-binaries");
        NodeAssert.equal(failure.ok, false);
        NodeAssert.match(failure.error, /linux-x64\/sap-ade-sidecar/);
      },
    );

    withFixture("sap-ade-packaging-gitignore-", { gitignore: "*\n" }, (root) => {
      const report = runPackagingChecks({ repoRoot: root });
      NodeAssert.equal(report.ok, false);
      const failure = checkByName(report, "binary:.gitignore");
      NodeAssert.equal(failure.ok, false);
      NodeAssert.match(failure.error, /!.gitignore/);
    });
  },
);

NodeTest.test("static packaging fails on malformed sidecar.lock.json fields", () => {
  const mutations = [
    (lock) => {
      delete lock.targets["linux-x64"];
    },
    (lock) => {
      lock.targets["linux-x64"].sha256 = "abc";
    },
    (lock) => {
      lock.targets["linux-x64"].size = 0;
    },
    (lock) => {
      lock.githubReleaseTag = "wrong-tag";
    },
    (lock) => {
      lock.packageName = "other-package";
    },
    (lock) => {
      lock.sourceHash = "not-a-sha";
    },
  ];
  for (const mutate of mutations) {
    withFixture("sap-ade-packaging-lock-", {}, (root) => {
      const lock = makeLock();
      mutate(lock);
      writeFile(
        root,
        "packages/sap-ade-core/sidecar.lock.json",
        `${JSON.stringify(lock, null, 2)}\n`,
      );
      const report = runPackagingChecks({ repoRoot: root });
      NodeAssert.equal(report.ok, false);
      const failure = checkByName(report, "sidecar-lock");
      NodeAssert.equal(failure.ok, false);
    });
  }
});

NodeTest.test("static packaging rejects unsupported desktop-resource targets", () => {
  withFixture("sap-ade-packaging-desktop-resource-", {}, (root) => {
    const real = NodeFS.readFileSync(
      NodePath.join(root, "scripts/sap-ade/desktop-resource.ts"),
      "utf8",
    );
    writeFile(
      root,
      "scripts/sap-ade/desktop-resource.ts",
      `${real}\nconst legacyTarget = "darwin-x64";\n`,
    );
    const report = runPackagingChecks({ repoRoot: root });
    NodeAssert.equal(report.ok, false);
    const failure = checkByName(report, "desktop-extra-resources");
    NodeAssert.equal(failure.ok, false);
    NodeAssert.match(failure.error, /darwin-x64/);
  });
});

NodeTest.test("binary mode verifies one target binary size, executable bit, and lock hash", () => {
  withFixture("sap-ade-packaging-binary-", {}, (root, fixture) => {
    const binaryPath = NodePath.join(root, "packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar");
    NodeFS.mkdirSync(NodePath.dirname(binaryPath), { recursive: true });
    NodeFS.writeFileSync(binaryPath, LINUX_BYTES, { mode: 0o755 });
    NodeFS.chmodSync(binaryPath, 0o755);

    const valid = runPackagingChecks({
      repoRoot: root,
      requireBinary: true,
      target: "linux-x64",
    });
    NodeAssert.equal(valid.ok, true, JSON.stringify(valid.failures));
    NodeAssert.equal(valid.mode, "binary");
    const binaryCheck = checkByName(valid, "binary:linux-x64");
    NodeAssert.equal(binaryCheck.detail.sha256, fixture.lock.targets["linux-x64"].sha256);
    NodeAssert.equal(binaryCheck.detail.bytes, LINUX_BYTES.length);

    // Tampered content: fails strict lock verification but passes --allow-local-build.
    const tampered = Buffer.concat([Buffer.from("X"), LINUX_BYTES.subarray(1)]);
    NodeFS.writeFileSync(binaryPath, tampered, { mode: 0o755 });
    const strict = runPackagingChecks({
      repoRoot: root,
      requireBinary: true,
      target: "linux-x64",
    });
    NodeAssert.equal(strict.ok, false);
    NodeAssert.match(checkByName(strict, "binary:linux-x64").error, /SHA-256 mismatch/);
    const local = runPackagingChecks({
      repoRoot: root,
      requireBinary: true,
      target: "linux-x64",
      allowLocalBuild: true,
    });
    NodeAssert.equal(local.ok, true, JSON.stringify(local.failures));
    NodeAssert.equal(checkByName(local, "binary:linux-x64").detail.localBuild, true);

    // Missing executable bit fails on Unix.
    if (NodeProcess.platform !== "win32") {
      NodeFS.writeFileSync(binaryPath, LINUX_BYTES, { mode: 0o644 });
      NodeFS.chmodSync(binaryPath, 0o644);
      const nonExec = runPackagingChecks({
        repoRoot: root,
        requireBinary: true,
        target: "linux-x64",
      });
      NodeAssert.equal(nonExec.ok, false);
      NodeAssert.match(checkByName(nonExec, "binary:linux-x64").error, /not executable/);
    }

    // Missing binary fails.
    NodeFS.rmSync(binaryPath, { force: true });
    const missing = runPackagingChecks({
      repoRoot: root,
      requireBinary: true,
      target: "linux-x64",
    });
    NodeAssert.equal(missing.ok, false);
    NodeAssert.match(checkByName(missing, "binary:linux-x64").error, /Missing binary/);

    // Unsupported target fails.
    const unsupported = runPackagingChecks({
      repoRoot: root,
      requireBinary: true,
      target: "darwin-x64",
    });
    NodeAssert.equal(unsupported.ok, false);
    NodeAssert.match(
      checkByName(unsupported, "binary:darwin-x64").error,
      /Unsupported sidecar target/,
    );
  });
});

NodeTest.test("parsePackagingArgs supports static and binary flags", () => {
  NodeAssert.deepEqual(parsePackagingArgs(["--json"]), {
    help: false,
    json: true,
    requireBinary: false,
    allowLocalBuild: false,
    target: undefined,
  });
  NodeAssert.deepEqual(
    parsePackagingArgs(["--require-binary", "--target=linux-x64", "--allow-local-build", "--json"]),
    {
      help: false,
      json: true,
      requireBinary: true,
      allowLocalBuild: true,
      target: "linux-x64",
    },
  );
  NodeAssert.throws(() => parsePackagingArgs(["--bogus"]), /Unknown option/);
  NodeAssert.throws(() => parsePackagingArgs(["--target"]), /requires a value/);
});
