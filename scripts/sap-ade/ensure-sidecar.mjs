#!/usr/bin/env node
// Ensures one local SAP ADE Go sidecar binary via monorepo go build + sourceHash cache.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import {
  ALL_TARGETS,
  computeSourceHash,
  readPackageVersion,
  sha256File,
  targetSpec,
  validateVersionString,
} from "../../packages/sap-ade-core/scripts/sidecar-release-lib.mjs";
import * as RC from "./lib/releaseCommon.mjs";

const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];
export const { UsageError } = RC;
export class EnsureSidecarError extends Error {}

const must = (c, m) => RC.failIf(c, m, EnsureSidecarError);
const HELP = `Usage: node scripts/sap-ade/ensure-sidecar.mjs [--target <linux-x64|win32-x64|darwin-arm64>] [--version <semver>] [--force] [--check] [--json]`;
const chmodExec = (p) => Proc.platform !== "win32" && FS.chmodSync(p, 0o755);

export function parseEnsureArgs(argv = []) {
  const o = RC.parseFlags(argv, {
    defaults: {},
    boolFlags: "help=help,h force check json",
    valueFlags: "target version out-dir core-dir source",
  });
  if (o.target !== undefined) {
    RC.failIf(
      !ALL_TARGETS.includes(o.target),
      `Unsupported sidecar target "${o.target}". Supports: ${ALL_TARGETS.join(", ")}.`,
    );
  }
  if (o.version !== undefined) {
    try {
      o.version = validateVersionString(o.version);
    } catch (e) {
      throw new UsageError(RC.errMsg(e), { cause: e });
    }
  }
  return o;
}

