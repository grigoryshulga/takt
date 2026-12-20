#!/usr/bin/env node
// Reproducible Takt Docs real-UI asset generator (Hero, SAP clips, T3Code clips, Docs screens).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  buildAbapUnitResult,
  buildClassOverview,
  buildLegacyDiffPayload,
  buildTableDocument,
  ENV_ID,
  PROFILE_ID,
  PROJECT_ID,
  THREAD_IDS,
} from "./fixtures.mjs";
import {
  ALLOWED_SECTIONS,
  GIF_MAX_BYTES,
  MP4_FPS,
  SECTION_SPECS,
  SYNTHETIC_ENTITIES,
} from "./manifest.mjs";
import {
  createFrameRecorder,
  encodeGifFromFrames,
  encodeMp4FromFrames,
  encodeWebp,
} from "./media.mjs";
import { startDocsMockServer } from "./mock-server.mjs";
import { formatValidationReport, validateAssetsDirectory } from "./validate.mjs";

const THIS_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const REPO_ROOT = NodePath.resolve(THIS_DIR, "../../..");
const WEB_DIST_DIR = NodePath.join(REPO_ROOT, "apps/web/dist");

const SAP_PR_DETAIL_ROUTE = `/pull-requests?host=sap-pr.local&selectedUrl=${encodeURIComponent(
  "https://sap-pr.local/sap-pr/erp-dev/42",
)}&repository=${encodeURIComponent(
  "sap-pr/erp-dev",
)}&number=42&selectedProjectId=${PROJECT_ID}&selectedHost=sap-pr.local&selectedEnvironmentId=${ENV_ID}`;

export function expandHomeDir(rawPath, homeDir = NodeOS.homedir()) {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/")) return NodePath.join(homeDir, rawPath.slice(2));
  return rawPath;
}

export function parseCliArgs(argv, homeDir = NodeOS.homedir()) {
  let outDir = expandHomeDir("~/takt-assets-drop", homeDir);
  let sections = [...ALLOWED_SECTIONS];
  let validateOnly = false;
  let skipBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && i + 1 < argv.length) {
      outDir = NodePath.resolve(expandHomeDir(argv[i + 1], homeDir));
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) {
      outDir = NodePath.resolve(expandHomeDir(arg.slice("--out=".length), homeDir));
      continue;
    }
    if (arg === "--only" && i + 1 < argv.length) {
      sections = parseSectionList(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith("--only=")) {
      sections = parseSectionList(arg.slice("--only=".length));
      continue;
    }
    if (arg === "--validate-only") {
      validateOnly = true;
      continue;
    }
    if (arg === "--skip-build") {
      skipBuild = true;
      continue;
    }
    throw new Error(`Unknown CLI flag: ${arg}`);
  }

  return { outDir, sections, validateOnly, skipBuild };
}

function parseSectionList(raw) {
  const parts = raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
  if (parts.length === 0) {
    throw new Error("--only requires at least one section (hero,sap,t3,docs).");
  }
  const unique = [];
  for (const part of parts) {
    if (!ALLOWED_SECTIONS.includes(part)) {
      throw new Error(
        `Invalid section "${part}". Allowed sections: ${ALLOWED_SECTIONS.join(", ")}.`,
      );
    }
    if (!unique.includes(part)) unique.push(part);
  }
  return unique;
}

