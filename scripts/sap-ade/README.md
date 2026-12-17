# SAP ADE upstream sync and seam gates

This directory keeps the SAP ADE fork reproducible. It syncs TypeScript
contracts, the skills bundle, and the sidecar lockfile from `takt-core`, fetches
one verified sidecar binary on demand, proves the upstream touch budget, verifies
desktop packaging, and merges stable upstream T3 Code release tags.

All scripts are Node ESM with no npm dependencies. Run them from the repository
root.

## Sync TS contracts, skills bundle, and sidecar lock

```sh
node scripts/sap-ade/sync-core.mjs
node scripts/sap-ade/sync-core.mjs --check
node scripts/sap-ade/sync-core.mjs --source ../takt-core
node scripts/sap-ade/sync-core.mjs --core-version 1.3.4
node scripts/sap-ade/sync-core.mjs --source ../takt-core --publish-github-sidecar
```

`sync-core.mjs` mirrors the top-level TypeScript contract declarations
(`src/*.d.ts`, `src/*.d.mts`) into `packages/sap-ade-core/src/contracts`, syncs
`skills/takt-abap-coding.bundle.json` (removing the legacy
`skills/abap-coding.bundle.json`), and writes `packages/sap-ade-core/sidecar.lock.json`
from the takt-core manifest (local `bin/manifest.json` or GitLab GPR via
`--core-version`). It never copies or commits sidecar binaries under `bin/*`,
never creates `packages/sap-ade-core/vendor/`, and removes any legacy `vendor/`
directory. `--check` exits non-zero on drift without writing. `SAP_ADE_CORE_SOURCE`
can point at the source checkout instead of `--source`. `--publish-github-sidecar`
downloads the 3 target binaries + `manifest.json` + `SHA256SUMS.txt` from GitLab
GPR, verifies their SHA-256 against `sidecar.lock.json`, and idempotently uploads
them to the GitHub prerelease `takt-core-sidecar-v<version>` (`--clobber`).

## Ensure one sidecar binary

```sh
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source auto
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source gpr --json
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source github-release
node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64 --source cache --json
node scripts/sap-ade/ensure-sidecar.mjs --source local-build
```

`ensure-sidecar.mjs` materializes exactly one supported target (`linux-x64`,
`win32-x64`, `darwin-arm64`) at `packages/sap-ade-core/bin/<target>/sap-ade-sidecar[.exe]`.
`--source auto` reuses an existing lock-verified binary, then the local cache
(`~/.cache/takt/sidecar/<version>/<sha12>-<bin>` or `.ci-cache/sidecar/` in GitLab
CI), then downloads from GitLab GPR and verifies size + SHA-256 atomically.
`--source local-build` builds the host target via
`takt-core/scripts/build-sidecar.mjs --target <host-target> --out-dir <dir>` (or
uses `SAP_ADE_SIDECAR_PATH`) and checks `--version` without requiring the CI
SHA-256. Binaries under `bin/*` remain ignored by Git except `.gitkeep` and
`.gitignore`.

## Check the seam budget

```sh
node scripts/sap-ade/check-seam-budget.mjs
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.14 --json
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.15 --staged --json
```

Fails when a change touches a red-zone upstream file or when existing upstream
files exceed 62 added plus deleted lines. New files, generated files
(`pnpm-lock.yaml`, `apps/web/src/routeTree.gen.ts`), and explicitly listed
backports/fork tooling in `EXEMPT_UPSTREAM_FILES` are excluded from the budget.
The red-zone list, exemptions, and budget live in `seam-budget-config.mjs`.
`--staged` (alias `--cached`) compares the tag against
the staged index instead of `HEAD`, which is what `sync-upstream.mjs` uses while
a merge is uncommitted.

## Verify desktop packaging

```sh
node scripts/sap-ade/verify-desktop-packaging.mjs
node scripts/sap-ade/verify-desktop-packaging.mjs --json
node scripts/sap-ade/verify-desktop-packaging.mjs --require-binary --target linux-x64 --json
```

Static (default) mode checks that `scripts/build-desktop-artifact.ts` stages
`packages/sap-ade-core/bin` at `sap-ade/bin` in `extraResources` for exactly the
three supported targets (`linux-x64`, `win32-x64`, `darwin-arm64`), that only
`.gitkeep` and `.gitignore` are tracked under `bin/*`, that `.gitignore` ignores
all binaries, that `sidecar.lock.json` is consistent, that `sidecarPath.ts`
resolves the same `<resourcesPath>/sap-ade/bin/<platform>-<arch>` layout, and
that every `@sap-ade/*` package ships `LICENSE`, `"license": "MIT"`, and a
`repository` entry for `thirdPartyLicensesPlugin`. `--require-binary [--target <p>-<a>]`
additionally verifies one materialized binary's non-zero size and executable bit,
and exact lock size + SHA-256 unless `--allow-local-build` is passed.

## Local Linux install

```sh
node scripts/sap-ade/install-local-linux.mjs --dry-run --json
node scripts/sap-ade/install-local-linux.mjs --profile shared
node scripts/sap-ade/install-local-linux.mjs --profile isolated
node scripts/sap-ade/install-local-linux.mjs --prebuilt-dir /path/to/linux-unpacked
node scripts/sap-ade/install-local-linux.mjs --uninstall
```

`install-local-linux.mjs` builds a Linux desktop bundle (`--target dir`) and
installs it into the current user's home:

