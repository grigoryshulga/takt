#!/usr/bin/env node
// Layer B Staging QA runner for Takt (SAP ADE) against live read-only SAP DEV (client 100).
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import * as CFG from "./staging-qa/config.mjs";
import { deriveForbiddenDomainsFromHostnames } from "./staging-qa/dom-gate.mjs";
import * as ISO from "./staging-qa/isolation.mjs";
import { buildStagingQaReport, writeReportAtomic } from "./staging-qa/report.mjs";
import { runStagingScenarios } from "./staging-qa/scenarios.mjs";
import { startStagingStack } from "./staging-qa/server-lifecycle.mjs";
const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];

export async function buildDryRunPlan(
  config,
  { repoRoot = RC.REPO_ROOT, materializeSidecar = true } = {},
) {
  await CFG.assertPortAvailable(config.port);
  const vpBinaryPath = ISO.resolveWorkspaceVpBinary(repoRoot);
  const gitStatus = ISO.assertGitWorkingTreeClean(repoRoot, "dry-run");
  const sc = ISO.verifySidecarBinary({ repoRoot, materialize: materializeSidecar });
  const plannedBaseDir =
    config.baseDir ?? Path.join(NodeOS.tmpdir(), "takt-staging-qa-<ephemeral>");
  CFG.assertIsolatedBaseDir(plannedBaseDir, config.sourceHome);
  const sourceSqlite = Path.join(config.sourceHome, "userdata/sap-ade/state.sqlite");
  if (!FS.existsSync(config.sourceHome) || !FS.existsSync(sourceSqlite))
    throw new ISO.StagingQaIsolationError(`Missing ${sourceSqlite}.`, "SOURCE_SQLITE_MISSING");
  const probeDir = FS.mkdtempSync(Path.join(NodeOS.tmpdir(), "takt-staging-qa-dryrun-"));
  let isolation;
  try {
    const probeDb = Path.join(probeDir, "state.sqlite");
    const opts = { targetClient: config.client, profileSelector: config.profile };
    const {
      backup,
      sanitized: san,
      verification: ver,
    } = ISO.backupAndSanitizeSqlite(sourceSqlite, probeDb, opts);
    const meta = { sourceHomeExists: true, sourceSqlitePresent: true, backupMethod: backup.method };
    const counts = {
      devProfilesEligible: san.keptProfiles.length,
      devProfileLabels: san.keptProfiles.map((p) => p.label),
    };
    const stripped = {
      strippedEnvironments: san.removedEnvNames,
      removedCacheKeys: san.removedCacheKeys,
      verifiedDevOnly: ver.ok,
    };
    isolation = { ...meta, ...counts, ...stripped };
  } finally {
    FS.rmSync(probeDir, { recursive: true, force: true });
  }
  const mkShot = (theme, scId) =>
    scId === "B09" ? null : Path.join(config.outDir, theme, `${scId}.png`);
  const executionPlan = config.themes.flatMap((theme) =>
    config.scenarios.map((scenario) => ({ theme, scenario, screenshot: mkShot(theme, scenario) })),
  );
  const sidecar = {
    target: sc.target,
    binaryPath: sc.binaryPath,
    expectedVersion: sc.expectedVersion,
    actualVersion: sc.actualVersion,
  };
  const head = {
    mode: "dry-run",
    ok: true,
    version: ISO.readRepoPackageVersion(repoRoot),
    commit: ISO.getGitHeadCommit(repoRoot),
  };
  return {
    ...head,
    sidecar,
    tooling: { vpBinaryPath, gitClean: gitStatus.clean },
    config: { ...config, baseDir: plannedBaseDir },
    isolation,
    readOnlyMode: true,
    executionPlan,
  };
}

