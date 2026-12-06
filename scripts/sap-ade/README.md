# SAP ADE upstream sync and seam gates

This directory keeps the SAP ADE fork reproducible. It syncs the vendored core,
proves the upstream touch budget, verifies desktop packaging, and merges stable
upstream T3 Code release tags.

All scripts are Node ESM with no npm dependencies. Run them from the repository
root.

## Sync the vendored core

```sh
node scripts/sap-ade/sync-core.mjs
node scripts/sap-ade/sync-core.mjs --check
node scripts/sap-ade/sync-core.mjs --source ../orca-sap-ade
```

`sync-core.mjs` mirrors `orca-sap-ade/packages/sap-ade-core` into
`packages/sap-ade-core/vendor` and the `sap-headless-mcp` binaries into
`packages/sap-ade-core/bin`. `--check` exits non-zero on drift without writing.
`SAP_ADE_CORE_SOURCE` can point at the source checkout instead of `--source`.

## Check the seam budget

```sh
node scripts/sap-ade/check-seam-budget.mjs
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.14 --json
node scripts/sap-ade/check-seam-budget.mjs --base v0.1.15 --staged --json
```

Fails when a change touches a red-zone upstream file or when existing upstream
files exceed 55 added plus deleted lines. New files, `pnpm-lock.yaml`, and
`apps/web/src/routeTree.gen.ts` are exempt. The red-zone list and budget live in
`seam-budget-config.mjs`. `--staged` (alias `--cached`) compares the tag against
the staged index instead of `HEAD`, which is what `sync-upstream.mjs` uses while
a merge is uncommitted.

## Verify desktop packaging

```sh
node scripts/sap-ade/verify-desktop-packaging.mjs
node scripts/sap-ade/verify-desktop-packaging.mjs --json
```

Checks that `scripts/build-desktop-artifact.ts` stages
`packages/sap-ade-core/bin` at `sap-ade/bin` in `extraResources`, that all five
`sap-headless-mcp` binaries exist with non-zero size and the executable bit on
Unix, that `.gitkeep` is present, that `sidecarPath.ts` resolves the same
`<resourcesPath>/sap-ade/bin/<platform>-<arch>` layout, and that every
`@sap-ade/*` package ships `LICENSE`, `"license": "MIT"`, and a `repository`
entry for `thirdPartyLicensesPlugin`.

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

## Tests

```sh
mkdir -p /var/tmp/sap-testtmp
TMPDIR=/var/tmp/sap-testtmp node --test scripts/sap-ade/sync-upstream.test.mjs
```

The suite builds throwaway repositories for clean merges, non-generated and
generated-only conflicts, upstream-only red-zone edits, nightly and unknown-flag
rejection, staged red-zone gate failures, regenerated files, and dry-run safety,
then runs the desktop packaging verifier against this checkout.
