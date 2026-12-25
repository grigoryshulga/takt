#!/usr/bin/env node
// Fail-fast local verification orchestrator for Takt (SAP ADE).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { DEFAULT_UPSTREAM_BASE_TAG } from "./seam-budget-config.mjs";
import { ALL_SEAM_TESTS, selectSeamTestsForChangedPaths } from "./seam-tests-manifest.mjs";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const DEFAULT_BASE_REF = "origin/main";
const TEST_TMPDIR = "/var/tmp/sap-testtmp";

const FULL_FMT_PATHS = [
  "scripts/sap-ade",
  "docs/sap-ade",
  "packages/sap-ade-core",
  "packages/sap-ade-t3-adapter",
  "packages/sap-ade-ui",
];

const FULL_LINT_PATHS = [
  "scripts/sap-ade",
  "packages/sap-ade-core",
  "packages/sap-ade-t3-adapter",
  "packages/sap-ade-ui",
];

const SAP_ADE_PACKAGES = [
  { name: "@sap-ade/core", dir: "packages/sap-ade-core" },
  { name: "@sap-ade/t3-adapter", dir: "packages/sap-ade-t3-adapter" },
  { name: "@sap-ade/ui", dir: "packages/sap-ade-ui" },
];

const SCRIPT_TEST_CONCURRENCY = "4";

const SCRIPT_SHARED_HELPER_TESTS = Object.freeze({
  "scripts/sap-ade/seam-budget-config.mjs": [
    "scripts/sap-ade/check-seam-budget.test.mjs",
    "scripts/sap-ade/verify.test.mjs",
  ],
  "scripts/sap-ade/seam-tests-manifest.mjs": ["scripts/sap-ade/verify.test.mjs"],
  "scripts/sap-ade/vitest.sap-browser.config.ts": ["scripts/sap-ade/verify.test.mjs"],
  "scripts/sap-ade/vitest.sap-seam.config.ts": ["scripts/sap-ade/verify.test.mjs"],
  "scripts/sap-ade/sidecar-lock.mjs": [
    "scripts/sap-ade/ensure-sidecar.test.mjs",
    "scripts/sap-ade/sync-core.test.mjs",
    "scripts/sap-ade/verify-desktop-packaging.test.mjs",
  ],
  "scripts/sap-ade/skillsBundle.mjs": ["scripts/sap-ade/sync-core.test.mjs"],
  "scripts/sap-ade/sap-mock-server.d.mts": ["scripts/sap-ade/sap-mock-server.test.mjs"],
});

const SCRIPT_SUBDIR_TESTS = Object.freeze([
  { prefix: "scripts/sap-ade/docs-assets/", tests: ["scripts/sap-ade/docs-assets.test.mjs"] },
  { prefix: "scripts/sap-ade/staging-qa/", tests: ["scripts/sap-ade/run-staging-qa.test.mjs"] },
]);

const SCRIPT_NON_TESTED_RE =
  /^scripts\/sap-ade\/(?:README\.md|AGENTS\.md|\.gitignore|knip\.json|e2e-image\/.*)$/;

const VITEST_GLOBAL_CONFIG_RE =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s|apps\/(?:web|server)\/vite\.config\.[cm]?[jt]s|packages\/sap-ade-ui\/vitest\.config\.[cm]?[jt]s|scripts\/sap-ade\/(?:seam-tests-manifest\.mjs|vitest\.sap-(?:browser|seam)\.config\.ts))$/;

export const SAP_BROWSER_VITEST_CONFIG = "../../scripts/sap-ade/vitest.sap-browser.config.ts";
export const SAP_SEAM_VITEST_CONFIG = "scripts/sap-ade/vitest.sap-seam.config.ts";

const WEB_UNIT_SAP_TARGETS = [
  "src/sapAde",
  "src/components/desktopUpdate.sapAde.test.ts",
  "src/components/issue/sapTransportIssueUrl.test.ts",
];

