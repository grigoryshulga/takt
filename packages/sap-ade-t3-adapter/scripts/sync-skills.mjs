import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const packageRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);
const skillSourcePath = NodePath.join(packageRoot, "skills", "sap-worktree", "SKILL.md");
const generatedPath = NodePath.join(packageRoot, "src", "sapWorktreeSkill.generated.ts");

const MARKER_PATTERN = /^<!-- sap-ade-managed-skill:[^\r\n]+-->$/m;

const rawMarkdown = NodeFS.readFileSync(skillSourcePath, "utf8").replace(/\r\n/g, "\n");
const markerMatch = MARKER_PATTERN.exec(rawMarkdown);
if (!markerMatch) {
  throw new Error(
    `Missing managed skill marker (<!-- sap-ade-managed-skill: ... -->) in ${skillSourcePath}.`,
  );
}
const marker = markerMatch[0];

const rendered = [
  "// Generated from skills/sap-worktree/SKILL.md by scripts/sync-skills.mjs. Do not edit by hand.",
  `export const SAP_WORKTREE_SKILL_MARKER = ${JSON.stringify(marker)};`,
  "",
  "export const SAP_WORKTREE_SKILL_CONTENT =",
  `  ${JSON.stringify(rawMarkdown)};`,
  "",
].join("\n");

if (process.argv.includes("--check")) {
  const current = NodeFS.existsSync(generatedPath)
    ? NodeFS.readFileSync(generatedPath, "utf8")
    : "";
  if (current !== rendered) {
    console.error(
      "sapWorktreeSkill.generated.ts is out of sync with skills/sap-worktree/SKILL.md. Run: pnpm --filter @sap-ade/t3-adapter run skills:sync",
    );
    process.exit(1);
  }
  console.log("sapWorktreeSkill.generated.ts matches skills/sap-worktree/SKILL.md.");
} else {
  NodeFS.writeFileSync(generatedPath, rendered, "utf8");
  console.log(`Generated ${NodePath.relative(packageRoot, generatedPath)} (${marker}).`);
}
