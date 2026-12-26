#!/usr/bin/env node
// Merges an upstream T3 Code release tag into this SAP ADE fork and verifies seam/packaging gates. Never pushes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { GENERATED_FILES, RED_ZONE } from "./seam-budget-config.mjs";

const [CP, FS, Path, Proc] = [NodeChildProcess, NodeFS, NodePath, NodeProcess];
const DEFAULT_GATES = "seam-budget desktop-packaging typecheck tests".split(" ");
const BACKUP_PREFIX = "refs/sap-ade-backups/pre-sync-";
const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REMOTE_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const OID_RE = /^[0-9a-f]{40,64}$/;
const HELP = `Merge an upstream T3 Code release tag into the SAP ADE fork.\nUsage: node scripts/sap-ade/sync-upstream.mjs (--tag <vX.Y.Z> | --list) [--remote <name>] [--repo <dir>] [--no-fetch] [--dry-run] [--skip-gates] [--gate <name>] [--allow-nightly] [--regen-script <p>] [--json]`;
const BOOLS = Object.fromEntries(
  "help=help,h json=json list=list dryRun=dry-run noFetch=no-fetch skipGates=skip-gates allowNightly=allow-nightly"
    .split(" ")
    .flatMap((s) => {
      const [k, fs] = s.split("=");
      return fs.split(",").map((f) => [f.length === 1 ? `-${f}` : `--${f}`, k]);
    }),
);
const VALS = {
  "--tag": "tag",
  "--remote": "remote",
  "--repo": "repo",
  "--gate": "gates",
  "--regen-script": "regenScript",
};

class UsageError extends Error {}
class SyncFailure extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}

function parseArgs(argv) {
  const c = {
    help: false,
    json: false,
    list: false,
    dryRun: false,
    noFetch: false,
    skipGates: false,
    allowNightly: false,
    remote: "upstream",
    gates: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t in BOOLS) {
      c[BOOLS[t]] = true;
      continue;
    }
    if (!(t in VALS))
      throw new UsageError(
        t.startsWith("-") ? `Unknown option "${t}".` : `Unexpected positional argument "${t}".`,
      );
    const v = argv[++i];
    if (v === undefined || v.startsWith("-"))
      throw new UsageError(`${t} requires a value that does not start with "-".`);
    if (t === "--gate") c.gates.push(v);
    else c[VALS[t]] = v;
  }
  return c;
}

const progress = (c, m) => (c.json ? Proc.stderr : Proc.stdout).write(`${m}\n`);
const spawn = (cmd, args, opts = {}) => {
  const env = { ...Proc.env, ...opts.env };
  const r = CP.spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status ?? (r.error ? 1 : 0),
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    error: r.error,
  };
};
const git = (args, cwd) => spawn("git", args, { cwd });
const asLines = (t) =>
  t
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
const reqGit = (cwd, args, msg) => {
  const r = git(args, cwd);
  if (r.status !== 0)
    throw new SyncFailure(msg, { command: `git ${args.join(" ")}`, stderr: r.stderr.trim() });
  return r.stdout;
};
const mergeInProgress = (cwd) => {
  const r = git(["rev-parse", "--git-path", "MERGE_HEAD"], cwd);
  if (r.status !== 0) return false;
  const p = r.stdout.trim();
  return FS.existsSync(Path.isAbsolute(p) ? p : Path.join(cwd, p));
};
const classifyConflicts = (xs) => ({
  generated: xs.filter((f) => GENERATED_FILES.has(f)),
  nonGenerated: xs.filter((f) => !GENERATED_FILES.has(f)),
});

function selectGates(c) {
  if (c.skipGates) return [];
  const u = [...new Set(c.gates)];
  const bad = u.filter((g) => !DEFAULT_GATES.includes(g));
  if (bad.length)
    throw new UsageError(`Unknown gate(s): ${bad.join(", ")}. Known: ${DEFAULT_GATES.join(", ")}.`);
  return u.length ? u : DEFAULT_GATES;
}

