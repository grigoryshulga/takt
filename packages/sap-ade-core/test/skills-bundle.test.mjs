import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import {
  EXPECTED_SLUGS,
  FORMAT_VERSION,
  SKILL_DEPENDENCIES,
  SkillsBundleError,
  URI_SCHEME,
  buildSkillsManifest,
  checkSkillsManifest,
  computeBundleSha256,
  validateSkillsManifestSchema,
  writeSkillsManifest,
} from "../scripts/build-skills-bundle.mjs";

const assert = NodeAssert.default;
const { spawnSync } = NodeChildProcess;
const { createHash } = NodeCrypto;
const {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} = NodeFS;
const { tmpdir } = NodeOS;
const { dirname, join } = NodePath;
const { after, describe, test } = NodeTest;
const { fileURLToPath } = NodeURL;

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = join(repoRoot, "scripts", "build-skills-bundle.mjs");
const realBundleDir = join(repoRoot, "sidecar", "internal", "agentmcp", "skillsbundle");
const packageVersion = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;

const EXPECTED_FILE_COUNTS = {
  "takt-abap-coding": 9,
  "takt-atc-fix": 1,
  "takt-data-explorer": 2,
  "takt-investigation": 3,
  "takt-workflow": 1,
};

const tempRoots = [];
after(() => {
  for (const dir of tempRoots) rmSync(dir, { recursive: true, force: true });
});

function runCli(args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });
}

/** Copies package.json + the real bundle into a disposable workspace. */
function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "takt-skills-bundle-test-"));
  tempRoots.push(root);
  writeFileSync(join(root, "package.json"), readFileSync(join(repoRoot, "package.json")));
  const bundleDir = join(root, "sidecar", "internal", "agentmcp", "skillsbundle");
  mkdirSync(dirname(bundleDir), { recursive: true });
  cpSync(realBundleDir, bundleDir, { recursive: true });
  return {
    root,
    bundleDir,
    skillsDir: join(bundleDir, "skills"),
    manifestPath: join(bundleDir, "skills-manifest.json"),
  };
}

function skillFile(ws, rel) {
  return join(ws.skillsDir, rel);
}

function appendTo(ws, rel, text) {
  const p = skillFile(ws, rel);
  writeFileSync(p, readFileSync(p, "utf8") + text);
}

function writeSkillFile(ws, rel, text) {
  const p = skillFile(ws, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

function assertBundleError(fn, pattern) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof SkillsBundleError, `expected SkillsBundleError, got ${err}`);
    assert.ok(
      err.issues.some((issue) => pattern.test(issue)),
      `expected an issue matching ${pattern}, got:\n${err.issues.join("\n")}`,
    );
    return true;
  });
}

function readSkill(slug, rel = "SKILL.md") {
  return readFileSync(join(realBundleDir, "skills", slug, rel), "utf8");
}

function readAllSkillText() {
  const manifest = JSON.parse(readFileSync(join(realBundleDir, "skills-manifest.json"), "utf8"));
  return manifest.skills.flatMap((s) =>
    s.files.map((f) => ({ path: f.path, text: readFileSync(join(realBundleDir, f.path), "utf8") })),
  );
}

