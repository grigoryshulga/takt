// oxlint-disable effecttsgo/global-date -- SAP ADE UI computes relative timestamps in the browser renderer, outside Effect.
import type * as CorePorts from "@sap-ade/core/ports";
import type {
  BranchOverlapSeverity,
  RecoveryDiffItem,
  RecoveryStepVerdict,
  RecoveryVerdict,
  SapEnvCapabilities,
  SapEnvironment,
  SapLandscapeAccessMode,
  SapResolvedEnvironment,
} from "@sap-ade/core/ports";
import type {
  BugReportingConfig,
  SapAtcGateAction,
  SapAtcGateMode,
  SapAtcGateThreshold,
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

export type {
  BranchOverlapReason,
  BranchOverlapSeverity,
  BranchOverlapTransition,
  RecoveryDiffItem,
  RecoveryStepVerdict,
  RecoveryVerdict,
  SapEnvCapabilities,
  SapEnvironment,
  SapLandscapeAccessMode,
  SapLandscapeCapabilityKey,
  SapLandscapeErrorCode,
  SapResolvedEnvironment,
} from "@sap-ade/core/ports";
export type BranchOverlapOwnerMetadata = {
  readonly [K in keyof CorePorts.BranchOverlapOwnerMetadata]?:
    | CorePorts.BranchOverlapOwnerMetadata[K]
    | undefined;
};
export type PublicLandscapeEnvironment = Omit<
  CorePorts.PublicLandscapeEnvironment,
  "userFile" | "passwordFile" | "verification"
> & {
  readonly user?: string | undefined;
  readonly hasStoredPassword?: boolean | undefined;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
  readonly verification?: "legacy" | "verified" | "unverified" | string | undefined;
};
export type PlanState =
  | "pending"
  | "submitted"
  | "confirmed"
  | "unknown"
  | "dismissed"
  | "partial_stopped"
  | "failed_preflight";
export type {
  BugReportCheckGlabStatus,
  BugReportComponent,
  BugReportDraft,
  BugReportErrorCode,
  BugReportMetadata,
  BugReportRecord,
  BugReportSeverity,
  BugReportStatus,
  BugReportingConfig,
  BugReportingMode,
  SapAtcGateAction,
  SapAtcGateMode,
  SapAtcGateThreshold,
  SapBugReportCheckGlabParams,
  SapBugReportCheckGlabResult,
  SapBugReportConfirmParams,
  SapBugReportConfirmResult,
  SapBugReportEvent,
  SapBugReportInput,
  SapBugReportListResult,
  SapBugReportRejectParams,
  SapBugReportRejectResult,
  SapBugReportResult,
} from "./sapRpcTypes";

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
  readonly transportCreation?:
    | {
        readonly text: string;
        readonly number?: string | undefined;
        readonly requestId?: string | undefined;
      }
    | undefined;
  readonly agentRequests?:
    | readonly (
        | {
            readonly id: string;
            readonly kind: "transport";
            readonly state: "pending";
            readonly text: string;
            readonly packageName: string;
          }
        | AgentReview
      )[]
    | undefined;
}
export interface AttachableWorktree {
  readonly workspaceId: string;
  readonly name: string;
  readonly branch: string;
}
export interface AvailableProfile extends Profile {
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
export const normalizeWorktreeTab = (tab: MainTab | string | null | undefined): SapPanelTab =>
  tab === "transports" ? "transports" : "objects";
export interface ExportPlan {
  readonly id: string;
  readonly total: number;
  readonly unsupported: number;
}
export type SapCheckoutWarning =
  | string
  | {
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
    };
const trimS = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export function formatSapWarning(w: unknown): string {
  if (typeof w === "string") return w.trim();
  if (!isRec(w)) return "";
  const [msg, code] = [trimS(w.message), trimS(w.code)];
  const lock = isRec(w.lock) ? w.lock : undefined;
  const [tr, owner] = [trimS(lock?.trkorr), trimS(lock?.owner)];
  const detail = [tr, owner].filter(Boolean).join(", ");
  if (msg) return tr && !msg.toUpperCase().includes(tr.toUpperCase()) ? `${msg} (${detail})` : msg;
  return code && detail ? `${code} (${detail})` : code || detail;
}
export const normalizeSapWarnings = (warnings: unknown): string[] =>
  Array.isArray(warnings) ? warnings.map(formatSapWarning).filter(Boolean) : [];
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
export type Checkout =
  | {
      readonly status: "ready";
      readonly created: boolean;
      readonly baseline: Baseline;
      readonly warnings: readonly SapCheckoutWarning[];
    }
  | {
      readonly status: "blocked";
      readonly message: string;
      readonly diffOpenError?: string | undefined;
      readonly warnings: readonly SapCheckoutWarning[];
    };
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
  | {
      readonly kind: "status";
      readonly area: "attachment" | "transports" | "object";
      readonly label: string;
    };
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
const PRD_RE = /(^|[-_\s])(prd|prod|production)([-_\s]|$)/i;
const TEST_RE = /(^|[-_\s])(qas|qa|test|preprod|stg)([-_\s]|$)/i;
const DEV_DATA_RE = /(^|[-_\s/])(dev[-_\s]?data|dev[-_\s]d)([-_\s/]|$)/i;
const DEV_RE = /(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i;
export const DEV_DATA_TOOLTIP = "DEV Данные (только чтение)";
export const isDevDataTarget = (p: TargetProfile): boolean =>
  p.env === "DEV_DATA" || DEV_DATA_RE.test(`${p.system} ${p.label ?? ""}`);
const stripClient = (raw: string): string =>
  raw
    .trim()
    .replace(/\s*\/\s*\d{3}\b/g, "")
    .replace(/\s*\(\s*\d{3}\s*\)/g, "")
    .replace(/(?:\s+\d{3})(?=\s|$)/g, "")
    .replace(/\s*\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
function normSystem(system: string): string {
  const c = stripClient(system);
  if (!c) return "";
  if (DEV_DATA_RE.test(c)) return "DEV-D";
  if (PRD_RE.test(c)) return "PRD";
  if (TEST_RE.test(c)) return "TEST";
  return DEV_RE.test(c) ? "DEV" : c;
}
function normDisplay(raw: string): string {
  const c = stripClient(raw);
  if (!c) return "";
  const u = c.toUpperCase();
  if (/^DEV[-_ ]?(?:DATA|D)$/.test(u)) return "DEV-D";
  if (u === "QAS") return "TEST";
  if (u === "PROD" || u === "PRD") return "PRD";
  return c.replace(/\bQAS\b/gi, "TEST").replace(/\bPROD\b/gi, "PRD");
}
export const targetTone = (s: string): TargetTone =>
  DEV_DATA_RE.test(s) || DEV_RE.test(s)
    ? "success"
    : PRD_RE.test(s)
      ? "danger"
      : TEST_RE.test(s)
        ? "warning"
        : "neutral";
export const targetLabel = (p: TargetProfile): string =>
  isDevDataTarget(p) ? "DEV-D" : (p.label ? normDisplay(p.label) : "") || normSystem(p.system);
export function targetTitle(p: TargetProfile): string {
  if (isDevDataTarget(p)) return DEV_DATA_TOOLTIP;
  const [label, sys] = [targetLabel(p), normSystem(p.system)];
  return !sys || label.toLocaleLowerCase() === sys.toLocaleLowerCase()
    ? label
    : `${label} · ${sys}`;
}
export const formatTarget = (p: TargetProfile): string => targetTitle(p);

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
  readonly state:
    | "pending"
    | "submitted"
    | "confirmed"
    | "failed_preflight"
    | "unknown"
    | "unattempted";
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
export const isAgentTerminalProposal = (
  p:
    | {
        readonly supersededBy?: string | null | undefined;
        readonly withdrawnByAgent?: boolean | null | undefined;
        readonly dismissedBy?: string | null | undefined;
      }
    | null
    | undefined,
): boolean =>
  Boolean(
    p &&
    (p.supersededBy?.trim() ||
      p.withdrawnByAgent === true ||
      p.dismissedBy?.trim().toLowerCase() === "agent"),
  );

const LIFECYCLE_KEYS: readonly (keyof ProposalLifecycleFields)[] = [
  "displayNumber",
  "displayRef",
  "supersedes",
  "supersedesRef",
  "supersededBy",
  "supersededByRef",
  "dismissedBy",
  "withdrawnByAgent",
  "withdrawnAt",
  "withdrawReason",
  "updateNote",
  "body",
  "updatedAt",
];
export function pickProposalLifecycleFields(
  src: ProposalLifecycleFields | null | undefined,
): ProposalLifecycleFields {
  if (!src) return {};
  const out: Record<string, unknown> = {};
  for (const k of LIFECYCLE_KEYS) if (src[k] !== undefined) out[k] = src[k];
  return out as ProposalLifecycleFields;
}
type PlanScope = {
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
};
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
  readonly scope: PlanScope;
  readonly summary: JsonValue;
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
const OP_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  `sap_connection_info=Сведения о маршруте SAP
sap_list_transports=Список запросов
sap_get_transport=Состав запроса
sap_workbench_tasks=Задачи Workbench
sap_search_classes=Поиск классов
sap_search_objects=Поиск объектов
sap_repository_children=Содержимое пакета или группы функций
sap_read_source=Чтение исходного кода
sap_list_object_history=История версий объекта
sap_read_history_source=Исходный код исторической версии
sap_object_status=Блокировки и статус CTS
sap_check_source=Проверка синтаксиса
sap_bridge_status=Статус шлюза SAP
sap_preview_write=Предпросмотр записи исходного кода
sap_write_source=Запись исходного кода
sap_read_ddic=Чтение определения DDIC
sap_read_message_class=Чтение класса сообщений
sap_preview_ddic=Предпросмотр изменения DDIC
sap_write_ddic=Запись определения DDIC
sap_read_class_part=Чтение части пула класса
sap_preview_class_blocks=Предпросмотр изменений в классе
sap_write_class_blocks=Запись блоков класса
sap_create_transport=Создание запроса
sap_create_transport_task=Создание задачи разработки в запросе
sap_update_transport_description=Изменение описания запроса
sap_read_package=Чтение пакета
sap_create_package=Создание пакета
sap_record_object=Добавление объекта в запрос
sap_activate=Активация функционального модуля
sap_revert_source=Сброс неактивной версии функционального модуля
sap_run_unit_tests=Запуск ABAP Unit
sap_table_definition=Поля таблицы или структуры
sap_table_data=Данные таблицы (SE16)
sap_where_used=Где используется объект
sap_definition=Переход к определению символа
sap_source_search=Поиск по исходному коду
sap_outline=Структура класса или интерфейса
sap_class_overview=Обзор класса или интерфейса
sap_read_editor_buffer=Буфер восстановления SE37
sap_read_function_group=Чтение группы функций
sap_check_new_fm_request=Проверка запроса для нового модуля
sap_preview_structure_patch=Предпросмотр изменения структуры
sap_write_class_texts=Запись текстов класса
sap_create_class_component=Создание компонента класса
sap_create_interface_component=Создание компонента интерфейса
sap_move_method_visibility=Перенос метода в другую секцию
sap_write_class_part=Запись части пула класса
sap_create_function_group=Создание группы функций
sap_create_function_module=Создание функционального модуля
sap_delete_editor_buffer=Удаление буфера SE37
sap_patch_structure=Изменение структуры
sap_move_object_package=Перенос объекта в пакет
sap_install_bridge=Установка моста SAP
sap_delete_class_component=Удаление метода класса
sap_delete_ddic=Удаление объекта DDIC
sap_delete_object=Удаление объекта репозитория
sap_publish_batch=Пакетная загрузка в SAP`
    .split("\n")
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i), line.slice(i + 1)] as const;
    }),
);
export const planOutcomes = {
  pending: { label: "Ожидает подтверждения", tone: "accent" },
  submitted: { label: "Отправлено в SAP", tone: "warning" },
  confirmed: { label: "Подтверждено", tone: "success" },
  unknown: { label: "Требуется сверка", tone: "danger" },
  dismissed: { label: "Отклонено", tone: "neutral" },
  partial_stopped: { label: "Остановлено", tone: "warning" },
  failed_preflight: { label: "Ошибка проверки", tone: "danger" },
} as const satisfies Readonly<
  Record<
    PlanState,
    {
      readonly label: string;
      readonly tone: "accent" | "warning" | "success" | "danger" | "neutral";
    }
  >
