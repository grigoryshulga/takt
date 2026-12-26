#!/usr/bin/env node
// Builds or installs a local Linux desktop bundle for Takt into $HOME without shelling out.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";

const [CP, Crypto, FS, OS, Path, Proc] = [
  NodeChildProcess,
  NodeCrypto,
  NodeFS,
  NodeOS,
  NodePath,
  NodeProcess,
];
const repo = (p) => Path.join(RC.REPO_ROOT, p);
const BUILD_SCRIPT = repo("scripts/build-desktop-artifact.ts");
const PREFLIGHT = repo("scripts/sap-ade/verify-desktop-packaging.mjs");
const ENSURE_SIDECAR = repo("scripts/sap-ade/ensure-sidecar.mjs");
const BUILD_CEILING = "2.39";
const DEFAULT_TMP_BASE = "/var/tmp/sap-testtmp";
const VALID_VERSIONS = /^\d+(?:\.\d+)+$/;
const ELF_MACHINES = { x64: 0x3e, arm64: 0xb7 };
const STAGE_PREFIX = "t3code-desktop-linux-stage-";
const HELP = `Usage: node scripts/sap-ade/install-local-linux.mjs [--profile shared|isolated] [--arch x64|arm64] [--prebuilt-dir <path>] [--skip-build] [--verbose] [--home <dir>] [--dry-run] [--uninstall] [--json]`;

class InstallError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}
const must = (c, m, d) => {
  if (c) throw new InstallError(m, d);
};
const validatePath = (name, v, abs = false) => {
  RC.failIf(typeof v !== "string" || !v, `${name} requires a non-empty path.`);
  RC.failIf(/[\u0000-\u001f\u007f]/.test(v), `${name} contains control characters.`);
  RC.failIf(abs && !Path.isAbsolute(v), `${name} must be an absolute path.`);
};

export const parseArgs = (argv) => {
  const c = RC.parseFlags(argv, {
    defaults: { profile: "shared", arch: "x64" },
    boolFlags: "help=help,h json dry-run uninstall skip-build verbose",
    valueFlags: "profile arch prebuilt-dir home",
    allowEquals: false,
  });
  RC.failIf(
    c.profile !== "shared" && c.profile !== "isolated",
    `Invalid --profile "${c.profile}".`,
  );
  RC.failIf(c.arch !== "x64" && c.arch !== "arm64", `Invalid --arch "${c.arch}".`);
  if (c.home !== undefined) {
    validatePath("--home", c.home, true);
    c.home = Path.resolve(c.home);
  }
  if (c.prebuiltDir !== undefined) {
    validatePath("--prebuilt-dir", c.prebuiltDir);
    c.prebuiltDir = Path.resolve(c.prebuiltDir);
  }
  return c;
};

export const compareVersions = (l, r) => {
  const [a, b] = [l.split(".").map(Number), r.split(".").map(Number)];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
};
export const parseLddGlibcVersion = (out) => {
  const m = /(\d+)\.(\d+)/.exec(out ?? "");
  return m ? `${m[1]}.${m[2]}` : undefined;
};
const detectHostGlibc = () => {
  const r = Proc.report?.getReport?.()?.header?.glibcVersionRuntime;
  if (typeof r === "string" && VALID_VERSIONS.test(r)) return r;
  const s = CP.spawnSync("ldd", ["--version"], { encoding: "utf8" });
  return parseLddGlibcVersion(`${s.stdout ?? ""}\n${s.stderr ?? ""}`);
};
export const isHostGlibcCeilingFailure = ({ hostGlibc, output }) =>
  typeof hostGlibc === "string" &&
  VALID_VERSIONS.test(hostGlibc) &&
  compareVersions(hostGlibc, BUILD_CEILING) > 0 &&
  /exceeding build ceiling 2\.39/.test(output ?? "");

