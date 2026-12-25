// oxlint-disable effecttsgo/global-date -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import type {
  SapDdicComponent,
  SapDdicDataElementInfo,
  SapDdicDefinition,
  SapDdicDomainInfo,
  SapDdicFieldLabel,
  SapDdicFixedValue,
  SapDdicKeyFieldInfo,
  SapDdicKind,
  SapDdicLinkTarget,
  SapDdicTableTypeInfo,
  SapObjectDetails,
  SapObjectDetailsEntry,
  SapPostAtcBlocker,
} from "./sapRpcTypes";

export type BugReportingMode = "off" | "consent" | "auto";

export interface BugReportingConfig {
  readonly mode: BugReportingMode;
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
  /** @deprecated Legacy HTTP proxy URL; prefer gitlabHost + gitlabProject via local glab CLI. */
  readonly endpointUrl?: string | undefined;
}

export type BugReportErrorCode =
  | "not_configured"
  | "glab_not_installed"
  | "glab_not_authenticated"
  | "project_inaccessible"
  | "network_error"
  | "timeout"
  | "rate_limited";

export type BugReportCheckGlabStatus = "ok" | BugReportErrorCode;

export interface SapBugReportCheckGlabParams {
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
}

export interface SapBugReportCheckGlabResult {
  readonly ok: boolean;
  readonly status: BugReportCheckGlabStatus;
  readonly username?: string | undefined;
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
  readonly message?: string | undefined;
  readonly hint?: string | undefined;
}

export type BugReportSeverity = "low" | "medium" | "high" | "critical";

export type BugReportComponent = "ui" | "sidecar" | "mcp" | "publish" | "ddic" | "other";

export type BugReportStatus =
  | "disabled"
  | "pending_consent"
  | "submitted"
  | "rejected"
  | "deduplicated"
  | "rate_limited"
  | "failed";

export interface BugReportMetadata {
  readonly taktVersion: string;
  readonly sidecarVersion: string;
  readonly os: string;
  readonly environment?: SapEnvironment | "" | undefined;
}

export interface BugReportDraft {
  readonly title: string;
  readonly summary: string;
  readonly stepsToReproduce: string;
  readonly expected: string;
  readonly actual: string;
  readonly severity: BugReportSeverity;
  readonly component: BugReportComponent;
  readonly errorDetails?: string | undefined;
}

export interface BugReportRecord {
  readonly reportId: string;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly fingerprint: string;
  readonly draft: BugReportDraft;
  readonly metadata: BugReportMetadata;
  readonly redactionsApplied: readonly string[];
  readonly redactionCount?: number | undefined;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
  readonly rejectionReason?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly submittedAt?: string | undefined;
}

export interface SapBugReportInput {
  readonly title: string;
  readonly summary: string;
  readonly stepsToReproduce: string;
  readonly expected: string;
  readonly actual: string;
  readonly severity: BugReportSeverity;
  readonly component: BugReportComponent;
  readonly errorDetails?: string | undefined;
}

export interface SapBugReportResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly reportId?: string | undefined;
  readonly fingerprint?: string | undefined;
  readonly draft?: BugReportDraft | undefined;
  readonly metadata?: BugReportMetadata | undefined;
  readonly redactionsApplied?: readonly string[] | undefined;
  readonly redactionCount?: number | undefined;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
  readonly message?: string | undefined;
}

export interface SapBugReportConfirmParams {
  readonly reportId: string;
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  readonly stepsToReproduce?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly errorDetails?: string | undefined;
}

export interface SapBugReportConfirmResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly reportId: string;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
  readonly message?: string | undefined;
  readonly reason?: string | undefined;
  readonly agentSignal?: string | undefined;
  readonly record?: BugReportRecord | undefined;
}

export interface SapBugReportRejectParams {
  readonly reportId: string;
  readonly reason?: string | undefined;
}

export interface SapBugReportRejectResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly reportId: string;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
  readonly message?: string | undefined;
  readonly reason?: string | undefined;
  readonly agentSignal?: string | undefined;
  readonly record?: BugReportRecord | undefined;
}

export interface SapBugReportListResult {
  readonly reports: readonly BugReportRecord[];
  readonly pendingCount: number;
  readonly config: BugReportingConfig;
  readonly transportConfigured?: boolean | undefined;
  readonly transportKind?: string | undefined;
  readonly transportErrorCode?: BugReportErrorCode | undefined;
  readonly transportHint?: string | undefined;
  readonly effectiveGitlabHost?: string | undefined;
  readonly effectiveGitlabProject?: string | undefined;
}

export interface SapBugReportEvent {
  readonly reportId: string;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly fingerprint?: string | undefined;
  readonly title?: string | undefined;
  readonly component?: BugReportComponent | undefined;
  readonly severity?: BugReportSeverity | undefined;
  readonly draft?: BugReportDraft | undefined;
  readonly metadata: BugReportMetadata;
  readonly redactionsApplied?: readonly string[] | undefined;
  readonly redactionCount?: number | undefined;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
  readonly reason?: string | undefined;
  readonly agentSignal?: string | undefined;
  readonly transportConfigured?: boolean | undefined;
  readonly transportKind?: string | undefined;
  readonly transportErrorCode?: BugReportErrorCode | undefined;
  readonly transportHint?: string | undefined;
  readonly effectiveGitlabHost?: string | undefined;
  readonly effectiveGitlabProject?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export interface Profile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl?: string | undefined;
  readonly defaultEnv?: SapResolvedEnvironment | undefined;
  readonly availableEnvs?: readonly SapEnvironment[] | undefined;
  readonly environments?:
    | Readonly<Partial<Record<SapEnvironment, PublicLandscapeEnvironment>>>
    | undefined;
}

export interface Baseline {
  readonly sha: string;
  readonly paths: readonly string[];
  readonly transport: string | null;
  readonly recordedAt?: number | undefined;
}

export interface TransportCreation {
  readonly text: string;
  readonly number?: string | undefined;
  readonly requestId?: string | undefined;
}

export interface AgentTransport {
  readonly id: string;
  readonly kind: "transport";
  readonly state: "pending";
  readonly text: string;
  readonly packageName: string;
}

export interface AgentReview {
  readonly id: string;
  readonly kind: "review";
  readonly state: "pending";
  readonly displayRef?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly transport?: string | null | undefined;
  readonly profile?: Profile | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly canApprove?: boolean | undefined;
}

export interface Workspace {
  readonly workspaceId: string;
  readonly profile: Profile;
  readonly transports: readonly string[];
  readonly baselines?: Readonly<Record<string, Baseline>> | undefined;
  readonly transportCreation?: TransportCreation | undefined;
  readonly agentRequests?: readonly (AgentTransport | AgentReview)[] | undefined;
}

export interface AttachableWorktree {
  readonly workspaceId: string;
  readonly name: string;
  readonly branch: string;
}

export interface AvailableProfile extends Profile {
  readonly baseUrl?: string | undefined;
  readonly verification?: string | undefined;
}

export type TransportStatus = "D" | "R";
export type TransportAddMode = "list" | "manual" | "create";
export interface TransportOptions {
  readonly transports: readonly { readonly number: string; readonly text: string }[];
  readonly limitReached: boolean;
}
export interface TransportDraft {
  readonly text: string;
  readonly packageName: string;
}
export type SapPanelTab = "objects" | "transports";
export type MainTab = SapPanelTab | "local" | "approvals";

export function normalizeWorktreeTab(tab: MainTab | string | null | undefined): SapPanelTab {
  switch (tab) {
    case "transports":
      return "transports";
    case "objects":
    case "local":
    case "pending":
    case "confirmed":
    case "summary":
    case "approvals":
    case "publications":
    default:
      return "objects";
  }
}
export interface ExportPlan {
  readonly id: string;
  readonly total: number;
  readonly unsupported: number;
}
export interface SapCheckoutWarningObject {
  readonly code?: string | undefined;
  readonly message?: string | undefined;
  readonly lock?:
    | {
        readonly trkorr?: string | undefined;
        readonly owner?: string | undefined;
        readonly description?: string | undefined;
        readonly [key: string]: unknown;
      }
    | undefined;
  readonly [key: string]: unknown;
}
export type SapCheckoutWarning = string | SapCheckoutWarningObject;

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function formatSapWarning(warning: unknown): string {
  if (typeof warning === "string") return warning.trim();
  if (!warning || typeof warning !== "object" || Array.isArray(warning)) return "";
  const record = warning as Record<string, unknown>;
  const message = trimmedString(record.message);
  const code = trimmedString(record.code);
  const lockRecord =
    record.lock && typeof record.lock === "object" && !Array.isArray(record.lock)
      ? (record.lock as Record<string, unknown>)
      : undefined;
  const trkorr = trimmedString(lockRecord?.trkorr);
  const owner = trimmedString(lockRecord?.owner);
  const lockDetail = [trkorr, owner].filter(Boolean).join(", ");

  if (message) {
    if (trkorr && !message.toUpperCase().includes(trkorr.toUpperCase())) {
      return `${message} (${lockDetail})`;
    }
    return message;
  }

  if (code && lockDetail) return `${code} (${lockDetail})`;
  if (code) return code;
  if (lockDetail) return lockDetail;
  return "";
}

export function normalizeSapWarnings(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  const normalized: string[] = [];
  for (const warning of warnings) {
    const text = formatSapWarning(warning);
    if (text) normalized.push(text);
  }
  return normalized;
}

export interface ExportStep {
  readonly type: string;
  readonly name: string;
  readonly status: "saved" | "present" | "blocked" | "failed";
  readonly message?: string | undefined;
  readonly warnings: readonly SapCheckoutWarning[];
}
export interface ExportReport {
  readonly number: string;
  readonly total: number;
  readonly processed: number;
  readonly saved: number;
  readonly present: number;
  readonly blocked: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly warnings: number;
  readonly notes: readonly string[];
}
export interface CheckoutReady {
  readonly status: "ready";
  readonly created: boolean;
  readonly baseline: Baseline;
  readonly warnings: readonly SapCheckoutWarning[];
}
export interface CheckoutBlocked {
  readonly status: "blocked";
  readonly message: string;
  readonly diffOpenError?: string | undefined;
  readonly warnings: readonly SapCheckoutWarning[];
}
export type Checkout = CheckoutReady | CheckoutBlocked;
export type StatusArea = "attachment" | "transports" | "object";
export type Pending =
  | { readonly kind: "attachmentCatalog" }
  | { readonly kind: "createTransport" }
  | {
      readonly kind: "transportExport";
      readonly number: string;
      readonly done: number;
      readonly total: number;
    }
  | { readonly kind: "changes"; readonly label?: string | undefined }
  | { readonly kind: "diff"; readonly key: string }
  | { readonly kind: "status"; readonly area: StatusArea; readonly label: string };

export type RunPanelAction = (
  pending: Pending,
  action: (isCurrent: () => boolean) => Promise<void>,
  workspaceBound?: boolean,
) => Promise<void>;

export interface DiffReviewProof {
  readonly token: string;
  readonly reviewDigest: string;
  readonly canApprove: boolean;
}

export type BranchOverlapSeverity = "warning" | "error";

export type BranchOverlapTransition = "claimed" | "released";

export type BranchOverlapReason = "batch_prepared" | "published" | "cancelled";

export interface BranchOverlapOwnerMetadata {
  readonly ownerThreadId?: string | undefined;
  readonly ownerWorkspaceId?: string | undefined;
  readonly ownerWorktreePath?: string | undefined;
  readonly ownerBatchId?: string | undefined;
  readonly ownerDisplayRef?: string | undefined;
  readonly ownerBranch?: string | undefined;
  readonly ownerName?: string | undefined;
}

export interface Collision extends BranchOverlapOwnerMetadata {
  readonly objectType: string;
  readonly objectName: string;
  readonly methods?: readonly string[] | undefined;
  readonly siblingWorkspaceId: string;
  readonly siblingName: string;
  readonly siblingBranch: string | null;
  readonly paths: readonly string[];
  readonly severity?: BranchOverlapSeverity | undefined;
  readonly objectKey?: string | undefined;
}

export interface CollisionReport {
  readonly collisions: readonly Collision[];
  readonly scannedWorktrees: number;
}

export type TargetTone = "danger" | "warning" | "success" | "neutral";

export interface TargetProfile {
  readonly system: string;
  readonly client: string;
  readonly label?: string | null | undefined;
  readonly env?: SapEnvironment | undefined;
}

