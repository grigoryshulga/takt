#!/usr/bin/env node
// Worktree bootstrap for Takt: resolves vp/pnpm deterministically, reuses a same-device
// .pnpm-store to avoid cross-device copies, manages .t3/setup-* markers, and links env files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const ENV_FILES = [".env", NodePath.join("infra", "relay", ".env")];
const DEFAULT_WORKTREE = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const ENSURE_SIDECAR = NodePath.join(DEFAULT_WORKTREE, "scripts", "sap-ade", "ensure-sidecar.mjs");

function defaultIsExecutable(filePath, platform = NodeProcess.platform) {
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== "win32") {
      NodeFS.accessSync(filePath, NodeFS.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function candidateBinaryNames(baseName, platform) {
  return platform === "win32" ? [`${baseName}.cmd`, `${baseName}.exe`, baseName] : [baseName];
}

function findInDir(dir, baseName, platform, isExecutable) {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  for (const name of candidateBinaryNames(baseName, platform)) {
    const candidate = pathApi.join(dir, name);
    if (isExecutable(candidate, platform)) {
      return candidate;
    }
  }
  return undefined;
}

function findInPath(pathValue, baseName, platform, isExecutable) {
  if (!pathValue) return undefined;
  const delimiter = platform === "win32" ? ";" : ":";
  for (const entry of pathValue.split(delimiter)) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    const found = findInDir(trimmed, baseName, platform, isExecutable);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

export function resolveInstaller({
  worktree,
  projectRoot,
  env = {},
  homeDir = NodeOS.homedir(),
  platform = NodeProcess.platform,
  isExecutable = defaultIsExecutable,
}) {
  const pathApi = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const directVpDirs = [
    { dir: pathApi.join(worktree, "node_modules", ".bin"), source: "worktree" },
    ...(projectRoot
      ? [{ dir: pathApi.join(projectRoot, "node_modules", ".bin"), source: "project-root" }]
      : []),
    { dir: pathApi.join(homeDir, ".local", "bin"), source: "local-bin" },
    { dir: pathApi.join(homeDir, ".vite-plus", "bin"), source: "vite-plus" },
  ];

  for (const { dir, source } of directVpDirs) {
    const found = findInDir(dir, "vp", platform, isExecutable);
    if (found !== undefined) {
      return { kind: "vp", command: found, source };
    }
  }

  const pathValue = env.PATH ?? env.Path ?? "";
  const vpFromPath = findInPath(pathValue, "vp", platform, isExecutable);
  if (vpFromPath !== undefined) {
    return { kind: "vp", command: vpFromPath, source: "path" };
  }

  const pnpmFromPath = findInPath(pathValue, "pnpm", platform, isExecutable);
  if (pnpmFromPath !== undefined) {
    return { kind: "pnpm", command: pnpmFromPath, source: "path" };
  }

  return undefined;
}

export function buildInstallInvocation(installer) {
  if (installer.kind === "vp") {
    return {
      command: installer.command,
      args: ["i", "--frozen-lockfile", "--prefer-offline", "--", "--yes"],
    };
  }
  if (installer.kind === "pnpm") {
    return {
      command: installer.command,
      args: ["install", "--frozen-lockfile", "--prefer-offline", "--yes"],
    };
  }
  throw new Error(`Unsupported installer kind: ${String(installer.kind)}`);
}

function safeStat(statSync, targetPath) {
  try {
    return statSync(targetPath);
  } catch {
    return undefined;
  }
}

export function findSameDevicePnpmStore(
  worktree,
  { env = {}, statSync = NodeFS.statSync, pathApi = NodePath } = {},
) {
  if (
    typeof env.pnpm_config_store_dir === "string" &&
    env.pnpm_config_store_dir.trim().length > 0
  ) {
    return undefined;
  }

  const startDir = pathApi.resolve(worktree);
  const startStat = safeStat(statSync, startDir);
  if (!startStat) return undefined;

  const targetDev = startStat.dev;
  let current = startDir;
  while (true) {
    const dirStat = safeStat(statSync, current);
    if (!dirStat || dirStat.dev !== targetDev) {
      break;
    }

    const storeCandidate = pathApi.join(current, ".pnpm-store");
    const storeStat = safeStat(statSync, storeCandidate);
    if (storeStat && storeStat.isDirectory() && storeStat.dev === targetDev) {
      return storeCandidate;
    }

    const parent = pathApi.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return undefined;
}

function readModulesStoreDir(modulesYamlPath) {
  let content;
  try {
    content = NodeFS.readFileSync(modulesYamlPath, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(content);
    if (typeof parsed?.storeDir === "string") {
      return parsed.storeDir;
    }
  } catch {
    // .modules.yaml is YAML in newer pnpm versions; fall back to line parsing.
  }
  const match = content.match(/^storeDir:\s*(.+)$/m);
  if (!match) return undefined;
  return match[1].trim().replace(/^['"]|['"]$/g, "");
}

function warnIfCrossDeviceStore(worktree) {
  const modulesDir = NodePath.join(worktree, "node_modules");
  const storeDir = readModulesStoreDir(NodePath.join(modulesDir, ".modules.yaml"));
  if (!storeDir) return;

  const storeStat = safeStat(NodeFS.statSync, storeDir);
  const modulesStat = safeStat(NodeFS.statSync, modulesDir);
  if (!storeStat || !modulesStat || storeStat.dev === modulesStat.dev) {
    return;
  }

  NodeProcess.stderr.write(
    [
      "",
      "WARNING: the pnpm store is on a different filesystem than this worktree.",
      `  store:    ${storeDir}`,
      `  worktree: ${worktree}`,
      "pnpm cannot hardlink or clone across filesystems, so it copied every package into node_modules.",
      "Fix: put the store on the worktree's filesystem, for example:",
      `  pnpm config set store-dir ${JSON.stringify(NodePath.join(NodePath.dirname(worktree), ".pnpm-store"))} --global`,
      "",
      "",
    ].join("\n"),
  );
}

function linkProjectEnvFiles(projectRoot, worktree) {
  for (const file of ENV_FILES) {
    const source = NodePath.join(projectRoot, file);
    const sourceStat = NodeFS.lstatSync(source, { throwIfNoEntry: false });
    if (!sourceStat) continue;
    if (!sourceStat.isFile()) {
      NodeProcess.stderr.write(`Skipping ${file}: ${source} is not a regular file.\n`);
      continue;
    }
    const target = NodePath.join(worktree, file);
    const existing = NodeFS.lstatSync(target, { throwIfNoEntry: false });
    if (existing && !existing.isSymbolicLink()) continue;
    if (existing) NodeFS.rmSync(target);
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
    NodeFS.symlinkSync(source, target);
  }
}

function bootstrapSidecar(worktree, env) {
  const result = NodeChildProcess.spawnSync(
    NodeProcess.execPath,
    [ENSURE_SIDECAR, "--source", "auto", "--json"],
    {
      cwd: worktree,
      env,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    let detail = result.error?.message ?? "";
    if (!detail) {
      try {
        const parsed = JSON.parse(result.stdout || "{}");
        if (typeof parsed.error === "string") detail = parsed.error;
      } catch {
        // Fall back to stderr text below.
      }
    }
    if (!detail) {
      detail = (result.stderr || result.stdout || "").trim().split("\n").slice(-3).join("\n");
    }
    NodeProcess.stderr.write(
      `Sidecar bootstrap skipped: ${detail || "ensure-sidecar failed"}\n  Run later: node scripts/sap-ade/ensure-sidecar.mjs --source auto\n`,
    );
    return { ok: false, detail };
  }
  try {
    const report = JSON.parse(result.stdout);
    return {
      ok: true,
      source: typeof report.source === "string" ? report.source : undefined,
      version: typeof report.version === "string" ? report.version : undefined,
    };
  } catch {
    return { ok: true, source: undefined, version: undefined };
  }
}

async function main() {
  const startedAt = Date.now();
  const worktree = DEFAULT_WORKTREE;
  const markerDir = NodePath.join(worktree, ".t3");
  const runningMarker = NodePath.join(markerDir, "setup-running");
  const doneMarker = NodePath.join(markerDir, "setup-done");
  const failedMarker = NodePath.join(markerDir, "setup-failed");

  NodeFS.rmSync(doneMarker, { force: true });
  NodeFS.rmSync(failedMarker, { force: true });
  NodeFS.mkdirSync(markerDir, { recursive: true });
  NodeFS.writeFileSync(runningMarker, `${NodeProcess.pid}\n`);

  let failureDetail = "";
  let doneSummary = "";
  let cancelSignal;
  let activeInstall;

  NodeProcess.default.on("uncaughtExceptionMonitor", (error) => {
    failureDetail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  });

  NodeProcess.default.on("exit", (code) => {
    if (code === 0) {
      NodeFS.writeFileSync(doneMarker, doneSummary);
    } else {
      NodeFS.writeFileSync(failedMarker, `Setup exited with code ${code}.\n${failureDetail}\n`);
    }
    NodeFS.rmSync(runningMarker, { force: true });
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    NodeProcess.default.on(signal, () => {
      cancelSignal = signal;
      if (activeInstall) {
        activeInstall.kill(signal);
      } else {
        failureDetail = `Cancelled by ${signal}.`;
        NodeProcess.exit(1);
      }
    });
  }

  const projectRoot = NodeProcess.env.T3CODE_PROJECT_ROOT?.trim();
  if (!projectRoot) {
    throw new Error("T3CODE_PROJECT_ROOT is not set. Run this through the t3.json setup action.");
  }

  const installer = resolveInstaller({
    worktree,
    projectRoot,
    env: NodeProcess.env,
    homeDir: NodeOS.homedir(),
    platform: NodeProcess.platform,
  });
  if (!installer) {
    throw new Error(
      "Could not find `vp` or `pnpm` installer in worktree, project root, ~/.local/bin, ~/.vite-plus/bin, or PATH.",
    );
  }

  const detectedStoreDir = findSameDevicePnpmStore(worktree, { env: NodeProcess.env });
  const effectiveStoreDir = NodeProcess.env.pnpm_config_store_dir?.trim() || detectedStoreDir;
  const invocation = buildInstallInvocation(installer);

  const childEnv = {
    ...NodeProcess.env,
    ...(detectedStoreDir ? { pnpm_config_store_dir: detectedStoreDir } : {}),
  };

  const install = NodeChildProcess.spawn(invocation.command, invocation.args, {
    cwd: worktree,
    env: childEnv,
    shell: NodeProcess.platform === "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  activeInstall = install;

  let installOutput = "";
  for (const [source, target] of [
    [install.stdout, NodeProcess.stdout],
    [install.stderr, NodeProcess.stderr],
  ]) {
    source.setEncoding("utf8");
    source.on("data", (chunk) => {
      target.write(chunk);
      installOutput = (installOutput + chunk).slice(-8_000);
    });
  }

  const installStatus = await new Promise((resolve, reject) => {
    install.on("error", reject);
    install.on("close", resolve);
  });
  activeInstall = undefined;

  if (installStatus !== 0 || cancelSignal) {
    failureDetail = cancelSignal
      ? `Cancelled by ${cancelSignal}.`
      : installOutput.trimEnd().split("\n").slice(-30).join("\n");
    NodeProcess.exit(installStatus || 1);
  }

  warnIfCrossDeviceStore(worktree);
  linkProjectEnvFiles(projectRoot, worktree);
  const sidecarResult = bootstrapSidecar(worktree, childEnv);

  const durationMs = Date.now() - startedAt;
  const summaryLines = [
    `installer: ${installer.command} (${installer.kind}, ${installer.source})`,
    `duration_ms: ${durationMs}`,
    ...(effectiveStoreDir ? [`pnpm_config_store_dir: ${effectiveStoreDir}`] : []),
    sidecarResult.ok
      ? `sidecar: ${sidecarResult.source ?? "ok"}${sidecarResult.version ? ` (${sidecarResult.version})` : ""}`
      : "sidecar: skipped",
  ];
  doneSummary = `${summaryLines.join("\n")}\n`;
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  await main();
}