const LINTABLE_EXT_RE = /\.(?:[cm]?[jt]sx?)$/;
const KNIP_EXT_RE = /\.(?:tsx?|json)$/;
const FLAT_UI_BORDER_RE = /\bborder-l-(?:[234]\b|\[[234](?:px)?\])/;
const CORP_DOMAIN_RE = /\b(?:[a-z0-9-]+\.)?(?:sdvor\.com|itlabs\.io)\b/i;
const QAS_ALIAS_RE = /\b(?:QAS|qas)\b/;
const REPO_METADATA_LINE_RE = /^\s*["']?repository["']?\s*:/;
const MCP_CONTRACT_JSON_PATH = "packages/sap-ade-core/src/contracts/mcp-tools-contract.json";
const CONTRACT_TARGET_ENV_PATTERN_LINE_RE =
  /^\s*"pattern":\s*"\^\(\?i\)\(DEV\|DEV_DATA\|TEST\|PRD\|PROD\|QAS\)\$",?\s*$/;

function normalizeRelPath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function parseVerifyArgs(argv = []) {
  let hasChanged = false;
  let hasFull = false;
  let hasUi = false;
  let json = false;
  let base = DEFAULT_BASE_REF;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--changed") {
      hasChanged = true;
    } else if (arg === "--full") {
      hasFull = true;
    } else if (arg === "--ui") {
      hasUi = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--base") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--base requires a git ref value.");
      }
      base = next;
      i += 1;
    } else if (arg.startsWith("--base=")) {
      const value = arg.slice("--base=".length).trim();
      if (!value) {
        throw new Error("--base requires a non-empty git ref value.");
      }
      base = value;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const mode = hasFull ? "full" : hasUi && !hasChanged ? "ui" : "changed";
  return {
    mode,
    runUi: hasUi,
    json,
    base,
  };
}

export function classifyChangedPaths(rawPaths = [], { mode = "changed", runUi = false } = {}) {
  const paths = [...new Set(rawPaths.map(normalizeRelPath).filter((p) => p.length > 0))].sort(
    (a, b) => a.localeCompare(b, "en"),
  );

  if (mode === "full") {
    return {
      runScriptTests: true,
      fmtTargets: [...FULL_FMT_PATHS],
      lintTargets: [...FULL_LINT_PATHS],
      typecheckPackages: SAP_ADE_PACKAGES.map((pkg) => pkg.name),
      unitTestPackages: SAP_ADE_PACKAGES.map((pkg) => pkg.name),
      runSeamTests: true,
      seamTestFiles: [...ALL_SEAM_TESTS],
      runWebUnitTests: true,
      runBrowserTests: runUi,
      knipWorkspaces: SAP_ADE_PACKAGES.map((pkg) => pkg.dir),
    };
  }

  if (mode === "ui") {
    return {
      runScriptTests: false,
      fmtTargets: [],
      lintTargets: [],
      typecheckPackages: [],
      unitTestPackages: ["@sap-ade/ui"],
      runSeamTests: false,
      seamTestFiles: [],
      runWebUnitTests: false,
      runBrowserTests: true,
      knipWorkspaces: [],
    };
  }

  const runScriptTests = paths.some((p) => p.startsWith("scripts/sap-ade/"));
  const fmtTargets = paths.filter(
    (p) =>
      p === "t3.json" ||
      FULL_FMT_PATHS.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)),
  );
  const lintTargets = paths.filter(
    (p) =>
      LINTABLE_EXT_RE.test(p) &&
      FULL_LINT_PATHS.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)),
  );

  const touchedPackages = SAP_ADE_PACKAGES.filter((pkg) =>
    paths.some((p) => p === pkg.dir || p.startsWith(`${pkg.dir}/`)),
  );

  const typecheckPackages = touchedPackages.map((pkg) => pkg.name);
  const unitTestPackageSet = new Set(touchedPackages.map((pkg) => pkg.name));
  if (runUi) {
    unitTestPackageSet.add("@sap-ade/ui");
  }
  const unitTestPackages = SAP_ADE_PACKAGES.map((pkg) => pkg.name).filter((name) =>
    unitTestPackageSet.has(name),
  );

  const seamTestFiles = selectSeamTestsForChangedPaths(paths);
  const runSeamTests = seamTestFiles.length > 0;
  const runWebUnitTests = paths.some(
    (p) => p.startsWith("apps/web/") || p.startsWith("packages/sap-ade-ui/"),
  );

  const knipWorkspaces = SAP_ADE_PACKAGES.filter((pkg) =>
    paths.some((p) => p.startsWith(`${pkg.dir}/`) && KNIP_EXT_RE.test(p)),
  ).map((pkg) => pkg.dir);

  return {
    runScriptTests,
    fmtTargets,
    lintTargets,
    typecheckPackages,
    unitTestPackages,
    runSeamTests,
    seamTestFiles,
    runWebUnitTests,
    runBrowserTests: runUi,
    knipWorkspaces,
  };
}

