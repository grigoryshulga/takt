import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { main as ensureSidecarMain, resolveVerificationStampPath } from "./ensure-sidecar.mjs";

const SCRIPT_PATH = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "ensure-sidecar.mjs",
);

const TARGET_BINARIES = {
  "darwin-arm64": "sap-ade-sidecar",
  "linux-x64": "sap-ade-sidecar",
  "win32-x64": "sap-ade-sidecar.exe",
};

const sha256 = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const makeFixture = ({ version = "1.3.4", binaries = {} } = {}) => {
  const contents = {};
  const targets = {};
  for (const [target, binaryName] of Object.entries(TARGET_BINARIES)) {
    const bytes = binaries[target] ?? Buffer.from(`fixture-sidecar-${target}-${version}`, "utf8");
    contents[target] = bytes;
    targets[target] = {
      file: `${target}/${binaryName}`,
      packageFileName: `sap-ade-sidecar-${target}${target === "win32-x64" ? ".exe" : ""}`,
      sha256: sha256(bytes),
      size: bytes.length,
    };
  }
  const lock = {
    schemaVersion: 1,
    version,
    sourceHash: "b".repeat(64),
    packageName: "takt-core-sidecar",
    gitlabProjectPath: "agents/sap-ade/takt-core",
    githubReleaseTag: `takt-core-sidecar-v${version}`,
    targets,
  };
  return { lock, targets, contents };
};

const writeFixture = (root, options) => {
  const fixture = makeFixture(options);
  const lockPath = NodePath.join(root, "sidecar.lock.json");
  NodeFS.writeFileSync(lockPath, `${JSON.stringify(fixture.lock, null, 2)}\n`);
  return { ...fixture, lockPath };
};

const cleanEnv = (overrides = {}) => ({
  ...NodeProcess.env,
  CI: "",
  CI_PROJECT_DIR: "",
  CI_JOB_TOKEN: "",
  GITLAB_TOKEN: "",
  GH_TOKEN: "",
  GITHUB_TOKEN: "",
  SAP_ADE_CORE_SOURCE: "",
  SAP_ADE_SIDECAR_PATH: "",
  ...overrides,
});

const runEnsureCli = (args, env = {}) =>
  NodeChildProcess.spawnSync(NodeProcess.execPath, [SCRIPT_PATH, ...args], {
    encoding: "utf8",
    env: cleanEnv(env),
    maxBuffer: 32 * 1024 * 1024,
  });

