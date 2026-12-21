import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";

import {
  formatAntigravityLockMessage,
  formatProviderUpdateFailureMessage,
} from "./providerUpdateDiagnostics.ts";

const ANTIGRAVITY = ProviderDriverKind.make("antigravity");
const OPENCODE = ProviderDriverKind.make("opencode");

describe("provider update diagnostics", () => {
  it("explains OpenCode installation method detection failures", () => {
    const message = formatProviderUpdateFailureMessage({
      provider: OPENCODE,
      stderr:
        "Could not detect the installation method. Pass --method to choose how to upgrade OpenCode.",
      stdout: "",
      fallbackMessage: "Update command exited with code 1.",
    });
    assert.include(message, "--method");
    assert.include(message, "opencode-cli.exe");
    assert.include(message, "Binary path");
  });

  it("explains Antigravity download timeouts and includes update_status.json detail", () => {
    const message = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY,
      stderr:
        "ERROR: logging before google.Init: E1221 08:38:27.635026 1 auto_updater.go:607] Download interrupted: context deadline exceeded (Client.Timeout or context cancellation while reading body)\nError: download interrupted",
      stdout: "Downloading update...",
      fallbackMessage: "Update command exited with code 1: Error: download interrupted",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "none",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: null,
          ageMs: null,
        },
        lastStatus: {
          success: false,
          message: "Update failed, please install from website",
          updatedAt: "2026-12-21T03:38:27.000Z",
        },
      },
    });
    assert.include(message, "timed out or was interrupted");
    assert.include(message, "network, VPN, or proxy");
    assert.include(message, "Update failed, please install from website");
  });

  it("explains Antigravity update already in progress with active and stale locks", () => {
    const activeMessage = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY,
      stderr: "Error: update already in progress",
      stdout: "Checking for updates... (current version 1.5.32)",
      fallbackMessage: "Update command exited with code 1: Error: update already in progress",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "active",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: 14032,
          ageMs: 30_000,
        },
        lastStatus: null,
      },
    });
    assert.include(activeMessage, "already in progress");
    assert.include(activeMessage, "14032");
    assert.include(activeMessage, "refresh provider settings");

    const staleMessage = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY,
      stderr: "Error: update already in progress",
      stdout: "",
      fallbackMessage: "Update command exited with code 1",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "stale",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: 14032,
          ageMs: 35 * 60_000,
        },
        lastStatus: {
          success: false,
          message: "Update failed, please install from website",
          updatedAt: null,
        },
      },
    });
    assert.include(staleMessage, "stale Antigravity update lock");
    assert.include(staleMessage, "35 min old");
    assert.include(staleMessage, "Update failed, please install from website");
  });

  it("formats pre-flight active and stale lock messages and preserves unrelated failures", () => {
    assert.isNull(
      formatAntigravityLockMessage({
        updaterDir: "/tmp/updater",
        lock: { state: "none", path: "/tmp/updater/update.lock", pid: null, ageMs: null },
        lastStatus: null,
      }),
    );

    const activeLock = formatAntigravityLockMessage({
      updaterDir: "/tmp/updater",
      lock: { state: "active", path: "/tmp/updater/update.lock", pid: 14032, ageMs: 5_000 },
      lastStatus: null,
    });
    assert.isNotNull(activeLock);
    assert.include(activeLock!, "background");
    assert.include(activeLock!, "Takt did not start another update");

    assert.strictEqual(
      formatProviderUpdateFailureMessage({
        provider: OPENCODE,
        stderr: "permission denied",
        stdout: "",
        fallbackMessage: "Update command exited with code 1: permission denied",
      }),
      "Update command exited with code 1: permission denied",
    );
  });
});
