import * as NodeModule from "node:module";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { defineConfig, type Plugin } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";
import "vite-plus/test/config";

const WEB_DIR_URL = new URL("../../apps/web/", import.meta.url);
const WEB_DIR = NodeURL.fileURLToPath(WEB_DIR_URL).replace(/[\\/]+$/, "");
const CACHE_DIR = NodeURL.fileURLToPath(new URL("node_modules/.vite-sap-browser", WEB_DIR_URL));
const webRequire = NodeModule.createRequire(new URL("package.json", WEB_DIR_URL));
const webPkg = webRequire("./package.json") as { version: string };

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// Hash checkout paths to ports 24000-27999 so concurrent upstream (20000-23999) and SAP
// browser runs never collide on the Vitest browser API port.
const browserTestApiPort = 24_000 + (fnv1a32(WEB_DIR) % 4_000);

const enableReactCompiler = NodeProcess.env.TAKT_TEST_REACT_COMPILER === "1";

function pendingResponsePlugin(): Plugin {
  return {
    name: "takt:test-pending-response",
    configureServer(server) {
      server.middlewares.use("/__test-pending/", () => {});
    },
  };
}

export default defineConfig(async () => {
  const reactPluginUrl = NodeURL.pathToFileURL(webRequire.resolve("@vitejs/plugin-react")).href;
  const tailwindPluginUrl = NodeURL.pathToFileURL(webRequire.resolve("@tailwindcss/vite")).href;
  const [{ default: react }, { default: tailwindcss }] = (await Promise.all([
    import(reactPluginUrl),
    import(tailwindPluginUrl),
  ])) as [
    { default: (options?: { compiler?: boolean }) => Plugin | Plugin[] },
    { default: () => Plugin[] },
  ];

  return {
    root: WEB_DIR,
    cacheDir: CACHE_DIR,
    plugins: [
      pendingResponsePlugin(),
      enableReactCompiler ? react({ compiler: true }) : react(),
      tailwindcss(),
    ],
    // Pre-bundle only dependencies actually imported by SAP ADE browser tests and UI
    // primitives, excluding 218 MiB of upstream Office/PDF/SQL WASM packages.
    optimizeDeps: {
      include: [
        "vite-plus/test/browser",
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-dev-runtime",
        "react/jsx-runtime",
        "lucide-react",
        "zustand",
        "zustand/react/shallow",
        "@tanstack/react-router",
        "@pierre/diffs",
        "@pierre/diffs/react",
        "@pierre/diffs/ssr",
        "@base-ui/react/collapsible",
        "@base-ui/react/dialog",
        "@base-ui/react/menu",
        "@base-ui/react/popover",
        "@base-ui/react/scroll-area",
        "@base-ui/react/select",
        "@base-ui/react/tabs",
        "@base-ui/react/tooltip",
        "@effect/atom-react",
        "@effect/vitest",
        "class-variance-authority",
        "tailwind-merge",
        "gt-react",
        "effect/Array",
        "effect/Order",
      ],
    },
    define: {
      "import.meta.env.VITE_WS_URL": JSON.stringify(""),
      "import.meta.env.VITE_HTTP_URL": JSON.stringify(""),
      "import.meta.env.VITE_T3CODE_RELAY_URL": JSON.stringify(""),
      "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": JSON.stringify(""),
      "import.meta.env.VITE_CLERK_JWT_TEMPLATE": JSON.stringify(""),
      "import.meta.env.VITE_CLERK_CLI_OAUTH_CLIENT_ID": JSON.stringify(""),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_URL": JSON.stringify(""),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_DATASET": JSON.stringify(""),
      "import.meta.env.VITE_RELAY_OTLP_TRACES_TOKEN": JSON.stringify(""),
      "import.meta.env.VITE_HOSTED_APP_URL": JSON.stringify(""),
      "import.meta.env.VITE_HOSTED_APP_CHANNEL": JSON.stringify(""),
      "import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY": JSON.stringify(""),
      "import.meta.env.VITE_RELEASE_CHANNEL": JSON.stringify(""),
      "import.meta.env.APP_VERSION": JSON.stringify(webPkg.version),
    },
    resolve: {
      tsconfigPaths: true,
      dedupe: ["react", "react-dom"],
    },
    oxc: {
      target: ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"],
    },
    test: {
      name: "sap-browser",
      include: enableReactCompiler
        ? [
            "src/sapAde/**/*.browser.test.{ts,tsx}",
            "src/components/pullRequest/pullRequestActionPending.browser.test.tsx",
          ]
        : ["src/sapAde/**/*.browser.test.{ts,tsx}"],
      fileParallelism: true,
      hookTimeout: 15_000,
      testTimeout: 15_000,
      setupFiles: ["./test/browserSetup.ts"],
      api: { port: browserTestApiPort, strictPort: false },
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: "chromium" }],
        screenshotFailures: false,
        commands: {
          resetPointer: async ({ page }) => {
            await page.mouse.move(-1, -1);
          },
          pointerDown: async ({ page }) => {
            await page.mouse.down();
          },
          pointerUp: async ({ page }) => {
            await page.mouse.up();
          },
        },
      },
    },
  };
});
