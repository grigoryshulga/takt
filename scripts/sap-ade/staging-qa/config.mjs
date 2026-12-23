// CLI argument parsing, JSON config loading, and fail-closed safety validation for Layer B staging QA.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

export const PRODUCTION_SERVER_PORT = 3774;
export const DEFAULT_STAGING_PORT = 3775;
export const DEFAULT_CLIENT = "100";
export const DEFAULT_CLASS_NAME = "CL_ABAP_TYPEDESCR";
export const DEFAULT_TABLE_NAME = "T000";
export const DEFAULT_SEARCH_QUERY = "CL_ABAP_TYPEDESCR";
export const DEFAULT_OUT_DIR = "/tmp/takt-qa-report";

export const VALID_THEMES = ["dark", "light"];
export const ALL_SCENARIOS = ["B01", "B02", "B03", "B04", "B05", "B06", "B07", "B08", "B09"];

// Mirror of browser fetch-blocked ports (https://fetch.spec.whatwg.org/#port-blocking).
const BROWSER_BLOCKED_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

export class StagingQaConfigError extends Error {
  constructor(message, code = "CONFIG_ERROR") {
    super(message);
    this.name = "StagingQaConfigError";
    this.code = code;
  }
}

export const HELP_TEXT = `Layer B Staging QA runner for Takt (SAP ADE) against live read-only SAP DEV.

Usage:
  node scripts/sap-ade/run-staging-qa.mjs [options]

Options:
  --port <number>            Staging server port (default: ${DEFAULT_STAGING_PORT}; ${PRODUCTION_SERVER_PORT} is forbidden).
  --themes <csv>             Themes to run: dark,light (default: dark,light).
  --scenarios <csv>          "all" or comma-separated subset of ${ALL_SCENARIOS.join(",")}.
  --class <name>             Reference ABAP class (default: ${DEFAULT_CLASS_NAME}).
  --table <name>             Primary SE16 reference table (default: ${DEFAULT_TABLE_NAME}).
  --table-secondary <name>   Optional secondary SE16 table (for example VTTK).
  --search-query <query>     Reference repository search query (default: ${DEFAULT_SEARCH_QUERY}).
  --client <mandt>           Allowed DEV SAP client (default: ${DEFAULT_CLIENT}).
  --profile <id-or-label>    Optional DEV profile selector (id or label).
  --source-home <dir>        Source Takt home directory (default: ~/.t3-sap-ade, read-only).
  --base-dir <dir>           Isolated temp home directory (must not overlap --source-home).
  --config <json>            Optional JSON config file (CLI flags override file values).
  --out <dir>                Output report & screenshots directory (default: ${DEFAULT_OUT_DIR}).
  --dry-run                  Validate config, sidecar, and isolation plan as JSON without starting server/browser.
  --help, -h                 Show this help message.
`;

export function expandHomeDir(rawPath, homeDir = NodeOS.homedir()) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return NodePath.join(homeDir, trimmed.slice(2));
  }
  return trimmed;
}

export function resolvePathWithSymlinks(targetPath) {
  const resolved = NodePath.resolve(targetPath);
  try {
    return NodeFS.realpathSync(resolved);
  } catch {
    // Walk up until an existing parent is found so symlinked ancestors (e.g. /var -> /private/var) match.
    const suffixParts = [];
    let current = resolved;
    while (true) {
      const parent = NodePath.dirname(current);
      if (parent === current) return resolved;
      suffixParts.unshift(NodePath.basename(current));
      current = parent;
      try {
        return NodePath.join(NodeFS.realpathSync(current), ...suffixParts);
      } catch {
        // Keep climbing.
      }
    }
  }
}

