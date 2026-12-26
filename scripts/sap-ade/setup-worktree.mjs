#!/usr/bin/env node
// Worktree bootstrap for Takt: resolves vp/pnpm, reuses same-device .pnpm-store, manages .t3/setup-* markers, links env files, and bootstraps sidecar.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
const ENV_FILES = [".env", Path.join("infra", "relay", ".env")];
const ENSURE_SIDECAR = Path.join(RC.REPO_ROOT, "scripts/sap-ade/ensure-sidecar.mjs");
const safeStat = (fn, p) => {
  try {
    return fn(p);
  } catch {
    return undefined;
  }
};
const defaultExec = (p, plat = Proc.platform) => {
  try {
    if (!FS.statSync(p).isFile()) return false;
    if (plat !== "win32") FS.accessSync(p, FS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};
const findInDir = (dir, base, plat, isExec) => {
  const api = plat === "win32" ? Path.win32 : Path.posix;
  const names = plat === "win32" ? [`${base}.cmd`, `${base}.exe`, base] : [base];
  return names.map((n) => api.join(dir, n)).find((p) => isExec(p, plat));
};

export function resolveInstaller({
  worktree,
  projectRoot,
  env = {},
  homeDir = OS.homedir(),
  platform = Proc.platform,
  isExecutable = defaultExec,
}) {
  const api = platform === "win32" ? Path.win32 : Path.posix;
  const dirs = [
    [api.join(worktree, "node_modules/.bin"), "worktree"],
    ...(projectRoot ? [[api.join(projectRoot, "node_modules/.bin"), "project-root"]] : []),
    [api.join(homeDir, ".local/bin"), "local-bin"],
    [api.join(homeDir, ".vite-plus/bin"), "vite-plus"],
  ];
  for (const [d, source] of dirs) {
    const command = findInDir(d, "vp", platform, isExecutable);
    if (command) return { kind: "vp", command, source };
  }
  const sep = platform === "win32" ? ";" : ":";
  const pathDirs = (env.PATH ?? env.Path ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const kind of ["vp", "pnpm"]) {
    const command = pathDirs.map((d) => findInDir(d, kind, platform, isExecutable)).find(Boolean);
    if (command) return { kind, command, source: "path" };
  }
  return undefined;
}

export function buildInstallInvocation(inst) {
  if (inst.kind === "vp")
    return {
      command: inst.command,
      args: ["i", "--frozen-lockfile", "--prefer-offline", "--", "--yes"],
    };
  if (inst.kind === "pnpm")
    return {
      command: inst.command,
      args: ["install", "--frozen-lockfile", "--prefer-offline", "--yes"],
    };
  throw new Error(`Unsupported installer kind: ${String(inst.kind)}`);
}

export function findSameDevicePnpmStore(
  worktree,
  { env = {}, statSync = FS.statSync, pathApi = Path } = {},
) {
  if (typeof env.pnpm_config_store_dir === "string" && env.pnpm_config_store_dir.trim())
    return undefined;
  let cur = pathApi.resolve(worktree);
  const start = safeStat(statSync, cur);
  if (!start) return undefined;
  for (;;) {
    const st = safeStat(statSync, cur);
    if (!st || st.dev !== start.dev) break;
    const cand = pathApi.join(cur, ".pnpm-store");
    const cSt = safeStat(statSync, cand);
    if (cSt?.isDirectory() && cSt.dev === start.dev) return cand;
    const parent = pathApi.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return undefined;
}

async function main() {
  const [t0, wt] = [Date.now(), RC.REPO_ROOT];
  const mDir = Path.join(wt, ".t3");
  const [runM, doneM, failM] = "setup-running setup-done setup-failed"
    .split(" ")
    .map((n) => Path.join(mDir, n));
  [doneM, failM].forEach((p) => FS.rmSync(p, { force: true }));
  FS.mkdirSync(mDir, { recursive: true });
  FS.writeFileSync(runM, `${Proc.pid}\n`);
  let [failDetail, doneSummary, cancelSig, active] = ["", "", undefined, undefined];
  Proc.default.on("uncaughtExceptionMonitor", (e) => {
    failDetail = e instanceof Error ? (e.stack ?? e.message) : String(e);
  });
  Proc.default.on("exit", (code) => {
    const body = code === 0 ? doneSummary : `Setup exited with code ${code}.\n${failDetail}\n`;
    FS.writeFileSync(code === 0 ? doneM : failM, body);
    FS.rmSync(runM, { force: true });
  });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    Proc.default.on(sig, () => {
      cancelSig = sig;
      if (active) active.kill(sig);
      else {
        failDetail = `Cancelled by ${sig}.`;
        Proc.exit(1);
      }
    });
  }
  const projectRoot = Proc.env.T3CODE_PROJECT_ROOT?.trim();
  RC.failIf(
    !projectRoot,
    "T3CODE_PROJECT_ROOT is not set. Run this through the t3.json setup action.",
  );
  const inst = resolveInstaller({ worktree: wt, projectRoot, env: Proc.env });
  RC.failIf(
    !inst,
    "Could not find `vp` or `pnpm` installer in worktree, project root, ~/.local/bin, ~/.vite-plus/bin, or PATH.",
  );
  const detected = findSameDevicePnpmStore(wt, { env: Proc.env });
  const effStore = Proc.env.pnpm_config_store_dir?.trim() || detected;
  const { command, args } = buildInstallInvocation(inst);
  const childEnv = { ...Proc.env, ...(detected && { pnpm_config_store_dir: detected }) };
  const spawnOpts = {
    cwd: wt,
    env: childEnv,
    shell: Proc.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  };
  const child = CP.spawn(command, args, spawnOpts);
  active = child;
  let output = "";
  for (const [src, dst] of [
    [child.stdout, Proc.stdout],
    [child.stderr, Proc.stderr],
  ]) {
    src.setEncoding("utf8");
    src.on("data", (c) => {
      dst.write(c);
      output = (output + c).slice(-8_000);
    });
  }
  const status = await new Promise((res, rej) => {
    child.on("error", rej);
    child.on("close", res);
  });
  active = undefined;
  if (status !== 0 || cancelSig) {
    failDetail = cancelSig
      ? `Cancelled by ${cancelSig}.`
      : output.trimEnd().split("\n").slice(-30).join("\n");
    Proc.exit(status || 1);
  }
  const modDir = Path.join(wt, "node_modules");
  try {
    const y = FS.readFileSync(Path.join(modDir, ".modules.yaml"), "utf8");
    let sd;
    try {
      sd = JSON.parse(y)?.storeDir;
    } catch {
      sd = y
        .match(/^storeDir:\s*(.+)$/m)?.[1]
        ?.trim()
        .replace(/^['"]|['"]$/g, "");
    }
    const [ss, ms] = [sd ? safeStat(FS.statSync, sd) : undefined, safeStat(FS.statSync, modDir)];
    if (ss && ms && ss.dev !== ms.dev)
      Proc.stderr.write(
        `\nWARNING: the pnpm store (${sd}) is on a different filesystem than ${wt}.\n`,
      );
  } catch {
    /* ignore */
  }
  for (const file of ENV_FILES) {
    const [src, dst] = [Path.join(projectRoot, file), Path.join(wt, file)];
    if (!FS.lstatSync(src, { throwIfNoEntry: false })?.isFile()) continue;
    const ex = FS.lstatSync(dst, { throwIfNoEntry: false });
    if (ex && !ex.isSymbolicLink()) continue;
    if (ex) FS.rmSync(dst);
    FS.mkdirSync(Path.dirname(dst), { recursive: true });
    FS.symlinkSync(src, dst);
  }
  const sc = RC.spawnUtf8(Proc.execPath, [ENSURE_SIDECAR, "--source", "auto", "--json"], {
    cwd: wt,
    env: childEnv,
  });
  let scSum = "sidecar: skipped";
  if (!sc.error && sc.status === 0) {
    try {
      const r = JSON.parse(sc.stdout);
      scSum = `sidecar: ${r.source ?? "ok"}${r.version ? ` (${r.version})` : ""}`;
    } catch {
      scSum = "sidecar: ok";
    }
  } else {
    let err = sc.error?.message;
    try {
      err ||= JSON.parse(sc.stdout || "{}").error;
    } catch {
      /* raw */
    }
    err ||=
      (sc.stderr || sc.stdout || "").trim().split("\n").slice(-3).join("\n") ||
      "ensure-sidecar failed";
    Proc.stderr.write(
      `Sidecar bootstrap skipped: ${err}\n  Run later: node scripts/sap-ade/ensure-sidecar.mjs --source auto\n`,
    );
  }
  const lines = [
    `installer: ${inst.command} (${inst.kind}, ${inst.source})`,
    `duration_ms: ${Date.now() - t0}`,
    ...(effStore ? [`pnpm_config_store_dir: ${effStore}`] : []),
    scSum,
  ];
  doneSummary = `${lines.join("\n")}\n`;
}

if (RC.isEntrypoint(import.meta.url)) await main();
