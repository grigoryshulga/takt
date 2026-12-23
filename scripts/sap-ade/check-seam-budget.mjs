#!/usr/bin/env node
// Fails when a change touches a red-zone upstream file or grows the thin seam past its budget.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import {
  DEFAULT_UPSTREAM_BASE_TAG,
  EXEMPT_UPSTREAM_FILES,
  EXEMPT_UPSTREAM_PREFIXES,
  GENERATED_FILES,
  RED_ZONE,
  RED_ZONE_LINE_ALLOWANCE,
  UPSTREAM_LINE_BUDGET,
} from "./seam-budget-config.mjs";

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const HUNK_PATHSPEC_BATCH_SIZE = 100;

export const SUBSYSTEM_ORDER = [
  "web",
  "server",
  "provider",
  "contracts",
  "shared",
  "desktop",
  "other",
];

const EXEMPT_LOCALIZATION_PREFIXES = [
  "apps/web/src/i18n/translations/",
  "apps/desktop/src/i18n/translations/",
];

const EXEMPT_ASSET_PREFIXES = ["assets/", "apps/web/public/", "apps/desktop/resources/dmg/"];

class SeamBudgetError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

function readRefFlag(argv, index, flag) {
  const arg = argv[index];
  if (arg === flag) {
    const value = argv[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith("-")) {
      throw new SeamBudgetError(`${flag} requires a value that does not start with -.`, 2);
    }
    return { value, nextIndex: index + 1 };
  }
  const prefix = `${flag}=`;
  if (arg.startsWith(prefix)) {
    const value = arg.slice(prefix.length);
    if (value.length === 0 || value.startsWith("-")) {
      throw new SeamBudgetError(
        `${flag} requires a non-empty value that does not start with -.`,
        2,
      );
    }
    return { value, nextIndex: index };
  }
  return null;
}

export function parseSeamBudgetArgs(argv = []) {
  let base = DEFAULT_UPSTREAM_BASE_TAG;
  let head;
  let hasExplicitHead = false;
  let json = false;
  let staged = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--staged" || arg === "--cached") {
      staged = true;
      continue;
    }
    const baseFlag = readRefFlag(argv, i, "--base");
    if (baseFlag !== null) {
      base = baseFlag.value;
      i = baseFlag.nextIndex;
      continue;
    }
    const headFlag = readRefFlag(argv, i, "--head");
    if (headFlag !== null) {
      head = headFlag.value;
      hasExplicitHead = true;
      i = headFlag.nextIndex;
      continue;
    }
    throw new SeamBudgetError(`Unknown option: ${arg}`, 2);
  }

  if (staged && hasExplicitHead) {
    throw new SeamBudgetError("--head cannot be combined with --staged/--cached.", 2);
  }

  return {
    base,
    head: staged ? null : (head ?? "HEAD"),
    json,
    staged,
  };
}

export function formatGitFailure(args, result) {
  const parts = [`git ${args.join(" ")} failed`];
  if (result.error) {
    const code = result.error.code ? ` (${result.error.code})` : "";
    parts.push(`error: ${result.error.message}${code}`);
  }
  if (result.signal) {
    parts.push(`signal: ${result.signal}`);
  }
  if (typeof result.status === "number" && result.status !== 0) {
    parts.push(`exit ${result.status}`);
  }
  const stderr = typeof result.stderr === "string" ? result.stderr.trim() : "";
  if (stderr.length > 0) {
    parts.push(`stderr: ${stderr}`);
  }
  return parts.join(": ");
}

function runGit(args, { cwd = NodeProcess.cwd(), maxBuffer = GIT_MAX_BUFFER } = {}) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer,
  });
  if (result.error || result.signal || result.status !== 0) {
    throw new SeamBudgetError(formatGitFailure(args, result), 2);
  }
  return result.stdout ?? "";
}

export function parseNumstatZ(output) {
  if (!output) return [];
  const files = [];
  for (const record of output.split("\0")) {
    if (record.length === 0) continue;
    const firstTab = record.indexOf("\t");
    if (firstTab === -1) continue;
    const secondTab = record.indexOf("\t", firstTab + 1);
    if (secondTab === -1) continue;
    const addedRaw = record.slice(0, firstTab);
    const deletedRaw = record.slice(firstTab + 1, secondTab);
    const filePath = record.slice(secondTab + 1);
    if (filePath.length === 0) continue;
    const isBinary = addedRaw === "-" && deletedRaw === "-";
    files.push({
      path: filePath,
      added: addedRaw === "-" ? 0 : Number(addedRaw),
      deleted: deletedRaw === "-" ? 0 : Number(deletedRaw),
      isBinary,
    });
  }
  return files;
}