>;
export const getPlanOutcome = (state: string | null | undefined) => {
  const t = trimS(state);
  return t && Object.hasOwn(planOutcomes, t)
    ? planOutcomes[t as PlanState]
    : { label: t || "Неизвестно", tone: "neutral" as const };
};
const FATAL_PRE = new Set(
  "OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED BUFFER_CHECK_UNSUPPORTED LANDSCAPE_WRITE_FORBIDDEN CLASS_NOT_TRANSPORTABLE INVALID_ARGUMENTS INVALID_TARGET INVALID_SOURCE INVALID_DDIC_DEFINITION INVALID_DDIC_KIND INVALID_PATH INVALID_ETAG".split(
    " ",
  ),
);
const FATAL_PR = new Set(
  "OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED LANDSCAPE_WRITE_FORBIDDEN".split(
    " ",
  ),
);
export const isFatalPreMutationCode = (c?: string | null): boolean =>
  Boolean(c && FATAL_PRE.has(c.trim().toUpperCase()));
export const isFatalUnsupportedPrErrorCode = (c?: string | null): boolean =>
  Boolean(c && FATAL_PR.has(c.trim().toUpperCase()));
export const asJsonObject = (v: JsonValue | undefined): JsonObject | undefined =>
  isRec(v) ? (v as JsonObject) : undefined;
export function parsePlanErrorFields(error: Plan["error"]) {
  if (typeof error === "string") {
    const t = error.trim();
    return t ? { code: "", message: t, detail: "", nextAction: "" } : null;
  }
  const r = asJsonObject(error);
  if (!r) return null;
  const res = {
    code: trimS(r.code),
    message: trimS(r.message),
    detail: trimS(r.detail),
    nextAction: trimS(r.nextAction),
  };
  return res.code || res.message || res.detail || res.nextAction ? res : null;
}
export const isNewTransportSentinel = (v: string | null | undefined): boolean =>
  typeof v === "string" && v.trim().toUpperCase() === "$NEW_TRANSPORT";