export function isPathEqualOrNested(candidatePath, basePath) {
  const candidate = resolvePathWithSymlinks(candidatePath);
  const base = resolvePathWithSymlinks(basePath);
  const relative = NodePath.relative(base, candidate);
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

export function assertIsolatedBaseDir(baseDir, sourceHome) {
  if (!baseDir || !sourceHome) {
    throw new StagingQaConfigError(
      "Both --base-dir and --source-home must be non-empty paths.",
      "INVALID_PATH",
    );
  }
  if (isPathEqualOrNested(baseDir, sourceHome)) {
    throw new StagingQaConfigError(
      `Fail-closed: temporary --base-dir (${baseDir}) must not equal or be nested inside --source-home (${sourceHome}).`,
      "BASE_DIR_INSIDE_SOURCE_HOME",
    );
  }
  if (isPathEqualOrNested(sourceHome, baseDir)) {
    throw new StagingQaConfigError(
      `Fail-closed: --source-home (${sourceHome}) must not be nested inside temporary --base-dir (${baseDir}), because teardown removes --base-dir.`,
      "SOURCE_HOME_INSIDE_BASE_DIR",
    );
  }
}

export function validatePort(rawPort) {
  const port = typeof rawPort === "number" ? rawPort : Number.parseInt(String(rawPort), 10);
  if (!Number.isInteger(port) || String(port) !== String(rawPort).trim()) {
    throw new StagingQaConfigError(
      `Invalid --port "${String(rawPort)}". Expected an integer between 1024 and 65535.`,
      "INVALID_PORT",
    );
  }
  if (port === PRODUCTION_SERVER_PORT) {
    throw new StagingQaConfigError(
      `Fail-closed: port ${PRODUCTION_SERVER_PORT} is reserved for the production Takt server and is strictly forbidden for staging QA.`,
      "FORBIDDEN_PRODUCTION_PORT",
    );
  }
  if (port < 1024 || port > 65535) {
    throw new StagingQaConfigError(
      `Invalid --port ${port}. Expected an unprivileged port between 1024 and 65535.`,
      "INVALID_PORT",
    );
  }
  if (BROWSER_BLOCKED_PORTS.has(port)) {
    throw new StagingQaConfigError(
      `Invalid --port ${port}. Port is blocked by Chromium fetch restrictions.`,
      "BROWSER_BLOCKED_PORT",
    );
  }
  return port;
}

export function parseThemes(rawThemes) {
  const list = Array.isArray(rawThemes)
    ? rawThemes
    : String(rawThemes ?? "")
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0);
  if (list.length === 0) {
    throw new StagingQaConfigError(
      `--themes requires at least one theme (${VALID_THEMES.join(", ")}).`,
      "INVALID_THEMES",
    );
  }
  const unique = [];
  for (const item of list) {
    const normalized = String(item).trim().toLowerCase();
    if (!VALID_THEMES.includes(normalized)) {
      throw new StagingQaConfigError(
        `Invalid theme "${item}". Expected a comma-separated subset of: ${VALID_THEMES.join(", ")}.`,
        "INVALID_THEMES",
      );
    }
    if (!unique.includes(normalized)) {
      unique.push(normalized);
    }
  }
  return unique;
}

export function parseScenarios(rawScenarios) {
  if (rawScenarios === undefined || rawScenarios === null) {
    return [...ALL_SCENARIOS];
  }
  const items = Array.isArray(rawScenarios)
    ? rawScenarios
    : String(rawScenarios)
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
  if (items.length === 0) {
    throw new StagingQaConfigError(
      `--scenarios cannot be empty. Expected "all" or a subset of ${ALL_SCENARIOS.join(",")}.`,
      "INVALID_SCENARIOS",
    );
  }
  if (items.length === 1 && String(items[0]).toLowerCase() === "all") {
    return [...ALL_SCENARIOS];
  }
  const selected = [];
  for (const rawItem of items) {
    const normalized = String(rawItem).trim().toUpperCase();
    if (normalized === "ALL") {
      return [...ALL_SCENARIOS];
    }
    if (!ALL_SCENARIOS.includes(normalized)) {
      throw new StagingQaConfigError(
        `Unknown scenario "${rawItem}". Valid scenarios: all or ${ALL_SCENARIOS.join(",")}.`,
        "INVALID_SCENARIOS",
      );
    }
    if (!selected.includes(normalized)) {
      selected.push(normalized);
    }
  }
  return selected;
}

export function validateClient(rawClient) {
  const value = String(rawClient ?? "").trim();
  if (!/^\d{3}$/.test(value)) {
    throw new StagingQaConfigError(
      `Invalid --client "${rawClient}". Expected a 3-digit SAP client (e.g. "100").`,
      "INVALID_CLIENT",
    );
  }
  return value;
}

function validateNonEmptyIdentifier(rawValue, flagName) {
  const value = String(rawValue ?? "").trim();
  if (value.length === 0) {
    throw new StagingQaConfigError(`${flagName} must be a non-empty value.`, "INVALID_OPTION");
  }
  return value;
}