function unquoteGitHeaderPath(rawHeader, prefix) {
  const normalized = rawHeader.endsWith("\t") ? rawHeader.slice(0, -1) : rawHeader;
  if (normalized === "/dev/null") return null;
  let decoded = normalized;
  if (normalized.startsWith('"') && normalized.endsWith('"')) {
    const inner = normalized.slice(1, -1);
    const bytes = [];
    for (let i = 0; i < inner.length; i += 1) {
      const codePoint = inner.codePointAt(i);
      const ch = String.fromCodePoint(codePoint);
      if (ch !== "\\" || i + 1 >= inner.length) {
        bytes.push(...Buffer.from(ch, "utf8"));
        if (codePoint > 0xffff) i += 1;
        continue;
      }
      const next = inner[i + 1];
      if (next >= "0" && next <= "7" && /^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
        bytes.push(Number.parseInt(inner.slice(i + 1, i + 4), 8));
        i += 3;
        continue;
      }
      i += 1;
      if (next === "n") bytes.push(0x0a);
      else if (next === "r") bytes.push(0x0d);
      else if (next === "t") bytes.push(0x09);
      else if (next === "b") bytes.push(0x08);
      else if (next === "f") bytes.push(0x0c);
      else if (next === "a") bytes.push(0x07);
      else if (next === "v") bytes.push(0x0b);
      else if (next === "\\" || next === '"') bytes.push(next.charCodeAt(0));
      else bytes.push(...Buffer.from(`\\${next}`, "utf8"));
    }
    decoded = Buffer.from(bytes).toString("utf8");
  }
  return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
}

export function parseHunkCountsByFile(diffText) {
  const hunksByFile = new Map();
  if (!diffText) return hunksByFile;

  let currentFile = null;
  let pendingOldPath = null;
  let remainingOld = 0;
  let remainingNew = 0;

  for (const line of diffText.split("\n")) {
    if (remainingOld > 0 || remainingNew > 0) {
      if (line.startsWith("-")) {
        remainingOld -= 1;
      } else if (line.startsWith("+")) {
        remainingNew -= 1;
      } else if (line.startsWith(" ")) {
        remainingOld -= 1;
        remainingNew -= 1;
      }
      continue;
    }

    if (line.startsWith("diff --git ")) {
      currentFile = null;
      pendingOldPath = null;
      continue;
    }
    if (line.startsWith("--- ")) {
      pendingOldPath = unquoteGitHeaderPath(line.slice(4), "a/");
      continue;
    }
    if (line.startsWith("+++ ")) {
      const nextPath = unquoteGitHeaderPath(line.slice(4), "b/");
      currentFile = nextPath ?? pendingOldPath;
      continue;
    }
    if (line.startsWith("@@ ") && currentFile !== null) {
      hunksByFile.set(currentFile, (hunksByFile.get(currentFile) ?? 0) + 1);
      const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (match) {
        remainingOld = match[2] === undefined ? 1 : Number(match[2]);
        remainingNew = match[4] === undefined ? 1 : Number(match[4]);
      }
    }
  }

  return hunksByFile;
}

export function classifySubsystem(filePath) {
  if (filePath.startsWith("apps/web/")) return "web";
  if (filePath.startsWith("apps/server/")) return "server";
  if (filePath.startsWith("packages/provider-")) return "provider";
  if (filePath.startsWith("packages/contracts/")) return "contracts";
  if (filePath.startsWith("packages/shared/")) return "shared";
  if (filePath.startsWith("apps/desktop/")) return "desktop";
  return "other";
}

export function classifyExemptCategory(file) {
  if (EXEMPT_LOCALIZATION_PREFIXES.some((prefix) => file.path.startsWith(prefix))) {
    return "localization";
  }
  if (file.isBinary || EXEMPT_ASSET_PREFIXES.some((prefix) => file.path.startsWith(prefix))) {
    return "assets";
  }
  return "runtime";
}

function emptyStats() {
  return { files: 0, added: 0, deleted: 0, lines: 0 };
}

function addFileStats(bucket, file) {
  bucket.files += 1;
  bucket.added += file.added;
  bucket.deleted += file.deleted;
  bucket.lines += file.added + file.deleted;
}

function resolveExemptReason(filePath) {
  const exact = EXEMPT_UPSTREAM_FILES.get(filePath);
  if (exact !== undefined) return exact;
  for (const [prefix, reason] of EXEMPT_UPSTREAM_PREFIXES) {
    if (filePath.startsWith(prefix)) return reason;
  }
  return undefined;
}

