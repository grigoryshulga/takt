#!/usr/bin/env node
// Syncs TS contracts, takt-abap-coding skills bundle, and sidecar.lock.json from takt-core.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import * as SL from "./sidecar-lock.mjs";
import * as SB from "./skillsBundle.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
export const { UsageError } = RC;
class SyncCoreError extends Error {}
const must = (c, m) => RC.failIf(c, m, SyncCoreError);
const repo = (p) => Path.join(RC.REPO_ROOT, p);

const DEFAULT_DEST = repo("packages/sap-ade-core");
const DEFAULT_SYNC_SKILLS = repo("packages/sap-ade-t3-adapter/scripts/sync-skills.mjs");
const DEFAULT_MCP_CATALOG = repo("packages/sap-ade-t3-adapter/src/mcpToolCatalog.ts");
const DEFAULT_GEN_SKILLS = [
  "taktWorktreeSkill.generated.ts",
  "taktAbapCodingSkill.generated.ts",
].map((n) => repo(`packages/sap-ade-t3-adapter/src/${n}`));
const MCP_CONTRACT_FILE = "mcp-tools-contract.json";
const RPC_MANIFEST_FILE = "rpc-manifest.generated.json";
const PR_LIMITS = [
  ["steps", "maxItems", "prCommitMaxSteps", 100],
  ["paths", "maxItems", "prCommitMaxPaths", 200],
  ["commitBody", "maxLength", "prCommitMaxCommitBodyChars", 8000],
  ["prBody", "maxLength", "prCommitMaxPrBodyChars", 16000],
];
const HELP = `Sync SAP ADE contracts, skills bundle, and sidecar.lock.json from takt-core.\nUsage: node scripts/sap-ade/sync-core.mjs [--source <dir>] [--dest <dir>] [--check] [--skills-only] [--core-version <X.Y.Z>] [--publish-github-sidecar] [--github-repo <owner/repo>] [--gitlab-api-url <url>]`;

function parseArgs(argv) {
  const vf = "explicitSource=source destinationRoot=dest core-version github-repo gitlab-api-url";
  const c = RC.parseFlags(argv, {
    boolFlags: "help=help,h checkOnly=check skills-only publish-github-sidecar",
    valueFlags: vf,
  });
  RC.failIf(
    c.checkOnly && c.publishGithubSidecar,
    "--publish-github-sidecar cannot be combined with --check.",
  );
  if (c.destinationRoot) c.destinationRoot = Path.resolve(c.destinationRoot);
  return c;
}

const SOURCE_CANDS = "takt-core sap-ade-core takt-orca-plugin orca-sap-ade"
  .split(" ")
  .flatMap((n) => ["..", "../..", "../../.."].map((r) => Path.join(RC.REPO_ROOT, r, n)));
const candidateList = (c, env = Proc.env) => {
  const raw = c.explicitSource ? [c.explicitSource] : [env.SAP_ADE_CORE_SOURCE, ...SOURCE_CANDS];
  return [
    ...new Set(
      raw.filter((v) => typeof v === "string" && v.trim()).map((v) => Path.resolve(v.trim())),
    ),
  ];
};
const hasContracts = (d) =>
  ["src/ports.d.ts", "src/index.d.mts"].some((f) => FS.existsSync(Path.join(d, f)));
