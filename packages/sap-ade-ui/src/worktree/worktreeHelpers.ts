import {
  asJsonObject,
  batchTransport,
  formatTarget,
  formatTransportLine,
  getPlanOutcome,
  isNewTransportSentinel,
  operationName,
  parsePlanErrorFields,
  planTransport,
  readDiffDocument,
  targetTone,
  type AgentReview,
  type AvailableProfile,
  type BatchStep,
  type Collision,
  type DiffSnapshotPayload,
  type Plan,
  type TargetProfile,
  type WhereUsedResult,
} from "../core/models";
import { normalizeSapTransportCode } from "../core/chatBridge";
import { SapRpcError } from "../core/sapApiClient";
import type {
  SapAttachRequest,
  SapLocalFileChange,
  SapLocalFormatResult,
  SapLocalMergeResult,
  SapObjectChangeEntry,
  SapPackageGroup,
  SapPackageNode,
  SapReviewDiffOpened,
  SapRollbackPreviewResult,
  SapTransportDetails,
  SapTransportObject,
  SapWhereUsedResult,
  SapWorkspacePackagesResult,
} from "../core/sapRpcTypes";

export const objectKeyOf = (type: string, name: string): string => `${type}:${name}`;

export function parseObjectKey(
  value: string | null | undefined,
): { readonly type: string; readonly name: string } | null {
  if (!value) return null;
  const separator = value.indexOf(":");
  if (separator <= 0) return null;
  const type = value.slice(0, separator).trim();
  const name = value.slice(separator + 1).trim();
  return type && name ? { type, name } : null;
}

