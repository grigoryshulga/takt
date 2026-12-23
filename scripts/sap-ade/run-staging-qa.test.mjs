import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { discoverSapAdeE2eSpecs } from "./run-e2e.mjs";
import { buildDryRunPlan, runCli } from "./run-staging-qa.mjs";
import {
  ALL_SCENARIOS,
  DEFAULT_CLASS_NAME,
  DEFAULT_CLIENT,
  DEFAULT_OUT_DIR,
  DEFAULT_SEARCH_QUERY,
  DEFAULT_STAGING_PORT,
  DEFAULT_TABLE_NAME,
  PRODUCTION_SERVER_PORT,
  StagingQaConfigError,
  assertIsolatedBaseDir,
  assertPortAvailable,
  resolveStagingQaConfig,
} from "./staging-qa/config.mjs";
import {
  deriveForbiddenDomainsFromHostnames,
  scanVisibleTextForLeaks,
} from "./staging-qa/dom-gate.mjs";
import {
  StagingQaIsolationError,
  assertGitWorkingTreeClean,
  backupSqliteDatabase,
  copyRequiredSecrets,
  prepareIsolatedStagingHome,
  resolveWorkspaceVpBinary,
  sanitizeSapStateSqlite,
  sapAdeSecretFilename,
  verifyDevOnlySqlite,
} from "./staging-qa/isolation.mjs";
import {
  createReadOnlyMonitor,
  inspectSapRequestForWriteViolation,
} from "./staging-qa/read-only-guard.mjs";
import {
  buildStagingQaReport,
  createScenarioResult,
  validateReportSchema,
  writeReportAtomic,
} from "./staging-qa/report.mjs";
import { SERVER_READY_PATH, buildStagingChildEnv } from "./staging-qa/server-lifecycle.mjs";

const REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);

function withTempDir(prefix, fn) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    });
}

function createSampleSapStateDb(dbPath, rows) {
  NodeFS.mkdirSync(NodePath.dirname(dbPath), { recursive: true });
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec(`CREATE TABLE sap_ade_kv (
      key TEXT PRIMARY KEY NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;`);
    const insert = db.prepare(
      "INSERT INTO sap_ade_kv (key, value_json, updated_at) VALUES (?, ?, ?)",
    );
    const fixedTimestamp = 1_700_000_000_000;
    for (const [key, value] of Object.entries(rows)) {
      insert.run(key, JSON.stringify(value), fixedTimestamp);
    }
  } finally {
    db.close();
  }
}

