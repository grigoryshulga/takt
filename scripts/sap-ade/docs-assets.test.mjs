import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import { expandHomeDir, parseCliArgs } from "./docs-assets/capture.mjs";
import {
  ALLOWED_SECTIONS,
  buildExpectedAssets,
  GIF_MAX_BYTES,
  SYNTHETIC_ENTITIES,
} from "./docs-assets/manifest.mjs";
import { scanFilesForLeaks, validateAssetsDirectory } from "./docs-assets/validate.mjs";

const THIS_DIR = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const GENERATOR_DIR = NodePath.join(THIS_DIR, "docs-assets");

NodeTest.test(
  "manifest enumerates all 68 expected Takt Docs v1.4.0 assets with exact dimensions",
  () => {
    const expected = buildExpectedAssets();
    NodeAssert.equal(expected.length, 68);

    const bySection = {
      hero: expected.filter((item) => item.section === "hero"),
      sap: expected.filter((item) => item.section === "sap"),
      t3: expected.filter((item) => item.section === "t3"),
      docs: expected.filter((item) => item.section === "docs"),
    };

    NodeAssert.equal(bySection.hero.length, 16);
    NodeAssert.equal(bySection.sap.length, 12);
    NodeAssert.equal(bySection.t3.length, 12);
    NodeAssert.equal(bySection.docs.length, 28);

    for (const item of bySection.hero) {
      NodeAssert.equal(item.width, 2400);
      NodeAssert.equal(item.height, 1440);
    }
    for (const item of bySection.sap) {
      NodeAssert.equal(item.width, 1392);
      NodeAssert.equal(item.height, 888);
    }
    for (const item of bySection.t3) {
      NodeAssert.equal(item.width, 1240);
      NodeAssert.equal(item.height, 792);
    }
    for (const item of bySection.docs) {
      NodeAssert.equal(item.width, 1440);
      NodeAssert.equal(item.height, 900);
    }

    NodeAssert.deepEqual(SYNTHETIC_ENTITIES.systems, ["DEV", "TEST", "PRD"]);

    const slotIds = new Set(expected.map((item) => item.slotId));
    for (const requiredSlot of [
      "hero-01-sap-objects",
      "hero-02-sap-transports",
      "hero-03-class-viewer",
      "hero-04-pr-post-atc",
      "sap-01-pr-post-atc",
      "sap-02-objects-transports",
      "docs-sap-panel",
      "docs-se16-table",
      "docs-mcp-app",
      "docs-pr-post-atc",
      "docs-settings-sap",
      "docs-settings-reporting",
      "docs-profile-switcher",
    ]) {
      NodeAssert.ok(slotIds.has(requiredSlot), `missing required v1.4.0 slot: ${requiredSlot}`);
    }
  },
);

NodeTest.test(
  "CLI arg parser handles defaults, tilde expansion, --only, and --validate-only",
  () => {
    const fakeHome = "/tmp/fake-home";
    NodeAssert.equal(
      expandHomeDir("~/takt-assets-drop", fakeHome),
      "/tmp/fake-home/takt-assets-drop",
    );
    NodeAssert.equal(expandHomeDir("~", fakeHome), fakeHome);

    const defaults = parseCliArgs([], fakeHome);
    NodeAssert.equal(defaults.outDir, "/tmp/fake-home/takt-assets-drop");
    NodeAssert.deepEqual(defaults.sections, ALLOWED_SECTIONS);
    NodeAssert.equal(defaults.validateOnly, false);

    const custom = parseCliArgs(
      ["--out", "~/drop-dir", "--only", "hero,sap", "--validate-only", "--skip-build"],
      fakeHome,
    );
    NodeAssert.equal(custom.outDir, "/tmp/fake-home/drop-dir");
    NodeAssert.deepEqual(custom.sections, ["hero", "sap"]);
    NodeAssert.equal(custom.validateOnly, true);
    NodeAssert.equal(custom.skipBuild, true);

    NodeAssert.throws(() => parseCliArgs(["--only", "unknown"], fakeHome), /Invalid section/);
    NodeAssert.throws(() => parseCliArgs(["--bad-flag"], fakeHome), /Unknown CLI flag/);
  },
);

