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

  it("redacts log metadata before handing it to the host logger", () => {
    const lines: Array<{ message: string; meta: Record<string, unknown> | undefined }> = [];
    const bus = createSapAdeEventBus({
      log: (message, meta) => lines.push({ message, meta }),
    });
    bus.log("Bearer token leaked", { token: "super-secret", nested: { password: "p" } });
    expect(lines[0]?.message).not.toContain("token leaked");
    expect(JSON.stringify(lines[0]?.meta)).not.toContain("super-secret");
    expect(JSON.stringify(lines[0]?.meta)).not.toContain('"p"');
  });
});