NodeTest.describe("staging QA config & CLI parsing", () => {
  NodeTest.it("resolves default parameters cleanly", () => {
    const config = resolveStagingQaConfig([], {
      cwd: "/tmp/work",
      homeDir: "/home/tester",
    });
    NodeAssert.equal(config.help, false);
    NodeAssert.equal(config.dryRun, false);
    NodeAssert.equal(config.port, DEFAULT_STAGING_PORT);
    NodeAssert.deepEqual(config.themes, ["dark", "light"]);
    NodeAssert.deepEqual(config.scenarios, ALL_SCENARIOS);
    NodeAssert.equal(config.className, DEFAULT_CLASS_NAME);
    NodeAssert.equal(config.tableName, DEFAULT_TABLE_NAME);
    NodeAssert.equal(config.tableSecondary, null);
    NodeAssert.equal(config.searchQuery, DEFAULT_SEARCH_QUERY);
    NodeAssert.equal(config.client, DEFAULT_CLIENT);
    NodeAssert.equal(config.sourceHome, "/home/tester/.t3-sap-ade");
    NodeAssert.equal(config.outDir, DEFAULT_OUT_DIR);
  });

  NodeTest.it("merges --config JSON with CLI flag precedence", async () => {
    await withTempDir("takt-qa-cfg-", (dir) => {
      const cfgPath = NodePath.join(dir, "staging-qa.local.json");
      NodeFS.writeFileSync(
        cfgPath,
        JSON.stringify({
          port: 3781,
          themes: ["light"],
          scenarios: ["B01", "B06"],
          class: "zcl_demo",
          table: "mara",
          tableSecondary: "vttk",
          searchQuery: "ZCL_DEMO*",
          client: "100",
          outDir: NodePath.join(dir, "from-config"),
        }),
      );
      const config = resolveStagingQaConfig(
        [
          "--config",
          cfgPath,
          "--port",
          "3785",
          "--themes",
          "dark,light",
          "--scenarios",
          "B01,B04,B09",
          "--class",
          "cl_abap_typedescr",
          "--dry-run",
        ],
        { cwd: dir, homeDir: dir },
      );
      NodeAssert.equal(config.port, 3785);
      NodeAssert.deepEqual(config.themes, ["dark", "light"]);
      NodeAssert.deepEqual(config.scenarios, ["B01", "B04", "B09"]);
      NodeAssert.equal(config.className, "CL_ABAP_TYPEDESCR");
      NodeAssert.equal(config.tableName, "MARA");
      NodeAssert.equal(config.tableSecondary, "VTTK");
      NodeAssert.equal(config.searchQuery, "ZCL_DEMO*");
      NodeAssert.equal(config.dryRun, true);
      NodeAssert.equal(config.outDir, NodePath.join(dir, "from-config"));
    });
  });

  NodeTest.it("fails closed on production port 3774, unknown flags, and invalid scenarios", () => {
    NodeAssert.throws(
      () => resolveStagingQaConfig(["--port", String(PRODUCTION_SERVER_PORT)]),
      (error) =>
        error instanceof StagingQaConfigError && error.code === "FORBIDDEN_PRODUCTION_PORT",
    );
    NodeAssert.throws(
      () => resolveStagingQaConfig(["--scenarios", "B01,B99"]),
      (error) => error instanceof StagingQaConfigError && error.code === "INVALID_SCENARIOS",
    );
    NodeAssert.throws(
      () => resolveStagingQaConfig(["--themes", "solarized"]),
      (error) => error instanceof StagingQaConfigError && error.code === "INVALID_THEMES",
    );
    NodeAssert.throws(
      () => resolveStagingQaConfig(["--unknown-flag"]),
      (error) => error instanceof StagingQaConfigError && error.code === "UNKNOWN_OPTION",
    );
  });

  NodeTest.it(
    "fails closed when --base-dir overlaps --source-home in either direction",
    async () => {
      await withTempDir("takt-qa-paths-", (dir) => {
        const sourceHome = NodePath.join(dir, ".t3-sap-ade");
        NodeFS.mkdirSync(sourceHome, { recursive: true });

        NodeAssert.throws(
          () => assertIsolatedBaseDir(sourceHome, sourceHome),
          (error) =>
            error instanceof StagingQaConfigError && error.code === "BASE_DIR_INSIDE_SOURCE_HOME",
        );
        NodeAssert.throws(
          () => assertIsolatedBaseDir(NodePath.join(sourceHome, "tmp-run"), sourceHome),
          (error) =>
            error instanceof StagingQaConfigError && error.code === "BASE_DIR_INSIDE_SOURCE_HOME",
        );
        NodeAssert.throws(
          () => assertIsolatedBaseDir(dir, sourceHome),
          (error) =>
            error instanceof StagingQaConfigError && error.code === "SOURCE_HOME_INSIDE_BASE_DIR",
        );

        const safeBaseDir = NodePath.join(dir, "isolated-staging");
        NodeAssert.doesNotThrow(() => assertIsolatedBaseDir(safeBaseDir, sourceHome));
      });
    },
  );

  NodeTest.it("fails closed when staging port is already occupied", async () => {
    const server = NodeNet.createServer();
    await new Promise((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, resolve));
    const address = server.address();
    const busyPort = typeof address === "object" && address ? address.port : 0;
    try {
      await NodeAssert.rejects(
        () => assertPortAvailable(busyPort),
        (error) => error instanceof StagingQaConfigError && error.code === "PORT_OCCUPIED",
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

NodeTest.describe("SQLite DEV-only sanitization & selective secret isolation", () => {
  NodeTest.it(
    "strips TEST/PRD contours and non-100 profiles without touching source DB",
    async () => {
      await withTempDir("takt-qa-sqlite-", (dir) => {
        const sourceDb = NodePath.join(dir, "source", "state.sqlite");
        const targetDb = NodePath.join(dir, "staging", "state.sqlite");

        createSampleSapStateDb(sourceDb, {
          "sap-settings": {
            schemaVersion: 2,
            revision: 4,
            profiles: [
              {
                id: "prof-erp",
                label: "ERP Landscape",
                system: "S4D",
                client: "100",
                baseUrl: "https://erp-dev.corp.example:44300",
                credentialKey: "cred-dev-100",
                defaultEnv: "DEV",
                environments: {
                  DEV: {
                    env: "DEV",
                    system: "S4D",
                    client: "100",
                    baseUrl: "https://erp-dev.corp.example:44300",
                    enabled: true,
                    credentialKey: "cred-dev-env",
                  },
                  TEST: {
                    env: "TEST",
                    system: "S4T",
                    client: "800",
                    baseUrl: "https://erp-test.corp.example:44300",
                    enabled: true,
                    credentialKey: "cred-test-800",
                  },
                  PRD: {
                    env: "PRD",
                    system: "S4P",
                    client: "500",
                    baseUrl: "https://erp-prd.corp.example:44300",
                    enabled: true,
                    credentialKey: "cred-prd-500",
                  },
                },
              },
              {
                id: "prof-test-only",
                label: "TEST Only 800",
                system: "S4T",
                client: "800",
                baseUrl: "https://erp-test.corp.example:44300",
                defaultEnv: "TEST",
                environments: {
                  TEST: {
                    env: "TEST",
                    system: "S4T",
                    client: "800",
                    baseUrl: "https://erp-test.corp.example:44300",
                    enabled: true,
                  },
                },
              },
              {
                id: "prof-dev-200",
                label: "DEV Client 200",
                system: "S4D",
                client: "200",
                baseUrl: "https://erp-dev200.corp.example:44300",
                defaultEnv: "DEV",
              },
            ],
          },
          "dataengine:index_meta:v1:prof-erp:DEV:S4D:T000": { ok: true },
          "dataengine:index_meta:v1:prof-erp:TEST:S4T:T000": { ok: true },
          "dataengine:index_meta:v1:prof-erp:PRD:S4P:T000": { ok: true },
          "sap-pr-profile-v1-prof-erp": { prs: [] },
          "sap-pr-profile-v1-prof-test-only": { prs: [] },
        });

        const backup = backupSqliteDatabase(sourceDb, targetDb);
        NodeAssert.equal(NodeFS.existsSync(backup.targetDbPath), true);

        const sanitized = sanitizeSapStateSqlite(targetDb, { targetClient: "100" });
        NodeAssert.equal(sanitized.keptProfiles.length, 1);
        NodeAssert.equal(sanitized.keptProfiles[0].id, "prof-erp");
        NodeAssert.deepEqual(sanitized.removedEnvNames.sort(), ["PRD", "TEST"]);
        NodeAssert.deepEqual(sanitized.removedProfileIds.sort(), [
          "prof-dev-200",
          "prof-test-only",
        ]);
        NodeAssert.equal(sanitized.removedCacheKeys, 3);
        NodeAssert.deepEqual(sanitized.credentialKeys.sort(), ["cred-dev-100", "cred-dev-env"]);

        const verification = verifyDevOnlySqlite(targetDb, "100");
        NodeAssert.equal(verification.ok, true);
        NodeAssert.equal(verification.devProfileCount, 1);
        NodeAssert.deepEqual(verification.violations, []);

        // Verify source DB was never modified.
        const srcDb = new NodeSqlite.DatabaseSync(sourceDb, { readOnly: true });
        try {
          const srcSettings = JSON.parse(
            srcDb.prepare("SELECT value_json FROM sap_ade_kv WHERE key = 'sap-settings'").get()
              .value_json,
          );
          NodeAssert.equal(srcSettings.profiles.length, 3);
          NodeAssert.deepEqual(Object.keys(srcSettings.profiles[0].environments).sort(), [
            "DEV",
            "PRD",
            "TEST",
          ]);
        } finally {
          srcDb.close();
        }
      });
    },
  );

  NodeTest.it("fails closed when no DEV client 100 profile remains after pruning", async () => {
    await withTempDir("takt-qa-nodev-", (dir) => {
      const dbPath = NodePath.join(dir, "state.sqlite");
      createSampleSapStateDb(dbPath, {
        "sap-settings": {
          profiles: [
            {
              id: "prof-test",
              label: "TEST Only",
              client: "800",
              defaultEnv: "TEST",
            },
          ],
        },
      });
      NodeAssert.throws(
        () => sanitizeSapStateSqlite(dbPath, { targetClient: "100" }),
        (error) => error instanceof StagingQaIsolationError && error.code === "NO_DEV_PROFILE",
      );
    });
  });

  NodeTest.it(
    "cleans up copied artifacts inside explicit --base-dir when isolation setup fails",
    async () => {
      await withTempDir("takt-qa-explicit-fail-", (dir) => {
        const sourceHome = NodePath.join(dir, "source-home");
        const explicitBase = NodePath.join(dir, "explicit-base");
        NodeFS.mkdirSync(explicitBase, { recursive: true });
        createSampleSapStateDb(NodePath.join(sourceHome, "userdata", "sap-ade", "state.sqlite"), {
          "sap-settings": {
            profiles: [
              {
                id: "only-test",
                label: "TEST Only",
                client: "800",
                defaultEnv: "TEST",
              },
            ],
          },
        });

        NodeAssert.throws(
          () =>
            prepareIsolatedStagingHome({
              sourceHome,
              explicitBaseDir: explicitBase,
              targetClient: "100",
            }),
          (error) => error instanceof StagingQaIsolationError && error.code === "NO_DEV_PROFILE",
        );
        NodeAssert.equal(NodeFS.existsSync(NodePath.join(explicitBase, "userdata")), false);
      });
    },
  );

  NodeTest.it(
    "prefers verified DEV profile with stored credentials when multiple exist",
    async () => {
      await withTempDir("takt-qa-pref-", (dir) => {
        const dbPath = NodePath.join(dir, "state.sqlite");
        createSampleSapStateDb(dbPath, {
          "sap-settings": {
            profiles: [
              {
                id: "unverified-first",
                label: "Unverified DEV",
                client: "100",
                defaultEnv: "DEV",
              },
              {
                id: "verified-second",
                label: "Verified DEV",
                client: "100",
                defaultEnv: "DEV",
                verification: "verified",
                credentialKey: "cred-verified-dev",
              },
            ],
          },
        });
        const sanitized = sanitizeSapStateSqlite(dbPath, { targetClient: "100" });
        NodeAssert.equal(sanitized.keptProfiles[0].id, "verified-second");
      });
    },
  );

  NodeTest.it("copies only DEV secrets and referenced t3-secret files", async () => {
    await withTempDir("takt-qa-secrets-", (dir) => {
      const srcSecrets = NodePath.join(dir, "src-secrets");
      const dstSecrets = NodePath.join(dir, "dst-secrets");
      NodeFS.mkdirSync(srcSecrets, { recursive: true });

      const devFile = sapAdeSecretFilename("cred-dev-100");
      const testFile = sapAdeSecretFilename("cred-test-800");
      NodeFS.writeFileSync(
        NodePath.join(srcSecrets, devFile),
        JSON.stringify({ user: "DEVUSER", password: "t3-secret:shared-dev-pass" }),
      );
      NodeFS.writeFileSync(NodePath.join(srcSecrets, "shared-dev-pass.bin"), "secret-bytes");
      NodeFS.writeFileSync(
        NodePath.join(srcSecrets, testFile),
        JSON.stringify({ user: "TESTUSER", password: "must-not-be-copied" }),
      );

      const copied = copyRequiredSecrets({
        sourceSecretsDir: srcSecrets,
        targetSecretsDir: dstSecrets,
        credentialKeys: ["cred-dev-100"],
      });
      NodeAssert.deepEqual(copied, { primary: 1, referenced: 1 });
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dstSecrets, devFile)), true);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dstSecrets, "shared-dev-pass.bin")), true);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(dstSecrets, testFile)), false);
    });
  });
});

