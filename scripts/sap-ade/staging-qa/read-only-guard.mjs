// Strict read-only SAP RPC and MCP firewall monitor: guarantees 0 writes/locks/commits/merges.

// Explicitly permitted SAP ADE RPC methods during Layer B read-only staging QA.
// Any SAP RPC outside this set is treated as a mutating or unapproved operation and blocked.
export const ALLOWED_READ_ONLY_SAP_RPC_METHODS = new Set([
  "sap.context",
  "sap.settings",
  "sap.settingsArchitectureGet",
  "sap.settingsBranches",
  "sap.settingsTest",
  "sap.attach",
  "sap.attachmentOptions",
  "sap.audit.list",
  "sap.atc.check",
  "sap.atc.variants",
  "sap.operations.catalog",
  "sap.operations.dryRun",
  "sap.operations.read",
  "sap.operations.list",
  "sap.operations.preview",
  "sap.operations.recovery.list",
  "sap.operations.recovery.inspect",
  "sap.package.info",
  "sap.policy.status",
  "sap.bridge.status",
  "sap.bugReports.list",
  "sap.bugReports.get",
  "sap.bugReports.checkGlab",
  "sap.repository.children",
  "sap.repository.search",
  "sap.repository.source",
  "sap.repository.openSource",
  "sap.objectDetails",
  "sap.whereUsed",
  "sap.sourceSearch",
  "sap.classOverview",
  "sap.editorBuffer",
  "sap.table.data",
  "sap.view.queryTable",
  "sap.view.openTable",
  "sap.view.openSource",
  "sap.view.openInspector",
  "sap.view.classOverview",
  "sap.view.whereUsed",
  "sap.view.fmDiagnostics",
  "sap.view.unitRun",
  "sap.unit.run",
  "sap.history.list",
  "sap.history.compare",
  "sap.publications.history",
  "sap.local.list",
  "sap.local.uncommitted",
  "sap.local.objectChanges",
  "sap.local.diff",
  "sap.local.allDiff",
  "sap.local.objectDiff",
  "sap.locks.status",
  "sap.navigation.outline",
  "sap.navigation.resolve",
  "sap.navigation.take",
  "sap.navigation.typeMetadata",
  "sap.collisions",
  "sap.transport",
  "sap.transport.importHistory",
  "sap.transportPackages",
  "sap.transports.inspect",
  "sap.transports.search",
  "sap.transports.trackerScopes",
  "sap.transports.trackerList",
  "sap.transports.trackerGet",
  "sap.dumps.list",
  "sap.dumps.read",
  "sap.workspacePackages",
  "sap.transportOptions",
  "sap.compare",
  "sap.compare.envs",
  "sap.hover.decode",
  "sap.descriptions.read",
  "sap.diff.readSnapshot",
  "sap.diff.refresh",
  "sap.diff.rendered",
  "sap.diff.openSource",
  "sap.openDiff",
  "sap.openLocal",
  "sap.binding.get",
  "sap.bindings.summary",
  "sap.jobs.list",
  "sap.pr.list",
  "sap.pr.get",
  "sap.pr.activity",
  "sap.pr.diff",
  "sap.pr.diffFileContents",
  "sap.projectSettings.get",
  "sap.sync.exportSnapshot",
  "sap.uiContext.get",
  "sap.uiContext.set",
  "sap.diagnostics.collect",
]);

export const ALLOWED_READ_ONLY_MCP_TOOLS = new Set([
  "sap_search",
  "sap_source_search",
  "sap_read_source",
  "sap_outline",
  "sap_definition",
  "sap_class_overview",
  "sap_where_used",
  "sap_table_definition",
  "sap_table_data",
  "sap_read_message_class",
  "sap_context_pack",
  "sap_task_context",
  "sap_atc_check",
  "sap_atc_variants",
  "sap_run_unit_tests",
  "sap_check",
  "sap_inspect_transport",
  "sap_search_transports",
  "sap_transport_status",
  "sap_operations_catalog",
  "sap_operation_read",
  "sap_pr_status",
  "sap_dataset_fetch",
  "sap_dataset_query",
  "sap_dataset_compose",
  "sap_query_benchmark",
  "sap_ui_dataset_page",
  "sap_ui_dataset_aggregate",
  "sap_ui_dataset_export",
  "sap_ui_benchmark_rerun",
  "sap_version_history",
  "sap_locks_status",
  "sap_enhancements",
]);

