// Staging server + Vite web process-group lifecycle manager with guaranteed teardown verification.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { assertPortAvailable, isPortOccupied, reserveFreeLoopbackPort } from "./config.mjs";

const BASE_WEB_PORT = 5733;
const LOOPBACK_HOST = "127.0.0.1";
const READY_TIMEOUT_MS = 180_000;
const SHUTDOWN_GRACE_MS = 5_000;
export const SERVER_READY_PATH = "/.well-known/t3/environment";

export function buildStagingChildEnv({
  baseEnv = NodeProcess.env,
  vpBinaryPath,
  sidecarPath,
  baseDir,
  serverPort,
  webPort,
  webOrigin,
  platform = NodeProcess.platform,
}) {
  const vpBinDir = NodePath.dirname(vpBinaryPath);
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const existingFlags = String(baseEnv.T3CODE_FEATURE_FLAGS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && !entry.startsWith("sap_ade="));
  if (!existingFlags.includes("sap_ade")) {
    existingFlags.push("sap_ade");
  }
  const env = {
    ...baseEnv,
    PATH: [vpBinDir, baseEnv.PATH ?? ""].filter(Boolean).join(pathDelimiter),
    PORT: String(webPort),
    T3CODE_PORT: String(serverPort),
    T3CODE_HOME: baseDir,
    T3CODE_HOST: LOOPBACK_HOST,
    T3CODE_DEV_WEB_HOST: LOOPBACK_HOST,
    T3CODE_NO_BROWSER: "1",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_SINGLE_ORIGIN_DEV: "1",
    VITE_DEV_SERVER_URL: webOrigin,
    SAP_ADE_ENGINE: "go",
    SAP_ADE_SIDECAR_PATH: sidecarPath,
    T3CODE_FEATURE_FLAGS: existingFlags.join(","),
    T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
    T3CODE_PORT_OFFSET: String(webPort - BASE_WEB_PORT),
  };
  delete env.HOST;
  delete env.VITE_HTTP_URL;
  delete env.VITE_WS_URL;
  delete env.T3_SERVICE_LAUNCHER_CONTEXT;
  delete env.T3_BOOT_SERVICE_UNIT;
  delete env.T3CODE_LAN;
  delete env.T3CODE_DESKTOP_WS_URL;
  return env;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessGroupAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    NodeProcess.kill(-pid, 0);
    return true;
  } catch {
    try {
      NodeProcess.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}

async function terminateProcessGroup(child) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  const isPosix = NodeProcess.platform !== "win32";
  const isAlive = () =>
    isPosix ? isProcessGroupAlive(pid) : child.exitCode === null && child.signalCode === null;

  const sendSignal = (signal) => {
    try {
      if (isPosix) {
        NodeProcess.kill(-pid, signal);
      } else {
        child.kill(signal);
      }
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Already exited.
      }
    }
  };

  sendSignal("SIGTERM");
  const deadline = Date.now() + SHUTDOWN_GRACE_MS;
  while (Date.now() < deadline) {
    if (!isAlive()) {
      return;
    }
    await sleep(100);
  }

  sendSignal("SIGKILL");
  const killDeadline = Date.now() + 2_000;
  while (Date.now() < killDeadline) {
    if (!isAlive()) return;
    await sleep(100);
  }
}

