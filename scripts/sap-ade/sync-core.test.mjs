import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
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
  const abapDir = NodePath.join(bundleDir, "skills", "abap-coding");
  const refsDir = NodePath.join(abapDir, "references");
  NodeFS.mkdirSync(refsDir, { recursive: true });

  const fileContents = new Map();
  fileContents.set(
    "SKILL.md",
    overrides["SKILL.md"] ??
      '---\nname: abap-coding\ndescription: "Classic ABAP 7.02 conventions."\n---\n\n# ABAP coding\n',
  );
  for (const name of REFERENCE_NAMES) {
    const rel = `references/${name}`;
    fileContents.set(rel, overrides[rel] ?? `# ${name}\n\nClassic ABAP 7.02 rules.\n`);
  }

  const fileEntries = [];
  for (const [rel, content] of fileContents.entries()) {
    const fullPath = NodePath.join(abapDir, ...rel.split("/"));
    NodeFS.writeFileSync(fullPath, content, "utf8");
    const manifestPath = `skills/abap-coding/${rel}`;
    const uri =
      rel === "SKILL.md" ? "skill://sap-ade/abap-coding" : `skill://sap-ade/abap-coding/${rel}`;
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
      slug: "abap-coding",
      uri: "skill://sap-ade/abap-coding",
      name: "abap-coding",
      description: "Classic ABAP 7.02 conventions.",
      version: "1.2.5",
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
    version: "1.2.5",
    uri_scheme: "skill://sap-ade",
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
  "sync-core.mjs mirrors bin/ and src/*.d.{ts,mts} only and removes legacy vendor/ (without skillsbundle)",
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

NodeTest.test(
  "sync-core.mjs --skills-only syncs abap-coding.bundle.json without ports.d.ts and leaves bin/ and contracts/ untouched",
  () => {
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

      const preCheck = runSync(["--source", source, "--dest", dest, "--skills-only", "--check"]);
      NodeAssert.equal(preCheck.status, 1);
      NodeAssert.match(preCheck.stderr, /skills\/abap-coding\.bundle\.json/);

      const synced = runSync(["--source", source, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(synced.status, 0, synced.stderr);

      const bundleJsonPath = NodePath.join(dest, "skills", "abap-coding.bundle.json");
      NodeAssert.equal(NodeFS.existsSync(bundleJsonPath), true);
      const parsed = JSON.parse(NodeFS.readFileSync(bundleJsonPath, "utf8"));
      NodeAssert.equal(parsed.formatVersion, 1);
      NodeAssert.equal(parsed.slug, "abap-coding");
      NodeAssert.equal(parsed.bundleSha256, bundleSha256);
      NodeAssert.equal(parsed.files.length, 9);
      NodeAssert.equal(parsed.files[0].path, "SKILL.md");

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

      const postCheck = runSync(["--source", source, "--dest", dest, "--skills-only", "--check"]);
      NodeAssert.equal(postCheck.status, 0, postCheck.stderr);

      // Drift detection in --check.
      NodeFS.writeFileSync(
        bundleJsonPath,
        `${JSON.stringify({ ...parsed, version: "9.9.9" }, null, 2)}\n`,
      );
      const driftCheck = runSync(["--source", source, "--dest", dest, "--skills-only", "--check"]);
      NodeAssert.equal(driftCheck.status, 1);
      NodeAssert.match(driftCheck.stderr, /skills\/abap-coding\.bundle\.json/);

      // Missing skillsbundle with --skills-only must exit 1.
      const emptySource = NodePath.join(tmp, "empty-source");
      NodeFS.mkdirSync(emptySource, { recursive: true });
      const missingRes = runSync(["--source", emptySource, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(missingRes.status, 1);
      NodeAssert.match(missingRes.stderr, /skillsbundle/i);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "sync-core.mjs rejects invalid skillsbundle (formatting.md, symlinks, bad sha256, CRLF, bad bundle_sha256)",
  () => {
    const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-skills-invalid-"));
    try {
      const dest = NodePath.join(tmp, "dest");

      // 1. Extra formatting.md on disk.
      const srcFormatting = NodePath.join(tmp, "src-formatting");
      const { bundleDir: dirFormatting } = createSkillsBundleFixture(srcFormatting);
      NodeFS.writeFileSync(
        NodePath.join(dirFormatting, "skills", "abap-coding", "references", "formatting.md"),
        "# forbidden\n",
      );
      const resFormatting = runSync(["--source", srcFormatting, "--dest", dest, "--skills-only"]);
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
        "abap-coding",
        "references",
        "naming.md",
      );
      NodeFS.unlinkSync(targetRef);
      NodeFS.symlinkSync(outside, targetRef);
      const resSymlink = runSync(["--source", srcSymlink, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(resSymlink.status, 1);
      NodeAssert.match(resSymlink.stderr, /Symlink/i);

      // 3. Bad file sha256 (same byte length, altered content so SHA-256 mismatch is exercised).
      const srcBadSha = NodePath.join(tmp, "src-bad-sha");
      const { bundleDir: dirBadSha } = createSkillsBundleFixture(srcBadSha);
      const namingPath = NodePath.join(
        dirBadSha,
        "skills",
        "abap-coding",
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
      const resBadSha = runSync(["--source", srcBadSha, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(resBadSha.status, 1);
      NodeAssert.match(resBadSha.stderr, /SHA-256 mismatch/i);

      // 4. CRLF line endings.
      const srcCrlf = NodePath.join(tmp, "src-crlf");
      createSkillsBundleFixture(srcCrlf, {
        "references/naming.md": "# Naming\r\n\r\nBad CRLF.\r\n",
      });
      const resCrlf = runSync(["--source", srcCrlf, "--dest", dest, "--skills-only"]);
      NodeAssert.equal(resCrlf.status, 1);
      NodeAssert.match(resCrlf.stderr, /CR\/CRLF/i);

      // 5. Invalid aggregate bundle_sha256.
      const srcBadBundleSha = NodePath.join(tmp, "src-bad-bundle-sha");
      const { bundleDir: dirBadBundleSha, manifest } = createSkillsBundleFixture(srcBadBundleSha);
      NodeFS.writeFileSync(
        NodePath.join(dirBadBundleSha, "skills-manifest.json"),
        `${JSON.stringify({ ...manifest, bundle_sha256: "0".repeat(64) }, null, 2)}\n`,
      );
      const resBadBundleSha = runSync([
        "--source",
        srcBadBundleSha,
        "--dest",
        dest,
        "--skills-only",
      ]);
      NodeAssert.equal(resBadBundleSha.status, 1);
      NodeAssert.match(resBadBundleSha.stderr, /bundle_sha256 mismatch/i);
    } finally {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    }
  },
);
