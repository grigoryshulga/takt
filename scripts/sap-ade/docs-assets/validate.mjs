// Automated validator for generated Takt Docs assets (existence, dimensions, codecs, GIF <= 3MB, 0 leaks).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as M from "./manifest.mjs";

const [CP, FS, Path] = [NodeChildProcess, NodeFS, NodePath];
const parseFps = (raw) => {
  if (typeof raw !== "string" || !raw.trim()) return 0;
  const [n, d] = raw.split("/");
  return d !== undefined ? (+d > 0 ? +n / +d : 0) : +raw || 0;
};

export function probeMedia(filePath) {
  const args = ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath];
  const r = CP.spawnSync("ffprobe", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error(`Failed to run ffprobe: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(`ffprobe exited ${r.status}: ${(r.stderr || r.stdout || "").trim()}`);
  const d = JSON.parse(r.stdout);
  const vs = (d.streams ?? []).find((s) => s.codec_type === "video") ?? null;
  const dur = Number(d.format?.duration ?? vs?.duration ?? 0);
  return {
    width: vs?.width ?? 0,
    height: vs?.height ?? 0,
    codecName: vs?.codec_name ?? "",
    pixFmt: vs?.pix_fmt ?? "",
    rFrameRate: vs?.r_frame_rate ?? "",
    avgFrameRate: vs?.avg_frame_rate ?? "",
    durationSec: Number.isFinite(dur) ? dur : 0,
    sizeBytes: FS.statSync(filePath).size,
  };
}

export function scanFilesForLeaks(filePaths) {
  const out = [];
  for (const filePath of filePaths) {
    if (!FS.existsSync(filePath)) continue;
    FS.readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .forEach((line, i) => {
        for (const r of M.FORBIDDEN_LEAK_PATTERNS)
          if (r.regex.test(line))
            out.push({ filePath, line: i + 1, rule: r.name, snippet: line.trim().slice(0, 120) });
      });
  }
  return out;
}

export function validateAssetsDirectory({
  outDir,
  sections = M.ALLOWED_SECTIONS,
  probe = probeMedia,
  sourceScanFiles = [],
}) {
  const expected = M.buildExpectedAssets(sections);
  const [errors, entries] = [[], []];
  for (const item of expected) {
    const abs = Path.join(outDir, item.relativePath);
    if (!FS.existsSync(abs)) {
      errors.push(`Missing file: ${item.relativePath}`);
      entries.push({ ...item, exists: false, sizeBytes: 0, ok: false });
      continue;
    }
    const sizeBytes = FS.statSync(abs).size;
    if (sizeBytes <= 0) {
      errors.push(`Empty file: ${item.relativePath}`);
      entries.push({ ...item, exists: true, sizeBytes: 0, ok: false });
      continue;
    }
    let info;
    try {
      info = probe(abs);
    } catch (e) {
      errors.push(`Probe failed for ${item.relativePath}: ${e.message}`);
      entries.push({ ...item, exists: true, sizeBytes, ok: false });
      continue;
    }
    const errs = [];
    if (info.width !== item.width || info.height !== item.height)
      errs.push(
        `${item.relativePath}: expected ${item.width}x${item.height}, got ${info.width}x${info.height}`,
      );
    if (item.format === "mp4") {
      if (info.codecName !== "h264")
        errs.push(`${item.relativePath}: expected h264 codec, got ${info.codecName}`);
      if (info.pixFmt && info.pixFmt !== "yuv420p")
        errs.push(`${item.relativePath}: expected yuv420p, got ${info.pixFmt}`);
      const fps = parseFps(info.rFrameRate) || parseFps(info.avgFrameRate);
      if (Math.abs(fps - M.MP4_FPS) > 0.5)
        errs.push(`${item.relativePath}: expected ~${M.MP4_FPS}fps, got ${fps.toFixed(2)}`);
      if (info.durationSec < M.MP4_MIN_DURATION_SEC || info.durationSec > M.MP4_MAX_DURATION_SEC)
        errs.push(
          `${item.relativePath}: duration ${info.durationSec.toFixed(2)}s outside [${M.MP4_MIN_DURATION_SEC}, ${M.MP4_MAX_DURATION_SEC}]s`,
        );
    }
    if (item.format === "gif" && sizeBytes > M.GIF_MAX_BYTES)
      errs.push(
        `${item.relativePath}: GIF size ${sizeBytes} bytes exceeds limit ${M.GIF_MAX_BYTES} bytes (3 MB)`,
      );
    errors.push(...errs);
    const meta = { exists: true, sizeBytes, actualWidth: info.width, actualHeight: info.height };
    entries.push({
      ...item,
      ...meta,
      codecName: info.codecName,
      durationSec: info.durationSec,
      ok: !errs.length,
    });
  }
  const leakFindings = scanFilesForLeaks(sourceScanFiles);
  leakFindings.forEach((f) =>
    errors.push(`Sanitization violation (${f.rule}) in ${f.filePath}:${f.line}: ${f.snippet}`),
  );
  const totalValid = entries.filter((e) => e.ok).length;
  return {
    ok: !errors.length,
    totalExpected: expected.length,
    totalValid,
    errors,
    leakFindings,
    entries,
  };
}

export function formatValidationReport(r) {
  const lines = [
    `Validation ${r.ok ? "PASSED" : "FAILED"}: ${r.totalValid}/${r.totalExpected} assets valid`,
    ...r.entries.map((e) => {
      const dims = e.exists ? `${e.actualWidth ?? 0}x${e.actualHeight ?? 0}` : "missing";
      const extra =
        e.format === "mp4" && e.durationSec
          ? ` · ${e.codecName} · ${e.durationSec.toFixed(1)}s`
          : "";
      const kb = (e.sizeBytes / 1024).toFixed(1).padStart(8);
      return `  [${e.ok ? "OK" : "FAIL"}] ${e.relativePath.padEnd(42)} ${dims.padEnd(10)} ${kb} KB${extra}`;
    }),
    ...(r.errors.length ? ["Errors:", ...r.errors.map((e) => `  - ${e}`)] : []),
  ];
  return lines.join("\n");
}
