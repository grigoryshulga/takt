#!/usr/bin/env node
// End-to-end Takt monorepo release orchestrator.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import { checkReleaseNotesHygiene } from "./release.mjs";

const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];
export const { UsageError } = RC;
const WORKFLOW = "sap-ade-release.yml";
const CORE_SKILLS_SCRIPT = Path.join(
  "packages",
  "sap-ade-core",
  "scripts",
  "build-skills-bundle.mjs",
);
const ADAPTER_SKILLS_SCRIPT = Path.join(
  "packages",
  "sap-ade-t3-adapter",
  "scripts",
  "sync-skills.mjs",
);
const HELP = `Usage: node scripts/sap-ade/takt-ship.mjs --version <X.Y.Z> [--upstream <X.Y.Z>] [--takt-dir <dir>] [--notes-file <path>] [--skip-wait] [--dry-run] [--yes]`;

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
  if (c.notesFile) c.notesFile = Path.resolve(c.notesFile);
  return c;
}

export function buildShipPlan(c) {
  const upstream = c.upstream ?? RC.parseUpstreamBaseVersion(c.taktDir);
  const tag = RC.formatReleaseTag(c.version, upstream);
  const opt = (cond, ...v) => (cond ? v : []);
  const exec = (id, label, cwd, args) => ({ id, label, action: "exec", cwd, cmd: "node", args });
  const skip = (id, label, cwd, skipReason) => ({ id, label, action: "skip", cwd, skipReason });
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
    exec("verify-core-skills", "Verify built-in skills manifest in @sap-ade/core", c.taktDir, [
      CORE_SKILLS_SCRIPT,
      c.dryRun ? "--check" : "--write",
    ]),
    exec("sync-skills", "Sync managed skills in @sap-ade/t3-adapter", c.taktDir, [
      ADAPTER_SKILLS_SCRIPT,
      ...opt(c.dryRun, "--check"),
    ]),
    exec("release-ship", `Prepare notes, commit, tag & push ${tag}`, c.taktDir, shipArgs),
    waitStep,
    exec(
      "sync-gitlab-updates",
      `Sync ${tag} from GitHub Release to GitLab GPR`,
      c.taktDir,
      pubArgs,
    ),
  ];
  return { version: c.version, upstream, tag, taktDir: c.taktDir, notesFile: c.notesFile, steps };
}

export function formatPlan(plan, { dryRun = false } = {}) {
  const p = dryRun ? "[dry-run] " : "";
  const lines = [
    `${p}Takt ship plan for ${plan.tag}:`,
    `  takt-dir:     ${plan.taktDir}`,
    `  notes-file:   ${plan.notesFile ?? "(auto-detect / generate)"}`,
    "",
  ];
  plan.steps.forEach((s, i) => {
    const h = `${p}[${i + 1}/${plan.steps.length}] ${s.label}`;
    if (s.action === "skip") lines.push(`${h} — skipped (${s.skipReason})`);
    else if (s.action === "exec")
      lines.push(h, `      cwd: ${s.cwd}`, `      cmd: ${s.cmd} ${s.args.join(" ")}`);
    else lines.push(h, `      repo: ${s.githubRepo}, workflow: ${s.workflow}, tag: ${s.tag}`);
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
  const plan = buildShipPlan(c);
  writeStdout(formatPlan(plan, { dryRun: c.dryRun }));
  if (c.dryRun) return { ok: true, dryRun: true, plan };
  RC.failIf(!c.yes, `Refusing mutating release for ${plan.tag} without --yes.`);
  RC.failIf(
    Boolean(getGitStatus(c.taktDir)),
    `Working tree is not clean in takt repo (${c.taktDir}).`,
  );
  for (const s of plan.steps) {
    if (s.action === "skip") continue;
    if (s.action === "wait-github-workflow") {
      await waitForGithubWorkflow(s);
      continue;
    }
    RC.failIf(
      s.id === "release-ship" && Boolean(getGitStatus(c.taktDir)),
      `skills sync produced uncommitted changes in ${c.taktDir}.`,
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