describe("skills bundle: real repository", () => {
  test("checkSkillsManifest passes with 5 takt-* skills and 16 files", () => {
    const result = checkSkillsManifest({ root: repoRoot });
    const { manifest } = result;
    assert.equal(manifest.format_version, FORMAT_VERSION);
    assert.equal(manifest.uri_scheme, "skill://takt");
    assert.equal(URI_SCHEME, "skill://takt");
    assert.equal(manifest.version, packageVersion);
    assert.deepEqual(
      manifest.skills.map((s) => s.slug),
      [...EXPECTED_SLUGS],
    );
    assert.deepEqual(
      [...EXPECTED_SLUGS],
      [
        "takt-abap-coding",
        "takt-atc-fix",
        "takt-data-explorer",
        "takt-investigation",
        "takt-workflow",
      ],
    );
    for (const skill of manifest.skills) {
      assert.equal(
        skill.files.length,
        EXPECTED_FILE_COUNTS[skill.slug],
        `file count for ${skill.slug}`,
      );
      assert.equal(skill.uri, `skill://takt/${skill.slug}`);
      assert.equal(skill.name, skill.slug);
      assert.equal(skill.version, packageVersion);
      assert.deepEqual(skill.dependencies, [...SKILL_DEPENDENCIES[skill.slug]]);
      assert.equal(skill.files[0].path, `skills/${skill.slug}/SKILL.md`);
      assert.equal(skill.files[0].uri, skill.uri);
    }
    assert.equal(result.fileCount, 16);
    assert.equal(result.skillCount, 5);
    assert.deepEqual(SKILL_DEPENDENCIES["takt-atc-fix"], ["takt-abap-coding"]);
    assert.deepEqual(SKILL_DEPENDENCIES["takt-workflow"], [
      "takt-abap-coding",
      "takt-atc-fix",
      "takt-data-explorer",
      "takt-investigation",
    ]);
    assert.deepEqual(validateSkillsManifestSchema(manifest), []);
  });

  test("bundle_sha256 is deterministic and matches the Go formula", () => {
    const a = buildSkillsManifest({ root: repoRoot });
    const b = buildSkillsManifest({ root: repoRoot });
    assert.equal(a.bundle_sha256, b.bundle_sha256);
    assert.match(a.bundle_sha256, /^[0-9a-f]{64}$/);
    assert.equal(computeBundleSha256(a.skills), a.bundle_sha256);
    const onDisk = JSON.parse(readFileSync(join(realBundleDir, "skills-manifest.json"), "utf8"));
    assert.equal(onDisk.bundle_sha256, a.bundle_sha256);
    // Go hashes `${path}\0${sha256}\n` for every file in manifest order.
    const manual = computeBundleSha256([
      {
        files: [
          { path: "skills/x/SKILL.md", sha256: "a".repeat(64) },
          { path: "skills/x/references/y.md", sha256: "b".repeat(64) },
        ],
      },
    ]);
    const expected = createHash("sha256")
      .update(
        `skills/x/SKILL.md\0${"a".repeat(64)}\nskills/x/references/y.md\0${"b".repeat(64)}\n`,
        "utf8",
      )
      .digest("hex");
    assert.equal(manual, expected);
  });

  test("CLI --check and --check --json succeed on the repo", () => {
    const plain = runCli(["--check"]);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(
      plain.stdout,
      /^OK skills bundle skill:\/\/takt v\S+: 5 skills, 16 files, bundle_sha256=[0-9a-f]{64}\n$/,
    );

    const json = runCli(["--check", "--json"]);
    assert.equal(json.status, 0, json.stderr);
    const out = JSON.parse(json.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.mode, "check");
    assert.equal(out.uri_scheme, "skill://takt");
    assert.equal(out.version, packageVersion);
    assert.equal(out.skillCount, 5);
    assert.equal(out.fileCount, 16);
    assert.deepEqual(
      out.skills.map((s) => [s.slug, s.files]),
      Object.entries(EXPECTED_FILE_COUNTS),
    );
  });

  test("CLI rejects invalid mode combinations", () => {
    assert.equal(runCli([]).status, 2);
    assert.equal(runCli(["--check", "--write"]).status, 2);
    assert.equal(runCli(["--bogus"]).status, 2);
    const help = runCli(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--check/);
  });
});