const prdPattern = /(^|[-_\s])(prd|prod|production)([-_\s]|$)/i;
const testPattern = /(^|[-_\s])(qas|qa|test|preprod|stg)([-_\s]|$)/i;
const devDataPattern = /(^|[-_\s/])(dev[-_\s]?data|dev[-_\s]d)([-_\s/]|$)/i;
const devPattern = /(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i;

export const DEV_DATA_TOOLTIP = "DEV Данные (только чтение)";

export function isDevDataTarget(profile: TargetProfile): boolean {
  if (profile.env === "DEV_DATA") return true;
  return devDataPattern.test(`${profile.system} ${profile.label ?? ""}`);
}

function stripLandscapeClient(raw: string): string {
  return raw
    .trim()
    .replace(/\s*\/\s*\d{3}\b/g, "")
    .replace(/\s*\(\s*\d{3}\s*\)/g, "")
    .replace(/(?:\s+\d{3})(?=\s|$)/g, "")
    .replace(/\s*\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeLandscapeSystem(system: string): string {
  const cleaned = stripLandscapeClient(system);
  if (!cleaned) return "";
  if (devDataPattern.test(cleaned)) return "DEV-D";
  if (prdPattern.test(cleaned)) return "PRD";
  if (testPattern.test(cleaned)) return "TEST";
  if (devPattern.test(cleaned)) return "DEV";
  return cleaned;
}

function normalizeLandscapeDisplay(raw: string): string {
  const cleaned = stripLandscapeClient(raw);
  if (!cleaned) return "";
  const upper = cleaned.toUpperCase();
  if (upper === "DEV_DATA" || upper === "DEV-DATA" || upper === "DEV-D" || upper === "DEV_D") {
    return "DEV-D";
  }
  if (upper === "QAS") return "TEST";
  if (upper === "PROD" || upper === "PRD") return "PRD";
  return cleaned.replace(/\bQAS\b/gi, "TEST").replace(/\bPROD\b/gi, "PRD");
}

export function targetTone(system: string): TargetTone {
  if (devDataPattern.test(system)) return "success";
  if (prdPattern.test(system)) return "danger";
  if (testPattern.test(system)) return "warning";
  if (devPattern.test(system)) return "success";
  return "neutral";
}

export function formatTarget(profile: TargetProfile): string {
  return targetTitle(profile);
}

export function targetLabel(profile: TargetProfile): string {
  if (isDevDataTarget(profile)) return "DEV-D";
  const label = profile.label ? normalizeLandscapeDisplay(profile.label) : "";
  return label || normalizeLandscapeSystem(profile.system);
}

export function targetTitle(profile: TargetProfile): string {
  if (isDevDataTarget(profile)) return DEV_DATA_TOOLTIP;
  const label = targetLabel(profile);
  const system = normalizeLandscapeSystem(profile.system);
  if (!system || label.toLocaleLowerCase() === system.toLocaleLowerCase()) {
    return label;
  }
  return `${label} · ${system}`;
}

export type SchemaType = "string" | "integer" | "number" | "boolean" | "json" | "enum";

export interface Schema {
  readonly type?: string | readonly string[] | undefined;
  readonly properties?: Readonly<Record<string, Schema>> | undefined;
  readonly required?: readonly string[] | undefined;
  readonly enum?: readonly JsonValue[] | undefined;
  readonly default?: JsonValue | undefined;
  readonly description?: string | undefined;
  readonly maxLength?: number | undefined;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Schema;
  readonly annotations?: { readonly readOnlyHint?: boolean | undefined } | undefined;
}

export type StepState =
  | "pending"
  | "submitted"
  | "confirmed"
  | "failed_preflight"
  | "unknown"
  | "unattempted";

export interface DiffStats {
  readonly added: number;
  readonly deleted: number;
  readonly status?: "added" | "modified" | "deleted" | undefined;
  readonly fileCount?: number | undefined;
}

export interface BatchStep {
  readonly index: number;
  readonly id?: string | undefined;
  readonly name: string;
  readonly state: StepState;
  readonly tier?: number | undefined;
  readonly subTier?: string | number | undefined;
  readonly tierLabel?: string | undefined;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly transport: string | null;
  readonly expectedEtag?: string | null | undefined;
  readonly packageName?: string | null | undefined;
  readonly syntaxMode: "verified_at_preflight" | "deferred_upstream" | "backend_post_write";
  readonly diffStats?: DiffStats | undefined;
  readonly dependsOn?: readonly string[] | undefined;
  readonly deferredSyntax?:
    | { readonly errorCount: number; readonly lines: readonly number[] }
    | null
    | undefined;
  readonly deferredTransport?: boolean | undefined;
  readonly transportPending?: boolean | undefined;
  readonly resolvedTransport?: string | null | undefined;
  readonly error?: JsonValue | undefined;
  readonly result?: JsonValue | undefined;
}

export type PlanState =
  | "pending"
  | "submitted"
  | "confirmed"
  | "unknown"
  | "dismissed"
  | "partial_stopped"
  | "failed_preflight";

export interface PlanScope {
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
}

export interface ProposalLifecycleFields {
  readonly displayNumber?: number | undefined;
  readonly displayRef?: string | undefined;
  readonly supersedes?: string | undefined;
  readonly supersedesRef?: string | undefined;
  readonly supersededBy?: string | undefined;
  readonly supersededByRef?: string | undefined;
  readonly dismissedBy?: "agent" | (string & {}) | undefined;
  readonly withdrawnByAgent?: boolean | undefined;
  readonly withdrawnAt?: string | undefined;
  readonly withdrawReason?: string | undefined;
  readonly updateNote?: string | undefined;
  readonly body?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export function isAgentTerminalProposal(
  proposal:
    | {
        readonly supersededBy?: string | null | undefined;
        readonly withdrawnByAgent?: boolean | null | undefined;
        readonly dismissedBy?: string | null | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!proposal) return false;
  return Boolean(
    proposal.supersededBy?.trim() ||
    proposal.withdrawnByAgent === true ||
    proposal.dismissedBy?.trim().toLowerCase() === "agent",
  );
}

export function pickProposalLifecycleFields(
  source: ProposalLifecycleFields | null | undefined,
): ProposalLifecycleFields {
  if (!source) return {};
  return {
    ...(source.displayNumber !== undefined ? { displayNumber: source.displayNumber } : {}),
    ...(source.displayRef !== undefined ? { displayRef: source.displayRef } : {}),
    ...(source.supersedes !== undefined ? { supersedes: source.supersedes } : {}),
    ...(source.supersedesRef !== undefined ? { supersedesRef: source.supersedesRef } : {}),
    ...(source.supersededBy !== undefined ? { supersededBy: source.supersededBy } : {}),
    ...(source.supersededByRef !== undefined ? { supersededByRef: source.supersededByRef } : {}),
    ...(source.dismissedBy !== undefined ? { dismissedBy: source.dismissedBy } : {}),
    ...(source.withdrawnByAgent !== undefined ? { withdrawnByAgent: source.withdrawnByAgent } : {}),
    ...(source.withdrawnAt !== undefined ? { withdrawnAt: source.withdrawnAt } : {}),
    ...(source.withdrawReason !== undefined ? { withdrawReason: source.withdrawReason } : {}),
    ...(source.updateNote !== undefined ? { updateNote: source.updateNote } : {}),
    ...(source.body !== undefined ? { body: source.body } : {}),
    ...(source.updatedAt !== undefined ? { updatedAt: source.updatedAt } : {}),
  };
}

export interface Plan extends ProposalLifecycleFields {
  readonly id: string;
  readonly kind?: "batch" | undefined;
  readonly name: string;
  readonly state: PlanState;
  readonly preview: JsonValue;
  readonly result?: JsonValue | undefined;
  readonly error?: JsonValue | undefined;
  readonly reconciliation?: JsonValue | undefined;
  readonly recoveryArgsFileRequired?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly summary?: JsonValue | undefined;
  readonly diffStats?: DiffStats | undefined;
  readonly steps?: readonly BatchStep[] | undefined;
  readonly failedStepIndex?: number | null | undefined;
  readonly uncertainStepIndex?: number | null | undefined;
  readonly createdTransport?: string | null | undefined;
  readonly createdTask?: string | null | undefined;
  readonly deferredTransport?: boolean | undefined;
  readonly transportPending?: boolean | undefined;
  readonly destructiveWarning?: string | undefined;
  readonly canPrepareRemaining?: boolean | undefined;
  readonly dismissedUnknown?: boolean | undefined;
  readonly blockedByPostAtc?: SapPostAtcBlocker | undefined;
  readonly scope?: PlanScope | undefined;
}

export type BatchPlan = Plan & { readonly kind: "batch"; readonly steps: readonly BatchStep[] };

export interface RecoveryPlan extends Plan {
  readonly orphaned: boolean;
  readonly routeProven: boolean;
  readonly recoveryArgsFileRequired?: boolean | undefined;
  readonly scope: PlanScope;
  readonly summary: JsonValue;
}

export type RecoveryVerdict = "matched" | "diverged" | "error";

export type RecoveryStepVerdictStatus =
  | "confirmed"
  | "matched"
  | "diverged"
  | "not_applied"
  | "unattempted"
  | "error";

export interface RecoveryStepVerdict {
  readonly index: number;
  readonly operation: string;
  readonly title: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly method?: string | undefined;
  readonly localPath?: string | undefined;
  readonly stepState: string;
  readonly status: RecoveryStepVerdictStatus;
  readonly sapExists?: boolean | undefined;
  readonly ctsVerified?: boolean | undefined;
  readonly transport?: string | undefined;
  readonly task?: string | undefined;
  readonly willResume: boolean;
  readonly message?: string | undefined;
}

export interface RecoveryDiffItem {
  readonly stepIndex: number;
  readonly operation: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly part?: string | undefined;
  readonly method?: string | undefined;
  readonly localPath?: string | undefined;
  readonly sapSource: string;
  readonly localSource: string;
  readonly expectedSource?: string | undefined;
  readonly unifiedDiff: string;
  readonly added: number;
  readonly deleted: number;
  readonly truncated?: boolean | undefined;
}

export interface RecoveryReview {
  readonly token: string | null;
  readonly reads: JsonValue;
  readonly comparison?: JsonValue | undefined;
  readonly complete?: boolean | undefined;
  readonly reconciledApplied?: boolean | undefined;
  readonly canResumeAfterReconcile?: boolean | undefined;
  readonly resumeFromStepIndex?: number | undefined;
  readonly resumeStepCount?: number | undefined;
  readonly verdict?: RecoveryVerdict | undefined;
  readonly errorMessage?: string | undefined;
  readonly reconciledTransport?: string | undefined;
  readonly reconciledTask?: string | undefined;
  readonly remainingStepCount?: number | undefined;
  readonly steps?: readonly RecoveryStepVerdict[] | undefined;
  readonly diffs?: readonly RecoveryDiffItem[] | undefined;
}

export interface Draft {
  readonly name: string;
  readonly values: Readonly<Record<string, string>>;
  readonly fromFile: boolean;
  readonly path: string;
}

const operationNames: Readonly<Record<string, string>> = {
  sap_connection_info: "Сведения о маршруте SAP",
  sap_list_transports: "Список запросов",
  sap_get_transport: "Состав запроса",
  sap_workbench_tasks: "Задачи Workbench",
  sap_search_classes: "Поиск классов",
  sap_search_objects: "Поиск объектов",
  sap_repository_children: "Содержимое пакета или группы функций",
  sap_read_source: "Чтение исходного кода",
  sap_list_object_history: "История версий объекта",
  sap_read_history_source: "Исходный код исторической версии",
  sap_object_status: "Блокировки и статус CTS",
  sap_check_source: "Проверка синтаксиса",
  sap_bridge_status: "Статус шлюза SAP",
  sap_preview_write: "Предпросмотр записи исходного кода",
  sap_write_source: "Запись исходного кода",
  sap_read_ddic: "Чтение определения DDIC",
  sap_read_message_class: "Чтение класса сообщений",
  sap_preview_ddic: "Предпросмотр изменения DDIC",
  sap_write_ddic: "Запись определения DDIC",
  sap_read_class_part: "Чтение части пула класса",
  sap_preview_class_blocks: "Предпросмотр изменений в классе",
  sap_write_class_blocks: "Запись блоков класса",
  sap_create_transport: "Создание запроса",
  sap_create_transport_task: "Создание задачи разработки в запросе",
  sap_update_transport_description: "Изменение описания запроса",
  sap_read_package: "Чтение пакета",
  sap_create_package: "Создание пакета",
  sap_record_object: "Добавление объекта в запрос",
  sap_activate: "Активация функционального модуля",
  sap_revert_source: "Сброс неактивной версии функционального модуля",
  sap_run_unit_tests: "Запуск ABAP Unit",
  sap_table_definition: "Поля таблицы или структуры",
  sap_table_data: "Данные таблицы (SE16)",
  sap_where_used: "Где используется объект",
  sap_definition: "Переход к определению символа",
  sap_source_search: "Поиск по исходному коду",
  sap_outline: "Структура класса или интерфейса",
  sap_class_overview: "Обзор класса или интерфейса",
  sap_read_editor_buffer: "Буфер восстановления SE37",
  sap_read_function_group: "Чтение группы функций",
  sap_check_new_fm_request: "Проверка запроса для нового модуля",
  sap_preview_structure_patch: "Предпросмотр изменения структуры",
  sap_write_class_texts: "Запись текстов класса",
  sap_create_class_component: "Создание компонента класса",
  sap_create_interface_component: "Создание компонента интерфейса",
  sap_move_method_visibility: "Перенос метода в другую секцию",
  sap_write_class_part: "Запись части пула класса",
  sap_create_function_group: "Создание группы функций",
  sap_create_function_module: "Создание функционального модуля",
  sap_delete_editor_buffer: "Удаление буфера SE37",
  sap_patch_structure: "Изменение структуры",
  sap_move_object_package: "Перенос объекта в пакет",
  sap_install_bridge: "Установка моста SAP",
  sap_delete_class_component: "Удаление метода класса",
  sap_delete_ddic: "Удаление объекта DDIC",
  sap_delete_object: "Удаление объекта репозитория",
  sap_publish_batch: "Пакетная загрузка в SAP",
};

const fieldLabels: Readonly<Record<string, string>> = {
  type: "Тип объекта",
  name: "Имя объекта",
  at: "Метка времени версии",
  query: "Имя или маска",
  method: "Метод",
  section: "Секция",
  part: "Часть пула класса",
  source: "Исходный код",
  state: "Версия исходного кода",
  status: "Статус запроса",
  withPackages: "Включить пакеты",
  offset: "Смещение",
  limit: "Максимум записей",
  transport: "Запрос",
  packageName: "Пакет",
  text: "Описание запроса",
  oldText: "Текущее описание",
  updateTasks: "Обновить описание задач",
  parentTransport: "Основной запрос",
  affectedTasks: "Затрагиваемые задачи",
  description: "Краткое описание",
  language: "Ключ языка SAP",
  expectedEtag: "Версия (ETag)",
  transportLayer: "Транспортный слой",
  tables: "Таблицы DDIC",
  components: "Компоненты структуры",
  enhancementCategory: "Категория расширения",
  classParts: "Части пула класса",
  sections: "Секции класса",
  methods: "Методы",
  parts: "Части пула класса",
  table: "Таблица SAP",
  fields: "Поля таблицы",
  where: "Условие WHERE",
  maxRows: "Максимум строк",
  packages: "Пакеты SAP",
  regex: "Регулярное выражение",
  maxResults: "Максимум результатов",
  contextLines: "Строк контекста",
  runMode: "Режим запуска",
  symbol: "Символ ABAP",
  lineText: "Строка исходного кода",
  objectType: "Тип объекта",
  objectName: "Имя объекта",
  functionGroup: "Группа функций",
  functionName: "Функциональный модуль",
  shortText: "Краткое описание",
  component: "Компонент",
  kind: "Вид компонента",
  visibility: "Видимость",
  typeSpec: "Тип",
  lines: "Строки исходного кода",
  confirmation: "Подтверждение",
  operations: "Операции структуры",
  maintenanceDialog: "Диалог обслуживания",
  functionTables: "Табличные параметры",
  importing: "Импортируемые параметры",
  exporting: "Экспортируемые параметры",
  changing: "Изменяемые параметры",
  exceptions: "Исключения",
};

export type PlanOutcomeTone = "accent" | "warning" | "success" | "danger" | "neutral";

export interface PlanOutcome {
  readonly label: string;
  readonly tone: PlanOutcomeTone;
}

export const planOutcomes = {
  pending: { label: "Ожидает подтверждения", tone: "accent" },
  submitted: { label: "Отправлено в SAP", tone: "warning" },
  confirmed: { label: "Подтверждено", tone: "success" },
  unknown: { label: "Требуется сверка", tone: "danger" },
  dismissed: { label: "Отклонено", tone: "neutral" },
  partial_stopped: { label: "Остановлено", tone: "warning" },
  failed_preflight: { label: "Ошибка проверки", tone: "danger" },
} as const satisfies Readonly<Record<PlanState, PlanOutcome>>;

export function getPlanOutcome(state: string | null | undefined): PlanOutcome {
  const trimmed = typeof state === "string" ? state.trim() : "";
  if (trimmed && Object.hasOwn(planOutcomes, trimmed)) {
    return planOutcomes[trimmed as PlanState];
  }
  return { label: trimmed || "Неизвестно", tone: "neutral" };
}

const FATAL_SAP_PRE_MUTATION_CODES: ReadonlySet<string> = new Set([
  "OPERATION_UNSUPPORTED",
  "CREATION_UNSUPPORTED",
  "ACTIVATION_UNSUPPORTED",
  "BUFFER_CHECK_UNSUPPORTED",
  "LANDSCAPE_WRITE_FORBIDDEN",
  "CLASS_NOT_TRANSPORTABLE",
  "INVALID_ARGUMENTS",
  "INVALID_TARGET",
  "INVALID_SOURCE",
  "INVALID_DDIC_DEFINITION",
  "INVALID_DDIC_KIND",
  "INVALID_PATH",
  "INVALID_ETAG",
]);

const FATAL_UNSUPPORTED_PR_ERROR_CODES: ReadonlySet<string> = new Set([
  "OPERATION_UNSUPPORTED",
  "CREATION_UNSUPPORTED",
  "ACTIVATION_UNSUPPORTED",
  "LANDSCAPE_WRITE_FORBIDDEN",
]);

export function isFatalPreMutationCode(code?: string | null): boolean {
  const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
  return normalized.length > 0 && FATAL_SAP_PRE_MUTATION_CODES.has(normalized);
}

export function isFatalUnsupportedPrErrorCode(code?: string | null): boolean {
  const normalized = typeof code === "string" ? code.trim().toUpperCase() : "";
  return normalized.length > 0 && FATAL_UNSUPPORTED_PR_ERROR_CODES.has(normalized);
}

export function asJsonObject(value: JsonValue | undefined): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

interface ParsedPlanErrorFields {
  readonly code: string;
  readonly message: string;
  readonly detail: string;
  readonly nextAction: string;
}

export function parsePlanErrorFields(error: Plan["error"]): ParsedPlanErrorFields | null {
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed ? { code: "", message: trimmed, detail: "", nextAction: "" } : null;
  }
  const record = asJsonObject(error);
  if (!record) return null;
  const trim = (value: JsonValue | undefined) => (typeof value === "string" ? value.trim() : "");
  const code = trim(record.code);
  const message = trim(record.message);
  const detail = trim(record.detail);
  const nextAction = trim(record.nextAction);
  if (!code && !message && !detail && !nextAction) return null;
  return { code, message, detail, nextAction };
}

export const NEW_TRANSPORT_SENTINEL = "$NEW_TRANSPORT";

export function isNewTransportSentinel(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().toUpperCase() === NEW_TRANSPORT_SENTINEL;
}

export function batchStepAfter(step: BatchStep, steps: readonly BatchStep[]): string | undefined {
  const indices = [
    ...new Set(
      (step.dependsOn ?? []).flatMap((target) => {
        const index = steps.findIndex(
          (entry) =>
            (entry.target && `${entry.target.type}:${entry.target.name}` === target) ||
            (target === `TRKORR:${NEW_TRANSPORT_SENTINEL}` &&
              entry.name === "sap_create_transport"),
        );
        return index < 0 ? [] : [index + 1];
      }),
    ),
  ].sort((left, right) => left - right);
  const first = indices[0];
  if (first === undefined) return undefined;
  const contiguous = indices.every(
    (value, index) => index === 0 || value === indices[index - 1]! + 1,
  );
  const last = indices.at(-1) ?? first;
  return `После #${contiguous && indices.length > 1 ? `${first}–${last}` : indices.join(", #")}`;
}

export function batchStepStatus(step: BatchStep, steps: readonly BatchStep[]): string {
  if (step.state === "confirmed") return "Подтверждено";
  if (step.state === "failed_preflight") return "Ошибка проверки";
  if (step.state === "unattempted") return "Не выполнялся";
  if (step.state === "submitted" || step.state === "unknown") return "Валидация";
  if (step.syntaxMode === "deferred_upstream") {
    return batchStepAfter(step, steps) ?? "Готов";
  }
  if (step.deferredTransport && step.transportPending && !step.resolvedTransport) {
    return "Ждёт TRKORR";
  }
  return "Готов";
}

export function batchTransport(plan: Plan): string | undefined {
  if (
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
  ) {
    return plan.createdTransport.trim();
  }
  const summary = asJsonObject(plan.summary);
  const transports = Array.isArray(summary?.transports)
    ? summary.transports.filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 0 && !isNewTransportSentinel(value),
      )
    : [];
  return transports.length === 1 ? transports[0]?.trim() : undefined;
}

export function proposalSummary(plan: Plan): { title?: string; description?: string } {
  const summary = asJsonObject(plan.summary);
  const title =
    typeof summary?.title === "string" && summary.title.trim() ? summary.title.trim() : undefined;
  const description =
    typeof summary?.description === "string" && summary.description.trim()
      ? summary.description.trim()
      : undefined;
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}

export function stepCountRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  const word =
    mod100 >= 11 && mod100 <= 14
      ? "шагов"
      : mod10 === 1
        ? "шаг"
        : mod10 >= 2 && mod10 <= 4
          ? "шага"
          : "шагов";
  return `${count} ${word}`;
}

export function objectCountRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  const word =
    mod100 >= 11 && mod100 <= 14
      ? "объектов"
      : mod10 === 1
        ? "объект"
        : mod10 >= 2 && mod10 <= 4
          ? "объекта"
          : "объектов";
  return `${count} ${word}`;
}