async function waitForUrlReady(url, { timeoutMs, earlyExitPromise, predicate }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "No response yet";

  while (Date.now() < deadline) {
    const raced = await Promise.race([
      earlyExitPromise.then((info) => ({ exited: true, info })),
      (async () => {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(4_000) });
          const text = await response.text();
          if (response.ok && (!predicate || predicate(text, response))) {
            return { ready: true, text, status: response.status };
          }
          lastError = `HTTP ${response.status}: ${text.slice(0, 200)}`;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
        return { ready: false };
      })(),
    ]);

    if (raced.exited) {
      throw new Error(
        `Staging child process (${raced.info.label}) exited prematurely with code ${raced.info.code ?? "null"} signal ${raced.info.signal ?? "null"}. Last tail:\n${raced.info.tail}`,
      );
    }
    if (raced.ready) {
      return raced;
    }
    await sleep(400);
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}. Last error: ${lastError}`);
}

export async function startStagingStack({
  repoRoot,
  baseDir,
  serverPort,
  authToken,
  sidecarPath,
  vpBinaryPath,
  onSpawned,
}) {
  await assertPortAvailable(serverPort);
  const webPort = await reserveFreeLoopbackPort(new Set([serverPort]));
  const webOrigin = `http://${LOOPBACK_HOST}:${webPort}`;
  const serverOrigin = `http://${LOOPBACK_HOST}:${serverPort}`;

  const childEnv = buildStagingChildEnv({
    baseEnv: NodeProcess.env,
    vpBinaryPath,
    sidecarPath,
    baseDir,
    serverPort,
    webPort,
    webOrigin,
  });

  // Launch server and Vite directly (never via `vp run` / `pnpm`, which can mutate pnpm-lock.yaml).
  const serverCwd = NodePath.join(repoRoot, "apps", "server");
  const webCwd = NodePath.join(repoRoot, "apps", "web");

  const logs = { server: "", web: "" };
  const spawnGroup = (label, command, args, cwd, extraEnv = {}) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd,
      env: { ...childEnv, ...extraEnv },
      detached: NodeProcess.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const appendLog = (chunk) => {
      const text = chunk.toString("utf8");
      // Never retain auth tokens or pairing URLs in logs.
      const redacted = text
        .replaceAll(authToken, "[REDACTED_TOKEN]")
        .replace(/pairingUrl:\s*\S+/gi, "pairingUrl: [REDACTED]");
      logs[label] = `${logs[label]}${redacted}`.slice(-8_000);
    };
    child.stdout?.on("data", appendLog);
    child.stderr?.on("data", appendLog);
    return child;
  };

  const serverChild = spawnGroup(
    "server",
    NodeProcess.execPath,
    [
      "src/bin.ts",
      "--port",
      String(serverPort),
      "--host",
      LOOPBACK_HOST,
      "--base-dir",
      baseDir,
      "--dev-url",
      webOrigin,
      "--no-browser",
    ],
    serverCwd,
    {
      T3CODE_DEV_ALLOWED_ORIGINS: webOrigin,
      T3CODE_DEV_AUTH_TOKEN: authToken,
    },
  );
  const webChild = spawnGroup(
    "web",
    vpBinaryPath,
    ["dev", "--host", LOOPBACK_HOST, "--port", String(webPort)],
    webCwd,
  );

  let teardownPromise = null;
  let tearingDown = false;
  const teardown = () => {
    if (teardownPromise !== null) return teardownPromise;
    tearingDown = true;
    teardownPromise = (async () => {
      await Promise.all([terminateProcessGroup(webChild), terminateProcessGroup(serverChild)]);

      // Give sockets a brief moment to release after process-group termination.
      const releaseDeadline = Date.now() + 5_000;
      while (Date.now() < releaseDeadline) {
        const [serverBusy, webBusy] = await Promise.all([
          isPortOccupied(serverPort),
          isPortOccupied(webPort),
        ]);
        if (!serverBusy && !webBusy) break;
        await sleep(150);
      }

      try {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
      } catch {
        // Captured in verification below.
      }

      const [serverStillOccupied, webStillOccupied] = await Promise.all([
        isPortOccupied(serverPort),
        isPortOccupied(webPort),
      ]);
      const baseDirStillExists = NodeFS.existsSync(baseDir);

      const details = [];
      if (serverStillOccupied) details.push(`Staging server port ${serverPort} is still occupied.`);
      if (webStillOccupied) details.push(`Staging web port ${webPort} is still occupied.`);
      if (baseDirStillExists) details.push(`Temporary base directory ${baseDir} still exists.`);

      return {
        verified: details.length === 0,
        serverPortFree: !serverStillOccupied,
        webPortFree: !webStillOccupied,
        baseDirRemoved: !baseDirStillExists,
        details,
      };
    })();
    return teardownPromise;
  };

  const stackHandle = {
    serverPort,
    webPort,
    serverOrigin,
    webOrigin,
    logs,
    teardown,
  };
  onSpawned?.(stackHandle);

  const earlyExitPromise = new Promise((resolve) => {
    const onExit = (label) => (code, signal) => {
      if (!tearingDown) {
        resolve({ label, code, signal, tail: logs[label] });
      }
    };
    serverChild.once("exit", onExit("server"));
    webChild.once("exit", onExit("web"));
  });

  try {
    await waitForUrlReady(`${serverOrigin}${SERVER_READY_PATH}`, {
      timeoutMs: READY_TIMEOUT_MS,
      earlyExitPromise,
      predicate: (body) => body.includes("environmentId"),
    });
    await waitForUrlReady(`${webOrigin}${SERVER_READY_PATH}`, {
      timeoutMs: READY_TIMEOUT_MS,
      earlyExitPromise,
      predicate: (body) => body.includes("environmentId"),
    });
  } catch (error) {
    await teardown();
    throw error;
  }

  return stackHandle;
}
