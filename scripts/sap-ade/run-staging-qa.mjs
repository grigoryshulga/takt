#!/usr/bin/env node
// Layer B Staging QA runner for Takt (SAP ADE) against live read-only SAP DEV (client 100).
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  HELP_TEXT,
  StagingQaConfigError,
  assertIsolatedBaseDir,
  assertPortAvailable,
  resolveStagingQaConfig,
} from "./staging-qa/config.mjs";
import { deriveForbiddenDomainsFromHostnames } from "./staging-qa/dom-gate.mjs";
import {
  StagingQaIsolationError,
  assertGitWorkingTreeClean,
  backupSqliteDatabase,
  getGitHeadCommit,
  prepareIsolatedStagingHome,
  readRepoPackageVersion,
  resolveWorkspaceVpBinary,
  sanitizeSapStateSqlite,
  verifyDevOnlySqlite,
  verifySidecarBinary,
} from "./staging-qa/isolation.mjs";
import { buildStagingQaReport, writeReportAtomic } from "./staging-qa/report.mjs";
import { runStagingScenarios } from "./staging-qa/scenarios.mjs";
import { startStagingStack } from "./staging-qa/server-lifecycle.mjs";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

export async function buildDryRunPlan(
  config,
  { repoRoot = REPO_ROOT, materializeSidecar = true } = {},
) {
  await assertPortAvailable(config.port);
  const vpBinaryPath = resolveWorkspaceVpBinary(repoRoot);
  const gitStatus = assertGitWorkingTreeClean(repoRoot, "dry-run");
  const sidecar = verifySidecarBinary({
    repoRoot,
    materialize: materializeSidecar,
  });

  const plannedBaseDir =
    config.baseDir ?? NodePath.join(NodeOS.tmpdir(), "takt-staging-qa-<ephemeral>");
  assertIsolatedBaseDir(plannedBaseDir, config.sourceHome);

  // Inspect source home safely in a temporary copy (never mutates --source-home).
  let isolationCheck = {
    sourceHomeExists: NodeFS.existsSync(config.sourceHome),
    sourceSqlitePresent: false,
    devProfilesEligible: 0,
    strippedEnvironments: [],
    verifiedDevOnly: false,
  };

  const sourceSqlite = NodePath.join(config.sourceHome, "userdata", "sap-ade", "state.sqlite");
  if (!isolationCheck.sourceHomeExists || !NodeFS.existsSync(sourceSqlite)) {
    throw new StagingQaIsolationError(
      `Fail-closed: source SAP state database not found at ${sourceSqlite}.`,
      "SOURCE_SQLITE_MISSING",
    );
  }
  isolationCheck.sourceSqlitePresent = true;

  const probeDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-staging-qa-dryrun-"));
  try {
    const probeDb = NodePath.join(probeDir, "state.sqlite");
    const backup = backupSqliteDatabase(sourceSqlite, probeDb);
    const sanitized = sanitizeSapStateSqlite(probeDb, {
      targetClient: config.client,
      profileSelector: config.profile,
    });
    const verification = verifyDevOnlySqlite(probeDb, config.client);
    if (!verification.ok) {
      throw new StagingQaIsolationError(
        `Fail-closed: dry-run SQLite DEV-only check failed: ${verification.violations.join("; ")}`,
        "SQLITE_VERIFICATION_FAILED",
      );
    }
    isolationCheck = {
      sourceHomeExists: true,
      sourceSqlitePresent: true,
      backupMethod: backup.method,
      devProfilesEligible: sanitized.keptProfiles.length,
      devProfileLabels: sanitized.keptProfiles.map((profile) => profile.label),
      strippedEnvironments: sanitized.removedEnvNames,
      removedCacheKeys: sanitized.removedCacheKeys,
      verifiedDevOnly: verification.ok,
    };
  } finally {
    NodeFS.rmSync(probeDir, { recursive: true, force: true });
  }

  return {
    mode: "dry-run",
    ok: true,
    version: readRepoPackageVersion(repoRoot),
    commit: getGitHeadCommit(repoRoot),
    sidecar: {
      target: sidecar.target,
      binaryPath: sidecar.binaryPath,
      lockVersion: sidecar.lockVersion,
      actualVersion: sidecar.actualVersion,
    },
    tooling: {
      vpBinaryPath,
      gitClean: gitStatus.clean,
    },
    config: {
      port: config.port,
      themes: config.themes,
      scenarios: config.scenarios,
      className: config.className,
      tableName: config.tableName,
      tableSecondary: config.tableSecondary,
      searchQuery: config.searchQuery,
      client: config.client,
      profile: config.profile,
      sourceHome: config.sourceHome,
      baseDir: plannedBaseDir,
      outDir: config.outDir,
      configFile: config.configFile,
    },
    isolation: isolationCheck,
    readOnlyMode: true,
    executionPlan: config.themes.flatMap((theme) =>
      config.scenarios.map((scenarioId) => ({
        theme,
        scenario: scenarioId,
        screenshot:
          scenarioId === "B09" ? null : NodePath.join(config.outDir, theme, `${scenarioId}.png`),
      })),
    ),
  };
}