export function errorText(error: unknown, fallback = "Операция не выполнена."): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function gatewayHost(baseUrl?: string | undefined): string {
  if (!baseUrl) return "";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export interface AttachmentProfileOption {
  readonly value: string;
  readonly label: string;
  readonly unverified: boolean;
  readonly profile: AvailableProfile;
}

/**
 * Duplicate routes are legal only across distinct gateway hosts, so the profile label
 * falls back to the gateway host whenever a route would otherwise be ambiguous.
 */
export function attachmentProfileOptions(
  profiles: readonly AvailableProfile[],
): AttachmentProfileOption[] {
  const route = (entry: AvailableProfile) => `${entry.system}/${entry.client}`.toLocaleLowerCase();
  const target = (entry: AvailableProfile) => formatTarget(entry).toLocaleLowerCase();
  return profiles.map((entry) => {
    const sameTarget = profiles.some(
      (candidate) => candidate.id !== entry.id && target(candidate) === target(entry),
    );
    const sameRoute = profiles.some(
      (candidate) => candidate.id !== entry.id && route(candidate) === route(entry),
    );
    const distinctGateway = profiles.some(
      (candidate) =>
        candidate.id !== entry.id &&
        route(candidate) === route(entry) &&
        (candidate.baseUrl ?? "") !== (entry.baseUrl ?? ""),
    );
    const host = gatewayHost(entry.baseUrl);
    const sameHost =
      Boolean(host) &&
      profiles.some(
        (candidate) =>
          candidate.id !== entry.id &&
          (target(candidate) === target(entry) || route(candidate) === route(entry)) &&
          gatewayHost(candidate.baseUrl).toLocaleLowerCase() === host.toLocaleLowerCase() &&
          (candidate.baseUrl ?? "") !== (entry.baseUrl ?? ""),
      );
    const gateway = sameHost
      ? (entry.baseUrl ?? "")
      : sameTarget || (sameRoute && distinctGateway)
        ? host
        : "";
    const unverified = entry.verification === "unverified";
    return {
      value: entry.id,
      label: [formatTarget(entry), gateway, unverified ? "Требуется проверка" : ""]
        .filter(Boolean)
        .join(" · "),
      unverified,
      profile: entry,
    };
  });
}

export function expectedRouteOf(
  profile: AvailableProfile,
): (TargetProfile & { readonly baseUrl?: string | undefined }) | undefined {
  return profile.baseUrl
    ? { system: profile.system, client: profile.client, baseUrl: profile.baseUrl }
    : undefined;
}

export function attachParams(workspaceId: string, profile: AvailableProfile): SapAttachRequest {
  const route = expectedRouteOf(profile);
  return {
    workspaceId,
    profileId: profile.id,
    ...(route ? { expectedRoute: route } : {}),
  };
}

export function collisionEntries(
  collisions: readonly Collision[],
): { readonly key: string; readonly text: string }[] {
  return collisions.map((collision) => ({
    key: `${collision.siblingWorkspaceId}:${collision.objectType}:${collision.objectName}`,
    text: [
      collision.objectType,
      collision.objectName,
      ...(collision.methods?.length ? [collision.methods.join(", ")] : []),
      collision.siblingName,
    ].join(" · "),
  }));
}

export function payloadFromRawText(
  rawText: string,
  state?: string | undefined,
): DiffSnapshotPayload | null {
  if (!rawText.trim()) return null;
  try {
    const document = readDiffDocument(rawText);
    return { ...document, rawText, ...(state ? { state } : {}) };
  } catch {
    return null;
  }
}

export interface ChangeGlyph {
  readonly glyph: string;
  readonly tone: "danger" | "muted" | "success" | "warning";
  readonly label: string;
}

export function objectChangeGlyph(change: SapObjectChangeEntry | undefined): ChangeGlyph | null {
  if (!change) return null;
  if (change.state === "committed") {
    return { glyph: "✓", tone: "success", label: "зафиксировано в Git" };
  }
  if (change.kind === "added") return { glyph: "+", tone: "success", label: "объект добавлен" };
  if (change.kind === "deleted") return { glyph: "-", tone: "danger", label: "объект удалён" };
  return { glyph: "M", tone: "warning", label: "незафиксированные изменения" };
}

export function buildPackageTreeFromWorkspacePackages(
  result: SapWorkspacePackagesResult,
  objectsByGroup: ReadonlyMap<string, readonly SapTransportObject[]>,
  childGroupsByParent?: ReadonlyMap<string, readonly SapPackageGroup[]>,
): SapPackageNode[] {
  const buildNodes = (
    groups: readonly SapPackageGroup[],
    ancestors: ReadonlySet<string>,
  ): SapPackageNode[] =>
    groups.map((group) => {
      const groupKey = group.name ?? "";
      const label = group.name ?? "Без пакета";
      const items = objectsByGroup.get(groupKey) ?? [];
      const objectChildren: SapPackageNode[] = items.map((item) => ({
        name: item.name,
        type: item.type,
        transport: item.transports?.[0] ?? null,
      }));
      const nestedGroups =
        childGroupsByParent && !ancestors.has(groupKey)
          ? (childGroupsByParent.get(groupKey) ?? [])
          : [];
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(groupKey);
      const subPackageChildren =
        nestedGroups.length > 0 ? buildNodes(nestedGroups, nextAncestors) : [];
      const transport =
        items[0]?.transports?.[0] ??
        subPackageChildren.find((child) => child.transport)?.transport ??
        null;
      return {
        name: label,
        type: "DEVC",
        transport,
        children: [...objectChildren, ...subPackageChildren],
        incomplete: items.length < group.total,
      };
    });

  const groups = Array.isArray(result.groups) ? result.groups : [];
  return buildNodes(groups, new Set());
}

export interface PackageObject {
  readonly type: string;
  readonly name: string;
  readonly packageName?: string | undefined;
  readonly transport?: string | null | undefined;
}

export interface PackageLike {
  readonly name: string;
  readonly type: string;
  readonly children?: readonly PackageLike[] | undefined;
  readonly transport?: string | null | undefined;
}

export function packageObjects(
  nodes: readonly PackageLike[],
  packageName?: string | undefined,
): PackageObject[] {
  return nodes.flatMap((node) => {
    const children = node.children ?? [];
    if (children.length > 0) return packageObjects(children, node.name);
    return [
      {
        type: node.type,
        name: node.name,
        ...(packageName !== undefined ? { packageName } : {}),
        transport: node.transport ?? null,
      },
    ];
  });
}

export function collectPackageNames(nodes: readonly PackageLike[]): string[] {
  return nodes.flatMap((node) => {
    const children = node.children ?? [];
    return children.length > 0 ? [node.name, ...collectPackageNames(children)] : [];
  });
}

export function transportStatusLabel(status: "D" | "R"): string {
  return status === "D" ? "Изменяемый" : "Выпущен";
}

export interface ApprovalProof {
  readonly token: string;
  readonly reviewDigest: string;
  readonly canApprove: boolean;
}

export const uncertainOutcomeMessage = "Итог операции неизвестен. Сверьте состояние в SAP и CTS.";
export const incompleteComparisonMessage =
  "Сравнение неполное. Проверьте изменения перед подтверждением.";

export function proofFromReviewDiff(
  review: SapReviewDiffOpened | null | undefined,
): ApprovalProof | null {
  if (!review?.token || !review.reviewDigest) return null;
  return {
    token: review.token,
    reviewDigest: review.reviewDigest,
    canApprove: review.canApprove === true,
  };
}

export function proofFromPayload(payload: DiffSnapshotPayload): ApprovalProof | null {
  if (!payload.token || !payload.reviewDigest) return null;
  return {
    token: payload.token,
    reviewDigest: payload.reviewDigest,
    canApprove: payload.approval?.canApprove !== false && payload.stale !== true,
  };
}

export function isUncertainFailure(error: unknown): boolean {
  return (
    error instanceof SapRpcError &&
    (!error.deterministicRejection || error.reviewState === "unknown")
  );
}

const uncertainStates = new Set(["unknown", "submitted", "partial", "conflict", "partial_stopped"]);

export function isUncertainState(state: string | null | undefined): boolean {
  return state !== null && state !== undefined && uncertainStates.has(state);
}

export function extractFailedPreflightMessage(error: Plan["error"]): string {
  const fields = parsePlanErrorFields(error);
  if (!fields) return "Ошибка проверки до записи в SAP";
  const primary = fields.message || fields.detail;
  if (primary && fields.nextAction && !primary.includes(fields.nextAction)) {
    return `${primary} ${fields.nextAction}`;
  }
  return primary || fields.nextAction || "Ошибка проверки до записи в SAP";
}

export function publishGate(
  proof: ApprovalProof | null,
  diffOpened: boolean,
  busy: boolean,
): { readonly canSubmit: boolean; readonly reason: string } {
  if (busy) return { canSubmit: false, reason: "Операция выполняется." };
  if (!proof) return { canSubmit: false, reason: "Подготовьте загрузку и откройте Diff SAP." };
  if (!diffOpened)
    return {
      canSubmit: false,
      reason: "Откройте и проверьте Diff SAP перед подтверждением.",
    };
  if (!proof.canApprove) {
    return { canSubmit: false, reason: incompleteComparisonMessage };
  }
  return { canSubmit: true, reason: "" };
}

export function operationConfirmGate(
  plan: Plan,
  proof: ApprovalProof | null,
): { readonly canConfirm: boolean; readonly reason: string } {
  if (plan.state !== "pending") {
    return { canConfirm: false, reason: getPlanOutcome(plan.state).label };
  }
  if (!proof?.token || !proof.reviewDigest) {
    return {
      canConfirm: false,
      reason: "Откройте Diff SAP: подтверждение без снимка сравнения запрещено.",
    };
  }
  if (!proof.canApprove) {
    return { canConfirm: false, reason: incompleteComparisonMessage };
  }
  return { canConfirm: true, reason: "" };
}

export function operationTarget(plan: Plan): {
  readonly type: string;
  readonly name: string;
} {
  const preview = asJsonObject(plan.preview);
  const summary = asJsonObject(plan.summary);
  const target = asJsonObject(preview?.target ?? summary?.target);
  const packageName =
    typeof preview?.packageName === "string"
      ? preview.packageName
      : typeof summary?.packageName === "string"
        ? summary.packageName
        : undefined;
  const name =
    typeof target?.name === "string" && target.name
      ? target.name
      : (packageName ?? (typeof preview?.text === "string" ? preview.text : ""));
  const type =
    typeof target?.type === "string" && target.type ? target.type : packageName ? "DEVC" : "";
  return { type, name };
}

export function operationTransport(plan: Plan): string {
  return formatTransportLine(planTransport(plan)) ?? "";
}

export interface BatchRecovery {
  readonly failed: BatchStep | null;
  readonly uncertain: BatchStep | null;
  readonly remaining: number;
  readonly canPrepareRemaining: boolean;
  readonly createdTransport: string | null;
  readonly createdTask: string | null;
  readonly reusesCreatedTransport: boolean;
}

export function batchRecovery(plan: Plan): BatchRecovery {
  const steps = plan.steps ?? [];
  const failedIndex =
    typeof plan.failedStepIndex === "number" && plan.failedStepIndex >= 0
      ? plan.failedStepIndex
      : -1;
  const uncertainIndex =
    typeof plan.uncertainStepIndex === "number" && plan.uncertainStepIndex >= 0
      ? plan.uncertainStepIndex
      : -1;
  const failed = failedIndex >= 0 ? (steps[failedIndex] ?? null) : null;
  const uncertain = uncertainIndex >= 0 ? (steps[uncertainIndex] ?? null) : null;
  const createdTransport =
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
      ? plan.createdTransport.trim()
      : null;
  const createdTask =
    typeof plan.createdTask === "string" && plan.createdTask.trim()
      ? plan.createdTask.trim()
      : null;
  return {
    failed,
    uncertain,
    remaining: Math.max(0, failedIndex >= 0 ? steps.length - failedIndex : steps.length),
    canPrepareRemaining: plan.state === "partial_stopped" && plan.canPrepareRemaining === true,
    createdTransport,
    createdTask,
    reusesCreatedTransport:
      plan.state === "partial_stopped" && createdTransport !== null && failedIndex > 0,
  };
}

export type BatchPipelineStageId = "transport" | "packages_ddic" | "code" | "activation";
export type BatchPipelineStageStatus = "pending" | "running" | "confirmed" | "failed" | "unknown";

export interface BatchPipelineStage {
  readonly id: BatchPipelineStageId;
  readonly label: string;
  readonly count: number;
  readonly confirmedCount: number;
  readonly status: BatchPipelineStageStatus;
  readonly detail?: string | undefined;
}

const packagesDdicTargetTypes = new Set([
  "DEVC",
  "DOMA",
  "DTEL",
  "STRUCTURE",
  "STRU",
  "TABL",
  "VIEW",
  "TTYP",
  "ENQU",
  "SHLP",
]);

export interface TransportDescriptionTaskChange {
  readonly trkorr: string;
  readonly oldText: string;
  readonly text: string;
}

export interface TransportDescriptionChangePreview {
  readonly transport: string;
  readonly parentTransport?: string | undefined;
  readonly isTask: boolean;
  readonly oldText: string;
  readonly newText: string;
  readonly affectedTasks: readonly TransportDescriptionTaskChange[];
}

export function extractTransportDescriptionChange(
  plan: Plan,
): TransportDescriptionChangePreview | null {
  if (plan.name !== "sap_update_transport_description") {
    return null;
  }
  const preview = asJsonObject(plan.preview);
  const summary = asJsonObject(plan.summary);
  const rawTransport =
    (typeof preview?.transport === "string" && preview.transport.trim()) ||
    (typeof summary?.transport === "string" && summary.transport.trim()) ||
    "";
  const rawNewText =
    (typeof preview?.text === "string" && preview.text.trim()) ||
    (typeof summary?.text === "string" && summary.text.trim()) ||
    "";
  if (!rawTransport && !rawNewText) {
    return null;
  }
  const rawOldText = typeof preview?.oldText === "string" ? preview.oldText.trim() : "";
  const rawParent =
    typeof preview?.parentTransport === "string" && preview.parentTransport.trim()
      ? preview.parentTransport.trim().toUpperCase()
      : undefined;
  const isTask = preview?.isTask === true || Boolean(rawParent);
  const rawTasks = Array.isArray(preview?.affectedTasks) ? preview.affectedTasks : [];
  const affectedTasks: TransportDescriptionTaskChange[] = [];
  for (const item of rawTasks) {
    const obj = asJsonObject(item);
    const trkorr = typeof obj?.trkorr === "string" ? obj.trkorr.trim().toUpperCase() : "";
    if (!trkorr) continue;
    affectedTasks.push({
      trkorr,
      oldText: typeof obj?.oldText === "string" ? obj.oldText.trim() : "",
      text: typeof obj?.text === "string" ? obj.text.trim() : rawNewText,
    });
  }
  return {
    transport: rawTransport.toUpperCase(),
    ...(rawParent ? { parentTransport: rawParent } : {}),
    isTask,
    oldText: rawOldText,
    newText: rawNewText,
    affectedTasks,
  };
}

export function classifyBatchStepStage(step: BatchStep): BatchPipelineStageId {
  const targetType = step.target?.type?.toUpperCase() ?? "";
  const subTier = String(step.subTier ?? "");
  if (
    step.name === "sap_create_transport" ||
    step.name === "sap_create_transport_task" ||
    step.name === "sap_update_transport_description" ||
    targetType === "TRKORR" ||
    subTier === "0a"
  ) {
    return "transport";
  }
  if (
    step.name === "sap_activate" ||
    step.name === "sap_record_object" ||
    targetType === "ACTIVATE" ||
    targetType === "RECORD" ||
    step.tier === 8 ||
    subTier === "7e" ||
    subTier === "8"
  ) {
    return "activation";
  }
  if (
    step.name === "sap_create_package" ||
    step.name === "sap_write_ddic" ||
    step.name === "sap_patch_structure" ||
    step.name === "sap_move_object_package" ||
    packagesDdicTargetTypes.has(targetType) ||
    (typeof step.tier === "number" && step.tier >= 0 && step.tier <= 3)
  ) {
    return "packages_ddic";
  }
  return "code";
}

const stageOrder: readonly BatchPipelineStageId[] = [
  "transport",
  "packages_ddic",
  "code",
  "activation",
];

function stageLabel(id: BatchPipelineStageId, steps: readonly BatchStep[]): string {
  switch (id) {
    case "transport":
      return steps[0]?.index === 0 ? "Шаг 1: Запрос (+ задача)" : "Запрос (+ задача)";
    case "packages_ddic":
      return "Пакеты / DDIC";
    case "code":
      return "Классы / части / ФМ";
    case "activation":
      return steps.every((step) => step.name === "sap_record_object")
        ? "Запись в CTS"
        : "Активация";
  }
}

export function batchPipelineStages(
  plan: Plan,
  liveStepStates?: readonly string[] | undefined,
): BatchPipelineStage[] {
  const steps = plan.steps ?? [];
  if (steps.length === 0) return [];
  const grouped = new Map<BatchPipelineStageId, BatchStep[]>();
  for (const step of steps) {
    const id = classifyBatchStepStage(step);
    const list = grouped.get(id);
    if (list) list.push(step);
    else grouped.set(id, [step]);
  }
  const createdTransport =
    typeof plan.createdTransport === "string" &&
    plan.createdTransport.trim() &&
    !isNewTransportSentinel(plan.createdTransport)
      ? plan.createdTransport.trim()
      : null;
  const createdTask =
    typeof plan.createdTask === "string" && plan.createdTask.trim()
      ? plan.createdTask.trim()
      : null;

  return stageOrder.flatMap((id) => {
    const stageSteps = grouped.get(id);
    if (!stageSteps || stageSteps.length === 0) return [];
    const states = stageSteps.map((step) => liveStepStates?.[step.index] ?? step.state);
    const confirmedCount = states.filter((state) => state === "confirmed").length;
    const status: BatchPipelineStageStatus = states.some((state) => state === "running")
      ? "running"
      : states.some((state) => state === "unknown" || state === "submitted")
        ? "unknown"
        : states.some((state) => state === "failed_preflight")
          ? "failed"
          : confirmedCount === stageSteps.length
            ? "confirmed"
            : "pending";
    const detail =
      id === "transport" && createdTransport
        ? createdTask
          ? `${createdTransport} · ${createdTask}`
          : createdTransport
        : undefined;
    return [
      {
        id,
        label: stageLabel(id, stageSteps),
        count: stageSteps.length,
        confirmedCount,
        status,
        ...(detail ? { detail } : {}),
      },
    ];
  });
}

export function formatBatchStepLabel(
  step: BatchStep,
  plan: Plan,
): { readonly primary: string; readonly secondary?: string | undefined } {
  if (step.name === "sap_create_transport") {
    const createdTransport =
      typeof plan.createdTransport === "string" &&
      plan.createdTransport.trim() &&
      !isNewTransportSentinel(plan.createdTransport)
        ? plan.createdTransport.trim()
        : step.target && !isNewTransportSentinel(step.target.name)
          ? step.target.name
          : "";
    const createdTask =
      typeof plan.createdTask === "string" && plan.createdTask.trim()
        ? plan.createdTask.trim()
        : "";
    return {
      primary: "Создание запроса (+ задача)",
      secondary: createdTransport
        ? createdTask
          ? `${createdTransport} · задача ${createdTask}`
          : createdTransport
        : "Новый запрос Workbench",
    };
  }
  if (step.name === "sap_update_transport_description") {
    const trkorr =
      step.target?.name && !isNewTransportSentinel(step.target.name)
        ? step.target.name
        : step.transport && !isNewTransportSentinel(step.transport)
          ? step.transport
          : "";
    return {
      primary: "Изменение описания запроса",
      ...(trkorr ? { secondary: trkorr } : {}),
    };
  }
  const primary = step.target
    ? `${step.target.type} ${step.target.name}`
    : operationName(step.name);
  const secondary =
    step.tierLabel?.trim() ||
    (step.target && step.name !== "sap_write_source" ? operationName(step.name) : undefined);
  return {
    primary,
    ...(secondary && secondary !== primary ? { secondary } : {}),
  };
}

export function rollbackGate(preview: SapRollbackPreviewResult | null): {
  readonly canApply: boolean;
  readonly reason: string;
  readonly count: number;
} {
  if (!preview) return { canApply: false, reason: "Подготовьте предпросмотр отката.", count: 0 };
  const files = Array.isArray(preview.files) ? preview.files : [];
  const count = files.length;
  if (!preview.id) return { canApply: false, reason: "Нет изменений для отката.", count };
  if (count === 0) {
    return { canApply: false, reason: "Нет изменений для отката.", count };
  }
  return { canApply: true, reason: "", count };
}

export function agentPrepareGate(
  selectedTransport: string,
  transports: readonly SapTransportDetails[],
): { readonly canPrepare: boolean; readonly reason: string } {
  if (transports.length === 0) {
    return {
      canPrepare: false,
      reason: "Привяжите изменяемый запрос на вкладке «Запросы».",
    };
  }
  const chosen = transports.find((transport) => transport.number === selectedTransport);
  if (!chosen) return { canPrepare: false, reason: "Выберите запрос для предложения агента." };
  if (chosen.status === "R") return { canPrepare: false, reason: "Запрос уже выпущен." };
  return { canPrepare: true, reason: "" };
}

export function isPrdProfile(profile: TargetProfile): boolean {
  return targetTone(`${profile.system} ${profile.label ?? ""}`) === "danger";
}

const tableTypes = new Set(["TABL", "VIEW", "STRU", "STRUCTURE"]);
const classTypes = new Set(["CLAS", "INTF", "CLASS", "INTERFACE"]);
const unitTypes = new Set(["CLAS", "PROG", "FUGR", "CLASS", "REPORT"]);
const definitionTypes = new Set([
  "TABL",
  "STRU",
  "STRUCTURE",
  "DOMA",
  "DTEL",
  "TTYP",
  "VIEW",
  "ENQU",
  "SHLP",
  "MSAG",
]);

export const isTableObject = (type: string): boolean => tableTypes.has(type.toUpperCase());
export const isClassObject = (type: string): boolean => classTypes.has(type.toUpperCase());
export const isUnitObject = (type: string): boolean => unitTypes.has(type.toUpperCase());
export const isDefinitionObject = (type: string): boolean =>
  definitionTypes.has(type.toUpperCase());
export const isCustomerFunction = (type: string, name: string): boolean => {
  const code = type.toUpperCase();
  return (code === "FUNC" || code === "FUNCTION") && /^[ZY][A-Z0-9_]{0,29}$/i.test(name);
};

export function formatResultLabel(result: SapLocalFormatResult): string {
  const changed =
    result.changedCount > 0 ||
    (Array.isArray(result.files) && result.files.some((file) => file.changed));
  return changed ? "Формат изменил файл." : "Формат не изменил файл.";
}

export function mergeSummary(result: SapLocalMergeResult): {
  readonly tone: "muted" | "success" | "warning";
  readonly text: string;
} {
  if (result.status === "unchanged") {
    return {
      tone: "muted",
      text: result.message || "Объединение не требуется · файл совпадает с SAP",
    };
  }
  if (result.status === "conflicts" || result.conflicts > 0) {
    return {
      tone: "warning",
      text: result.message || `Конфликтов: ${result.conflicts} · проверьте объединённый текст`,
    };
  }
  return { tone: "success", text: result.message || "Объединено без конфликтов" };
}

export function isMethodPath(path: string): boolean {
  return /\.clas\.abap$/i.test(path);
}

export function publishKindFor(
  files: readonly SapLocalFileChange[],
): "method" | "source" | "batch" {
  if (files.length > 1) return "batch";
  const first = files[0];
  return first && isMethodPath(first.path) ? "method" : "source";
}

export function resolvePublishTransport(
  file: SapLocalFileChange,
  choices: Readonly<Record<string, string>>,
  transports: readonly SapTransportDetails[],
): string {
  const modifiable = transports.filter((transport) => transport.status === "D");
  const base = file.baseTransport;
  if (base && modifiable.some((transport) => transport.number === base)) return base;
  const chosen = choices[file.path];
  if (chosen && modifiable.some((transport) => transport.number === chosen)) return chosen;
  return modifiable[0]?.number ?? "";
}

export function mergeChangeCatalogue(
  current: Readonly<Record<string, SapLocalFileChange>>,
  changes: readonly SapLocalFileChange[],
): Record<string, SapLocalFileChange> {
  const next = { ...current };
  for (const change of changes) next[change.path] = change;
  return next;
}

export function selectedChangesOf(
  catalogue: Readonly<Record<string, SapLocalFileChange>>,
  selected: Iterable<string>,
): SapLocalFileChange[] {
  const resolved: SapLocalFileChange[] = [];
  for (const path of selected) {
    const change = catalogue[path];
    if (change) resolved.push(change);
  }
  return resolved;
}

export function argsFileMissing(plan: Plan, argsFile: string): boolean {
  return plan.recoveryArgsFileRequired === true && !argsFile.trim();
}

export function localFileName(path: string): string {
  const parts = path.split("/");
  return parts.at(-1) ?? path;
}

export function toWhereUsedResult(result: SapWhereUsedResult): WhereUsedResult {
  return {
    hits: result.hits.map((hit) => ({
      objectType: hit.objectType,
      objectName: hit.objectName,
      ...(hit.include !== undefined ? { include: hit.include } : {}),
      ...(hit.evidenceStatus !== undefined ? { evidenceStatus: hit.evidenceStatus } : {}),
      ...(hit.sourceReadError !== undefined ? { sourceReadError: hit.sourceReadError } : {}),
      ...(hit.sourceLineCount !== undefined ? { sourceLineCount: hit.sourceLineCount } : {}),
      ...(hit.snippets !== undefined
        ? {
            snippets: hit.snippets.map((snippet) => ({
              ...(snippet.snippet !== undefined ? { snippet: snippet.snippet } : {}),
              ...(snippet.snippetStartLine !== undefined
                ? { snippetStartLine: snippet.snippetStartLine }
                : {}),
              ...(snippet.lineNumber !== undefined ? { lineNumber: snippet.lineNumber } : {}),
            })),
          }
        : {}),
    })),
  };
}

export type BlockerKind = "operation_plan" | "method_publish" | "source_publish";

export interface BlockerRef {
  readonly kind: BlockerKind;
  readonly id: string;
  readonly workspaceId: string;
  readonly title?: string | undefined;
  readonly displayRef?: string | undefined;
  readonly state?: string | undefined;
  readonly diagnostic?: string | undefined;
  readonly uncertainStepIndex?: number | undefined;
}

export interface ReconcileBannerState {
  readonly message: string;
  readonly blocker?: BlockerRef | undefined;
}

export type ReconcileTarget =
  | {
      readonly kind: "operation_plan";
      readonly id: string;
      readonly workspaceId: string;
      readonly plan?: Plan | undefined;
      readonly blocker?: BlockerRef | undefined;
    }
  | {
      readonly kind: "method_publish";
      readonly id: string;
      readonly workspaceId: string;
      readonly blocker?: BlockerRef | undefined;
    }
  | {
      readonly kind: "source_publish";
      readonly id: string;
      readonly workspaceId: string;
      readonly blocker?: BlockerRef | undefined;
    }
  | { readonly kind: "reload" };

export function isUnresolvedOperationError(error: unknown): boolean {
  return error instanceof SapRpcError && error.code === "SAP_OPERATION_UNRESOLVED";
}

export type WorktreeActionErrorKind = "blocker" | "uncertain" | "stale" | "pre_send";

export interface ClassifiedWorktreeActionError {
  readonly kind: WorktreeActionErrorKind;
  readonly message: string;
  readonly retryable: boolean;
}

export function isStaleActionError(error: unknown): error is SapRpcError {
  return (
    error instanceof SapRpcError && (error.reviewState === "stale" || error.code === "STALE_SOURCE")
  );
}

export function classifyWorktreeActionError(cause: unknown): ClassifiedWorktreeActionError {
  const message = errorText(cause);
  if (isUnresolvedOperationError(cause)) {
    return { kind: "blocker", message, retryable: false };
  }
  if (isUncertainFailure(cause)) {
    return { kind: "uncertain", message, retryable: false };
  }
  if (isStaleActionError(cause)) {
    return { kind: "stale", message, retryable: true };
  }
  return { kind: "pre_send", message, retryable: true };
}

function isBlockerKind(value: unknown): value is BlockerKind {
  return value === "operation_plan" || value === "method_publish" || value === "source_publish";
}

function nonEmptyTrimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function extractBlockerRef(error: unknown): BlockerRef | null {
  if (!(error instanceof SapRpcError)) return null;
  const details = asJsonObject(error.details);
  const raw = asJsonObject(details?.blocker);
  if (!raw) return null;
  if (!isBlockerKind(raw.kind)) return null;
  const id = nonEmptyTrimmed(raw.id);
  const workspaceId = nonEmptyTrimmed(raw.workspaceId) ?? "";
  if (!id) return null;
  const title = nonEmptyTrimmed(raw.title);
  const displayRef = nonEmptyTrimmed(raw.displayRef);
  const state = nonEmptyTrimmed(raw.state);
  const diagnostic = nonEmptyTrimmed(raw.diagnostic);
  const uncertainStepIndex =
    typeof raw.uncertainStepIndex === "number" && Number.isFinite(raw.uncertainStepIndex)
      ? raw.uncertainStepIndex
      : undefined;
  return {
    kind: raw.kind,
    id,
    workspaceId,
    ...(title ? { title } : {}),
    ...(displayRef ? { displayRef } : {}),
    ...(state ? { state } : {}),
    ...(diagnostic ? { diagnostic } : {}),
    ...(uncertainStepIndex !== undefined ? { uncertainStepIndex } : {}),
  };
}

const blockerStateLabels: Readonly<Record<string, string>> = {
  unknown: "итог неизвестен",
  submitted: "отправлено",
  partial_stopped: "остановлено частично",
  failed_preflight: "ошибка проверки",
  pending: "ожидает",
};

export function formatBlockerBannerMessage(
  blocker: BlockerRef | null,
  fallbackMessage: string,
): string {
  if (!blocker) {
    return fallbackMessage.trim() || uncertainOutcomeMessage;
  }
  const refAndTitle = [blocker.displayRef, blocker.title].filter(Boolean).join(" · ");
  const stateLabel = blocker.state ? (blockerStateLabels[blocker.state] ?? blocker.state) : "";
  const headerBase = refAndTitle
    ? `Блокирующая заявка ${refAndTitle}`
    : "Есть незавершённая блокирующая заявка";
  const header = stateLabel ? `${headerBase} (${stateLabel})` : headerBase;
  const diagnostic = blocker.diagnostic?.trim();
  return diagnostic ? `${header}: ${diagnostic}` : `${header}.`;
}

export function formatUncertainFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message.trim() : "";
  if (!detail || detail === uncertainOutcomeMessage) {
    return uncertainOutcomeMessage;
  }
  return `${detail} ${uncertainOutcomeMessage}`;
}