const runEnsureInProcess = async (args, env = {}) => {
  let stdout = "";
  let stderr = "";
  const status = await ensureSidecarMain(args, cleanEnv(env), {
    stdout: {
      write(chunk) {
        stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
    stderr: {
      write(chunk) {
        stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        return true;
      },
    },
  });
  return { status, stdout, stderr };
};

const startServer = async (handler) => {
  const server = NodeHttp.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not bind test HTTP server.");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
};

const withTempDir = async (prefix, fn) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  try {
    await fn(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

NodeTest.test("ensure-sidecar auto reuses an existing verified workspace binary", async () => {
  await withTempDir("sap-ade-ensure-existing-", async (root) => {
    const fixture = writeFixture(root);
    const outDir = NodePath.join(root, "bin");
    const cacheDir = NodePath.join(root, "cache");
    const dest = NodePath.join(outDir, ...fixture.targets["linux-x64"].file.split("/"));
    NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
    NodeFS.writeFileSync(dest, fixture.contents["linux-x64"], { mode: 0o755 });

    const result = runEnsureCli([
      "--target",
      "linux-x64",
      "--source",
      "auto",
      "--lock",
      fixture.lockPath,
      "--out-dir",
      outDir,
      "--cache-dir",
      cacheDir,
      "--json",
    ]);
    NodeAssert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    NodeAssert.equal(report.ok, true);
    NodeAssert.equal(report.source, "existing");
    NodeAssert.equal(report.verifiedLock, true);
    NodeAssert.equal(report.path, dest);
    NodeAssert.equal(report.sha256, fixture.targets["linux-x64"].sha256);
    NodeAssert.equal(report.size, fixture.contents["linux-x64"].length);
    NodeAssert.equal(typeof report.elapsedMs, "number");
    NodeAssert.equal(NodeFS.readFileSync(dest).equals(fixture.contents["linux-x64"]), true);
  });
});

NodeTest.test(
  "ensure-sidecar --source cache copies a verified cached binary atomically with +x",
  async () => {
    await withTempDir("sap-ade-ensure-cache-", async (root) => {
      const fixture = writeFixture(root);
      const outDir = NodePath.join(root, "bin");
      const cacheDir = NodePath.join(root, "cache");
      const target = fixture.targets["linux-x64"];
      const cacheFile = NodePath.join(
        cacheDir,
        fixture.lock.version,
        `${target.sha256.slice(0, 12)}-sap-ade-sidecar`,
      );
      NodeFS.mkdirSync(NodePath.dirname(cacheFile), { recursive: true });
      NodeFS.writeFileSync(cacheFile, fixture.contents["linux-x64"]);

      const result = await runEnsureInProcess([
        "--target",
        "linux-x64",
        "--source",
        "cache",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        cacheDir,
        "--json",
      ]);
      NodeAssert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      NodeAssert.equal(report.source, "cache");
      NodeAssert.equal(report.verifiedLock, true);
      const dest = NodePath.join(outDir, "linux-x64", "sap-ade-sidecar");
      NodeAssert.equal(NodeFS.readFileSync(dest).equals(fixture.contents["linux-x64"]), true);
      if (NodeProcess.platform !== "win32") {
        NodeAssert.notEqual(NodeFS.statSync(dest).mode & 0o111, 0);
      }
      NodeAssert.equal(
        NodeFS.readdirSync(NodePath.dirname(dest)).some((name) => name.endsWith(".tmp")),
        false,
      );

      const otherOut = NodePath.join(root, "bin-2");
      const autoResult = await runEnsureInProcess([
        "--target",
        "linux-x64",
        "--source",
        "auto",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        otherOut,
        "--cache-dir",
        cacheDir,
        "--json",
      ]);
      NodeAssert.equal(autoResult.status, 0, autoResult.stderr);
      NodeAssert.equal(JSON.parse(autoResult.stdout).source, "cache");
    });
  },
);

NodeTest.test("ensure-sidecar --source cache fails clearly on cache miss", async () => {
  await withTempDir("sap-ade-ensure-cache-miss-", async (root) => {
    const fixture = writeFixture(root);
    const result = await runEnsureInProcess([
      "--target",
      "linux-x64",
      "--source",
      "cache",
      "--lock",
      fixture.lockPath,
      "--out-dir",
      NodePath.join(root, "bin"),
      "--cache-dir",
      NodePath.join(root, "cache"),
      "--json",
    ]);
    NodeAssert.equal(result.status, 1);
    NodeAssert.match(result.stderr, /No cached sidecar/);
    const report = JSON.parse(result.stdout);
    NodeAssert.equal(report.ok, false);
  });
});

NodeTest.test(
  "ensure-sidecar --source gpr downloads, verifies, populates cache, and supports CI job token",
  async () => {
    await withTempDir("sap-ade-ensure-gpr-", async (root) => {
      const fixture = writeFixture(root);
      const requests = [];
      const server = await startServer((req, res) => {
        requests.push({ url: req.url, headers: req.headers });
        const decoded = decodeURIComponent(req.url);
        const targetEntry = Object.entries(fixture.targets).find(([, target]) =>
          decoded.endsWith(`/packages/generic/takt-core-sidecar/1.3.4/${target.packageFileName}`),
        );
        if (targetEntry === undefined) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end('{"message":"404 Not Found"}');
          return;
        }
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(fixture.contents[targetEntry[0]]);
      });
      try {
        const outDir = NodePath.join(root, "bin");
        const cacheDir = NodePath.join(root, "cache");
        const first = await runEnsureInProcess(
          [
            "--target",
            "linux-x64",
            "--source",
            "gpr",
            "--lock",
            fixture.lockPath,
            "--out-dir",
            outDir,
            "--cache-dir",
            cacheDir,
            "--gitlab-api-url",
            `${server.url}/api/v4`,
            "--json",
          ],
          { GITLAB_TOKEN: "local-token" },
        );
        NodeAssert.equal(first.status, 0, first.stderr);
        const firstReport = JSON.parse(first.stdout);
        NodeAssert.equal(firstReport.source, "gpr");
        NodeAssert.equal(firstReport.verifiedLock, true);
        NodeAssert.equal(requests[0].headers["private-token"], "local-token");
        NodeAssert.match(
          decodeURIComponent(requests[0].url),
          /projects\/agents\/sap-ade\/takt-core\/packages\/generic\/takt-core-sidecar\/1\.3\.4\/sap-ade-sidecar-linux-x64$/,
        );
        const dest = NodePath.join(outDir, "linux-x64", "sap-ade-sidecar");
        NodeAssert.equal(NodeFS.readFileSync(dest).equals(fixture.contents["linux-x64"]), true);
        const cacheFile = NodePath.join(
          cacheDir,
          fixture.lock.version,
          `${fixture.targets["linux-x64"].sha256.slice(0, 12)}-sap-ade-sidecar`,
        );
        NodeAssert.equal(NodeFS.existsSync(cacheFile), true);

        const second = await runEnsureInProcess(
          [
            "--target",
            "linux-x64",
            "--source",
            "gpr",
            "--lock",
            fixture.lockPath,
            "--out-dir",
            NodePath.join(root, "bin-ci"),
            "--cache-dir",
            NodePath.join(root, "cache-ci"),
            "--gitlab-api-url",
            `${server.url}/api/v4`,
            "--json",
          ],
          { CI: "true", CI_JOB_TOKEN: "job-token" },
        );
        NodeAssert.equal(second.status, 0, second.stderr);
        NodeAssert.equal(requests[1].headers["job-token"], "job-token");
      } finally {
        await server.close();
      }

      // Cache hit must work after the server is gone.
      const cachedOut = NodePath.join(root, "bin-cache");
      const cached = await runEnsureInProcess([
        "--target",
        "linux-x64",
        "--source",
        "cache",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        cachedOut,
        "--cache-dir",
        NodePath.join(root, "cache"),
        "--json",
      ]);
      NodeAssert.equal(cached.status, 0, cached.stderr);
      NodeAssert.equal(JSON.parse(cached.stdout).source, "cache");
    });
  },
);

NodeTest.test(
  "ensure-sidecar --source gpr rejects a SHA-256 mismatch without writing the destination",
  async () => {
    await withTempDir("sap-ade-ensure-gpr-bad-", async (root) => {
      const fixture = writeFixture(root);
      const server = await startServer((req, res) => {
        const original = fixture.contents["linux-x64"];
        const tampered = Buffer.concat([Buffer.from("X", "utf8"), original.subarray(1)]);
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(tampered);
      });
      try {
        const outDir = NodePath.join(root, "bin");
        const result = await runEnsureInProcess(
          [
            "--target",
            "linux-x64",
            "--source",
            "gpr",
            "--lock",
            fixture.lockPath,
            "--out-dir",
            outDir,
            "--cache-dir",
            NodePath.join(root, "cache"),
            "--gitlab-api-url",
            `${server.url}/api/v4`,
            "--json",
          ],
          { GITLAB_TOKEN: "local-token" },
        );
        NodeAssert.equal(result.status, 1);
        NodeAssert.match(result.stderr, /SHA-256 mismatch/);
        NodeAssert.equal(
          NodeFS.existsSync(NodePath.join(outDir, "linux-x64", "sap-ade-sidecar")),
          false,
        );
      } finally {
        await server.close();
      }
    });
  },
);

NodeTest.test(
  "ensure-sidecar --source github-release resolves and downloads the release asset",
  async () => {
    await withTempDir("sap-ade-ensure-github-", async (root) => {
      const fixture = writeFixture(root);
      const requests = [];
      const server = await startServer((req, res) => {
        requests.push({ url: req.url, headers: req.headers });
        if (req.url === "/repos/owner/repo/releases/tags/takt-core-sidecar-v1.3.4") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              assets: [
                {
                  name: "sap-ade-sidecar-linux-x64",
                  url: `${server.url}/downloads/sap-ade-sidecar-linux-x64`,
                },
              ],
            }),
          );
          return;
        }
        if (req.url === "/downloads/sap-ade-sidecar-linux-x64") {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(fixture.contents["linux-x64"]);
          return;
        }
        res.writeHead(404, { "content-type": "application/json" });
        res.end('{"message":"404 Not Found"}');
      });
      try {
        const outDir = NodePath.join(root, "bin");
        const result = await runEnsureInProcess(
          [
            "--target",
            "linux-x64",
            "--source",
            "github-release",
            "--lock",
            fixture.lockPath,
            "--out-dir",
            outDir,
            "--cache-dir",
            NodePath.join(root, "cache"),
            "--github-repo",
            "owner/repo",
            "--github-api-url",
            server.url,
            "--json",
          ],
          { GH_TOKEN: "gh-test-token" },
        );
        NodeAssert.equal(result.status, 0, result.stderr);
        const report = JSON.parse(result.stdout);
        NodeAssert.equal(report.source, "github-release");
        NodeAssert.equal(report.verifiedLock, true);
        NodeAssert.equal(requests[0].headers.authorization, "Bearer gh-test-token");
        NodeAssert.equal(requests[1].headers.authorization, "Bearer gh-test-token");
        const dest = NodePath.join(outDir, "linux-x64", "sap-ade-sidecar");
        NodeAssert.equal(NodeFS.readFileSync(dest).equals(fixture.contents["linux-x64"]), true);
      } finally {
        await server.close();
      }
    });
  },
);

