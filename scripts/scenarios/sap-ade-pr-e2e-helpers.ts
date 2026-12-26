// oxlint-disable effecttsgo/global-fetch -- Browser-side assertions run inside Chromium.
// oxlint-disable effecttsgo/global-timers -- Bounds deterministic mock-server barrier waits.
import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import type { SapRpcFn } from "./sap-ade-e2e-helpers.ts";
import type { SapMockServer } from "./sap-ade-mock-server.ts";

export type SapPrCommitOutput = {
  readonly prId: string;
  readonly prNumber: number;
  readonly commit: { readonly oid: string; readonly title: string };
};
export type SapPrListOutput = {
  readonly prs: ReadonlyArray<{
    readonly id: string;
    readonly number: number;
    readonly state: string;
    readonly title: string;
    readonly repository: string;
  }>;
};
export type SapJobsListOutput = {
  readonly jobs: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly state: string;
  }>;
};
export type SapPublicationsHistoryOutput = {
  readonly entries: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly title: string;
    readonly objectType?: string | null;
    readonly objectName?: string | null;
    readonly transport?: string | null;
  }>;
};
export type SapPrRowSnapshot = {
  readonly found: boolean;
  readonly text: string;
  readonly badgeText: string;
  readonly pillState: string;
  readonly pillText: string;
};
export type PrPerfSnapshot = Record<
  "httpRequests" | "sapApiHttpRequests" | "otherHttpRequests" | "wsSentFrames" | "wsReceivedFrames",
  number
>;

export const ABAP_OBJECT_LEAK_PATTERN =
  /\b(?:CLAS|PROG|TABL|STRU)\s+Z[A-Z0-9_]+|\bZCL_ORDER_SERVICE\b|\bZREP_ORDER_LIST\b/i;
export const escapeRegExp = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const prRowNamePattern = (t: string, r: string) =>
  new RegExp(`(?=.*${escapeRegExp(t)})(?=.*${escapeRegExp(r)})`, "s");

export async function waitForAppShellReady(browser: Browser, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      async () =>
        (await browser.evaluate(() => {
          const r = document.querySelector("#root");
          return (
            document.readyState === "complete" &&
            Boolean(r && r.childElementCount > 0) &&
            document.title.trim().length > 0
          );
        })) as boolean,
      { timeout },
    )
    .toBe(true);
}

export async function installBrowserErrorTrap(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const w = globalThis as unknown as {
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
      __sapPrE2eInstalled?: boolean;
      open: (...a: unknown[]) => unknown;
    };
    if (w.__sapPrE2eInstalled) return null;
    w.__sapPrE2eInstalled = true;
    w.__sapPrE2eErrors = [];
    w.__sapPrE2eOpenedUrls = [];
    globalThis.addEventListener("error", (e) =>
      w.__sapPrE2eErrors?.push(`pageerror: ${e.message || String(e.error ?? "unknown")}`),
    );
    globalThis.addEventListener("unhandledrejection", (e) =>
      w.__sapPrE2eErrors?.push(`unhandledrejection: ${String(e.reason ?? "unknown")}`),
    );
    const origErr = console.error.bind(console);
    console.error = (...a: unknown[]) => {
      w.__sapPrE2eErrors?.push(
        `console.error: ${a.map((x) => (typeof x === "string" ? x : x instanceof Error ? x.message : String(x))).join(" ")}`,
      );
      origErr(...a);
    };
    const origOpen = w.open.bind(globalThis);
    w.open = (...a: unknown[]) => {
      const u = String(a[0] ?? "");
      w.__sapPrE2eOpenedUrls?.push(u);
      return /^https?:\/\/sap-pr\.local\//i.test(u) ? null : origOpen(...a);
    };
    return null;
  });
}

export async function drainBrowserDiagnostics(browser: Browser) {
  return (await browser.evaluate(() => {
    const w = globalThis as unknown as {
      __sapPrE2eInstalled?: boolean;
      __sapPrE2eErrors?: string[];
      __sapPrE2eOpenedUrls?: string[];
    };
    const out = {
      installed: Boolean(w.__sapPrE2eInstalled),
      errors: [...(w.__sapPrE2eErrors ?? [])],
      openedUrls: [...(w.__sapPrE2eOpenedUrls ?? [])],
    };
    if (w.__sapPrE2eErrors) w.__sapPrE2eErrors.length = 0;
    if (w.__sapPrE2eOpenedUrls) w.__sapPrE2eOpenedUrls.length = 0;
    return out as unknown as JsonValue;
  })) as {
    readonly installed: boolean;
    readonly errors: ReadonlyArray<string>;
    readonly openedUrls: ReadonlyArray<string>;
  };
}

export async function assertFlatUiAndNoQas(browser: Browser, rootSelector: string): Promise<void> {
  const rep = (await browser.evaluate((sel: JsonValue) => {
    const root = typeof sel === "string" ? document.querySelector(sel) : document.body;
    if (!root)
      return { rootFound: false, thickLeftBorders: [], qasCount: 0 } as unknown as JsonValue;
    const thickLeftBorders: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
      const st = getComputedStyle(el);
      const bl = Number.parseFloat(st.borderLeftWidth || "0");
      if (
        st.display !== "none" &&
        st.visibility !== "hidden" &&
        st.borderLeftStyle !== "none" &&
        Number.isFinite(bl) &&
        bl > 1.05
      )
        thickLeftBorders.push(
          `${el.getAttribute("data-slot") || el.tagName.toLowerCase()}(${st.borderLeftWidth})`,
        );
    }
    const txt = (root as HTMLElement).innerText ?? root.textContent ?? "";
    return {
      rootFound: true,
      thickLeftBorders,
      qasCount: (txt.match(/\bQAS\b/gi) ?? []).length,
    } as unknown as JsonValue;
  }, rootSelector)) as {
    readonly rootFound: boolean;
    readonly thickLeftBorders: ReadonlyArray<string>;
    readonly qasCount: number;
  };
  expect(rep.rootFound).toBe(true);
  expect(rep.thickLeftBorders).toEqual([]);
  expect(rep.qasCount).toBe(0);
}

