import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  buildMissingSidecarMessage,
  buildSapAdeE2eArgs,
  discoverSapAdeE2eSpecs,
  resolveSapAdeE2eEnv,
} from "./run-e2e.mjs";

const THREE_SPECS = [
  "scenarios/sap-ade-pr-smoke.e2e.ts",
  "scenarios/sap-ade-smoke.e2e.ts",
  "scenarios/sap-ade-extra-smoke.e2e.ts",
];

NodeTest.describe("buildSapAdeE2eArgs", () => {
  NodeTest.it(
    "runs all discovered specs in parallel with default target, workers (3 on >=4 cores), video, and trace",
    () => {
      const args = buildSapAdeE2eArgs([], {}, THREE_SPECS, 8);
      NodeAssert.deepEqual(args, [
        "run",
        ...THREE_SPECS,
        "--target",
        "web",
        "--workers",
        "3",
        "--video",
        "off",
        "--trace",
        "retain-on-failure",
      ]);
    },
  );

  NodeTest.it("caps default workers at 2 on low-CPU hosts (<= 3 cores)", () => {
    for (const cores of [1, 2, 3]) {
      const args = buildSapAdeE2eArgs([], {}, THREE_SPECS, cores);
      const workersIdx = args.indexOf("--workers");
      NodeAssert.equal(args[workersIdx + 1], "2", `expected 2 workers for ${cores} cores`);
    }
    const singleSpecArgs = buildSapAdeE2eArgs([], {}, [THREE_SPECS[0]], 2);
    NodeAssert.equal(singleSpecArgs[singleSpecArgs.indexOf("--workers") + 1], "1");
  });

  NodeTest.it(
    "caps default workers at 3 when more than 3 specs are discovered on >=4 cores",
    () => {
      const specs = [...THREE_SPECS, "scenarios/sap-ade-extra.e2e.ts"];
      const args = buildSapAdeE2eArgs([], {}, specs, 8);
      const workersIdx = args.indexOf("--workers");
      NodeAssert.equal(args[workersIdx + 1], "3");
    },
  );

  NodeTest.it("does not mistake values of value-taking flags for positional spec paths", () => {
    const args = buildSapAdeE2eArgs(
      ["--", "--assertion-timeout", "30000", "--trace", "retain-on-failure", "--grep", "ST22"],
      {},
      THREE_SPECS,
      8,
    );
    NodeAssert.deepEqual(args, [
      "run",
      ...THREE_SPECS,
      "--target",
      "web",
      "--workers",
      "3",
      "--video",
      "off",
      "--assertion-timeout",
      "30000",
      "--trace",
      "retain-on-failure",
      "--grep",
      "ST22",
    ]);
  });

  NodeTest.it(
    "runs only explicit positional spec files and adjusts default workers to match count",
    () => {
      const args = buildSapAdeE2eArgs(["--", "scenarios/sap-ade-smoke.e2e.ts"], {}, THREE_SPECS);
      NodeAssert.deepEqual(args, [
        "run",
        "--target",
        "web",
        "--workers",
        "1",
        "--video",
        "off",
        "--trace",
        "retain-on-failure",
        "scenarios/sap-ade-smoke.e2e.ts",
      ]);
    },
  );

  NodeTest.it(
    "respects SAP_ADE_E2E_WORKERS env even on low-CPU hosts when --workers is not passed",
    () => {
      const args = buildSapAdeE2eArgs([], { SAP_ADE_E2E_WORKERS: "3" }, THREE_SPECS, 2);
      const workersIdx = args.indexOf("--workers");
      NodeAssert.equal(args[workersIdx + 1], "3");
    },
  );

  NodeTest.it("ignores invalid SAP_ADE_E2E_WORKERS values and falls back to spec count", () => {
    for (const invalid of ["0", "-2", "abc", "", "2.5"]) {
      const args = buildSapAdeE2eArgs([], { SAP_ADE_E2E_WORKERS: invalid }, THREE_SPECS, 8);
      const workersIdx = args.indexOf("--workers");
      NodeAssert.equal(
        args[workersIdx + 1],
        "3",
        `expected fallback for ${JSON.stringify(invalid)}`,
      );
    }
  });

  NodeTest.it(
    "preserves explicit CLI overrides for --target, --workers, --video, and --trace",
    () => {
      const args = buildSapAdeE2eArgs(
        ["--target=ios", "--workers=1", "--video", "on", "--trace=off", "--output", "tmp/out"],
        { SAP_ADE_E2E_WORKERS: "4" },
        THREE_SPECS,
      );
      NodeAssert.deepEqual(args, [
        "run",
        ...THREE_SPECS,
        "--target=ios",
        "--workers=1",
        "--video",
        "on",
        "--trace=off",
        "--output",
        "tmp/out",
      ]);
    },
  );

  NodeTest.it("recognizes -j as an explicit workers override", () => {
    const args = buildSapAdeE2eArgs(["-j", "2"], {}, THREE_SPECS);
    NodeAssert.equal(args.includes("--workers"), false);
    NodeAssert.deepEqual(args.slice(0, 4), ["run", ...THREE_SPECS]);
  });

  NodeTest.it(
    "defaults to 1 worker when --shard is passed to avoid CPU contention inside CI shards",
    () => {
      const spaceArgs = buildSapAdeE2eArgs(["--shard", "2/4"], {}, THREE_SPECS, 8);
      NodeAssert.equal(spaceArgs[spaceArgs.indexOf("--workers") + 1], "1");
      NodeAssert.deepEqual(spaceArgs.slice(0, 4), ["run", ...THREE_SPECS]);

      const eqArgs = buildSapAdeE2eArgs(["--shard=1/3"], {}, THREE_SPECS, 8);
      NodeAssert.equal(eqArgs[eqArgs.indexOf("--workers") + 1], "1");
    },
  );

  NodeTest.it(
    "allows explicit --workers and SAP_ADE_E2E_WORKERS to override sharded default",
    () => {
      const cliOverride = buildSapAdeE2eArgs(
        ["--shard", "2/4", "--workers", "2"],
        {},
        THREE_SPECS,
        8,
      );
      NodeAssert.equal(cliOverride[cliOverride.indexOf("--workers") + 1], "2");

      const envOverride = buildSapAdeE2eArgs(
        ["--shard", "2/4"],
        { SAP_ADE_E2E_WORKERS: "2" },
        THREE_SPECS,
        8,
      );
      NodeAssert.equal(envOverride[envOverride.indexOf("--workers") + 1], "2");
    },
  );

  NodeTest.it("discovers existing sap-ade-*.e2e.ts specs sorted by name", () => {
    const discovered = discoverSapAdeE2eSpecs();
    NodeAssert.equal(Array.isArray(discovered), true);
    NodeAssert.equal(
      discovered.every((spec) => /^scenarios\/sap-ade-.*\.e2e\.ts$/.test(spec)),
      true,
    );
    const sorted = [...discovered].sort((a, b) => a.localeCompare(b, "en"));
    NodeAssert.deepEqual(discovered, sorted);
  });
});

