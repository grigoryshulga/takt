// Shared zero-dependency validator and loader for the Takt takt-abap-coding skills bundle.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as RC from "./lib/releaseCommon.mjs";

const [Crypto, FS, Path] = [NodeCrypto, NodeFS, NodePath];
export const TAKT_ABAP_CODING_SLUG = "takt-abap-coding";
export const BUNDLE_FORMAT_VERSION = 1;
export const EXPECTED_TAKT_ABAP_CODING_FILE_COUNT = 9;
export const TAKT_SKILL_URI_SCHEME = "skill://takt";
export const SKILL_URI_PREFIX = `${TAKT_SKILL_URI_SCHEME}/${TAKT_ABAP_CODING_SLUG}`;

const must = (c, m) => RC.failIf(c, m, Error);
const REF_RE = /^references\/[^/]+\.md$/;
const FM_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const FM_NAME_RE = /^name:\s*(?:"takt-abap-coding"|takt-abap-coding)\s*$/m;
const BAD_PARTS = new Set("formatting.md linting.md tools tests agents".split(" "));
const BAD_CONTENT = [
  [
    "legacy tooling",
    /format_abap\.py|abap_formatter|node_modules\/\.bin\/abaplint|abap-repo-setup|ABAP-PROJECT\.md|formatting\.md|linting\.md/,
  ],
  ["manual transfer", /manual transfer/i],
  ["disallowed environment token", new RegExp(`\\b${["Q", "AS"].join("")}\\b`)],
  ["Cyrillic text", /[А-Яа-яЁё]/],
];

export const computeSha256Hex = (t) => Crypto.createHash("sha256").update(t, "utf8").digest("hex");
export const serializeTaktAbapCodingBundle = (b) => `${JSON.stringify(b, null, 2)}\n`;

export function computeManifestBundleSha256(skills) {
  const h = Crypto.createHash("sha256");
  for (const s of skills) {
    must(!RC.isRecord(s) || !Array.isArray(s.files), "Invalid skill entry in manifest.");
    for (const e of s.files) {
      must(
        !RC.isRecord(e) || typeof e.path !== "string" || typeof e.sha256 !== "string",
        "Invalid file entry in manifest.",
      );
      h.update(`${e.path}\0${e.sha256}\n`, "utf8");
    }
  }
  return h.digest("hex");
}

const isWithin = (p, c) => c === p || c.startsWith(p.endsWith(Path.sep) ? p : `${p}${Path.sep}`);

function assertSafeRealEntry(rootDir, rootReal, segs, type) {
  let cur = rootDir;
  const rel = segs.join("/");
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    must(!s || s === "." || s === ".." || s.includes("\\"), `Unsafe path segment: ${rel}`);
    cur = Path.join(cur, s);
    let st;
    try {
      st = FS.lstatSync(cur);
    } catch {
      throw new Error(`Missing path in skills bundle: ${rel}`);
    }
    must(st.isSymbolicLink(), `Symlink is not allowed in skills bundle: ${rel}`);
    const last = i === segs.length - 1;
    must((!last || type === "dir") && !st.isDirectory(), `Expected directory: ${rel}`);
    must(last && type === "file" && !st.isFile(), `Expected regular file: ${rel}`);
    must(!isWithin(rootReal, FS.realpathSync(cur)), `Path escapes skills bundle root: ${rel}`);
  }
  return cur;
}

export function validateRelativeSkillFilePath(rel) {
  must(
    typeof rel !== "string" || !rel || rel.startsWith("/") || /[\\\0]/.test(rel),
    `Disallowed path: ${String(rel)}`,
  );
  for (const s of rel.split("/")) {
    must(!s || s === "." || s === "..", `Disallowed path segment: ${rel}`);
    must(BAD_PARTS.has(s), `Forbidden skill file path: ${rel}`);
  }
  must(rel !== "SKILL.md" && !REF_RE.test(rel), `Unexpected skill file path: ${rel}`);
}

export function validateBundleFileContent(rel, content) {
  must(typeof content !== "string", `Invalid content in ${rel}.`);
  must(content.includes("\r"), `Disallowed CR/CRLF line ending in ${rel}.`);
  if (rel === "SKILL.md") {
    const m = FM_RE.exec(content);
    must(
      !m || !FM_NAME_RE.test(m[1]),
      `SKILL.md missing frontmatter name: ${TAKT_ABAP_CODING_SLUG}.`,
    );
  }
  for (const [lbl, pat] of BAD_CONTENT) must(pat.test(content), `Forbidden (${lbl}) in ${rel}.`);
}

