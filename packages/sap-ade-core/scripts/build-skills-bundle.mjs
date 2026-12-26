#!/usr/bin/env node
// Zero-dependency validator and manifest generator for the canonical built-in
// Takt MCP skills bundle (sidecar/internal/agentmcp/skillsbundle).
//
// Runs on plain Node.js (node:22-alpine) without Python or npm dependencies.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const { createHash, randomBytes } = NodeCrypto;
const { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } =
  NodeFS;
const path = NodePath;
const { fileURLToPath } = NodeURL;
const { parseArgs } = NodeUtil;

export const FORMAT_VERSION = 1;
export const URI_SCHEME = "skill://takt";
export const MANIFEST_FILENAME = "skills-manifest.json";

export const EXPECTED_SLUGS = Object.freeze([
  "takt-abap-coding",
  "takt-atc-fix",
  "takt-data-explorer",
  "takt-investigation",
  "takt-workflow",
]);

export const SKILL_DEPENDENCIES = Object.freeze({
  "takt-abap-coding": Object.freeze([]),
  "takt-atc-fix": Object.freeze(["takt-abap-coding"]),
  "takt-data-explorer": Object.freeze([]),
  "takt-investigation": Object.freeze([]),
  "takt-workflow": Object.freeze([
    "takt-abap-coding",
    "takt-atc-fix",
    "takt-data-explorer",
    "takt-investigation",
  ]),
});

export const MIME_TYPES = Object.freeze({
  ".md": "text/markdown",
  ".json": "application/json",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".txt": "text/plain",
  ".abap": "text/plain",
});

export const ALLOWED_URL_HOSTS = Object.freeze([
  "help.sap.com",
  "sap-pr.local",
  "example.com",
  "example.org",
  "example.net",
  "localhost",
  "127.0.0.1",
  "modelcontextprotocol.io",
]);

export const ALLOWED_SKILL_SUBDIRS = Object.freeze(["references", "assets"]);
export const FORBIDDEN_SEGMENTS = Object.freeze(["__pycache__", "tests", "tools", "agents"]);
export const FORBIDDEN_BASENAMES = Object.freeze(["formatting.md", "linting.md"]);
export const FORBIDDEN_EXTENSIONS = Object.freeze([".pyc", ".pyo"]);

// Tokens tied to disk-only local toolchains that must never leak into the MCP coding skill.
export const ABAP_CODING_FORBIDDEN_TOKENS = Object.freeze([
  "format_abap.py",
  "abap_formatter",
  "node_modules/.bin/abaplint",
  "abap-repo-setup",
  "abap-project.md",
  "formatting.md",
  "linting.md",
  "manual transfer",
  "disk-only skill",
  "no_macros.exclude",
]);

const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const CYRILLIC_RE = /[А-Яа-яЁё]/;
const LEGACY_PATTERNS = Object.freeze([
  { re: /\bQAS\b/i, label: "legacy QAS system alias" },
  {
    re: /\b(?:DEV|TEST|PRD|PROD|Q[A-Z0-9]{2})\s*[/:-]?\s*\d{3}\b/i,
    label: "system/client number pair",
  },
  { re: /\b(?:client|mandant)\s+\d{3}\b/i, label: "client/mandant number" },
  { re: /\b(?:env|targetEnv)\s*[:=]\s*["']?Q[A-Z0-9]{2}\b/i, label: "legacy Q.. targetEnv alias" },
]);
const INTERNAL_TLD_RE = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ru|corp|internal|intra|lan)\b/i;
const CORPORATE_SUBDOMAIN_RE = /\b(?:gl|git|jira|confluence)\.[a-z0-9-]+\.[a-z]{2,}\b/i;
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const FENCED_CODE_RE = /^[ \t]*```[\s\S]*?^[ \t]*```[^\n]*/gm;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const MD_LINK_RE = /\]\(([^)]*)\)/g;

const MANIFEST_KEYS = Object.freeze([
  "format_version",
  "version",
  "uri_scheme",
  "bundle_sha256",
  "skills",
]);
const SKILL_KEYS = Object.freeze([
  "slug",
  "uri",
  "name",
  "description",
  "version",
  "dependencies",
  "files",
]);
const FILE_KEYS = Object.freeze(["path", "uri", "mimeType", "sha256", "bytes"]);

