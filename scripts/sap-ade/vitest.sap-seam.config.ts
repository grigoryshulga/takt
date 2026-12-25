import "vite-plus/test/config";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vitest loads this config outside any Effect runtime and only needs path.relative.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { defineConfig } from "vite-plus";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const fromRoot = (relPath: string): string =>
  NodeURL.fileURLToPath(new URL(relPath, REPO_ROOT_URL));
const REPO_ROOT = fromRoot(".").replace(/[\\/]+$/, "");

const TEST_EXCLUDE = [
  "**/.repos/**",
  "**/.t3/**",
  "**/node_modules/**",
  "**/dist/**",
  "**/dist-electron/**",
  "**/.{idea,git,cache,output,temp}/**",
];

// Longest-running seam files first so they never become a late critical-path tail.
const PRIORITY_SEAM_FILES: Readonly<Record<string, number>> = {
  "apps/server/src/mcp/McpHttpServer.test.ts": 100,
  "apps/server/src/sapAde/sapCheckpointBaseline.test.ts": 80,
  "apps/server/src/sapAde/SapPrAgentWakeReactor.test.ts": 60,
  "apps/server/src/pullRequest/PullRequestService.sapCoexistence.test.ts": 50,
  "apps/server/src/issue/IssueService.sapCoexistence.test.ts": 40,
};

class HeavyFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const baseOrder = await super.sort(files);
    const weightOf = (spec: TestSpecification): number => {
      const rel = NodePath.relative(REPO_ROOT, spec.moduleId).replaceAll("\\", "/");
      return PRIORITY_SEAM_FILES[rel] ?? 0;
    };
    return baseOrder.toSorted((a, b) => weightOf(b) - weightOf(a));
  }
}

// Cap workers on high-core hosts so isolate: false reuses warm module graphs across files
// instead of spawning 24 parallel copies of the effect + contracts + server graph.
const defaultMaxWorkers = Math.min(4, Math.max(2, NodeOS.availableParallelism()));

// Zero-seam Vitest config for SAP ADE seam tests across apps/server, apps/desktop,
// packages/client-runtime, and workspace packages. Avoids upstream apps/server/vite.config.ts
// (isolate: true + fileParallelism: false) and multi-project workspace boot overhead.
export default defineConfig({
  root: REPO_ROOT,
  resolve: {
    alias: {
      "~": fromRoot("apps/web/src"),
    },
  },
  test: {
    name: "sap-seam",
    environment: "node",
    fileParallelism: true,
    isolate: false,
    maxWorkers: defaultMaxWorkers,
    sequence: {
      sequencer: HeavyFirstSequencer,
    },
    // Fixture subprocesses must not inherit the outer task runner's cache policy.
    env: {
      VP_REMOTE_CACHE: "off",
      VP_REMOTE_CACHE_URL: "",
      T3_CACHED_TEST_INCLUDE: "",
    },
    include: ["**/*.{test,spec,story}.?(c|m)[jt]s?(x)"],
    exclude: TEST_EXCLUDE,
    hookTimeout: 120_000,
    testTimeout: 120_000,
    allowOnly: !NodeProcess.env.CI,
    retry: 0,
    fakeTimers: {
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "setImmediate",
        "clearImmediate",
        "Date",
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "requestIdleCallback",
        "cancelIdleCallback",
      ],
    },
    setupFiles: [
      fromRoot("packages/shared/src/testing/longTempDir.ts"),
      fromRoot("packages/shared/src/testing/providerEnv.ts"),
      fromRoot("packages/shared/src/testing/gitEnv.ts"),
      fromRoot("packages/shared/src/testing/i18n.ts"),
      fromRoot("apps/server/src/testUtils/gitConfig.setup.ts"),
      fromRoot("apps/server/src/testUtils/managedServiceEnv.setup.ts"),
    ],
  },
});
