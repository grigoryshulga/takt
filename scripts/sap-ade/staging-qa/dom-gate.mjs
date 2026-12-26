// Cross-cutting B09 DOM & Security Gate: stability wait, error capture, border-left audit, leak scanner.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ENV_CLIENT_RE = /\b(?:DEV|TEST|PRD)\/\d{3}\b/gi;
const QAS_RE = /\bQAS\b/gi;

export function scanVisibleTextForLeaks(text, { forbiddenDomains = [] } = {}) {
  const [out, src] = [[], typeof text === "string" ? text : ""];
  for (const m of new Set(src.match(ENV_CLIENT_RE) ?? []))
    out.push({
      rule: "env-client-leak",
      detail: `Forbidden env/client pattern in UI text: "${m}"`,
    });
  const qas = src.match(QAS_RE) ?? [];
  if (qas.length)
    out.push({ rule: "qas-leak", detail: `Forbidden legacy alias found ${qas.length} time(s).` });
  for (const raw of Array.isArray(forbiddenDomains) ? forbiddenDomains : []) {
    const dom = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (dom.length < 4) continue;
    const esc = dom.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${esc}\\b`, "i").test(src))
      out.push({
        rule: "corporate-domain-leak",
        detail: "Forbidden host/domain leaked in visible UI text.",
      });
  }
  return out;
}

export function deriveForbiddenDomainsFromHostnames(hostnames = [], extra = []) {
  const out = new Set();
  for (const raw of [...hostnames, ...extra]) {
    const v = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (!v || v === "localhost" || v === "127.0.0.1" || v === "::1") continue;
    out.add(v);
    const parts = v.split(".").filter(Boolean);
    if (parts.length >= 2) {
      const reg = parts.slice(-2).join(".");
      if (reg !== "example.invalid" && reg !== "sap-dev.local") out.add(reg);
    }
  }
  return [...out];
}

export function createPageDiagnosticsCollector() {
  const [consoleErrors, pageErrors] = [[], []];
  const attach = (page) => {
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    page.on("pageerror", (e) => pageErrors.push(e instanceof Error ? e.message : String(e)));
    return page.addInitScript(() => {
      if (globalThis.__taktStagingQaCollectorInstalled) return;
      globalThis.__taktStagingQaCollectorInstalled = true;
      globalThis.__taktStagingQaRejections = [];
      globalThis.addEventListener("unhandledrejection", (ev) => {
        const r = ev.reason;
        globalThis.__taktStagingQaRejections.push(
          r instanceof Error ? `${r.name}: ${r.message}` : String(r ?? "unknown"),
        );
      });
    });
  };
  const drain = async (page) => {
    const rej = await page
      .evaluate(() => {
        const xs = Array.isArray(globalThis.__taktStagingQaRejections)
          ? [...globalThis.__taktStagingQaRejections]
          : [];
        globalThis.__taktStagingQaRejections = [];
        return xs;
      })
      .catch(() => []);
    return {
      consoleErrors: consoleErrors.splice(0),
      pageErrors: [...pageErrors.splice(0), ...rej],
      unhandledRejections: rej,
    };
  };
  return { attach, drain };
}

export async function waitForUiStability(page, { timeoutMs = 15_000 } = {}) {
  const end = Date.now() + timeoutMs;
  let last = { skeletons: 0, working: 0, errorBanners: 0 };
  while (Date.now() < end) {
    last = await page.evaluate(() => {
      const vis = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const [s, r] = [getComputedStyle(el), el.getBoundingClientRect()];
        return (
          s.display !== "none" &&
          s.visibility !== "hidden" &&
          s.opacity !== "0" &&
          r.width > 0 &&
          r.height > 0
        );
      };
      const q = (s) => [...document.querySelectorAll(s)].filter(vis);
      return {
        skeletons: q('[data-slot="sap-skeleton"]').length,
        errorBanners: q('[data-slot="sap-alert"][data-tone="danger"]').length,
        working: q('[data-slot="sap-live-status"], [role="status"], button, span').filter((e) =>
          /\bWorking\.\.\./i.test(e.textContent ?? ""),
        ).length,
      };
    });
    if (!last.skeletons && !last.working && !last.errorBanners) return { stable: true, ...last };
    await new Promise((r) => setTimeout(r, 250));
  }
  return { stable: false, ...last };
}

export async function runDomSecurityGate(page, o = {}) {
  const {
    rootSelector = "body",
    forbiddenDomains = [],
    allowSettingsClientField = false,
    screenshotPath = null,
    stabilityTimeoutMs = 12_000,
  } = o;
  const stability = await waitForUiStability(page, { timeoutMs: stabilityTimeoutMs });
  const domViolations = [];
  if (!stability.stable) {
    if (stability.skeletons) domViolations.push(`Stuck skeleton loaders: ${stability.skeletons}`);
    if (stability.working)
      domViolations.push(`Stuck "Working..." indicators: ${stability.working}`);
    if (stability.errorBanners)
      domViolations.push(`Visible SAP error banners: ${stability.errorBanners}`);
  }
  const audit = await page.evaluate(
    ({ sel, allowClient }) => {
      const root = document.querySelector(sel) ?? document.body;
      const [thick, seen] = [[], new Set()];
      for (const sr of root.querySelectorAll(
        '[data-slot^="sap-"], [data-sap-view-key], [aria-label="Разделы SAP"], [aria-label="Навигация SAP PR"]',
      )) {
        seen.add(sr);
        for (const c of sr.querySelectorAll("*")) seen.add(c);
      }
      for (const el of seen) {
        if (!(el instanceof HTMLElement)) continue;
        const st = getComputedStyle(el);
        const bl = Number.parseFloat(st.borderLeftWidth || "0");
        if (
          st.display !== "none" &&
          st.visibility !== "hidden" &&
          st.borderLeftStyle !== "none" &&
          Number.isFinite(bl) &&
          bl > 1.05
        )
          thick.push(
            `${el.getAttribute("data-slot") || el.tagName.toLowerCase()}(${st.borderLeftWidth})`,
          );
      }
      return {
        thick: thick.slice(0, 20),
        visibleText: (root instanceof HTMLElement ? root.innerText : root.textContent) ?? "",
        allowClient,
      };
    },
    { sel: rootSelector, allowClient: allowSettingsClientField },
  );
  for (const b of audit.thick) domViolations.push(`Thick left border (>1px) in SAP UI: ${b}`);
  for (const l of scanVisibleTextForLeaks(audit.visibleText, { forbiddenDomains }))
    domViolations.push(`${l.rule}: ${l.detail}`);
  let saved = null;
  if (screenshotPath && stability.stable) {
    NodeFS.mkdirSync(NodePath.dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: false });
    saved = screenshotPath;
  }
  return { ok: domViolations.length === 0, stability, domViolations, screenshotPath: saved };
}
