#!/usr/bin/env node
// Release orchestration CLI for the SAP ADE fork (status/prepare/tag/ship/sync/render-docs).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeReadlinePromises from "node:readline/promises";
import * as RC from "./lib/releaseCommon.mjs";
import * as SL from "./sidecar-lock.mjs";

const [FS, Path, Proc, RL] = [NodeFS, NodePath, NodeProcess, NodeReadlinePromises];
export const { formatReleaseTag, parseUpstreamBaseVersion, UsageError } = RC;
const PUBLISH_SCRIPT = Path.join(RC.REPO_ROOT, "scripts/sap-ade/publish-gitlab-updates.mjs");
const DEFAULT_FIRST_VERSION = "0.5.0";
const TECH = new Set(
  "SHA UTF RFC CVE ISO HTTP HTTPS AES RSA TLS SSL HTML CSS ECMA NODE WIN ARM AMD X86 X64 JDK JRE GTK QT GL OS ES EC".split(
    " ",
  ),
);
const HYGIENE_RULES = [
  ["corp-domain", /\b(?:[a-z0-9-]+\.)?(?:sdvor\.com|itlabs\.io)\b/gi],
  ["sap-sid", /\b(?:QAS|qas)\b|\b(?:SAP_SID|sap-sid)\s*[:=]\s*[A-Z][A-Z0-9]{2}\b/g],
  [
    "secret-token",
    /\b(?:glpat-[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|\b(?:PRIVATE-TOKEN|JOB-TOKEN|Authorization)\s*:\s*(?:Bearer\s+)?[A-Za-z0-9._~+/-]{8,}|\b(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*[:=]\s*["']?[A-Za-z0-9/+_-]{12,}/gi,
  ],
  ["jira-key", /\b([A-Z]{2,10})-\d+\b/g],
];
const OTHER_TYPES = new Set("perf refactor chore ci build docs other".split(" "));
const HELP = `Usage: node scripts/sap-ade/release.mjs <status|prepare|tag|ship|sync|render-docs> [options]`;
const { runGit } = RC;
const out = (s) => Proc.stdout.write(s);
const curBranch = () => runGit(["branch", "--show-current"]).stdout.trim();
const latestTag = () =>
  runGit(["tag", "--list", "sap-ade-v*", "--sort=-creatordate"])
    .stdout.split("\n")
    .find(Boolean)
    ?.trim();
const notesPathFor = (ver, root = RC.REPO_ROOT) =>
  Path.join(root, `docs/sap-ade/releases/${ver}.md`);
const readChangelog = (p) => RC.readTextOr(p, "# Changelog\n\n## [Unreleased]\n");
const assertClean = (why) =>
  RC.failIf(
    Boolean(runGit(["status", "--porcelain"]).stdout.trim()),
    `Dirty worktree before ${why}.`,
  );
const escTs = (v) =>
  String(v ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replace(/\r?\n/g, " ");

export const bumpPatchVersion = (v) => {
  if (!v || !RC.CLEAN_SEMVER_RE.test(v)) return DEFAULT_FIRST_VERSION;
  const [a, b, c] = v.split(".").map(Number);
  return `${a}.${b}.${c + 1}`;
};

export function parseConventionalCommits(lines) {
  const res = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const sep = l.indexOf("\t");
    const [hash, subject] = sep >= 0 ? [l.slice(0, sep), l.slice(sep + 1)] : ["", l];
    if (/^Merge\b/i.test(subject)) continue;
    const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/i.exec(subject);
    if (!m)
      res.push({ hash, subject, type: "other", scope: "", breaking: false, description: subject });
    else
      res.push({
        hash,
        subject,
        type: m[1].toLowerCase(),
        scope: m[2]?.trim() || "",
        breaking: Boolean(m[3]),
        description: m[4].trim(),
      });
  }
  return res;
}

const pluralRu = (n) =>
  n % 100 >= 11 && n % 100 <= 14
    ? "изменений"
    : n % 10 === 1
      ? "изменение"
      : n % 10 >= 2 && n % 10 <= 4
        ? "изменения"
        : "изменений";
const capDot = (s) => {
  const t = s.trim().replace(/\.$/, "");
  return t ? `${t[0].toUpperCase()}${t.slice(1)}.` : "";
};

export function renderDesktopReleaseNotes({ version, upstreamVersion, commits }) {
  const fixes = commits.filter((c) => c.type === "fix" || c.type === "perf");
  const highlights = [...commits.filter((c) => c.type === "feat"), ...fixes].slice(0, 7);
  const rem = fixes.filter((c) => !highlights.includes(c));
  const lines = [
    `**v${version}** · ${commits.length} ${pluralRu(commits.length)} (T3 Code ${upstreamVersion})`,
    "",
  ];
  if (highlights.length) {
    for (const c of highlights) {
      const w = c.description.trim().split(/\s+/).slice(0, 3).join(" ");
      const lbl = c.scope?.trim() || (w ? `${w[0].toUpperCase()}${w.slice(1)}` : "Update");
      lines.push(`- **${lbl}.** ${capDot(c.description)}`);
    }
  } else lines.push(`- **Обслуживание.** Технический релиз и обновления сборки для v${version}.`);
  if (rem.length)
    lines.push("", `### Plus ${rem.length} more ${rem.length === 1 ? "bug fix" : "bug fixes"}.`);
  const full = commits.length
    ? commits.map((c) => `- ${c.hash ? `\`${c.hash}\` ` : ""}${c.subject}`).join("\n")
    : "- No commits recorded in range.";
  return [
    ...lines,
    `\n<details>\n<summary>Full changelog</summary>\n\n${full}\n\n</details>\n`,
  ].join("\n");
}

export function renderChangelogEntry({ version, upstreamVersion, date, commits }) {
  const groups = [
    ["Added", commits.filter((c) => c.type === "feat")],
    ["Fixed", commits.filter((c) => c.type === "fix")],
    ["Changed", commits.filter((c) => OTHER_TYPES.has(c.type))],
  ];
  const lines = [`## [${version}] - ${date} (T3 Code ${upstreamVersion})`, ""];
  for (const [h, items] of groups)
    if (items.length) lines.push(`### ${h}`, "", ...items.map((i) => `- ${i.subject}`), "");
  if (lines.length === 2) lines.push("### Changed", "", "- Maintenance release.", "");
  return lines.join("\n").trimEnd();
}

export function insertChangelogEntry(existing, entryText, version) {
  RC.failIf(existing.includes(`## [${version}]`), `CHANGELOG.md already contains ## [${version}].`);
  const i = existing.indexOf("## [Unreleased]");
  const nextOff = i === -1 ? -1 : existing.slice(i + 15).search(/\n## \[/);
  if (i === -1 || nextOff === -1) return `${existing.trimEnd()}\n\n${entryText}\n`;
  const at = i + 15 + nextOff;
  return `${existing.slice(0, at).trimEnd()}\n\n${entryText}\n\n${existing.slice(at).trimStart()}`;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h")
    return {
      command: undefined,
      help: true,
      noBranch: false,
      wait: false,
      yes: false,
      dryRun: false,
    };
  const defaults = { command: command.startsWith("-") ? undefined : command };
  const bf = "help=help,h no-branch wait yes=yes,y dry-run";
  const vf = "version upstream notesPath=notes tag docs-dir assets";
  return RC.parseFlags(rest, { defaults, boolFlags: bf, valueFlags: vf, allowEquals: false });
}

const listCommits = (baseRef, git = runGit) =>
  parseConventionalCommits(
    git([
      "log",
      "--no-merges",
      "--format=%h%x09%s",
      baseRef ? `${baseRef}..HEAD` : "HEAD",
    ]).stdout.split("\n"),
  );

export function listCommitsIfBaseExists(baseRef, git = runGit) {
  const r =
    baseRef &&
    git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], { allowFailure: true });
  return r && r.status === 0
    ? { baseRefAvailable: true, commits: listCommits(baseRef, git) }
    : { baseRefAvailable: false, commits: [] };
}

async function promptLine(q, fb) {
  if (!Proc.stdin.isTTY) {
    RC.failIf(fb === undefined, `Interactive input required for "${q}". Pass flags explicitly.`);
    return fb;
  }
  const rl = RL.createInterface({ input: Proc.stdin, output: Proc.stdout });
  try {
    return (await rl.question(`${q}${fb ? ` [${fb}]` : ""}: `)).trim() || fb || "";
  } finally {
    rl.close();
  }
}

export const buildTagPushCommands = (tag, notesPath) => [
  ["tag", "-a", tag, "-F", notesPath],
  ["push", "origin", tag],
  ["push", "github", tag],
];
export const formatShipCommitMessage = (tag) => `chore(release): ${tag} [ci skip]`;
export function buildShipCommands({ tag, notesPath, commitMessage, filesToStage = [] }) {
  const t = buildTagPushCommands(tag, notesPath);
  return filesToStage.length
    ? [
        ["add", "--", ...filesToStage],
        ["commit", "-m", commitMessage],
        t[0],
        ["push", "origin", "main"],
        ...t.slice(1),
      ]
    : t;
}

export function checkReleaseNotesHygiene(text) {
  const res = [];
  String(text ?? "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      for (const [rule, re] of HYGIENE_RULES)
        for (const m of line.matchAll(re))
          if (!(rule === "jira-key" && TECH.has(m[1])))
            res.push({ rule, line: i + 1, match: m[0] });
    });
  return res;
}

export function assertTagRefPolicy({ branch, headSha, originMainSha }) {
  const b = String(branch ?? "").trim();
  RC.failIf(
    b !== "main" && b !== "",
    `Releases must be tagged from main or a detached HEAD (currently "${b}").`,
  );
  const [loc, rem] = [String(headSha ?? "").trim(), String(originMainSha ?? "").trim()];
  RC.failIf(!loc || !rem, "Cannot verify HEAD against origin/main (missing commit SHA).");
  const who = b === "" ? "Detached HEAD" : "Local main";
  RC.failIf(
    loc !== rem,
    `${who} (${loc.slice(0, 8)}) differs from origin/main (${rem.slice(0, 8)}).`,
  );
}

export function validateReleaseSidecarLock(repoRoot = RC.REPO_ROOT) {
  try {
    return SL.readSidecarLock(Path.join(repoRoot, SL.SIDECAR_LOCK_RELATIVE_PATH));
  } catch (e) {
    if (e instanceof SL.SidecarLockError)
      throw new UsageError(`Invalid sidecar lock: ${e.message}`);
    throw e;
  }
}

export function verifySidecarGithubAssets(lock, o = {}) {
  const spawnGh = o.spawnGh ?? ((a) => RC.spawnUtf8("gh", a, { cwd: RC.REPO_ROOT }));
  RC.failIf(!lock || typeof lock !== "object" || typeof lock.targets !== "object", "Invalid lock.");
  const [repo, tag] = [
    SL.resolveGithubRepo({ githubRepo: o.githubRepo, env: o.env ?? Proc.env }),
    lock.githubReleaseTag,
  ];
  const r = spawnGh(["release", "view", tag, "--repo", repo, "--json", "assets"]);
  RC.failIf(
    Boolean(r.error) || r.status !== 0,
    `Could not verify GitHub release ${tag}: ${r.error?.message || (r.stderr || r.stdout || "").trim()}`,
    Error,
  );
  const assets = Array.isArray(JSON.parse(r.stdout || "{}").assets)
    ? JSON.parse(r.stdout || "{}").assets
    : [];
  const problems = [];
  for (const t of SL.SIDECAR_TARGETS) {
    const tl = lock.targets[t];
    const a = tl && assets.find((e) => e?.name === tl.packageFileName);
    if (!tl) problems.push(`lock target ${t} missing`);
    else if (!a) problems.push(`missing asset ${tl.packageFileName}`);
    else {
      if (typeof a.size === "number" && a.size !== tl.size)
        problems.push(`${a.name} size mismatch`);
      const dig =
        typeof a.digest === "string" ? a.digest.toLowerCase().replace(/^sha256:/, "") : "";
      if (dig && dig !== tl.sha256) problems.push(`${a.name} digest mismatch`);
    }
  }
  RC.failIf(problems.length > 0, `Release ${tag} in ${repo}: ${problems.join("; ")}`, Error);
  return {
    ok: true,
    repo,
    tag,
    assets: SL.SIDECAR_TARGETS.map((t) => ({
      name: lock.targets[t].packageFileName,
      size: lock.targets[t].size,
    })),
  };
}

const assertMainSynced = (branch = "main") => {
  runGit(["fetch", "origin", "main"], { inherit: true });
  assertTagRefPolicy({
    branch,
    headSha: runGit(["rev-parse", "HEAD"]).stdout.trim(),
    originMainSha: runGit(["rev-parse", "origin/main"]).stdout.trim(),
  });
};

async function resolveNextVersion(c, fallback) {
  const [last, up] = [latestTag(), c.upstream ?? parseUpstreamBaseVersion()];
  const sug = fallback ?? bumpPatchVersion(last ? RC.resolveBuildVersionFromRef(last) : undefined);
  const ver = c.version ?? (await promptLine("Release SemVer (X.Y.Z)", sug));
  return { last, up, ver, tag: formatReleaseTag(ver, up) };
}

async function runStatus() {
  const [br, last, up] = [curBranch() || "(detached)", latestTag(), parseUpstreamBaseVersion()];
  const feed = `${RC.DEFAULT_GITLAB_API_URL}/projects/${RC.DEFAULT_GITLAB_PROJECT_ID}/packages/generic/${RC.DEFAULT_PACKAGE_NAME}/${RC.DEFAULT_FEED_CHANNEL}`;
  out(
    `Branch: ${br}\nBase: v${up} | Latest: ${last ?? "(none)"} | Ahead: ${listCommits(last ?? `v${up}`).length}\nFeed: ${feed}\n\n`,
  );
  for (const m of ["latest-linux.yml", "latest.yml"]) {
    try {
      const r = await fetch(`${feed}/${m}`);
      if (!r.ok) {
        out(`  ${m.padEnd(18)} HTTP ${r.status}\n`);
        continue;
      }
      const y = await r.text();
      const ver = /^version:\s*["']?([^"'\s\r\n]+)["']?/m.exec(y)?.[1] ?? "unknown";
      const date = /^releaseDate:\s*["']?([^"'\r\n]+)["']?/m.exec(y)?.[1] ?? "unknown";
      out(
        `  ${m.padEnd(18)} v${ver} | date=${date} | notes=${/^releaseNotes:/m.test(y) ? "yes" : "no"}\n`,
      );
    } catch (e) {
      out(`  ${m.padEnd(18)} unreachable (${RC.errMsg(e)})\n`);
    }
  }
}

async function runPrepare(c) {
  if (!c.dryRun) assertClean("prepare");
  const { last, up, ver, tag } = await resolveNextVersion(c);
  const [commits, notesPath] = [listCommits(last ?? `v${up}`), notesPathFor(ver)];
  const notes = renderDesktopReleaseNotes({ version: ver, upstreamVersion: up, commits });
  const branch = `release/${tag}`;
  if (c.dryRun) {
    out(`[dry-run] ${tag} (${branch}) -> ${notesPath}\n\n${notes}`);
    return;
  }
  if (!c.noBranch && curBranch() !== branch) runGit(["checkout", "-b", branch], { inherit: true });
  RC.writeText(notesPath, notes);
  const clPath = Path.join(RC.REPO_ROOT, "CHANGELOG.md");
  const entry = renderChangelogEntry({
    version: ver,
    upstreamVersion: up,
    date: new Date().toISOString().slice(0, 10),
    commits,
  });
  RC.writeText(clPath, insertChangelogEntry(readChangelog(clPath), entry, ver));
  out(`\nPrepared ${tag}:\n  - ${Path.relative(RC.REPO_ROOT, notesPath)}\n  - CHANGELOG.md\n`);
}

async function runTag(c) {
  assertClean("tagging");
  const br = curBranch();
  RC.failIf(
    br !== "main" && br !== "" && !c.dryRun,
    `Tag from main or a detached HEAD (on "${br}").`,
  );
  const dir = Path.join(RC.REPO_ROOT, "docs/sap-ade/releases");
  const rels = FS.existsSync(dir)
    ? FS.readdirSync(dir).filter((n) => /^\d+\.\d+\.\d+\.md$/.test(n))
    : [];
  const { ver, tag } = await resolveNextVersion(
    c,
    rels
      .map((n) => n.slice(0, -3))
      .toSorted()
      .at(-1) ?? DEFAULT_FIRST_VERSION,
  );
  const notesPath = notesPathFor(ver);
  RC.failIf(!FS.existsSync(notesPath), `Missing release notes: ${notesPath}`);
  RC.failIf(Boolean(runGit(["tag", "--list", tag]).stdout.trim()), `Tag "${tag}" exists locally.`);
  const lock = validateReleaseSidecarLock();
  if (!c.dryRun) {
    verifySidecarGithubAssets(lock);
    assertMainSynced(br);
  }
  if (!(
    c.yes ||
    c.dryRun ||
    /^y(?:es)?$/i.test(await promptLine(`Tag & push ${tag}? (y/N)`, "n"))
  )) {
    out("Aborted.\n");
    return;
  }
  for (const args of buildTagPushCommands(tag, notesPath))
    if (c.dryRun) out(`[dry-run] git ${args.join(" ")}\n`);
    else runGit(args, { inherit: true });
}

async function runSync(c) {
  const tag = c.tag ?? (await promptLine("Release tag to sync from GitHub", latestTag()));
  RC.failIf(!tag, "No release tag specified and no local sap-ade-v* tag found.");
  if (c.wait && !c.dryRun) {
    const check = () => {
      const r = RC.runGh(
        ["release", "view", tag, "--repo", RC.DEFAULT_GITHUB_REPO, "--json", "assets"],
        { allowFailure: true },
      );
      return (
        r.status === 0 &&
        (JSON.parse(r.stdout || "{}").assets ?? []).some((x) => x.name === "latest.yml")
      );
    };
    await RC.waitPoll(check, { timeoutMsg: `Timed out waiting for GitHub Release ${tag}.` });
  }
  const args = [
    PUBLISH_SCRIPT,
    "--from-github-release",
    tag,
    "--release-tag",
    tag,
    "--archive-version",
    tag,
  ];
  if (c.dryRun) args.push("--dry-run");
  RC.runCmd(Proc.execPath, args, { inherit: true });
}

async function runShip(c) {
  if (!c.dryRun) assertClean("shipping");
  const br = curBranch();
  RC.failIf(br !== "main" && !c.dryRun, `Releases must be shipped from main (on "${br}").`);
  const { last, up, ver, tag } = await resolveNextVersion(c);
  RC.failIf(Boolean(runGit(["tag", "--list", tag]).stdout.trim()), `Tag "${tag}" exists locally.`);
  const [targetNotes, clPath, baseRef] = [
    notesPathFor(ver),
    Path.join(RC.REPO_ROOT, "CHANGELOG.md"),
    last ?? `v${up}`,
  ];
  const [relNotes, prevNotes] = [
    Path.relative(RC.REPO_ROOT, targetNotes),
    RC.readTextOr(targetNotes),
  ];
  let range;
  const loadRange = () => (range ??= listCommitsIfBaseExists(baseRef));
  let [notes, notesSrc, writeNotes] = ["", "", false];
  if (c.notesPath) {
    const p = Path.resolve(c.notesPath);
    RC.failIf(!FS.existsSync(p), `Release notes file not found: ${c.notesPath}`);
    [notes, notesSrc, writeNotes] = [
      FS.readFileSync(p, "utf8"),
      `file (${c.notesPath})`,
      prevNotes !== FS.readFileSync(p, "utf8"),
    ];
  } else if (prevNotes !== undefined) [notes, notesSrc] = [prevNotes, `existing (${relNotes})`];
  else {
    const { baseRefAvailable, commits } = loadRange();
    RC.failIf(
      !baseRefAvailable && !c.dryRun && c.yes,
      `Base ref "${baseRef}" unavailable. Pass --notes.`,
    );
    notes = renderDesktopReleaseNotes({ version: ver, upstreamVersion: up, commits });
    [notesSrc, writeNotes] = [
      baseRefAvailable ? `generated (${commits.length} commits)` : "generated draft",
      true,
    ];
  }
  const viol = checkReleaseNotesHygiene(notes);
  RC.failIf(
    viol.length > 0,
    `Release notes failed hygiene/anonymization check:\n${viol.map((v) => `  - [${v.rule}] line ${v.line}: ${v.match}`).join("\n")}`,
  );
  const prevCl = readChangelog(clPath);
  const writeCl = !prevCl.includes(`## [${ver}]`);
  const clEntry =
    writeCl &&
    renderChangelogEntry({
      version: ver,
      upstreamVersion: up,
      date: new Date().toISOString().slice(0, 10),
      commits: loadRange().commits,
    });
  const nextCl = writeCl ? insertChangelogEntry(prevCl, clEntry, ver) : prevCl;
  const lock = validateReleaseSidecarLock();
  const filesToStage = [...(writeNotes ? [relNotes] : []), ...(writeCl ? ["CHANGELOG.md"] : [])];
  const cmds = buildShipCommands({
    tag,
    notesPath: targetNotes,
    commitMessage: formatShipCommitMessage(tag),
    filesToStage,
  });
  const pre = c.dryRun ? "[dry-run] " : "";
  const refs = filesToStage.length
    ? `origin main, origin ${tag}, github ${tag}`
    : `origin ${tag}, github ${tag}`;
  out(
    `${pre}Release plan for ${tag}:\n  Branch: ${br} (v${up}) | Sidecar: v${lock.version}\n  Notes: ${notesSrc} -> ${relNotes}\n  Push refs: ${refs}\n${cmds.map((a) => `  ${pre}git ${a.join(" ")}`).join("\n")}\n`,
  );
  if (c.dryRun) return;
  RC.failIf(!c.yes, `Refusing to ship ${tag} without --yes.`);
  assertMainSynced();
  verifySidecarGithubAssets(lock);
  if (writeNotes) RC.writeText(targetNotes, notes);
  if (writeCl) RC.writeText(clPath, nextCl);
  for (const args of cmds) runGit(args, { inherit: true });
  out(`\nShipped ${tag}: committed [ci skip], tagged, and pushed.\n`);
}

export function parseUserFacingReleaseNotes(md) {
  let summary = "";
  const bullets = [];
  for (const rawLine of (String(md ?? "").split(/<details\b/i)[0] ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const sm = !summary ? /^\*\*v?\d+\.\d+\.\d+\*\*\s*[·—–-]\s*(.+)$/.exec(line) : null;
    if (sm?.[1]) {
      summary = sm[1].trim();
      continue;
    }
    if (line.startsWith("- ")) {
      const raw = line.slice(2).trim();
      const b = /^\*\*([^*]+?)\*\*\.?\s*(.*)$/.exec(raw);
      const t = b
        ? b[2].trim()
          ? `${b[1].replace(/\.$/, "").trim()}: ${b[2].trim()}`
          : b[1].replace(/\.$/, "").trim()
        : raw;
      bullets.push(t.replaceAll("**", "").replaceAll("`", ""));
    }
  }
  return { summary, bullets };
}

export function renderReleaseMetaTs(existing, { version }) {
  const clean = RC.assertCleanVer(version, "release version");
  const updated = String(existing).replace(
    /(export\s+const\s+TAKT_VERSION\s*=\s*['"])v?\d+\.\d+\.\d+(['"])/,
    `$1v${clean}$2`,
  );
  RC.failIf(
    updated === existing && !existing.includes(`'v${clean}'`) && !existing.includes(`"v${clean}"`),
    "Could not locate TAKT_VERSION constant in releaseMeta.ts.",
  );
  return updated;
}

export function renderGettingStartedMd(existing, o) {
  const [clean, assets, repo] = [
    RC.cleanVer(o.version),
    o.assets ?? [],
    o.githubRepo ?? RC.DEFAULT_GITHUB_REPO,
  ];
  const [dl, url] = [
    `https://github.com/${repo}/releases/download/${o.tag}`,
    `https://github.com/${repo}/releases/tag/${o.tag}`,
  ];
  const [win, appImg, deb, mac] = [/\.exe$/i, /\.AppImage$/i, /\.deb$/i, /\.dmg$/i].map((re) =>
    assets.find((n) => re.test(n)),
  );
  const winFile = win ?? `T3-Code-${clean}-x64.exe`;
  const linux = [
    appImg && `[\`${appImg}\`](${dl}/${appImg})`,
    deb && `[\`${deb}\`](${dl}/${deb})`,
  ].filter(Boolean);
  if (!linux.length)
    linux.push(
      `[\`T3-Code-x86_64.AppImage\`](${dl}/T3-Code-x86_64.AppImage)`,
      `[\`T3-Code-${clean}-amd64.deb\`](${dl}/T3-Code-${clean}-amd64.deb)`,
    );
  const macRow = mac
    ? `| **macOS arm64** | [\`${mac}\`](${dl}/${mac}) | Apple Silicon DMG-образ со встроенным \`sap-ade-core\`, автообновление по \`latest-mac.yml\`. |`
    : "| **macOS arm64** | Опциональная сборка (не выпускается для patch-релизов) | См. последний доступный `.dmg` на странице релизов. |";
  const sums = assets
    .filter((n) => /^SHA256SUMS.*\.txt$/i.test(n))
    .toSorted((a, b) => a.localeCompare(b));
  const sumTxt = (
    sums.length
      ? sums
      : [
          "SHA256SUMS-win-x64.txt",
          "SHA256SUMS-linux-x64.txt",
          ...(mac ? ["SHA256SUMS-mac-arm64.txt"] : []),
        ]
  )
    .map((n) => `\`${n}\``)
    .join(", ");
  const sc = o.sidecarVersion
    ? `, со встроенным Go sidecar \`sap-ade-core v${RC.cleanVer(o.sidecarVersion)}\``
    : "";
  const section = `## Установка клиента (\`v${clean}\`)\n\nСкачайте актуальный релиз **[Takt \`v${clean}\` на GitHub Releases](${url})** (база T3 Code \`${o.upstreamVersion}\`${sc}):\n\n| Платформа | Установочный пакет (\`v${clean}\`) | Особенности установки и автообновления |\n| --- | --- | --- |\n| **Windows x64** | [\`${winFile}\`](${dl}/${winFile}) | NSIS-установщик без прав администратора, встроенный \`sap-ade-core.exe\`, автообновление по \`latest.yml\`. |\n| **Linux x64** | ${linux.join(" · ")} | Для \`.AppImage\` выполните \`chmod +x\` (автообновление через \`latest-linux.yml\`). Пакет \`.deb\` добавляет ярлык в меню приложений. |\n${macRow}\n\nКонтрольные суммы лежат рядом с пакетами (${sumTxt}). Отдельно запускать \`sap-ade-core\` не нужно — клиент поднимает его на \`127.0.0.1\` и автоматически передаёт в MCP-конфигурацию агентов и субагентов.\n`;
  const pat = /## Установка клиента[^\n]*\n[\s\S]*?(?=\n## |\s*$)/;
  RC.failIf(!pat.test(existing), 'Could not locate "## Установка клиента" in getting-started.md.');
  return existing.replace(pat, section);
}

export function renderChangelogFeedVue(existing, o) {
  const clean = RC.cleanVer(o.version);
  const releaseUrl = `https://github.com/${o.githubRepo ?? RC.DEFAULT_GITHUB_REPO}/releases/tag/${o.tag}`;
  RC.failIf(
    existing.includes(releaseUrl) || existing.includes(`title: 'Takt ${clean}:`),
    `ChangelogFeed.vue already contains an entry for Takt ${clean}.`,
  );
  const marker = "const releases: ReleaseItem[] = [\n";
  const idx = existing.indexOf(marker);
  RC.failIf(idx === -1, "Could not locate releases array in ChangelogFeed.vue.");
  let tail = existing.slice(idx + marker.length);
  if (o.previousVersion)
    tail = tail.replace(
      /version:\s*TAKT_VERSION,/,
      `version: 'v${RC.cleanVer(o.previousVersion)}',`,
    );
  tail = tail
    .replace(/subtitle:\s*'Актуальная версия',/, "subtitle: 'Предыдущая версия',")
    .replace(/isCurrent:\s*true,/, "isCurrent: false,");
  const list = (
    o.bullets?.length ? o.bullets : [`Технический релиз и обновления сборки для Takt ${clean}.`]
  )
    .map((b) => `      '${escTs(b)}',`)
    .join("\n");
  const meta = escTs(
    o.sidecarVersion
      ? `Takt ${clean}  ·  Sidecar v${RC.cleanVer(o.sidecarVersion)}`
      : `Takt ${clean}`,
  );
  const title = escTs(
    o.summary ? `Takt ${clean}: ${o.summary}` : `Takt ${clean}: обновления и исправления`,
  );
  const entry = `  {\n    version: TAKT_VERSION,\n    subtitle: 'Актуальная версия',\n    meta: '${meta}',\n    title: '${title}',\n    releaseUrl: '${escTs(releaseUrl)}',\n    isCurrent: true,\n    bullets: [\n${list}\n    ],\n  },\n\n`;
  return `${existing.slice(0, idx + marker.length)}${entry}${tail}`;
}

export async function renderDocsFiles(o) {
  const [clean, repoRoot, githubRepo] = [
    RC.assertCleanVer(o.version, "release version"),
    o.repoRoot ?? RC.REPO_ROOT,
    o.githubRepo ?? RC.DEFAULT_GITHUB_REPO,
  ];
  RC.failIf(!o.docsDir, "render-docs requires --docs-dir <path>.");
  const rUp = o.upstreamVersion ?? parseUpstreamBaseVersion(repoRoot);
  const rTag = o.tag ?? formatReleaseTag(clean, rUp);
  const notesPath = notesPathFor(clean, repoRoot);
  RC.failIf(!FS.existsSync(notesPath), `Missing release notes at ${notesPath}.`);
  const { summary, bullets } = parseUserFacingReleaseNotes(FS.readFileSync(notesPath, "utf8"));
  let sidecarVersion;
  try {
    sidecarVersion = validateReleaseSidecarLock(repoRoot).version;
  } catch {}
  const rels = [
    "docs/.vitepress/theme/releaseMeta.ts",
    "docs/guide/getting-started.md",
    "docs/.vitepress/theme/components/ChangelogFeed.vue",
  ];
  const files = rels.map((rel) => Path.join(Path.resolve(o.docsDir), rel));
  files.forEach((f) => RC.failIf(!FS.existsSync(f), `Expected docs file not found: ${f}`));
  const [meta, gs, cf] = files.map((f) => FS.readFileSync(f, "utf8"));
  const previousVersion = /TAKT_VERSION\s*=\s*['"](v?\d+\.\d+\.\d+)['"]/.exec(meta)?.[1];
  const common = { version: clean, tag: rTag, upstreamVersion: rUp, sidecarVersion, githubRepo };
  const outputs = [
    renderReleaseMetaTs(meta, { version: clean }),
    renderGettingStartedMd(gs, { ...common, assets: o.assets }),
    renderChangelogFeedVue(cf, { ...common, previousVersion, summary, bullets }),
  ];
  if (!o.dryRun) files.forEach((f, i) => FS.writeFileSync(f, outputs[i], "utf8"));
  return { version: clean, tag: rTag, previousVersion, dryRun: Boolean(o.dryRun), files };
}

async function runRenderDocs(c) {
  RC.failIf(!c.version || !c.docsDir, "render-docs requires --version and --docs-dir.");
  const up = c.upstream ?? parseUpstreamBaseVersion();
  const tag = c.tag ?? formatReleaseTag(c.version, up);
  const assets =
    c.assets !== undefined
      ? String(c.assets)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : (
          JSON.parse(
            RC.runGh(["release", "view", tag, "--repo", RC.DEFAULT_GITHUB_REPO, "--json", "assets"])
              .stdout || "{}",
          ).assets ?? []
        )
          .map((e) => e?.name)
          .filter((n) => typeof n === "string");
  const res = await renderDocsFiles({
    version: c.version,
    tag,
    upstreamVersion: up,
    docsDir: c.docsDir,
    assets,
    dryRun: c.dryRun,
  });
  out(
    `${c.dryRun ? "[dry-run] " : ""}Updated takt-docs for v${res.version} (${res.tag}):\n${res.files.map((f) => `  - ${f}\n`).join("")}`,
  );
}

const COMMANDS = {
  status: runStatus,
  prepare: runPrepare,
  tag: runTag,
  ship: runShip,
  sync: runSync,
  "render-docs": runRenderDocs,
};

if (RC.isEntrypoint(import.meta.url)) {
  (async () => {
    const c = parseArgs(Proc.argv.slice(2));
    if (c.help) {
      out(`${HELP}\n`);
      return;
    }
    const fn = COMMANDS[c.command];
    RC.failIf(!fn, `Unknown command "${c.command}". Run with --help.`);
    await fn(c);
  })().catch((e) => {
    Proc.stderr.write(`${RC.errMsg(e)}\n`);
    Proc.exit(e instanceof UsageError ? 2 : 1);
  });
}
