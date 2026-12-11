#!/usr/bin/env node
// Syncs the Go-only SAP ADE sidecar binaries (bin/) and TypeScript contract declarations
// (src/*.d.ts, src/*.d.mts) from sap-ade-core into packages/sap-ade-core, without any JS vendor/.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));

const argumentValue = (name) => {
  const index = NodeProcess.argv.indexOf(name);
  return index === -1 ? undefined : NodeProcess.argv[index + 1];
};

const checkOnly = NodeProcess.argv.includes("--check");
const destinationRoot = argumentValue("--dest")
  ? NodePath.resolve(argumentValue("--dest"))
  : NodePath.join(repoRoot, "packages", "sap-ade-core");

const sourceCandidates = [
  argumentValue("--source"),
  NodeProcess.env.SAP_ADE_CORE_SOURCE,
  NodePath.join(repoRoot, "..", "takt-core"),
  NodePath.join(repoRoot, "..", "..", "takt-core"),
  NodePath.join(repoRoot, "..", "..", "..", "takt-core"),
  NodePath.join(repoRoot, "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "..", "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "..", "orca-sap-ade"),
].filter((candidate) => typeof candidate === "string" && candidate.length > 0);

const hasContractTypes = (dir) =>
  NodeFS.existsSync(NodePath.join(dir, "src", "ports.d.ts")) ||
  NodeFS.existsSync(NodePath.join(dir, "src", "index.d.mts"));

const resolveSourcePackage = () => {
  for (const candidate of sourceCandidates) {
    const resolved = NodePath.resolve(candidate);
    if (hasContractTypes(resolved)) {
      return resolved;
    }
    const nested = NodePath.join(resolved, "packages", "sap-ade-core");
    if (hasContractTypes(nested)) {
      return nested;
    }
  }
  NodeProcess.stderr.write(
    "Could not find sap-ade-core/src/ports.d.ts. Pass --source <sap-ade-core> or set SAP_ADE_CORE_SOURCE.\n",
  );
  NodeProcess.exit(1);
};

const sourcePackage = resolveSourcePackage();
const sourceRepo = NodePath.resolve(sourcePackage, "..", "..");
const sourceSrcDirectory = NodePath.join(sourcePackage, "src");
const sourceBinDirectory = NodeFS.existsSync(NodePath.join(sourcePackage, "bin"))
  ? NodePath.join(sourcePackage, "bin")
  : NodePath.join(sourceRepo, "bin");
const contractsDirectory = NodePath.join(destinationRoot, "src", "contracts");
const binDirectory = NodePath.join(destinationRoot, "bin");
const legacyVendorDirectory = NodePath.join(destinationRoot, "vendor");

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

const isDeclarationFile = (fileName) => fileName.endsWith(".d.ts") || fileName.endsWith(".d.mts");

const listTopLevelDeclarations = (directory) => {
  if (!NodeFS.existsSync(directory)) return [];
  return NodeFS.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isDeclarationFile(entry.name))
    .map((entry) => entry.name)
    .sort();
};