function collectHunksForPaths(paths, { cwd, staged, base, mergeBase, headCommit, maxBuffer }) {
  const hunksByFile = new Map();
  if (paths.length === 0) return hunksByFile;

  for (let i = 0; i < paths.length; i += HUNK_PATHSPEC_BATCH_SIZE) {
    const batch = paths.slice(i, i + HUNK_PATHSPEC_BATCH_SIZE);
    const diffArgs = staged
      ? [
          "--literal-pathspecs",
          "-c",
          "core.quotepath=false",
          "diff",
          "--cached",
          "--no-renames",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "-U0",
          base,
          "--",
          ...batch,
        ]
      : [
          "--literal-pathspecs",
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-renames",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "-U0",
          mergeBase,
          headCommit,
          "--",
          ...batch,
        ];
    const diffText = runGit(diffArgs, { cwd, maxBuffer });
    for (const [filePath, count] of parseHunkCountsByFile(diffText)) {
      hunksByFile.set(filePath, (hunksByFile.get(filePath) ?? 0) + count);
    }
  }

  return hunksByFile;
}

export function measureSeamBudget({
  base = DEFAULT_UPSTREAM_BASE_TAG,
  head,
  staged = false,
  cwd = NodeProcess.cwd(),
  maxBuffer = GIT_MAX_BUFFER,
} = {}) {
  if (staged && head !== null && head !== undefined) {
    throw new SeamBudgetError("--head cannot be combined with --staged/--cached.", 2);
  }

  const baseCommit = runGit(["rev-parse", "--verify", `${base}^{commit}`], {
    cwd,
    maxBuffer,
  }).trim();
  const effectiveHead = staged ? null : (head ?? "HEAD");
  const headCommit = staged
    ? null
    : runGit(["rev-parse", "--verify", `${effectiveHead}^{commit}`], { cwd, maxBuffer }).trim();
  const mergeBase = staged
    ? null
    : runGit(["merge-base", baseCommit, headCommit], { cwd, maxBuffer }).trim();
  const treeRef = staged ? baseCommit : mergeBase;

  const diffArgs = staged
    ? [
        "diff",
        "--cached",
        "--numstat",
        "--no-renames",
        "--no-color",
        "--no-ext-diff",
        "-z",
        baseCommit,
      ]
    : [
        "diff",
        "--numstat",
        "--no-renames",
        "--no-color",
        "--no-ext-diff",
        "-z",
        mergeBase,
        headCommit,
      ];
  const files = parseNumstatZ(runGit(diffArgs, { cwd, maxBuffer }));

  const treeFiles = new Set(
    runGit(["ls-tree", "-r", "--name-only", "-z", treeRef], { cwd, maxBuffer })
      .split("\0")
      .filter((entry) => entry.length > 0),
  );

  const existingUpstreamFiles = [];
  const newFiles = [];
  const generatedFiles = [];
  const exemptFiles = [];
  const redZoneViolations = [];
  const binaryFiles = [];

  const recordBinary = (file, classification) => {
    if (file.isBinary) {
      binaryFiles.push({ ...file, classification });
    }
  };

  for (const file of files) {
    if (GENERATED_FILES.has(file.path)) {
      generatedFiles.push(file);
      recordBinary(file, "generated");
      continue;
    }
    if (RED_ZONE.has(file.path)) {
      const allowance = RED_ZONE_LINE_ALLOWANCE.get(file.path);
      if (allowance !== undefined && file.added + file.deleted <= allowance.maxLines) {
        exemptFiles.push({
          ...file,
          reason: `${allowance.reason} (red-zone allowance <= ${allowance.maxLines} lines)`,
        });
        recordBinary(file, "exempt");
      } else {
        redZoneViolations.push(file);
        recordBinary(file, "red-zone");
      }
      continue;
    }
    const exemptReason = resolveExemptReason(file.path);
    if (exemptReason !== undefined) {
      exemptFiles.push({ ...file, reason: exemptReason });
      recordBinary(file, "exempt");
      continue;
    }
    if (treeFiles.has(file.path)) {
      existingUpstreamFiles.push(file);
      recordBinary(file, "upstream");
    } else {
      newFiles.push(file);
      recordBinary(file, "new");
    }
  }

  const hunksByFile = collectHunksForPaths(
    existingUpstreamFiles.map((file) => file.path),
    { cwd, staged, base: baseCommit, mergeBase, headCommit, maxBuffer },
  );

  const subsystems = Object.fromEntries(
    SUBSYSTEM_ORDER.map((name) => [name, { files: 0, added: 0, deleted: 0, lines: 0, hunks: 0 }]),
  );

  let upstreamHunks = 0;
  const upstreamFiles = existingUpstreamFiles.map((file) => {
    const hunks = hunksByFile.get(file.path) ?? 0;
    upstreamHunks += hunks;
    const subsystem = subsystems[classifySubsystem(file.path)];
    subsystem.files += 1;
    subsystem.added += file.added;
    subsystem.deleted += file.deleted;
    subsystem.lines += file.added + file.deleted;
    subsystem.hunks += hunks;
    return { ...file, hunks };
  });

  const exemptSummary = {
    total: emptyStats(),
    localization: emptyStats(),
    assets: emptyStats(),
    runtime: emptyStats(),
  };
  const exemptRuntime = [];

  for (const file of exemptFiles) {
    const category = classifyExemptCategory(file);
    addFileStats(exemptSummary.total, file);
    addFileStats(exemptSummary[category], file);
    if (category === "runtime") {
      exemptRuntime.push(file);
    }
  }

  const upstreamLines = upstreamFiles.reduce((total, file) => total + file.added + file.deleted, 0);
  const budgetViolation = upstreamLines > UPSTREAM_LINE_BUDGET;

  return {
    base,
    head: effectiveHead,
    mergeBase,
    staged,
    upstreamFiles,
    upstreamFileCount: upstreamFiles.length,
    upstreamLines,
    upstreamHunks,
    upstreamLineBudget: UPSTREAM_LINE_BUDGET,
    subsystems,
    newFiles,
    generatedFiles,
    exemptFiles,
    exemptSummary,
    exemptRuntime,
    binaryFiles,
    redZoneViolations,
    ok: redZoneViolations.length === 0 && !budgetViolation,
  };
}