export function validateTaktAbapCodingBundleObject(b) {
  must(
    !RC.isRecord(b) || b.formatVersion !== BUNDLE_FORMAT_VERSION,
    "Invalid takt-abap-coding bundle.",
  );
  must(
    typeof b.version !== "string" ||
      !b.version.trim() ||
      !RC.isSha256Hex(b.bundleSha256) ||
      b.slug !== TAKT_ABAP_CODING_SLUG,
    "Invalid bundle version, sha256, or slug.",
  );
  must(
    !Array.isArray(b.files) || b.files.length !== EXPECTED_TAKT_ABAP_CODING_FILE_COUNT,
    `Expected ${EXPECTED_TAKT_ABAP_CODING_FILE_COUNT} files.`,
  );
  const seen = new Set();
  b.files.forEach((f, i) => {
    must(!RC.isRecord(f), `Invalid file entry at ${i}.`);
    validateRelativeSkillFilePath(f.path);
    must(
      (i === 0 ? f.path !== "SKILL.md" : !f.path.startsWith("references/")) || seen.has(f.path),
      `Invalid or duplicate path: ${f.path}`,
    );
    seen.add(f.path);
    must(i > 1 && !(b.files[i - 1].path < f.path), `References not sorted at ${f.path}.`);
    const expUri = f.path === "SKILL.md" ? SKILL_URI_PREFIX : `${SKILL_URI_PREFIX}/${f.path}`;
    must(
      f.uri !== expUri || !RC.isSha256Hex(f.sha256) || !Number.isInteger(f.bytes) || f.bytes < 0,
      `Invalid metadata for ${f.path}.`,
    );
    validateBundleFileContent(f.path, f.content);
    must(Buffer.byteLength(f.content, "utf8") !== f.bytes, `Byte length mismatch: ${f.path}.`);
    must(computeSha256Hex(f.content) !== f.sha256, `SHA-256 mismatch: ${f.path}.`);
  });
  return b;
}

function collectDiskFiles(rootDir, rootReal, startSegs) {
  const startDir = assertSafeRealEntry(rootDir, rootReal, startSegs, "dir");
  const found = [];
  const walk = (dir, segs) => {
    for (const e of FS.readdirSync(dir, { withFileTypes: true })) {
      const [next, full] = [[...segs, e.name], Path.join(dir, e.name)];
      const [rel, st] = [next.join("/"), FS.lstatSync(full)];
      must(st.isSymbolicLink(), `Symlink is not allowed in skills bundle: ${rel}`);
      must(!isWithin(rootReal, FS.realpathSync(full)), `Path escapes root: ${rel}`);
      must(BAD_PARTS.has(e.name), `Forbidden entry in skills bundle: ${rel}`);
      if (st.isDirectory()) walk(full, next);
      else if (st.isFile()) found.push(rel);
      else throw new Error(`Unsupported filesystem entry: ${rel}`);
    }
  };
  walk(startDir, startSegs);
  return found.sort();
}

export function readTaktAbapCodingBundleFromSkillsBundleDir(dir) {
  let st;
  try {
    st = FS.lstatSync(dir);
  } catch {
    throw new Error(`Skills bundle directory does not exist: ${dir}`);
  }
  must(st.isSymbolicLink() || !st.isDirectory(), `Skills bundle must be a real dir: ${dir}`);
  const rootReal = FS.realpathSync(dir);
  const mPath = assertSafeRealEntry(dir, rootReal, ["skills-manifest.json"], "file");
  let m;
  try {
    m = JSON.parse(FS.readFileSync(mPath, "utf8"));
  } catch (e) {
    throw new Error(`Failed to parse skills-manifest.json: ${RC.errMsg(e)}`, { cause: e });
  }
  const bad =
    !RC.isRecord(m) ||
    m.format_version !== BUNDLE_FORMAT_VERSION ||
    typeof m.version !== "string" ||
    !m.version.trim() ||
    !RC.isSha256Hex(m.bundle_sha256);
  must(bad, "Invalid skills-manifest.json header.");
  must(
    m.uri_scheme !== undefined && m.uri_scheme !== TAKT_SKILL_URI_SCHEME,
    "Unsupported uri_scheme.",
  );
  must(!Array.isArray(m.skills) || !m.skills.length, "skills-manifest.json contains no skills.");
  const rec = computeManifestBundleSha256(m.skills);
  must(rec !== m.bundle_sha256, `bundle_sha256 mismatch: ${m.bundle_sha256} != ${rec}.`);
  const skill = m.skills.find((s) => s?.slug === TAKT_ABAP_CODING_SLUG);
  must(!skill || !Array.isArray(skill.files), `Manifest missing "${TAKT_ABAP_CODING_SLUG}".`);
  const prefix = `skills/${TAKT_ABAP_CODING_SLUG}/`;
  const expected = new Set();
  const files = skill.files.map((e) => {
    must(typeof e.path !== "string" || !e.path.startsWith(prefix), `Unexpected path: ${e.path}`);
    const relPath = e.path.slice(prefix.length);
    validateRelativeSkillFilePath(relPath);
    expected.add(e.path);
    const content = FS.readFileSync(
      assertSafeRealEntry(dir, rootReal, e.path.split("/"), "file"),
      "utf8",
    );
    return { path: relPath, uri: e.uri, sha256: e.sha256, bytes: e.bytes, content };
  });
  for (const p of collectDiskFiles(dir, rootReal, ["skills", TAKT_ABAP_CODING_SLUG]))
    must(!expected.has(p), `Unexpected extra file in skillsbundle: ${p}`);
  return validateTaktAbapCodingBundleObject({
    formatVersion: BUNDLE_FORMAT_VERSION,
    version: m.version,
    bundleSha256: m.bundle_sha256,
    slug: TAKT_ABAP_CODING_SLUG,
    files,
  });
}
