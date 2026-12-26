// Isolation helpers: sidecar verification, git/vp checks, SQLite backup & DEV-only pruning, secrets & temp home.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import {
  SORTED_TARGETS,
  targetSpec,
} from "../../../packages/sap-ade-core/scripts/sidecar-release-lib.mjs";
import * as RC from "../lib/releaseCommon.mjs";
import { assertIsolatedBaseDir } from "./config.mjs";
const [Crypto, FS, Path, Proc] = [NodeCrypto, NodeFS, NodePath, NodeProcess];

const SEMVER_RE = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z0-9.-]+)?)\b/;
const NON_DEV_RE = /:(?:TEST|PRD|QAS):/i;
const REAL_PROVIDERS = "codex claudeAgent cursor muse pi opencode antigravity".split(" ");

export class StagingQaIsolationError extends Error {
  constructor(message, code = "ISOLATION_ERROR") {
    super(message);
    this.name = "StagingQaIsolationError";
    this.code = code;
  }
}
const fail = (c, m, code) => {
  if (c) throw new StagingQaIsolationError(m, code);
};
const chmodQ = (p, mode) => {
  try {
    FS.chmodSync(p, mode);
  } catch {}
};
const withDb = (p, readOnly, fn) => {
  const db = readOnly
    ? new NodeSqlite.DatabaseSync(p, { readOnly: true })
    : new NodeSqlite.DatabaseSync(p);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {}
  }
};
const normClient = (v) => (v == null ? "" : String(v).trim());
const extractHost = (u) => {
  try {
    return typeof u === "string" && u.trim()
      ? new URL(u.trim()).hostname.toLowerCase() || null
      : null;
  } catch {
    return null;
  }
};

export function resolveWorkspaceVpBinary(repoRoot, platform = Proc.platform) {
  const binDir = Path.join(repoRoot, "node_modules/.bin");
  for (const name of platform === "win32" ? ["vp.cmd", "vp.exe", "vp"] : ["vp"]) {
    const p = Path.join(binDir, name);
    try {
      if (FS.statSync(p).isFile()) {
        if (platform !== "win32") FS.accessSync(p, FS.constants.X_OK);
        return p;
      }
    } catch {}
  }
  throw new StagingQaIsolationError(`Fail-closed: vp not found in ${binDir}.`, "MISSING_VP_BINARY");
}