export function resolveScriptTestTargets(
  rawChangedPaths = [],
  availableTestFiles = [],
  { mode = "changed" } = {},
) {
  const normalizedAvailable = [...new Set(availableTestFiles.map(normalizeRelPath))].sort((a, b) =>
    a.localeCompare(b, "en"),
  );
  if (mode === "full") {
    return normalizedAvailable;
  }
  if (mode === "ui") {
    return [];
  }

  const scriptPaths = rawChangedPaths
    .map(normalizeRelPath)
    .filter((p) => p.startsWith("scripts/sap-ade/"));
  if (scriptPaths.length === 0) {
    return [];
  }

  const availableSet = new Set(normalizedAvailable);
  const selected = new Set();

  for (const p of scriptPaths) {
    if (SCRIPT_NON_TESTED_RE.test(p)) {
      continue;
    }
    if (p.endsWith(".test.mjs")) {
      if (availableSet.has(p)) selected.add(p);
      continue;
    }
    const sharedTargets = SCRIPT_SHARED_HELPER_TESTS[p];
    if (sharedTargets) {
      for (const target of sharedTargets) {
        if (availableSet.has(target)) selected.add(target);
      }
      continue;
    }
    const subdirMatch = SCRIPT_SUBDIR_TESTS.find((entry) => p.startsWith(entry.prefix));
    if (subdirMatch) {
      for (const target of subdirMatch.tests) {
        if (availableSet.has(target)) selected.add(target);
      }
      continue;
    }
    const mjsMatch = p.match(/^scripts\/sap-ade\/([^/]+)\.mjs$/);
    if (mjsMatch) {
      const siblingTest = `scripts/sap-ade/${mjsMatch[1]}.test.mjs`;
      if (availableSet.has(siblingTest)) {
        selected.add(siblingTest);
        continue;
      }
    }
    // Unmapped script/fixture change: run the full script test suite to stay safe.
    return normalizedAvailable;
  }

  return [...selected].sort((a, b) => a.localeCompare(b, "en"));
}

export function shouldUseVitestChanged(
  rawChangedPaths = [],
  { mode = "changed", mergeBase = "" } = {},
) {
  if (mode !== "changed" || !mergeBase) {
    return false;
  }
  return !rawChangedPaths.map(normalizeRelPath).some((p) => VITEST_GLOBAL_CONFIG_RE.test(p));
}

