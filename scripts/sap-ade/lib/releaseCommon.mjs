// Shared zero-dependency helpers for Takt release, sidecar sync, and packaging scripts.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeURL from "node:url";

const [CP, Crypto, FS, Path, Proc, SP] = [
  NodeChildProcess,
  NodeCrypto,
  NodeFS,
  NodePath,
  NodeProcess,
  NodeStreamPromises,
];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const SENSITIVE = new Set(["authorization", "private-token", "job-token"]);

export const REPO_ROOT = Path.resolve(NodeURL.fileURLToPath(new URL("../../..", import.meta.url)));
export const DEFAULT_GITLAB_API_URL = "https://gl.sdvor.com/api/v4";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";
export const DEFAULT_GITLAB_PROJECT_ID = "3991";
export const DEFAULT_PACKAGE_NAME = "t3code-sap-ade";
export const DEFAULT_FEED_CHANNEL = "latest";
export const DEFAULT_GITHUB_REPO = "grigoryshulga/takt";
export const DOWNLOAD_TIMEOUT_MS = 120_000;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const CLEAN_SEMVER_RE = /^\d+\.\d+\.\d+$/;
export const FULL_SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z0-9.-]+)?$/;
export class UsageError extends Error {}

export const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const isSha256Hex = (v) => typeof v === "string" && SHA256_HEX_RE.test(v);
export const errMsg = (e) => (e instanceof Error ? e.message : String(e));
export const tailText = (s, n = 3000) => ((s ?? "").length > n ? (s ?? "").slice(-n) : (s ?? ""));
export const cleanVer = (v) =>
  String(v ?? "")
    .trim()
    .replace(/^v/, "");
export const failIf = (cond, msg, Err = UsageError, code) => {
  if (cond) throw code !== undefined ? new Err(msg, code) : new Err(msg);
};
export const assertCleanVer = (v, label = "version") => {
  const c = cleanVer(v);
  failIf(!CLEAN_SEMVER_RE.test(c), `Invalid ${label} "${v}". Expected clean SemVer X.Y.Z.`);
  return c;
};
export const readTextOr = (p, fb) => {
  try {
    return FS.readFileSync(p, "utf8");
  } catch {
    return fb;
  }
};
export const writeText = (p, text) => {
  FS.mkdirSync(Path.dirname(p), { recursive: true });
  FS.writeFileSync(p, text, "utf8");
};
export const hashBufferSha256 = (b) => Crypto.createHash("sha256").update(b).digest("hex");
export const hashFileSha256 = (p) => hashBufferSha256(FS.readFileSync(p));
export async function sha256FileStream(p) {
  const h = Crypto.createHash("sha256");
  await SP.pipeline(FS.createReadStream(p), h);
  return h.digest("hex");
}
export const isEntrypoint = (metaUrl, argv = Proc.argv) =>
  argv[1] !== undefined && metaUrl === NodeURL.pathToFileURL(Path.resolve(argv[1])).href;

const toCamel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
function expandSpec(spec) {
  if (typeof spec !== "string") return spec ?? {};
  const map = {};
  for (const item of spec.trim().split(/\s+/).filter(Boolean)) {
    const i = item.indexOf("=");
    const [lhs, rhs] = i >= 0 ? [item.slice(0, i), item.slice(i + 1)] : [toCamel(item), item];
    for (const f of rhs.split(","))
      map[f.startsWith("-") ? f : f.length === 1 ? `-${f}` : `--${f}`] = lhs;
  }
  return map;
}

export function parseFlags(argv, o) {
  const { defaults = {}, multiFlags, allowEquals = true, Err = UsageError } = o;
  const [bf, vf, cfg] = [expandSpec(o.boolFlags), expandSpec(o.valueFlags), {}];
  for (const m of Object.values(bf))
    if (typeof m === "string") cfg[m.startsWith("!") ? m.slice(1) : m] = m.startsWith("!");
  Object.assign(cfg, defaults);
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok in bf) {
      const m = bf[tok];
      if (typeof m === "function") m(cfg);
      else cfg[m.startsWith("!") ? m.slice(1) : m] = !m.startsWith("!");
      continue;
    }
    failIf(!tok.startsWith("-"), `Unexpected positional argument "${tok}".`, Err, "UNEXPECTED_ARG");
    const eq = allowEquals ? tok.indexOf("=") : -1;
    const flag = eq === -1 ? tok : tok.slice(0, eq);
    const key = vf[flag];
    failIf(key === undefined, `Unknown option "${tok}".`, Err, "UNKNOWN_OPTION");
    const val = eq === -1 ? argv[++i] : tok.slice(eq + 1);
    const miss = eq === -1 ? val === undefined || val.startsWith("-") : !val;
    failIf(miss, `${flag} requires a value.`, Err, "MISSING_VALUE");
    if (multiFlags?.has(flag)) cfg[key].push(val);
    else cfg[key] = val;
  }
  return cfg;
}

