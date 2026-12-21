// oxlint-disable effecttsgo/node-builtin-import -- Synchronous checkpoint diff post-processing runs inside pure map callbacks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { TurnDiffFileSummary } from "../checkpointing/Diffs.ts";

const SAP_ADE_DIR = ".sap-ade";
const BASELINE_JSON_CANDIDATES = [
  "baselines.json",
  "workspace.json",
  "state.json",
  "checkout-baselines.json",
] as const;
const MAX_BASELINE_JSON_BYTES = 1 * 1024 * 1024;
const MAX_BASELINE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BASELINE_ENTRIES = 1_000;

interface SapBaselineEntry {
  readonly paths: ReadonlySet<string>;
  readonly sha?: string | undefined;
  readonly lineCount?: number | undefined;
  readonly recordedAtMs?: number | undefined;
}

function normalizeRelPath(raw: string): string | null {
  const replaced = raw.replaceAll("\\", "/").trim();
  if (replaced.length === 0 || replaced.includes("\0")) return null;
  if (replaced.startsWith("/") || /^[a-zA-Z]:/.test(replaced)) return null;
  const cleaned = replaced.replace(/^(?:\.\/)+/, "");
  const segments = cleaned.split("/");
  if (segments.some((segment) => segment === "..")) return null;
  const joined = segments.filter((segment) => segment.length > 0 && segment !== ".").join("/");
  return joined.length > 0 ? joined : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value !== "string" || value.trim().length === 0) return undefined;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

function collectBaselineEntries(source: unknown, into: Map<string, SapBaselineEntry>): void {
  if (!isPlainRecord(source)) return;
  const nestedBaselines = isPlainRecord(source.baselines) ? source.baselines : source;
  for (const [key, value] of Object.entries(nestedBaselines)) {
    if (into.size >= MAX_BASELINE_ENTRIES) break;
    if (!isPlainRecord(value)) continue;
    const rawPaths = Array.isArray(value.paths) ? value.paths : [];
    const paths = new Set<string>();
    for (const item of rawPaths) {
      if (typeof item !== "string") continue;
      const normalized = normalizeRelPath(item);
      if (normalized !== null) paths.add(normalized);
    }
    if (typeof value.path === "string") {
      const normalized = normalizeRelPath(value.path);
      if (normalized !== null) paths.add(normalized);
    }
    if (paths.size === 0) continue;
    const sha =
      typeof value.sha === "string" && value.sha.trim().length > 0 ? value.sha.trim() : undefined;
    const lineCount =
      typeof value.lineCount === "number" &&
      Number.isSafeInteger(value.lineCount) &&
      value.lineCount >= 0
        ? value.lineCount
        : undefined;
    const recordedAtMs = parseTimestampMs(value.recordedAt);
    const entry: SapBaselineEntry = { paths, sha, lineCount, recordedAtMs };
    for (const path of paths) {
      into.set(path, entry);
    }
    into.set(key, entry);
  }
}

function safeContainedFile(
  rootDir: string,
  relPath: string,
  maxBytes: number,
): { readonly content: string; readonly mtimeMs: number } | null {
  const safeRel = normalizeRelPath(relPath);
  if (safeRel === null) return null;
  try {
    const rootReal = NodeFS.realpathSync(rootDir);
    const candidate = NodePath.resolve(rootReal, safeRel);
    const targetReal = NodeFS.realpathSync(candidate);
    const prefix = rootReal.endsWith(NodePath.sep) ? rootReal : `${rootReal}${NodePath.sep}`;
    if (!targetReal.startsWith(prefix)) return null;
    const stat = NodeFS.statSync(targetReal);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return { content: NodeFS.readFileSync(targetReal, "utf8"), mtimeMs: stat.mtimeMs };
  } catch {
    return null;
  }
}

export function hasSapAdeDir(cwd: string): boolean {
  try {
    return NodeFS.existsSync(NodePath.join(cwd, SAP_ADE_DIR));
  } catch {
    return false;
  }
}

export function isSapAdeInternalPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return normalized === SAP_ADE_DIR || normalized.startsWith(`${SAP_ADE_DIR}/`);
}

