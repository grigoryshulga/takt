import { describe, expect, it } from "@effect/vitest";

import { createSapAdeEventBus, redactSapSecrets } from "./eventBus.ts";

describe("SAP ADE event bus port", () => {
  it("delivers domain events and supports unsubscribe", () => {
    const bus = createSapAdeEventBus();
    const seen: unknown[] = [];
    const unsubscribe = bus.on("sap.operation", (payload) => seen.push(payload));
    bus.emit("sap.operation", { id: 1 });
    unsubscribe();
    bus.emit("sap.operation", { id: 2 });
    expect(seen).toEqual([{ id: 1 }]);
    expect(bus.listenerCount("sap.operation")).toBe(0);
  });

  it("redacts bearer tokens, passwords, basic-auth URLs and credential paths", () => {
    const message = [
      "Authorization: Bearer abc.def.ghi",
      "password=hunter2",
      "clone https://user:pass@example.com/repo.git",
      "opened /home/me/.sap-ade-credentials/session-1",
    ].join(" | ");
    const redacted = redactSapSecrets(message);
    expect(redacted).not.toContain("abc.def.ghi");
    expect(redacted).not.toContain("hunter2");
    expect(redacted).not.toContain("user:pass");
    expect(redacted).not.toContain(".sap-ade-credentials/session-1");
    expect(redacted).toContain("[redacted]");
  });

  it("redacts Basic auth and quoted passwords with spaces", () => {
    const message = [
      "Authorization: Basic dXNlcjpwYXNz",
      '{"password":"my secret pass"}',
      "password='another secret value'",
    ].join(" | ");
    const redacted = redactSapSecrets(message);
    expect(redacted).not.toContain("dXNlcjpwYXNz");
    expect(redacted).not.toContain("my secret pass");
    expect(redacted).not.toContain("another secret value");
    expect(redacted).toContain("Basic [redacted]");
  });

  it("replaces entire nested values for sensitive metadata keys", () => {
    const lines: Array<{ message: string; meta: Record<string, unknown> | undefined }> = [];
    const bus = createSapAdeEventBus({
      log: (message, meta) => lines.push({ message, meta }),
    });
    bus.log("failed", {
      authorization: "Basic abc",
      nested: { password: "multi word secret", note: "visible" },
      items: [{ cookie: "session=1" }],
    });
    expect(lines[0]?.meta).toEqual({
      authorization: "[redacted]",
      nested: { password: "[redacted]", note: "visible" },
      items: [{ cookie: "[redacted]" }],
    });
  });
});
