// Cross-cutting B09 DOM & Security Gate: stability wait, error capture, border-left audit,
// text leak scanner, and screenshot persistence.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const ENV_CLIENT_LEAK_RE = /\b(?:DEV|TEST|PRD)\/\d{3}\b/gi;
const QAS_LEAK_RE = /\bQAS\b/gi;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function scanVisibleTextForLeaks(text, { forbiddenDomains = [] } = {}) {
  const violations = [];
  const source = typeof text === "string" ? text : "";

  const envClientMatches = source.match(ENV_CLIENT_LEAK_RE) ?? [];
  for (const match of new Set(envClientMatches)) {
    violations.push({
      rule: "env-client-leak",
      detail: `Forbidden env/client pattern in visible UI text: "${match}"`,
    });
  }

  const qasMatches = source.match(QAS_LEAK_RE) ?? [];
  if (qasMatches.length > 0) {
    violations.push({
      rule: "qas-leak",
      detail: `Forbidden legacy alias found ${qasMatches.length} time(s) in visible UI text.`,
    });
  }

  if (Array.isArray(forbiddenDomains)) {
    for (const rawDomain of forbiddenDomains) {
      const domain = String(rawDomain ?? "")
        .trim()
        .toLowerCase();
      if (domain.length < 4) continue;
      const re = new RegExp(`\\b${escapeRegExp(domain)}\\b`, "i");
      if (re.test(source)) {
        violations.push({
          rule: "corporate-domain-leak",
          detail: `Forbidden host/domain leaked in visible UI text.`,
        });
      }
    }
  }

  return violations;
}

export function deriveForbiddenDomainsFromHostnames(hostnames = [], extraDomains = []) {
  const domains = new Set();
  for (const raw of [...hostnames, ...extraDomains]) {
    const value = String(raw ?? "")
      .trim()
      .toLowerCase();
    if (!value || value === "localhost" || value === "127.0.0.1" || value === "::1") continue;
    domains.add(value);
    const labels = value.split(".").filter(Boolean);
    if (labels.length >= 2) {
      const registrable = labels.slice(-2).join(".");
      if (registrable !== "example.invalid" && registrable !== "sap-dev.local") {
        domains.add(registrable);
      }
    }
  }
  return [...domains];
}

export function createPageDiagnosticsCollector() {
  const consoleErrors = [];
  const pageErrors = [];
  const unhandledRejections = [];

  const attach = (page) => {
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });
    return page.addInitScript(() => {
      const win = globalThis;
      if (win.__taktStagingQaCollectorInstalled) return;
      win.__taktStagingQaCollectorInstalled = true;
      win.__taktStagingQaRejections = [];
      win.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason;
        const message =
          reason instanceof Error
            ? `${reason.name}: ${reason.message}`
            : typeof reason === "string"
              ? reason
              : String(reason ?? "unknown rejection");
        win.__taktStagingQaRejections.push(message);
      });
    });
  };

  const drain = async (page) => {
    let rejections = [];
    try {
      rejections = await page.evaluate(() => {
        const win = globalThis;
        const items = Array.isArray(win.__taktStagingQaRejections)
          ? [...win.__taktStagingQaRejections]
          : [];
        win.__taktStagingQaRejections = [];
        return items;
      });
    } catch {
      rejections = [];
    }
    const result = {
      consoleErrors: [...consoleErrors],
      pageErrors: [...pageErrors, ...rejections],
      unhandledRejections: [...unhandledRejections, ...rejections],
    };
    consoleErrors.length = 0;
    pageErrors.length = 0;
    unhandledRejections.length = 0;
    return result;
  };

  return { attach, drain };
}

export async function waitForUiStability(page, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastState = { skeletons: 0, working: 0, errorBanners: 0 };

  while (Date.now() < deadline) {
    lastState = await page.evaluate(() => {
      const isVisible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const skeletons = Array.from(document.querySelectorAll('[data-slot="sap-skeleton"]')).filter(
        isVisible,
      ).length;
      const errorBanners = Array.from(
        document.querySelectorAll('[data-slot="sap-alert"][data-tone="danger"]'),
      ).filter(isVisible).length;
      const workingTextNodes = Array.from(
        document.querySelectorAll('[data-slot="sap-live-status"], [role="status"], button, span'),
      ).filter((el) => isVisible(el) && /\bWorking\.\.\./i.test(el.textContent ?? "")).length;

      return { skeletons, working: workingTextNodes, errorBanners };
    });

    if (lastState.skeletons === 0 && lastState.working === 0 && lastState.errorBanners === 0) {
      return { stable: true, ...lastState };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  return { stable: false, ...lastState };
}

export async function runDomSecurityGate(
  page,
  {
    rootSelector = "body",
    forbiddenDomains = [],
    allowSettingsClientField = false,
    screenshotPath = null,
    stabilityTimeoutMs = 12_000,
  } = {},
) {
  const stability = await waitForUiStability(page, { timeoutMs: stabilityTimeoutMs });
  const domViolations = [];

  if (!stability.stable) {
    if (stability.skeletons > 0) {
      domViolations.push(`Stuck skeleton loaders visible: ${stability.skeletons}`);
    }
    if (stability.working > 0) {
      domViolations.push(`Stuck "Working..." indicators visible: ${stability.working}`);
    }
    if (stability.errorBanners > 0) {
      domViolations.push(`Visible SAP error banners: ${stability.errorBanners}`);
    }
  }

  const audit = await page.evaluate(
    ({ selector, allowClientEdit }) => {
      const root = document.querySelector(selector) ?? document.body;
      const thickLeftBorders = [];
      const sapRoots = Array.from(
        root.querySelectorAll(
          '[data-slot^="sap-"], [data-sap-view-key], [aria-label="Разделы SAP"], [aria-label="Навигация SAP PR"]',
        ),
      );
      const elementsToCheck = new Set();
      for (const sapRoot of sapRoots) {
        elementsToCheck.add(sapRoot);
        for (const child of sapRoot.querySelectorAll("*")) {
          elementsToCheck.add(child);
        }
      }

      for (const el of elementsToCheck) {
        if (!(el instanceof HTMLElement)) continue;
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

      // Collect visible text excluding input values when on Settings client/URL edit screen.
      const visibleText = (root instanceof HTMLElement ? root.innerText : root.textContent) ?? "";
      return {
        thickLeftBorders: thickLeftBorders.slice(0, 20),
        visibleText,
        allowClientEdit,
      };
    },
    { selector: rootSelector, allowClientEdit: allowSettingsClientField },
  );

  for (const border of audit.thickLeftBorders) {
    domViolations.push(`Thick left border (>1px) in SAP UI: ${border}`);
  }

  const textLeaks = scanVisibleTextForLeaks(audit.visibleText, {
    forbiddenDomains,
  });
  for (const leak of textLeaks) {
    domViolations.push(`${leak.rule}: ${leak.detail}`);
  }

  let savedScreenshot = null;
  if (screenshotPath && stability.stable) {
    NodeFS.mkdirSync(NodePath.dirname(screenshotPath), { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: false });
    savedScreenshot = screenshotPath;
  }

  return {
    ok: domViolations.length === 0,
    stability,
    domViolations,
    screenshotPath: savedScreenshot,
  };
}