export function buildVitestTestCommands(
  plan,
  { repoRoot = REPO_ROOT, useChanged = false, mergeBase = "" } = {},
) {
  const changedArgs = useChanged && mergeBase ? ["--changed", mergeBase, "--passWithNoTests"] : [];
  const commands = [];

  if (plan.unitTestPackages.includes("@sap-ade/ui")) {
    commands.push({
      name: "@sap-ade/ui",
      cwd: NodePath.join(repoRoot, "packages", "sap-ade-ui"),
      cmd: "vp",
      args: ["test", "run", "--no-isolate", "--config", "./vitest.config.ts", ...changedArgs],
    });
  }
  const hasCore = plan.unitTestPackages.includes("@sap-ade/core");
  const hasAdapter = plan.unitTestPackages.includes("@sap-ade/t3-adapter");
  if (hasCore || hasAdapter) {
    const targets = [
      ...(hasCore ? ["packages/sap-ade-core"] : []),
      ...(hasAdapter ? ["packages/sap-ade-t3-adapter"] : []),
    ];
    const passWithNoTestsArgs = changedArgs.length === 0 && hasCore ? ["--passWithNoTests"] : [];
    commands.push({
      name:
        hasCore && hasAdapter
          ? "@sap-ade/core+t3-adapter"
          : hasAdapter
            ? "@sap-ade/t3-adapter"
            : "@sap-ade/core",
      cwd: repoRoot,
      cmd: "vp",
      args: [
        "test",
        "run",
        "--config",
        SAP_SEAM_VITEST_CONFIG,
        ...changedArgs,
        ...passWithNoTestsArgs,
        ...targets,
      ],
    });
  }
  if (plan.seamTestFiles.length > 0) {
    commands.push({
      name: "seam-tests",
      cwd: repoRoot,
      cmd: "vp",
      args: [
        "test",
        "run",
        "--config",
        SAP_SEAM_VITEST_CONFIG,
        ...changedArgs,
        ...plan.seamTestFiles,
      ],
    });
  }
  if (plan.runWebUnitTests) {
    commands.push({
      name: "web-unit",
      cwd: NodePath.join(repoRoot, "apps", "web"),
      cmd: "vp",
      args: [
        "test",
        "run",
        "--project",
        "unit",
        "--no-isolate",
        ...changedArgs,
        ...WEB_UNIT_SAP_TARGETS,
      ],
    });
  }
  if (plan.runBrowserTests) {
    commands.push({
      name: "web-browser",
      cwd: NodePath.join(repoRoot, "apps", "web"),
      cmd: "vp",
      args: ["test", "run", "--config", SAP_BROWSER_VITEST_CONFIG, ...changedArgs, "src/sapAde"],
    });
  }

  return commands;
}

function isFlatUiTarget(filePath) {
  if (filePath.endsWith(".md")) {
    return false;
  }
  return filePath.startsWith("packages/sap-ade-ui/") || filePath.startsWith("apps/web/");
}

function isCorpLeakTarget(filePath) {
  if (
    filePath === ".gitlab-ci.yml" ||
    filePath.startsWith("docs/") ||
    filePath.endsWith("/package.json") ||
    filePath === "package.json" ||
    filePath.endsWith("seam-budget-config.mjs")
  ) {
    return false;
  }
  return /^packages\/sap-ade-[^/]+\/src\//.test(filePath) || filePath.startsWith("apps/");
}

function scanAddedLine(filePath, lineNumber, text, violations) {
  if (isFlatUiTarget(filePath) && FLAT_UI_BORDER_RE.test(text)) {
    violations.push({
      rule: "flat-ui-border",
      file: filePath,
      line: lineNumber,
      detail: "Disallowed thick left border utility (border-l-[234]).",
    });
  }

  if (isCorpLeakTarget(filePath) && !REPO_METADATA_LINE_RE.test(text)) {
    const domainMatch = text.match(CORP_DOMAIN_RE);
    if (domainMatch) {
      violations.push({
        rule: "corp-domain",
        file: filePath,
        line: lineNumber,
        detail: `Disallowed corporate domain reference: ${domainMatch[0]}`,
      });
    }
    const qasMatch = text.match(QAS_ALIAS_RE);
    const isSyncedTargetEnvPattern =
      filePath === MCP_CONTRACT_JSON_PATH && CONTRACT_TARGET_ENV_PATTERN_LINE_RE.test(text);
    if (qasMatch && !isSyncedTargetEnvPattern) {
      violations.push({
        rule: "qas-alias",
        file: filePath,
        line: lineNumber,
        detail: `Disallowed 3-letter QAS alias: ${qasMatch[0]}`,
      });
    }
  }
}

const ALLOWED_BIN_FILES = new Set([
  "packages/sap-ade-core/bin/.gitignore",
  "packages/sap-ade-core/bin/.gitkeep",
]);