NodeTest.test(
  "ensure-sidecar --source local-build builds the host target and checks --version without lock SHA",
  async () => {
    await withTempDir("sap-ade-ensure-local-build-", async (root) => {
      const fixture = writeFixture(root);
      const coreDir = NodePath.join(root, "takt-core");
      const scriptsDir = NodePath.join(coreDir, "scripts");
      NodeFS.mkdirSync(scriptsDir, { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(scriptsDir, "build-sidecar.mjs"),
        `import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
const argv = process.argv.slice(2);
const value = (flag) => argv[argv.indexOf(flag) + 1];
const target = value("--target");
const outDir = value("--out-dir");
const binName = target.startsWith("win32-") ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
const dest = NodePath.join(outDir, target, binName);
NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
NodeFS.writeFileSync(dest, "#!/bin/sh\\necho 'sap-ade-sidecar 9.9.9-local'\\n", { mode: 0o755 });
NodeFS.chmodSync(dest, 0o755);
NodeFS.writeFileSync(NodePath.join(outDir, "build-marker.txt"), target + "\\n" + outDir + "\\n");
`,
      );
      const outDir = NodePath.join(root, "bin");
      const result = await runEnsureInProcess([
        "--target",
        `${NodeProcess.platform}-${NodeProcess.arch}`,
        "--source",
        "local-build",
        "--core-dir",
        coreDir,
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        NodePath.join(root, "cache"),
        "--json",
      ]);
      NodeAssert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      NodeAssert.equal(report.source, "local-build");
      NodeAssert.equal(report.verifiedLock, false);
      NodeAssert.match(report.version, /sap-ade-sidecar 9\.9\.9-local/);
      NodeAssert.notEqual(report.sha256, fixture.targets["linux-x64"].sha256);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(outDir, "build-marker.txt")), true);
      NodeAssert.equal(
        NodeFS.existsSync(
          NodePath.join(outDir, `${NodeProcess.platform}-${NodeProcess.arch}`, "sap-ade-sidecar"),
        ),
        true,
      );

      const overrideBinary = NodePath.join(root, "override-sidecar");
      NodeFS.writeFileSync(overrideBinary, "#!/bin/sh\necho 'sap-ade-sidecar 8.8.8-override'\n", {
        mode: 0o755,
      });
      NodeFS.chmodSync(overrideBinary, 0o755);
      const overrideOut = NodePath.join(root, "bin-override");
      const override = await runEnsureInProcess(
        [
          "--target",
          `${NodeProcess.platform}-${NodeProcess.arch}`,
          "--source",
          "local-build",
          "--lock",
          fixture.lockPath,
          "--out-dir",
          overrideOut,
          "--cache-dir",
          NodePath.join(root, "cache"),
          "--json",
        ],
        { SAP_ADE_SIDECAR_PATH: overrideBinary },
      );
      NodeAssert.equal(override.status, 0, override.stderr);
      const overrideReport = JSON.parse(override.stdout);
      NodeAssert.equal(overrideReport.override, "SAP_ADE_SIDECAR_PATH");
      NodeAssert.match(overrideReport.version, /8\.8\.8-override/);
    });
  },
);