export const resolveInstallPaths = (home) => {
  const base = Path.resolve(home);
  const j = (p) => Path.join(base, p);
  const [dataDir, binDir] = [j(".local/share/t3code-sap-ade"), j(".local/bin")];
  const [applicationsDir, iconRoot] = [
    j(".local/share/applications"),
    j(".local/share/icons/hicolor"),
  ];
  const a = {
    home: base,
    dataDir,
    appDir: Path.join(dataDir, "app"),
    manifestPath: Path.join(dataDir, "install-manifest.json"),
  };
  const b = {
    binDir,
    desktopLauncherPath: Path.join(binDir, "t3code-sap-ade"),
    cliLauncherPath: Path.join(binDir, "t3-sap-ade"),
  };
  const c = {
    applicationsDir,
    desktopEntryPath: Path.join(applicationsDir, "t3code-sap-ade.desktop"),
    iconRoot,
  };
  const d = {
    iconSvgPath: Path.join(iconRoot, "scalable/apps/t3code-sap-ade.svg"),
    iconPng256Path: Path.join(iconRoot, "256x256/apps/t3code-sap-ade.png"),
    iconPng512Path: Path.join(iconRoot, "512x512/apps/t3code-sap-ade.png"),
  };
  return { ...a, ...b, ...c, ...d };
};

const escSh = (v) =>
  v.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "\\$").replaceAll("`", "\\`");
const FF = `case ",\${T3CODE_FEATURE_FLAGS:-}," in\n  *,sap_ade,*) : ;;\n  *) T3CODE_FEATURE_FLAGS="\${T3CODE_FEATURE_FLAGS:+\${T3CODE_FEATURE_FLAGS},}sap_ade" ;;\nesac\nexport T3CODE_FEATURE_FLAGS`;

export const renderDesktopLauncher = (paths, profile) => {
  const execLine =
    profile === "isolated"
      ? `export T3CODE_HOME="\${T3CODE_HOME:-${escSh(paths.home)}/.t3-sap-ade}"\nUSER_DATA_DIR="\${XDG_CONFIG_HOME:-${escSh(paths.home)}/.config}/t3code-sap-ade"\nexec "${escSh(`${paths.appDir}/t3code`)}" "--user-data-dir=$USER_DATA_DIR" "$@"`
      : `exec "${escSh(`${paths.appDir}/t3code`)}" "$@"`;
  return `#!/usr/bin/env bash\n# Generated by scripts/sap-ade/install-local-linux.mjs; do not edit by hand.\nset -euo pipefail\n${FF}\nexport T3CODE_DISABLE_AUTO_UPDATE="true"\nexport T3CODE_DESKTOP_LAUNCHER_PATH="${escSh(paths.desktopLauncherPath)}"\n${execLine}\n`;
};

export const renderCliLauncher = (paths, profile) => {
  const t3Home = `${escSh(paths.home)}/${profile === "isolated" ? ".t3-sap-ade" : ".t3"}`;
  return `#!/usr/bin/env bash\n# Generated by scripts/sap-ade/install-local-linux.mjs; do not edit by hand.\nset -euo pipefail\nAPP_DIR="${escSh(paths.appDir)}"\n${FF}\nexport T3CODE_HOME="\${T3CODE_HOME:-${t3Home}}"\nexport ELECTRON_RUN_AS_NODE=1\nexport T3CODE_RESOURCE_MONITOR_PATH="$APP_DIR/resources/resource-monitor/t3-resource-monitor"\nexec "$APP_DIR/t3code" "$APP_DIR/resources/app.asar/apps/server/dist/bin.mjs" "$@"\n`;
};