export const defaultNotSubmittedReconcileMessage =
  "Изменение не отправлялось в SAP. Можно выполнить проверку.";

export function isPendingReconcileResult(result: {
  readonly state: string;
  readonly notSubmitted?: boolean | undefined;
}): boolean {
  return result.notSubmitted === true || result.state === "pending";
}

const PENDING_BATCH_TRANSPORT_PLAN_STATES: ReadonlySet<string> = new Set([
  "pending",
  "submitted",
  "unknown",
  "partial_stopped",
]);

export function collectPendingBatchTransportNumbers(plans: readonly Plan[]): ReadonlySet<string> {
  const result = new Set<string>();
  for (const plan of plans) {
    if (!PENDING_BATCH_TRANSPORT_PLAN_STATES.has(plan.state)) continue;
    const summary = asJsonObject(plan.summary);
    const summaryTransports = Array.isArray(summary?.transports)
      ? summary.transports.filter((value): value is string => typeof value === "string")
      : [];
    const candidates = [
      batchTransport(plan),
      typeof plan.createdTransport === "string" ? plan.createdTransport : "",
      ...summaryTransports,
    ];
    for (const raw of candidates) {
      const code = normalizeSapTransportCode(raw);
      if (code) result.add(code);
    }
  }
  return result;
}

