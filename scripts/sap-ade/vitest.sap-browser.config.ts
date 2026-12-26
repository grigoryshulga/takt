import * as NodeModule from "node:module";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { defineConfig, type Plugin } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";
import "vite-plus/test/config";

const WEB_URL = new URL("../../apps/web/", import.meta.url);
const WEB_DIR = NodeURL.fileURLToPath(WEB_URL).replace(/[\\/]+$/, "");
const CACHE_DIR = NodeURL.fileURLToPath(new URL("node_modules/.vite-sap-browser", WEB_URL));
const webReq = NodeModule.createRequire(new URL("package.json", WEB_URL));
const webPkg = webReq("./package.json") as { version: string };

let h = 0x811c9dc5;
for (let i = 0; i < WEB_DIR.length; i += 1) h = Math.imul(h ^ WEB_DIR.charCodeAt(i), 0x01000193);
// Hash checkout paths to ports 24000-27999 so concurrent browser runs never collide.
const browserTestApiPort = 24_000 + ((h >>> 0) % 4_000);
const compiler = NodeProcess.env.TAKT_TEST_REACT_COMPILER === "1";

const OPT_DEPS =
  "vite-plus/test/browser react react-dom react-dom/client react/jsx-dev-runtime react/jsx-runtime lucide-react zustand zustand/react/shallow @tanstack/react-router @pierre/diffs @pierre/diffs/react @pierre/diffs/ssr @base-ui/react/collapsible @base-ui/react/dialog @base-ui/react/menu @base-ui/react/popover @base-ui/react/scroll-area @base-ui/react/select @base-ui/react/tabs @base-ui/react/tooltip @effect/atom-react @effect/vitest class-variance-authority tailwind-merge gt-react effect/Array effect/Order".split(
    " ",
  );
const EMPTY_ENVS =
  "VITE_WS_URL VITE_HTTP_URL VITE_T3CODE_RELAY_URL VITE_CLERK_PUBLISHABLE_KEY VITE_CLERK_JWT_TEMPLATE VITE_CLERK_CLI_OAUTH_CLIENT_ID VITE_RELAY_OTLP_TRACES_URL VITE_RELAY_OTLP_TRACES_DATASET VITE_RELAY_OTLP_TRACES_TOKEN VITE_HOSTED_APP_URL VITE_HOSTED_APP_CHANNEL T3CODE_DESKTOP_UPDATE_REPOSITORY VITE_RELEASE_CHANNEL".split(
    " ",
  );
const loadPlugin = (name: string) => import(NodeURL.pathToFileURL(webReq.resolve(name)).href);

export default defineConfig(async () => {
  const [{ default: react }, { default: tailwindcss }] = (await Promise.all([
    loadPlugin("@vitejs/plugin-react"),
    loadPlugin("@tailwindcss/vite"),
  ])) as [
    { default: (o?: { compiler?: boolean }) => Plugin | Plugin[] },
    { default: () => Plugin[] },
  ];

  const include = [
    "src/sapAde/**/*.browser.test.{ts,tsx}",
    ...(compiler ? ["src/components/pullRequest/pullRequestActionPending.browser.test.tsx"] : []),
  ];
  const define = {
    ...Object.fromEntries(EMPTY_ENVS.map((k) => [`import.meta.env.${k}`, '""'])),
    "import.meta.env.APP_VERSION": JSON.stringify(webPkg.version),
  };
  const commands = {
    resetPointer: async ({
      page,
    }: {
      page: { mouse: { move: (x: number, y: number) => Promise<void> } };
    }) => void (await page.mouse.move(-1, -1)),
    pointerDown: async ({ page }: { page: { mouse: { down: () => Promise<void> } } }) =>
      void (await page.mouse.down()),
    pointerUp: async ({ page }: { page: { mouse: { up: () => Promise<void> } } }) =>
      void (await page.mouse.up()),
  };
  const pending: Plugin = {
    name: "takt:test-pending-response",
    configureServer: (s) => void s.middlewares.use("/__test-pending/", () => {}),
  };
  const browser = {
    enabled: true,
    headless: true,
    provider: playwright(),
    instances: [{ browser: "chromium" as const }],
    screenshotFailures: false,
    commands,
  };
  return {
    root: WEB_DIR,
    cacheDir: CACHE_DIR,
    plugins: [pending, compiler ? react({ compiler: true }) : react(), tailwindcss()],
    optimizeDeps: { include: OPT_DEPS },
    define,
    resolve: { tsconfigPaths: true, dedupe: ["react", "react-dom"] },
    oxc: { target: ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"] },
    test: {
      name: "sap-browser",
      include,
      fileParallelism: true,
      hookTimeout: 15_000,
      testTimeout: 15_000,
      setupFiles: ["./test/browserSetup.ts"],
      api: { port: browserTestApiPort, strictPort: false },
      browser,
    },
  };
});
