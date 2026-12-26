#!/usr/bin/env node
// Verifies SAP ADE desktop packaging invariants (staging layout, no tracked binaries, lockfile, licenses).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as RC from "./lib/releaseCommon.mjs";
import * as SL from "./sidecar-lock.mjs";

const [FS, Path, Proc] = [NodeFS, NodePath, NodeProcess];
const BIN_REL = Path.join("packages", "sap-ade-core", "bin");
const ALLOWED_TRACKED = new Set([
  "packages/sap-ade-core/bin/.gitignore",
  "packages/sap-ade-core/bin/.gitkeep",
]);
const LICENSE_PKGS = ["sap-ade-core", "sap-ade-t3-adapter", "sap-ade-ui"];
const HELP = `Verify SAP ADE desktop packaging.\nUsage: node scripts/sap-ade/verify-desktop-packaging.mjs [--json] [--require-binary] [--target <p>-<a>] [--allow-local-build]`;
const must = (c, m) => RC.failIf(c, m, Error);

export class PackagingUsageError extends Error {}

export function parsePackagingArgs(argv = []) {
  const defaults = {
    help: false,
    json: false,
    requireBinary: false,
    allowLocalBuild: false,
    target: undefined,
  };
  const opts = RC.parseFlags(argv, {
    defaults,
    boolFlags: "help=help,h json require-binary allow-local-build",
    valueFlags: "target",
    Err: PackagingUsageError,
  });
  const badTarget = opts.target !== undefined && !/^[a-z0-9]+-[a-z0-9]+$/i.test(opts.target);
  RC.failIf(badTarget, `Invalid --target "${opts.target}".`, PackagingUsageError);
  return opts;
}

const readText = (root, rel) => {
  try {
    return FS.readFileSync(Path.join(root, rel), "utf8");
  } catch {
    throw new Error(`Missing file: ${rel}`);
  }
};
const cleanSrc = (t) =>
  t
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n")
    .replace(/\s+/g, " ");

