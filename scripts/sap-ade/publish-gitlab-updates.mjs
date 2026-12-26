#!/usr/bin/env node
// Publishes SAP ADE desktop artifacts to GitLab GPR, injects notes into latest*.yml, and upserts Releases.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";

const [CP, FS, OS, Path, Proc] = [NodeChildProcess, NodeFS, NodeOS, NodePath, NodeProcess];
export const { DEFAULT_FEED_CHANNEL, DEFAULT_GITHUB_REPO, DEFAULT_GITLAB_API_URL } = RC;
export const { DEFAULT_GITLAB_PROJECT_ID, DEFAULT_PACKAGE_NAME, readGhAuthTokenFromCli } = RC;
export const { resolveBuildVersionFromRef, UsageError } = RC;
export const DEFAULT_UPLOAD_CONCURRENCY = 4;

const FEED_MANIFESTS = new Set(
  "latest.yml latest-linux.yml latest-linux-arm64.yml latest-mac.yml nightly.yml nightly-linux.yml nightly-linux-arm64.yml nightly-mac.yml".split(
    " ",
  ),
);
const FEED_BIN_RE = /\.(?:AppImage|deb|exe|zip)(?:\.blockmap)?$/i;
const RELEASE_LINK_RE = /\.(?:AppImage|deb|exe|dmg)$|^SHA256SUMS/i;
const PRUNE_RE = Object.fromEntries(
  [
    ["latest.yml nightly.yml", /\.exe(?:\.blockmap)?$/i],
    ["latest-linux.yml nightly-linux.yml", /(?:-x64|-amd64)\.(?:AppImage|deb)(?:\.blockmap)?$/i],
    ["latest-linux-arm64.yml nightly-linux-arm64.yml", /-arm64\.(?:AppImage|deb)(?:\.blockmap)?$/i],
    ["latest-mac.yml nightly-mac.yml", /\.zip(?:\.blockmap)?$/i],
  ].flatMap(([ks, re]) => ks.split(" ").map((k) => [k, re])),
);
const HELP = `Usage: node scripts/sap-ade/publish-gitlab-updates.mjs (--print-build-version <tag> | --dir <path> | --from-github-release <tag>) [options]`;
const byName = (a, b) => a.name.localeCompare(b.name);
const enc = encodeURIComponent;