export async function resetPrWritingStyle(sapRpc: SapRpcFn): Promise<void> {
  const caller = { surface: "settings", contributionId: "sap" };
  for (let i = 0; i < 6; i += 1) {
    try {
      const snap = await sapRpc<{ readonly revision: number }>("sap.settings", {}, caller);
      await sapRpc(
        "sap.settingsSetPrWritingStyle",
        { revision: snap.revision, mode: "inherit", customInstructions: "" },
        caller,
      );
      return;
    } catch {}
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
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          void describeState().then(
            (d) => rej(new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms. ${d}`)),
            () => rej(new Error(`Mock SAP write barrier timed out after ${timeoutMs}ms.`)),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function triggerHumanMergeInDetailPanel(browser: Browser): Promise<void> {
  const btn = browser.locator('[data-slot="sap-pr-publish-button"]').first();
  await expect(btn).toBeVisible({ timeout: 30_000 });
  await expect(btn).toBeEnabled({ timeout: 30_000 });
  await btn.tap();
}

export async function readPrRowSnapshot(
  browser: Browser,
  titleSub: string,
  repo: string,
): Promise<SapPrRowSnapshot> {
  return (await browser.evaluate(
    (args: JsonValue) => {
      const { title, repo: rn } = args as { readonly title: string; readonly repo: string };
      const row = Array.from(document.querySelectorAll('button, [role="button"]')).find(
        (el) => (el.textContent ?? "").includes(title) && (el.textContent ?? "").includes(rn),
      );
      if (!row)
        return {
          found: false,
          text: "",
          badgeText: "",
          pillState: "",
          pillText: "",
        } as unknown as JsonValue;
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
    { title: titleSub, repo },
  )) as unknown as SapPrRowSnapshot;
}

export async function verifyGoSidecarHealth(browser: Browser): Promise<void> {
  const h = (await browser.evaluate(
    async () =>
      (await (await fetch("/api/sap-ade/health", { credentials: "include" })).json()) as JsonValue,
  )) as {
    readonly ok: boolean;
    readonly enabled: boolean;
    readonly goSidecar: { readonly available: boolean; readonly executable: string };
  };
  expect(h.ok).toBe(true);
  expect(h.enabled).toBe(true);
  expect(h.goSidecar.available).toBe(true);
  expect(h.goSidecar.executable).toContain("sap-ade-sidecar");
}

export async function installPrPerfTracker(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const w = globalThis as unknown as { __sapPrPerf?: PrPerfSnapshot & { uninstall: () => void } };
    w.__sapPrPerf?.uninstall();
    const s = {
      httpRequests: 0,
      sapApiHttpRequests: 0,
      otherHttpRequests: 0,
      wsSentFrames: 0,
      wsReceivedFrames: 0,
      uninstall: () => {},
    };
    const [origFetch, origSend, seen, sockets] = [
      globalThis.fetch,
      WebSocket.prototype.send,
      new WeakSet<WebSocket>(),
      [] as WebSocket[],
    ];
    const onMsg = () => {
      s.wsReceivedFrames += 1;
    };
    globalThis.fetch = ((inp: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof inp === "string" ? inp : inp instanceof URL ? inp.toString() : inp.url;
      s.httpRequests += 1;
      if (u.includes("/api/sap-ade/")) s.sapApiHttpRequests += 1;
      else s.otherHttpRequests += 1;
      return origFetch.call(globalThis, inp, init);
    }) as typeof globalThis.fetch;
    WebSocket.prototype.send = function (this: WebSocket, d: Parameters<WebSocket["send"]>[0]) {
      s.wsSentFrames += 1;
      if (!seen.has(this)) {
        seen.add(this);
        sockets.push(this);
        this.addEventListener("message", onMsg);
      }
      return origSend.call(this, d);
    };
    s.uninstall = () => {
      globalThis.fetch = origFetch;
      WebSocket.prototype.send = origSend;
      sockets.forEach((sock) => sock.removeEventListener("message", onMsg));
      sockets.length = 0;
    };
    w.__sapPrPerf = s;
    return null;
  });
}

export async function readPrPerfSnapshot(browser: Browser): Promise<PrPerfSnapshot> {
  return (await browser.evaluate(() => {
    const p = (globalThis as unknown as { __sapPrPerf?: PrPerfSnapshot }).__sapPrPerf;
    return {
      httpRequests: p?.httpRequests ?? 0,
      sapApiHttpRequests: p?.sapApiHttpRequests ?? 0,
      otherHttpRequests: p?.otherHttpRequests ?? 0,
      wsSentFrames: p?.wsSentFrames ?? 0,
      wsReceivedFrames: p?.wsReceivedFrames ?? 0,
    } as unknown as JsonValue;
  })) as unknown as PrPerfSnapshot;
}

export async function uninstallPrPerfTracker(browser: Browser): Promise<void> {
  await browser.evaluate(() => {
    const w = globalThis as unknown as { __sapPrPerf?: { uninstall: () => void } };
    w.__sapPrPerf?.uninstall();
    delete w.__sapPrPerf;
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
    { workspaceId, type: "PROG", name: "ZREP_ORDER_LIST", path: "src/zrep_order_list.prog.abap" },
    panelCaller,
  );
}