const scriptPath = fileURLToPath(import.meta.url);
export const DEFAULT_ROOT = path.resolve(path.dirname(scriptPath), "..");

/** Aggregated validation failure carrying every detected issue. */
export class SkillsBundleError extends Error {
  constructor(issues) {
    const list = Array.isArray(issues) ? issues : [String(issues)];
    super(`skills bundle validation failed:\n- ${list.join("\n- ")}`);
    this.name = "SkillsBundleError";
    this.issues = list;
  }
}

export function resolveBundlePaths(options = {}) {
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  const bundleDir = path.resolve(
    options.bundleDir ?? path.join(root, "sidecar", "internal", "agentmcp", "skillsbundle"),
  );
  return {
    root,
    bundleDir,
    skillsDir: path.join(bundleDir, "skills"),
    manifestPath: path.join(bundleDir, MANIFEST_FILENAME),
  };
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic file order: SKILL.md first, then lexicographic POSIX paths. */
export function compareSkillFilePaths(a, b) {
  const aSkill = a === "SKILL.md" || (a.endsWith("/SKILL.md") && a.split("/").length === 3);
  const bSkill = b === "SKILL.md" || (b.endsWith("/SKILL.md") && b.split("/").length === 3);
  if (aSkill !== bSkill) return aSkill ? -1 : 1;
  return compareStrings(a, b);
}

/**
 * SHA-256 over `${path}\0${sha256}\n` for every file in manifest order.
 * Must match buildSkillsCatalog in sidecar/internal/agentmcp/skills.go.
 */
export function computeBundleSha256(skills) {
  const hasher = createHash("sha256");
  for (const skill of skills) {
    for (const entry of skill.files) {
      hasher.update(`${entry.path}\0${entry.sha256}\n`, "utf8");
    }
  }
  return hasher.digest("hex");
}

export function readPackageVersion(root) {
  const pkgPath = path.join(root, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (err) {
    throw new SkillsBundleError([`cannot read ${pkgPath}: ${err.message}`]);
  }
  if (typeof pkg.version !== "string" || pkg.version.trim() === "") {
    throw new SkillsBundleError([`${pkgPath} has no non-empty "version" string`]);
  }
  return pkg.version;
}

/** lstat-based probe: "missing" only on ENOENT, so dangling symlinks are still reported as symlinks. */
function pathKind(p) {
  let st;
  try {
    st = lstatSync(p);
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return "missing";
    throw err;
  }
  if (st.isSymbolicLink()) return "symlink";
  if (st.isDirectory()) return "dir";
  if (st.isFile()) return "file";
  return "other";
}

function hasUnsafePathChars(name) {
  return name.includes("\\") || name.includes("\0") || name === ".." || name === ".";
}

function checkSegments(relPosix, issues) {
  const segments = relPosix.split("/");
  let ok = true;
  for (const seg of segments) {
    if (seg === "" || hasUnsafePathChars(seg) || path.isAbsolute(seg)) {
      issues.push(`unsafe path segment in ${relPosix}`);
      return false;
    }
    if (seg.startsWith(".")) {
      issues.push(`hidden path segment is not allowed: ${relPosix}`);
      ok = false;
    }
    if (FORBIDDEN_SEGMENTS.includes(seg)) {
      issues.push(`forbidden path segment "${seg}": ${relPosix}`);
      ok = false;
    }
  }
  const base = segments[segments.length - 1];
  if (FORBIDDEN_BASENAMES.includes(base)) {
    issues.push(`forbidden file: ${relPosix}`);
    ok = false;
  }
  const ext = path.posix.extname(base).toLowerCase();
  if (FORBIDDEN_EXTENSIONS.includes(ext)) {
    issues.push(`forbidden file extension "${ext}": ${relPosix}`);
    ok = false;
  }
  return ok;
}

function walkSkillDir(absDir, relInside, realBundle, out, issues, slug) {
  for (const dirent of readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
    compareStrings(a.name, b.name),
  )) {
    const childRel = relInside ? `${relInside}/${dirent.name}` : dirent.name;
    const displayRel = `skills/${slug}/${childRel}`;
    const abs = path.join(absDir, dirent.name);
    if (dirent.isSymbolicLink()) {
      issues.push(`symlinks are not allowed: ${displayRel}`);
      continue;
    }
    if (!checkSegments(childRel, issues)) continue;
    if (dirent.isDirectory()) {
      if (!relInside && !ALLOWED_SKILL_SUBDIRS.includes(dirent.name)) {
        issues.push(
          `unexpected directory (only references/ and assets/ are allowed): ${displayRel}`,
        );
        continue;
      }
      walkSkillDir(abs, childRel, realBundle, out, issues, slug);
      continue;
    }
    if (!dirent.isFile()) {
      issues.push(`not a regular file: ${displayRel}`);
      continue;
    }
    if (!relInside && dirent.name !== "SKILL.md") {
      issues.push(`unexpected file at skill root (only SKILL.md is allowed): ${displayRel}`);
      continue;
    }
    const real = realpathSync(abs);
    if (!real.startsWith(realBundle + path.sep)) {
      issues.push(`path escapes bundle directory: ${displayRel}`);
      continue;
    }
    const ext = path.posix.extname(dirent.name).toLowerCase();
    const mimeType = MIME_TYPES[ext];
    if (!mimeType) {
      issues.push(`unsupported file extension "${ext || "(none)"}": ${displayRel}`);
      continue;
    }
    out.push({ slug, relInside: childRel, abs, mimeType, raw: readFileSync(abs) });
  }
}

function collectBundleFiles(paths, issues) {
  const { bundleDir, skillsDir } = paths;
  const bundleKind = pathKind(bundleDir);
  if (bundleKind === "missing") {
    issues.push(`bundle directory does not exist: ${bundleDir}`);
    return [];
  }
  if (bundleKind !== "dir") {
    issues.push(`bundle directory must be a real directory (no symlinks): ${bundleDir}`);
    return [];
  }
  const skillsKind = pathKind(skillsDir);
  if (skillsKind === "missing") {
    issues.push(`skills directory does not exist: ${skillsDir}`);
    return [];
  }
  if (skillsKind !== "dir") {
    issues.push(`skills/ must be a real directory: ${skillsDir}`);
    return [];
  }
  const realBundle = realpathSync(bundleDir);
  const files = [];
  const found = new Set();
  for (const dirent of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) =>
    compareStrings(a.name, b.name),
  )) {
    const display = `skills/${dirent.name}`;
    if (dirent.isSymbolicLink()) {
      issues.push(`symlinks are not allowed: ${display}`);
      continue;
    }
    if (!dirent.isDirectory()) {
      issues.push(`unexpected file directly in skills/: ${display}`);
      continue;
    }
    if (!EXPECTED_SLUGS.includes(dirent.name)) {
      issues.push(`unexpected skill directory: ${display}`);
      continue;
    }
    found.add(dirent.name);
    walkSkillDir(path.join(skillsDir, dirent.name), "", realBundle, files, issues, dirent.name);
  }
  for (const slug of EXPECTED_SLUGS) {
    if (!found.has(slug)) issues.push(`missing skill directory: skills/${slug}`);
  }
  return files;
}

