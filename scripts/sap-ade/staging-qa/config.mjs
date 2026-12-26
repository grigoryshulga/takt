// CLI argument parsing, JSON config loading, and fail-closed safety checks for Layer B staging QA.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "../lib/releaseCommon.mjs";
const [FS, Path] = [NodeFS, NodePath];

export const PRODUCTION_SERVER_PORT = 3774;
export const DEFAULT_STAGING_PORT = 3775;
export const DEFAULT_CLIENT = "100";
export const DEFAULT_CLASS_NAME = "CL_ABAP_TYPEDESCR";
export const DEFAULT_TABLE_NAME = "T000";
export const DEFAULT_SEARCH_QUERY = "CL_ABAP_TYPEDESCR";
export const DEFAULT_OUT_DIR = "/tmp/takt-qa-report";
export const VALID_THEMES = ["dark", "light"];
export const ALL_SCENARIOS = "B01 B02 B03 B04 B05 B06 B07 B08 B09".split(" ");
export const HELP_TEXT = `Usage: node scripts/sap-ade/run-staging-qa.mjs [--port <n>] [--themes dark,light] [--scenarios all|B01..B09] [--class <name>] [--table <name>] [--table-secondary <name>] [--search-query <q>] [--client <mandt>] [--profile <id|label>] [--source-home <dir>] [--base-dir <dir>] [--config <json>] [--out <dir>] [--dry-run]\n`;

const BLOCKED_PORTS = new Set(
  "0 1 7 9 11 13 15 17 19 20 21 22 23 25 37 42 43 53 69 77 79 87 95 101 102 103 104 109 110 111 113 115 117 119 123 135 137 139 143 161 179 389 427 465 512 513 514 515 526 530 531 532 540 548 554 556 563 587 601 636 989 990 993 995 1719 1720 1723 2049 3659 4045 4190 5060 5061 6000 6566 6665 6666 6667 6668 6669 6679 6697 10080"
    .split(" ")
    .map(Number),
);
const CFG_MAP = [
  ["port"],
  ["themes"],
  ["scenarios"],
  ["className", "class"],
  ["tableName", "table"],
  ["tableSecondary", "table-secondary"],
  ["searchQuery", "search-query"],
  ["client"],
  ["profile"],
  ["sourceHome", "source-home"],
  ["baseDir", "base-dir"],
  ["outDir", "out"],
  ["forbiddenDomains"],
];
const CFG_KEYS = new Set(CFG_MAP.flat());

export class StagingQaConfigError extends Error {
  constructor(message, code = "CONFIG_ERROR") {
    super(message);
    this.name = "StagingQaConfigError";
    this.code = code;
  }
}
const fail = (c, m, code) => {
  if (c) throw new StagingQaConfigError(m, code);
};

export function expandHomeDir(raw, home = NodeOS.homedir()) {
  if (typeof raw !== "string") return "";
  const t = raw.trim();
  if (t === "~") return home;
  return t.startsWith("~/") || t.startsWith("~\\") ? Path.join(home, t.slice(2)) : t;
}

export function resolvePathWithSymlinks(target) {
  const abs = Path.resolve(target);
  try {
    return FS.realpathSync(abs);
  } catch {
    const suf = [];
    for (let cur = abs; ;) {
      const p = Path.dirname(cur);
      if (p === cur) return abs;
      suf.unshift(Path.basename(cur));
      cur = p;
      try {
        return Path.join(FS.realpathSync(cur), ...suf);
      } catch {}
    }
  }
}

export function isPathEqualOrNested(candidate, base) {
  const rel = Path.relative(resolvePathWithSymlinks(base), resolvePathWithSymlinks(candidate));
  return rel === "" || (!rel.startsWith("..") && !Path.isAbsolute(rel));
}

