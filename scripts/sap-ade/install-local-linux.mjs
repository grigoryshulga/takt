#!/usr/bin/env node
// Builds (or takes a prebuilt) Linux desktop bundle for the SAP ADE fork and
// installs it into the current user's home: app payload, launchers, desktop
// entry, icon, and manifest. Never runs a shell, never touches user data.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const BUILD_SCRIPT = NodePath.join(REPO_ROOT, "scripts", "build-desktop-artifact.ts");
const GLIBC_SCRIPT = NodePath.join(REPO_ROOT, "scripts", "linux-glibc.ts");
const PACKAGING_PREFLIGHT = NodePath.join(
  REPO_ROOT,
  "scripts",
  "sap-ade",
  "verify-desktop-packaging.mjs",
);
const ENSURE_SIDECAR = NodePath.join(REPO_ROOT, "scripts", "sap-ade", "ensure-sidecar.mjs");

const BUILD_CEILING = "2.39";
const DEFAULT_TMP_BASE = "/var/tmp/sap-testtmp";
const APP_DIR_NAME = "app";
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const VALID_VERSIONS = /^\d+(?:\.\d+)+$/;
const GLIBC_CEILING_MESSAGE = /exceeding build ceiling 2\.39/;
const ELF_MACHINES = { x64: 0x3e, arm64: 0xb7 };
const STAGE_PREFIX = "t3code-desktop-linux-stage-";

class UsageError extends Error {}

class InstallError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}

const HELP_TEXT = `Install a local T3 Code + SAP ADE desktop build for Linux.

Usage:
  node scripts/sap-ade/install-local-linux.mjs [options]

Options:
  --profile <shared|isolated>  Profile to install (default: shared).
                               shared:    ~/.t3
                               isolated:  ~/.t3-sap-ade + --user-data-dir
  --arch <x64|arm64>           Desktop architecture (default: x64).
  --prebuilt-dir <path>        Install from an existing unpacked Linux desktop
                               directory instead of running the build.
  --skip-build                 Forward --skip-build to build-desktop-artifact.ts.
  --verbose                    Forward --verbose to build-desktop-artifact.ts.
  --home <dir>                 Target home directory (default: the real $HOME).
  --dry-run                    Print the plan; touch no files and run no build.
  --uninstall                  Remove the app, launchers, desktop entry, icon,
                               and manifest. User data is preserved.
  --json                       Print one JSON report to stdout.
  --help, -h                   Show this help.

Notes:
  - TMPDIR defaults to ${DEFAULT_TMP_BASE} when unset or /tmp.
  - Arch Linux hosts with glibc newer than ${BUILD_CEILING} cannot pass the
    upstream build ceiling; this script validates and installs such a local
    build, which is NOT portable to older distributions.

Exit codes:
  0 success, 1 install/build failure, 2 usage error.`;

const parseArgs = (argv) => {
  const config = {
    help: false,
    json: false,
    dryRun: false,
    uninstall: false,
    skipBuild: false,
    verbose: false,
    profile: "shared",
    arch: "x64",
    prebuiltDir: undefined,
    home: undefined,
  };
  const flags = new Map([
    ["--help", "help"],
    ["-h", "help"],
    ["--json", "json"],
    ["--dry-run", "dryRun"],
    ["--uninstall", "uninstall"],
    ["--skip-build", "skipBuild"],
    ["--verbose", "verbose"],
  ]);
  const valueOptions = new Set(["--profile", "--arch", "--prebuilt-dir", "--home"]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const flagName = flags.get(token);
    if (flagName !== undefined) {
      config[flagName] = true;
      continue;
    }
    if (!valueOptions.has(token)) {
      throw new UsageError(
        token.startsWith("-")
          ? `Unknown option "${token}".`
          : `Unexpected positional argument "${token}".`,
      );
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new UsageError(`${token} requires a value that does not start with "-".`);
    }
    index += 1;
    if (token === "--profile") config.profile = value;
    else if (token === "--arch") config.arch = value;
    else if (token === "--prebuilt-dir") config.prebuiltDir = value;
    else if (token === "--home") config.home = value;
  }

  if (config.profile !== "shared" && config.profile !== "isolated") {
    throw new UsageError(`Invalid --profile "${config.profile}". Expected shared or isolated.`);
  }
  if (config.arch !== "x64" && config.arch !== "arm64") {
    throw new UsageError(`Invalid --arch "${config.arch}". Expected x64 or arm64.`);
  }
  if (config.home !== undefined) {
    validatePath("--home", config.home, { absolute: true });
    config.home = NodePath.resolve(config.home);
  }
  if (config.prebuiltDir !== undefined) {
    validatePath("--prebuilt-dir", config.prebuiltDir, { absolute: false });
    config.prebuiltDir = NodePath.resolve(config.prebuiltDir);
  }
  return config;
};