const VALUE_FLAGS = new Map([
  ["--port", "port"],
  ["--themes", "themes"],
  ["--scenarios", "scenarios"],
  ["--class", "className"],
  ["--table", "tableName"],
  ["--table-secondary", "tableSecondary"],
  ["--search-query", "searchQuery"],
  ["--client", "client"],
  ["--profile", "profile"],
  ["--source-home", "sourceHome"],
  ["--base-dir", "baseDir"],
  ["--config", "configPath"],
  ["--out", "outDir"],
]);

const CONFIG_KEYS = new Set([
  "port",
  "themes",
  "scenarios",
  "class",
  "className",
  "table",
  "tableName",
  "tableSecondary",
  "table-secondary",
  "searchQuery",
  "search-query",
  "client",
  "profile",
  "sourceHome",
  "source-home",
  "baseDir",
  "base-dir",
  "out",
  "outDir",
  "forbiddenDomains",
]);

export function parseRawCliArgs(argv = []) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      parsed.help = true;
      continue;
    }
    if (token === "--dry-run") {
      parsed.dryRun = true;
      continue;
    }
    if (!token.startsWith("-")) {
      throw new StagingQaConfigError(
        `Unexpected positional argument "${token}".`,
        "UNEXPECTED_ARG",
      );
    }
    const eqIndex = token.indexOf("=");
    const flag = eqIndex === -1 ? token : token.slice(0, eqIndex);
    const key = VALUE_FLAGS.get(flag);
    if (!key) {
      throw new StagingQaConfigError(`Unknown option "${token}".`, "UNKNOWN_OPTION");
    }
    let value;
    if (eqIndex === -1) {
      value = argv[i + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new StagingQaConfigError(`${flag} requires a value.`, "MISSING_VALUE");
      }
      i += 1;
    } else {
      value = token.slice(eqIndex + 1);
      if (value.length === 0) {
        throw new StagingQaConfigError(`${flag} requires a non-empty value.`, "MISSING_VALUE");
      }
    }
    parsed[key] = value;
  }
  return parsed;
}

export function loadJsonConfigFile(configPath, { cwd = NodeProcess.cwd() } = {}) {
  const resolved = NodePath.resolve(cwd, expandHomeDir(configPath));
  let rawText;
  try {
    rawText = NodeFS.readFileSync(resolved, "utf8");
  } catch (error) {
    throw new StagingQaConfigError(
      `Cannot read --config file "${resolved}": ${error instanceof Error ? error.message : String(error)}`,
      "CONFIG_FILE_UNREADABLE",
    );
  }
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (error) {
    throw new StagingQaConfigError(
      `Invalid JSON in --config file "${resolved}": ${error instanceof Error ? error.message : String(error)}`,
      "CONFIG_FILE_INVALID_JSON",
    );
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new StagingQaConfigError(
      `--config file "${resolved}" must contain a JSON object.`,
      "CONFIG_FILE_INVALID_SHAPE",
    );
  }
  for (const key of Object.keys(data)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new StagingQaConfigError(
        `Unknown key "${key}" in --config file "${resolved}".`,
        "CONFIG_FILE_UNKNOWN_KEY",
      );
    }
  }
  return {
    resolvedPath: resolved,
    values: {
      port: data.port,
      themes: data.themes,
      scenarios: data.scenarios,
      className: data.className ?? data.class,
      tableName: data.tableName ?? data.table,
      tableSecondary: data.tableSecondary ?? data["table-secondary"],
      searchQuery: data.searchQuery ?? data["search-query"],
      client: data.client,
      profile: data.profile,
      sourceHome: data.sourceHome ?? data["source-home"],
      baseDir: data.baseDir ?? data["base-dir"],
      outDir: data.outDir ?? data.out,
      forbiddenDomains: Array.isArray(data.forbiddenDomains)
        ? data.forbiddenDomains.map((item) => String(item).trim()).filter(Boolean)
        : undefined,
    },
  };
}

