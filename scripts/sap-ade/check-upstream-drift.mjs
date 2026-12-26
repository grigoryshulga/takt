#!/usr/bin/env node
// Fails when an MR or push modifies existing upstream T3Code files outside isolated SAP ADE paths without justification.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as CFG from "./seam-budget-config.mjs";

const [CP, Path, Proc] = [NodeChildProcess, NodePath, NodeProcess];
const ZERO_SHA = "0000000000000000000000000000000000000000";
const SYNC_BR_RE = /^sync\/upstream-/i;
const UP_MERGE_RE = /^Merge branch ['"]?sync\/upstream-[^\s'"]+['"]?/i;
const UP_SYNC_RE = /^(?:chore\(upstream\):\s*merge|chore\(sap-ade\):\s*sync upstream)\b/i;
const JUST_LABELS = new Set("upstream-change upstream-approved seam-change".split(" "));
const JUST_PATS = [
  ["Upstream-Change", /^[ \t]*upstream-change[ \t]*:[ \t]*\S+/im],
  ["Upstream-Touch", /^[ \t]*upstream-touch[ \t]*:[ \t]*\S+/im],
  ["[upstream-change]", /\[upstream-change\]/i],
  ["[seam-change]", /\[seam-change\]/i],
];
export const ISOLATED_PREFIXES =
  "packages/sap-ade- packages/source-control-sap/ packages/issue-tracker-sap-transport/ apps/web/src/sapAde apps/server/src/sapAde scripts/sap-ade/ scripts/scenarios/sap-ade- docs/sap-ade/ .agents/ .gitlab/ .github/workflows/sap-ade-".split(
    " ",
  );
export const ISOLATED_FILES = new Set([".gitlab-ci.yml", "CHANGELOG.md"]);

export function parseDriftGuardArgs(argv = []) {
  const o = {
    base: undefined,
    head: "HEAD",
    upstreamBase: undefined,
    branch: undefined,
    json: false,
    staged: false,
  };
  const map = {
    "--base": "base",
    "--head": "head",
    "--upstream-base": "upstreamBase",
    "--branch": "branch",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") {
      o.json = true;
      continue;
    }
    if (a === "--staged" || a === "--cached") {
      o.staged = true;
      continue;
    }
    const eq = a.indexOf("=");
    const flag = eq === -1 ? a : a.slice(0, eq);
    const key = map[flag];
    if (!key) throw new Error(`Unknown option: ${a}`);
    const val = eq === -1 ? argv[++i] : a.slice(eq + 1).trim();
    if (!val || (eq === -1 && val.startsWith("-"))) throw new Error(`${flag} requires a value.`);
    o[key] = val;
  }
  return o;
}

export const normalizePath = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
export const isIsolatedPath = (raw) => {
  const p = normalizePath(raw);
  return ISOLATED_FILES.has(p) || ISOLATED_PREFIXES.some((pre) => p.startsWith(pre));
};
export const resolveExemptReason = (raw) => {
  const p = normalizePath(raw);
  return (
    CFG.EXEMPT_UPSTREAM_FILES.get(p) ??
    [...CFG.EXEMPT_UPSTREAM_PREFIXES].find(([pre]) => p.startsWith(pre))?.[1]
  );
};
export const isSyncBranch = (b) => typeof b === "string" && SYNC_BR_RE.test(b.trim());
export const isUpstreamMergeCommit = (c) => {
  if (!c || typeof c.subject !== "string") return false;
  const sub = c.subject.trim();
  return (
    (Array.isArray(c.parents) && c.parents.length >= 2 && UP_MERGE_RE.test(sub)) ||
    UP_SYNC_RE.test(sub)
  );
};

export function findJustification({ labels = "", texts = [] } = {}) {
  for (const l of String(labels)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean))
    if (JUST_LABELS.has(l)) return `label:${l}`;
  for (const t of texts) {
    const hit = typeof t === "string" && t ? JUST_PATS.find(([, re]) => re.test(t)) : null;
    if (hit) return hit[0];
  }
  return null;
}

