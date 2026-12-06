#!/usr/bin/env node
// Fails when a change touches a red-zone upstream file or grows the thin seam past its budget.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";

const BASE = (() => {
  const index = NodeProcess.argv.indexOf("--base");
  return index === -1 ? "v0.1.14" : NodeProcess.argv[index + 1];
})();
const JSON_OUTPUT = NodeProcess.argv.includes("--json");
const UPSTREAM_LINE_BUDGET = 55;
const GENERATED_FILES = new Set(["pnpm-lock.yaml", "apps/web/src/routeTree.gen.ts"]);

const RED_ZONE = new Set([
  "apps/server/src/ws.ts",
  "packages/contracts/src/rpc.ts",
  "packages/contracts/src/settings.ts",
  "apps/web/src/components/Sidebar.tsx",
  "pnpm-workspace.yaml",
  "apps/web/src/components/settings/settingsSearch.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/serverSettings.ts",
  "apps/web/src/components/ChatView.tsx",
  "apps/server/src/httpCors.ts",
  "apps/web/vite.config.ts",
  "packages/shared/src/devProxy.ts",
  "apps/web/src/lib/syntaxHighlighting.ts",
  "apps/web/src/components/DiffWorkerPoolProvider.tsx",
  "packages/client-runtime/src/highlightingExtensions.ts",
]);

const git = (args) => {
  const result = NodeChildProcess.spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) {
    NodeProcess.stderr.write(`git ${args.join(" ")} failed: ${result.stderr ?? ""}\n`);
    NodeProcess.exit(2);
  }
  return result.stdout;
};

git(["rev-parse", "--verify", `${BASE}^{commit}`]);

const numstat = git(["diff", "--numstat", "--no-renames", `${BASE}...HEAD`]);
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
const redZoneViolations = [];

for (const file of files) {
  if (GENERATED_FILES.has(file.path)) {
    generatedFiles.push(file);
    continue;
  }
  if (RED_ZONE.has(file.path)) {
    redZoneViolations.push(file);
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
  upstreamFiles: existingUpstreamFiles,
  upstreamLines,
  upstreamLineBudget: UPSTREAM_LINE_BUDGET,
  newFiles,
  generatedFiles,
  redZoneViolations,
  ok: redZoneViolations.length === 0 && !budgetViolation,
};

if (JSON_OUTPUT) {
  NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  NodeProcess.stdout.write(
    `Seam budget vs ${BASE}: ${upstreamLines}/${UPSTREAM_LINE_BUDGET} lines in ${existingUpstreamFiles.length} existing upstream files, ${newFiles.length} new files, ${generatedFiles.length} generated files exempt.\n`,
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
