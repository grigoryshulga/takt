// Shared zero-dependency validator and loader for the Takt takt-abap-coding skills bundle.
// Used by both scripts/sap-ade/sync-core.mjs and packages/sap-ade-t3-adapter/scripts/sync-skills.mjs.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const TAKT_ABAP_CODING_SLUG = "takt-abap-coding";
export const BUNDLE_FORMAT_VERSION = 1;
export const EXPECTED_TAKT_ABAP_CODING_FILE_COUNT = 9;
export const TAKT_SKILL_URI_SCHEME = "skill://takt";
export const SKILL_URI_PREFIX = `${TAKT_SKILL_URI_SCHEME}/${TAKT_ABAP_CODING_SLUG}`;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const REFERENCE_PATH_RE = /^references\/[^/]+\.md$/;
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const FRONTMATTER_NAME_RE = new RegExp(
  `^name:\\s*(?:"${TAKT_ABAP_CODING_SLUG}"|${TAKT_ABAP_CODING_SLUG})\\s*$`,
  "m",
);

const FORBIDDEN_RELATIVE_PARTS = new Set([
  "formatting.md",
  "linting.md",
  "tools",
  "tests",
  "agents",
]);

const FORBIDDEN_Q_ENV_TOKEN = ["Q", "AS"].join("");

const FORBIDDEN_CONTENT_CHECKS = [
  { label: "format_abap.py", pattern: /format_abap\.py/ },
  { label: "abap_formatter", pattern: /abap_formatter/ },
  { label: "node_modules/.bin/abaplint", pattern: /node_modules\/\.bin\/abaplint/ },
  { label: "abaplint", pattern: /abaplint/ },
  { label: "abap-repo-setup", pattern: /abap-repo-setup/ },
  { label: "ABAP-PROJECT.md", pattern: /ABAP-PROJECT\.md/ },
  { label: "formatting.md", pattern: /formatting\.md/ },
  { label: "linting.md", pattern: /linting\.md/ },
  { label: "manual transfer", pattern: /manual transfer/i },
  { label: "disallowed environment token", pattern: new RegExp(`\\b${FORBIDDEN_Q_ENV_TOKEN}\\b`) },
  { label: "Cyrillic text", pattern: /[А-Яа-яЁё]/ },
];

export const computeSha256Hex = (text) =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

export const computeManifestBundleSha256 = (skills) => {
  const digest = NodeCrypto.createHash("sha256");
  for (const skill of skills) {
    if (!skill || typeof skill !== "object" || !Array.isArray(skill.files)) {
      throw new Error("Invalid skill entry in skills-manifest.json.");
    }
    for (const entry of skill.files) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.path !== "string" ||
        typeof entry.sha256 !== "string"
      ) {
        throw new Error("Invalid file entry in skills-manifest.json.");
      }
      digest.update(`${entry.path}\0${entry.sha256}\n`, "utf8");
    }
  }
  return digest.digest("hex");
};

const isWithinPath = (parent, child) => {
  const prefix = parent.endsWith(NodePath.sep) ? parent : `${parent}${NodePath.sep}`;
  return child === parent || child.startsWith(prefix);
};