export function scanAddedDiffHygiene({
  diffText = "",
  changedPaths = [],
  untrackedFiles = [],
  deletedPaths = [],
} = {}) {
  const violations = [];
  const reportedBinFiles = new Set();

  const recordBinViolation = (filePath) => {
    if (!filePath.startsWith("packages/sap-ade-core/bin/")) return;
    if (ALLOWED_BIN_FILES.has(filePath)) return;
    if (reportedBinFiles.has(filePath)) return;
    reportedBinFiles.add(filePath);
    violations.push({
      rule: "bin-sync",
      file: filePath,
      detail:
        "Files under packages/sap-ade-core/bin/* other than .gitkeep/.gitignore must not be added, modified, or left untracked (use scripts/sap-ade/ensure-sidecar.mjs).",
    });
  };

  const deletedBinPaths = new Set(deletedPaths.map((filePath) => normalizeRelPath(filePath)));
  let pendingOldPath;
  let currentFile;
  let currentLine = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      currentFile = undefined;
      pendingOldPath = undefined;
      currentLine = 0;
      continue;
    }
    const binaryDeletionMatch = rawLine.match(/^Binary files a\/(.+) and \/dev\/null differ$/);
    if (binaryDeletionMatch) {
      deletedBinPaths.add(normalizeRelPath(binaryDeletionMatch[1]));
      continue;
    }
    if (rawLine.startsWith("--- ")) {
      const target = rawLine.slice(4).trim();
      pendingOldPath =
        target === "/dev/null"
          ? undefined
          : normalizeRelPath(target.startsWith("a/") ? target.slice(2) : target);
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        if (pendingOldPath) deletedBinPaths.add(pendingOldPath);
        currentFile = undefined;
      } else {
        currentFile = normalizeRelPath(target.startsWith("b/") ? target.slice(2) : target);
        recordBinViolation(currentFile);
      }
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      const match = rawLine.match(/\+(\d+)/);
      currentLine = match ? Number.parseInt(match[1], 10) : 0;
      continue;
    }
    if (!currentFile) continue;

    if (rawLine.startsWith("+") && !rawLine.startsWith("+++")) {
      scanAddedLine(currentFile, currentLine, rawLine.slice(1), violations);
      currentLine += 1;
    } else if (!rawLine.startsWith("-") && !rawLine.startsWith("\\")) {
      currentLine += 1;
    }
  }

  for (const rawPath of changedPaths) {
    const filePath = normalizeRelPath(rawPath);
    if (deletedBinPaths.has(filePath)) continue;
    recordBinViolation(filePath);
  }

  for (const file of untrackedFiles) {
    const filePath = normalizeRelPath(file.path);
    recordBinViolation(filePath);
    const lines = (file.content ?? "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      scanAddedLine(filePath, i + 1, lines[i], violations);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatVerifySummary(steps, { ok, totalMs, mode }) {
  const lines = [
    `SAP ADE verify (${mode}): ${ok ? "PASS" : "FAIL"} (${formatDuration(totalMs)})`,
    ...steps.map((step) => {
      const suffix = step.status === "FAIL" && step.detail ? ` — ${step.detail}` : "";
      return `  [${step.status}] ${step.name} (${formatDuration(step.durationMs)})${suffix}`;
    }),
  ];
  return `${lines.join("\n")}\n`;
}

export function readSeamBaseTag(repoRoot) {
  const ciPath = NodePath.join(repoRoot, ".gitlab-ci.yml");
  try {
    const content = NodeFS.readFileSync(ciPath, "utf8");
    const match = content.match(/^\s*SAP_ADE_BASE_TAG:\s*["']?([^"'\s#]+)["']?/m);
    if (match?.[1]) {
      return match[1];
    }
  } catch {
    // Fall back to default base tag if .gitlab-ci.yml is unavailable.
  }
  return DEFAULT_UPSTREAM_BASE_TAG;
}

function buildChildEnv(repoRoot) {
  NodeFS.mkdirSync(TEST_TMPDIR, { recursive: true });
  const pathParts = [
    NodePath.join(repoRoot, "node_modules", ".bin"),
    NodePath.join(NodeOS.homedir(), ".local", "bin"),
    NodeProcess.env.PATH ?? "",
  ].filter((part) => part.length > 0);
  return {
    ...NodeProcess.env,
    PATH: pathParts.join(NodePath.delimiter),
    TMPDIR: TEST_TMPDIR,
  };
}

function runGit(args, repoRoot) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout ?? "";
}