export const renderDesktopEntry = (paths, profile) => {
  const needsQ = /[\s"'`\\$<>~|&;?*()[\]{}]/.test(paths.desktopLauncherPath);
  const execP = needsQ ? `"${escSh(paths.desktopLauncherPath)}"` : paths.desktopLauncherPath;
  const name = profile === "isolated" ? "T3Code + SAP ADE (Isolated)" : "T3Code + SAP ADE";
  return `[Desktop Entry]\nName=${name}\nGenericName=SAP ABAP & Coding Agents IDE\nComment=Run T3 Code with the SAP ADE toolchain\nExec=${execP} %U\nTryExec=${paths.appDir}/t3code\nIcon=t3code-sap-ade\nTerminal=false\nType=Application\nCategories=Development;IDE;\nKeywords=SAP;ABAP;T3Code;ADE;SE16;ADT;\nStartupWMClass=com.t3tools.T3Code\nStartupNotify=true\n`;
};

export const renderSapAdeIconSvg = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="T3 + SAP"><rect x="16" y="16" width="480" height="480" rx="104" fill="#111827" stroke="#334155" stroke-width="8"/><text x="256" y="286" text-anchor="middle" font-family="'Inter','Segoe UI',system-ui,sans-serif" font-size="184" font-weight="700" fill="#f8fafc">T3</text><rect x="96" y="336" width="320" height="96" rx="48" fill="#1d4ed8"/><text x="256" y="404" text-anchor="middle" font-family="'Inter','Segoe UI',system-ui,sans-serif" font-size="58" font-weight="700" letter-spacing="10" fill="#facc15">SAP</text></svg>\n`;

export function verifyPackagedSapAdePayload(appDir, arch) {
  const reqFile = (rel, desc, exec = false) => {
    const p = Path.join(appDir, rel);
    let st;
    try {
      st = FS.statSync(p);
    } catch {
      throw new InstallError(`Missing ${desc}: ${p}`);
    }
    must(!st.isFile() || !st.size, `Invalid or empty ${desc}: ${p}`);
    must(exec && (st.mode & 0o111) === 0, `${desc} is not executable: ${p}`);
    return { st, p };
  };
  const t3 = reqFile("t3code", "app executable", true).st;
  const asar = reqFile("resources/app.asar", "app.asar").st;
  reqFile("resources/resource-monitor/t3-resource-monitor", "resource monitor", true);
  const sc = reqFile(
    `resources/sap-ade/bin/linux-${arch}/sap-ade-sidecar`,
    "sap-ade-sidecar sidecar",
    true,
  );
  const [hdr, fd] = [Buffer.alloc(20), FS.openSync(sc.p, "r")];
  try {
    FS.readSync(fd, hdr, 0, 20, 0);
  } finally {
    FS.closeSync(fd);
  }
  const elf =
    hdr.length >= 20 && hdr[0] === 0x7f && hdr[1] === 0x45 && hdr[2] === 0x4c && hdr[3] === 0x46;
  must(!elf, `sap-ade-sidecar does not start with ELF magic: ${sc.p}`);
  const machine = hdr[5] === 2 ? (hdr[18] << 8) | hdr[19] : hdr[18] | (hdr[19] << 8);
  must(
    machine !== ELF_MACHINES[arch],
    `sap-ade-sidecar e_machine 0x${machine.toString(16)} does not match ${arch}.`,
  );
  return {
    appDir,
    arch,
    t3codeBytes: t3.size,
    appAsarBytes: asar.size,
    sidecarBytes: sc.st.size,
    sidecarMachine: machine,
  };
}

export function atomicSwapDirectory(sourceDir, targetDir) {
  const parent = Path.dirname(targetDir);
  FS.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const suf = `${Proc.pid}-${Crypto.randomBytes(6).toString("hex")}`;
  const [staging, backup, replaced] = [
    Path.join(parent, `.app.staging-${suf}`),
    Path.join(parent, `.app.backup-${suf}`),
    FS.existsSync(targetDir),
  ];
  let [backedUp, swapped] = [false, false];
  try {
    FS.cpSync(sourceDir, staging, { recursive: true, verbatimSymlinks: true });
    if (replaced) {
      FS.renameSync(targetDir, backup);
      backedUp = true;
    }
    try {
      FS.renameSync(staging, targetDir);
      swapped = true;
    } catch (e) {
      if (backedUp && !FS.existsSync(targetDir)) {
        FS.renameSync(backup, targetDir);
        backedUp = false;
      }
      throw new InstallError(`Could not move staged app into ${targetDir}.`, {
        cause: RC.errMsg(e),
      });
    }
    if (backedUp) FS.rmSync(backup, { recursive: true, force: true });
  } finally {
    if (!swapped) FS.rmSync(staging, { recursive: true, force: true });
  }
  return { targetDir, replaced };
}

const writeMode = (p, content, mode) => {
  FS.mkdirSync(Path.dirname(p), { recursive: true });
  FS.writeFileSync(p, content, { mode });
  FS.chmodSync(p, mode);
};

export function uninstallLocalLinux(paths) {
  const removed = [];
  const keys =
    "appDir manifestPath desktopLauncherPath cliLauncherPath desktopEntryPath iconSvgPath iconPng256Path iconPng512Path";
  for (const k of keys.split(" ")) {
    let st;
    try {
      st = FS.lstatSync(paths[k]);
    } catch {
      continue;
    }
    FS.rmSync(paths[k], { recursive: st.isDirectory() && !st.isSymbolicLink(), force: true });
    removed.push(paths[k]);
  }
  try {
    if (FS.existsSync(paths.dataDir) && !FS.readdirSync(paths.dataDir).length) {
      FS.rmdirSync(paths.dataDir);
      removed.push(paths.dataDir);
    }
  } catch {}
  return { removed };
}

function installIcons(paths, warnings) {
  RC.writeText(paths.iconSvgPath, renderSapAdeIconSvg());
  const tool = ["rsvg-convert", "magick"].find(
    (t) => CP.spawnSync(t, ["--version"], { encoding: "utf8" }).status === 0,
  );
  if (!tool) {
    warnings.push("Neither rsvg-convert nor magick is available; keeping SVG only.");
    return { tool: undefined, pngs: [] };
  }
  const pngs = [];
  for (const [sz, out] of [
    [256, paths.iconPng256Path],
    [512, paths.iconPng512Path],
  ]) {
    FS.mkdirSync(Path.dirname(out), { recursive: true });
    const args =
      tool === "rsvg-convert"
        ? ["-w", String(sz), "-h", String(sz), "-o", out, paths.iconSvgPath]
        : ["-background", "none", paths.iconSvgPath, "-resize", `${sz}x${sz}`, out];
    const r = CP.spawnSync(tool, args, { encoding: "utf8" });
    if (r.status === 0) pngs.push(out);
    else warnings.push(`${tool} failed to render ${sz}x${sz} (exit ${r.status}).`);
  }
  return { tool, pngs };
}

export function installFromPrebuiltDir(sourceDir, o) {
  const { paths, arch, profile, verbose = false, hostGlibc, glibcHostRecovery } = o;
  const resolved = Path.resolve(sourceDir);
  let st;
  try {
    st = FS.statSync(resolved);
  } catch {
    throw new InstallError(`Prebuilt desktop directory not found: ${resolved}`);
  }
  must(!st.isDirectory(), `Prebuilt desktop path is not a directory: ${resolved}`);
  const payload = verifyPackagedSapAdePayload(resolved, arch);
  const swap = atomicSwapDirectory(resolved, paths.appDir);
  const warnings = [];
  const icons = installIcons(paths, warnings);
  writeMode(paths.desktopLauncherPath, renderDesktopLauncher(paths, profile), 0o755);
  writeMode(paths.cliLauncherPath, renderCliLauncher(paths, profile), 0o755);
  writeMode(paths.desktopEntryPath, renderDesktopEntry(paths, profile), 0o644);
  const rawGit =
    CP.spawnSync("git", ["rev-parse", "--short=12", "HEAD"], {
      cwd: RC.REPO_ROOT,
      encoding: "utf8",
    }).stdout?.trim() ?? "";
  const gitCommit = /^[0-9a-f]{7,40}$/i.test(rawGit) ? rawGit.toLowerCase() : "unknown";
  FS.mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  const mPaths = {
    app: paths.appDir,
    desktopLauncher: paths.desktopLauncherPath,
    cliLauncher: paths.cliLauncherPath,
    desktopEntry: paths.desktopEntryPath,
    iconSvg: paths.iconSvgPath,
  };
  const manifest = {
    installedAt: new Date().toISOString(),
    profile,
    arch,
    gitCommit,
    hostGlibc: hostGlibc ?? null,
    paths: mPaths,
  };
  writeMode(paths.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
  CP.spawnSync("update-desktop-database", [paths.applicationsDir], { encoding: "utf8" });
  if (FS.existsSync(paths.iconRoot))
    CP.spawnSync("gtk-update-icon-cache", ["-f", "-t", paths.iconRoot], { encoding: "utf8" });
  const meta = { ok: true, action: "install", profile, arch, verbose, home: paths.home, paths };
  return {
    ...meta,
    payload,
    swap,
    icons,
    warnings,
    manifest,
    ...(glibcHostRecovery !== undefined && { glibcHostRecovery }),
  };
}

export const buildEnsureSidecarArgs = (target, source = "auto") => [
  ENSURE_SIDECAR,
  "--target",
  target,
  "--source",
  source,
];
export const buildPackagingPreflightArgs = (target) => [
  PREFLIGHT,
  "--json",
  "--require-binary",
  "--target",
  target,
];
const progress = (c, m) => (c.json ? Proc.stderr : Proc.stdout).write(`${m}\n`);

function buildLinuxDesktop(c, stageTmpDir, outDir) {
  const args = [
    BUILD_SCRIPT,
    "--platform",
    "linux",
    "--target",
    "dir",
    "--arch",
    c.arch,
    "--keep-stage",
    "--output-dir",
    outDir,
  ];
  if (c.skipBuild) args.push("--skip-build");
  if (c.verbose) args.push("--verbose");
  const r = RC.spawnUtf8(Proc.execPath, args, {
    cwd: RC.REPO_ROOT,
    env: { ...Proc.env, TMPDIR: stageTmpDir },
    maxBuffer: 67_108_864,
  });
  const unpacked = c.arch === "x64" ? "linux-unpacked" : "linux-arm64-unpacked";
  if (r.status === 0) return { sourceDir: Path.join(outDir, unpacked) };
  const hostGlibc = detectHostGlibc();
  const tails = {
    stdoutTail: RC.tailText(r.stdout, 4000),
    stderrTail: RC.tailText(r.stderr, 4000),
  };
  must(
    !isHostGlibcCeilingFailure({ hostGlibc, output: `${r.stdout ?? ""}\n${r.stderr ?? ""}` }),
    "Desktop build failed.",
    tails,
  );
  const dirs = FS.readdirSync(stageTmpDir, { withFileTypes: true }).filter(
    (e) => e.isDirectory() && e.name.startsWith(STAGE_PREFIX),
  );
  must(dirs.length !== 1, `Expected one ${STAGE_PREFIX}* dir, found ${dirs.length}.`);
  const unpackedDir = Path.join(stageTmpDir, dirs[0].name, "app/dist", unpacked);
  must(!FS.existsSync(unpackedDir), `Recovered payload missing ${unpackedDir}.`);
  return {
    sourceDir: unpackedDir,
    glibcHostRecovery: {
      applied: true,
      hostGlibc,
      maxRequiredGlibc: null,
      buildCeiling: BUILD_CEILING,
    },
  };
}

function printReport(c, r) {
  if (c.json) {
    Proc.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return;
  }
  if (r.dryRun)
    Proc.stdout.write(`Dry run (${r.action}):\n${r.plan.map((s) => `  - ${s}`).join("\n")}\n`);
  else if (r.action === "uninstall")
    Proc.stdout.write(
      `Uninstall complete.\n${r.removed.length ? r.removed.map((p) => `  removed ${p}`).join("\n") : "  nothing to remove"}\n`,
    );
  else
    Proc.stdout.write(
      `Installed Takt (${r.profile}, ${r.arch}) into ${r.home}\n  app ${r.paths.appDir}\n  launcher ${r.paths.desktopLauncherPath}\n`,
    );
}

async function main() {
  const raw = Proc.argv.slice(2);
  let c;
  try {
    c = parseArgs(raw);
  } catch (e) {
    if (!(e instanceof RC.UsageError)) throw e;
    if (raw.includes("--json"))
      Proc.stdout.write(`${JSON.stringify({ ok: false, usageError: e.message }, null, 2)}\n`);
    Proc.stderr.write(`${e.message}\n\n${HELP}\n`);
    return 2;
  }
  if (c.help) {
    Proc.stdout.write(`${HELP}\n`);
    return 0;
  }
  const home = c.home ?? OS.homedir();
  validatePath("HOME", home, true);
  const [paths, action] = [resolveInstallPaths(home), c.uninstall ? "uninstall" : "install"];
  const common = { ok: true, action, profile: c.profile, arch: c.arch, home: paths.home, paths };
  try {
    if (c.dryRun) {
      const plan = c.uninstall
        ? [
            `Remove ${paths.appDir}, launchers, desktop entry, icons`,
            "Preserve .t3, .t3-sap-ade, .config/t3code-sap-ade",
          ]
        : [
            c.prebuiltDir
              ? `Install from ${c.prebuiltDir}`
              : `Ensure sidecar, preflight & build linux-${c.arch}`,
            `Swap into ${paths.appDir} & write launchers/icon/manifest`,
          ];
      printReport(c, { ...common, dryRun: true, plan });
      return 0;
    }
    if (c.uninstall) {
      printReport(c, { ...common, ...uninstallLocalLinux(paths) });
      return 0;
    }
    if (!c.prebuiltDir) {
      const target = `linux-${c.arch}`;
      let fail;
      for (const src of ["auto", "local-build"]) {
        progress(c, `Ensuring sidecar ${target} (--source ${src})...`);
        const r = RC.spawnUtf8(Proc.execPath, buildEnsureSidecarArgs(target, src), {
          cwd: RC.REPO_ROOT,
        });
        if (r.status === 0) {
          fail = undefined;
          break;
        }
        fail = r;
      }
      must(Boolean(fail), `Could not ensure sidecar for ${target}.`, {
        stdoutTail: RC.tailText(fail?.stdout, 4000),
        stderrTail: RC.tailText(fail?.stderr, 4000),
      });
      const pre = RC.spawnUtf8(Proc.execPath, buildPackagingPreflightArgs(target), {
        cwd: RC.REPO_ROOT,
      });
      must(pre.status !== 0, "Desktop packaging preflight failed.", {
        stdoutTail: RC.tailText(pre.stdout, 4000),
        stderrTail: RC.tailText(pre.stderr, 4000),
      });
    }
    let runRoot;
    try {
      let build;
      if (c.prebuiltDir) build = { sourceDir: c.prebuiltDir };
      else {
        const base =
          !Proc.env.TMPDIR || Proc.env.TMPDIR === "/tmp" ? DEFAULT_TMP_BASE : Proc.env.TMPDIR;
        FS.mkdirSync(base, { recursive: true });
        runRoot = FS.mkdtempSync(Path.join(base, "sap-ade-install-"));
        const [stDir, outDir] = [Path.join(runRoot, "stage-tmp"), Path.join(runRoot, "out")];
        FS.mkdirSync(stDir, { recursive: true });
        FS.mkdirSync(outDir, { recursive: true });
        progress(c, `Building Linux desktop bundle (--target dir --arch ${c.arch})...`);
        build = buildLinuxDesktop(c, stDir, outDir);
      }
      const opts = {
        paths,
        arch: c.arch,
        profile: c.profile,
        verbose: c.verbose,
        hostGlibc: detectHostGlibc(),
        glibcHostRecovery: build.glibcHostRecovery,
      };
      printReport(c, installFromPrebuiltDir(build.sourceDir, opts));
      return 0;
    } finally {
      if (runRoot) FS.rmSync(runRoot, { recursive: true, force: true });
    }
  } catch (e) {
    const fail = e instanceof InstallError ? e : new InstallError(RC.errMsg(e));
    const rep = {
      ok: false,
      action,
      profile: c.profile,
      arch: c.arch,
      home: paths.home,
      error: fail.message,
      ...fail.details,
    };
    if (c.json) Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
    else
      Proc.stderr.write(
        `${fail.message}\n${fail.details?.stderrTail ?? ""}${fail.details?.stdoutTail ?? ""}`,
      );
    return 1;
  }
}

if (import.meta.main) {
  main()
    .then((code) => Proc.exit(code))
    .catch((e) => {
      Proc.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
      Proc.exit(1);
    });
}
