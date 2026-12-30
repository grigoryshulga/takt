#!/usr/bin/env node
// Fail-fast local verification orchestrator for Takt (SAP ADE).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import { DEFAULT_UPSTREAM_BASE_TAG } from "./seam-budget-config.mjs";
import { ALL_SEAM_TESTS, selectSeamTestsForChangedPaths } from "./seam-tests-manifest.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
const TEST_TMPDIR = "/var/tmp/sap-testtmp";
const LINT_ROOTS =
  "scripts/sap-ade packages/sap-ade-core packages/sap-ade-t3-adapter packages/sap-ade-ui".split(
    " ",
  );
const FMT_ROOTS = ["scripts/sap-ade", "docs/sap-ade", ...LINT_ROOTS.slice(1)];
const SAP_PKGS = [
  ["@sap-ade/core", "packages/sap-ade-core"],
  ["@sap-ade/t3-adapter", "packages/sap-ade-t3-adapter"],
  ["@sap-ade/ui", "packages/sap-ade-ui"],
];
const SHARED_TESTS = Object.fromEntries(
  [
    ["seam-budget-config.mjs", "check-seam-budget verify"],
    ["seam-tests-manifest.mjs", "verify"],
    ["vitest.sap-browser.config.ts", "verify"],
    ["vitest.sap-seam.config.ts", "verify"],
    ["sap-mock-server.d.mts", "sap-mock-server"],
  ].map(([k, v]) => [
    `scripts/sap-ade/${k}`,
    v.split(" ").map((t) => `scripts/sap-ade/${t}.test.mjs`),
  ]),
);
const SUBDIR_TESTS = [
  ["scripts/sap-ade/docs-assets/", ["scripts/sap-ade/docs-assets.test.mjs"]],
  ["scripts/sap-ade/staging-qa/", ["scripts/sap-ade/run-staging-qa.test.mjs"]],
];
const NON_TESTED_RE =
  /^scripts\/sap-ade\/(?:README\.md|AGENTS\.md|\.gitignore|knip\.json|e2e-image\/.*)$/;
const VITEST_GLOBAL_RE =
  /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vite\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s|apps\/(?:web|server)\/vite\.config\.[cm]?[jt]s|packages\/sap-ade-ui\/vitest\.config\.[cm]?[jt]s|scripts\/sap-ade\/(?:seam-tests-manifest\.mjs|vitest\.sap-(?:browser|seam)\.config\.ts))$/;
export const SAP_BROWSER_VITEST_CONFIG = "../../scripts/sap-ade/vitest.sap-browser.config.ts";
export const SAP_SEAM_VITEST_CONFIG = "scripts/sap-ade/vitest.sap-seam.config.ts";

