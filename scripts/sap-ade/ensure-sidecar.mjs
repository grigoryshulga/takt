#!/usr/bin/env node
// Ensures one SAP ADE sidecar binary from workspace, cache, GPR, GitHub Release, or local-build.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import * as SL from "./sidecar-lock.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
export const { UsageError } = RC;
export class EnsureSidecarError extends Error {}

const must = (c, m) => RC.failIf(c, m, EnsureSidecarError);
const SOURCES = new Set("auto cache gpr github-release local-build".split(" "));
const HELP = `Usage: node scripts/sap-ade/ensure-sidecar.mjs [--target <p>-<a>] [--source auto|cache|gpr|github-release|local-build] [--core-dir <dir>] [--cache-dir <dir>] [--out-dir <dir>] [--lock <path>] [--gitlab-api-url <url>] [--github-repo <owner/repo>] [--github-api-url <url>] [--verify-hash] [--json]`;
const chmodExec = (p) => Proc.platform !== "win32" && FS.chmodSync(p, 0o755);

export function parseEnsureArgs(argv = []) {
  const vf =
    "target source core-dir cache-dir out-dir lockPath=lock gitlab-api-url github-repo github-api-url";
  const o = RC.parseFlags(argv, {
    defaults: { source: "auto" },
    boolFlags: "help=help,h json verify-hash",
    valueFlags: vf,
  });
  RC.failIf(
    o.target && !/^[a-z0-9]+-[a-z0-9]+$/i.test(o.target),
    `Invalid --target "${o.target}".`,
  );
  RC.failIf(!SOURCES.has(o.source), `Invalid --source "${o.source}".`);
  return o;
}

export const resolveDefaultCacheDir = (env = Proc.env, home = OS.homedir()) =>
  env.CI_PROJECT_DIR?.trim()
    ? Path.join(env.CI_PROJECT_DIR.trim(), ".ci-cache/sidecar")
    : Path.join(home, ".cache/takt/sidecar");

export function resolveCoreDirCandidates({
  repoRoot = RC.REPO_ROOT,
  explicitCoreDir,
  env = Proc.env,
} = {}) {
  const sibs = ["..", "../..", "../../.."].flatMap((r) =>
    ["sap-ade-core", "takt-core"].map((n) => Path.join(repoRoot, r, n)),
  );
  const raw = [explicitCoreDir, env.SAP_ADE_CORE_SOURCE, ...sibs];
  return [
    ...new Set(
      raw.filter((v) => typeof v === "string" && v.trim()).map((v) => Path.resolve(v.trim())),
    ),
  ];
}

export const resolveCoreDir = (opts = {}) =>
  resolveCoreDirCandidates(opts).find((d) =>
    FS.existsSync(Path.join(d, "scripts/build-sidecar.mjs")),
  );

export const resolveVerificationStampPath = (cacheDir, target, dest) =>
  Path.join(
    cacheDir,
    "stamps",
    `${target}-${SL.hashBufferSha256(Buffer.from(Path.resolve(dest), "utf8")).slice(0, 16)}.json`,
  );

export function readVerificationStamp(p) {
  try {
    const d = JSON.parse(FS.readFileSync(p, "utf8"));
    return RC.isRecord(d) ? d : undefined;
  } catch {
    return undefined;
  }
}

const STAMP_KEYS = ["binPath", "size", "mtimeMs", "expectedSha256", "lockVersion"];
export const isVerificationStampValid = (s, e) =>
  RC.isRecord(s) && STAMP_KEYS.every((k) => s[k] === e[k]);

export function writeVerificationStamp(stampPath, dest, tl, lockVersion) {
  try {
    const st = FS.statSync(dest);
    if (!st.isFile()) return;
    const data = {
      binPath: Path.resolve(dest),
      size: st.size,
      mtimeMs: st.mtimeMs,
      expectedSha256: tl.sha256,
      lockVersion,
    };
    RC.writeBytesAtomic(stampPath, Buffer.from(`${JSON.stringify(data)}\n`, "utf8"), 0o644);
  } catch {}
}

export const resolveGitlabAuth = (env = Proc.env, apiUrl = SL.DEFAULT_GITLAB_API_URL) =>
  RC.resolveGitlabTokenHeader(env, apiUrl, EnsureSidecarError);
export const resolveGithubToken = (env = Proc.env) => RC.resolveGithubToken(env);

async function downloadFromGithubRelease(lock, tl, githubRepo, githubApiUrl, env) {
  const tok = resolveGithubToken(env);
  const api = githubApiUrl.replace(/\/+$/, "");
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "takt-ensure-sidecar",
    ...(tok && { Authorization: `Bearer ${tok}` }),
  };
  const tag = lock.githubReleaseTag;
  const relUrl = `${api}/repos/${githubRepo}/releases/tags/${encodeURIComponent(tag)}`;
  const res = await RC.fetchWithSafeRedirects(relUrl, {
    headers,
    label: `GitHub release ${tag} (${githubRepo})`,
    Err: EnsureSidecarError,
  });
  const rel = await res.json().catch((e) => {
    throw new EnsureSidecarError(`Invalid GitHub release JSON for ${tag}: ${RC.errMsg(e)}`, {
      cause: e,
    });
  });
  const asset = (Array.isArray(rel?.assets) ? rel.assets : []).find(
    (e) => e?.name === tl.packageFileName,
  );
  must(!asset, `GitHub release ${tag} has no asset "${tl.packageFileName}".`);
  const url = asset.url || `${api}/repos/${githubRepo}/releases/assets/${asset.id}`;
  return RC.fetchBytes(
    url,
    { ...headers, Accept: "application/octet-stream" },
    `GitHub release ${tag}/${tl.packageFileName}`,
    EnsureSidecarError,
  );
}