export function resolveStagingQaConfig(
  argv = [],
  { cwd = NodeProcess.cwd(), homeDir = NodeOS.homedir() } = {},
) {
  const cli = parseRawCliArgs(argv);
  if (cli.help) {
    return { help: true };
  }

  let fileConfig = {};
  let configFile = null;
  if (cli.configPath !== undefined) {
    const loaded = loadJsonConfigFile(cli.configPath, { cwd });
    fileConfig = loaded.values;
    configFile = loaded.resolvedPath;
  }

  const pick = (key, fallback) =>
    cli[key] !== undefined ? cli[key] : fileConfig[key] !== undefined ? fileConfig[key] : fallback;

  const port = validatePort(pick("port", DEFAULT_STAGING_PORT));
  const themes = parseThemes(pick("themes", VALID_THEMES));
  const scenarios = parseScenarios(pick("scenarios", "all"));
  const className = validateNonEmptyIdentifier(
    pick("className", DEFAULT_CLASS_NAME),
    "--class",
  ).toUpperCase();
  const tableName = validateNonEmptyIdentifier(
    pick("tableName", DEFAULT_TABLE_NAME),
    "--table",
  ).toUpperCase();
  const rawSecondary = pick("tableSecondary", "");
  const tableSecondary =
    typeof rawSecondary === "string" && rawSecondary.trim().length > 0
      ? rawSecondary.trim().toUpperCase()
      : null;
  const searchQuery = validateNonEmptyIdentifier(
    pick("searchQuery", DEFAULT_SEARCH_QUERY),
    "--search-query",
  );
  const client = validateClient(pick("client", DEFAULT_CLIENT));
  const rawProfile = pick("profile", "");
  const profile =
    typeof rawProfile === "string" && rawProfile.trim().length > 0 ? rawProfile.trim() : null;

  const rawSourceHome = pick("sourceHome", NodePath.join(homeDir, ".t3-sap-ade"));
  const sourceHome = NodePath.resolve(cwd, expandHomeDir(rawSourceHome, homeDir));

  const rawBaseDir = pick("baseDir", null);
  const baseDir =
    typeof rawBaseDir === "string" && rawBaseDir.trim().length > 0
      ? NodePath.resolve(cwd, expandHomeDir(rawBaseDir, homeDir))
      : null;

  if (baseDir !== null) {
    assertIsolatedBaseDir(baseDir, sourceHome);
  }

  const rawOutDir = pick("outDir", DEFAULT_OUT_DIR);
  const outDir = NodePath.resolve(cwd, expandHomeDir(rawOutDir, homeDir));

  const forbiddenDomains = fileConfig.forbiddenDomains ?? [];

  return {
    help: false,
    dryRun: Boolean(cli.dryRun),
    configFile,
    port,
    themes,
    scenarios,
    className,
    tableName,
    tableSecondary,
    searchQuery,
    client,
    profile,
    sourceHome,
    baseDir,
    outDir,
    forbiddenDomains,
  };
}

function probeBind(port, host) {
  return new Promise((resolve) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", (error) => {
      if (error && (error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT")) {
        resolve(false);
        return;
      }
      resolve(true);
    });
    server.once("listening", () => {
      server.close(() => resolve(false));
    });
    server.listen({ port, host, exclusive: true });
  });
}

export async function isPortOccupied(port) {
  const [v4Busy, v6Busy] = await Promise.all([
    probeBind(port, "127.0.0.1"),
    probeBind(port, "::1"),
  ]);
  return v4Busy || v6Busy;
}

export async function assertPortAvailable(port) {
  validatePort(port);
  if (await isPortOccupied(port)) {
    throw new StagingQaConfigError(
      `Fail-closed: port ${port} is already in use on loopback.`,
      "PORT_OCCUPIED",
    );
  }
}

export async function reserveFreeLoopbackPort(excludedPorts = new Set()) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const candidate = await new Promise((resolve, reject) => {
      const server = NodeNet.createServer();
      server.unref();
      server.once("error", reject);
      server.listen({ port: 0, host: "127.0.0.1", exclusive: true }, () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        server.close(() => resolve(port));
      });
    });
    if (
      candidate >= 1024 &&
      candidate !== PRODUCTION_SERVER_PORT &&
      !BROWSER_BLOCKED_PORTS.has(candidate) &&
      !excludedPorts.has(candidate) &&
      !(await isPortOccupied(candidate))
    ) {
      return candidate;
    }
  }
  throw new StagingQaConfigError(
    "Unable to reserve a free browser-allowed loopback port for the Vite web server.",
    "NO_FREE_PORT",
  );
}
