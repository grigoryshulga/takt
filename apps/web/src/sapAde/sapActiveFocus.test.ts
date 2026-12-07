import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  readSapActiveThreadId,
  readSapActiveWorkspaceId,
  recordSapActiveWorkspace,
} from "../sapAde";

describe("SAP active focus atoms", () => {
  const envId = EnvironmentId.make("env-sap-focus-keepalive");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    recordSapActiveWorkspace(envId, null);
    vi.useRealTimers();
  });

  it("retains focused workspaceId and threadId across idle TTL with no subscribers", () => {
    recordSapActiveWorkspace(envId, "wt:abc123", "thread-focused-1");

    expect(readSapActiveWorkspaceId(envId)).toBe("wt:abc123");
    expect(readSapActiveThreadId(envId)).toBe("thread-focused-1");

    // Effect Reactivity collects unsubscribed writable atoms without Atom.keepAlive on idle timers.
    vi.advanceTimersByTime(1_000);

    expect(readSapActiveWorkspaceId(envId)).toBe("wt:abc123");
    expect(readSapActiveThreadId(envId)).toBe("thread-focused-1");

    recordSapActiveWorkspace(envId, null);
    expect(readSapActiveWorkspaceId(envId)).toBeNull();
    expect(readSapActiveThreadId(envId)).toBeNull();
  });
});
