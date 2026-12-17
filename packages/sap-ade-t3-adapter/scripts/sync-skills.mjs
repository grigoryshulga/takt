import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { validateTaktAbapCodingBundleObject } from "../../../scripts/sap-ade/skillsBundle.mjs";

const packageRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);
const repoRoot = NodePath.resolve(packageRoot, "..", "..");

const taktWorktreeSourcePath = NodePath.join(packageRoot, "skills", "takt-worktree", "SKILL.md");
const taktWorktreeGeneratedPath = NodePath.join(
  packageRoot,
  "src",
  "taktWorktreeSkill.generated.ts",
);

const taktAbapCodingBundlePath = NodePath.join(
  repoRoot,
  "packages",
  "sap-ade-core",
  "skills",
  "takt-abap-coding.bundle.json",
);
const taktAbapCodingGeneratedPath = NodePath.join(
  packageRoot,
  "src",
  "taktAbapCodingSkill.generated.ts",
);

const MARKER_PATTERN = /^<!-- sap-ade-managed-skill:[^\r\n]+-->$/m;
const FRONTMATTER_PATTERN = /^---\n[\s\S]*?\n---(?:\n|$)/;

const insertManagedMarker = (markdown, marker) => {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const frontmatterMatch = FRONTMATTER_PATTERN.exec(normalized);
  if (frontmatterMatch) {
    const header = frontmatterMatch[0].endsWith("\n")
      ? frontmatterMatch[0]
      : `${frontmatterMatch[0]}\n`;
    const body = normalized.slice(frontmatterMatch[0].length).replace(/^\n+/, "");
    return body.length > 0 ? `${header}\n${marker}\n\n${body}` : `${header}\n${marker}\n`;
  }
  const body = normalized.replace(/^\n+/, "");
  return body.length > 0 ? `${marker}\n\n${body}` : `${marker}\n`;
};

const renderTaktWorktreeSkill = () => {
  const rawMarkdown = NodeFS.readFileSync(taktWorktreeSourcePath, "utf8").replace(/\r\n/g, "\n");
  const markerMatch = MARKER_PATTERN.exec(rawMarkdown);
  if (!markerMatch) {
    throw new Error(
      `Missing managed skill marker (<!-- sap-ade-managed-skill: ... -->) in ${taktWorktreeSourcePath}.`,
    );
  }
  const marker = markerMatch[0];
  const rendered = [
    "// Generated from skills/takt-worktree/SKILL.md by scripts/sync-skills.mjs. Do not edit by hand.",
    `export const TAKT_WORKTREE_SKILL_MARKER = ${JSON.stringify(marker)};`,
    "",
    "export const TAKT_WORKTREE_SKILL_CONTENT =",
    `  ${JSON.stringify(rawMarkdown)};`,
    "",
  ].join("\n");
  return { marker, rendered };
};

const formatTsStringLiteral = (value) => {
  const doubleCount = (value.match(/"/g) ?? []).length;
  const singleCount = (value.match(/'/g) ?? []).length;
  const json = JSON.stringify(value);
  if (doubleCount <= singleCount) {
    return json;
  }
  const inner = json.slice(1, -1).replace(/\\(.)|'/g, (match, escaped) => {
    if (match === "'") return "\\'";
    if (escaped === '"') return '"';
    return match;
  });
  return `'${inner}'`;
};

const renderTaktAbapCodingSkill = () => {
  if (!NodeFS.existsSync(taktAbapCodingBundlePath)) {
    throw new Error(
      `Missing takt-abap-coding bundle at ${taktAbapCodingBundlePath}. Run: node scripts/sap-ade/sync-core.mjs --skills-only`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(taktAbapCodingBundlePath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid JSON in ${taktAbapCodingBundlePath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const bundle = validateTaktAbapCodingBundleObject(parsed);

  const fileLines = bundle.files.map((file) => {
    const marker = `<!-- sap-ade-managed-skill: takt-abap-coding sha256=${file.sha256.slice(0, 12)} -->`;
    const contentWithMarker = insertManagedMarker(file.content, marker);
    return `  ${JSON.stringify(file.path)}:\n    ${formatTsStringLiteral(contentWithMarker)},`;
  });

  const rendered = [
    "// oxlint-disable t3code/no-em-dash-copy -- Verbatim Markdown generated from the takt-abap-coding SSOT bundle.",
    "// Generated from @sap-ade/core/skills/takt-abap-coding.bundle.json by scripts/sync-skills.mjs. Do not edit by hand.",
    `export const TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256 =`,
    `  ${JSON.stringify(bundle.bundleSha256)};`,
    "",
    `export const TAKT_ABAP_CODING_SKILL_VERSION = ${JSON.stringify(bundle.version)};`,
    "",
    "export const TAKT_ABAP_CODING_SKILL_FILES: Readonly<Record<string, string>> = {",
    ...fileLines,
    "};",
    "",
  ].join("\n");

  return {
    version: bundle.version,
    bundleSha256: bundle.bundleSha256,
    fileCount: bundle.files.length,
    rendered,
  };
};

const taktWorktree = renderTaktWorktreeSkill();
const taktAbapCoding = renderTaktAbapCodingSkill();

if (process.argv.includes("--check")) {
  const failures = [];
  const currentTaktWorktree = NodeFS.existsSync(taktWorktreeGeneratedPath)
    ? NodeFS.readFileSync(taktWorktreeGeneratedPath, "utf8")
    : "";
  if (currentTaktWorktree !== taktWorktree.rendered) {
    failures.push(
      "taktWorktreeSkill.generated.ts is out of sync with skills/takt-worktree/SKILL.md.",
    );
  }

  const currentTaktAbapCoding = NodeFS.existsSync(taktAbapCodingGeneratedPath)
    ? NodeFS.readFileSync(taktAbapCodingGeneratedPath, "utf8")
    : "";
  if (currentTaktAbapCoding !== taktAbapCoding.rendered) {
    failures.push(
      "taktAbapCodingSkill.generated.ts is out of sync with packages/sap-ade-core/skills/takt-abap-coding.bundle.json.",
    );
  }

  if (failures.length > 0) {
    for (const message of failures) {
      console.error(message);
    }
    console.error("Run: pnpm --filter @sap-ade/t3-adapter run skills:sync");
    process.exit(1);
  }
  console.log(
    `Managed skills are in sync (takt-worktree ${taktWorktree.marker}, takt-abap-coding v${taktAbapCoding.version} [${taktAbapCoding.fileCount} files, bundle ${taktAbapCoding.bundleSha256.slice(0, 12)}]).`,
  );
} else {
  NodeFS.writeFileSync(taktWorktreeGeneratedPath, taktWorktree.rendered, "utf8");
  NodeFS.writeFileSync(taktAbapCodingGeneratedPath, taktAbapCoding.rendered, "utf8");
  console.log(
    `Generated ${NodePath.relative(packageRoot, taktWorktreeGeneratedPath)} (${taktWorktree.marker}) and ${NodePath.relative(packageRoot, taktAbapCodingGeneratedPath)} (v${taktAbapCoding.version}, ${taktAbapCoding.fileCount} files).`,
  );
}