const validatePath = (name, value, options = {}) => {
  if (typeof value !== "string" || value.length === 0) {
    throw new UsageError(`${name} requires a non-empty path.`);
  }
  if (CONTROL_CHARACTERS.test(value)) {
    throw new UsageError(`${name} contains a control character, newline, or NUL byte.`);
  }
  if (options.absolute === true && !NodePath.isAbsolute(value)) {
    throw new UsageError(`${name} must be an absolute path.`);
  }
};

const compareVersions = (left, right) => {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

const parseLddGlibcVersion = (output) => {
  const match = /(\d+)\.(\d+)/.exec(output ?? "");
  return match ? `${match[1]}.${match[2]}` : undefined;
};

const detectHostGlibcVersion = () => {
  const reported = NodeProcess.report?.getReport?.()?.header?.glibcVersionRuntime;
  if (typeof reported === "string" && VALID_VERSIONS.test(reported)) return reported;
  const result = NodeChildProcess.spawnSync("ldd", ["--version"], { encoding: "utf8" });
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  return parseLddGlibcVersion(text);
};

const isHostGlibcCeilingFailure = ({ hostGlibc, output }) => {
  if (typeof hostGlibc !== "string" || !VALID_VERSIONS.test(hostGlibc)) return false;
  if (compareVersions(hostGlibc, BUILD_CEILING) <= 0) return false;
  return GLIBC_CEILING_MESSAGE.test(output ?? "");
};

const resolveInstallPaths = (home) => {
  const base = NodePath.resolve(home);
  const dataDir = NodePath.join(base, ".local", "share", "t3code-sap-ade");
  const binDir = NodePath.join(base, ".local", "bin");
  const applicationsDir = NodePath.join(base, ".local", "share", "applications");
  const iconRoot = NodePath.join(base, ".local", "share", "icons", "hicolor");
  return {
    home: base,
    dataDir,
    appDir: NodePath.join(dataDir, APP_DIR_NAME),
    manifestPath: NodePath.join(dataDir, "install-manifest.json"),
    binDir,
    desktopLauncherPath: NodePath.join(binDir, "t3code-sap-ade"),
    cliLauncherPath: NodePath.join(binDir, "t3-sap-ade"),
    applicationsDir,
    desktopEntryPath: NodePath.join(applicationsDir, "t3code-sap-ade.desktop"),
    iconRoot,
    iconSvgPath: NodePath.join(iconRoot, "scalable", "apps", "t3code-sap-ade.svg"),
    iconPng256Path: NodePath.join(iconRoot, "256x256", "apps", "t3code-sap-ade.png"),
    iconPng512Path: NodePath.join(iconRoot, "512x512", "apps", "t3code-sap-ade.png"),
  };
};

const shellDoubleQuoteEscape = (value) =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("`", "\\`");

const shellDoubleQuote = (value) => `"${shellDoubleQuoteEscape(value)}"`;

const featureFlagBlock = `case ",\${T3CODE_FEATURE_FLAGS:-}," in
  *,sap_ade,*) : ;;
  *)
    if [ -n "\${T3CODE_FEATURE_FLAGS:-}" ]; then
      T3CODE_FEATURE_FLAGS="\${T3CODE_FEATURE_FLAGS},sap_ade"
    else
      T3CODE_FEATURE_FLAGS="sap_ade"
    fi
    ;;
esac
export T3CODE_FEATURE_FLAGS`;

const renderDesktopLauncher = (paths, profile) => {
  const lines = [
    "#!/usr/bin/env bash",
    "# T3Code + SAP ADE desktop launcher. Generated by",
    "# scripts/sap-ade/install-local-linux.mjs; do not edit by hand.",
    "set -euo pipefail",
    featureFlagBlock,
    'export T3CODE_DISABLE_AUTO_UPDATE="true"',
    `export T3CODE_DESKTOP_LAUNCHER_PATH=${shellDoubleQuote(paths.desktopLauncherPath)}`,
  ];
  const escapedHome = shellDoubleQuoteEscape(paths.home);
  if (profile === "isolated") {
    lines.push(`export T3CODE_HOME="\${T3CODE_HOME:-${escapedHome}/.t3-sap-ade}"`);
    lines.push(`USER_DATA_DIR="\${XDG_CONFIG_HOME:-${escapedHome}/.config}/t3code-sap-ade"`);
    lines.push(
      `exec ${shellDoubleQuote(`${paths.appDir}/t3code`)} "--user-data-dir=$USER_DATA_DIR" "$@"`,
    );
  } else {
    lines.push(`exec ${shellDoubleQuote(`${paths.appDir}/t3code`)} "$@"`);
  }
  return `${lines.join("\n")}\n`;
};

const renderCliLauncher = (paths, profile) => {
  const escapedHome = shellDoubleQuoteEscape(paths.home);
  const homeDefault = profile === "isolated" ? `${escapedHome}/.t3-sap-ade` : `${escapedHome}/.t3`;
  return `${[
    "#!/usr/bin/env bash",
    "# T3Code + SAP ADE server CLI launcher. Generated by",
    "# scripts/sap-ade/install-local-linux.mjs; do not edit by hand.",
    "set -euo pipefail",
    `APP_DIR=${shellDoubleQuote(paths.appDir)}`,
    featureFlagBlock,
    `export T3CODE_HOME="\${T3CODE_HOME:-${homeDefault}}"`,
    "export ELECTRON_RUN_AS_NODE=1",
    'export T3CODE_RESOURCE_MONITOR_PATH="$APP_DIR/resources/resource-monitor/t3-resource-monitor"',
    'exec "$APP_DIR/t3code" "$APP_DIR/resources/app.asar/apps/server/dist/bin.mjs" "$@"',
  ].join("\n")}\n`;
};

const formatDesktopExecPath = (filePath) => {
  if (!/[\s"'`\\$<>~|&;?*()[\]{}]/.test(filePath)) return filePath;
  const escaped = filePath
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("`", "\\`");
  return `"${escaped}"`;
};

const renderDesktopEntry = (paths, profile) => {
  const name = profile === "isolated" ? "T3Code + SAP ADE (Isolated)" : "T3Code + SAP ADE";
  return `${[
    "[Desktop Entry]",
    `Name=${name}`,
    "GenericName=SAP ABAP & Coding Agents IDE",
    "Comment=Run T3 Code with the SAP ADE toolchain",
    `Exec=${formatDesktopExecPath(paths.desktopLauncherPath)} %U`,
    `TryExec=${paths.appDir}/t3code`,
    "Icon=t3code-sap-ade",
    "Terminal=false",
    "Type=Application",
    "Categories=Development;IDE;",
    "Keywords=SAP;ABAP;T3Code;ADE;SE16;ADT;",
    "StartupWMClass=com.t3tools.T3Code",
    "StartupNotify=true",
  ].join("\n")}\n`;
};

const renderSapAdeIconSvg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="T3 + SAP">
  <rect x="16" y="16" width="480" height="480" rx="104" fill="#111827" stroke="#334155" stroke-width="8"/>
  <text x="256" y="286" text-anchor="middle" font-family="'Inter','Segoe UI',system-ui,sans-serif" font-size="184" font-weight="700" fill="#f8fafc">T3</text>
  <rect x="96" y="336" width="320" height="96" rx="48" fill="#1d4ed8"/>
  <text x="256" y="404" text-anchor="middle" font-family="'Inter','Segoe UI',system-ui,sans-serif" font-size="58" font-weight="700" letter-spacing="10" fill="#facc15">SAP</text>
</svg>
`;

const readElfHeader = (filePath) => {
  const header = Buffer.alloc(20);
  const descriptor = NodeFS.openSync(filePath, "r");
  try {
    NodeFS.readSync(descriptor, header, 0, header.length, 0);
  } finally {
    NodeFS.closeSync(descriptor);
  }
  return header;
};

const elfMachine = (header) => {
  if (
    header.length < 20 ||
    header[0] !== 0x7f ||
    header[1] !== 0x45 ||
    header[2] !== 0x4c ||
    header[3] !== 0x46
  ) {
    return undefined;
  }
  // EI_DATA 2 is big-endian.
  return header[5] === 2 ? (header[18] << 8) | header[19] : header[18] | (header[19] << 8);
};

const isElfFile = (filePath) => {
  try {
    const header = readElfHeader(filePath);
    return header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
  } catch {
    return false;
  }
};

const verifyPackagedSapAdePayload = (appDir, arch) => {
  const requireRegular = (filePath, description) => {
    let stats;
    try {
      stats = NodeFS.statSync(filePath);
    } catch {
      throw new InstallError(`Missing ${description}: ${filePath}`);
    }
    if (!stats.isFile()) throw new InstallError(`Not a regular file (${description}): ${filePath}`);
    if (stats.size === 0) throw new InstallError(`Empty ${description}: ${filePath}`);
    return stats;
  };
  const requireExecutable = (filePath, description) => {
    const stats = requireRegular(filePath, description);
    if ((stats.mode & 0o111) === 0) {
      throw new InstallError(
        `${description} is not executable (mode ${(stats.mode & 0o777).toString(8)}): ${filePath}`,
      );
    }
    return stats;
  };

  requireExecutable(NodePath.join(appDir, "t3code"), "app executable");
  requireRegular(NodePath.join(appDir, "resources", "app.asar"), "app.asar");
  requireExecutable(
    NodePath.join(appDir, "resources", "resource-monitor", "t3-resource-monitor"),
    "resource monitor",
  );

  const sidecarPath = NodePath.join(
    appDir,
    "resources",
    "sap-ade",
    "bin",
    `linux-${arch}`,
    "sap-ade-sidecar",
  );
  const sidecarStats = requireExecutable(sidecarPath, "sap-ade-sidecar sidecar");
  const header = readElfHeader(sidecarPath);
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    throw new InstallError(`sap-ade-sidecar does not start with ELF magic: ${sidecarPath}`);
  }
  const machine = elfMachine(header);
  const expected = ELF_MACHINES[arch];
  if (machine !== expected) {
    throw new InstallError(
      `sap-ade-sidecar e_machine 0x${(machine ?? 0).toString(16)} does not match ${arch} (expected 0x${expected.toString(16)}).`,
    );
  }
  return {
    appDir,
    arch,
    t3codeBytes: NodeFS.statSync(NodePath.join(appDir, "t3code")).size,
    appAsarBytes: NodeFS.statSync(NodePath.join(appDir, "resources", "app.asar")).size,
    sidecarBytes: sidecarStats.size,
    sidecarMachine: machine,
  };
};

const atomicSwapDirectory = (sourceDir, targetDir) => {
  const parent = NodePath.dirname(targetDir);
  NodeFS.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const suffix = `${NodeProcess.pid}-${NodeCrypto.randomBytes(6).toString("hex")}`;
  const stagingDir = NodePath.join(parent, `.app.staging-${suffix}`);
  const backupDir = NodePath.join(parent, `.app.backup-${suffix}`);
  const replaced = NodeFS.existsSync(targetDir);
  let backedUp = false;
  let swapped = false;
  try {
    NodeFS.cpSync(sourceDir, stagingDir, { recursive: true, verbatimSymlinks: true });
    if (replaced) {
      NodeFS.renameSync(targetDir, backupDir);
      backedUp = true;
    }
    try {
      NodeFS.renameSync(stagingDir, targetDir);
      swapped = true;
    } catch (error) {
      if (backedUp && !NodeFS.existsSync(targetDir)) {
        NodeFS.renameSync(backupDir, targetDir);
        backedUp = false;
      }
      throw new InstallError(`Could not move the staged app into ${targetDir}.`, {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    if (backedUp) {
      NodeFS.rmSync(backupDir, { recursive: true, force: true });
      backedUp = false;
    }
  } finally {
    if (!swapped) NodeFS.rmSync(stagingDir, { recursive: true, force: true });
  }
  return { targetDir, replaced };
};

const toolAvailable = (name) => {
  const result = NodeChildProcess.spawnSync(name, ["--version"], { encoding: "utf8" });
  return result.status === 0;
};

const detectRenderTool = () => {
  if (toolAvailable("rsvg-convert")) return "rsvg-convert";
  if (toolAvailable("magick")) return "magick";
  return undefined;
};

const installIcons = (paths, warnings) => {
  NodeFS.mkdirSync(NodePath.dirname(paths.iconSvgPath), { recursive: true });
  NodeFS.writeFileSync(paths.iconSvgPath, renderSapAdeIconSvg());

  const tool = detectRenderTool();
  if (tool === undefined) {
    warnings.push("Neither rsvg-convert nor magick is available; keeping the scalable SVG only.");
    return { tool: undefined, pngs: [] };
  }

  const pngs = [];
  for (const size of [256, 512]) {
    const outputPath = size === 256 ? paths.iconPng256Path : paths.iconPng512Path;
    NodeFS.mkdirSync(NodePath.dirname(outputPath), { recursive: true });
    const args =
      tool === "rsvg-convert"
        ? ["-w", String(size), "-h", String(size), "-o", outputPath, paths.iconSvgPath]
        : ["-background", "none", paths.iconSvgPath, "-resize", `${size}x${size}`, outputPath];
    const result = NodeChildProcess.spawnSync(tool, args, { encoding: "utf8" });
    if (result.status !== 0) {
      warnings.push(
        `${tool} failed to render ${size}x${size} (${result.stderr?.trim() || `exit ${result.status}`}).`,
      );
      continue;
    }
    pngs.push(outputPath);
  }
  return { tool, pngs };
};

const writeExecutable = (filePath, contents) => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents, { mode: 0o755 });
  NodeFS.chmodSync(filePath, 0o755);
};

const writeLaunchers = (paths, profile) => {
  writeExecutable(paths.desktopLauncherPath, renderDesktopLauncher(paths, profile));
  writeExecutable(paths.cliLauncherPath, renderCliLauncher(paths, profile));
  NodeFS.mkdirSync(paths.applicationsDir, { recursive: true });
  NodeFS.writeFileSync(paths.desktopEntryPath, renderDesktopEntry(paths, profile), {
    mode: 0o644,
  });
  NodeFS.chmodSync(paths.desktopEntryPath, 0o644);
};

const resolveGitCommit = () => {
  const result = NodeChildProcess.spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  const commit = result.stdout?.trim() ?? "";
  return /^[0-9a-f]{7,40}$/i.test(commit) ? commit.toLowerCase() : "unknown";
};

const writeManifest = (paths, meta) => {
  NodeFS.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  const manifest = {
    installedAt: meta.installedAt ?? new Date().toISOString(),
    profile: meta.profile,
    arch: meta.arch,
    gitCommit: meta.gitCommit,
    hostGlibc: meta.hostGlibc ?? null,
    paths: {
      app: paths.appDir,
      desktopLauncher: paths.desktopLauncherPath,
      cliLauncher: paths.cliLauncherPath,
      desktopEntry: paths.desktopEntryPath,
      iconSvg: paths.iconSvgPath,
    },
  };
  NodeFS.writeFileSync(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
  NodeFS.chmodSync(paths.manifestPath, 0o600);
  return manifest;
};

const refreshDesktopCaches = (paths) => {
  NodeChildProcess.spawnSync("update-desktop-database", [paths.applicationsDir], {
    encoding: "utf8",
  });
  if (NodeFS.existsSync(paths.iconRoot)) {
    NodeChildProcess.spawnSync("gtk-update-icon-cache", ["-f", "-t", paths.iconRoot], {
      encoding: "utf8",
    });
  }
};

const removeIfExists = (targetPath, removed) => {
  let stats;
  try {
    stats = NodeFS.lstatSync(targetPath);
  } catch {
    return false;
  }
  if (stats.isDirectory() && !stats.isSymbolicLink()) {
    NodeFS.rmSync(targetPath, { recursive: true, force: true });
  } else {
    NodeFS.rmSync(targetPath, { force: true });
  }
  removed.push(targetPath);
  return true;
};

const uninstallLocalLinux = (paths) => {
  const removed = [];
  const targets = [
    paths.appDir,
    paths.manifestPath,
    paths.desktopLauncherPath,
    paths.cliLauncherPath,
    paths.desktopEntryPath,
    paths.iconSvgPath,
    paths.iconPng256Path,
    paths.iconPng512Path,
  ];
  for (const target of targets) removeIfExists(target, removed);

  try {
    if (NodeFS.existsSync(paths.dataDir) && NodeFS.readdirSync(paths.dataDir).length === 0) {
      NodeFS.rmdirSync(paths.dataDir);
      removed.push(paths.dataDir);
    }
  } catch {
    // A non-empty data directory is expected to stay.
  }
  return { removed };
};

const installFromPrebuiltDir = (sourceDir, options) => {
  const { paths, arch, profile, verbose = false, hostGlibc, glibcHostRecovery } = options;
  const resolvedSource = NodePath.resolve(sourceDir);
  let stats;
  try {
    stats = NodeFS.statSync(resolvedSource);
  } catch {
    throw new InstallError(`Prebuilt desktop directory not found: ${resolvedSource}`);
  }
  if (!stats.isDirectory()) {
    throw new InstallError(`Prebuilt desktop path is not a directory: ${resolvedSource}`);
  }

  const payload = verifyPackagedSapAdePayload(resolvedSource, arch);
  const swap = atomicSwapDirectory(resolvedSource, paths.appDir);
  const warnings = [];
  const icons = installIcons(paths, warnings);
  writeLaunchers(paths, profile);
  const manifest = writeManifest(paths, {
    profile,
    arch,
    gitCommit: resolveGitCommit(),
    hostGlibc,
  });
  refreshDesktopCaches(paths);

  return {
    ok: true,
    action: "install",
    profile,
    arch,
    verbose,
    home: paths.home,
    paths,
    payload,
    swap,
    icons,
    warnings,
    manifest,
    ...(glibcHostRecovery === undefined ? {} : { glibcHostRecovery }),
  };
};

const resolveTempBase = () => {
  const configured = NodeProcess.env.TMPDIR;
  if (configured === undefined || configured.length === 0 || configured === "/tmp") {
    return DEFAULT_TMP_BASE;
  }
  return configured;
};

const createRunRoot = () => {
  const base = resolveTempBase();
  NodeFS.mkdirSync(base, { recursive: true });
  const runRoot = NodeFS.mkdtempSync(NodePath.join(base, "sap-ade-install-"));
  const stageTmpDir = NodePath.join(runRoot, "stage-tmp");
  const outDir = NodePath.join(runRoot, "out");
  NodeFS.mkdirSync(stageTmpDir, { recursive: true });
  NodeFS.mkdirSync(outDir, { recursive: true });
  return { runRoot, stageTmpDir, outDir };
};

const buildEnsureSidecarArgs = (target, source = "auto") => [
  ENSURE_SIDECAR,
  "--target",
  target,
  "--source",
  source,
];

const buildPackagingPreflightArgs = (target) => [
  PACKAGING_PREFLIGHT,
  "--json",
  "--require-binary",
  "--target",
  target,
];

const runEnsureSidecar = (arch, config) => {
  const target = `linux-${arch}`;
  let lastFailure;
  for (const source of ["auto", "local-build"]) {
    progress(config, `Ensuring SAP ADE sidecar ${target} (--source ${source})...`);
    const result = NodeChildProcess.spawnSync(
      NodeProcess.execPath,
      buildEnsureSidecarArgs(target, source),
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      },
    );
    if (result.status === 0) return;
    lastFailure = result;
    if (config.verbose && source === "auto" && result.stderr) {
      NodeProcess.stderr.write(tail(result.stderr));
    }
  }
  throw new InstallError(`Could not ensure SAP ADE sidecar for ${target}.`, {
    stdoutTail: tail(lastFailure?.stdout),
    stderrTail: tail(lastFailure?.stderr),
  });
};

const runPackagingPreflight = (arch) => {
  const result = NodeChildProcess.spawnSync(
    NodeProcess.execPath,
    buildPackagingPreflightArgs(`linux-${arch}`),
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new InstallError("Desktop packaging preflight failed.", {
      stdoutTail: tail(result.stdout),
      stderrTail: tail(result.stderr),
    });
  }
};

const tail = (text, limit = 4000) => {
  const value = text ?? "";
  return value.length > limit ? value.slice(-limit) : value;
};

const unpackedDirName = (arch) => (arch === "x64" ? "linux-unpacked" : "linux-arm64-unpacked");

const collectElfFiles = (directory) => {
  const files = [];
  const walk = (current) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && isElfFile(fullPath)) {
        files.push(fullPath);
      }
    }
  };
  walk(directory);
  return files;
};

const validateHostGlibcBuild = async ({ stageDistDir, unpackedDir, hostGlibc, verbose }) => {
  const { validateLinuxPackagedPayload } = await import(NodeURL.pathToFileURL(BUILD_SCRIPT).href);
  const Effect = await import("effect/Effect");
  const NodeServices = await import("@effect/platform-node/NodeServices");
  await Effect.runPromise(
    Effect.scoped(validateLinuxPackagedPayload({ stageDistDir, verbose })).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );

  const { parseGlibcNeeds } = await import(NodeURL.pathToFileURL(GLIBC_SCRIPT).href);
  let maxRequiredGlibc;
  const violations = [];
  for (const file of collectElfFiles(unpackedDir)) {
    const result = NodeChildProcess.spawnSync("readelf", ["--wide", "--version-info", file], {
      encoding: "utf8",
      env: { ...NodeProcess.env, LC_ALL: "C" },
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new InstallError(`readelf failed for ${file}.`, {
        stderrTail: tail(result.stderr),
      });
    }
    const required = parseGlibcNeeds(result.stdout);
    if (required === undefined) continue;
    if (maxRequiredGlibc === undefined || compareVersions(required, maxRequiredGlibc) > 0) {
      maxRequiredGlibc = required;
    }
    if (compareVersions(required, hostGlibc) > 0) {
      violations.push({ file, requiredGlibc: required });
    }
  }
  if (violations.length > 0) {
    throw new InstallError(
      `Recovered build exceeds the host glibc ${hostGlibc}: ${violations
        .slice(0, 5)
        .map((entry) => `${NodePath.basename(entry.file)} requires ${entry.requiredGlibc}`)
        .join(", ")}`,
      { violations },
    );
  }
  return { maxRequiredGlibc };
};

const buildLinuxDesktop = async (config, runRoot) => {
  const { stageTmpDir, outDir } = runRoot;
  const args = [
    BUILD_SCRIPT,
    "--platform",
    "linux",
    "--target",
    "dir",
    "--arch",
    config.arch,
    "--keep-stage",
    "--output-dir",
    outDir,
  ];
  if (config.skipBuild) args.push("--skip-build");
  if (config.verbose) args.push("--verbose");

  const result = NodeChildProcess.spawnSync(NodeProcess.execPath, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...NodeProcess.env, TMPDIR: stageTmpDir },
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const unpackedName = unpackedDirName(config.arch);

  if (result.status === 0) {
    return { sourceDir: NodePath.join(outDir, unpackedName) };
  }

  const hostGlibc = detectHostGlibcVersion();
  if (!isHostGlibcCeilingFailure({ hostGlibc, output })) {
    throw new InstallError("Desktop build failed.", {
      stdoutTail: tail(result.stdout),
      stderrTail: tail(result.stderr),
    });
  }

  const stageDirs = NodeFS.readdirSync(stageTmpDir, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && entry.name.startsWith(STAGE_PREFIX),
  );
  if (stageDirs.length !== 1) {
    throw new InstallError(
      `Expected exactly one ${STAGE_PREFIX}* directory, found ${stageDirs.length}.`,
    );
  }
  const stageDistDir = NodePath.join(stageTmpDir, stageDirs[0].name, "app", "dist");
  const unpackedDir = NodePath.join(stageDistDir, unpackedName);
  if (!NodeFS.existsSync(unpackedDir)) {
    throw new InstallError(`Recovered Linux payload is missing ${unpackedDir}.`);
  }

  const { maxRequiredGlibc } = await validateHostGlibcBuild({
    stageDistDir,
    unpackedDir,
    hostGlibc,
    verbose: config.verbose,
  });

  return {
    sourceDir: unpackedDir,
    glibcHostRecovery: {
      applied: true,
      hostGlibc,
      maxRequiredGlibc: maxRequiredGlibc ?? null,
      buildCeiling: BUILD_CEILING,
    },
  };
};

const describePlan = (config, paths) => {
  if (config.uninstall) {
    return [
      `Remove app payload ${paths.appDir}`,
      `Remove manifest ${paths.manifestPath}`,
      `Remove desktop launcher ${paths.desktopLauncherPath}`,
      `Remove CLI launcher ${paths.cliLauncherPath}`,
      `Remove desktop entry ${paths.desktopEntryPath}`,
      `Remove icons under ${paths.iconRoot}`,
      `Preserve ${NodePath.join(paths.home, ".t3")}, ${NodePath.join(paths.home, ".t3-sap-ade")}, and ${NodePath.join(paths.home, ".config", "t3code-sap-ade")}`,
    ];
  }
  const plan = [];
  if (config.prebuiltDir === undefined) {
    plan.push(`Ensure SAP ADE sidecar for linux-${config.arch} (ensure-sidecar.mjs)`);
    plan.push(
      `Run packaging preflight (verify-desktop-packaging.mjs --require-binary --target linux-${config.arch})`,
    );
    plan.push(
      `Build Linux desktop --target dir --arch ${config.arch} into a per-run temp directory`,
    );
  } else {
    plan.push(`Install from prebuilt directory ${config.prebuiltDir}`);
  }
  plan.push(`Verify packaged SAP ADE payload (${config.arch})`);
  plan.push(`Atomically install the app into ${paths.appDir}`);
  plan.push(`Write desktop launcher ${paths.desktopLauncherPath} and CLI ${paths.cliLauncherPath}`);
  plan.push(`Write desktop entry ${paths.desktopEntryPath}`);
  plan.push(`Write icon ${paths.iconSvgPath} (PNG when a renderer is available)`);
  plan.push(`Write manifest ${paths.manifestPath}`);
  return plan;
};

const progress = (config, message) => {
  const stream = config.json ? NodeProcess.stderr : NodeProcess.stdout;
  stream.write(`${message}\n`);
};

const printReport = (config, report) => {
  if (config.json) {
    NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  if (report.dryRun) {
    NodeProcess.stdout.write(`Dry run (${report.action}) — no files will be written:\n`);
    for (const step of report.plan) NodeProcess.stdout.write(`  - ${step}\n`);
    return;
  }
  if (report.action === "uninstall") {
    NodeProcess.stdout.write("Uninstall complete.\n");
    for (const path of report.removed) NodeProcess.stdout.write(`  removed ${path}\n`);
    if (report.removed.length === 0) NodeProcess.stdout.write("  nothing to remove\n");
    return;
  }
  NodeProcess.stdout.write(
    `Installed T3Code + SAP ADE (${report.profile}, ${report.arch}) into ${report.home}\n`,
  );
  NodeProcess.stdout.write(`  app         ${report.paths.appDir}\n`);
  NodeProcess.stdout.write(`  launcher    ${report.paths.desktopLauncherPath}\n`);
  NodeProcess.stdout.write(`  cli         ${report.paths.cliLauncherPath}\n`);
  NodeProcess.stdout.write(`  desktop     ${report.paths.desktopEntryPath}\n`);
  NodeProcess.stdout.write(`  icon        ${report.paths.iconSvgPath}\n`);
  for (const warning of report.warnings ?? []) {
    NodeProcess.stderr.write(`warning: ${warning}\n`);
  }
  if (report.glibcHostRecovery?.applied === true) {
    NodeProcess.stderr.write(
      `note: built against local host glibc ${report.glibcHostRecovery.hostGlibc} ` +
        `(max required ${report.glibcHostRecovery.maxRequiredGlibc ?? "unknown"}). ` +
        "This build is not portable to older distributions.\n",
    );
  }
};

const main = async () => {
  const rawArgs = NodeProcess.argv.slice(2);
  let config;
  try {
    config = parseArgs(rawArgs);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    if (rawArgs.includes("--json")) {
      NodeProcess.stdout.write(
        `${JSON.stringify({ ok: false, usageError: error.message }, null, 2)}\n`,
      );
    }
    NodeProcess.stderr.write(`${error.message}\n\n${HELP_TEXT}\n`);
    return 2;
  }

  if (config.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  const home = config.home ?? NodeOS.homedir();
  validatePath("HOME", home, { absolute: true });
  const paths = resolveInstallPaths(home);
  const action = config.uninstall ? "uninstall" : "install";

  try {
    if (config.dryRun) {
      printReport(config, {
        ok: true,
        dryRun: true,
        action,
        profile: config.profile,
        arch: config.arch,
        home: paths.home,
        paths,
        plan: describePlan(config, paths),
      });
      return 0;
    }

    if (config.uninstall) {
      const result = uninstallLocalLinux(paths);
      const report = {
        ok: true,
        action: "uninstall",
        profile: config.profile,
        arch: config.arch,
        home: paths.home,
        paths,
        ...result,
      };
      printReport(config, report);
      return 0;
    }

    if (config.prebuiltDir === undefined) {
      runEnsureSidecar(config.arch, config);
      progress(config, "Running desktop packaging preflight...");
      runPackagingPreflight(config.arch);
    }

    let runRoot;
    let buildResult;
    try {
      if (config.prebuiltDir !== undefined) {
        buildResult = { sourceDir: config.prebuiltDir };
      } else {
        runRoot = createRunRoot();
        progress(config, `Building Linux desktop bundle (--target dir --arch ${config.arch})...`);
        buildResult = await buildLinuxDesktop(config, runRoot);
      }

      progress(config, "Verifying packaged SAP ADE payload...");
      const report = installFromPrebuiltDir(buildResult.sourceDir, {
        paths,
        arch: config.arch,
        profile: config.profile,
        verbose: config.verbose,
        hostGlibc: detectHostGlibcVersion(),
        glibcHostRecovery: buildResult.glibcHostRecovery,
      });
      printReport(config, report);
      return 0;
    } finally {
      if (runRoot !== undefined) {
        NodeFS.rmSync(runRoot.runRoot, { recursive: true, force: true });
      }
    }
  } catch (error) {
    const failure = error instanceof InstallError ? error : new InstallError(String(error));
    const report = {
      ok: false,
      action,
      profile: config.profile,
      arch: config.arch,
      home: paths.home,
      error: failure.message,
      ...failure.details,
    };
    if (config.json) {
      NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      NodeProcess.stderr.write(`${failure.message}\n`);
      if (failure.details?.stderrTail) NodeProcess.stderr.write(`${failure.details.stderrTail}\n`);
      if (failure.details?.stdoutTail) NodeProcess.stderr.write(`${failure.details.stdoutTail}\n`);
    }
    return 1;
  }
};

const runCli = () => {
  main()
    .then((code) => NodeProcess.exit(code))
    .catch((error) => {
      NodeProcess.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      NodeProcess.exit(1);
    });
};

export {
  atomicSwapDirectory,
  buildEnsureSidecarArgs,
  buildPackagingPreflightArgs,
  compareVersions,
  installFromPrebuiltDir,
  isHostGlibcCeilingFailure,
  parseLddGlibcVersion,
  parseArgs,
  renderCliLauncher,
  renderDesktopEntry,
  renderDesktopLauncher,
  renderSapAdeIconSvg,
  resolveInstallPaths,
  uninstallLocalLinux,
  verifyPackagedSapAdePayload,
};

if (import.meta.main) runCli();