function runLocalBuild(c) {
  const host = `${Proc.platform}-${Proc.arch}`;
  must(
    c.target !== host,
    `--source local-build only supports host target "${host}" (got "${c.target}").`,
  );
  const override = c.env.SAP_ADE_SIDECAR_PATH?.trim();
  let coreDir;
  if (override) {
    const src = Path.resolve(override);
    let st;
    try {
      st = FS.statSync(src);
    } catch {
      throw new EnsureSidecarError(`SAP_ADE_SIDECAR_PATH does not exist: ${src}`);
    }
    must(!st.isFile() || !st.size, `SAP_ADE_SIDECAR_PATH must be a non-empty file: ${src}`);
    if (src === Path.resolve(c.dest)) chmodExec(c.dest);
    else RC.copyFileAtomic(src, c.dest);
  } else {
    coreDir = resolveCoreDir({ explicitCoreDir: c.options.coreDir, env: c.env });
    must(!coreDir, "Could not find takt-core scripts/build-sidecar.mjs for --source local-build.");
    const script = Path.join(coreDir, "scripts/build-sidecar.mjs");
    FS.mkdirSync(c.outDir, { recursive: true });
    if (!c.options.json)
      c.io.stderr.write(`Building SAP ADE sidecar ${c.target} locally with ${script}...\n`);
    const r = RC.spawnUtf8(Proc.execPath, [script, "--target", c.target, "--out-dir", c.outDir], {
      cwd: coreDir,
      env: c.env,
      timeout: 900_000,
    });
    const out = RC.tailText(`${r.stderr ?? ""}\n${r.stdout ?? ""}`.trim());
    must(
      r.error || r.status !== 0,
      `Local sidecar build failed (${r.status ?? r.error?.message}): ${out}`,
    );
    must(!FS.existsSync(c.dest), `Local sidecar build did not create ${c.dest}.`);
    chmodExec(c.dest);
  }
  const vr = CP.spawnSync(c.dest, ["--version"], { encoding: "utf8", timeout: 30_000, env: c.env });
  must(
    vr.error || vr.status !== 0,
    `Local sidecar --version failed: ${RC.tailText(`${vr.stderr ?? ""}\n${vr.stdout ?? ""}`.trim()) || vr.error?.message}`,
  );
  const versionOutput = (vr.stdout ?? "").trim();
  must(!versionOutput, `Local sidecar --version produced no output: ${c.dest}`);
  const extra = override ? { override: "SAP_ADE_SIDECAR_PATH" } : { coreDir };
  return {
    source: "local-build",
    verifiedLock: false,
    ...extra,
    path: c.dest,
    sha256: SL.hashFileSha256(c.dest),
    size: FS.statSync(c.dest).size,
    version: versionOutput.split(/\r?\n/)[0],
    versionOutput,
  };
}