function collectGitChanges(repoRoot, baseRef) {
  runGit(["rev-parse", "--verify", `${baseRef}^{commit}`], repoRoot);
  const mergeBase = runGit(["merge-base", baseRef, "HEAD"], repoRoot).trim();

  const trackedNames = runGit(["diff", "--name-only", mergeBase], repoRoot);
  const deletedRaw = runGit(["diff", "--name-only", "--diff-filter=D", mergeBase], repoRoot);
  const deletedPaths = deletedRaw
    .split(/\r?\n/)
    .map((line) => normalizeRelPath(line.trim()))
    .filter((line) => line.length > 0);
  const untrackedRaw = runGit(["ls-files", "--others", "--exclude-standard"], repoRoot);

  const untrackedPaths = untrackedRaw
    .split(/\r?\n/)
    .map((line) => normalizeRelPath(line.trim()))
    .filter((line) => line.length > 0);

  const changedPaths = [
    ...new Set(
      [trackedNames, untrackedRaw]
        .join("\n")
        .split(/\r?\n/)
        .map((line) => normalizeRelPath(line.trim()))
        .filter((line) => line.length > 0),
    ),
  ].sort((a, b) => a.localeCompare(b, "en"));

  const diffText = runGit(["diff", "--unified=0", "--no-color", mergeBase], repoRoot);

  const untrackedFiles = [];
  for (const relPath of untrackedPaths) {
    if (
      !relPath.startsWith("packages/sap-ade-core/bin/") &&
      !isFlatUiTarget(relPath) &&
      !isCorpLeakTarget(relPath)
    ) {
      continue;
    }
    const absPath = NodePath.join(repoRoot, relPath);
    try {
      const stat = NodeFS.statSync(absPath);
      if (!stat.isFile() || stat.size > 1_048_576) {
        untrackedFiles.push({ path: relPath, content: "" });
        continue;
      }
      untrackedFiles.push({ path: relPath, content: NodeFS.readFileSync(absPath, "utf8") });
    } catch {
      untrackedFiles.push({ path: relPath, content: "" });
    }
  }

  return { mergeBase, changedPaths, diffText, untrackedFiles, deletedPaths };
}

function runCommandAsync(command, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd,
      env,
      shell: NodeProcess.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      resolve({
        ok: false,
        detail: error.message,
        output: error.message,
      });
    });
    child.on("close", (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      const combined = `${stdout}\n${stderr}`.trim();
      if (code !== 0) {
        const firstLine = combined.split(/\r?\n/).find((line) => line.trim().length > 0);
        resolve({
          ok: false,
          detail: firstLine ?? `${command} exited with code ${code}`,
          output: combined,
        });
        return;
      }
      resolve({ ok: true, detail: "", output: `${stdout}${stderr}` });
    });
  });
}

function listScriptTests(repoRoot) {
  const dir = NodePath.join(repoRoot, "scripts", "sap-ade");
  return NodeFS.readdirSync(dir)
    .filter((entry) => entry.endsWith(".test.mjs"))
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((entry) => NodePath.join("scripts", "sap-ade", entry));
}

function existingPaths(repoRoot, relPaths) {
  return relPaths.filter((relPath) => NodeFS.existsSync(NodePath.join(repoRoot, relPath)));
}

async function runStepAsync(name, fn) {
  const startedAt = Date.now();
  const result = await fn();
  return {
    name,
    status: result.status,
    durationMs: Date.now() - startedAt,
    detail: result.detail ?? "",
    output: result.output ?? "",
  };
}

