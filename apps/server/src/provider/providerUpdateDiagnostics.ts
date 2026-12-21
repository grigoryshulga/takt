import { ProviderDriverKind } from "@t3tools/contracts";

import type { AntigravityUpdaterStatus } from "./antigravityUpdaterStatus.ts";

const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const OPENCODE_METHOD_DETECTION_RE = /could not detect the installation method/i;
const ANTIGRAVITY_DOWNLOAD_TIMEOUT_RE =
  /download interrupted|context deadline exceeded|client\.timeout/i;
const ANTIGRAVITY_ALREADY_IN_PROGRESS_RE = /update already in progress/i;

function formatAgeMinutes(ageMs: number | null): string | null {
  if (ageMs === null || !Number.isFinite(ageMs)) return null;
  const minutes = Math.max(1, Math.round(ageMs / 60_000));
  return `${minutes} min`;
}

function appendLastFailureStatus(
  message: string,
  updaterStatus: AntigravityUpdaterStatus | null | undefined,
): string {
  const statusMessage =
    updaterStatus?.lastStatus?.success === false ? updaterStatus.lastStatus.message : null;
  if (!statusMessage || message.toLowerCase().includes(statusMessage.toLowerCase())) {
    return message;
  }
  return `${message} Antigravity updater status: ${statusMessage}.`;
}

export function formatAntigravityLockMessage(
  updaterStatus: AntigravityUpdaterStatus,
): string | null {
  const { lock } = updaterStatus;
  if (lock.state === "none") return null;

  const pidDetail = lock.pid !== null ? ` (PID ${lock.pid})` : "";
  const ageDetail = formatAgeMinutes(lock.ageMs);
  if (lock.state === "active") {
    return appendLastFailureStatus(
      `Antigravity update is already running in the background${pidDetail} (lock: ${lock.path}). Takt did not start another update. Wait for it to finish, then refresh provider settings to load the new version and models.`,
      updaterStatus,
    );
  }

  const staleAge = ageDetail ? ` (${ageDetail} old)` : "";
  return appendLastFailureStatus(
    `Found a stale Antigravity update lock${pidDetail}${staleAge} at ${lock.path}. Takt did not start another update to avoid hanging. Remove the stale lock file and retry, or install the latest Antigravity release from the website.`,
    updaterStatus,
  );
}

export function formatProviderUpdateFailureMessage(input: {
  readonly provider: ProviderDriverKind;
  readonly stdout: string;
  readonly stderr: string;
  readonly fallbackMessage: string;
  readonly updaterStatus?: AntigravityUpdaterStatus | null;
}): string {
  const combined = `${input.stderr}\n${input.stdout}`;

  if (input.provider === OPENCODE_DRIVER && OPENCODE_METHOD_DETECTION_RE.test(combined)) {
    return "OpenCode could not detect how this binary was installed (pass --method to upgrade manually, e.g. `opencode upgrade --method curl`). Update it with the tool that installed it, or switch Binary path in Settings to the OpenCode Desktop CLI (opencode-cli.exe) if installed.";
  }

  if (input.provider === ANTIGRAVITY_DRIVER) {
    if (ANTIGRAVITY_DOWNLOAD_TIMEOUT_RE.test(combined)) {
      return appendLastFailureStatus(
        "Antigravity update download timed out or was interrupted before completing. Check your network, VPN, or proxy connection and retry later, or install the latest release from the Antigravity website.",
        input.updaterStatus,
      );
    }

    if (ANTIGRAVITY_ALREADY_IN_PROGRESS_RE.test(combined)) {
      const lock = input.updaterStatus?.lock;
      if (lock && lock.state === "stale") {
        return formatAntigravityLockMessage(input.updaterStatus!)!;
      }
      const pidDetail = lock?.pid !== null && lock?.pid !== undefined ? ` (PID ${lock.pid})` : "";
      const lockDetail = lock && lock.state === "active" ? ` (lock: ${lock.path})` : "";
      return appendLastFailureStatus(
        `Antigravity reported an update is already in progress${pidDetail}${lockDetail}. Wait for the background updater to finish instead of retrying, then refresh provider settings to load the new version and models.`,
        input.updaterStatus,
      );
    }

    return appendLastFailureStatus(input.fallbackMessage, input.updaterStatus);
  }

  return input.fallbackMessage;
}
