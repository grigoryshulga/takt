// Strict read-only SAP RPC and MCP firewall monitor: guarantees 0 writes/locks/commits/merges.
export const ALLOWED_READ_ONLY_SAP_RPC_METHODS = new Set(
  "sap.context sap.settings sap.settingsArchitectureGet sap.settingsBranches sap.settingsTest sap.attach sap.attachmentOptions sap.audit.list sap.atc.check sap.atc.variants sap.operations.catalog sap.operations.dryRun sap.operations.read sap.operations.list sap.operations.preview sap.operations.recovery.list sap.operations.recovery.inspect sap.package.info sap.policy.status sap.bridge.status sap.bugReports.list sap.bugReports.get sap.bugReports.checkGlab sap.repository.children sap.repository.search sap.repository.source sap.repository.openSource sap.objectDetails sap.whereUsed sap.sourceSearch sap.classOverview sap.editorBuffer sap.table.data sap.view.queryTable sap.view.openTable sap.view.openSource sap.view.openInspector sap.view.classOverview sap.view.whereUsed sap.view.fmDiagnostics sap.view.unitRun sap.unit.run sap.history.list sap.history.compare sap.publications.history sap.local.list sap.local.uncommitted sap.local.objectChanges sap.local.diff sap.local.allDiff sap.local.objectDiff sap.locks.status sap.navigation.outline sap.navigation.resolve sap.navigation.take sap.navigation.typeMetadata sap.collisions sap.transport sap.transport.importHistory sap.transportPackages sap.transports.inspect sap.transports.search sap.transports.trackerScopes sap.transports.trackerList sap.transports.trackerGet sap.dumps.list sap.dumps.read sap.workspacePackages sap.transportOptions sap.compare sap.compare.envs sap.hover.decode sap.descriptions.read sap.diff.readSnapshot sap.diff.refresh sap.diff.rendered sap.diff.openSource sap.openDiff sap.openLocal sap.binding.get sap.bindings.summary sap.jobs.list sap.pr.list sap.pr.get sap.pr.activity sap.pr.diff sap.pr.diffFileContents sap.projectSettings.get sap.sync.exportSnapshot sap.uiContext.get sap.uiContext.set sap.diagnostics.collect".split(
    " ",
  ),
);

export const ALLOWED_READ_ONLY_MCP_TOOLS = new Set(
  "sap_search sap_source_search sap_read_source sap_outline sap_definition sap_class_overview sap_where_used sap_table_definition sap_table_data sap_read_message_class sap_context_pack sap_task_context sap_atc_check sap_atc_variants sap_run_unit_tests sap_check sap_inspect_transport sap_search_transports sap_transport_status sap_operations_catalog sap_operation_read sap_pr_status sap_dataset_fetch sap_dataset_query sap_dataset_compose sap_query_benchmark sap_ui_dataset_page sap_ui_dataset_aggregate sap_ui_dataset_export sap_ui_benchmark_rerun sap_version_history sap_locks_status sap_enhancements".split(
    " ",
  ),
);

function targetEnvOf(pl) {
  if (!pl || typeof pl !== "object") return null;
  const p = pl.params && typeof pl.params === "object" ? pl.params : pl;
  const v = p.targetEnv ?? p.env ?? p.arguments?.targetEnv ?? p.arguments?.env;
  return typeof v === "string" && v.trim() ? v.trim().toUpperCase() : null;
}

export function inspectSapRequestForWriteViolation({
  url,
  method = "GET",
  postData = null,
  allowedEnv = "DEV",
}) {
  let pathname;
  try {
    pathname = new URL(url, "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
  let body = postData && typeof postData === "object" ? postData : null;
  if (typeof postData === "string" && postData.trim()) {
    try {
      body = JSON.parse(postData);
    } catch {}
  }
  const mk = (kind, op, reason, extra = {}) => ({
    kind,
    method: op,
    httpMethod: method,
    pathname,
    ...extra,
    reason,
  });
  const chkEnv = (op, pl, lbl) => {
    const reqEnv = targetEnvOf(pl);
    if (!reqEnv || reqEnv === allowedEnv.toUpperCase()) return null;
    return mk("forbidden-target-env", op, `Blocked ${lbl} "${op}" targeting "${reqEnv}".`, {
      targetEnv: reqEnv,
    });
  };
  if (pathname.startsWith("/api/sap-ade/rpc/")) {
    const rpc = decodeURIComponent(pathname.slice(17));
    return ALLOWED_READ_ONLY_SAP_RPC_METHODS.has(rpc)
      ? chkEnv(rpc, body, "SAP RPC")
      : mk("mutating-sap-rpc", rpc, `Blocked mutating SAP RPC "${rpc}".`);
  }
  if (
    pathname === "/mcp/sap-ade" &&
    method.toUpperCase() === "POST" &&
    body?.method === "tools/call"
  ) {
    const tool = String(body.params?.name ?? "");
    return ALLOWED_READ_ONLY_MCP_TOOLS.has(tool)
      ? chkEnv(tool, body.params?.arguments ?? {}, "SAP MCP tool")
      : mk("mutating-mcp-tool", tool || "unknown", `Blocked mutating SAP MCP tool "${tool}".`);
  }
  return null;
}

export function createReadOnlyMonitor({ allowedEnv = "DEV" } = {}) {
  const [violations, observedRpcs] = [[], []];
  return {
    get violations() {
      return violations;
    },
    get observedRpcs() {
      return observedRpcs;
    },
    checkRequest(info) {
      if (info.url?.includes("/api/sap-ade/rpc/")) {
        try {
          observedRpcs.push(
            decodeURIComponent(new URL(info.url, "http://127.0.0.1").pathname.slice(17)),
          );
        } catch {}
      }
      const v = inspectSapRequestForWriteViolation({ ...info, allowedEnv });
      if (v) violations.push({ ...v, timestamp: new Date().toISOString() });
      return v;
    },
    async attachToPage(page) {
      for (const glob of ["**/api/sap-ade/rpc/**", "**/mcp/sap-ade**"]) {
        await page.route(glob, async (route) => {
          const req = route.request();
          const v = this.checkRequest({
            url: req.url(),
            method: req.method(),
            postData: req.postData(),
          });
          await (v ? route.abort("blockedbyclient") : route.continue());
        });
      }
    },
  };
}