export function assertIsolatedBaseDir(baseDir, sourceHome) {
  fail(!baseDir || !sourceHome, "Both --base-dir and --source-home required.", "INVALID_PATH");
  const inside = isPathEqualOrNested(baseDir, sourceHome);
  fail(inside, `Fail-closed: --base-dir overlaps --source-home.`, "BASE_DIR_INSIDE_SOURCE_HOME");
  const wraps = isPathEqualOrNested(sourceHome, baseDir);
  fail(wraps, `Fail-closed: --source-home inside --base-dir.`, "SOURCE_HOME_INSIDE_BASE_DIR");
}

export function validatePort(raw) {
  const port = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  fail(
    !Number.isInteger(port) || String(port) !== String(raw).trim(),
    `Invalid --port "${raw}".`,
    "INVALID_PORT",
  );
  fail(
    port === PRODUCTION_SERVER_PORT,
    `Port ${PRODUCTION_SERVER_PORT} forbidden.`,
    "FORBIDDEN_PRODUCTION_PORT",
  );
  fail(port < 1024 || port > 65535, `Invalid --port ${port}.`, "INVALID_PORT");
  fail(BLOCKED_PORTS.has(port), `Port ${port} is browser-blocked.`, "BROWSER_BLOCKED_PORT");
  return port;
}

function parseList(raw, allowed, { upper = false, allowAll = false, code, label }) {
  const arr = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  const norm = (x) => (upper ? String(x).trim().toUpperCase() : String(x).trim().toLowerCase());
  const list = arr.map(norm).filter(Boolean);
  fail(!list.length, `${label} cannot be empty.`, code);
  if (allowAll && list.includes("ALL")) return [...allowed];
  const out = [];
  for (const x of list) {
    fail(!allowed.includes(x), `Invalid ${label} "${x}".`, code);
    if (!out.includes(x)) out.push(x);
  }
  return out;
}

export const parseThemes = (raw) =>
  parseList(raw, VALID_THEMES, { code: "INVALID_THEMES", label: "theme" });
export const parseScenarios = (raw) => {
  if (raw == null) return [...ALL_SCENARIOS];
  return parseList(raw, ALL_SCENARIOS, {
    upper: true,
    allowAll: true,
    code: "INVALID_SCENARIOS",
    label: "scenario",
  });
};
export function validateClient(raw) {
  const v = String(raw ?? "").trim();
  fail(!/^\d{3}$/.test(v), `Invalid --client "${raw}".`, "INVALID_CLIENT");
  return v;
}

const VF =
  "port themes scenarios className=class tableName=table table-secondary search-query client profile source-home base-dir configPath=config outDir=out";
export const parseRawCliArgs = (argv = []) =>
  RC.parseFlags(argv, {
    boolFlags: "help=help,h dry-run",
    valueFlags: VF,
    Err: StagingQaConfigError,
  });

export function loadJsonConfigFile(configPath, { cwd = NodeProcess.cwd() } = {}) {
  const resolved = Path.resolve(cwd, expandHomeDir(configPath));
  let d;
  try {
    d = JSON.parse(FS.readFileSync(resolved, "utf8"));
  } catch (e) {
    const code = e instanceof SyntaxError ? "CONFIG_FILE_INVALID_JSON" : "CONFIG_FILE_UNREADABLE";
    throw new StagingQaConfigError(`Bad --config "${resolved}": ${RC.errMsg(e)}`, code);
  }
  fail(
    !RC.isRecord(d),
    `--config "${resolved}" must be a JSON object.`,
    "CONFIG_FILE_INVALID_SHAPE",
  );
  for (const k of Object.keys(d))
    fail(!CFG_KEYS.has(k), `Unknown key "${k}" in config.`, "CONFIG_FILE_UNKNOWN_KEY");
  const values = {};
  for (const [k, alt] of CFG_MAP) values[k] = d[k] ?? (alt ? d[alt] : undefined);
  if (Array.isArray(d.forbiddenDomains))
    values.forbiddenDomains = d.forbiddenDomains.map((x) => String(x).trim()).filter(Boolean);
  return { resolvedPath: resolved, values };
}