export function formatTransportLine(
  transport: string | undefined,
  name?: string,
): string | undefined {
  const code = transport?.trim();
  if (!code || code === "-" || code === "$TMP") return undefined;
  const label = name?.trim();
  return label ? `${code} · ${label}` : code;
}

export function operationName(name: string): string {
  return operationNames[name] ?? name;
}

export function fieldName(name: string): string {
  return fieldLabels[name] ?? name;
}

export function isReadTool(tool: Tool): boolean {
  return tool.annotations?.readOnlyHint === true;
}

export function fieldKind(schema: Schema): SchemaType {
  if (schema.enum?.every((value) => typeof value === "string")) return "enum";
  const { type } = schema;
  if (type === "string" || type === "integer" || type === "number" || type === "boolean")
    return type;
  return "json";
}

function parseArgument(name: string, schema: Schema, value: string): JsonValue {
  const kind = fieldKind(schema);
  if (kind === "string" || kind === "enum") return value;
  if (kind === "boolean") return value === "true";
  if (kind === "integer" || kind === "number") {
    const number = Number(value);
    if (
      !value.trim() ||
      !Number.isFinite(number) ||
      (kind === "integer" && !Number.isSafeInteger(number))
    ) {
      throw new Error(
        `«${fieldName(name)}» - введите ${kind === "integer" ? "целое число" : "число"}.`,
      );
    }
    return number;
  }
  try {
    const parsed = JSON.parse(value) as JsonValue;
    if (schema.type === "object" && !asJsonObject(parsed)) throw new Error();
    if (schema.type === "array" && !Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    const shape =
      schema.type === "object"
        ? "объект JSON"
        : schema.type === "array"
          ? "массив JSON"
          : "значение JSON";
    throw new Error(`«${fieldName(name)}» - введите корректный ${shape}.`);
  }
}

export function buildArgumentInput(tool: Tool, current: Draft): JsonObject {
  if (current.fromFile) {
    const path = current.path.trim();
    if (!path || /^([/\\]|[A-Za-z]:)/.test(path) || path.split(/[/\\]/).includes("..")) {
      throw new Error("Укажите путь к JSON-файлу внутри worktree.");
    }
    return { argsFile: path };
  }
  const args = Object.fromEntries(
    Object.entries(tool.inputSchema.properties ?? {}).flatMap(([name, schema]) => {
      const value = current.values[name];
      if (value === undefined || value === "") {
        if (tool.inputSchema.required?.includes(name)) {
          throw new Error(`Заполните поле «${fieldName(name)}».`);
        }
        return [];
      }
      return [[name, parseArgument(name, schema, value)]];
    }),
  );
  return { args };
}

export function hasDeferredDiff(value: JsonValue | undefined): boolean {
  if (Array.isArray(value)) return value.some(hasDeferredDiff);
  const data = asJsonObject(value);
  return Boolean(
    data &&
    ((typeof data.diffDigest === "string" && typeof data.diff !== "string") ||
      Object.values(data).some(hasDeferredDiff)),
  );
}

export function paginateCode(code: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < code.length) {
    let end = Math.min(start + 8000, code.length);
    if (end < code.length) {
      const breakAt = code.lastIndexOf("\n", end - 1) + 1;
      if (breakAt > start) end = breakAt;
    }
    chunks.push(code.slice(start, end));
    start = end;
  }
  return chunks;
}

export function splitOperationPayload(data: JsonValue): {
  diff: string;
  removedColumns: string[];
  summary: JsonValue;
} {
  const details = asJsonObject(data);
  const blockDiffs = Array.isArray(details?.blocks)
    ? details.blocks.flatMap((item) => {
        const block = asJsonObject(item);
        return typeof block?.diff === "string" && block.diff
          ? [`# ${String(block.block ?? "")}\n${block.diff}`]
          : [];
      })
    : [];
  const diff = typeof details?.diff === "string" ? details.diff : blockDiffs.join("\n");
  const removed = details?.removedTableFields;
  const removedColumns = Array.isArray(removed)
    ? removed.filter((field): field is string => typeof field === "string")
    : [];
  const summary = details
    ? Object.fromEntries(
        Object.entries(details)
          .filter(([key]) => !["diff", "removedTableFields"].includes(key))
          .map(([key, value]) => [
            key,
            key === "blocks" && Array.isArray(value)
              ? value.map((item) => {
                  const block = asJsonObject(item);
                  if (!block) return item;
                  const { diff: _diff, ...rest } = block;
                  return rest;
                })
              : value,
          ]),
      )
    : data;
  return { diff, removedColumns, summary };
}

export function profileName(profile: Profile): string {
  return targetTitle(profile);
}

export const destructiveOperations: ReadonlySet<string> = new Set([
  "sap_delete_class_component",
  "sap_delete_ddic",
  "sap_delete_object",
]);

export function destructiveImpact(plan: Plan): {
  destructive: boolean;
  whereUsed: number | null;
  tableHasRows: boolean | null;
  tableUnverified: boolean;
} {
  const preview = asJsonObject(plan.preview);
  const impact = asJsonObject(preview?.impact);
  const whereUsed = impact?.whereUsed;
  const table = impact?.tableHasRows;
  return {
    destructive: destructiveOperations.has(plan.name),
    whereUsed:
      typeof whereUsed === "number" && Number.isSafeInteger(whereUsed) && whereUsed > 0
        ? whereUsed
        : null,
    tableHasRows: table === true ? true : table === false ? false : null,
    tableUnverified: plan.name === "sap_delete_ddic" && table !== true && table !== false,
  };
}

export function planTransport(plan: Plan): string {
  if (
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
  ) {
    return plan.createdTransport.trim();
  }
  const preview = asJsonObject(plan.preview);
  const transport = preview?.transport;
  if (typeof transport === "string" && transport && !isNewTransportSentinel(transport)) {
    return transport;
  }
  return plan.name === "sap_create_transport" || plan.deferredTransport
    ? "Новый запрос Workbench"
    : "-";
}

export function planDescription(plan: Plan): string {
  const preview = asJsonObject(plan.preview);
  const target = asJsonObject(preview?.target);
  const destination = planTransport(plan);
  const objectName = target?.name ?? preview?.packageName ?? preview?.text;
  return typeof objectName === "string" && objectName
    ? `${objectName} · ${destination}`
    : destination;
}

export interface GitChoice {
  readonly projectId: string;
  readonly baseBranch: string;
}

export interface SettingsDraft {
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly git: GitChoice | null;
}

export interface CredentialFiles {
  readonly userFile: string;
  readonly passwordFile: string;
}

export type ProfileVerification = "legacy" | "verified" | "unverified";
export type CredentialMode = "files" | "stored";

export type SapResolvedEnvironment = SapEnvironment | "UNKNOWN";

export type SapLandscapeAccessMode = "read-write" | "read-only" | "restricted";
export type SapLandscapeCapabilityKey = "st22Dumps" | "stmsStatus" | "se16Read" | "readSource";
export type SapLandscapeErrorCode =
  | "ENV_POLICY_DENIED"
  | "LANDSCAPE_WRITE_FORBIDDEN"
  | "LANDSCAPE_CAPABILITY_DENIED"
  | "LANDSCAPE_ENV_NOT_CONFIGURED"
  | "LANDSCAPE_ENV_UNKNOWN";
export type SapAtcGateMode = "off" | "warn" | "block";
export type SapAtcGateThreshold = "off" | "p1" | "p2" | "p3";
export type SapAtcGateAction = "warn" | "block";

export interface SapEnvCapabilities {
  readonly st22Dumps: boolean;
  readonly stmsStatus: boolean;
  readonly se16Read: boolean;
  readonly readSource: boolean;
}

export interface PublicLandscapeEnvironment {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly accessMode: SapLandscapeAccessMode;
  readonly writable: boolean;
  readonly user?: string | undefined;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
  readonly verification?: ProfileVerification | string | undefined;
  readonly credentialMode: CredentialMode;
  readonly capabilities: SapEnvCapabilities;
}

export interface SettingsProfile extends SettingsDraft {
  readonly id: string;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly verification: ProfileVerification;
  readonly credentialMode: CredentialMode;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
  readonly architecturePath?: string | undefined;
  readonly atcGateMode?: SapAtcGateMode | undefined;
  readonly atcGateThreshold?: SapAtcGateThreshold | undefined;
  readonly atcGateAction?: SapAtcGateAction | undefined;
  readonly defaultCheckVariant?: string | undefined;
  readonly defaultEnv?: SapResolvedEnvironment | undefined;
  readonly availableEnvs?: readonly SapEnvironment[] | undefined;
  readonly environments?:
    | Readonly<Partial<Record<SapEnvironment, PublicLandscapeEnvironment>>>
    | undefined;
}

export interface SettingsProject {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export const maxTimeoutSeconds = 300;

export interface Snapshot {
  readonly agentMcp?: boolean | undefined;
  readonly revision: number;
  readonly timeoutSeconds: number;
  readonly profiles: readonly SettingsProfile[];
  readonly projects: readonly SettingsProject[];
  readonly keyringAvailable: boolean;
  readonly projectsTruncated: boolean;
  readonly defaultGit: GitChoice | null;
  readonly legacyCount: number;
  readonly legacyError: string | null;
  readonly bugReporting?: BugReportingConfig | undefined;
}

export interface BoundProfile {
  readonly workspaceId: string;
  readonly profile: Pick<SettingsProfile, "id" | "label" | "system" | "client">;
}

export interface SettingsSystem {
  readonly id: string;
  readonly label: string;
  readonly client: string;
}

export interface SettingsEditor {
  readonly draft: SettingsDraft;
  readonly original?: SettingsProfile | undefined;
  readonly fromOutside: boolean;
  readonly manual: boolean;
  readonly systems: readonly SettingsSystem[] | null;
  readonly tested: boolean;
  readonly credentialMode: CredentialMode;
  readonly files: CredentialFiles;
  readonly namespaces?: string | undefined;
}

export type SettingsFieldName = Exclude<keyof SettingsDraft, "git">;

export interface Login {
  readonly user: string;
  readonly password: string;
}

export type FieldErrors = Partial<
  Record<SettingsFieldName | keyof Login | keyof CredentialFiles | "namespaces", string>
>;

export const defaultGateway = "https://sap-mcp.itlabs.io";
export const defaultSystem = "erp-dev-100";
export const emptyLogin: Login = { user: "", password: "" };
export const blankDraft: SettingsDraft = {
  label: "",
  system: "",
  client: "",
  baseUrl: defaultGateway,
  git: null,
};

export const verificationLabels = {
  legacy: "Из прежних настроек",
  verified: "Чтение подтверждено",
  unverified: "Требуется проверка",
} as const;

export const routeLabel = (profile: SettingsDraft): string => `${profile.system}/${profile.client}`;

export const systemKey = (system: SettingsSystem): string => `${system.id}:${system.client}`;

export const sameGit = (left: GitChoice | null, right: GitChoice | null): boolean =>
  left?.projectId === right?.projectId && left?.baseBranch === right?.baseBranch;

export function sameRoute(left: SettingsDraft, right: SettingsDraft): boolean {
  return (
    left.baseUrl === right.baseUrl && left.system === right.system && left.client === right.client
  );
}

export function profileFiles(profile?: SettingsProfile): CredentialFiles {
  return { userFile: profile?.userFile ?? "", passwordFile: profile?.passwordFile ?? "" };
}

function sameFiles(left: CredentialFiles, right: CredentialFiles): boolean {
  return left.userFile === right.userFile && left.passwordFile === right.passwordFile;
}

function loginHasInput(currentLogin: Login): boolean {
  return Boolean(currentLogin.user || currentLogin.password);
}

function needsNewStoredLogin(current: SettingsEditor, currentLogin: Login): boolean {
  return current.original?.credentialMode !== "stored" || loginHasInput(currentLogin);
}

export function credentialsChanged(current: SettingsEditor, currentLogin: Login): boolean {
  if (current.credentialMode === "stored") return needsNewStoredLogin(current, currentLogin);
  return (
    current.original?.credentialMode !== "files" ||
    !sameFiles(current.files, profileFiles(current.original))
  );
}

export function applySelectedSystem(
  system: SettingsSystem,
  previous: SettingsDraft,
  systems: readonly SettingsSystem[] | null,
): SettingsDraft {
  const former = systems?.find(
    ({ id, client }) => id === previous.system && client === previous.client,
  );
  return {
    ...previous,
    label: !previous.label || previous.label === former?.label ? system.label : previous.label,
    system: system.id,
    client: system.client,
  };
}

export function gatewayError(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl.trim());
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(rawUrl)
    ) {
      return undefined;
    }
  } catch {
    return "Введите URL шлюза, например https://sap-mcp.example.com.";
  }
  return "Укажите HTTPS URL без учётных данных, параметров и фрагмента.";
}

function targetErrors(current: SettingsEditor): FieldErrors {
  if (current.original) return {};
  const { draft, systems, manual } = current;
  const errors: FieldErrors = {};
  const urlError = gatewayError(draft.baseUrl);
  if (urlError) errors.baseUrl = urlError;
  if (manual) {
    if (!/^[\w-]+$/.test(draft.system.trim()))
      errors.system = "Введите ID системы из настроек шлюза.";
    if (!/^\d{3}$/.test(draft.client.trim())) errors.client = "Введите три цифры клиента.";
  } else if (!systems?.some(({ id, client }) => id === draft.system && client === draft.client)) {
    errors.system = "Загрузите каталог и выберите систему и клиент.";
  }
  return errors;
}

function draftNamespaces(current: SettingsEditor): string[] {
  const raw = current.namespaces ?? current.original?.allowedNamespaces?.join(",") ?? "";
  return raw.trim() ? raw.split(",").map((value) => value.trim().toUpperCase()) : [];
}

export function grantsNamespaceAccess(current: SettingsEditor): boolean {
  return draftNamespaces(current).some(
    (value) => !current.original?.allowedNamespaces?.includes(value),
  );
}

export function namespacesChanged(current: SettingsEditor): boolean {
  const normalize = (values: readonly string[]) => [...new Set(values)].sort().join(",");
  return (
    normalize(draftNamespaces(current)) !== normalize(current.original?.allowedNamespaces ?? [])
  );
}

export function validateProfileDraft(current: SettingsEditor, currentLogin: Login): FieldErrors {
  const errors = targetErrors(current);
  const namespaces = draftNamespaces(current);
  if (namespaces.length > 32 || namespaces.some((value) => !/^\/[A-Z0-9_]{1,30}\/$/.test(value))) {
    errors.namespaces = "Введите пространства имён через запятую, например /ACME/, /CORP/.";
  }
  const { label } = current.draft;
  if (!label.trim()) errors.label = "Введите название профиля.";
  if (current.credentialMode === "files") {
    if (!current.files.userFile.trim()) errors.userFile = "Укажите путь к файлу логина.";
    if (!current.files.passwordFile.trim()) errors.passwordFile = "Укажите путь к файлу пароля.";
  } else if (needsNewStoredLogin(current, currentLogin)) {
    const { user, password } = currentLogin;
    if (!user.trim() || /[:\r\n\x00]/.test(user.trim())) errors.user = "Введите логин SAP.";
    if (!password || /[\r\n\x00]/.test(password)) errors.password = "Введите пароль SAP.";
  }
  return errors;
}

export function buildProfileInput(
  current: SettingsEditor,
  currentLogin: Login,
): Record<string, unknown> {
  const { label, system, client, baseUrl, git } = current.draft;
  const profile = {
    ...(current.original ? { id: current.original.id } : {}),
    label,
    system,
    client,
    baseUrl,
    git,
    ...(namespacesChanged(current) ? { allowedNamespaces: draftNamespaces(current) } : {}),
  };
  if (current.credentialMode === "files") return { ...profile, ...current.files };
  if (needsNewStoredLogin(current, currentLogin)) return { ...profile, credentials: currentLogin };
  return profile;
}

export function isDraftDirty(current: SettingsEditor, currentLogin: Login): boolean {
  const suggested = current.systems?.find(({ id }) => id === defaultSystem);
  const saved =
    current.original ??
    (suggested && current.draft.baseUrl === defaultGateway
      ? {
          ...blankDraft,
          label: suggested.label,
          system: suggested.id,
          client: suggested.client,
        }
      : blankDraft);
  const credentialsDirty = current.original
    ? credentialsChanged(current, currentLogin)
    : loginHasInput(currentLogin) || !sameFiles(current.files, profileFiles());
  return (
    credentialsDirty ||
    namespacesChanged(current) ||
    current.draft.label !== saved.label ||
    !sameRoute(current.draft, saved) ||
    !sameGit(current.draft.git, saved.git)
  );
}

