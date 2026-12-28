// oxlint-disable effecttsgo/node-builtin-import -- Synchronous checkpoint diff post-processing inspects git baseline commits inside pure map callbacks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { OrchestrationV2Checkpoint } from "@t3tools/contracts/orchestrationV2";

import {
  isGitImport,
  parseTurnDiffFilesFromNumstat,
  type TurnDiffFileSummary,
} from "../checkpointing/Diffs.ts";

const SAP_ADE_DIR = ".sap-ade";
const SAP_CHECKOUT_PREFIX = "Выгружено из SAP: ";
const GIT_BASE_ARGS = [
  "-c",
  "log.showSignature=false",
  "-c",
  "core.quotepath=false",
  "-c",
  "i18n.logOutputEncoding=UTF-8",
] as const;
const TOP_LITERAL = ":(top,literal)";

export interface ApplySapCheckpointBaselinesOptions {
  readonly fromCheckpointRef?: string | undefined;
  readonly toCheckpointRef?: string | undefined;
  readonly startHead?: string | undefined;
  readonly endHead?: string | undefined;
  readonly range?:
    | { readonly startHead?: string | undefined; readonly endHead?: string | undefined }
    | null
    | undefined;
  readonly historical?: boolean | undefined;
}
export interface SapCheckpointComparison extends ApplySapCheckpointBaselinesOptions {
  readonly cwd: string;
}

export const hasSapAdeDir = (cwd: string) => {
  try {
    return NodeFS.existsSync(NodePath.join(cwd, SAP_ADE_DIR));
  } catch {
    return false;
  }
};
export const isSapAdeInternalPath = (p: string) => {
  const n = p.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return n === SAP_ADE_DIR || n.startsWith(`${SAP_ADE_DIR}/`);
};

const normRef = (raw?: string) => {
  const t = typeof raw === "string" ? raw.trim() : "";
  return !t ||
    t.startsWith("-") ||
    t.startsWith("^") ||
    t.includes("\0") ||
    t.includes("..") ||
    /\s/.test(t)
    ? null
    : t;
};
const normRel = (raw: string) => {
  const r = raw.replaceAll("\\", "/").trim();
  if (!r || r.includes("\0") || r.startsWith("/") || /^[a-zA-Z]:/.test(r)) return null;
  const segs = r.replace(/^(?:\.\/)+/, "").split("/");
  if (segs.some((s) => s === "..")) return null;
  return segs.filter((s) => s && s !== ".").join("/") || null;
};