function runGates(root, c, tag, staged) {
  const runCmd = (name, cmd, args) => {
    progress(c, `Gate ${name}: ${cmd} ${args.join(" ")}`);
    const r = spawn(cmd, args, { cwd: root });
    const tail = r.stdout.trim().split("\n").at(-1) ?? r.stderr.trim().split("\n").at(-1) ?? "";
    return {
      name,
      ok: r.status === 0,
      exitCode: r.status,
      summary: tail.slice(0, 400),
      stderr: r.status === 0 ? "" : r.stderr.trim().slice(-4000),
    };
  };
  const runJson = (name, rel, args) => {
    const p = Path.join(root, rel);
    if (!FS.existsSync(p))
      return {
        name,
        ok: false,
        exitCode: null,
        summary: `missing ${rel}`,
        stderr: `Gate script not found: ${rel}`,
      };
    progress(c, `Gate ${name}: node ${rel} ${args.join(" ")}`);
    const r = spawn(Proc.execPath, [p, ...args], { cwd: root });
    const err = [
      r.error ? `${r.error.message}${r.error.code ? ` (${r.error.code})` : ""}` : "",
      r.signal ? `signal ${r.signal}` : "",
      r.stderr.trim(),
    ]
      .filter(Boolean)
      .join(": ")
      .slice(-4000);
    let parsed;
    try {
      parsed = JSON.parse(r.stdout);
    } catch {
      return {
        name,
        ok: false,
        exitCode: r.status,
        summary: "gate did not print JSON",
        stderr: err,
      };
    }
    const summary =
      name === "seam-budget"
        ? `${parsed.upstreamLines}/${parsed.upstreamLineBudget} upstream lines, ${(parsed.redZoneViolations ?? []).length} red-zone files`
        : `${(parsed.checks ?? []).filter((e) => e.ok).length}/${(parsed.checks ?? []).length} checks passed`;
    return {
      name,
      ok: r.status === 0 && parsed.ok === true,
      exitCode: r.status,
      summary,
      stderr: r.status === 0 ? "" : err,
    };
  };
  const out = [];
  const pkgs = ["@sap-ade/core", "@sap-ade/t3-adapter", "@sap-ade/ui"];
  for (const g of selectGates(c)) {
    if (g === "seam-budget") {
      const a = ["--base", tag, "--json", ...(staged ? ["--staged"] : [])];
      out.push(runJson(g, "scripts/sap-ade/check-seam-budget.mjs", a));
    } else if (g === "desktop-packaging") {
      out.push(runJson(g, "scripts/sap-ade/verify-desktop-packaging.mjs", ["--json"]));
    } else if (g === "typecheck") {
      pkgs.forEach((p) => out.push(runCmd(`typecheck:${p}`, "pnpm", ["--filter", p, "typecheck"])));
    } else if (g === "tests") {
      pkgs.forEach((p) => out.push(runCmd(`tests:${p}`, "pnpm", ["--filter", p, "test"])));
      const a = [
        "exec",
        "vp",
        "test",
        "run",
        "apps/server/src/sapAde.seam.test.ts",
        "packages/shared/src/FeatureFlags.test.ts",
      ];
      out.push(runCmd("tests:seam", "pnpm", a));
    }
  }
  return out;
}

function resolveTagCommit(root, c, rep) {
  if (!c.noFetch) {
    progress(c, `Fetching tags from ${c.remote}...`);
    reqGit(root, ["fetch", "--tags", "--", c.remote], `git fetch --tags -- ${c.remote} failed.`);
    rep.steps.push({ name: "fetch-tags", ok: true, remote: c.remote });
  } else rep.steps.push({ name: "fetch-tags", ok: true, skipped: true });
  const r = git(["rev-parse", "--verify", "--quiet", `${c.tag}^{commit}`], root);
  if (r.status !== 0)
    throw new SyncFailure(`Tag "${c.tag}" does not exist locally. Fetch tags or check the name.`);
  const commit = r.stdout.trim();
  rep.baseCommit = commit;
  rep.steps.push({ name: "resolve-tag", ok: true, commit });
  return commit;
}

