import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  buildGithubSidecarReleaseCommands,
  runSyncCore,
  syncGeneratedSkills,
  validateMcpToolCatalogParity,
  validateMcpToolsContract,
} from "./sync-core.mjs";

const SCRIPT_PATH = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "sync-core.mjs",
);

const runSync = (args, { env = {} } = {}) =>
  NodeChildProcess.spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const sha256Bytes = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const makeSidecarManifest = ({ version = "1.3.4", binaries = {} } = {}) => {
  const targetFiles = {
    "darwin-arm64": "sap-ade-sidecar-darwin-arm64",
    "linux-x64": "sap-ade-sidecar-linux-x64",
    "win32-x64": "sap-ade-sidecar-win32-x64.exe",
  };
  const targets = {};
  for (const [target, packageFileName] of Object.entries(targetFiles)) {
    const bytes = binaries[target] ?? Buffer.from(`sidecar-${target}-${version}`, "utf8");
    const binaryName = target === "win32-x64" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
    targets[target] = {
      file: `${target}/${binaryName}`,
      packageFileName,
      size: bytes.length,
      sha256: sha256Bytes(bytes),
    };
  }
  return {
    manifest: {
      schemaVersion: 1,
      version,
      sourceHash: "a".repeat(64),
      targets: Object.fromEntries(
        Object.entries(targets).map(([target, targetInfo]) => [
          target,
          {
            file: targetInfo.file,
            goos: target.split("-")[0] === "win32" ? "windows" : target.split("-")[0],
            goarch: target.endsWith("x64") ? "amd64" : "arm64",
            size: targetInfo.size,
            sha256: targetInfo.sha256,
          },
        ]),
      ),
    },
    targets,
    binaries: Object.fromEntries(
      Object.keys(targets).map((target) => [
        target,
        binaries[target] ?? Buffer.from(`sidecar-${target}-${version}`, "utf8"),
      ]),
    ),
    packageFileNames: targetFiles,
  };
};

const startServer = async (handler) => {
  const server = NodeHttp.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not bind test HTTP server.");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
};

