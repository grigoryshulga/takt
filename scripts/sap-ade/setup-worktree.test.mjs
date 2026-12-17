import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  buildInstallInvocation,
  findSameDevicePnpmStore,
  resolveInstaller,
} from "./setup-worktree.mjs";

function makeExecutableSet(paths) {
  const allowed = new Set(paths);
  return (candidate) => allowed.has(candidate);
}

NodeTest.describe("resolveInstaller", () => {
  const baseOptions = {
    worktree: "/home/dev/projects/worktrees/wt1",
    projectRoot: "/home/dev/projects/work/takt",
    homeDir: "/home/dev",
    platform: "linux",
    env: { PATH: "/usr/local/bin:/usr/bin" },
  };

  NodeTest.it("prefers worktree node_modules/.bin/vp first", () => {
    const result = resolveInstaller({
      ...baseOptions,
      isExecutable: makeExecutableSet([
        "/home/dev/projects/worktrees/wt1/node_modules/.bin/vp",
        "/home/dev/projects/work/takt/node_modules/.bin/vp",
        "/home/dev/.local/bin/vp",
        "/home/dev/.vite-plus/bin/vp",
        "/usr/local/bin/vp",
        "/usr/bin/pnpm",
      ]),
    });
    NodeAssert.deepEqual(result, {
      kind: "vp",
      command: "/home/dev/projects/worktrees/wt1/node_modules/.bin/vp",
      source: "worktree",
    });
  });

  NodeTest.it(
    "falls through projectRoot, ~/.local/bin, ~/.vite-plus/bin, PATH vp, then PATH pnpm",
    () => {
      const order = [
        {
          path: "/home/dev/projects/work/takt/node_modules/.bin/vp",
          expected: { kind: "vp", source: "project-root" },
        },
        {
          path: "/home/dev/.local/bin/vp",
          expected: { kind: "vp", source: "local-bin" },
        },
        {
          path: "/home/dev/.vite-plus/bin/vp",
          expected: { kind: "vp", source: "vite-plus" },
        },
        {
          path: "/usr/local/bin/vp",
          expected: { kind: "vp", source: "path" },
        },
        {
          path: "/usr/bin/pnpm",
          expected: { kind: "pnpm", source: "path" },
        },
      ];

      for (let i = 0; i < order.length; i += 1) {
        const remaining = order.slice(i).map((item) => item.path);
        const result = resolveInstaller({
          ...baseOptions,
          isExecutable: makeExecutableSet(remaining),
        });
        NodeAssert.deepEqual(result, {
          ...order[i].expected,
          command: order[i].path,
        });
      }
    },
  );

  NodeTest.it("returns undefined when neither vp nor pnpm is available", () => {
    const result = resolveInstaller({
      ...baseOptions,
      isExecutable: makeExecutableSet([]),
    });
    NodeAssert.equal(result, undefined);
  });
});

NodeTest.describe("buildInstallInvocation", () => {
  NodeTest.it("builds vp install invocation", () => {
    NodeAssert.deepEqual(
      buildInstallInvocation({ kind: "vp", command: "/home/dev/.local/bin/vp" }),
      {
        command: "/home/dev/.local/bin/vp",
        args: ["i", "--frozen-lockfile", "--prefer-offline", "--", "--yes"],
      },
    );
  });

  NodeTest.it("builds pnpm fallback install invocation", () => {
    NodeAssert.deepEqual(buildInstallInvocation({ kind: "pnpm", command: "/usr/bin/pnpm" }), {
      command: "/usr/bin/pnpm",
      args: ["install", "--frozen-lockfile", "--prefer-offline", "--yes"],
    });
  });
});

NodeTest.describe("findSameDevicePnpmStore", () => {
  function makeStatSync(entries) {
    return (targetPath) => {
      const entry = entries[targetPath];
      if (!entry) {
        const error = new Error(`ENOENT: ${targetPath}`);
        error.code = "ENOENT";
        throw error;
      }
      return {
        dev: entry.dev,
        isDirectory: () => entry.isDir ?? true,
      };
    };
  }

  NodeTest.it("finds nearest ancestor .pnpm-store on the same device", () => {
    const store = findSameDevicePnpmStore("/home/dev/projects/worktrees/takt/wt1", {
      pathApi: NodePath.posix,
      statSync: makeStatSync({
        "/home/dev/projects/worktrees/takt/wt1": { dev: 10 },
        "/home/dev/projects/worktrees/takt": { dev: 10 },
        "/home/dev/projects/worktrees": { dev: 10 },
        "/home/dev/projects": { dev: 10 },
        "/home/dev/projects/.pnpm-store": { dev: 10, isDir: true },
      }),
    });
    NodeAssert.equal(store, "/home/dev/projects/.pnpm-store");
  });

  NodeTest.it("stops walking at a filesystem boundary and ignores cross-device stores", () => {
    const store = findSameDevicePnpmStore("/mnt/work/wt1", {
      pathApi: NodePath.posix,
      statSync: makeStatSync({
        "/mnt/work/wt1": { dev: 20 },
        "/mnt/work": { dev: 20 },
        "/mnt": { dev: 1 },
        "/mnt/.pnpm-store": { dev: 1, isDir: true },
        "/": { dev: 1 },
      }),
    });
    NodeAssert.equal(store, undefined);
  });

  NodeTest.it("skips auto-detection when pnpm_config_store_dir is already set", () => {
    const store = findSameDevicePnpmStore("/home/dev/projects/wt1", {
      env: { pnpm_config_store_dir: "/custom/store" },
      pathApi: NodePath.posix,
      statSync: makeStatSync({
        "/home/dev/projects/wt1": { dev: 10 },
        "/home/dev/projects": { dev: 10 },
        "/home/dev/projects/.pnpm-store": { dev: 10, isDir: true },
      }),
    });
    NodeAssert.equal(store, undefined);
  });
});