NodeTest.test(
  "ensure-sidecar auto failure hints at --source local-build when a local core checkout exists",
  async () => {
    await withTempDir("sap-ade-ensure-hint-", async (root) => {
      const fixture = writeFixture(root);
      const coreDir = NodePath.join(root, "takt-core");
      NodeFS.mkdirSync(NodePath.join(coreDir, "scripts"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(coreDir, "scripts", "build-sidecar.mjs"), "// stub\n");
      const result = await runEnsureInProcess(
        [
          "--target",
          "linux-x64",
          "--source",
          "auto",
          "--core-dir",
          coreDir,
          "--lock",
          fixture.lockPath,
          "--out-dir",
          NodePath.join(root, "bin"),
          "--cache-dir",
          NodePath.join(root, "cache"),
          "--gitlab-api-url",
          "http://127.0.0.1:1/api/v4",
          "--json",
        ],
        { GITLAB_TOKEN: "local-token" },
      );
      NodeAssert.equal(result.status, 1);
      NodeAssert.match(result.stderr, /--source local-build/);
      NodeAssert.ok(result.stderr.includes(coreDir));
      const report = JSON.parse(result.stdout);
      NodeAssert.equal(report.ok, false);
    });
  },
);

NodeTest.test("ensure-sidecar rejects unsupported targets with a clear error", async () => {
  await withTempDir("sap-ade-ensure-target-", async (root) => {
    const fixture = writeFixture(root);
    const result = runEnsureCli([
      "--target",
      "darwin-x64",
      "--lock",
      fixture.lockPath,
      "--out-dir",
      NodePath.join(root, "bin"),
      "--cache-dir",
      NodePath.join(root, "cache"),
    ]);
    NodeAssert.equal(result.status, 1);
    NodeAssert.match(result.stderr, /Unsupported sidecar target "darwin-x64"/);
  });
});

NodeTest.test("ensure-sidecar strips GitLab tokens on cross-origin redirects", async () => {
  await withTempDir("sap-ade-ensure-redirect-", async (root) => {
    const fixture = writeFixture(root);
    const secondRequests = [];
    const second = await startServer((req, res) => {
      secondRequests.push({ url: req.url, headers: req.headers });
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(fixture.contents["linux-x64"]);
    });
    const first = await startServer((_req, res) => {
      res.writeHead(302, { location: `${second.url}/redirected/sap-ade-sidecar-linux-x64` });
      res.end();
    });
    try {
      const outDir = NodePath.join(root, "bin");
      const result = await runEnsureInProcess(
        [
          "--target",
          "linux-x64",
          "--source",
          "gpr",
          "--lock",
          fixture.lockPath,
          "--out-dir",
          outDir,
          "--cache-dir",
          NodePath.join(root, "cache"),
          "--gitlab-api-url",
          `${first.url}/api/v4`,
          "--json",
        ],
        { GITLAB_TOKEN: "secret-token" },
      );
      NodeAssert.equal(result.status, 0, result.stderr);
      NodeAssert.equal(secondRequests.length, 1);
      NodeAssert.equal(secondRequests[0].headers["private-token"], undefined);
      NodeAssert.equal(secondRequests[0].headers.authorization, undefined);
      const dest = NodePath.join(outDir, "linux-x64", "sap-ade-sidecar");
      NodeAssert.equal(NodeFS.readFileSync(dest).equals(fixture.contents["linux-x64"]), true);
    } finally {
      await first.close();
      await second.close();
    }
  });
});

NodeTest.test(
  "ensure-sidecar stat-cache hits on warm run, stores stamp in cacheDir, and respects --verify-hash",
  async () => {
    await withTempDir("sap-ade-ensure-stat-hit-", async (root) => {
      const fixture = writeFixture(root);
      const outDir = NodePath.join(root, "bin");
      const cacheDir = NodePath.join(root, "cache");
      const dest = NodePath.join(outDir, ...fixture.targets["linux-x64"].file.split("/"));
      NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
      NodeFS.writeFileSync(dest, fixture.contents["linux-x64"], { mode: 0o755 });

      const baseArgs = [
        "--target",
        "linux-x64",
        "--source",
        "auto",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        cacheDir,
        "--json",
      ];

      const first = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(first.status, 0, first.stderr);
      const firstReport = JSON.parse(first.stdout);
      NodeAssert.equal(firstReport.source, "existing");
      NodeAssert.equal(firstReport.statCacheHit, false);

      const stampPath = resolveVerificationStampPath(cacheDir, "linux-x64", dest);
      NodeAssert.equal(NodeFS.existsSync(stampPath), true);
      NodeAssert.equal(stampPath.startsWith(cacheDir), true);
      // Never write stamps into outDir (packages/sap-ade-core/bin/*).
      NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.dirname(dest)), ["sap-ade-sidecar"]);

      const second = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(second.status, 0, second.stderr);
      const secondReport = JSON.parse(second.stdout);
      NodeAssert.equal(secondReport.source, "existing");
      NodeAssert.equal(secondReport.statCacheHit, true);

      const forced = await runEnsureInProcess([...baseArgs, "--verify-hash"]);
      NodeAssert.equal(forced.status, 0, forced.stderr);
      const forcedReport = JSON.parse(forced.stdout);
      NodeAssert.equal(forcedReport.source, "existing");
      NodeAssert.equal(forcedReport.statCacheHit, false);
    });
  },
);