export function resolvePlanWorkspaceId(
  plan: Plan,
  currentWorkspaceId: string,
  explicitWorkspaceId?: string | undefined,
): string {
  return explicitWorkspaceId || plan.scope?.workspaceId || currentWorkspaceId;
}

export function syntheticPlanFromBlocker(blocker: BlockerRef): Plan {
  return {
    id: blocker.id,
    kind: "batch",
    name: blocker.title ?? blocker.displayRef ?? blocker.id,
    preview: {},
    state: blocker.state === "submitted" ? "submitted" : "unknown",
    scope: { workspaceId: blocker.workspaceId },
    ...(blocker.displayRef ? { displayRef: blocker.displayRef } : {}),
    ...(blocker.uncertainStepIndex !== undefined
      ? { uncertainStepIndex: blocker.uncertainStepIndex }
      : {}),
  };
}

export function resolveReconcileTarget(input: {
  readonly workspaceId: string;
  readonly bannerBlocker?: BlockerRef | undefined;
  readonly uncertainPlanIds: ReadonlySet<string>;
  readonly plans: readonly Plan[] | null;
  readonly reviewProposal?: AgentReview | undefined;
}): ReconcileTarget {
  const { workspaceId, bannerBlocker, uncertainPlanIds, plans, reviewProposal } = input;
  if (bannerBlocker?.id) {
    const targetWorkspaceId = bannerBlocker.workspaceId || workspaceId;
    if (bannerBlocker.kind === "operation_plan") {
      const matched =
        targetWorkspaceId === workspaceId
          ? (plans ?? []).find((candidate) => candidate.id === bannerBlocker.id)
          : undefined;
      return {
        kind: "operation_plan",
        id: bannerBlocker.id,
        workspaceId: targetWorkspaceId,
        ...(matched ? { plan: matched } : {}),
        blocker: bannerBlocker,
      };
    }
    if (bannerBlocker.kind === "method_publish") {
      return {
        kind: "method_publish",
        id: bannerBlocker.id,
        workspaceId: targetWorkspaceId,
        blocker: bannerBlocker,
      };
    }
    return {
      kind: "source_publish",
      id: bannerBlocker.id,
      workspaceId: targetWorkspaceId,
      blocker: bannerBlocker,
    };
  }

  const localUncertain = (plans ?? []).find((candidate) => uncertainPlanIds.has(candidate.id));
  if (localUncertain) {
    return {
      kind: "operation_plan",
      id: localUncertain.id,
      workspaceId,
      plan: localUncertain,
    };
  }

  const serverUncertain = (plans ?? []).find(
    (candidate) => candidate.state === "unknown" || candidate.state === "submitted",
  );
  if (serverUncertain) {
    return {
      kind: "operation_plan",
      id: serverUncertain.id,
      workspaceId,
      plan: serverUncertain,
    };
  }

  if (reviewProposal) {
    return {
      kind: "method_publish",
      id: reviewProposal.id,
      workspaceId,
    };
  }

  return { kind: "reload" };
}
