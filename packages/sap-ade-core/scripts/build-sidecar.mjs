#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import {
  ALL_TARGETS,
  buildManifest,
  formatSha256Sums,
  readPackageVersion,
  targetSpec,
  validateTarget,
  validateVersionString,
} from "./sidecar-release-lib.mjs";

const { execFile } = NodeChildProcess;
const { mkdir, mkdtemp, rename, rm, writeFile } = NodeFSP;
const { availableParallelism } = NodeOS;
const { dirname, resolve } = NodePath;
const { fileURLToPath } = NodeURL;
const { parseArgs, promisify } = NodeUtil;

const execFileAsync = promisify(execFile);

const usage = `Usage: node scripts/build-sidecar.mjs [--target <target> | --all] [--version <ver>] [--out-dir <dir>] [source]
Supported targets (3): linux-x64, darwin-arm64, win32-x64.
Defaults to the current platform and architecture.`;

export async function buildTarget(bin, source, target, version, parallelPackages) {
  const spec = targetSpec(target);
  const output = resolve(bin, spec.relPath);
  const ldflags = `-s -w -X main.version=${validateVersionString(version)}`;

  const staging = await mkdtemp(resolve(bin, ".build-sidecar-"));
  try {
    const stagedExecutable = resolve(staging, spec.executable);
    const goArgs = [
      "build",
      "-mod=readonly",
      "-buildvcs=false",
      "-trimpath",
      `-ldflags=${ldflags}`,
      ...(parallelPackages !== undefined ? ["-p", String(parallelPackages)] : []),
      "-o",
      stagedExecutable,
      "./cmd/sap-ade-sidecar",
    ];
    try {
      const { stdout, stderr } = await execFileAsync("go", goArgs, {
        cwd: source,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, GOOS: spec.goos, GOARCH: spec.goarch, CGO_ENABLED: "0" },
      });
      if (stdout) process.stdout.write(stdout);
      if (stderr) process.stderr.write(stderr);
    } catch (error) {
      const details = [error.stdout, error.stderr]
        .filter((chunk) => typeof chunk === "string" && chunk.trim().length > 0)
        .map((chunk) => chunk.trimEnd())
        .join("\n");
      throw new Error(
        details
          ? `Failed to build sidecar target ${target}:\n${details}`
          : `Failed to build sidecar target ${target}: ${error.message}`,
        { cause: error },
      );
    }
    await mkdir(dirname(output), { recursive: true });
    await rename(stagedExecutable, output);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  console.log(output);
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      target: { type: "string" },
      all: { type: "boolean" },
      version: { type: "string" },
      "out-dir": { type: "string" },
      help: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (positionals.length > 1) throw new Error(usage);
  if (values.all && values.target !== undefined) {
    throw new Error("Pass either --all or --target, not both.");
  }

  const root = fileURLToPath(new URL("..", import.meta.url));
  const source = resolve(positionals[0] ?? resolve(root, "sidecar"));
  const version =
    values.version !== undefined
      ? validateVersionString(values.version)
      : await readPackageVersion(root);
  const targets = values.all
    ? ALL_TARGETS
    : // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone CLI selects host target when --target is omitted.
      [values.target ?? `${process.platform}-${process.arch}`];

  for (const target of targets) {
    validateTarget(target, usage);
  }

  const bin = resolve(values["out-dir"] ?? resolve(root, "bin"));
  await mkdir(bin, { recursive: true });

  const parallelPackages =
    targets.length > 1
      ? Math.max(1, Math.floor(availableParallelism() / targets.length))
      : undefined;

  await Promise.all(
    targets.map((target) => buildTarget(bin, source, target, version, parallelPackages)),
  );

  if (values.all) {
    const manifest = await buildManifest({
      binDir: bin,
      sourceDir: source,
      version,
      targets,
    });
    const manifestPath = resolve(bin, "manifest.json");
    const sumsPath = resolve(bin, "SHA256SUMS.txt");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await writeFile(sumsPath, formatSha256Sums(manifest), "utf8");
    console.log(manifestPath);
    console.log(sumsPath);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
