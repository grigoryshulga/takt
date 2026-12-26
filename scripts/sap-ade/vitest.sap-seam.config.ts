import "vite-plus/test/config";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest loads this config outside any Effect runtime.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";

const ROOT_URL = new URL("../../", import.meta.url);
const fromRoot = (p: string) => NodeURL.fileURLToPath(new URL(p, ROOT_URL));
const REPO_ROOT = fromRoot(".").replace(/[\\/]+$/, "");
const PRIORITY: Readonly<Record<string, number>> = {
  "apps/server/src/mcp/McpHttpServer.test.ts": 100,
  "apps/server/src/sapAde/sapCheckpointBaseline.test.ts": 80,
  "apps/server/src/sapAde/SapPrAgentWakeReactor.test.ts": 60,
  "apps/server/src/pullRequest/PullRequestService.sapCoexistence.test.ts": 50,
  "apps/server/src/issue/IssueService.sapCoexistence.test.ts": 40,
};
const EXCLUDE =
  "**/.repos/** **/.t3/** **/node_modules/** **/dist/** **/dist-electron/** **/.{idea,git,cache,output,temp}/**".split(
    " ",
  );
const TO_FAKE =
  "setTimeout clearTimeout setInterval clearInterval setImmediate clearImmediate Date performance requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback".split(
    " ",
  ) as never;
const SETUP = [
  "packages/shared/src/testing/longTempDir.ts",
  "packages/shared/src/testing/providerEnv.ts",
  "packages/shared/src/testing/gitEnv.ts",
  "packages/shared/src/testing/i18n.ts",
  "apps/server/src/testUtils/gitConfig.setup.ts",
  "apps/server/src/testUtils/managedServiceEnv.setup.ts",
].map(fromRoot);

class HeavyFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const w = (s: TestSpecification) =>
      PRIORITY[NodePath.relative(REPO_ROOT, s.moduleId).replaceAll("\\", "/")] ?? 0;
    return (await super.sort(files)).toSorted((a, b) => w(b) - w(a));
  }
}

export default defineConfig({
  root: REPO_ROOT,
  resolve: { alias: { "~": fromRoot("apps/web/src") } },
  test: {
    name: "sap-seam",
    environment: "node",
    fileParallelism: true,
    isolate: false,
    maxWorkers: Math.min(4, Math.max(2, NodeOS.availableParallelism())),
    sequence: { sequencer: HeavyFirstSequencer },
    env: { VP_REMOTE_CACHE: "off", VP_REMOTE_CACHE_URL: "", T3_CACHED_TEST_INCLUDE: "" },
    include: ["**/*.{test,spec,story}.?(c|m)[jt]s?(x)"],
    exclude: EXCLUDE,
    hookTimeout: 120_000,
    testTimeout: 120_000,
    allowOnly: !NodeProcess.env.CI,
    retry: 0,
    fakeTimers: { toFake: TO_FAKE },
    setupFiles: SETUP,
  },
});
