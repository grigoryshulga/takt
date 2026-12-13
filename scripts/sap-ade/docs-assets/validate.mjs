// Automated validator for generated Takt Docs assets (existence, dimensions, codecs, GIF <= 3MB, 0 corporate leaks).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ALLOWED_SECTIONS,
  buildExpectedAssets,
  FORBIDDEN_LEAK_PATTERNS,
  GIF_MAX_BYTES,
  MP4_FPS,
  MP4_MAX_DURATION_SEC,
  MP4_MIN_DURATION_SEC,
} from "./manifest.mjs";
import { probeMedia } from "./media.mjs";

function parseFpsRatio(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return 0;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 ? num / den : 0;
  }
  return Number(raw) || 0;
}

export function scanFilesForLeaks(filePaths) {
  const findings = [];
  for (const filePath of filePaths) {
    if (!NodeFS.existsSync(filePath)) continue;
    const text = NodeFS.readFileSync(filePath, "utf8");
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of FORBIDDEN_LEAK_PATTERNS) {
        if (rule.regex.test(line)) {
          findings.push({
            filePath,
            line: i + 1,
            rule: rule.name,
            snippet: line.trim().slice(0, 120),
          });
        }
      }
    }
  }
  return findings;
}

export function validateAssetsDirectory({
  outDir,
  sections = ALLOWED_SECTIONS,
  probe = probeMedia,
  sourceScanFiles = [],
}) {
  const expected = buildExpectedAssets(sections);
  const errors = [];
  const entries = [];

  for (const item of expected) {
    const absPath = NodePath.join(outDir, item.relativePath);
    if (!NodeFS.existsSync(absPath)) {
      errors.push(`Missing file: ${item.relativePath}`);
      entries.push({ ...item, exists: false, sizeBytes: 0, ok: false });
      continue;
    }

    const stat = NodeFS.statSync(absPath);
    if (stat.size <= 0) {
      errors.push(`Empty file: ${item.relativePath}`);
      entries.push({ ...item, exists: true, sizeBytes: 0, ok: false });
      continue;
    }

    let info;
    try {
      info = probe(absPath);
    } catch (error) {
      errors.push(`Probe failed for ${item.relativePath}: ${error.message}`);
      entries.push({ ...item, exists: true, sizeBytes: stat.size, ok: false });
      continue;
    }

    const itemErrors = [];
    if (info.width !== item.width || info.height !== item.height) {
      itemErrors.push(
        `${item.relativePath}: expected ${item.width}x${item.height}, got ${info.width}x${info.height}`,
      );
    }

    if (item.format === "mp4") {
      if (info.codecName !== "h264") {
        itemErrors.push(`${item.relativePath}: expected h264 codec, got ${info.codecName}`);
      }
      if (info.pixFmt && info.pixFmt !== "yuv420p") {
        itemErrors.push(`${item.relativePath}: expected yuv420p, got ${info.pixFmt}`);
      }
      const fps = parseFpsRatio(info.rFrameRate) || parseFpsRatio(info.avgFrameRate);
      if (Math.abs(fps - MP4_FPS) > 0.5) {
        itemErrors.push(`${item.relativePath}: expected ~${MP4_FPS}fps, got ${fps.toFixed(2)}`);
      }
      if (info.durationSec < MP4_MIN_DURATION_SEC || info.durationSec > MP4_MAX_DURATION_SEC) {
        itemErrors.push(
          `${item.relativePath}: duration ${info.durationSec.toFixed(2)}s outside [${MP4_MIN_DURATION_SEC}, ${MP4_MAX_DURATION_SEC}]s`,
        );
      }
    }

    if (item.format === "gif" && stat.size > GIF_MAX_BYTES) {
      itemErrors.push(
        `${item.relativePath}: GIF size ${stat.size} bytes exceeds limit ${GIF_MAX_BYTES} bytes (3 MB)`,
      );
    }

    errors.push(...itemErrors);
    entries.push({
      ...item,
      exists: true,
      sizeBytes: stat.size,
      actualWidth: info.width,
      actualHeight: info.height,
      codecName: info.codecName,
      durationSec: info.durationSec,
      ok: itemErrors.length === 0,
    });
  }

  const leakFindings = scanFilesForLeaks(sourceScanFiles);
  for (const finding of leakFindings) {
    errors.push(
      `Sanitization violation (${finding.rule}) in ${finding.filePath}:${finding.line}: ${finding.snippet}`,
    );
  }

  return {
    ok: errors.length === 0,
    totalExpected: expected.length,
    totalValid: entries.filter((entry) => entry.ok).length,
    errors,
    leakFindings,
    entries,
  };
}

export function formatValidationReport(report) {
  const lines = [];
  lines.push(
    `Validation ${report.ok ? "PASSED" : "FAILED"}: ${report.totalValid}/${report.totalExpected} assets valid`,
  );
  for (const entry of report.entries) {
    const kb = (entry.sizeBytes / 1024).toFixed(1);
    const dims = entry.exists ? `${entry.actualWidth ?? 0}x${entry.actualHeight ?? 0}` : "missing";
    const extra =
      entry.format === "mp4" && entry.durationSec
        ? ` · ${entry.codecName} · ${entry.durationSec.toFixed(1)}s`
        : "";
    lines.push(
      `  [${entry.ok ? "OK" : "FAIL"}] ${entry.relativePath.padEnd(42)} ${dims.padEnd(10)} ${kb.padStart(8)} KB${extra}`,
    );
  }
  if (report.errors.length > 0) {
    lines.push("Errors:");
    for (const err of report.errors) {
      lines.push(`  - ${err}`);
    }
  }
  return lines.join("\n");
}