const normalizeDeclarationForCompare = (text) =>
  text
    .replace(/'/g, '"')
    .replace(/;/g, "")
    .replace(/,(\s*[})])/g, "$1")
    .replace(/\s*([(){},:=|&<>])\s*/g, "$1")
    .replace(/([:=])\|/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const changedFiles = [];
const removedFiles = [];

const syncBinaries = () => {
  if (!NodeFS.existsSync(sourceBinDirectory)) return;
  const preserved = [".gitkeep"];
  const files = listFiles(sourceBinDirectory);
  if (!checkOnly) {
    NodeFS.mkdirSync(binDirectory, { recursive: true });
  }
  for (const relative of files) {
    const sourceFile = NodePath.join(sourceBinDirectory, relative);
    const destinationFile = NodePath.join(binDirectory, relative);
    const sourceBytes = NodeFS.readFileSync(sourceFile);
    let current;
    try {
      current = NodeFS.readFileSync(destinationFile);
    } catch {
      current = undefined;
    }
    if (current === undefined || !current.equals(sourceBytes)) {
      changedFiles.push(`bin/${relative}`);
      if (!checkOnly) {
        NodeFS.mkdirSync(NodePath.dirname(destinationFile), { recursive: true });
        NodeFS.writeFileSync(destinationFile, sourceBytes);
        NodeFS.chmodSync(destinationFile, NodeFS.statSync(sourceFile).mode & 0o777);
      }
    }
  }
  for (const relative of listFiles(binDirectory)) {
    if (preserved.includes(relative)) continue;
    if (files.includes(relative)) continue;
    removedFiles.push(`bin/${relative}`);
    if (!checkOnly) NodeFS.rmSync(NodePath.join(binDirectory, relative), { force: true });
  }
};

const syncContracts = () => {
  const files = listTopLevelDeclarations(sourceSrcDirectory);
  if (!checkOnly) {
    NodeFS.mkdirSync(contractsDirectory, { recursive: true });
  }
  let wroteContracts = false;
  for (const fileName of files) {
    const sourceFile = NodePath.join(sourceSrcDirectory, fileName);
    const destinationFile = NodePath.join(contractsDirectory, fileName);
    const sourceText = NodeFS.readFileSync(sourceFile, "utf8");
    let currentText;
    try {
      currentText = NodeFS.readFileSync(destinationFile, "utf8");
    } catch {
      currentText = undefined;
    }
    const equal =
      currentText !== undefined &&
      normalizeDeclarationForCompare(currentText) === normalizeDeclarationForCompare(sourceText);
    if (!equal) {
      changedFiles.push(`src/contracts/${fileName}`);
      if (!checkOnly) {
        NodeFS.writeFileSync(destinationFile, sourceText, "utf8");
        wroteContracts = true;
      }
    }
  }
  for (const relative of listFiles(contractsDirectory)) {
    if (files.includes(relative)) continue;
    removedFiles.push(`src/contracts/${relative}`);
    if (!checkOnly) NodeFS.rmSync(NodePath.join(contractsDirectory, relative), { force: true });
  }
  if (wroteContracts) {
    const vpBinary = NodePath.join(
      repoRoot,
      "node_modules",
      ".bin",
      NodeProcess.platform === "win32" ? "vp.cmd" : "vp",
    );
    if (NodeFS.existsSync(vpBinary)) {
      NodeChildProcess.spawnSync(vpBinary, ["fmt", contractsDirectory], { stdio: "ignore" });
    }
  }
};

const cleanLegacyVendor = () => {
  if (!NodeFS.existsSync(legacyVendorDirectory)) return;
  const staleFiles = listFiles(legacyVendorDirectory);
  if (staleFiles.length === 0) {
    removedFiles.push("vendor/");
  } else {
    for (const relative of staleFiles) {
      removedFiles.push(`vendor/${relative}`);
    }
  }
  if (!checkOnly) {
    NodeFS.rmSync(legacyVendorDirectory, { recursive: true, force: true });
  }
};

syncBinaries();
syncContracts();
cleanLegacyVendor();

const drift = changedFiles.length > 0 || removedFiles.length > 0;

if (checkOnly) {
  if (drift) {
    NodeProcess.stderr.write(
      `SAP ADE core is out of sync: ${changedFiles.length} changed, ${removedFiles.length} removed.\n`,
    );
    for (const file of [...changedFiles, ...removedFiles]) {
      NodeProcess.stderr.write(`  ${file}\n`);
    }
    NodeProcess.exit(1);
  }
  NodeProcess.stdout.write("SAP ADE core (Go sidecar binaries and TS contracts) is in sync.\n");
} else {
  NodeProcess.stdout.write(
    `Synced ${changedFiles.length} changed and ${removedFiles.length} removed files from ${sourcePackage}.\n`,
  );
}