export function sanitizeArchiveVersion(raw) {
  const clean = String(raw ?? "")
    .trim()
    .replace(/^refs\/tags\//, "")
    .replaceAll("+", "-")
    .replace(/[^A-Za-z0-9._-]/g, "-");
  RC.failIf(!clean, "Archive version cannot be empty.");
  return clean;
}
export const defaultReleaseNotesPath = (tagOrVersion, repoRoot = RC.REPO_ROOT) => {
  const sv = resolveBuildVersionFromRef(tagOrVersion);
  return sv ? Path.join(repoRoot, `docs/sap-ade/releases/${sv}.md`) : null;
};
export function normalizeReleaseTag(raw) {
  const c = String(raw ?? "")
    .trim()
    .replace(/^refs\/tags\//, "");
  return !c ||
    c === "." ||
    /[\s\\?#\u0000-\u001f\u007f]/.test(c) ||
    c.includes("..") ||
    c.startsWith("/")
    ? null
    : c;
}

export function injectReleaseNotesIntoManifest(yamlText, { version, releaseTag, releaseNotes }) {
  const notes = String(releaseNotes ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
  const tag = normalizeReleaseTag(releaseTag);
  if (!notes && !tag) return String(yamlText);
  const kept = [];
  let skip = false;
  const strip = notes ? /^(?:releaseTag|releaseName|releaseNotes):/ : /^releaseTag:/;
  for (const line of String(yamlText).replace(/\r\n/g, "\n").split("\n")) {
    if (skip) {
      if (line === "" || /^[ \t]/.test(line)) continue;
      skip = false;
    }
    if (strip.test(line)) {
      skip = true;
      continue;
    }
    kept.push(line);
  }
  while (kept.length && kept.at(-1) === "") kept.pop();
  const tagLine = tag && `releaseTag: '${tag.replaceAll("'", "''")}'`;
  if (!notes) {
    const idx = kept.findIndex((l) => /^(?:releaseName|releaseNotes):/.test(l));
    if (idx >= 0) kept.splice(idx, 0, tagLine);
    else kept.push(tagLine);
    return `${kept.join("\n")}\n`;
  }
  if (tagLine) kept.push(tagLine);
  const ver =
    version ?? /^version:\s*["']?([^"'\s\r\n]+)["']?/m.exec(String(yamlText))?.[1] ?? null;
  if (ver) kept.push(`releaseName: '${`v${ver}`.replaceAll("'", "''")}'`);
  kept.push("releaseNotes: |-", ...notes.split("\n").map((l) => (l === "" ? "" : `  ${l}`)), "");
  return kept.join("\n");
}

export function parseManifestReferencedFiles(yamlText) {
  const refs = new Set();
  for (const raw of String(yamlText).split(/\r?\n/)) {
    const v = /^(?:-\s*url|path):\s*(.+)$/
      .exec(raw.trim())?.[1]
      ?.trim()
      .replace(/^(['"])(.*)\1$/, "$2");
    if (v) {
      refs.add(v);
      refs.add(`${v}.blockmap`);
    }
  }
  return refs;
}

export function classifyFeedArtifacts(entries) {
  const [manifests, binaries, archiveOnly] = [[], [], []];
  for (const e of entries)
    (FEED_MANIFESTS.has(e.name)
      ? manifests
      : FEED_BIN_RE.test(e.name)
        ? binaries
        : archiveOnly
    ).push(e);
  return {
    manifests,
    binaries,
    archiveOnly,
    feedUploadOrder: [...binaries.toSorted(byName), ...manifests.toSorted(byName)],
  };
}

export function computeStaleFeedFileIds({
  existingFiles,
  uploadedManifestContents,
  uploadedFileNames,
}) {
  const byF = new Map();
  for (const f of existingFiles) byF.set(f.file_name, [...(byF.get(f.file_name) ?? []), f]);
  const del = new Set();
  for (const n of uploadedFileNames)
    for (const d of (byF.get(n) ?? []).toSorted((a, b) => a.id - b.id).slice(0, -1)) del.add(d.id);
  for (const [mName, yaml] of Object.entries(uploadedManifestContents)) {
    const pat = PRUNE_RE[mName];
    if (!pat) continue;
    const refs = parseManifestReferencedFiles(yaml);
    for (const f of existingFiles)
      if (!del.has(f.id) && pat.test(f.file_name) && !refs.has(f.file_name)) del.add(f.id);
  }
  return [...del].toSorted((a, b) => a - b);
}

export const buildReleaseAssetLinks = ({ apiUrl, projectId, packageName, archiveVersion, files }) =>
  files
    .filter((f) => RELEASE_LINK_RE.test(f.name))
    .map((f) => ({
      name: f.name,
      url: RC.buildGprFileUrl(apiUrl, projectId, packageName, archiveVersion, f.name),
      link_type: f.name.startsWith("SHA256SUMS") ? "other" : "package",
    }));

export function parseArgs(argv, env = Proc.env) {
  const defaults = {
    githubRepo: env.SAP_ADE_GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO,
    channel: DEFAULT_FEED_CHANNEL,
    gitlabApiUrl: (env.CI_API_V4_URL?.trim() || DEFAULT_GITLAB_API_URL).replace(/\/+$/, ""),
    projectId: env.CI_PROJECT_ID?.trim() || DEFAULT_GITLAB_PROJECT_ID,
    packageName: env.SAP_ADE_GITLAB_PACKAGE_NAME?.trim() || DEFAULT_PACKAGE_NAME,
  };
  const vf =
    "print-build-version dir fromGitHubRelease=from-github-release github-repo archive-version release-tag releaseNotesPath=release-notes channel gitlab-api-url project-id package-name";
  const bf = "help=help,h json dry-run !updateFeed=no-feed !createGitLabRelease=no-gitlab-release";
  const c = RC.parseFlags(argv, { defaults, boolFlags: bf, valueFlags: vf, allowEquals: false });
  if (c.dir) c.dir = Path.resolve(c.dir);
  if (c.releaseNotesPath) c.releaseNotesPath = Path.resolve(c.releaseNotesPath);
  c.gitlabApiUrl = c.gitlabApiUrl.replace(/\/+$/, "");
  return c;
}

export function resolveGitLabAuth(env = Proc.env) {
  const tok =
    env.SAP_ADE_GITLAB_TOKEN?.trim() || env.GITLAB_TOKEN?.trim() || env.PRIVATE_TOKEN?.trim();
  if (tok) return { mode: "fetch", headerName: "PRIVATE-TOKEN", token: tok };
  if (env.CI_JOB_TOKEN?.trim())
    return { mode: "fetch", headerName: "JOB-TOKEN", token: env.CI_JOB_TOKEN.trim() };
  return { mode: "glab" };
}

function createGitLabClient({ apiUrl, projectId, auth }) {
  const [epBase, host] = [`projects/${enc(projectId)}`, new URL(apiUrl).host];
  const req = async (method, path, { jsonBody, filePath, allow = [] } = {}) => {
    const ep = `${epBase}/${path}`;
    if (auth.mode === "fetch") {
      const headers = {
        [auth.headerName]: auth.token,
        ...(jsonBody !== undefined && { "Content-Type": "application/json" }),
      };
      const body = filePath
        ? await FS.promises.readFile(filePath)
        : jsonBody !== undefined
          ? JSON.stringify(jsonBody)
          : undefined;
      const res = await fetch(`${apiUrl}/${ep}`, { method, headers, body });
      const text = await res.text();
      if (!res.ok && !allow.includes(res.status))
        throw new Error(`GitLab ${method} ${ep} (${res.status}): ${text}`);
      return { ok: res.ok, json: () => JSON.parse(text || "null") };
    }
    const inArgs =
      jsonBody !== undefined
        ? ["-H", "Content-Type: application/json", "--input", "-"]
        : filePath
          ? ["--input", filePath]
          : [];
    const args = ["api", ...(method !== "GET" ? ["-X", method] : []), ...inArgs, ep];
    const input = jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined;
    const r = CP.spawnSync("glab", args, {
      encoding: "utf8",
      input,
      env: { ...Proc.env, GITLAB_HOST: host },
      maxBuffer: 67_108_864,
    });
    if (r.error) throw new Error(`Failed to run glab: ${r.error.message}`, { cause: r.error });
    const is409 = allow.includes(409) && /409|already exists/i.test(`${r.stderr}\n${r.stdout}`);
    if (r.status !== 0 && !is409 && !allow.includes(404))
      throw new Error(`glab ${method} ${ep}: ${r.stderr || r.stdout}`);
    return { ok: r.status === 0, json: () => JSON.parse(r.stdout || "null") };
  };
  return {
    uploadGenericFile: (pkg, ver, name, filePath) =>
      req("PUT", `packages/generic/${enc(pkg)}/${enc(ver)}/${enc(name)}`, { filePath }).then(
        () => {},
      ),
    async findPackageId(pkg, ver) {
      const list = (
        await req(
          "GET",
          `packages?package_type=generic&package_name=${enc(pkg)}&package_version=${enc(ver)}&per_page=20`,
        )
      ).json();
      return (
        list.find((p) => p.name === pkg && p.version === ver && p.status !== "pending_destruction")
          ?.id ?? null
      );
    },
    async listPackageFiles(pkgId) {
      const files = [];
      for (let page = 1; page <= 20; page += 1) {
        const batch = (
          await req("GET", `packages/${pkgId}/package_files?per_page=100&page=${page}`)
        ).json();
        files.push(...batch);
        if (batch.length < 100) break;
      }
      return files;
    },
    deletePackageFile: (pkgId, fileId) =>
      req("DELETE", `packages/${pkgId}/package_files/${fileId}`, { allow: [404] }).then(() => {}),
    async upsertRelease({ tagName, name, description, assetLinks }) {
      const et = enc(tagName);
      if (
        (
          await req("POST", "releases", {
            jsonBody: { tag_name: tagName, name, description, assets: { links: assetLinks } },
            allow: [409],
          })
        ).ok
      )
        return { action: "created" };
      await req("PUT", `releases/${et}`, { jsonBody: { name, description } });
      const cur = await req("GET", `releases/${et}/assets/links`, { allow: [404] });
      const existing = new Set((cur.ok ? cur.json() : []).map((l) => l.name));
      for (const link of assetLinks)
        if (!existing.has(link.name))
          await req("POST", `releases/${et}/assets/links`, { jsonBody: link, allow: [409] });
      return { action: "updated" };
    },
  };
}

export async function runWithConcurrency(items, concurrency, worker) {
  if (!items.length) return;
  let [idx, firstErr] = [0, undefined];
  const n = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (firstErr === undefined && idx < items.length) {
        const cur = idx++;
        try {
          await worker(items[cur], cur);
        } catch (e) {
          firstErr ??= e;
        }
      }
    }),
  );
  if (firstErr !== undefined) throw firstErr;
}

export async function verifyDirectoryChecksums(
  dir,
  { ignoreFiles = new Set(["builder-debug.yml"]) } = {},
) {
  const entries = await FS.promises.readdir(dir, { withFileTypes: true });
  const checksumFiles = entries
    .filter((e) => e.isFile() && /^SHA256SUMS.*\.txt$/i.test(e.name))
    .map((e) => e.name)
    .toSorted((a, b) => a.localeCompare(b));
  let [verified, skipped] = [0, []];
  for (const cf of checksumFiles) {
    const text = (await FS.promises.readFile(Path.join(dir, cf), "utf8")).replace(/^\uFEFF/, "");
    for (const raw of text.split(/\r?\n/)) {
      const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(raw.trim());
      if (!m) continue;
      const [expected, fileName] = [m[1].toLowerCase(), m[2].trim().replace(/^\.\//, "")];
      if (ignoreFiles.has(fileName)) {
        skipped.push(fileName);
        continue;
      }
      if (!fileName || /[/\\]/.test(fileName) || fileName === "." || fileName === "..")
        throw new Error(`Invalid file name "${fileName}" in ${cf}.`);
      const target = Path.join(dir, fileName);
      if (!FS.existsSync(target))
        throw new Error(`Checksum verification failed (${cf}): missing "${fileName}".`);
      const actual = await RC.sha256FileStream(target);
      if (actual !== expected)
        throw new Error(
          `Checksum verification failed (${cf}) for "${fileName}": ${actual} != ${expected}.`,
        );
      verified += 1;
    }
  }
  return { checksumFiles, verified, skipped };
}

class NonRetryableError extends Error {}
const ghStatusErr = (status, body, what, token, Err = Error) =>
  status === 403 && /rate limit/i.test(body)
    ? new Err(`GitHub rate limit (403) for ${what}. Set GH_TOKEN or GITHUB_TOKEN.`)
    : status === 404
      ? new Err(`GitHub not found (404) for ${what}.${token ? "" : " Set GH_TOKEN if private."}`)
      : new Err(`GitHub request failed (${status}) for ${what}: ${body}`);

async function downloadAssetWithRetry(o) {
  const attempts = Math.max(1, Math.floor(o.maxAttempts) || 1);
  const part = `${o.destPath}.part`;
  await FS.promises.rm(part, { force: true });
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const existing =
        i > 1
          ? await FS.promises.stat(part).then(
              (s) => s.size,
              () => 0,
            )
          : 0;
      const headers = existing > 0 ? { ...o.headers, Range: `bytes=${existing}-` } : o.headers;
      const res = await o.fetchFn(o.url, { headers, redirect: "follow" });
      if ((res.status === 429 || res.status >= 500) && i < attempts) {
        await o.sleepFn(o.retryBaseDelayMs * 2 ** (i - 1));
        continue;
      }
      if (res.status === 416 && existing > 0) {
        if (typeof o.expectedSize === "number" && existing === o.expectedSize) {
          await FS.promises.rename(part, o.destPath);
          return;
        }
        await FS.promises.rm(part, { force: true });
        if (i < attempts) {
          await o.sleepFn(o.retryBaseDelayMs * 2 ** (i - 1));
          continue;
        }
      }
      if (!res.ok)
        throw ghStatusErr(
          res.status,
          await res.text(),
          `${o.assetName} in ${o.repo}@${o.tag}`,
          o.token,
          NonRetryableError,
        );
      const append = existing > 0 && res.status === 206;
      if (res.body) {
        const fh = await FS.promises.open(part, append ? "a" : "w");
        try {
          for await (const chunk of res.body) await fh.write(chunk);
        } finally {
          await fh.close();
        }
      } else
        await (append ? FS.promises.appendFile : FS.promises.writeFile)(
          part,
          Buffer.from(await res.arrayBuffer()),
        );
      if (typeof o.expectedSize === "number" && o.expectedSize >= 0) {
        const sz = (await FS.promises.stat(part)).size;
        if (sz > o.expectedSize) {
          await FS.promises.rm(part, { force: true });
          throw new Error(
            `Asset ${o.assetName} exceeded expected size (${sz} > ${o.expectedSize}).`,
          );
        }
        if (sz < o.expectedSize)
          throw new Error(`Incomplete download for ${o.assetName} (${sz}/${o.expectedSize}).`);
      }
      await FS.promises.rename(part, o.destPath);
      return;
    } catch (e) {
      if (e instanceof NonRetryableError || i >= attempts) {
        await FS.promises.rm(part, { force: true });
        throw e;
      }
      lastErr = e;
      await o.sleepFn(o.retryBaseDelayMs * 2 ** (i - 1));
    }
  }
  await FS.promises.rm(part, { force: true });
  throw lastErr;
}

export async function downloadGitHubReleaseAssets(o) {
  const [fetchFn, sleepFn] = [
    o.fetchFn ?? fetch,
    o.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
  ];
  const [maxAttempts, retryBaseDelayMs] = [o.maxAttempts ?? 5, o.retryBaseDelayMs ?? 500];
  const token =
    o.token?.trim() ||
    RC.resolveGithubToken(o.env ?? Proc.env, o.resolveGhToken ?? readGhAuthTokenFromCli) ||
    "";
  const baseHdr = {
    "User-Agent": "t3code-sap-ade-publisher",
    ...(token && { Authorization: `Bearer ${token}` }),
  };
  const apiUrl = `https://api.github.com/repos/${o.repo}/releases/tags/${enc(o.tag)}`;
  const res = await RC.fetchWithRetry(
    fetchFn,
    apiUrl,
    { headers: { ...baseHdr, Accept: "application/vnd.github+json" }, redirect: "follow" },
    { maxAttempts, retryBaseDelayMs, sleepFn },
  );
  if (!res.ok) throw ghStatusErr(res.status, await res.text(), `${o.repo}@${o.tag}`, token);
  const rel = await res.json();
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  if (!assets.length) throw new Error(`GitHub release ${o.repo}@${o.tag} has no assets.`);
  const binHdr = { ...baseHdr, Accept: "application/octet-stream" };
  for (const asset of assets) {
    const url = token ? asset.url : asset.browser_download_url || asset.url;
    if (!url) throw new Error(`GitHub asset ${asset.name ?? "(unknown)"} missing download URL.`);
    const expectedSize = typeof asset.size === "number" ? asset.size : undefined;
    await downloadAssetWithRetry({
      fetchFn,
      url,
      headers: binHdr,
      destPath: Path.join(o.targetDir, asset.name),
      assetName: asset.name,
      repo: o.repo,
      tag: o.tag,
      token,
      expectedSize,
      maxAttempts,
      retryBaseDelayMs,
      sleepFn,
    });
  }
}

export async function publishArtifacts(o) {
  const {
    dir,
    archiveVersion,
    channel,
    updateFeed,
    packageName,
    client,
    releaseNotes,
    releaseTag,
  } = o;
  const createGitLabRelease = o.createGitLabRelease ?? false;
  const apiUrl = o.apiUrl ?? DEFAULT_GITLAB_API_URL;
  const projectId = o.projectId ?? DEFAULT_GITLAB_PROJECT_ID;
  const concurrency = o.concurrency ?? DEFAULT_UPLOAD_CONCURRENCY;
  const dryRun = o.dryRun ?? false;
  const log = o.log ?? ((m) => Proc.stderr.write(`${m}\n`));
  const dirEntries = await FS.promises.readdir(dir, { withFileTypes: true });
  const files = dirEntries
    .filter((e) => e.isFile())
    .map((e) => ({ name: e.name, path: Path.join(dir, e.name) }))
    .toSorted(byName);
  if (!files.length) throw new Error(`No files found in ${dir}.`);
  const cs = await verifyDirectoryChecksums(dir);
  if (cs.verified > 0) log(`Verified SHA256 for ${cs.verified} artifact(s)`);
  const staging = await FS.promises.mkdtemp(Path.join(OS.tmpdir(), "sap-ade-manifest-stage-"));
  try {
    const [normTag, manifestContents, effective] = [normalizeReleaseTag(releaseTag), {}, []];
    for (const f of files) {
      if (FEED_MANIFESTS.has(f.name)) {
        const raw = await FS.promises.readFile(f.path, "utf8");
        const ver = resolveBuildVersionFromRef(releaseTag ?? archiveVersion);
        const enriched =
          releaseNotes || normTag
            ? injectReleaseNotesIntoManifest(raw, {
                version: ver,
                releaseTag: normTag,
                releaseNotes,
              })
            : raw;
        manifestContents[f.name] = enriched;
        if (enriched !== raw) {
          const sp = Path.join(staging, f.name);
          await FS.promises.writeFile(sp, enriched, "utf8");
          effective.push({ name: f.name, path: sp });
          continue;
        }
      }
      effective.push(f);
    }
    const { manifests, binaries, archiveOnly, feedUploadOrder } = classifyFeedArtifacts(effective);
    const [sBins, sMans] = [binaries.toSorted(byName), manifests.toSorted(byName)];
    const [uploadedArchive, uploadedFeed] = [[], []];
    let [prunedFeedFileIds, gitlabReleaseAction] = [[], null];
    const upload = async (ver, list, rec) => {
      await runWithConcurrency(list, concurrency, async (f) => {
        log(`${dryRun ? "[dry-run] " : ""}Uploading ${f.name} -> ${packageName}/${ver}`);
        if (!dryRun) await client.uploadGenericFile(packageName, ver, f.name, f.path);
      });
      rec.push(...list.map((f) => f.name));
    };
    await upload(archiveVersion, [...sBins, ...archiveOnly.toSorted(byName)], uploadedArchive);
    await upload(archiveVersion, sMans, uploadedArchive);
    if (updateFeed && feedUploadOrder.length) {
      await upload(channel, sBins, uploadedFeed);
      await upload(channel, sMans, uploadedFeed);
      if (!dryRun) {
        const pkgId = await client.findPackageId(packageName, channel);
        if (pkgId !== null) {
          const existingFiles = await client.listPackageFiles(pkgId);
          prunedFeedFileIds = computeStaleFeedFileIds({
            existingFiles,
            uploadedManifestContents: manifestContents,
            uploadedFileNames: new Set(uploadedFeed),
          });
          for (const id of prunedFeedFileIds) {
            log(`Pruning stale file id=${id} from ${packageName}/${channel}`);
            await client.deletePackageFile(pkgId, id);
          }
        }
      }
    }
    if (createGitLabRelease && releaseTag && typeof client.upsertRelease === "function") {
      const assetLinks = buildReleaseAssetLinks({
        apiUrl,
        projectId,
        packageName,
        archiveVersion,
        files: effective,
      });
      const sv = resolveBuildVersionFromRef(releaseTag);
      const name = sv ? `SAP ADE v${sv} (${releaseTag})` : releaseTag;
      const description =
        releaseNotes?.trim() || `Unofficial internal SAP ADE fork release \`${releaseTag}\`.`;
      log(
        `${dryRun ? "[dry-run] " : ""}Upserting GitLab Release ${releaseTag} (${assetLinks.length} links)`,
      );
      const res = dryRun
        ? { action: "dry-run" }
        : await client.upsertRelease({ tagName: releaseTag, name, description, assetLinks });
      gitlabReleaseAction = res?.action ?? "updated";
    }
    const base = { dryRun, packageName, archiveVersion, channel: updateFeed ? channel : null };
    const flags = {
      releaseNotesInjected: Boolean(releaseNotes?.trim()),
      releaseTagInjected: Boolean(normTag),
    };
    return {
      ...base,
      ...flags,
      gitlabReleaseAction,
      uploadedArchive,
      uploadedFeed,
      prunedFeedFileIds,
    };
  } finally {
    await FS.promises.rm(staging, { recursive: true, force: true });
  }
}

async function main() {
  const c = parseArgs(Proc.argv.slice(2));
  if (c.help) {
    Proc.stdout.write(`${HELP}\n`);
    return;
  }
  if (c.printBuildVersion !== undefined) {
    const v = resolveBuildVersionFromRef(c.printBuildVersion);
    RC.failIf(!v, `Cannot extract SemVer from "${c.printBuildVersion}".`);
    Proc.stdout.write(`${v}\n`);
    return;
  }
  RC.failIf(!c.dir && !c.fromGitHubRelease, "Provide --dir or --from-github-release.");
  RC.failIf(Boolean(c.dir && c.fromGitHubRelease), "--dir and --from-github-release conflict.");
  const releaseTag =
    c.releaseTag ?? c.fromGitHubRelease ?? (Proc.env.CI_COMMIT_TAG?.trim() || undefined);
  const archiveVersion = sanitizeArchiveVersion(
    c.archiveVersion ?? releaseTag ?? Proc.env.CI_COMMIT_SHORT_SHA ?? "",
  );
  const autoNotes = defaultReleaseNotesPath(releaseTag ?? archiveVersion ?? "");
  const notesFile =
    c.releaseNotesPath ?? (autoNotes && FS.existsSync(autoNotes) ? autoNotes : undefined);
  const releaseNotes = notesFile ? await FS.promises.readFile(notesFile, "utf8") : undefined;
  let [tmp, sourceDir] = [undefined, c.dir];
  try {
    if (c.fromGitHubRelease) {
      tmp = await FS.promises.mkdtemp(Path.join(OS.tmpdir(), "sap-ade-gh-release-"));
      sourceDir = tmp;
      Proc.stderr.write(`Downloading assets for ${c.githubRepo}@${c.fromGitHubRelease}...\n`);
      await downloadGitHubReleaseAssets({
        repo: c.githubRepo,
        tag: c.fromGitHubRelease,
        targetDir: tmp,
      });
    }
    const client = createGitLabClient({
      apiUrl: c.gitlabApiUrl,
      projectId: c.projectId,
      auth: resolveGitLabAuth(),
    });
    const report = await publishArtifacts({
      dir: sourceDir,
      archiveVersion,
      channel: c.channel,
      updateFeed: c.updateFeed,
      packageName: c.packageName,
      client,
      releaseNotes,
      releaseTag,
      createGitLabRelease: c.createGitLabRelease && Boolean(releaseTag),
      apiUrl: c.gitlabApiUrl,
      projectId: c.projectId,
      dryRun: c.dryRun,
    });
    const feedUrl = `${c.gitlabApiUrl}/projects/${enc(c.projectId)}/packages/generic/${enc(c.packageName)}/${enc(c.channel)}`;
    const tail = report.channel
      ? ` and ${report.uploadedFeed.length} feed file(s) to ${feedUrl}.\n`
      : ".\n";
    const summary = `Published ${report.uploadedArchive.length} archive file(s) to ${c.packageName}/${archiveVersion}${tail}`;
    Proc.stdout.write(c.json ? `${JSON.stringify({ ...report, feedUrl }, null, 2)}\n` : summary);
  } finally {
    if (tmp) await FS.promises.rm(tmp, { recursive: true, force: true });
  }
}

if (RC.isEntrypoint(import.meta.url)) {
  main().catch((e) => {
    Proc.stderr.write(`${RC.errMsg(e)}\n`);
    Proc.exit(e instanceof UsageError ? 2 : 1);
  });
}