NodeTest.describe("read-only firewall & DOM text leak scanner", () => {
  NodeTest.it(
    "allows read-only DEV RPCs/MCP tools and blocks mutations or non-DEV targetEnv",
    () => {
      NodeAssert.equal(
        inspectSapRequestForWriteViolation({
          url: "http://127.0.0.1:5740/api/sap-ade/rpc/sap.table.data",
          method: "POST",
          postData: JSON.stringify({ params: { tableName: "T000", targetEnv: "DEV" } }),
        }),
        null,
      );
      NodeAssert.equal(
        inspectSapRequestForWriteViolation({
          url: "http://127.0.0.1:5740/api/sap-ade/rpc/sap.atc.check",
          method: "POST",
          postData: JSON.stringify({
            params: { objectName: "CL_ABAP_TYPEDESCR", targetEnv: "DEV" },
          }),
        }),
        null,
      );

      const mergeViolation = inspectSapRequestForWriteViolation({
        url: "http://127.0.0.1:5740/api/sap-ade/rpc/sap.pr.merge",
        method: "POST",
        postData: JSON.stringify({ params: { prNumber: 1 } }),
      });
      NodeAssert.equal(mergeViolation?.kind, "mutating-sap-rpc");

      const envViolation = inspectSapRequestForWriteViolation({
        url: "http://127.0.0.1:5740/api/sap-ade/rpc/sap.table.data",
        method: "POST",
        postData: JSON.stringify({ params: { tableName: "T000", targetEnv: "TEST" } }),
      });
      NodeAssert.equal(envViolation?.kind, "forbidden-target-env");

      const mcpCommitViolation = inspectSapRequestForWriteViolation({
        url: "http://127.0.0.1:5740/mcp/sap-ade",
        method: "POST",
        postData: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "sap_pr_commit", arguments: {} },
        }),
      });
      NodeAssert.equal(mcpCommitViolation?.kind, "mutating-mcp-tool");

      const monitor = createReadOnlyMonitor({ allowedEnv: "DEV" });
      monitor.checkRequest({
        url: "http://127.0.0.1:5740/api/sap-ade/rpc/sap.createTransport",
        method: "POST",
        postData: "{}",
      });
      NodeAssert.equal(monitor.violations.length, 1);
    },
  );

  NodeTest.it(
    "detects DEV/100, TEST/800, QAS, and extracted corporate hostnames in visible text",
    () => {
      const domains = deriveForbiddenDomainsFromHostnames(["sap-dev.acme.internal"]);
      const leaks = scanVisibleTextForLeaks(
        "Connected to DEV/100 and QAS via sap-dev.acme.internal",
        { forbiddenDomains: domains },
      );
      NodeAssert.equal(leaks.length >= 3, true);
      NodeAssert.deepEqual(
        scanVisibleTextForLeaks("Connected to DEV — CL_ABAP_TYPEDESCR (T000)", {
          forbiddenDomains: domains,
        }),
        [],
      );
    },
  );
});