const WEB_UNITS = [
  "src/sapAde",
  "src/components/desktopUpdate.sapAde.test.ts",
  "src/components/issue/sapTransportIssueUrl.test.ts",
];
const ALLOWED_BIN = new Set([
  "packages/sap-ade-core/bin/.gitignore",
  "packages/sap-ade-core/bin/.gitkeep",
]);
const BORDER_RE = /\bborder-l-(?:[234]\b|\[[234](?:px)?\])/;
const CORP_RE = /\b(?:[a-z0-9-]+\.)?(?:sdvor\.com|itlabs\.io)\b/i;
const QAS_RE = /\b(?:QAS|qas)\b/;
const REPO_META_RE = /^\s*["']?repository["']?\s*:/;
const CONTRACT_JSON = "packages/sap-ade-core/src/contracts/mcp-tools-contract.json";
const CONTRACT_ENV_RE =
  /^\s*"pattern":\s*"\^\(\?i\)\(DEV\|DEV_DATA\|TEST\|PRD\|PROD\|QAS\)\$",?\s*$/;
const DATAGEN_ENDPOINT_FILES = new Set([
  "packages/sap-ade-t3-adapter/src/mcpSeam.ts",
  "apps/web/src/sapAde/sapLinks.tsx",
]);
const DATAGEN_ENDPOINT_LINE_RE =
  /^\s*export const DEFAULT_DATAGEN_(?:BASE_URL|WEB_BASE_URL|OIDC_ISSUER)\s*=\s*"https:\/\/(?:datagen\.sklad|bkk)\.itlabs\.io(?:\/auth\/realms\/sklad)?"(?:\s+as const)?;\s*$/;

const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
const sortEn = (a) => [...new Set(a)].sort((x, y) => x.localeCompare(y, "en"));
const inRoot = (p, rs) => rs.some((r) => p === r || p.startsWith(`${r}/`));
const isFlatUi = (p) =>
  !p.endsWith(".md") && (p.startsWith("packages/sap-ade-ui/") || p.startsWith("apps/web/"));
const isCorpTarget = (p) =>
  p !== ".gitlab-ci.yml" &&
  !p.startsWith("docs/") &&
  p !== "package.json" &&
  !p.endsWith("/package.json") &&
  !p.endsWith("seam-budget-config.mjs") &&
  (/^packages\/sap-ade-[^/]+\/src\//.test(p) || p.startsWith("apps/"));

export function parseVerifyArgs(argv = []) {
  const defaults = { changed: false, full: false, ui: false, json: false, base: "origin/main" };
  const c = RC.parseFlags(argv, {
    defaults,
    boolFlags: "changed full ui json",
    valueFlags: "base",
    Err: Error,
  });
  const mode = c.full ? "full" : c.ui && !c.changed ? "ui" : "changed";
  return { mode, runUi: c.ui, json: c.json, base: c.base };
}

export function classifyChangedPaths(raw = [], { mode = "changed", runUi = false } = {}) {
  const paths = sortEn(raw.map(norm).filter(Boolean));
  const allNames = SAP_PKGS.map(([n]) => n);
  if (mode === "full") {
    const knipWorkspaces = SAP_PKGS.map(([, d]) => d);
    return {
      runScriptTests: true,
      fmtTargets: [...FMT_ROOTS],
      lintTargets: [...LINT_ROOTS],
      typecheckPackages: allNames,
      unitTestPackages: allNames,
      runSeamTests: true,
      seamTestFiles: [...ALL_SEAM_TESTS],
      runWebUnitTests: true,
      runBrowserTests: runUi,
      knipWorkspaces,
    };
  }
  if (mode === "ui") {
    return {
      runScriptTests: false,
      fmtTargets: [],
      lintTargets: [],
      typecheckPackages: [],
      unitTestPackages: ["@sap-ade/ui"],
      runSeamTests: false,
      seamTestFiles: [],
      runWebUnitTests: false,
      runBrowserTests: true,
      knipWorkspaces: [],
    };
  }
  const touched = SAP_PKGS.filter(([, d]) => paths.some((p) => p === d || p.startsWith(`${d}/`)));
  const unitSet = new Set([...touched.map(([n]) => n), ...(runUi ? ["@sap-ade/ui"] : [])]);
  const seamTestFiles = selectSeamTestsForChangedPaths(paths);
  const runWebUnitTests = paths.some(
    (p) => p.startsWith("apps/web/") || p.startsWith("packages/sap-ade-ui/"),
  );
  const knipWorkspaces = SAP_PKGS.filter(([, d]) =>
    paths.some((p) => p.startsWith(`${d}/`) && /\.(?:tsx?|json)$/.test(p)),
  ).map(([, d]) => d);
  return {
    runScriptTests: paths.some((p) => p.startsWith("scripts/sap-ade/")),
    fmtTargets: paths.filter((p) => p === "t3.json" || inRoot(p, FMT_ROOTS)),
    lintTargets: paths.filter((p) => /\.(?:[cm]?[jt]sx?)$/.test(p) && inRoot(p, LINT_ROOTS)),
    typecheckPackages: touched.map(([n]) => n),
    unitTestPackages: allNames.filter((n) => unitSet.has(n)),
    runSeamTests: seamTestFiles.length > 0,
    seamTestFiles,
    runWebUnitTests,
    runBrowserTests: runUi,
    knipWorkspaces,
  };
}

export function resolveScriptTestTargets(raw = [], availRaw = [], { mode = "changed" } = {}) {
  const avail = sortEn(availRaw.map(norm));
  if (mode !== "changed") return mode === "full" ? avail : [];
  const scripts = raw.map(norm).filter((p) => p.startsWith("scripts/sap-ade/"));
  if (!scripts.length) return [];
  const availSet = new Set(avail);
  const out = new Set();
  for (const p of scripts) {
    if (NON_TESTED_RE.test(p)) continue;
    if (p.endsWith(".test.mjs")) {
      if (availSet.has(p)) out.add(p);
      continue;
    }
    const mapped = SHARED_TESTS[p] ?? SUBDIR_TESTS.find(([pre]) => p.startsWith(pre))?.[1];
    if (mapped) {
      mapped.forEach((t) => availSet.has(t) && out.add(t));
      continue;
    }
    const m = /^scripts\/sap-ade\/([^/]+)\.mjs$/.exec(p);
    const sib = m ? `scripts/sap-ade/${m[1]}.test.mjs` : null;
    if (sib && availSet.has(sib)) out.add(sib);
    else return avail;
  }
  return sortEn([...out]);
}

export const shouldUseVitestChanged = (raw = [], { mode = "changed", mergeBase = "" } = {}) =>
  mode === "changed" && Boolean(mergeBase) && !raw.map(norm).some((p) => VITEST_GLOBAL_RE.test(p));

export function buildVitestTestCommands(
  plan,
  { repoRoot = RC.REPO_ROOT, useChanged = false, mergeBase = "" } = {},
) {
  const chg = useChanged && mergeBase ? ["--changed", mergeBase, "--passWithNoTests"] : [];
  const cmds = [];
  const add = (name, cwd, a) => cmds.push({ name, cwd, cmd: "vp", args: ["test", "run", ...a] });
  const pkgs = plan.unitTestPackages;
  const webCwd = Path.join(repoRoot, "apps/web");
  if (pkgs.includes("@sap-ade/ui")) {
    const uiArgs = ["--no-isolate", "--config", "./vitest.config.ts", ...chg];
    add("@sap-ade/ui", Path.join(repoRoot, "packages/sap-ade-ui"), uiArgs);
  }
  const [hasCore, hasAd] = [pkgs.includes("@sap-ade/core"), pkgs.includes("@sap-ade/t3-adapter")];
  if (hasCore || hasAd) {
    const name =
      hasCore && hasAd
        ? "@sap-ade/core+t3-adapter"
        : hasAd
          ? "@sap-ade/t3-adapter"
          : "@sap-ade/core";
    const extra = [
      ...(!chg.length && hasCore ? ["--passWithNoTests"] : []),
      ...(hasCore ? ["packages/sap-ade-core"] : []),
      ...(hasAd ? ["packages/sap-ade-t3-adapter"] : []),
    ];
    add(name, repoRoot, ["--config", SAP_SEAM_VITEST_CONFIG, ...chg, ...extra]);
  }
  if (plan.seamTestFiles.length)
    add("seam-tests", repoRoot, [
      "--config",
      SAP_SEAM_VITEST_CONFIG,
      ...chg,
      ...plan.seamTestFiles,
    ]);
  if (plan.runWebUnitTests)
    add("web-unit", webCwd, ["--project", "unit", "--no-isolate", ...chg, ...WEB_UNITS]);
  if (plan.runBrowserTests)
    add("web-browser", webCwd, ["--config", SAP_BROWSER_VITEST_CONFIG, ...chg, "src/sapAde"]);
  return cmds;
}

function scanLine(file, line, text, out) {
  if (isFlatUi(file) && BORDER_RE.test(text)) {
    const detail = "Disallowed thick left border utility (border-l-[234]).";
    out.push({ rule: "flat-ui-border", file, line, detail });
  }
  if (!isCorpTarget(file) || REPO_META_RE.test(text)) return;
  const dom = text.match(CORP_RE);
  if (dom && !(DATAGEN_ENDPOINT_FILES.has(file) && DATAGEN_ENDPOINT_LINE_RE.test(text)))
    out.push({ rule: "corp-domain", file, line, detail: `Disallowed corporate domain: ${dom[0]}` });
  const qas = text.match(QAS_RE);
  if (qas && !(file === CONTRACT_JSON && CONTRACT_ENV_RE.test(text)))
    out.push({ rule: "qas-alias", file, line, detail: `Disallowed 3-letter QAS alias: ${qas[0]}` });
}

export function scanAddedDiffHygiene({
  diffText = "",
  changedPaths = [],
  untrackedFiles = [],
  deletedPaths = [],
} = {}) {
  const [violations, seenBin, delBins] = [[], new Set(), new Set(deletedPaths.map(norm))];
  const binMsg =
    "Files under packages/sap-ade-core/bin/* other than .gitkeep/.gitignore are forbidden.";
  const chkBin = (p) => {
    if (!p.startsWith("packages/sap-ade-core/bin/") || ALLOWED_BIN.has(p) || seenBin.has(p)) return;
    seenBin.add(p);
    violations.push({ rule: "bin-sync", file: p, detail: binMsg });
  };
  let [oldP, cur, ln] = [undefined, undefined, 0];
  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) [cur, oldP, ln] = [undefined, undefined, 0];
    else if (/^Binary files a\/(.+) and \/dev\/null differ$/.test(raw))
      delBins.add(norm(RegExp.$1));
    else if (raw.startsWith("--- ")) {
      const t = raw.slice(4).trim();
      oldP = t === "/dev/null" ? undefined : norm(t.replace(/^a\//, ""));
    } else if (raw.startsWith("+++ ")) {
      const t = raw.slice(4).trim();
      if (t === "/dev/null") {
        if (oldP) delBins.add(oldP);
        cur = undefined;
      } else {
        cur = norm(t.replace(/^b\//, ""));
        chkBin(cur);
      }
    } else if (raw.startsWith("@@ ")) ln = Number.parseInt(/\+(\d+)/.exec(raw)?.[1] ?? "0", 10);
    else if (cur && raw.startsWith("+") && !raw.startsWith("+++"))
      scanLine(cur, ln++, raw.slice(1), violations);
    else if (cur && !raw.startsWith("-") && !raw.startsWith("\\")) ln += 1;
  }
  changedPaths.map(norm).forEach((p) => !delBins.has(p) && chkBin(p));
  for (const f of untrackedFiles) {
    const p = norm(f.path);
    chkBin(p);
    (f.content ?? "").split(/\r?\n/).forEach((l, i) => scanLine(p, i + 1, l, violations));
  }
  return { ok: !violations.length, violations };
}

const fmtMs = (ms) => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`);
export const formatVerifySummary = (steps, { ok, totalMs, mode }) =>
  `${[
    `SAP ADE verify (${mode}): ${ok ? "PASS" : "FAIL"} (${fmtMs(totalMs)})`,
    ...steps.map((s) => {
      const suf = s.status === "FAIL" && s.detail ? ` — ${s.detail}` : "";
      return `  [${s.status}] ${s.name} (${fmtMs(s.durationMs)})${suf}`;
    }),
  ].join("\n")}\n`;

export const readSeamBaseTag = (root) => {
  const ci = RC.readTextOr(Path.join(root, ".gitlab-ci.yml"), "");
  return (
    /^\s*SAP_ADE_BASE_TAG:\s*["']?([^"'\s#]+)["']?/m.exec(ci)?.[1] ?? DEFAULT_UPSTREAM_BASE_TAG
  );
};

function runAsync(cmd, args, { cwd, env }) {
  return new Promise((resolve) => {
    const opts = { cwd, env, shell: Proc.platform === "win32", stdio: ["ignore", "pipe", "pipe"] };
    const ch = CP.spawn(cmd, args, opts);
    const [out, err] = [[], []];
    ch.stdout?.on("data", (c) => out.push(c));
    ch.stderr?.on("data", (c) => err.push(c));
    ch.on("error", (e) => resolve({ ok: false, detail: e.message, output: e.message }));
    ch.on("close", (code) => {
      const [sOut, sErr] = [Buffer.concat(out).toString("utf8"), Buffer.concat(err).toString()];
      const comb = `${sOut}\n${sErr}`.trim();
      const first = comb.split(/\r?\n/).find((l) => l.trim()) ?? `${cmd} exited ${code}`;
      resolve(
        code === 0
          ? { ok: true, detail: "", output: `${sOut}${sErr}` }
          : { ok: false, detail: first, output: comb },
      );
    });
  });
}

function collectGitChanges(base) {
  const git = (args) => {
    const r = RC.spawnUtf8("git", args, { cwd: RC.REPO_ROOT });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
    return r.stdout ?? "";
  };
  const lines = (s) =>
    s
      .split(/\r?\n/)
      .map((l) => norm(l.trim()))
      .filter(Boolean);
  git(["rev-parse", "--verify", `${base}^{commit}`]);
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const untrackedRaw = git(["ls-files", "--others", "--exclude-standard"]);
  const needText = (p) =>
    p.startsWith("packages/sap-ade-core/bin/") || isFlatUi(p) || isCorpTarget(p);
  const untrackedFiles = lines(untrackedRaw)
    .filter(needText)
    .map((p) => {
      try {
        const abs = Path.join(RC.REPO_ROOT, p);
        const st = FS.statSync(abs);
        return {
          path: p,
          content: st.isFile() && st.size <= 1_048_576 ? FS.readFileSync(abs, "utf8") : "",
        };
      } catch {
        return { path: p, content: "" };
      }
    });
  const changedPaths = sortEn([
    ...lines(git(["diff", "--name-only", mergeBase])),
    ...lines(untrackedRaw),
  ]);
  const diffText = git([
    "diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--unified=0",
    "--no-color",
    mergeBase,
  ]);
  const deletedPaths = lines(git(["diff", "--name-only", "--diff-filter=D", mergeBase]));
  return { mergeBase, changedPaths, diffText, untrackedFiles, deletedPaths };
}

async function main() {
  let opts;
  try {
    opts = parseVerifyArgs(Proc.argv.slice(2));
  } catch (e) {
    Proc.stderr.write(`${RC.errMsg(e)}\n`);
    Proc.default.exitCode = 2;
    return;
  }
  const t0 = Date.now();
  FS.mkdirSync(TEST_TMPDIR, { recursive: true });
  const pathParts = [
    Path.join(RC.REPO_ROOT, "node_modules/.bin"),
    Path.join(OS.homedir(), ".local/bin"),
    Proc.env.PATH ?? "",
  ].filter(Boolean);
  const env = { ...Proc.env, PATH: pathParts.join(Path.delimiter), TMPDIR: TEST_TMPDIR };
  let gitChanges;
  try {
    gitChanges = collectGitChanges(opts.base);
  } catch (e) {
    const error = RC.errMsg(e);
    if (opts.json) {
      const p = {
        ok: false,
        mode: opts.mode,
        base: opts.base,
        totalMs: Date.now() - t0,
        error,
        steps: [],
      };
      Proc.stdout.write(`${JSON.stringify(p, null, 2)}\n`);
    } else Proc.stderr.write(`${error}\n`);
    Proc.default.exitCode = 2;
    return;
  }

  const plan = classifyChangedPaths(gitChanges.changedPaths, opts);
  const useChanged = shouldUseVitestChanged(gitChanges.changedPaths, {
    mode: opts.mode,
    mergeBase: gitChanges.mergeBase,
  });
  const step = async (name, fn) => {
    const st = Date.now();
    const r = await fn();
    return {
      name,
      status: r.status,
      durationMs: Date.now() - st,
      detail: r.detail ?? "",
      output: r.output ?? "",
    };
  };
  const existing = (xs) => xs.filter((p) => FS.existsSync(Path.join(RC.REPO_ROOT, p)));
  const cmdStep = async (cmd, args) => {
    const r = await runAsync(cmd, args, { cwd: RC.REPO_ROOT, env });
    return r.ok ? { status: "PASS" } : { status: "FAIL", detail: r.detail, output: r.output };
  };

  const gates = await step("gates", async () => {
    const gateCmds = [
      ["scripts/sap-ade/check-seam-budget.mjs", "--base", readSeamBaseTag(RC.REPO_ROOT), "--json"],
      ["packages/sap-ade-t3-adapter/scripts/sync-skills.mjs", "--check"],
      ["scripts/sap-ade/verify-desktop-packaging.mjs", "--json"],
    ];
    const results = await Promise.all(
      gateCmds.map((a) => runAsync(Proc.execPath, a, { cwd: RC.REPO_ROOT, env })),
    );
    const bad = results.find((r) => !r.ok);
    if (bad) return { status: "FAIL", detail: bad.detail, output: bad.output };
    const h = scanAddedDiffHygiene(gitChanges);
    if (h.ok) return { status: "PASS" };
    const v0 = h.violations[0];
    const output = h.violations
      .map((v) => `[${v.rule}] ${v.line ? `${v.file}:${v.line}` : v.file}: ${v.detail}`)
      .join("\n");
    return { status: "FAIL", detail: `${v0.rule} in ${v0.file}: ${v0.detail}`, output };
  });

  const defs = [
    [
      "script-tests",
      async () => {
        if (!plan.runScriptTests) return { status: "SKIP" };
        const all = FS.readdirSync(Path.join(RC.REPO_ROOT, "scripts/sap-ade"))
          .filter((f) => f.endsWith(".test.mjs"))
          .map((f) => `scripts/sap-ade/${f}`);
        const t = resolveScriptTestTargets(gitChanges.changedPaths, all, { mode: opts.mode });
        return t.length
          ? cmdStep(Proc.execPath, ["--test", "--test-concurrency=4", ...t])
          : { status: "SKIP" };
      },
    ],
    [
      "fmt",
      () => {
        const t = existing(plan.fmtTargets);
        return t.length ? cmdStep("vp", ["fmt", "--check", ...t]) : { status: "SKIP" };
      },
    ],
    [
      "lint",
      () => {
        const t = existing(plan.lintTargets);
        return t.length
          ? cmdStep("effect-tsgo", ["vp", "lint", "--report-unused-disable-directives", ...t])
          : { status: "SKIP" };
      },
    ],
    [
      "typecheck",
      () =>
        plan.typecheckPackages.length
          ? cmdStep("vp", [
              "run",
              "--parallel",
              ...plan.typecheckPackages.flatMap((p) => ["--filter", p]),
              "typecheck",
            ])
          : { status: "SKIP" },
    ],
    [
      "tests",
      async () => {
        const vOpts = { repoRoot: RC.REPO_ROOT, useChanged, mergeBase: gitChanges.mergeBase };
        const cmds = buildVitestTestCommands(plan, vOpts);
        if (!cmds.length) return { status: "SKIP" };
        const outs = await Promise.all(
          cmds.map(async (c) => ({
            name: c.name,
            res: await runAsync(c.cmd, c.args, { cwd: c.cwd, env }),
          })),
        );
        const failed = outs.filter((o) => !o.res.ok);
        if (!failed.length) return { status: "PASS" };
        const output = failed.map((f) => `--- ${f.name} ---\n${f.res.output}`).join("\n\n");
        return { status: "FAIL", detail: `${failed[0].name}: ${failed[0].res.detail}`, output };
      },
    ],
    [
      "knip",
      () => {
        if (!plan.knipWorkspaces.length) return { status: "SKIP" };
        const args = [
          "--config",
          "scripts/sap-ade/knip.json",
          "--include",
          "files,dependencies",
          "--no-config-hints",
        ];
        return cmdStep("knip", [
          ...args,
          ...plan.knipWorkspaces.flatMap((w) => ["--workspace", w]),
        ]);
      },
    ],
  ];

  const outcomes =
    gates.status === "FAIL"
      ? [
          gates,
          ...defs.map(([name]) => ({
            name,
            status: "SKIP",
            durationMs: 0,
            detail: "",
            output: "",
          })),
        ]
      : [gates, ...(await Promise.all(defs.map(([n, fn]) => step(n, fn))))];
  const failed = outcomes.filter((o) => o.status === "FAIL");
  const [totalMs, ok] = [Date.now() - t0, !failed.length];
  if (!opts.json) {
    failed.forEach((f) => f.output && Proc.stderr.write(`\n[${f.name}]\n${f.output}\n`));
    Proc.stdout.write(formatVerifySummary(outcomes, { ok, totalMs, mode: opts.mode }));
  } else {
    const steps = outcomes.map(({ name, status, durationMs, detail }) => ({
      name,
      status,
      durationMs,
      detail,
    }));
    Proc.stdout.write(
      `${JSON.stringify({ ok, mode: opts.mode, base: opts.base, totalMs, steps }, null, 2)}\n`,
    );
  }
  Proc.default.exitCode = ok ? 0 : 1;
}

if (RC.isEntrypoint(import.meta.url)) await main();
