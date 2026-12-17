#!/usr/bin/env node
// Unit and end-to-end tests for install-local-linux.mjs. Every test works in a
// throwaway home under os.tmpdir() and never touches the real $HOME.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";

const SCRIPT_PATH = NodePath.join(
  NodePath.dirname(new URL(import.meta.url).pathname),
  "install-local-linux.mjs",
);
const MODULE = await import(new URL("./install-local-linux.mjs", import.meta.url).href);
const TEMP_DIRECTORIES = [];

const temporaryDirectory = () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-install-test-"));
  TEMP_DIRECTORIES.push(directory);
  return directory;
};

const write = (root, relativePath, contents, mode) => {
  const filePath = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents);
  if (mode !== undefined) NodeFS.chmodSync(filePath, mode);
  return filePath;
};

const elfHeader = (arch) => {
  const header = Buffer.alloc(64);
  header[0] = 0x7f;
  header[1] = 0x45;
  header[2] = 0x4c;
  header[3] = 0x46;
  header[4] = 2; // ELFCLASS64
  header[5] = 1; // little-endian
  const machine = arch === "arm64" ? 0xb7 : 0x3e;
  header[18] = machine & 0xff;
  header[19] = (machine >> 8) & 0xff;
  return header;
};

const STUB_T3CODE = `#!/bin/sh
echo "T3CODE_FEATURE_FLAGS=\${T3CODE_FEATURE_FLAGS-}"
echo "T3CODE_DISABLE_AUTO_UPDATE=\${T3CODE_DISABLE_AUTO_UPDATE-}"
echo "T3CODE_HOME=\${T3CODE_HOME-}"
echo "T3CODE_DESKTOP_LAUNCHER_PATH=\${T3CODE_DESKTOP_LAUNCHER_PATH-}"
for arg in "$@"; do echo "ARG:$arg"; done
`;

const makeSyntheticApp = (root, arch, { t3code = STUB_T3CODE } = {}) => {
  write(root, "t3code", t3code, 0o755);
  write(root, "resources/app.asar", "asar-payload");
  write(root, "resources/resource-monitor/t3-resource-monitor", "#!/bin/sh\nexit 0\n", 0o755);
  const sidecar = write(
    root,
    `resources/sap-ade/bin/linux-${arch}/sap-ade-sidecar`,
    elfHeader(arch),
    0o755,
  );
  return { root, sidecar };
};

const runCli = (args, env = {}) =>
  NodeChildProcess.spawnSync(NodeProcess.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    env: { ...NodeProcess.env, ...env },
    maxBuffer: 32 * 1024 * 1024,
  });

const runLauncher = (launcherPath, env) => {
  const childEnv = { ...NodeProcess.env, ...env };
  delete childEnv.T3CODE_FEATURE_FLAGS;
  delete childEnv.T3CODE_DISABLE_AUTO_UPDATE;
  delete childEnv.T3CODE_HOME;
  delete childEnv.XDG_CONFIG_HOME;
  Object.assign(childEnv, env);
  const result = NodeChildProcess.spawnSync(launcherPath, [], {
    encoding: "utf8",
    env: childEnv,
  });
  NodeAssert.equal(result.status, 0, `launcher failed: ${result.stderr}`);
  return result.stdout;
};

const envValue = (stdout, key) => {
  const line = stdout.split("\n").find((entry) => entry.startsWith(`${key}=`));
  return line === undefined ? undefined : line.slice(key.length + 1);
};