describe("skills bundle: content contracts", () => {
  const all = readAllSkillText();

  test("no legacy slugs, URIs, labels, or local toolchain references remain", () => {
    for (const { path, text } of all) {
      assert.doesNotMatch(text, /skill:\/\/sap-ade/, `${path} must not embed skill://sap-ade URIs`);
      assert.doesNotMatch(
        text,
        /SAP Worktree -> Approvals/,
        `${path} must not use legacy Approvals label`,
      );
      assert.doesNotMatch(
        text,
        /(?<![\w-])(?:sap-ade-workflow|abap-coding|abap-atc-fix|abap-investigation|sap-data-explorer)(?![\w-])/,
        `${path} must not mention old slugs`,
      );
      assert.doesNotMatch(
        text,
        /\.\.\/(?:abap-|sap-)/,
        `${path} must not link to old skill directories`,
      );
      assert.doesNotMatch(
        text,
        /skills_bundle\.py|sap-workflow-toolkit/,
        `${path} must not reference legacy bundle tooling`,
      );
    }
  });

  test("frontmatter names match the takt-* directories", () => {
    for (const slug of EXPECTED_SLUGS) {
      assert.match(readSkill(slug), new RegExp(`^---\\nname: ${slug}\\ndescription: "`));
    }
    assert.match(
      readSkill("takt-investigation"),
      /routing table data analytics to takt-data-explorer/,
    );
  });

  test("takt-workflow keeps PR, bug-report, and deep-link contracts", () => {
    const wf = readSkill("takt-workflow");
    for (const token of [
      "sap_task_context",
      "sap_bind_system",
      "sap_pr_commit",
      "sap_pr_update",
      "sap_pr_status",
      "{ tool, args, sourceFile? }",
      "classParts",
      "SANDBOX_COMMIT_UNSUPPORTED",
      "sap_report_bug",
      "sap://pr/",
    ]) {
      assert.ok(wf.includes(token), `takt-workflow missing ${token}`);
    }
    assert.ok(
      !wf.includes("{ name, argsFile }"),
      "takt-workflow must not document legacy { name, argsFile } step shape",
    );
    assert.ok(
      !wf.includes("[Publication](sap://worktree/approvals)"),
      "takt-workflow must not reference legacy Publication panel",
    );
    for (const dep of [
      "takt-abap-coding",
      "takt-atc-fix",
      "takt-data-explorer",
      "takt-investigation",
    ]) {
      assert.ok(
        wf.includes(`skill://takt/${dep}`) || wf.includes(`../${dep}/SKILL.md`),
        `takt-workflow must route to ${dep}`,
      );
    }
  });

  test("takt-data-explorer keeps dataset engine contracts", () => {
    const text =
      readSkill("takt-data-explorer") +
      readSkill("takt-data-explorer", "references/query-constraints.md");
    for (const token of ["sap_dataset_fetch", "sap_dataset_transform", "sap_query_benchmark"]) {
      assert.ok(text.includes(token), `takt-data-explorer missing ${token}`);
    }
  });

  test("takt-atc-fix and takt-abap-coding keep verification contracts", () => {
    const atc = readSkill("takt-atc-fix");
    for (const token of ["sap_atc", "../takt-abap-coding/SKILL.md"]) {
      assert.ok(atc.includes(token), `takt-atc-fix missing ${token}`);
    }
    const coding = readSkill("takt-abap-coding");
    for (const token of ["sap_format", "sap_check", "sap_atc"]) {
      assert.ok(coding.includes(token), `takt-abap-coding missing ${token}`);
    }
    for (const token of [
      "format_abap.py",
      "node_modules/.bin/abaplint",
      "abap-repo-setup",
      "formatting.md",
      "linting.md",
    ]) {
      assert.ok(
        !coding.toLowerCase().includes(token),
        `takt-abap-coding must not contain ${token}`,
      );
    }
  });

  test("takt-investigation mentions takt-workflow without a relative link (acyclic link graph)", () => {
    const inv = readSkill("takt-investigation");
    assert.ok(inv.includes("skill://takt/takt-workflow"));
    assert.ok(!inv.includes("../takt-workflow/SKILL.md"));
    assert.ok(inv.includes("skill://takt/takt-data-explorer"));
  });

  test("skills contain zero legacy HTML iframe widget references", () => {
    for (const slug of [
      "takt-investigation",
      "takt-data-explorer",
      "takt-atc-fix",
      "takt-workflow",
    ]) {
      const text = readSkill(slug);
      assert.ok(
        !text.includes("ui://sap-ade/"),
        `${slug} must not reference removed ui://sap-ade/ HTML widgets`,
      );
      assert.ok(
        !text.includes("showWidget"),
        `${slug} must not reference removed showWidget parameter`,
      );
    }
  });
});

