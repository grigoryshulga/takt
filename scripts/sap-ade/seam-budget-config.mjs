// Shared seam-budget rules for the SAP ADE fork. Kept in one module so the
// budget gate and the upstream sync script cannot drift apart.

export const UPSTREAM_LINE_BUDGET = 55;

export const GENERATED_FILES = new Set(["pnpm-lock.yaml", "apps/web/src/routeTree.gen.ts"]);

export const RED_ZONE = new Set([
  "apps/server/src/ws.ts",
  "packages/contracts/src/rpc.ts",
  "packages/contracts/src/settings.ts",
  "apps/web/src/components/Sidebar.tsx",
  "pnpm-workspace.yaml",
  "apps/web/src/components/settings/settingsSearch.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/serverSettings.ts",
  "apps/web/src/components/ChatView.tsx",
  "apps/server/src/httpCors.ts",
  "apps/web/vite.config.ts",
  "packages/shared/src/devProxy.ts",
  "apps/web/src/lib/syntaxHighlighting.ts",
  "apps/web/src/components/DiffWorkerPoolProvider.tsx",
  "packages/client-runtime/src/highlightingExtensions.ts",
]);