NodeTest.after(() => {
  for (const directory of TEMP_DIRECTORIES) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

NodeTest.test("parseArgs reads defaults and every supported flag", () => {
  const defaults = MODULE.parseArgs([]);
  NodeAssert.equal(defaults.profile, "shared");
  NodeAssert.equal(defaults.arch, "x64");
  NodeAssert.equal(defaults.home, undefined);
  NodeAssert.equal(defaults.prebuiltDir, undefined);
  NodeAssert.equal(defaults.dryRun, false);
  NodeAssert.equal(defaults.uninstall, false);
  NodeAssert.equal(defaults.json, false);
  NodeAssert.equal(defaults.verbose, false);
  NodeAssert.equal(defaults.skipBuild, false);

  const home = NodePath.join(NodeOS.tmpdir(), "parse-home");
  const all = MODULE.parseArgs([
    "--dry-run",
    "--uninstall",
    "--profile",
    "isolated",
    "--arch",
    "arm64",
    "--skip-build",
    "--verbose",
    "--json",
    "--prebuilt-dir",
    NodePath.join(NodeOS.tmpdir(), "prebuilt"),
    "--home",
    home,
  ]);
  NodeAssert.equal(all.dryRun, true);
  NodeAssert.equal(all.uninstall, true);
  NodeAssert.equal(all.profile, "isolated");
  NodeAssert.equal(all.arch, "arm64");
  NodeAssert.equal(all.skipBuild, true);
  NodeAssert.equal(all.verbose, true);
  NodeAssert.equal(all.json, true);
  NodeAssert.equal(all.prebuiltDir, NodePath.join(NodeOS.tmpdir(), "prebuilt"));
  NodeAssert.equal(all.home, home);

  NodeAssert.equal(MODULE.parseArgs(["-h"]).help, true);
  NodeAssert.equal(MODULE.parseArgs(["--help"]).help, true);
});

NodeTest.test("parseArgs rejects invalid values and inputs", () => {
  NodeAssert.throws(() => MODULE.parseArgs(["--profile", "team"]), /Invalid --profile/);
  NodeAssert.throws(() => MODULE.parseArgs(["--arch", "ia32"]), /Invalid --arch/);
  NodeAssert.throws(() => MODULE.parseArgs(["--profile"]), /requires a value/);
  NodeAssert.throws(() => MODULE.parseArgs(["--home", "--json"]), /requires a value/);
  NodeAssert.throws(() => MODULE.parseArgs(["--unknown"]), /Unknown option/);
  NodeAssert.throws(() => MODULE.parseArgs(["stray"]), /Unexpected positional argument/);
  NodeAssert.throws(
    () => MODULE.parseArgs(["--home", "relative/path"]),
    /must be an absolute path/,
  );
  NodeAssert.throws(
    () => MODULE.parseArgs(["--home", `${NodeOS.tmpdir()}/new\nline`]),
    /control character/,
  );
  NodeAssert.throws(
    () => MODULE.parseArgs(["--prebuilt-dir", `${NodeOS.tmpdir()}/bad\u0001path`]),
    /control character/,
  );
  NodeAssert.throws(
    () => MODULE.parseArgs(["--home", `${NodeOS.tmpdir()}/nul\u0000byte`]),
    /control character/,
  );
});

NodeTest.test("compareVersions, parseLddGlibcVersion, isHostGlibcCeilingFailure", () => {
  NodeAssert.ok(MODULE.compareVersions("2.44", "2.39") > 0);
  NodeAssert.ok(MODULE.compareVersions("2.39", "2.39") === 0);
  NodeAssert.ok(MODULE.compareVersions("2.31", "2.39") < 0);
  NodeAssert.ok(MODULE.compareVersions("2.39.1", "2.39") > 0);

  NodeAssert.equal(MODULE.parseLddGlibcVersion("ldd (GNU libc) 2.44"), "2.44");
  NodeAssert.equal(MODULE.parseLddGlibcVersion("ldd (Ubuntu GLIBC 2.39-0ubuntu8.3) 2.39"), "2.39");
  NodeAssert.equal(MODULE.parseLddGlibcVersion("not a version"), undefined);

  const ceiling = "requires GLIBC_2.42, exceeding build ceiling 2.39";
  NodeAssert.equal(MODULE.isHostGlibcCeilingFailure({ hostGlibc: "2.44", output: ceiling }), true);
  NodeAssert.equal(MODULE.isHostGlibcCeilingFailure({ hostGlibc: "2.39", output: ceiling }), false);
  NodeAssert.equal(
    MODULE.isHostGlibcCeilingFailure({ hostGlibc: "2.44", output: "unrelated build error" }),
    false,
  );
  NodeAssert.equal(
    MODULE.isHostGlibcCeilingFailure({ hostGlibc: "not-a-version", output: ceiling }),
    false,
  );
});

NodeTest.test("launchers and desktop entries differ between shared and isolated", () => {
  const home = temporaryDirectory();
  const paths = MODULE.resolveInstallPaths(home);

  const sharedDesktop = MODULE.renderDesktopLauncher(paths, "shared");
  NodeAssert.match(sharedDesktop, /^#!\/usr\/bin\/env bash/);
  NodeAssert.ok(sharedDesktop.includes('export T3CODE_DISABLE_AUTO_UPDATE="true"'));
  NodeAssert.ok(
    sharedDesktop.includes(`export T3CODE_DESKTOP_LAUNCHER_PATH="${paths.desktopLauncherPath}"`),
  );
  NodeAssert.ok(sharedDesktop.includes(`exec "${paths.appDir}/t3code" "$@"`));
  NodeAssert.ok(!sharedDesktop.includes("--user-data-dir"));
  NodeAssert.ok(!sharedDesktop.includes("T3CODE_HOME"));
  NodeAssert.ok(sharedDesktop.includes("*,sap_ade,*)"));

  const isolatedDesktop = MODULE.renderDesktopLauncher(paths, "isolated");
  NodeAssert.ok(
    isolatedDesktop.includes(`T3CODE_HOME="\${T3CODE_HOME:-${paths.home}/.t3-sap-ade}"`),
  );
  NodeAssert.ok(
    isolatedDesktop.includes(
      `USER_DATA_DIR="\${XDG_CONFIG_HOME:-${paths.home}/.config}/t3code-sap-ade"`,
    ),
  );
  NodeAssert.ok(isolatedDesktop.includes('"--user-data-dir=$USER_DATA_DIR"'));
  NodeAssert.ok(isolatedDesktop.includes('export T3CODE_DISABLE_AUTO_UPDATE="true"'));

  const sharedCli = MODULE.renderCliLauncher(paths, "shared");
  NodeAssert.ok(sharedCli.includes(`T3CODE_HOME="\${T3CODE_HOME:-${paths.home}/.t3}"`));
  NodeAssert.ok(sharedCli.includes("export ELECTRON_RUN_AS_NODE=1"));
  NodeAssert.ok(
    sharedCli.includes(
      'export T3CODE_RESOURCE_MONITOR_PATH="$APP_DIR/resources/resource-monitor/t3-resource-monitor"',
    ),
  );
  NodeAssert.ok(
    sharedCli.includes(
      'exec "$APP_DIR/t3code" "$APP_DIR/resources/app.asar/apps/server/dist/bin.mjs" "$@"',
    ),
  );

  const isolatedCli = MODULE.renderCliLauncher(paths, "isolated");
  NodeAssert.ok(isolatedCli.includes(`T3CODE_HOME="\${T3CODE_HOME:-${paths.home}/.t3-sap-ade}"`));

  const sharedEntry = MODULE.renderDesktopEntry(paths, "shared");
  NodeAssert.ok(sharedEntry.includes("Name=T3Code + SAP ADE\n"));
  NodeAssert.ok(sharedEntry.includes(`Exec=${paths.desktopLauncherPath} %U`));
  NodeAssert.ok(sharedEntry.includes(`TryExec=${paths.appDir}/t3code`));
  NodeAssert.ok(sharedEntry.includes("GenericName=SAP ABAP & Coding Agents IDE"));
  NodeAssert.ok(sharedEntry.includes("StartupWMClass=com.t3tools.T3Code"));
  NodeAssert.ok(sharedEntry.includes("Categories=Development;IDE;"));

  const isolatedEntry = MODULE.renderDesktopEntry(paths, "isolated");
  NodeAssert.ok(isolatedEntry.includes("Name=T3Code + SAP ADE (Isolated)"));

  const trickyPaths = MODULE.resolveInstallPaths("/tmp/user $HOME `id` dir");
  const trickyLauncher = MODULE.renderDesktopLauncher(trickyPaths, "isolated");
  NodeAssert.ok(trickyLauncher.includes("\\$HOME"));
  NodeAssert.ok(trickyLauncher.includes("\\`id\\`"));
  const trickyEntry = MODULE.renderDesktopEntry(trickyPaths, "shared");
  NodeAssert.ok(
    trickyEntry.includes('Exec="/tmp/user \\$HOME \\`id\\` dir/.local/bin/t3code-sap-ade" %U'),
  );

  const svg = MODULE.renderSapAdeIconSvg();
  NodeAssert.ok(svg.startsWith("<svg"));
  NodeAssert.ok(svg.includes('width="512"'));
  NodeAssert.ok(svg.includes('viewBox="0 0 512 512"'));
  NodeAssert.ok(svg.includes(">T3<"));
  NodeAssert.ok(svg.includes(">SAP<"));
  NodeAssert.ok(svg.includes("#111827"));
});

NodeTest.test("verifyPackagedSapAdePayload accepts x64 and arm64 payloads", () => {
  for (const arch of ["x64", "arm64"]) {
    const root = temporaryDirectory();
    makeSyntheticApp(root, arch);
    const payload = MODULE.verifyPackagedSapAdePayload(root, arch);
    NodeAssert.equal(payload.arch, arch);
    NodeAssert.equal(payload.sidecarMachine, arch === "arm64" ? 0xb7 : 0x3e);
    NodeAssert.ok(payload.t3codeBytes > 0);
  }
});

NodeTest.test("verifyPackagedSapAdePayload rejects broken payloads", () => {
  const missingSidecar = temporaryDirectory();
  makeSyntheticApp(missingSidecar, "x64");
  NodeFS.rmSync(NodePath.join(missingSidecar, "resources/sap-ade"), { recursive: true });
  NodeAssert.throws(
    () => MODULE.verifyPackagedSapAdePayload(missingSidecar, "x64"),
    /Missing sap-ade-sidecar sidecar/,
  );

  const nonExecutable = temporaryDirectory();
  const { sidecar } = makeSyntheticApp(nonExecutable, "x64");
  NodeFS.chmodSync(sidecar, 0o644);
  NodeAssert.throws(
    () => MODULE.verifyPackagedSapAdePayload(nonExecutable, "x64"),
    /not executable/,
  );

  const wrongArch = temporaryDirectory();
  const wrongSpec = makeSyntheticApp(wrongArch, "x64");
  NodeFS.writeFileSync(wrongSpec.sidecar, elfHeader("arm64"));
  NodeAssert.throws(
    () => MODULE.verifyPackagedSapAdePayload(wrongArch, "x64"),
    /does not match x64/,
  );

  const missingAsar = temporaryDirectory();
  makeSyntheticApp(missingAsar, "x64");
  NodeFS.rmSync(NodePath.join(missingAsar, "resources/app.asar"));
  NodeAssert.throws(
    () => MODULE.verifyPackagedSapAdePayload(missingAsar, "x64"),
    /Missing app\.asar/,
  );

  const missingMonitor = temporaryDirectory();
  makeSyntheticApp(missingMonitor, "x64");
  NodeFS.rmSync(NodePath.join(missingMonitor, "resources/resource-monitor"), { recursive: true });
  NodeAssert.throws(
    () => MODULE.verifyPackagedSapAdePayload(missingMonitor, "x64"),
    /Missing resource monitor/,
  );
});

NodeTest.test("atomicSwapDirectory installs fresh and replaces existing trees", () => {
  const freshParent = temporaryDirectory();
  const freshSource = NodePath.join(temporaryDirectory(), "source");
  write(freshSource, "a.txt", "alpha");
  const freshTarget = NodePath.join(freshParent, "app");
  const fresh = MODULE.atomicSwapDirectory(freshSource, freshTarget);
  NodeAssert.equal(fresh.replaced, false);
  NodeAssert.equal(NodeFS.readFileSync(NodePath.join(freshTarget, "a.txt"), "utf8"), "alpha");
  NodeAssert.deepEqual(
    NodeFS.readdirSync(freshParent).filter((entry) => entry.startsWith(".app.")),
    [],
  );

  const replaceParent = temporaryDirectory();
  const replaceTarget = NodePath.join(replaceParent, "app");
  write(replaceTarget, "old.txt", "old");
  const replaceSource = NodePath.join(temporaryDirectory(), "source");
  write(replaceSource, "new.txt", "new");
  const replaced = MODULE.atomicSwapDirectory(replaceSource, replaceTarget);
  NodeAssert.equal(replaced.replaced, true);
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(replaceTarget, "new.txt")));
  NodeAssert.ok(!NodeFS.existsSync(NodePath.join(replaceTarget, "old.txt")));
  NodeAssert.deepEqual(
    NodeFS.readdirSync(replaceParent).filter((entry) => entry.startsWith(".app.")),
    [],
  );
});

NodeTest.test("installFromPrebuiltDir installs payload, launchers, icon, and manifest", () => {
  const home = temporaryDirectory();
  const prebuilt = NodePath.join(temporaryDirectory(), "linux-unpacked");
  makeSyntheticApp(prebuilt, "x64");
  const paths = MODULE.resolveInstallPaths(home);
  const report = MODULE.installFromPrebuiltDir(prebuilt, {
    paths,
    arch: "x64",
    profile: "shared",
  });
  NodeAssert.equal(report.ok, true);
  NodeAssert.equal(report.swap.replaced, false);
  NodeAssert.ok(NodeFS.existsSync(paths.appDir));
  NodeAssert.ok(NodeFS.existsSync(paths.manifestPath));
  const manifest = JSON.parse(NodeFS.readFileSync(paths.manifestPath, "utf8"));
  NodeAssert.equal(manifest.profile, "shared");
  NodeAssert.equal(manifest.arch, "x64");
  NodeAssert.equal((NodeFS.statSync(paths.manifestPath).mode & 0o777).toString(8), "600");
  NodeAssert.equal((NodeFS.statSync(paths.desktopLauncherPath).mode & 0o777).toString(8), "755");
  NodeAssert.equal((NodeFS.statSync(paths.cliLauncherPath).mode & 0o777).toString(8), "755");
  NodeAssert.equal((NodeFS.statSync(paths.desktopEntryPath).mode & 0o777).toString(8), "644");
});

NodeTest.test("uninstallLocalLinux removes installed files but preserves user data", () => {
  const home = temporaryDirectory();
  const prebuilt = NodePath.join(temporaryDirectory(), "linux-unpacked");
  makeSyntheticApp(prebuilt, "x64");
  const paths = MODULE.resolveInstallPaths(home);
  MODULE.installFromPrebuiltDir(prebuilt, { paths, arch: "x64", profile: "shared" });
  write(home, ".t3/sentinel", "keep");
  write(home, ".t3-sap-ade/sentinel", "keep");

  const result = MODULE.uninstallLocalLinux(paths);
  NodeAssert.ok(result.removed.includes(paths.appDir));
  NodeAssert.ok(!NodeFS.existsSync(paths.appDir));
  NodeAssert.ok(!NodeFS.existsSync(paths.manifestPath));
  NodeAssert.ok(!NodeFS.existsSync(paths.desktopLauncherPath));
  NodeAssert.ok(!NodeFS.existsSync(paths.cliLauncherPath));
  NodeAssert.ok(!NodeFS.existsSync(paths.desktopEntryPath));
  NodeAssert.ok(!NodeFS.existsSync(paths.iconSvgPath));
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(home, ".t3/sentinel")));
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(home, ".t3-sap-ade/sentinel")));
});

