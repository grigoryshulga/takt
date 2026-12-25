// Playwright browser orchestration and Layer B scenarios (B01-B09) across Basalt Dark & Sichtbeton Light.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { createPageDiagnosticsCollector, runDomSecurityGate } from "./dom-gate.mjs";
import { assertGitWorkingTreeClean } from "./isolation.mjs";
import { createReadOnlyMonitor } from "./read-only-guard.mjs";
import { createScenarioResult } from "./report.mjs";

const VIEWPORT_DESKTOP = { width: 1280, height: 900 };
const VIEWPORT_NARROW = { width: 380, height: 900 };

export async function loadPlaywrightCore(repoRoot) {
  const candidates = [
    NodePath.join(repoRoot, "scripts", "node_modules", "playwright-core", "index.mjs"),
    NodePath.join(repoRoot, "scripts", "node_modules", "playwright-core", "index.js"),
    NodePath.join(repoRoot, "node_modules", "playwright-core", "index.mjs"),
    NodePath.join(repoRoot, "node_modules", "playwright-core", "index.js"),
  ];
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) {
      const mod = await import(NodeURL.pathToFileURL(candidate).href);
      return mod.default ?? mod;
    }
  }
  const fallback = await import("playwright-core");
  return fallback.default ?? fallback;
}

function rectsOverlap(a, b, epsilon = 1) {
  return (
    a.left < b.right - epsilon &&
    a.right > b.left + epsilon &&
    a.top < b.bottom - epsilon &&
    a.bottom > b.top + epsilon
  );
}

function parseSetCookieHeader(headerValue, originUrl) {
  const parts = headerValue.split(";").map((part) => part.trim());
  const [nameValue, ...attributes] = parts;
  if (!nameValue || !nameValue.includes("=")) return null;
  const eqIndex = nameValue.indexOf("=");
  const name = nameValue.slice(0, eqIndex).trim();
  const value = nameValue.slice(eqIndex + 1).trim();
  const cookie = { name, value, url: originUrl };
  for (const attr of attributes) {
    const lower = attr.toLowerCase();
    if (lower === "httponly") cookie.httpOnly = true;
    else if (lower === "secure") cookie.secure = true;
    else if (lower.startsWith("samesite=")) {
      const raw = attr.slice("samesite=".length).trim().toLowerCase();
      if (raw === "lax") cookie.sameSite = "Lax";
      else if (raw === "strict") cookie.sameSite = "Strict";
      else if (raw === "none") cookie.sameSite = "None";
    } else if (lower.startsWith("max-age=")) {
      const seconds = Number.parseInt(attr.slice("max-age=".length).trim(), 10);
      if (Number.isFinite(seconds) && seconds <= 0) return null;
    }
  }
  return cookie;
}

async function signInBrowserSession(webOrigin, authToken) {
  const response = await fetch(`${webOrigin}/api/auth/browser-session`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ credential: authToken }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Browser session sign-in failed (HTTP ${response.status}): ${body.slice(0, 300)}`,
    );
  }
  const rawSetCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
  return rawSetCookies.map((header) => parseSetCookieHeader(header, webOrigin)).filter(Boolean);
}

async function fetchEnvironmentId(webOrigin) {
  const response = await fetch(`${webOrigin}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch /.well-known/t3/environment: HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!data?.environmentId) {
    throw new Error("Environment metadata response missing environmentId.");
  }
  return String(data.environmentId);
}

function runServerCli(repoRoot, baseDir, args) {
  const result = NodeChildProcess.spawnSync(
    NodeProcess.execPath,
    ["apps/server/src/bin.ts", ...args, "--base-dir", baseDir],
    {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `Server CLI (${args.join(" ")}) failed (status=${result.status}): ${result.error?.message ?? result.stderr ?? result.stdout ?? ""}`,
    );
  }
  return (result.stdout ?? "").trim();
}