NodeTest.describe("report.json schema & dry-run end-to-end", () => {
  NodeTest.it(
    "validates structured report schema and enforces fail-closed overallStatus",
    async () => {
      await withTempDir("takt-qa-report-", (dir) => {
        const passReport = buildStagingQaReport({
          version: "1.5.0",
          commit: "abc1234",
          sidecarVersion: "1.5.0",
          startedAt: "2026-12-23T10:00:00.000Z",
          finishedAt: "2026-12-23T10:01:00.000Z",
          themes: ["dark", "light"],
          scenarios: [
            createScenarioResult({
              id: "B01",
              theme: "dark",
              status: "pass",
              durationMs: 1200,
              assertions: [{ name: "health ok", passed: true }],
              screenshots: [NodePath.join(dir, "dark", "B01.png")],
            }),
            createScenarioResult({
              id: "B08",
              theme: "dark",
              status: "blocked",
              durationMs: 400,
              assertions: [{ name: "sidecar payload ok", passed: true }],
              reason: "Requires live chat turn",
            }),
          ],
          readOnlyViolations: [],
          teardownVerified: true,
        });

        NodeAssert.equal(passReport.overallStatus, "pass");
        NodeAssert.equal(validateReportSchema(passReport).ok, true);

        const writtenPath = writeReportAtomic(dir, passReport);
        const reread = JSON.parse(NodeFS.readFileSync(writtenPath, "utf8"));
        NodeAssert.equal(reread.overallStatus, "pass");
        NodeAssert.equal(reread.teardownVerified, true);

        const failedTeardownReport = buildStagingQaReport({
          ...passReport,
          teardownVerified: false,
        });
        NodeAssert.equal(failedTeardownReport.overallStatus, "fail");

        // Tampering overallStatus to pass while teardownVerified is false fails validation.
        const tampered = { ...failedTeardownReport, overallStatus: "pass" };
        NodeAssert.equal(validateReportSchema(tampered).ok, false);
      });
    },
  );

  NodeTest.it("executes --dry-run against isolated synthetic repo without live SAP", async () => {
    await withTempDir("takt-qa-dryrun-", async (dir) => {
      const fakeRepo = NodePath.join(dir, "repo");
      const fakeSourceHome = NodePath.join(dir, "source-home");
      const outDir = NodePath.join(dir, "out");

      // Create fake clean git repo with node_modules/.bin/vp and a synthetic sidecar matching sidecar.lock.json.
      NodeFS.mkdirSync(NodePath.join(fakeRepo, "node_modules", ".bin"), { recursive: true });
      const vpPath = NodePath.join(fakeRepo, "node_modules", ".bin", "vp");
      NodeFS.writeFileSync(vpPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

      const target = `${NodeProcess.platform}-${NodeProcess.arch}`;
      const binName = NodeProcess.platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
      const sidecarBinPath = NodePath.join(
        fakeRepo,
        "packages",
        "sap-ade-core",
        "bin",
        target,
        binName,
      );
      NodeFS.mkdirSync(NodePath.dirname(sidecarBinPath), { recursive: true });
      const sidecarScript = "#!/bin/sh\necho 'sap-ade-sidecar 1.5.0'\n";
      NodeFS.writeFileSync(sidecarBinPath, sidecarScript, { mode: 0o755 });
      const sidecarBytes = NodeFS.readFileSync(sidecarBinPath);
      const sidecarSha = NodeCrypto.createHash("sha256").update(sidecarBytes).digest("hex");

      const makeTargetEntry = (t) => {
        const file = `${t}/${t.startsWith("win32-") ? "sap-ade-sidecar.exe" : "sap-ade-sidecar"}`;
        const pkg = `sap-ade-sidecar-${t}${t.startsWith("win32-") ? ".exe" : ""}`;
        return {
          file,
          packageFileName: pkg,
          sha256: t === target ? sidecarSha : "0".repeat(64),
          size: t === target ? sidecarBytes.byteLength : 1234,
        };
      };

      NodeFS.writeFileSync(
        NodePath.join(fakeRepo, "package.json"),
        JSON.stringify({ name: "fake-takt", version: "1.5.0" }),
      );
      NodeFS.writeFileSync(
        NodePath.join(fakeRepo, "packages", "sap-ade-core", "sidecar.lock.json"),
        JSON.stringify({
          schemaVersion: 1,
          version: "1.5.0",
          sourceHash: "a".repeat(64),
          packageName: "takt-core-sidecar",
          gitlabProjectPath: "agents/sap-ade/takt-core",
          githubReleaseTag: "takt-core-sidecar-v1.5.0",
          targets: {
            "darwin-arm64": makeTargetEntry("darwin-arm64"),
            "linux-x64": makeTargetEntry("linux-x64"),
            "win32-x64": makeTargetEntry("win32-x64"),
          },
        }),
      );
      NodeFS.writeFileSync(
        NodePath.join(fakeRepo, ".gitignore"),
        "node_modules\npackages/sap-ade-core/bin/\n",
      );

      const runGit = (args) =>
        NodeChildProcess.spawnSync("git", args, { cwd: fakeRepo, encoding: "utf8" });
      runGit(["init", "--quiet", "--initial-branch=main"]);
      runGit(["add", "."]);
      runGit([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--quiet",
        "-m",
        "init",
      ]);

      NodeAssert.equal(resolveWorkspaceVpBinary(fakeRepo), vpPath);
      NodeAssert.equal(assertGitWorkingTreeClean(fakeRepo).clean, true);

      createSampleSapStateDb(NodePath.join(fakeSourceHome, "userdata", "sap-ade", "state.sqlite"), {
        "sap-settings": {
          profiles: [
            {
              id: "dev-1",
              label: "Synthetic DEV 100",
              client: "100",
              defaultEnv: "DEV",
              environments: {
                DEV: { env: "DEV", client: "100", enabled: true },
                TEST: { env: "TEST", client: "800", enabled: true },
              },
            },
          ],
        },
      });

      const config = resolveStagingQaConfig(
        [
          "--port",
          "3791",
          "--themes",
          "dark,light",
          "--scenarios",
          "all",
          "--source-home",
          fakeSourceHome,
          "--out",
          outDir,
          "--dry-run",
        ],
        { cwd: fakeRepo, homeDir: dir },
      );

      const plan = await buildDryRunPlan(config, {
        repoRoot: fakeRepo,
        materializeSidecar: false,
      });
      NodeAssert.equal(plan.mode, "dry-run");
      NodeAssert.equal(plan.ok, true);
      NodeAssert.equal(plan.sidecar.actualVersion, "1.5.0");
      NodeAssert.equal(plan.isolation.devProfilesEligible, 1);
      NodeAssert.deepEqual(plan.isolation.strippedEnvironments, ["TEST"]);
      NodeAssert.equal(plan.isolation.verifiedDevOnly, true);
      NodeAssert.equal(plan.executionPlan.length, 18);

      let capturedOut = "";
      let capturedErr = "";
      const exitCode = await runCli(
        ["--port", "3791", "--source-home", fakeSourceHome, "--out", outDir, "--dry-run"],
        {
          repoRoot: fakeRepo,
          stdout: { write: (chunk) => (capturedOut += chunk) },
          stderr: { write: (chunk) => (capturedErr += chunk) },
        },
      );
      NodeAssert.equal(exitCode, 0);
      NodeAssert.equal(capturedErr, "");
      const parsedOut = JSON.parse(capturedOut);
      NodeAssert.equal(parsedOut.mode, "dry-run");
      NodeAssert.equal(parsedOut.ok, true);
      NodeAssert.equal(parsedOut.isolation.verifiedDevOnly, true);

      // Fail-closed exit code 2 when targeting production port 3774.
      let errPort = "";
      const prodPortExit = await runCli(["--port", "3774", "--dry-run"], {
        repoRoot: fakeRepo,
        stdout: { write: () => {} },
        stderr: { write: (chunk) => (errPort += chunk) },
      });
      NodeAssert.equal(prodPortExit, 2);
      NodeAssert.match(errPort, /3774/);
    });
  });

  NodeTest.it(
    "uses unauthenticated environment probe and enables sap_ade feature flag in childEnv",
    () => {
      NodeAssert.equal(SERVER_READY_PATH, "/.well-known/t3/environment");
      const env = buildStagingChildEnv({
        baseEnv: { PATH: "/usr/bin", VITE_HTTP_URL: "http://stale:1234", HOST: "0.0.0.0" },
        vpBinaryPath: "/repo/node_modules/.bin/vp",
        sidecarPath: "/repo/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
        baseDir: "/tmp/staging-base",
        serverPort: 3775,
        webPort: 5740,
        webOrigin: "http://127.0.0.1:5740",
        platform: "linux",
      });
      NodeAssert.equal(env.T3CODE_FEATURE_FLAGS, "sap_ade");
      NodeAssert.equal(env.SAP_ADE_ENGINE, "go");
      NodeAssert.equal(env.T3CODE_HOME, "/tmp/staging-base");
      NodeAssert.equal(env.T3CODE_PORT, "3775");
      NodeAssert.equal(env.PORT, "5740");
      NodeAssert.equal(env.T3CODE_SINGLE_ORIGIN_DEV, "1");
      NodeAssert.equal(env.VITE_HTTP_URL, undefined);
      NodeAssert.equal(env.HOST, undefined);
      NodeAssert.equal(env.T3CODE_PORT_OFFSET, "7");
      NodeAssert.equal(env.PATH.startsWith("/repo/node_modules/.bin:"), true);

      const envWithExisting = buildStagingChildEnv({
        baseEnv: { PATH: "/usr/bin", T3CODE_FEATURE_FLAGS: "secret_providers,sap_ade=false" },
        vpBinaryPath: "/repo/node_modules/.bin/vp",
        sidecarPath: "/repo/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
        baseDir: "/tmp/staging-base",
        serverPort: 3775,
        webPort: 5740,
        webOrigin: "http://127.0.0.1:5740",
        platform: "linux",
      });
      NodeAssert.equal(envWithExisting.T3CODE_FEATURE_FLAGS, "secret_providers,sap_ade");
    },
  );

  NodeTest.it("keeps staging QA files excluded from discoverSapAdeE2eSpecs()", () => {
    const specs = discoverSapAdeE2eSpecs(NodePath.join(REPO_ROOT, "scripts"));
    NodeAssert.equal(
      specs.some((spec) => spec.includes("staging-qa")),
      false,
    );
  });
});