export function batchStepAfter(step: BatchStep, steps: readonly BatchStep[]): string | undefined {
  const ids = [
    ...new Set(
      (step.dependsOn ?? []).flatMap((t) => {
        const i = steps.findIndex(
          (e) =>
            (e.target && `${e.target.type}:${e.target.name}` === t) ||
            (t === "TRKORR:$NEW_TRANSPORT" && e.name === "sap_create_transport"),
        );
        return i < 0 ? [] : [i + 1];
      }),
    ),
  ].sort((a, b) => a - b);
  if (ids[0] === undefined) return undefined;
  const cont = ids.every((v, i) => i === 0 || v === ids[i - 1]! + 1);
  return `После #${cont && ids.length > 1 ? `${ids[0]}–${ids.at(-1)}` : ids.join(", #")}`;
}
export function batchTransport(plan: Plan): string | undefined {
  if (
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
  ) {
    return plan.createdTransport.trim();
  }
  const s = asJsonObject(plan.summary);
  const ts = Array.isArray(s?.transports)
    ? s.transports.filter(
        (v): v is string =>
          typeof v === "string" && Boolean(v.trim()) && !isNewTransportSentinel(v),
      )
    : [];
  return ts.length === 1 ? ts[0]?.trim() : undefined;
}
export function proposalSummary(plan: Plan): { title?: string; description?: string } {
  const s = asJsonObject(plan.summary);
  const [title, description] = [trimS(s?.title), trimS(s?.description)];
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
}
const plural = (n: number, one: string, few: string, many: string): string => {
  const [m10, m100] = [Math.abs(n) % 10, Math.abs(n) % 100];
  return m100 >= 11 && m100 <= 14 ? many : m10 === 1 ? one : m10 >= 2 && m10 <= 4 ? few : many;
};
export const stepCountRu = (n: number): string => `${n} ${plural(n, "шаг", "шага", "шагов")}`;
export function formatTransportLine(tr: string | undefined, name?: string): string | undefined {
  const c = tr?.trim();
  return !c || c === "-" || c === "$TMP" ? undefined : name?.trim() ? `${c} · ${name.trim()}` : c;
}
export const operationName = (name: string): string => OP_NAMES[name] ?? name;
export const fieldName = (name: string): string => name;
export const profileName = (p: Profile): string => targetTitle(p);
export function planTransport(plan: Plan): string {
  if (
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
  )
    return plan.createdTransport.trim();
  const tr = asJsonObject(plan.preview)?.transport;
  if (typeof tr === "string" && tr && !isNewTransportSentinel(tr)) return tr;
  return plan.name === "sap_create_transport" || plan.deferredTransport
    ? "Новый запрос Workbench"
    : "-";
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
export type CredentialMode = "files" | "stored";
export interface SettingsProfile extends SettingsDraft {
  readonly id: string;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly verification: "legacy" | "verified" | "unverified";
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
export interface Login {
  readonly user: string;
  readonly password: string;
}
export type FieldErrors = Partial<
  Record<
    Exclude<keyof SettingsDraft, "git"> | keyof Login | keyof CredentialFiles | "namespaces",
    string
  >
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
export const routeLabel = (p: SettingsDraft): string => `${p.system}/${p.client}`;
export const systemKey = (s: SettingsSystem): string => `${s.id}:${s.client}`;
export const sameGit = (a: GitChoice | null, b: GitChoice | null): boolean =>
  a?.projectId === b?.projectId && a?.baseBranch === b?.baseBranch;
export const sameRoute = (a: SettingsDraft, b: SettingsDraft): boolean =>
  a.baseUrl === b.baseUrl && a.system === b.system && a.client === b.client;
export const profileFiles = (p?: SettingsProfile): CredentialFiles => ({
  userFile: p?.userFile ?? "",
  passwordFile: p?.passwordFile ?? "",
});
const sameFiles = (a: CredentialFiles, b: CredentialFiles) =>
  a.userFile === b.userFile && a.passwordFile === b.passwordFile;
const needsStoredLogin = (c: SettingsEditor, l: Login) =>
  c.original?.credentialMode !== "stored" || Boolean(l.user || l.password);
export const credentialsChanged = (c: SettingsEditor, l: Login): boolean =>
  c.credentialMode === "stored"
    ? needsStoredLogin(c, l)
    : c.original?.credentialMode !== "files" || !sameFiles(c.files, profileFiles(c.original));
export function applySelectedSystem(
  s: SettingsSystem,
  prev: SettingsDraft,
  systems: readonly SettingsSystem[] | null,
): SettingsDraft {
  const former = systems?.find(({ id, client }) => id === prev.system && client === prev.client);
  return {
    ...prev,
    label: !prev.label || prev.label === former?.label ? s.label : prev.label,
    system: s.id,
    client: s.client,
  };
}
export function gatewayError(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl.trim());
    const loop = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (
      (u.protocol === "https:" || (u.protocol === "http:" && loop)) &&
      !u.username &&
      !u.password &&
      !/[?#]/.test(rawUrl)
    )
      return undefined;
  } catch {
    return "Введите URL шлюза, например https://sap-mcp.example.com.";
  }
  return "Укажите HTTPS URL без учётных данных, параметров и фрагмента.";
}
const draftNs = (c: SettingsEditor): string[] => {
  const raw = c.namespaces ?? c.original?.allowedNamespaces?.join(",") ?? "";
  return raw.trim() ? raw.split(",").map((v) => v.trim().toUpperCase()) : [];
};
export const grantsNamespaceAccess = (c: SettingsEditor): boolean =>
  draftNs(c).some((v) => !c.original?.allowedNamespaces?.includes(v));
export const namespacesChanged = (c: SettingsEditor): boolean => {
  const norm = (vs: readonly string[]) => [...new Set(vs)].sort().join(",");
  return norm(draftNs(c)) !== norm(c.original?.allowedNamespaces ?? []);
};
export function validateProfileDraft(c: SettingsEditor, login: Login): FieldErrors {
  const errs: FieldErrors = {};
  if (!c.original) {
    const ue = gatewayError(c.draft.baseUrl);
    if (ue) errs.baseUrl = ue;
    if (c.manual) {
      if (!/^[\w-]+$/.test(c.draft.system.trim()))
        errs.system = "Введите ID системы из настроек шлюза.";
      if (!/^\d{3}$/.test(c.draft.client.trim())) errs.client = "Введите три цифры клиента.";
    } else if (
      !c.systems?.some(({ id, client }) => id === c.draft.system && client === c.draft.client)
    ) {
      errs.system = "Загрузите каталог и выберите систему и клиент.";
    }
  }
  const ns = draftNs(c);
  if (ns.length > 32 || ns.some((v) => !/^\/[A-Z0-9_]{1,30}\/$/.test(v)))
    errs.namespaces = "Введите пространства имён через запятую, например /ACME/, /CORP/.";
  if (!c.draft.label.trim()) errs.label = "Введите название профиля.";
  if (c.credentialMode === "files") {
    if (!c.files.userFile.trim()) errs.userFile = "Укажите путь к файлу логина.";
    if (!c.files.passwordFile.trim()) errs.passwordFile = "Укажите путь к файлу пароля.";
  } else if (needsStoredLogin(c, login)) {
    if (!login.user.trim() || /[:\r\n\x00]/.test(login.user.trim()))
      errs.user = "Введите логин SAP.";
    if (!login.password || /[\r\n\x00]/.test(login.password)) errs.password = "Введите пароль SAP.";
  }
  return errs;
}
export function buildProfileInput(c: SettingsEditor, login: Login): Record<string, unknown> {
  const { label, system, client, baseUrl, git } = c.draft;
  const p = {
    ...(c.original ? { id: c.original.id } : {}),
    label,
    system,
    client,
    baseUrl,
    git,
    ...(namespacesChanged(c) ? { allowedNamespaces: draftNs(c) } : {}),
  };
  return c.credentialMode === "files"
    ? { ...p, ...c.files }
    : needsStoredLogin(c, login)
      ? { ...p, credentials: login }
      : p;
}
export function isDraftDirty(c: SettingsEditor, l: Login): boolean {
  const sug = c.systems?.find(({ id }) => id === defaultSystem);
  const saved =
    c.original ??
    (sug && c.draft.baseUrl === defaultGateway
      ? { ...blankDraft, label: sug.label, system: sug.id, client: sug.client }
      : blankDraft);
  const credDirty = c.original
    ? credentialsChanged(c, l)
    : Boolean(l.user || l.password) || !sameFiles(c.files, profileFiles());
  return (
    credDirty ||
    namespacesChanged(c) ||
    c.draft.label !== saved.label ||
    !sameRoute(c.draft, saved) ||
    !sameGit(c.draft.git, saved.git)
  );
}
export function rebaseProfileEditor(
  c: SettingsEditor,
  l: Login,
  prevRev: number,
  next: Snapshot,
): { editor?: SettingsEditor; error?: string } {
  const orig = c.original;
  if (!orig) return {};
  const upd = next.profiles.find(({ id }) => id === orig.id);
  if (!upd) return { error: "Профиль больше не найден. Черновик сохранён в открытой форме." };
  if (!sameRoute(upd, orig))
    return {
      error: "Маршрут профиля изменился в прежних настройках. Черновик сохраняет исходный маршрут.",
    };
  const credChg = credentialsChanged(c, l);
  return {
    editor: {
      ...c,
      original: upd,
      draft: {
        ...upd,
        label: c.draft.label === orig.label ? upd.label : c.draft.label,
        git: sameGit(c.draft.git, orig.git) ? upd.git : c.draft.git,
      },
      namespaces: namespacesChanged(c) ? c.namespaces : undefined,
      credentialMode: credChg ? c.credentialMode : upd.credentialMode,
      files: credChg ? c.files : profileFiles(upd),
      tested: c.tested && (credChg || prevRev === next.revision),
    },
  };
}

export interface BridgeStatus {
  readonly group: string;
  readonly installed: readonly string[];
  readonly missing: readonly { readonly name: string; readonly purpose?: string | undefined }[];
  readonly capabilities: Readonly<Record<string, boolean>>;
}
type BridgeRow = { readonly key: string; readonly label: string; readonly status: string };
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
export function bridgeStatusView(status: BridgeStatus): BridgeView {
  const caps = status.capabilities ?? {};
  const known = new Set<string>(bridgeCapabilities.map((i) => i.key));
  const missing: BridgeRow[] = [];
  const rep = new Set<string>();
  for (const key of [
    ...bridgeCapabilities.map((i) => i.key),
    ...Object.keys(caps)
      .filter((k) => !known.has(k))
      .sort(),
  ]) {
    if (caps[key] === true) continue;
    const item = bridgeCapabilities.find((i) => i.key === key);
    missing.push({ key, label: item?.label ?? key, status: "Отсутствует" });
    for (const m of item?.modules ?? []) rep.add(m);
  }
  for (const { name } of Array.isArray(status.missing) ? status.missing : []) {
    if (!rep.has(name)) {
      const label =
        bridgeCapabilities.find((i) => i.modules.some((m) => m === name))?.label ?? name;
      missing.push({ key: name, label, status: "Отсутствует" });
    }
  }
  const installed = Array.isArray(status.installed) ? status.installed : [];
  const manual = manualBridgeModules
    .filter(({ name }) => installed.includes(name))
    .map(({ name, label }) => ({ key: name, label, status: "Вручную" }));
  const total = Math.max(bridgeCapabilities.length, Object.keys(caps).length);
  return {
    total,
    available: Math.max(0, total - missing.length),
    allAvailable: missing.length === 0,
    missing,
    manual,
    summary:
      missing.length === 0
        ? `Все ${total} ${plural(total, "возможность", "возможности", "возможностей")} доступны`
        : `Не хватает ${missing.length} ${plural(missing.length, "возможности", "возможностей", "возможностей")}`,
  };
}

export type RepositoryTypeGroup = "DDIC";
export const repositoryTypeChips: readonly { readonly value: string; readonly label: string }[] = [
  { value: "all", label: "Все" },
  { value: "CLAS", label: "Классы" },
  { value: "DEVC", label: "Пакеты" },
  { value: "PROG", label: "Программы" },
  { value: "FUNC", label: "ФМ" },
  { value: "DDIC", label: "DDIC" },
];
const REPO_PREFIXES: Readonly<Record<string, string>> = {
  cl: "CLAS",
  pk: "DEVC",
  pr: "PROG",
  fm: "FUNC",
  dd: "DDIC",
  if: "INTF",
  in: "INCL",
  fg: "FUGR",
  tb: "TABL",
  dt: "DTEL",
  dm: "DOMA",
  ms: "MSAG",
};
export function parseRepositoryQuery(raw: string): {
  readonly query: string;
  readonly type: string;
  readonly typeGroup?: RepositoryTypeGroup | undefined;
  readonly prefix?: string | undefined;
} {
  const text = String(raw ?? "").trim();
  const m = /^([a-z]{2}):\s*(.*)$/i.exec(text);
  const prefix = m?.[1]?.toLowerCase();
  const target = prefix ? REPO_PREFIXES[prefix] : undefined;
  if (!target) return { query: text, type: "all" };
  return target === "DDIC"
    ? { query: m![2]!.trim(), type: "all", typeGroup: "DDIC", prefix }
    : { query: m![2]!.trim(), type: target, prefix };
}
export const chipQuery = (value: string, query: string) => {
  const text = String(query ?? "").trim();
  return value === "DDIC"
    ? { query: text, type: "all", typeGroup: "DDIC" as const }
    : { query: text, type: value || "all" };
};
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
  for (const m of matches ?? []) {
    const [ot, on] = [
      String(m.objectType ?? "").toUpperCase(),
      String(m.objectName ?? "").toUpperCase(),
    ];
    if (!ot || !on) continue;
    const key = `${ot}:${on}`;
    const g = groups.get(key) ?? { key, objectType: ot, objectName: on, matches: [], lines: [] };
    groups.set(key, g);
    g.matches.push(m);
    const line =
      m.lineNumber ?? (Number.isSafeInteger(m.line) ? (m.line as number) + 1 : undefined);
    if (line !== undefined && !g.lines.includes(line)) g.lines.push(line);
  }
  return [...groups.values()];
}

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
const OBJ_TYPES: Readonly<Record<string, readonly [string, ObjectIconName]>> = {
  CLAS: ["Класс", "code"],
  INTF: ["Интерфейс", "layers"],
  PROG: ["Программа", "file-text"],
  INCL: ["Инклуд", "file"],
  FUGR: ["Группа функций", "folder"],
  FUNC: ["Функциональный модуль", "blocks"],
  TABL: ["Таблица", "database"],
  STRU: ["Структура", "database"],
  DTEL: ["Элемент данных", "puzzle"],
  DOMA: ["Домен", "puzzle"],
  TTYP: ["Табличный тип", "layers"],
  VIEW: ["Ракурс", "database"],
  ENQU: ["Объект блокировки", "flag"],
  SHLP: ["Средство поиска", "search"],
  MSAG: ["Класс сообщений", "info"],
  DEVC: ["Пакет", "folder"],
};
const OBJ_ALIASES: Readonly<Record<string, string>> = {
  CLASS: "CLAS",
  INTERFACE: "INTF",
  REPORT: "PROG",
  INCLUDE: "INCL",
  FUNCTION: "FUNC",
  STRUCTURE: "STRU",
};
export const objectTypeCode = (type: string): string => {
  const v = type.trim().toUpperCase();
  return OBJ_ALIASES[v] ?? v;
};
export const objectTypeName = (type: string): string | undefined =>
  OBJ_TYPES[objectTypeCode(type)]?.[0];
