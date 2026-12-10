import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { buildSapAdeE2eArgs, discoverSapAdeE2eSpecs } from "./run-e2e.mjs";

const THREE_SPECS = [
  "scenarios/sap-ade-repository-diff.e2e.ts",
  "scenarios/sap-ade-views-hydration.e2e.ts",
  "scenarios/sap-ade-workbench.e2e.ts",
];

NodeTest.describe("buildSapAdeE2eArgs", () => {
  NodeTest.it(
    "runs all discovered specs in parallel with default target, workers, video, and trace",
    () => {
      const args = buildSapAdeE2eArgs([], {}, THREE_SPECS);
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

  NodeTest.it("caps default workers at 3 when more than 3 specs are discovered", () => {
    const specs = [...THREE_SPECS, "scenarios/sap-ade-extra.e2e.ts"];
    const args = buildSapAdeE2eArgs([], {}, specs);
    const workersIdx = args.indexOf("--workers");
    NodeAssert.equal(args[workersIdx + 1], "3");
  });

  NodeTest.it("does not mistake values of value-taking flags for positional spec paths", () => {
    const args = buildSapAdeE2eArgs(
      ["--", "--assertion-timeout", "30000", "--trace", "retain-on-failure", "--grep", "ST22"],
      {},
      THREE_SPECS,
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
      const args = buildSapAdeE2eArgs(
        ["--", "scenarios/sap-ade-views-hydration.e2e.ts"],
        {},
        THREE_SPECS,
      );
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
        "scenarios/sap-ade-views-hydration.e2e.ts",
      ]);
    },
  );

  NodeTest.it("respects SAP_ADE_E2E_WORKERS env when --workers is not passed on CLI", () => {
    const args = buildSapAdeE2eArgs([], { SAP_ADE_E2E_WORKERS: "2" }, THREE_SPECS);
    const workersIdx = args.indexOf("--workers");
    NodeAssert.equal(args[workersIdx + 1], "2");
  });

  NodeTest.it("ignores invalid SAP_ADE_E2E_WORKERS values and falls back to spec count", () => {
    for (const invalid of ["0", "-2", "abc", "", "2.5"]) {
      const args = buildSapAdeE2eArgs([], { SAP_ADE_E2E_WORKERS: invalid }, THREE_SPECS);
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
