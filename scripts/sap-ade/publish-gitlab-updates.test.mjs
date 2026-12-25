import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  buildReleaseAssetLinks,
  classifyFeedArtifacts,
  computeStaleFeedFileIds,
  downloadGitHubReleaseAssets,
  injectReleaseNotesIntoManifest,
  parseManifestReferencedFiles,
  publishArtifacts,
  resolveBuildVersionFromRef,
  resolveGitLabAuth,
  runWithConcurrency,
  sanitizeArchiveVersion,
  verifyDirectoryChecksums,
} from "./publish-gitlab-updates.mjs";

NodeTest.test("resolveBuildVersionFromRef extracts clean SemVer from SAP ADE tags", () => {
  NodeAssert.equal(resolveBuildVersionFromRef("sap-ade-v0.5.0-t3.0.1.14"), "0.5.0");
  NodeAssert.equal(resolveBuildVersionFromRef("refs/tags/sap-ade-v0.5.1+t3-0.1.14"), "0.5.1");
  NodeAssert.equal(resolveBuildVersionFromRef("sap-ade-v1.2.3"), "1.2.3");
  NodeAssert.equal(
    resolveBuildVersionFromRef("sap-ade-v0.5.2-nightly.20261207.1"),
    "0.5.2-nightly.20261207.1",
  );
  NodeAssert.equal(resolveBuildVersionFromRef("v0.1.14"), "0.1.14");
  NodeAssert.equal(resolveBuildVersionFromRef("sap-ade/main"), null);
});

NodeTest.test("sanitizeArchiveVersion replaces plus signs and unsafe characters", () => {
  NodeAssert.equal(
    sanitizeArchiveVersion("refs/tags/sap-ade-v0.5.0+t3-0.1.14"),
    "sap-ade-v0.5.0-t3-0.1.14",
  );
  NodeAssert.equal(sanitizeArchiveVersion("sap-ade-v0.5.0-t3.0.1.14"), "sap-ade-v0.5.0-t3.0.1.14");
});

NodeTest.test("classifyFeedArtifacts orders binaries before manifests and skips checksums", () => {
  const { feedUploadOrder, archiveOnly } = classifyFeedArtifacts([
    { name: "SHA256SUMS.txt", path: "/tmp/SHA256SUMS.txt" },
    { name: "latest-linux.yml", path: "/tmp/latest-linux.yml" },
    { name: "latest.yml", path: "/tmp/latest.yml" },
    { name: "T3-Code-0.5.0-x64.exe", path: "/tmp/T3-Code-0.5.0-x64.exe" },
    { name: "T3-Code-0.5.0-x64.exe.blockmap", path: "/tmp/T3-Code-0.5.0-x64.exe.blockmap" },
    { name: "T3-Code-x64.AppImage", path: "/tmp/T3-Code-x64.AppImage" },
    { name: "T3-Code-0.5.0-x64.deb", path: "/tmp/T3-Code-0.5.0-x64.deb" },
  ]);

  NodeAssert.deepEqual(
    archiveOnly.map((item) => item.name),
    ["SHA256SUMS.txt"],
  );
  NodeAssert.deepEqual(
    feedUploadOrder.map((item) => item.name),
    [
      "T3-Code-0.5.0-x64.deb",
      "T3-Code-0.5.0-x64.exe",
      "T3-Code-0.5.0-x64.exe.blockmap",
      "T3-Code-x64.AppImage",
      "latest-linux.yml",
      "latest.yml",
    ],
  );
});

NodeTest.test("parseManifestReferencedFiles extracts files and blockmaps from yaml", () => {
  const referenced = parseManifestReferencedFiles(`version: 0.5.1
files:
  - url: T3-Code-x64.AppImage
    sha512: abc
    size: 100
  - url: 'T3-Code-0.5.1-x64.deb'
    sha512: def
    size: 200
path: T3-Code-x64.AppImage
`);

  NodeAssert.deepEqual([...referenced].toSorted(), [
    "T3-Code-0.5.1-x64.deb",
    "T3-Code-0.5.1-x64.deb.blockmap",
    "T3-Code-x64.AppImage",
    "T3-Code-x64.AppImage.blockmap",
  ]);
});