function formatStatsInline(stats) {
  return `${stats.files} files, +${stats.added} -${stats.deleted}`;
}

export function formatTextReport(report) {
  const scope = report.staged
    ? `${report.base} (staged index)`
    : report.head && report.head !== "HEAD"
      ? `${report.base}...${report.head}`
      : report.base;
  const lines = [
    `Seam budget vs ${scope}: ${report.upstreamLines}/${report.upstreamLineBudget} lines in ${report.upstreamFileCount} existing upstream files (${report.upstreamHunks} hunks), ${report.newFiles.length} new files, ${report.generatedFiles.length} generated and ${report.exemptFiles.length} exempt files excluded (runtime: ${formatStatsInline(report.exemptSummary.runtime)}; localization: ${formatStatsInline(report.exemptSummary.localization)}; assets: ${formatStatsInline(report.exemptSummary.assets)}).`,
  ];

  if (report.binaryFiles.length > 0) {
    const counts = new Map();
    for (const file of report.binaryFiles) {
      counts.set(file.classification, (counts.get(file.classification) ?? 0) + 1);
    }
    const breakdown = [...counts.entries()].map(([kind, count]) => `${count} ${kind}`).join(", ");
    lines.push(`Binary files: ${report.binaryFiles.length} (${breakdown}).`);
  }

  const nonEmptySubsystems = SUBSYSTEM_ORDER.filter((name) => report.subsystems[name].files > 0);
  if (nonEmptySubsystems.length > 0) {
    lines.push("Subsystems:");
    for (const name of nonEmptySubsystems) {
      const stats = report.subsystems[name];
      lines.push(
        `  ${name}: ${stats.files} files, +${stats.added} -${stats.deleted} (${stats.lines} lines, ${stats.hunks} hunks)`,
      );
    }
  }

  for (const file of report.upstreamFiles) {
    const binaryTag = file.isBinary ? " (binary)" : "";
    lines.push(`  ${file.path} +${file.added} -${file.deleted} (${file.hunks} hunks)${binaryTag}`);
  }

  return `${lines.join("\n")}\n`;
}

function main() {
  let options;
  try {
    options = parseSeamBudgetArgs(NodeProcess.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    NodeProcess.stderr.write(`${message}\n`);
    NodeProcess.default.exitCode = error instanceof SeamBudgetError ? error.exitCode : 2;
    return;
  }

  let report;
  try {
    report = measureSeamBudget({
      base: options.base,
      head: options.head,
      staged: options.staged,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    NodeProcess.stderr.write(`${message}\n`);
    NodeProcess.default.exitCode = error instanceof SeamBudgetError ? error.exitCode : 2;
    return;
  }

  if (options.json) {
    NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    NodeProcess.stdout.write(formatTextReport(report));
    for (const file of report.redZoneViolations) {
      NodeProcess.stderr.write(`RED ZONE touched: ${file.path}\n`);
    }
    if (report.upstreamLines > report.upstreamLineBudget) {
      NodeProcess.stderr.write(
        `Upstream seam budget exceeded: ${report.upstreamLines} > ${report.upstreamLineBudget} lines.\n`,
      );
    }
  }

  NodeProcess.default.exitCode = report.ok ? 0 : 1;
}

const isMainModule =
  NodeProcess.argv[1] !== undefined &&
  NodePath.resolve(NodeProcess.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMainModule) {
  main();
}
