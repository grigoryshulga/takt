import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const assert = NodeAssert.default;
const { existsSync } = NodeFS;
const { readFile, readdir } = NodeFSP;
const { join, resolve } = NodePath;
const { test } = NodeTest;
const { fileURLToPath } = NodeURL;

const root = fileURLToPath(new URL("..", import.meta.url));
const contractsDir = join(root, "src", "contracts");

async function readPortsSurface() {
  const parts = await Promise.all([
    readFile(join(contractsDir, "ports.d.ts"), "utf8"),
    readFile(join(contractsDir, "rpc-types.generated.d.ts"), "utf8"),
    readFile(join(contractsDir, "host-ports.d.ts"), "utf8"),
  ]);
  return parts.join("\n");
}

test("src/contracts contains only TS contracts with no legacy JS engine or host coupling", async () => {
  const files = (await readdir(contractsDir, { recursive: true }))
    .filter((file) => !file.startsWith("."))
    .sort();

  assert.ok(files.includes("ports.d.ts"), "src/contracts/ports.d.ts must exist");
  assert.ok(files.includes("host-ports.d.ts"), "src/contracts/host-ports.d.ts must exist");
  assert.ok(
    files.includes("rpc-types.generated.d.ts"),
    "src/contracts/rpc-types.generated.d.ts must exist",
  );
  assert.ok(
    files.includes("rpc-manifest.generated.json"),
    "src/contracts/rpc-manifest.generated.json must exist",
  );
  assert.ok(files.includes("index.d.mts"), "src/contracts/index.d.mts must exist");
  assert.ok(
    files.includes("mcp-tools-contract.json"),
    "src/contracts/mcp-tools-contract.json must exist",
  );

  for (const file of files) {
    const allowed =
      file === "ports.d.ts" ||
      file === "host-ports.d.ts" ||
      file === "rpc-types.generated.d.ts" ||
      file === "rpc-manifest.generated.json" ||
      file === "index.d.mts" ||
      file === "mcp-tools-contract.json";
    assert.ok(allowed, `Unexpected file in src/contracts: src/contracts/${file}`);

    const source = await readFile(join(contractsDir, file), "utf8");
    assert.doesNotMatch(
      source,
      /\borca\./,
      `src/contracts/${file} must not reference the Orca API`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]orca/,
      `src/contracts/${file} must not import the Orca host`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]node:/,
      `src/contracts/${file} must not import Node built-ins`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.\/\.\.\/\.\.\//,
      `src/contracts/${file} escapes the package`,
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]\.\.?\/(?:abap|git|mcp|publish|runtime|sap|views|config|index\.mjs)/,
      `src/contracts/${file} must not import removed legacy JS engine modules`,
    );
  }
});

