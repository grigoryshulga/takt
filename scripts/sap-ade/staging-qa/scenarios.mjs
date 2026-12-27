// Declarative Playwright Layer B staging QA scenarios (B01-B09) across dark & light themes.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as RC from "../lib/releaseCommon.mjs";
import { createPageDiagnosticsCollector, runDomSecurityGate } from "./dom-gate.mjs";
import { assertGitWorkingTreeClean } from "./isolation.mjs";
import { createReadOnlyMonitor } from "./read-only-guard.mjs";
import { createScenarioResult } from "./report.mjs";
const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];

const VP = { desk: { width: 1280, height: 900 }, narrow: { width: 380, height: 900 } };
const SETTINGS_CALLER = { surface: "settings", contributionId: "sap" };
const overlaps = (a, b, e = 1) =>
  a.left < b.right - e && a.right > b.left + e && a.top < b.bottom - e && a.bottom > b.top + e;
const vis = (loc, timeout = 30_000) => loc.waitFor({ state: "visible", timeout });
const isVis = (loc, timeout) => loc.isVisible(timeout ? { timeout } : undefined).catch(() => false);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function loadPlaywrightCore(repoRoot) {
  const rels = ["scripts/node_modules", "node_modules"].flatMap((d) =>
    ["index.mjs", "index.js"].map((f) => `${d}/playwright-core/${f}`),
  );
  for (const rel of rels) {
    const p = Path.join(repoRoot, rel);
    if (FS.existsSync(p)) {
      const m = await import(NodeURL.pathToFileURL(p).href);
      return m.default ?? m;
    }
  }
  const fb = await import("playwright-core");
  return fb.default ?? fb;
}

async function signInBrowser(origin, token) {
  const init = {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ credential: token }),
    signal: AbortSignal.timeout(15_000),
  };
  const r = await fetch(`${origin}/api/auth/browser-session`, init);
  if (!r.ok) throw new Error(`Browser sign-in failed (HTTP ${r.status})`);
  const raw = r.headers.getSetCookie?.() ?? [r.headers.get("set-cookie")].filter(Boolean);
  const ss = { lax: "Lax", strict: "Strict", none: "None" };
  return raw
    .map((h) => {
      const [nv, ...attrs] = h.split(";").map((s) => s.trim());
      const eq = nv?.indexOf("=") ?? -1;
      if (eq < 1) return null;
      const c = { name: nv.slice(0, eq).trim(), value: nv.slice(eq + 1).trim(), url: origin };
      for (const a of attrs) {
        const l = a.toLowerCase();
        if (l === "httponly") c.httpOnly = true;
        else if (l === "secure") c.secure = true;
        else if (l.startsWith("samesite=")) c.sameSite = ss[l.slice(9).trim()];
        else if (l.startsWith("max-age=") && +l.slice(8) <= 0) return null;
      }
      return c;
    })
    .filter(Boolean);
}

