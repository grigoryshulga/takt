import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  isFailedPreconditionError,
  listFailoverModelCandidates,
  resolveFailoverTargetMessage,
} from "./modelFailoverRetryAction";

describe("ModelFailoverRetryAction helpers", () => {
  it("detects FAILED_PRECONDITION errors by code or message", () => {
    expect(
      isFailedPreconditionError("HTTP 400 FAILED_PRECONDITION: user location not supported"),
    ).toBe(true);
    expect(isFailedPreconditionError("Request rejected", "FAILED_PRECONDITION")).toBe(true);
    expect(
      isFailedPreconditionError(
        JSON.stringify({ error: { code: 400, status: "FAILED_PRECONDITION" } }),
      ),
    ).toBe(true);
    expect(isFailedPreconditionError("Network timeout", "timeout")).toBe(false);
    expect(isFailedPreconditionError(null, null)).toBe(false);
  });

  it("lists enabled, authenticated, available, non-legacy alternative models excluding the current selection", () => {
    const providerA = {
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      enabled: true,
      installed: true,
      status: "ready",
      availability: "available",
      auth: { status: "authenticated" },
      models: [
        { slug: "gemini-current", name: "Gemini Current", isLegacy: false },
        { slug: "gemini-alt", name: "Gemini Alt", isLegacy: false },
        { slug: "gemini-old", name: "Gemini Old", isLegacy: true },
      ],
    } as unknown as ServerProvider;
    const providerDisabled = {
      instanceId: ProviderInstanceId.make("disabled"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Disabled",
      enabled: false,
      installed: true,
      status: "ready",
      models: [{ slug: "m1", name: "M1", isLegacy: false }],
    } as unknown as ServerProvider;
    const providerStatusDisabled = {
      instanceId: ProviderInstanceId.make("status-disabled"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Status Disabled",
      enabled: true,
      installed: true,
      status: "disabled",
      models: [{ slug: "m2", name: "M2", isLegacy: false }],
    } as unknown as ServerProvider;
    const providerUnauth = {
      instanceId: ProviderInstanceId.make("unauth"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Unauth",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "unauthenticated" },
      models: [{ slug: "m3", name: "M3", isLegacy: false }],
    } as unknown as ServerProvider;
    const providerUnavailable = {
      instanceId: ProviderInstanceId.make("unavail"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Unavailable",
      enabled: true,
      installed: true,
      status: "ready",
      availability: "unavailable",
      models: [{ slug: "m4", name: "M4", isLegacy: false }],
    } as unknown as ServerProvider;

    const candidates = listFailoverModelCandidates(
      [providerA, providerDisabled, providerStatusDisabled, providerUnauth, providerUnavailable],
      {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-current",
      },
    );

    expect(candidates).toEqual([
      {
        key: "antigravity::gemini-alt",
        label: "Antigravity: Gemini Alt",
        selection: {
          instanceId: ProviderInstanceId.make("antigravity"),
          model: "gemini-alt",
        },
      },
    ]);
  });

  it("prefers the latest failed run userMessageId over trailing user messages", () => {
    const messages = [
      { id: "m-1", role: "user", text: "original prompt" },
      { id: "m-2", role: "assistant", text: "partial" },
      { id: "m-3", role: "user", text: "synthetic steer" },
    ];
    expect(
      resolveFailoverTargetMessage(messages, [
        { status: "completed", userMessageId: "m-0" },
        { status: "failed", userMessageId: "m-1" },
      ]),
    ).toEqual(messages[0]);

    expect(resolveFailoverTargetMessage(messages, [])).toEqual(messages[2]);
  });
});