function loadSapBaselineMap(cwd: string): ReadonlyMap<string, SapBaselineEntry> {
  const sapDir = NodePath.join(cwd, SAP_ADE_DIR);
  const entries = new Map<string, SapBaselineEntry>();

  for (const fileName of BASELINE_JSON_CANDIDATES) {
    const file = safeContainedFile(sapDir, fileName, MAX_BASELINE_JSON_BYTES);
    if (file === null) continue;
    try {
      collectBaselineEntries(JSON.parse(file.content) as unknown, entries);
    } catch {
      // Ignore malformed SAP ADE metadata files.
    }
  }

  const baselinesDir = NodePath.join(sapDir, "baselines");
  try {
    if (NodeFS.existsSync(baselinesDir) && NodeFS.statSync(baselinesDir).isDirectory()) {
      const baselinesReal = NodeFS.realpathSync(baselinesDir);
      const stack = [baselinesReal];
      let visited = 0;
      while (stack.length > 0 && visited < MAX_BASELINE_ENTRIES) {
        const current = stack.pop()!;
        for (const dirent of NodeFS.readdirSync(current, { withFileTypes: true })) {
          if (visited >= MAX_BASELINE_ENTRIES) break;
          visited += 1;
          if (dirent.isSymbolicLink()) continue;
          const fullPath = NodePath.join(current, dirent.name);
          if (dirent.isDirectory()) {
            stack.push(fullPath);
          } else if (dirent.isFile() && dirent.name.endsWith(".json")) {
            const relJson = normalizeRelPath(NodePath.relative(baselinesReal, fullPath));
            if (relJson === null) continue;
            const file = safeContainedFile(baselinesReal, relJson, MAX_BASELINE_JSON_BYTES);
            if (file === null) continue;
            try {
              collectBaselineEntries(JSON.parse(file.content) as unknown, entries);
            } catch {
              // Ignore malformed baseline JSON.
            }
          }
        }
      }
    }
  } catch {
    // Ignore baseline directory traversal errors.
  }

  return entries;
}

function splitLines(content: string): ReadonlyArray<string> {
  return content.length === 0 ? [] : content.split(/\r?\n/);
}

function countLineDelta(
  baselineLines: ReadonlyArray<string>,
  currentLines: ReadonlyArray<string>,
): { readonly additions: number; readonly deletions: number } {
  const baseCounts = new Map<string, number>();
  for (const line of baselineLines) {
    baseCounts.set(line, (baseCounts.get(line) ?? 0) + 1);
  }
  let additions = 0;
  for (const line of currentLines) {
    const remaining = baseCounts.get(line) ?? 0;
    if (remaining > 0) {
      baseCounts.set(line, remaining - 1);
    } else {
      additions += 1;
    }
  }
  let deletions = 0;
  for (const remaining of baseCounts.values()) {
    deletions += remaining;
  }
  if (additions === 0 && deletions === 0) {
    const maxLen = Math.max(baselineLines.length, currentLines.length);
    let moved = 0;
    for (let i = 0; i < maxLen; i += 1) {
      if (baselineLines[i] !== currentLines[i]) moved += 1;
    }
    if (moved > 0) {
      return { additions: moved, deletions: moved };
    }
  }
  return { additions, deletions };
}

export interface ApplySapCheckpointBaselinesOptions {
  /** Historical diffs must not compare against the live worktree. */
  readonly historical?: boolean | undefined;
}

/**
 * Re-baselines checkpoint diff summaries against `.sap-ade` checkout baselines so freshly
 * checked-out ABAP files do not appear as massive `+7772 / -0` additions.
 */
export function applySapCheckpointBaselines(
  cwd: string,
  files: ReadonlyArray<TurnDiffFileSummary>,
  options?: ApplySapCheckpointBaselinesOptions,
): ReadonlyArray<TurnDiffFileSummary> {
  if (files.length === 0) return files;
  const historical = options?.historical === true;
  const baselines = historical ? null : loadSapBaselineMap(cwd);
  const baselinesRoot = NodePath.join(cwd, SAP_ADE_DIR, "baselines");
  const adjusted: TurnDiffFileSummary[] = [];

  for (const file of files) {
    if (isSapAdeInternalPath(file.path)) continue;
    const normalized = normalizeRelPath(file.path);
    if (
      !historical &&
      baselines !== null &&
      normalized !== null &&
      file.deletions === 0 &&
      file.additions > 0
    ) {
      const entry = baselines.get(normalized);
      if (entry !== undefined) {
        const snapshot = safeContainedFile(baselinesRoot, normalized, MAX_BASELINE_FILE_BYTES);
        const current = safeContainedFile(cwd, normalized, MAX_BASELINE_FILE_BYTES);
        if (snapshot !== null && current !== null) {
          const delta = countLineDelta(splitLines(snapshot.content), splitLines(current.content));
          if (delta.additions === 0 && delta.deletions === 0) continue;
          adjusted.push({ ...file, additions: delta.additions, deletions: delta.deletions });
          continue;
        }
        // Only suppress a missing-snapshot file when metadata proves it was not edited after checkout.
        const matchesLineCount =
          entry.lineCount !== undefined && entry.lineCount === file.additions;
        const untouchedSinceCheckout =
          entry.recordedAtMs !== undefined &&
          current !== null &&
          current.mtimeMs <= entry.recordedAtMs;
        if (matchesLineCount || untouchedSinceCheckout) {
          continue;
        }
      }
    }
    adjusted.push(file);
  }

  return adjusted;
}