NodeTest.test(
  "ensure-sidecar stat-cache invalidates on mtimeMs or size changes (fail-closed)",
  async () => {
    await withTempDir("sap-ade-ensure-stat-mtime-size-", async (root) => {
      const fixture = writeFixture(root);
      const outDir = NodePath.join(root, "bin");
      const cacheDir = NodePath.join(root, "cache");
      const dest = NodePath.join(outDir, ...fixture.targets["linux-x64"].file.split("/"));
      NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
      NodeFS.writeFileSync(dest, fixture.contents["linux-x64"], { mode: 0o755 });

      const baseArgs = [
        "--target",
        "linux-x64",
        "--source",
        "cache",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        cacheDir,
        "--json",
      ];

      // Populate stamp.
      const warm1 = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(warm1.status, 0, warm1.stderr);

      // Touch mtimeMs -> must miss stat cache, re-verify SHA-256, and refresh stamp.
      const oldStats = NodeFS.statSync(dest);
      const bumpedTime = new Date(oldStats.mtimeMs + 5_000);
      NodeFS.utimesSync(dest, bumpedTime, bumpedTime);
      const afterMtime = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(afterMtime.status, 0, afterMtime.stderr);
      NodeAssert.equal(JSON.parse(afterMtime.stdout).statCacheHit, false);

      // Next call with new mtimeMs hits again.
      const afterRefresh = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(afterRefresh.status, 0, afterRefresh.stderr);
      NodeAssert.equal(JSON.parse(afterRefresh.stdout).statCacheHit, true);

      // Mutate file size -> must fail closed (cache miss, no network in --source cache).
      NodeFS.writeFileSync(dest, Buffer.concat([fixture.contents["linux-x64"], Buffer.from("!")]));
      const afterSize = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(afterSize.status, 1);
      NodeAssert.match(afterSize.stderr, /No cached sidecar/);
    });
  },
);