async function main() {
  let options;
  try {
    options = parseVerifyArgs(NodeProcess.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    NodeProcess.stderr.write(`${message}\n`);
    NodeProcess.default.exitCode = 2;
    return;
  }

  const startedAt = Date.now();
  const env = buildChildEnv(REPO_ROOT);
  const seamBaseTag = readSeamBaseTag(REPO_ROOT);
  let gitChanges;
  try {
    gitChanges = collectGitChanges(REPO_ROOT, options.base);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      NodeProcess.stdout.write(
        `${JSON.stringify({ ok: false, mode: options.mode, base: options.base, totalMs: Date.now() - startedAt, error: message, steps: [] }, null, 2)}\n`,
      );
    } else {
      NodeProcess.stderr.write(`${message}\n`);
    }
    NodeProcess.default.exitCode = 2;
    return;
  }
  const plan = classifyChangedPaths(gitChanges.changedPaths, {
    mode: options.mode,
    runUi: options.runUi,
  });
  const useVitestChanged = shouldUseVitestChanged(gitChanges.changedPaths, {
    mode: options.mode,
    mergeBase: gitChanges.mergeBase,
  });

  const gatesOutcome = await runStepAsync("gates", async () => {
    const commands = [
      [
        NodeProcess.execPath,
        ["scripts/sap-ade/check-seam-budget.mjs", "--base", seamBaseTag, "--json"],
      ],
      [NodeProcess.execPath, ["packages/sap-ade-t3-adapter/scripts/sync-skills.mjs", "--check"]],
      [NodeProcess.execPath, ["scripts/sap-ade/verify-desktop-packaging.mjs", "--json"]],
    ];
    const gateResults = await Promise.all(
      commands.map(([cmd, args]) => runCommandAsync(cmd, args, { cwd: REPO_ROOT, env })),
    );
    const failedGate = gateResults.find((res) => !res.ok);
    if (failedGate) {
      return { status: "FAIL", detail: failedGate.detail, output: failedGate.output };
    }
    const hygiene = scanAddedDiffHygiene({
      diffText: gitChanges.diffText,
      changedPaths: gitChanges.changedPaths,
      untrackedFiles: gitChanges.untrackedFiles,
      deletedPaths: gitChanges.deletedPaths,
    });
    if (!hygiene.ok) {
      const first = hygiene.violations[0];
      const output = hygiene.violations
        .map((violation) => {
          const loc = violation.line ? `${violation.file}:${violation.line}` : violation.file;
          return `[${violation.rule}] ${loc}: ${violation.detail}`;
        })
        .join("\n");
      return {
        status: "FAIL",
        detail: `${first.rule} in ${first.file}: ${first.detail}`,
        output,
      };
    }
    return { status: "PASS" };
  });

  const parallelStepDefs = [
    {
      name: "script-tests",
      run: async () => {
        if (!plan.runScriptTests) return { status: "SKIP" };
        const testFiles = resolveScriptTestTargets(
          gitChanges.changedPaths,
          listScriptTests(REPO_ROOT),
          { mode: options.mode },
        );
        if (testFiles.length === 0) return { status: "SKIP" };
        const res = await runCommandAsync(
          NodeProcess.execPath,
          ["--test", `--test-concurrency=${SCRIPT_TEST_CONCURRENCY}`, ...testFiles],
          { cwd: REPO_ROOT, env },
        );
        return res.ok
          ? { status: "PASS" }
          : { status: "FAIL", detail: res.detail, output: res.output };
      },
    },
    {
      name: "fmt",
      run: async () => {
        const targets = existingPaths(REPO_ROOT, plan.fmtTargets);
        if (targets.length === 0) return { status: "SKIP" };
        const res = await runCommandAsync("vp", ["fmt", "--check", ...targets], {
          cwd: REPO_ROOT,
          env,
        });
        return res.ok
          ? { status: "PASS" }
          : { status: "FAIL", detail: res.detail, output: res.output };
      },
    },
    {
      name: "lint",
      run: async () => {
        const targets = existingPaths(REPO_ROOT, plan.lintTargets);
        if (targets.length === 0) return { status: "SKIP" };
        const res = await runCommandAsync(
          "effect-tsgo",
          ["vp", "lint", "--report-unused-disable-directives", ...targets],
          { cwd: REPO_ROOT, env },
        );
        return res.ok
          ? { status: "PASS" }
          : { status: "FAIL", detail: res.detail, output: res.output };
      },
    },
    {
      name: "typecheck",
      run: async () => {
        if (plan.typecheckPackages.length === 0) return { status: "SKIP" };
        const filterArgs = plan.typecheckPackages.flatMap((pkg) => ["--filter", pkg]);
        const res = await runCommandAsync("vp", ["run", "--parallel", ...filterArgs, "typecheck"], {
          cwd: REPO_ROOT,
          env,
        });
        return res.ok
          ? { status: "PASS" }
          : { status: "FAIL", detail: res.detail, output: res.output };
      },
    },
    {
      name: "tests",
      run: async () => {
        const commands = buildVitestTestCommands(plan, {
          repoRoot: REPO_ROOT,
          useChanged: useVitestChanged,
          mergeBase: gitChanges.mergeBase,
        });
        if (commands.length === 0) return { status: "SKIP" };
        const outcomes = await Promise.all(
          commands.map(async (item) => ({
            name: item.name,
            res: await runCommandAsync(item.cmd, item.args, { cwd: item.cwd, env }),
          })),
        );
        const failed = outcomes.filter((entry) => !entry.res.ok);
        if (failed.length > 0) {
          const combinedOutput = failed
            .map((entry) => `--- ${entry.name} ---\n${entry.res.output}`)
            .join("\n\n");
          return {
            status: "FAIL",
            detail: `${failed[0].name}: ${failed[0].res.detail}`,
            output: combinedOutput,
          };
        }
        return { status: "PASS" };
      },
    },
    {
      name: "knip",
      run: async () => {
        if (plan.knipWorkspaces.length === 0) return { status: "SKIP" };
        const workspaceArgs = plan.knipWorkspaces.flatMap((ws) => ["--workspace", ws]);
        const res = await runCommandAsync(
          "knip",
          [
            "--config",
            "scripts/sap-ade/knip.json",
            "--include",
            "files,dependencies",
            "--no-config-hints",
            ...workspaceArgs,
          ],
          { cwd: REPO_ROOT, env },
        );
        return res.ok
          ? { status: "PASS" }
          : { status: "FAIL", detail: res.detail, output: res.output };
      },
    },
  ];

  let allOutcomes;
  if (gatesOutcome.status === "FAIL") {
    allOutcomes = [
      gatesOutcome,
      ...parallelStepDefs.map((step) => ({
        name: step.name,
        status: "SKIP",
        durationMs: 0,
        detail: "",
        output: "",
      })),
    ];
  } else {
    const parallelOutcomes = await Promise.all(
      parallelStepDefs.map((step) => runStepAsync(step.name, step.run)),
    );
    allOutcomes = [gatesOutcome, ...parallelOutcomes];
  }

  const results = allOutcomes.map(({ name, status, durationMs, detail }) => ({
    name,
    status,
    durationMs,
    detail,
  }));
  const failedOutcomes = allOutcomes.filter((outcome) => outcome.status === "FAIL");
  const totalMs = Date.now() - startedAt;
  const ok = failedOutcomes.length === 0;

  if (!options.json && failedOutcomes.length > 0) {
    for (const outcome of failedOutcomes) {
      if (outcome.output) {
        NodeProcess.stderr.write(`\n[${outcome.name}]\n${outcome.output}\n`);
      }
    }
  }

  if (options.json) {
    NodeProcess.stdout.write(
      `${JSON.stringify({ ok, mode: options.mode, base: options.base, totalMs, steps: results }, null, 2)}\n`,
    );
  } else {
    NodeProcess.stdout.write(formatVerifySummary(results, { ok, totalMs, mode: options.mode }));
  }

  NodeProcess.default.exitCode = ok ? 0 : 1;
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  await main();
}
