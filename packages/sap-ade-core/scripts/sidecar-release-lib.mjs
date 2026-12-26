import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const { createHash } = NodeCrypto;
const { readdir, readFile, stat } = NodeFSP;
const { join, relative, resolve } = NodePath;

export const ALL_TARGETS = ["linux-x64", "darwin-arm64", "win32-x64"];

export const SORTED_TARGETS = [...ALL_TARGETS].sort();

const TARGET_PATTERN = /^(linux-x64|darwin-arm64|win32-x64)$/;
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

export function validateTarget(target, usage = "") {
  if (!TARGET_PATTERN.test(target)) {
    const message = `Unsupported sidecar target: ${target}. Supported targets: ${ALL_TARGETS.join(", ")}`;
    throw new Error(usage ? `${message}\n${usage}` : message);
  }
}

export function validateVersionString(version) {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    throw new Error(
      `Invalid sidecar version ${JSON.stringify(version)}: expected non-empty semver-like string without whitespace`,
    );
  }
  return version;
}

export function targetSpec(target) {
  validateTarget(target);
  const [platform, arch] = target.split("-");
  const executable = platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
  const goos = platform === "win32" ? "windows" : platform;
  const goarch = { x64: "amd64", ia32: "386" }[arch] ?? arch;
  const relPath = `${target}/${executable}`;
  const packageFileName =
    platform === "win32" ? `sap-ade-sidecar-${target}.exe` : `sap-ade-sidecar-${target}`;
  return {
    target,
    platform,
    arch,
    goos,
    goarch,
    executable,
    relPath,
    packageFileName,
  };
}

export async function readPackageVersion(rootDir) {
  const pkgPath = resolve(rootDir, "package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  return validateVersionString(pkg.version);
}

export async function sha256File(filePath) {
  const [buf, info] = await Promise.all([readFile(filePath), stat(filePath)]);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  return { sha256, size: info.size };
}

function isIncludedSourcePath(relPosix) {
  if (relPosix === "go.mod" || relPosix === "go.sum") {
    return true;
  }
  if (!relPosix.startsWith("cmd/sap-ade-sidecar/") && !relPosix.startsWith("internal/")) {
    return false;
  }
  if (
    relPosix.startsWith("internal/golden/") ||
    relPosix.startsWith("internal/smoke/") ||
    relPosix.startsWith("internal/eval/")
  ) {
    return false;
  }
  const parts = relPosix.split("/");
  if (parts.some((part) => part.startsWith(".") || part === "testdata")) {
    return false;
  }
  const base = parts[parts.length - 1];
  if (base.endsWith("_test.go")) {
    return false;
  }
  return true;
}

async function collectFiles(baseDir, currentDir, acc) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(baseDir, fullPath, acc);
    } else if (entry.isFile()) {
      const relPosix = relative(baseDir, fullPath).split("\\").join("/");
      if (isIncludedSourcePath(relPosix)) {
        acc.push({ relPosix, fullPath });
      }
    }
  }
}

export async function computeSourceHash(sourceDir) {
  const absSource = resolve(sourceDir);
  const files = [];
  await collectFiles(absSource, absSource, files);
  files.sort((a, b) => a.relPosix.localeCompare(b.relPosix));

  const hash = createHash("sha256");
  for (const file of files) {
    const content = await readFile(file.fullPath);
    hash.update(file.relPosix);
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function formatSha256Sums(manifest) {
  const lines = [];
  for (const target of SORTED_TARGETS) {
    const entry = manifest.targets[target];
    if (!entry) continue;
    lines.push(`${entry.sha256}  ${entry.file}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function buildManifest({ binDir, sourceDir, version, targets = SORTED_TARGETS }) {
  validateVersionString(version);
  const sourceHash = await computeSourceHash(sourceDir);
  const targetEntries = {};

  for (const target of [...targets].sort()) {
    const spec = targetSpec(target);
    const fullPath = resolve(binDir, spec.relPath);
    const { sha256, size } = await sha256File(fullPath);
    targetEntries[target] = {
      file: spec.relPath,
      goos: spec.goos,
      goarch: spec.goarch,
      size,
      sha256,
    };
  }

  return {
    schemaVersion: 1,
    version,
    sourceHash,
    targets: targetEntries,
  };
}