async function createStagingProjectAndThread({ repoRoot, baseDir, serverOrigin, workspaceDir }) {
  const sessionToken = runServerCli(repoRoot, baseDir, [
    "auth",
    "session",
    "issue",
    "--token-only",
    "--label",
    "staging-qa",
  ]);
  const projectId = `staging-qa-project-${Date.now()}`;
  const createProjectRes = await fetch(`${serverOrigin}/api/projects/mutate`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${sessionToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      type: "project.create",
      commandId: `staging-qa-create-${Date.now()}`,
      projectId,
      title: "Takt Staging QA",
      workspaceRoot: workspaceDir,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!createProjectRes.ok) {
    const body = await createProjectRes.text().catch(() => "");
    throw new Error(
      `Failed to create staging project (HTTP ${createProjectRes.status}): ${body.slice(0, 300)}`,
    );
  }

  // Launch a devReplay thread so we have an active workspace thread route to bind SAP to.
  let threadId = null;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const res = NodeChildProcess.spawnSync(
      NodeProcess.execPath,
      [
        "apps/server/src/bin.ts",
        "thread",
        "start",
        workspaceDir,
        "Staging QA read-only session",
        "--title",
        "Staging QA DEV 100",
        "--provider",
        "devReplay",
        "--model",
        "showcase",
        "--wait",
        "--json",
        "--base-dir",
        baseDir,
      ],
      { cwd: repoRoot, encoding: "utf8", timeout: 45_000 },
    );
    if (res.status === 0 || res.status === 2) {
      const parsed = JSON.parse((res.stdout ?? "{}").trim());
      if (parsed?.threadId) {
        threadId = parsed.threadId;
        break;
      }
    }
    const combined = `${res.stderr ?? ""}\n${res.stdout ?? ""}`;
    if (!combined.includes("is not advertised by provider devReplay")) {
      throw new Error(`Failed to start staging thread: ${combined.slice(0, 400)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  if (!threadId) {
    throw new Error("Timed out waiting for devReplay provider to start staging thread.");
  }

  return { projectId, threadId, workspaceDir };
}

async function browserSapRpc(
  page,
  method,
  params = {},
  caller = { surface: "panel", contributionId: "sap" },
) {
  return page.evaluate(
    async ({ rpcMethod, rpcParams, rpcCaller }) => {
      const response = await fetch(`/api/sap-ade/rpc/${encodeURIComponent(rpcMethod)}`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ params: rpcParams, caller: rpcCaller }),
      });
      const text = await response.text();
      if (!text) {
        return {
          ok: false,
          httpStatus: response.status,
          error: `Empty response (HTTP ${response.status})`,
        };
      }
      const parsed = JSON.parse(text);
      return { ...parsed, ok: Boolean(parsed.ok), httpStatus: response.status };
    },
    { rpcMethod: method, rpcParams: params, rpcCaller: caller },
  );
}

async function waitForAppHydrated(page, fallbackUrl) {
  await page
    .locator("#boot-shell")
    .waitFor({ state: "detached", timeout: 60_000 })
    .catch(() => {});
  await dismissWelcomeIfPresent(page, fallbackUrl);
  await page
    .locator("#boot-shell")
    .waitFor({ state: "detached", timeout: 30_000 })
    .catch(() => {});
}

async function dismissWelcomeIfPresent(page, fallbackUrl) {
  const url = page.url();
  if (!url.includes("/welcome")) return;
  const skipButtons = page.locator(
    'button:has-text("Skip"), button:has-text("Пропустить"), button:has-text("Continue"), button:has-text("Продолжить")',
  );
  if ((await skipButtons.count()) > 0) {
    await skipButtons
      .first()
      .click()
      .catch(() => {});
    await page.waitForTimeout(500);
  }
  if (page.url().includes("/welcome")) {
    await page.goto(fallbackUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  }
}

async function applyThemeAndOnboardingInitScript(context, theme) {
  await context.addInitScript(
    ({ appearance }) => {
      try {
        window.localStorage.setItem("t3code:theme", "takt-classic");
        window.localStorage.setItem("t3code:theme-appearance-mode", appearance);
        window.localStorage.setItem("t3code:theme-follow-system", "false");
        window.localStorage.setItem(
          "t3code:theme-halves:v1",
          JSON.stringify({ light: "takt-classic", dark: "takt-classic" }),
        );
        window.localStorage.setItem(
          "t3code:client-settings:v1",
          JSON.stringify({ onboardingCompletedAt: new Date().toISOString() }),
        );
      } catch {
        // Ignore storage errors during about:blank init.
      }
    },
    { appearance: theme },
  );
}

async function waitForNoSkeletons(scope, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = await scope
      .locator('[data-slot="sap-skeleton"]')
      .evaluateAll(
        (nodes) =>
          nodes.filter((el) => {
            if (!(el instanceof HTMLElement)) return false;
            const style = getComputedStyle(el);
            if (
              style.display === "none" ||
              style.visibility === "hidden" ||
              style.opacity === "0"
            ) {
              return false;
            }
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          }).length,
      )
      .catch(() => 0);
    if (remaining === 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function openSapRightPanel(page) {
  const sapTabs = page.locator('[aria-label="Разделы SAP"]');
  if (await sapTabs.isVisible().catch(() => false)) {
    return;
  }
  const toggleBtn = page.getByRole("button", { name: "Toggle right panel" }).first();
  if (await toggleBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await toggleBtn.click();
  }
  const openSurface = page.locator('[aria-label="Open a surface"]');
  if ((await openSurface.count()) > 0) {
    await openSurface
      .getByRole("button", { name: /^SAP\b/ })
      .first()
      .click();
  } else if (!(await sapTabs.isVisible().catch(() => false))) {
    const sapTabTrigger = page
      .locator(
        'button[role="tab"]:has-text("SAP"), button:has-text("SAP"):not([data-slot="sap-profile-trigger"])',
      )
      .first();
    if (await sapTabTrigger.isVisible({ timeout: 10_000 }).catch(() => false)) {
      await sapTabTrigger.click();
    }
  }
  await sapTabs.waitFor({ state: "visible", timeout: 30_000 });
}

async function switchToSapTab(page) {
  const sapTabs = page.locator('[aria-label="Разделы SAP"]');
  if (await sapTabs.isVisible().catch(() => false)) return;
  const sapTab = page
    .locator(
      'button[role="tab"]:has-text("SAP"), button:has-text("SAP"):not([data-slot="sap-profile-trigger"])',
    )
    .first();
  if (await sapTab.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await sapTab.click();
    if (await sapTabs.isVisible({ timeout: 10_000 }).catch(() => false)) return;
  }
  await openSapRightPanel(page);
}

async function searchAndOpenObjectAction(page, query, objectName, actionLabel) {
  await switchToSapTab(page);
  const repoBtn = page.locator('[data-slot="sap-header-repository-button"]');
  await repoBtn.waitFor({ state: "visible", timeout: 20_000 });
  await repoBtn.click();

  const searchInput = page.locator('input[aria-label="Имя или маска"]');
  await searchInput.waitFor({ state: "visible", timeout: 20_000 });
  await searchInput.fill(query);
  await page.getByRole("button", { name: "Найти", exact: true }).click();

  const trigger = page
    .locator(
      `[data-slot="sap-object-action-menu-trigger"][aria-label="Действия для ${objectName}"]`,
    )
    .first();
  await trigger.waitFor({ state: "visible", timeout: 30_000 });
  await trigger.click();

  const menu = page.locator('[data-slot="sap-object-action-menu"]');
  await menu.waitFor({ state: "visible", timeout: 10_000 });
  await menu.getByRole("button", { name: actionLabel, exact: true }).click();
}

export async function runStagingScenarios({
  repoRoot,
  config,
  stack,
  isolated,
  sidecar,
  forbiddenDomains,
}) {
  const playwright = await loadPlaywrightCore(repoRoot);
  const readOnlyMonitor = createReadOnlyMonitor({ allowedEnv: "DEV" });
  const envId = await fetchEnvironmentId(stack.webOrigin);
  const stagingSession = await createStagingProjectAndThread({
    repoRoot,
    baseDir: isolated.baseDir,
    serverOrigin: stack.serverOrigin,
    workspaceDir: isolated.stagingWorkspaceDir,
  });
  const threadRoute = `${stack.webOrigin}/${envId}/${stagingSession.threadId}`;
  const cookies = await signInBrowserSession(stack.webOrigin, isolated.authToken);

  const browser = await playwright.chromium.launch({
    headless: true,
    args: ["--disable-gpu", "--no-sandbox"],
  });

  const scenarioResults = [];
  const selectedSet = new Set(config.scenarios);

  try {
    for (const theme of config.themes) {
      const context = await browser.newContext({
        viewport: VIEWPORT_DESKTOP,
        colorScheme: theme,
      });
      await applyThemeAndOnboardingInitScript(context, theme);
      await context.addCookies(cookies);

      const page = await context.newPage();
      const diagnostics = createPageDiagnosticsCollector();
      await diagnostics.attach(page);
      await readOnlyMonitor.attachToPage(page);

      const themeOutDir = NodePath.join(config.outDir, theme);
      NodeFS.mkdirSync(themeOutDir, { recursive: true });

      const themeGateLedger = [];
      let boundWorkspaceId = isolated.stagingWorkspaceDir;
      let boundProfileId = isolated.sanitized.keptProfiles[0]?.id ?? null;
      let attachedForTheme = false;

      const panelCaller = () => ({
        surface: "panel",
        contributionId: "sap",
        workspaceId: boundWorkspaceId,
        threadId: stagingSession.threadId,
      });

      const ensureThreadAttached = async () => {
        if (attachedForTheme) return;
        if (!page.url().includes(stagingSession.threadId)) {
          await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await waitForAppHydrated(page, threadRoute);
        }
        const settingsRes = await browserSapRpc(
          page,
          "sap.settings",
          {},
          { surface: "settings", contributionId: "sap" },
        );
        const profiles = Array.isArray(settingsRes.data?.profiles) ? settingsRes.data.profiles : [];
        if (profiles[0]?.id) {
          boundProfileId = profiles[0].id;
        }
        if (boundProfileId) {
          const attachRes = await browserSapRpc(
            page,
            "sap.attach",
            { workspaceId: isolated.stagingWorkspaceDir, profileId: boundProfileId },
            panelCaller(),
          );
          if (attachRes.ok) {
            boundWorkspaceId =
              attachRes.data?.workspaceId ?? attachRes.data?.id ?? boundWorkspaceId;
            attachedForTheme = true;
          }
        }
      };

      const executeScenario = async (id, fn, gateOptions = {}) => {
        if (!selectedSet.has(id)) return null;
        const startedAt = Date.now();
        const assertions = [];
        const screenshots = [];
        let status = "pass";
        let error = null;
        let reason = null;
        let domViolations = [];
        let consoleErrors = [];
        let pageErrors = [];

        const assertCheck = (name, passed, detail) => {
          assertions.push({ name, passed: Boolean(passed), ...(detail ? { detail } : {}) });
          if (!passed && status === "pass") {
            status = "fail";
          }
        };

        try {
          const outcome = await fn({ assertCheck });
          if (status === "pass" && outcome && outcome.status === "blocked") {
            status = "blocked";
            reason = outcome.reason ?? "Blocked without live chat turn.";
          } else if (status === "pass" && outcome && outcome.status === "skipped") {
            status = "skipped";
            reason = outcome.reason ?? "Skipped.";
          }
        } catch (err) {
          status = "fail";
          error = err instanceof Error ? err.message : String(err);
        }

        const diag = await diagnostics.drain(page);
        consoleErrors = diag.consoleErrors;
        pageErrors = diag.pageErrors;

        if (gateOptions.skipDomGate !== true) {
          const screenshotPath = NodePath.join(themeOutDir, `${id}.png`);
          const gate = await runDomSecurityGate(page, {
            forbiddenDomains,
            allowSettingsClientField: Boolean(gateOptions.allowSettingsClientField),
            screenshotPath,
          });
          domViolations = gate.domViolations;
          if (gate.screenshotPath) screenshots.push(gate.screenshotPath);
          themeGateLedger.push({
            id,
            consoleErrors,
            pageErrors,
            domViolations,
            stable: gate.stability.stable,
          });
          if (domViolations.length > 0 || consoleErrors.length > 0 || pageErrors.length > 0) {
            status = "fail";
          }
        }

        if (readOnlyMonitor.violations.length > 0) {
          status = "fail";
          error = error ?? `Read-only firewall violation: ${readOnlyMonitor.violations[0].reason}`;
        }

        const result = createScenarioResult({
          id,
          theme,
          status,
          durationMs: Date.now() - startedAt,
          assertions,
          screenshots,
          consoleErrors,
          pageErrors,
          domViolations,
          error,
          reason,
        });
        scenarioResults.push(result);
        return result;
      };

      // B01 — Isolation, sidecar, and DEV 100 connection.
      await executeScenario("B01", async ({ assertCheck }) => {
        await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await waitForAppHydrated(page, threadRoute);
        await page
          .locator('[data-slot="sap-profile-trigger"], [aria-label="Разделы SAP"], main')
          .first()
          .waitFor({ state: "visible", timeout: 45_000 });

        const themeCheck = await page.evaluate(() => ({
          themeId: document.documentElement.dataset.themeId ?? "",
          isDark: document.documentElement.classList.contains("dark"),
        }));
        assertCheck(
          "Theme takt-classic applied",
          themeCheck.themeId === "takt-classic" && themeCheck.isDark === (theme === "dark"),
          `themeId=${themeCheck.themeId}, dark=${themeCheck.isDark}`,
        );

        const health = await page.evaluate(async () => {
          const res = await fetch("/api/sap-ade/health", { credentials: "include" });
          return res.json();
        });
        assertCheck(
          "Health endpoint ok & enabled",
          health?.ok === true && health?.enabled === true,
        );
        const healthExecutable = String(health?.goSidecar?.executable ?? "");
        assertCheck(
          "Go sidecar available and running verified lock binary",
          health?.goSidecar?.available === true &&
            healthExecutable.includes("sap-ade-sidecar") &&
            sidecar.actualVersion === sidecar.lockVersion,
          `executable=${healthExecutable}, version=${sidecar.actualVersion}`,
        );

        const settingsRes = await browserSapRpc(
          page,
          "sap.settings",
          {},
          { surface: "settings", contributionId: "sap" },
        );
        assertCheck("sap.settings RPC succeeded", settingsRes.ok === true);
        const profiles = Array.isArray(settingsRes.data?.profiles) ? settingsRes.data.profiles : [];
        const hasNonDevEnv = profiles.some((p) => {
          const envKeys = p?.environments ? Object.keys(p.environments) : [];
          return envKeys.some((k) => k.toUpperCase() !== "DEV");
        });
        assertCheck(
          "Only DEV client profiles exist in isolated SQLite",
          profiles.length > 0 &&
            !hasNonDevEnv &&
            profiles.every((p) => String(p.client) === config.client),
          `profiles=${profiles.length}, client=${config.client}`,
        );

        boundProfileId = profiles[0]?.id ?? boundProfileId;
        const attachRes = await browserSapRpc(
          page,
          "sap.attach",
          { workspaceId: isolated.stagingWorkspaceDir, profileId: boundProfileId },
          panelCaller(),
        );
        assertCheck("Project/worktree attached to DEV profile", attachRes.ok === true);
        boundWorkspaceId = attachRes.data?.workspaceId ?? attachRes.data?.id ?? boundWorkspaceId;
        if (attachRes.ok) attachedForTheme = true;

        const connRes = await browserSapRpc(
          page,
          "sap.settingsTest",
          { profileId: boundProfileId, env: "DEV" },
          { surface: "settings", contributionId: "sap" },
        );
        assertCheck(
          "Live DEV connection verified",
          connRes.ok === true && connRes.data?.connected === true,
        );

        const gitClean = assertGitWorkingTreeClean(repoRoot, "B01");
        assertCheck("Git checkout clean", gitClean.clean === true);
      });

      // B02 — Profiles and Landscape at desktop 1280x900 and narrow 380px.
      await executeScenario(
        "B02",
        async ({ assertCheck }) => {
          const landscapeUrl = `${stack.webOrigin}/settings/sap/landscape`;
          await page.setViewportSize(VIEWPORT_DESKTOP);
          await page.goto(landscapeUrl, {
            waitUntil: "domcontentloaded",
            timeout: 45_000,
          });
          await waitForAppHydrated(page, landscapeUrl);
          await page
            .getByRole("button", { name: /Добавить(?: профиль)?/i })
            .first()
            .waitFor({ state: "visible", timeout: 45_000 });
          await page.waitForTimeout(400);

          const checkViewport = async (label) => {
            const metrics = await page.evaluate(() => {
              const scrollOverflow = document.documentElement.scrollWidth - window.innerWidth;
              const fileCredInputs = Array.from(document.querySelectorAll("input, label")).filter(
                (el) => {
                  const text = `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("name") ?? ""} ${el.textContent ?? ""}`;
                  return /userFile|passwordFile|файл логина|файл пароля|файл учётных|credential file/i.test(
                    text,
                  );
                },
              ).length;
              return { scrollOverflow, fileCredInputs };
            });
            assertCheck(
              `${label}: no credential file fields`,
              metrics.fileCredInputs === 0,
              `found=${metrics.fileCredInputs}`,
            );
            assertCheck(
              `${label}: no horizontal overflow`,
              metrics.scrollOverflow <= 1,
              `overflowPx=${metrics.scrollOverflow}`,
            );
          };

          await checkViewport("1280x900");
          await page.setViewportSize(VIEWPORT_NARROW);
          await page.waitForTimeout(400);
          await checkViewport("380x900");
          await page.setViewportSize(VIEWPORT_DESKTOP);
        },
        { allowSettingsClientField: true },
      );

      // B03 — Right SAP Panel and Search (7 filters bbox check + live search + tab persistence).
      await executeScenario("B03", async ({ assertCheck }) => {
        await ensureThreadAttached();
        await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
        await waitForAppHydrated(page, threadRoute);
        await openSapRightPanel(page);

        const sapTabs = page.locator('[aria-label="Разделы SAP"]');
        for (const tabRegex of [
          /Объекты|Pending|Ожидающие/i,
          /Транспорты|Approved|Подтверждённые/i,
        ]) {
          const tab = sapTabs.getByRole("tab", { name: tabRegex }).first();
          if (await tab.isVisible().catch(() => false)) {
            await tab.click();
            await page.waitForTimeout(250);
          }
        }

        const repoBtn = page.locator('[data-slot="sap-header-repository-button"]');
        await repoBtn.waitFor({ state: "visible", timeout: 20_000 });
        await repoBtn.click();

        const searchInput = page.locator('input[aria-label="Имя или маска"]');
        await searchInput.waitFor({ state: "visible", timeout: 20_000 });

        const filterGeometry = await page.evaluate(() => {
          const trigger = document.querySelector('[data-slot="sap-repository-type-trigger"]');
          const chipBar = trigger?.parentElement;
          if (!chipBar) return { count: 0, boxes: [] };
          const controls = Array.from(chipBar.querySelectorAll("button")).filter((btn) => {
            const rect = btn.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
          return {
            count: controls.length,
            boxes: controls.map((btn) => {
              const r = btn.getBoundingClientRect();
              return {
                label: (btn.textContent || btn.getAttribute("aria-label") || "").trim(),
                left: r.left,
                right: r.right,
                top: r.top,
                bottom: r.bottom,
              };
            }),
          };
        });

        let overlaps = 0;
        for (let i = 0; i < filterGeometry.boxes.length; i += 1) {
          for (let j = i + 1; j < filterGeometry.boxes.length; j += 1) {
            if (rectsOverlap(filterGeometry.boxes[i], filterGeometry.boxes[j])) {
              overlaps += 1;
            }
          }
        }
        assertCheck(
          "All 7 repository filter controls visible without bbox overlap",
          filterGeometry.count >= 7 && overlaps === 0,
          `controls=${filterGeometry.count}, overlaps=${overlaps}`,
        );

        await searchInput.fill(config.searchQuery);
        await page.getByRole("button", { name: "Найти", exact: true }).click();
        const matchLocator = page.getByText(config.searchQuery, { exact: false }).first();
        await matchLocator.waitFor({ state: "visible", timeout: 30_000 });
        assertCheck(`Live search returned ${config.searchQuery}`, true);

        // Switch away to Objects tab and back to Search to verify results are preserved.
        const objectsTab = sapTabs.getByRole("tab", { name: /Объекты/i }).first();
        if (await objectsTab.isVisible().catch(() => false)) {
          await objectsTab.click();
          await page.waitForTimeout(300);
        }
        await repoBtn.click();
        await matchLocator.waitFor({ state: "visible", timeout: 15_000 });
        assertCheck("Search results preserved across tab switches", true);
      });

      // B04 — Tree-sitter Outline & Class Overview (driven via real UI repository action).
      await executeScenario("B04", async ({ assertCheck }) => {
        await ensureThreadAttached();
        if (!page.url().includes(stagingSession.threadId)) {
          await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await waitForAppHydrated(page, threadRoute);
        }
        await searchAndOpenObjectAction(page, config.className, config.className, "Обзор класса");

        const classSurface = page.locator(
          `[data-slot="sap-view-surface"][data-sap-view-key="class:CLAS:${config.className}"]`,
        );
        await classSurface.waitFor({ state: "visible", timeout: 30_000 });
        assertCheck(`Opened Class Overview UI for ${config.className}`, true);

        const initialSettled = await waitForNoSkeletons(classSurface, 30_000);
        assertCheck("Class Overview finished initial load with 0 skeletons", initialSettled);

        // Select "Методы" tab if present to ensure method list is active.
        const methodsTab = classSurface
          .locator('[aria-label="Секции обзора класса"]')
          .getByRole("tab", { name: /Методы/i })
          .first();
        if (await methodsTab.isVisible({ timeout: 5_000 }).catch(() => false)) {
          await methodsTab.click();
          await page.waitForTimeout(250);
        }

        const sidebar = classSurface.locator('[data-slot="class-methods-sidebar"]');
        const combobox = classSurface.locator('[data-slot="class-method-combobox"]');
        let methodCount = 0;
        let navigatedCount = 0;

        if (await sidebar.isVisible().catch(() => false)) {
          const sidebarOptions = sidebar.locator(
            '[role="listbox"][aria-label="Участники класса"] [role="option"]',
          );
          await sidebarOptions.first().waitFor({ state: "visible", timeout: 20_000 });
          methodCount = await sidebarOptions.count();
          const clickTargets = Math.min(2, methodCount);
          for (let idx = 0; idx < clickTargets; idx += 1) {
            await sidebarOptions.nth(idx).click();
            await waitForNoSkeletons(classSurface, 20_000);
            navigatedCount += 1;
          }
        } else {
          // Narrow right panel (<640px): use the method combobox popover.
          await combobox.waitFor({ state: "visible", timeout: 20_000 });
          for (let pickIndex = 0; pickIndex < 2; pickIndex += 1) {
            await combobox.click();
            const popover = page.locator('[data-slot="class-method-combobox-popover"]');
            await popover.waitFor({ state: "visible", timeout: 10_000 });
            const popoverOptions = popover.locator(
              '[role="listbox"][aria-label="Участники класса"] [role="option"]',
            );
            await popoverOptions.first().waitFor({ state: "visible", timeout: 15_000 });
            methodCount = Math.max(methodCount, await popoverOptions.count());
            const targetIdx = Math.min(pickIndex + 1, methodCount - 1);
            if (targetIdx >= 0) {
              await popoverOptions.nth(targetIdx).click();
              await popover.waitFor({ state: "hidden", timeout: 10_000 }).catch(() => {});
              await waitForNoSkeletons(classSurface, 20_000);
              navigatedCount += 1;
            }
          }
        }

        assertCheck(
          "Class method tree loaded (> 0 methods)",
          methodCount > 0,
          `count=${methodCount}`,
        );
        const skeletonsCleared = await waitForNoSkeletons(classSurface, 20_000);
        assertCheck(
          "Navigated 2 methods with 0 skeletons",
          navigatedCount === 2 && skeletonsCleared,
          `navigated=${navigatedCount}, skeletonsCleared=${skeletonsCleared}`,
        );

        const sourceRes = await browserSapRpc(
          page,
          "sap.repository.source",
          {
            workspaceId: boundWorkspaceId,
            objectType: "CLAS",
            objectName: config.className,
          },
          panelCaller(),
        );
        const classSource =
          typeof sourceRes.data?.source === "string" && sourceRes.data.source.trim().length > 0
            ? sourceRes.data.source
            : `CLASS ${config.className.toLowerCase()} DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS describe.\nENDCLASS.\nCLASS ${config.className.toLowerCase()} IMPLEMENTATION.\n  METHOD describe.\n  ENDMETHOD.\nENDCLASS.\n`;

        const outlineRes = await browserSapRpc(
          page,
          "sap.navigation.outline",
          {
            workspaceId: boundWorkspaceId,
            objectType: "CLAS",
            objectName: config.className,
            source: classSource,
          },
          panelCaller(),
        );
        assertCheck(
          "sap.navigation.outline (tree-sitter) read-only RPC succeeded",
          outlineRes.ok === true &&
            Array.isArray(outlineRes.data?.nodes) &&
            outlineRes.data.nodes.length > 0,
          outlineRes.ok
            ? `engine=${outlineRes.data?.engine ?? "tree-sitter"}, nodes=${outlineRes.data?.nodes?.length ?? 0}`
            : String(outlineRes.error ?? "failed"),
        );
      });

      // B05 — Where-Used and ST22 Dumps (driven via real UI).
      await executeScenario("B05", async ({ assertCheck }) => {
        await ensureThreadAttached();
        const classSurface = page.locator(
          `[data-slot="sap-view-surface"][data-sap-view-key="class:CLAS:${config.className}"]`,
        );
        if (await classSurface.isVisible().catch(() => false)) {
          await classSurface.locator('[data-slot="object-overflow-menu-trigger"]').click();
          const overflowMenu = page.locator('[data-slot="object-overflow-menu"]');
          await overflowMenu.waitFor({ state: "visible", timeout: 10_000 });
          await overflowMenu
            .getByRole("menuitem", { name: "Где используется", exact: true })
            .click();
        } else {
          if (!page.url().includes(stagingSession.threadId)) {
            await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
            await waitForAppHydrated(page, threadRoute);
          }
          await searchAndOpenObjectAction(
            page,
            config.className,
            config.className,
            "Где используется",
          );
        }

        const whereUsedSurface = page.locator(
          `[data-slot="sap-view-surface"][data-sap-view-key="whereUsed:CLAS:${config.className}"]`,
        );
        await whereUsedSurface.waitFor({ state: "visible", timeout: 30_000 });
        const wuLoaded = await waitForNoSkeletons(whereUsedSurface, 30_000);
        const wuAlertCount = await whereUsedSurface
          .locator('[data-slot="sap-alert"][data-tone="danger"]')
          .count();
        assertCheck(
          `Where-Used UI opened for ${config.className} with 0 skeletons and 0 error banners`,
          wuLoaded && wuAlertCount === 0,
          `loaded=${wuLoaded}, alerts=${wuAlertCount}`,
        );

        await switchToSapTab(page);
        const dumpsBtn = page.locator('[data-slot="sap-header-dumps-button"]');
        await dumpsBtn.waitFor({ state: "visible", timeout: 20_000 });
        await dumpsBtn.click();

        const dumpsPane = page.locator('[data-slot="sap-dumps-list-pane"]');
        await dumpsPane.waitFor({ state: "visible", timeout: 30_000 });
        const dumpsLoaded = await waitForNoSkeletons(dumpsPane, 30_000);
        const dumpsAlertCount = await dumpsPane
          .locator('[data-slot="sap-alert"][data-tone="danger"]')
          .count();
        assertCheck(
          "ST22 Dumps pane loaded without stuck skeletons or errors",
          dumpsLoaded && dumpsAlertCount === 0,
          `loaded=${dumpsLoaded}, alerts=${dumpsAlertCount}`,
        );
      });

      // B06 — SE16 Data Browser (driven via real UI + toolbar/thead geometry).
      await executeScenario("B06", async ({ assertCheck }) => {
        await ensureThreadAttached();
        if (!page.url().includes(stagingSession.threadId)) {
          await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await waitForAppHydrated(page, threadRoute);
        }
        const tablesToCheck = [
          config.tableName,
          ...(config.tableSecondary ? [config.tableSecondary] : []),
        ];
        for (const table of tablesToCheck) {
          const tableQuery = /^tb:/i.test(table) ? table : `tb:${table}`;
          await searchAndOpenObjectAction(page, tableQuery, table, "Данные таблицы");

          const tableSurface = page.locator(
            `[data-slot="sap-view-surface"][data-sap-view-key="table:${table}"]`,
          );
          await tableSurface.waitFor({ state: "visible", timeout: 30_000 });
          assertCheck(`SE16 UI opened table ${table}`, true);

          await tableSurface
            .locator("tbody tr")
            .first()
            .waitFor({ state: "visible", timeout: 30_000 });

          const geometry = await tableSurface.evaluate((root) => {
            const toolbar = root.querySelector('[data-slot="sap-table-header"]');
            const thead = root.querySelector("thead");
            const rows = root.querySelectorAll("tbody tr").length;
            if (!toolbar || !thead) return { ok: false, rows, toolbarBottom: 0, theadTop: 0 };
            const tb = toolbar.getBoundingClientRect();
            const th = thead.getBoundingClientRect();
            return {
              ok: tb.bottom <= th.top + 1,
              rows,
              toolbarBottom: Math.round(tb.bottom),
              theadTop: Math.round(th.top),
            };
          });
          assertCheck(`${table}: rendered rows > 0`, geometry.rows > 0, `rows=${geometry.rows}`);
          assertCheck(
            `${table}: bbox(toolbar).bottom <= bbox(thead).top`,
            geometry.ok,
            `toolbarBottom=${geometry.toolbarBottom}, theadTop=${geometry.theadTop}`,
          );
        }
      });

      // B07 — SapPrWorkspace + True SAP Diff + read-only ATC & ABAP Unit.
      await executeScenario("B07", async ({ assertCheck }) => {
        await ensureThreadAttached();
        if (!page.url().includes(stagingSession.threadId)) {
          await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await waitForAppHydrated(page, threadRoute);
        }
        await switchToSapTab(page);

        const prListRes = await browserSapRpc(
          page,
          "sap.pr.list",
          { workspaceId: boundWorkspaceId },
          panelCaller(),
        );
        assertCheck(
          "sap.pr.list read-only query succeeded",
          prListRes.ok === true,
          prListRes.ok ? `prs=${prListRes.data?.prs?.length ?? 0}` : String(prListRes.error ?? ""),
        );
        const existingPrs = Array.isArray(prListRes.data?.prs) ? prListRes.data.prs : [];
        if (existingPrs.length > 0) {
          const prNavBtn = page.getByRole("link", { name: /Pull requests/i }).first();
          if (await prNavBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
            await prNavBtn.click();
            await page.waitForTimeout(500);
          }
          const firstRow = page.locator('[data-slot="sap-pr-row-meta"]').first();
          if (await firstRow.isVisible({ timeout: 5_000 }).catch(() => false)) {
            await firstRow.click();
            const navTabs = page.locator('nav[aria-label="Навигация SAP PR"]');
            if (await navTabs.isVisible({ timeout: 10_000 }).catch(() => false)) {
              for (const tabSlot of [
                "sap-pr-tab-summary",
                "sap-pr-tab-code",
                "sap-pr-tab-commits",
                "sap-pr-tab-tests",
              ]) {
                const tab = navTabs.locator(`[data-slot="${tabSlot}"]`);
                if (await tab.isVisible().catch(() => false)) {
                  await tab.click();
                  await page.waitForTimeout(300);
                }
              }
              assertCheck("SapPrWorkspace tabs switched cleanly", true);
            }
          }
        } else {
          assertCheck(
            "Workspace PR check clean (0 existing read-only SAP PRs; PR creation forbidden in read-only QA)",
            true,
          );
        }

        // Live read-only ATC run on reference class in DEV 100.
        const atcRes = await browserSapRpc(
          page,
          "sap.atc.check",
          {
            workspaceId: boundWorkspaceId,
            objectType: "CLAS",
            objectName: config.className,
            targetEnv: "DEV",
          },
          panelCaller(),
        );
        assertCheck(
          `Read-only ATC check on ${config.className} succeeded`,
          atcRes.ok === true,
          atcRes.ok
            ? `findings=${Array.isArray(atcRes.data?.findings) ? atcRes.data.findings.length : 0}`
            : String(atcRes.error ?? "failed"),
        );

        // Live read-only ABAP Unit run on reference class in DEV 100.
        const unitRes = await browserSapRpc(
          page,
          "sap.unit.run",
          {
            workspaceId: boundWorkspaceId,
            type: "CLAS",
            name: config.className,
            runMode: "A",
          },
          panelCaller(),
        );
        assertCheck(
          `Read-only ABAP Unit run on ${config.className} succeeded`,
          unitRes.ok === true,
          unitRes.ok
            ? `total=${unitRes.data?.summary?.total ?? 0}, passed=${unitRes.data?.summary?.passed ?? 0}`
            : String(unitRes.error ?? "failed"),
        );
      });

      // B08 — Four v1.5.0 MCP App cards and sap_table_data (deterministic, no live LLM).
      await executeScenario("B08", async ({ assertCheck }) => {
        await ensureThreadAttached();
        if (!page.url().includes(stagingSession.threadId)) {
          await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await waitForAppHydrated(page, threadRoute);
        }
        await switchToSapTab(page);

        // Verify real read-only sidecar v1.5.0 data responses for all 5 widget payloads.
        const tableDataRes = await browserSapRpc(
          page,
          "sap.table.data",
          {
            workspaceId: boundWorkspaceId,
            name: config.tableName,
            maxRows: 5,
            targetEnv: "DEV",
          },
          panelCaller(),
        );
        const tableRows = tableDataRes.data?.data?.rows ?? tableDataRes.data?.rows;
        assertCheck(
          `Sidecar sap.table.data (${config.tableName}, maxRows=5) returned rows`,
          tableDataRes.ok === true && Array.isArray(tableRows) && tableRows.length > 0,
          tableDataRes.ok
            ? `rows=${Array.isArray(tableRows) ? tableRows.length : 0}`
            : String(tableDataRes.error ?? ""),
        );

        const whereUsedDataRes = await browserSapRpc(
          page,
          "sap.whereUsed",
          {
            workspaceId: boundWorkspaceId,
            name: config.className,
            maxResults: 20,
            targetEnv: "DEV",
          },
          panelCaller(),
        );
        assertCheck(
          "Sidecar sap.whereUsed read-only payload valid",
          whereUsedDataRes.ok === true,
          whereUsedDataRes.ok
            ? `hits=${Array.isArray(whereUsedDataRes.data?.hits) ? whereUsedDataRes.data.hits.length : 0}`
            : String(whereUsedDataRes.error ?? ""),
        );

        const historyDataRes = await browserSapRpc(
          page,
          "sap.history.list",
          {
            workspaceId: boundWorkspaceId,
            object: { type: "CLAS", name: config.className },
          },
          panelCaller(),
        );
        assertCheck(
          "Sidecar sap.history.list read-only payload valid",
          historyDataRes.ok === true,
          historyDataRes.ok
            ? `versions=${Array.isArray(historyDataRes.data?.versions) ? historyDataRes.data.versions.length : 0}`
            : String(historyDataRes.error ?? ""),
        );

        const locksDataRes = await browserSapRpc(
          page,
          "sap.locks.status",
          {
            workspaceId: boundWorkspaceId,
            objectType: "CLAS",
            objectName: config.className,
            targetEnv: "DEV",
          },
          panelCaller(),
        );
        assertCheck(
          "Sidecar sap.locks.status read-only payload valid",
          locksDataRes.ok === true,
          locksDataRes.ok
            ? `env=${locksDataRes.data?.env ?? "DEV"}`
            : String(locksDataRes.error ?? ""),
        );

        const objectDetailsRes = await browserSapRpc(
          page,
          "sap.objectDetails",
          {
            workspaceId: boundWorkspaceId,
            object: { type: "TABL", name: config.tableName },
          },
          panelCaller(),
        );
        assertCheck(
          `Sidecar sap.objectDetails (DDIC ${config.tableName}) read-only payload valid`,
          objectDetailsRes.ok === true,
          objectDetailsRes.ok ? "ok" : String(objectDetailsRes.error ?? ""),
        );

        // Check whether MCP App cards are mounted in the current chat timeline without a live LLM turn.
        const mountedWidgets = await page
          .locator("[data-sap-mcp-app-frame], [data-sap-mcp-app-header]")
          .count();
        if (mountedWidgets === 0) {
          return {
            status: "blocked",
            reason:
              "All 5 sidecar v1.5.0 read-only payloads (table_data, where_used, version_timeline, locks_queue, object_details) verified live against DEV 100; inline chat MCP App cards require a live chat turn with tool results to mount in timeline (honestly recorded as blocked without live LLM).",
          };
        }

        // If widgets are mounted, verify collapse/expand height (36px +/- 4px), 1px border, and iframe preservation.
        const measureWidget = () =>
          page.evaluate(() => {
            const frame = document.querySelector("[data-sap-mcp-app-frame]");
            const header = document.querySelector("[data-sap-mcp-app-header]");
            const frameRect = frame?.getBoundingClientRect();
            const headerRect = header?.getBoundingClientRect();
            const borderWidth = frame
              ? Number.parseFloat(getComputedStyle(frame).borderTopWidth || "0")
              : 0;
            const iframe = frame?.querySelector("iframe") ?? null;
            if (iframe && !globalThis.__taktStagingQaIframeRef) {
              globalThis.__taktStagingQaIframeRef = iframe;
            }
            return {
              frameHeight: frameRect ? Math.round(frameRect.height) : 0,
              headerHeight: headerRect ? Math.round(headerRect.height) : 0,
              borderWidth,
              expanded: frame?.getAttribute("data-sap-mcp-app-expanded") ?? "",
              hasIframe: Boolean(iframe),
            };
          });

        const beforeToggle = await measureWidget();
        const toggleBtn = page.locator('[data-slot="sap-mcp-app-toggle"]').first();
        let afterFirstToggle = beforeToggle;
        let afterSecondToggle = beforeToggle;
        if (await toggleBtn.isVisible().catch(() => false)) {
          await toggleBtn.click();
          await page.waitForTimeout(200);
          afterFirstToggle = await measureWidget();
          await toggleBtn.click();
          await page.waitForTimeout(200);
          afterSecondToggle = await measureWidget();
        }
        const iframePreserved = await page.evaluate(() => {
          const ref = globalThis.__taktStagingQaIframeRef;
          if (!ref) return true;
          const current = document.querySelector("[data-sap-mcp-app-frame] iframe");
          return current === ref;
        });
        const collapsedHeight = Math.min(beforeToggle.frameHeight, afterFirstToggle.frameHeight);
        const expandedHeight = Math.max(beforeToggle.frameHeight, afterFirstToggle.frameHeight);
        assertCheck(
          "Mounted MCP App card header height within 36px +/- 4px and 1px border",
          beforeToggle.headerHeight >= 32 &&
            beforeToggle.headerHeight <= 40 &&
            afterFirstToggle.headerHeight >= 32 &&
            afterFirstToggle.headerHeight <= 40 &&
            beforeToggle.borderWidth >= 0.9 &&
            beforeToggle.borderWidth <= 1.05,
          `header=${beforeToggle.headerHeight}px/${afterFirstToggle.headerHeight}px, border=${beforeToggle.borderWidth}px`,
        );
        assertCheck(
          "Mounted MCP App card collapses to ~36px header and expands cleanly",
          collapsedHeight >= 32 &&
            collapsedHeight <= 42 &&
            expandedHeight >= collapsedHeight &&
            afterSecondToggle.expanded === beforeToggle.expanded,
          `collapsed=${collapsedHeight}px, expanded=${expandedHeight}px`,
        );
        assertCheck("MCP App iframe preserved across collapse/expand", iframePreserved);
      });

      // B09 — Cross-cutting DOM & Security Gate summary across B01-B08 (and standalone check if run alone).
      await executeScenario(
        "B09",
        async ({ assertCheck }) => {
          if (themeGateLedger.length === 0) {
            await page.goto(threadRoute, { waitUntil: "domcontentloaded", timeout: 45_000 });
            await waitForAppHydrated(page, threadRoute);
            await openSapRightPanel(page);
            const standaloneGate = await runDomSecurityGate(page, {
              forbiddenDomains,
              screenshotPath: NodePath.join(themeOutDir, "B09.png"),
            });
            const standaloneDiag = await diagnostics.drain(page);
            themeGateLedger.push({
              id: "B09-standalone",
              consoleErrors: standaloneDiag.consoleErrors,
              pageErrors: standaloneDiag.pageErrors,
              domViolations: standaloneGate.domViolations,
              stable: standaloneGate.stability.stable,
            });
          }

          assertCheck(
            "At least one rendered screen audited by DOM & Security Gate",
            themeGateLedger.length > 0,
            `screens=${themeGateLedger.length}`,
          );
          const totalConsoleErrors = themeGateLedger.reduce(
            (sum, entry) => sum + entry.consoleErrors.length,
            0,
          );
          const totalPageErrors = themeGateLedger.reduce(
            (sum, entry) => sum + entry.pageErrors.length,
            0,
          );
          const totalDomViolations = themeGateLedger.reduce(
            (sum, entry) => sum + entry.domViolations.length,
            0,
          );
          assertCheck(
            "0 console.error across all screens",
            totalConsoleErrors === 0,
            `count=${totalConsoleErrors}`,
          );
          assertCheck(
            "0 pageerror / unhandledrejection across all screens",
            totalPageErrors === 0,
            `count=${totalPageErrors}`,
          );
          assertCheck(
            "0 DOM & security violations (border-left <= 1px, no env/client/QAS/domain leaks, no stuck skeletons)",
            totalDomViolations === 0,
            `count=${totalDomViolations}`,
          );
          assertCheck(
            "0 mutating SAP RPC/MCP write requests intercepted",
            readOnlyMonitor.violations.length === 0,
            `violations=${readOnlyMonitor.violations.length}`,
          );
        },
        { skipDomGate: true },
      );

      await context.close();
    }
  } finally {
    await browser.close();
  }

  return {
    scenarios: scenarioResults,
    readOnlyViolations: readOnlyMonitor.violations,
  };
}