describe("skills bundle: drift and --write", () => {
  test("content drift fails --check and is fixed by --write", () => {
    const ws = makeWorkspace();
    appendTo(ws, "takt-atc-fix/SKILL.md", "\nExtra guidance line.\n");
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /out of date/);
    const cli = runCli(["--check", "--json", "--root", ws.root]);
    assert.equal(cli.status, 1);
    const out = JSON.parse(cli.stdout);
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => /out of date/.test(e)));

    const written = writeSkillsManifest({ root: ws.root });
    assert.equal(written.changed, true);
    assert.equal(checkSkillsManifest({ root: ws.root }).bundle_sha256, written.bundle_sha256);
    assert.equal(writeSkillsManifest({ root: ws.root }).changed, false);
    const text = readFileSync(ws.manifestPath, "utf8");
    assert.ok(text.endsWith("}\n") && !text.includes("\r"));
  });

  test("package.json version drift fails --check and is fixed by CLI --write", () => {
    const ws = makeWorkspace();
    const pkg = JSON.parse(readFileSync(join(ws.root, "package.json"), "utf8"));
    pkg.version = "9.9.9";
    writeFileSync(join(ws.root, "package.json"), JSON.stringify(pkg, null, 2));
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /out of date/);
    const res = runCli(["--write", "--root", ws.root]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^WROTE /);
    assert.equal(checkSkillsManifest({ root: ws.root }).version, "9.9.9");
  });

  test("--bundle-dir overrides the default bundle location", () => {
    const ws = makeWorkspace();
    const res = runCli(["--check", "--root", ws.root, "--bundle-dir", ws.bundleDir]);
    assert.equal(res.status, 0, res.stderr);
  });
});