NodeTest.test("CLI --dry-run --json writes nothing under the target home", () => {
  const home = temporaryDirectory();
  const result = runCli(["--dry-run", "--json", "--home", home]);
  NodeAssert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  NodeAssert.equal(report.ok, true);
  NodeAssert.equal(report.dryRun, true);
  NodeAssert.ok(Array.isArray(report.plan) && report.plan.length > 0);
  NodeAssert.deepEqual(NodeFS.readdirSync(home), []);
});

NodeTest.test("CLI installs a prebuilt payload and the launcher wires the isolated profile", () => {
  const home = temporaryDirectory();
  const prebuilt = NodePath.join(temporaryDirectory(), "linux-unpacked");
  makeSyntheticApp(prebuilt, "x64");

  const result = runCli([
    "--prebuilt-dir",
    prebuilt,
    "--home",
    home,
    "--profile",
    "isolated",
    "--json",
  ]);
  NodeAssert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  NodeAssert.equal(report.ok, true);
  NodeAssert.equal(report.profile, "isolated");
  if (report.icons.tool === undefined) {
    NodeAssert.equal(report.warnings.length, 1);
    NodeAssert.match(report.warnings[0], /rsvg-convert/);
  } else {
    NodeAssert.equal(report.warnings.length, 0);
  }

  const paths = MODULE.resolveInstallPaths(home);
  for (const installed of [
    NodePath.join(paths.appDir, "t3code"),
    NodePath.join(paths.appDir, "resources/app.asar"),
    NodePath.join(paths.appDir, "resources/resource-monitor/t3-resource-monitor"),
    NodePath.join(paths.appDir, "resources/sap-ade/bin/linux-x64/sap-ade-sidecar"),
    paths.desktopLauncherPath,
    paths.cliLauncherPath,
    paths.desktopEntryPath,
    paths.iconSvgPath,
    paths.manifestPath,
  ]) {
    NodeAssert.ok(NodeFS.existsSync(installed), `missing ${installed}`);
  }
  NodeAssert.equal((NodeFS.statSync(paths.desktopLauncherPath).mode & 0o777).toString(8), "755");
  NodeAssert.equal((NodeFS.statSync(paths.cliLauncherPath).mode & 0o777).toString(8), "755");
  NodeAssert.equal((NodeFS.statSync(paths.desktopEntryPath).mode & 0o777).toString(8), "644");
  NodeAssert.equal((NodeFS.statSync(paths.manifestPath).mode & 0o777).toString(8), "600");

  const isolated = runLauncher(paths.desktopLauncherPath, {});
  NodeAssert.equal(envValue(isolated, "T3CODE_FEATURE_FLAGS"), "sap_ade");
  NodeAssert.equal(envValue(isolated, "T3CODE_DISABLE_AUTO_UPDATE"), "true");
  NodeAssert.equal(envValue(isolated, "T3CODE_HOME"), NodePath.join(home, ".t3-sap-ade"));
  NodeAssert.ok(isolated.includes(`ARG:--user-data-dir=${home}/.config/t3code-sap-ade`));

  const existingFlag = runLauncher(paths.desktopLauncherPath, {
    T3CODE_FEATURE_FLAGS: "foo,sap_ade",
  });
  NodeAssert.equal(envValue(existingFlag, "T3CODE_FEATURE_FLAGS"), "foo,sap_ade");

  const appendedFlag = runLauncher(paths.desktopLauncherPath, { T3CODE_FEATURE_FLAGS: "foo" });
  NodeAssert.equal(envValue(appendedFlag, "T3CODE_FEATURE_FLAGS"), "foo,sap_ade");
});

