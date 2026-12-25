// oxlint-disable effecttsgo/global-fetch -- Browser-side assertions run inside Chromium.
// oxlint-disable effecttsgo/global-timers -- Bounds deterministic mock-server barrier waits so failures report diagnostics instead of hanging.
import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";

import type { SapRpcFn } from "./sap-ade-e2e-helpers.ts";
import type { SapMockServer } from "./sap-ade-mock-server.ts";

export interface SapPrCommitOutput {
  readonly prId: string;
  readonly prNumber: number;
  readonly commit: {
    readonly oid: string;
    readonly title: string;
  };
}

export interface SapPrListOutput {
  readonly prs: ReadonlyArray<{
    readonly id: string;
    readonly number: number;
    readonly state: string;
    readonly title: string;
    readonly repository: string;
  }>;
}

export interface SapJobsListOutput {
  readonly jobs: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly state: string;
  }>;
}

export interface SapPublicationsHistoryOutput {
  readonly entries: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly title: string;
    readonly objectType?: string | null;
    readonly objectName?: string | null;
    readonly transport?: string | null;
  }>;
}

export interface SapPrRowSnapshot {
  readonly found: boolean;
  readonly text: string;
  readonly badgeText: string;
  readonly pillState: string;
  readonly pillText: string;
}

export const ABAP_OBJECT_LEAK_PATTERN =
  /\b(?:CLAS|PROG|TABL|STRU)\s+Z[A-Z0-9_]+|\bZCL_ORDER_SERVICE\b|\bZREP_ORDER_LIST\b/i;

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function prRowNamePattern(title: string, repository: string): RegExp {
  return new RegExp(`(?=.*${escapeRegExp(title)})(?=.*${escapeRegExp(repository)})`, "s");
}

export async function waitForAppShellReady(browser: Browser, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      async () =>
        (await browser.evaluate(() => {
          const root = document.querySelector("#root");
          const hasRootContent = Boolean(root && root.childElementCount > 0);
          const hasTitle = document.title.trim().length > 0;
          return document.readyState === "complete" && hasRootContent && hasTitle;
        })) as boolean,
      { timeout },
    )
    .toBe(true);
}

export async function installBrowserErrorTrap(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
      __sapPrE2eInstalled?: boolean;
      open: (...args: unknown[]) => unknown;
    };
    if (win.__sapPrE2eInstalled) return null;
    win.__sapPrE2eInstalled = true;
    win.__sapPrE2eErrors = [];
    win.__sapPrE2eOpenedUrls = [];

    globalThis.addEventListener("error", (event) => {
      win.__sapPrE2eErrors?.push(`pageerror: ${event.message || String(event.error ?? "unknown")}`);
    });
    globalThis.addEventListener("unhandledrejection", (event) => {
      win.__sapPrE2eErrors?.push(`unhandledrejection: ${String(event.reason ?? "unknown")}`);
    });
    const originalConsoleError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      win.__sapPrE2eErrors?.push(
        `console.error: ${args
          .map((arg) => {
            if (typeof arg === "string") return arg;
            if (arg instanceof Error) return arg.message;
            try {
              return JSON.stringify(arg);
            } catch {
              return String(arg);
            }
          })
          .join(" ")}`,
      );
      originalConsoleError(...args);
    };
    const originalOpen = win.open.bind(globalThis);
    win.open = (...args: unknown[]) => {
      const url = typeof args[0] === "string" ? args[0] : String(args[0] ?? "");
      win.__sapPrE2eOpenedUrls?.push(url);
      if (/^https?:\/\/sap-pr\.local\//i.test(url)) {
        return null;
      }
      return originalOpen(...args);
    };
    return null;
  });
}

export async function drainBrowserDiagnostics(browser: Browser): Promise<{
  readonly installed: boolean;
  readonly errors: ReadonlyArray<string>;
  readonly openedUrls: ReadonlyArray<string>;
}> {
  return (await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrE2eInstalled?: boolean;
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
    };
    const errors = [...(win.__sapPrE2eErrors ?? [])];
    const openedUrls = [...(win.__sapPrE2eOpenedUrls ?? [])];
    if (win.__sapPrE2eErrors) win.__sapPrE2eErrors.length = 0;
    if (win.__sapPrE2eOpenedUrls) win.__sapPrE2eOpenedUrls.length = 0;
    return {
      installed: Boolean(win.__sapPrE2eInstalled),
      errors,
      openedUrls,
    } as unknown as JsonValue;
  })) as {
    readonly installed: boolean;
    readonly errors: ReadonlyArray<string>;
    readonly openedUrls: ReadonlyArray<string>;
  };
}

