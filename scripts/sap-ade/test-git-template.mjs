import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/**
 * Runs a git command synchronously in `cwd` and throws on failure.
 */
export function runTemplateGit(cwd, args, options = {}) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0 || result.error) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.status}): ${result.error?.message ?? ""} ${result.stderr ?? ""}`,
    );
  }
  return result.stdout ?? "";
}

/**
 * Creates a reusable template git repository initialized once (`git init -b main`
 * plus non-signing test identity config and an optional `setup(dir)` callback).
 * Each test clones the template via `cpSync` into an isolated temp directory.
 */
export function createGitTemplate({
  prefix = "takt-git-template-",
  userName = "Takt Tests",
  userEmail = "takt-tests@example.invalid",
  setup,
} = {}) {
  const templateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  const trackedDirs = [templateDir];

  runTemplateGit(templateDir, ["init", "-b", "main"]);
  runTemplateGit(templateDir, ["config", "user.name", userName]);
  runTemplateGit(templateDir, ["config", "user.email", userEmail]);
  runTemplateGit(templateDir, ["config", "commit.gpgsign", "false"]);
  runTemplateGit(templateDir, ["config", "tag.gpgsign", "false"]);

  if (typeof setup === "function") {
    setup(templateDir);
  }

  return {
    templateDir,
    clone(clonePrefix = prefix) {
      const targetDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), clonePrefix));
      trackedDirs.push(targetDir);
      NodeFS.cpSync(templateDir, targetDir, { recursive: true });
      return targetDir;
    },
    cleanup() {
      for (const dir of trackedDirs.splice(0)) {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