NodeTest.test(
  "generator fixtures, manifest, README, and mock server pass sanitization check with 0 leaks",
  () => {
    const files = [
      NodePath.join(GENERATOR_DIR, "fixtures.mjs"),
      NodePath.join(GENERATOR_DIR, "mock-server.mjs"),
      NodePath.join(GENERATOR_DIR, "capture.mjs"),
      NodePath.join(GENERATOR_DIR, "README.md"),
    ];
    const findings = scanFilesForLeaks(files);
    NodeAssert.deepEqual(findings, []);

    const legacyCheckFiles = [...files, NodePath.join(GENERATOR_DIR, "manifest.mjs")];
    const forbiddenLegacyUi = [
      /DEV\s*\/\s*\d{3}/,
      /TEST\s*\/\s*\d{3}/,
      /PRD\s*\/\s*\d{3}/,
      /\bdev-100\b/,
      /\bsap-batch-steps-trigger\b/,
      /Ожидающие/,
      /Подтверждённые/,
      /Сводка/,
    ];
    for (const filePath of legacyCheckFiles) {
      const content = NodeFS.readFileSync(filePath, "utf8");
      for (const pattern of forbiddenLegacyUi) {
        NodeAssert.doesNotMatch(
          content,
          pattern,
          `legacy v1.3 pattern ${pattern} found in ${NodePath.basename(filePath)}`,
        );
      }
    }
  },
);

NodeTest.test(
  "sanitization scanner catches forbidden QAS, client numbers, and corporate domain leaks",
  () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-leak-test-"));
    try {
      const dirtyFile = NodePath.join(tmpDir, "dirty.txt");
      NodeFS.writeFileSync(
        dirtyFile,
        "System DEV / 100 and QAS/200 on https://sap-dev.example.corp/sap from /home/alice/repo\n",
        "utf8",
      );
      const findings = scanFilesForLeaks([dirtyFile]);
      NodeAssert.ok(findings.length >= 4);
      NodeAssert.ok(findings.some((item) => item.rule.includes("QAS")));
      NodeAssert.ok(findings.some((item) => item.rule.includes("client number")));
      NodeAssert.ok(findings.some((item) => item.rule.includes("home path")));

      const dashedClient = NodePath.join(tmpDir, "dashed.txt");
      NodeFS.writeFileSync(dashedClient, "profile dev-100\n", "utf8");
      NodeAssert.ok(
        scanFilesForLeaks([dashedClient]).some((item) => item.rule.includes("client number")),
      );

      const jsonClient = NodePath.join(tmpDir, "client.txt");
      NodeFS.writeFileSync(jsonClient, '{"client": "800"}\n', "utf8");
      NodeAssert.ok(
        scanFilesForLeaks([jsonClient]).some((item) => item.rule.includes("client number")),
      );
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("validator enforces exact dimensions, MP4 metadata, and 3MB GIF ceiling", () => {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-val-test-"));
  try {
    const sapAssets = buildExpectedAssets(["sap"]);
    for (const item of sapAssets) {
      const target = NodePath.join(tmpDir, item.relativePath);
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      NodeFS.writeFileSync(target, Buffer.alloc(1024, 1));
    }

    const okReport = validateAssetsDirectory({
      outDir: tmpDir,
      sections: ["sap"],
      probe: (filePath) => ({
        width: 1392,
        height: 888,
        codecName: filePath.endsWith(".mp4") ? "h264" : "png",
        pixFmt: filePath.endsWith(".mp4") ? "yuv420p" : "rgba",
        rFrameRate: "30/1",
        avgFrameRate: "30/1",
        durationSec: 5.5,
        sizeBytes: NodeFS.statSync(filePath).size,
      }),
    });
    NodeAssert.equal(okReport.ok, true);
    NodeAssert.equal(okReport.totalValid, 12);

    // Oversized GIF must fail validation.
    const gifTarget = NodePath.join(tmpDir, "sap/sap-01-pr-post-atc.gif");
    NodeFS.writeFileSync(gifTarget, Buffer.alloc(GIF_MAX_BYTES + 128, 2));
    const failReport = validateAssetsDirectory({
      outDir: tmpDir,
      sections: ["sap"],
      probe: (filePath) => ({
        width: 1392,
        height: 888,
        codecName: filePath.endsWith(".mp4") ? "h264" : "png",
        pixFmt: filePath.endsWith(".mp4") ? "yuv420p" : "rgba",
        rFrameRate: "30/1",
        avgFrameRate: "30/1",
        durationSec: 5.5,
        sizeBytes: NodeFS.statSync(filePath).size,
      }),
    });
    NodeAssert.equal(failReport.ok, false);
    NodeAssert.ok(failReport.errors.some((msg) => msg.includes("exceeds limit")));
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
});