export async function assertFlatUiAndNoQas(browser: Browser, rootSelector: string): Promise<void> {
  const report = (await browser.evaluate((selector: JsonValue) => {
    const root = typeof selector === "string" ? document.querySelector(selector) : document.body;
    if (!root) {
      return {
        rootFound: false,
        thickLeftBorders: [],
        qasCount: 0,
      } as unknown as JsonValue;
    }
    const thickLeftBorders: string[] = [];
    const elements = [root, ...Array.from(root.querySelectorAll("*"))];
    for (const el of elements) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const borderLeftWidth = Number.parseFloat(style.borderLeftWidth || "0");
      if (
        Number.isFinite(borderLeftWidth) &&
        borderLeftWidth > 1.05 &&
        style.borderLeftStyle !== "none"
      ) {
        const slot = el.getAttribute("data-slot") || el.tagName.toLowerCase();
        thickLeftBorders.push(`${slot}(${style.borderLeftWidth})`);
      }
    }
    const visibleText = (root as HTMLElement).innerText ?? root.textContent ?? "";
    const qasMatches = visibleText.match(/\bQAS\b/gi) ?? [];
    return {
      rootFound: true,
      thickLeftBorders,
      qasCount: qasMatches.length,
    } as unknown as JsonValue;
  }, rootSelector)) as {
    readonly rootFound: boolean;
    readonly thickLeftBorders: ReadonlyArray<string>;
    readonly qasCount: number;
  };
  expect(report.rootFound).toBe(true);
  expect(report.thickLeftBorders).toEqual([]);
  expect(report.qasCount).toBe(0);
}

export async function resetPrWritingStyle(sapRpc: SapRpcFn): Promise<void> {
  const caller = { surface: "settings", contributionId: "sap" };
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const snapshot = await sapRpc<{ readonly revision: number }>("sap.settings", {}, caller);
      await sapRpc(
        "sap.settingsSetPrWritingStyle",
        {
          revision: snapshot.revision,
          mode: "inherit",
          customInstructions: "",
        },
        caller,
      );
      return;
    } catch {
      // Retry on revision conflict or ignore during teardown.
    }
  }
}

export async function waitForBarrier(
  entered: Promise<void>,
  timeoutMs: number,
  describeState: () => Promise<string>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      entered,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void describeState()
            .then((details) =>
              reject(
                new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms. ${details}`),
              ),
            )
            .catch(() =>
              reject(new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms.`)),
            );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function triggerHumanMergeInDetailPanel(browser: Browser): Promise<void> {
  const publishBtn = browser.locator('[data-slot="sap-pr-publish-button"]').first();
  await expect(publishBtn).toBeVisible({ timeout: 30_000 });
  await expect(publishBtn).toBeEnabled({ timeout: 30_000 });
  await publishBtn.tap();
}

export async function readPrRowSnapshot(
  browser: Browser,
  titleSubstring: string,
  repo: string,
): Promise<SapPrRowSnapshot> {
  return (await browser.evaluate(
    (args: JsonValue) => {
      const { title, repo: repoName } = args as { readonly title: string; readonly repo: string };
      const buttons = Array.from(document.querySelectorAll('button, [role="button"]'));
      const row = buttons.find((el) => {
        const text = el.textContent ?? "";
        return text.includes(title) && text.includes(repoName);
      });
      if (!row) {
        return {
          found: false,
          text: "",
          badgeText: "",
          pillState: "",
          pillText: "",
        } as unknown as JsonValue;
      }
      const badge = row.querySelector(
        '[data-slot="sap-pr-row-meta"] [data-slot="sap-target-badge"]',
      );
      const pill = row.querySelector('[data-slot="sap-pr-row-progress-pill"]');
      return {
        found: true,
        text: (row as HTMLElement).innerText ?? row.textContent ?? "",
        badgeText: (badge?.textContent ?? "").trim(),
        pillState: pill?.getAttribute("data-pr-state") ?? "",
        pillText: (pill?.textContent ?? "").trim(),
      } as unknown as JsonValue;
    },
    { title: titleSubstring, repo },
  )) as unknown as SapPrRowSnapshot;
}