function runDryRun(root, c, rep) {
  const baseCommit = resolveTagCommit(root, c, rep);
  const affected = asLines(
    reqGit(root, ["diff", "--name-only", `HEAD...${baseCommit}`], "git diff HEAD...<tag> failed."),
  );
  const forkChanges = asLines(
    reqGit(root, ["diff", "--name-only", `${baseCommit}...HEAD`], "git diff <tag>...HEAD failed."),
  );
  const mt = git(["merge-tree", "--write-tree", "--name-only", "HEAD", baseCommit], root);
  if (mt.error !== undefined || mt.status > 1)
    throw new SyncFailure("git merge-tree failed; the preview is not trustworthy.", {
      stderr: mt.stderr.trim(),
    });
  const lines = mt.stdout.split("\n");
  if (!OID_RE.test((lines[0] ?? "").trim()))
    throw new SyncFailure("git merge-tree did not return a tree OID.", {
      stdout: mt.stdout.trim().slice(0, 400),
    });
  const blank = lines.indexOf("");
  const rawC = (blank === -1 ? lines.slice(1) : lines.slice(1, blank))
    .map((l) => l.trim())
    .filter(Boolean);
  const conflicts = classifyConflicts(rawC);
  const redZoneTouched = [...new Set([...forkChanges, ...rawC].filter((f) => RED_ZONE.has(f)))];
  const feasible = !conflicts.nonGenerated.length && !redZoneTouched.length;
  const plannedSteps = [
    `Create backup ref ${BACKUP_PREFIX}<timestamp> at HEAD`,
    `Merge ${c.tag} with --no-commit --no-ff`,
    "Auto-resolve generated-only conflicts, then regenerate and stage them",
    `Run gates: ${selectGates(c).join(", ") || "none"}`,
    "Commit the merge only after every gate passes",
  ];
  const generatedFiles = affected.filter((f) => GENERATED_FILES.has(f));
  Object.assign(rep, {
    dryRun: true,
    feasible,
    affectedFiles: affected,
    forkChangedFiles: forkChanges,
  });
  Object.assign(rep, { conflicts, redZoneTouched, generatedFiles, plannedSteps, ok: feasible });
  rep.steps.push({ name: "merge-preview", ok: feasible, conflicts: rawC.length });
  return feasible ? 0 : 1;
}

function runRealSync(root, c, rep) {
  const st = reqGit(root, ["status", "--porcelain"], "git status failed.");
  if (st.trim()) {
    const msg = "Working tree is dirty. Commit or stash your changes first (or use --dry-run).";
    throw new SyncFailure(msg, { status: st.trim().split("\n").slice(0, 40) });
  }
  rep.steps.push({ name: "dirty-check", ok: true });
  const baseCommit = resolveTagCommit(root, c, rep);
  const baseRef = `${BACKUP_PREFIX}${new Date().toISOString().replace(/[-:.]/g, "")}`;
  let backupRef = baseRef;
  for (let n = 1; git(["show-ref", "--verify", "--quiet", backupRef], root).status === 0; n += 1)
    backupRef = `${baseRef}-${n}`;
  reqGit(root, ["update-ref", backupRef, "HEAD"], "Could not create the backup ref.");
  Object.assign(rep, { backupRef, rollbackCommand: `git reset --hard ${backupRef}` });
  progress(c, `Backup ref: ${backupRef}`);
  rep.steps.push({ name: "backup-ref", ok: true, ref: backupRef });

  const merge = git(["merge", "--no-commit", "--no-ff", baseCommit], root);
  if (mergeInProgress(root)) rep.steps.push({ name: "merge", ok: true, inProgress: true });
  else if (merge.status === 0) {
    rep.alreadyUpToDate = true;
    rep.steps.push({ name: "merge", ok: true, alreadyUpToDate: true });
    progress(c, `Already up to date with ${c.tag}.`);
    rep.gates = runGates(root, c, c.tag, false);
    rep.ok = rep.gates.every((g) => g.ok);
    return rep.ok ? 0 : 1;
  } else throw new SyncFailure(`git merge ${c.tag} failed.`, { stderr: merge.stderr.trim() });

  const abort = () => {
    rep.mergeAborted = git(["merge", "--abort"], root).status === 0;
  };
  const conflicts = asLines(
    reqGit(root, ["diff", "--name-only", "--diff-filter=U"], "git diff -U failed."),
  );
  const classified = classifyConflicts(conflicts);
  rep.conflicts = classified;
  if (conflicts.length) {
    if (classified.nonGenerated.length) {
      abort();
      const recovery = [
        "Nothing was committed and the merge was aborted.",
        `Resolve manually: git merge ${c.tag}`,
        `Rollback if needed: git reset --hard ${backupRef}`,
      ];
      throw new SyncFailure(
        `Merge conflicts in non-generated files: ${classified.nonGenerated.join(", ")}`,
        {
          conflictFiles: classified.nonGenerated,
          recovery,
        },
      );
    }
    progress(c, `Auto-resolving generated-file conflicts: ${classified.generated.join(", ")}`);
    for (const file of classified.generated) {
      const co = git(["checkout", "--ours", "--", file], root);
      if (co.status !== 0) {
        abort();
        throw new SyncFailure(`Could not take --ours for generated file ${file}.`, {
          stderr: co.stderr.trim(),
        });
      }
    }
    try {
      const steps = [];
      const regen = (name, cmd, args) => {
        progress(c, `Regenerating: ${name}`);
        const r = spawn(cmd, args, { cwd: root });
        steps.push({ name, ok: r.status === 0, stderr: r.stderr.trim().slice(-2000) });
        if (r.status !== 0)
          throw new SyncFailure(`Regeneration step "${name}" failed.`, { stderr: r.stderr.trim() });
      };
      if (c.regenScriptPath)
        regen(Path.basename(c.regenScriptPath), Proc.execPath, [c.regenScriptPath]);
      else {
        if (classified.generated.includes("pnpm-lock.yaml"))
          regen("pnpm-lock.yaml", "pnpm", ["install", "--no-frozen-lockfile"]);
        if (classified.generated.includes("apps/web/src/routeTree.gen.ts"))
          regen("routeTree.gen.ts", "pnpm", ["--filter", "@t3tools/web", "build"]);
      }
      if (git(["add", "--", ...classified.generated], root).status !== 0)
        throw new SyncFailure("Could not stage regenerated files.");
      rep.steps.push({
        name: "regenerate-generated-files",
        ok: true,
        tag: c.tag,
        files: classified.generated,
        steps,
      });
    } catch (e) {
      abort();
      throw e;
    }
    const rem = asLines(
      reqGit(root, ["diff", "--name-only", "--diff-filter=U"], "git diff failed."),
    );
    if (rem.length) {
      abort();
      throw new SyncFailure("Generated files are still conflicted after regeneration.", {
        conflictFiles: rem,
      });
    }
  }
  rep.gates = runGates(root, c, c.tag, mergeInProgress(root));
  if (!rep.gates.every((g) => g.ok)) {
    const recovery = [
      "Merge is staged but not committed because a gate failed.",
      "Inspect: git status",
      "Retry gates after fixing, then commit: git commit --no-edit",
      `Rollback: git reset --hard ${backupRef}`,
    ];
    Object.assign(rep, { skippedCommit: true, ok: false, recovery });
    return 1;
  }
  const cm = git(["commit", "--no-edit", "-m", `chore(sap-ade): sync upstream ${c.tag}`], root);
  if (cm.status !== 0)
    throw new SyncFailure("Gates passed but committing the merge failed.", {
      stderr: cm.stderr.trim(),
    });
  rep.commit = reqGit(root, ["rev-parse", "HEAD"], "Could not read the merge commit.").trim();
  rep.steps.push({ name: "commit", ok: true, commit: rep.commit });
  rep.ok = true;
  return 0;
}