NodeTest.test(
  "ensure-sidecar stat-cache invalidates on expectedSha256 or lockVersion change (fail-closed)",
  async () => {
    await withTempDir("sap-ade-ensure-stat-lock-", async (root) => {
      const fixture = writeFixture(root, { version: "1.3.4" });
      const outDir = NodePath.join(root, "bin");
      const cacheDir = NodePath.join(root, "cache");
      const dest = NodePath.join(outDir, ...fixture.targets["linux-x64"].file.split("/"));
      NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
      NodeFS.writeFileSync(dest, fixture.contents["linux-x64"], { mode: 0o755 });

      const baseArgs = [
        "--target",
        "linux-x64",
        "--source",
        "cache",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        cacheDir,
        "--json",
      ];

      NodeAssert.equal((await runEnsureInProcess(baseArgs)).status, 0);
      NodeAssert.equal(JSON.parse((await runEnsureInProcess(baseArgs)).stdout).statCacheHit, true);

      // Update lock to a new expectedSha256 and version -> must fail closed.
      const nextFixture = makeFixture({
        version: "1.3.5",
        binaries: { "linux-x64": Buffer.from("different-sidecar-bytes-1.3.5", "utf8") },
      });
      NodeFS.writeFileSync(fixture.lockPath, `${JSON.stringify(nextFixture.lock, null, 2)}\n`);
      const afterLockChange = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(afterLockChange.status, 1);
      NodeAssert.match(afterLockChange.stderr, /No cached sidecar/);
    });
  },
);

