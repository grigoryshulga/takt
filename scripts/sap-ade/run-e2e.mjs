#!/usr/bin/env node
// Runs the SAP ADE end-to-end scenarios against the real compiled Go sidecar.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const SCRIPTS_DIR = NodePath.join(REPO_ROOT, "scripts");
const DEFAULT_MAX_WORKERS = 3;
const LOW_CPU_MAX_WORKERS = 2;
const LOW_CPU_CORE_THRESHOLD = 3;
const SHARDED_MAX_WORKERS = 1;
const BUNDLED_DEV_MIN_TOTAL_MEM_BYTES = 14 * 1024 ** 3;

export function buildMissingSidecarMessage(
  sidecarPath,
  { platform = NodeProcess.platform, arch = NodeProcess.arch } = {},
) {
  return [
    `SAP ADE E2E requires the real compiled Go sidecar at ${sidecarPath} (or SAP_ADE_SIDECAR_PATH).`,
    `Fetch it with: node scripts/sap-ade/ensure-sidecar.mjs --target ${platform}-${arch} --source auto`,
    `Or build it locally: node scripts/sap-ade/ensure-sidecar.mjs --target ${platform}-${arch} --source local-build`,
    "",
  ].join("\n");
}

const VALUE_FLAGS = new Set([
  "--config",
  "-c",
  "--target",
  "-t",
  "--tag",
  "--tag-mode",
  "--exclude-tag",
  "--grep",
  "-g",
  "--grep-invert",
  "--changed-since",
  "--shard",
  "--agent",
  "--workers",
  "-j",
  "--retries",
  "--action-timeout",
  "--assertion-timeout",
  "--timeout",
  "--max-failures",
  "--max-duration",
  "--repeat-each",
  "--reporter",
  "--output",
  "-o",
  "--cache-dir",
  "--timings",
]);

const OPTIONAL_MODE_FLAGS = new Set(["--trace", "--video"]);
const OPTIONAL_MODE_VALUES = new Set([
  "off",
  "on",
  "retain-on-failure",
  "on-first-retry",
  "on-all-retries",
]);

export function discoverSapAdeE2eSpecs(scriptsDir = SCRIPTS_DIR) {
  const scenariosDir = NodePath.join(scriptsDir, "scenarios");
  if (!NodeFS.existsSync(scenariosDir)) {
    return [];
  }
  return NodeFS.readdirSync(scenariosDir)
    .filter((entry) => /^sap-ade-.*\.e2e\.ts$/.test(entry))
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((entry) => `scenarios/${entry}`);
}

function parsePositiveInt(raw) {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  return Number.parseInt(trimmed, 10);
}

export function buildSapAdeE2eArgs(
  rawArgv = [],
  env = {},
  discoveredSpecs = [],
  availableParallelism = NodeOS.availableParallelism(),
) {
  const forwardedArgs = rawArgv[0] === "--" ? rawArgv.slice(1) : [...rawArgv];

  let hasTarget = false;
  let hasWorkers = false;
  let hasShard = false;
  let hasVideo = false;
  let hasTrace = false;
  const positionalSpecs = [];

  for (let i = 0; i < forwardedArgs.length; i += 1) {
    const arg = forwardedArgs[i];
    if (arg === "--") {
      positionalSpecs.push(...forwardedArgs.slice(i + 1));
      break;
    }

    if (arg === "--target" || arg.startsWith("--target=")) hasTarget = true;
    if (arg === "--workers" || arg === "-j" || arg.startsWith("--workers=")) hasWorkers = true;
    if (arg === "--shard" || arg.startsWith("--shard=")) hasShard = true;
    if (arg === "--video" || arg.startsWith("--video=")) hasVideo = true;
    if (arg === "--trace" || arg.startsWith("--trace=")) hasTrace = true;

    if (arg.startsWith("-")) {
      if (!arg.includes("=") && i + 1 < forwardedArgs.length) {
        if (VALUE_FLAGS.has(arg)) {
          i += 1;
        } else if (OPTIONAL_MODE_FLAGS.has(arg) && OPTIONAL_MODE_VALUES.has(forwardedArgs[i + 1])) {
          i += 1;
        }
      }
      continue;
    }

    positionalSpecs.push(arg);
  }

  const hasExplicitSpecs = positionalSpecs.length > 0;
  const selectedSpecs = hasExplicitSpecs ? positionalSpecs : [...discoveredSpecs];
  const envWorkers = parsePositiveInt(env.SAP_ADE_E2E_WORKERS);
  const maxDefaultWorkers = hasShard
    ? SHARDED_MAX_WORKERS
    : availableParallelism <= LOW_CPU_CORE_THRESHOLD
      ? LOW_CPU_MAX_WORKERS
      : DEFAULT_MAX_WORKERS;
  const defaultWorkers =
    envWorkers ?? Math.max(1, Math.min(selectedSpecs.length, maxDefaultWorkers));

  const defaultFlags = [
    ...(hasTarget ? [] : ["--target", "web"]),
    ...(hasWorkers ? [] : ["--workers", String(defaultWorkers)]),
    ...(hasVideo ? [] : ["--video", "off"]),
    ...(hasTrace ? [] : ["--trace", "retain-on-failure"]),
  ];

  return ["run", ...(hasExplicitSpecs ? [] : selectedSpecs), ...defaultFlags, ...forwardedArgs];
}

