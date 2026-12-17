#!/usr/bin/env node
// Verifies SAP ADE desktop packaging invariants: electron-builder staging covers the three
// supported targets, sidecar binaries are not tracked in Git, sidecar.lock.json is consistent,
// the adapter resolves the same resources layout, and @sap-ade/* license metadata is present.
// Pass --require-binary to additionally verify one target binary on disk (and its lock hash).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  SIDECAR_TARGETS,
  SidecarLockError,
  hashFileSha256,
  readSidecarLock,
} from "./sidecar-lock.mjs";

const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const BIN_DIR_RELATIVE = NodePath.join("packages", "sap-ade-core", "bin");
const DESKTOP_RESOURCE_RELATIVE = NodePath.join("scripts", "sap-ade", "desktop-resource.ts");
const DESKTOP_BUILD_RELATIVE = NodePath.join("scripts", "build-desktop-artifact.ts");
const SIDECAR_PATH_RELATIVE = NodePath.join(
  "packages",
  "sap-ade-t3-adapter",
  "src",
  "sidecarPath.ts",
);
const LICENSE_PACKAGES = ["sap-ade-core", "sap-ade-t3-adapter", "sap-ade-ui"];
const ALLOWED_TRACKED_BIN_FILES = new Set([
  "packages/sap-ade-core/bin/.gitignore",
  "packages/sap-ade-core/bin/.gitkeep",
]);

const HELP_TEXT = `Verify SAP ADE desktop packaging.

Usage:
  node scripts/sap-ade/verify-desktop-packaging.mjs [options]

Options:
  --json                       Print a machine-readable JSON report.
  --require-binary             Also require one target sidecar binary on disk.
  --target <platform>-<arch>   Target for --require-binary (default: host).
  --allow-local-build          With --require-binary: allow a local build whose size/SHA-256
                               differs from sidecar.lock.json (still requires a non-empty binary).
  --help, -h                   Show this help.`;

export class PackagingUsageError extends Error {}

export function parsePackagingArgs(argv = []) {
  const options = {
    help: false,
    json: false,
    requireBinary: false,
    allowLocalBuild: false,
    target: undefined,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    if (token === "--json") {
      options.json = true;
      continue;
    }
    if (token === "--require-binary") {
      options.requireBinary = true;
      continue;
    }
    if (token === "--allow-local-build") {
      options.allowLocalBuild = true;
      continue;
    }
    if (token === "--target" || token.startsWith("--target=")) {
      let value;
      if (token === "--target") {
        value = argv[index + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new PackagingUsageError("--target requires a value.");
        }
        index += 1;
      } else {
        value = token.slice("--target=".length);
        if (value.length === 0) {
          throw new PackagingUsageError("--target requires a non-empty value.");
        }
      }
      if (!/^[a-z0-9]+-[a-z0-9]+$/i.test(value)) {
        throw new PackagingUsageError(`Invalid --target "${value}". Expected <platform>-<arch>.`);
      }
      options.target = value;
      continue;
    }
    throw new PackagingUsageError(`Unknown option "${token}".`);
  }
  return options;
}

const readText = (root, relativePath) => {
  try {
    return NodeFS.readFileSync(NodePath.join(root, relativePath), "utf8");
  } catch {
    throw new Error(`Missing file: ${relativePath}`);
  }
};

const readJson = (root, relativePath) => {
  try {
    return JSON.parse(readText(root, relativePath));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Cannot parse ${relativePath}: ${error.message}`, { cause: error });
    }
    throw error;
  }
};

const normalize = (text) => text.replace(/\s+/g, " ");

const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

const extractExtraResources = (source) => {
  const marker = "extraResources: [";
  const start = source.indexOf(marker);
  if (start === -1) {
    throw new Error("scripts/build-desktop-artifact.ts has no extraResources: [...] array.");
  }
  let depth = 0;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let index = start + marker.length - 1; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (inLineComment) {
      if (character === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (character === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString !== null) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === inString) inString = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      inString = character;
      continue;
    }
    if (character === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (character === "[") depth += 1;
    if (character === "]") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error("Could not find the end of extraResources: [...].");
};

const listTrackedBinFiles = (root) => {
  const result = NodeChildProcess.spawnSync("git", ["ls-files", "packages/sap-ade-core/bin"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`git ls-files failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `git ls-files packages/sap-ade-core/bin failed: ${(result.stderr ?? "").trim()}`,
    );
  }
  return (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll("\\", "/"))
    .filter((line) => line.length > 0);
};