test("TS contracts expose Go host protocol and MCP outputSchema / structuredContent types", async () => {
  const ports = await readPortsSurface();
  const index = await readFile(join(contractsDir, "index.d.mts"), "utf8");

  for (const symbol of [
    "SapAdePorts",
    "SapAdeMcpRoleProfile",
    "McpToolDescriptor",
    "McpToolExecution",
    "McpTask",
    "McpTaskStatus",
    "McpCreateTaskResult",
    "McpListTasksResult",
    "McpResourceDescriptor",
    "McpResourceTemplateDescriptor",
    "McpResourceContents",
    "SapAdeAgentToolDefinition",
    "outputSchema?: Record<string, unknown>",
    "readonly _meta?: Record<string, unknown>",
    "McpToolCallResult",
    "structuredContent?:",
    "TruncatedStructuredContent",
    "AgentMcpSpilledResult",
    "SapContextReadParams",
    "SapContextReadResult",
    "HostInitializeParams",
    "HostInitializeResult",
    "CoreFailureEffect",
    "CoreFailureRetryPolicy",
    "CoreFailure",
    "readonly failure?: CoreFailure",
    "RpcManifestEntry",
    "SapLandscapeAccessMode",
    "SapLandscapeCapabilityKey",
    "SapLandscapeErrorCode",
    "SapStmsEnvironment",
    "SapResolvedEnvironment",
    "LANDSCAPE_ENV_UNKNOWN",
    "SapEnvCapabilities",
    "PublicLandscapeEnvironment",
    "PublicLandscapeProfile",
    "TargetEnvParam",
    "TransportStmsState",
    "TransportStmsStage",
    "TransportSearchParams",
    "TransportSearchItem",
    "TransportSearchResult",
    "TransportInspectParams",
    "TransportInspectObject",
    "TransportInspectTask",
    "TransportInspectResult",
    "SapAtcPriority",
    "SapAtcScopeKind",
    "SapAtcGateMode",
    "SapAtcGateThreshold",
    "SapAtcGateAction",
    "SapAtcErrorCode",
    "SapAtcVariant",
    "SapAtcVariantsParams",
    "SapAtcVariantsResult",
    "SapAtcScope",
    "SapAtcSummary",
    "SapAtcFinding",
    "SapAtcCheckParams",
    "SapAtcCheckResult",
    "SapAtcGateTarget",
    "SapAtcGateResult",
    "SapNavigationOutlineKind",
    "SapNavigationOutlineVisibility",
    "SapNavigationOutlineParams",
    "SapNavigationOutlineNode",
    "SapNavigationOutlineResult",
    "SapNavigationResolveSource",
    "SapNavigationResolveParams",
    "SapNavigationResolveResult",
    "SapNavigationTypeMetadataTarget",
    "SapNavigationTypeMetadataParams",
    "SapNavigationTypeMetadataItem",
    "SapNavigationTypeMetadataResult",
    "SapLockOwnership",
    "SapLocksStatusParams",
    "SapLocksStatusResult",
    "SapCompareEnvsObjectType",
    "SapCompareEnvsCanonicalObjectType",
    "SapCompareEnvsParams",
    "SapCompareEnvsSide",
    "SapCompareEnvsResult",
    "SapUnitTestStatus",
    "SapUnitRunParams",
    "SapUnitSummary",
    "SapUnitTestMethod",
    "SapUnitTestClass",
    "SapUnitRunResult",
    "SapPackageTransferRule",
    "SapPackageInfoParams",
    "SapPackageInfoResult",
    "SapPackageChangeMode",
    "SapPackageChangeParams",
    "SapPackageChangePreview",
    "SapPackageChangeResult",
    "WorktreePackageFolder",
    "WorktreePackageFolderScan",
    "PublishBatchPackageSummary",
    "PublishBatchStepPackageMeta",
    "sap.collision.ownershipChanged",
    "BranchOverlapSeverity",
    "BranchOverlapTransition",
    "BranchOverlapReason",
    "BranchOverlapOwnerMetadata",
    "BranchOverlapCollision",
    "BranchOverlapCollisionReport",
    "BranchOverlapOwnershipChangedEvent",
    "SapSyncSecretRefMode",
    "SapSyncSecretRef",
    "SapSyncLandscapeEnvironment",
    "SapSyncProfile",
    "SapSyncGlobalSettings",
    "SapSyncProjectSetting",
    "SapPrWritingStyleMode",
    "SapPrWritingStyleConfig",
    "SapSettingsSetPrWritingStyleParams",
    "prWritingStyle?: SapPrWritingStyleConfig",
    "SapSyncSnapshot",
    "SapSyncExportParams",
    "SapSyncExportResult",
    "SapSyncMergeStrategy",
    "SapSyncScope",
    "SapSyncChangeItem",
    "SapSyncSkippedItem",
    "SapSyncConflictItem",
    "SapSyncImportSummary",
    "SapSyncImportParams",
    "SapSyncImportResult",
    "TelemetryConfig",
    "TelemetryPushStatus",
    "TelemetryPushObjectRef",
    "TelemetryPushError",
    "TelemetryPushReport",
    "TelemetryIssueCategory",
    "TelemetryIssueReport",
    "sap.bugReport.pending",
    "sap.bugReport.updated",
    "sap.bugReport.submitted",
    "BugReportingMode",
    "BugReportingConfig",
    "SapSettingsSetBugReportingParams",
    "BugReportErrorCode",
    "BugReportCheckGlabStatus",
    "SapBugReportCheckGlabParams",
    "SapBugReportCheckGlabResult",
    "BugReportSeverity",
    "BugReportComponent",
    "BugReportStatus",
    "BugReportTransportKind",
    "BugReportMetadata",
    "BugReportDraft",
    "BugReportRecord",
    "SapBugReportInput",
    "SapBugReportResult",
    "SapBugReportConfirmParams",
    "SapBugReportConfirmResult",
    "SapBugReportRejectParams",
    "SapBugReportRejectResult",
    "SapBugReportListResult",
    "SapBugReportEvent",
    "SapDataEngineErrorCode",
    "CARTESIAN_EXPLOSION",
    "MATERIALIZE_ROW_LIMIT_EXCEEDED",
    "SAP_DATA_QUERY_TIMEOUT",
    "SapDatasetColumnSchema",
    "SapDatasetSource",
    "SapDatasetIndexInfo",
    "SapDatasetIndexMatch",
    "SapDatasetIndexCoverageStatus",
    "SapDatasetIndexCoverage",
    "SapDatasetInFilter",
    "SapDatasetFetchParams",
    "SapDatasetFetchResult",
    "SapDatasetQueryRef",
    "SapDatasetQueryParams",
    "SapDatasetQueryResult",
    "SapDatasetComposeSource",
    "SapDatasetComposeJoinType",
    "SapDatasetComposeJoinOn",
    "SapDatasetComposeJoin",
    "SapDatasetComposeFilterOp",
    "SapDatasetComposeFilter",
    "SapDatasetComposeSelectItem",
    "SapDatasetComposeComputedColumn",
    "SapDatasetComposeGroupByItem",
    "SapDatasetComposeAggregationOp",
    "SapDatasetComposeAggregation",
    "SapDatasetComposeHavingOp",
    "SapDatasetComposeHaving",
    "SapDatasetComposeOrderBy",
    "SapDatasetComposeParams",
    "SapDatasetComposeResult",
    "SapUIDatasetFilterOp",
    "SapUIDatasetFilter",
    "SapUIDatasetPageParams",
    "SapUIDatasetPageResult",
    "SapUIDatasetAggregateOp",
    "SapUIDatasetAggregateMetric",
    "SapUIDatasetAggregateParams",
    "SapUIDatasetAggregateResult",
    "SapUIDatasetExportFormat",
    "SapUIDatasetExportParams",
    "SapUIDatasetExportResult",
  ]) {
    assert.ok(ports.includes(symbol), `src/contracts/ports.d.ts is missing ${symbol}`);
  }

  for (const exported of [
    "SapAdePorts",
    "SapAdeMcpRoleProfile",
    "McpToolDescriptor",
    "McpToolExecution",
    "McpTask",
    "McpResourceDescriptor",
    "McpResourceContents",
    "SapAdeAgentToolDefinition",
    "McpToolCallResult",
    "TruncatedStructuredContent",
    "CoreFailureEffect",
    "CoreFailureRetryPolicy",
    "CoreFailure",
    "HostInitializeResult",
    "SapEnvCapabilities",
    "PublicLandscapeEnvironment",
    "PublicLandscapeProfile",
    "SapLandscapeErrorCode",
    "SapStmsEnvironment",
    "SapResolvedEnvironment",
    "TargetEnvParam",
    "TransportStmsState",
    "TransportStmsStage",
    "TransportSearchParams",
    "TransportSearchItem",
    "TransportSearchResult",
    "TransportInspectParams",
    "TransportInspectObject",
    "TransportInspectTask",
    "TransportInspectResult",
    "SapAtcPriority",
    "SapAtcScopeKind",
    "SapAtcGateMode",
    "SapAtcGateThreshold",
    "SapAtcGateAction",
    "SapAtcErrorCode",
    "SapAtcVariant",
    "SapAtcVariantsParams",
    "SapAtcVariantsResult",
    "SapAtcScope",
    "SapAtcSummary",
    "SapAtcFinding",
    "SapAtcCheckParams",
    "SapAtcCheckResult",
    "SapAtcGateTarget",
    "SapAtcGateResult",
    "SapNavigationOutlineKind",
    "SapNavigationOutlineVisibility",
    "SapNavigationOutlineParams",
    "SapNavigationOutlineNode",
    "SapNavigationOutlineResult",
    "SapNavigationResolveSource",
    "SapNavigationResolveParams",
    "SapNavigationResolveResult",
    "SapNavigationTypeMetadataTarget",
    "SapNavigationTypeMetadataParams",
    "SapNavigationTypeMetadataItem",
    "SapNavigationTypeMetadataResult",
    "SapLockOwnership",
    "SapLocksStatusParams",
    "SapLocksStatusResult",
    "SapCompareEnvsObjectType",
    "SapCompareEnvsCanonicalObjectType",
    "SapCompareEnvsParams",
    "SapCompareEnvsSide",
    "SapCompareEnvsResult",
    "SapUnitTestStatus",
    "SapUnitRunParams",
    "SapUnitSummary",
    "SapUnitTestMethod",
    "SapUnitTestClass",
    "SapUnitRunResult",
    "SapPackageTransferRule",
    "SapPackageInfoParams",
    "SapPackageInfoResult",
    "SapPackageChangeMode",
    "SapPackageChangeParams",
    "SapPackageChangePreview",
    "SapPackageChangeResult",
    "WorktreePackageFolder",
    "WorktreePackageFolderScan",
    "PublishBatchPackageSummary",
    "PublishBatchStepPackageMeta",
    "BranchOverlapSeverity",
    "BranchOverlapTransition",
    "BranchOverlapReason",
    "BranchOverlapOwnerMetadata",
    "BranchOverlapCollision",
    "BranchOverlapCollisionReport",
    "BranchOverlapOwnershipChangedEvent",
    "SapSyncSecretRefMode",
    "SapSyncSecretRef",
    "SapSyncLandscapeEnvironment",
    "SapSyncProfile",
    "SapSyncGlobalSettings",
    "SapSyncProjectSetting",
    "SapPrWritingStyleMode",
    "SapPrWritingStyleConfig",
    "SapSettingsSetPrWritingStyleParams",
    "SapSyncSnapshot",
    "SapSyncExportParams",
    "SapSyncExportResult",
    "SapSyncMergeStrategy",
    "SapSyncScope",
    "SapSyncChangeItem",
    "SapSyncSkippedItem",
    "SapSyncConflictItem",
    "SapSyncImportSummary",
    "SapSyncImportParams",
    "SapSyncImportResult",
    "TelemetryConfig",
    "TelemetryPushStatus",
    "TelemetryPushObjectRef",
    "TelemetryPushError",
    "TelemetryPushReport",
    "TelemetryIssueCategory",
    "TelemetryIssueReport",
    "BugReportingMode",
    "BugReportingConfig",
    "SapSettingsSetBugReportingParams",
    "BugReportErrorCode",
    "BugReportCheckGlabStatus",
    "SapBugReportCheckGlabParams",
    "SapBugReportCheckGlabResult",
    "BugReportSeverity",
    "BugReportComponent",
    "BugReportStatus",
    "BugReportTransportKind",
    "BugReportMetadata",
    "BugReportDraft",
    "BugReportRecord",
    "SapBugReportInput",
    "SapBugReportResult",
    "SapBugReportConfirmParams",
    "SapBugReportConfirmResult",
    "SapBugReportRejectParams",
    "SapBugReportRejectResult",
    "SapBugReportListResult",
    "SapBugReportEvent",
    "SapDataEngineErrorCode",
    "SapDatasetColumnSchema",
    "SapDatasetSource",
    "SapDatasetIndexInfo",
    "SapDatasetIndexMatch",
    "SapDatasetIndexCoverageStatus",
    "SapDatasetIndexCoverage",
    "SapDatasetInFilter",
    "SapDatasetFetchParams",
    "SapDatasetFetchResult",
    "SapDatasetQueryRef",
    "SapDatasetQueryParams",
    "SapDatasetQueryResult",
    "SapDatasetComposeSource",
    "SapDatasetComposeJoinType",
    "SapDatasetComposeJoinOn",
    "SapDatasetComposeJoin",
    "SapDatasetComposeFilterOp",
    "SapDatasetComposeFilter",
    "SapDatasetComposeSelectItem",
    "SapDatasetComposeComputedColumn",
    "SapDatasetComposeGroupByItem",
    "SapDatasetComposeAggregationOp",
    "SapDatasetComposeAggregation",
    "SapDatasetComposeHavingOp",
    "SapDatasetComposeHaving",
    "SapDatasetComposeOrderBy",
    "SapDatasetComposeParams",
    "SapDatasetComposeResult",
    "SapUIDatasetFilterOp",
    "SapUIDatasetFilter",
    "SapUIDatasetPageParams",
    "SapUIDatasetPageResult",
    "SapUIDatasetAggregateOp",
    "SapUIDatasetAggregateMetric",
    "SapUIDatasetAggregateParams",
    "SapUIDatasetAggregateResult",
    "SapUIDatasetExportFormat",
    "SapUIDatasetExportParams",
    "SapUIDatasetExportResult",
  ]) {
    assert.ok(index.includes(exported), `src/contracts/index.d.mts is missing export ${exported}`);
  }

  assert.doesNotMatch(
    ports,
    /declare function createSapAdeCore/,
    "createSapAdeCore JS runtime declaration should be removed",
  );
  assert.doesNotMatch(
    index,
    /declare function createSapAdeCore/,
    "createSapAdeCore JS runtime declaration should be removed",
  );

  for (const field of [
    "atcGateThreshold?:",
    "atcGateAction?:",
    "violatingFindings?: readonly SapAtcFinding[]",
  ]) {
    assert.ok(ports.includes(field), `TS contract surface is missing ${field}`);
  }
});