export const parseNameStatus = (out) =>
  String(out)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [status = "", ...rest] = l.split("\t");
      return status && rest.length ? { status, path: normalizePath(rest.join("\t")) } : null;
    })
    .filter(Boolean);

export const parseCommitLog = (out) =>
  String(out)
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = "", pLine = "", subject = "", body = ""] = r.split("\x1f");
      const parents = pLine.trim().split(/\s+/).filter(Boolean);
      return { sha: sha.trim(), parents, subject: subject.trim(), body: body.trim() };
    });

export function classifyChanges(entries, existedAtBase) {
  const [isolated, generated, exempt, upstreamTouched, newNonIsolated] = [[], [], [], [], []];
  for (const e of entries) {
    if (CFG.GENERATED_FILES.has(e.path)) generated.push(e);
    else if (isIsolatedPath(e.path)) isolated.push(e);
    else {
      const reason = resolveExemptReason(e.path);
      if (reason !== undefined) exempt.push({ ...e, reason });
      else (existedAtBase(e.path) ? upstreamTouched : newNonIsolated).push(e);
    }
  }
  return { isolated, generated, exempt, upstreamTouched, newNonIsolated };
}

function runGit(args, { cwd, allowFailure = false } = {}) {
  const r = CP.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0 && !allowFailure)
    throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return r;
}
const isSha = (v) => typeof v === "string" && v.trim().length > 0 && v.trim() !== ZERO_SHA;
const hasCommit = (ref, cwd) =>
  Boolean(
    ref &&
    ref !== ZERO_SHA &&
    runGit(["rev-parse", "--verify", `${ref}^{commit}`], { cwd, allowFailure: true }).status === 0,
  );

function resolveBase(exp, env, cwd, staged) {
  if (exp) {
    if (!hasCommit(exp, cwd)) throw new Error(`Base ref does not resolve to a commit: ${exp}`);
    return { ref: exp, source: "cli" };
  }
  if (staged && hasCommit("HEAD", cwd)) return { ref: "HEAD", source: "HEAD" };
  if (env.CI === "true" && isSha(env.CI_MERGE_REQUEST_DIFF_BASE_SHA)) {
    const mr = env.CI_MERGE_REQUEST_DIFF_BASE_SHA.trim();
    if (!hasCommit(mr, cwd))
      throw new Error(`CI_MERGE_REQUEST_DIFF_BASE_SHA does not resolve to a commit: ${mr}`);
    return { ref: mr, source: "CI_MERGE_REQUEST_DIFF_BASE_SHA" };
  }
  const cands = [
    [env.CI_MERGE_REQUEST_DIFF_BASE_SHA, "CI_MERGE_REQUEST_DIFF_BASE_SHA"],
    [env.CI_COMMIT_BEFORE_SHA, "CI_COMMIT_BEFORE_SHA"],
    ["origin/main", "origin/main"],
    ...(env.CI === "true" ? [] : [["HEAD~1", "HEAD~1"]]),
  ];
  const hit = cands.find(([r]) => isSha(r) && hasCommit(r, cwd));
  return hit ? { ref: hit[0].trim(), source: hit[1] } : null;
}

const skip = (reason, branch, upstreamBase, staged, base = null) => {
  const empty = {
    upstreamTouched: [],
    newNonIsolated: [],
    exempt: [],
    isolated: [],
    generated: [],
    justification: null,
  };
  return { ok: true, skipped: true, reason, branch, base, upstreamBase, staged, ...empty };
};