export function rebaseProfileEditor(
  current: SettingsEditor,
  currentLogin: Login,
  previousRevision: number,
  next: Snapshot,
): { editor?: SettingsEditor; error?: string } {
  const original = current.original;
  if (!original) return {};
  const updated = next.profiles.find(({ id }) => id === original.id);
  if (!updated) {
    return { error: "Профиль больше не найден. Черновик сохранён в открытой форме." };
  }
  if (!sameRoute(updated, original)) {
    return {
      error: "Маршрут профиля изменился в прежних настройках. Черновик сохраняет исходный маршрут.",
    };
  }
  const { draft } = current;
  const rebased: SettingsDraft = {
    ...updated,
    label: draft.label === original.label ? updated.label : draft.label,
    git: sameGit(draft.git, original.git) ? updated.git : draft.git,
  };
  const changedCredentials = credentialsChanged(current, currentLogin);
  return {
    editor: {
      ...current,
      original: updated,
      draft: rebased,
      ...(namespacesChanged(current)
        ? { namespaces: current.namespaces }
        : { namespaces: undefined }),
      credentialMode: changedCredentials ? current.credentialMode : updated.credentialMode,
      files: changedCredentials ? current.files : profileFiles(updated),
      tested: current.tested && (changedCredentials || previousRevision === next.revision),
    },
  };
}

export interface BridgeStatus {
  readonly group: string;
  readonly installed: readonly string[];
  readonly missing: readonly { readonly name: string; readonly purpose?: string | undefined }[];
  readonly capabilities: Readonly<Record<string, boolean>>;
}

export interface BridgeRow {
  readonly key: string;
  readonly label: string;
  readonly status: string;
}

export interface BridgeView {
  readonly total: number;
  readonly available: number;
  readonly allAvailable: boolean;
  readonly missing: readonly BridgeRow[];
  readonly manual: readonly BridgeRow[];
  readonly summary: string;
}

export const bridgeCapabilities = [
  { key: "classTexts", label: "Тексты классов", modules: ["Z_MCP_CHANGE_CLIF_TEXT"] },
  { key: "classActivate", label: "Активация классов", modules: ["Z_MCP_ACTIVATE_CLAS"] },
  { key: "unitDetails", label: "Подробности ABAP Unit", modules: ["Z_MCP_RUN_AUNIT"] },
  { key: "methodCreate", label: "Создание методов", modules: ["Z_MCP_CREATE_CLIF_METHOD"] },
  { key: "classWrite", label: "Запись классов", modules: ["Z_MCP_WRITE_CLAS"] },
  { key: "packageCreate", label: "Создание пакетов", modules: ["Z_MCP_CREATE_PACKAGE"] },
  { key: "sectionMetadata", label: "Секции классов", modules: ["Z_MCP_WRITE_CLAS_SECTION"] },
  { key: "methodVisibility", label: "Видимость методов", modules: ["Z_MCP_CHANGE_METH_EXPOSURE"] },
  { key: "methodRedefine", label: "Переопределение методов", modules: ["Z_MCP_CREATE_CLAS_REDEF"] },
  { key: "interfaceMetadata", label: "Секции интерфейсов", modules: ["Z_MCP_WRITE_INTF_SECTION"] },
  {
    key: "functionInactive",
    label: "Черновики функций",
    modules: ["Z_MCP_FUNC_WRITE", "Z_MCP_FUNC_ACTIVATE", "Z_MCP_FUNC_RESET"],
  },
  { key: "functionBuffer", label: "Буфер редактора SE37", modules: ["Z_MCP_FUNC_EDITOR_BUFFER"] },
  { key: "structureWrite", label: "Запись структур", modules: ["Z_MCP_WRITE_TABL"] },
  { key: "ddicRead", label: "Чтение DDIC", modules: ["Z_MCP_READ_DDIC"] },
  { key: "ddicWrite", label: "Запись DDIC", modules: ["Z_MCP_WRITE_DDIC"] },
  { key: "ddicDelete", label: "Удаление DDIC", modules: ["Z_MCP_DELETE_DDIC"] },
  { key: "maintenanceDialog", label: "Диалог обслуживания SE54", modules: ["Z_MCP_GEN_MAINT"] },
  { key: "parameterTexts", label: "Тексты параметров", modules: ["Z_MCP_CHANGE_SUBCO_TEXT"] },
  { key: "classCheck", label: "Проверка классов", modules: ["Z_MCP_CHECK_CLAS"] },
] as const;

export const manualBridgeModules = [
  { name: "Z_MCP_DELETE_OBJECT", label: "Удаление объектов" },
  { name: "Z_MCP_CREATE_CLASS_TYPE", label: "Создание типа класса" },
] as const;

export const bridgeCapabilityLabel = (key: string): string =>
  bridgeCapabilities.find((item) => item.key === key)?.label ?? key;

export function bridgeModuleLabel(name: string): string {
  const known = bridgeCapabilities.find((item) => item.modules.some((module) => module === name));
  return known?.label ?? name;
}

function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

export function bridgeStatusView(status: BridgeStatus): BridgeView {
  const capabilities = status.capabilities ?? {};
  const statusMissing = Array.isArray(status.missing) ? status.missing : [];
  const statusInstalled = Array.isArray(status.installed) ? status.installed : [];
  const known = new Set<string>(bridgeCapabilities.map((item) => item.key));
  const unknown = Object.keys(capabilities)
    .filter((key) => !known.has(key))
    .sort();
  const missing: BridgeRow[] = [];
  const represented = new Set<string>();
  for (const key of [...bridgeCapabilities.map((item) => item.key), ...unknown]) {
    if (capabilities[key] === true) continue;
    missing.push({ key, label: bridgeCapabilityLabel(key), status: "Отсутствует" });
    for (const module of bridgeCapabilities.find((item) => item.key === key)?.modules ?? []) {
      represented.add(module);
    }
  }
  for (const { name } of statusMissing) {
    if (represented.has(name)) continue;
    missing.push({ key: name, label: bridgeModuleLabel(name), status: "Отсутствует" });
  }
  const manual = manualBridgeModules
    .filter(({ name }) => statusInstalled.some((module) => module === name))
    .map(({ name, label }) => ({ key: name, label, status: "Вручную" }));
  const total = Math.max(bridgeCapabilities.length, Object.keys(capabilities).length);
  const available = Math.max(0, total - missing.length);
  const allAvailable = missing.length === 0;
  return {
    total,
    available,
    allAvailable,
    missing,
    manual,
    summary: allAvailable
      ? `Все ${total} ${plural(total, "возможность", "возможности", "возможностей")} доступны`
      : `Не хватает ${missing.length} ${plural(missing.length, "возможности", "возможностей", "возможностей")}`,
  };
}

export type RepositoryTypeGroup = "DDIC";

export interface RepositoryQuery {
  readonly query: string;
  readonly type: string;
  readonly typeGroup?: RepositoryTypeGroup | undefined;
  readonly prefix?: string | undefined;
}

export interface RepositoryTypeChip {
  readonly value: string;
  readonly label: string;
}

export const repositoryTypeChips: readonly RepositoryTypeChip[] = [
  { value: "all", label: "Все" },
  { value: "CLAS", label: "Классы" },
  { value: "DEVC", label: "Пакеты" },
  { value: "PROG", label: "Программы" },
  { value: "FUNC", label: "ФМ" },
  { value: "DDIC", label: "DDIC" },
];

const repositoryPrefixes = new Map<
  string,
  { readonly type?: string; readonly typeGroup?: RepositoryTypeGroup }
>([
  ["cl", { type: "CLAS" }],
  ["pk", { type: "DEVC" }],
  ["pr", { type: "PROG" }],
  ["fm", { type: "FUNC" }],
  ["dd", { typeGroup: "DDIC" }],
  ["if", { type: "INTF" }],
  ["in", { type: "INCL" }],
  ["fg", { type: "FUGR" }],
  ["tb", { type: "TABL" }],
  ["dt", { type: "DTEL" }],
  ["dm", { type: "DOMA" }],
  ["ms", { type: "MSAG" }],
]);

export function parseRepositoryQuery(raw: string): RepositoryQuery {
  const text = String(raw ?? "").trim();
  const match = /^([a-z]{2}):\s*(.*)$/i.exec(text);
  if (!match) return { query: text, type: "all" };
  const prefix = match[1]!.toLowerCase();
  const target = repositoryPrefixes.get(prefix);
  if (!target) return { query: text, type: "all" };
  return {
    query: match[2]!.trim(),
    type: target.type ?? "all",
    ...(target.typeGroup ? { typeGroup: target.typeGroup } : {}),
    prefix,
  };
}

export function chipQuery(value: string, query: string): RepositoryQuery {
  const text = String(query ?? "").trim();
  if (value === "DDIC") return { query: text, type: "all", typeGroup: "DDIC" };
  return { query: text, type: value || "all" };
}

export interface SourceMatch {
  readonly objectType: string;
  readonly objectName: string;
  readonly line?: number | undefined;
  readonly lineNumber?: number | undefined;
  readonly text?: string | undefined;
}

export interface SourceGroup {
  readonly key: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly matches: SourceMatch[];
  readonly lines: number[];
}