- `~/.local/share/t3code-sap-ade/app` — the atomic app payload
- `~/.local/bin/t3code-sap-ade` — desktop launcher (`sap_ade` flag,
  `T3CODE_DISABLE_AUTO_UPDATE=true`)
- `~/.local/bin/t3-sap-ade` — server CLI launcher
- `~/.local/share/applications/t3code-sap-ade.desktop` and a `T3 + SAP` icon
- `~/.local/share/t3code-sap-ade/install-manifest.json`

Profiles: `shared` uses `~/.t3`; `isolated` uses `~/.t3-sap-ade` plus a
`--user-data-dir` under `~/.config/t3code-sap-ade`. `--uninstall` removes only
the installed files and always preserves `~/.t3`, `~/.t3-sap-ade`, and
`~/.config/t3code-sap-ade`. `--prebuilt-dir` reuses an existing unpacked build
but still verifies the packaged SAP ADE payload and swaps atomically. All
child processes run without a shell, and unknown flags or positional arguments
exit with code `2`.

On Arch Linux hosts with glibc newer than `2.39`, the upstream build ceiling
fails after staging; the script recovers the staged build, validates its glibc
requirements against the host, and records `glibcHostRecovery` in the report.
That local build is not portable to older distributions. Set
`TMPDIR=/var/tmp/sap-testtmp` when `/tmp` has a tight quota.

## Merge an upstream release tag

```sh
node scripts/sap-ade/sync-upstream.mjs --list
node scripts/sap-ade/sync-upstream.mjs --tag v0.1.15 --dry-run
node scripts/sap-ade/sync-upstream.mjs --tag v0.1.15
node scripts/sap-ade/sync-upstream.mjs --tag v0.1.15 --json
```

`--list` prints release tags (nightly tags are marked). `--dry-run` uses
`git merge-tree` to preview the upstream-only affected files, generated files,
fork red-zone overlap, and conflicts without changing `HEAD`, the index, the
working tree, or `refs/sap-ade-backups/*`. Unless `--no-fetch` is passed it still
fetches tags from the remote (`refs/tags/*`). A real run:

1. Refuses a dirty working tree.
2. Fetches tags from `--remote` (default `upstream`) unless `--no-fetch`.
3. Creates `refs/sap-ade-backups/pre-sync-<timestamp>` at `HEAD`.
4. Runs `git merge --no-commit --no-ff <tag>`.
5. Resolves conflicts limited to `pnpm-lock.yaml` and
   `apps/web/src/routeTree.gen.ts` by taking `--ours`, regenerating
   (`pnpm install --no-frozen-lockfile`, `pnpm --filter @t3tools/web build`),
   and staging the result.
6. Runs the gates: seam budget against the tag, desktop packaging, typechecks
   for the three `@sap-ade/*` packages, and their tests plus
   `apps/server/src/sapAde.seam.test.ts` and
   `packages/shared/src/FeatureFlags.test.ts`.
7. Commits the merge only after every gate passes.

Any other conflict aborts the merge, prints the conflicting files, and leaves
the branch untouched. A failed gate leaves the merge staged but uncommitted for
inspection. The script never pushes.

Options: `--allow-nightly` permits a nightly tag, `--skip-gates` skips
verification (debugging only), `--gate <name>` runs only a named gate, and
`--regen-script <path>` runs a Node script that regenerates generated files
(testing hook). Unknown flags and positional arguments are rejected with exit
code `2` before anything touches the repository.

### Rollback

Every real run prints its backup ref. Restore the pre-sync state with one
command:

```sh
git reset --hard refs/sap-ade-backups/pre-sync-<timestamp>
```

List backups with `git for-each-ref refs/sap-ade-backups/`. Delete one with
`git update-ref -d <ref>`.

## Release workflow and GitLab GPR publishing

```sh
node scripts/sap-ade/release.mjs status
node scripts/sap-ade/release.mjs prepare --version 0.5.0
node scripts/sap-ade/release.mjs tag --version 0.5.0
node scripts/sap-ade/release.mjs sync --tag sap-ade-v0.5.0-t3.0.1.14 --wait
```

- `release.mjs` drives the full release lifecycle (exposed as T3 Code actions in
  `t3.json`): inspects live GitLab GPR manifests, drafts
  `docs/sap-ade/releases/<X.Y.Z>.md` + `CHANGELOG.md` on a release branch,
  creates and pushes annotated tags to `origin` + `github`, and syncs multi-OS
  GitHub Releases into GitLab.
- `publish-gitlab-updates.mjs` extracts clean SemVer build versions
  (`--print-build-version`), injects `releaseName` / `releaseNotes` into
  `latest*.yml`, uploads binaries before manifests to both `<archiveVersion>`
  and the rolling `latest` channel, prunes stale files per updated platform, and
  upserts the GitLab Release with direct asset links. See
  [`docs/sap-ade/release-process.md`](../../docs/sap-ade/release-process.md).

## Tests

```sh
mkdir -p /var/tmp/sap-testtmp
TMPDIR=/var/tmp/sap-testtmp node --test scripts/sap-ade/*.test.mjs
```

The suite builds throwaway repositories for clean merges, non-generated and
generated-only conflicts, upstream-only red-zone edits, nightly and unknown-flag
rejection, staged red-zone gate failures, regenerated files, and dry-run safety,
then runs the desktop packaging verifier against this checkout.
`install-local-linux.test.mjs` covers argument validation, glibc helpers,
launcher/desktop-entry rendering, SAP ADE payload verification, atomic swaps,
and install/uninstall against throwaway homes.