export function parseFrontmatter(text) {
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return { ok: false, error: "missing YAML frontmatter" };
  const body = match[1];
  const nameLine = /^name:[ \t]*(.*)$/m.exec(body);
  const descLine = /^description:[ \t]*(.*)$/m.exec(body);
  const result = { ok: true, name: undefined, description: undefined, errors: [] };
  if (!nameLine) {
    result.errors.push("frontmatter is missing name");
  } else {
    const rawName = nameLine[1].trim();
    if (rawName.startsWith('"')) {
      try {
        result.name = JSON.parse(rawName);
      } catch {
        result.errors.push("frontmatter name is not a valid JSON string");
      }
    } else {
      result.name = rawName;
    }
  }
  if (!descLine) {
    result.errors.push("frontmatter is missing description");
  } else {
    const rawDesc = descLine[1].trim();
    if (!rawDesc.startsWith('"')) {
      result.errors.push("frontmatter description must be a double-quoted string");
    } else {
      try {
        const parsed = JSON.parse(rawDesc);
        if (typeof parsed !== "string" || parsed.trim() === "") {
          result.errors.push("frontmatter description must be a non-empty string");
        } else {
          result.description = parsed;
        }
      } catch {
        result.errors.push("frontmatter description is not a valid double-quoted JSON string");
      }
    }
  }
  if (result.errors.length > 0) result.ok = false;
  return result;
}

