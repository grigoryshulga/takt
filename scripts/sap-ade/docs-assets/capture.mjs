#!/usr/bin/env node
// Reproducible Takt Docs real-UI asset capture CLI backed by the shared SAP mock server.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as RC from "../lib/releaseCommon.mjs";
import { startRuSapMockServer } from "../sap-mock-server.mjs";
import { ALLOWED_SECTIONS, GIF_MAX_BYTES, MP4_FPS, SECTION_SPECS } from "./manifest.mjs";
import { formatValidationReport, validateAssetsDirectory } from "./validate.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
const THIS_DIR = Path.dirname(NodeURL.fileURLToPath(import.meta.url));
const GIF_LADDER = [
  [18, 256, "sierra2_4a"],
  [15, 256, "sierra2_4a"],
  [15, 192, "bayer:bayer_scale=3"],
  [15, 128, "bayer:bayer_scale=3"],
  [12, 128, "bayer:bayer_scale=3"],
  [12, 96, "bayer:bayer_scale=2"],
  [10, 64, "none"],
];

export const expandHomeDir = (raw, home = OS.homedir()) =>
  raw === "~" ? home : raw.startsWith("~/") ? Path.join(home, raw.slice(2)) : raw;

function parseSections(raw) {
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  RC.failIf(!parts.length, "--only requires at least one section (hero,sap,t3,docs).");
  const out = [];
  for (const p of parts) {
    RC.failIf(
      !ALLOWED_SECTIONS.includes(p),
      `Invalid section "${p}". Allowed sections: ${ALLOWED_SECTIONS.join(", ")}.`,
    );
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

export function parseCliArgs(argv, homeDir = OS.homedir()) {
  const defOut = expandHomeDir("~/takt-assets-drop", homeDir);
  const defBase = Proc.env.TAKT_DOCS_BASE_URL?.trim() || "http://127.0.0.1:5173";
  let c;
  try {
    const defaults = {
      outDir: defOut,
      sections: [...ALLOWED_SECTIONS],
      validateOnly: false,
      skipBuild: false,
      baseUrl: defBase,
    };
    c = RC.parseFlags(argv, {
      defaults,
      boolFlags: "validate-only skip-build",
      valueFlags: "outDir=out only base-url",
      Err: Error,
    });
  } catch (e) {
    throw new Error(RC.errMsg(e).replace("Unknown option", "Unknown CLI flag"), { cause: e });
  }
  return {
    outDir: c.outDir === defOut ? defOut : Path.resolve(expandHomeDir(c.outDir, homeDir)),
    sections: c.only ? parseSections(c.only) : c.sections,
    validateOnly: c.validateOnly,
    skipBuild: c.skipBuild,
    baseUrl: c.baseUrl.replace(/\/+$/, ""),
  };
}

function ffmpeg(args) {
  const r = CP.spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) throw new Error(`Failed to run ffmpeg: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(
      `ffmpeg exited with code ${r.status}:\n${(r.stderr || r.stdout || "").trim().split("\n").slice(-10).join("\n")}`,
    );
}

function encodeMedia(framesDir, secDir, slotId, w, h) {
  const inp = Path.join(framesDir, "frame-%04d.png");
  const mp4 = Path.join(secDir, `${slotId}.mp4`);
  const gif = Path.join(secDir, `${slotId}.gif`);
  const pal = Path.join(framesDir, "palette.png");
  ffmpeg([
    "-framerate",
    `${MP4_FPS}`,
    "-i",
    inp,
    "-vf",
    `scale=${w}:${h}:flags=lanczos`,
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-r",
    `${MP4_FPS}`,
    "-movflags",
    "+faststart",
    mp4,
  ]);
  let lastSize = 0;
  for (const [fps, maxColors, dither] of GIF_LADDER) {
    const scale = `fps=${fps},scale=${w}:${h}:flags=lanczos`;
    ffmpeg([
      "-framerate",
      `${MP4_FPS}`,
      "-i",
      inp,
      "-vf",
      `${scale},palettegen=max_colors=${maxColors}:stats_mode=diff`,
      pal,
    ]);
    ffmpeg([
      "-framerate",
      `${MP4_FPS}`,
      "-i",
      inp,
      "-i",
      pal,
      "-lavfi",
      `${scale}[x];[x][1:v]paletteuse=dither=${dither}:diff_mode=rectangle`,
      "-loop",
      "0",
      gif,
    ]);
    lastSize = FS.statSync(gif).size;
    if (lastSize <= GIF_MAX_BYTES) return;
  }
  throw new Error(`GIF ${gif} exceeded ${GIF_MAX_BYTES} bytes (${lastSize} bytes).`);
}

async function captureSection({ browser, baseUrl, spec, outDir, tempRoot }) {
  const secDir = Path.join(outDir, spec.id);
  FS.mkdirSync(secDir, { recursive: true });
  for (const theme of spec.themes) {
    for (const slot of spec.slots) {
      const ctxOpts = {
        viewport: spec.viewport,
        deviceScaleFactor: spec.deviceScaleFactor,
        locale: "ru-RU",
        colorScheme: theme,
      };
      const ctx = await browser.newContext(ctxOpts);
      const page = await ctx.newPage();
      try {
        await page.addInitScript((mode) => {
          localStorage.setItem("t3code:theme", "takt-classic");
          localStorage.setItem("t3code:theme-appearance-mode", mode);
          localStorage.setItem("t3code:theme-follow-system", "false");
          localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ language: "ru" }));
        }, theme);
        await page.goto(`${baseUrl}${slot.route}`, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(450);
        if (slot.openSap) {
          const tog = page.locator('button[aria-label="Показать/скрыть правую панель"]').first();
          if (await tog.isVisible().catch(() => false)) {
            await tog.click();
            await page
              .getByText("SAP", { exact: true })
              .first()
              .click()
              .catch(() => {});
            await page.waitForTimeout(350);
          }
        }
        if (spec.kind === "static") {
          const png = Path.join(secDir, `${slot.id}-${theme}.png`);
          await page.screenshot({ path: png, type: "png" });
          ffmpeg([
            "-i",
            png,
            "-c:v",
            "libwebp",
            "-quality",
            "90",
            "-compression_level",
            "6",
            Path.join(secDir, `${slot.id}-${theme}.webp`),
          ]);
        } else {
          const framesDir = Path.join(tempRoot, slot.id);
          FS.rmSync(framesDir, { recursive: true, force: true });
          FS.mkdirSync(framesDir, { recursive: true });
          const first = Path.join(framesDir, "frame-0001.png");
          await page.screenshot({ path: first, type: "png" });
          const n = Math.round(MP4_FPS * 4.5);
          for (let i = 2; i <= n; i += 1) {
            const dst = Path.join(framesDir, `frame-${String(i).padStart(4, "0")}.png`);
            try {
              FS.linkSync(first, dst);
            } catch {
              FS.copyFileSync(first, dst);
            }
          }
          encodeMedia(framesDir, secDir, slot.id, spec.pixelWidth, spec.pixelHeight);
          FS.copyFileSync(first, Path.join(secDir, `${slot.id}.png`));
        }
      } finally {
        await ctx.close();
      }
    }
  }
}

export async function runCapture({ outDir, sections, validateOnly, baseUrl }) {
  const sourceScanFiles = ["capture.mjs", "validate.mjs", "README.md"].map((n) =>
    Path.join(THIS_DIR, n),
  );
  if (validateOnly) {
    const r = validateAssetsDirectory({ outDir, sections, sourceScanFiles });
    Proc.stdout.write(`${formatValidationReport(r)}\n`);
    return r;
  }
  FS.mkdirSync(outDir, { recursive: true });
  const tempRoot = FS.mkdtempSync(Path.join(OS.tmpdir(), "takt-docs-assets-"));
  const sapMock = await startRuSapMockServer({ label: "ERP DEV" });
  const { chromium } = NodeModule.createRequire(Path.join(RC.REPO_ROOT, "scripts/package.json"))(
    "playwright-core",
  );
  const cands = [
    Proc.env.CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ];
  const exe = cands.find((c) => c && FS.existsSync(c));
  const args = ["--no-sandbox", "--disable-gpu-sandbox", "--font-render-hinting=none"];
  const browser = await chromium.launch({
    ...(exe && { executablePath: exe }),
    headless: true,
    args,
  });
  try {
    for (const id of sections)
      await captureSection({ browser, baseUrl, spec: SECTION_SPECS[id], outDir, tempRoot });
  } finally {
    await browser.close();
    await sapMock.close();
    FS.rmSync(tempRoot, { recursive: true, force: true });
  }
  const r = validateAssetsDirectory({ outDir, sections, sourceScanFiles });
  Proc.stdout.write(`${formatValidationReport(r)}\n`);
  return r;
}

if (RC.isEntrypoint(import.meta.url)) {
  try {
    const r = await runCapture(parseCliArgs(Proc.argv.slice(2)));
    Proc.exit(r.ok ? 0 : 1);
  } catch (e) {
    Proc.stderr.write(`${RC.errMsg(e)}\n`);
    Proc.exit(1);
  }
}