const createFakeGh = (rootDir, { viewExitCode = 1 } = {}) => {
  const binDir = NodePath.join(rootDir, "bin");
  NodeFS.mkdirSync(binDir, { recursive: true });
  const logPath = NodePath.join(rootDir, "gh.log");
  const ghPath = NodePath.join(binDir, "gh");
  NodeFS.writeFileSync(
    ghPath,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
if [ "$1" = "release" ] && [ "$2" = "view" ]; then
  exit ${viewExitCode}
fi
exit 0
`,
    { mode: 0o755 },
  );
  NodeFS.chmodSync(ghPath, 0o755);
  return { binDir, logPath };
};

const sha256 = (text) => NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

const REFERENCE_NAMES = [
  "classes-and-methods.md",
  "control-flow.md",
  "errors-and-messages.md",
  "language-and-types.md",
  "modern-abap.md",
  "naming.md",
  "practices-and-process.md",
  "tables-and-database.md",
];

const createSkillsBundleFixture = (rootDir, overrides = {}) => {
  const bundleDir = NodePath.join(rootDir, "sidecar", "internal", "agentmcp", "skillsbundle");
  const abapDir = NodePath.join(bundleDir, "skills", "takt-abap-coding");
  const refsDir = NodePath.join(abapDir, "references");
  NodeFS.mkdirSync(refsDir, { recursive: true });

  const fileContents = new Map();
  fileContents.set(
    "SKILL.md",
    overrides["SKILL.md"] ??
      '---\nname: takt-abap-coding\ndescription: "Classic ABAP 7.02 conventions."\n---\n\n# ABAP coding\n',
  );
  for (const name of REFERENCE_NAMES) {
    const rel = `references/${name}`;
    fileContents.set(rel, overrides[rel] ?? `# ${name}\n\nClassic ABAP 7.02 rules.\n`);
  }

  const fileEntries = [];
  for (const [rel, content] of fileContents.entries()) {
    const fullPath = NodePath.join(abapDir, ...rel.split("/"));
    NodeFS.writeFileSync(fullPath, content, "utf8");
    const manifestPath = `skills/takt-abap-coding/${rel}`;
    const uri =
      rel === "SKILL.md" ? "skill://takt/takt-abap-coding" : `skill://takt/takt-abap-coding/${rel}`;
    fileEntries.push({
      path: manifestPath,
      uri,
      mimeType: "text/markdown",
      sha256: sha256(content),
      bytes: Buffer.byteLength(content, "utf8"),
    });
  }

  const skills = [
    {
      slug: "takt-abap-coding",
      uri: "skill://takt/takt-abap-coding",
      name: "takt-abap-coding",
      description: "Classic ABAP 7.02 conventions.",
      version: "1.3.4",
      dependencies: [],
      files: fileEntries,
    },
  ];

  const digest = NodeCrypto.createHash("sha256");
  for (const skill of skills) {
    for (const entry of skill.files) {
      digest.update(`${entry.path}\0${entry.sha256}\n`, "utf8");
    }
  }
  const bundleSha256 = digest.digest("hex");

  const manifest = {
    format_version: 1,
    version: "1.3.4",
    uri_scheme: "skill://takt",
    bundle_sha256: bundleSha256,
    skills,
  };
  NodeFS.writeFileSync(
    NodePath.join(bundleDir, "skills-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  return { bundleDir, manifest, bundleSha256 };
};

NodeTest.test(
  "sync-core.mjs mirrors src/contracts, skills bundle, and sidecar.lock.json, leaves bin/ untouched, and removes legacy vendor/",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-core-"));
    try {
      const source = NodePath.join(tmp, "source-core");
      const dest = NodePath.join(tmp, "dest-core");
      const fixture = makeSidecarManifest();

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
        NodePath.join(source, "bin", "manifest.json"),
        `${JSON.stringify(fixture.manifest, null, 2)}\n`,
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
      NodeFS.writeFileSync(NodePath.join(dest, "bin", ".gitignore"), "*\n!.gitignore\n!.gitkeep\n");
      NodeFS.writeFileSync(NodePath.join(dest, "bin", "keep.bin"), "untouched");

      const preCheck = runSync(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(preCheck.status, 1);
      NodeAssert.match(preCheck.stderr, /vendor\/stale\.mjs/);
      NodeAssert.match(preCheck.stderr, /sidecar\.lock\.json/);

      const synced = runSync(["--source", source, "--dest", dest]);
      NodeAssert.equal(synced.status, 0, synced.stderr);

      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dest, "vendor")), false);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dest, "bin", ".gitkeep")), true);
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "bin", "keep.bin"), "utf8"),
        "untouched",
      );
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dest, "bin", "linux-x64", "sap-ade-sidecar")),
        false,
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

      const lockPath = NodePath.join(dest, "sidecar.lock.json");
      const lock = JSON.parse(NodeFS.readFileSync(lockPath, "utf8"));
      NodeAssert.equal(lock.schemaVersion, 1);
      NodeAssert.equal(lock.version, "1.3.4");
      NodeAssert.equal(lock.sourceHash, "a".repeat(64));
      NodeAssert.equal(lock.packageName, "takt-core-sidecar");
      NodeAssert.equal(lock.gitlabProjectPath, "agents/sap-ade/takt-core");
      NodeAssert.equal(lock.githubReleaseTag, "takt-core-sidecar-v1.3.4");
      NodeAssert.deepEqual(Object.keys(lock.targets).sort(), [
        "darwin-arm64",
        "linux-x64",
        "win32-x64",
      ]);
      for (const [target, targetInfo] of Object.entries(fixture.targets)) {
        NodeAssert.deepEqual(lock.targets[target], {
          file: targetInfo.file,
          packageFileName: targetInfo.packageFileName,
          sha256: targetInfo.sha256,
          size: targetInfo.size,
        });
      }

      const postCheck = await runSyncCore(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(postCheck.status, 0, postCheck.stderr);

      // Corrupting the lock fails --check.
      const brokenLock = JSON.parse(JSON.stringify(lock));
      delete brokenLock.targets["linux-x64"];
      NodeFS.writeFileSync(lockPath, `${JSON.stringify(brokenLock, null, 2)}\n`);
      const driftCheck = await runSyncCore(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(driftCheck.status, 1);
      NodeAssert.match(driftCheck.stderr, /sidecar\.lock\.json/);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "sync-core.mjs --skills-only syncs takt-abap-coding.bundle.json, removes legacy abap-coding.bundle.json, and leaves bin/ and contracts/ untouched",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-skills-only-"));
    try {
      const source = NodePath.join(tmp, "core-stub");
      const dest = NodePath.join(tmp, "dest-core");
      const { bundleSha256 } = createSkillsBundleFixture(source);

      NodeFS.mkdirSync(NodePath.join(dest, "bin"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dest, "bin", "keep.bin"), "untouched");
      NodeFS.mkdirSync(NodePath.join(dest, "src", "contracts"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dest, "src", "contracts", "keep.d.ts"),
        "export type Keep = 1;\n",
      );
      NodeFS.mkdirSync(NodePath.join(dest, "vendor"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dest, "vendor", "keep.mjs"), "export const keep = 1;\n");
      NodeFS.writeFileSync(NodePath.join(dest, "sidecar.lock.json"), "keep-lock");
      NodeFS.mkdirSync(NodePath.join(dest, "skills"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dest, "skills", "abap-coding.bundle.json"),
        '{"legacy":true}\n',
        "utf8",
      );

      const preCheck = await runSyncCore([
        "--source",
        source,
        "--dest",
        dest,
        "--skills-only",
        "--check",
      ]);
      NodeAssert.equal(preCheck.status, 1);
      NodeAssert.match(preCheck.stderr, /skills\/takt-abap-coding\.bundle\.json/);
      NodeAssert.match(preCheck.stderr, /skills\/abap-coding\.bundle\.json/);

      const synced = await runSyncCore(["--source", source, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(synced.status, 0, synced.stderr);

      const bundleJsonPath = NodePath.join(dest, "skills", "takt-abap-coding.bundle.json");
      const legacyBundleJsonPath = NodePath.join(dest, "skills", "abap-coding.bundle.json");
      NodeAssert.equal(NodeFS.existsSync(bundleJsonPath), true);
      NodeAssert.equal(NodeFS.existsSync(legacyBundleJsonPath), false);
      const parsed = JSON.parse(NodeFS.readFileSync(bundleJsonPath, "utf8"));
      NodeAssert.equal(parsed.formatVersion, 1);
      NodeAssert.equal(parsed.slug, "takt-abap-coding");
      NodeAssert.equal(parsed.bundleSha256, bundleSha256);
      NodeAssert.equal(parsed.files.length, 9);
      NodeAssert.equal(parsed.files[0].path, "SKILL.md");
      NodeAssert.equal(parsed.files[0].uri, "skill://takt/takt-abap-coding");

      // bin/, src/contracts/, and vendor/ must remain untouched.
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "bin", "keep.bin"), "utf8"),
        "untouched",
      );
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "src", "contracts", "keep.d.ts"), "utf8"),
        "export type Keep = 1;\n",
      );
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "vendor", "keep.mjs"), "utf8"),
        "export const keep = 1;\n",
      );
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "sidecar.lock.json"), "utf8"),
        "keep-lock",
      );

      const postCheck = await runSyncCore([
        "--source",
        source,
        "--dest",
        dest,
        "--skills-only",
        "--check",
      ]);
      NodeAssert.equal(postCheck.status, 0, postCheck.stderr);

      // Legacy bundle presence is reported by --check and removed by sync.
      NodeFS.writeFileSync(legacyBundleJsonPath, '{"legacy":true}\n', "utf8");
      const legacyCheck = await runSyncCore([
        "--source",
        source,
        "--dest",
        dest,
        "--skills-only",
        "--check",
      ]);
      NodeAssert.equal(legacyCheck.status, 1);
      NodeAssert.match(legacyCheck.stderr, /skills\/abap-coding\.bundle\.json/);
      const legacyCleanup = await runSyncCore([
        "--source",
        source,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(legacyCleanup.status, 0, legacyCleanup.stderr);
      NodeAssert.equal(NodeFS.existsSync(legacyBundleJsonPath), false);

      // Drift detection in --check.
      NodeFS.writeFileSync(
        bundleJsonPath,
        `${JSON.stringify({ ...parsed, version: "9.9.9" }, null, 2)}\n`,
      );
      const driftCheck = await runSyncCore([
        "--source",
        source,
        "--dest",
        dest,
        "--skills-only",
        "--check",
      ]);
      NodeAssert.equal(driftCheck.status, 1);
      NodeAssert.match(driftCheck.stderr, /skills\/takt-abap-coding\.bundle\.json/);

      // Missing skillsbundle with --skills-only must exit 1.
      const emptySource = NodePath.join(tmp, "empty-source");
      NodeFS.mkdirSync(emptySource, { recursive: true });
      const missingRes = await runSyncCore([
        "--source",
        emptySource,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(missingRes.status, 1);
      NodeAssert.match(missingRes.stderr, /skillsbundle/i);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "sync-core.mjs rejects invalid skillsbundle (formatting.md, symlinks, bad sha256, CRLF, bad bundle_sha256)",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-skills-invalid-"));
    try {
      const dest = NodePath.join(tmp, "dest");

      // 1. Extra formatting.md on disk.
      const srcFormatting = NodePath.join(tmp, "src-formatting");
      const { bundleDir: dirFormatting } = createSkillsBundleFixture(srcFormatting);
      NodeFS.writeFileSync(
        NodePath.join(dirFormatting, "skills", "takt-abap-coding", "references", "formatting.md"),
        "# forbidden\n",
      );
      const resFormatting = await runSyncCore([
        "--source",
        srcFormatting,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resFormatting.status, 1);
      NodeAssert.match(resFormatting.stderr, /formatting\.md|Forbidden/i);

      // 2. Symlink in skillsbundle.
      const srcSymlink = NodePath.join(tmp, "src-symlink");
      const { bundleDir: dirSymlink } = createSkillsBundleFixture(srcSymlink);
      const outside = NodePath.join(tmp, "outside.md");
      NodeFS.writeFileSync(outside, "# outside\n");
      const targetRef = NodePath.join(
        dirSymlink,
        "skills",
        "takt-abap-coding",
        "references",
        "naming.md",
      );
      NodeFS.unlinkSync(targetRef);
      NodeFS.symlinkSync(outside, targetRef);
      const resSymlink = await runSyncCore([
        "--source",
        srcSymlink,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resSymlink.status, 1);
      NodeAssert.match(resSymlink.stderr, /Symlink/i);

      // 3. Bad file sha256 (same byte length, altered content so SHA-256 mismatch is exercised).
      const srcBadSha = NodePath.join(tmp, "src-bad-sha");
      const { bundleDir: dirBadSha } = createSkillsBundleFixture(srcBadSha);
      const namingPath = NodePath.join(
        dirBadSha,
        "skills",
        "takt-abap-coding",
        "references",
        "naming.md",
      );
      const originalNaming = NodeFS.readFileSync(namingPath, "utf8");
      const sameLengthTampered = `X${originalNaming.slice(1)}`;
      NodeAssert.equal(
        Buffer.byteLength(sameLengthTampered, "utf8"),
        Buffer.byteLength(originalNaming, "utf8"),
      );
      NodeFS.writeFileSync(namingPath, sameLengthTampered, "utf8");
      const resBadSha = await runSyncCore(["--source", srcBadSha, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(resBadSha.status, 1);
      NodeAssert.match(resBadSha.stderr, /SHA-256 mismatch/i);

      // 4. CRLF line endings.
      const srcCrlf = NodePath.join(tmp, "src-crlf");
      createSkillsBundleFixture(srcCrlf, {
        "references/naming.md": "# Naming\r\n\r\nBad CRLF.\r\n",
      });
      const resCrlf = await runSyncCore(["--source", srcCrlf, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(resCrlf.status, 1);
      NodeAssert.match(resCrlf.stderr, /CR\/CRLF/i);

      // 5. Invalid aggregate bundle_sha256.
      const srcBadBundleSha = NodePath.join(tmp, "src-bad-bundle-sha");
      const { bundleDir: dirBadBundleSha, manifest } = createSkillsBundleFixture(srcBadBundleSha);
      NodeFS.writeFileSync(
        NodePath.join(dirBadBundleSha, "skills-manifest.json"),
        `${JSON.stringify({ ...manifest, bundle_sha256: "0".repeat(64) }, null, 2)}\n`,
      );
      const resBadBundleSha = await runSyncCore([
        "--source",
        srcBadBundleSha,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resBadBundleSha.status, 1);
      NodeAssert.match(resBadBundleSha.stderr, /bundle_sha256 mismatch/i);

      // 6. Wrong manifest uri_scheme is rejected.
      const srcBadScheme = NodePath.join(tmp, "src-bad-scheme");
      const { bundleDir: dirBadScheme, manifest: badSchemeManifest } =
        createSkillsBundleFixture(srcBadScheme);
      NodeFS.writeFileSync(
        NodePath.join(dirBadScheme, "skills-manifest.json"),
        `${JSON.stringify({ ...badSchemeManifest, uri_scheme: "skill://sap-ade" }, null, 2)}\n`,
      );
      const resBadScheme = await runSyncCore([
        "--source",
        srcBadScheme,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resBadScheme.status, 1);
      NodeAssert.match(resBadScheme.stderr, /uri_scheme/i);

      // 7. Old frontmatter name is rejected.
      const srcBadName = NodePath.join(tmp, "src-bad-name");
      createSkillsBundleFixture(srcBadName, {
        "SKILL.md":
          '---\nname: abap-coding\ndescription: "Classic ABAP 7.02 conventions."\n---\n\n# ABAP coding\n',
      });
      const resBadName = await runSyncCore([
        "--source",
        srcBadName,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resBadName.status, 1);
      NodeAssert.match(resBadName.stderr, /frontmatter.*takt-abap-coding/i);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test("sync-core.mjs --core-version fetches manifest.json from GitLab GPR", async () => {
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-core-gpr-"));
  const requests = [];
  const fixture = makeSidecarManifest({ version: "1.3.5" });
  const server = await startServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    if (req.url.includes("/packages/generic/takt-core-sidecar/1.3.5/manifest.json")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(fixture.manifest));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "404 Not Found" }));
  });
  try {
    const source = NodePath.join(tmp, "source-core");
    const dest = NodePath.join(tmp, "dest-core");
    NodeFS.mkdirSync(NodePath.join(source, "src"), { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(source, "src", "ports.d.ts"),
      "export interface GprPort {\n  readonly id: string\n}\n",
    );

    const result = await runSyncCore(
      [
        "--source",
        source,
        "--dest",
        dest,
        "--core-version",
        "1.3.5",
        "--gitlab-api-url",
        `${server.url}/api/v4`,
      ],
      { env: { CI: "", GITLAB_TOKEN: "test-gitlab-token" } },
    );
    NodeAssert.equal(result.status, 0, result.stderr);
    NodeAssert.equal(requests.length, 1);
    NodeAssert.match(
      decodeURIComponent(requests[0].url),
      /projects\/agents\/sap-ade\/takt-core\/packages\/generic\/takt-core-sidecar\/1\.3\.5\/manifest\.json$/,
    );
    NodeAssert.equal(requests[0].headers["private-token"], "test-gitlab-token");
    const lock = JSON.parse(NodeFS.readFileSync(NodePath.join(dest, "sidecar.lock.json"), "utf8"));
    NodeAssert.equal(lock.version, "1.3.5");
    NodeAssert.equal(lock.githubReleaseTag, "takt-core-sidecar-v1.3.5");
  } finally {
    await server.close();
    NodeFS.rmSync(tmp, { recursive: true, force: true });
  }
});

NodeTest.test(
  "sync-core.mjs --publish-github-sidecar verifies GPR assets and uploads to GitHub prerelease",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-publish-github-"));
    const fixture = makeSidecarManifest();
    const server = await startServer((req, res) => {
      const decoded = decodeURIComponent(req.url);
      if (decoded.endsWith("/packages/generic/takt-core-sidecar/1.3.4/manifest.json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(fixture.manifest));
        return;
      }
      if (decoded.endsWith("/packages/generic/takt-core-sidecar/1.3.4/SHA256SUMS.txt")) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("sums\n");
        return;
      }
      for (const [target, packageFileName] of Object.entries(fixture.packageFileNames)) {
        if (decoded.endsWith(`/packages/generic/takt-core-sidecar/1.3.4/${packageFileName}`)) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(fixture.binaries[target]);
          return;
        }
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"message":"404 Not Found"}');
    });
    try {
      const source = NodePath.join(tmp, "source-core");
      const dest = NodePath.join(tmp, "dest-core");
      NodeFS.mkdirSync(NodePath.join(source, "src"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(source, "bin"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "ports.d.ts"),
        "export interface PublishPort {\n  readonly id: string\n}\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "bin", "manifest.json"),
        `${JSON.stringify(fixture.manifest, null, 2)}\n`,
      );
      const { binDir, logPath } = createFakeGh(tmp);

      const result = await runSyncCore(
        [
          "--source",
          source,
          "--dest",
          dest,
          "--publish-github-sidecar",
          "--github-repo",
          "owner/repo",
          "--gitlab-api-url",
          `${server.url}/api/v4`,
        ],
        {
          env: {
            CI: "",
            GITLAB_TOKEN: "test-gitlab-token",
            GH_LOG: logPath,
            PATH: `${binDir}${NodePath.delimiter}${process.env.PATH ?? ""}`,
          },
        },
      );
      NodeAssert.equal(result.status, 0, result.stderr);
      const log = NodeFS.readFileSync(logPath, "utf8");
      NodeAssert.match(
        log,
        /release view takt-core-sidecar-v1\.3\.4 --repo owner\/repo --json assets/,
      );
      NodeAssert.match(
        log,
        /release create takt-core-sidecar-v1\.3\.4 --repo owner\/repo --prerelease/,
      );
      NodeAssert.match(
        log,
        /release upload takt-core-sidecar-v1\.3\.4 .*--repo owner\/repo --clobber/,
      );
      for (const name of [
        "sap-ade-sidecar-darwin-arm64",
        "sap-ade-sidecar-linux-x64",
        "sap-ade-sidecar-win32-x64.exe",
        "manifest.json",
        "SHA256SUMS.txt",
      ]) {
        NodeAssert.ok(log.includes(name), `upload log should include ${name}`);
      }
    } finally {
      await server.close();
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "sync-core.mjs --publish-github-sidecar rejects a tampered GPR binary before uploading",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-publish-github-bad-"));
    const fixture = makeSidecarManifest();
    const server = await startServer((req, res) => {
      const decoded = decodeURIComponent(req.url);
      if (decoded.endsWith("/packages/generic/takt-core-sidecar/1.3.4/manifest.json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(fixture.manifest));
        return;
      }
      for (const [target, packageFileName] of Object.entries(fixture.packageFileNames)) {
        if (decoded.endsWith(`/packages/generic/takt-core-sidecar/1.3.4/${packageFileName}`)) {
          const original = fixture.binaries[target];
          const bytes =
            target === "linux-x64"
              ? Buffer.concat([Buffer.from("X", "utf8"), original.subarray(1)])
              : original;
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(bytes);
          return;
        }
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"message":"404 Not Found"}');
    });
    try {
      const source = NodePath.join(tmp, "source-core");
      const dest = NodePath.join(tmp, "dest-core");
      NodeFS.mkdirSync(NodePath.join(source, "src"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(source, "bin"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "ports.d.ts"),
        "export interface BadPublishPort {\n  readonly id: string\n}\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "bin", "manifest.json"),
        `${JSON.stringify(fixture.manifest, null, 2)}\n`,
      );
      const { binDir, logPath } = createFakeGh(tmp);

      const result = await runSyncCore(
        [
          "--source",
          source,
          "--dest",
          dest,
          "--publish-github-sidecar",
          "--github-repo",
          "owner/repo",
          "--gitlab-api-url",
          `${server.url}/api/v4`,
        ],
        {
          env: {
            CI: "",
            GITLAB_TOKEN: "test-gitlab-token",
            GH_LOG: logPath,
            PATH: `${binDir}${NodePath.delimiter}${process.env.PATH ?? ""}`,
          },
        },
      );
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(result.stderr, /SHA-256 mismatch/);
      NodeAssert.equal(NodeFS.existsSync(logPath), false);
    } finally {
      await server.close();
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "buildGithubSidecarReleaseCommands is idempotent with --clobber and --prerelease",
  () => {
    const created = buildGithubSidecarReleaseCommands({
      tag: "takt-core-sidecar-v1.3.4",
      repo: "owner/repo",
      releaseExists: false,
      files: ["/tmp/a", "/tmp/b"],
    });
    NodeAssert.equal(created.length, 2);
    NodeAssert.deepEqual(created[0], [
      "release",
      "create",
      "takt-core-sidecar-v1.3.4",
      "--repo",
      "owner/repo",
      "--prerelease",
      "--title",
      "takt-core-sidecar-v1.3.4",
      "--notes",
      "takt-core sidecar binaries (takt-core-sidecar-v1.3.4).",
    ]);
    NodeAssert.deepEqual(created[1], [
      "release",
      "upload",
      "takt-core-sidecar-v1.3.4",
      "/tmp/a",
      "/tmp/b",
      "--repo",
      "owner/repo",
      "--clobber",
    ]);

    const reused = buildGithubSidecarReleaseCommands({
      tag: "takt-core-sidecar-v1.3.4",
      repo: "owner/repo",
      releaseExists: true,
      files: ["/tmp/a"],
    });
    NodeAssert.equal(reused.length, 1);
    NodeAssert.equal(reused[0][1], "upload");
  },
);

NodeTest.test(
  "syncGeneratedSkills forwards --check, reports drift, and tracks regenerated files",
  () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-gen-skills-"));
    try {
      const adapterSrc = NodePath.join(tmp, "packages", "sap-ade-t3-adapter", "src");
      const scriptsDir = NodePath.join(tmp, "packages", "sap-ade-t3-adapter", "scripts");
      NodeFS.mkdirSync(adapterSrc, { recursive: true });
      NodeFS.mkdirSync(scriptsDir, { recursive: true });

      const worktreeFile = NodePath.join(adapterSrc, "taktWorktreeSkill.generated.ts");
      const abapFile = NodePath.join(adapterSrc, "taktAbapCodingSkill.generated.ts");
      NodeFS.writeFileSync(worktreeFile, "// worktree v1\n", "utf8");
      NodeFS.writeFileSync(abapFile, "// abap v1\n", "utf8");

      const fakeScript = NodePath.join(scriptsDir, "sync-skills.mjs");
      NodeFS.writeFileSync(
        fakeScript,
        `import * as fs from "node:fs";
const target = ${JSON.stringify(abapFile)};
const expected = "// abap v2\\n";
if (process.argv.includes("--check")) {
  if (fs.readFileSync(target, "utf8") !== expected) {
    console.error("taktAbapCodingSkill.generated.ts is out of sync.");
    process.exit(1);
  }
  console.log("Managed skills are in sync.");
} else {
  fs.writeFileSync(target, expected, "utf8");
  console.log("Generated taktAbapCodingSkill.generated.ts.");
}
`,
        "utf8",
      );

      const generatedPaths = [worktreeFile, abapFile];
      const checkBefore = syncGeneratedSkills({
        checkOnly: true,
        scriptPath: fakeScript,
        cwd: tmp,
        generatedPaths,
      });
      NodeAssert.equal(checkBefore.ran, true);
      NodeAssert.equal(checkBefore.ok, false);
      NodeAssert.deepEqual(checkBefore.changed, [
        "packages/sap-ade-t3-adapter/src/taktAbapCodingSkill.generated.ts",
      ]);

      const syncWrite = syncGeneratedSkills({
        checkOnly: false,
        scriptPath: fakeScript,
        cwd: tmp,
        generatedPaths,
      });
      NodeAssert.equal(syncWrite.ran, true);
      NodeAssert.equal(syncWrite.ok, true);
      NodeAssert.deepEqual(syncWrite.changed, [
        "packages/sap-ade-t3-adapter/src/taktAbapCodingSkill.generated.ts",
      ]);
      NodeAssert.equal(NodeFS.readFileSync(abapFile, "utf8"), "// abap v2\n");

      const checkAfter = syncGeneratedSkills({
        checkOnly: true,
        scriptPath: fakeScript,
        cwd: tmp,
        generatedPaths,
      });
      NodeAssert.equal(checkAfter.ran, true);
      NodeAssert.equal(checkAfter.ok, true);
      NodeAssert.deepEqual(checkAfter.changed, []);

      const syncNoop = syncGeneratedSkills({
        checkOnly: false,
        scriptPath: fakeScript,
        cwd: tmp,
        generatedPaths,
      });
      NodeAssert.equal(syncNoop.ran, true);
      NodeAssert.equal(syncNoop.ok, true);
      NodeAssert.deepEqual(syncNoop.changed, []);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

const makeValidMcpToolsContract = () => ({
  schemaVersion: 1,
  limits: {
    prCommitMaxSteps: 100,
    prCommitMaxPaths: 200,
    prCommitMaxCommitBodyChars: 8000,
    prCommitMaxPrBodyChars: 16000,
  },
  forbiddenForAgent: ["sap_pr_merge"],
  tools: [
    {
      name: "sap_pr_commit",
      description: "Commit changes to a SAP PR",
      source: "built-in",
      audience: "agent",
      readOnly: false,
      roleProfiles: ["full", "abap-author"],
      annotations: { readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          steps: { type: "array", minItems: 1, maxItems: 100 },
          paths: { type: "array", maxItems: 200 },
          commitBody: { type: "string", maxLength: 8000 },
          prBody: { type: "string", maxLength: 16000 },
          replaceSteps: { type: "boolean" },
        },
      },
    },
  ],
});

NodeTest.test(
  "sync-core.mjs copies and checks mcp-tools-contract.json, validates limits/ADR-0003, and preserves existing sidecar.lock.json without bin/manifest.json",
  async () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-mcp-contract-"));
    try {
      const source = NodePath.join(tmp, "source-core");
      const dest = NodePath.join(tmp, "dest-core");
      const fixture = makeSidecarManifest({ version: "1.7.1" });

      NodeFS.mkdirSync(NodePath.join(source, "src"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "ports.d.ts"),
        "export interface ContractPort {\n  readonly id: string\n}\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(source, "src", "mcp-tools-contract.json"),
        `${JSON.stringify(makeValidMcpToolsContract(), null, 2)}\n`,
      );

      // Seed existing valid sidecar.lock.json (source has no bin/manifest.json).
      NodeFS.mkdirSync(dest, { recursive: true });
      const lockText = `${JSON.stringify(
        {
          schemaVersion: 1,
          version: "1.7.1",
          sourceHash: fixture.manifest.sourceHash,
          packageName: "takt-core-sidecar",
          gitlabProjectPath: "agents/sap-ade/takt-core",
          githubReleaseTag: "takt-core-sidecar-v1.7.1",
          targets: fixture.targets,
        },
        null,
        2,
      )}\n`;
      NodeFS.writeFileSync(NodePath.join(dest, "sidecar.lock.json"), lockText, "utf8");

      const preCheck = await runSyncCore(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(preCheck.status, 1);
      NodeAssert.match(preCheck.stderr, /src\/contracts\/mcp-tools-contract\.json/);

      const synced = await runSyncCore(["--source", source, "--dest", dest]);
      NodeAssert.equal(synced.status, 0, synced.stderr);
      NodeAssert.equal(
        NodeFS.existsSync(NodePath.join(dest, "src", "contracts", "mcp-tools-contract.json")),
        true,
      );
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(dest, "sidecar.lock.json"), "utf8"),
        lockText,
      );

      const postCheck = await runSyncCore(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(postCheck.status, 0, postCheck.stderr);

      // Drifting prCommitMaxSteps in destination fails --check.
      const drifted = makeValidMcpToolsContract();
      drifted.tools[0].inputSchema.properties.steps.maxItems = 25;
      NodeFS.writeFileSync(
        NodePath.join(dest, "src", "contracts", "mcp-tools-contract.json"),
        `${JSON.stringify(drifted, null, 2)}\n`,
      );
      const driftCheck = await runSyncCore(["--source", source, "--dest", dest, "--check"]);
      NodeAssert.equal(driftCheck.status, 1);
      NodeAssert.match(driftCheck.stderr, /mcp-tools-contract\.json/);

      // Source contract with sap_pr_merge inside tools or missing from forbiddenForAgent fails validation.
      const badContract = makeValidMcpToolsContract();
      badContract.forbiddenForAgent = [];
      NodeAssert.throws(() => validateMcpToolsContract(badContract), /sap_pr_merge/);

      const leakedMerge = makeValidMcpToolsContract();
      leakedMerge.tools.push({
        name: "sap_pr_merge",
        inputSchema: { type: "object", properties: {} },
      });
      NodeAssert.throws(() => validateMcpToolsContract(leakedMerge), /sap_pr_merge/);

      const missingReplace = makeValidMcpToolsContract();
      delete missingReplace.tools[0].inputSchema.properties.replaceSteps;
      NodeAssert.throws(() => validateMcpToolsContract(missingReplace), /replaceSteps/);

      // Catalog parity helper catches sap_pr_merge leakage and limit mismatch.
      const valid = makeValidMcpToolsContract();
      NodeAssert.doesNotThrow(() =>
        validateMcpToolCatalogParity({
          contract: valid,
          catalogTools: valid.tools,
          forbiddenTools: new Set(["sap_pr_merge"]),
        }),
      );
      NodeAssert.throws(
        () =>
          validateMcpToolCatalogParity({
            contract: valid,
            catalogTools: [...valid.tools, { name: "sap_pr_merge" }],
            forbiddenTools: new Set(["sap_pr_merge"]),
          }),
        /sap_pr_merge/,
      );
      NodeAssert.throws(
        () =>
          validateMcpToolCatalogParity({
            contract: valid,
            catalogTools: [
              {
                name: "sap_pr_commit",
                inputSchema: {
                  properties: {
                    steps: { maxItems: 25 },
                    paths: { maxItems: 200 },
                    commitBody: { maxLength: 8000 },
                    prBody: { maxLength: 16000 },
                    replaceSteps: { type: "boolean" },
                  },
                },
              },
            ],
            forbiddenTools: new Set(["sap_pr_merge"]),
          }),
        /prCommitMaxSteps/,
      );
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
