#!/usr/bin/env node
// Verifies the three pieces that make the packaged desktop app find the SAP ADE
// sidecar: electron-builder staging, the checked-in binaries, and the adapter's
// resourcesPath lookup. Also checks the @sap-ade/* license metadata that
// thirdPartyLicensesPlugin scans during an apps/web build.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const JSON_OUTPUT = NodeProcess.argv.includes("--json");

const BIN_DIR = NodePath.join(repoRoot, "packages", "sap-ade-core", "bin");
const DESKTOP_BUILD = NodePath.join(repoRoot, "scripts", "build-desktop-artifact.ts");
const DESKTOP_RESOURCE = NodePath.join(repoRoot, "scripts", "sap-ade", "desktop-resource.ts");
const SIDECAR_PATH = NodePath.join(
  repoRoot,
  "packages",
  "sap-ade-t3-adapter",
  "src",
  "sidecarPath.ts",
);

const TARGET_BINARIES = [
  { platform: "darwin", arch: "arm64", file: "sap-headless-mcp" },
  { platform: "darwin", arch: "x64", file: "sap-headless-mcp" },
  { platform: "linux", arch: "x64", file: "sap-headless-mcp" },
  { platform: "win32", arch: "arm64", file: "sap-headless-mcp.exe" },
  { platform: "win32", arch: "x64", file: "sap-headless-mcp.exe" },
];

const LICENSE_PACKAGES = ["sap-ade-core", "sap-ade-t3-adapter", "sap-ade-ui"];

const checks = [];

const check = (name, run) => {
  try {
    const detail = run();
    checks.push({ name, ok: true, detail: detail ?? null });
  } catch (error) {
    checks.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};

const readText = (filePath) => {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    throw new Error(`Missing file: ${NodePath.relative(repoRoot, filePath)}`);
  }
};

const readJson = (filePath) => {
  try {
    return JSON.parse(readText(filePath));
  } catch (error) {
    throw new Error(
      `Cannot parse ${NodePath.relative(repoRoot, filePath)}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

const normalize = (text) => text.replace(/\s+/g, " ");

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

const stripComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");

check("desktop-extra-resources", () => {
  const source = readText(DESKTOP_BUILD);
  const arrayText = normalize(stripComments(extractExtraResources(source)));
  const helperCallPattern = /sapAdeExtraResource\(\s*yield\* RepoRoot,\s*platform,\s*arch\s*\),?/;
  if (!helperCallPattern.test(arrayText)) {
    throw new Error(
      "scripts/build-desktop-artifact.ts does not stage sapAdeExtraResource(yield* RepoRoot, platform, arch) in extraResources.",
    );
  }
  const helperSource = normalize(stripComments(readText(DESKTOP_RESOURCE)));
  const requiredHelper = [
    'NodePath.join(repoRoot, "packages", "sap-ade-core", "bin")',
    'to: "sap-ade/bin"',
  ];
  const missing = requiredHelper.filter((snippet) => !helperSource.includes(snippet));
  if (missing.length > 0) {
    throw new Error(
      `scripts/sap-ade/desktop-resource.ts no longer resolves RepoRoot/packages/sap-ade-core/bin -> sap-ade/bin: ${missing.join(" | ")}`,
    );
  }
  return "sapAdeExtraResource(yield* RepoRoot, platform, arch) -> sap-ade/bin";
});

check("sidecar-bin-directory", () => {
  if (!NodeFS.existsSync(BIN_DIR) || !NodeFS.statSync(BIN_DIR).isDirectory()) {
    throw new Error(`Missing directory: ${NodePath.relative(repoRoot, BIN_DIR)}`);
  }
  return NodePath.relative(repoRoot, BIN_DIR);
});

for (const target of TARGET_BINARIES) {
  check(`binary:${target.platform}-${target.arch}`, () => {
    const filePath = NodePath.join(BIN_DIR, `${target.platform}-${target.arch}`, target.file);
    const relative = NodePath.relative(repoRoot, filePath);
    let stats;
    try {
      stats = NodeFS.statSync(filePath);
    } catch {
      throw new Error(`Missing binary: ${relative}`);
    }
    if (!stats.isFile()) throw new Error(`Not a file: ${relative}`);
    if (stats.size === 0) throw new Error(`Empty binary: ${relative}`);
    if (target.platform !== "win32" && (stats.mode & 0o111) === 0) {
      throw new Error(
        `Binary is not executable (mode ${(stats.mode & 0o777).toString(8)}): ${relative}`,
      );
    }
    return { path: relative, bytes: stats.size };
  });
}

check("binary:.gitkeep", () => {
  const filePath = NodePath.join(BIN_DIR, ".gitkeep");
  if (!NodeFS.existsSync(filePath) || !NodeFS.statSync(filePath).isFile()) {
    throw new Error("Missing packages/sap-ade-core/bin/.gitkeep");
  }
  return "packages/sap-ade-core/bin/.gitkeep";
});

check("sidecar-path-parity", () => {
  const source = normalize(readText(SIDECAR_PATH));
  const required = [
    "const targetDir = `${input.platform}-${input.arch}`;",
    'NodePath.join(input.resourcesPath, "sap-ade", "bin", targetDir, binaryName)',
    'platform === "win32" ? "sap-headless-mcp.exe" : "sap-headless-mcp"',
  ];
  const missing = required.filter((fragment) => !source.includes(fragment));
  if (missing.length > 0) {
    throw new Error(
      `packages/sap-ade-t3-adapter/src/sidecarPath.ts no longer matches sap-ade/bin/<platform>-<arch>: ${missing.join(" | ")}`,
    );
  }
  return "resourcesPath -> sap-ade/bin/<platform>-<arch>/sap-headless-mcp[.exe]";
});

for (const packageName of LICENSE_PACKAGES) {
  check(`license:${packageName}`, () => {
    const packageDir = NodePath.join(repoRoot, "packages", packageName);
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
    const manifest = readJson(NodePath.join(packageDir, "package.json"));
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

const ok = checks.every((entry) => entry.ok);
const report = {
  ok,
  repoRoot,
  checks,
  failures: checks.filter((entry) => !entry.ok),
};

if (JSON_OUTPUT) {
  NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  for (const entry of checks) {
    NodeProcess.stdout.write(`${entry.ok ? "ok  " : "FAIL"} ${entry.name}\n`);
    if (!entry.ok) NodeProcess.stderr.write(`     ${entry.error}\n`);
  }
  NodeProcess.stdout.write(
    `\nDesktop packaging: ${ok ? "verified" : `${report.failures.length} failure(s)`}.\n`,
  );
}

NodeProcess.exit(ok ? 0 : 1);