NodeTest.test("computeStaleFeedFileIds deduplicates and prunes only updated platforms", () => {
  const existingFiles = [
    // Old Linux 0.5.0 files + newly uploaded 0.5.1 files
    { id: 10, file_name: "T3-Code-x64.AppImage" },
    { id: 11, file_name: "T3-Code-0.5.0-x64.deb" },
    { id: 12, file_name: "latest-linux.yml" },
    // Existing Windows 0.5.0 files must stay untouched when only Linux is uploaded
    { id: 13, file_name: "T3-Code-0.5.0-x64.exe" },
    { id: 14, file_name: "T3-Code-0.5.0-x64.exe.blockmap" },
    { id: 15, file_name: "latest.yml" },
    // New Linux 0.5.1 uploads
    { id: 20, file_name: "T3-Code-x64.AppImage" },
    { id: 21, file_name: "T3-Code-0.5.1-x64.deb" },
    { id: 22, file_name: "latest-linux.yml" },
  ];

  const staleIds = computeStaleFeedFileIds({
    existingFiles,
    uploadedFileNames: new Set([
      "T3-Code-x64.AppImage",
      "T3-Code-0.5.1-x64.deb",
      "latest-linux.yml",
    ]),
    uploadedManifestContents: {
      "latest-linux.yml": `version: 0.5.1
files:
  - url: T3-Code-x64.AppImage
    sha512: aaa
    size: 1
  - url: T3-Code-0.5.1-x64.deb
    sha512: bbb
    size: 2
`,
    },
  });

  NodeAssert.deepEqual(staleIds, [10, 11, 12]);
});

