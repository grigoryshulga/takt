import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const [CP, FS, OS, Path] = [NodeChildProcess, NodeFS, NodeOS, NodePath];

export function runTemplateGit(cwd, args, options = {}) {
  const opts = { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options };
  const r = CP.spawnSync("git", args, opts);
  if (r.status !== 0 || r.error)
    throw new Error(
      `git ${args.join(" ")} failed (${r.status}): ${r.error?.message ?? ""} ${r.stderr ?? ""}`,
    );
  return r.stdout ?? "";
}

export function createGitTemplate({
  prefix = "takt-git-template-",
  userName = "Takt Tests",
  userEmail = "takt-tests@example.invalid",
  setup,
} = {}) {
  const templateDir = FS.mkdtempSync(Path.join(OS.tmpdir(), prefix));
  const trackedDirs = [templateDir];
  const cfgs = [
    ["init", "-b", "main"],
    ["config", "user.name", userName],
    ["config", "user.email", userEmail],
    ["config", "commit.gpgsign", "false"],
    ["config", "tag.gpgsign", "false"],
  ];
  cfgs.forEach((a) => runTemplateGit(templateDir, a));
  if (typeof setup === "function") setup(templateDir);
  return {
    templateDir,
    clone(clonePrefix = prefix) {
      const targetDir = FS.mkdtempSync(Path.join(OS.tmpdir(), clonePrefix));
      trackedDirs.push(targetDir);
      FS.cpSync(templateDir, targetDir, { recursive: true });
      return targetDir;
    },
    cleanup() {
      trackedDirs.splice(0).forEach((d) => FS.rmSync(d, { recursive: true, force: true }));
    },
  };
}
