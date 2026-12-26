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

const GENERATOR_DIR = NodePath.join(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "docs-assets",
);

NodeTest.test("manifest enumerates all 68 expected Takt Docs assets with exact dimensions", () => {
  const expected = buildExpectedAssets();
  NodeAssert.equal(expected.length, 68);
  for (const [sec, count, w, h] of [
    ["hero", 16, 2400, 1440],
    ["sap", 12, 1392, 888],
    ["t3", 12, 1240, 792],
    ["docs", 28, 1440, 900],
  ]) {
    const items = expected.filter((item) => item.section === sec);
    NodeAssert.equal(items.length, count);
    NodeAssert.ok(items.every((item) => item.width === w && item.height === h));
  }
  NodeAssert.deepEqual(SYNTHETIC_ENTITIES.systems, ["DEV", "TEST", "PRD"]);
  const slotIds = new Set(expected.map((item) => item.slotId));
  for (const id of [
    "hero-01-sap-objects",
    "hero-04-pr-post-atc",
    "sap-01-pr-post-atc",
    "docs-sap-panel",
    "docs-se16-table",
    "docs-settings-sap",
    "docs-profile-switcher",
  ]) {
    NodeAssert.ok(slotIds.has(id), `missing required slot: ${id}`);
  }
});

NodeTest.test("CLI arg parser handles defaults, tilde expansion, --only, --validate-only", () => {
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
});

NodeTest.test("generator files pass sanitization check with 0 leaks and legacy patterns", () => {
  const scanFiles = ["capture.mjs", "validate.mjs", "README.md"].map((name) =>
    NodePath.join(GENERATOR_DIR, name),
  );
  NodeAssert.deepEqual(scanFilesForLeaks(scanFiles), []);
  for (const filePath of [...scanFiles, NodePath.join(GENERATOR_DIR, "manifest.mjs")]) {
    const content = NodeFS.readFileSync(filePath, "utf8");
    for (const pat of [
      /DEV\s*\/\s*\d{3}/,
      /TEST\s*\/\s*\d{3}/,
      /PRD\s*\/\s*\d{3}/,
      /\bdev-100\b/,
    ]) {
      NodeAssert.doesNotMatch(content, pat);
    }
  }
});

NodeTest.test(
  "sanitization scanner catches QAS, client numbers, and corporate domain leaks",
  () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-leak-test-"));
    try {
      for (const [name, content, ruleSub] of [
        [
          "dirty.txt",
          "System DEV / 100 and QAS/200 on https://sap-dev.example.corp/sap from /home/alice/repo\n",
          "QAS",
        ],
        ["dashed.txt", "profile dev-100\n", "client number"],
        ["client.txt", '{"client": "800"}\n', "client number"],
      ]) {
        const f = NodePath.join(tmpDir, name);
        NodeFS.writeFileSync(f, content, "utf8");
        NodeAssert.ok(scanFilesForLeaks([f]).some((item) => item.rule.includes(ruleSub)));
      }
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test("validator enforces exact dimensions, MP4 metadata, and 3MB GIF ceiling", () => {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-val-test-"));
  try {
    for (const item of buildExpectedAssets(["sap"])) {
      const target = NodePath.join(tmpDir, item.relativePath);
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      NodeFS.writeFileSync(target, Buffer.alloc(1024, 1));
    }
    const probe = (filePath) => ({
      width: 1392,
      height: 888,
      codecName: filePath.endsWith(".mp4") ? "h264" : "png",
      pixFmt: filePath.endsWith(".mp4") ? "yuv420p" : "rgba",
      rFrameRate: "30/1",
      avgFrameRate: "30/1",
      durationSec: 5.5,
      sizeBytes: NodeFS.statSync(filePath).size,
    });
    const okReport = validateAssetsDirectory({ outDir: tmpDir, sections: ["sap"], probe });
    NodeAssert.equal(okReport.ok, true);
    NodeAssert.equal(okReport.totalValid, 12);

    NodeFS.writeFileSync(
      NodePath.join(tmpDir, "sap/sap-01-pr-post-atc.gif"),
      Buffer.alloc(GIF_MAX_BYTES + 128, 2),
    );
    const failReport = validateAssetsDirectory({ outDir: tmpDir, sections: ["sap"], probe });
    NodeAssert.equal(failReport.ok, false);
    NodeAssert.ok(failReport.errors.some((msg) => msg.includes("exceeds limit")));
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
});