async function createStagingSession({ repoRoot, baseDir, serverOrigin, workspaceDir }) {
  const bin = "apps/server/src/bin.ts";
  const tokA = [
    bin,
    "auth",
    "session",
    "issue",
    "--token-only",
    "--label",
    "staging-qa",
    "--base-dir",
    baseDir,
  ];
  const tok = RC.spawnUtf8(Proc.execPath, tokA, { cwd: repoRoot, timeout: 30_000 });
  if (tok.error || tok.status !== 0)
    throw new Error(`Session issue failed: ${tok.stderr || tok.stdout}`);
  const projectId = `staging-qa-project-${Date.now()}`;
  const body = {
    type: "project.create",
    commandId: `qa-${Date.now()}`,
    projectId,
    title: "Takt QA",
    workspaceRoot: workspaceDir,
  };
  const pr = await fetch(`${serverOrigin}/api/projects/mutate`, {
    method: "POST",
    headers: { authorization: `Bearer ${tok.stdout.trim()}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!pr.ok) throw new Error(`Project create failed (HTTP ${pr.status})`);
  const thA = [bin, "thread", "start", workspaceDir, "Staging QA", "--title", "Staging QA DEV 100"];
  thA.push(
    "--provider",
    "devReplay",
    "--model",
    "showcase",
    "--wait",
    "--json",
    "--base-dir",
    baseDir,
  );
  for (let i = 0; i < 25; i += 1) {
    const r = RC.spawnUtf8(Proc.execPath, thA, { cwd: repoRoot, timeout: 45_000 });
    if (r.status === 0 || r.status === 2) {
      const threadId = JSON.parse((r.stdout || "{}").trim())?.threadId;
      if (threadId) return { projectId, threadId, workspaceDir };
    }
    if (!`${r.stderr}\n${r.stdout}`.includes("is not advertised by provider devReplay"))
      throw new Error(`Thread start failed: ${(r.stderr || r.stdout).slice(0, 400)}`);
    await sleep(350);
  }
  throw new Error("Timed out waiting for devReplay provider.");
}

const sapRpc = (page, m, p = {}, c = { surface: "panel", contributionId: "sap" }) =>
  page.evaluate(
    async ({ m, p, c }) => {
      const init = {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ params: p, caller: c }),
      };
      const r = await fetch(`/api/sap-ade/rpc/${encodeURIComponent(m)}`, init);
      const t = await r.text();
      if (!t) return { ok: false, httpStatus: r.status, error: `Empty HTTP ${r.status}` };
      const d = JSON.parse(t);
      return { ...d, ok: Boolean(d.ok), httpStatus: r.status };
    },
    { m, p, c },
  );

async function gotoHydrated(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page
    .locator("#boot-shell")
    .waitFor({ state: "detached", timeout: 60_000 })
    .catch(() => {});
  if (!page.url().includes("/welcome")) return;
  const skip = page.locator(
    'button:has-text("Skip"), button:has-text("Пропустить"), button:has-text("Continue")',
  );
  await skip
    .first()
    .click()
    .catch(() => {});
  await page.waitForTimeout(400);
  if (page.url().includes("/welcome"))
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page
    .locator("#boot-shell")
    .waitFor({ state: "detached", timeout: 30_000 })
    .catch(() => {});
}

async function waitNoSkeletons(scope, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const n = await scope
      .locator('[data-slot="sap-skeleton"]')
      .evaluateAll(
        (ns) =>
          ns.filter((el) => {
            if (!(el instanceof HTMLElement)) return false;
            const [s, r] = [getComputedStyle(el), el.getBoundingClientRect()];
            return (
              s.display !== "none" &&
              s.visibility !== "hidden" &&
              s.opacity !== "0" &&
              r.width > 0 &&
              r.height > 0
            );
          }).length,
      )
      .catch(() => 0);
    if (n === 0) return true;
    await sleep(250);
  }
  return false;
}

const cleanPane = async (loc) =>
  (await waitNoSkeletons(loc)) &&
  (await loc.locator('[data-slot="sap-alert"][data-tone="danger"]').count()) === 0;

async function openSapTab(page) {
  const tabs = page.locator('[aria-label="Разделы SAP"]');
  if (await isVis(tabs)) return tabs;
  const tab = page
    .locator(
      'button[role="tab"]:has-text("SAP"), button:has-text("SAP"):not([data-slot="sap-profile-trigger"])',
    )
    .first();
  if (await isVis(tab, 3_000)) {
    await tab.click();
    if (await isVis(tabs, 8_000)) return tabs;
  }
  const tog = page.getByRole("button", { name: "Toggle right panel" }).first();
  if (await isVis(tog, 5_000)) await tog.click();
  const openSurf = page.locator('[aria-label="Open a surface"]');
  if ((await openSurf.count()) > 0)
    await openSurf
      .getByRole("button", { name: /^SAP\b/ })
      .first()
      .click();
  else if (!(await isVis(tabs)) && (await isVis(tab, 10_000))) await tab.click();
  await vis(tabs);
  return tabs;
}

async function searchAction(page, query, objName, action) {
  await openSapTab(page);
  await page.locator('[data-slot="sap-header-repository-button"]').click();
  const inp = page.locator('input[aria-label="Имя или маска"]');
  await vis(inp, 20_000);
  await inp.fill(query);
  await page.getByRole("button", { name: "Найти", exact: true }).click();
  const sel = `[data-slot="sap-object-action-menu-trigger"][aria-label="Действия для ${objName}"]`;
  const trig = page.locator(sel).first();
  await vis(trig);
  await trig.click();
  const menu = page.locator('[data-slot="sap-object-action-menu"]');
  await vis(menu, 10_000);
  await menu.getByRole("button", { name: action, exact: true }).click();
}

export const SAP_PR_WORKSPACE_TAB_SLOTS = [
  "sap-pr-tab-summary",
  "sap-pr-tab-code",
  "sap-pr-tab-steps",
  "sap-pr-tab-commits",
  "sap-pr-tab-atc",
  "sap-pr-tab-tests",
];

// Declarative B01-B09 table; B06 prefixes table queries with `tb:` (e.g. `tb:VTTK`).
const SCENARIOS = [
  [
    "B01",
    {},
    async (ctx, check) => {
      const { page, threadRoute, theme, sidecar, config, isolated, repoRoot } = ctx;
      await gotoHydrated(page, threadRoute);
      await vis(
        page.locator('[data-slot="sap-profile-trigger"], [aria-label="Разделы SAP"], main').first(),
        45_000,
      );
      const tc = await page.evaluate(() => {
        const el = document.documentElement;
        return { id: el.dataset.themeId ?? "", dark: el.classList.contains("dark") };
      });
      check(
        "Theme takt-classic applied",
        tc.id === "takt-classic" && tc.dark === (theme === "dark"),
        `themeId=${tc.id}`,
      );
      const h = await page.evaluate(async () =>
        (await fetch("/api/sap-ade/health", { credentials: "include" })).json(),
      );
      check("Health endpoint ok & enabled", h?.ok === true && h?.enabled === true);
      const scOk =
        h?.goSidecar?.available === true &&
        String(h?.goSidecar?.executable ?? "").includes("sap-ade-sidecar");
      check(
        "Go sidecar matches @sap-ade/core version",
        scOk && sidecar.actualVersion === sidecar.expectedVersion,
      );
      const s = await ctx.rpc("sap.settings", {}, SETTINGS_CALLER);
      const profs = Array.isArray(s.data?.profiles) ? s.data.profiles : [];
      const nonDev = profs.some((p) =>
        Object.keys(p?.environments ?? {}).some((k) => k.toUpperCase() !== "DEV"),
      );
      check(
        "Only DEV client profiles exist",
        s.ok &&
          profs.length > 0 &&
          !nonDev &&
          profs.every((p) => String(p.client) === config.client),
      );
      if (profs[0]?.id) ctx.boundProfileId = profs[0].id;
      const att = await ctx.rpc("sap.attach", {
        workspaceId: isolated.stagingWorkspaceDir,
        profileId: ctx.boundProfileId,
      });
      check("Workspace attached to DEV profile", att.ok === true);
      if (att.ok) {
        ctx.boundWorkspaceId = att.data?.workspaceId ?? att.data?.id ?? ctx.boundWorkspaceId;
        ctx.attached = true;
      }
      const conn = await ctx.rpc(
        "sap.settingsTest",
        { profileId: ctx.boundProfileId, env: "DEV" },
        SETTINGS_CALLER,
      );
      check("Live DEV connection verified", conn.ok === true && conn.data?.connected === true);
      check("Git checkout clean", assertGitWorkingTreeClean(repoRoot, "B01").clean);
    },
  ],
  [
    "B02",
    { allowSettingsClientField: true },
    async (ctx, check) => {
      const { page, stack } = ctx;
      const url = `${stack.webOrigin}/settings/sap/landscape`;
      for (const [lbl, vp] of [
        ["1280x900", VP.desk],
        ["380x900", VP.narrow],
      ]) {
        await page.setViewportSize(vp);
        if (lbl === "1280x900") {
          await gotoHydrated(page, url);
          await vis(page.getByRole("button", { name: /Добавить(?: профиль)?/i }).first(), 45_000);
        }
        await page.waitForTimeout(350);
        const m = await page.evaluate(() => {
          const re = /userFile|passwordFile|файл логина|файл пароля|файл учётных|credential file/i;
          const hits = [...document.querySelectorAll("input, label")].filter((el) =>
            re.test(
              `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("name") ?? ""} ${el.textContent ?? ""}`,
            ),
          );
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            fileCreds: hits.length,
          };
        });
        check(`${lbl}: no credential file fields`, m.fileCreds === 0, `found=${m.fileCreds}`);
        check(`${lbl}: no horizontal overflow`, m.overflow <= 1, `overflowPx=${m.overflow}`);
      }
      await page.setViewportSize(VP.desk);
    },
  ],
  [
    "B03",
    {},
    async (ctx, check) => {
      const { page, threadRoute, config } = ctx;
      await ctx.ensureAttached();
      await gotoHydrated(page, threadRoute);
      const tabs = await openSapTab(page);
      for (const re of [/Объекты|Pending|Ожидающие/i, /Транспорты|Approved|Подтверждённые/i]) {
        const t = tabs.getByRole("tab", { name: re }).first();
        if (await isVis(t)) {
          await t.click();
          await page.waitForTimeout(200);
        }
      }
      const repoBtn = page.locator('[data-slot="sap-header-repository-button"]');
      await repoBtn.click();
      const inp = page.locator('input[aria-label="Имя или маска"]');
      await vis(inp, 20_000);
      const searchRoot = page.locator('[data-slot="sap-repository-search-tab"]');
      const typeSelect = searchRoot.getByRole("combobox", { name: "Тип объекта" });
      const findBtn = searchRoot.getByRole("button", { name: "Найти", exact: true });
      await vis(typeSelect, 20_000);
      await vis(findBtn, 20_000);
      const geom = (
        await Promise.all([inp.boundingBox(), typeSelect.boundingBox(), findBtn.boundingBox()])
      )
        .filter((r) => Boolean(r && r.width > 0 && r.height > 0))
        .map((r) => ({ left: r.x, right: r.x + r.width, top: r.y, bottom: r.y + r.height }));
      let ov = 0;
      for (let i = 0; i < geom.length; i += 1)
        for (let j = i + 1; j < geom.length; j += 1) if (overlaps(geom[i], geom[j])) ov += 1;
      check(
        "Repo search bar controls visible without overlap",
        geom.length === 3 && ov === 0,
        `n=${geom.length}, ov=${ov}`,
      );
      await inp.fill(config.searchQuery);
      await page.getByRole("button", { name: "Найти", exact: true }).click();
      const hit = page.getByText(config.searchQuery, { exact: false }).first();
      await vis(hit);
      check(`Live search returned ${config.searchQuery}`, true);
      const objTab = tabs.getByRole("tab", { name: /Объекты/i }).first();
      if (await isVis(objTab)) {
        await objTab.click();
        await page.waitForTimeout(250);
      }
      await repoBtn.click();
      await vis(hit, 15_000);
      check("Search results preserved across tab switches", true);
    },
  ],
  [
    "B04",
    {},
    async (ctx, check) => {
      const { page, config } = ctx;
      await ctx.ensureOnThread();
      await searchAction(page, config.className, config.className, "Обзор класса");
      const surf = ctx.surf(`class:CLAS:${config.className}`);
      await vis(surf);
      check(`Opened Class Overview for ${config.className}`, await waitNoSkeletons(surf));
      const mTab = surf
        .locator('[aria-label="Секции обзора класса"]')
        .getByRole("tab", { name: /Методы/i })
        .first();
      if (await isVis(mTab, 5_000)) await mTab.click();
      const sidebar = surf.locator('[data-slot="class-methods-sidebar"]');
      let [cnt, nav] = [0, 0];
      if (await isVis(sidebar)) {
        const opts = sidebar.locator(
          '[role="listbox"][aria-label="Участники класса"] [role="option"]',
        );
        await vis(opts.first(), 20_000);
        cnt = await opts.count();
        for (let i = 0; i < Math.min(2, cnt); i += 1) {
          await opts.nth(i).click();
          await waitNoSkeletons(surf, 20_000);
          nav += 1;
        }
      } else {
        const cb = surf.locator('[data-slot="class-method-combobox"]');
        await vis(cb, 20_000);
        const pop =
          '[data-slot="class-method-combobox-popover"] [role="listbox"][aria-label="Участники класса"] [role="option"]';
        for (let i = 0; i < 2; i += 1) {
          await cb.click();
          const opts = page.locator(pop);
          await vis(opts.first(), 15_000);
          cnt = Math.max(cnt, await opts.count());
          if (cnt > 0) {
            await opts.nth(Math.min(i + 1, cnt - 1)).click();
            await waitNoSkeletons(surf, 20_000);
            nav += 1;
          }
        }
      }
      check(
        "Navigated 2 class methods",
        cnt > 0 && nav === 2 && (await waitNoSkeletons(surf, 20_000)),
        `cnt=${cnt}, nav=${nav}`,
      );
      const p = {
        workspaceId: ctx.boundWorkspaceId,
        objectType: "CLAS",
        objectName: config.className,
      };
      const srcRes = await ctx.rpc("sap.repository.source", p);
      const fb = `CLASS ${config.className.toLowerCase()} DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS describe.\nENDCLASS.\n`;
      const source =
        typeof srcRes.data?.source === "string" && srcRes.data.source.trim()
          ? srcRes.data.source
          : fb;
      const outRes = await ctx.rpc("sap.navigation.outline", { ...p, source });
      check(
        "sap.navigation.outline succeeded",
        outRes.ok && Array.isArray(outRes.data?.nodes) && outRes.data.nodes.length > 0,
      );
    },
  ],
  [
    "B05",
    {},
    async (ctx, check) => {
      const { page, config } = ctx;
      await ctx.ensureOnThread();
      const cls = ctx.surf(`class:CLAS:${config.className}`);
      if (await isVis(cls)) {
        await cls.locator('[data-slot="object-overflow-menu-trigger"]').click();
        await page
          .locator('[data-slot="object-overflow-menu"]')
          .getByRole("menuitem", { name: "Где используется", exact: true })
          .click();
      } else await searchAction(page, config.className, config.className, "Где используется");
      const wu = ctx.surf(`whereUsed:CLAS:${config.className}`);
      await vis(wu);
      check(`Where-Used loaded for ${config.className}`, await cleanPane(wu));
      await openSapTab(page);
      await page.locator('[data-slot="sap-header-dumps-button"]').click();
      const dumps = page.locator('[data-slot="sap-dumps-list-pane"]');
      await vis(dumps);
      check("ST22 Dumps pane loaded", await cleanPane(dumps));
    },
  ],
  [
    "B06",
    {},
    async (ctx, check) => {
      const { page, config } = ctx;
      await ctx.ensureOnThread();
      const tables = [config.tableName, ...(config.tableSecondary ? [config.tableSecondary] : [])];
      for (const table of tables) {
        const query = /^tb:/i.test(table) ? table : `tb:${table}`;
        await searchAction(page, query, table, "Данные таблицы");
        const surf = ctx.surf(`table:${table}`);
        await vis(surf);
        await vis(surf.locator("tbody tr").first());
        const g = await surf.evaluate((r) => {
          const tb = r.querySelector('[data-slot="sap-table-header"]')?.getBoundingClientRect();
          const th = r.querySelector("thead")?.getBoundingClientRect();
          return {
            ok: Boolean(tb && th && tb.bottom <= th.top + 1),
            rows: r.querySelectorAll("tbody tr").length,
          };
        });
        check(
          `${table} (${query}): rows > 0 & toolbar above thead`,
          g.rows > 0 && g.ok,
          `rows=${g.rows}`,
        );
      }
    },
  ],
  [
    "B07",
    {},
    async (ctx, check) => {
      const { page, config } = ctx;
      await ctx.ensureOnThread();
      await openSapTab(page);
      const prList = await ctx.rpc("sap.pr.list", { workspaceId: ctx.boundWorkspaceId });
      check("sap.pr.list read-only query succeeded", prList.ok === true);
      if (Array.isArray(prList.data?.prs) && prList.data.prs.length > 0) {
        const nav = page.getByRole("link", { name: /Pull requests/i }).first();
        if (await isVis(nav, 5_000)) await nav.click();
        const row = page.locator('[data-slot="sap-pr-row-meta"]').first();
        if (await isVis(row, 5_000)) {
          await row.click();
          for (const s of SAP_PR_WORKSPACE_TAB_SLOTS) {
            const tab = page.locator(`nav[aria-label="Навигация SAP PR"] [data-slot="${s}"]`);
            if (await isVis(tab)) await tab.click();
          }
        }
      }
      const ws = ctx.boundWorkspaceId;
      const atc = await ctx.rpc("sap.atc.check", {
        workspaceId: ws,
        objectType: "CLAS",
        objectName: config.className,
        targetEnv: "DEV",
      });
      check(`Read-only ATC on ${config.className}`, atc.ok === true);
      const unit = await ctx.rpc("sap.unit.run", {
        workspaceId: ws,
        type: "CLAS",
        name: config.className,
        runMode: "A",
      });
      check(`Read-only ABAP Unit on ${config.className}`, unit.ok === true);
    },
  ],
  [
    "B08",
    {},
    async (ctx, check) => {
      const { page, config } = ctx;
      await ctx.ensureOnThread();
      await openSapTab(page);
      const ws = ctx.boundWorkspaceId;
      const probes = [
        [
          "sap.table.data",
          { workspaceId: ws, name: config.tableName, maxRows: 5, targetEnv: "DEV" },
          (r) => (r.data?.data?.rows ?? r.data?.rows)?.length > 0,
        ],
        [
          "sap.whereUsed",
          { workspaceId: ws, name: config.className, maxResults: 20, targetEnv: "DEV" },
        ],
        ["sap.classOverview", { workspaceId: ws, name: config.className, targetEnv: "DEV" }],
        [
          "sap.locks.status",
          { workspaceId: ws, objectType: "CLAS", objectName: config.className, targetEnv: "DEV" },
        ],
        [
          "sap.objectDetails",
          { workspaceId: ws, object: { type: "TABL", name: config.tableName } },
        ],
      ];
      for (const [m, p, pred] of probes) {
        const r = await ctx.rpc(m, p);
        check(`Sidecar ${m} read-only payload valid`, r.ok && (pred ? pred(r) : true));
      }
      if ((await page.locator("[data-sap-mcp-app-frame], [data-sap-mcp-app-header]").count()) === 0)
        return {
          status: "blocked",
          reason: "5 sidecar read-only payloads OK; inline MCP App cards require a chat turn.",
        };
      return undefined;
    },
  ],
  [
    "B09",
    { skipDomGate: true },
    async (ctx, check) => {
      const {
        page,
        threadRoute,
        themeOutDir,
        forbiddenDomains,
        diagnostics,
        ledger,
        readOnlyMonitor,
      } = ctx;
      if (!ledger.length) {
        await gotoHydrated(page, threadRoute);
        await openSapTab(page);
        const g = await runDomSecurityGate(page, {
          forbiddenDomains,
          screenshotPath: Path.join(themeOutDir, "B09.png"),
        });
        const d = await diagnostics.drain(page);
        ledger.push({
          id: "B09-standalone",
          consoleErrors: d.consoleErrors,
          pageErrors: d.pageErrors,
          domViolations: g.domViolations,
        });
      }
      const sum = (k) => ledger.reduce((a, e) => a + e[k].length, 0);
      check("At least one rendered screen audited", ledger.length > 0);
      check("0 console.error across screens", sum("consoleErrors") === 0);
      check("0 pageerror / unhandledrejection", sum("pageErrors") === 0);
      check("0 DOM & security violations", sum("domViolations") === 0);
      check("0 mutating SAP RPC/MCP writes intercepted", readOnlyMonitor.violations.length === 0);
    },
  ],
];

async function runThemePass(p) {
  const {
    browser,
    cookies,
    theme,
    session,
    threadRoute,
    config,
    isolated,
    forbiddenDomains,
    readOnlyMonitor,
    selected,
  } = p;
  const context = await browser.newContext({ viewport: VP.desk, colorScheme: theme });
  await context.addInitScript((app) => {
    try {
      const s = window.localStorage;
      s.setItem("t3code:theme", "takt-classic");
      s.setItem("t3code:theme-appearance-mode", app);
      s.setItem("t3code:theme-follow-system", "false");
      s.setItem(
        "t3code:theme-halves:v1",
        JSON.stringify({ light: "takt-classic", dark: "takt-classic" }),
      );
      s.setItem(
        "t3code:client-settings:v1",
        JSON.stringify({ onboardingCompletedAt: new Date().toISOString() }),
      );
    } catch {}
  }, theme);
  await context.addCookies(cookies);
  const page = await context.newPage();
  const diagnostics = createPageDiagnosticsCollector();
  await diagnostics.attach(page);
  await readOnlyMonitor.attachToPage(page);
  const themeOutDir = Path.join(config.outDir, theme);
  FS.mkdirSync(themeOutDir, { recursive: true });
  const ctx = {
    ...p,
    page,
    themeOutDir,
    diagnostics,
    ledger: [],
    boundWorkspaceId: isolated.stagingWorkspaceDir,
    boundProfileId: isolated.sanitized.keptProfiles[0]?.id ?? null,
    attached: false,
    rpc: (m, params = {}, c) => {
      const def = {
        surface: "panel",
        contributionId: "sap",
        workspaceId: ctx.boundWorkspaceId,
        threadId: session.threadId,
      };
      return sapRpc(page, m, params, c ?? def);
    },
    surf: (k) => page.locator(`[data-slot="sap-view-surface"][data-sap-view-key="${k}"]`),
    async ensureAttached() {
      if (ctx.attached) return;
      if (!page.url().includes(session.threadId)) await gotoHydrated(page, threadRoute);
      const s = await ctx.rpc("sap.settings", {}, SETTINGS_CALLER);
      if (s.data?.profiles?.[0]?.id) ctx.boundProfileId = s.data.profiles[0].id;
      if (!ctx.boundProfileId) return;
      const a = await ctx.rpc("sap.attach", {
        workspaceId: isolated.stagingWorkspaceDir,
        profileId: ctx.boundProfileId,
      });
      if (a.ok) {
        ctx.boundWorkspaceId = a.data?.workspaceId ?? a.data?.id ?? ctx.boundWorkspaceId;
        ctx.attached = true;
      }
    },
    async ensureOnThread() {
      await ctx.ensureAttached();
      if (!page.url().includes(session.threadId)) await gotoHydrated(page, threadRoute);
    },
  };
  const out = [];
  try {
    for (const [id, gate, run] of SCENARIOS) {
      if (!selected.has(id)) continue;
      const [t0, assertions, screenshots] = [Date.now(), [], []];
      let [status, error, reason, domViolations] = ["pass", null, null, []];
      const check = (name, passed, detail) => {
        assertions.push({ name, passed: Boolean(passed), ...(detail && { detail }) });
        if (!passed && status === "pass") status = "fail";
      };
      try {
        const r = await run(ctx, check);
        if (status === "pass" && (r?.status === "blocked" || r?.status === "skipped"))
          [status, reason] = [r.status, r.reason ?? r.status];
      } catch (e) {
        [status, error] = ["fail", RC.errMsg(e)];
      }
      const diag = await diagnostics.drain(page);
      if (!gate.skipDomGate) {
        const gOpts = {
          forbiddenDomains,
          allowSettingsClientField: Boolean(gate.allowSettingsClientField),
          screenshotPath: Path.join(themeOutDir, `${id}.png`),
        };
        const g = await runDomSecurityGate(page, gOpts);
        domViolations = g.domViolations;
        if (g.screenshotPath) screenshots.push(g.screenshotPath);
        ctx.ledger.push({
          id,
          consoleErrors: diag.consoleErrors,
          pageErrors: diag.pageErrors,
          domViolations,
        });
        if (domViolations.length || diag.consoleErrors.length || diag.pageErrors.length)
          status = "fail";
      }
      if (readOnlyMonitor.violations.length) {
        status = "fail";
        error ??= `Read-only violation: ${readOnlyMonitor.violations[0].reason}`;
      }
      const resObj = { id, theme, status, durationMs: Date.now() - t0, assertions, screenshots };
      out.push(
        createScenarioResult({
          ...resObj,
          consoleErrors: diag.consoleErrors,
          pageErrors: diag.pageErrors,
          domViolations,
          error,
          reason,
        }),
      );
    }
  } finally {
    await context.close();
  }
  return out;
}

export async function runStagingScenarios(p) {
  const { repoRoot, config, stack, isolated } = p;
  const pw = await loadPlaywrightCore(repoRoot);
  const readOnlyMonitor = createReadOnlyMonitor({ allowedEnv: "DEV" });
  const envRes = await fetch(`${stack.webOrigin}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!envRes.ok) throw new Error(`Environment metadata failed: HTTP ${envRes.status}`);
  const envId = String((await envRes.json()).environmentId);
  const sOpts = {
    repoRoot,
    baseDir: isolated.baseDir,
    serverOrigin: stack.serverOrigin,
    workspaceDir: isolated.stagingWorkspaceDir,
  };
  const session = await createStagingSession(sOpts);
  const threadRoute = `${stack.webOrigin}/${envId}/${session.threadId}`;
  const cookies = await signInBrowser(stack.webOrigin, isolated.authToken);
  const browser = await pw.chromium.launch({
    headless: true,
    args: ["--disable-gpu", "--no-sandbox"],
  });
  const [scenarios, selected] = [[], new Set(config.scenarios)];
  try {
    for (const theme of config.themes)
      scenarios.push(
        ...(await runThemePass({
          ...p,
          browser,
          cookies,
          theme,
          session,
          threadRoute,
          readOnlyMonitor,
          selected,
        })),
      );
  } finally {
    await browser.close();
  }
  return {
    scenarios,
    readOnlyViolations: readOnlyMonitor.violations,
    observedRpcs: readOnlyMonitor.observedRpcs,
  };
}