const assertSafeRealEntry = (rootDir, rootRealPath, segments, expectedType) => {
  let current = rootDir;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment || segment === "." || segment === ".." || segment.includes("\\")) {
      throw new Error(`Unsafe path segment in skills bundle: ${segments.join("/")}`);
    }
    current = NodePath.join(current, segment);
    let stat;
    try {
      stat = NodeFS.lstatSync(current);
    } catch {
      throw new Error(`Missing path in skills bundle: ${segments.join("/")}`);
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlink is not allowed in skills bundle: ${segments.join("/")}`);
    }
    const isLast = index === segments.length - 1;
    if (!isLast && !stat.isDirectory()) {
      throw new Error(
        `Expected directory in skills bundle: ${segments.slice(0, index + 1).join("/")}`,
      );
    }
    if (isLast) {
      if (expectedType === "file" && !stat.isFile()) {
        throw new Error(`Expected regular file in skills bundle: ${segments.join("/")}`);
      }
      if (expectedType === "dir" && !stat.isDirectory()) {
        throw new Error(`Expected directory in skills bundle: ${segments.join("/")}`);
      }
    }
    const real = NodeFS.realpathSync(current);
    if (!isWithinPath(rootRealPath, real)) {
      throw new Error(`Path escapes skills bundle root: ${segments.join("/")}`);
    }
  }
  return current;
};

export const validateRelativeSkillFilePath = (relPath) => {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error(`Invalid skill file path: ${String(relPath)}`);
  }
  if (relPath.startsWith("/") || relPath.includes("\\") || relPath.includes("\0")) {
    throw new Error(`Disallowed path syntax in skill file path: ${relPath}`);
  }
  const segments = relPath.split("/");
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`Disallowed path segment in skill file path: ${relPath}`);
    }
    if (FORBIDDEN_RELATIVE_PARTS.has(segment)) {
      throw new Error(`Forbidden skill file path: ${relPath}`);
    }
  }
  if (relPath !== "SKILL.md" && !REFERENCE_PATH_RE.test(relPath)) {
    throw new Error(
      `Unexpected skill file path (expected SKILL.md or references/*.md): ${relPath}`,
    );
  }
};

export const validateBundleFileContent = (relPath, content) => {
  if (typeof content !== "string") {
    throw new Error(`Invalid content for ${relPath}: expected string.`);
  }
  if (content.includes("\r")) {
    throw new Error(`Disallowed CR/CRLF line ending in ${relPath}.`);
  }
  if (relPath === "SKILL.md") {
    const match = FRONTMATTER_RE.exec(content);
    if (!match) {
      throw new Error("SKILL.md must begin with valid YAML frontmatter (--- at byte 0).");
    }
    if (!FRONTMATTER_NAME_RE.test(match[1])) {
      throw new Error(`SKILL.md frontmatter must declare name: ${TAKT_ABAP_CODING_SLUG}.`);
    }
  }
  for (const check of FORBIDDEN_CONTENT_CHECKS) {
    if (check.pattern.test(content)) {
      throw new Error(`Forbidden token (${check.label}) detected in ${relPath}.`);
    }
  }
};

export const validateTaktAbapCodingBundleObject = (bundle) => {
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("takt-abap-coding bundle must be a JSON object.");
  }
  if (bundle.formatVersion !== BUNDLE_FORMAT_VERSION) {
    throw new Error(
      `Unsupported takt-abap-coding bundle formatVersion: ${String(bundle.formatVersion)}`,
    );
  }
  if (typeof bundle.version !== "string" || bundle.version.trim().length === 0) {
    throw new Error("Missing or invalid takt-abap-coding bundle version.");
  }
  if (typeof bundle.bundleSha256 !== "string" || !SHA256_HEX_RE.test(bundle.bundleSha256)) {
    throw new Error("Missing or invalid takt-abap-coding bundleSha256.");
  }
  if (bundle.slug !== TAKT_ABAP_CODING_SLUG) {
    throw new Error(`Unexpected takt-abap-coding bundle slug: ${String(bundle.slug)}`);
  }
  if (
    !Array.isArray(bundle.files) ||
    bundle.files.length !== EXPECTED_TAKT_ABAP_CODING_FILE_COUNT
  ) {
    throw new Error(
      `Expected exactly ${EXPECTED_TAKT_ABAP_CODING_FILE_COUNT} files in takt-abap-coding bundle, got ${Array.isArray(bundle.files) ? bundle.files.length : typeof bundle.files}.`,
    );
  }

  const seenPaths = new Set();
  for (let index = 0; index < bundle.files.length; index += 1) {
    const file = bundle.files[index];
    if (!file || typeof file !== "object" || Array.isArray(file)) {
      throw new Error(`Invalid file entry at index ${index} in takt-abap-coding bundle.`);
    }
    validateRelativeSkillFilePath(file.path);
    if (index === 0 && file.path !== "SKILL.md") {
      throw new Error(`First file in takt-abap-coding bundle must be SKILL.md, got ${file.path}.`);
    }
    if (index > 0 && !file.path.startsWith("references/")) {
      throw new Error(`Expected references/*.md at index ${index}, got ${file.path}.`);
    }
    if (seenPaths.has(file.path)) {
      throw new Error(`Duplicate file path in takt-abap-coding bundle: ${file.path}`);
    }
    seenPaths.add(file.path);
    if (index > 1 && !(bundle.files[index - 1].path < file.path)) {
      throw new Error(
        `References in takt-abap-coding bundle must be strictly sorted lexicographically (${bundle.files[index - 1].path} >= ${file.path}).`,
      );
    }

    const expectedUri =
      file.path === "SKILL.md" ? SKILL_URI_PREFIX : `${SKILL_URI_PREFIX}/${file.path}`;
    if (file.uri !== expectedUri) {
      throw new Error(
        `Invalid URI for ${file.path}: expected ${expectedUri}, got ${String(file.uri)}.`,
      );
    }
    if (typeof file.sha256 !== "string" || !SHA256_HEX_RE.test(file.sha256)) {
      throw new Error(`Invalid sha256 for ${file.path}.`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes < 0) {
      throw new Error(`Invalid byte length for ${file.path}.`);
    }

    validateBundleFileContent(file.path, file.content);

    const actualBytes = Buffer.byteLength(file.content, "utf8");
    if (actualBytes !== file.bytes) {
      throw new Error(
        `Byte length mismatch for ${file.path}: manifest=${file.bytes}, actual=${actualBytes}.`,
      );
    }
    const actualSha256 = computeSha256Hex(file.content);
    if (actualSha256 !== file.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${file.path}: manifest=${file.sha256}, actual=${actualSha256}.`,
      );
    }
  }

  return bundle;
};

const collectDiskFilesNoSymlinks = (rootDir, rootRealPath, startSegments) => {
  const startDir = assertSafeRealEntry(rootDir, rootRealPath, startSegments, "dir");
  const found = [];
  const walk = (currentDir, currentSegments) => {
    for (const entry of NodeFS.readdirSync(currentDir, { withFileTypes: true })) {
      const nextSegments = [...currentSegments, entry.name];
      const fullPath = NodePath.join(currentDir, entry.name);
      const stat = NodeFS.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink is not allowed in skills bundle: ${nextSegments.join("/")}`);
      }
      const real = NodeFS.realpathSync(fullPath);
      if (!isWithinPath(rootRealPath, real)) {
        throw new Error(`Path escapes skills bundle root: ${nextSegments.join("/")}`);
      }
      if (FORBIDDEN_RELATIVE_PARTS.has(entry.name)) {
        throw new Error(`Forbidden entry in skills bundle: ${nextSegments.join("/")}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath, nextSegments);
      } else if (stat.isFile()) {
        found.push(nextSegments.join("/"));
      } else {
        throw new Error(`Unsupported filesystem entry in skills bundle: ${nextSegments.join("/")}`);
      }
    }
  };
  walk(startDir, startSegments);
  return found.sort();
};

export const readTaktAbapCodingBundleFromSkillsBundleDir = (skillsBundleDir) => {
  let rootStat;
  try {
    rootStat = NodeFS.lstatSync(skillsBundleDir);
  } catch {
    throw new Error(`Skills bundle directory does not exist: ${skillsBundleDir}`);
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(
      `Skills bundle path must be a real directory (not a symlink): ${skillsBundleDir}`,
    );
  }
  const rootRealPath = NodeFS.realpathSync(skillsBundleDir);

  const manifestPath = assertSafeRealEntry(
    skillsBundleDir,
    rootRealPath,
    ["skills-manifest.json"],
    "file",
  );
  let manifest;
  try {
    manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Failed to parse skills-manifest.json: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("skills-manifest.json must contain a JSON object.");
  }
  if (manifest.format_version !== BUNDLE_FORMAT_VERSION) {
    throw new Error(
      `Unsupported skills-manifest.json format_version: ${String(manifest.format_version)}`,
    );
  }
  if (typeof manifest.version !== "string" || manifest.version.trim().length === 0) {
    throw new Error("Missing or invalid version in skills-manifest.json.");
  }
  if (manifest.uri_scheme !== undefined && manifest.uri_scheme !== TAKT_SKILL_URI_SCHEME) {
    throw new Error(
      `Unsupported skills-manifest.json uri_scheme: ${String(manifest.uri_scheme)}; expected ${TAKT_SKILL_URI_SCHEME}.`,
    );
  }
  if (typeof manifest.bundle_sha256 !== "string" || !SHA256_HEX_RE.test(manifest.bundle_sha256)) {
    throw new Error("Missing or invalid bundle_sha256 in skills-manifest.json.");
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    throw new Error("skills-manifest.json contains no skills.");
  }
  const recomputedBundleSha256 = computeManifestBundleSha256(manifest.skills);
  if (recomputedBundleSha256 !== manifest.bundle_sha256) {
    throw new Error(
      `skills-manifest.json bundle_sha256 mismatch: manifest=${manifest.bundle_sha256}, computed=${recomputedBundleSha256}.`,
    );
  }

  const taktAbapCodingSkill = manifest.skills.find(
    (skill) => skill?.slug === TAKT_ABAP_CODING_SLUG,
  );
  if (!taktAbapCodingSkill || !Array.isArray(taktAbapCodingSkill.files)) {
    throw new Error(`skills-manifest.json does not contain skill "${TAKT_ABAP_CODING_SLUG}".`);
  }

  const expectedDiskPaths = new Set();
  const files = [];
  const skillPathPrefix = `skills/${TAKT_ABAP_CODING_SLUG}/`;

  for (const entry of taktAbapCodingSkill.files) {
    if (typeof entry.path !== "string" || !entry.path.startsWith(skillPathPrefix)) {
      throw new Error(
        `Unexpected file path in ${TAKT_ABAP_CODING_SLUG} manifest entry: ${String(entry.path)}`,
      );
    }
    const relPath = entry.path.slice(skillPathPrefix.length);
    validateRelativeSkillFilePath(relPath);
    expectedDiskPaths.add(entry.path);

    const filePath = assertSafeRealEntry(
      skillsBundleDir,
      rootRealPath,
      entry.path.split("/"),
      "file",
    );
    const content = NodeFS.readFileSync(filePath, "utf8");
    files.push({
      path: relPath,
      uri: entry.uri,
      sha256: entry.sha256,
      bytes: entry.bytes,
      content,
    });
  }

  const actualDiskPaths = collectDiskFilesNoSymlinks(skillsBundleDir, rootRealPath, [
    "skills",
    TAKT_ABAP_CODING_SLUG,
  ]);
  for (const diskPath of actualDiskPaths) {
    if (!expectedDiskPaths.has(diskPath)) {
      throw new Error(
        `Unexpected extra file in skillsbundle/${TAKT_ABAP_CODING_SLUG}: ${diskPath}`,
      );
    }
  }

  return validateTaktAbapCodingBundleObject({
    formatVersion: BUNDLE_FORMAT_VERSION,
    version: manifest.version,
    bundleSha256: manifest.bundle_sha256,
    slug: TAKT_ABAP_CODING_SLUG,
    files,
  });
};

export const serializeTaktAbapCodingBundle = (bundle) => `${JSON.stringify(bundle, null, 2)}\n`;