function isTruthyEnvFlag(raw) {
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

export function resolveSapAdeE2eEnv(baseEnv = {}, totalMemBytes = NodeOS.totalmem()) {
  const existingInherit = (baseEnv.T3_SCENARIO_INHERIT_ENV ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const inheritSet = new Set([
    ...existingInherit,
    "SAP_ADE_ENGINE",
    "SAP_ADE_SIDECAR_PATH",
    "T3CODE_BUNDLED_DEV",
    "T3CODE_DEV_MEMORY_LIMIT_GB",
  ]);
  // Default to Vite bundledDev only on non-CI hosts with >= 14 GiB RAM.
  // On CI (including 16 GiB GitHub Actions runners), rolldown-lazy can trigger
  // mid-test document reloads, while 8 GiB runners hit memory limits; explicit
  // T3CODE_BUNDLED_DEV always wins.
  const isCi = isTruthyEnvFlag(baseEnv.CI) || isTruthyEnvFlag(baseEnv.GITHUB_ACTIONS);
  const defaultBundledDev = !isCi && totalMemBytes >= BUNDLED_DEV_MIN_TOTAL_MEM_BYTES ? "1" : "0";
  const bundledDev =
    typeof baseEnv.T3CODE_BUNDLED_DEV === "string" && baseEnv.T3CODE_BUNDLED_DEV.trim().length > 0
      ? baseEnv.T3CODE_BUNDLED_DEV.trim()
      : defaultBundledDev;
  // Disable dev-runner's half-RAM watchdog by default for short-lived E2E runs: the
  // container cgroup already bounds memory, while 8 GiB hosts otherwise cap Vite at 3.9 GiB.
  const devMemoryLimitGb =
    typeof baseEnv.T3CODE_DEV_MEMORY_LIMIT_GB === "string" &&
    baseEnv.T3CODE_DEV_MEMORY_LIMIT_GB.trim().length > 0
      ? baseEnv.T3CODE_DEV_MEMORY_LIMIT_GB.trim()
      : "0";

  return {
    ...baseEnv,
    E2E_TELEMETRY_DISABLED: "1",
    SAP_ADE_ENGINE: "go",
    T3CODE_BUNDLED_DEV: bundledDev,
    T3CODE_DEV_MEMORY_LIMIT_GB: devMemoryLimitGb,
    T3_SCENARIO_INHERIT_ENV: [...inheritSet].join(","),
  };
}

function main() {
  const platform = NodeProcess.platform;
  const arch = NodeProcess.arch;
  const sidecarBinary = platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
  const bundledSidecar = NodePath.join(
    REPO_ROOT,
    "packages/sap-ade-core/bin",
    `${platform}-${arch}`,
    sidecarBinary,
  );
  const configuredSidecar = NodeProcess.env.SAP_ADE_SIDECAR_PATH?.trim() || undefined;
  const sidecarPath = configuredSidecar ?? bundledSidecar;

  if (!NodeFS.existsSync(sidecarPath)) {
    NodeProcess.stderr.write(buildMissingSidecarMessage(sidecarPath, { platform, arch }));
    NodeProcess.exit(2);
  }

  const e2eBinaryName = platform === "win32" ? "e2e.cmd" : "e2e";
  const e2eCandidates = [
    NodePath.join(SCRIPTS_DIR, "node_modules/.bin", e2eBinaryName),
    NodePath.join(REPO_ROOT, "node_modules/.bin", e2eBinaryName),
  ];
  const e2eBinary = e2eCandidates.find((candidate) => NodeFS.existsSync(candidate));
  if (e2eBinary === undefined) {
    NodeProcess.stderr.write(
      "Could not find the `e2e` CLI binary in scripts/node_modules/.bin or node_modules/.bin. Run pnpm install first.\n",
    );
    NodeProcess.exit(2);
  }

  const discoveredSpecs = discoverSapAdeE2eSpecs(SCRIPTS_DIR);
  const args = buildSapAdeE2eArgs(NodeProcess.argv.slice(2), NodeProcess.env, discoveredSpecs);

  const child = NodeChildProcess.spawn(e2eBinary, args, {
    cwd: SCRIPTS_DIR,
    stdio: "inherit",
    env: resolveSapAdeE2eEnv(NodeProcess.env),
  });

  const forwardSignal = (signal) => {
    if (child.pid !== undefined) {
      try {
        child.kill(signal);
      } catch {
        // Child already exited.
      }
    }
  };
  NodeProcess.default.on("SIGINT", () => forwardSignal("SIGINT"));
  NodeProcess.default.on("SIGTERM", () => forwardSignal("SIGTERM"));

  child.on("exit", (code, signal) => {
    if (signal !== null) {
      NodeProcess.exit(128);
    }
    NodeProcess.exit(code ?? 1);
  });
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  main();
}
