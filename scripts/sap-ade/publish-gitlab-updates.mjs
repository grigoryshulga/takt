#!/usr/bin/env node
// Publishes SAP ADE desktop release artifacts to GitLab Generic Package Registry
// (both a versioned archive package and the rolling `latest` electron-updater feed),
// injects release notes into latest*.yml, upserts GitLab Releases, and resolves SemVer build versions.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));

export const DEFAULT_GITLAB_API_URL = "https://gl.sdvor.com/api/v4";
export const DEFAULT_GITLAB_PROJECT_ID = "3991";
// Keep the generic package name `t3code-sap-ade` so installed <= v0.12.1 clients auto-update seamlessly to Takt v0.13.0+.
export const DEFAULT_PACKAGE_NAME = "t3code-sap-ade";
export const DEFAULT_FEED_CHANNEL = "latest";
export const DEFAULT_GITHUB_REPO = "grigoryshulga/takt";
export const DEFAULT_UPLOAD_CONCURRENCY = 4;

const FEED_MANIFEST_FILES = new Set([
  "latest.yml",
  "latest-linux.yml",
  "latest-linux-arm64.yml",
  "latest-mac.yml",
  "nightly.yml",
  "nightly-linux.yml",
  "nightly-linux-arm64.yml",
  "nightly-mac.yml",
]);

const FEED_BINARY_PATTERN = /\.(?:AppImage|deb|exe|zip)(?:\.blockmap)?$/i;
const RELEASE_ASSET_LINK_PATTERN = /\.(?:AppImage|deb|exe|dmg)$|^SHA256SUMS/i;

const PLATFORM_PRUNE_PATTERNS = {
  "latest.yml": /\.exe(?:\.blockmap)?$/i,
  "nightly.yml": /\.exe(?:\.blockmap)?$/i,
  "latest-linux.yml": /(?:-x64|-amd64)\.(?:AppImage|deb)(?:\.blockmap)?$/i,
  "nightly-linux.yml": /(?:-x64|-amd64)\.(?:AppImage|deb)(?:\.blockmap)?$/i,
  "latest-linux-arm64.yml": /-arm64\.(?:AppImage|deb)(?:\.blockmap)?$/i,
  "nightly-linux-arm64.yml": /-arm64\.(?:AppImage|deb)(?:\.blockmap)?$/i,
  "latest-mac.yml": /\.zip(?:\.blockmap)?$/i,
  "nightly-mac.yml": /\.zip(?:\.blockmap)?$/i,
};

export class UsageError extends Error {}

const HELP_TEXT = `Publish SAP ADE desktop artifacts to GitLab Generic Package Registry.

Usage:
  node scripts/sap-ade/publish-gitlab-updates.mjs --print-build-version <tag>
  node scripts/sap-ade/publish-gitlab-updates.mjs --dir <path> --archive-version <ver> [options]
  node scripts/sap-ade/publish-gitlab-updates.mjs --from-github-release <tag> [options]

Options:
  --print-build-version <ref>   Print clean SemVer (X.Y.Z) for electron-builder and exit.
  --dir <path>                  Directory containing release artifacts to upload.
  --from-github-release <tag>   Download release assets from GitHub before uploading to GitLab.
  --github-repo <owner/repo>    GitHub repo for --from-github-release (default: ${DEFAULT_GITHUB_REPO}).
  --archive-version <ver>       Versioned GPR package version (default: release tag or commit SHA).
  --release-tag <tag>           GitLab git tag for creating/updating a GitLab Release.
  --release-notes <path>        Markdown release notes injected into latest*.yml and GitLab Release.
                                Auto-detected from docs/sap-ade/releases/<semver>.md when omitted.
  --no-gitlab-release           Skip creating/updating the GitLab Release entry.
  --channel <name>              Rolling feed package version in GPR (default: ${DEFAULT_FEED_CHANNEL}).
  --no-feed                     Upload only to --archive-version; do not update the rolling feed.
  --gitlab-api-url <url>        GitLab API v4 base URL (default: $CI_API_V4_URL or ${DEFAULT_GITLAB_API_URL}).
  --project-id <id>             GitLab project ID (default: $CI_PROJECT_ID or ${DEFAULT_GITLAB_PROJECT_ID}).
  --package-name <name>         Generic package name (default: ${DEFAULT_PACKAGE_NAME}).
  --dry-run                     Print the upload/prune plan without calling GitLab write APIs.
  --json                        Emit JSON report to stdout.
  --help, -h                    Show this help.

Auth:
  GitLab: uses SAP_ADE_GITLAB_TOKEN / GITLAB_TOKEN / PRIVATE_TOKEN, falls back to CI_JOB_TOKEN, then \`glab api\`.
  GitHub: uses GH_TOKEN / GITHUB_TOKEN (or \`gh auth token\`) via REST API, or tokenless public REST API (\`browser_download_url\`).`;