export function hasGoInPath(env = Proc.env, platform = Proc.platform) {
  const sep = platform === "win32" ? ";" : ":";
  const bin = platform === "win32" ? "go.exe" : "go";
  const dirs = (env.PATH ?? env.Path ?? "")
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const dir of dirs) {
    const p = Path.join(dir, bin);
    try {
      if (!FS.statSync(p).isFile()) continue;
      if (platform !== "win32") FS.accessSync(p, FS.constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

export function readBuildMeta(metaPath) {
  try {
    const d = JSON.parse(FS.readFileSync(metaPath, "utf8"));
    return RC.isRecord(d) ? d : undefined;
  } catch {
    return undefined;
  }
}

export const isBuildMetaFresh = (meta, { target, version, sourceHash, size }) =>
  RC.isRecord(meta) &&
  meta.target === target &&
  meta.version === version &&
  meta.sourceHash === sourceHash &&
  meta.size === size &&
  RC.isSha256Hex(meta.sha256);

const safeStat = (p) => {
  try {
    return FS.statSync(p);
  } catch {
    return undefined;
  }
};

export async function main(
  argv = Proc.argv.slice(2),
  env = Proc.env,
  io = { stdout: Proc.stdout, stderr: Proc.stderr },
) {
  const [t0, wantsJson] = [Date.now(), argv.includes("--json")];
  let options;
  try {
    options = parseEnsureArgs(argv);
    if (options.help) {
      io.stdout.write(`${HELP}\n`);
      return 0;
    }
    const coreDir = options.coreDir
      ? Path.resolve(options.coreDir)
      : Path.join(RC.REPO_ROOT, "packages/sap-ade-core");
    const target = options.target ?? `${Proc.platform}-${Proc.arch}`;
    must(
      !ALL_TARGETS.includes(target),
      `Unsupported sidecar target "${target}". Supports: ${ALL_TARGETS.join(", ")}.`,
    );
    const spec = targetSpec(target);
    const version = options.version ?? (await readPackageVersion(coreDir));
    const sourceDir = Path.join(coreDir, "sidecar");
    const outDir = options.outDir ? Path.resolve(options.outDir) : Path.join(coreDir, "bin");
    const dest = Path.join(outDir, ...spec.relPath.split("/"));
    const metaPath = Path.join(Path.dirname(dest), ".build-meta.json");
    const sourceHash = FS.existsSync(sourceDir) ? await computeSourceHash(sourceDir) : undefined;

    const st = safeStat(dest);
    must(Boolean(st && !st.isFile()), `Destination exists but is not a regular file: ${dest}`);
    const hasBinary = Boolean(st && st.isFile() && st.size > 0);
    if (hasBinary && !target.startsWith("win32-") && (st.mode & 0o111) === 0) chmodExec(dest);

    const meta = readBuildMeta(metaPath);
    const fresh =
      hasBinary &&
      Boolean(sourceHash) &&
      isBuildMetaFresh(meta, { target, version, sourceHash, size: st.size });
    const goAvailable = hasGoInPath(env);

    const emit = (res) => {
      const payload = { ok: true, ...res, elapsedMs: Date.now() - t0 };
      const line = `SAP ADE sidecar ${target} v${version}: ${payload.source} -> ${payload.path} [${payload.size} bytes, ${payload.elapsedMs}ms]\n`;
      io.stdout.write(options.json ? `${JSON.stringify(payload, null, 2)}\n` : line);
      return 0;
    };

    if (!options.force && fresh) {
      return emit({
        target,
        version,
        source: "cache",
        path: dest,
        sourceHash,
        sha256: meta.sha256,
        size: st.size,
      });
    }
    if (!options.force && !goAvailable && hasBinary) {
      const sha256 = RC.isSha256Hex(meta?.sha256) ? meta.sha256 : (await sha256File(dest)).sha256;
      return emit({
        target,
        version,
        source: "prebuilt",
        path: dest,
        sourceHash,
        sha256,
        size: st.size,
      });
    }
    if (options.check) {
      const reason = !hasBinary
        ? `Sidecar binary missing at ${dest}`
        : `Sidecar binary at ${dest} is stale (expected v${version}, sourceHash ${sourceHash?.slice(0, 12) ?? "unknown"})`;
      throw new EnsureSidecarError(
        `${reason}. Run: node scripts/sap-ade/ensure-sidecar.mjs --target ${target}`,
      );
    }
    must(
      !goAvailable,
      `Go toolchain ("go") not found in PATH and no valid sidecar binary exists at ${dest}.`,
    );
    must(!sourceHash, `Sidecar source directory not found: ${sourceDir}`);
    const buildScript = Path.join(coreDir, "scripts/build-sidecar.mjs");
    must(!FS.existsSync(buildScript), `Missing sidecar build script: ${buildScript}`);
    if (!options.json) {
      io.stderr.write(`Building SAP ADE sidecar ${target} v${version}...\n`);
    }
    const r = RC.spawnUtf8(
      Proc.execPath,
      [buildScript, "--target", target, "--version", version, "--out-dir", outDir],
      { cwd: coreDir, env: { ...env, CGO_ENABLED: "0" }, timeout: 900_000 },
    );
    const out = RC.tailText(`${r.stderr ?? ""}\n${r.stdout ?? ""}`.trim());
    must(
      r.error || r.status !== 0,
      `Local sidecar build failed (${r.status ?? r.error?.message}): ${out}`,
    );
    const builtSt = safeStat(dest);
    must(!builtSt || !builtSt.isFile() || !builtSt.size, `Sidecar build did not create ${dest}.`);
    if (!target.startsWith("win32-") && (builtSt.mode & 0o111) === 0) chmodExec(dest);
    const { sha256, size } = await sha256File(dest);
    const nextMeta = { version, target, sourceHash, sha256, size };
    RC.writeBytesAtomic(
      metaPath,
      Buffer.from(`${JSON.stringify(nextMeta, null, 2)}\n`, "utf8"),
      0o644,
    );
    return emit({ target, version, source: "build", path: dest, sourceHash, sha256, size });
  } catch (e) {
    const error = RC.errMsg(e);
    io.stderr.write(`${error}\n`);
    if (options?.json ?? wantsJson) {
      io.stdout.write(`${JSON.stringify({ ok: false, error }, null, 2)}\n`);
    }
    return e instanceof UsageError ? 2 : 1;
  }
}

if (RC.isEntrypoint(import.meta.url)) Proc.exit(await main());