export async function verifyGoSidecarHealth(browser: Browser): Promise<void> {
  const health = (await browser.evaluate(async () => {
    const response = await fetch("/api/sap-ade/health", { credentials: "include" });
    return (await response.json()) as JsonValue;
  })) as {
    readonly ok: boolean;
    readonly enabled: boolean;
    readonly goSidecar: { readonly available: boolean; readonly executable: string };
  };
  expect(health.ok).toBe(true);
  expect(health.enabled).toBe(true);
  expect(health.goSidecar.available).toBe(true);
  expect(health.goSidecar.executable).toContain("sap-ade-sidecar");
}

export interface PrPerfSnapshot {
  readonly httpRequests: number;
  readonly sapApiHttpRequests: number;
  readonly otherHttpRequests: number;
  readonly wsSentFrames: number;
  readonly wsReceivedFrames: number;
}

export async function installPrPerfTracker(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrPerf?: {
        httpRequests: number;
        sapApiHttpRequests: number;
        otherHttpRequests: number;
        wsSentFrames: number;
        wsReceivedFrames: number;
        seenSockets: WeakSet<WebSocket>;
        originalFetch: typeof globalThis.fetch;
        originalWsSend: WebSocket["send"];
        uninstall: () => void;
      };
    };
    win.__sapPrPerf?.uninstall();

    const state = {
      httpRequests: 0,
      sapApiHttpRequests: 0,
      otherHttpRequests: 0,
      wsSentFrames: 0,
      wsReceivedFrames: 0,
      seenSockets: new WeakSet<WebSocket>(),
      originalFetch: globalThis.fetch,
      originalWsSend: WebSocket.prototype.send,
      uninstall: () => {},
    };

    const onMessage = () => {
      state.wsReceivedFrames += 1;
    };

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      state.httpRequests += 1;
      if (rawUrl.includes("/api/sap-ade/")) {
        state.sapApiHttpRequests += 1;
      } else {
        state.otherHttpRequests += 1;
      }
      return state.originalFetch.call(globalThis, input, init);
    }) as typeof globalThis.fetch;

    const trackedSockets: WebSocket[] = [];
    WebSocket.prototype.send = function (this: WebSocket, data: Parameters<WebSocket["send"]>[0]) {
      state.wsSentFrames += 1;
      if (!state.seenSockets.has(this)) {
        state.seenSockets.add(this);
        trackedSockets.push(this);
        this.addEventListener("message", onMessage);
      }
      return state.originalWsSend.call(this, data);
    };

    state.uninstall = () => {
      globalThis.fetch = state.originalFetch;
      WebSocket.prototype.send = state.originalWsSend;
      for (const socket of trackedSockets) {
        socket.removeEventListener("message", onMessage);
      }
      trackedSockets.length = 0;
    };

    win.__sapPrPerf = state;
    return null;
  });
}

export async function readPrPerfSnapshot(browser: Browser): Promise<PrPerfSnapshot> {
  return (await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrPerf?: PrPerfSnapshot;
    };
    const perf = win.__sapPrPerf;
    return {
      httpRequests: perf?.httpRequests ?? 0,
      sapApiHttpRequests: perf?.sapApiHttpRequests ?? 0,
      otherHttpRequests: perf?.otherHttpRequests ?? 0,
      wsSentFrames: perf?.wsSentFrames ?? 0,
      wsReceivedFrames: perf?.wsReceivedFrames ?? 0,
    } as unknown as JsonValue;
  })) as unknown as PrPerfSnapshot;
}

export async function uninstallPrPerfTracker(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const win = globalThis as unknown as {
      __sapPrPerf?: { uninstall: () => void };
    };
    win.__sapPrPerf?.uninstall();
    delete win.__sapPrPerf;
    return null;
  });
}

export async function bindTransportAndCheckoutOrderObjects(
  sapRpc: SapRpcFn,
  sapMock: SapMockServer,
  workspaceId: string,
  panelCaller: {
    readonly surface: "panel";
    readonly contributionId: "sap";
    readonly workspaceId: string;
    readonly threadId: string;
  },
): Promise<void> {
  await sapRpc("sap.bindTransport", { workspaceId, number: sapMock.primaryTransport }, panelCaller);
  await sapRpc(
    "sap.repository.checkout",
    {
      workspaceId,
      type: "CLAS",
      name: "ZCL_ORDER_SERVICE",
      path: "src/zcl_order_service.clas.abap",
    },
    panelCaller,
  );
  await sapRpc(
    "sap.repository.checkout",
    {
      workspaceId,
      type: "PROG",
      name: "ZREP_ORDER_LIST",
      path: "src/zrep_order_list.prog.abap",
    },
    panelCaller,
  );
}