NodeTest.test("CLI --uninstall removes everything it installed and keeps user data", () => {
  const home = temporaryDirectory();
  const prebuilt = NodePath.join(temporaryDirectory(), "linux-unpacked");
  makeSyntheticApp(prebuilt, "x64");
  const install = runCli(["--prebuilt-dir", prebuilt, "--home", home, "--json"]);
  NodeAssert.equal(install.status, 0, install.stderr);
  write(home, ".t3/sentinel", "keep");
  write(home, ".t3-sap-ade/sentinel", "keep");

  const result = runCli(["--uninstall", "--home", home, "--json"]);
  NodeAssert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  NodeAssert.equal(report.ok, true);
  NodeAssert.equal(report.action, "uninstall");

  const paths = MODULE.resolveInstallPaths(home);
  for (const removed of [
    paths.appDir,
    paths.manifestPath,
    paths.desktopLauncherPath,
    paths.cliLauncherPath,
    paths.desktopEntryPath,
    paths.iconSvgPath,
  ]) {
    NodeAssert.ok(!NodeFS.existsSync(removed), `still present: ${removed}`);
  }
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(home, ".t3/sentinel")));
  NodeAssert.ok(NodeFS.existsSync(NodePath.join(home, ".t3-sap-ade/sentinel")));
});

