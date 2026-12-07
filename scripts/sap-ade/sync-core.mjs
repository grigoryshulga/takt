#!/usr/bin/env node
// Copies the host-agnostic core from sap-ade-core (or legacy orca-sap-ade) into this repository.
// The vendored files are verbatim: oxfmt, oxlint, and knip ignore vendor/**.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const destinationPackage = NodePath.join(repoRoot, "packages", "sap-ade-core");
const manifestName = ".sync-manifest.json";

const argumentValue = (name) => {
  const index = NodeProcess.argv.indexOf(name);
  return index === -1 ? undefined : NodeProcess.argv[index + 1];
};

const checkOnly = NodeProcess.argv.includes("--check");

const sourceCandidates = [
  argumentValue("--source"),
  NodeProcess.env.SAP_ADE_CORE_SOURCE,
  NodePath.join(repoRoot, "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "..", "orca-sap-ade"),
].filter((candidate) => typeof candidate === "string" && candidate.length > 0);

const resolveSourcePackage = () => {
  for (const candidate of sourceCandidates) {
    const resolved = NodePath.resolve(candidate);
    if (NodeFS.existsSync(NodePath.join(resolved, "src", "index.mjs"))) {
      return resolved;
    }
    const nested = NodePath.join(resolved, "packages", "sap-ade-core");
    if (NodeFS.existsSync(NodePath.join(nested, "src", "index.mjs"))) {
      return nested;
    }
  }
  NodeProcess.stderr.write(
    "Could not find sap-ade-core/src/index.mjs. Pass --source <sap-ade-core> or set SAP_ADE_CORE_SOURCE.\n",
  );
  NodeProcess.exit(1);
};

const sourcePackage = resolveSourcePackage();
const sourceRepo = NodePath.resolve(sourcePackage, "..", "..");
const sourceBinDirectory = NodeFS.existsSync(NodePath.join(sourcePackage, "bin"))
  ? NodePath.join(sourcePackage, "bin")
  : NodePath.join(sourceRepo, "bin");
const vendorDirectory = NodePath.join(destinationPackage, "vendor");
const binDirectory = NodePath.join(destinationPackage, "bin");

const listFiles = (directory) => {
  if (!NodeFS.existsSync(directory)) return [];
  const files = [];
  const walk = (current) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(NodePath.relative(directory, fullPath));
      }
    }
  };
  walk(directory);
  return files.sort();
};

const sha256 = (filePath) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(filePath)).digest("hex");

const changedFiles = [];
const removedFiles = [];

const copyMirror = (sourceDirectory, destinationDirectory, preserved = []) => {
  if (!NodeFS.existsSync(sourceDirectory)) return;
  const files = listFiles(sourceDirectory);
  NodeFS.mkdirSync(destinationDirectory, { recursive: true });
  for (const relative of files) {
    const sourceFile = NodePath.join(sourceDirectory, relative);
    const destinationFile = NodePath.join(destinationDirectory, relative);
    const sourceBytes = NodeFS.readFileSync(sourceFile);
    let current;
    try {
      current = NodeFS.readFileSync(destinationFile);
    } catch {
      current = undefined;
    }
    if (current === undefined || !current.equals(sourceBytes)) {
      changedFiles.push(`${NodePath.basename(destinationDirectory)}/${relative}`);
      if (!checkOnly) {
        NodeFS.mkdirSync(NodePath.dirname(destinationFile), { recursive: true });
        NodeFS.writeFileSync(destinationFile, sourceBytes);
        NodeFS.chmodSync(destinationFile, NodeFS.statSync(sourceFile).mode & 0o777);
      }
    }
  }
  for (const relative of listFiles(destinationDirectory)) {
    if (relative === manifestName) continue;
    if (preserved.includes(relative)) continue;
    if (files.includes(relative)) continue;
    removedFiles.push(`${NodePath.basename(destinationDirectory)}/${relative}`);
    if (!checkOnly) NodeFS.rmSync(NodePath.join(destinationDirectory, relative), { force: true });
  }
};

copyMirror(NodePath.join(sourcePackage, "src"), vendorDirectory);
copyMirror(sourceBinDirectory, binDirectory, [".gitkeep"]);

const manifest = {
  files: Object.fromEntries(
    listFiles(vendorDirectory)
      .filter((relative) => relative !== manifestName)
      .map((relative) => [relative, sha256(NodePath.join(vendorDirectory, relative))]),
  ),
};

const manifestPath = NodePath.join(vendorDirectory, manifestName);
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
let existingManifest;
try {
  existingManifest = NodeFS.readFileSync(manifestPath, "utf8");
} catch {
  existingManifest = undefined;
}

if (existingManifest !== manifestText) {
  if (!checkOnly) {
    NodeFS.mkdirSync(vendorDirectory, { recursive: true });
    NodeFS.writeFileSync(manifestPath, manifestText);
  }
}

const drift =
  changedFiles.length > 0 || removedFiles.length > 0 || existingManifest !== manifestText;

if (checkOnly) {
  if (drift) {
    NodeProcess.stderr.write(
      `SAP ADE core vendor is out of sync: ${changedFiles.length} changed, ${removedFiles.length} removed.\n`,
    );
    for (const file of [...changedFiles, ...removedFiles]) {
      NodeProcess.stderr.write(`  ${file}\n`);
    }
    NodeProcess.exit(1);
  }
  NodeProcess.stdout.write("SAP ADE core vendor is in sync.\n");
} else {
  NodeProcess.stdout.write(
    `Synced ${changedFiles.length} changed and ${removedFiles.length} removed files from ${sourcePackage}.\n`,
  );
}