describe("skills bundle: topology and path safety", () => {
  const cases = [
    [
      "extra skill directory",
      (ws) =>
        writeSkillFile(ws, "takt-extra/SKILL.md", '---\nname: takt-extra\ndescription: "x"\n---\n'),
      /unexpected skill directory/,
    ],
    [
      "missing skill directory",
      (ws) => rmSync(skillFile(ws, "takt-workflow"), { recursive: true }),
      /missing skill directory: skills\/takt-workflow/,
    ],
    [
      "file directly in skills/",
      (ws) => writeFileSync(join(ws.skillsDir, "README.md"), "# x\n"),
      /unexpected file directly in skills\//,
    ],
    [
      "missing SKILL.md",
      (ws) => unlinkSync(skillFile(ws, "takt-atc-fix/SKILL.md")),
      /missing SKILL\.md/,
    ],
    [
      "unexpected root file",
      (ws) => writeSkillFile(ws, "takt-atc-fix/NOTES.md", "# notes\n"),
      /unexpected file at skill root/,
    ],
    [
      "unexpected subdirectory",
      (ws) => writeSkillFile(ws, "takt-atc-fix/docs/x.md", "# x\n"),
      /unexpected directory/,
    ],
    [
      "tools/ segment",
      (ws) => writeSkillFile(ws, "takt-atc-fix/references/tools/x.md", "# x\n"),
      /forbidden path segment "tools"/,
    ],
    [
      "tests/ segment",
      (ws) => writeSkillFile(ws, "takt-atc-fix/tests/x.md", "# x\n"),
      /forbidden path segment "tests"/,
    ],
    [
      "agents/ segment",
      (ws) => writeSkillFile(ws, "takt-atc-fix/agents/x.md", "# x\n"),
      /forbidden path segment "agents"/,
    ],
    [
      "__pycache__/ segment",
      (ws) => writeSkillFile(ws, "takt-atc-fix/references/__pycache__/x.md", "# x\n"),
      /forbidden path segment "__pycache__"/,
    ],
    [
      "formatting.md",
      (ws) => writeSkillFile(ws, "takt-abap-coding/references/formatting.md", "# x\n"),
      /forbidden file: .*formatting\.md/,
    ],
    [
      "linting.md",
      (ws) => writeSkillFile(ws, "takt-abap-coding/references/linting.md", "# x\n"),
      /forbidden file: .*linting\.md/,
    ],
    [
      ".pyc file",
      (ws) => writeSkillFile(ws, "takt-atc-fix/references/x.pyc", "x"),
      /forbidden file extension "\.pyc"/,
    ],
    [
      "hidden file",
      (ws) => writeSkillFile(ws, "takt-atc-fix/references/.secret.md", "# x\n"),
      /hidden path segment/,
    ],
    [
      "unknown extension",
      (ws) => writeSkillFile(ws, "takt-atc-fix/assets/logo.png", "x"),
      /unsupported file extension "\.png"/,
    ],
    [
      "invalid JSON asset",
      (ws) => writeSkillFile(ws, "takt-atc-fix/assets/data.json", "{bad"),
      /invalid JSON/,
    ],
    [
      "backslash in file name",
      (ws) => writeSkillFile(ws, "takt-atc-fix/references/a\\..\\b.md", "# x\n"),
      /unsafe path segment/,
    ],
    [
      "relative link escaping skills/",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nSee [outside](../../../../package.json).\n"),
      /escapes skills\//,
    ],
    [
      "absolute relative link",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nSee [abs](/etc/passwd).\n"),
      /unsafe relative link/,
    ],
  ];
  for (const [name, mutate, pattern] of cases) {
    test(`rejects ${name}`, () => {
      const ws = makeWorkspace();
      mutate(ws);
      assertBundleError(() => buildSkillsManifest({ root: ws.root }), pattern);
    });
  }

  test("CLI --check exits 1 on topology/path safety violation", () => {
    const ws = makeWorkspace();
    writeSkillFile(ws, "takt-extra/SKILL.md", '---\nname: takt-extra\ndescription: "x"\n---\n');
    assert.equal(runCli(["--check", "--root", ws.root]).status, 1);
  });

  test("rejects symlinked skill file and symlinked skill directory", () => {
    const ws = makeWorkspace();
    const outside = join(ws.root, "outside.md");
    writeFileSync(outside, "# outside\n");
    mkdirSync(skillFile(ws, "takt-atc-fix/references"), { recursive: true });
    symlinkSync(outside, skillFile(ws, "takt-atc-fix/references/link.md"));
    assertBundleError(() => buildSkillsManifest({ root: ws.root }), /symlinks are not allowed/);

    const ws2 = makeWorkspace();
    const moved = join(ws2.root, "moved-skill");
    cpSync(skillFile(ws2, "takt-atc-fix"), moved, { recursive: true });
    rmSync(skillFile(ws2, "takt-atc-fix"), { recursive: true });
    symlinkSync(moved, skillFile(ws2, "takt-atc-fix"));
    assertBundleError(
      () => buildSkillsManifest({ root: ws2.root }),
      /symlinks are not allowed: skills\/takt-atc-fix/,
    );
  });

  test("rejects symlinked skills-manifest.json", () => {
    const ws = makeWorkspace();
    const elsewhere = join(ws.root, "manifest-copy.json");
    cpSync(ws.manifestPath, elsewhere);
    unlinkSync(ws.manifestPath);
    symlinkSync(elsewhere, ws.manifestPath);
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /no symlinks/);
    assertBundleError(() => writeSkillsManifest({ root: ws.root }), /no symlinks/);
  });

  test("rejects a dangling skills-manifest.json symlink instead of overwriting it", () => {
    const ws = makeWorkspace();
    unlinkSync(ws.manifestPath);
    symlinkSync(join(ws.root, "does-not-exist.json"), ws.manifestPath);
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /no symlinks/);
    assertBundleError(() => writeSkillsManifest({ root: ws.root }), /no symlinks/);
  });

  test("rejects a directory at the skills-manifest.json path", () => {
    const ws = makeWorkspace();
    unlinkSync(ws.manifestPath);
    mkdirSync(ws.manifestPath);
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /must be a regular file/);
    assertBundleError(() => writeSkillsManifest({ root: ws.root }), /must be a regular file/);
  });

  test("rejects skills/ being a regular file without crashing", () => {
    const ws = makeWorkspace();
    rmSync(ws.skillsDir, { recursive: true });
    writeFileSync(ws.skillsDir, "not a dir\n");
    assertBundleError(
      () => buildSkillsManifest({ root: ws.root }),
      /skills\/ must be a real directory/,
    );
  });

  test("rejects a dangling symlink in place of a skill directory", () => {
    const ws = makeWorkspace();
    rmSync(skillFile(ws, "takt-atc-fix"), { recursive: true });
    symlinkSync(join(ws.root, "gone"), skillFile(ws, "takt-atc-fix"));
    assertBundleError(
      () => buildSkillsManifest({ root: ws.root }),
      /symlinks are not allowed: skills\/takt-atc-fix/,
    );
  });
});

