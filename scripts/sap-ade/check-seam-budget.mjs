#!/usr/bin/env node
// Fails when a change touches a red-zone upstream file or grows the thin seam past its budget.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as CFG from "./seam-budget-config.mjs";

const [CP, Path, Proc] = [NodeChildProcess, NodePath, NodeProcess];
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
export const SUBSYSTEM_ORDER = "web server provider contracts shared desktop other".split(" ");
const LOC_PRE = ["apps/web/src/i18n/translations/", "apps/desktop/src/i18n/translations/"];
const ASSET_PRE = ["assets/", "apps/web/public/", "apps/desktop/resources/dmg/"];
const SUB_PRE = [
  ["apps/web/", "web"],
  ["apps/server/", "server"],
  ["packages/provider-", "provider"],
  ["packages/contracts/", "contracts"],
  ["packages/shared/", "shared"],
  ["apps/desktop/", "desktop"],
];
const ESC_BYTES = { n: 10, r: 13, t: 9, b: 8, f: 12, a: 7, v: 11, "\\": 92, '"': 34 };

class SeamBudgetError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

export function parseSeamBudgetArgs(argv = []) {
  let [base, head, expHead, json, staged] = [
    CFG.DEFAULT_UPSTREAM_BASE_TAG,
    undefined,
    false,
    false,
    false,
  ];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") {
      json = true;
      continue;
    }
    if (a === "--staged" || a === "--cached") {
      staged = true;
      continue;
    }
    const flag = a.startsWith("--base") ? "--base" : a.startsWith("--head") ? "--head" : null;
    if (!flag || (a !== flag && !a.startsWith(`${flag}=`)))
      throw new SeamBudgetError(`Unknown option: ${a}`, 2);
    const val = a === flag ? argv[++i] : a.slice(flag.length + 1);
    if (!val || val.startsWith("-"))
      throw new SeamBudgetError(`${flag} requires a value that does not start with -.`, 2);
    if (flag === "--base") base = val;
    else [head, expHead] = [val, true];
  }
  if (staged && expHead)
    throw new SeamBudgetError("--head cannot be combined with --staged/--cached.", 2);
  return { base, head: staged ? null : (head ?? "HEAD"), json, staged };
}

export function formatGitFailure(args, r) {
  const parts = [`git ${args.join(" ")} failed`];
  if (r.error) parts.push(`error: ${r.error.message}${r.error.code ? ` (${r.error.code})` : ""}`);
  if (r.signal) parts.push(`signal: ${r.signal}`);
  if (typeof r.status === "number" && r.status !== 0) parts.push(`exit ${r.status}`);
  if (typeof r.stderr === "string" && r.stderr.trim()) parts.push(`stderr: ${r.stderr.trim()}`);
  return parts.join(": ");
}

function runGit(args, { cwd = Proc.cwd(), maxBuffer = GIT_MAX_BUFFER } = {}) {
  const r = CP.spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer });
  if (r.error || r.signal || r.status !== 0)
    throw new SeamBudgetError(formatGitFailure(args, r), 2);
  return r.stdout ?? "";
}

export function parseNumstatZ(output) {
  if (!output) return [];
  const out = [];
  for (const rec of output.split("\0")) {
    const t1 = rec.indexOf("\t");
    const t2 = t1 === -1 ? -1 : rec.indexOf("\t", t1 + 1);
    if (t2 === -1) continue;
    const [a, d, p] = [rec.slice(0, t1), rec.slice(t1 + 1, t2), rec.slice(t2 + 1)];
    if (p)
      out.push({
        path: p,
        added: a === "-" ? 0 : +a,
        deleted: d === "-" ? 0 : +d,
        isBinary: a === "-" && d === "-",
      });
  }
  return out;
}

function unquotePath(raw, prefix) {
  const n = raw.endsWith("\t") ? raw.slice(0, -1) : raw;
  if (n === "/dev/null") return null;
  let dec = n;
  if (n.startsWith('"') && n.endsWith('"')) {
    const [inner, bytes] = [n.slice(1, -1), []];
    for (let i = 0; i < inner.length; i += 1) {
      const cp = inner.codePointAt(i);
      const ch = String.fromCodePoint(cp);
      if (ch !== "\\" || i + 1 >= inner.length) {
        bytes.push(...Buffer.from(ch, "utf8"));
        if (cp > 0xffff) i += 1;
        continue;
      }
      const next = inner[i + 1];
      if (/^[0-7]{3}$/.test(inner.slice(i + 1, i + 4))) {
        bytes.push(Number.parseInt(inner.slice(i + 1, i + 4), 8));
        i += 3;
      } else {
        i += 1;
        bytes.push(...(next in ESC_BYTES ? [ESC_BYTES[next]] : Buffer.from(`\\${next}`, "utf8")));
      }
    }
    dec = Buffer.from(bytes).toString("utf8");
  }
  return dec.startsWith(prefix) ? dec.slice(prefix.length) : dec;
}

