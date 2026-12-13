#!/usr/bin/env node
// Fails when a change touches a red-zone upstream file or grows the thin seam past its budget.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import {
  EXEMPT_UPSTREAM_FILES,
  EXEMPT_UPSTREAM_PREFIXES,
  GENERATED_FILES,
  RED_ZONE,
  RED_ZONE_LINE_ALLOWANCE,
  UPSTREAM_LINE_BUDGET,
} from "./seam-budget-config.mjs";

const argv = NodeProcess.argv.slice(2);

const baseValue = () => {
  const index = argv.indexOf("--base");
  if (index === -1) return "v0.1.16";
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    NodeProcess.stderr.write("--base requires a value that does not start with -.\n");
    NodeProcess.exit(2);
  }
  return value;
};

const BASE = baseValue();
const JSON_OUTPUT = argv.includes("--json");
const STAGED = argv.includes("--staged") || argv.includes("--cached");

const git = (args) => {
  const result = NodeChildProcess.spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    NodeProcess.stderr.write(`git ${args.join(" ")} failed: ${result.stderr ?? ""}\n`);
    NodeProcess.exit(2);
  }
  return result.stdout;
};

git(["rev-parse", "--verify", `${BASE}^{commit}`]);

const diffArgs = STAGED
  ? ["diff", "--cached", "--numstat", "--no-renames", BASE]
  : ["diff", "--numstat", "--no-renames", `${BASE}...HEAD`];
const numstat = git(diffArgs);
const files = numstat
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.length > 0)
  .map((line) => {
    const [added, deleted, ...pathParts] = line.split("\t");
    return {
      path: pathParts.join("\t"),
      added: added === "-" ? 0 : Number(added),
      deleted: deleted === "-" ? 0 : Number(deleted),
    };
  });

const existedAtBase = (path) => {
  const result = NodeChildProcess.spawnSync("git", ["cat-file", "-e", `${BASE}:${path}`], {
    stdio: "ignore",
  });
  return result.status === 0;
};

const existingUpstreamFiles = [];
const newFiles = [];
const generatedFiles = [];
const exemptFiles = [];
const redZoneViolations = [];

const resolveExemptReason = (filePath) => {
  const exact = EXEMPT_UPSTREAM_FILES.get(filePath);
  if (exact !== undefined) return exact;
  for (const [prefix, reason] of EXEMPT_UPSTREAM_PREFIXES) {
    if (filePath.startsWith(prefix)) return reason;
  }
  return undefined;
};

for (const file of files) {
  if (GENERATED_FILES.has(file.path)) {
    generatedFiles.push(file);
    continue;
  }
  if (RED_ZONE.has(file.path)) {
    const allowance = RED_ZONE_LINE_ALLOWANCE.get(file.path);
    if (allowance !== undefined && file.added + file.deleted <= allowance.maxLines) {
      exemptFiles.push({
        ...file,
        reason: `${allowance.reason} (red-zone allowance <= ${allowance.maxLines} lines)`,
      });
    } else {
      redZoneViolations.push(file);
    }
    continue;
  }
  const exemptReason = resolveExemptReason(file.path);
  if (exemptReason !== undefined) {
    exemptFiles.push({ ...file, reason: exemptReason });
    continue;
  }
  if (existedAtBase(file.path)) {
    existingUpstreamFiles.push(file);
  } else {
    newFiles.push(file);
  }
}

const upstreamLines = existingUpstreamFiles.reduce(
  (total, file) => total + file.added + file.deleted,
  0,
);
const budgetViolation = upstreamLines > UPSTREAM_LINE_BUDGET;

const report = {
  base: BASE,
  staged: STAGED,
  upstreamFiles: existingUpstreamFiles,
  upstreamLines,
  upstreamLineBudget: UPSTREAM_LINE_BUDGET,
  newFiles,
  generatedFiles,
  exemptFiles,
  redZoneViolations,
  ok: redZoneViolations.length === 0 && !budgetViolation,
};

if (JSON_OUTPUT) {
  NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  NodeProcess.stdout.write(
    `Seam budget vs ${BASE}${STAGED ? " (staged index)" : ""}: ${upstreamLines}/${UPSTREAM_LINE_BUDGET} lines in ${existingUpstreamFiles.length} existing upstream files, ${newFiles.length} new files, ${generatedFiles.length} generated and ${exemptFiles.length} exempt files excluded.\n`,
  );
  for (const file of existingUpstreamFiles) {
    NodeProcess.stdout.write(`  ${file.path} +${file.added} -${file.deleted}\n`);
  }
  for (const file of redZoneViolations) {
    NodeProcess.stderr.write(`RED ZONE touched: ${file.path}\n`);
  }
  if (budgetViolation) {
    NodeProcess.stderr.write(
      `Upstream seam budget exceeded: ${upstreamLines} > ${UPSTREAM_LINE_BUDGET} lines.\n`,
    );
  }
}

NodeProcess.exit(report.ok ? 0 : 1);