export async function runCli(argv = Proc.argv.slice(2), o = {}) {
  const { repoRoot = RC.REPO_ROOT, stdout = Proc.stdout, stderr = Proc.stderr } = o;
  let config;
  try {
    config = CFG.resolveStagingQaConfig(argv, { cwd: repoRoot });
  } catch (e) {
    stderr.write(`${RC.errMsg(e)}\n`);
    return 2;
  }
  if (config.help) {
    stdout.write(CFG.HELP_TEXT);
    return 0;
  }
  if (config.dryRun) {
    try {
      stdout.write(`${JSON.stringify(await buildDryRunPlan(config, { repoRoot }), null, 2)}\n`);
      return 0;
    } catch (e) {
      stderr.write(`${RC.errMsg(e)}\n`);
      return e instanceof CFG.StagingQaConfigError || e instanceof ISO.StagingQaIsolationError
        ? 2
        : 1;
    }
  }
  const startedAt = new Date().toISOString();
  const [version, commit] = [ISO.readRepoPackageVersion(repoRoot), ISO.getGitHeadCommit(repoRoot)];
  let [sidecarVersion, stack, isolated, teardownVerified] = ["unknown", null, null, false];
  let [scenarios, readOnlyViolations, fatalError, sigSeen, cleanP] = [[], [], null, false, null];
  const cleanup = () =>
    (cleanP ??= (async () => {
      if (stack) {
        const res = await stack.teardown();
        teardownVerified = res.verified;
        return res;
      }
      if (isolated) {
        try {
          FS.rmSync(isolated.baseDir, { recursive: true, force: true });
        } catch {}
        teardownVerified = !FS.existsSync(isolated.baseDir);
        const details = teardownVerified ? [] : [`Temp base dir ${isolated.baseDir} still exists.`];
        return { verified: teardownVerified, details };
      }
      teardownVerified = true;
      return { verified: true, details: [] };
    })());
  const mkSig = (sig, code) => () => {
    if (sigSeen) return;
    sigSeen = true;
    fatalError = `Interrupted by ${sig}`;
    void cleanup().finally(() => Proc.exit(code));
  };
  const [onInt, onTerm] = [mkSig("SIGINT", 130), mkSig("SIGTERM", 143)];
  Proc.default.on("SIGINT", onInt);
  Proc.default.on("SIGTERM", onTerm);
  try {
    await CFG.assertPortAvailable(config.port);
    const vpBinaryPath = ISO.resolveWorkspaceVpBinary(repoRoot);
    ISO.assertGitWorkingTreeClean(repoRoot, "pre-run");
    const sidecar = ISO.verifySidecarBinary({ repoRoot, materialize: true });
    sidecarVersion = sidecar.actualVersion;
    const isoOpts = {
      sourceHome: config.sourceHome,
      explicitBaseDir: config.baseDir,
      targetClient: config.client,
      profileSelector: config.profile,
    };
    isolated = ISO.prepareIsolatedStagingHome(isoOpts);
    const forbiddenDomains = deriveForbiddenDomainsFromHostnames(
      isolated.sanitized.hostnames,
      config.forbiddenDomains,
    );
    const stackOpts = {
      repoRoot,
      baseDir: isolated.baseDir,
      serverPort: config.port,
      authToken: isolated.authToken,
      sidecarPath: sidecar.binaryPath,
      vpBinaryPath,
      onSpawned: (h) => (stack = h),
    };
    stack = await startStagingStack(stackOpts);
    const res = await runStagingScenarios({
      repoRoot,
      config,
      stack,
      isolated,
      sidecar,
      forbiddenDomains,
    });
    [scenarios, readOnlyViolations] = [res.scenarios, res.readOnlyViolations];
    ISO.assertGitWorkingTreeClean(repoRoot, "post-run");
  } catch (e) {
    fatalError = RC.errMsg(e);
    stderr.write(`Staging QA failed: ${fatalError}\n`);
  } finally {
    Proc.default.off("SIGINT", onInt);
    Proc.default.off("SIGTERM", onTerm);
    const td = await cleanup();
    if (!td.verified) {
      const d = td.details.join("; ");
      fatalError = fatalError ? `${fatalError} | Teardown failed: ${d}` : `Teardown failed: ${d}`;
      stderr.write(`Teardown verification failed: ${d}\n`);
    }
  }
  const repArgs = {
    version,
    commit,
    sidecarVersion,
    startedAt,
    finishedAt: new Date().toISOString(),
    themes: config.themes,
  };
  const report = buildStagingQaReport({
    ...repArgs,
    scenarios,
    readOnlyViolations,
    teardownVerified,
    fatalError,
  });
  const reportPath = writeReportAtomic(config.outDir, report);
  const out = {
    reportPath,
    overallStatus: report.overallStatus,
    summary: report.summary,
    teardownVerified: report.teardownVerified,
  };
  Proc.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  return report.overallStatus === "pass" ? 0 : 1;
}

if (RC.isEntrypoint(import.meta.url)) Proc.exit(await runCli(Proc.argv.slice(2)));