test("package.json exports map only to existing Go-only contract entrypoints", async () => {
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const exportsMap = pkg.exports ?? {};

  assert.deepEqual(Object.keys(exportsMap).sort(), [
    ".",
    "./mcp-tools-contract",
    "./ports",
    "./rpc-manifest",
  ]);

  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (subpath.includes("*")) continue;
    const entries = typeof target === "string" ? [target] : Object.values(target);
    for (const rel of entries) {
      const fullPath = resolve(root, rel);
      assert.ok(
        existsSync(fullPath),
        `package.json export "${subpath}" points to missing file: ${rel}`,
      );
    }
  }
});

test("TS contracts expose SAP PR and BackgroundJob types and push event topics", async () => {
  const ports = await readPortsSurface();
  const index = await readFile(join(contractsDir, "index.d.mts"), "utf8");

  for (const topic of [
    '"sap.job.changed"',
    '"sap.pr.changed"',
    '"sap.pr.mergeProgress"',
    '"sap.pr.reviewSubmitted"',
  ]) {
    assert.ok(ports.includes(topic), `src/contracts/ports.d.ts missing SapUiTopic ${topic}`);
  }

  for (const symbol of [
    "SapPrState",
    "SapPrCheckStatus",
    "SapPrReviewSide",
    "SapPrReviewDecision",
    "SapPrActor",
    "SapPrTouchedObject",
    "SapPrCommitRecord",
    "SapPrCheckRecord",
    "SapPrCommentRecord",
    "SapPrReviewInlineComment",
    "SapPrReviewThreadRecord",
    "SapPrMergeJobSummary",
    "SapPrReconcileReportSummary",
    "SapPullRequestRecord",
    "SapBackgroundJobKind",
    "SapBackgroundJobState",
    "SapBackgroundJobPhaseMetric",
    "SapBackgroundJob",
    "SapJobChangedEvent",
    "SapPrChangedEvent",
    "SapPrMergeProgressEvent",
    "SapPrReviewSubmittedEvent",
    "SapPullRequest",
    "SapPrCommit",
    "SapPrCheck",
    "SapPrComment",
    "SapPrReview",
    "SapPrThread",
    "SapPrReviewThread",
    "SapPrObjectRef",
    "SapPrMergeJob",
    "SapPrMergeApprovalGrant",
    "SapPrPendingCheckpoint",
    "SapPrReconcileReport",
    "SapPrBaseEnv",
    "SapPrStatus",
    "SapPrCheckName",
    "SapPrCheckState",
    "SapPrStepState",
    "SapPrStackLayer",
    "SapPrStackMembership",
    "SapPrStackInfo",
    "SapJobKind",
    "SapJobStatus",
    "SapJobPhase",
    "SapJobProgress",
    "SapJobPhaseMetric",
    "SapInheritedWritingStyleMode",
    "SapInheritedWritingStyle",
    "SapEffectivePrWritingStyle",
  ]) {
    assert.ok(ports.includes(symbol), `src/contracts/ports.d.ts missing ${symbol}`);
    assert.ok(index.includes(symbol), `src/contracts/index.d.mts missing re-export ${symbol}`);
  }

  const sapPrThreadBlock = ports.match(/export interface SapPrThread \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPrThreadBlock.includes("readonly createdAt?: string"),
    "SapPrThread missing optional createdAt",
  );
  assert.ok(
    sapPrThreadBlock.includes("readonly updatedAt?: string"),
    "SapPrThread missing optional updatedAt",
  );

  const sapPrCommentResultBlock =
    ports.match(/export interface SapPrCommentResult \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPrCommentResultBlock.includes("readonly comment?: SapPrComment"),
    "SapPrCommentResult missing optional comment",
  );

  const sapPrMergeJobBlock =
    ports.match(/export interface SapPrMergeJob \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPrMergeJobBlock.includes("readonly pendingTransportCreate?: boolean"),
    "SapPrMergeJob missing optional pendingTransportCreate",
  );
  assert.ok(
    sapPrMergeJobBlock.includes("readonly transportCreateAttemptedAt?: string"),
    "SapPrMergeJob missing optional transportCreateAttemptedAt",
  );

  const sapPullRequestBlock =
    ports.match(/export interface SapPullRequest \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPullRequestBlock.includes("readonly pendingTransportCreate?: boolean"),
    "SapPullRequest missing optional pendingTransportCreate",
  );
  assert.ok(
    sapPullRequestBlock.includes("readonly transportCreateAttemptedAt?: string"),
    "SapPullRequest missing optional transportCreateAttemptedAt",
  );

  const sapPrResumeMergeParamsBlock =
    ports.match(/export interface SapPrResumeMergeParams[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPrResumeMergeParamsBlock.includes("readonly transport?: string"),
    "SapPrResumeMergeParams missing optional transport",
  );

  const sapPrSubmitReviewResultBlock =
    ports.match(/export interface SapPrSubmitReviewResult \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapPrSubmitReviewResultBlock.includes(
      "readonly review?: SapPrReview | Readonly<Record<string, unknown>>",
    ),
    "SapPrSubmitReviewResult missing optional review",
  );

  for (const symbol of [
    "SapBindingSource",
    "SapBindingMode",
    "SapBindingDiagnostic",
    "SapBindingErrorCode",
    "SapBinding",
    "SapBindingChangedEvent",
    "SapSetBindingParams",
    "SapSetBindingResult",
    "SapAssignOwnerParams",
    "SapAssignOwnerResult",
  ]) {
    assert.ok(ports.includes(symbol), `src/contracts/ports.d.ts missing ${symbol}`);
    assert.ok(index.includes(symbol), `src/contracts/index.d.mts missing re-export ${symbol}`);
  }

  for (const code of [
    "THREAD_REQUIRED",
    "THREAD_SCOPE_MISMATCH",
    "INVALID_BINDING_PARAMS",
    "PROFILE_NOT_FOUND",
    "PROFILE_UNVERIFIED",
    "PROFILE_ROUTE_CHANGED",
    "BINDING_BUSY",
    "BINDING_OWNER_REQUIRED",
    "BINDING_OWNER_UNAVAILABLE",
    "BINDING_WORK_NOT_FOUND",
    "BINDING_WORK_TARGET_UNKNOWN",
    "BINDING_OWNER_MISMATCH",
    "BINDING_OWNER_CONFLICT",
    "FORBIDDEN",
    "BINDING_UNDO_EXPIRED",
    "BINDING_STALE",
    "BINDING_PR_ACTIVE",
    "BINDING_PLAN_PENDING",
    "BINDING_TRANSPORT_OPEN",
    "BINDING_STATE_UNKNOWN",
    "BINDING_STORE_ERROR",
    "TEST_READ_ONLY",
    "PRD_READ_ONLY",
    "LANDSCAPE_WRITE_FORBIDDEN",
    "LANDSCAPE_ENV_NOT_CONFIGURED",
  ]) {
    assert.ok(
      ports.includes(`"${code}"`),
      `src/contracts/ports.d.ts missing SapBindingErrorCode "${code}"`,
    );
  }
  assert.ok(
    ports.includes("readonly parentThreadId?: string"),
    "RpcCaller missing optional parentThreadId",
  );
  assert.ok(
    sapPullRequestBlock.includes("readonly ownerThreadId?: string"),
    "SapPullRequest missing optional ownerThreadId",
  );
  const sapBackgroundJobBlock =
    ports.match(/export interface SapBackgroundJob \{[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(
    sapBackgroundJobBlock.includes("readonly ownerThreadId?: string"),
    "SapBackgroundJob missing optional ownerThreadId",
  );
  assert.ok(
    ports.includes("readonly headCommitOid?: string;\n  readonly createdAt?: string;"),
    "SapPrReview missing optional headCommitOid",
  );
  assert.ok(
    ports.includes(
      "readonly ownerThreadId?: string;\n  readonly decision?: SapPrReviewDecision;\n  readonly verdict?: SapPrReviewVerdict | string;\n  readonly review?: SapPrReview;\n  readonly inlineComments?: readonly SapPrReviewInlineComment[];\n  readonly threads?: readonly SapPrThread[];",
    ),
    "SapPrReviewSubmittedEvent missing ownerThreadId, inlineComments, or threads",
  );
  assert.ok(
    ports.includes(
      "readonly reviewDecision?: SapPrReviewDecision;\n  readonly inlineComments?: readonly SapPrReviewInlineComment[];\n  readonly threads?: readonly SapPrThread[];",
    ),
    "SapPrSubmitReviewResult missing optional inlineComments",
  );
});
