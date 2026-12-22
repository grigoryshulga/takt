// oxlint-disable effecttsgo/node-builtin-import -- Synchronous checkpoint diff post-processing inspects git baseline commits inside pure map callbacks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { OrchestrationV2Checkpoint } from "@t3tools/contracts";

import {
  isGitImport,
  parseTurnDiffFilesFromNumstat,
  type TurnDiffFileSummary,
} from "../checkpointing/Diffs.ts";

const SAP_ADE_DIR = ".sap-ade";
const SAP_CHECKOUT_COMMIT_PREFIX = "Выгружено из SAP: ";
const T3_CHECKPOINT_SUBJECT_PREFIX = "t3 checkpoint ";
const MAX_BASELINE_COMMITS = 50;
const MAX_PATHSPEC_BYTES = 24_000;
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const GIT_BASE_ARGS = [
  "-c",
  "log.showSignature=false",
  "-c",
  "core.quotepath=false",
  "-c",
  "i18n.logOutputEncoding=UTF-8",
] as const;
const TOP_LITERAL_PREFIX = ":(top,literal)";

export interface ApplySapCheckpointBaselinesOptions {
  /** Checkpoint ref or commit at the start of the diff window. */
  readonly fromCheckpointRef?: string | undefined;
  /** Checkpoint ref or commit at the end of the diff window. */
  readonly toCheckpointRef?: string | undefined;
  /** Optional branch HEAD commit recorded at the start of the diff window. */
  readonly startHead?: string | undefined;
  /** Optional branch HEAD commit recorded at the end of the diff window. */
  readonly endHead?: string | undefined;
  /** Optional pre-resolved checkpoint range containing branch HEAD commits. */
  readonly range?:
    | {
        readonly startHead?: string | undefined;
        readonly endHead?: string | undefined;
      }
    | null
    | undefined;
  /** Historical diffs must not fall back to the live worktree when refs are unavailable. */
  readonly historical?: boolean | undefined;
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

function normalizeGitRef(raw: string | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("^") ||
    trimmed.includes("\0") ||
    trimmed.includes("..") ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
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

function runGit(cwd: string, args: ReadonlyArray<string>): string | null {
  const result = NodeChildProcess.spawnSync("git", [...GIT_BASE_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) {
    return null;
  }
  return result.stdout;
}

interface ResolvedCommit {
  readonly oid: string;
  readonly branchHead: string;
}

function resolveCommit(cwd: string, rawRef: string | undefined): ResolvedCommit | null {
  const ref = normalizeGitRef(rawRef);
  if (ref === null) return null;
  const stdout = runGit(cwd, [
    "log",
    "--no-walk=unsorted",
    "--format=%H%x00%P%x00%s",
    `${ref}^{commit}`,
    "--",
  ]);
  if (stdout === null) return null;
  const line = stdout.split("\n", 1)[0]?.trim() ?? "";
  if (line.length === 0) return null;
  const [oid = "", parentsRaw = "", ...subjectParts] = line.split("\0");
  if (oid.length === 0) return null;
  const subject = subjectParts.join("\0");
  const firstParent = parentsRaw.trim().split(" ")[0] ?? "";
  const branchHead =
    subject.startsWith(T3_CHECKPOINT_SUBJECT_PREFIX) && firstParent.length > 0 ? firstParent : oid;
  return { oid, branchHead };
}

function listSapCheckoutCommits(
  cwd: string,
  startHead: string,
  endHead: string,
): ReadonlyArray<string> {
  if (startHead === endHead) return [];
  const stdout = runGit(cwd, [
    "log",
    "--no-merges",
    "--fixed-strings",
    `--grep=${SAP_CHECKOUT_COMMIT_PREFIX}`,
    `--max-count=${MAX_BASELINE_COMMITS}`,
    "--format=%H%x00%s",
    `${startHead}..${endHead}`,
    "--",
  ]);
  if (stdout === null || stdout.length === 0) return [];
  const commits: string[] = [];
  for (const rawLine of stdout.split("\n")) {
    if (rawLine.length === 0) continue;
    const sep = rawLine.indexOf("\0");
    if (sep === -1) continue;
    const oid = rawLine.slice(0, sep).trim();
    const subject = rawLine.slice(sep + 1);
    if (oid.length > 0 && subject.startsWith(SAP_CHECKOUT_COMMIT_PREFIX)) {
      commits.push(oid);
    }
  }
  return commits;
}

function listAddedOrModifiedPaths(cwd: string, commitOid: string): ReadonlyArray<string> {
  const stdout = runGit(cwd, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    "-z",
    "--diff-filter=AM",
    "--root",
    commitOid,
  ]);
  if (stdout === null || stdout.length === 0) return [];
  const paths: string[] = [];
  for (const entry of stdout.split("\0")) {
    const normalized = normalizeRelPath(entry);
    if (normalized !== null) paths.push(normalized);
  }
  return paths;
}

function batchPaths(paths: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentBytes = 0;
  for (const path of paths) {
    const bytes =
      Buffer.byteLength(TOP_LITERAL_PREFIX, "utf8") + Buffer.byteLength(path, "utf8") + 1;
    if (current.length > 0 && currentBytes + bytes > MAX_PATHSPEC_BYTES) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(path);
    currentBytes += bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

interface BaselineDelta {
  readonly kind: "numeric";
  readonly additions: number;
  readonly deletions: number;
}

function diffPathsAgainstBaseline(
  cwd: string,
  baselineOid: string,
  targetOid: string,
  paths: ReadonlyArray<string>,
): ReadonlyMap<string, BaselineDelta | "binary"> | null {
  const deltas = new Map<string, BaselineDelta | "binary">();
  for (const batch of batchPaths(paths)) {
    const stdout = runGit(cwd, [
      "-c",
      "diff.relative=false",
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      baselineOid,
      targetOid,
      "--",
      ...batch.map((relPath) => `${TOP_LITERAL_PREFIX}${relPath}`),
    ]);
    if (stdout === null) return null;
    for (const entry of stdout.split("\0")) {
      if (entry.length === 0) continue;
      const firstTab = entry.indexOf("\t");
      if (firstTab === -1) continue;
      const secondTab = entry.indexOf("\t", firstTab + 1);
      if (secondTab === -1) continue;
      const rawAdded = entry.slice(0, firstTab);
      const rawDeleted = entry.slice(firstTab + 1, secondTab);
      const relPath = normalizeRelPath(entry.slice(secondTab + 1));
      if (relPath === null) continue;
      if (rawAdded === "-" || rawDeleted === "-") {
        deltas.set(relPath, "binary");
        continue;
      }
      const additions = Number(rawAdded);
      const deletions = Number(rawDeleted);
      if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions)) continue;
      deltas.set(relPath, { kind: "numeric", additions, deletions });
    }
  }
  return deltas;
}

export interface SapCheckpointComparison extends ApplySapCheckpointBaselinesOptions {
  readonly cwd: string;
}

function normalizeCheckpointFiles(
  comparison: SapCheckpointComparison,
  files: ReadonlyArray<TurnDiffFileSummary>,
  authoredPaths: ReadonlySet<string> | null,
): ReadonlyArray<TurnDiffFileSummary> {
  if (files.length === 0) return files;
  return applySapCheckpointBaselines(
    comparison.cwd,
    files.filter((file) => !isGitImport(file, authoredPaths)),
    comparison,
  );
}

/**
 * Filters git imports and applies SAP checkout baselines for online diff queries.
 * Returns null when every file and its line counts match the original numstat list.
 */
export function resolveRetainedFiles(
  comparison: SapCheckpointComparison,
  files: ReadonlyArray<TurnDiffFileSummary>,
  authoredPaths: ReadonlySet<string> | null,
): ReadonlyArray<TurnDiffFileSummary> | null {
  if (files.length === 0) return null;
  const retainedFiles = normalizeCheckpointFiles(comparison, files, authoredPaths);
  return retainedFiles.length === files.length &&
    retainedFiles.every(
      (file, index) =>
        file.path === files[index]?.path &&
        file.previousPath === files[index]?.previousPath &&
        file.additions === files[index]?.additions &&
        file.deletions === files[index]?.deletions,
    )
    ? null
    : retainedFiles;
}

/**
 * Parses numstat output and normalizes it with the same import filter and SAP checkout
 * baselines used by online queries so persisted checkpoint summaries stay in parity.
 */
export function summarizeDiff(
  comparison: SapCheckpointComparison,
  numstat: string,
  authoredPaths: ReadonlySet<string> | null,
): OrchestrationV2Checkpoint["files"] {
  return normalizeCheckpointFiles(
    comparison,
    parseTurnDiffFilesFromNumstat(numstat),
    authoredPaths,
  ).map((file) => ({
    path: file.path,
    kind: "modified",
    additions: file.additions,
    deletions: file.deletions,
  }));
}

/**
 * Re-baselines checkpoint diff summaries against real `sap_checkout` git commits
 * (`"Выгружено из SAP: <name>"`) so freshly checked-out ABAP files do not appear as massive
 * additions and internal `.sap-ade/*` files stay hidden.
 */
export function applySapCheckpointBaselines(
  cwd: string,
  files: ReadonlyArray<TurnDiffFileSummary>,
  options?: ApplySapCheckpointBaselinesOptions,
): ReadonlyArray<TurnDiffFileSummary> {
  if (files.length === 0) return files;
  const visibleFiles = files.filter((file) => !isSapAdeInternalPath(file.path));
  if (visibleFiles.length === 0) return [];

  const explicitStart = normalizeGitRef(options?.startHead ?? options?.range?.startHead);
  const explicitEnd = normalizeGitRef(options?.endHead ?? options?.range?.endHead);
  if (explicitStart !== null && explicitEnd !== null && explicitStart === explicitEnd) {
    return visibleFiles;
  }

  const toCommit = resolveCommit(cwd, options?.toCheckpointRef);
  if (toCommit === null) {
    return visibleFiles;
  }

  const fromCommit = explicitStart !== null ? null : resolveCommit(cwd, options?.fromCheckpointRef);
  const startHead = explicitStart ?? fromCommit?.branchHead ?? null;
  const endHead = explicitEnd ?? toCommit.branchHead;
  if (startHead === null || endHead === null || startHead === endHead) {
    return visibleFiles;
  }

  const checkoutCommits = listSapCheckoutCommits(cwd, startHead, endHead);
  if (checkoutCommits.length === 0) {
    return visibleFiles;
  }

  const candidatePaths = new Set<string>();
  for (const file of visibleFiles) {
    const normalized = normalizeRelPath(file.path);
    if (normalized !== null) candidatePaths.add(normalized);
  }
  if (candidatePaths.size === 0) {
    return visibleFiles;
  }

  const baselineCommitByPath = new Map<string, string>();
  for (const commitOid of checkoutCommits) {
    if (baselineCommitByPath.size >= candidatePaths.size) break;
    for (const relPath of listAddedOrModifiedPaths(cwd, commitOid)) {
      if (candidatePaths.has(relPath) && !baselineCommitByPath.has(relPath)) {
        baselineCommitByPath.set(relPath, commitOid);
      }
    }
  }
  if (baselineCommitByPath.size === 0) {
    return visibleFiles;
  }

  const pathsByBaseline = new Map<string, string[]>();
  for (const [relPath, baselineOid] of baselineCommitByPath) {
    let group = pathsByBaseline.get(baselineOid);
    if (group === undefined) {
      group = [];
      pathsByBaseline.set(baselineOid, group);
    }
    group.push(relPath);
  }

  const deltasByPath = new Map<string, BaselineDelta | "binary">();
  const failedBaselines = new Set<string>();
  for (const [baselineOid, paths] of pathsByBaseline) {
    const groupDeltas = diffPathsAgainstBaseline(cwd, baselineOid, toCommit.oid, paths);
    if (groupDeltas === null) {
      failedBaselines.add(baselineOid);
      continue;
    }
    for (const [relPath, delta] of groupDeltas) {
      deltasByPath.set(relPath, delta);
    }
  }

  const adjusted: TurnDiffFileSummary[] = [];
  for (const file of visibleFiles) {
    const normalized = normalizeRelPath(file.path);
    const baselineOid = normalized === null ? undefined : baselineCommitByPath.get(normalized);
    if (normalized === null || baselineOid === undefined || failedBaselines.has(baselineOid)) {
      adjusted.push(file);
      continue;
    }
    const delta = deltasByPath.get(normalized);
    if (delta === "binary") {
      adjusted.push(file);
      continue;
    }
    if (delta === undefined || (delta.additions === 0 && delta.deletions === 0)) {
      continue;
    }
    adjusted.push({ ...file, additions: delta.additions, deletions: delta.deletions });
  }

  return adjusted;
}