const existsOrLink = (p) => {
  try {
    FS.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
const findSkillsDir = (cand) => {
  const [r, sub] = [Path.resolve(cand), "sidecar/internal/agentmcp/skillsbundle"];
  const cands = [Path.join(r, sub)];
  if (hasContracts(r) || Path.basename(r) === "sap-ade-core")
    cands.push(Path.join(r, "../..", sub));
  cands.push(r);
  return cands.find((p) =>
    p === r ? existsOrLink(Path.join(p, "skills-manifest.json")) : existsOrLink(p),
  );
};
function resolveSourcePackage(c, env) {
  for (const d of candidateList(c, env)) {
    if (hasContracts(d)) return d;
    const nested = Path.join(d, "packages/sap-ade-core");
    if (hasContracts(nested)) return nested;
  }
  throw new SyncCoreError(
    "Could not find sap-ade-core/src/ports.d.ts. Pass --source or set SAP_ADE_CORE_SOURCE.",
  );
}

function checkToolsList(tools, forbid, limits, label) {
  must(!Array.isArray(tools) || !tools.length, `${label} must be a non-empty array.`);
  let prCommit;
  for (const e of tools) {
    must(
      !RC.isRecord(e) || typeof e.name !== "string" || !e.name,
      `${label} has invalid tool entry.`,
    );
    must(
      e.name === "sap_pr_merge" || forbid.has(e.name),
      `${label} includes forbidden tool "${e.name}".`,
    );
    if (e.name === "sap_pr_commit") prCommit = e;
  }
  must(!prCommit, `${label} is missing required tool "sap_pr_commit".`);
  const props = prCommit?.inputSchema?.properties;
  must(
    !RC.isRecord(props) || props.replaceSteps?.type !== "boolean",
    `${label} sap_pr_commit must define boolean property "replaceSteps".`,
  );
  for (const [p, f, k] of PR_LIMITS)
    must(props[p]?.[f] !== limits[k], `${label} sap_pr_commit ${p}.${f} != ${k} (${limits[k]}).`);
}

export function validateMcpToolsContract(c, label = MCP_CONTRACT_FILE) {
  must(
    !RC.isRecord(c) || c.schemaVersion !== 1 || !RC.isRecord(c.limits),
    `${label} invalid schema/limits.`,
  );
  must(
    !Array.isArray(c.forbiddenForAgent) || !c.forbiddenForAgent.includes("sap_pr_merge"),
    `${label} forbiddenForAgent must include "sap_pr_merge" (ADR-0003).`,
  );
  for (const [, , k, exp] of PR_LIMITS)
    must(c.limits[k] !== exp, `${label} limits.${k} must be ${exp}.`);
  checkToolsList(c.tools, new Set(c.forbiddenForAgent), c.limits, label);
  return c;
}

export function validateMcpToolCatalogParity({
  contract,
  catalogTools,
  forbiddenTools,
  label = "SAP_ADE_AGENT_TOOLS",
}) {
  validateMcpToolsContract(contract);
  const forbid = new Set(forbiddenTools);
  for (const n of [...contract.forbiddenForAgent, "sap_pr_merge"])
    must(!forbid.has(n), `${label} forbidden set must include "${n}".`);
  checkToolsList(catalogTools, forbid, contract.limits, label);
}

// oxfmt strips redundant parens around object array element types: ({...})[] -> {...}[].
function stripObjArrayParens(s) {
  let out = "";
  for (let i = 0; i < s.length;) {
    if (s[i] === "(" && s[i + 1] === "{") {
      let depth = 0;
      let j = i + 1;
      for (; j < s.length; j += 1) {
        if (s[j] === "{") depth += 1;
        else if (s[j] === "}" && --depth === 0) break;
      }
      if (j < s.length && s[j + 1] === ")" && s[j + 2] === "[" && s[j + 3] === "]") {
        out += `${stripObjArrayParens(s.slice(i + 1, j + 1))}[]`;
        i = j + 4;
        continue;
      }
    }
    out += s[i];
    i += 1;
  }
  return out;
}

const normDecl = (t) =>
  stripObjArrayParens(
    t
      .replace(/'/g, '"')
      .replace(/;/g, "")
      .replace(/,(\s*[})])/g, "$1")
      .replace(/\s*([(){},:=|&<>])\s*/g, "$1")
      .replace(/([:=])\|/g, "$1")
      .replace(/\s+/g, " ")
      .trim(),
  );

function syncContracts(sourceSrcDir, contractsDir, checkOnly, changed, removed) {
  const decls = FS.existsSync(sourceSrcDir)
    ? FS.readdirSync(sourceSrcDir, { withFileTypes: true })
        .filter((e) => e.isFile() && /\.d\.m?ts$/.test(e.name))
        .map((e) => e.name)
        .sort()
    : [];
  const expected = [...decls];
  if (!checkOnly) FS.mkdirSync(contractsDir, { recursive: true });
  let wrote = false;
  for (const n of decls) {
    const [src, cur] = [
      FS.readFileSync(Path.join(sourceSrcDir, n), "utf8"),
      RC.readTextOr(Path.join(contractsDir, n)),
    ];
    if (cur === undefined || normDecl(cur) !== normDecl(src)) {
      changed.push(`src/contracts/${n}`);
      if (!checkOnly) {
        FS.writeFileSync(Path.join(contractsDir, n), src, "utf8");
        wrote = true;
      }
    }
  }
  const [srcC, dstC] = [
    Path.join(sourceSrcDir, MCP_CONTRACT_FILE),
    Path.join(contractsDir, MCP_CONTRACT_FILE),
  ];
  const parseC = (p) => {
    try {
      return validateMcpToolsContract(JSON.parse(FS.readFileSync(p, "utf8")), p);
    } catch (e) {
      throw e instanceof SyncCoreError
        ? e
        : new SyncCoreError(`Cannot parse ${p}: ${RC.errMsg(e)}`);
    }
  };
  if (FS.existsSync(srcC)) {
    expected.push(MCP_CONTRACT_FILE);
    const parsed = parseC(srcC);
    let eq = false;
    try {
      eq = JSON.stringify(parseC(dstC)) === JSON.stringify(parsed);
    } catch {}
    if (!eq) {
      changed.push(`src/contracts/${MCP_CONTRACT_FILE}`);
      if (!checkOnly) {
        FS.writeFileSync(dstC, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
        wrote = true;
      }
    }
  } else if (checkOnly && FS.existsSync(dstC)) {
    expected.push(MCP_CONTRACT_FILE);
    parseC(dstC);
  }
  const [srcR, dstR] = [
    Path.join(sourceSrcDir, RPC_MANIFEST_FILE),
    Path.join(contractsDir, RPC_MANIFEST_FILE),
  ];
  if (FS.existsSync(srcR)) {
    expected.push(RPC_MANIFEST_FILE);
    const parsed = JSON.parse(FS.readFileSync(srcR, "utf8"));
    let eq = false;
    try {
      eq = JSON.stringify(JSON.parse(FS.readFileSync(dstR, "utf8"))) === JSON.stringify(parsed);
    } catch {}
    if (!eq) {
      changed.push(`src/contracts/${RPC_MANIFEST_FILE}`);
      if (!checkOnly) {
        FS.writeFileSync(dstR, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
        wrote = true;
      }
    }
  } else if (checkOnly && FS.existsSync(dstR)) {
    expected.push(RPC_MANIFEST_FILE);
  }
  for (const rel of RC.walkRelFiles(contractsDir)) {
    if (expected.includes(rel)) continue;
    removed.push(`src/contracts/${rel}`);
    if (!checkOnly) FS.rmSync(Path.join(contractsDir, rel), { force: true });
  }
  if (wrote) {
    const vp = repo(`node_modules/.bin/${Proc.platform === "win32" ? "vp.cmd" : "vp"}`);
    if (FS.existsSync(vp)) CP.spawnSync(vp, ["fmt", contractsDir], { stdio: "ignore" });
  }
}

export function syncGeneratedSkills(o = {}) {
  const checkOnly = o.checkOnly ?? false;
  const scriptPath = o.scriptPath ?? DEFAULT_SYNC_SKILLS;
  const cwd = o.cwd ?? RC.REPO_ROOT;
  const generatedPaths = o.generatedPaths ?? DEFAULT_GEN_SKILLS;
  if (!FS.existsSync(scriptPath))
    return { ran: false, ok: true, status: 0, changed: [], stdout: "", stderr: "" };
  const before = new Map(generatedPaths.map((p) => [p, RC.readTextOr(p)]));
  const r = CP.spawnSync(Proc.execPath, [scriptPath, ...(checkOnly ? ["--check"] : [])], {
    cwd,
    encoding: "utf8",
  });
  if (r.error)
    return { ran: true, ok: false, status: 1, changed: [], stdout: "", stderr: r.error.message };
  const [stdout, stderr, ok] = [(r.stdout ?? "").trim(), (r.stderr ?? "").trim(), r.status === 0];
  const relOf = (p) => Path.relative(cwd, p).split(Path.sep).join("/");
  const changed =
    checkOnly && !ok
      ? generatedPaths.filter((p) => `${stderr}\n${stdout}`.includes(Path.basename(p))).map(relOf)
      : !checkOnly && ok
        ? generatedPaths.filter((p) => RC.readTextOr(p) !== before.get(p)).map(relOf)
        : [];
  if (checkOnly && !ok && !changed.length)
    changed.push("packages/sap-ade-t3-adapter/src/taktAbapCodingSkill.generated.ts");
  return { ran: true, ok, status: r.status ?? 1, changed, stdout, stderr };
}

const gpr = (version, fileName, apiUrl, env) =>
  RC.fetchGprBytes({
    apiUrl,
    projectPath: SL.SIDECAR_GITLAB_PROJECT_PATH,
    packageName: SL.SIDECAR_PACKAGE_NAME,
    version,
    fileName,
    env,
  });

export const buildGithubSidecarReleaseCommands = ({ tag, repo: ghRepo, releaseExists, files }) => {
  const create = [
    "release",
    "create",
    tag,
    "--repo",
    ghRepo,
    "--prerelease",
    "--title",
    tag,
    "--notes",
    `takt-core sidecar binaries (${tag}).`,
  ];
  const upload = ["release", "upload", tag, ...files, "--repo", ghRepo, "--clobber"];
  return releaseExists ? [upload] : [create, upload];
};

export async function publishGithubSidecar(o) {
  const env = o.env ?? Proc.env;
  const apiUrl = o.gitlabApiUrl ?? SL.DEFAULT_GITLAB_API_URL;
  const log = o.log ?? ((l) => Proc.stdout.write(`${l}\n`));
  const ghRepo = SL.resolveGithubRepo({ githubRepo: o.githubRepo, env });
  const tmp = FS.mkdtempSync(Path.join(OS.tmpdir(), "sap-ade-sidecar-publish-"));
  try {
    const files = [];
    for (const t of SL.SIDECAR_TARGETS) {
      const tl = o.lock.targets[t];
      if (!tl) throw new Error(`sidecar.lock.json is missing target "${t}".`);
      const bytes = await gpr(o.lock.version, tl.packageFileName, apiUrl, env);
      if (bytes.length !== tl.size) throw new Error(`GPR size mismatch for ${tl.packageFileName}`);
      const sha = SL.hashBufferSha256(bytes);
      if (sha !== tl.sha256) throw new Error(`GPR SHA-256 mismatch for ${tl.packageFileName}`);
      const p = Path.join(tmp, tl.packageFileName);
      FS.writeFileSync(p, bytes, { mode: 0o755 });
      files.push(p);
      log(
        `Verified GPR asset ${tl.packageFileName} (${bytes.length} bytes, sha256 ${sha.slice(0, 12)}...).`,
      );
    }
    for (const extra of ["manifest.json", "SHA256SUMS.txt"]) {
      const p = Path.join(tmp, extra);
      FS.writeFileSync(p, await gpr(o.lock.version, extra, apiUrl, env));
      files.push(p);
    }
    const tag = o.lock.githubReleaseTag;
    const view = RC.runGh(["release", "view", tag, "--repo", ghRepo, "--json", "assets"], {
      env,
      allowFailure: true,
    });
    const releaseExists = view.status === 0;
    for (const args of buildGithubSidecarReleaseCommands({
      tag,
      repo: ghRepo,
      releaseExists,
      files,
    }))
      RC.runGh(args, { env });
    log(`Published ${files.length} asset(s) to GitHub prerelease ${ghRepo}@${tag}.`);
    return {
      ok: true,
      repo: ghRepo,
      tag,
      releaseExists,
      assets: files.map((f) => Path.basename(f)),
    };
  } finally {
    FS.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main(
  argv = Proc.argv.slice(2),
  env = Proc.env,
  io = { stdout: Proc.stdout, stderr: Proc.stderr },
) {
  let c;
  try {
    c = parseArgs(argv);
  } catch (e) {
    io.stderr.write(`${RC.errMsg(e)}\n`);
    return 2;
  }
  if (c.help) {
    io.stdout.write(`${HELP}\n`);
    return 0;
  }
  const dest = c.destinationRoot ?? DEFAULT_DEST;
  const [contractsDir, lockDest] = [
    Path.join(dest, "src/contracts"),
    Path.join(dest, "sidecar.lock.json"),
  ];
  const [skillsDest, legacySkills] = [
    Path.join(dest, "skills/takt-abap-coding.bundle.json"),
    Path.join(dest, "skills/abap-coding.bundle.json"),
  ];
  const apiUrl =
    c.gitlabApiUrl?.trim() || env.SAP_ADE_GITLAB_API_URL?.trim() || SL.DEFAULT_GITLAB_API_URL;
  const [changed, removed] = [[], []];
  let [srcLabel, expectedLock, syncedSkills] = ["", undefined, false];

  const doSkills = (dir) => {
    let bundle;
    try {
      bundle = SB.readTaktAbapCodingBundleFromSkillsBundleDir(dir);
    } catch (e) {
      throw new SyncCoreError(`Invalid SAP ADE skills bundle at ${dir}: ${RC.errMsg(e)}`);
    }
    const text = SB.serializeTaktAbapCodingBundle(bundle);
    if (RC.readTextOr(skillsDest) !== text) {
      changed.push("skills/takt-abap-coding.bundle.json");
      if (!c.checkOnly) RC.writeText(skillsDest, text);
    }
    if (existsOrLink(legacySkills)) {
      removed.push("skills/abap-coding.bundle.json");
      if (!c.checkOnly) FS.rmSync(legacySkills, { force: true });
    }
    syncedSkills = true;
  };

  try {
    if (c.skillsOnly) {
      const dir = candidateList(c, env).map(findSkillsDir).find(Boolean);
      must(
        !dir,
        "Could not find skillsbundle (or skills-manifest.json). Pass --source or set SAP_ADE_CORE_SOURCE.",
      );
      srcLabel = dir;
      doSkills(dir);
    } else {
      const srcPkg = resolveSourcePackage(c, env);
      const srcRepo = Path.resolve(srcPkg, "../..");
      srcLabel = srcPkg;
      syncContracts(Path.join(srcPkg, "src"), contractsDir, c.checkOnly, changed, removed);
      const vendor = Path.join(dest, "vendor");
      if (FS.existsSync(vendor)) {
        const stale = RC.walkRelFiles(vendor);
        removed.push(...(stale.length ? stale.map((r) => `vendor/${r}`) : ["vendor/"]));
        if (!c.checkOnly) FS.rmSync(vendor, { recursive: true, force: true });
      }
      const skillsDir = [srcPkg, srcRepo, ...(c.explicitSource ? [c.explicitSource] : [])]
        .map(findSkillsDir)
        .find(Boolean);
      if (skillsDir) doSkills(skillsDir);
      const mCands = [
        srcPkg,
        srcRepo,
        Path.dirname(srcPkg),
        ...(c.explicitSource ? [Path.resolve(c.explicitSource)] : []),
      ];
      const mPath = mCands
        .map((d) => Path.resolve(d, "bin/manifest.json"))
        .find((p) => FS.existsSync(p));
      if (
        c.coreVersion !== undefined ||
        mPath ||
        c.publishGithubSidecar ||
        !FS.existsSync(lockDest)
      ) {
        let manifest;
        if (c.coreVersion !== undefined)
          manifest = JSON.parse(
            (await gpr(c.coreVersion, "manifest.json", apiUrl, env)).toString("utf8"),
          );
        else if (mPath) manifest = JSON.parse(FS.readFileSync(mPath, "utf8"));
        else
          throw new SL.SidecarLockError(
            "Missing takt-core/bin/manifest.json. Pass --core-version <X.Y.Z> or provide bin/manifest.json.",
          );
        expectedLock = SL.buildSidecarLockFromManifest(manifest);
        const [expText, curText] = [SL.serializeSidecarLock(expectedLock), RC.readTextOr(lockDest)];
        if (curText !== undefined) {
          try {
            SL.parseSidecarLock(curText, lockDest);
          } catch (e) {
            if (e instanceof SL.SidecarLockError)
              io.stderr.write(`Existing sidecar lock issue: ${e.message}\n`);
          }
        }
        if (curText !== expText) {
          changed.push("sidecar.lock.json");
          if (!c.checkOnly) RC.writeText(lockDest, expText);
        }
      } else expectedLock = SL.parseSidecarLock(FS.readFileSync(lockDest, "utf8"), lockDest);
      const checkCat =
        c.checkOnly &&
        Path.resolve(dest) === Path.resolve(DEFAULT_DEST) &&
        FS.existsSync(Path.join(contractsDir, MCP_CONTRACT_FILE)) &&
        FS.existsSync(DEFAULT_MCP_CATALOG);
      must(
        checkCat &&
          !FS.readFileSync(DEFAULT_MCP_CATALOG, "utf8").includes("SAP_ADE_MCP_TOOLS_CONTRACT"),
        `${DEFAULT_MCP_CATALOG} must use SAP_ADE_MCP_TOOLS_CONTRACT.`,
      );
    }
  } catch (e) {
    io.stderr.write(`${RC.errMsg(e)}\n`);
    return 1;
  }
  if (syncedSkills && Path.resolve(dest) === Path.resolve(DEFAULT_DEST)) {
    const r = syncGeneratedSkills({ checkOnly: c.checkOnly });
    if (r.ran) {
      if (!r.ok && (!c.checkOnly || !r.changed.length)) {
        io.stderr.write(`${r.stderr || r.stdout || "sync-skills.mjs failed."}\n`);
        return 1;
      }
      changed.push(...r.changed);
    }
  }
  if (c.checkOnly) {
    if (changed.length || removed.length) {
      io.stderr.write(
        `SAP ADE core is out of sync: ${changed.length} changed, ${removed.length} removed.\n${[...changed, ...removed].map((f) => `  ${f}\n`).join("")}`,
      );
      return 1;
    }
    io.stdout.write(
      c.skillsOnly
        ? "SAP ADE skills bundle (takt-abap-coding.bundle.json) is in sync.\n"
        : "SAP ADE core (TS contracts, skills bundle, and sidecar lock) is in sync.\n",
    );
    return 0;
  }
  io.stdout.write(
    `Synced ${changed.length} changed and ${removed.length} removed files from ${srcLabel}.\n`,
  );
  if (c.publishGithubSidecar) {
    try {
      const lock = expectedLock ?? SL.readSidecarLock(lockDest);
      await publishGithubSidecar({
        lock,
        env,
        gitlabApiUrl: apiUrl,
        githubRepo: c.githubRepo,
        log: (l) => io.stdout.write(`${l}\n`),
      });
    } catch (e) {
      io.stderr.write(`${RC.errMsg(e)}\n`);
      return 1;
    }
  }
  return 0;
}

export async function runSyncCore(argv, { env = {} } = {}) {
  let [stdout, stderr] = ["", ""];
  const io = {
    stdout: { write: (x) => ((stdout += String(x)), true) },
    stderr: { write: (x) => ((stderr += String(x)), true) },
  };
  return { status: await main(argv, { ...Proc.env, ...env }, io), stdout, stderr };
}

if (RC.isEntrypoint(import.meta.url)) Proc.exit(await main());