export async function runCli(
  argv = NodeProcess.argv.slice(2),
  { repoRoot = REPO_ROOT, stdout = NodeProcess.stdout, stderr = NodeProcess.stderr } = {},
) {
  let config;
  try {
    config = resolveStagingQaConfig(argv, { cwd: repoRoot });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr.write(`${message}\n`);
    return 2;
  }

  if (config.help) {
    stdout.write(HELP_TEXT);
    return 0;
  }

  if (config.dryRun) {
    try {
      const plan = await buildDryRunPlan(config, { repoRoot });
      stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stderr.write(`${message}\n`);
      return error instanceof StagingQaConfigError || error instanceof StagingQaIsolationError
        ? 2
        : 1;
    }
  }

  const startedAt = new Date().toISOString();
  const version = readRepoPackageVersion(repoRoot);
  const commit = getGitHeadCommit(repoRoot);
  let sidecarVersion = "unknown";
  let stack = null;
  let isolated = null;
  let teardownVerified = false;
  let scenarios = [];
  let readOnlyViolations = [];
  let fatalError = null;
  let signalTriggered = false;

  let cleanupPromise = null;
  const cleanup = () => {
    if (cleanupPromise !== null) return cleanupPromise;
    cleanupPromise = (async () => {
      if (stack) {
        const res = await stack.teardown();
        teardownVerified = res.verified;
        return res;
      }
      if (isolated) {
        try {
          NodeFS.rmSync(isolated.baseDir, { recursive: true, force: true });
        } catch {
          // Checked below.
        }
        teardownVerified = !NodeFS.existsSync(isolated.baseDir);
        const details = teardownVerified
          ? []
          : [`Temporary base directory ${isolated.baseDir} still exists.`];
        return { verified: teardownVerified, details };
      }
      teardownVerified = true;
      return { verified: true, details: [] };
    })();
    return cleanupPromise;
  };

  const onSigInt = () => {
    if (signalTriggered) return;
    signalTriggered = true;
    fatalError = "Interrupted by SIGINT";
    void cleanup().finally(() => {
      NodeProcess.exit(130);
    });
  };
  const onSigTerm = () => {
    if (signalTriggered) return;
    signalTriggered = true;
    fatalError = "Interrupted by SIGTERM";
    void cleanup().finally(() => {
      NodeProcess.exit(143);
    });
  };
  NodeProcess.default.on("SIGINT", onSigInt);
  NodeProcess.default.on("SIGTERM", onSigTerm);

  try {
    await assertPortAvailable(config.port);
    const vpBinaryPath = resolveWorkspaceVpBinary(repoRoot);
    assertGitWorkingTreeClean(repoRoot, "pre-run");

    const sidecar = verifySidecarBinary({ repoRoot, materialize: true });
    sidecarVersion = sidecar.actualVersion;

    isolated = prepareIsolatedStagingHome({
      sourceHome: config.sourceHome,
      explicitBaseDir: config.baseDir,
      targetClient: config.client,
      profileSelector: config.profile,
    });

    const forbiddenDomains = deriveForbiddenDomainsFromHostnames(
      isolated.sanitized.hostnames,
      config.forbiddenDomains,
    );

    stack = await startStagingStack({
      repoRoot,
      baseDir: isolated.baseDir,
      serverPort: config.port,
      authToken: isolated.authToken,
      sidecarPath: sidecar.binaryPath,
      vpBinaryPath,
      onSpawned: (handle) => {
        stack = handle;
      },
    });

    const runResult = await runStagingScenarios({
      repoRoot,
      config,
      stack,
      isolated,
      sidecar,
      forbiddenDomains,
    });
    scenarios = runResult.scenarios;
    readOnlyViolations = runResult.readOnlyViolations;

    assertGitWorkingTreeClean(repoRoot, "post-run");
  } catch (error) {
    fatalError = error instanceof Error ? error.message : String(error);
    stderr.write(`Staging QA failed: ${fatalError}\n`);
  } finally {
    NodeProcess.default.off("SIGINT", onSigInt);
    NodeProcess.default.off("SIGTERM", onSigTerm);
    const teardownResult = await cleanup();
    if (!teardownResult.verified) {
      const detail = teardownResult.details.join("; ");
      fatalError = fatalError
        ? `${fatalError} | Teardown failed: ${detail}`
        : `Teardown failed: ${detail}`;
      stderr.write(`Teardown verification failed: ${detail}\n`);
    }
  }

  const finishedAt = new Date().toISOString();
  const report = buildStagingQaReport({
    version,
    commit,
    sidecarVersion,
    startedAt,
    finishedAt,
    themes: config.themes,
    scenarios,
    readOnlyViolations,
    teardownVerified,
    fatalError,
  });

  const reportPath = writeReportAtomic(config.outDir, report);
  NodeProcess.stdout.write(
    `${JSON.stringify({ reportPath, overallStatus: report.overallStatus, summary: report.summary, teardownVerified: report.teardownVerified }, null, 2)}\n`,
  );

  return report.overallStatus === "pass" ? 0 : 1;
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  const exitCode = await runCli(NodeProcess.argv.slice(2));
  NodeProcess.exit(exitCode);
}