// Stable tags strip fork suffixes (e.g. sap-ade-v0.5.0-t3.0.1.14 -> 0.5.0) so electron-updater
// does not reject them as prereleases when allowPrerelease is false.
export function resolveBuildVersionFromRef(rawRef) {
  const ref = String(rawRef ?? "")
    .trim()
    .replace(/^refs\/tags\//, "");
  const nightly = /^(?:sap-ade-)?v?(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)(?:[-+].*)?$/.exec(ref);
  if (nightly?.[1]) return nightly[1];
  const stable = /^(?:sap-ade-)?v?(\d+\.\d+\.\d+)(?:[-+].*)?$/.exec(ref);
  if (stable?.[1]) return stable[1];
  return null;
}

export function sanitizeArchiveVersion(rawVersion) {
  const cleaned = String(rawVersion ?? "")
    .trim()
    .replace(/^refs\/tags\//, "")
    .replaceAll("+", "-")
    .replace(/[^A-Za-z0-9._-]/g, "-");
  if (!cleaned) {
    throw new UsageError("Archive version cannot be empty.");
  }
  return cleaned;
}

export function defaultReleaseNotesPath(tagOrVersion, repoRoot = REPO_ROOT) {
  const semver = resolveBuildVersionFromRef(tagOrVersion);
  if (!semver) return null;
  return NodePath.join(repoRoot, "docs", "sap-ade", "releases", `${semver}.md`);
}

function extractManifestVersion(yamlText) {
  const match = /^version:\s*["']?([^"'\s\r\n]+)["']?/m.exec(String(yamlText));
  return match?.[1] ?? null;
}

export function normalizeReleaseTag(rawTag) {
  const cleaned = String(rawTag ?? "")
    .trim()
    .replace(/^refs\/tags\//, "");
  if (
    !cleaned ||
    cleaned === "." ||
    /[\s\\?#\u0000-\u001f\u007f]/.test(cleaned) ||
    cleaned.includes("..") ||
    cleaned.startsWith("/")
  ) {
    return null;
  }
  return cleaned;
}

// Strips existing releaseTag/releaseName/releaseNotes blocks before injecting fresh YAML fields so
// electron-updater GenericProvider exposes structured patch notes and exact release tags to DesktopUpdates.
export function injectReleaseNotesIntoManifest(yamlText, { version, releaseTag, releaseNotes }) {
  const notes = String(releaseNotes ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
  const normalizedTag = normalizeReleaseTag(releaseTag);
  if (!notes && !normalizedTag) return String(yamlText);

  const lines = String(yamlText).replace(/\r\n/g, "\n").split("\n");
  const kept = [];
  let skippingBlock = false;
  const stripPattern = notes ? /^(?:releaseTag|releaseName|releaseNotes):/ : /^releaseTag:/;

  for (const line of lines) {
    if (skippingBlock) {
      if (line === "" || /^[ \t]/.test(line)) {
        continue;
      }
      skippingBlock = false;
    }
    if (stripPattern.test(line)) {
      skippingBlock = true;
      continue;
    }
    kept.push(line);
  }

  while (kept.length > 0 && kept.at(-1) === "") {
    kept.pop();
  }

  if (!notes) {
    const escapedTag = normalizedTag.replaceAll("'", "''");
    const tagLine = `releaseTag: '${escapedTag}'`;
    const insertIndex = kept.findIndex((line) => /^(?:releaseName|releaseNotes):/.test(line));
    if (insertIndex >= 0) {
      kept.splice(insertIndex, 0, tagLine);
    } else {
      kept.push(tagLine);
    }
    kept.push("");
    return kept.join("\n");
  }

  if (normalizedTag) {
    const escapedTag = normalizedTag.replaceAll("'", "''");
    kept.push(`releaseTag: '${escapedTag}'`);
  }
  const resolvedVersion = version ?? extractManifestVersion(yamlText);
  if (resolvedVersion) {
    const escapedName = `v${resolvedVersion}`.replaceAll("'", "''");
    kept.push(`releaseName: '${escapedName}'`);
  }
  kept.push("releaseNotes: |-");
  for (const noteLine of notes.split("\n")) {
    kept.push(noteLine === "" ? "" : `  ${noteLine}`);
  }
  kept.push("");
  return kept.join("\n");
}

export function parseManifestReferencedFiles(yamlText) {
  const referenced = new Set();
  for (const rawLine of String(yamlText).split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^(?:-\s*url|path):\s*(.+)$/.exec(line);
    if (!match?.[1]) continue;
    const rawValue = match[1].trim();
    const unquoted =
      (rawValue.startsWith("'") && rawValue.endsWith("'")) ||
      (rawValue.startsWith('"') && rawValue.endsWith('"'))
        ? rawValue.slice(1, -1)
        : rawValue;
    if (unquoted) {
      referenced.add(unquoted);
      referenced.add(`${unquoted}.blockmap`);
    }
  }
  return referenced;
}

export function classifyFeedArtifacts(entries) {
  const manifests = [];
  const binaries = [];
  const archiveOnly = [];

  for (const entry of entries) {
    if (FEED_MANIFEST_FILES.has(entry.name)) {
      manifests.push(entry);
    } else if (FEED_BINARY_PATTERN.test(entry.name)) {
      binaries.push(entry);
    } else {
      archiveOnly.push(entry);
    }
  }

  // Upload binaries and blockmaps BEFORE manifests so clients never fetch a
  // manifest pointing to a binary that is not yet available.
  const feedUploadOrder = [
    ...binaries.toSorted((a, b) => a.name.localeCompare(b.name)),
    ...manifests.toSorted((a, b) => a.name.localeCompare(b.name)),
  ];

  return { manifests, binaries, archiveOnly, feedUploadOrder };
}

export function computeStaleFeedFileIds({
  existingFiles,
  uploadedManifestContents,
  uploadedFileNames,
}) {
  const byName = new Map();
  for (const file of existingFiles) {
    const list = byName.get(file.file_name) ?? [];
    list.push(file);
    byName.set(file.file_name, list);
  }

  const deleteIds = new Set();

  for (const name of uploadedFileNames) {
    const copies = (byName.get(name) ?? []).toSorted((a, b) => a.id - b.id);
    for (const duplicate of copies.slice(0, -1)) {
      deleteIds.add(duplicate.id);
    }
  }

  for (const [manifestName, yamlText] of Object.entries(uploadedManifestContents)) {
    const platformPattern = PLATFORM_PRUNE_PATTERNS[manifestName];
    if (!platformPattern) continue;
    const referenced = parseManifestReferencedFiles(yamlText);
    for (const file of existingFiles) {
      if (deleteIds.has(file.id)) continue;
      if (!platformPattern.test(file.file_name)) continue;
      if (!referenced.has(file.file_name)) {
        deleteIds.add(file.id);
      }
    }
  }

  return [...deleteIds].toSorted((a, b) => a - b);
}

export function buildReleaseAssetLinks({ apiUrl, projectId, packageName, archiveVersion, files }) {
  const baseUrl = `${apiUrl.replace(/\/+$/, "")}/projects/${encodeURIComponent(projectId)}/packages/generic/${encodeURIComponent(packageName)}/${encodeURIComponent(archiveVersion)}`;
  return files
    .filter((file) => RELEASE_ASSET_LINK_PATTERN.test(file.name))
    .map((file) => ({
      name: file.name,
      url: `${baseUrl}/${encodeURIComponent(file.name)}`,
      link_type: file.name.startsWith("SHA256SUMS") ? "other" : "package",
    }));
}

export function parseArgs(argv, env = NodeProcess.env) {
  const config = {
    help: false,
    json: false,
    dryRun: false,
    updateFeed: true,
    createGitLabRelease: true,
    printBuildVersion: undefined,
    dir: undefined,
    fromGitHubRelease: undefined,
    githubRepo: env.SAP_ADE_GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO,
    archiveVersion: undefined,
    releaseTag: undefined,
    releaseNotesPath: undefined,
    channel: DEFAULT_FEED_CHANNEL,
    gitlabApiUrl: (env.CI_API_V4_URL?.trim() || DEFAULT_GITLAB_API_URL).replace(/\/+$/, ""),
    projectId: env.CI_PROJECT_ID?.trim() || DEFAULT_GITLAB_PROJECT_ID,
    packageName: env.SAP_ADE_GITLAB_PACKAGE_NAME?.trim() || DEFAULT_PACKAGE_NAME,
  };

  const valueOptions = new Set([
    "--print-build-version",
    "--dir",
    "--from-github-release",
    "--github-repo",
    "--archive-version",
    "--release-tag",
    "--release-notes",
    "--channel",
    "--gitlab-api-url",
    "--project-id",
    "--package-name",
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      config.help = true;
      continue;
    }
    if (token === "--json") {
      config.json = true;
      continue;
    }
    if (token === "--dry-run") {
      config.dryRun = true;
      continue;
    }
    if (token === "--no-feed") {
      config.updateFeed = false;
      continue;
    }
    if (token === "--no-gitlab-release") {
      config.createGitLabRelease = false;
      continue;
    }
    if (!valueOptions.has(token)) {
      throw new UsageError(`Unknown option "${token}".`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new UsageError(`${token} requires a value.`);
    }
    index += 1;
    if (token === "--print-build-version") config.printBuildVersion = value;
    else if (token === "--dir") config.dir = NodePath.resolve(value);
    else if (token === "--from-github-release") config.fromGitHubRelease = value;
    else if (token === "--github-repo") config.githubRepo = value;
    else if (token === "--archive-version") config.archiveVersion = value;
    else if (token === "--release-tag") config.releaseTag = value;
    else if (token === "--release-notes") config.releaseNotesPath = NodePath.resolve(value);
    else if (token === "--channel") config.channel = value;
    else if (token === "--gitlab-api-url") config.gitlabApiUrl = value.replace(/\/+$/, "");
    else if (token === "--project-id") config.projectId = value;
    else if (token === "--package-name") config.packageName = value;
  }

  return config;
}

export function resolveGitLabAuth(env = NodeProcess.env) {
  const privateToken =
    env.SAP_ADE_GITLAB_TOKEN?.trim() || env.GITLAB_TOKEN?.trim() || env.PRIVATE_TOKEN?.trim();
  if (privateToken) {
    return { mode: "fetch", headerName: "PRIVATE-TOKEN", token: privateToken };
  }
  if (env.CI_JOB_TOKEN?.trim()) {
    return { mode: "fetch", headerName: "JOB-TOKEN", token: env.CI_JOB_TOKEN.trim() };
  }
  return { mode: "glab" };
}

function createGitLabClient({ apiUrl, projectId, auth }) {
  const encodedProject = encodeURIComponent(projectId);

  if (auth.mode === "fetch") {
    const authHeaders = { [auth.headerName]: auth.token };

    return {
      async uploadGenericFile(packageName, version, fileName, filePath) {
        const url = `${apiUrl}/projects/${encodedProject}/packages/generic/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}/${encodeURIComponent(fileName)}`;
        const body = await NodeFS.promises.readFile(filePath);
        const response = await fetch(url, {
          method: "PUT",
          headers: authHeaders,
          body,
        });
        if (!response.ok) {
          throw new Error(
            `GitLab upload failed (${response.status}) for ${packageName}/${version}/${fileName}: ${await response.text()}`,
          );
        }
      },
      async findPackageId(packageName, version) {
        const url = `${apiUrl}/projects/${encodedProject}/packages?package_type=generic&package_name=${encodeURIComponent(packageName)}&package_version=${encodeURIComponent(version)}&per_page=20`;
        const response = await fetch(url, { headers: authHeaders });
        if (!response.ok) {
          throw new Error(
            `GitLab package lookup failed (${response.status}): ${await response.text()}`,
          );
        }
        const packages = await response.json();
        const match = packages.find(
          (pkg) =>
            pkg.name === packageName &&
            pkg.version === version &&
            pkg.status !== "pending_destruction",
        );
        return match?.id ?? null;
      },
      async listPackageFiles(packageId) {
        const files = [];
        for (let page = 1; page <= 20; page += 1) {
          const url = `${apiUrl}/projects/${encodedProject}/packages/${packageId}/package_files?per_page=100&page=${page}`;
          const response = await fetch(url, { headers: authHeaders });
          if (!response.ok) {
            throw new Error(
              `GitLab package_files lookup failed (${response.status}): ${await response.text()}`,
            );
          }
          const batch = await response.json();
          files.push(...batch);
          if (batch.length < 100) break;
        }
        return files;
      },
      async deletePackageFile(packageId, fileId) {
        const url = `${apiUrl}/projects/${encodedProject}/packages/${packageId}/package_files/${fileId}`;
        const response = await fetch(url, { method: "DELETE", headers: authHeaders });
        if (!response.ok && response.status !== 404) {
          throw new Error(
            `GitLab delete package_file ${fileId} failed (${response.status}): ${await response.text()}`,
          );
        }
      },
      async upsertRelease({ tagName, name, description, assetLinks }) {
        const encodedTag = encodeURIComponent(tagName);
        const createUrl = `${apiUrl}/projects/${encodedProject}/releases`;
        const createRes = await fetch(createUrl, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            tag_name: tagName,
            name,
            description,
            assets: { links: assetLinks },
          }),
        });
        if (createRes.ok) return { action: "created" };
        if (createRes.status !== 409) {
          throw new Error(
            `GitLab create release failed (${createRes.status}) for ${tagName}: ${await createRes.text()}`,
          );
        }

        const updateUrl = `${apiUrl}/projects/${encodedProject}/releases/${encodedTag}`;
        const updateRes = await fetch(updateUrl, {
          method: "PUT",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ name, description }),
        });
        if (!updateRes.ok) {
          throw new Error(
            `GitLab update release failed (${updateRes.status}) for ${tagName}: ${await updateRes.text()}`,
          );
        }

        const linksUrl = `${apiUrl}/projects/${encodedProject}/releases/${encodedTag}/assets/links`;
        const existingRes = await fetch(linksUrl, { headers: authHeaders });
        const existingLinks = existingRes.ok ? await existingRes.json() : [];
        const existingNames = new Set(existingLinks.map((link) => link.name));
        for (const link of assetLinks) {
          if (existingNames.has(link.name)) continue;
          const addRes = await fetch(linksUrl, {
            method: "POST",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: JSON.stringify(link),
          });
          if (!addRes.ok && addRes.status !== 409) {
            throw new Error(
              `GitLab add release asset link ${link.name} failed (${addRes.status}): ${await addRes.text()}`,
            );
          }
        }
        return { action: "updated" };
      },
    };
  }

  const host = new URL(apiUrl).host;
  const runGlab = (args, { input, allowStatus } = {}) => {
    const result = NodeChildProcess.spawnSync("glab", args, {
      encoding: "utf8",
      input,
      env: { ...NodeProcess.env, GITLAB_HOST: host },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error) {
      throw new Error(`Failed to run glab: ${result.error.message}`, { cause: result.error });
    }
    if (result.status !== 0 && !allowStatus?.includes(result.status)) {
      throw new Error(`glab exited with code ${result.status}: ${result.stderr || result.stdout}`);
    }
    return result;
  };

  return {
    async uploadGenericFile(packageName, version, fileName, filePath) {
      const endpoint = `projects/${encodedProject}/packages/generic/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}/${encodeURIComponent(fileName)}`;
      runGlab(["api", "-X", "PUT", "--input", filePath, endpoint]);
    },
    async findPackageId(packageName, version) {
      const endpoint = `projects/${encodedProject}/packages?package_type=generic&package_name=${encodeURIComponent(packageName)}&package_version=${encodeURIComponent(version)}&per_page=20`;
      const packages = JSON.parse(runGlab(["api", endpoint]).stdout);
      const match = packages.find(
        (pkg) =>
          pkg.name === packageName &&
          pkg.version === version &&
          pkg.status !== "pending_destruction",
      );
      return match?.id ?? null;
    },
    async listPackageFiles(packageId) {
      const files = [];
      for (let page = 1; page <= 20; page += 1) {
        const endpoint = `projects/${encodedProject}/packages/${packageId}/package_files?per_page=100&page=${page}`;
        const batch = JSON.parse(runGlab(["api", endpoint]).stdout);
        files.push(...batch);
        if (batch.length < 100) break;
      }
      return files;
    },
    async deletePackageFile(packageId, fileId) {
      const endpoint = `projects/${encodedProject}/packages/${packageId}/package_files/${fileId}`;
      runGlab(["api", "-X", "DELETE", endpoint]);
    },
    async upsertRelease({ tagName, name, description, assetLinks }) {
      const encodedTag = encodeURIComponent(tagName);
      const createPayload = JSON.stringify({
        tag_name: tagName,
        name,
        description,
        assets: { links: assetLinks },
      });
      const createRes = runGlab(
        [
          "api",
          "-X",
          "POST",
          "-H",
          "Content-Type: application/json",
          "--input",
          "-",
          `projects/${encodedProject}/releases`,
        ],
        { input: createPayload, allowStatus: [1] },
      );
      if (createRes.status === 0) return { action: "created" };
      if (!/409|already exists/i.test(`${createRes.stderr}\n${createRes.stdout}`)) {
        throw new Error(`glab create release failed: ${createRes.stderr || createRes.stdout}`);
      }

      runGlab(
        [
          "api",
          "-X",
          "PUT",
          "-H",
          "Content-Type: application/json",
          "--input",
          "-",
          `projects/${encodedProject}/releases/${encodedTag}`,
        ],
        { input: JSON.stringify({ name, description }) },
      );

      const linksEndpoint = `projects/${encodedProject}/releases/${encodedTag}/assets/links`;
      const existingLinks = JSON.parse(runGlab(["api", linksEndpoint]).stdout);
      const existingNames = new Set(existingLinks.map((link) => link.name));
      for (const link of assetLinks) {
        if (existingNames.has(link.name)) continue;
        runGlab(
          [
            "api",
            "-X",
            "POST",
            "-H",
            "Content-Type: application/json",
            "--input",
            "-",
            linksEndpoint,
          ],
          { input: JSON.stringify(link) },
        );
      }
      return { action: "updated" };
    },
  };
}

export async function runWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return;
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  let nextIndex = 0;
  let firstError;

  const runWorker = async () => {
    while (firstError === undefined) {
      const current = nextIndex;
      if (current >= items.length) return;
      nextIndex += 1;
      try {
        await worker(items[current], current);
      } catch (error) {
        if (firstError === undefined) firstError = error;
      }
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  if (firstError !== undefined) {
    throw firstError;
  }
}

export function readGhAuthTokenFromCli(env = NodeProcess.env) {
  try {
    const result = NodeChildProcess.spawnSync("gh", ["auth", "token"], {
      encoding: "utf8",
      env,
      timeout: 5000,
    });
    if (result.error || result.status !== 0) return null;
    const token = result.stdout?.trim();
    return token || null;
  } catch {
    return null;
  }
}

async function fetchWithRetry(fetchFn, url, init, { maxAttempts, retryBaseDelayMs, sleepFn }) {
  const attempts = Math.max(1, Math.floor(maxAttempts) || 1);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchFn(url, init);
      if ((response.status === 429 || response.status >= 500) && attempt < attempts) {
        await sleepFn(retryBaseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      if (attempt >= attempts) {
        throw lastError;
      }
      await sleepFn(retryBaseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

const DEFAULT_CHECKSUM_IGNORE_FILES = new Set(["builder-debug.yml"]);

async function sha256File(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(filePath), hash);
  return hash.digest("hex");
}

export async function verifyDirectoryChecksums(
  dir,
  { ignoreFiles = DEFAULT_CHECKSUM_IGNORE_FILES } = {},
) {
  const entries = await NodeFS.promises.readdir(dir, { withFileTypes: true });
  const checksumFiles = entries
    .filter((entry) => entry.isFile() && /^SHA256SUMS.*\.txt$/i.test(entry.name))
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b));

  let verified = 0;
  const skipped = [];

  for (const checksumFile of checksumFiles) {
    const content = await NodeFS.promises.readFile(NodePath.join(dir, checksumFile), "utf8");
    const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
      if (!match) continue;
      const expected = match[1].toLowerCase();
      const fileName = match[2].trim().replace(/^\.\//, "");
      if (ignoreFiles.has(fileName)) {
        skipped.push(fileName);
        continue;
      }
      if (
        !fileName ||
        fileName.includes("/") ||
        fileName.includes("\\") ||
        fileName === "." ||
        fileName === ".."
      ) {
        throw new Error(`Invalid file name "${fileName}" in ${checksumFile}.`);
      }
      const targetPath = NodePath.join(dir, fileName);
      if (!NodeFS.existsSync(targetPath)) {
        throw new Error(
          `Checksum verification failed (${checksumFile}): missing file "${fileName}".`,
        );
      }
      const actual = await sha256File(targetPath);
      if (actual !== expected) {
        throw new Error(
          `Checksum verification failed (${checksumFile}) for "${fileName}": expected ${expected}, got ${actual}.`,
        );
      }
      verified += 1;
    }
  }

  return { checksumFiles, verified, skipped };
}

class NonRetryableDownloadError extends Error {}

async function downloadAssetWithRetry({
  fetchFn,
  url,
  headers,
  destPath,
  assetName,
  repo,
  tag,
  token,
  expectedSize,
  maxAttempts,
  retryBaseDelayMs,
  sleepFn,
}) {
  const attempts = Math.max(1, Math.floor(maxAttempts) || 1);
  const partPath = `${destPath}.part`;
  await NodeFS.promises.rm(partPath, { force: true });

  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      let existingBytes = 0;
      if (attempt > 1) {
        try {
          existingBytes = (await NodeFS.promises.stat(partPath)).size;
        } catch {
          existingBytes = 0;
        }
      }

      const reqHeaders =
        existingBytes > 0 ? { ...headers, Range: `bytes=${existingBytes}-` } : headers;
      const assetRes = await fetchFn(url, {
        headers: reqHeaders,
        redirect: "follow",
      });

      if ((assetRes.status === 429 || assetRes.status >= 500) && attempt < attempts) {
        await sleepFn(retryBaseDelayMs * 2 ** (attempt - 1));
        continue;
      }

      if (assetRes.status === 416 && existingBytes > 0) {
        if (typeof expectedSize === "number" && existingBytes === expectedSize) {
          await NodeFS.promises.rename(partPath, destPath);
          return;
        }
        await NodeFS.promises.rm(partPath, { force: true });
        if (attempt < attempts) {
          await sleepFn(retryBaseDelayMs * 2 ** (attempt - 1));
          continue;
        }
      }

      if (!assetRes.ok) {
        const body = await assetRes.text();
        if (assetRes.status === 403 && /rate limit/i.test(body)) {
          throw new NonRetryableDownloadError(
            `GitHub asset download rate limited (403) for ${assetName}. Set GH_TOKEN or GITHUB_TOKEN to raise the quota.`,
          );
        }
        if (assetRes.status === 404) {
          throw new NonRetryableDownloadError(
            `GitHub asset not found (404) for ${assetName} in ${repo}@${tag}.${token ? "" : " If the repository is private, set GH_TOKEN or GITHUB_TOKEN."}`,
          );
        }
        throw new NonRetryableDownloadError(
          `GitHub asset download failed (${assetRes.status}) for ${assetName}: ${body}`,
        );
      }

      const append = existingBytes > 0 && assetRes.status === 206;
      if (assetRes.body) {
        const fh = await NodeFS.promises.open(partPath, append ? "a" : "w");
        try {
          for await (const chunk of assetRes.body) {
            await fh.write(chunk);
          }
        } finally {
          await fh.close();
        }
      } else {
        const bytes = Buffer.from(await assetRes.arrayBuffer());
        if (append) {
          await NodeFS.promises.appendFile(partPath, bytes);
        } else {
          await NodeFS.promises.writeFile(partPath, bytes);
        }
      }

      if (typeof expectedSize === "number" && expectedSize >= 0) {
        const finalSize = (await NodeFS.promises.stat(partPath)).size;
        if (finalSize > expectedSize) {
          await NodeFS.promises.rm(partPath, { force: true });
          throw new Error(
            `Downloaded asset ${assetName} exceeded expected size (${finalSize} > ${expectedSize} bytes).`,
          );
        }
        if (finalSize < expectedSize) {
          throw new Error(
            `Incomplete download for ${assetName} (${finalSize}/${expectedSize} bytes).`,
          );
        }
      }

      await NodeFS.promises.rename(partPath, destPath);
      return;
    } catch (error) {
      if (error instanceof NonRetryableDownloadError) {
        await NodeFS.promises.rm(partPath, { force: true });
        throw error;
      }
      lastError = error;
      if (attempt >= attempts) {
        await NodeFS.promises.rm(partPath, { force: true });
        throw lastError;
      }
      await sleepFn(retryBaseDelayMs * 2 ** (attempt - 1));
    }
  }
  await NodeFS.promises.rm(partPath, { force: true });
  throw lastError;
}

export async function downloadGitHubReleaseAssets({
  repo,
  tag,
  targetDir,
  env = NodeProcess.env,
  token: explicitToken,
  fetchFn = fetch,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  resolveGhToken = readGhAuthTokenFromCli,
  maxAttempts = 5,
  retryBaseDelayMs = 500,
}) {
  const token =
    explicitToken?.trim() ||
    env.GH_TOKEN?.trim() ||
    env.GITHUB_TOKEN?.trim() ||
    resolveGhToken(env)?.trim() ||
    "";
  const baseHeaders = {
    "User-Agent": "t3code-sap-ade-publisher",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const retryOptions = { maxAttempts, retryBaseDelayMs, sleepFn };

  const releaseUrl = `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  const releaseRes = await fetchWithRetry(
    fetchFn,
    releaseUrl,
    {
      headers: {
        ...baseHeaders,
        Accept: "application/vnd.github+json",
      },
      redirect: "follow",
    },
    retryOptions,
  );
  if (!releaseRes.ok) {
    const body = await releaseRes.text();
    if (releaseRes.status === 403 && /rate limit/i.test(body)) {
      throw new Error(
        `GitHub API rate limit reached (403) for ${repo}@${tag}. Set GH_TOKEN or GITHUB_TOKEN to raise the quota.`,
      );
    }
    if (releaseRes.status === 404) {
      throw new Error(
        `GitHub release not found (404) for ${repo}@${tag}.${token ? "" : " If the repository is private, set GH_TOKEN or GITHUB_TOKEN."}`,
      );
    }
    throw new Error(
      `GitHub release lookup failed (${releaseRes.status}) for ${repo}@${tag}: ${body}`,
    );
  }

  const release = await releaseRes.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  if (assets.length === 0) {
    throw new Error(`GitHub release ${repo}@${tag} has no assets.`);
  }

  for (const asset of assets) {
    const downloadUrl = token ? asset.url : asset.browser_download_url || asset.url;
    if (!downloadUrl) {
      throw new Error(`GitHub asset ${asset.name ?? "(unknown)"} is missing a download URL.`);
    }
    await downloadAssetWithRetry({
      fetchFn,
      url: downloadUrl,
      headers: {
        ...baseHeaders,
        Accept: "application/octet-stream",
      },
      destPath: NodePath.join(targetDir, asset.name),
      assetName: asset.name,
      repo,
      tag,
      token,
      expectedSize: typeof asset.size === "number" ? asset.size : undefined,
      maxAttempts,
      retryBaseDelayMs,
      sleepFn,
    });
  }
}

export async function publishArtifacts({
  dir,
  archiveVersion,
  channel,
  updateFeed,
  packageName,
  client,
  releaseNotes,
  releaseTag,
  createGitLabRelease = false,
  apiUrl = DEFAULT_GITLAB_API_URL,
  projectId = DEFAULT_GITLAB_PROJECT_ID,
  concurrency = DEFAULT_UPLOAD_CONCURRENCY,
  dryRun = false,
  log = (message) => NodeProcess.stderr.write(`${message}\n`),
}) {
  const dirEntries = await NodeFS.promises.readdir(dir, { withFileTypes: true });
  const files = dirEntries
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, path: NodePath.join(dir, entry.name) }))
    .toSorted((a, b) => a.name.localeCompare(b.name));

  if (files.length === 0) {
    throw new Error(`No files found in ${dir}.`);
  }

  const checksumReport = await verifyDirectoryChecksums(dir);
  if (checksumReport.verified > 0) {
    log(
      `Verified SHA256 for ${checksumReport.verified} artifact(s) from ${checksumReport.checksumFiles.join(", ")}` +
        (checksumReport.skipped.length > 0
          ? ` (ignored legacy: ${checksumReport.skipped.join(", ")})`
          : ""),
    );
  }

  const stagingDir = await NodeFS.promises.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "sap-ade-manifest-stage-"),
  );
  try {
    const normalizedReleaseTag = normalizeReleaseTag(releaseTag);
    const manifestContents = {};
    const effectiveFiles = [];

    for (const file of files) {
      if (FEED_MANIFEST_FILES.has(file.name)) {
        const rawYaml = await NodeFS.promises.readFile(file.path, "utf8");
        const enrichedYaml =
          releaseNotes || normalizedReleaseTag
            ? injectReleaseNotesIntoManifest(rawYaml, {
                version: resolveBuildVersionFromRef(releaseTag ?? archiveVersion),
                releaseTag: normalizedReleaseTag,
                releaseNotes,
              })
            : rawYaml;
        manifestContents[file.name] = enrichedYaml;
        if (enrichedYaml !== rawYaml) {
          const stagedPath = NodePath.join(stagingDir, file.name);
          await NodeFS.promises.writeFile(stagedPath, enrichedYaml, "utf8");
          effectiveFiles.push({ name: file.name, path: stagedPath });
          continue;
        }
      }
      effectiveFiles.push(file);
    }

    const { manifests, binaries, archiveOnly, feedUploadOrder } =
      classifyFeedArtifacts(effectiveFiles);
    const sortedBinaries = binaries.toSorted((a, b) => a.name.localeCompare(b.name));
    const sortedManifests = manifests.toSorted((a, b) => a.name.localeCompare(b.name));
    const archivePhase1 = [
      ...sortedBinaries,
      ...archiveOnly.toSorted((a, b) => a.name.localeCompare(b.name)),
    ];
    const uploadedArchive = [];
    const uploadedFeed = [];
    let prunedFeedFileIds = [];
    let gitlabReleaseAction = null;

    const uploadPhase = async (targetVersion, phaseFiles, recorded) => {
      await runWithConcurrency(phaseFiles, concurrency, async (file) => {
        log(
          `${dryRun ? "[dry-run] " : ""}Uploading ${file.name} -> ${packageName}/${targetVersion}`,
        );
        if (!dryRun) {
          await client.uploadGenericFile(packageName, targetVersion, file.name, file.path);
        }
      });
      for (const file of phaseFiles) {
        recorded.push(file.name);
      }
    };

    // Strict two-phase invariant: non-manifest assets finish before any feed manifest is uploaded.
    await uploadPhase(archiveVersion, archivePhase1, uploadedArchive);
    await uploadPhase(archiveVersion, sortedManifests, uploadedArchive);

    if (updateFeed && feedUploadOrder.length > 0) {
      await uploadPhase(channel, sortedBinaries, uploadedFeed);
      await uploadPhase(channel, sortedManifests, uploadedFeed);

      if (!dryRun) {
        const packageId = await client.findPackageId(packageName, channel);
        if (packageId !== null) {
          const existingFiles = await client.listPackageFiles(packageId);
          prunedFeedFileIds = computeStaleFeedFileIds({
            existingFiles,
            uploadedManifestContents: manifestContents,
            uploadedFileNames: new Set(uploadedFeed),
          });
          for (const fileId of prunedFeedFileIds) {
            log(`Pruning stale file id=${fileId} from ${packageName}/${channel}`);
            await client.deletePackageFile(packageId, fileId);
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
        files: effectiveFiles,
      });
      const semver = resolveBuildVersionFromRef(releaseTag);
      const releaseTitle = semver ? `SAP ADE v${semver} (${releaseTag})` : releaseTag;
      const description =
        releaseNotes?.trim() || `Unofficial internal SAP ADE fork release \`${releaseTag}\`.`;
      log(
        `${dryRun ? "[dry-run] " : ""}Upserting GitLab Release ${releaseTag} (${assetLinks.length} asset link(s))`,
      );
      if (!dryRun) {
        const outcome = await client.upsertRelease({
          tagName: releaseTag,
          name: releaseTitle,
          description,
          assetLinks,
        });
        gitlabReleaseAction = outcome?.action ?? "updated";
      } else {
        gitlabReleaseAction = "dry-run";
      }
    }

    return {
      dryRun,
      packageName,
      archiveVersion,
      channel: updateFeed ? channel : null,
      releaseNotesInjected: Boolean(releaseNotes?.trim()),
      releaseTagInjected: Boolean(normalizedReleaseTag),
      gitlabReleaseAction,
      uploadedArchive,
      uploadedFeed,
      prunedFeedFileIds,
    };
  } finally {
    await NodeFS.promises.rm(stagingDir, { recursive: true, force: true });
  }
}

async function resolveReleaseNotesText(config, releaseTag) {
  if (config.releaseNotesPath) {
    return NodeFS.promises.readFile(config.releaseNotesPath, "utf8");
  }
  const candidate = defaultReleaseNotesPath(releaseTag ?? config.archiveVersion ?? "");
  if (candidate && NodeFS.existsSync(candidate)) {
    return NodeFS.promises.readFile(candidate, "utf8");
  }
  return undefined;
}

async function main() {
  const config = parseArgs(NodeProcess.argv.slice(2));
  if (config.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return;
  }

  if (config.printBuildVersion !== undefined) {
    const version = resolveBuildVersionFromRef(config.printBuildVersion);
    if (!version) {
      throw new UsageError(
        `Cannot extract a SemVer build version from "${config.printBuildVersion}". Expected e.g. sap-ade-v0.5.0-t3.0.1.14.`,
      );
    }
    NodeProcess.stdout.write(`${version}\n`);
    return;
  }

  if (!config.dir && !config.fromGitHubRelease) {
    throw new UsageError("Provide either --dir <path> or --from-github-release <tag>.");
  }
  if (config.dir && config.fromGitHubRelease) {
    throw new UsageError("--dir and --from-github-release cannot be combined.");
  }

  const releaseTag =
    config.releaseTag ??
    config.fromGitHubRelease ??
    (NodeProcess.env.CI_COMMIT_TAG?.trim() || undefined);

  const archiveVersion = sanitizeArchiveVersion(
    config.archiveVersion ?? releaseTag ?? NodeProcess.env.CI_COMMIT_SHORT_SHA ?? "",
  );
  const releaseNotes = await resolveReleaseNotesText(config, releaseTag);

  let tempDir;
  let sourceDir = config.dir;
  try {
    if (config.fromGitHubRelease) {
      tempDir = await NodeFS.promises.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "sap-ade-gh-release-"),
      );
      sourceDir = tempDir;
      NodeProcess.stderr.write(
        `Downloading assets for ${config.githubRepo}@${config.fromGitHubRelease}...\n`,
      );
      await downloadGitHubReleaseAssets({
        repo: config.githubRepo,
        tag: config.fromGitHubRelease,
        targetDir: tempDir,
      });
    }

    const client = createGitLabClient({
      apiUrl: config.gitlabApiUrl,
      projectId: config.projectId,
      auth: resolveGitLabAuth(),
    });

    const report = await publishArtifacts({
      dir: sourceDir,
      archiveVersion,
      channel: config.channel,
      updateFeed: config.updateFeed,
      packageName: config.packageName,
      client,
      releaseNotes,
      releaseTag,
      createGitLabRelease: config.createGitLabRelease && Boolean(releaseTag),
      apiUrl: config.gitlabApiUrl,
      projectId: config.projectId,
      dryRun: config.dryRun,
    });

    const feedUrl = `${config.gitlabApiUrl}/projects/${encodeURIComponent(config.projectId)}/packages/generic/${encodeURIComponent(config.packageName)}/${encodeURIComponent(config.channel)}`;
    if (config.json) {
      NodeProcess.stdout.write(`${JSON.stringify({ ...report, feedUrl }, null, 2)}\n`);
    } else {
      NodeProcess.stdout.write(
        `Published ${report.uploadedArchive.length} archive file(s) to ${config.packageName}/${archiveVersion}` +
          (report.channel
            ? ` and ${report.uploadedFeed.length} feed file(s) to ${feedUrl} (pruned ${report.prunedFeedFileIds.length} stale file(s)).\n`
            : ".\n"),
      );
    }
  } finally {
    if (tempDir) {
      await NodeFS.promises.rm(tempDir, { recursive: true, force: true });
    }
  }
}

const isEntrypoint =
  NodeProcess.argv[1] &&
  NodePath.resolve(NodeProcess.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    const exitCode = error instanceof UsageError ? 2 : 1;
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(exitCode);
  });
}