export function runPackagingChecks({
  repoRoot: root = repoRoot,
  requireBinary = false,
  target,
  allowLocalBuild = false,
} = {}) {
  const checks = [];
  const check = (name, run) => {
    try {
      const detail = run();
      checks.push({ name, ok: true, detail: detail ?? null });
    } catch (error) {
      checks.push({
        name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const binDir = NodePath.join(root, BIN_DIR_RELATIVE);

  check("desktop-extra-resources", () => {
    const source = readText(root, DESKTOP_BUILD_RELATIVE);
    const arrayText = normalize(stripComments(extractExtraResources(source)));
    const helperCallPattern = /sapAdeExtraResource\(\s*yield\* RepoRoot,\s*platform,\s*arch\s*\),?/;
    if (!helperCallPattern.test(arrayText)) {
      throw new Error(
        "scripts/build-desktop-artifact.ts does not stage sapAdeExtraResource(yield* RepoRoot, platform, arch) in extraResources.",
      );
    }
    const helperSource = normalize(stripComments(readText(root, DESKTOP_RESOURCE_RELATIVE)));
    const requiredHelper = [
      'NodePath.join(repoRoot, "packages", "sap-ade-core", "bin")',
      'to: "sap-ade/bin"',
      ...SIDECAR_TARGETS.map((targetName) => `"${targetName}"`),
    ];
    const missing = requiredHelper.filter((snippet) => !helperSource.includes(snippet));
    if (missing.length > 0) {
      throw new Error(
        `scripts/sap-ade/desktop-resource.ts is missing the 3-target SAP ADE layout: ${missing.join(" | ")}`,
      );
    }
    const forbidden = ["darwin-x64", "win32-arm64", '"universal"', "'universal'"].filter(
      (snippet) => helperSource.includes(snippet),
    );
    if (forbidden.length > 0) {
      throw new Error(
        `scripts/sap-ade/desktop-resource.ts still mentions unsupported targets: ${forbidden.join(" | ")}`,
      );
    }
    return "sapAdeExtraResource(yield* RepoRoot, platform, arch) -> sap-ade/bin (3 targets)";
  });

  check("sidecar-bin-directory", () => {
    if (!NodeFS.existsSync(binDir) || !NodeFS.statSync(binDir).isDirectory()) {
      throw new Error(`Missing directory: ${BIN_DIR_RELATIVE}`);
    }
    return BIN_DIR_RELATIVE;
  });

  check("binary:.gitkeep", () => {
    const filePath = NodePath.join(binDir, ".gitkeep");
    if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) {
      throw new Error("Missing packages/sap-ade-core/bin/.gitkeep");
    }
    return "packages/sap-ade-core/bin/.gitkeep";
  });

  check("binary:.gitignore", () => {
    const filePath = NodePath.join(binDir, ".gitignore");
    if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) {
      throw new Error("Missing packages/sap-ade-core/bin/.gitignore");
    }
    const lines = NodeFS.readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const missing = ["*", "!.gitignore", "!.gitkeep"].filter((rule) => !lines.includes(rule));
    if (missing.length > 0) {
      throw new Error(`packages/sap-ade-core/bin/.gitignore must contain ${missing.join(", ")}`);
    }
    return "packages/sap-ade-core/bin/.gitignore";
  });

  check("sidecar-no-tracked-binaries", () => {
    const tracked = listTrackedBinFiles(root);
    const unexpected = tracked.filter((filePath) => !ALLOWED_TRACKED_BIN_FILES.has(filePath));
    if (unexpected.length > 0) {
      throw new Error(
        `Tracked sidecar binaries are forbidden under packages/sap-ade-core/bin/: ${unexpected.join(", ")}`,
      );
    }
    return { tracked };
  });

  let lock;
  check("sidecar-lock", () => {
    const lockPath = NodePath.join(root, "packages", "sap-ade-core", "sidecar.lock.json");
    try {
      lock = readSidecarLock(lockPath);
    } catch (error) {
      if (error instanceof SidecarLockError) throw new Error(error.message, { cause: error });
      throw error;
    }
    return {
      version: lock.version,
      sourceHash: lock.sourceHash,
      targets: Object.keys(lock.targets).sort(),
      githubReleaseTag: lock.githubReleaseTag,
    };
  });

  check("sidecar-path-parity", () => {
    const source = normalize(readText(root, SIDECAR_PATH_RELATIVE));
    const required = [
      "const targetDir = `${input.platform}-${input.arch}`;",
      'NodePath.join(input.resourcesPath, "sap-ade", "bin", targetDir, binaryName)',
      'platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar"',
    ];
    const missing = required.filter((fragment) => !source.includes(fragment));
    if (missing.length > 0) {
      throw new Error(
        `packages/sap-ade-t3-adapter/src/sidecarPath.ts no longer matches sap-ade/bin/<platform>-<arch>: ${missing.join(" | ")}`,
      );
    }
    return "resourcesPath -> sap-ade/bin/<platform>-<arch>/sap-ade-sidecar[.exe]";
  });

  for (const packageName of LICENSE_PACKAGES) {
    check(`license:${packageName}`, () => {
      const packageRelative = NodePath.join("packages", packageName);
      const packageDir = NodePath.join(root, packageRelative);
      const licensePath = NodePath.join(packageDir, "LICENSE");
      let licenseStats;
      try {
        licenseStats = NodeFS.statSync(licensePath);
      } catch {
        throw new Error(`Missing packages/${packageName}/LICENSE`);
      }
      if (!licenseStats.isFile() || licenseStats.size === 0) {
        throw new Error(`Missing or empty packages/${packageName}/LICENSE`);
      }
      const manifest = readJson(root, NodePath.join(packageRelative, "package.json"));
      if (manifest.license !== "MIT") {
        throw new Error(`packages/${packageName}/package.json license must be "MIT".`);
      }
      const repository = manifest.repository;
      if (typeof repository !== "object" || repository === null) {
        throw new Error(`packages/${packageName}/package.json is missing a repository object.`);
      }
      if (typeof repository.url !== "string" || repository.url.length === 0) {
        throw new Error(`packages/${packageName}/package.json repository.url is missing.`);
      }
      if (repository.directory !== `packages/${packageName}`) {
        throw new Error(
          `packages/${packageName}/package.json repository.directory must be "packages/${packageName}".`,
        );
      }
      return { license: manifest.license, repository: repository.directory };
    });
  }

  if (requireBinary) {
    const selectedTarget = target ?? `${NodeProcess.platform}-${NodeProcess.arch}`;
    check(`binary:${selectedTarget}`, () => {
      if (!lock) {
        throw new Error("Cannot verify sidecar binary because sidecar.lock.json is invalid.");
      }
      const targetLock = lock.targets[selectedTarget];
      if (!targetLock) {
        throw new Error(
          `Unsupported sidecar target "${selectedTarget}". sidecar.lock.json supports: ${SIDECAR_TARGETS.join(", ")}.`,
        );
      }
      const filePath = NodePath.join(binDir, ...targetLock.file.split("/"));
      const relative = NodePath.relative(root, filePath);
      let stats;
      try {
        stats = NodeFS.statSync(filePath);
      } catch {
        throw new Error(`Missing binary: ${relative}`);
      }
      if (!stats.isFile()) throw new Error(`Not a file: ${relative}`);
      if (stats.size === 0) throw new Error(`Empty binary: ${relative}`);
      if (!selectedTarget.startsWith("win32-") && (stats.mode & 0o111) === 0) {
        throw new Error(
          `Binary is not executable (mode ${(stats.mode & 0o777).toString(8)}): ${relative}`,
        );
      }
      if (!allowLocalBuild) {
        if (stats.size !== targetLock.size) {
          throw new Error(
            `Sidecar binary size mismatch for ${relative}: expected ${targetLock.size}, got ${stats.size}`,
          );
        }
        const sha256 = hashFileSha256(filePath);
        if (sha256 !== targetLock.sha256) {
          throw new Error(
            `Sidecar binary SHA-256 mismatch for ${relative}: expected ${targetLock.sha256}, got ${sha256}`,
          );
        }
        return { path: relative, bytes: stats.size, sha256 };
      }
      return { path: relative, bytes: stats.size, localBuild: true };
    });
  }

  const ok = checks.every((entry) => entry.ok);
  return {
    ok,
    repoRoot: root,
    mode: requireBinary ? "binary" : "static",
    requireBinary,
    ...(requireBinary ? { target: target ?? `${NodeProcess.platform}-${NodeProcess.arch}` } : {}),
    checks,
    failures: checks.filter((entry) => !entry.ok),
  };
}

function writeReport(report, json) {
  if (json) {
    NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  for (const entry of report.checks) {
    NodeProcess.stdout.write(`${entry.ok ? "ok  " : "FAIL"} ${entry.name}\n`);
    if (!entry.ok) NodeProcess.stderr.write(`     ${entry.error}\n`);
  }
  NodeProcess.stdout.write(
    `\nDesktop packaging${report.requireBinary ? ` (${report.target} binary required)` : ""}: ${report.ok ? "verified" : `${report.failures.length} failure(s)`}.\n`,
  );
}

export function main(argv = NodeProcess.argv.slice(2)) {
  let options;
  try {
    options = parsePackagingArgs(argv);
  } catch (error) {
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (options.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  const report = runPackagingChecks({
    repoRoot,
    requireBinary: options.requireBinary,
    target: options.target,
    allowLocalBuild: options.allowLocalBuild,
  });
  writeReport(report, options.json);
  return report.ok ? 0 : 1;
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  NodeProcess.exit(main());
}