export function groupSourceMatches(matches: readonly SourceMatch[] | undefined): SourceGroup[] {
  const groups = new Map<string, SourceGroup>();
  for (const match of matches ?? []) {
    const objectType = String(match.objectType ?? "").toUpperCase();
    const objectName = String(match.objectName ?? "").toUpperCase();
    if (!objectType || !objectName) continue;
    const key = `${objectType}:${objectName}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, objectType, objectName, matches: [], lines: [] };
      groups.set(key, group);
    }
    group.matches.push(match);
    const line =
      match.lineNumber ??
      (Number.isSafeInteger(match.line) ? (match.line as number) + 1 : undefined);
    if (line !== undefined && !group.lines.includes(line)) group.lines.push(line);
  }
  return [...groups.values()];
}

export type ObjectCategory = "source" | "container" | "ddic" | "messages";

export type ObjectIconName =
  | "code"
  | "layers"
  | "file-text"
  | "file"
  | "folder"
  | "blocks"
  | "database"
  | "puzzle"
  | "flag"
  | "search"
  | "info";

export interface ObjectTypeInfo {
  readonly code: string;
  readonly name: string;
  readonly icon: ObjectIconName;
  readonly category: ObjectCategory;
}

const objectTypes: readonly ObjectTypeInfo[] = [
  { code: "CLAS", name: "Класс", icon: "code", category: "source" },
  { code: "INTF", name: "Интерфейс", icon: "layers", category: "source" },
  { code: "PROG", name: "Программа", icon: "file-text", category: "source" },
  { code: "INCL", name: "Инклуд", icon: "file", category: "source" },
  { code: "FUGR", name: "Группа функций", icon: "folder", category: "container" },
  { code: "FUNC", name: "Функциональный модуль", icon: "blocks", category: "source" },
  { code: "TABL", name: "Таблица", icon: "database", category: "ddic" },
  { code: "STRU", name: "Структура", icon: "database", category: "ddic" },
  { code: "DTEL", name: "Элемент данных", icon: "puzzle", category: "ddic" },
  { code: "DOMA", name: "Домен", icon: "puzzle", category: "ddic" },
  { code: "TTYP", name: "Табличный тип", icon: "layers", category: "ddic" },
  { code: "VIEW", name: "Ракурс", icon: "database", category: "ddic" },
  { code: "ENQU", name: "Объект блокировки", icon: "flag", category: "ddic" },
  { code: "SHLP", name: "Средство поиска", icon: "search", category: "ddic" },
  { code: "MSAG", name: "Класс сообщений", icon: "info", category: "messages" },
  { code: "DEVC", name: "Пакет", icon: "folder", category: "container" },
];

const objectTypeAliases = new Map<string, ObjectTypeInfo>(
  objectTypes.map((info) => [info.code, info]),
);
for (const [alias, code] of [
  ["CLASS", "CLAS"],
  ["INTERFACE", "INTF"],
  ["REPORT", "PROG"],
  ["INCLUDE", "INCL"],
  ["FUNCTION", "FUNC"],
  ["STRUCTURE", "STRU"],
] as const) {
  const info = objectTypes.find((entry) => entry.code === code);
  if (info) objectTypeAliases.set(alias, info);
}

export function objectTypeCode(type: string): string {
  const value = type.trim().toUpperCase();
  return objectTypeAliases.get(value)?.code ?? value;
}

const ABAP_CLASS_POOL_INCLUDE_RE =
  /^([A-Z0-9_/]+?)(=+)(CP|CCAU|CCDEF|CCIMP|CCMAC|CI|CO|CU|CL|CS|CT|CM[0-9A-Z]{3}|E|\d{1,5})$/i;
const ABAP_INTERFACE_POOL_INCLUDE_RE = /^([A-Z0-9_/]+?)(=+)(IP|IU)$/i;

export interface NormalizedAbapObjectTarget {
  readonly type: string;
  readonly name: string;
  readonly normalized: boolean;
}

export function normalizeAbapIncludeName(
  rawName: string,
): { readonly type: "CLAS" | "INTF"; readonly name: string } | null {
  const trimmed = rawName.trim();
  if (!trimmed || !trimmed.includes("=")) return null;

  const classMatch = ABAP_CLASS_POOL_INCLUDE_RE.exec(trimmed);
  if (classMatch?.[1]) {
    const base = classMatch[1];
    if (!base.endsWith("/") && /[A-Z0-9]/i.test(base)) {
      return { type: "CLAS", name: base.toUpperCase() };
    }
  }

  const intfMatch = ABAP_INTERFACE_POOL_INCLUDE_RE.exec(trimmed);
  if (intfMatch?.[1]) {
    const base = intfMatch[1];
    if (!base.endsWith("/") && /[A-Z0-9]/i.test(base)) {
      return { type: "INTF", name: base.toUpperCase() };
    }
  }

  return null;
}

export function normalizeAbapObjectTarget(type: string, name: string): NormalizedAbapObjectTarget {
  const trimmedName = name.trim();
  const normalizedInclude = normalizeAbapIncludeName(trimmedName);
  if (normalizedInclude) {
    return {
      type: normalizedInclude.type,
      name: normalizedInclude.name,
      normalized: true,
    };
  }
  return {
    type: objectTypeCode(type),
    name: trimmedName,
    normalized: false,
  };
}

export function objectTypeInfo(type: string): ObjectTypeInfo | undefined {
  return objectTypeAliases.get(type.trim().toUpperCase());
}

export function objectTypeName(type: string): string | undefined {
  return objectTypeInfo(type)?.name;
}

export function objectTypeIcon(type: string): ObjectIconName {
  return objectTypeInfo(type)?.icon ?? "file-text";
}

export const selectLimit = 500;

export interface Option {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export interface BranchCatalog {
  readonly branches: readonly string[];
  readonly currentBranch: string | null;
}

export function defaultLocalBranch({ branches, currentBranch }: BranchCatalog): string {
  const only = branches[0];
  if (branches.length === 1 && only !== undefined) return only;
  return currentBranch && branches.includes(currentBranch) ? currentBranch : "";
}

export function visibleOptions(
  options: readonly Option[],
  query: string,
  selected: string,
  reserved = 0,
): Option[] {
  const term = query.trim().toLowerCase();
  const limit = selectLimit - reserved;
  const visible = options.filter(({ label }) => label.toLowerCase().includes(term)).slice(0, limit);
  const chosen = options.find(({ value }) => value === selected);
  if (chosen && !visible.includes(chosen)) {
    if (visible.length === limit) visible.pop();
    visible.push(chosen);
  }
  return visible;
}

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;

export function relativeTimeRu(at: number, now = Date.now()): string {
  if (!Number.isFinite(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "сейчас";
  if (seconds < minute) return `${seconds} с`;
  if (seconds < hour) return `${Math.floor(seconds / minute)} мин`;
  if (seconds < day) return `${Math.floor(seconds / hour)} ч`;
  if (seconds < 30 * day) return `${Math.floor(seconds / day)} дн`;
  if (seconds < 365 * day) return `${Math.floor(seconds / (30 * day))} мес`;
  return `${Math.floor(seconds / (365 * day))} г`;
}

export function formatCardTimeHHMM(raw: string | number | undefined): string {
  if (raw === undefined || raw === "") return "";
  const ms = typeof raw === "number" ? raw : Date.parse(raw);
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface FormattedProposalTimestamp {
  readonly label: string;
  readonly title: string;
}

export function formatProposalHeaderTimestamp(input: {
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly withdrawnAt?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly supersedes?: string | undefined;
}): FormattedProposalTimestamp | null {
  const isUpdated = Boolean(input.supersedes?.trim());
  const raw = isUpdated
    ? (input.updatedAt ?? input.createdAt ?? input.timestamp)
    : (input.withdrawnAt ?? input.createdAt ?? input.updatedAt ?? input.timestamp);
  const hhmm = formatCardTimeHHMM(raw);
  if (!hhmm || !raw) return null;
  const parsed = Date.parse(raw);
  const localFull = Number.isFinite(parsed)
    ? new Date(parsed).toLocaleString("ru-RU", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : raw;
  return {
    label: isUpdated ? `обн. ${hhmm}` : hhmm,
    title: localFull === raw ? raw : `${localFull} (${raw})`,
  };
}

export const diffSuffix = ".sap-review.diff";

export type DiffApprovalKind = "method" | "source" | "operation";

export interface DiffApproval extends ProposalLifecycleFields {
  readonly kind: DiffApprovalKind;
  readonly id: string;
  readonly systemLabel: string;
  readonly environmentTone?: "dev" | "test" | "prd" | "neutral" | undefined;
  readonly transport?: string | undefined;
  readonly syntaxSummary?: string | undefined;
  readonly destructiveWarning?: string | undefined;
  readonly canApprove: boolean;
}

export interface DiffFileEntry {
  readonly path: string;
  readonly status: "added" | "deleted" | "modified" | "unchanged" | string;
  readonly added: number;
  readonly deleted: number;
  readonly after?: string | undefined;
  readonly stepIndex?: number | undefined;
  readonly syntaxMode?: BatchStep["syntaxMode"] | undefined;
  readonly dependsOn?: readonly string[] | undefined;
  readonly object?: { readonly type: string; readonly name: string } | undefined;
  readonly block?: string | undefined;
  readonly collapsed?: boolean | undefined;
}

export type DiffSource = readonly [path: string, before: string, after: string];

export interface DiffReviewIdentity {
  readonly workspaceId: string;
  readonly token: string;
  readonly reviewDigest: string;
}

export interface DiffDocumentMetadata extends ProposalLifecycleFields {
  readonly version: 1;
  readonly files: readonly DiffFileEntry[];
  readonly warnings: readonly string[];
  readonly approval?: DiffApproval | undefined;
  readonly sources?: readonly DiffSource[] | undefined;
  readonly workspaceId?: string | undefined;
  readonly token?: string | undefined;
  readonly reviewDigest?: string | undefined;
  readonly target?: { readonly type: string; readonly name: string } | undefined;
  readonly path?: string | undefined;
  readonly sourceFingerprint?: string | undefined;
  readonly stale?: boolean | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly detail?: string | undefined;
  readonly comparedAt?: string | number | undefined;
  readonly before?: string | undefined;
  readonly after?: string | undefined;
  readonly reviewDetails?: string | undefined;
}

export interface DiffDocument extends DiffDocumentMetadata {
  readonly patch: string;
}

export function writeDiffDocument(
  metadata: DiffDocumentMetadata,
  patch: string,
  sources: readonly DiffSource[] = [],
): string {
  const hasContext =
    sources.length > 0 &&
    new TextEncoder().encode(JSON.stringify(sources)).byteLength <= 8 * 1024 * 1024;
  const { version: _metadataVersion, ...metadataWithoutVersion } = metadata;
  const header = JSON.stringify(
    { version: 1, ...metadataWithoutVersion, ...(hasContext ? { sources } : {}) },
    null,
    2,
  );
  return `${header}\n\n${patch}`;
}

export function readDiffDocument(text: string): DiffDocument {
  const separator = /\r?\n\r?\n/.exec(text);
  if (!separator || separator.index === undefined) {
    throw new Error("Нет заголовка сравнения.");
  }
  const metadata = JSON.parse(text.slice(0, separator.index)) as Partial<DiffDocumentMetadata>;
  if (
    metadata.version !== 1 ||
    !Array.isArray(metadata.files) ||
    !Array.isArray(metadata.warnings)
  ) {
    throw new Error("Неизвестный формат снимка.");
  }
  const approval = metadata.approval;
  if (
    approval != null &&
    (!["method" as const, "source" as const, "operation" as const].includes(approval.kind) ||
      ![approval.id, approval.systemLabel].every(
        (value) => typeof value === "string" && value.trim(),
      ) ||
      typeof approval.canApprove !== "boolean" ||
      !reviewIdentity(metadata))
  ) {
    throw new Error("Неизвестный формат подтверждения SAP.");
  }
  return {
    ...metadata,
    version: 1,
    files: metadata.files,
    warnings: metadata.warnings,
    patch: text.slice(separator.index + separator[0].length),
  } as DiffDocument;
}

export function reviewIdentity(snapshot: {
  readonly workspaceId?: unknown;
  readonly token?: unknown;
  readonly reviewDigest?: unknown;
  readonly target?: { readonly name?: unknown; readonly type?: unknown } | null | undefined;
}): DiffReviewIdentity | undefined {
  const { workspaceId, token, reviewDigest, target } = snapshot;
  if (
    typeof workspaceId !== "string" ||
    !workspaceId ||
    typeof token !== "string" ||
    !token ||
    typeof reviewDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(reviewDigest) ||
    typeof target?.name !== "string" ||
    typeof target?.type !== "string"
  ) {
    return undefined;
  }
  return { workspaceId, token, reviewDigest };
}

export function orderedDiffFiles<T extends { readonly name: string }>(
  files: readonly DiffFileEntry[],
  parsed: readonly T[],
): { readonly byPath: ReadonlyMap<string, T>; readonly ordered: readonly DiffFileEntry[] } {
  const byPath = new Map(parsed.map((file) => [file.name, file]));
  return { byPath, ordered: files.filter((file) => byPath.has(file.path)) };
}

export function hunkCounter(active: number, total: number): string {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(active) || active < 0) return "";
  return `${Math.min(Math.trunc(active) + 1, Math.trunc(total))}/${Math.trunc(total)}`;
}

export type ClassPoolPart = "LOCALS_DEF" | "LOCALS_IMP" | "MACROS" | "TESTCLASSES";

export const classPoolParts: readonly {
  readonly id: ClassPoolPart;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: "LOCALS_DEF", label: "LOCALS_DEF", description: "Локальные определения (CCDEF)" },
  { id: "LOCALS_IMP", label: "LOCALS_IMP", description: "Локальные реализации (CCIMP)" },
  { id: "MACROS", label: "MACROS", description: "Макросы класса (CCMAC)" },
  { id: "TESTCLASSES", label: "TESTCLASSES", description: "Локальные тест-классы (CCAU)" },
];

export interface ClassMember {
  readonly name: string;
  readonly exposure?: string | null | undefined;
  readonly kind?: string | undefined;
  readonly description?: string | null | undefined;
  readonly declaration?: string | null | undefined;
  readonly interfaceName?: string | null | undefined;
  readonly type?: string | null | undefined;
  readonly isStatic?: boolean | null | undefined;
  readonly static?: boolean | null | undefined;
  readonly level?: string | null | undefined;
  readonly isRedefined?: boolean | null | undefined;
  readonly redefinition?: boolean | null | undefined;
  readonly redefined?: boolean | null | undefined;
  readonly isAbstract?: boolean | null | undefined;
  readonly abstract?: boolean | null | undefined;
  readonly isFinal?: boolean | null | undefined;
  readonly final?: boolean | null | undefined;
  readonly readOnly?: boolean | null | undefined;
  readonly isReadOnly?: boolean | null | undefined;
  readonly isConstant?: boolean | null | undefined;
  readonly constant?: boolean | null | undefined;
  readonly target?: string | null | undefined;
  readonly aliasFor?: string | null | undefined;
  readonly value?: string | null | undefined;
  readonly inherited?: boolean | null | undefined;
}

export interface MethodParameter {
  readonly method: string;
  readonly name: string;
  readonly description: string;
}

export interface ClassInterface {
  readonly name: string;
  readonly description?: string | null | undefined;
}

export type ClassOverviewInterface = string | ClassInterface;

export interface ClassRelation {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly packageName?: string | null | undefined;
}

export type ClassOverviewRelation = string | ClassRelation;

export interface ClassOverview {
  readonly name?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly description?: string | null | undefined;
  readonly packageName?: string | null | undefined;
  readonly devclass?: string | null | undefined;
  readonly package?: string | null | undefined;
  readonly author?: string | null | undefined;
  readonly responsible?: string | null | undefined;
  readonly createdBy?: string | null | undefined;
  readonly final?: boolean | null | undefined;
  readonly isFinal?: boolean | null | undefined;
  readonly abstract?: boolean | null | undefined;
  readonly isAbstract?: boolean | null | undefined;
  readonly inactive?: boolean | null | undefined;
  readonly state?: string | null | undefined;
  readonly exposure?: string | null | undefined;
  readonly visibility?: string | null | undefined;
  readonly createVisibility?: string | null | undefined;
  readonly superClass?: string | null | undefined;
  readonly interfaces?: readonly ClassOverviewInterface[] | undefined;
  readonly subClasses?: readonly ClassOverviewRelation[] | undefined;
  readonly implementingClasses?: readonly ClassOverviewRelation[] | undefined;
  readonly methods?: readonly ClassMember[] | undefined;
  readonly attributes?: readonly ClassMember[] | undefined;
  readonly events?: readonly ClassMember[] | undefined;
  readonly types?: readonly ClassMember[] | undefined;
  readonly aliases?: readonly ClassMember[] | undefined;
  readonly parameters?: readonly MethodParameter[] | undefined;
}

export interface ClassOverviewMetadata {
  readonly description: string | null;
  readonly packageName: string | null;
  readonly author: string | null;
  readonly isFinal: boolean;
  readonly isAbstract: boolean;
  readonly isInactive: boolean;
  readonly exposure: string | null;
}

export function overviewMetadata(
  overview: ClassOverview | null | undefined,
): ClassOverviewMetadata {
  const description =
    typeof overview?.description === "string" ? overview.description.trim() || null : null;
  const rawPackage = overview?.packageName ?? overview?.devclass ?? overview?.package;
  const packageName = typeof rawPackage === "string" ? rawPackage.trim() || null : null;
  const rawAuthor = overview?.author ?? overview?.responsible ?? overview?.createdBy;
  const author = typeof rawAuthor === "string" ? rawAuthor.trim() || null : null;
  const rawExposure = overview?.createVisibility ?? overview?.visibility ?? overview?.exposure;
  const exposure =
    typeof rawExposure === "string" ? rawExposure.trim().toUpperCase() || null : null;
  return {
    description,
    packageName,
    author,
    isFinal: overview?.final === true || overview?.isFinal === true,
    isAbstract: overview?.abstract === true || overview?.isAbstract === true,
    isInactive:
      overview?.inactive === true ||
      String(overview?.state ?? "")
        .trim()
        .toUpperCase() === "INACTIVE",
    exposure,
  };
}

export function overviewInterfaces(overview: ClassOverview | null | undefined): ClassInterface[] {
  const raw = Array.isArray(overview?.interfaces) ? overview.interfaces : [];
  const seen = new Set<string>();
  const result: ClassInterface[] = [];
  for (const item of raw) {
    const name =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && typeof item.name === "string"
          ? item.name.trim()
          : "";
    if (!name) continue;
    const key = name.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description =
      item && typeof item === "object" && typeof item.description === "string"
        ? item.description.trim() || null
        : null;
    result.push(description ? { name, description } : { name });
  }
  return result;
}

function normalizeClassRelations(
  raw: readonly ClassOverviewRelation[] | undefined,
): ClassRelation[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: ClassRelation[] = [];
  for (const item of raw) {
    const name =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && typeof item.name === "string"
          ? item.name.trim()
          : "";
    if (!name) continue;
    const key = name.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description =
      item && typeof item === "object" && typeof item.description === "string"
        ? item.description.trim() || null
        : null;
    const packageName =
      item && typeof item === "object" && typeof item.packageName === "string"
        ? item.packageName.trim() || null
        : null;
    result.push({
      name,
      ...(description ? { description } : {}),
      ...(packageName ? { packageName } : {}),
    });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name, "en"));
}

export function overviewRelations(
  overview: ClassOverview | null | undefined,
  objectType: string | null | undefined,
): { readonly provided: boolean; readonly items: ClassRelation[] } {
  const code = objectTypeCode(objectType ?? overview?.objectType ?? "CLAS");
  const raw = code === "INTF" ? overview?.implementingClasses : overview?.subClasses;
  if (!Array.isArray(raw)) {
    return { provided: false, items: [] };
  }
  return { provided: true, items: normalizeClassRelations(raw) };
}

export function buildSeometarelWhere(
  objectType: string | null | undefined,
  objectName: string,
): string {
  const escaped = objectName.trim().toUpperCase().replaceAll("'", "''");
  const relType = objectTypeCode(objectType ?? "CLAS") === "INTF" ? "1" : "2";
  return `REFCLSNAME = '${escaped}' AND RELTYPE = '${relType}' AND VERSION = '1'`;
}

export function parseSeometarelRows(
  rows: readonly Readonly<Record<string, unknown>>[] | null | undefined,
  excludeName?: string | null | undefined,
): ClassRelation[] {
  if (!Array.isArray(rows)) return [];
  const exclude = String(excludeName ?? "")
    .trim()
    .toUpperCase();
  const seen = new Set<string>();
  const result: ClassRelation[] = [];
  for (const row of rows) {
    const raw = row?.CLSNAME ?? row?.clsname;
    const name = typeof raw === "string" ? raw.trim() : "";
    if (!name) continue;
    const key = name.toUpperCase();
    if (key === exclude || seen.has(key)) continue;
    seen.add(key);
    result.push({ name });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name, "en"));
}

export interface UnitVerdict {
  readonly tone: "quiet" | "pass" | "fail" | "warn";
  readonly text: string;
}

export function unitVerdict(
  result:
    | {
        readonly testsFound?: boolean | null;
        readonly passed?: boolean | null;
        readonly failureCount?: number | null;
      }
    | null
    | undefined,
): UnitVerdict {
  const failures = Number.isSafeInteger(result?.failureCount) ? (result?.failureCount ?? 0) : 0;
  if (result?.testsFound === false) return { tone: "quiet", text: "Тесты не найдены" };
  if (result?.passed === true && failures === 0) return { tone: "pass", text: "ABAP Unit пройден" };
  if (result?.passed === false || failures > 0) {
    return {
      tone: "fail",
      text: failures > 0 ? `Ошибки ABAP Unit · ${failures}` : "Ошибки ABAP Unit",
    };
  }
  if (result?.testsFound && result?.passed === null) {
    return { tone: "warn", text: "Результат не определён" };
  }
  return { tone: "quiet", text: "Результат не определён" };
}

export function normalizedMember(name: string | null | undefined): string {
  return String(name ?? "")
    .toUpperCase()
    .replace(/^.*~/, "");
}

export function memberMatches(
  candidate: string | null | undefined,
  member: string | null | undefined,
): boolean {
  const left = normalizedMember(candidate);
  const right = normalizedMember(member);
  return (
    Boolean(left && right) &&
    (left === right || left.endsWith(`~${right}`) || right.endsWith(`~${left}`))
  );
}

export function memberParameters(
  overview: ClassOverview | null | undefined,
  member: string | null | undefined,
): { readonly name: string; readonly description: string }[] {
  const parameters = Array.isArray(overview?.parameters) ? overview.parameters : [];
  const requested = String(member ?? "").toUpperCase();
  const exact = parameters.filter(
    (parameter) => String(parameter.method ?? "").toUpperCase() === requested,
  );
  if (exact.length > 0) {
    return exact.map((parameter) => ({
      name: String(parameter.name ?? ""),
      description: String(parameter.description ?? ""),
    }));
  }
  const requestedOwner = normalizedMember(requested);
  const candidates = requested.includes("~")
    ? parameters.filter(
        (parameter) => String(parameter.method ?? "").toUpperCase() === requestedOwner,
      )
    : parameters.filter((parameter) => memberMatches(parameter.method, member));
  const owners = new Set(
    candidates.map((parameter) => String(parameter.method ?? "").toUpperCase()).filter(Boolean),
  );
  if (owners.size !== 1) return [];
  return candidates.map((parameter) => ({
    name: String(parameter.name ?? ""),
    description: String(parameter.description ?? ""),
  }));
}

const exposureOrder: Readonly<Record<string, number>> = {
  PUBLIC: 0,
  PROTECTED: 1,
  PRIVATE: 2,
};

export interface ClassMemberFlags {
  readonly isStatic: boolean;
  readonly isRedefined: boolean;
  readonly isInterface: boolean;
  readonly isOwn: boolean;
  readonly isReadOnly: boolean;
  readonly isConstant: boolean;
  readonly isAbstract: boolean;
  readonly isFinal: boolean;
  readonly interfaceName: string | null;
}

export function classMemberFlags(member: ClassMember | null | undefined): ClassMemberFlags {
  const declaration = String(member?.declaration ?? "");
  const name = String(member?.name ?? "");
  const tildeIndex = name.indexOf("~");
  const explicitIface =
    typeof member?.interfaceName === "string" ? member.interfaceName.trim() : "";
  const inferredIface = tildeIndex > 0 ? name.slice(0, tildeIndex).trim() : "";
  const interfaceName = explicitIface || inferredIface || null;
  const level = String(member?.level ?? "")
    .trim()
    .toUpperCase();
  const isStatic =
    member?.isStatic === true ||
    member?.static === true ||
    level === "STATIC" ||
    /^\s*(?:CLASS-METHODS|CLASS-DATA|CLASS-EVENTS)\b/i.test(declaration);
  const isRedefined =
    member?.isRedefined === true ||
    member?.redefinition === true ||
    member?.redefined === true ||
    /\bREDEFINITION\b/i.test(declaration);
  const isInterface = Boolean(interfaceName);
  const isReadOnly =
    member?.readOnly === true || member?.isReadOnly === true || /\bREAD-ONLY\b/i.test(declaration);
  const isConstant =
    member?.isConstant === true ||
    member?.constant === true ||
    level === "CONSTANT" ||
    /^\s*CONSTANTS\b/i.test(declaration);
  const isAbstract =
    member?.isAbstract === true || member?.abstract === true || /\bABSTRACT\b/i.test(declaration);
  const isFinal =
    member?.isFinal === true || member?.final === true || /\bFINAL\b/i.test(declaration);
  const isOwn = !isInterface && !isRedefined && member?.inherited !== true;
  return {
    isStatic,
    isRedefined,
    isInterface,
    isOwn,
    isReadOnly,
    isConstant,
    isAbstract,
    isFinal,
    interfaceName,
  };
}

export function memberExposureShort(exposure: string | null | undefined): string {
  const upper = String(exposure ?? "")
    .trim()
    .toUpperCase();
  if (upper === "PUBLIC") return "PUB";
  if (upper === "PROTECTED") return "PRO";
  if (upper === "PRIVATE") return "PRI";
  return upper ? upper.slice(0, 3) : "";
}

export type MethodParameterDirection =
  | "IMPORTING"
  | "EXPORTING"
  | "CHANGING"
  | "RETURNING"
  | "RAISING"
  | "EXCEPTIONS";

export interface ParsedMethodParameter {
  readonly name: string;
  readonly direction: MethodParameterDirection | null;
  readonly typeSpec: string;
  readonly optional: boolean;
  readonly passByValue: boolean;
  readonly description: string;
}

function stripAbapComments(source: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith("*")) return "";
      let inQuote = false;
      for (let index = 0; index < line.length; index += 1) {
        const ch = line[index];
        if (ch === "'") {
          inQuote = !inQuote;
        } else if (ch === '"' && !inQuote) {
          return line.slice(0, index);
        }
      }
      return line;
    })
    .join(" ");
}

function parseSectionParameters(
  direction: MethodParameterDirection,
  rawBody: string,
): Omit<ParsedMethodParameter, "description">[] {
  const body = rawBody.replace(/\.\s*$/, "").trim();
  if (!body) return [];

  if (direction === "RAISING" || direction === "EXCEPTIONS") {
    const cleaned = body.replace(/\bRESUMABLE\s*\(\s*([^)]+?)\s*\)/gi, "$1");
    const tokens = cleaned
      .split(/[\s,]+/)
      .map((token) => token.trim())
      .filter((token) => Boolean(token) && /^[A-Za-z0-9_/~-]+$/.test(token));
    return tokens.map((token) => ({
      name: token.toUpperCase(),
      direction,
      typeSpec: "",
      optional: false,
      passByValue: false,
    }));
  }

  const withoutPreferred = body.replace(/\bPREFERRED\s+PARAMETER\s+!?\S+/gi, "").trim();
  const paramHeader =
    /(?:^|\s)(?:(VALUE|REFERENCE)\s*\(\s*!?([A-Za-z_][A-Za-z0-9_]*)\s*\)|!?([A-Za-z_][A-Za-z0-9_]*))(?=\s+(?:TYPE|LIKE)\b)/gi;

  const matches: {
    readonly index: number;
    readonly end: number;
    readonly name: string;
    readonly passByValue: boolean;
  }[] = [];

  for (const match of withoutPreferred.matchAll(paramHeader)) {
    const start = match.index ?? 0;
    const rawName = match[2] ?? match[3] ?? "";
    if (!rawName) continue;
    matches.push({
      index: start,
      end: start + match[0].length,
      name: rawName.toUpperCase(),
      passByValue: String(match[1] ?? "").toUpperCase() === "VALUE",
    });
  }

  if (matches.length === 0) {
    const fallback = withoutPreferred
      .split(/[\s,]+/)
      .map((token) => token.replace(/^!/, "").trim())
      .filter(
        (token) =>
          Boolean(token) &&
          !/^(?:OPTIONAL|DEFAULT|PREFERRED|PARAMETER)$/i.test(token) &&
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(token),
      );
    return fallback.map((token) => ({
      name: token.toUpperCase(),
      direction,
      typeSpec: "",
      optional: /\b(?:OPTIONAL|DEFAULT)\b/i.test(withoutPreferred),
      passByValue: false,
    }));
  }

  return matches.map((entry, idx) => {
    const nextStart = matches[idx + 1]?.index ?? withoutPreferred.length;
    const clause = withoutPreferred.slice(entry.end, nextStart).trim();
    const optional = /\b(?:OPTIONAL|DEFAULT)\b/i.test(clause);
    const typeSpec = clause
      .replace(/\bOPTIONAL\b/gi, "")
      .replace(/\bDEFAULT\s+(?:'(?:''|[^'])*'|[^\s,]+)/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    return {
      name: entry.name,
      direction,
      typeSpec,
      optional,
      passByValue: entry.passByValue,
    };
  });
}

export function parseMethodParameters(
  overview: ClassOverview | null | undefined,
  member: ClassMember | null | undefined,
): ParsedMethodParameter[] {
  if (!member) return [];
  const docParams = memberParameters(overview, member.name);
  const descriptions = new Map<string, string>();
  for (const param of docParams) {
    const key = param.name.trim().toUpperCase();
    if (key && !descriptions.has(key)) {
      descriptions.set(key, param.description);
    }
  }

  const cleaned = stripAbapComments(String(member.declaration ?? ""));
  const sectionPattern = /\b(IMPORTING|EXPORTING|CHANGING|RETURNING|RAISING|EXCEPTIONS)\b/gi;
  const sections: {
    readonly direction: MethodParameterDirection;
    readonly start: number;
    readonly bodyStart: number;
  }[] = [];
  for (const match of cleaned.matchAll(sectionPattern)) {
    const start = match.index ?? 0;
    sections.push({
      direction: match[1]!.toUpperCase() as MethodParameterDirection,
      start,
      bodyStart: start + match[0].length,
    });
  }

  const result: ParsedMethodParameter[] = [];
  const seen = new Set<string>();
  for (let idx = 0; idx < sections.length; idx += 1) {
    const current = sections[idx]!;
    const end = sections[idx + 1]?.start ?? cleaned.length;
    const parsed = parseSectionParameters(current.direction, cleaned.slice(current.bodyStart, end));
    for (const item of parsed) {
      const key = item.name.toUpperCase();
      seen.add(key);
      result.push({
        ...item,
        description: descriptions.get(key) ?? "",
      });
    }
  }

  for (const param of docParams) {
    const key = param.name.trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({
      name: param.name,
      direction: null,
      typeSpec: "",
      optional: false,
      passByValue: false,
      description: param.description,
    });
  }

  return result;
}

export function memberTypeSummary(member: ClassMember): string {
  const kind = String(member.kind ?? "").toUpperCase();
  const declaration = String(member.declaration ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (kind === "ALIAS") {
    const explicit = String(member.target ?? member.aliasFor ?? "").trim();
    if (explicit) return explicit;
    const match = /\bFOR\s+([^\s.]+)/i.exec(declaration);
    if (match?.[1]) return match[1].trim();
    return declaration || "-";
  }
  const explicitType = String(member.type ?? "").trim();
  if (explicitType) return explicitType;
  if (declaration) {
    const cleaned = declaration.replace(/\.$/, "").trim();
    const typeMatch = /\b(?:TYPE|LIKE)\s+(.+)$/i.exec(cleaned);
    if (typeMatch?.[1]) {
      return typeMatch[1]
        .replace(/\bREAD-ONLY\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
    }
    return cleaned;
  }
  return "-";
}

export function membersInDeclarationOrder(
  overview: ClassOverview | null | undefined,
): ClassMember[] {
  return [
    ...(overview?.methods ?? []).map((member) => ({ ...member, kind: "METHOD" })),
    ...(overview?.attributes ?? []).map((member) => ({ ...member, kind: "ATTRIBUTE" })),
    ...(overview?.types ?? []).map((member) => ({ ...member, kind: "TYPE" })),
    ...(overview?.events ?? []).map((member) => ({ ...member, kind: "EVENT" })),
    ...(overview?.aliases ?? []).map((member) => ({ ...member, kind: "ALIAS" })),
  ];
}

export function members(overview: ClassOverview | null | undefined): ClassMember[] {
  const list: ClassMember[] = [
    ...(overview?.methods ?? []).map((member) => ({ ...member, kind: "METHOD" })),
    ...(overview?.attributes ?? []).map((member) => ({ ...member, kind: "ATTRIBUTE" })),
    ...(overview?.events ?? []).map((member) => ({ ...member, kind: "EVENT" })),
    ...(overview?.types ?? []).map((member) => ({ ...member, kind: "TYPE" })),
    ...(overview?.aliases ?? []).map((member) => ({ ...member, kind: "ALIAS" })),
  ];
  return list.sort(
    (left, right) =>
      (exposureOrder[String(left.exposure ?? "")] ?? 9) -
        (exposureOrder[String(right.exposure ?? "")] ?? 9) ||
      String(left.name).localeCompare(String(right.name), "en"),
  );
}

export type ClassMemberModifier = "all" | "own" | "redefined" | "static" | "interface";
export type ClassMemberSort = "default" | "name-asc" | "name-desc" | "exposure";
export type ClassOverviewTabId =
  | "methods"
  | "attributes"
  | "types"
  | "events"
  | "aliases"
  | "relations"
  | "all";

export function defaultOverviewTab(counts: {
  readonly methods: number;
  readonly attributes: number;
  readonly types: number;
  readonly events: number;
  readonly aliases: number;
  readonly relations: number;
}): ClassOverviewTabId {
  if (counts.methods > 0) return "methods";
  if (counts.attributes > 0) return "attributes";
  if (counts.types > 0) return "types";
  if (counts.events > 0) return "events";
  if (counts.aliases > 0) return "aliases";
  if (counts.relations > 0) return "relations";
  return "methods";
}

export function filterMembers(
  memberList: readonly ClassMember[],
  {
    query = "",
    exposure = "all",
    kind = "all",
    modifier = "all",
    interfaceFilter = "",
    overview,
  }: {
    readonly query?: string | undefined;
    readonly exposure?: string | undefined;
    readonly kind?: string | undefined;
    readonly modifier?: ClassMemberModifier | undefined;
    readonly interfaceFilter?: string | undefined;
    readonly overview?: ClassOverview | null | undefined;
  } = {},
): ClassMember[] {
  const needle = String(query).trim().toLocaleLowerCase();
  const ifaceNeedle = String(interfaceFilter).trim().toUpperCase();
  return memberList.filter((member) => {
    if (exposure !== "all" && String(member.exposure ?? "").toUpperCase() !== exposure)
      return false;
    if (kind !== "all" && String(member.kind ?? "").toUpperCase() !== kind) return false;
    const flags = classMemberFlags(member);
    if (ifaceNeedle) {
      const memberIface = (flags.interfaceName ?? "").toUpperCase();
      const targetUpper = String(member.target ?? member.aliasFor ?? "").toUpperCase();
      const declUpper = String(member.declaration ?? "").toUpperCase();
      if (
        memberIface !== ifaceNeedle &&
        !targetUpper.startsWith(`${ifaceNeedle}~`) &&
        !declUpper.includes(`${ifaceNeedle}~`)
      ) {
        return false;
      }
    }
    if (modifier === "own" && !flags.isOwn) return false;
    if (modifier === "redefined" && !flags.isRedefined) return false;
    if (modifier === "static" && !flags.isStatic) return false;
    if (modifier === "interface" && !flags.isInterface) return false;
    if (!needle) return true;
    const baseHaystack = `${member.name} ${member.description ?? ""} ${member.declaration ?? ""} ${member.type ?? ""} ${member.target ?? ""} ${member.aliasFor ?? ""} ${flags.interfaceName ?? ""}`;
    if (baseHaystack.toLocaleLowerCase().includes(needle)) return true;
    if (overview && String(member.kind ?? "").toUpperCase() === "METHOD") {
      const params = memberParameters(overview, member.name);
      if (
        params.some((param) =>
          `${param.name} ${param.description}`.toLocaleLowerCase().includes(needle),
        )
      ) {
        return true;
      }
    }
    return false;
  });
}

export function sortMembers(
  memberList: readonly ClassMember[],
  sortBy: ClassMemberSort,
): ClassMember[] {
  if (sortBy === "default") return [...memberList];
  return [...memberList].sort((left, right) => {
    if (sortBy === "name-asc") {
      return String(left.name).localeCompare(String(right.name), "en");
    }
    if (sortBy === "name-desc") {
      return String(right.name).localeCompare(String(left.name), "en");
    }
    return (
      (exposureOrder[String(left.exposure ?? "").toUpperCase()] ?? 9) -
        (exposureOrder[String(right.exposure ?? "").toUpperCase()] ?? 9) ||
      String(left.name).localeCompare(String(right.name), "en")
    );
  });
}

export function canOpenMethodSource(
  objectType: string | null | undefined,
  member: ClassMember | null | undefined,
): boolean {
  return (
    member?.kind === "METHOD" && ["CLASS", "CLAS"].includes(String(objectType ?? "").toUpperCase())
  );
}

export function memberTitle(member: ClassMember | null | undefined): string {
  const exposure = String(member?.exposure ?? "").toLowerCase();
  const labels: Readonly<Record<string, string>> = {
    public: "Публичный",
    protected: "Защищённый",
    private: "Приватный",
  };
  return labels[exposure] ?? String(member?.exposure ?? "");
}

export function memberDeclaration(
  overview: ClassOverview | null | undefined,
  member: ClassMember,
): string {
  const declaration = String(member.declaration ?? "").trim();
  if (declaration) return declaration;
  const name = String(member.name ?? "");
  if (member.kind === "ATTRIBUTE") {
    return `DATA ${name.toLowerCase()} TYPE ${String(member.type ?? "abap_bool").toLowerCase()}.`;
  }
  if (member.kind === "TYPE") {
    return `TYPES ${name.toLowerCase()}${member.type ? ` TYPE ${String(member.type).toLowerCase()}` : ""}.`;
  }
  if (member.kind === "ALIAS") {
    const target = String(member.target ?? member.aliasFor ?? "").trim();
    return target
      ? `ALIASES ${name.toLowerCase()} FOR ${target.toLowerCase()}.`
      : `ALIASES ${name.toLowerCase()}.`;
  }
  if (member.kind === "EVENT") return `EVENTS ${name.toLowerCase()}.`;
  return `METHODS ${name.toLowerCase()}.`;
}

export interface SnippetLine {
  readonly number: number;
  readonly text: string;
  readonly highlight: boolean;
}

export function snippetLines(
  snippet:
    | {
        readonly snippetStartLine?: number | null;
        readonly snippet?: string | null;
        readonly lineNumber?: number | null;
      }
    | null
    | undefined,
  highlight?: number | null,
): SnippetLine[] {
  const start =
    Number.isSafeInteger(snippet?.snippetStartLine) && snippet?.snippetStartLine
      ? snippet.snippetStartLine
      : 1;
  const text = String(snippet?.snippet ?? "").replace(/\r\n?/g, "\n");
  const target = Number.isSafeInteger(highlight)
    ? (highlight ?? undefined)
    : (snippet?.lineNumber ?? undefined);
  return text.split("\n").map((line, index) => ({
    number: start + index,
    text: line,
    highlight: start + index === target,
  }));
}

export interface WhereUsedSnippet {
  readonly snippet?: string | null;
  readonly snippetStartLine?: number | null;
  readonly lineNumber?: number | null;
}

export interface WhereUsedHit {
  readonly objectType?: string | null;
  readonly objectName?: string | null;
  readonly name?: string | null;
  readonly include?: string | null;
  readonly evidenceStatus?: string | null;
  readonly sourceReadError?: string | null;
  readonly readError?: string | null;
  readonly sourceLineCount?: number | null;
  readonly snippets?: readonly WhereUsedSnippet[] | null;
}

export interface WhereUsedGroup {
  readonly key: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly include: string;
  readonly evidenceStatus: string | null;
  readonly sourceReadError: string | null;
  readonly sourceLineCount: number | null;
  readonly snippets: readonly WhereUsedSnippet[];
}

export function whereUsedGroups(
  result: { readonly hits?: readonly WhereUsedHit[] | null } | null | undefined,
): WhereUsedGroup[] {
  const hits = Array.isArray(result?.hits) ? result.hits : [];
  return hits.map((hit) => {
    const objectName = String(hit.objectName ?? "").trim();
    const include = String(hit.include ?? "").trim();
    const fallbackName = String(hit.name ?? "").trim();
    const resolvedName = objectName || include || fallbackName;
    return {
      key: [hit.objectType, resolvedName, include].join(":"),
      objectType: String(hit.objectType ?? ""),
      objectName: resolvedName,
      include,
      evidenceStatus: hit.evidenceStatus ?? null,
      sourceReadError: hit.sourceReadError ?? hit.readError ?? null,
      sourceLineCount: Number.isSafeInteger(hit.sourceLineCount)
        ? (hit.sourceLineCount ?? null)
        : null,
      snippets: Array.isArray(hit.snippets) ? hit.snippets : [],
    };
  });
}

export interface WhereUsedEntry extends WhereUsedGroup {
  readonly snippet: WhereUsedSnippet | null;
  readonly line: number | null;
}

export function whereUsedEntries(
  result: { readonly hits?: readonly WhereUsedHit[] | null } | null | undefined,
): WhereUsedEntry[] {
  const entries: WhereUsedEntry[] = [];
  for (const group of whereUsedGroups(result)) {
    if (group.snippets.length === 0) {
      entries.push({ ...group, snippet: null, line: null });
      continue;
    }
    for (const snippet of group.snippets) {
      entries.push({
        ...group,
        snippet,
        line: Number.isSafeInteger(snippet.lineNumber) ? (snippet.lineNumber ?? null) : null,
      });
    }
  }
  return entries;
}

export function assertionPair(
  text: string | null | undefined,
): { expected: string; received: string } | null {
  const value = String(text ?? "");
  const english =
    /Expected\s*[:=]\s*([^\n;]+?)\s*[,;]\s*(?:Actual|Received)\s*[:=]\s*([^\n;]+)/i.exec(value);
  const localized = /Ожидалось\s*[:=]?\s*([^;]+?)\s*[,;]\s*Получено\s*[:=]?\s*([^;]+)/i.exec(value);
  const match = english ?? localized;
  if (!match) return null;
  const expected = match[1]!.trim();
  const received = match[2]!.trim();
  return expected || received ? { expected, received } : null;
}

export interface FmDiagnosticsStat {
  readonly label: string;
  readonly value: string;
  readonly tone: "ok" | "warn" | "";
}

export interface FmDiagnostics {
  readonly active?: { readonly inactive?: boolean | null } | null;
  readonly lock?: {
    readonly unavailable?: boolean | null;
    readonly locked?: boolean | null;
    readonly owner?: string | null;
    readonly locks?: { readonly locked?: boolean | null; readonly owner?: string | null } | null;
  } | null;
  readonly buffer?: {
    readonly status?: string | null;
    readonly exists?: boolean | null;
    readonly deleted?: boolean | null;
    readonly savedAt?: string | null;
    readonly etag?: string | null;
  } | null;
  readonly inactive?: {
    readonly etag?: string | null;
    readonly unavailable?: boolean | null;
  } | null;
}

export function fmStats(diagnostics: FmDiagnostics | null | undefined): FmDiagnosticsStat[] {
  const active = diagnostics?.active;
  const lock = diagnostics?.lock;
  const buffer = diagnostics?.buffer;
  const version: FmDiagnosticsStat =
    active?.inactive === true
      ? { label: "Версия в SAP", value: "Черновик (INACTIVE)", tone: "warn" }
      : {
          label: "Версия в SAP",
          value: active ? "Активная" : "Нет данных",
          tone: active ? "ok" : "",
        };
  const locking: FmDiagnosticsStat =
    lock?.unavailable === true
      ? { label: "Блокировка SM12", value: "Нет данных", tone: "" }
      : lock?.locks?.locked === true || lock?.locked === true
        ? {
            label: "Блокировка SM12",
            value: lock?.locks?.owner ? `Занят: ${lock.locks.owner}` : "Занят",
            tone: "warn",
          }
        : { label: "Блокировка SM12", value: "Свободен", tone: "ok" };
  const savedAt = typeof buffer?.savedAt === "string" ? buffer.savedAt : "";
  const time = savedAt ? new Date(savedAt) : null;
  const bufferState: FmDiagnosticsStat =
    buffer?.status === "unavailable"
      ? { label: "Буфер SE37", value: "Недоступен", tone: "" }
      : buffer?.exists === true && buffer?.deleted !== true
        ? {
            label: "Буфер SE37",
            value: `Найден${time && Number.isFinite(time.getTime()) ? ` (${time.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })})` : ""}`,
            tone: "warn",
          }
        : { label: "Буфер SE37", value: "Пуст", tone: "" };
  return [version, locking, bufferState];
}

export function canRevert(diagnostics: FmDiagnostics | null | undefined): boolean {
  return (
    diagnostics?.active?.inactive === true &&
    diagnostics?.lock?.locks?.locked !== true &&
    typeof diagnostics?.inactive?.etag === "string" &&
    diagnostics.inactive.unavailable !== true
  );
}

export function canDeleteBuffer(diagnostics: FmDiagnostics | null | undefined): boolean {
  const buffer = diagnostics?.buffer;
  const lock = diagnostics?.lock;
  return (
    buffer?.status !== "unavailable" &&
    buffer?.exists === true &&
    buffer?.deleted !== true &&
    typeof buffer?.etag === "string" &&
    /^"[a-f0-9]{64}"$/i.test(buffer.etag) &&
    lock?.unavailable !== true &&
    lock?.locks?.locked !== true
  );
}

export const rowLimits = [50, 100, 200, 500] as const;

export interface TableField {
  readonly fieldname: string;
  readonly datatype?: string | null | undefined;
  readonly leng?: string | number | null | undefined;
  readonly domname?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly keyflag?: string | null | undefined;
  readonly rollname?: string | null | undefined;
}

export interface TableSnapshot {
  readonly mode?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly maxRows?: number | null | undefined;
  readonly tooLarge?: boolean | null | undefined;
  readonly definition?:
    | { readonly fields?: readonly TableField[] | null | undefined }
    | null
    | undefined;
  readonly data?:
    | {
        readonly fields?: readonly string[] | null | undefined;
        readonly rows?: readonly Readonly<Record<string, unknown>>[] | null | undefined;
      }
    | null
    | undefined;
}

const sapFieldName = /^(?:\/[A-Za-z0-9_]+\/)?[A-Za-z0-9_]{1,30}$/;
const normalizeColumn = (name: string): string => {
  const text = String(name);
  return sapFieldName.test(text) ? text.toUpperCase() : text;
};

export function definitionFields(snapshot: TableSnapshot | null | undefined): TableField[] {
  const fields = snapshot?.definition?.fields;
  return Array.isArray(fields)
    ? fields.filter((field) => typeof field?.fieldname === "string" && Boolean(field.fieldname))
    : [];
}

export function returnedFields(snapshot: TableSnapshot | null | undefined): TableField[] {
  const data = snapshot?.data;
  if (!data) return [];
  const firstRow = data.rows?.[0];
  const names =
    Array.isArray(data.fields) && data.fields.length > 0
      ? data.fields.map(normalizeColumn)
      : firstRow && typeof firstRow === "object"
        ? Object.keys(firstRow).map(normalizeColumn)
        : [];
  const known = new Map(
    definitionFields(snapshot).map((field) => [normalizeColumn(field.fieldname), field]),
  );
  return names.map(
    (name) =>
      known.get(name) ?? {
        fieldname: name,
        datatype: "",
        leng: "",
        domname: "",
        description: "",
      },
  );
}

export function keyFieldNames(snapshot: TableSnapshot | null | undefined): string[] {
  return definitionFields(snapshot)
    .filter((field) => field.keyflag === "X")
    .map((field) => normalizeColumn(field.fieldname));
}

export function initialColumns(snapshot: TableSnapshot | null | undefined): string[] {
  const dataFields = snapshot?.data?.fields;
  if (Array.isArray(dataFields) && dataFields.length > 0) return dataFields.map(normalizeColumn);
  const definition = definitionFields(snapshot).map((field) => normalizeColumn(field.fieldname));
  if (definition.length > 0) return definition.slice(0, 8);
  const row = snapshot?.data?.rows?.[0];
  return row && typeof row === "object" ? Object.keys(row) : [];
}

export function initialMode(snapshot: TableSnapshot | null | undefined): "data" | "struct" {
  return snapshot?.mode === "struct" || snapshot?.kind === "structure" ? "struct" : "data";
}

export function initialLimit(
  snapshot: TableSnapshot | null | undefined,
  preferredDefault = 100,
): number {
  const value = Number(snapshot?.maxRows);
  if (rowLimits.includes(value as (typeof rowLimits)[number])) return value;
  return rowLimits.includes(preferredDefault as (typeof rowLimits)[number])
    ? preferredDefault
    : 100;
}

export function filterTableRows(
  rows: readonly Readonly<Record<string, unknown>>[] | null | undefined,
  columns: readonly string[],
  query: string,
): Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(rows)) return [];
  const names = columns.map((name) => ({ name }));
  return rows.filter((row) => matchesRow(row, names, query));
}

export function structureFields(
  snapshot: TableSnapshot | null | undefined,
  query: string,
): TableField[] {
  const needle = normalizedQuery(query);
  const fields = definitionFields(snapshot);
  if (!needle) return fields;
  return fields.filter((field) =>
    `${field.fieldname} ${field.datatype ?? ""} ${field.domname ?? ""} ${field.description ?? ""}`
      .toLocaleLowerCase()
      .includes(needle),
  );
}

export function tooLargeHint(snapshot: TableSnapshot | null | undefined): boolean {
  return snapshot?.tooLarge === true;
}

export function queryFields(columns: readonly string[], keyFields: readonly string[]): string[] {
  const selected = [...new Set([...keyFields, ...columns])]
    .map((name) => String(name))
    .filter((name) => sapFieldName.test(name))
    .map((name) => name.toUpperCase());
  return selected.slice(0, 100);
}

export function describeKind(kind: string | null | undefined): string {
  const labels: Readonly<Record<string, string>> = {
    table: "Прозрачная таблица",
    view: "Ракурс",
    structure: "Структура",
  };
  return labels[String(kind ?? "")] ?? "Таблица SAP";
}

export const emptyCell = "-";

const numericTypes = /^(?:INT[1248]?|DEC|CURR|QUAN|FLTP|NUMC|PREC)$/i;
const dateTypes = /^(?:DATS|TIMS)$/i;

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return emptyCell;
  const text = String(value);
  if (text === "") return emptyCell;
  if (/^\s+$/.test(text)) return text.replace(/ /g, "\u00a0");
  return text;
}

export function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function csvText(
  columns: readonly (string | { readonly name: string })[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  const names = columns.map((column) => (typeof column === "string" ? column : column.name));
  const lines = [names.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(names.map((name) => csvCell(row[name])).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function abapValue(type: string | null | undefined, value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  const kind = String(type ?? "")
    .toUpperCase()
    .replace(/\(.*$/, "");
  if (!text) return "''";
  if (numericTypes.test(kind) && /^-?\d+(?:[.,]\d+)?$/.test(text)) return text.replace(",", ".");
  if (dateTypes.test(kind) && /^\d{8}$/.test(text)) {
    return kind === "TIMS"
      ? `'${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4, 6)}'`
      : `'${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}'`;
  }
  return `'${text.replaceAll("'", "''")}'`;
}

export function abapRowValue(
  fields: readonly TableField[],
  row: Readonly<Record<string, unknown>> | null | undefined,
): string {
  const parts = fields.map(
    (field) => `${field.fieldname} = ${abapValue(field.datatype, row?.[field.fieldname])}`,
  );
  return `VALUE #( ${parts.join(" ")} )`;
}

export function normalizedQuery(text: string | null | undefined): string {
  return String(text ?? "")
    .trim()
    .toLocaleLowerCase();
}

export function matchesRow(
  row: Readonly<Record<string, unknown>> | null | undefined,
  columns: readonly (string | { readonly name: string })[],
  query: string,
): boolean {
  const needle = normalizedQuery(query);
  if (!needle) return true;
  return columns.some((column) => {
    const name = typeof column === "string" ? column : column.name;
    return String(row?.[name] ?? "")
      .toLocaleLowerCase()
      .includes(needle);
  });
}

export function compareValues(left: unknown, right: unknown): number {
  const first = left === null || left === undefined ? "" : String(left);
  const second = right === null || right === undefined ? "" : String(right);
  const numeric = /^-?\d+(?:[.,]\d+)?$/;
  if (numeric.test(first) && numeric.test(second)) {
    return Number(first.replace(",", ".")) - Number(second.replace(",", "."));
  }
  return first.localeCompare(second, "ru", { numeric: true, sensitivity: "base" });
}

export function sortRows<T extends Readonly<Record<string, unknown>>>(
  rows: readonly T[],
  column: string,
  direction = 1,
): T[] {
  return [...rows].sort((left, right) => compareValues(left[column], right[column]) * direction);
}

export function typedField(field: TableField | null | undefined): string {
  const type = String(field?.datatype ?? "").toUpperCase();
  const length = String(field?.leng ?? "").replace(/^0+/, "");
  return length ? `${type}(${length})` : type;
}

export function escapeHtml(text: string | null | undefined): string {
  return String(text ?? "").replace(/[&<>"']/g, (character) => {
    const entities: Readonly<Record<string, string>> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

export interface AbapUnitAssertion {
  readonly kind?: string | undefined;
  readonly message?: string | undefined;
  readonly expected?: unknown;
  readonly actual?: unknown;
  readonly line?: number | undefined;
  readonly lineNumber?: number | undefined;
}

export interface AbapUnitTest {
  readonly name: string;
  readonly status?: string | undefined;
  readonly message?: string | undefined;
  readonly className?: string | undefined;
  readonly method?: string | undefined;
  readonly include?: string | undefined;
  readonly line?: number | undefined;
  readonly lineNumber?: number | undefined;
  readonly assertions?: readonly AbapUnitAssertion[] | undefined;
}

export interface AbapUnitResult {
  readonly passed?: boolean | null | undefined;
  readonly testsFound?: boolean | null | undefined;
  readonly failureCount?: number | null | undefined;
  readonly tests?: readonly AbapUnitTest[] | undefined;
}

export interface WhereUsedResult {
  readonly hits: readonly WhereUsedHit[];
}

export interface DiffSnapshotPayload extends DiffDocumentMetadata {
  readonly rawText: string;
  readonly state?: "confirmed" | "stale" | "unknown" | string | undefined;
  readonly viewKind?: "diff" | undefined;
  readonly viewId?: string | undefined;
  readonly contentBytes?: number | undefined;
  readonly contentDigest?: string | undefined;
}

export interface InspectorViewDocument {
  readonly viewKind: "class" | "whereUsed" | "unit" | "fm";
  readonly kind?: "class" | "whereUsed" | "unit" | "fm" | undefined;
  readonly viewId?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly functionName?: string | undefined;
  readonly initialMethod?: string | undefined;
  readonly highlightLine?: number | undefined;
  readonly scrollTop?: number | undefined;
  readonly runMode?: "A" | "S" | "D" | "C" | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly profileLabel?: string | undefined;
  readonly overview?: ClassOverview | undefined;
  readonly whereUsed?: WhereUsedResult | undefined;
  readonly unit?: AbapUnitResult | undefined;
  readonly diagnostics?: FmDiagnostics | undefined;
  readonly fm?: FmDiagnostics | undefined;
}

export interface TableViewDocument extends TableSnapshot {
  readonly viewKind?: "table" | undefined;
  readonly viewId?: string | undefined;
  readonly tableName: string;
  readonly table?: string | undefined;
  readonly where?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly profileLabel?: string | undefined;
}

export function normalizeUnitObjectType(type: string | null | undefined): string {
  const upper = String(type ?? "")
    .trim()
    .toUpperCase();
  if (upper === "CLAS") return "CLASS";
  if (upper === "PROG") return "REPORT";
  return upper || "CLASS";
}

export function normalizeInspectorDocument(
  raw: Partial<InspectorViewDocument> & {
    readonly kind?: "class" | "whereUsed" | "unit" | "fm" | undefined;
    readonly fm?: FmDiagnostics | undefined;
  },
  fallbackViewId?: string | undefined,
): InspectorViewDocument {
  const viewKind = raw.viewKind ?? raw.kind ?? "class";
  const diagnostics = raw.diagnostics ?? raw.fm;
  const viewId = raw.viewId ?? fallbackViewId;
  const functionName = raw.functionName ?? (viewKind === "fm" ? raw.objectName : undefined);
  return {
    ...raw,
    viewKind,
    ...(viewId ? { viewId } : {}),
    ...(functionName ? { functionName } : {}),
    ...(diagnostics ? { diagnostics } : {}),
  };
}

export function normalizeTableDocument(
  raw: Partial<TableViewDocument> & { readonly table?: string | undefined },
  fallbackViewId?: string | undefined,
): TableViewDocument {
  const viewId = raw.viewId ?? fallbackViewId;
  return {
    ...raw,
    tableName: raw.tableName ?? raw.table ?? "",
    ...(viewId ? { viewId } : {}),
  };
}

const VALID_DDIC_KINDS: ReadonlySet<string> = new Set<SapDdicKind>([
  "TTYP",
  "TABL",
  "STRU",
  "DTEL",
  "DOMA",
]);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const truncated = Math.trunc(value);
  return truncated >= 0 ? truncated : undefined;
}

function normalizeDdicLinkTarget(raw: unknown): SapDdicLinkTarget | undefined {
  if (!isRecord(raw)) return undefined;
  const type = cleanOptionalString(raw.type)?.toUpperCase();
  const name = cleanOptionalString(raw.name)?.toUpperCase();
  if (!type || !name) return undefined;
  return { type, name };
}

function normalizeDdicKeyField(raw: unknown): SapDdicKeyFieldInfo | null {
  if (!isRecord(raw)) return null;
  const fieldName = cleanOptionalString(raw.fieldName);
  if (!fieldName) return null;
  const dataElement = cleanOptionalString(raw.dataElement);
  const dataType = cleanOptionalString(raw.dataType);
  const length = cleanNonNegativeInt(raw.length);
  const decimals = cleanNonNegativeInt(raw.decimals);
  const description = cleanOptionalString(raw.description);
  return {
    fieldName,
    ...(dataElement !== undefined ? { dataElement } : {}),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

function normalizeDdicTableType(raw: unknown): SapDdicTableTypeInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const accessMode = cleanOptionalString(raw.accessMode);
  const rowType = cleanOptionalString(raw.rowType);
  const rowKind = cleanOptionalString(raw.rowKind);
  const rowTarget = normalizeDdicLinkTarget(raw.rowTarget);
  const dataType = cleanOptionalString(raw.dataType);
  const length = cleanNonNegativeInt(raw.length);
  const decimals = cleanNonNegativeInt(raw.decimals);
  const keyDef = cleanOptionalString(raw.keyDef);
  const keyKind = cleanOptionalString(raw.keyKind);
  const keyFields = Array.isArray(raw.keyFields)
    ? raw.keyFields
        .map(normalizeDdicKeyField)
        .filter((item): item is SapDdicKeyFieldInfo => item !== null)
    : [];
  return {
    ...(accessMode !== undefined ? { accessMode } : {}),
    ...(rowType !== undefined ? { rowType } : {}),
    ...(rowKind !== undefined ? { rowKind } : {}),
    ...(rowTarget !== undefined ? { rowTarget } : {}),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(keyDef !== undefined ? { keyDef } : {}),
    ...(keyKind !== undefined ? { keyKind } : {}),
    keyFields,
  };
}

function normalizeDdicComponent(raw: unknown): SapDdicComponent | null {
  if (!isRecord(raw)) return null;
  const name = cleanOptionalString(raw.name);
  if (!name) return null;
  const kind = cleanOptionalString(raw.kind);
  const dataElement = cleanOptionalString(raw.dataElement);
  const typeTarget = normalizeDdicLinkTarget(raw.typeTarget);
  const domainName = cleanOptionalString(raw.domainName);
  const dataType = cleanOptionalString(raw.dataType);
  const length = cleanNonNegativeInt(raw.length);
  const decimals = cleanNonNegativeInt(raw.decimals);
  const description = cleanOptionalString(raw.description);
  return {
    name,
    isKey: raw.isKey === true,
    isInclude: raw.isInclude === true,
    ...(kind !== undefined ? { kind } : {}),
    ...(dataElement !== undefined ? { dataElement } : {}),
    ...(typeTarget !== undefined ? { typeTarget } : {}),
    ...(domainName !== undefined ? { domainName } : {}),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

function normalizeDdicFieldLabel(raw: unknown): SapDdicFieldLabel | null {
  if (!isRecord(raw)) return null;
  const kind = cleanOptionalString(raw.kind);
  const text = cleanOptionalString(raw.text);
  if (!kind || !text) return null;
  const length = cleanNonNegativeInt(raw.length);
  return {
    kind,
    ...(length !== undefined ? { length } : {}),
    text,
  };
}

function normalizeDdicDataElement(raw: unknown): SapDdicDataElementInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const domainName = cleanOptionalString(raw.domainName);
  const dataType = cleanOptionalString(raw.dataType);
  const length = cleanNonNegativeInt(raw.length);
  const decimals = cleanNonNegativeInt(raw.decimals);
  const outputLength = cleanNonNegativeInt(raw.outputLength);
  const searchHelp = cleanOptionalString(raw.searchHelp);
  const memoryId = cleanOptionalString(raw.memoryId);
  const refKind = cleanOptionalString(raw.refKind);
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .map(normalizeDdicFieldLabel)
        .filter((item): item is SapDdicFieldLabel => item !== null)
    : [];
  return {
    ...(domainName !== undefined ? { domainName } : {}),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(outputLength !== undefined ? { outputLength } : {}),
    ...(searchHelp !== undefined ? { searchHelp } : {}),
    ...(memoryId !== undefined ? { memoryId } : {}),
    ...(refKind !== undefined ? { refKind } : {}),
    labels,
  };
}

function normalizeDdicFixedValue(raw: unknown): SapDdicFixedValue | null {
  if (!isRecord(raw)) return null;
  const low = typeof raw.low === "string" ? raw.low.trim() : "";
  const high = cleanOptionalString(raw.high);
  const description = cleanOptionalString(raw.description);
  if (!low && !high && !description) return null;
  return {
    low,
    ...(high !== undefined ? { high } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

function normalizeDdicDomain(raw: unknown): SapDdicDomainInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const dataType = cleanOptionalString(raw.dataType);
  const length = cleanNonNegativeInt(raw.length);
  const decimals = cleanNonNegativeInt(raw.decimals);
  const outputLength = cleanNonNegativeInt(raw.outputLength);
  const conversionExit = cleanOptionalString(raw.conversionExit);
  const valueTable = cleanOptionalString(raw.valueTable);
  const fixedValues = Array.isArray(raw.fixedValues)
    ? raw.fixedValues
        .map(normalizeDdicFixedValue)
        .filter((item): item is SapDdicFixedValue => item !== null)
    : [];
  return {
    ...(dataType !== undefined ? { dataType } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(decimals !== undefined ? { decimals } : {}),
    ...(outputLength !== undefined ? { outputLength } : {}),
    lowercase: raw.lowercase === true,
    signFlag: raw.signFlag === true,
    ...(conversionExit !== undefined ? { conversionExit } : {}),
    ...(valueTable !== undefined ? { valueTable } : {}),
    fixedValues,
  };
}

export function normalizeDdicDefinition(raw: unknown): SapDdicDefinition | undefined {
  if (!isRecord(raw)) return undefined;
  const rawKind = cleanOptionalString(raw.kind)?.toUpperCase();
  if (!rawKind || !VALID_DDIC_KINDS.has(rawKind)) return undefined;
  const kind = rawKind as SapDdicKind;
  const active = typeof raw.active === "boolean" ? raw.active : undefined;
  const tabClass = cleanOptionalString(raw.tabClass);
  const deliveryClass = cleanOptionalString(raw.deliveryClass);
  const enhancementCategory = cleanOptionalString(raw.enhancementCategory);
  const tableType = normalizeDdicTableType(raw.tableType);
  const components = Array.isArray(raw.components)
    ? raw.components
        .map(normalizeDdicComponent)
        .filter((item): item is SapDdicComponent => item !== null)
    : undefined;
  const dataElement = normalizeDdicDataElement(raw.dataElement);
  const domain = normalizeDdicDomain(raw.domain);
  return {
    kind,
    ...(active !== undefined ? { active } : {}),
    ...(tabClass !== undefined ? { tabClass } : {}),
    ...(deliveryClass !== undefined ? { deliveryClass } : {}),
    ...(enhancementCategory !== undefined ? { enhancementCategory } : {}),
    ...(tableType !== undefined ? { tableType } : {}),
    ...(components !== undefined ? { components } : {}),
    ...(dataElement !== undefined ? { dataElement } : {}),
    ...(domain !== undefined ? { domain } : {}),
  };
}

export function normalizeSapObjectDetails(raw: SapObjectDetails): SapObjectDetails {
  const attributes = Array.isArray(raw.attributes)
    ? raw.attributes.map((item) => ({
        label: typeof item.label === "string" ? item.label.trim() : "",
        value: typeof item.value === "string" ? item.value.trim() : "",
      }))
    : [];
  const sections = Array.isArray(raw.sections)
    ? raw.sections.map((section) => {
        const entries = Array.isArray(section.entries)
          ? section.entries.map((entry: SapObjectDetailsEntry) => ({
              name: typeof entry.name === "string" ? entry.name.trim() : "",
              detail: typeof entry.detail === "string" ? entry.detail.trim() : "",
              description: typeof entry.description === "string" ? entry.description.trim() : "",
            }))
          : [];
        return {
          title: typeof section.title === "string" ? section.title.trim() : "",
          entries,
          total: cleanNonNegativeInt(section.total) ?? entries.length,
        };
      })
    : [];
  const ddic = normalizeDdicDefinition(raw.ddic);
  const packageName = cleanOptionalString(raw.packageName);
  const description = cleanOptionalString(raw.description);
  const language = cleanOptionalString(raw.language);
  return {
    type: typeof raw.type === "string" ? raw.type.trim() : "",
    name: typeof raw.name === "string" ? raw.name.trim() : "",
    ...(packageName !== undefined ? { packageName } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(language !== undefined ? { language } : {}),
    attributes,
    sections,
    ...(ddic !== undefined ? { ddic } : {}),
  };
}

export type SapEnvironment = "DEV" | "DEV_DATA" | "TEST" | "PRD";

export type SapEnvDisplayLabel = "DEV" | "DEV-D" | "TEST" | "PRD";

export function formatEnvLabel(env: SapEnvironment): SapEnvDisplayLabel {
  return env === "DEV_DATA" ? "DEV-D" : env;
}

export function formatEnvFullLabel(env: SapEnvironment): string {
  return env === "DEV_DATA" ? DEV_DATA_TOOLTIP : formatEnvLabel(env);
}

export function defaultEnvCapabilities(env: SapEnvironment): SapEnvCapabilities {
  if (env === "PRD") {
    return {
      st22Dumps: true,
      stmsStatus: true,
      se16Read: false,
      readSource: false,
    };
  }
  if (env === "DEV_DATA") {
    return {
      st22Dumps: true,
      stmsStatus: false,
      se16Read: true,
      readSource: true,
    };
  }
  return {
    st22Dumps: true,
    stmsStatus: true,
    se16Read: true,
    readSource: true,
  };
}

export function defaultEnvAccessMode(env: SapEnvironment): SapLandscapeAccessMode {
  if (env === "DEV") return "read-write";
  if (env === "DEV_DATA" || env === "TEST") return "read-only";
  return "restricted";
}

export function resolveProfileEnvironment(
  profile:
    | Pick<SettingsProfile, "system" | "client" | "baseUrl" | "credentialMode" | "environments">
    | Pick<Profile, "system" | "client" | "baseUrl" | "environments">
    | null
    | undefined,
  env: SapEnvironment,
): PublicLandscapeEnvironment | null {
  if (!profile) return null;
  const configured = profile.environments?.[env];
  if (configured) return configured;
  if (env === "DEV") {
    return {
      env: "DEV",
      system: profile.system,
      client: profile.client,
      baseUrl: profile.baseUrl ?? "",
      enabled: true,
      accessMode: "read-write",
      writable: true,
      credentialMode:
        "credentialMode" in profile && profile.credentialMode ? profile.credentialMode : "stored",
      capabilities: defaultEnvCapabilities("DEV"),
    };
  }
  return null;
}

export function formatSapLandscapeError(
  cause: unknown,
  env?: SapEnvironment | undefined,
  fallback = "Не удалось выполнить запрос к контуру SAP.",
): string {
  const envLabel = env ? formatEnvLabel(env) : "выбранный контур";
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? String((cause as { readonly code?: unknown }).code ?? "")
      : "";
  const message = cause instanceof Error && cause.message ? cause.message : "";
  if (code === "LANDSCAPE_CAPABILITY_DENIED" || /LANDSCAPE_CAPABILITY_DENIED/i.test(message)) {
    return `Операция в контуре ${envLabel} отключена в настройках ландшафта.`;
  }
  if (code === "LANDSCAPE_ENV_NOT_CONFIGURED" || /LANDSCAPE_ENV_NOT_CONFIGURED/i.test(message)) {
    return `Контур ${envLabel} не настроен в профиле ландшафта.`;
  }
  if (code === "LANDSCAPE_ENV_UNKNOWN" || /LANDSCAPE_ENV_UNKNOWN/i.test(message)) {
    return "Контур SAP не определён. Проверьте настройки профиля ландшафта.";
  }
  if (code === "LANDSCAPE_WRITE_FORBIDDEN" || /LANDSCAPE_WRITE_FORBIDDEN/i.test(message)) {
    return `Запись в контур ${envLabel} заблокирована на сервере.`;
  }
  return message || fallback;
}

export function normalizeSapEnvironment(value: unknown): SapEnvironment {
  if (typeof value !== "string") return "DEV";
  const upper = value.trim().toUpperCase();
  if (
    upper === "DEV_DATA" ||
    upper === "DEV-DATA" ||
    upper === "DEV-D" ||
    upper === "DEV_D" ||
    upper === "DEVDATA"
  ) {
    return "DEV_DATA";
  }
  if (upper === "PRD" || upper === "PROD") return "PRD";
  if (upper === "TEST" || upper === "QAS") return "TEST";
  return "DEV";
}

export function normalizeSapEnvironmentTone(value: unknown): "dev" | "test" | "prd" {
  if (typeof value !== "string") return "dev";
  const lower = value.trim().toLowerCase();
  if (lower === "prd" || lower === "prod") return "prd";
  if (lower === "test" || lower === "qas") return "test";
  return "dev";
}

export function normalizeDiffEnvironmentTone(value: unknown): "dev" | "test" | "prd" | "neutral" {
  if (typeof value !== "string") return "neutral";
  const lower = value.trim().toLowerCase();
  if (lower === "" || lower === "neutral") return "neutral";
  return normalizeSapEnvironmentTone(lower);
}

export type EnvPolicyDecision = "allow" | "confirm" | "deny";

export type EnvPolicyCategory = "read" | "dryRun" | "local" | "write" | "cts" | "destructive";

export interface EnvPolicyRuleSet {
  readonly read: EnvPolicyDecision;
  readonly dryRun: EnvPolicyDecision;
  readonly local: EnvPolicyDecision;
  readonly write: EnvPolicyDecision;
  readonly cts: EnvPolicyDecision;
  readonly destructive: EnvPolicyDecision;
  readonly operations: Readonly<Record<string, EnvPolicyDecision>>;
}

export interface EnvPolicyConfig {
  readonly schemaVersion: 1;
  readonly environments: Readonly<Partial<Record<SapEnvironment, EnvPolicyRuleSet>>>;
}

export interface PendingPolicyRelaxation {
  readonly id: string;
  readonly env: SapEnvironment;
  readonly scope: "category" | "operation";
  readonly key: string;
  readonly from: EnvPolicyDecision;
  readonly to: EnvPolicyDecision;
  readonly candidateDigest: string;
  readonly sourcePath: string;
  readonly detectedAt: string;
}

export interface EnvPolicyStatus {
  readonly workspaceId: string;
  readonly env: SapResolvedEnvironment;
  readonly effectivePolicy: EnvPolicyConfig;
  readonly sourcePath: string;
  readonly localFilePresent: boolean;
  readonly fileDigest?: string | null | undefined;
  readonly parseError?: string | null | undefined;
  readonly pendingRelaxations: readonly PendingPolicyRelaxation[];
  readonly approvedRelaxationCount: number;
}

export type AuditEventKind =
  | "read"
  | "preflight"
  | "dry_run"
  | "propose"
  | "confirm"
  | "dismiss"
  | "publish"
  | "cts"
  | "policy";

export type AuditEventOutcome =
  | "ok"
  | "denied"
  | "error"
  | "confirmed"
  | "dismissed"
  | "pending"
  | "unknown"
  | "partial_stopped"
  | "failed_preflight"
  | "dry_run";

export interface AuditTargetRef {
  readonly type?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly method?: string | null | undefined;
  readonly packageName?: string | null | undefined;
  readonly transport?: string | null | undefined;
}

export interface AuditCtsReceipt {
  readonly transport?: string | null | undefined;
  readonly task?: string | null | undefined;
  readonly operationId?: string | null | undefined;
  readonly sourceState?: string | null | undefined;
  readonly status?: string | null | undefined;
}

export interface AuditEvent {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly timestamp: string;
  readonly actor: "agent" | "user" | "system";
  readonly kind: AuditEventKind;
  readonly threadId: string | null;
  readonly worktreeId: string | null;
  readonly profileId: string | null;
  readonly system: string | null;
  readonly client: string | null;
  readonly env: SapEnvironment | null;
  readonly tool: string | null;
  readonly operation: string | null;
  readonly target: AuditTargetRef | null;
  readonly proposalId: string | null;
  readonly ctsReceipt: AuditCtsReceipt | null;
  readonly decision: EnvPolicyDecision;
  readonly outcome: AuditEventOutcome;
  readonly durationMs: number;
  readonly dryRun?: boolean | undefined;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined;
}

export interface AuditQueryResult {
  readonly schemaVersion: 1;
  readonly events: readonly AuditEvent[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly facets?:
    | {
        readonly threads: readonly string[];
        readonly tools: readonly string[];
        readonly operations: readonly string[];
      }
    | undefined;
}

export interface DryRunPreviewResult {
  readonly dryRun: true;
  readonly name: string;
  readonly env: SapEnvironment;
  readonly policyDecision: EnvPolicyDecision;
  readonly canPropose: boolean;
  readonly summary: JsonValue;
  readonly target: AuditTargetRef | null;
  readonly transport: string | null;
  readonly argsDigest: string;
  readonly preflightDigest: string;
  readonly diffStats?: DiffStats | undefined;
  readonly preview: JsonValue;
  readonly warnings: readonly string[];
  readonly destructiveWarning?: string | undefined;
  readonly checkedAt: string;
}
