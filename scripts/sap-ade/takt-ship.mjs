#!/usr/bin/env node
// End-to-end Takt release orchestrator across takt-core (private) and takt.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import { checkReleaseNotesHygiene } from "./release.mjs";
import { SIDECAR_TARGETS } from "./sidecar-lock.mjs";

const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];
export const { UsageError } = RC;
const WORKFLOW = "sap-ade-release.yml";
const CORE_SCRIPT = Path.join("scripts", "release-sidecar.mjs");
const SKILLS_SCRIPT = Path.join("packages", "sap-ade-t3-adapter", "scripts", "sync-skills.mjs");
const MANIFESTS = [
  "dist/sidecar/manifest.json",
  "build/sidecar/manifest.json",
  "bin/manifest.json",
].map((p) => Path.join(...p.split("/")));
const HELP = `Usage: node scripts/sap-ade/takt-ship.mjs --version <X.Y.Z> [--core-version <X.Y.Z>] [--upstream <X.Y.Z>] [--core-dir <dir>] [--takt-dir <dir>] [--notes-file <path>] [--skip-core] [--skip-wait] [--dry-run] [--yes]`;

export const resolveDefaultCoreDir = (taktDir, env = Proc.env) => {
  const e = env.TAKT_CORE_DIR?.trim() || env.SAP_ADE_CORE_SOURCE?.trim();
  return e ? Path.resolve(e) : Path.resolve(taktDir, "..", "takt-core");
};

export function parseArgs(argv, env = Proc.env) {
  const defaults = {
    taktDir: RC.REPO_ROOT,
    githubRepo: env.SAP_ADE_GITHUB_REPO?.trim() || RC.DEFAULT_GITHUB_REPO,
  };
  const bf = "help=help,h dry-run yes=yes,y skip-core skip-wait";
  const vf = "version core-version upstream core-dir takt-dir notes-file github-repo";
  const c = RC.parseFlags(argv, { defaults, boolFlags: bf, valueFlags: vf });
  if (c.help) return c;
  RC.failIf(c.version === undefined, "--version <X.Y.Z> is required.");
  c.version = RC.assertCleanVer(c.version, "--version");
  if (c.coreVersion !== undefined)
    c.coreVersion = RC.assertCleanVer(c.coreVersion, "--core-version");
  if (c.upstream !== undefined) c.upstream = RC.assertCleanVer(c.upstream, "--upstream");
  c.taktDir = Path.resolve(c.taktDir);
  c.coreDir = c.coreDir ? Path.resolve(c.coreDir) : resolveDefaultCoreDir(c.taktDir, env);
  if (c.notesFile) c.notesFile = Path.resolve(c.notesFile);
  return c;
}

export function inspectCoreSidecarArtifacts(coreDir, { existsSync = FS.existsSync } = {}) {
  const rel = MANIFESTS.find((p) => existsSync(Path.join(coreDir, p)));
  if (!rel) return { found: false, manifestPath: undefined, missingFiles: [...MANIFESTS] };
  const dir = Path.dirname(Path.join(coreDir, rel));
  const missingFiles = SIDECAR_TARGETS.filter((t) => {
    const ext = t === "win32-x64" ? ".exe" : "";
    return (
      !existsSync(Path.join(dir, `sap-ade-sidecar-${t}${ext}`)) &&
      !existsSync(Path.join(dir, t, `sap-ade-sidecar${ext}`))
    );
  }).map((t) => `sap-ade-sidecar-${t}${t === "win32-x64" ? ".exe" : ""}`);
  return { found: !missingFiles.length, manifestPath: Path.join(coreDir, rel), missingFiles };
}