function resolveChromiumExecutable() {
  const candidates = [
    NodeProcess.env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function loadPlaywright() {
  const requireFromScripts = NodeModule.createRequire(
    NodePath.join(REPO_ROOT, "scripts/package.json"),
  );
  return requireFromScripts("playwright-core");
}

function ensureWebDistBuilt(skipBuild) {
  const indexHtml = NodePath.join(WEB_DIST_DIR, "index.html");
  if (NodeFS.existsSync(indexHtml)) return;
  if (skipBuild) {
    throw new Error(`Missing ${indexHtml} and --skip-build was set.`);
  }
  const vpBin = NodePath.join(REPO_ROOT, "node_modules/.bin/vp");
  NodeProcess.stdout.write("Building apps/web bundle...\n");
  const result = NodeChildProcess.spawnSync(vpBin, ["run", "--filter", "@t3tools/web", "build"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error(`apps/web build failed with exit code ${result.status}`);
  }
}

async function openTaktContext({
  browser,
  baseUrl,
  theme,
  viewport,
  deviceScaleFactor = 2,
  threadId = THREAD_IDS.main,
  openSapPanel = true,
  collapseSidebar = false,
  maximizeRightPanel = false,
  rightPanelWidth = null,
}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    locale: "ru-RU",
    colorScheme: theme,
  });
  const page = await context.newPage();

  await page.addInitScript(
    ({ mode, panelWidth }) => {
      localStorage.setItem("t3code:theme", "takt-classic");
      localStorage.setItem("t3code:theme-appearance-mode", mode);
      localStorage.setItem("t3code:theme-follow-system", "false");
      localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ language: "ru" }));
      if (panelWidth !== null) {
        localStorage.setItem("t3code:right-panel-width", String(panelWidth));
      }
    },
    { mode: theme, panelWidth: rightPanelWidth },
  );

  await page.goto(`${baseUrl}/${ENV_ID}/${threadId}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('button[aria-label="Показать/скрыть правую панель"]', {
    timeout: 15_000,
  });
  await page.waitForFunction(() => document.body.innerText.includes("LT-4821"), {
    timeout: 15_000,
  });
  await page.waitForTimeout(450);

  if (openSapPanel) {
    await page.locator('button[aria-label="Показать/скрыть правую панель"]').click();
    await page.getByText("SAP", { exact: true }).click();
    await page.waitForFunction(
      () =>
        Boolean(document.querySelector('[data-slot="sap-target-badge"]')) ||
        document.body.innerText.includes("Объекты"),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(350);
  }

  if (collapseSidebar) {
    const sidebarState = await page
      .locator('[data-slot="sidebar-wrapper"]')
      .first()
      .getAttribute("data-sidebar-state");
    if (sidebarState === "expanded") {
      const toggleSidebar = page.locator("[data-sidebar-control] button").first();
      if (await toggleSidebar.isVisible()) {
        await toggleSidebar.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-slot="sidebar-wrapper"]')
              ?.getAttribute("data-sidebar-state") === "collapsed",
          { timeout: 5_000 },
        );
        await page.waitForTimeout(260);
      }
    }
  }

  if (maximizeRightPanel) {
    const maxBtn = page.locator('button[aria-label="Развернуть панель"]').first();
    if (await maxBtn.isVisible()) {
      await maxBtn.click();
      await page.waitForTimeout(260);
    }
  }

  return { context, page };
}

async function openRouteContext({
  browser,
  baseUrl,
  routePath,
  theme,
  viewport,
  deviceScaleFactor = 2,
  readyText = null,
}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor,
    locale: "ru-RU",
    colorScheme: theme,
  });
  const page = await context.newPage();

  await page.addInitScript(
    ({ mode }) => {
      localStorage.setItem("t3code:theme", "takt-classic");
      localStorage.setItem("t3code:theme-appearance-mode", mode);
      localStorage.setItem("t3code:theme-follow-system", "false");
      localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ language: "ru" }));
    },
    { mode: theme },
  );

  await page.goto(`${baseUrl}${routePath}`, { waitUntil: "domcontentloaded" });
  if (readyText) {
    await page.waitForFunction((needle) => document.body.innerText.includes(needle), readyText, {
      timeout: 15_000,
    });
  }
  await page.waitForTimeout(550);
  return { context, page };
}

async function setRightPanelWidth(page, widthPx) {
  await page.evaluate((targetWidth) => {
    const panels = [...document.querySelectorAll('[data-slot="right-panel"], aside')];
    for (const el of panels) {
      if (
        el.innerText &&
        (el.innerText.includes("Объекты") ||
          el.innerText.includes("Транспорты") ||
          el.querySelector('[data-slot="sap-target-badge"]'))
      ) {
        el.style.width = `${targetWidth}px`;
        el.style.minWidth = `${targetWidth}px`;
        el.style.maxWidth = `${targetWidth}px`;
      }
    }
  }, widthPx);
  await page.waitForTimeout(150);
}

async function isolateRightPanelFullFrame(page, zoom = 1) {
  await page.evaluate((zoomFactor) => {
    const style = document.createElement("style");
    style.id = "takt-docs-isolate-right-panel";
    style.textContent = `
      [data-slot="sidebar"],
      [data-slot="sidebar-wrapper"] > [data-slot="sidebar-gap"],
      [data-sidebar-control] {
        display: none !important;
      }
      html {
        zoom: ${zoomFactor};
      }
    `;
    document.head.appendChild(style);
  }, zoom);
  await page.waitForTimeout(180);
}

async function installCursorOverlay(page) {
  await page.evaluate(() => {
    if (document.getElementById("takt-demo-cursor")) return;
    const cursor = document.createElement("div");
    cursor.id = "takt-demo-cursor";
    cursor.style.cssText = [
      "position: fixed",
      "left: -40px",
      "top: -40px",
      "width: 18px",
      "height: 18px",
      "border-radius: 999px",
      "background: rgba(35, 143, 131, 0.28)",
      "border: 2px solid #55bdb1",
      "box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45)",
      "pointer-events: none",
      "z-index: 999999",
      "transform: translate(-50%, -50%)",
      "transition: none",
    ].join(";");
    document.body.appendChild(cursor);
    window.__taktCursorPos = { x: 120, y: 120 };
  });
}

async function setCursorPos(page, x, y, pressed = false) {
  await page.evaluate(
    ({ cx, cy, isPressed }) => {
      const el = document.getElementById("takt-demo-cursor");
      if (!el) return;
      el.style.left = `${cx}px`;
      el.style.top = `${cy}px`;
      el.style.transform = isPressed
        ? "translate(-50%, -50%) scale(0.75)"
        : "translate(-50%, -50%) scale(1)";
      el.style.background = isPressed ? "rgba(85, 189, 177, 0.65)" : "rgba(35, 143, 131, 0.28)";
      window.__taktCursorPos = { x: cx, y: cy };
    },
    { cx: x, cy: y, isPressed: pressed },
  );
}

async function glideCursor(page, recorder, targetX, targetY, steps = 10) {
  const start = await page.evaluate(() => window.__taktCursorPos ?? { x: 100, y: 100 });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const x = start.x + (targetX - start.x) * ease;
    const y = start.y + (targetY - start.y) * ease;
    await setCursorPos(page, x, y, false);
    await page.mouse.move(x, y);
    await recorder.capture(1);
  }
}

async function glideAndClickLocator(page, recorder, locator, steps = 10) {
  const box = await locator.boundingBox();
  if (!box) return false;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await glideCursor(page, recorder, cx, cy, steps);
  await setCursorPos(page, cx, cy, true);
  await recorder.capture(3);
  await locator.click();
  await page.waitForTimeout(280);
  await setCursorPos(page, cx, cy, false);
  await recorder.capture(3);
  return true;
}

async function saveStaticPair(page, outDir, section, slotId, theme) {
  const pngPath = NodePath.join(outDir, section, `${slotId}-${theme}.png`);
  const webpPath = NodePath.join(outDir, section, `${slotId}-${theme}.webp`);
  NodeFS.mkdirSync(NodePath.dirname(pngPath), { recursive: true });
  await page.screenshot({ path: pngPath, type: "png" });
  encodeWebp(pngPath, webpPath);
}

async function captureHeroSection({ browser, mockServer, outDir }) {
  const spec = SECTION_SPECS.hero;
  for (const theme of spec.themes) {
    // 1. hero-01-sap-objects: Full 3-column Takt with Объекты tab, profile switcher & MCP App
    {
      mockServer.resetState({ diffMode: "batch", approved: false });
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: spec.viewport,
        openSapPanel: true,
        rightPanelWidth: 460,
      });
      await setRightPanelWidth(page, 460);
      const objectsTab = page.getByRole("tab", { name: /Объекты/i }).first();
      if (await objectsTab.isVisible()) {
        await objectsTab.click();
        await page.waitForTimeout(400);
      }
      await saveStaticPair(page, outDir, "hero", "hero-01-sap-objects", theme);
      await context.close();
    }

    // 2. hero-02-sap-transports: Full 3-column Takt with Транспорты (CTS) tab & STMS DEV->TEST->PRD
    {
      mockServer.resetState();
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: spec.viewport,
        openSapPanel: true,
        rightPanelWidth: 480,
      });
      await setRightPanelWidth(page, 480);
      const transportsTab = page.getByRole("tab", { name: /Транспорты/i }).first();
      if (await transportsTab.isVisible()) {
        await transportsTab.click();
        await page.waitForTimeout(600);
      } else {
        const transportsBtn = page.getByText("Транспорты", { exact: true }).first();
        if (await transportsBtn.isVisible()) {
          await transportsBtn.click();
          await page.waitForTimeout(600);
        }
      }
      await saveStaticPair(page, outDir, "hero", "hero-02-sap-transports", theme);
      await context.close();
    }

    // 3. hero-03-class-viewer: Unified Class Viewer alongside sidebar
    {
      mockServer.resetState();
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: spec.viewport,
        openSapPanel: true,
        maximizeRightPanel: true,
      });
      mockServer.pushSapViewOpened("inspector", `class:CLAS:${SYNTHETIC_ENTITIES.className}`, {
        viewKind: "class",
        viewId: `class:CLAS:${SYNTHETIC_ENTITIES.className}`,
        objectType: "CLAS",
        objectName: SYNTHETIC_ENTITIES.className,
        profileId: PROFILE_ID,
        system: "DEV",
        profileLabel: "ERP DEV",
        overview: buildClassOverview(),
      });
      await page.waitForTimeout(900);
      await saveStaticPair(page, outDir, "hero", "hero-03-class-viewer", theme);
      await context.close();
    }

    // 4. hero-04-pr-post-atc: Native /pull-requests with SAP PR filter & PR #42 post-publish ATC
    {
      mockServer.resetState();
      const { context, page } = await openRouteContext({
        browser,
        baseUrl: mockServer.baseUrl,
        routePath: SAP_PR_DETAIL_ROUTE,
        theme,
        viewport: spec.viewport,
        readyText: "LT-4821",
      });
      await page
        .waitForFunction(
          () =>
            document.body.innerText.includes("Требует исправления ATC") ||
            document.body.innerText.includes("CI_LOOP_SELECT"),
          { timeout: 8_000 },
        )
        .catch(() => {});
      await page.waitForTimeout(500);
      await saveStaticPair(page, outDir, "hero", "hero-04-pr-post-atc", theme);
      await context.close();
    }
  }
}

async function finalizeVideoSlot({
  framesDir,
  recorder,
  posterFrameIndex,
  outDir,
  section,
  slotId,
  width,
  height,
}) {
  const mp4Path = NodePath.join(outDir, section, `${slotId}.mp4`);
  const gifPath = NodePath.join(outDir, section, `${slotId}.gif`);
  const posterPath = NodePath.join(outDir, section, `${slotId}.png`);
  NodeFS.mkdirSync(NodePath.dirname(mp4Path), { recursive: true });
  NodeFS.copyFileSync(recorder.framePath(posterFrameIndex), posterPath);
  encodeMp4FromFrames({ framesDir, mp4Path, width, height, fps: MP4_FPS });
  encodeGifFromFrames({ framesDir, gifPath, width, height, fps: MP4_FPS, maxBytes: GIF_MAX_BYTES });
  NodeFS.rmSync(framesDir, { recursive: true, force: true });
}

async function captureSapVideoSection({ browser, mockServer, outDir, tempRoot }) {
  const spec = SECTION_SPECS.sap;
  // 870x555 @ 1.6x = exact 1392x888 desktop-mode close-up (>= 768px avoids mobile sheet overlay).
  const sapViewport = { width: 870, height: 555 };
  const sapScale = 1.6;

  // 1. sap-01-pr-post-atc: Native /pull-requests filtered by SAP PR + open PR detail
  {
    mockServer.resetState({ diffMode: "batch", approved: false });
    const framesDir = NodePath.join(tempRoot, "sap-01-pr-post-atc");
    const { context, page } = await openRouteContext({
      browser,
      baseUrl: mockServer.baseUrl,
      routePath: "/pull-requests",
      theme: "dark",
      viewport: { width: 1160, height: 740 },
      deviceScaleFactor: 1.2,
      readyText: "LT-4821",
    });
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 220, 140, false);
    await recorder.capture(28);
    const providerTrigger = page
      .getByRole("button", { name: /Фильтр по провайдеру|Filter by provider/i })
      .first();
    if (await providerTrigger.isVisible()) {
      await glideAndClickLocator(page, recorder, providerTrigger, 12);
      await page.waitForTimeout(220);
      const sapOption = page.getByRole("menuitemradio", { name: "SAP PR" }).first();
      if (await sapOption.isVisible()) {
        await glideAndClickLocator(page, recorder, sapOption, 10);
        await page.waitForTimeout(200);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(350);
      }
    }
    const prRow = page
      .getByRole("button")
      .filter({ hasText: "LT-4821 · Валидация позиций" })
      .filter({ hasText: "sap-pr/erp-dev" })
      .first();
    if (await prRow.isVisible()) {
      await glideAndClickLocator(page, recorder, prRow, 12);
      await page
        .waitForFunction(
          () =>
            document.body.innerText.includes("Требует исправления ATC") ||
            document.body.innerText.includes("CI_LOOP_SELECT"),
          { timeout: 8_000 },
        )
        .catch(() => {});
      await page.waitForTimeout(450);
    }
    const posterIdx = recorder.count + 1;
    await recorder.capture(48);
    while (recorder.count < 150) {
      recorder.hold(1);
    }
    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: Math.min(posterIdx, recorder.count),
      outDir,
      section: "sap",
      slotId: "sap-01-pr-post-atc",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 2. sap-02-objects-transports: Switching between Объекты and Транспорты (CTS) tabs
  {
    mockServer.resetState({ diffMode: "batch", approved: false });
    const framesDir = NodePath.join(tempRoot, "sap-02-objects-transports");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: sapViewport,
      deviceScaleFactor: sapScale,
      openSapPanel: true,
      collapseSidebar: true,
      maximizeRightPanel: true,
    });
    await isolateRightPanelFullFrame(page, 1);
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 180, 120, false);
    await recorder.capture(30);

    const transportsTab = page.getByRole("tab", { name: /Транспорты/i }).first();
    if (await transportsTab.isVisible()) {
      await glideAndClickLocator(page, recorder, transportsTab, 12);
      await page.waitForTimeout(450);
    } else {
      await glideCursor(page, recorder, 320, 96, 12);
    }
    const posterIdx = recorder.count + 1;
    await recorder.capture(44);

    const objectsTab = page.getByRole("tab", { name: /Объекты/i }).first();
    if (await objectsTab.isVisible()) {
      await glideAndClickLocator(page, recorder, objectsTab, 12);
      await page.waitForTimeout(400);
    }
    await recorder.capture(36);
    while (recorder.count < 150) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: Math.min(posterIdx, recorder.count),
      outDir,
      section: "sap",
      slotId: "sap-02-objects-transports",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 3. sap-03-legacy-diff: Legacy ABAP diff with collapsed lines + 1-click context expansion
  {
    mockServer.resetState({ diffMode: "legacy", approved: false });
    const framesDir = NodePath.join(tempRoot, "sap-03-legacy-diff");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: sapViewport,
      deviceScaleFactor: sapScale,
      openSapPanel: true,
      collapseSidebar: true,
      maximizeRightPanel: true,
    });
    await isolateRightPanelFullFrame(page, 1);
    mockServer.pushSapViewOpened("diff", "diff:legacy-zcl-order-service", buildLegacyDiffPayload());
    await page
      .locator('[data-slot="sap-diff-toolbar-overflow-trigger"]')
      .first()
      .waitFor({ state: "visible", timeout: 8_000 })
      .catch(() => {});
    await page.waitForTimeout(550);
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 260, 220, false);
    await recorder.capture(32);

    const overflowBtn = page.locator('[data-slot="sap-diff-toolbar-overflow-trigger"]').first();
    if (await overflowBtn.isVisible()) {
      await glideAndClickLocator(page, recorder, overflowBtn, 10);
      await page.waitForTimeout(220);
      const expandItem = page
        .locator('[data-slot="sap-diff-toolbar-overflow-menu"] button', {
          hasText: /Раскрыть контекст/i,
        })
        .first();
      if (await expandItem.isVisible()) {
        await glideAndClickLocator(page, recorder, expandItem, 10);
        await page.waitForTimeout(450);
      }
    } else {
      await glideCursor(page, recorder, 540, 96, 14);
    }
    const posterIdx = recorder.count + 1;
    await recorder.capture(46);

    // Scroll gently to show expanded legacy lines untouched.
    await page.mouse.wheel(0, 140);
    await page.waitForTimeout(200);
    await recorder.capture(32);
    while (recorder.count < 150) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: posterIdx,
      outDir,
      section: "sap",
      slotId: "sap-03-legacy-diff",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 4. sap-04-radar-st22-unit: Collision Radar -> ST22 Dump -> Green ABAP Unit
  {
    mockServer.resetState();
    const framesDir = NodePath.join(tempRoot, "sap-04-radar-st22-unit");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: sapViewport,
      deviceScaleFactor: sapScale,
      openSapPanel: true,
      collapseSidebar: true,
      maximizeRightPanel: true,
    });
    await isolateRightPanelFullFrame(page, 1);
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 240, 160, false);
    // Hold on Collision Radar banner
    await recorder.capture(44);

    // Click "Дампы" to open ST22 Dumps
    const dumpsBtn = page.getByRole("button", { name: /Дампы/i }).first();
    if (await dumpsBtn.isVisible()) {
      await glideAndClickLocator(page, recorder, dumpsBtn, 12);
      await page.waitForTimeout(550);
    }
    await recorder.capture(42);

    // Transition to green ABAP Unit inspector
    mockServer.pushSapViewOpened("inspector", `unit:CLAS:${SYNTHETIC_ENTITIES.className}`, {
      viewKind: "unit",
      viewId: `unit:CLAS:${SYNTHETIC_ENTITIES.className}`,
      objectType: "CLAS",
      objectName: SYNTHETIC_ENTITIES.className,
      profileId: PROFILE_ID,
      system: "DEV",
      profileLabel: "ERP DEV",
      unit: buildAbapUnitResult(),
    });
    await page.waitForTimeout(600);
    const posterIdx = recorder.count + 1;
    await glideCursor(page, recorder, 420, 260, 10);
    await recorder.capture(54);
    while (recorder.count < 180) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: posterIdx,
      outDir,
      section: "sap",
      slotId: "sap-04-radar-st22-unit",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }
}

async function captureT3VideoSection({ browser, mockServer, outDir, tempRoot }) {
  const spec = SECTION_SPECS.t3;
  // 775x495 @ 1.6x = exact 1240x792 desktop-mode close-up (>= 768px keeps sidebar docked).
  const t3Viewport = { width: 775, height: 495 };
  const t3Scale = 1.6;

  // 1. t3-01-multi-agent: Model picker switching Claude -> Codex -> Gemini
  {
    mockServer.resetState();
    const framesDir = NodePath.join(tempRoot, "t3-01-multi-agent");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: t3Viewport,
      deviceScaleFactor: t3Scale,
      openSapPanel: false,
      collapseSidebar: true,
    });
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 260, 310, false);
    await recorder.capture(24);

    const modelBtn = page.getByRole("button", { name: /Sonnet 4\.6/i }).first();
    if (await modelBtn.isVisible()) {
      await glideAndClickLocator(page, recorder, modelBtn, 12);
      await page.waitForTimeout(350);
    }
    const posterIdx = recorder.count + 1;
    await recorder.capture(34);

    // Select Codex GPT-5.4
    const gptOption = page.getByText(/GPT-5\.4/i).first();
    if (await gptOption.isVisible()) {
      await glideAndClickLocator(page, recorder, gptOption, 10);
      await page.waitForTimeout(300);
    }
    await recorder.capture(24);

    // Reopen picker and select Gemini 2.5 Pro
    const codexBtn = page.getByRole("button", { name: /GPT-5\.4/i }).first();
    if (await codexBtn.isVisible()) {
      await glideAndClickLocator(page, recorder, codexBtn, 10);
      await page.waitForTimeout(300);
      const geminiOption = page.getByText(/Gemini 2\.5 Pro/i).first();
      if (await geminiOption.isVisible()) {
        await glideAndClickLocator(page, recorder, geminiOption, 10);
        await page.waitForTimeout(300);
      }
    }
    await recorder.capture(30);
    while (recorder.count < 150) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: posterIdx,
      outDir,
      section: "t3",
      slotId: "t3-01-multi-agent",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 2. t3-02-worktrees-rollback: Parallel worktree threads + checkpoint rollback
  {
    mockServer.resetState({ rolledBack: false });
    const framesDir = NodePath.join(tempRoot, "t3-02-worktrees-rollback");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: t3Viewport,
      deviceScaleFactor: t3Scale,
      openSapPanel: false,
      collapseSidebar: false,
    });
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 140, 170, false);
    const posterIdx = 10;
    await recorder.capture(36);

    // Click sibling worktree thread in sidebar
    const retryRow = page.getByText(/LT-4835/i).first();
    if (await retryRow.isVisible()) {
      await glideAndClickLocator(page, recorder, retryRow, 12);
      await page.waitForTimeout(350);
    }
    await recorder.capture(30);

    // Return to LT-4821 thread
    const mainRow = page.getByText(/LT-4821 · Валидация/i).first();
    if (await mainRow.isVisible()) {
      await glideAndClickLocator(page, recorder, mainRow, 12);
      await page.waitForTimeout(350);
    }
    await recorder.capture(24);

    // Demonstrate checkpoint rollback to turn #1
    await glideCursor(page, recorder, 520, 220, 10);
    mockServer.setRolledBack(true);
    await page.waitForTimeout(450);
    await recorder.capture(46);
    while (recorder.count < 165) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: posterIdx,
      outDir,
      section: "t3",
      slotId: "t3-02-worktrees-rollback",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 3. t3-03-composer-tools: Composer @ / $ / / menus + embedded terminal toggle
  {
    mockServer.resetState();
    const framesDir = NodePath.join(tempRoot, "t3-03-composer-tools");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: t3Viewport,
      deviceScaleFactor: t3Scale,
      openSapPanel: false,
      collapseSidebar: true,
    });
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    const editor = page.locator('[contenteditable="true"]').first();
    await setCursorPos(page, 310, 390, false);
    await recorder.capture(18);

    if (await editor.isVisible()) {
      await glideAndClickLocator(page, recorder, editor, 8);
      await page.keyboard.type("@zcl", { delay: 45 });
      await page.waitForTimeout(350);
      await recorder.capture(28);

      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("$abap", { delay: 45 });
      await page.waitForTimeout(350);
      await recorder.capture(28);

      await page.keyboard.press("Control+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("/review", { delay: 40 });
      await page.waitForTimeout(300);
      await recorder.capture(22);
      await page.keyboard.press("Escape");
    }

    const posterIdx = recorder.count + 1;
    // Open embedded terminal panel
    const termBtn = page.locator('button[aria-label="Показать/скрыть панель терминала"]').first();
    if (await termBtn.isVisible()) {
      await glideAndClickLocator(page, recorder, termBtn, 10);
      await page.waitForTimeout(550);
    }
    await recorder.capture(46);
    while (recorder.count < 165) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: Math.min(posterIdx, recorder.count),
      outDir,
      section: "t3",
      slotId: "t3-03-composer-tools",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }

  // 4. t3-04-background-mobile: Background threads transitioning Working -> Waiting -> Settled
  {
    mockServer.resetState({
      statusOverrides: {
        [THREAD_IDS.worktreeRetry]: "running",
        [THREAD_IDS.st22]: "waiting",
      },
    });
    const framesDir = NodePath.join(tempRoot, "t3-04-background-mobile");
    const { context, page } = await openTaktContext({
      browser,
      baseUrl: mockServer.baseUrl,
      theme: "dark",
      viewport: t3Viewport,
      deviceScaleFactor: t3Scale,
      openSapPanel: false,
      collapseSidebar: false,
    });
    await installCursorOverlay(page);
    const recorder = createFrameRecorder({ framesDir, page });
    await setCursorPos(page, 140, 140, false);
    const posterIdx = 15;
    await recorder.capture(38);

    // Transition LT-4835 from Working -> Waiting (needs approval)
    mockServer.setThreadStatuses({
      [THREAD_IDS.worktreeRetry]: "waiting",
      [THREAD_IDS.st22]: "waiting",
    });
    await page.waitForTimeout(450);
    await glideCursor(page, recorder, 150, 210, 12);
    await recorder.capture(38);

    // Transition LT-4835 & ST22 -> Settled
    mockServer.setThreadStatuses({
      [THREAD_IDS.worktreeRetry]: "idle",
      [THREAD_IDS.st22]: "idle",
      settledMain: "settled",
    });
    await page.waitForTimeout(450);
    await glideCursor(page, recorder, 150, 310, 12);
    await recorder.capture(48);
    while (recorder.count < 150) {
      recorder.hold(1);
    }

    await finalizeVideoSlot({
      framesDir,
      recorder,
      posterFrameIndex: posterIdx,
      outDir,
      section: "t3",
      slotId: "t3-04-background-mobile",
      width: spec.pixelWidth,
      height: spec.pixelHeight,
    });
    await context.close();
  }
}

async function captureDocsSection({ browser, mockServer, outDir }) {
  const spec = SECTION_SPECS.docs;
  // 800x500 @ 1.8x = exact 1440x900 for compact close-ups; 1152x720 @ 1.25x = exact 1440x900 for wide desktop views.
  const docsViewport = { width: 800, height: 500 };
  const docsScale = 1.8;
  const docsWideViewport = { width: 1152, height: 720 };
  const docsWideScale = 1.25;

  for (const theme of spec.themes) {
    // 1. docs-sap-panel: Clean close-up of the SAP right panel (Объекты / Транспорты, DEV badge)
    {
      mockServer.resetState({ diffMode: "batch", approved: false });
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: docsViewport,
        deviceScaleFactor: docsScale,
        openSapPanel: true,
        collapseSidebar: true,
        maximizeRightPanel: true,
      });
      await isolateRightPanelFullFrame(page, 1);
      await page
        .waitForFunction(
          () =>
            document.body.innerText.includes("ZCL_ORDER_SERVICE") ||
            document.body.innerText.includes("ZORD_CORE"),
          { timeout: 10_000 },
        )
        .catch(() => {});
      await page.waitForTimeout(450);
      await saveStaticPair(page, outDir, "docs", "docs-sap-panel", theme);
      await context.close();
    }

    // 2. docs-se16-table: Clean close-up of updated SE16 / DDIC viewer (ZTASK_DOCUMENT_ITEM_S)
    {
      mockServer.resetState();
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: docsWideViewport,
        deviceScaleFactor: docsWideScale,
        openSapPanel: true,
        collapseSidebar: true,
        maximizeRightPanel: true,
      });
      await isolateRightPanelFullFrame(page, 1);
      mockServer.pushSapViewOpened(
        "table",
        `table:${SYNTHETIC_ENTITIES.structureName}`,
        buildTableDocument(),
      );
      await page.waitForTimeout(750);
      await saveStaticPair(page, outDir, "docs", "docs-se16-table", theme);
      await context.close();
    }

    // 3. docs-mcp-app: Minimal interactive MCP App in chat
    {
      mockServer.resetState();
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: docsViewport,
        deviceScaleFactor: docsScale,
        openSapPanel: false,
        collapseSidebar: true,
      });
      await page.waitForTimeout(550);
      const mcpFrame = page.locator('[data-sap-mcp-app-frame="minimal"]').first();
      await mcpFrame.waitFor({ state: "visible", timeout: 8_000 }).catch(() => {});
      if (await mcpFrame.isVisible().catch(() => false)) {
        await mcpFrame.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
      }
      await saveStaticPair(page, outDir, "docs", "docs-mcp-app", theme);
      await context.close();
    }

    // 4. docs-pr-post-atc: Native /pull-requests with SAP PR filter & PR #42 post-publish ATC
    {
      mockServer.resetState();
      const { context, page } = await openRouteContext({
        browser,
        baseUrl: mockServer.baseUrl,
        routePath: SAP_PR_DETAIL_ROUTE,
        theme,
        viewport: docsWideViewport,
        deviceScaleFactor: docsWideScale,
        readyText: "LT-4821",
      });
      await page
        .waitForFunction(
          () =>
            document.body.innerText.includes("Требует исправления ATC") ||
            document.body.innerText.includes("CI_LOOP_SELECT"),
          { timeout: 8_000 },
        )
        .catch(() => {});
      await page.waitForTimeout(500);
      await saveStaticPair(page, outDir, "docs", "docs-pr-post-atc", theme);
      await context.close();
    }

    // 5. docs-settings-sap: Settings / SAP landscape & profiles (DEV, TEST, PRD)
    {
      mockServer.resetState();
      const { context, page } = await openRouteContext({
        browser,
        baseUrl: mockServer.baseUrl,
        routePath: "/settings/sap/landscape",
        theme,
        viewport: docsWideViewport,
        deviceScaleFactor: docsWideScale,
        readyText: "Профили и ландшафт",
      });
      await page
        .getByText("Профили и ландшафт")
        .first()
        .scrollIntoViewIfNeeded()
        .catch(() => {});
      await page.waitForTimeout(450);
      await saveStaticPair(page, outDir, "docs", "docs-settings-sap", theme);
      await context.close();
    }

    // 6. docs-settings-reporting: Settings / SAP Reporting (Делиться ошибками)
    {
      mockServer.resetState();
      const { context, page } = await openRouteContext({
        browser,
        baseUrl: mockServer.baseUrl,
        routePath: "/settings/sap/reporting",
        theme,
        viewport: docsWideViewport,
        deviceScaleFactor: docsWideScale,
        readyText: "Отчётность об ошибках",
      });
      await page
        .getByText("Отчётность об ошибках")
        .first()
        .scrollIntoViewIfNeeded()
        .catch(() => {});
      await page.waitForTimeout(450);
      await saveStaticPair(page, outDir, "docs", "docs-settings-reporting", theme);
      await context.close();
    }

    // 7. docs-profile-switcher: Thread SAP profile switcher inside Thread details popover
    {
      mockServer.resetState();
      const { context, page } = await openTaktContext({
        browser,
        baseUrl: mockServer.baseUrl,
        theme,
        viewport: docsWideViewport,
        deviceScaleFactor: docsWideScale,
        openSapPanel: false,
        collapseSidebar: false,
      });
      const detailsBtn = page
        .getByRole("button", {
          name: /Показать\/скрыть панель сведений о треде|Toggle thread details/i,
        })
        .first();
      if (await detailsBtn.isVisible().catch(() => false)) {
        await detailsBtn.click();
        await page.waitForTimeout(450);
      }
      const switcherTrigger = page.locator('[data-slot="sap-profile-trigger"]').first();
      await switcherTrigger.waitFor({ state: "visible", timeout: 8_000 }).catch(() => {});
      if (await switcherTrigger.isVisible().catch(() => false)) {
        await switcherTrigger.click();
        await page.waitForTimeout(350);
      }
      await saveStaticPair(page, outDir, "docs", "docs-profile-switcher", theme);
      await context.close();
    }
  }
}

export async function runCapture(options) {
  const { outDir, sections, validateOnly, skipBuild } = options;
  const sourceScanFiles = [
    NodePath.join(THIS_DIR, "fixtures.mjs"),
    NodePath.join(THIS_DIR, "mock-server.mjs"),
    NodePath.join(THIS_DIR, "capture.mjs"),
    NodePath.join(THIS_DIR, "README.md"),
  ];

  if (validateOnly) {
    const report = validateAssetsDirectory({ outDir, sections, sourceScanFiles });
    NodeProcess.stdout.write(`${formatValidationReport(report)}\n`);
    return report;
  }

  ensureWebDistBuilt(skipBuild);
  NodeFS.mkdirSync(outDir, { recursive: true });
  const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-docs-assets-"));

  const mockServer = await startDocsMockServer({ webDistDir: WEB_DIST_DIR });
  const { chromium } = loadPlaywright();
  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu-sandbox", "--font-render-hinting=none"],
  });

  try {
    if (sections.includes("hero")) {
      NodeProcess.stdout.write("Capturing hero/ (2400x1440, Light + Dark, PNG + WebP)...\n");
      await captureHeroSection({ browser, mockServer, outDir });
    }
    if (sections.includes("sap")) {
      NodeProcess.stdout.write("Capturing sap/ (1392x888, Basalt Dark, MP4 + GIF + PNG)...\n");
      await captureSapVideoSection({ browser, mockServer, outDir, tempRoot });
    }
    if (sections.includes("t3")) {
      NodeProcess.stdout.write("Capturing t3/ (1240x792, Basalt Dark, MP4 + GIF + PNG)...\n");
      await captureT3VideoSection({ browser, mockServer, outDir, tempRoot });
    }
    if (sections.includes("docs")) {
      NodeProcess.stdout.write("Capturing docs/ (1440x900, Light + Dark, PNG + WebP)...\n");
      await captureDocsSection({ browser, mockServer, outDir });
    }
  } finally {
    await browser.close();
    await mockServer.close();
    NodeFS.rmSync(tempRoot, { recursive: true, force: true });
  }

  const report = validateAssetsDirectory({ outDir, sections, sourceScanFiles });
  NodeProcess.stdout.write(`${formatValidationReport(report)}\n`);
  return report;
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  try {
    const parsed = parseCliArgs(NodeProcess.argv.slice(2));
    const report = await runCapture(parsed);
    NodeProcess.exit(report.ok ? 0 : 1);
  } catch (error) {
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(1);
  }
}