export const objectTypeIcon = (type: string): ObjectIconName =>
  OBJ_TYPES[objectTypeCode(type)]?.[1] ?? "file-text";

export interface NormalizedAbapObjectTarget {
  readonly type: string;
  readonly name: string;
  readonly normalized: boolean;
}
export function normalizeAbapIncludeName(
  raw: string,
): { readonly type: "CLAS" | "INTF"; readonly name: string } | null {
  const t = raw.trim();
  if (!t.includes("=")) return null;
  const cls =
    /^([A-Z0-9_/]+?)(=+)(CP|CCAU|CCDEF|CCIMP|CCMAC|CI|CO|CU|CL|CS|CT|CM[0-9A-Z]{3}|E|\d{1,5})$/i.exec(
      t,
    )?.[1];
  if (cls && !cls.endsWith("/") && /[A-Z0-9]/i.test(cls))
    return { type: "CLAS", name: cls.toUpperCase() };
  const intf = /^([A-Z0-9_/]+?)(=+)(IP|IU)$/i.exec(t)?.[1];
  return intf && !intf.endsWith("/") && /[A-Z0-9]/i.test(intf)
    ? { type: "INTF", name: intf.toUpperCase() }
    : null;
}
export function normalizeAbapObjectTarget(type: string, name: string): NormalizedAbapObjectTarget {
  const t = name.trim();
  const inc = normalizeAbapIncludeName(t);
  return inc
    ? { type: inc.type, name: inc.name, normalized: true }
    : { type: objectTypeCode(type), name: t, normalized: false };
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
export const defaultLocalBranch = ({ branches, currentBranch }: BranchCatalog): string =>
  branches.length === 1 && branches[0] !== undefined
    ? branches[0]
    : currentBranch && branches.includes(currentBranch)
      ? currentBranch
      : "";
export function visibleOptions(
  options: readonly Option[],
  query: string,
  selected: string,
  reserved = 0,
): Option[] {
  const [term, limit] = [query.trim().toLowerCase(), selectLimit - reserved];
  const vis = options.filter(({ label }) => label.toLowerCase().includes(term)).slice(0, limit);
  const chosen = options.find(({ value }) => value === selected);
  if (chosen && !vis.includes(chosen)) {
    if (vis.length === limit) vis.pop();
    vis.push(chosen);
  }
  return vis;
}
export function relativeTimeRu(at: number, now = Date.now()): string {
  if (!Number.isFinite(at)) return "";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return "сейчас";
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч`;
  if (s < 2592000) return `${Math.floor(s / 86400)} дн`;
  return s < 31536000 ? `${Math.floor(s / 2592000)} мес` : `${Math.floor(s / 31536000)} г`;
}

export interface DiffApproval extends ProposalLifecycleFields {
  readonly kind: "method" | "source" | "operation";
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
  const hasCtx =
    sources.length > 0 &&
    new TextEncoder().encode(JSON.stringify(sources)).byteLength <= 8 * 1024 * 1024;
  const { version: _, ...rest } = metadata;
  return `${JSON.stringify({ version: 1, ...rest, ...(hasCtx ? { sources } : {}) }, null, 2)}\n\n${patch}`;
}
export function reviewIdentity(s: {
  readonly workspaceId?: unknown;
  readonly token?: unknown;
  readonly reviewDigest?: unknown;
  readonly target?: { readonly name?: unknown; readonly type?: unknown } | null | undefined;
}): DiffReviewIdentity | undefined {
  const { workspaceId, token, reviewDigest, target } = s;
  if (
    typeof workspaceId !== "string" ||
    !workspaceId ||
    typeof token !== "string" ||
    !token ||
    typeof reviewDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(reviewDigest) ||
    typeof target?.name !== "string" ||
    typeof target?.type !== "string"
  )
    return undefined;
  return { workspaceId, token, reviewDigest };
}
export function readDiffDocument(text: string): DiffDocument {
  const sep = /\r?\n\r?\n/.exec(text);
  if (!sep) throw new Error("Нет заголовка сравнения.");
  const meta = JSON.parse(text.slice(0, sep.index)) as Partial<DiffDocumentMetadata>;
  if (meta.version !== 1 || !Array.isArray(meta.files) || !Array.isArray(meta.warnings))
    throw new Error("Неизвестный формат снимка.");
  const a = meta.approval;
  if (
    a != null &&
    (!["method", "source", "operation"].includes(a.kind) ||
      !trimS(a.id) ||
      !trimS(a.systemLabel) ||
      typeof a.canApprove !== "boolean" ||
      !reviewIdentity(meta))
  ) {
    throw new Error("Неизвестный формат подтверждения SAP.");
  }
  return {
    ...meta,
    version: 1,
    files: meta.files,
    warnings: meta.warnings,
    patch: text.slice(sep.index + sep[0].length),
  } as DiffDocument;
}
export function orderedDiffFiles<T extends { readonly name: string }>(
  files: readonly DiffFileEntry[],
  parsed: readonly T[],
) {
  const byPath = new Map(parsed.map((f) => [f.name, f]));
  return { byPath, ordered: files.filter((f) => byPath.has(f.path)) };
}
export const hunkCounter = (active: number, total: number): string =>
  !Number.isFinite(total) || total <= 0 || !Number.isFinite(active) || active < 0
    ? ""
    : `${Math.min(Math.trunc(active) + 1, Math.trunc(total))}/${Math.trunc(total)}`;

export type ClassPoolPart = "LOCALS_DEF" | "LOCALS_IMP" | "MACROS" | "TESTCLASSES";
export const classPoolParts = [
  { id: "LOCALS_DEF", label: "LOCALS_DEF", description: "Локальные определения (CCDEF)" },
  { id: "LOCALS_IMP", label: "LOCALS_IMP", description: "Локальные реализации (CCIMP)" },
  { id: "MACROS", label: "MACROS", description: "Макросы класса (CCMAC)" },
  { id: "TESTCLASSES", label: "TESTCLASSES", description: "Локальные тест-классы (CCAU)" },
] as const;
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
export interface ClassRelation {
  readonly name: string;
  readonly description?: string | null | undefined;
  readonly packageName?: string | null | undefined;
}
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
  readonly interfaces?:
    | readonly (
        | string
        | { readonly name: string; readonly description?: string | null | undefined }
      )[]
    | undefined;
  readonly subClasses?: readonly (string | ClassRelation)[] | undefined;
  readonly implementingClasses?: readonly (string | ClassRelation)[] | undefined;
  readonly methods?: readonly ClassMember[] | undefined;
  readonly attributes?: readonly ClassMember[] | undefined;
  readonly events?: readonly ClassMember[] | undefined;
  readonly types?: readonly ClassMember[] | undefined;
  readonly aliases?: readonly ClassMember[] | undefined;
  readonly parameters?:
    | readonly { readonly method: string; readonly name: string; readonly description: string }[]
    | undefined;
}
export function overviewMetadata(o: ClassOverview | null | undefined) {
  return {
    description: trimS(o?.description) || null,
    packageName: trimS(o?.packageName ?? o?.devclass ?? o?.package) || null,
    author: trimS(o?.author ?? o?.responsible ?? o?.createdBy) || null,
    isFinal: o?.final === true || o?.isFinal === true,
    isAbstract: o?.abstract === true || o?.isAbstract === true,
    isInactive: o?.inactive === true || trimS(o?.state).toUpperCase() === "INACTIVE",
    exposure: trimS(o?.createVisibility ?? o?.visibility ?? o?.exposure).toUpperCase() || null,
  };
}
function dedupNamed(
  raw: readonly (string | ClassRelation)[] | undefined,
  sort: boolean,
): ClassRelation[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const res: ClassRelation[] = [];
  for (const item of raw) {
    const name = typeof item === "string" ? item.trim() : trimS(item?.name);
    if (!name || seen.has(name.toUpperCase())) continue;
    seen.add(name.toUpperCase());
    const desc = typeof item === "object" && item ? trimS(item.description) : "";
    const pkg = typeof item === "object" && item ? trimS(item.packageName) : "";
    res.push({
      name,
      ...(desc ? { description: desc } : {}),
      ...(pkg ? { packageName: pkg } : {}),
    });
  }
  return sort ? res.sort((a, b) => a.name.localeCompare(b.name, "en")) : res;
}
export const overviewInterfaces = (o: ClassOverview | null | undefined) =>
  dedupNamed(o?.interfaces, false);
export function overviewRelations(
  o: ClassOverview | null | undefined,
  objectType: string | null | undefined,
) {
  const raw =
    objectTypeCode(objectType ?? o?.objectType ?? "CLAS") === "INTF"
      ? o?.implementingClasses
      : o?.subClasses;
  return Array.isArray(raw)
    ? { provided: true, items: dedupNamed(raw, true) }
    : { provided: false, items: [] as ClassRelation[] };
}
export const buildSeometarelWhere = (
  objectType: string | null | undefined,
  objectName: string,
): string =>
  `REFCLSNAME = '${objectName.trim().toUpperCase().replaceAll("'", "''")}' AND RELTYPE = '${objectTypeCode(objectType ?? "CLAS") === "INTF" ? "1" : "2"}' AND VERSION = '1'`;
export function parseSeometarelRows(
  rows: readonly Readonly<Record<string, unknown>>[] | null | undefined,
  excludeName?: string | null | undefined,
): ClassRelation[] {
  if (!Array.isArray(rows)) return [];
  const ex = trimS(excludeName).toUpperCase();
  return dedupNamed(
    rows.flatMap((r) => {
      const n = trimS(r?.CLSNAME ?? r?.clsname);
      return n && n.toUpperCase() !== ex ? [n] : [];
    }),
    true,
  );
}
export interface UnitVerdict {
  readonly tone: "quiet" | "pass" | "fail" | "warn";
  readonly text: string;
}
export function unitVerdict(
  r:
    | {
        readonly testsFound?: boolean | null;
        readonly passed?: boolean | null;
        readonly failureCount?: number | null;
      }
    | null
    | undefined,
): UnitVerdict {
  const f = Number.isSafeInteger(r?.failureCount) ? (r?.failureCount ?? 0) : 0;
  if (r?.testsFound === false) return { tone: "quiet", text: "Тесты не найдены" };
  if (r?.passed === true && f === 0) return { tone: "pass", text: "ABAP Unit пройден" };
  if (r?.passed === false || f > 0)
    return { tone: "fail", text: f > 0 ? `Ошибки ABAP Unit · ${f}` : "Ошибки ABAP Unit" };
  return {
    tone: r?.testsFound && r?.passed === null ? "warn" : "quiet",
    text: "Результат не определён",
  };
}
const normMem = (n: string | null | undefined) =>
  String(n ?? "")
    .toUpperCase()
    .replace(/^.*~/, "");
const memMatch = (a: string | null | undefined, b: string | null | undefined) => {
  const [l, r] = [normMem(a), normMem(b)];
  return Boolean(l && r) && (l === r || l.endsWith(`~${r}`) || r.endsWith(`~${l}`));
};
export function memberParameters(
  o: ClassOverview | null | undefined,
  member: string | null | undefined,
) {
  const params = Array.isArray(o?.parameters) ? o.parameters : [];
  const req = String(member ?? "").toUpperCase();
  const exact = params.filter((p) => String(p.method ?? "").toUpperCase() === req);
  if (exact.length > 0)
    return exact.map((p) => ({
      name: String(p.name ?? ""),
      description: String(p.description ?? ""),
    }));
  const cands = req.includes("~")
    ? params.filter((p) => String(p.method ?? "").toUpperCase() === normMem(req))
    : params.filter((p) => memMatch(p.method, member));
  const owners = new Set(cands.map((p) => String(p.method ?? "").toUpperCase()).filter(Boolean));
  return owners.size === 1
    ? cands.map((p) => ({ name: String(p.name ?? ""), description: String(p.description ?? "") }))
    : [];
}
const EXP_ORDER: Readonly<Record<string, number>> = { PUBLIC: 0, PROTECTED: 1, PRIVATE: 2 };
export function classMemberFlags(m: ClassMember | null | undefined) {
  const decl = String(m?.declaration ?? "");
  const name = String(m?.name ?? "");
  const tilde = name.indexOf("~");
  const interfaceName =
    trimS(m?.interfaceName) || (tilde > 0 ? name.slice(0, tilde).trim() : "") || null;
  const lvl = trimS(m?.level).toUpperCase();
  const isRedefined = Boolean(
    m?.isRedefined || m?.redefinition || m?.redefined || /\bREDEFINITION\b/i.test(decl),
  );
  const isInterface = Boolean(interfaceName);
  return {
    isStatic: Boolean(
      m?.isStatic ||
      m?.static ||
      lvl === "STATIC" ||
      /^\s*(?:CLASS-METHODS|CLASS-DATA|CLASS-EVENTS)\b/i.test(decl),
    ),
    isRedefined,
    isInterface,
    isOwn: !isInterface && !isRedefined && m?.inherited !== true,
    isReadOnly: Boolean(m?.readOnly || m?.isReadOnly || /\bREAD-ONLY\b/i.test(decl)),
    isConstant: Boolean(
      m?.isConstant || m?.constant || lvl === "CONSTANT" || /^\s*CONSTANTS\b/i.test(decl),
    ),
    isAbstract: Boolean(m?.isAbstract || m?.abstract || /\bABSTRACT\b/i.test(decl)),
    isFinal: Boolean(m?.isFinal || m?.final || /\bFINAL\b/i.test(decl)),
    interfaceName,
  };
}
export function memberExposureShort(e: string | null | undefined): string {
  const u = trimS(e).toUpperCase();
  return u === "PUBLIC"
    ? "PUB"
    : u === "PROTECTED"
      ? "PRO"
      : u === "PRIVATE"
        ? "PRI"
        : u.slice(0, 3);
}
type ParamDir = "IMPORTING" | "EXPORTING" | "CHANGING" | "RETURNING" | "RAISING" | "EXCEPTIONS";
export interface ParsedMethodParameter {
  readonly name: string;
  readonly direction: ParamDir | null;
  readonly typeSpec: string;
  readonly optional: boolean;
  readonly passByValue: boolean;
  readonly description: string;
}
function stripAbapComments(src: string): string {
  return src
    .split(/\r?\n/)
    .map((line) => {
      if (line.startsWith("*")) return "";
      let q = false;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === "'") q = !q;
        else if (line[i] === '"' && !q) return line.slice(0, i);
      }
      return line;
    })
    .join(" ");
}
function parseSectionParams(
  direction: ParamDir,
  rawBody: string,
): Omit<ParsedMethodParameter, "description">[] {
  const body = rawBody.replace(/\.\s*$/, "").trim();
  if (!body) return [];
  if (direction === "RAISING" || direction === "EXCEPTIONS") {
    return body
      .replace(/\bRESUMABLE\s*\(\s*([^)]+?)\s*\)/gi, "$1")
      .split(/[\s,]+/)
      .filter((t) => /^[A-Za-z0-9_/~-]+$/.test(t))
      .map((t) => ({
        name: t.toUpperCase(),
        direction,
        typeSpec: "",
        optional: false,
        passByValue: false,
      }));
  }
  const clean = body.replace(/\bPREFERRED\s+PARAMETER\s+!?\S+/gi, "").trim();
  const re =
    /(?:^|\s)(?:(VALUE|REFERENCE)\s*\(\s*!?([A-Za-z_][A-Za-z0-9_]*)\s*\)|!?([A-Za-z_][A-Za-z0-9_]*))(?=\s+(?:TYPE|LIKE)\b)/gi;
  const ms = [...clean.matchAll(re)].flatMap((m) => {
    const nm = m[2] ?? m[3] ?? "";
    const start = m.index ?? 0;
    return nm
      ? [
          {
            start,
            end: start + m[0].length,
            name: nm.toUpperCase(),
            passByValue: String(m[1] ?? "").toUpperCase() === "VALUE",
          },
        ]
      : [];
  });
  if (ms.length === 0) {
    const opt = /\b(?:OPTIONAL|DEFAULT)\b/i.test(clean);
    return clean
      .split(/[\s,]+/)
      .map((t) => t.replace(/^!/, "").trim())
      .filter(
        (t) =>
          /^[A-Za-z_][A-Za-z0-9_]*$/.test(t) &&
          !/^(?:OPTIONAL|DEFAULT|PREFERRED|PARAMETER)$/i.test(t),
      )
      .map((t) => ({
        name: t.toUpperCase(),
        direction,
        typeSpec: "",
        optional: opt,
        passByValue: false,
      }));
  }
  return ms.map((e, i) => {
    const clause = clean.slice(e.end, ms[i + 1]?.start ?? clean.length).trim();
    return {
      name: e.name,
      direction,
      typeSpec: clause
        .replace(/\bOPTIONAL\b/gi, "")
        .replace(/\bDEFAULT\s+(?:'(?:''|[^'])*'|[^\s,]+)/gi, "")
        .replace(/\s+/g, " ")
        .trim(),
      optional: /\b(?:OPTIONAL|DEFAULT)\b/i.test(clause),
      passByValue: e.passByValue,
    };
  });
}
export function parseMethodParameters(
  o: ClassOverview | null | undefined,
  m: ClassMember | null | undefined,
): ParsedMethodParameter[] {
  if (!m) return [];
  const docParams = memberParameters(o, m.name);
  const descs = new Map(
    docParams.filter((p) => p.name.trim()).map((p) => [p.name.trim().toUpperCase(), p.description]),
  );
  const cleaned = stripAbapComments(String(m.declaration ?? ""));
  const secs = [
    ...cleaned.matchAll(/\b(IMPORTING|EXPORTING|CHANGING|RETURNING|RAISING|EXCEPTIONS)\b/gi),
  ].map((x) => ({
    direction: x[1]!.toUpperCase() as ParamDir,
    start: x.index ?? 0,
    bodyStart: (x.index ?? 0) + x[0].length,
  }));
  const res: ParsedMethodParameter[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < secs.length; i += 1) {
    for (const item of parseSectionParams(
      secs[i]!.direction,
      cleaned.slice(secs[i]!.bodyStart, secs[i + 1]?.start ?? cleaned.length),
    )) {
      seen.add(item.name.toUpperCase());
      res.push({ ...item, description: descs.get(item.name.toUpperCase()) ?? "" });
    }
  }
  for (const p of docParams) {
    const k = p.name.trim().toUpperCase();
    if (k && !seen.has(k)) {
      seen.add(k);
      res.push({
        name: p.name,
        direction: null,
        typeSpec: "",
        optional: false,
        passByValue: false,
        description: p.description,
      });
    }
  }
  return res;
}
export function memberTypeSummary(m: ClassMember): string {
  const decl = String(m.declaration ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (String(m.kind ?? "").toUpperCase() === "ALIAS") {
    return (
      trimS(m.target ?? m.aliasFor) || /\bFOR\s+([^\s.]+)/i.exec(decl)?.[1]?.trim() || decl || "-"
    );
  }
  if (trimS(m.type)) return trimS(m.type);
  if (!decl) return "-";
  const cleaned = decl.replace(/\.$/, "").trim();
  const tm = /\b(?:TYPE|LIKE)\s+(.+)$/i.exec(cleaned)?.[1];
  return tm
    ? tm
        .replace(/\bREAD-ONLY\b/gi, "")
        .replace(/\s+/g, " ")
        .trim()
    : cleaned;
}
export const membersInDeclarationOrder = (o: ClassOverview | null | undefined): ClassMember[] => [
  ...(o?.methods ?? []).map((m) => ({ ...m, kind: "METHOD" })),
  ...(o?.attributes ?? []).map((m) => ({ ...m, kind: "ATTRIBUTE" })),
  ...(o?.types ?? []).map((m) => ({ ...m, kind: "TYPE" })),
  ...(o?.events ?? []).map((m) => ({ ...m, kind: "EVENT" })),
  ...(o?.aliases ?? []).map((m) => ({ ...m, kind: "ALIAS" })),
];
export const members = (o: ClassOverview | null | undefined): ClassMember[] =>
  membersInDeclarationOrder(o).sort(
    (a, b) =>
      (EXP_ORDER[String(a.exposure ?? "")] ?? 9) - (EXP_ORDER[String(b.exposure ?? "")] ?? 9) ||
      String(a.name).localeCompare(String(b.name), "en"),
  );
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
export const defaultOverviewTab = (
  c: Readonly<Record<Exclude<ClassOverviewTabId, "all">, number>>,
): ClassOverviewTabId =>
  (["methods", "attributes", "types", "events", "aliases", "relations"] as const).find(
    (k) => c[k] > 0,
  ) ?? "methods";
export function filterMembers(
  list: readonly ClassMember[],
  opts: {
    readonly query?: string | undefined;
    readonly exposure?: string | undefined;
    readonly kind?: string | undefined;
    readonly modifier?: ClassMemberModifier | undefined;
    readonly interfaceFilter?: string | undefined;
    readonly overview?: ClassOverview | null | undefined;
  } = {},
): ClassMember[] {
  const {
    query = "",
    exposure = "all",
    kind = "all",
    modifier = "all",
    interfaceFilter = "",
    overview,
  } = opts;
  const [needle, iface] = [query.trim().toLocaleLowerCase(), interfaceFilter.trim().toUpperCase()];
  return list.filter((m) => {
    if (exposure !== "all" && String(m.exposure ?? "").toUpperCase() !== exposure) return false;
    if (kind !== "all" && String(m.kind ?? "").toUpperCase() !== kind) return false;
    const f = classMemberFlags(m);
    if (
      iface &&
      (f.interfaceName ?? "").toUpperCase() !== iface &&
      !String(m.target ?? m.aliasFor ?? "")
        .toUpperCase()
        .startsWith(`${iface}~`) &&
      !String(m.declaration ?? "")
        .toUpperCase()
        .includes(`${iface}~`)
    )
      return false;
    if (
      (modifier === "own" && !f.isOwn) ||
      (modifier === "redefined" && !f.isRedefined) ||
      (modifier === "static" && !f.isStatic) ||
      (modifier === "interface" && !f.isInterface)
    )
      return false;
    if (!needle) return true;
    const hay = `${m.name} ${m.description ?? ""} ${m.declaration ?? ""} ${m.type ?? ""} ${m.target ?? ""} ${m.aliasFor ?? ""} ${f.interfaceName ?? ""}`;
    if (hay.toLocaleLowerCase().includes(needle)) return true;
    return Boolean(
      overview &&
      String(m.kind ?? "").toUpperCase() === "METHOD" &&
      memberParameters(overview, m.name).some((p) =>
        `${p.name} ${p.description}`.toLocaleLowerCase().includes(needle),
      ),
    );
  });
}
export function sortMembers(list: readonly ClassMember[], sortBy: ClassMemberSort): ClassMember[] {
  if (sortBy === "default") return [...list];
  return [...list].sort((a, b) =>
    sortBy === "name-asc"
      ? String(a.name).localeCompare(String(b.name), "en")
      : sortBy === "name-desc"
        ? String(b.name).localeCompare(String(a.name), "en")
        : (EXP_ORDER[String(a.exposure ?? "").toUpperCase()] ?? 9) -
            (EXP_ORDER[String(b.exposure ?? "").toUpperCase()] ?? 9) ||
          String(a.name).localeCompare(String(b.name), "en"),
  );
}
export const canOpenMethodSource = (
  objectType: string | null | undefined,
  m: ClassMember | null | undefined,
): boolean =>
  m?.kind === "METHOD" && ["CLASS", "CLAS"].includes(String(objectType ?? "").toUpperCase());
export function memberDeclaration(_o: ClassOverview | null | undefined, m: ClassMember): string {
  const decl = trimS(m.declaration);
  if (decl) return decl;
  const n = String(m.name ?? "").toLowerCase();
  if (m.kind === "ATTRIBUTE")
    return `DATA ${n} TYPE ${String(m.type ?? "abap_bool").toLowerCase()}.`;
  if (m.kind === "TYPE")
    return `TYPES ${n}${m.type ? ` TYPE ${String(m.type).toLowerCase()}` : ""}.`;
  if (m.kind === "ALIAS") {
    const t = trimS(m.target ?? m.aliasFor);
    return t ? `ALIASES ${n} FOR ${t.toLowerCase()}.` : `ALIASES ${n}.`;
  }
  return m.kind === "EVENT" ? `EVENTS ${n}.` : `METHODS ${n}.`;
}

export interface SnippetLine {
  readonly number: number;
  readonly text: string;
  readonly highlight: boolean;
}
export function snippetLines(
  s:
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
    Number.isSafeInteger(s?.snippetStartLine) && s?.snippetStartLine ? s.snippetStartLine : 1;
  const target = Number.isSafeInteger(highlight)
    ? (highlight ?? undefined)
    : (s?.lineNumber ?? undefined);
  return String(s?.snippet ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((text, i) => ({ number: start + i, text, highlight: start + i === target }));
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
type WhereUsedGroup = {
  readonly key: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly include: string;
  readonly evidenceStatus: string | null;
  readonly sourceReadError: string | null;
  readonly sourceLineCount: number | null;
  readonly snippets: readonly WhereUsedSnippet[];
};
export function whereUsedGroups(
  res: { readonly hits?: readonly WhereUsedHit[] | null } | null | undefined,
): WhereUsedGroup[] {
  return (Array.isArray(res?.hits) ? res.hits : []).map((h) => {
    const [inc, resolved] = [
      trimS(h.include),
      trimS(h.objectName) || trimS(h.include) || trimS(h.name),
    ];
    return {
      key: [h.objectType, resolved, inc].join(":"),
      objectType: String(h.objectType ?? ""),
      objectName: resolved,
      include: inc,
      evidenceStatus: h.evidenceStatus ?? null,
      sourceReadError: h.sourceReadError ?? h.readError ?? null,
      sourceLineCount: Number.isSafeInteger(h.sourceLineCount) ? (h.sourceLineCount ?? null) : null,
      snippets: Array.isArray(h.snippets) ? h.snippets : [],
    };
  });
}
export interface WhereUsedEntry extends WhereUsedGroup {
  readonly snippet: WhereUsedSnippet | null;
  readonly line: number | null;
}
export const whereUsedEntries = (
  res: { readonly hits?: readonly WhereUsedHit[] | null } | null | undefined,
): WhereUsedEntry[] =>
  whereUsedGroups(res).flatMap<WhereUsedEntry>((g) =>
    g.snippets.length === 0
      ? [{ ...g, snippet: null, line: null }]
      : g.snippets.map((snippet) => ({
          ...g,
          snippet,
          line: Number.isSafeInteger(snippet.lineNumber) ? (snippet.lineNumber ?? null) : null,
        })),
  );
export function assertionPair(
  text: string | null | undefined,
): { expected: string; received: string } | null {
  const v = String(text ?? "");
  const m =
    /Expected\s*[:=]\s*([^\n;]+?)\s*[,;]\s*(?:Actual|Received)\s*[:=]\s*([^\n;]+)/i.exec(v) ??
    /Ожидалось\s*[:=]?\s*([^;]+?)\s*[,;]\s*Получено\s*[:=]?\s*([^;]+)/i.exec(v);
  return m && (m[1]!.trim() || m[2]!.trim())
    ? { expected: m[1]!.trim(), received: m[2]!.trim() }
    : null;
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
export function fmStats(d: FmDiagnostics | null | undefined): FmDiagnosticsStat[] {
  const [a, l, b] = [d?.active, d?.lock, d?.buffer];
  const t = typeof b?.savedAt === "string" && b.savedAt ? new Date(b.savedAt) : null;
  return [
    a?.inactive === true
      ? { label: "Версия в SAP", value: "Черновик (INACTIVE)", tone: "warn" }
      : { label: "Версия в SAP", value: a ? "Активная" : "Нет данных", tone: a ? "ok" : "" },
    l?.unavailable === true
      ? { label: "Блокировка SM12", value: "Нет данных", tone: "" }
      : l?.locks?.locked === true || l?.locked === true
        ? {
            label: "Блокировка SM12",
            value: l?.locks?.owner ? `Занят: ${l.locks.owner}` : "Занят",
            tone: "warn",
          }
        : { label: "Блокировка SM12", value: "Свободен", tone: "ok" },
    b?.status === "unavailable"
      ? { label: "Буфер SE37", value: "Недоступен", tone: "" }
      : b?.exists === true && b?.deleted !== true
        ? {
            label: "Буфер SE37",
            value: `Найден${t && Number.isFinite(t.getTime()) ? ` (${t.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })})` : ""}`,
            tone: "warn",
          }
        : { label: "Буфер SE37", value: "Пуст", tone: "" },
  ];
}
export const canRevert = (d: FmDiagnostics | null | undefined): boolean =>
  d?.active?.inactive === true &&
  d?.lock?.locks?.locked !== true &&
  typeof d?.inactive?.etag === "string" &&
  d.inactive.unavailable !== true;
export const canDeleteBuffer = (d: FmDiagnostics | null | undefined): boolean =>
  d?.buffer?.status !== "unavailable" &&
  d?.buffer?.exists === true &&
  d?.buffer?.deleted !== true &&
  typeof d?.buffer?.etag === "string" &&
  /^"[a-f0-9]{64}"$/i.test(d.buffer.etag) &&
  d?.lock?.unavailable !== true &&
  d?.lock?.locks?.locked !== true;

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
const SAP_FIELD_RE = /^(?:\/[A-Za-z0-9_]+\/)?[A-Za-z0-9_]{1,30}$/;
const normCol = (n: string): string =>
  SAP_FIELD_RE.test(String(n)) ? String(n).toUpperCase() : String(n);
export const definitionFields = (s: TableSnapshot | null | undefined): TableField[] =>
  Array.isArray(s?.definition?.fields)
    ? s.definition.fields.filter((f) => typeof f?.fieldname === "string" && Boolean(f.fieldname))
    : [];
export function returnedFields(s: TableSnapshot | null | undefined): TableField[] {
  const d = s?.data;
  if (!d) return [];
  const names =
    Array.isArray(d.fields) && d.fields.length > 0
      ? d.fields.map(normCol)
      : isRec(d.rows?.[0])
        ? Object.keys(d.rows[0]).map(normCol)
        : [];
  const known = new Map(definitionFields(s).map((f) => [normCol(f.fieldname), f]));
  return names.map(
    (fieldname) =>
      known.get(fieldname) ?? { fieldname, datatype: "", leng: "", domname: "", description: "" },
  );
}
export const keyFieldNames = (s: TableSnapshot | null | undefined): string[] =>
  definitionFields(s)
    .filter((f) => f.keyflag === "X")
    .map((f) => normCol(f.fieldname));
export function initialColumns(s: TableSnapshot | null | undefined): string[] {
  if (Array.isArray(s?.data?.fields) && s.data.fields.length > 0) return s.data.fields.map(normCol);
  const def = definitionFields(s).map((f) => normCol(f.fieldname));
  return def.length > 0
    ? def.slice(0, 8)
    : isRec(s?.data?.rows?.[0])
      ? Object.keys(s.data.rows[0])
      : [];
}
export const initialMode = (s: TableSnapshot | null | undefined): "data" | "struct" =>
  s?.mode === "struct" || s?.kind === "structure" ? "struct" : "data";
export const initialLimit = (s: TableSnapshot | null | undefined, pref = 100): number => {
  const v = Number(s?.maxRows);
  return rowLimits.includes(v as (typeof rowLimits)[number])
    ? v
    : rowLimits.includes(pref as (typeof rowLimits)[number])
      ? pref
      : 100;
};
export const normalizedQuery = (t: string | null | undefined): string =>
  String(t ?? "")
    .trim()
    .toLocaleLowerCase();
export function filterTableRows(
  rows: readonly Readonly<Record<string, unknown>>[] | null | undefined,
  cols: readonly string[],
  query: string,
) {
  if (!Array.isArray(rows)) return [];
  const needle = normalizedQuery(query);
  return needle
    ? rows.filter((r) =>
        cols.some((c) =>
          String(r?.[c] ?? "")
            .toLocaleLowerCase()
            .includes(needle),
        ),
      )
    : [...rows];
}
export function structureFields(s: TableSnapshot | null | undefined, query: string): TableField[] {
  const [needle, fields] = [normalizedQuery(query), definitionFields(s)];
  return needle
    ? fields.filter((f) =>
        `${f.fieldname} ${f.datatype ?? ""} ${f.domname ?? ""} ${f.description ?? ""}`
          .toLocaleLowerCase()
          .includes(needle),
      )
    : fields;
}
export const tooLargeHint = (s: TableSnapshot | null | undefined): boolean => s?.tooLarge === true;
export const queryFields = (cols: readonly string[], keys: readonly string[]): string[] =>
  [...new Set([...keys, ...cols])]
    .map(String)
    .filter((n) => SAP_FIELD_RE.test(n))
    .map((n) => n.toUpperCase())
    .slice(0, 100);
export const describeKind = (k: string | null | undefined): string =>
  ({ table: "Прозрачная таблица", view: "Ракурс", structure: "Структура" })[String(k ?? "")] ??
  "Таблица SAP";
export const emptyCell = "-";
export function cellText(v: unknown): string {
  if (v === null || v === undefined || String(v) === "") return emptyCell;
  const t = String(v);
  return /^\s+$/.test(t) ? t.replace(/ /g, "\u00a0") : t;
}
export function csvCell(v: unknown): string {
  const t = v === null || v === undefined ? "" : String(v);
  const s = /^[\s]*[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export function csvText(
  cols: readonly (string | { readonly name: string })[],
  rows: readonly Readonly<Record<string, unknown>>[],
): string {
  const names = cols.map((c) => (typeof c === "string" ? c : c.name));
  return `${[names.map(csvCell).join(","), ...rows.map((r) => names.map((n) => csvCell(r[n])).join(","))].join("\r\n")}\r\n`;
}
function abapVal(type: string | null | undefined, v: unknown): string {
  const text = v === null || v === undefined ? "" : String(v);
  const kind = String(type ?? "")
    .toUpperCase()
    .replace(/\(.*$/, "");
  if (!text) return "''";
  if (
    /^(?:INT[1248]?|DEC|CURR|QUAN|FLTP|NUMC|PREC)$/i.test(kind) &&
    /^-?\d+(?:[.,]\d+)?$/.test(text)
  )
    return text.replace(",", ".");
  if (/^(?:DATS|TIMS)$/i.test(kind) && /^\d{8}$/.test(text))
    return kind === "TIMS"
      ? `'${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4, 6)}'`
      : `'${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}'`;
  return `'${text.replaceAll("'", "''")}'`;
}
export const abapRowValue = (
  fields: readonly TableField[],
  row: Readonly<Record<string, unknown>> | null | undefined,
): string =>
  `VALUE #( ${fields.map((f) => `${f.fieldname} = ${abapVal(f.datatype, row?.[f.fieldname])}`).join(" ")} )`;
export function sortRows<T extends Readonly<Record<string, unknown>>>(
  rows: readonly T[],
  col: string,
  dir = 1,
): T[] {
  return [...rows].sort((a, b) => {
    const [x, y] = [a[col] == null ? "" : String(a[col]), b[col] == null ? "" : String(b[col])];
    const cmp =
      /^-?\d+(?:[.,]\d+)?$/.test(x) && /^-?\d+(?:[.,]\d+)?$/.test(y)
        ? Number(x.replace(",", ".")) - Number(y.replace(",", "."))
        : x.localeCompare(y, "ru", { numeric: true, sensitivity: "base" });
    return cmp * dir;
  });
}
export const typedField = (f: TableField | null | undefined): string => {
  const [t, l] = [
    String(f?.datatype ?? "").toUpperCase(),
    String(f?.leng ?? "").replace(/^0+/, ""),
  ];
  return l ? `${t}(${l})` : t;
};
export const escapeHtml = (t: string | null | undefined): string =>
  String(t ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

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
export const normalizeUnitObjectType = (type: string | null | undefined): string => {
  const u = trimS(type).toUpperCase();
  return u === "CLAS" ? "CLASS" : u === "PROG" ? "REPORT" : u || "CLASS";
};
export function normalizeInspectorDocument(
  raw: Partial<InspectorViewDocument> & {
    readonly kind?: "class" | "whereUsed" | "unit" | "fm" | undefined;
    readonly fm?: FmDiagnostics | undefined;
  },
  fallbackViewId?: string | undefined,
): InspectorViewDocument {
  const viewKind = raw.viewKind ?? raw.kind ?? "class";
  const viewId = raw.viewId ?? fallbackViewId;
  const functionName = raw.functionName ?? (viewKind === "fm" ? raw.objectName : undefined);
  const diagnostics = raw.diagnostics ?? raw.fm;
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
  return { ...raw, tableName: raw.tableName ?? raw.table ?? "", ...(viewId ? { viewId } : {}) };
}

const cleanStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const cleanInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && Math.trunc(v) >= 0 ? Math.trunc(v) : undefined;
function pickClean(
  r: Readonly<Record<string, unknown>>,
  sk: string,
  ik = "",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of sk.split(" "))
    if (k) {
      const v = cleanStr(r[k]);
      if (v !== undefined) out[k] = v;
    }
  for (const k of ik.split(" "))
    if (k) {
      const v = cleanInt(r[k]);
      if (v !== undefined) out[k] = v;
    }
  return out;
}
const mapNN = <T>(raw: unknown, fn: (x: unknown) => T | null): T[] =>
  Array.isArray(raw) ? raw.map(fn).filter((x): x is T => x !== null) : [];
const normLink = (raw: unknown): SapDdicLinkTarget | undefined => {
  if (!isRec(raw)) return undefined;
  const [t, n] = [cleanStr(raw.type)?.toUpperCase(), cleanStr(raw.name)?.toUpperCase()];
  return t && n ? { type: t, name: n } : undefined;
};
export function normalizeDdicDefinition(raw: unknown): SapDdicDefinition | undefined {
  if (!isRec(raw)) return undefined;
  const kind = cleanStr(raw.kind)?.toUpperCase();
  if (!kind || !"TTYP TABL STRU DTEL DOMA".split(" ").includes(kind)) return undefined;
  const tt = isRec(raw.tableType)
    ? ({
        ...pickClean(
          raw.tableType,
          "accessMode rowType rowKind dataType keyDef keyKind",
          "length decimals",
        ),
        ...(normLink(raw.tableType.rowTarget)
          ? { rowTarget: normLink(raw.tableType.rowTarget) }
          : {}),
        keyFields: mapNN<SapDdicKeyFieldInfo>(raw.tableType.keyFields, (i) =>
          isRec(i) && cleanStr(i.fieldName)
            ? ({
                fieldName: cleanStr(i.fieldName)!,
                ...pickClean(i, "dataElement dataType description", "length decimals"),
              } as SapDdicKeyFieldInfo)
            : null,
        ),
      } as SapDdicTableTypeInfo)
    : undefined;
  const de = isRec(raw.dataElement)
    ? ({
        ...pickClean(
          raw.dataElement,
          "domainName dataType searchHelp memoryId refKind",
          "length decimals outputLength",
        ),
        labels: mapNN<SapDdicFieldLabel>(raw.dataElement.labels, (i) => {
          if (!isRec(i)) return null;
          const [k, text, length] = [cleanStr(i.kind), cleanStr(i.text), cleanInt(i.length)];
          return k && text ? { kind: k, text, ...(length !== undefined ? { length } : {}) } : null;
        }),
      } as SapDdicDataElementInfo)
    : undefined;
  const dom = isRec(raw.domain)
    ? ({
        ...pickClean(
          raw.domain,
          "dataType conversionExit valueTable",
          "length decimals outputLength",
        ),
        lowercase: raw.domain.lowercase === true,
        signFlag: raw.domain.signFlag === true,
        fixedValues: mapNN<SapDdicFixedValue>(raw.domain.fixedValues, (i) => {
          if (!isRec(i)) return null;
          const [low, high, description] = [
            trimS(i.low),
            cleanStr(i.high),
            cleanStr(i.description),
          ];
          return low || high || description
            ? {
                low,
                ...(high !== undefined ? { high } : {}),
                ...(description !== undefined ? { description } : {}),
              }
            : null;
        }),
      } as SapDdicDomainInfo)
    : undefined;
  const comps = Array.isArray(raw.components)
    ? mapNN<SapDdicComponent>(raw.components, (i) => {
        if (!isRec(i) || !cleanStr(i.name)) return null;
        const typeTarget = normLink(i.typeTarget);
        return {
          name: cleanStr(i.name)!,
          isKey: i.isKey === true,
          isInclude: i.isInclude === true,
          ...(typeTarget ? { typeTarget } : {}),
          ...pickClean(i, "kind dataElement domainName dataType description", "length decimals"),
        } as SapDdicComponent;
      })
    : undefined;
  return {
    kind: kind as SapDdicKind,
    ...(typeof raw.active === "boolean" ? { active: raw.active } : {}),
    ...pickClean(raw, "tabClass deliveryClass enhancementCategory"),
    ...(tt ? { tableType: tt } : {}),
    ...(comps ? { components: comps } : {}),
    ...(de ? { dataElement: de } : {}),
    ...(dom ? { domain: dom } : {}),
  } as SapDdicDefinition;
}
export function normalizeSapObjectDetails(raw: SapObjectDetails): SapObjectDetails {
  const ddic = normalizeDdicDefinition(raw.ddic);
  return {
    type: trimS(raw.type),
    name: trimS(raw.name),
    ...pickClean(
      raw as unknown as Readonly<Record<string, unknown>>,
      "packageName description language",
    ),
    attributes: Array.isArray(raw.attributes)
      ? raw.attributes.map((i) => ({ label: trimS(i.label), value: trimS(i.value) }))
      : [],
    sections: Array.isArray(raw.sections)
      ? raw.sections.map((s) => {
          const entries = Array.isArray(s.entries)
            ? s.entries.map((e: SapObjectDetailsEntry) => ({
                name: trimS(e.name),
                detail: trimS(e.detail),
                description: trimS(e.description),
              }))
            : [];
          return { title: trimS(s.title), entries, total: cleanInt(s.total) ?? entries.length };
        })
      : [],
    ...(ddic !== undefined ? { ddic } : {}),
  } as SapObjectDetails;
}

export type SapEnvDisplayLabel = "DEV" | "DEV-D" | "TEST" | "PRD";
export const formatEnvLabel = (env: SapEnvironment): SapEnvDisplayLabel =>
  env === "DEV_DATA" ? "DEV-D" : env;
export const defaultEnvCapabilities = (env: SapEnvironment): SapEnvCapabilities => ({
  st22Dumps: true,
  stmsStatus: env !== "DEV_DATA",
  se16Read: env !== "PRD",
  readSource: env !== "PRD",
});
export const defaultEnvAccessMode = (env: SapEnvironment): SapLandscapeAccessMode =>
  env === "DEV" ? "read-write" : env === "PRD" ? "restricted" : "read-only";
export function resolveProfileEnvironment(
  p:
    | Pick<SettingsProfile, "system" | "client" | "baseUrl" | "credentialMode" | "environments">
    | Pick<Profile, "system" | "client" | "baseUrl" | "environments">
    | null
    | undefined,
  env: SapEnvironment,
): PublicLandscapeEnvironment | null {
  if (!p) return null;
  if (p.environments?.[env]) return p.environments[env]!;
  return env === "DEV"
    ? {
        env: "DEV",
        system: p.system,
        client: p.client,
        baseUrl: p.baseUrl ?? "",
        enabled: true,
        accessMode: "read-write",
        writable: true,
        credentialMode: "credentialMode" in p && p.credentialMode ? p.credentialMode : "stored",
        capabilities: defaultEnvCapabilities("DEV"),
      }
    : null;
}
export function formatSapLandscapeError(
  cause: unknown,
  env?: SapEnvironment | undefined,
  fallback = "Не удалось выполнить запрос к контуру SAP.",
): string {
  const lbl = env ? formatEnvLabel(env) : "выбранный контур";
  const code = isRec(cause) && "code" in cause ? String(cause.code ?? "") : "";
  const msg = cause instanceof Error && cause.message ? cause.message : "";
  const has = (k: string) => code === k || new RegExp(k, "i").test(msg);
  if (has("LANDSCAPE_CAPABILITY_DENIED"))
    return `Операция в контуре ${lbl} отключена в настройках ландшафта.`;
  if (has("LANDSCAPE_ENV_NOT_CONFIGURED")) return `Контур ${lbl} не настроен в профиле ландшафта.`;
  if (has("LANDSCAPE_ENV_UNKNOWN"))
    return "Контур SAP не определён. Проверьте настройки профиля ландшафта.";
  if (has("LANDSCAPE_WRITE_FORBIDDEN")) return `Запись в контур ${lbl} заблокирована на сервере.`;
  return msg || fallback;
}
export function normalizeSapEnvironment(v: unknown): SapEnvironment {
  const u = trimS(v).toUpperCase();
  if (/^DEV[-_ ]?(?:DATA|D)$/.test(u) || u === "DEVDATA") return "DEV_DATA";
  if (u === "PRD" || u === "PROD") return "PRD";
  return u === "TEST" || u === "QAS" ? "TEST" : "DEV";
}
export function normalizeSapEnvironmentTone(v: unknown): "dev" | "test" | "prd" {
  const l = trimS(v).toLowerCase();
  return l === "prd" || l === "prod" ? "prd" : l === "test" || l === "qas" ? "test" : "dev";
}
export function normalizeDiffEnvironmentTone(v: unknown): "dev" | "test" | "prd" | "neutral" {
  const l = trimS(v).toLowerCase();
  return !l || l === "neutral" ? "neutral" : normalizeSapEnvironmentTone(l);
}