export function buildShipPlan(c, { existsSync = FS.existsSync } = {}) {
  const upstream = c.upstream ?? RC.parseUpstreamBaseVersion(c.taktDir);
  const tag = RC.formatReleaseTag(c.version, upstream);
  const opt = (cond, ...v) => (cond ? v : []);
  const exec = (id, label, cwd, args) => ({ id, label, action: "exec", cwd, cmd: "node", args });
  const skip = (id, label, cwd, skipReason) => ({ id, label, action: "skip", cwd, skipReason });
  const coreArgs = [
    CORE_SCRIPT,
    "--version",
    c.coreVersion,
    ...opt(c.yes, "--yes"),
    ...opt(c.dryRun, "--dry-run"),
  ];
  const coreStep = c.skipCore
    ? skip("core-release", "Release takt-core sidecar", c.coreDir, "--skip-core")
    : !c.coreVersion
      ? skip("core-release", "Release takt-core sidecar", c.coreDir, "no --core-version")
      : existsSync(Path.join(c.coreDir, CORE_SCRIPT))
        ? exec("core-release", `Release takt-core sidecar v${c.coreVersion}`, c.coreDir, coreArgs)
        : {
            id: "core-release",
            label: `Verify takt-core sidecar binaries for v${c.coreVersion}`,
            action: "verify-core-artifacts",
            cwd: c.coreDir,
            artifacts: inspectCoreSidecarArtifacts(c.coreDir, { existsSync }),
          };
  const syncArgs = [
    "scripts/sap-ade/sync-core.mjs",
    ...opt(existsSync(c.coreDir), "--source", c.coreDir),
    ...opt(c.coreVersion, "--core-version", c.coreVersion),
    ...opt(c.dryRun, "--check"),
  ];
  const shipArgs = [
    "scripts/sap-ade/release.mjs",
    "ship",
    "--version",
    c.version,
    "--upstream",
    upstream,
    ...opt(c.notesFile, "--notes", c.notesFile),
    ...opt(c.yes, "--yes"),
    ...opt(c.dryRun, "--dry-run"),
  ];
  const waitStep = c.skipWait
    ? skip("wait-github-release", `Wait for GitHub Actions ${WORKFLOW}`, c.taktDir, "--skip-wait")
    : {
        id: "wait-github-release",
        label: `Wait for GitHub Actions ${WORKFLOW} (${tag})`,
        action: "wait-github-workflow",
        cwd: c.taktDir,
        workflow: WORKFLOW,
        tag,
        githubRepo: c.githubRepo,
      };
  const pubArgs = [
    "scripts/sap-ade/publish-gitlab-updates.mjs",
    "--from-github-release",
    tag,
    "--release-tag",
    tag,
    "--archive-version",
    tag,
    ...opt(c.dryRun, "--dry-run"),
  ];
  const steps = [
    coreStep,
    exec(
      "sync-core",
      "Sync takt-core contracts, skills, and sidecar.lock.json",
      c.taktDir,
      syncArgs,
    ),
    exec("sync-skills", "Sync managed skills in @sap-ade/t3-adapter", c.taktDir, [
      SKILLS_SCRIPT,
      ...opt(c.dryRun, "--check"),
    ]),
    exec("release-ship", `Prepare notes, commit [ci skip], tag & push ${tag}`, c.taktDir, shipArgs),
    waitStep,
    exec(
      "sync-gitlab-updates",
      `Sync ${tag} from GitHub Release to GitLab GPR`,
      c.taktDir,
      pubArgs,
    ),
  ];
  const meta = { version: c.version, coreVersion: c.coreVersion, upstream, tag };
  return { ...meta, taktDir: c.taktDir, coreDir: c.coreDir, notesFile: c.notesFile, steps };
}

export function formatPlan(plan, { dryRun = false } = {}) {
  const p = dryRun ? "[dry-run] " : "";
  const lines = [
    `${p}Takt ship plan for ${plan.tag}:`,
    `  takt-dir:     ${plan.taktDir}`,
    `  core-dir:     ${plan.coreDir}`,
    `  core-version: ${plan.coreVersion ?? "(unchanged)"}`,
    `  notes-file:   ${plan.notesFile ?? "(auto-detect / generate)"}`,
    "",
  ];
  plan.steps.forEach((s, i) => {
    const h = `${p}[${i + 1}/${plan.steps.length}] ${s.label}`;
    if (s.action === "skip") lines.push(`${h} — skipped (${s.skipReason})`);
    else if (s.action === "exec")
      lines.push(h, `      cwd: ${s.cwd}`, `      cmd: ${s.cmd} ${s.args.join(" ")}`);
    else if (s.action === "verify-core-artifacts") {
      const st = s.artifacts?.found
        ? `ready (${s.artifacts.manifestPath})`
        : `missing: ${(s.artifacts?.missingFiles ?? []).join(", ")}`;
      lines.push(h, `      cwd: ${s.cwd}`, `      status: ${st}`);
    } else lines.push(h, `      repo: ${s.githubRepo}, workflow: ${s.workflow}, tag: ${s.tag}`);
  });
  return `${lines.join("\n")}\n`;
}