export const spawnUtf8 = (cmd, args, opts = {}) =>
  CP.spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, ...opts });

export function runCmd(cmd, args, o = {}) {
  const stdio = o.inherit ? "inherit" : ["ignore", "pipe", "pipe"];
  const r = CP.spawnSync(cmd, args, {
    cwd: o.cwd ?? REPO_ROOT,
    env: o.env,
    encoding: "utf8",
    maxBuffer: 67_108_864,
    stdio,
  });
  failIf(Boolean(r.error), `Failed to execute ${cmd}: ${r.error?.message}`, Error);
  if (!o.allowFailure && r.status !== 0)
    throw new Error(
      `${cmd} ${args.join(" ")} failed (${r.status}): ${(r.stderr || r.stdout || "").trim()}`,
    );
  return r;
}
export const runGit = (args, opts) => runCmd("git", args, opts);
export const runGh = (args, opts) => runCmd("gh", args, opts);

export function walkRelFiles(dir) {
  if (!FS.existsSync(dir)) return [];
  const out = [];
  const walk = (cur) => {
    for (const e of FS.readdirSync(cur, { withFileTypes: true })) {
      const full = Path.join(cur, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(Path.relative(dir, full));
    }
  };
  walk(dir);
  return out.sort();
}

function replaceAtomic(dest, writeTmp, mode = 0o755) {
  FS.mkdirSync(Path.dirname(dest), { recursive: true });
  const tmp = Path.join(
    Path.dirname(dest),
    `.${Path.basename(dest)}.${Proc.pid}.${Crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  let moved = false;
  try {
    writeTmp(tmp);
    if (Proc.platform !== "win32") FS.chmodSync(tmp, mode);
    try {
      FS.renameSync(tmp, dest);
    } catch (e) {
      if (Proc.platform === "win32" && FS.existsSync(dest)) {
        FS.rmSync(dest, { force: true });
        FS.renameSync(tmp, dest);
      } else throw e;
    }
    moved = true;
  } finally {
    if (!moved) FS.rmSync(tmp, { force: true });
  }
}

export const writeBytesAtomic = (dest, bytes, mode = 0o755) =>
  replaceAtomic(dest, (tmp) => FS.writeFileSync(tmp, bytes, { mode }), mode);
export const copyFileAtomic = (src, dest, mode = 0o755) =>
  replaceAtomic(dest, (tmp) => FS.copyFileSync(src, tmp), mode);

export const buildGprFileUrl = (api, proj, pkg, ver, file) => {
  const e = encodeURIComponent;
  return `${api.replace(/\/+$/, "")}/projects/${e(proj)}/packages/generic/${e(pkg)}/${e(ver)}/${e(file)}`;
};

export function readGhAuthTokenFromCli(env = Proc.env) {
  try {
    const r = CP.spawnSync("gh", ["auth", "token"], { encoding: "utf8", env, timeout: 5000 });
    return !r.error && r.status === 0 ? r.stdout?.trim() || null : null;
  } catch {
    return null;
  }
}
export const resolveGithubToken = (env = Proc.env, cli = readGhAuthTokenFromCli) =>
  env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim() || cli(env)?.trim() || undefined;

export function resolveGitlabTokenHeader(
  env = Proc.env,
  apiUrl = DEFAULT_GITLAB_API_URL,
  Err = Error,
) {
  if (env.CI === "true" && env.CI_JOB_TOKEN?.trim())
    return { headerName: "JOB-TOKEN", token: env.CI_JOB_TOKEN.trim() };
  if (env.GITLAB_TOKEN?.trim())
    return { headerName: "PRIVATE-TOKEN", token: env.GITLAB_TOKEN.trim() };
  let host = "gl.sdvor.com";
  try {
    host = new URL(apiUrl).hostname;
  } catch {}
  const r = spawnUtf8("glab", ["config", "get", "token", "--host", host]);
  if (!r.error && r.status === 0 && r.stdout?.trim())
    return { headerName: "PRIVATE-TOKEN", token: r.stdout.trim() };
  throw new Err(
    `GitLab token required for GPR. Set GITLAB_TOKEN, CI_JOB_TOKEN, or glab auth login --host ${host}.`,
  );
}

export async function fetchWithSafeRedirects(url, o) {
  const { headers = {}, label, timeoutMs = DOWNLOAD_TIMEOUT_MS, maxRedirects = 5, Err = Error } = o;
  let [curUrl, curHdr] = [url, { ...headers }];
  for (let n = 0; ; n += 1) {
    let res;
    try {
      res = await fetch(curUrl, {
        headers: curHdr,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Err(`Network request failed for ${label}: ${errMsg(e)}`, { cause: e });
    }
    if (!REDIRECTS.has(res.status)) {
      if (!res.ok)
        throw new Err(
          `Download failed for ${label}: HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`,
        );
      return res;
    }
    const loc = res.headers.get("location");
    failIf(!loc, `Download failed for ${label}: HTTP ${res.status} without Location.`, Err);
    failIf(n >= maxRedirects, `Download failed for ${label}: too many redirects.`, Err);
    const nextUrl = new URL(loc, curUrl).href;
    if (new URL(curUrl).origin !== new URL(nextUrl).origin)
      curHdr = Object.fromEntries(
        Object.entries(curHdr).filter(([k]) => !SENSITIVE.has(k.toLowerCase())),
      );
    await res.body?.cancel().catch(() => {});
    curUrl = nextUrl;
  }
}

export async function fetchBytes(url, headers, label, Err = Error) {
  const res = await fetchWithSafeRedirects(url, { headers, label, Err });
  try {
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Err(`Could not read download body for ${label}: ${errMsg(e)}`, { cause: e });
  }
}

export async function fetchGprBytes(o) {
  const api = o.apiUrl ?? DEFAULT_GITLAB_API_URL;
  const Err = o.Err ?? Error;
  const auth = resolveGitlabTokenHeader(o.env ?? Proc.env, api, Err);
  const url = buildGprFileUrl(api, o.projectPath, o.packageName, o.version, o.fileName);
  const hdrs = { [auth.headerName]: auth.token, Accept: "application/octet-stream" };
  return fetchBytes(url, hdrs, `GitLab GPR ${o.packageName}/${o.version}/${o.fileName}`, Err);
}

export async function fetchWithRetry(fetchFn, url, init, o) {
  const attempts = Math.max(1, Math.floor(o.maxAttempts) || 1);
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetchFn(url, init);
      if ((res.status === 429 || res.status >= 500) && i < attempts) {
        await o.sleepFn(o.retryBaseDelayMs * 2 ** (i - 1));
        continue;
      }
      return res;
    } catch (e) {
      lastErr = e;
      if (i >= attempts) throw e;
      await o.sleepFn(o.retryBaseDelayMs * 2 ** (i - 1));
    }
  }
  throw lastErr;
}

export async function waitPoll(checkFn, { tries = 60, delayMs = 30_000, timeoutMsg }) {
  for (let i = 1; i <= tries; i += 1) {
    if (await checkFn()) return;
    if (i < tries) await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(timeoutMsg);
}

export function resolveBuildVersionFromRef(rawRef) {
  const ref = String(rawRef ?? "")
    .trim()
    .replace(/^refs\/tags\//, "");
  return (
    /^(?:sap-ade-)?v?(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)(?:[-+].*)?$/.exec(ref)?.[1] ??
    /^(?:sap-ade-)?v?(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(ref)?.[1] ??
    null
  );
}

export const parseUpstreamBaseVersion = (repoRoot = REPO_ROOT, fallback = "0.1.16") =>
  /SAP_ADE_BASE_TAG:\s*["']?v?(\d+\.\d+\.\d+)["']?/.exec(
    readTextOr(Path.join(repoRoot, ".gitlab-ci.yml"), ""),
  )?.[1] ?? fallback;

export const formatReleaseTag = (version, upstreamVersion) =>
  `sap-ade-v${assertCleanVer(version, "release version")}-t3.${assertCleanVer(upstreamVersion, "upstream version")}`;