function checkTextHygiene(display, text, isMarkdown, issues) {
  if (text.includes("\r"))
    issues.push(`CR (\\r) line endings are not allowed (LF only): ${display}`);
  if (CYRILLIC_RE.test(text)) issues.push(`Cyrillic text is not allowed: ${display}`);
  if (isMarkdown && text.includes("[TODO")) issues.push(`[TODO marker is not allowed: ${display}`);
  for (const { re, label } of LEGACY_PATTERNS) {
    const m = re.exec(text);
    if (m) issues.push(`${label} is not allowed ("${m[0]}"): ${display}`);
  }
  for (const m of text.matchAll(URL_RE)) {
    const rawUrl = m[0].replace(/[.,;:!?]+$/, "");
    let host;
    try {
      host = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      issues.push(`malformed URL "${rawUrl}": ${display}`);
      continue;
    }
    if (!ALLOWED_URL_HOSTS.includes(host))
      issues.push(`URL host "${host}" is not in the allowlist: ${display}`);
  }
  const tld = INTERNAL_TLD_RE.exec(text);
  if (tld) issues.push(`internal/corporate domain is not allowed ("${tld[0]}"): ${display}`);
  const sub = CORPORATE_SUBDOMAIN_RE.exec(text);
  if (sub) issues.push(`corporate subdomain is not allowed ("${sub[0]}"): ${display}`);
}

export function extractRelativeLinks(markdown) {
  const stripped = markdown.replace(FENCED_CODE_RE, "").replace(INLINE_CODE_RE, "");
  const links = [];
  for (const m of stripped.matchAll(MD_LINK_RE)) {
    let target = m[1].trim();
    if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1).trim();
    target = target.split(/\s+/)[0] ?? "";
    if (target === "" || target.includes(":") || target.startsWith("#")) continue;
    const hash = target.indexOf("#");
    if (hash >= 0) target = target.slice(0, hash);
    if (target === "") continue;
    links.push(target);
  }
  return links;
}

function findCycle(nodes, edges) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map(nodes.map((n) => [n, WHITE]));
  const stack = [];
  const visit = (node) => {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      const c = color.get(next) ?? WHITE;
      if (c === GRAY) return [...stack.slice(stack.indexOf(next)), next];
      if (c === WHITE) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    color.set(node, BLACK);
    return null;
  };
  for (const node of nodes) {
    if (color.get(node) === WHITE) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
  }
  return null;
}

function validateDependencies(issues) {
  const edges = new Map();
  for (const slug of EXPECTED_SLUGS) {
    const deps = SKILL_DEPENDENCIES[slug];
    if (!Array.isArray(deps)) {
      issues.push(`missing dependency declaration for ${slug}`);
      continue;
    }
    const sorted = [...new Set(deps)].sort(compareStrings);
    if (sorted.length !== deps.length || sorted.some((d, i) => d !== deps[i])) {
      issues.push(`dependencies of ${slug} must be sorted and unique`);
    }
    for (const dep of deps) {
      if (dep === slug) issues.push(`skill ${slug} depends on itself`);
      else if (!EXPECTED_SLUGS.includes(dep))
        issues.push(`skill ${slug} depends on unknown skill ${dep}`);
    }
    edges.set(slug, deps);
  }
  const cycle = findCycle([...EXPECTED_SLUGS], edges);
  if (cycle) issues.push(`dependency cycle: ${cycle.join(" -> ")}`);
}