export function getGitStatusPorcelain(repoRoot) {
  const r = RC.spawnUtf8("git", ["status", "--porcelain"], { cwd: repoRoot });
  fail(
    r.error || r.status !== 0,
    `git status failed: ${r.error?.message ?? r.stderr ?? ""}`,
    "GIT_STATUS_FAILED",
  );
  return (r.stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
}
export function assertGitWorkingTreeClean(repoRoot, phase = "pre-run") {
  const dirty = getGitStatusPorcelain(repoRoot);
  fail(dirty.length > 0, `Fail-closed (${phase}): dirty tree (${dirty.length})`, "GIT_DIRTY");
  return { clean: true, dirtyCount: 0 };
}
export function getGitHeadCommit(repoRoot) {
  const r = RC.spawnUtf8("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  return !r.error && r.status === 0 && r.stdout.trim() ? r.stdout.trim() : "unknown";
}
export function readCorePackageVersion(repoRoot) {
  const pkgPath = Path.join(repoRoot, "packages/sap-ade-core/package.json");
  let pkg;
  try {
    pkg = JSON.parse(FS.readFileSync(pkgPath, "utf8"));
  } catch (e) {
    throw new StagingQaIsolationError(
      `Cannot read ${pkgPath}: ${RC.errMsg(e)}`,
      "CORE_PACKAGE_INVALID",
    );
  }
  const version = typeof pkg?.version === "string" ? pkg.version.trim() : "";
  fail(
    !version || !SEMVER_RE.test(version),
    `Invalid @sap-ade/core version in ${pkgPath}: "${version}".`,
    "CORE_PACKAGE_INVALID",
  );
  return version;
}
export function readRepoPackageVersion(repoRoot) {
  try {
    const v = JSON.parse(RC.readTextOr(Path.join(repoRoot, "package.json"), "{}")).version;
    if (typeof v === "string" && v.trim()) return v.trim();
  } catch {}
  try {
    return readCorePackageVersion(repoRoot);
  } catch {
    return "0.0.0";
  }
}
export const parseSidecarVersionOutput = (out) =>
  typeof out === "string" ? (out.trim().match(SEMVER_RE)?.[1] ?? null) : null;

export function verifySidecarBinary(o = {}) {
  const {
    repoRoot,
    platform = Proc.platform,
    arch = Proc.arch,
    materialize = true,
    env = Proc.env,
  } = o;
  const target = `${platform}-${arch}`;
  fail(
    !SORTED_TARGETS.includes(target),
    `Unsupported sidecar target "${target}". Supports: ${SORTED_TARGETS.join(", ")}.`,
    "SIDECAR_UNSUPPORTED_TARGET",
  );
  const expectedVersion = readCorePackageVersion(repoRoot);
  const spec = targetSpec(target);
  const binaryPath = Path.join(repoRoot, "packages/sap-ade-core/bin", ...spec.relPath.split("/"));
  const ensureScript = Path.join(repoRoot, "scripts/sap-ade/ensure-sidecar.mjs");
  if (materialize && FS.existsSync(ensureScript)) {
    const r = RC.spawnUtf8(Proc.execPath, [ensureScript, "--target", target, "--json"], {
      cwd: repoRoot,
      env,
      timeout: 180_000,
    });
    fail(
      r.error || r.status !== 0,
      `ensure-sidecar failed: ${(r.stderr || r.stdout || "").slice(-500)}`,
      "SIDECAR_ENSURE_FAILED",
    );
  }
  let st;
  try {
    st = FS.statSync(binaryPath);
  } catch {
    st = undefined;
  }
  fail(
    !st || !st.isFile() || st.size === 0,
    `Sidecar binary missing or empty at ${binaryPath}.`,
    "SIDECAR_MISSING",
  );
  const vr = RC.spawnUtf8(binaryPath, ["--version"], { cwd: repoRoot, timeout: 15_000 });
  fail(
    vr.error || vr.status !== 0,
    `Sidecar --version failed: ${vr.error?.message ?? vr.stderr ?? ""}`,
    "SIDECAR_VERSION_FAILED",
  );
  const actualVersion = parseSidecarVersionOutput(`${vr.stdout ?? ""}\n${vr.stderr ?? ""}`);
  fail(
    actualVersion !== expectedVersion,
    `Sidecar "${actualVersion}" != @sap-ade/core "${expectedVersion}".`,
    "SIDECAR_VERSION_MISMATCH",
  );
  return {
    target,
    binaryPath,
    expectedVersion,
    actualVersion,
    sha256: RC.hashFileSha256(binaryPath),
    size: st.size,
  };
}

export function backupSqliteDatabase(sourceDbPath, targetDbPath) {
  fail(
    !FS.existsSync(sourceDbPath),
    `Fail-closed: missing ${sourceDbPath}.`,
    "SOURCE_SQLITE_MISSING",
  );
  FS.mkdirSync(Path.dirname(targetDbPath), { recursive: true, mode: 0o700 });
  for (const s of ["", "-wal", "-shm"]) FS.rmSync(`${targetDbPath}${s}`, { force: true });
  try {
    const esc = targetDbPath.replaceAll("'", "''");
    withDb(sourceDbPath, true, (db) => db.exec(`VACUUM INTO '${esc}'`));
  } catch (e) {
    throw new StagingQaIsolationError(
      `SQLite backup failed: ${RC.errMsg(e)}`,
      "SQLITE_BACKUP_FAILED",
    );
  }
  chmodQ(targetDbPath, 0o600);
  return { method: "node-sqlite-vacuum-into", targetDbPath };
}

const visitBuckets = (db, onBucket) => {
  const sel = db.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
  const sRow = sel.get("sap-settings");
  if (typeof sRow?.value_json === "string") {
    const parsed = JSON.parse(sRow.value_json);
    if (RC.isRecord(parsed) && parsed.profiles !== undefined)
      onBucket("sap-settings", parsed.profiles, parsed);
  }
  const leg = sel.get("sap-profiles-v1");
  if (typeof leg?.value_json === "string")
    onBucket("sap-profiles-v1", JSON.parse(leg.value_json), null);
};

function sanitizeCollection(raw, targetClient, selector) {
  const isArr = Array.isArray(raw);
  const toEntry = ([id, v]) => (RC.isRecord(v) ? { ...v, id: v.id ?? id } : v);
  const entries = isArr ? raw : RC.isRecord(raw) ? Object.entries(raw).map(toEntry) : [];
  const [kept, removedIds, removedEnvs, credKeys, hosts] = [[], [], [], new Set(), new Set()];
  const sel = selector?.trim().toLowerCase() || null;
  for (const p of entries) {
    const id = RC.isRecord(p) && typeof p.id === "string" ? p.id : null;
    const envs = RC.isRecord(p) && RC.isRecord(p.environments) ? p.environments : null;
    const dev = envs && RC.isRecord(envs.DEV) ? envs.DEV : null;
    const client = RC.isRecord(p) ? normClient(dev ? (dev.client ?? p.client) : p.client) : "";
    const expEnv = typeof p?.defaultEnv === "string" ? p.defaultEnv.trim().toUpperCase() : "";
    const match = !sel || p?.id?.toLowerCase?.() === sel || p?.label?.toLowerCase?.() === sel;
    if (
      !RC.isRecord(p) ||
      client !== targetClient ||
      dev?.enabled === false ||
      (!dev && expEnv && expEnv !== "DEV") ||
      !match
    ) {
      if (id) removedIds.push(id);
      continue;
    }
    if (envs) removedEnvs.push(...Object.keys(envs).filter((k) => k.toUpperCase() !== "DEV"));
    const cleanDev = dev ? { ...dev, env: "DEV", client: targetClient, enabled: true } : undefined;
    const san = { ...p, client: targetClient, defaultEnv: "DEV" };
    if (cleanDev) {
      if (cleanDev.baseUrl?.trim?.()) san.baseUrl = cleanDev.baseUrl;
      if (cleanDev.system?.trim?.()) san.system = cleanDev.system;
      san.environments = { DEV: cleanDev };
    }
    kept.push(san);
    for (const k of [san.credentialKey, cleanDev?.credentialKey])
      if (typeof k === "string" && k.trim()) credKeys.add(k.trim());
    for (const u of [san.baseUrl, cleanDev?.baseUrl]) {
      const h = extractHost(u);
      if (h) hosts.add(h);
    }
  }
  const score = (p) =>
    (p.verification === "verified" || p.environments?.DEV?.verification === "verified" ? 2 : 0) +
    (p.credentialKey?.trim?.() || p.environments?.DEV?.credentialKey?.trim?.() ? 1 : 0);
  kept.sort((a, b) => score(b) - score(a));
  const output = isArr
    ? kept
    : Object.fromEntries(kept.map((item, i) => [item.id ?? `profile-${i}`, item]));
  return { output, kept, removedIds, removedEnvs, credKeys, hosts };
}

export function sanitizeSapStateSqlite(
  dbPath,
  { targetClient = "100", profileSelector = null } = {},
) {
  return withDb(dbPath, false, (db) => {
    const hasTbl = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sap_ade_kv'")
      .get();
    fail(
      !hasTbl,
      `Fail-closed: SQLite at ${dbPath} missing "sap_ade_kv".`,
      "SQLITE_SCHEMA_INVALID",
    );
    const upd = db.prepare("UPDATE sap_ade_kv SET value_json = ?, updated_at = ? WHERE key = ?");
    const del = db.prepare("DELETE FROM sap_ade_kv WHERE key = ?");
    const [keptProfiles, keptIds, removedIds, removedEnvs] = [[], new Set(), new Set(), []];
    const [credKeys, hosts] = [new Set(), new Set()];
    visitBuckets(db, (key, col, parent) => {
      const s = sanitizeCollection(col, targetClient, profileSelector);
      for (const p of s.kept) {
        if (!keptIds.has(p.id))
          keptProfiles.push({ id: p.id, label: p.label ?? p.id, client: p.client });
        if (typeof p.id === "string") keptIds.add(p.id);
      }
      s.removedIds.forEach((id) => removedIds.add(id));
      removedEnvs.push(...s.removedEnvs);
      s.credKeys.forEach((k) => credKeys.add(k));
      s.hosts.forEach((h) => hosts.add(h));
      let val = s.output;
      if (parent) {
        val = { ...parent, profiles: s.output };
        if (typeof parent.defaultProfileId === "string" && removedIds.has(parent.defaultProfileId))
          val.defaultProfileId = s.kept[0]?.id ?? null;
      }
      upd.run(JSON.stringify(val), Date.now(), key);
    });
    let removedCacheKeys = 0;
    for (const row of db.prepare("SELECT key FROM sap_ade_kv ORDER BY key ASC").all()) {
      const key = String(row.key);
      const prId = key.startsWith("sap-pr-profile-v1-") ? key.slice(18) : null;
      const stalePr =
        prId !== null && (removedIds.has(prId) || (keptIds.size > 0 && !keptIds.has(prId)));
      if (NON_DEV_RE.test(key) || stalePr) {
        del.run(key);
        removedCacheKeys += 1;
      }
    }
    fail(
      !keptProfiles.length,
      `Fail-closed: no DEV (${targetClient}) profile in ${dbPath}.`,
      "NO_DEV_PROFILE",
    );
    const removedEnvNames = [...new Set(removedEnvs)];
    return {
      keptProfiles,
      removedProfileIds: [...removedIds],
      removedEnvCount: removedEnvs.length,
      removedEnvNames,
      removedCacheKeys,
      credentialKeys: [...credKeys],
      hostnames: [...hosts],
    };
  });
}

export function verifyDevOnlySqlite(dbPath, targetClient = "100") {
  return withDb(dbPath, true, (db) => {
    const violations = [];
    let devProfileCount = 0;
    visitBuckets(db, (src, col) => {
      const items = Array.isArray(col) ? col : RC.isRecord(col) ? Object.values(col) : [];
      for (const p of items) {
        if (!RC.isRecord(p)) continue;
        if (normClient(p.client) !== targetClient)
          violations.push(`${src}: "${p.id}" client mismatch`);
        if (typeof p.defaultEnv === "string" && p.defaultEnv.toUpperCase() !== "DEV")
          violations.push(`${src}: "${p.id}" defaultEnv="${p.defaultEnv}"`);
        if (RC.isRecord(p.environments)) {
          for (const [ek, ev] of Object.entries(p.environments)) {
            if (ek.toUpperCase() !== "DEV") violations.push(`${src}: "${p.id}" has env "${ek}"`);
            else if (RC.isRecord(ev) && normClient(ev.client) !== targetClient)
              violations.push(`${src}: "${p.id}" DEV client mismatch`);
          }
        }
        devProfileCount += 1;
      }
    });
    for (const r of db.prepare("SELECT key FROM sap_ade_kv").all())
      if (NON_DEV_RE.test(String(r.key))) violations.push(`non-DEV cache key "${r.key}"`);
    if (!devProfileCount) violations.push("No DEV profiles remain.");
    return { ok: !violations.length, devProfileCount, violations };
  });
}

export function backupAndSanitizeSqlite(sourceDbPath, targetDbPath, o = {}) {
  const { targetClient = "100", profileSelector = null } = o;
  const backup = backupSqliteDatabase(sourceDbPath, targetDbPath);
  const sanitized = sanitizeSapStateSqlite(targetDbPath, { targetClient, profileSelector });
  const verification = verifyDevOnlySqlite(targetDbPath, targetClient);
  fail(
    !verification.ok,
    `SQLite DEV-only failed: ${verification.violations.join("; ")}`,
    "SQLITE_VERIFICATION_FAILED",
  );
  return { backup, sanitized, verification };
}

export const sapAdeSecretFilename = (k) =>
  `sap-ade.${Crypto.createHash("sha256").update(k).digest("hex")}.bin`;

export function copyRequiredSecrets({ sourceSecretsDir, targetSecretsDir, credentialKeys }) {
  FS.mkdirSync(targetSecretsDir, { recursive: true, mode: 0o700 });
  chmodQ(targetSecretsDir, 0o700);
  const copied = { primary: 0, referenced: 0 };
  if (!FS.existsSync(sourceSecretsDir)) return copied;
  const refs = new Set();
  const addRef = (v) => {
    if (typeof v !== "string" || !v.startsWith("t3-secret:")) return;
    const n = v.slice(10).trim();
    if (n && !/[/\\\0]/.test(n) && n !== "." && n !== "..") refs.add(`${n}.bin`);
  };
  for (const key of credentialKeys) {
    const f = sapAdeSecretFilename(key);
    const src = Path.join(sourceSecretsDir, f);
    if (!FS.existsSync(src)) continue;
    const bytes = FS.readFileSync(src);
    FS.writeFileSync(Path.join(targetSecretsDir, f), bytes, { mode: 0o600 });
    copied.primary += 1;
    const txt = bytes.toString("utf8").trim();
    addRef(txt);
    if (txt.startsWith("{")) {
      try {
        const o = JSON.parse(txt);
        if (RC.isRecord(o)) [o.password, o.secret, o.user].forEach(addRef);
      } catch {}
    }
  }
  for (const rf of refs) {
    const src = Path.join(sourceSecretsDir, rf);
    if (!FS.existsSync(src)) continue;
    const dst = Path.join(targetSecretsDir, rf);
    FS.copyFileSync(src, dst);
    chmodQ(dst, 0o600);
    copied.referenced += 1;
  }
  return copied;
}

export function prepareIsolatedStagingHome(o) {
  const { sourceHome, explicitBaseDir = null, targetClient = "100", profileSelector = null } = o;
  fail(
    !FS.existsSync(sourceHome),
    `Fail-closed: --source-home missing: ${sourceHome}`,
    "SOURCE_HOME_MISSING",
  );
  const baseDir =
    explicitBaseDir !== null
      ? Path.resolve(explicitBaseDir)
      : FS.mkdtempSync(Path.join(NodeOS.tmpdir(), "takt-staging-qa-"));
  assertIsolatedBaseDir(baseDir, sourceHome);
  try {
    const targetUserdata = Path.join(baseDir, "userdata");
    const targetSapDir = Path.join(targetUserdata, "sap-ade");
    const targetSecretsDir = Path.join(targetUserdata, "secrets");
    FS.mkdirSync(targetSapDir, { recursive: true, mode: 0o700 });
    FS.mkdirSync(targetSecretsDir, { recursive: true, mode: 0o700 });
    const sourceSapDir = Path.join(sourceHome, "userdata/sap-ade");
    const targetDbPath = Path.join(targetSapDir, "state.sqlite");
    const res = backupAndSanitizeSqlite(Path.join(sourceSapDir, "state.sqlite"), targetDbPath, {
      targetClient,
      profileSelector,
    });
    const { backup, sanitized, verification } = res;
    const copiedConfigFiles = [];
    for (const fn of ["settings.json", "project-settings.json"]) {
      const src = Path.join(sourceSapDir, fn);
      if (!FS.existsSync(src)) continue;
      const dst = Path.join(targetSapDir, fn);
      let wrote = false;
      if (fn === "settings.json") {
        try {
          const obj = JSON.parse(FS.readFileSync(src, "utf8"));
          if (RC.isRecord(obj)) {
            FS.writeFileSync(dst, `${JSON.stringify({ ...obj, executable: "" }, null, 2)}\n`, {
              mode: 0o600,
            });
            wrote = true;
          }
        } catch {}
      }
      if (!wrote) FS.copyFileSync(src, dst);
      chmodQ(dst, 0o600);
      copiedConfigFiles.push(fn);
    }
    const secArgs = {
      sourceSecretsDir: Path.join(sourceHome, "userdata/secrets"),
      targetSecretsDir,
      credentialKeys: sanitized.credentialKeys,
    };
    const secretsCopied = copyRequiredSecrets(secArgs);
    const writeJ = (p, d) =>
      FS.writeFileSync(p, `${JSON.stringify(d, null, 2)}\n`, { mode: 0o600 });
    const providerInstances = Object.fromEntries(
      REAL_PROVIDERS.map((d) => [d, { driver: d, enabled: false }]),
    );
    writeJ(Path.join(targetUserdata, "settings.json"), {
      defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
      providerInstances,
    });
    writeJ(Path.join(targetUserdata, "client-settings.json"), {
      onboardingCompletedAt: new Date().toISOString(),
    });
    const authToken = Crypto.randomBytes(32).toString("hex");
    FS.writeFileSync(Path.join(baseDir, "browser-dev-token"), authToken, { mode: 0o600 });
    const stagingWorkspaceDir = Path.join(baseDir, "workspaces/takt-staging-qa-project");
    FS.mkdirSync(stagingWorkspaceDir, { recursive: true });
    FS.writeFileSync(
      Path.join(stagingWorkspaceDir, "README.md"),
      "# Takt Layer B Staging QA\n",
      "utf8",
    );
    const steps = [
      ["init", "--quiet", "--initial-branch=main"],
      ["add", "README.md"],
      [
        "-c",
        "user.name=Takt QA",
        "-c",
        "user.email=qa@example.invalid",
        "commit",
        "--quiet",
        "-m",
        "Init",
      ],
    ];
    for (const args of steps) {
      const r = RC.spawnUtf8("git", args, { cwd: stagingWorkspaceDir });
      fail(
        r.error || r.status !== 0,
        `Staging git failed: ${r.stderr}`,
        "STAGING_WORKSPACE_INIT_FAILED",
      );
    }
    const meta = { baseDir, targetUserdata, targetDbPath, stagingWorkspaceDir, authToken };
    return {
      ...meta,
      backupMethod: backup.method,
      copiedConfigFiles,
      secretsCopied,
      sanitized,
      verification,
    };
  } catch (e) {
    if (explicitBaseDir === null) FS.rmSync(baseDir, { recursive: true, force: true });
    else
      for (const sub of ["userdata", "workspaces", "browser-dev-token"])
        FS.rmSync(Path.join(baseDir, sub), { recursive: true, force: true });
    throw e;
  }
}