export function parseHunkCountsByFile(diffText) {
  const map = new Map();
  if (!diffText) return map;
  let [cur, oldP, remO, remN] = [null, null, 0, 0];
  for (const line of diffText.split("\n")) {
    if (remO > 0 || remN > 0) {
      if (line.startsWith("-")) remO -= 1;
      else if (line.startsWith("+")) remN -= 1;
      else if (line.startsWith(" ")) [remO, remN] = [remO - 1, remN - 1];
      continue;
    }
    if (line.startsWith("diff --git ")) [cur, oldP] = [null, null];
    else if (line.startsWith("--- ")) oldP = unquotePath(line.slice(4), "a/");
    else if (line.startsWith("+++ ")) cur = unquotePath(line.slice(4), "b/") ?? oldP;
    else if (line.startsWith("@@ ") && cur !== null) {
      map.set(cur, (map.get(cur) ?? 0) + 1);
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (m) [remO, remN] = [m[2] === undefined ? 1 : +m[2], m[4] === undefined ? 1 : +m[4]];
    }
  }
  return map;
}

export const classifySubsystem = (p) => SUB_PRE.find(([pre]) => p.startsWith(pre))?.[1] ?? "other";
export const classifyExemptCategory = (f) =>
  LOC_PRE.some((p) => f.path.startsWith(p))
    ? "localization"
    : f.isBinary || ASSET_PRE.some((p) => f.path.startsWith(p))
      ? "assets"
      : "runtime";
const resolveExempt = (p) =>
  CFG.EXEMPT_UPSTREAM_FILES.get(p) ??
  [...CFG.EXEMPT_UPSTREAM_PREFIXES].find(([pre]) => p.startsWith(pre))?.[1];

export function measureSeamBudget({
  base = CFG.DEFAULT_UPSTREAM_BASE_TAG,
  head,
  staged = false,
  cwd = Proc.cwd(),
  maxBuffer = GIT_MAX_BUFFER,
} = {}) {
  if (staged && head != null)
    throw new SeamBudgetError("--head cannot be combined with --staged/--cached.", 2);
  const git = (args) => runGit(args, { cwd, maxBuffer });
  const baseCommit = git(["rev-parse", "--verify", `${base}^{commit}`]).trim();
  const effHead = staged ? null : (head ?? "HEAD");
  const headCommit = staged ? null : git(["rev-parse", "--verify", `${effHead}^{commit}`]).trim();
  const mergeBase = staged ? null : git(["merge-base", baseCommit, headCommit]).trim();
  const range = staged ? ["--cached", baseCommit] : [mergeBase, headCommit];
  const diffBase = ["diff", "--numstat", "--no-renames", "--no-color", "--no-ext-diff", "-z"];
  const files = parseNumstatZ(git([...diffBase, ...range]));
  const treeRef = staged ? baseCommit : mergeBase;
  const treeFiles = new Set(
    git(["ls-tree", "-r", "--name-only", "-z", treeRef]).split("\0").filter(Boolean),
  );
  const [existing, newFiles, generatedFiles, exemptFiles, redZoneViolations, binaryFiles] = [
    [],
    [],
    [],
    [],
    [],
    [],
  ];
  const addBin = (f, c) => f.isBinary && binaryFiles.push({ ...f, classification: c });
  for (const f of files) {
    if (CFG.GENERATED_FILES.has(f.path)) {
      generatedFiles.push(f);
      addBin(f, "generated");
    } else if (CFG.RED_ZONE.has(f.path)) {
      const a = CFG.RED_ZONE_LINE_ALLOWANCE.get(f.path);
      if (a && f.added + f.deleted <= a.maxLines) {
        exemptFiles.push({
          ...f,
          reason: `${a.reason} (red-zone allowance <= ${a.maxLines} lines)`,
        });
        addBin(f, "exempt");
      } else {
        redZoneViolations.push(f);
        addBin(f, "red-zone");
      }
    } else {
      const reason = resolveExempt(f.path);
      if (reason !== undefined) {
        exemptFiles.push({ ...f, reason });
        addBin(f, "exempt");
      } else if (treeFiles.has(f.path)) {
        existing.push(f);
        addBin(f, "upstream");
      } else {
        newFiles.push(f);
        addBin(f, "new");
      }
    }
  }
  const hunksByFile = new Map();
  const hArgs =
    "--literal-pathspecs -c core.quotepath=false diff --no-renames --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ -U0".split(
      " ",
    );
  for (let i = 0; i < existing.length; i += 100) {
    const batch = existing.slice(i, i + 100).map((f) => f.path);
    const diff = git([...hArgs, ...range, "--", ...batch]);
    for (const [p, c] of parseHunkCountsByFile(diff))
      hunksByFile.set(p, (hunksByFile.get(p) ?? 0) + c);
  }
  const mkS = () => ({ files: 0, added: 0, deleted: 0, lines: 0 });
  const subsystems = Object.fromEntries(SUBSYSTEM_ORDER.map((n) => [n, { ...mkS(), hunks: 0 }]));
  let upstreamHunks = 0;
  const upstreamFiles = existing.map((f) => {
    const h = hunksByFile.get(f.path) ?? 0;
    upstreamHunks += h;
    const s = subsystems[classifySubsystem(f.path)];
    s.files += 1;
    s.added += f.added;
    s.deleted += f.deleted;
    s.lines += f.added + f.deleted;
    s.hunks += h;
    return { ...f, hunks: h };
  });
  const exemptSummary = { total: mkS(), localization: mkS(), assets: mkS(), runtime: mkS() };
  const exemptRuntime = [];
  for (const f of exemptFiles) {
    const cat = classifyExemptCategory(f);
    for (const b of [exemptSummary.total, exemptSummary[cat]]) {
      b.files += 1;
      b.added += f.added;
      b.deleted += f.deleted;
      b.lines += f.added + f.deleted;
    }
    if (cat === "runtime") exemptRuntime.push(f);
  }
  const upstreamLines = upstreamFiles.reduce((s, f) => s + f.added + f.deleted, 0);
  const ok = !redZoneViolations.length && upstreamLines <= CFG.UPSTREAM_LINE_BUDGET;
  const meta = {
    base,
    head: effHead,
    mergeBase,
    staged,
    upstreamFileCount: upstreamFiles.length,
    upstreamLines,
  };
  const body = {
    upstreamFiles,
    upstreamHunks,
    upstreamLineBudget: CFG.UPSTREAM_LINE_BUDGET,
    subsystems,
    newFiles,
  };
  return {
    ...meta,
    ...body,
    generatedFiles,
    exemptFiles,
    exemptSummary,
    exemptRuntime,
    binaryFiles,
    redZoneViolations,
    ok,
  };
}