function validateContentAndLinks(files, issues) {
  const known = new Set(files.map((f) => `${f.slug}/${f.relInside}`));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const edges = new Map();
  const meta = new Map();
  for (const file of files) {
    const key = `${file.slug}/${file.relInside}`;
    const display = `skills/${key}`;
    let text;
    try {
      text = decoder.decode(file.raw);
    } catch {
      issues.push(`file is not valid UTF-8: ${display}`);
      continue;
    }
    const isMarkdown = file.mimeType === "text/markdown";
    checkTextHygiene(display, text, isMarkdown, issues);
    if (file.mimeType === "application/json") {
      try {
        JSON.parse(text);
      } catch (err) {
        issues.push(`invalid JSON (${err.message}): ${display}`);
      }
    }
    if (file.slug === "takt-abap-coding") {
      const lower = text.toLowerCase();
      for (const token of ABAP_CODING_FORBIDDEN_TOKENS) {
        if (lower.includes(token))
          issues.push(`forbidden token "${token}" in takt-abap-coding: ${display}`);
      }
    }
    if (file.relInside === "SKILL.md") {
      const fm = parseFrontmatter(text);
      if (!fm.ok && fm.error) {
        issues.push(`${fm.error}: ${display}`);
      } else {
        for (const e of fm.errors) issues.push(`${e}: ${display}`);
        if (fm.name !== undefined) {
          if (fm.name !== file.slug)
            issues.push(`frontmatter name "${fm.name}" must equal slug "${file.slug}": ${display}`);
          if (!SLUG_RE.test(fm.name))
            issues.push(`frontmatter name "${fm.name}" is not a valid slug: ${display}`);
        }
        if (fm.description !== undefined) meta.set(file.slug, { description: fm.description });
      }
    }
    if (!isMarkdown) continue;
    const targets = new Set();
    for (const link of extractRelativeLinks(text)) {
      if (link.includes("\\") || link.includes("\0") || link.startsWith("/")) {
        issues.push(`unsafe relative link "${link}": ${display}`);
        continue;
      }
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(key), link));
      if (resolved === ".." || resolved.startsWith("../") || path.posix.isAbsolute(resolved)) {
        issues.push(`relative link "${link}" escapes skills/: ${display}`);
        continue;
      }
      if (!known.has(resolved)) {
        issues.push(`broken relative link "${link}" (resolves to skills/${resolved}): ${display}`);
        continue;
      }
      targets.add(resolved);
    }
    edges.set(key, [...targets].sort(compareStrings));
  }
  const cycle = findCycle([...known].sort(compareStrings), edges);
  if (cycle) issues.push(`relative Markdown link cycle: ${cycle.join(" -> ")}`);
  return meta;
}

/** Validates skills/ and returns the expected manifest object (throws SkillsBundleError). */
export function buildSkillsManifest(options = {}) {
  const paths = resolveBundlePaths(options);
  const issues = [];
  const version = readPackageVersion(paths.root);
  validateDependencies(issues);
  const files = collectBundleFiles(paths, issues);
  for (const slug of EXPECTED_SLUGS) {
    if (
      !files.some((f) => f.slug === slug && f.relInside === "SKILL.md") &&
      pathKind(path.join(paths.skillsDir, slug)) === "dir"
    ) {
      issues.push(`missing SKILL.md: skills/${slug}/SKILL.md`);
    }
  }
  const meta = validateContentAndLinks(files, issues);
  if (issues.length > 0) throw new SkillsBundleError(issues);

  const skills = EXPECTED_SLUGS.map((slug) => {
    const uri = `${URI_SCHEME}/${slug}`;
    const entries = files
      .filter((f) => f.slug === slug)
      .map((f) => ({
        path: `skills/${slug}/${f.relInside}`,
        uri: f.relInside === "SKILL.md" ? uri : `${uri}/${f.relInside}`,
        mimeType: f.mimeType,
        sha256: sha256Hex(f.raw),
        bytes: f.raw.length,
      }))
      .sort((a, b) => compareSkillFilePaths(a.path, b.path));
    return {
      slug,
      uri,
      name: slug,
      description: meta.get(slug).description,
      version,
      dependencies: [...SKILL_DEPENDENCIES[slug]],
      files: entries,
    };
  });
  return {
    format_version: FORMAT_VERSION,
    version,
    uri_scheme: URI_SCHEME,
    bundle_sha256: computeBundleSha256(skills),
    skills,
  };
}