export function resolveStagingQaConfig(
  argv = [],
  { cwd = NodeProcess.cwd(), homeDir = NodeOS.homedir() } = {},
) {
  const cli = parseRawCliArgs(argv);
  if (cli.help) return { help: true };
  const loaded = cli.configPath !== undefined ? loadJsonConfigFile(cli.configPath, { cwd }) : null;
  const fc = loaded?.values ?? {};
  const pick = (k, fb) => (cli[k] !== undefined ? cli[k] : fc[k] !== undefined ? fc[k] : fb);
  const reqId = (v, flag) => {
    const s = String(v ?? "").trim();
    fail(!s, `${flag} must be non-empty.`, "INVALID_OPTION");
    return s;
  };
  const [rawSec, rawProf, rawBase] = [
    pick("tableSecondary", ""),
    pick("profile", ""),
    pick("baseDir", null),
  ];
  const defHome = Path.join(homeDir, ".t3-sap-ade");
  const sourceHome = Path.resolve(cwd, expandHomeDir(pick("sourceHome", defHome), homeDir));
  const baseDir =
    typeof rawBase === "string" && rawBase.trim()
      ? Path.resolve(cwd, expandHomeDir(rawBase, homeDir))
      : null;
  if (baseDir !== null) assertIsolatedBaseDir(baseDir, sourceHome);
  const a = {
    help: false,
    dryRun: Boolean(cli.dryRun),
    configFile: loaded?.resolvedPath ?? null,
    port: validatePort(pick("port", DEFAULT_STAGING_PORT)),
    themes: parseThemes(pick("themes", VALID_THEMES)),
    scenarios: parseScenarios(pick("scenarios", "all")),
    className: reqId(pick("className", DEFAULT_CLASS_NAME), "--class").toUpperCase(),
    tableName: reqId(pick("tableName", DEFAULT_TABLE_NAME), "--table").toUpperCase(),
    tableSecondary:
      typeof rawSec === "string" && rawSec.trim() ? rawSec.trim().toUpperCase() : null,
    searchQuery: reqId(pick("searchQuery", DEFAULT_SEARCH_QUERY), "--search-query"),
    client: validateClient(pick("client", DEFAULT_CLIENT)),
    profile: typeof rawProf === "string" && rawProf.trim() ? rawProf.trim() : null,
    sourceHome,
    baseDir,
    outDir: Path.resolve(cwd, expandHomeDir(pick("outDir", DEFAULT_OUT_DIR), homeDir)),
    forbiddenDomains: fc.forbiddenDomains ?? [],
  };
  return a;
}

const probeBind = (port, host) =>
  new Promise((resolve) => {
    const s = NodeNet.createServer();
    s.unref();
    s.once("error", (e) => resolve(!(e?.code === "EADDRNOTAVAIL" || e?.code === "EAFNOSUPPORT")));
    s.once("listening", () => s.close(() => resolve(false)));
    s.listen({ port, host, exclusive: true });
  });

export const isPortOccupied = async (port) =>
  (await probeBind(port, "127.0.0.1")) || (await probeBind(port, "::1"));
export async function assertPortAvailable(port) {
  validatePort(port);
  fail(await isPortOccupied(port), `Fail-closed: port ${port} already in use.`, "PORT_OCCUPIED");
}

export async function reserveFreeLoopbackPort(excluded = new Set()) {
  for (let i = 0; i < 40; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const s = NodeNet.createServer();
      s.unref();
      s.once("error", reject);
      s.listen({ port: 0, host: "127.0.0.1", exclusive: true }, () => {
        const a = s.address();
        s.close(() => resolve(typeof a === "object" && a ? a.port : 0));
      });
    });
    const ok =
      port >= 1024 &&
      port !== PRODUCTION_SERVER_PORT &&
      !BLOCKED_PORTS.has(port) &&
      !excluded.has(port);
    if (ok && !(await isPortOccupied(port))) return port;
  }
  throw new StagingQaConfigError("Unable to reserve free loopback port.", "NO_FREE_PORT");
}