NodeTest.test(
  "publishArtifacts uploads binaries before manifests and prunes old feed files",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-pub-test-"));
    try {
      await NodeFS.promises.writeFile(
        NodePath.join(dir, "latest.yml"),
        "version: 0.5.1\nfiles:\n  - url: T3-Code-0.5.1-x64.exe\n    sha512: x\n    size: 1\n",
      );
      await NodeFS.promises.writeFile(NodePath.join(dir, "T3-Code-0.5.1-x64.exe"), "exe");
      await NodeFS.promises.writeFile(NodePath.join(dir, "T3-Code-0.5.1-x64.exe.blockmap"), "map");
      await NodeFS.promises.writeFile(NodePath.join(dir, "SHA256SUMS.txt"), "sum");

      const uploads = [];
      const uploadedContents = new Map();
      const deleted = [];
      const releases = [];
      const client = {
        async uploadGenericFile(pkg, version, fileName, filePath) {
          uploads.push(`${pkg}/${version}/${fileName}`);
          uploadedContents.set(
            `${pkg}/${version}/${fileName}`,
            await NodeFS.promises.readFile(filePath, "utf8"),
          );
        },
        async findPackageId() {
          return 77;
        },
        async listPackageFiles() {
          return [
            { id: 1, file_name: "T3-Code-0.5.0-x64.exe" },
            { id: 2, file_name: "T3-Code-0.5.0-x64.exe.blockmap" },
            { id: 3, file_name: "latest.yml" },
            { id: 4, file_name: "latest-linux.yml" },
            { id: 5, file_name: "T3-Code-0.5.1-x64.exe" },
            { id: 6, file_name: "T3-Code-0.5.1-x64.exe.blockmap" },
            { id: 7, file_name: "latest.yml" },
          ];
        },
        async deletePackageFile(pkgId, fileId) {
          deleted.push(`${pkgId}:${fileId}`);
        },
        async upsertRelease(payload) {
          releases.push(payload);
          return { action: "created" };
        },
      };

      const report = await publishArtifacts({
        dir,
        archiveVersion: "sap-ade-v0.5.1-t3.0.1.14",
        channel: "latest",
        updateFeed: true,
        packageName: "t3code-sap-ade",
        releaseNotes: "**v0.5.1** · 2 changes\n\n- **Auto-updates.** Pull builds from GitLab.",
        releaseTag: "sap-ade-v0.5.1-t3.0.1.14",
        createGitLabRelease: true,
        client,
        log: () => {},
      });

      NodeAssert.deepEqual(report.uploadedFeed, [
        "T3-Code-0.5.1-x64.exe",
        "T3-Code-0.5.1-x64.exe.blockmap",
        "latest.yml",
      ]);
      NodeAssert.equal(uploads.at(-1), "t3code-sap-ade/latest/latest.yml");
      NodeAssert.equal(report.releaseNotesInjected, true);
      NodeAssert.equal(report.releaseTagInjected, true);
      NodeAssert.equal(report.gitlabReleaseAction, "created");
      NodeAssert.match(
        uploadedContents.get("t3code-sap-ade/latest/latest.yml") ?? "",
        /releaseTag: 'sap-ade-v0\.5\.1-t3\.0\.1\.14'\nreleaseName: 'v0\.5\.1'\nreleaseNotes: \|-\n  \*\*v0\.5\.1\*\*/,
      );
      NodeAssert.equal(releases.length, 1);
      NodeAssert.equal(releases[0].tagName, "sap-ade-v0.5.1-t3.0.1.14");
      NodeAssert.deepEqual(
        releases[0].assetLinks.map((link) => link.name),
        ["SHA256SUMS.txt", "T3-Code-0.5.1-x64.exe"],
      );
      NodeAssert.deepEqual(deleted, ["77:1", "77:2", "77:3"]);
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("injectReleaseNotesIntoManifest replaces previous notes idempotently", () => {
  const base = `version: 0.5.0
files:
  - url: T3-Code-x64.AppImage
    sha512: abc
    size: 42
releaseDate: '2026-12-07T15:00:00.000Z'
`;
  const once = injectReleaseNotesIntoManifest(base, {
    version: "0.5.0",
    releaseNotes: "**v0.5.0** · 1 change\n\n- **GitLab updates.** Pull updates from GPR.",
  });
  const twice = injectReleaseNotesIntoManifest(once, {
    version: "0.5.0",
    releaseNotes: "**v0.5.0** · 2 changes\n\n- **Updated.** Second pass.",
  });

  NodeAssert.equal(twice.match(/releaseNotes:/g)?.length, 1);
  NodeAssert.equal(twice.match(/releaseName:/g)?.length, 1);
  NodeAssert.match(twice, /releaseName: 'v0\.5\.0'/);
  NodeAssert.match(twice, /  - \*\*Updated\.\*\* Second pass\./);
  NodeAssert.doesNotMatch(twice, /Pull updates from GPR/);
});

NodeTest.test(
  "injectReleaseNotesIntoManifest injects releaseTag before releaseName while preserving vX.Y.Z releaseName",
  () => {
    const base = `version: 1.3.1
files:
  - url: Takt-1.3.1-x64.AppImage
    sha512: abc
    size: 42
releaseDate: '2026-12-10T15:00:00.000Z'
`;
    const once = injectReleaseNotesIntoManifest(base, {
      version: "1.3.1",
      releaseTag: "refs/tags/sap-ade-v1.3.1-t3.0.1.16",
      releaseNotes: "**v1.3.1** · 1 change\n\n- **Fix.** Tag URL.",
    });
    NodeAssert.match(
      once,
      /releaseTag: 'sap-ade-v1\.3\.1-t3\.0\.1\.16'\nreleaseName: 'v1\.3\.1'\nreleaseNotes: \|-\n  \*\*v1\.3\.1\*\*/,
    );

    const twice = injectReleaseNotesIntoManifest(once, {
      version: "1.3.1",
      releaseTag: "sap-ade-v1.3.1-t3.0.1.17",
      releaseNotes: "**v1.3.1** · 2 changes\n\n- **Updated.** Second pass.",
    });
    NodeAssert.equal(twice.match(/releaseTag:/g)?.length, 1);
    NodeAssert.equal(twice.match(/releaseName:/g)?.length, 1);
    NodeAssert.equal(twice.match(/releaseNotes:/g)?.length, 1);
    NodeAssert.match(
      twice,
      /releaseTag: 'sap-ade-v1\.3\.1-t3\.0\.1\.17'\nreleaseName: 'v1\.3\.1'\nreleaseNotes: \|-/,
    );
  },
);

NodeTest.test(
  "injectReleaseNotesIntoManifest injects releaseTag when releaseNotes is empty and keeps existing notes",
  () => {
    const withExistingNotes = `version: 1.3.1
files:
  - url: Takt-1.3.1-x64.AppImage
    sha512: abc
    size: 42
releaseName: 'v1.3.1'
releaseNotes: |-
  - Existing note
`;
    const tagged = injectReleaseNotesIntoManifest(withExistingNotes, {
      version: "1.3.1",
      releaseTag: "  refs/tags/sap-ade-v1.3.1-t3.0.1.16  ",
      releaseNotes: "",
    });
    NodeAssert.equal(tagged.match(/releaseTag:/g)?.length, 1);
    NodeAssert.match(
      tagged,
      /releaseTag: 'sap-ade-v1\.3\.1-t3\.0\.1\.16'\nreleaseName: 'v1\.3\.1'\nreleaseNotes: \|-\n  - Existing note/,
    );

    const retagged = injectReleaseNotesIntoManifest(tagged, {
      version: "1.3.1",
      releaseTag: "sap-ade-v1.3.1-t3.0.1.18",
    });
    NodeAssert.equal(retagged.match(/releaseTag:/g)?.length, 1);
    NodeAssert.match(
      retagged,
      /releaseTag: 'sap-ade-v1\.3\.1-t3\.0\.1\.18'\nreleaseName: 'v1\.3\.1'\nreleaseNotes: \|-\n  - Existing note/,
    );

    const bare = `version: 1.3.1\nfiles: []\n`;
    const bareTagged = injectReleaseNotesIntoManifest(bare, {
      version: "1.3.1",
      releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
    });
    NodeAssert.match(
      bareTagged,
      /^version: 1\.3\.1\nfiles: \[\]\nreleaseTag: 'sap-ade-v1\.3\.1-t3\.0\.1\.16'\n$/,
    );
  },
);

NodeTest.test("injectReleaseNotesIntoManifest rejects malformed releaseTag values", () => {
  const base = "version: 1.3.1\nfiles: []\n";
  for (const invalidTag of [
    "",
    "   ",
    "refs/tags/",
    "sap-ade v1.3.1",
    "sap-ade-v1.3.1\nevil: true",
    "../escape",
    "/leading-slash",
    "tag?query=1",
    "tag#fragment",
    "tag\\backslash",
  ]) {
    const result = injectReleaseNotesIntoManifest(base, {
      version: "1.3.1",
      releaseTag: invalidTag,
    });
    NodeAssert.equal(
      result,
      base,
      `expected invalid tag ${JSON.stringify(invalidTag)} to be ignored`,
    );
  }
});

NodeTest.test("buildReleaseAssetLinks includes installers and checksums only", () => {
  const links = buildReleaseAssetLinks({
    apiUrl: "https://gl.sdvor.com/api/v4",
    projectId: "3991",
    packageName: "t3code-sap-ade",
    archiveVersion: "sap-ade-v0.5.0-t3.0.1.14",
    files: [
      { name: "T3-Code-x64.AppImage" },
      { name: "T3-Code-x64.AppImage.blockmap" },
      { name: "T3-Code-0.5.0-x64.deb" },
      { name: "T3-Code-0.5.0-x64.exe" },
      { name: "latest-linux.yml" },
      { name: "SHA256SUMS.txt" },
    ],
  });
  NodeAssert.deepEqual(
    links.map((item) => [item.name, item.link_type]),
    [
      ["T3-Code-x64.AppImage", "package"],
      ["T3-Code-0.5.0-x64.deb", "package"],
      ["T3-Code-0.5.0-x64.exe", "package"],
      ["SHA256SUMS.txt", "other"],
    ],
  );
});

NodeTest.test(
  "downloadGitHubReleaseAssets works tokenless via browser_download_url and respects tokens",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-gh-dl-"));
    try {
      const seen = [];
      const mockFetch = async (url, init) => {
        seen.push({ url, headers: init?.headers ?? {}, redirect: init?.redirect });
        if (url.includes("/releases/tags/")) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  name: "latest.yml",
                  url: "https://api.github.com/repos/owner/repo/releases/assets/1",
                  browser_download_url:
                    "https://github.com/owner/repo/releases/download/v1.0.0/latest.yml",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("version: 1.0.0\n", { status: 200 });
      };

      await downloadGitHubReleaseAssets({
        repo: "owner/repo",
        tag: "v1.0.0",
        targetDir: dir,
        env: {},
        resolveGhToken: () => null,
        fetchFn: mockFetch,
      });

      NodeAssert.equal(seen.length, 2);
      NodeAssert.equal(seen[0].headers.Authorization, undefined);
      NodeAssert.ok(seen[0].headers["User-Agent"]);
      NodeAssert.equal(seen[0].redirect, "follow");
      NodeAssert.equal(
        seen[1].url,
        "https://github.com/owner/repo/releases/download/v1.0.0/latest.yml",
      );
      NodeAssert.equal(seen[1].headers.Authorization, undefined);
      NodeAssert.equal(
        await NodeFS.promises.readFile(NodePath.join(dir, "latest.yml"), "utf8"),
        "version: 1.0.0\n",
      );

      seen.length = 0;
      await downloadGitHubReleaseAssets({
        repo: "owner/repo",
        tag: "v1.0.0",
        targetDir: dir,
        env: { GH_TOKEN: "test-token" },
        resolveGhToken: () => "fallback-token",
        fetchFn: mockFetch,
      });
      NodeAssert.equal(seen[0].headers.Authorization, "Bearer test-token");
      NodeAssert.equal(seen[1].headers.Authorization, "Bearer test-token");
      NodeAssert.equal(seen[1].url, "https://api.github.com/repos/owner/repo/releases/assets/1");

      seen.length = 0;
      await downloadGitHubReleaseAssets({
        repo: "owner/repo",
        tag: "v1.0.0",
        targetDir: dir,
        env: {},
        resolveGhToken: () => "gh-cli-token",
        fetchFn: mockFetch,
      });
      NodeAssert.equal(seen[0].headers.Authorization, "Bearer gh-cli-token");
      NodeAssert.equal(seen[1].headers.Authorization, "Bearer gh-cli-token");
      NodeAssert.equal(seen[1].url, "https://api.github.com/repos/owner/repo/releases/assets/1");

      await NodeAssert.rejects(
        () =>
          downloadGitHubReleaseAssets({
            repo: "owner/repo",
            tag: "v1.0.0",
            targetDir: dir,
            env: {},
            resolveGhToken: () => null,
            fetchFn: async () => new Response("API rate limit exceeded", { status: 403 }),
          }),
        /rate limit/i,
      );

      await NodeAssert.rejects(
        () =>
          downloadGitHubReleaseAssets({
            repo: "owner/repo",
            tag: "missing",
            targetDir: dir,
            env: {},
            resolveGhToken: () => null,
            fetchFn: async () => new Response("Not Found", { status: 404 }),
          }),
        /not found.*GH_TOKEN/i,
      );
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "downloadGitHubReleaseAssets retries transient fetch failed and 5xx/429 responses without real sleeps",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-gh-retry-"));
    try {
      const delays = [];
      let releaseAttempts = 0;
      let assetAttempts = 0;
      const flakyFetch = async (url) => {
        if (url.includes("/releases/tags/")) {
          releaseAttempts += 1;
          if (releaseAttempts === 1) {
            throw new TypeError("fetch failed");
          }
          if (releaseAttempts === 2) {
            return new Response("Bad Gateway", { status: 502 });
          }
          return new Response(
            JSON.stringify({
              assets: [
                {
                  name: "latest.yml",
                  url: "https://api.github.com/repos/owner/repo/releases/assets/1",
                  browser_download_url:
                    "https://github.com/owner/repo/releases/download/v1.0.0/latest.yml",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        assetAttempts += 1;
        if (assetAttempts === 1) {
          return new Response("Too Many Requests", { status: 429 });
        }
        if (assetAttempts === 2) {
          throw new TypeError("fetch failed");
        }
        return new Response("version: 1.0.0\n", { status: 200 });
      };

      await downloadGitHubReleaseAssets({
        repo: "owner/repo",
        tag: "v1.0.0",
        targetDir: dir,
        env: {},
        resolveGhToken: () => null,
        fetchFn: flakyFetch,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
        retryBaseDelayMs: 250,
      });

      NodeAssert.equal(releaseAttempts, 3);
      NodeAssert.equal(assetAttempts, 3);
      NodeAssert.deepEqual(delays, [250, 500, 250, 500]);
      NodeAssert.equal(
        await NodeFS.promises.readFile(NodePath.join(dir, "latest.yml"), "utf8"),
        "version: 1.0.0\n",
      );
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("runWithConcurrency limits parallel workers", async () => {
  let active = 0;
  let maxActive = 0;
  const done = [];
  const gates = [];
  let releaseAll;
  const barrier = new Promise((resolve) => {
    releaseAll = resolve;
  });
  await runWithConcurrency([1, 2, 3, 4, 5, 6], 3, async (item) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (gates.length < 3) {
      gates.push(item);
      if (gates.length === 3) releaseAll();
      await barrier;
    }
    done.push(item);
    active -= 1;
  });
  NodeAssert.equal(done.length, 6);
  NodeAssert.equal(maxActive, 3);
});

NodeTest.test(
  "publishArtifacts runs phase 1 in parallel and skips manifests if any phase 1 upload fails",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-par-pub-"));
    try {
      await NodeFS.promises.writeFile(NodePath.join(dir, "A-app.AppImage"), "a");
      await NodeFS.promises.writeFile(NodePath.join(dir, "B-app.deb"), "b");
      await NodeFS.promises.writeFile(NodePath.join(dir, "C-app.exe"), "c");
      await NodeFS.promises.writeFile(NodePath.join(dir, "SHA256SUMS.txt"), "sum");
      await NodeFS.promises.writeFile(NodePath.join(dir, "latest.yml"), "version: 1.0.0\n");
      await NodeFS.promises.writeFile(NodePath.join(dir, "latest-linux.yml"), "version: 1.0.0\n");

      let active = 0;
      let maxPhase1Active = 0;
      let activePhase1WhenManifestStarted = 0;
      let manifestStarted = false;
      let entered = 0;
      let releaseWave;
      const waveBarrier = new Promise((resolve) => {
        releaseWave = resolve;
      });
      const client = {
        async uploadGenericFile(_pkg, _ver, fileName) {
          const isManifest = fileName.endsWith(".yml");
          if (isManifest) {
            manifestStarted = true;
            activePhase1WhenManifestStarted = Math.max(activePhase1WhenManifestStarted, active);
          } else {
            NodeAssert.equal(manifestStarted, false, "manifest uploaded before phase 1 finished");
            active += 1;
            maxPhase1Active = Math.max(maxPhase1Active, active);
            entered += 1;
            if (entered === 3) releaseWave();
            if (entered <= 3) await waveBarrier;
            active -= 1;
          }
        },
        async findPackageId() {
          return null;
        },
      };

      await publishArtifacts({
        dir,
        archiveVersion: "sap-ade-v1.0.0-t3.0.1.16",
        channel: "latest",
        updateFeed: false,
        packageName: "t3code-sap-ade",
        concurrency: 3,
        client,
        log: () => {},
      });

      NodeAssert.ok(
        maxPhase1Active >= 2 && maxPhase1Active <= 3,
        `expected parallel phase 1 uploads, got maxActive=${maxPhase1Active}`,
      );
      NodeAssert.equal(activePhase1WhenManifestStarted, 0);

      const attempted = [];
      const failingClient = {
        async uploadGenericFile(_pkg, _ver, fileName) {
          attempted.push(fileName);
          if (fileName === "B-app.deb") {
            throw new Error("boom");
          }
        },
        async findPackageId() {
          return null;
        },
      };

      await NodeAssert.rejects(
        () =>
          publishArtifacts({
            dir,
            archiveVersion: "sap-ade-v1.0.0-t3.0.1.16",
            channel: "latest",
            updateFeed: true,
            packageName: "t3code-sap-ade",
            concurrency: 2,
            client: failingClient,
            log: () => {},
          }),
        /boom/,
      );
      NodeAssert.equal(
        attempted.some((name) => name.endsWith(".yml")),
        false,
        `manifest should not be uploaded when phase 1 fails: ${attempted.join(", ")}`,
      );
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "downloadGitHubReleaseAssets retries mid-stream errors with Range resume up to 5 attempts",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-gh-resume-"));
    try {
      const fullPayload = Buffer.from("0123456789abcdefghij");
      const delays = [];
      const seenRanges = [];
      let assetAttempt = 0;

      const fetchFn = async (url, init) => {
        if (url.includes("/releases/tags/")) {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  name: "T3-Code-1.7.2-x64.exe",
                  size: fullPayload.length,
                  browser_download_url:
                    "https://github.com/owner/repo/releases/download/v1.7.2/T3-Code-1.7.2-x64.exe",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        assetAttempt += 1;
        seenRanges.push(init?.headers?.Range ?? null);

        if (assetAttempt === 1) {
          // Stream first 6 bytes then abort mid-stream on next read
          let sentFirstChunk = false;
          const stream = new ReadableStream({
            pull(controller) {
              if (!sentFirstChunk) {
                sentFirstChunk = true;
                controller.enqueue(fullPayload.subarray(0, 6));
                return;
              }
              controller.error(new TypeError("terminated"));
            },
          });
          return new Response(stream, { status: 200 });
        }
        if (assetAttempt === 2 || assetAttempt === 3) {
          throw new TypeError("fetch failed");
        }
        if (assetAttempt === 4) {
          return new Response("Service Unavailable", { status: 503 });
        }
        // Attempt 5: resume from byte 6 with 206 Partial Content
        NodeAssert.equal(init?.headers?.Range, "bytes=6-");
        return new Response(fullPayload.subarray(6), { status: 206 });
      };

      await downloadGitHubReleaseAssets({
        repo: "owner/repo",
        tag: "v1.7.2",
        targetDir: dir,
        env: {},
        resolveGhToken: () => null,
        fetchFn,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
        retryBaseDelayMs: 100,
      });

      NodeAssert.equal(assetAttempt, 5);
      NodeAssert.deepEqual(seenRanges, [null, "bytes=6-", "bytes=6-", "bytes=6-", "bytes=6-"]);
      NodeAssert.deepEqual(delays, [100, 200, 400, 800]);
      NodeAssert.deepEqual(
        await NodeFS.promises.readFile(NodePath.join(dir, "T3-Code-1.7.2-x64.exe")),
        fullPayload,
      );
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dir, "T3-Code-1.7.2-x64.exe.part")), false);
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "verifyDirectoryChecksums validates SHA256SUMS, ignores legacy builder-debug.yml, and blocks corrupt uploads",
  async () => {
    const dir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-sha-"));
    try {
      const sha256 = (text) => NodeCrypto.createHash("sha256").update(text).digest("hex");
      const exeContent = "fake-exe-binary";
      const ymlContent = "version: 1.7.2\nfiles: []\n";

      await NodeFS.promises.writeFile(NodePath.join(dir, "T3-Code-1.7.2-x64.exe"), exeContent);
      await NodeFS.promises.writeFile(NodePath.join(dir, "latest.yml"), ymlContent);
      await NodeFS.promises.writeFile(
        NodePath.join(dir, "builder-debug.yml"),
        "overwritten-by-win",
      );
      await NodeFS.promises.writeFile(
        NodePath.join(dir, "SHA256SUMS-win-x64.txt"),
        [
          `${sha256(exeContent)}  T3-Code-1.7.2-x64.exe`,
          `${sha256(ymlContent)}  latest.yml`,
          `${"0".repeat(64)}  builder-debug.yml`,
        ].join("\r\n") + "\r\n",
      );

      const ok = await verifyDirectoryChecksums(dir);
      NodeAssert.equal(ok.verified, 2);
      NodeAssert.deepEqual(ok.skipped, ["builder-debug.yml"]);
      NodeAssert.deepEqual(ok.checksumFiles, ["SHA256SUMS-win-x64.txt"]);

      // Corrupt binary and verify publishArtifacts fails BEFORE any upload call
      await NodeFS.promises.writeFile(NodePath.join(dir, "T3-Code-1.7.2-x64.exe"), "corrupted");
      let uploadCalled = false;
      await NodeAssert.rejects(
        () =>
          publishArtifacts({
            dir,
            archiveVersion: "sap-ade-v1.7.2-t3.0.1.17",
            channel: "latest",
            updateFeed: true,
            packageName: "t3code-sap-ade",
            client: {
              async uploadGenericFile() {
                uploadCalled = true;
              },
            },
            log: () => {},
          }),
        /Checksum verification failed.*T3-Code-1\.7\.2-x64\.exe/,
      );
      NodeAssert.equal(uploadCalled, false, "must not upload any artifact when checksum fails");
    } finally {
      await NodeFS.promises.rm(dir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("resolveGitLabAuth prefers explicit GitLab token over CI_JOB_TOKEN", () => {
  NodeAssert.deepEqual(
    resolveGitLabAuth({ SAP_ADE_GITLAB_TOKEN: "pat-1", CI_JOB_TOKEN: "job-1" }),
    { mode: "fetch", headerName: "PRIVATE-TOKEN", token: "pat-1" },
  );
  NodeAssert.deepEqual(resolveGitLabAuth({ GITLAB_TOKEN: "pat-2", CI_JOB_TOKEN: "job-1" }), {
    mode: "fetch",
    headerName: "PRIVATE-TOKEN",
    token: "pat-2",
  });
  NodeAssert.deepEqual(resolveGitLabAuth({ CI_JOB_TOKEN: "job-1" }), {
    mode: "fetch",
    headerName: "JOB-TOKEN",
    token: "job-1",
  });
  NodeAssert.deepEqual(resolveGitLabAuth({}), { mode: "glab" });
});