export function runDriftGuard({
  base: expBase,
  head = "HEAD",
  upstreamBase: expUp,
  branch: expBr,
  staged = false,
  cwd = Proc.cwd(),
  env = Proc.env,
} = {}) {
  const upstreamBase = expUp || env.SAP_ADE_BASE_TAG || CFG.DEFAULT_UPSTREAM_BASE_TAG;
  const branch =
    expBr ||
    env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME ||
    env.CI_COMMIT_BRANCH ||
    (() => {
      const r = runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd, allowFailure: true });
      return r.status === 0 ? r.stdout.trim() : "";
    })();
  if (isSyncBranch(branch))
    return skip(`upstream-sync-branch:${branch}`, branch, upstreamBase, staged);
  const defBr = env.CI_DEFAULT_BRANCH || "main";
  if (env.CI === "true" && !env.CI_MERGE_REQUEST_IID && branch === defBr)
    return skip(`default-branch-post-merge:${branch}`, branch, upstreamBase, staged);
  const res = resolveBase(expBase, env, cwd, staged);
  if (!res) return skip("no-resolvable-base", branch, upstreamBase, staged);
  if (!hasCommit(upstreamBase, cwd))
    throw new Error(`Upstream base ref does not resolve to a commit: ${upstreamBase}`);
  const base = res.ref;
  const commits =
    base === head
      ? []
      : parseCommitLog(
          runGit(["log", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", `${base}..${head}`], { cwd }).stdout,
        );
  const merge = commits.find(isUpstreamMergeCommit);
  if (merge)
    return skip(`upstream-merge:${merge.sha.slice(0, 10)}`, branch, upstreamBase, staged, base);
  const diffArgs = staged
    ? ["diff", "--cached", "--name-status", "--no-renames", base]
    : ["diff", "--name-status", "--no-renames", `${base}...${head}`];
  const existed = (p) =>
    runGit(["cat-file", "-e", `${upstreamBase}:${p}`], { cwd, allowFailure: true }).status === 0;
  const classified = classifyChanges(parseNameStatus(runGit(diffArgs, { cwd }).stdout), existed);
  const texts = [
    env.CI_MERGE_REQUEST_TITLE,
    env.CI_MERGE_REQUEST_DESCRIPTION,
    env.CI_COMMIT_MESSAGE,
    ...commits.flatMap((c) => [c.subject, c.body]),
  ];
  const justification = findJustification({ labels: env.CI_MERGE_REQUEST_LABELS, texts });
  const ok = !classified.upstreamTouched.length || justification !== null;
  const reason = ok
    ? classified.upstreamTouched.length
      ? "justified-upstream-touch"
      : "clean"
    : "unapproved-upstream-drift";
  const headObj = {
    ok,
    skipped: false,
    reason,
    branch,
    base,
    baseSource: res.source,
    upstreamBase,
    staged,
    justification,
  };
  return { ...headObj, ...classified };
}

export function formatTextReport(r) {
  if (r.skipped) return `Upstream drift guard: skipped (${r.reason}).`;
  const scope = `${r.base}...${r.staged ? "INDEX" : "HEAD"} (upstream base ${r.upstreamBase})`;
  const hint =
    "Add 'Upstream-Change: <reason>' to commit/MR, label 'upstream-change', or document an exemption in scripts/sap-ade/seam-budget-config.mjs.";
  const lines = !r.upstreamTouched.length
    ? [
        `Upstream drift guard OK: 0 unisolated upstream edits in ${scope} (${r.isolated.length} isolated, ${r.exempt.length} exempt, ${r.generated.length} generated, ${r.newNonIsolated.length} new non-isolated).`,
      ]
    : r.ok
      ? [
          `Upstream drift guard OK (justified via ${r.justification}): ${r.upstreamTouched.length} upstream file(s) touched in ${scope}.`,
          ...r.upstreamTouched.map((f) => `  [${f.status}] ${f.path}`),
        ]
      : [
          `Upstream drift guard FAILED: ${r.upstreamTouched.length} unapproved upstream file(s) touched in ${scope}.`,
          ...r.upstreamTouched.map((f) => `  [${f.status}] ${f.path}`),
          hint,
        ];
  if (r.newNonIsolated.length)
    lines.push(
      `New non-isolated files (advisory): ${r.newNonIsolated.length}`,
      ...r.newNonIsolated.map((f) => `  [new] ${f.path}`),
    );
  return lines.join("\n");
}

if (
  Proc.argv[1] !== undefined &&
  Path.resolve(Proc.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  try {
    const args = parseDriftGuardArgs(Proc.argv.slice(2));
    const rep = runDriftGuard(args);
    if (args.json) Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
    else (rep.ok ? Proc.stdout : Proc.stderr).write(`${formatTextReport(rep)}\n`);
    Proc.exit(rep.ok ? 0 : 1);
  } catch (e) {
    Proc.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    Proc.exit(2);
  }
}