function extractTargetEnv(payload) {
  if (typeof payload !== "object" || payload === null) return null;
  const params =
    typeof payload.params === "object" && payload.params !== null ? payload.params : payload;
  const candidate =
    params.targetEnv ?? params.env ?? params.arguments?.targetEnv ?? params.arguments?.env;
  if (typeof candidate !== "string" || candidate.trim().length === 0) return null;
  return candidate.trim().toUpperCase();
}

export function inspectSapRequestForWriteViolation({
  url,
  method = "GET",
  postData = null,
  allowedEnv = "DEV",
}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url, "http://127.0.0.1");
  } catch {
    return null;
  }

  let parsedBody = null;
  if (typeof postData === "string" && postData.trim().length > 0) {
    try {
      parsedBody = JSON.parse(postData);
    } catch {
      parsedBody = null;
    }
  } else if (typeof postData === "object" && postData !== null) {
    parsedBody = postData;
  }

  const pathname = parsedUrl.pathname;

  if (pathname.startsWith("/api/sap-ade/rpc/")) {
    const rpcMethod = decodeURIComponent(pathname.slice("/api/sap-ade/rpc/".length));
    if (!ALLOWED_READ_ONLY_SAP_RPC_METHODS.has(rpcMethod)) {
      return {
        kind: "mutating-sap-rpc",
        method: rpcMethod,
        httpMethod: method,
        pathname,
        reason: `Blocked mutating or non-read-only SAP RPC "${rpcMethod}".`,
      };
    }
    const requestedEnv = extractTargetEnv(parsedBody);
    if (requestedEnv !== null && requestedEnv !== allowedEnv.toUpperCase()) {
      return {
        kind: "forbidden-target-env",
        method: rpcMethod,
        httpMethod: method,
        pathname,
        targetEnv: requestedEnv,
        reason: `Blocked SAP RPC "${rpcMethod}" targeting non-${allowedEnv} environment "${requestedEnv}".`,
      };
    }
    return null;
  }

  if (pathname === "/mcp/sap-ade" && method.toUpperCase() === "POST" && parsedBody) {
    const jsonRpcMethod = parsedBody.method;
    if (jsonRpcMethod === "tools/call") {
      const toolName = String(parsedBody.params?.name ?? "");
      if (!ALLOWED_READ_ONLY_MCP_TOOLS.has(toolName)) {
        return {
          kind: "mutating-mcp-tool",
          method: toolName || "unknown",
          httpMethod: method,
          pathname,
          reason: `Blocked mutating or non-read-only SAP MCP tool "${toolName}".`,
        };
      }
      const requestedEnv = extractTargetEnv(parsedBody.params?.arguments ?? {});
      if (requestedEnv !== null && requestedEnv !== allowedEnv.toUpperCase()) {
        return {
          kind: "forbidden-target-env",
          method: toolName,
          httpMethod: method,
          pathname,
          targetEnv: requestedEnv,
          reason: `Blocked SAP MCP tool "${toolName}" targeting non-${allowedEnv} environment "${requestedEnv}".`,
        };
      }
    }
  }

  return null;
}

export function createReadOnlyMonitor({ allowedEnv = "DEV" } = {}) {
  const violations = [];
  const observedRpcs = [];

  return {
    get violations() {
      return violations;
    },
    get observedRpcs() {
      return observedRpcs;
    },
    checkRequest(requestInfo) {
      if (requestInfo.url && requestInfo.url.includes("/api/sap-ade/rpc/")) {
        try {
          const parsed = new URL(requestInfo.url, "http://127.0.0.1");
          observedRpcs.push(decodeURIComponent(parsed.pathname.slice("/api/sap-ade/rpc/".length)));
        } catch {
          // Ignore malformed URLs during observation.
        }
      }
      const violation = inspectSapRequestForWriteViolation({
        ...requestInfo,
        allowedEnv,
      });
      if (violation !== null) {
        violations.push({
          ...violation,
          timestamp: new Date().toISOString(),
        });
      }
      return violation;
    },
    async attachToPage(page) {
      await page.route("**/api/sap-ade/rpc/**", async (route) => {
        const req = route.request();
        const violation = this.checkRequest({
          url: req.url(),
          method: req.method(),
          postData: req.postData(),
        });
        if (violation !== null) {
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });
      await page.route("**/mcp/sap-ade**", async (route) => {
        const req = route.request();
        const violation = this.checkRequest({
          url: req.url(),
          method: req.method(),
          postData: req.postData(),
        });
        if (violation !== null) {
          await route.abort("blockedbyclient");
          return;
        }
        await route.continue();
      });
    },
  };
}