NodeTest.test("install-local-linux.mjs never shells out", () => {
  const source = NodeFS.readFileSync(SCRIPT_PATH, "utf8");
  NodeAssert.ok(!source.includes("shell: true"));
  NodeAssert.ok(!source.includes("execSync("));
});

NodeTest.test(
  "buildEnsureSidecarArgs and buildPackagingPreflightArgs target the requested Linux arch",
  () => {
    const ensureArgs = MODULE.buildEnsureSidecarArgs("linux-x64", "auto");
    NodeAssert.equal(ensureArgs.length, 5);
    NodeAssert.match(ensureArgs[0], /ensure-sidecar\.mjs$/);
    NodeAssert.deepEqual(ensureArgs.slice(1), ["--target", "linux-x64", "--source", "auto"]);

    const localBuildArgs = MODULE.buildEnsureSidecarArgs("linux-arm64", "local-build");
    NodeAssert.match(localBuildArgs[0], /ensure-sidecar\.mjs$/);
    NodeAssert.deepEqual(localBuildArgs.slice(1), [
      "--target",
      "linux-arm64",
      "--source",
      "local-build",
    ]);

    const preflightArgs = MODULE.buildPackagingPreflightArgs("linux-x64");
    NodeAssert.match(preflightArgs[0], /verify-desktop-packaging\.mjs$/);
    NodeAssert.deepEqual(preflightArgs.slice(1), [
      "--json",
      "--require-binary",
      "--target",
      "linux-x64",
    ]);
  },
);