function printReport(rep, c) {
  if (c.json) {
    Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
    return;
  }
  if (rep.list) return;
  rep.steps.forEach((s) =>
    Proc.stdout.write(`${s.ok ? "ok  " : "FAIL"} ${s.name}${s.detail ? ` (${s.detail})` : ""}\n`),
  );
  rep.gates.forEach((g) => {
    Proc.stdout.write(`${g.ok ? "ok  " : "FAIL"} gate ${g.name}: ${g.summary}\n`);
    if (!g.ok && g.stderr) Proc.stderr.write(`${g.stderr}\n`);
  });
  if (rep.dryRun && Array.isArray(rep.affectedFiles)) {
    const cf = [...(rep.conflicts?.generated ?? []), ...(rep.conflicts?.nonGenerated ?? [])];
    const body = [
      `\nAffected files (${rep.affectedFiles.length}):`,
      ...rep.affectedFiles.map((f) => `  ${f}`),
      `Generated files: ${(rep.generatedFiles ?? []).join(", ") || "none"}`,
      `Red-zone files: ${(rep.redZoneTouched ?? []).join(", ") || "none"}`,
      `Conflicts: ${cf.join(", ") || "none"}`,
      "Planned steps:",
      ...(rep.plannedSteps ?? []).map((s) => `  - ${s}`),
    ];
    Proc.stdout.write(`${body.join("\n")}\n`);
  }
  if (rep.ok) Proc.stdout.write(`\nSynced ${rep.tag}${rep.commit ? ` as ${rep.commit}` : ""}.\n`);
  else {
    Proc.stderr.write(`\nFailed: ${rep.error ?? "merge was not feasible"}\n`);
    if (rep.rollbackCommand) Proc.stderr.write(`Rollback: ${rep.rollbackCommand}\n`);
    (rep.recovery ?? []).forEach((h) => Proc.stderr.write(`${h}\n`));
  }
}