function extractExtraResources(src) {
  const marker = "extraResources: [";
  const start = src.indexOf(marker);
  must(start === -1, "scripts/build-desktop-artifact.ts has no extraResources: [...] array.");
  let [depth, q, lc, bc] = [0, null, false, false];
  for (let i = start + marker.length - 1; i < src.length; i += 1) {
    const [ch, nx] = [src[i], src[i + 1]];
    if (lc) {
      if (ch === "\n") lc = false;
    } else if (bc) {
      if (ch === "*" && nx === "/") {
        bc = false;
        i += 1;
      }
    } else if (q !== null) {
      if (ch === "\\") i += 1;
      else if (ch === q) q = null;
    } else if (ch === '"' || ch === "'" || ch === "`") q = ch;
    else if (ch === "/" && nx === "/") {
      lc = true;
      i += 1;
    } else if (ch === "/" && nx === "*") {
      bc = true;
      i += 1;
    } else if (ch === "[") depth += 1;
    else if (ch === "]" && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error("Could not find the end of extraResources: [...].");
}

export function runPackagingChecks({
  repoRoot = RC.REPO_ROOT,
  requireBinary = false,
  target,
  allowLocalBuild = false,
} = {}) {
  const checks = [];
  const run = (name, fn) => {
    try {
      checks.push({ name, ok: true, detail: fn() ?? null });
    } catch (e) {
      checks.push({ name, ok: false, error: RC.errMsg(e) });
    }
  };
  const binDir = Path.join(repoRoot, BIN_REL);

  run("desktop-extra-resources", () => {
    const arr = cleanSrc(
      extractExtraResources(readText(repoRoot, "scripts/build-desktop-artifact.ts")),
    );
    must(
      !/sapAdeExtraResource\(\s*yield\* RepoRoot,\s*platform,\s*arch\s*\),?/.test(arr),
      "build-desktop-artifact.ts does not stage sapAdeExtraResource in extraResources.",
    );
    const helper = cleanSrc(readText(repoRoot, "scripts/sap-ade/desktop-resource.ts"));
    const req = [
      'NodePath.join(repoRoot, "packages", "sap-ade-core", "bin")',
      'to: "sap-ade/bin"',
      ...SL.SIDECAR_TARGETS.map((t) => `"${t}"`),
    ];
    const miss = req.filter((s) => !helper.includes(s));
    must(miss.length > 0, `desktop-resource.ts missing: ${miss.join(" | ")}`);
    const bad = ["darwin-x64", "win32-arm64", '"universal"', "'universal'"].filter((s) =>
      helper.includes(s),
    );
    must(bad.length > 0, `desktop-resource.ts mentions unsupported targets: ${bad.join(" | ")}`);
    return "sapAdeExtraResource -> sap-ade/bin (3 targets)";
  });
  run("sidecar-bin-directory", () => {
    must(
      !FS.existsSync(binDir) || !FS.statSync(binDir).isDirectory(),
      `Missing directory: ${BIN_REL}`,
    );
    return BIN_REL;
  });
  run("binary:.gitkeep", () => {
    const p = Path.join(binDir, ".gitkeep");
    must(
      !FS.existsSync(p) || !FS.statSync(p).isFile(),
      "Missing packages/sap-ade-core/bin/.gitkeep",
    );
    return "packages/sap-ade-core/bin/.gitkeep";
  });
  run("binary:.gitignore", () => {
    const p = Path.join(binDir, ".gitignore");
    must(
      !FS.existsSync(p) || !FS.statSync(p).isFile(),
      "Missing packages/sap-ade-core/bin/.gitignore",
    );
    const ls = FS.readFileSync(p, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const miss = ["*", "!.gitignore", "!.gitkeep"].filter((r) => !ls.includes(r));
    must(miss.length > 0, `bin/.gitignore missing ${miss.join(", ")}`);
    return "packages/sap-ade-core/bin/.gitignore";
  });
  run("sidecar-no-tracked-binaries", () => {
    const r = RC.spawnUtf8("git", ["ls-files", "packages/sap-ade-core/bin"], { cwd: repoRoot });
    must(r.error || r.status !== 0, `git ls-files failed: ${r.error?.message ?? r.stderr}`);
    const tracked = (r.stdout ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim().replaceAll("\\", "/"))
      .filter(Boolean);
    const bad = tracked.filter((p) => !ALLOWED_TRACKED.has(p));
    must(
      bad.length > 0,
      `Tracked sidecar binaries are forbidden under packages/sap-ade-core/bin/: ${bad.join(", ")}`,
    );
    return { tracked };
  });

  let lock;
  run("sidecar-lock", () => {
    try {
      lock = SL.readSidecarLock(Path.join(repoRoot, "packages/sap-ade-core/sidecar.lock.json"));
    } catch (e) {
      throw e instanceof SL.SidecarLockError ? new Error(e.message, { cause: e }) : e;
    }
    return {
      version: lock.version,
      sourceHash: lock.sourceHash,
      targets: Object.keys(lock.targets).sort(),
      githubReleaseTag: lock.githubReleaseTag,
    };
  });
  run("sidecar-path-parity", () => {
    const src = readText(repoRoot, "packages/sap-ade-t3-adapter/src/sidecarPath.ts").replace(
      /\s+/g,
      " ",
    );
    const req = [
      "const targetDir = `${input.platform}-${input.arch}`;",
      'NodePath.join(input.resourcesPath, "sap-ade", "bin", targetDir, binaryName)',
      'platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar"',
    ];
    const miss = req.filter((f) => !src.includes(f));
    must(miss.length > 0, `sidecarPath.ts mismatch: ${miss.join(" | ")}`);
    return "resourcesPath -> sap-ade/bin/<platform>-<arch>/sap-ade-sidecar[.exe]";
  });
  for (const pkg of LICENSE_PKGS) {
    run(`license:${pkg}`, () => {
      const lic = Path.join(repoRoot, "packages", pkg, "LICENSE");
      must(
        !FS.existsSync(lic) || !FS.statSync(lic).isFile() || !FS.statSync(lic).size,
        `Missing or empty packages/${pkg}/LICENSE`,
      );
      const m = JSON.parse(readText(repoRoot, `packages/${pkg}/package.json`));
      must(m.license !== "MIT", `packages/${pkg}/package.json license must be "MIT".`);
      must(
        !m.repository || typeof m.repository.url !== "string" || !m.repository.url,
        `packages/${pkg}/package.json repository.url missing.`,
      );
      must(
        m.repository.directory !== `packages/${pkg}`,
        `packages/${pkg}/package.json repository.directory mismatch.`,
      );
      return { license: m.license, repository: m.repository.directory };
    });
  }
  if (requireBinary) {
    const sel = target ?? `${Proc.platform}-${Proc.arch}`;
    run(`binary:${sel}`, () => {
      must(!lock, "Cannot verify sidecar binary because sidecar.lock.json is invalid.");
      const tl = lock.targets[sel];
      must(!tl, `Unsupported sidecar target "${sel}". Supports: ${SL.SIDECAR_TARGETS.join(", ")}.`);
      const p = Path.join(binDir, ...tl.file.split("/"));
      const rel = Path.relative(repoRoot, p);
      let st;
      try {
        st = FS.statSync(p);
      } catch {
        throw new Error(`Missing binary: ${rel}`);
      }
      must(!st.isFile() || !st.size, `Invalid or empty binary: ${rel}`);
      must(
        !sel.startsWith("win32-") && (st.mode & 0o111) === 0,
        `Binary is not executable: ${rel}`,
      );
      if (allowLocalBuild) return { path: rel, bytes: st.size, localBuild: true };
      must(
        st.size !== tl.size,
        `Sidecar binary size mismatch for ${rel}: expected ${tl.size}, got ${st.size}`,
      );
      const sha256 = SL.hashFileSha256(p);
      must(
        sha256 !== tl.sha256,
        `Sidecar binary SHA-256 mismatch for ${rel}: expected ${tl.sha256}, got ${sha256}`,
      );
      return { path: rel, bytes: st.size, sha256 };
    });
  }
  const failures = checks.filter((c) => !c.ok);
  const tgt = requireBinary ? { target: target ?? `${Proc.platform}-${Proc.arch}` } : {};
  return {
    ok: !failures.length,
    repoRoot,
    mode: requireBinary ? "binary" : "static",
    requireBinary,
    ...tgt,
    checks,
    failures,
  };
}

export function main(argv = Proc.argv.slice(2)) {
  let opts;
  try {
    opts = parsePackagingArgs(argv);
  } catch (e) {
    Proc.stderr.write(`${RC.errMsg(e)}\n`);
    return 2;
  }
  if (opts.help) {
    Proc.stdout.write(`${HELP}\n`);
    return 0;
  }
  const rep = runPackagingChecks({ repoRoot: RC.REPO_ROOT, ...opts });
  if (opts.json) Proc.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
  else {
    rep.checks.forEach((c) => {
      Proc.stdout.write(`${c.ok ? "ok  " : "FAIL"} ${c.name}\n`);
      if (!c.ok) Proc.stderr.write(`     ${c.error}\n`);
    });
    Proc.stdout.write(
      `\nDesktop packaging: ${rep.ok ? "verified" : `${rep.failures.length} failure(s)`}.\n`,
    );
  }
  return rep.ok ? 0 : 1;
}

if (RC.isEntrypoint(import.meta.url)) Proc.exit(main());