export function formatTextReport(r) {
  const fmtS = (s) => `${s.files} files, +${s.added} -${s.deleted}`;
  const scope = r.staged
    ? `${r.base} (staged index)`
    : r.head && r.head !== "HEAD"
      ? `${r.base}...${r.head}`
      : r.base;
  const ex = r.exemptSummary;
  const lines = [
    `Seam budget vs ${scope}: ${r.upstreamLines}/${r.upstreamLineBudget} lines in ${r.upstreamFileCount} existing upstream files (${r.upstreamHunks} hunks), ${r.newFiles.length} new files, ${r.generatedFiles.length} generated and ${r.exemptFiles.length} exempt files excluded (runtime: ${fmtS(ex.runtime)}; localization: ${fmtS(ex.localization)}; assets: ${fmtS(ex.assets)}).`,
  ];
  if (r.binaryFiles.length) {
    const cnt = new Map();
    r.binaryFiles.forEach((f) => cnt.set(f.classification, (cnt.get(f.classification) ?? 0) + 1));
    lines.push(
      `Binary files: ${r.binaryFiles.length} (${[...cnt].map(([k, v]) => `${v} ${k}`).join(", ")}).`,
    );
  }
  const subs = SUBSYSTEM_ORDER.filter((n) => r.subsystems[n].files > 0);
  if (subs.length) {
    lines.push("Subsystems:");
    subs.forEach((n) => {
      const s = r.subsystems[n];
      lines.push(`  ${n}: ${fmtS(s)} (${s.lines} lines, ${s.hunks} hunks)`);
    });
  }
  r.upstreamFiles.forEach((f) =>
    lines.push(
      `  ${f.path} +${f.added} -${f.deleted} (${f.hunks} hunks)${f.isBinary ? " (binary)" : ""}`,
    ),
  );
  return `${lines.join("\n")}\n`;
}

if (
  Proc.argv[1] !== undefined &&
  Path.resolve(Proc.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  try {
    const opts = parseSeamBudgetArgs(Proc.argv.slice(2));
    const rep = measureSeamBudget(opts);
    if (opts.json) Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
    else {
      Proc.stdout.write(formatTextReport(rep));
      rep.redZoneViolations.forEach((f) => Proc.stderr.write(`RED ZONE touched: ${f.path}\n`));
      if (rep.upstreamLines > rep.upstreamLineBudget)
        Proc.stderr.write(
          `Upstream seam budget exceeded: ${rep.upstreamLines} > ${rep.upstreamLineBudget} lines.\n`,
        );
    }
    Proc.default.exitCode = rep.ok ? 0 : 1;
  } catch (e) {
    Proc.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    Proc.default.exitCode = e instanceof SeamBudgetError ? e.exitCode : 2;
  }
}