describe("skills bundle: markdown links and text hygiene", () => {
  const cases = [
    [
      "broken relative link",
      (ws) =>
        appendTo(
          ws,
          "takt-atc-fix/SKILL.md",
          "\nSee [missing](../takt-abap-coding/references/nope.md).\n",
        ),
      /broken relative link/,
    ],
    [
      "self-link cycle",
      (ws) => appendTo(ws, "takt-data-explorer/SKILL.md", "\nSee [self](SKILL.md).\n"),
      /link cycle/,
    ],
    [
      "mutual link cycle",
      (ws) => appendTo(ws, "takt-abap-coding/SKILL.md", "\nSee [atc](../takt-atc-fix/SKILL.md).\n"),
      /link cycle/,
    ],
    [
      "name mismatch",
      (ws) =>
        writeSkillFile(
          ws,
          "takt-atc-fix/SKILL.md",
          readSkill("takt-atc-fix").replace("name: takt-atc-fix", "name: abap-atc-fix"),
        ),
      /must equal slug/,
    ],
    [
      "unquoted description",
      (ws) =>
        writeSkillFile(
          ws,
          "takt-atc-fix/SKILL.md",
          readSkill("takt-atc-fix").replace(/^description: "(.*)"$/m, "description: $1"),
        ),
      /double-quoted/,
    ],
    [
      "missing frontmatter",
      (ws) => writeSkillFile(ws, "takt-atc-fix/SKILL.md", "# no frontmatter\n"),
      /missing YAML frontmatter/,
    ],
    ["[TODO marker", (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\n[TODO: finish]\n"), /\[TODO/],
    [
      "CRLF line endings",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "line one\r\nline two\r\n"),
      /CR \(\\r\)/,
    ],
    ["Cyrillic text", (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nПривет\n"), /Cyrillic/],
    ["QAS alias", (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nRun it on QAS first.\n"), /QAS/],
    [
      "DEV/800 pair",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nUse DEV/800 for checks.\n"),
      /system\/client number pair/,
    ],
    [
      "client 800",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nLog on to client 800.\n"),
      /client\/mandant number/,
    ],
    [
      "Q.. targetEnv",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", '\nPass targetEnv: "Q01".\n'),
      /Q\.\. targetEnv/,
    ],
    [
      "external URL",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nSee https://evil.example.io/docs.\n"),
      /not in the allowlist/,
    ],
    [
      "internal TLD domain",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nHosted at portal.acme-corp.ru today.\n"),
      /internal\/corporate domain/,
    ],
    [
      "corporate subdomain",
      (ws) => appendTo(ws, "takt-atc-fix/SKILL.md", "\nRepo lives on gl.acme.com now.\n"),
      /corporate subdomain/,
    ],
    [
      "node_modules/.bin/abaplint token in takt-abap-coding",
      (ws) =>
        appendTo(
          ws,
          "takt-abap-coding/references/naming.md",
          "\nRun node_modules/.bin/abaplint locally.\n",
        ),
      /forbidden token "node_modules\/\.bin\/abaplint"/,
    ],
    [
      "format_abap.py token in takt-abap-coding",
      (ws) => appendTo(ws, "takt-abap-coding/SKILL.md", "\nUse Format_ABAP.py.\n"),
      /forbidden token "format_abap\.py"/,
    ],
    [
      "disk-only skill token in takt-abap-coding",
      (ws) => appendTo(ws, "takt-abap-coding/SKILL.md", "\nThis is a disk-only skill.\n"),
      /forbidden token "disk-only skill"/,
    ],
  ];
  for (const [name, mutate, pattern] of cases) {
    test(`rejects ${name}`, () => {
      const ws = makeWorkspace();
      mutate(ws);
      assertBundleError(() => buildSkillsManifest({ root: ws.root }), pattern);
    });
  }

  test("links inside code spans and fences are ignored; allowed hosts pass", () => {
    const ws = makeWorkspace();
    appendTo(
      ws,
      "takt-data-explorer/SKILL.md",
      "\nInline `[x](SKILL.md)` and\n\n```md\n[y](../nope/SKILL.md)\n```\n\n- Item:\n  ```md\n  [z](../indented/SKILL.md)\n  ```\n\nSee https://help.sap.com/docs. Also [anchor](#top).\n",
    );
    assert.doesNotThrow(() => buildSkillsManifest({ root: ws.root }));
  });
});

describe("skills bundle: manifest schema", () => {
  const base = () => JSON.parse(readFileSync(join(realBundleDir, "skills-manifest.json"), "utf8"));
  const cases = [
    [
      "extra top-level field",
      (m) => {
        m.extra = true;
      },
      /unexpected keys extra/,
    ],
    [
      "wrong uri_scheme",
      (m) => {
        m.uri_scheme = "skill://sap-ade";
      },
      /uri_scheme/,
    ],
    [
      "broken bundle_sha256 format",
      (m) => {
        m.bundle_sha256 = "xyz";
      },
      /bundle_sha256: must be 64/,
    ],
    [
      "mismatched bundle_sha256",
      (m) => {
        m.bundle_sha256 = "0".repeat(64);
      },
      /does not match/,
    ],
    [
      "non-numeric bytes",
      (m) => {
        m.skills[0].files[0].bytes = "42";
      },
      /bytes: must be an integer/,
    ],
    [
      "wrong file order",
      (m) => {
        m.skills[0].files.reverse();
      },
      /SKILL\.md must be first|must be sorted/,
    ],
    [
      "unsorted skills",
      (m) => {
        m.skills.reverse();
      },
      /sorted by slug/,
    ],
    [
      "extra skill field",
      (m) => {
        m.skills[1].tags = [];
      },
      /unexpected keys tags/,
    ],
    [
      "extra file field",
      (m) => {
        m.skills[1].files[0].size = 1;
      },
      /unexpected keys size/,
    ],
    [
      "wrong skill uri",
      (m) => {
        m.skills[1].uri = "skill://sap-ade/abap-atc-fix";
      },
      /\.uri: must be "skill:\/\/takt\/takt-atc-fix"/,
    ],
    [
      "name != slug",
      (m) => {
        m.skills[1].name = "abap-atc-fix";
      },
      /name: must equal slug/,
    ],
    [
      "traversal path",
      (m) => {
        m.skills[1].files[0].path = "skills/takt-atc-fix/../x/SKILL.md";
      },
      /safe POSIX path/,
    ],
    [
      "unsorted dependencies",
      (m) => {
        m.skills[4].dependencies.reverse();
      },
      /sorted and unique/,
    ],
    [
      "wrong format_version",
      (m) => {
        m.format_version = 2;
      },
      /format_version/,
    ],
    [
      "dependency cycle",
      (m) => {
        m.skills[0].dependencies = ["takt-atc-fix"];
      },
      /dependency cycle/,
    ],
    [
      "empty skills array",
      (m) => {
        m.skills = [];
      },
      /non-empty array/,
    ],
  ];
  for (const [name, mutate, pattern] of cases) {
    test(`validateSkillsManifestSchema rejects ${name}`, () => {
      const m = base();
      mutate(m);
      const errors = validateSkillsManifestSchema(m);
      assert.ok(
        errors.some((e) => pattern.test(e)),
        `expected ${pattern}, got:\n${errors.join("\n")}`,
      );
    });
  }

  test("--check reports schema violations from the on-disk manifest", () => {
    const ws = makeWorkspace();
    const m = JSON.parse(readFileSync(ws.manifestPath, "utf8"));
    m.extra = 1;
    writeFileSync(ws.manifestPath, JSON.stringify(m, null, 2) + "\n");
    assertBundleError(
      () => checkSkillsManifest({ root: ws.root }),
      /schema: manifest: unexpected keys extra/,
    );
  });

  test("--check rejects a manifest that is not valid JSON", () => {
    const ws = makeWorkspace();
    writeFileSync(ws.manifestPath, "{not json");
    assertBundleError(() => checkSkillsManifest({ root: ws.root }), /not valid JSON/);
  });
});