NodeTest.test("buildMissingSidecarMessage points at ensure-sidecar for the host target", () => {
  const message = buildMissingSidecarMessage(
    "/repo/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
    {
      platform: "linux",
      arch: "x64",
    },
  );
  NodeAssert.match(message, /requires the real compiled Go sidecar/);
  NodeAssert.match(
    message,
    /node scripts\/sap-ade\/ensure-sidecar\.mjs --target linux-x64 --source auto/,
  );
  NodeAssert.match(message, /--source local-build/);
});

NodeTest.describe("resolveSapAdeE2eEnv", () => {
  const GIB = 1024 ** 3;

  NodeTest.it("disables T3CODE_BUNDLED_DEV by default on hosts with < 14 GiB RAM", () => {
    const env = resolveSapAdeE2eEnv({}, 8 * GIB);
    NodeAssert.equal(env.E2E_TELEMETRY_DISABLED, "1");
    NodeAssert.equal(env.SAP_ADE_ENGINE, "go");
    NodeAssert.equal(env.T3CODE_BUNDLED_DEV, "0");
    NodeAssert.equal(env.T3CODE_DEV_MEMORY_LIMIT_GB, "0");
    NodeAssert.deepEqual(env.T3_SCENARIO_INHERIT_ENV.split(","), [
      "SAP_ADE_ENGINE",
      "SAP_ADE_SIDECAR_PATH",
      "T3CODE_BUNDLED_DEV",
      "T3CODE_DEV_MEMORY_LIMIT_GB",
    ]);
  });

  NodeTest.it("enables T3CODE_BUNDLED_DEV=1 by default on hosts with >= 14 GiB RAM", () => {
    for (const totalMem of [14 * GIB, 16 * GIB, 32 * GIB]) {
      const env = resolveSapAdeE2eEnv({}, totalMem);
      NodeAssert.equal(env.T3CODE_BUNDLED_DEV, "1");
      NodeAssert.equal(env.T3CODE_DEV_MEMORY_LIMIT_GB, "0");
    }
  });

  NodeTest.it("disables T3CODE_BUNDLED_DEV by default on CI even with >= 14 GiB RAM", () => {
    for (const ciEnv of [{ CI: "true" }, { CI: "1" }, { GITHUB_ACTIONS: "true" }]) {
      const env = resolveSapAdeE2eEnv(ciEnv, 16 * GIB);
      NodeAssert.equal(env.T3CODE_BUNDLED_DEV, "0");
    }

    const explicitOnCi = resolveSapAdeE2eEnv({ CI: "true", T3CODE_BUNDLED_DEV: "1" }, 16 * GIB);
    NodeAssert.equal(explicitOnCi.T3CODE_BUNDLED_DEV, "1");
  });

  NodeTest.it("respects explicit T3CODE_BUNDLED_DEV overrides regardless of host RAM", () => {
    const enabledOnSmallHost = resolveSapAdeE2eEnv({ T3CODE_BUNDLED_DEV: "1" }, 8 * GIB);
    NodeAssert.equal(enabledOnSmallHost.T3CODE_BUNDLED_DEV, "1");

    const disabledOnLargeHost = resolveSapAdeE2eEnv(
      {
        T3CODE_BUNDLED_DEV: "0",
        T3_SCENARIO_INHERIT_ENV: "CUSTOM_VAR, SAP_ADE_ENGINE, T3CODE_BUNDLED_DEV",
      },
      32 * GIB,
    );
    NodeAssert.equal(disabledOnLargeHost.T3CODE_BUNDLED_DEV, "0");
    NodeAssert.deepEqual(disabledOnLargeHost.T3_SCENARIO_INHERIT_ENV.split(","), [
      "CUSTOM_VAR",
      "SAP_ADE_ENGINE",
      "T3CODE_BUNDLED_DEV",
      "SAP_ADE_SIDECAR_PATH",
      "T3CODE_DEV_MEMORY_LIMIT_GB",
    ]);
  });

  NodeTest.it(
    "respects explicit T3CODE_DEV_MEMORY_LIMIT_GB overrides and falls back to 0 on blank values",
    () => {
      const explicit = resolveSapAdeE2eEnv(
        {
          T3CODE_DEV_MEMORY_LIMIT_GB: " 7 ",
          T3_SCENARIO_INHERIT_ENV: "CUSTOM_VAR, T3CODE_DEV_MEMORY_LIMIT_GB",
        },
        8 * GIB,
      );
      NodeAssert.equal(explicit.T3CODE_DEV_MEMORY_LIMIT_GB, "7");
      NodeAssert.deepEqual(explicit.T3_SCENARIO_INHERIT_ENV.split(","), [
        "CUSTOM_VAR",
        "T3CODE_DEV_MEMORY_LIMIT_GB",
        "SAP_ADE_ENGINE",
        "SAP_ADE_SIDECAR_PATH",
        "T3CODE_BUNDLED_DEV",
      ]);

      const blank = resolveSapAdeE2eEnv({ T3CODE_DEV_MEMORY_LIMIT_GB: "   " }, 8 * GIB);
      NodeAssert.equal(blank.T3CODE_DEV_MEMORY_LIMIT_GB, "0");
    },
  );
});