function main(rawArgs = Proc.argv.slice(2), defaultCwd = Proc.cwd()) {
  let c;
  try {
    c = parseArgs(rawArgs);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    if (rawArgs.includes("--json"))
      Proc.stdout.write(`${JSON.stringify({ ok: false, usageError: e.message }, null, 2)}\n`);
    Proc.stderr.write(`${e.message}\n\n${HELP}\n`);
    return 2;
  }
  if (c.help) {
    Proc.stdout.write(`${HELP}\n`);
    return 0;
  }
  const rep = {
    ok: false,
    dryRun: c.dryRun,
    noFetch: c.noFetch,
    skipGates: c.skipGates,
    gates: [],
    steps: [],
  };
  let root;
  try {
    const startDir = c.repo ?? defaultCwd;
    const top = git(["rev-parse", "--show-toplevel"], startDir);
    if (top.status !== 0 || !top.stdout.trim())
      throw new SyncFailure(`Not a git repository: ${startDir}`);
    root = top.stdout.trim();
    Object.assign(rep, { remote: c.remote, repoRoot: root });
    if (!REMOTE_RE.test(c.remote)) throw new UsageError(`Invalid remote name "${c.remote}".`);
    if (!c.noFetch && git(["remote", "get-url", "--", c.remote], root).status !== 0)
      throw new SyncFailure(`Remote "${c.remote}" is not configured in this repository.`);
    if (c.list) {
      if (!c.noFetch)
        reqGit(
          root,
          ["fetch", "--tags", "--", c.remote],
          `git fetch --tags -- ${c.remote} failed.`,
        );
      const tags = asLines(
        reqGit(root, ["tag", "--list", "v*", "--sort=-v:refname"], "git tag failed."),
      )
        .filter((t) => RELEASE_TAG_RE.test(t))
        .map((tag) => ({
          tag,
          commit: git(["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], root).stdout.trim(),
          nightly: /nightly/i.test(tag),
        }));
      Object.assign(rep, { list: true, tags, ok: true });
      if (c.json) printReport(rep, c);
      else {
        const txt = tags.length
          ? tags
              .map((e) => `${e.tag} ${e.commit.slice(0, 12)}${e.nightly ? " (nightly)" : ""}\n`)
              .join("")
          : "No release tags found.\n";
        Proc.stdout.write(txt);
      }
      return 0;
    }
    if (c.tag === undefined)
      throw new UsageError("--tag is required unless --list or --help is used.");
    if (!RELEASE_TAG_RE.test(c.tag))
      throw new UsageError(
        `Invalid tag "${c.tag}". Expected a semver-like release tag such as v0.1.15.`,
      );
    if (
      c.tag.includes("-") &&
      /nightly/i.test(c.tag.slice(c.tag.indexOf("-") + 1)) &&
      !c.allowNightly
    )
      throw new UsageError(
        `Refusing nightly tag "${c.tag}" without --allow-nightly. Sync stable releases only.`,
      );
    rep.tag = c.tag;
    const rawRegen = c.regenScript ?? Proc.env.SAP_ADE_SYNC_REGEN_SCRIPT;
    if (rawRegen !== undefined) {
      const p = Path.resolve(root, rawRegen);
      let s;
      try {
        s = FS.statSync(p);
      } catch {
        throw new UsageError(`--regen-script not found: ${rawRegen}`);
      }
      if (!s.isFile()) throw new UsageError(`--regen-script is not a file: ${rawRegen}`);
      c.regenScriptPath = p;
    }
    const code = c.dryRun ? runDryRun(root, c, rep) : runRealSync(root, c, rep);
    if (c.dryRun) rep.ok = rep.feasible === true;
    printReport(rep, c);
    return code;
  } catch (e) {
    if (e instanceof UsageError) {
      Object.assign(rep, { ok: false, usageError: e.message });
      if (c.json) Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
      Proc.stderr.write(`${e.message}\n\n${HELP}\n`);
      return 2;
    }
    const fail = e instanceof SyncFailure ? e : new SyncFailure(String(e));
    Object.assign(rep, { ok: false, error: fail.message }, fail.details);
    if (root && !rep.skippedCommit && mergeInProgress(root))
      rep.mergeAborted = git(["merge", "--abort"], root).status === 0;
    printReport(rep, c);
    return 1;
  }
}

export function runSyncUpstream(args, { cwd = Proc.cwd() } = {}) {
  let [stdout, stderr] = ["", ""];
  const [oOut, oErr] = [Proc.stdout.write.bind(Proc.stdout), Proc.stderr.write.bind(Proc.stderr)];
  Proc.stdout.write = (c) => {
    stdout += String(c);
    return true;
  };
  Proc.stderr.write = (c) => {
    stderr += String(c);
    return true;
  };
  try {
    return { status: main(args, cwd), stdout, stderr };
  } finally {
    Proc.stdout.write = oOut;
    Proc.stderr.write = oErr;
  }
}

if (
  Proc.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(Path.resolve(Proc.argv[1])).href
)
  Proc.default.exitCode = main();
