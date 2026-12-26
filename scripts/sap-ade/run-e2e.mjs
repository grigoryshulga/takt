#!/usr/bin/env node
// Runs the SAP ADE end-to-end scenarios against the real compiled Go sidecar.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { isEntrypoint, REPO_ROOT } from "./lib/releaseCommon.mjs";

const SCRIPTS_DIR = NodePath.join(REPO_ROOT, "scripts");
const BUNDLED_DEV_MIN_MEM = 14 * 1024 ** 3;
const VALUE_FLAGS = new Set(
  "--config -c --target -t --tag --tag-mode --exclude-tag --grep -g --grep-invert --changed-since --shard --agent --workers -j --retries --action-timeout --assertion-timeout --timeout --max-failures --max-duration --repeat-each --reporter --output -o --cache-dir --timings".split(
    " ",
  ),
);
const MODE_FLAGS = new Set(["--trace", "--video"]);
const MODE_VALS = new Set("off on retain-on-failure on-first-retry on-all-retries".split(" "));

export const buildMissingSidecarMessage = (
  sidecarPath,
  { platform = NodeProcess.platform, arch = NodeProcess.arch } = {},
) =>
  `SAP ADE E2E requires the real compiled Go sidecar at ${sidecarPath} (or SAP_ADE_SIDECAR_PATH).\nFetch it with: node scripts/sap-ade/ensure-sidecar.mjs --target ${platform}-${arch} --source auto\nOr build it locally: node scripts/sap-ade/ensure-sidecar.mjs --target ${platform}-${arch} --source local-build\n`;

export function discoverSapAdeE2eSpecs(scriptsDir = SCRIPTS_DIR) {
  const dir = NodePath.join(scriptsDir, "scenarios");
  return NodeFS.existsSync(dir)
    ? NodeFS.readdirSync(dir)
        .filter((f) => /^sap-ade-.*\.e2e\.ts$/.test(f))
        .sort((a, b) => a.localeCompare(b, "en"))
        .map((f) => `scenarios/${f}`)
    : [];
}

export function buildSapAdeE2eArgs(
  rawArgv = [],
  env = {},
  discoveredSpecs = [],
  cpus = NodeOS.availableParallelism(),
) {
  const forwarded = rawArgv[0] === "--" ? rawArgv.slice(1) : [...rawArgv];
  const seen = { target: false, workers: false, shard: false, video: false, trace: false };
  const specs = [];
  for (let i = 0; i < forwarded.length; i += 1) {
    const a = forwarded[i];
    if (a === "--") {
      specs.push(...forwarded.slice(i + 1));
      break;
    }
    for (const k of ["target", "workers", "shard", "video", "trace"])
      if (a === `--${k}` || a.startsWith(`--${k}=`) || (k === "workers" && a === "-j"))
        seen[k] = true;
    if (a.startsWith("-")) {
      if (
        !a.includes("=") &&
        i + 1 < forwarded.length &&
        (VALUE_FLAGS.has(a) || (MODE_FLAGS.has(a) && MODE_VALS.has(forwarded[i + 1])))
      )
        i += 1;
      continue;
    }
    specs.push(a);
  }
  const hasExplicit = specs.length > 0;
  const selected = hasExplicit ? specs : [...discoveredSpecs];
  const rawW = typeof env.SAP_ADE_E2E_WORKERS === "string" ? env.SAP_ADE_E2E_WORKERS.trim() : "";
  const envW = /^[1-9]\d*$/.test(rawW) ? Number.parseInt(rawW, 10) : undefined;
  const workers =
    envW ?? Math.max(1, Math.min(selected.length, seen.shard ? 1 : cpus <= 3 ? 2 : 3));
  const defaults = [
    ...(seen.target ? [] : ["--target", "web"]),
    ...(seen.workers ? [] : ["--workers", String(workers)]),
    ...(seen.video ? [] : ["--video", "off"]),
    ...(seen.trace ? [] : ["--trace", "retain-on-failure"]),
  ];
  return ["run", ...(hasExplicit ? [] : selected), ...defaults, ...forwarded];
}

const isTruthy = (v) => typeof v === "string" && ["true", "1"].includes(v.trim().toLowerCase());
export function resolveSapAdeE2eEnv(baseEnv = {}, totalMem = NodeOS.totalmem()) {
  const extra = [
    "SAP_ADE_ENGINE",
    "SAP_ADE_SIDECAR_PATH",
    "T3CODE_BUNDLED_DEV",
    "T3CODE_DEV_MEMORY_LIMIT_GB",
  ];
  const inherit = new Set([
    ...(baseEnv.T3_SCENARIO_INHERIT_ENV ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    ...extra,
  ]);
  const isCi = isTruthy(baseEnv.CI) || isTruthy(baseEnv.GITHUB_ACTIONS);
  const bundled =
    baseEnv.T3CODE_BUNDLED_DEV?.trim() || (!isCi && totalMem >= BUNDLED_DEV_MIN_MEM ? "1" : "0");
  return {
    ...baseEnv,
    E2E_TELEMETRY_DISABLED: "1",
    SAP_ADE_ENGINE: "go",
    T3CODE_BUNDLED_DEV: bundled,
    T3CODE_DEV_MEMORY_LIMIT_GB: baseEnv.T3CODE_DEV_MEMORY_LIMIT_GB?.trim() || "0",
    T3_SCENARIO_INHERIT_ENV: [...inherit].join(","),
  };
}

function main() {
  const { platform, arch } = NodeProcess;
  const binName = platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
  const sidecarPath =
    NodeProcess.env.SAP_ADE_SIDECAR_PATH?.trim() ||
    NodePath.join(REPO_ROOT, "packages/sap-ade-core/bin", `${platform}-${arch}`, binName);
  if (!NodeFS.existsSync(sidecarPath)) {
    NodeProcess.stderr.write(buildMissingSidecarMessage(sidecarPath, { platform, arch }));
    NodeProcess.exit(2);
  }
  const e2eName = platform === "win32" ? "e2e.cmd" : "e2e";
  const e2eBin = [
    NodePath.join(SCRIPTS_DIR, "node_modules/.bin", e2eName),
    NodePath.join(REPO_ROOT, "node_modules/.bin", e2eName),
  ].find((p) => NodeFS.existsSync(p));
  if (!e2eBin) {
    NodeProcess.stderr.write("Could not find `e2e` CLI binary. Run pnpm install first.\n");
    NodeProcess.exit(2);
  }
  const args = buildSapAdeE2eArgs(
    NodeProcess.argv.slice(2),
    NodeProcess.env,
    discoverSapAdeE2eSpecs(SCRIPTS_DIR),
  );
  const child = NodeChildProcess.spawn(e2eBin, args, {
    cwd: SCRIPTS_DIR,
    stdio: "inherit",
    env: resolveSapAdeE2eEnv(NodeProcess.env),
  });
  for (const sig of ["SIGINT", "SIGTERM"])
    NodeProcess.default.on(sig, () => {
      try {
        if (child.pid !== undefined) child.kill(sig);
      } catch {}
    });
  child.on("exit", (code, signal) => NodeProcess.exit(signal !== null ? 128 : (code ?? 1)));
}

if (isEntrypoint(import.meta.url)) main();