NodeTest.test(
  "ensure-sidecar stat-cache recovers from corrupt stamp via full SHA-256",
  async () => {
    await withTempDir("sap-ade-ensure-stat-corrupt-", async (root) => {
      const fixture = writeFixture(root);
      const outDir = NodePath.join(root, "bin");
      const cacheDir = NodePath.join(root, "cache");
      const dest = NodePath.join(outDir, ...fixture.targets["linux-x64"].file.split("/"));
      NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
      NodeFS.writeFileSync(dest, fixture.contents["linux-x64"], { mode: 0o755 });

      const stampPath = resolveVerificationStampPath(cacheDir, "linux-x64", dest);
      NodeFS.mkdirSync(NodePath.dirname(stampPath), { recursive: true });
      NodeFS.writeFileSync(stampPath, "{corrupt-json", "utf8");

      const baseArgs = [
        "--target",
        "linux-x64",
        "--source",
        "auto",
        "--lock",
        fixture.lockPath,
        "--out-dir",
        outDir,
        "--cache-dir",
        cacheDir,
        "--json",
      ];

      const recovered = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(recovered.status, 0, recovered.stderr);
      const recoveredReport = JSON.parse(recovered.stdout);
      NodeAssert.equal(recoveredReport.source, "existing");
      NodeAssert.equal(recoveredReport.statCacheHit, false);

      // Subsequent run hits the healed stamp.
      const healed = await runEnsureInProcess(baseArgs);
      NodeAssert.equal(healed.status, 0, healed.stderr);
      NodeAssert.equal(JSON.parse(healed.stdout).statCacheHit, true);
    });
  },
);