const defaultGitStatus = (cwd) => RC.runGit(["status", "--porcelain"], { cwd }).stdout.trim();
const defaultRunCmd = (cmd, args, { cwd }) => RC.runCmd(cmd, args, { cwd, inherit: true });
const defaultWaitGh = ({ githubRepo, workflow, tag }) =>
  RC.waitPoll(
    () => {
      const args = [
        "run",
        "list",
        "--repo",
        githubRepo,
        "--workflow",
        workflow,
        "--branch",
        tag,
        "--limit",
        "1",
        "--json",
        "databaseId,status,conclusion,url",
      ];
      const v = RC.runGh(args, { allowFailure: true });
      const run = v.status === 0 ? JSON.parse(v.stdout || "[]")[0] : undefined;
      if (run?.status !== "completed") return false;
      if (run.conclusion === "success") return true;
      throw new Error(
        `GitHub Actions ${workflow} concluded "${run.conclusion}" for ${tag}: ${run.url}`,
      );
    },
    { timeoutMsg: `Timed out waiting for GitHub Actions ${workflow} on ${tag}.` },
  );

export async function runTaktShip(c, deps = {}) {
  const existsSync = deps.existsSync ?? FS.existsSync;
  const readFileSync = deps.readFileSync ?? ((p) => FS.readFileSync(p, "utf8"));
  const getGitStatus = deps.getGitStatus ?? defaultGitStatus;
  const runCommand = deps.runCommand ?? defaultRunCmd;
  const waitForGithubWorkflow = deps.waitForGithubWorkflow ?? defaultWaitGh;
  const writeStdout = deps.writeStdout ?? ((t) => Proc.stdout.write(t));
  if (c.notesFile !== undefined) {
    RC.failIf(!existsSync(c.notesFile), `Release notes file not found: ${c.notesFile}`);
    const v = checkReleaseNotesHygiene(readFileSync(c.notesFile));
    const detail = v.map((x) => `  - [${x.rule}] line ${x.line}: ${x.match}`).join("\n");
    RC.failIf(v.length > 0, `Release notes failed hygiene/anonymization check:\n${detail}`);
  }
  const plan = buildShipPlan(c, { existsSync });
  writeStdout(formatPlan(plan, { dryRun: c.dryRun }));
  if (c.dryRun) return { ok: true, dryRun: true, plan };
  RC.failIf(!c.yes, `Refusing mutating release for ${plan.tag} without --yes.`);
  RC.failIf(
    Boolean(getGitStatus(c.taktDir)),
    `Working tree is not clean in takt repo (${c.taktDir}).`,
  );
  if (c.coreVersion && !c.skipCore) {
    RC.failIf(!existsSync(c.coreDir), `takt-core directory not found (${c.coreDir}).`);
    RC.failIf(
      Boolean(getGitStatus(c.coreDir)),
      `Working tree is not clean in takt-core repo (${c.coreDir}).`,
    );
  }
  for (const s of plan.steps) {
    if (s.action === "skip") continue;
    if (s.action === "verify-core-artifacts") {
      RC.failIf(
        !s.artifacts?.found,
        `Missing ${CORE_SCRIPT} and artifacts in ${s.cwd}: ${(s.artifacts?.missingFiles ?? []).join(", ")}`,
      );
      continue;
    }
    if (s.action === "wait-github-workflow") {
      await waitForGithubWorkflow(s);
      continue;
    }
    RC.failIf(
      s.id === "release-ship" && Boolean(getGitStatus(c.taktDir)),
      `sync-core/sync-skills produced uncommitted changes in ${c.taktDir}.`,
    );
    runCommand(s.cmd, s.args, { cwd: s.cwd });
  }
  return { ok: true, dryRun: false, plan };
}

if (RC.isEntrypoint(import.meta.url)) {
  const c = parseArgs(Proc.argv.slice(2));
  if (c.help) Proc.stdout.write(`${HELP}\n`);
  else
    runTaktShip(c).catch((e) => {
      Proc.stderr.write(`${RC.errMsg(e)}\n`);
      Proc.exit(e instanceof UsageError ? 2 : 1);
    });
}