export function serializeManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2).replace(/"dependencies": \[\n\s+("[^"\n]+")\n\s+\]/g, '"dependencies": [$1]')}\n`;
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function checkExactKeys(obj, keys, where, errors) {
  const actual = Object.keys(obj);
  const extra = actual.filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !actual.includes(k));
  if (extra.length > 0) errors.push(`${where}: unexpected keys ${extra.join(", ")}`);
  if (missing.length > 0) errors.push(`${where}: missing keys ${missing.join(", ")}`);
  return extra.length === 0 && missing.length === 0;
}

function isSafeManifestPath(p) {
  if (
    typeof p !== "string" ||
    p === "" ||
    p.includes("\\") ||
    p.includes("\0") ||
    p.startsWith("/")
  )
    return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Returns a list of schema violations for a parsed skills-manifest.json (empty when valid). */
export function validateSkillsManifestSchema(manifest) {
  const errors = [];
  if (!isPlainObject(manifest)) return ["manifest: must be a JSON object"];
  checkExactKeys(manifest, MANIFEST_KEYS, "manifest", errors);
  if (manifest.format_version !== FORMAT_VERSION)
    errors.push(`manifest.format_version: must be ${FORMAT_VERSION}`);
  if (typeof manifest.version !== "string" || manifest.version.trim() === "")
    errors.push("manifest.version: must be a non-empty string");
  if (manifest.uri_scheme !== URI_SCHEME)
    errors.push(`manifest.uri_scheme: must be "${URI_SCHEME}"`);
  if (typeof manifest.bundle_sha256 !== "string" || !SHA256_RE.test(manifest.bundle_sha256)) {
    errors.push("manifest.bundle_sha256: must be 64 lowercase hex characters");
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    errors.push("manifest.skills: must be a non-empty array");
    return errors;
  }
  const slugs = [];
  let filesValid = true;
  manifest.skills.forEach((skill, i) => {
    const where = `manifest.skills[${i}]`;
    if (!isPlainObject(skill)) {
      errors.push(`${where}: must be an object`);
      filesValid = false;
      return;
    }
    checkExactKeys(skill, SKILL_KEYS, where, errors);
    const slug = skill.slug;
    if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
      errors.push(`${where}.slug: invalid slug`);
      filesValid = false;
      return;
    }
    slugs.push(slug);
    const uri = `${URI_SCHEME}/${slug}`;
    if (skill.uri !== uri) errors.push(`${where}.uri: must be "${uri}"`);
    if (skill.name !== slug) errors.push(`${where}.name: must equal slug`);
    if (typeof skill.description !== "string" || skill.description.trim() === "")
      errors.push(`${where}.description: must be a non-empty string`);
    if (typeof skill.version !== "string" || skill.version !== manifest.version)
      errors.push(`${where}.version: must equal manifest.version`);
    if (
      !Array.isArray(skill.dependencies) ||
      skill.dependencies.some((d) => typeof d !== "string" || !SLUG_RE.test(d))
    ) {
      errors.push(`${where}.dependencies: must be an array of slugs`);
    } else {
      const sorted = [...new Set(skill.dependencies)].sort(compareStrings);
      if (
        sorted.length !== skill.dependencies.length ||
        sorted.some((d, j) => d !== skill.dependencies[j])
      ) {
        errors.push(`${where}.dependencies: must be sorted and unique`);
      }
      if (skill.dependencies.includes(slug))
        errors.push(`${where}.dependencies: must not include itself`);
    }
    if (!Array.isArray(skill.files) || skill.files.length === 0) {
      errors.push(`${where}.files: must be a non-empty array`);
      filesValid = false;
      return;
    }
    const prefix = `skills/${slug}/`;
    const paths = [];
    skill.files.forEach((file, j) => {
      const fwhere = `${where}.files[${j}]`;
      if (!isPlainObject(file)) {
        errors.push(`${fwhere}: must be an object`);
        filesValid = false;
        return;
      }
      checkExactKeys(file, FILE_KEYS, fwhere, errors);
      if (!isSafeManifestPath(file.path) || !file.path.startsWith(prefix)) {
        errors.push(`${fwhere}.path: must be a safe POSIX path under ${prefix}`);
        filesValid = false;
        return;
      }
      paths.push(file.path);
      const relInside = file.path.slice(prefix.length);
      const expectedUri = relInside === "SKILL.md" ? uri : `${uri}/${relInside}`;
      if (file.uri !== expectedUri) errors.push(`${fwhere}.uri: must be "${expectedUri}"`);
      const mime = MIME_TYPES[path.posix.extname(file.path).toLowerCase()];
      if (!mime || file.mimeType !== mime)
        errors.push(`${fwhere}.mimeType: must be "${mime ?? "a supported type"}"`);
      if (typeof file.sha256 !== "string" || !SHA256_RE.test(file.sha256)) {
        errors.push(`${fwhere}.sha256: must be 64 lowercase hex characters`);
        filesValid = false;
      }
      if (!Number.isInteger(file.bytes) || file.bytes < 0)
        errors.push(`${fwhere}.bytes: must be an integer >= 0`);
    });
    if (paths[0] !== `${prefix}SKILL.md`) errors.push(`${where}.files: SKILL.md must be first`);
    const sortedPaths = [...paths].sort(compareSkillFilePaths);
    if (new Set(paths).size !== paths.length) errors.push(`${where}.files: duplicate paths`);
    if (sortedPaths.some((p, j) => p !== paths[j]))
      errors.push(`${where}.files: must be sorted (SKILL.md first, then lexicographic)`);
  });
  const sortedSlugs = [...slugs].sort(compareStrings);
  if (new Set(slugs).size !== slugs.length) errors.push("manifest.skills: duplicate slugs");
  if (sortedSlugs.some((s, i) => s !== slugs[i]))
    errors.push("manifest.skills: must be sorted by slug");
  const depEdges = new Map();
  for (const skill of manifest.skills) {
    if (isPlainObject(skill) && Array.isArray(skill.dependencies)) {
      for (const dep of skill.dependencies) {
        if (!slugs.includes(dep))
          errors.push(`manifest.skills[${skill.slug}].dependencies: unknown skill ${dep}`);
      }
      if (typeof skill.slug === "string")
        depEdges.set(
          skill.slug,
          skill.dependencies.filter((d) => typeof d === "string"),
        );
    }
  }
  const depCycle = findCycle([...depEdges.keys()], depEdges);
  if (depCycle) errors.push(`manifest.skills: dependency cycle ${depCycle.join(" -> ")}`);
  if (
    filesValid &&
    typeof manifest.bundle_sha256 === "string" &&
    SHA256_RE.test(manifest.bundle_sha256)
  ) {
    if (computeBundleSha256(manifest.skills) !== manifest.bundle_sha256) {
      errors.push("manifest.bundle_sha256: does not match the file entries");
    }
  }
  return errors;
}

function bundleSummary(manifest, manifestPath) {
  return {
    manifestPath,
    version: manifest.version,
    uri_scheme: manifest.uri_scheme,
    bundle_sha256: manifest.bundle_sha256,
    skillCount: manifest.skills.length,
    fileCount: manifest.skills.reduce((n, s) => n + s.files.length, 0),
    skills: manifest.skills.map((s) => ({
      slug: s.slug,
      uri: s.uri,
      files: s.files.length,
      dependencies: s.dependencies,
    })),
  };
}

/** Validates skills/ and atomically rewrites skills-manifest.json. */
export function writeSkillsManifest(options = {}) {
  const paths = resolveBundlePaths(options);
  const manifest = buildSkillsManifest(options);
  const text = serializeManifest(manifest);
  const manifestKind = pathKind(paths.manifestPath);
  if (manifestKind !== "missing" && manifestKind !== "file") {
    throw new SkillsBundleError([
      `${MANIFEST_FILENAME} must be a regular file (no symlinks): ${paths.manifestPath}`,
    ]);
  }
  const previous = manifestKind === "file" ? readFileSync(paths.manifestPath, "utf8") : null;
  const tmp = path.join(
    paths.bundleDir,
    `.${MANIFEST_FILENAME}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    writeFileSync(tmp, text, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, paths.manifestPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return { ...bundleSummary(manifest, paths.manifestPath), changed: previous !== text, manifest };
}

function firstDifferingLine(actual, expected) {
  const a = actual.split("\n");
  const e = expected.split("\n");
  for (let i = 0; i < Math.max(a.length, e.length); i++) {
    if (a[i] !== e[i]) return { line: i + 1, actual: a[i] ?? "<eof>", expected: e[i] ?? "<eof>" };
  }
  return null;
}

/** Validates skills/ and verifies skills-manifest.json is schema-valid and byte-identical to the expected output. */
export function checkSkillsManifest(options = {}) {
  const paths = resolveBundlePaths(options);
  const manifest = buildSkillsManifest(options);
  const expected = serializeManifest(manifest);
  const manifestKind = pathKind(paths.manifestPath);
  if (manifestKind === "missing") {
    throw new SkillsBundleError([`missing ${MANIFEST_FILENAME}: run npm run skills:sync`]);
  }
  if (manifestKind !== "file") {
    throw new SkillsBundleError([
      `${MANIFEST_FILENAME} must be a regular file (no symlinks): ${paths.manifestPath}`,
    ]);
  }
  const actual = readFileSync(paths.manifestPath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(actual);
  } catch (err) {
    throw new SkillsBundleError([`${MANIFEST_FILENAME} is not valid JSON: ${err.message}`]);
  }
  const issues = validateSkillsManifestSchema(parsed).map((e) => `schema: ${e}`);
  if (actual !== expected) {
    const diff = firstDifferingLine(actual, expected);
    issues.push(
      `${MANIFEST_FILENAME} is out of date (run npm run skills:sync)` +
        (diff
          ? `; first difference at line ${diff.line}: got ${JSON.stringify(diff.actual)}, want ${JSON.stringify(diff.expected)}`
          : ""),
    );
  }
  if (issues.length > 0) throw new SkillsBundleError(issues);
  return { ...bundleSummary(manifest, paths.manifestPath), manifest };
}

const USAGE = `Usage: node scripts/build-skills-bundle.mjs (--check | --write) [options]

Validates the built-in Takt MCP skills bundle and its skills-manifest.json.

Modes (exactly one is required):
  --check              Validate skills/ and verify skills-manifest.json is up to date
  --write              Validate skills/ and atomically regenerate skills-manifest.json

Options:
  --root <dir>         Repository root with package.json (default: repo root)
  --bundle-dir <dir>   Bundle directory (default: <root>/sidecar/internal/agentmcp/skillsbundle)
  --json               Print a machine-readable JSON result
  --help               Show this help`;

export function runCli(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        check: { type: "boolean", default: false },
        write: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        root: { type: "string" },
        "bundle-dir": { type: "string" },
        help: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (err) {
    io.stderr.write(`${err.message}\n\n${USAGE}\n`);
    return 2;
  }
  if (values.help) {
    io.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (values.check === values.write) {
    io.stderr.write(
      `${values.check ? "--check and --write are mutually exclusive" : "one of --check or --write is required"}\n\n${USAGE}\n`,
    );
    return 2;
  }
  const mode = values.check ? "check" : "write";
  const options = { root: values.root, bundleDir: values["bundle-dir"] };
  try {
    const result = mode === "check" ? checkSkillsManifest(options) : writeSkillsManifest(options);
    const { manifest: _manifest, ...summary } = result;
    if (values.json) {
      io.stdout.write(`${JSON.stringify({ ok: true, mode, ...summary }, null, 2)}\n`);
    } else {
      const action = mode === "check" ? "OK" : summary.changed ? "WROTE" : "UNCHANGED";
      io.stdout.write(
        `${action} skills bundle ${summary.uri_scheme} v${summary.version}: ${summary.skillCount} skills, ${summary.fileCount} files, bundle_sha256=${summary.bundle_sha256}\n`,
      );
    }
    return 0;
  } catch (err) {
    const issues = err instanceof SkillsBundleError ? err.issues : [err?.message ?? String(err)];
    if (values.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, mode, errors: issues }, null, 2)}\n`);
    } else {
      io.stderr.write(`ERROR skills bundle ${mode} failed:\n- ${issues.join("\n- ")}\n`);
    }
    return 1;
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(scriptPath);
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = runCli();
}