async function executeEnsure(c) {
  const { options, lock, tl, dest, cachePath, stampPath, env } = c;
  const base = {
    ok: true,
    target: c.target,
    version: lock.version,
    path: dest,
    sha256: tl.sha256,
    size: tl.size,
    verifiedLock: true,
    lock: c.lockPath,
    cachePath,
  };
  const report = (extra) => ({ ...base, ...extra });
  let st;
  try {
    st = FS.statSync(dest);
  } catch {}
  must(st && !st.isFile(), `Destination exists but is not a regular file: ${dest}`);
  let [existingOk, statCacheHit] = [false, false];
  if (st) {
    const exp = {
      binPath: Path.resolve(dest),
      size: st.size,
      mtimeMs: st.mtimeMs,
      expectedSha256: tl.sha256,
      lockVersion: lock.version,
    };
    if (
      !options.verifyHash &&
      st.size === tl.size &&
      isVerificationStampValid(readVerificationStamp(stampPath), exp)
    )
      [existingOk, statCacheHit] = [true, true];
    else if (SL.inspectSidecarBinary(dest, tl).ok) {
      existingOk = true;
      writeVerificationStamp(stampPath, dest, tl, lock.version);
    }
    if (existingOk && (st.mode & 0o111) === 0) chmodExec(dest);
  }
  const install = (bytes, label, source, downloadedFrom) => {
    must(bytes.length !== tl.size, `${label}: size mismatch (${bytes.length} != ${tl.size})`);
    const sha = SL.hashBufferSha256(bytes);
    must(sha !== tl.sha256, `${label}: SHA-256 mismatch (${sha} != ${tl.sha256})`);
    RC.writeBytesAtomic(dest, bytes);
    try {
      RC.writeBytesAtomic(cachePath, bytes, 0o755);
    } catch {}
    writeVerificationStamp(stampPath, dest, tl, lock.version);
    return report({ source, downloadedFrom });
  };
  if (options.source === "auto" || options.source === "cache") {
    if (existingOk) return report({ source: "existing", statCacheHit });
    let cacheErr;
    if (FS.existsSync(cachePath)) {
      try {
        const cSt = FS.statSync(cachePath);
        must(!cSt.isFile() || cSt.size !== tl.size, `Cached sidecar size mismatch at ${cachePath}`);
        must(
          SL.hashFileSha256(cachePath) !== tl.sha256,
          `Cached sidecar SHA-256 mismatch at ${cachePath}`,
        );
        RC.copyFileAtomic(cachePath, dest);
        chmodExec(dest);
        writeVerificationStamp(stampPath, dest, tl, lock.version);
        return report({ source: "cache" });
      } catch (e) {
        cacheErr = e;
        if (options.source === "cache") throw e;
      }
    }
    must(
      options.source === "cache",
      `No cached sidecar for ${c.target} v${lock.version} at ${cachePath}${cacheErr ? ` (${RC.errMsg(cacheErr)})` : ""}.`,
    );
  }
  if (options.source === "auto" || options.source === "gpr") {
    try {
      const apiUrl =
        options.gitlabApiUrl?.trim() ||
        env.SAP_ADE_GITLAB_API_URL?.trim() ||
        SL.DEFAULT_GITLAB_API_URL;
      const gprOpts = {
        apiUrl,
        projectPath: lock.gitlabProjectPath,
        packageName: lock.packageName,
        version: lock.version,
        fileName: tl.packageFileName,
        env,
        Err: EnsureSidecarError,
      };
      return install(await RC.fetchGprBytes(gprOpts), "GitLab GPR", "gpr", "gitlab-gpr");
    } catch (e) {
      if (options.source === "gpr") throw e;
      const cd = resolveCoreDir({ explicitCoreDir: options.coreDir, env });
      const hint = cd
        ? `\nLocal core checkout at ${cd}; try --source local-build --core-dir ${cd}`
        : "";
      throw new EnsureSidecarError(
        `Could not obtain sidecar ${c.target} v${lock.version}: ${RC.errMsg(e)}${hint}`,
        { cause: e },
      );
    }
  }
  if (options.source === "github-release") {
    const githubApiUrl =
      options.githubApiUrl?.trim() || env.GITHUB_API_URL?.trim() || SL.DEFAULT_GITHUB_API_URL;
    const githubRepo = SL.resolveGithubRepo({ githubRepo: options.githubRepo, env });
    const bytes = await downloadFromGithubRelease(lock, tl, githubRepo, githubApiUrl, env);
    return install(
      bytes,
      "GitHub Release",
      "github-release",
      `${githubRepo}/${lock.githubReleaseTag}`,
    );
  }
  return report({ ...runLocalBuild(c), cachePath: undefined });
}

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
    const lockPath = options.lockPath
      ? Path.resolve(options.lockPath)
      : Path.join(RC.REPO_ROOT, SL.SIDECAR_LOCK_RELATIVE_PATH);
    let lock;
    try {
      lock = SL.readSidecarLock(lockPath);
    } catch (e) {
      throw e instanceof SL.SidecarLockError ? new EnsureSidecarError(e.message, { cause: e }) : e;
    }
    const target = options.target ?? `${Proc.platform}-${Proc.arch}`;
    const tl = lock.targets[target];
    must(
      !tl,
      `Unsupported sidecar target "${target}". Supports: ${SL.SIDECAR_TARGETS.join(", ")}.`,
    );
    const outDir = options.outDir
      ? Path.resolve(options.outDir)
      : Path.join(RC.REPO_ROOT, "packages/sap-ade-core/bin");
    const cacheDir = options.cacheDir
      ? Path.resolve(options.cacheDir)
      : resolveDefaultCacheDir(env);
    const dest = SL.resolveSidecarDestination(outDir, tl);
    const cachePath = Path.join(
      cacheDir,
      lock.version,
      `${tl.sha256.slice(0, 12)}-${Path.basename(tl.file)}`,
    );
    const stampPath = resolveVerificationStampPath(cacheDir, target, dest);
    const ensure = await executeEnsure({
      options,
      lock,
      lockPath,
      target,
      tl,
      outDir,
      dest,
      cachePath,
      stampPath,
      env,
      io,
    });
    const res = { ...ensure, elapsedMs: Date.now() - t0 };
    const line = `SAP ADE sidecar ${target} v${lock.version}: ${res.source} -> ${res.path} [${res.size} bytes, ${res.elapsedMs}ms]\n`;
    io.stdout.write(options.json ? `${JSON.stringify(res, null, 2)}\n` : line);
    return 0;
  } catch (e) {
    const error = RC.errMsg(e);
    io.stderr.write(`${error}\n`);
    if (options?.json ?? wantsJson)
      io.stdout.write(`${JSON.stringify({ ok: false, error }, null, 2)}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

if (RC.isEntrypoint(import.meta.url)) Proc.exit(await main());