const runGit = (cwd: string, args: ReadonlyArray<string>) => {
  const r = NodeChildProcess.spawnSync("git", [...GIT_BASE_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  return r.error === undefined && r.status === 0 ? r.stdout : null;
};

function resolveCommit(cwd: string, raw?: string) {
  const ref = normRef(raw);
  const out = ref
    ? runGit(cwd, ["log", "--no-walk=unsorted", "--format=%H%x00%P%x00%s", `${ref}^{commit}`, "--"])
    : null;
  const line = out?.split("\n", 1)[0]?.trim() ?? "";
  if (!line) return null;
  const [oid = "", parents = "", ...subj] = line.split("\0");
  if (!oid) return null;
  const firstParent = parents.trim().split(" ")[0] ?? "";
  return {
    oid,
    branchHead: subj.join("\0").startsWith("t3 checkpoint ") && firstParent ? firstParent : oid,
  };
}

function diffAgainstBaseline(
  cwd: string,
  baseOid: string,
  targetOid: string,
  paths: ReadonlyArray<string>,
) {
  const deltas = new Map<
    string,
    { readonly additions: number; readonly deletions: number } | "binary"
  >();
  const batches: Array<Array<string>> = [];
  let cur: Array<string> = [],
    bytes = 0;
  for (const p of paths) {
    const b = Buffer.byteLength(TOP_LITERAL, "utf8") + Buffer.byteLength(p, "utf8") + 1;
    if (cur.length && bytes + b > 24_000) {
      batches.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(p);
    bytes += b;
  }
  if (cur.length) batches.push(cur);

  for (const batch of batches) {
    const out = runGit(cwd, [
      "-c",
      "diff.relative=false",
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      baseOid,
      targetOid,
      "--",
      ...batch.map((p) => `${TOP_LITERAL}${p}`),
    ]);
    if (out === null) return null;
    for (const e of out.split("\0")) {
      const t1 = e.indexOf("\t"),
        t2 = t1 === -1 ? -1 : e.indexOf("\t", t1 + 1);
      if (t2 === -1) continue;
      const rel = normRel(e.slice(t2 + 1));
      if (!rel) continue;
      const a = e.slice(0, t1),
        d = e.slice(t1 + 1, t2);
      if (a === "-" || d === "-") {
        deltas.set(rel, "binary");
        continue;
      }
      const additions = Number(a),
        deletions = Number(d);
      if (Number.isSafeInteger(additions) && Number.isSafeInteger(deletions))
        deltas.set(rel, { additions, deletions });
    }
  }
  return deltas;
}

const normalizeCheckpointFiles = (
  c: SapCheckpointComparison,
  files: ReadonlyArray<TurnDiffFileSummary>,
  authored: ReadonlySet<string> | null,
) =>
  files.length
    ? applySapCheckpointBaselines(
        c.cwd,
        files.filter((f) => !isGitImport(f, authored)),
        c,
      )
    : files;

export function resolveRetainedFiles(
  c: SapCheckpointComparison,
  files: ReadonlyArray<TurnDiffFileSummary>,
  authored: ReadonlySet<string> | null,
) {
  if (!files.length) return null;
  const retained = normalizeCheckpointFiles(c, files, authored);
  return retained.length === files.length &&
    retained.every(
      (f, i) =>
        f.path === files[i]?.path &&
        f.previousPath === files[i]?.previousPath &&
        f.additions === files[i]?.additions &&
        f.deletions === files[i]?.deletions,
    )
    ? null
    : retained;
}

export const summarizeDiff = (
  c: SapCheckpointComparison,
  numstat: string,
  authored: ReadonlySet<string> | null,
): OrchestrationV2Checkpoint["files"] =>
  normalizeCheckpointFiles(c, parseTurnDiffFilesFromNumstat(numstat), authored).map((f) => ({
    path: f.path,
    kind: "modified",
    additions: f.additions,
    deletions: f.deletions,
  }));

export function applySapCheckpointBaselines(
  cwd: string,
  files: ReadonlyArray<TurnDiffFileSummary>,
  options?: ApplySapCheckpointBaselinesOptions,
): ReadonlyArray<TurnDiffFileSummary> {
  if (!files.length) return files;
  const visible = files.filter((f) => !isSapAdeInternalPath(f.path));
  if (!visible.length) return [];
  const expStart = normRef(options?.startHead ?? options?.range?.startHead);
  const expEnd = normRef(options?.endHead ?? options?.range?.endHead);
  if (expStart && expEnd && expStart === expEnd) return visible;
  const toCommit = resolveCommit(cwd, options?.toCheckpointRef);
  if (!toCommit) return visible;
  const startHead = expStart ?? resolveCommit(cwd, options?.fromCheckpointRef)?.branchHead ?? null;
  const endHead = expEnd ?? toCommit.branchHead;
  if (!startHead || !endHead || startHead === endHead) return visible;

  const logOut = runGit(cwd, [
    "log",
    "--no-merges",
    "--fixed-strings",
    `--grep=${SAP_CHECKOUT_PREFIX}`,
    "--max-count=50",
    "--format=%H%x00%s",
    `${startHead}..${endHead}`,
    "--",
  ]);
  const commits = (logOut ?? "").split("\n").flatMap((line) => {
    const sep = line.indexOf("\0");
    if (sep === -1) return [];
    const oid = line.slice(0, sep).trim();
    return oid && line.slice(sep + 1).startsWith(SAP_CHECKOUT_PREFIX) ? [oid] : [];
  });
  if (!commits.length) return visible;

  const candidates = new Set(
    visible.map((f) => normRel(f.path)).filter((p): p is string => p !== null),
  );
  const baseByPath = new Map<string, string>();
  for (const oid of commits) {
    if (baseByPath.size >= candidates.size) break;
    const out = runGit(cwd, [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "-z",
      "--diff-filter=AM",
      "--root",
      oid,
    ]);
    for (const entry of (out ?? "").split("\0")) {
      const rel = normRel(entry);
      if (rel && candidates.has(rel) && !baseByPath.has(rel)) baseByPath.set(rel, oid);
    }
  }
  if (!baseByPath.size) return visible;

  const byBase = new Map<string, Array<string>>();
  for (const [rel, oid] of baseByPath) {
    const g = byBase.get(oid) ?? [];
    g.push(rel);
    byBase.set(oid, g);
  }
  const deltas = new Map<
    string,
    { readonly additions: number; readonly deletions: number } | "binary"
  >();
  const failed = new Set<string>();
  for (const [oid, paths] of byBase) {
    const d = diffAgainstBaseline(cwd, oid, toCommit.oid, paths);
    if (!d) failed.add(oid);
    else for (const [k, v] of d) deltas.set(k, v);
  }

  return visible.flatMap((f) => {
    const rel = normRel(f.path);
    const oid = rel ? baseByPath.get(rel) : undefined;
    if (!rel || !oid || failed.has(oid)) return [f];
    const d = deltas.get(rel);
    if (d === "binary") return [f];
    return !d || (d.additions === 0 && d.deletions === 0)
      ? []
      : [{ ...f, additions: d.additions, deletions: d.deletions }];
  });
}
