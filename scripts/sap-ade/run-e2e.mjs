#!/usr/bin/env node
// Runs the SAP ADE end-to-end workbench scenario against the real compiled Go sidecar.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
const SCRIPTS_DIR = NodePath.join(REPO_ROOT, "scripts");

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
  NodeProcess.stderr.write(
    `SAP ADE E2E requires the real compiled Go sidecar at ${sidecarPath} (or SAP_ADE_SIDECAR_PATH).\n`,
  );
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

const existingInherit = (NodeProcess.env.T3_SCENARIO_INHERIT_ENV ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter((entry) => entry.length > 0);
const inheritSet = new Set([...existingInherit, "SAP_ADE_ENGINE", "SAP_ADE_SIDECAR_PATH"]);

const rawForwardedArgs = NodeProcess.argv.slice(2);
const forwardedArgs = rawForwardedArgs[0] === "--" ? rawForwardedArgs.slice(1) : rawForwardedArgs;
const hasTarget = forwardedArgs.some((arg) => arg === "--target" || arg.startsWith("--target="));
const args = [
  "run",
  "scenarios/sap-ade-workbench.e2e.ts",
  ...(hasTarget ? [] : ["--target", "web"]),
  ...forwardedArgs,
];

const child = NodeChildProcess.spawn(e2eBinary, args, {
  cwd: SCRIPTS_DIR,
  stdio: "inherit",
  env: {
    ...NodeProcess.env,
    E2E_TELEMETRY_DISABLED: "1",
    SAP_ADE_ENGINE: "go",
    T3_SCENARIO_INHERIT_ENV: [...inheritSet].join(","),
  },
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
