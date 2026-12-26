// Staging server + Vite web process-group lifecycle manager with guaranteed teardown verification.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "../lib/releaseCommon.mjs";
import { assertPortAvailable, isPortOccupied, reserveFreeLoopbackPort } from "./config.mjs";
const [CP, FS, Path, Proc] = [NodeChildProcess, NodeFS, NodePath, NodeProcess];

const LOOPBACK = "127.0.0.1";
export const SERVER_READY_PATH = "/.well-known/t3/environment";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STRIP_ENV =
  "HOST VITE_HTTP_URL VITE_WS_URL T3_SERVICE_LAUNCHER_CONTEXT T3_BOOT_SERVICE_UNIT T3CODE_LAN T3CODE_DESKTOP_WS_URL".split(
    " ",
  );

export function buildStagingChildEnv(o) {
  const {
    baseEnv = Proc.env,
    vpBinaryPath,
    sidecarPath,
    baseDir,
    serverPort,
    webPort,
    webOrigin,
  } = o;
  const platform = o.platform ?? Proc.platform;
  const rawFlags = String(baseEnv.T3CODE_FEATURE_FLAGS ?? "")
    .split(",")
    .map((s) => s.trim());
  const flags = rawFlags.filter((s) => s && !s.startsWith("sap_ade="));
  if (!flags.includes("sap_ade")) flags.push("sap_ade");
  const sep = platform === "win32" ? ";" : ":";
  const pathVal = [Path.dirname(vpBinaryPath), baseEnv.PATH ?? ""].filter(Boolean).join(sep);
  const env = {
    ...baseEnv,
    PATH: pathVal,
    PORT: String(webPort),
    T3CODE_PORT: String(serverPort),
    T3CODE_HOME: baseDir,
    T3CODE_HOST: LOOPBACK,
    T3CODE_DEV_WEB_HOST: LOOPBACK,
    T3CODE_NO_BROWSER: "1",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_SINGLE_ORIGIN_DEV: "1",
    VITE_DEV_SERVER_URL: webOrigin,
    SAP_ADE_ENGINE: "go",
    SAP_ADE_SIDECAR_PATH: sidecarPath,
    T3CODE_FEATURE_FLAGS: flags.join(","),
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    T3CODE_PORT_OFFSET: String(webPort - 5733),
  };
  for (const k of STRIP_ENV) delete env[k];
  return env;
}

async function terminateProcessGroup(child) {
  const pid = child?.pid;
  if (!pid) return;
  const posix = Proc.platform !== "win32";
  const alive = () => {
    if (!posix) return child.exitCode === null && child.signalCode === null;
    for (const p of [-pid, pid]) {
      try {
        Proc.kill(p, 0);
        return true;
      } catch {}
    }
    return false;
  };
  for (const [sig, ms] of [
    ["SIGTERM", 5_000],
    ["SIGKILL", 2_000],
  ]) {
    try {
      if (posix) Proc.kill(-pid, sig);
      else child.kill(sig);
    } catch {
      try {
        child.kill(sig);
      } catch {}
    }
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!alive()) return;
      await sleep(100);
    }
  }
}

async function waitForReady(url, { timeoutMs, earlyExit }) {
  const end = Date.now() + timeoutMs;
  let lastErr = "No response yet";
  while (Date.now() < end) {
    const probe = fetch(url, { signal: AbortSignal.timeout(4_000) })
      .then(async (r) => {
        const txt = await r.text();
        if (r.ok && txt.includes("environmentId")) return { ready: true };
        lastErr = `HTTP ${r.status}: ${txt.slice(0, 200)}`;
        return { ready: false };
      })
      .catch((e) => {
        lastErr = RC.errMsg(e);
        return { ready: false };
      });
    const res = await Promise.race([earlyExit.then((info) => ({ exited: true, info })), probe]);
    if (res.exited) {
      const { label, code, signal, tail } = res.info;
      throw new Error(`Staging (${label}) exited early (${code}/${signal}).\n${tail}`);
    }
    if (res.ready) return;
    await sleep(400);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}. Last: ${lastErr}`);
}

export async function startStagingStack(o) {
  const { repoRoot, baseDir, serverPort, authToken, sidecarPath, vpBinaryPath, onSpawned } = o;
  await assertPortAvailable(serverPort);
  const webPort = await reserveFreeLoopbackPort(new Set([serverPort]));
  const [webOrigin, serverOrigin] = [
    `http://${LOOPBACK}:${webPort}`,
    `http://${LOOPBACK}:${serverPort}`,
  ];
  const envOpts = { vpBinaryPath, sidecarPath, baseDir, serverPort, webPort, webOrigin };
  const childEnv = buildStagingChildEnv(envOpts);
  const logs = { server: "", web: "" };
  const spawnGroup = (label, cmd, args, cwd, extra = {}) => {
    const opts = {
      cwd,
      env: { ...childEnv, ...extra },
      detached: Proc.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    };
    const ch = CP.spawn(cmd, args, opts);
    const add = (buf) => {
      const s = buf
        .toString("utf8")
        .replaceAll(authToken, "[REDACTED]")
        .replace(/pairingUrl:\s*\S+/gi, "pairingUrl: [REDACTED]");
      logs[label] = `${logs[label]}${s}`.slice(-8_000);
    };
    ch.stdout?.on("data", add);
    ch.stderr?.on("data", add);
    return ch;
  };
  const srvA = [
    "src/bin.ts",
    "--port",
    String(serverPort),
    "--host",
    LOOPBACK,
    "--base-dir",
    baseDir,
    "--dev-url",
    webOrigin,
    "--no-browser",
  ];
  const srvEnv = { T3CODE_DEV_ALLOWED_ORIGINS: webOrigin, T3CODE_DEV_AUTH_TOKEN: authToken };
  const srv = spawnGroup("server", Proc.execPath, srvA, Path.join(repoRoot, "apps/server"), srvEnv);
  const web = spawnGroup(
    "web",
    vpBinaryPath,
    ["dev", "--host", LOOPBACK, "--port", String(webPort)],
    Path.join(repoRoot, "apps/web"),
  );
  let [tdPromise, tearing] = [null, false];
  const teardown = () =>
    (tdPromise ??= (async () => {
      tearing = true;
      await Promise.all([terminateProcessGroup(web), terminateProcessGroup(srv)]);
      const end = Date.now() + 5_000;
      while (
        Date.now() < end &&
        ((await isPortOccupied(serverPort)) || (await isPortOccupied(webPort)))
      )
        await sleep(150);
      try {
        FS.rmSync(baseDir, { recursive: true, force: true });
      } catch {}
      const [sBusy, wBusy] = await Promise.all([
        isPortOccupied(serverPort),
        isPortOccupied(webPort),
      ]);
      const exists = FS.existsSync(baseDir);
      const details = [
        ...(sBusy ? [`Server port ${serverPort} occupied.`] : []),
        ...(wBusy ? [`Web port ${webPort} occupied.`] : []),
        ...(exists ? [`Temp dir ${baseDir} still exists.`] : []),
      ];
      return {
        verified: !details.length,
        serverPortFree: !sBusy,
        webPortFree: !wBusy,
        baseDirRemoved: !exists,
        details,
      };
    })());
  const handle = { serverPort, webPort, serverOrigin, webOrigin, logs, teardown };
  onSpawned?.(handle);
  const earlyExit = new Promise((resolve) => {
    const onExit = (label) => (code, signal) =>
      !tearing && resolve({ label, code, signal, tail: logs[label] });
    srv.once("exit", onExit("server"));
    web.once("exit", onExit("web"));
  });
  try {
    await waitForReady(`${serverOrigin}${SERVER_READY_PATH}`, { timeoutMs: 180_000, earlyExit });
    await waitForReady(`${webOrigin}${SERVER_READY_PATH}`, { timeoutMs: 180_000, earlyExit });
  } catch (e) {
    await teardown();
    throw e;
  }
  return handle;
}
