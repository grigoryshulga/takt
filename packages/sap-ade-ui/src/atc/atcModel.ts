import type { SapLaneNavigation } from "../core/laneContracts";
import { asJsonObject, normalizeAbapObjectTarget, objectTypeCode, type Plan } from "../core/models";
import {
  normalizeSapLandscapeEnv,
  type SapAgentActionEvent,
  type SapAtcFindingSummary,
  type SapLandscapeEnv,
  type SapProfileLike,
} from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckRequest,
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcGateAction,
  SapAtcGateMode,
  SapAtcGateThreshold,
  SapAtcPriority,
  SapAtcScope,
  SapAtcScopeKind,
  SapAtcSummary,
  SapAtcVariant,
  SapAtcVariantsResult,
  SapPostAtcBlocker,
  SapPostAtcResult,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import type { SapAtcOpenTarget } from "../core/sapViews";
import { parseAtcGateAction, parseAtcGateThreshold } from "../settings/atcGatePolicy";

export type AtcPriorityFilter = "all" | SapAtcPriority;

export const ATC_SUPPORTED_OBJECT_TYPES: ReadonlySet<string> = new Set([
  "CLAS",
  "PROG",
  "FUGR",
  "INTF",
  "DEVC",
]);

const UNSUPPORTED_ATC_PATTERN =
  /SAP_ATC_UNAVAILABLE|unknown sap ade rpc method|method not found|not_found|\b404\b|atc.*unavail|atc.*недоступ/i;

const PRIORITY_RANK: Readonly<Record<SapAtcPriority, number>> = {
  P1: 1,
  P2: 2,
  P3: 3,
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanPositiveInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return 0;
}

export function isAtcCheckableObjectType(rawType: string | null | undefined): boolean {
  if (!rawType) return false;
  return ATC_SUPPORTED_OBJECT_TYPES.has(objectTypeCode(rawType));
}

export function normalizeAtcPriority(value: unknown): SapAtcPriority {
  if (value === 1) return "P1";
  if (value === 2) return "P2";
  if (value === 3) return "P3";
  const upper = cleanString(value).toUpperCase();
  if (upper === "P1" || upper === "1" || upper === "ERROR" || upper === "E") return "P1";
  if (upper === "P2" || upper === "2" || upper === "WARNING" || upper === "W") return "P2";
  return "P3";
}

function normalizeAtcEnv(value: unknown): "DEV" | "TEST" | "PRD" {
  const normalized = normalizeSapLandscapeEnv(cleanString(value));
  if (normalized === "PROD") return "PRD";
  if (normalized === "TEST") return "TEST";
  return "DEV";
}

export function formatAtcDisplayEnv(
  env: string | null | undefined,
  profile?: SapProfileLike | null | undefined,
): SapLandscapeEnv {
  return normalizeSapLandscapeEnv(env, profile) ?? "DEV";
}

export function extractAtcCheckId(
  finding: Pick<SapAtcFinding, "checkId" | "checkTitle" | "message">,
): string {
  const explicit = cleanString(finding.checkId);
  if (explicit) return explicit;
  for (const source of [finding.checkTitle, finding.message]) {
    const match = /\(([A-Z][A-Z0-9_]{2,})\)/.exec(source);
    if (match?.[1]) return match[1];
  }
  const titleCode = cleanString(finding.checkTitle);
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(titleCode)) return titleCode;
  return "";
}

export function normalizeAtcFinding(raw: unknown): SapAtcFinding | null {
  if (!isRecord(raw)) return null;
  const message = cleanString(raw.message) || cleanString(raw.checkTitle) || cleanString(raw.title);
  if (!message) return null;
  const checkTitle = cleanString(raw.checkTitle) || cleanString(raw.rule) || message;
  const checkId = cleanString(raw.checkId) || cleanString(raw.rule) || undefined;
  const rawObjectType = cleanString(raw.objectType) || cleanString(raw.type) || "CLAS";
  const rawObjectName = (cleanString(raw.objectName) || cleanString(raw.name)).toUpperCase();
  const normalizedTarget = normalizeAbapObjectTarget(rawObjectType, rawObjectName);
  const objectType = normalizedTarget.type;
  const objectName = normalizedTarget.name;
  const include = cleanString(raw.include) || undefined;
  const line = cleanPositiveInt(raw.line ?? raw.lineNumber);
  const column = cleanPositiveInt(raw.column);
  const sapUri = cleanString(raw.sapUri);
  const snippet = cleanString(raw.snippet ?? raw.codeSnippet ?? raw.sourceLine) || undefined;
  const pragma = cleanString(raw.pragma) || undefined;
  const pseudoComment = cleanString(raw.pseudoComment) || undefined;
  const suppressible = raw.suppressible === true || Boolean(pragma || pseudoComment);

  return {
    priority: normalizeAtcPriority(raw.priority ?? raw.severity),
    checkTitle,
    ...(checkId ? { checkId } : {}),
    message,
    objectType,
    objectName,
    ...(include ? { include } : {}),
    line,
    column,
    sapUri,
    ...(snippet ? { snippet } : {}),
    ...(pragma ? { pragma } : {}),
    ...(pseudoComment ? { pseudoComment } : {}),
    suppressible,
  };
}

export function sortAtcFindings(findings: readonly SapAtcFinding[]): readonly SapAtcFinding[] {
  return [...findings].sort((left, right) => {
    const rankDiff = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
    if (rankDiff !== 0) return rankDiff;
    const objDiff = left.objectName.localeCompare(right.objectName);
    if (objDiff !== 0) return objDiff;
    if (left.line !== right.line) return left.line - right.line;
    return left.message.localeCompare(right.message);
  });
}

export interface ComputedAtcSummary extends SapAtcSummary {
  readonly blockingP1Count: number;
}

export function summarizeAtcFindings(
  findings: readonly SapAtcFinding[],
  declared?: Partial<SapAtcSummary> | null | undefined,
): ComputedAtcSummary {
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  for (const item of findings) {
    if (item.priority === "P1") p1 += 1;
    else if (item.priority === "P2") p2 += 1;
    else p3 += 1;
  }
  const hasFindings = findings.length > 0;
  const resolvedP1 = hasFindings ? p1 : cleanPositiveInt(declared?.p1);
  const resolvedP2 = hasFindings ? p2 : cleanPositiveInt(declared?.p2);
  const resolvedP3 = hasFindings ? p3 : cleanPositiveInt(declared?.p3);
  const resolvedTotal = hasFindings
    ? findings.length
    : Math.max(cleanPositiveInt(declared?.total), resolvedP1 + resolvedP2 + resolvedP3);

  return {
    p1: resolvedP1,
    p2: resolvedP2,
    p3: resolvedP3,
    total: resolvedTotal,
    blockingP1Count: resolvedP1,
  };
}

export function filterAtcFindings(
  findings: readonly SapAtcFinding[],
  filter: AtcPriorityFilter,
): readonly SapAtcFinding[] {
  if (filter === "all") return findings;
  return findings.filter((item) => item.priority === filter);
}

export function normalizeAtcVariantsResult(raw: unknown): SapAtcVariantsResult {
  if (!isRecord(raw)) {
    return {
      env: "DEV",
      system: "",
      client: "",
      defaultVariant: "",
      variants: [],
      count: 0,
    };
  }
  const rawList = Array.isArray(raw.variants) ? raw.variants : [];
  const seen = new Set<string>();
  const variants: SapAtcVariant[] = [];
  for (const entry of rawList) {
    if (typeof entry === "string" && entry.trim()) {
      const name = entry.trim();
      if (seen.has(name)) continue;
      seen.add(name);
      variants.push({ name, isDefault: false });
      continue;
    }
    if (!isRecord(entry)) continue;
    const name = cleanString(entry.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const description = cleanString(entry.description) || undefined;
    const owner = cleanString(entry.owner) || undefined;
    variants.push({
      name,
      ...(description ? { description } : {}),
      isDefault: entry.isDefault === true,
      ...(owner ? { owner } : {}),
      ...(typeof entry.global === "boolean" ? { global: entry.global } : {}),
    });
  }

  const explicitDefault = cleanString(raw.defaultVariant);
  const defaultVariant =
    explicitDefault || variants.find((item) => item.isDefault)?.name || variants[0]?.name || "";

  if (defaultVariant && !seen.has(defaultVariant)) {
    variants.unshift({ name: defaultVariant, isDefault: true });
  }

  return {
    env: normalizeAtcEnv(raw.env),
    system: cleanString(raw.system),
    client: cleanString(raw.client),
    defaultVariant,
    variants,
    count: Math.max(cleanPositiveInt(raw.count), variants.length),
  };
}

export function normalizeAtcCheckResult(
  raw: unknown,
  fallbackScope?: SapAtcScope | undefined,
): SapAtcCheckResult {
  const record = isRecord(raw) ? raw : {};
  const rawFindings = Array.isArray(record.findings) ? record.findings : [];
  const findings = sortAtcFindings(
    rawFindings.map(normalizeAtcFinding).filter((item): item is SapAtcFinding => item !== null),
  );
  const rawSummary = isRecord(record.summary) ? record.summary : null;
  const computed = summarizeAtcFindings(
    findings,
    rawSummary
      ? {
          p1: cleanPositiveInt(rawSummary.p1),
          p2: cleanPositiveInt(rawSummary.p2),
          p3: cleanPositiveInt(rawSummary.p3),
          total: cleanPositiveInt(rawSummary.total),
        }
      : null,
  );
  const rawScope = isRecord(record.scope) ? record.scope : null;
  const scopeKind =
    rawScope?.kind === "transport" || rawScope?.kind === "package" || rawScope?.kind === "object"
      ? rawScope.kind
      : (fallbackScope?.kind ?? "object");
  const scope: SapAtcScope = {
    kind: scopeKind,
    ...(cleanString(rawScope?.objectType) || fallbackScope?.objectType
      ? {
          objectType: objectTypeCode(
            cleanString(rawScope?.objectType) || fallbackScope?.objectType || "",
          ),
        }
      : {}),
    ...(cleanString(rawScope?.objectName) || fallbackScope?.objectName
      ? {
          objectName: (
            cleanString(rawScope?.objectName) ||
            fallbackScope?.objectName ||
            ""
          ).toUpperCase(),
        }
      : {}),
    ...(cleanString(rawScope?.package) || fallbackScope?.package
      ? { package: (cleanString(rawScope?.package) || fallbackScope?.package || "").toUpperCase() }
      : {}),
    ...(cleanString(rawScope?.trkorr) || fallbackScope?.trkorr
      ? { trkorr: (cleanString(rawScope?.trkorr) || fallbackScope?.trkorr || "").toUpperCase() }
      : {}),
  };

  return {
    summary: {
      p1: computed.p1,
      p2: computed.p2,
      p3: computed.p3,
      total: computed.total,
    },
    variant: cleanString(record.variant) || "DEFAULT",
    scope,
    env: normalizeAtcEnv(record.env),
    ...(cleanString(record.system) ? { system: cleanString(record.system) } : {}),
    ...(cleanString(record.client) ? { client: cleanString(record.client) } : {}),
    findings,
  };
}

export function formatAtcFindingLocation(
  finding: Pick<SapAtcFinding, "objectName" | "line">,
): string {
  const name = finding.objectName.trim().toUpperCase();
  if (!name) return finding.line > 0 ? `:${finding.line}` : "";
  return finding.line > 0 ? `${name}:${finding.line}` : name;
}

export function formatAtcTargetLabel(scope: SapAtcScope): string {
  if (scope.kind === "transport" && scope.trkorr) return scope.trkorr.toUpperCase();
  if (scope.kind === "package" && scope.package) return scope.package.toUpperCase();
  return (scope.objectName || scope.trkorr || scope.package || "SAP").toUpperCase();
}

export function isAtcUnavailableError(cause: unknown): boolean {
  if (cause instanceof SapRpcError) {
    if (
      cause.httpStatus === 404 ||
      cause.code === "not_found" ||
      String(cause.code) === "SAP_ATC_UNAVAILABLE"
    ) {
      return true;
    }
  }
  if (isRecord(cause)) {
    if (
      cause.httpStatus === 404 ||
      cause.code === "not_found" ||
      cause.code === "SAP_ATC_UNAVAILABLE"
    ) {
      return true;
    }
  }
  const message =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : isRecord(cause) && typeof cause.message === "string"
          ? cause.message
          : "";
  return UNSUPPORTED_ATC_PATTERN.test(message);
}

export function formatAtcErrorMessage(cause: unknown): {
  readonly unavailable: boolean;
  readonly title: string;
  readonly message: string;
} {
  if (isAtcUnavailableError(cause)) {
    return {
      unavailable: true,
      title: "ATC проверки недоступны",
      message:
        "Сервер SAP или текущий адаптер SAP ADE не поддерживает удалённые ATC проверки (SAP_ATC_UNAVAILABLE).",
    };
  }
  const message =
    cause instanceof Error && cause.message.trim()
      ? cause.message.trim()
      : "Не удалось выполнить ATC проверку в SAP.";
  return {
    unavailable: false,
    title: "Ошибка ATC проверки",
    message,
  };
}

function findingSeverityFromPriority(priority: SapAtcPriority): "error" | "warning" | "info" {
  if (priority === "P1") return "error";
  if (priority === "P2") return "warning";
  return "info";
}

export function buildAtcFixActionEvent(input: {
  readonly scope: SapAtcScope;
  readonly findings: readonly SapAtcFinding[];
  readonly variant?: string | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "atc_fix" }> {
  const first = input.findings[0];
  const objectType =
    input.scope.kind === "object"
      ? objectTypeCode(input.scope.objectType || first?.objectType || "CLAS")
      : input.scope.kind === "package"
        ? "DEVC"
        : objectTypeCode(first?.objectType || "CLAS");
  const objectName =
    input.scope.kind === "object"
      ? (input.scope.objectName || first?.objectName || "").toUpperCase()
      : input.scope.kind === "package"
        ? (input.scope.package || first?.objectName || "").toUpperCase()
        : (first?.objectName || input.scope.trkorr || "").toUpperCase();

  const summaries: SapAtcFindingSummary[] = input.findings.map((finding) => {
    const rule = extractAtcCheckId(finding) || finding.checkTitle;
    return {
      priority: finding.priority,
      ...(rule ? { rule } : {}),
      message: finding.message,
      ...(finding.objectType ? { objectType: finding.objectType } : {}),
      ...(finding.objectName ? { objectName: finding.objectName } : {}),
      ...(finding.line > 0 ? { line: finding.line } : {}),
      severity: findingSeverityFromPriority(finding.priority),
      ...(finding.sapUri ? { sapUri: finding.sapUri } : {}),
    };
  });

  return {
    kind: "atc_fix",
    explicit: true,
    objectType,
    objectName,
    ...(input.scope.trkorr ? { trkorr: input.scope.trkorr } : {}),
    ...(input.scope.package ? { packageName: input.scope.package } : {}),
    ...(input.variant ? { variant: input.variant } : {}),
    ...(input.environment ? { environment: input.environment } : {}),
    findings: summaries,
  };
}

export interface BatchAtcGateSnapshot {
  readonly result: SapAtcCheckResult;
  readonly mode?: SapAtcGateMode | undefined;
  readonly threshold?: SapAtcGateThreshold | undefined;
  readonly action?: SapAtcGateAction | undefined;
  readonly violatingFindings?: readonly SapAtcFinding[] | undefined;
  readonly status?: "passed" | "warn" | "blocked" | undefined;
  readonly warning?: string | undefined;
}

export function extractBatchAtcGateResult(plan: Plan): BatchAtcGateSnapshot | null {
  const sources = [asJsonObject(plan.summary), asJsonObject(plan.preview)].filter(
    (entry): entry is NonNullable<typeof entry> => entry !== undefined && entry !== null,
  );
  for (const source of sources) {
    const rawAtc = asJsonObject(source.atcGate) ?? asJsonObject(source.atc);
    if (!rawAtc) continue;
    const rawFindings = Array.isArray(rawAtc.findings)
      ? rawAtc.findings
      : Array.isArray(rawAtc.violatingFindings)
        ? rawAtc.violatingFindings
        : Array.isArray(rawAtc.p1Findings)
          ? rawAtc.p1Findings
          : [];
    const hasSummary = isRecord(rawAtc.summary);
    if (!hasSummary && rawFindings.length === 0) continue;

    const firstTarget = Array.isArray(rawAtc.targets)
      ? (rawAtc.targets.find((item) => isRecord(item)) as
          | Readonly<Record<string, unknown>>
          | undefined)
      : undefined;
    const fallbackScope: SapAtcScope = {
      kind:
        firstTarget?.kind === "transport" ||
        firstTarget?.kind === "package" ||
        firstTarget?.kind === "object"
          ? firstTarget.kind
          : "transport",
      ...(cleanString(firstTarget?.trkorr) ? { trkorr: cleanString(firstTarget?.trkorr) } : {}),
      ...(cleanString(firstTarget?.package) ? { package: cleanString(firstTarget?.package) } : {}),
      ...(cleanString(firstTarget?.objectType)
        ? { objectType: cleanString(firstTarget?.objectType) }
        : {}),
      ...(cleanString(firstTarget?.objectName)
        ? { objectName: cleanString(firstTarget?.objectName) }
        : {}),
    };
    const result = normalizeAtcCheckResult({ ...rawAtc, findings: rawFindings }, fallbackScope);
    const mode =
      rawAtc.mode === "off" || rawAtc.mode === "warn" || rawAtc.mode === "block"
        ? rawAtc.mode
        : undefined;
    const threshold = parseAtcGateThreshold(rawAtc.threshold);
    const action = parseAtcGateAction(rawAtc.action);
    const violatingFindings = Array.isArray(rawAtc.violatingFindings)
      ? sortAtcFindings(
          rawAtc.violatingFindings
            .map(normalizeAtcFinding)
            .filter((item): item is SapAtcFinding => item !== null),
        )
      : undefined;
    const status =
      rawAtc.status === "passed" || rawAtc.status === "warn" || rawAtc.status === "blocked"
        ? rawAtc.status
        : undefined;
    const warning = cleanString(rawAtc.warning) || undefined;
    return {
      result,
      ...(mode ? { mode } : {}),
      ...(threshold ? { threshold } : {}),
      ...(action ? { action } : {}),
      ...(violatingFindings !== undefined ? { violatingFindings } : {}),
      ...(status ? { status } : {}),
      ...(warning ? { warning } : {}),
    };
  }
  return null;
}

export interface BuildAtcCheckRpcPayloadInput {
  readonly workspaceId: string;
  readonly scopeKind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly checkVariant?: string | undefined;
  readonly profileId?: string | undefined;
}

export function buildAtcCheckRpcPayload(input: BuildAtcCheckRpcPayloadInput): SapAtcCheckRequest {
  const workspaceId = cleanString(input.workspaceId);
  const profileId = cleanString(input.profileId);
  const checkVariant = cleanString(input.checkVariant);

  const base: {
    workspaceId: string;
    profileId?: string;
    checkVariant?: string;
    trkorr?: string;
    package?: string;
    objectType?: string;
    objectName?: string;
  } = {
    workspaceId,
    ...(profileId ? { profileId } : {}),
    ...(checkVariant ? { checkVariant } : {}),
  };

  if (input.scopeKind === "transport") {
    const trkorr = cleanString(input.trkorr).toUpperCase();
    if (trkorr) base.trkorr = trkorr;
    return base;
  }

  if (input.scopeKind === "package") {
    const pkg = cleanString(input.packageName).toUpperCase();
    if (pkg) base.package = pkg;
    return base;
  }

  const rawObjectType = cleanString(input.objectType);
  const objectType = rawObjectType ? objectTypeCode(rawObjectType) : "";
  const objectName = cleanString(input.objectName).toUpperCase();
  if (objectType) base.objectType = objectType;
  if (objectName) base.objectName = objectName;
  return base;
}

export async function requestAtcCheck(
  client: Pick<SapApiClient, "request">,
  input: BuildAtcCheckRpcPayloadInput,
  options?: { readonly signal?: AbortSignal | undefined; readonly timeoutMs?: number | undefined },
): Promise<SapAtcCheckResult> {
  const payload = buildAtcCheckRpcPayload(input);
  const raw = await client.request("sap.atc.check", payload, {
    ...(options?.signal ? { signal: options.signal } : {}),
    timeoutMs: options?.timeoutMs ?? 120_000,
    caller: { surface: "panel", contributionId: "sap", workspaceId: payload.workspaceId ?? "" },
  });
  const fallbackScope: SapAtcScope =
    input.scopeKind === "transport"
      ? { kind: "transport", ...(payload.trkorr ? { trkorr: payload.trkorr } : {}) }
      : input.scopeKind === "package"
        ? { kind: "package", ...(payload.package ? { package: payload.package } : {}) }
        : {
            kind: "object",
            ...(payload.objectType ? { objectType: payload.objectType } : {}),
            ...(payload.objectName ? { objectName: payload.objectName } : {}),
          };
  return normalizeAtcCheckResult(raw, fallbackScope);
}

export function openAtcView(
  workspaceId: string,
  nav: Pick<SapLaneNavigation, "openAtc">,
  target: SapAtcOpenTarget,
): void {
  if (nav.openAtc) {
    nav.openAtc(target);
    return;
  }
  useSapStore.getState().openAtc(workspaceId, target);
}

const TRANSPORT_CODE_PATTERN = /^[A-Z][A-Z0-9]{3,19}$/;

export function resolvePostAtcTransport(
  postAtc: Pick<SapPostAtcResult, "scope" | "targetLabel"> | null | undefined,
): string | undefined {
  if (!postAtc) return undefined;
  const candidates = [
    postAtc.scope?.kind === "transport" ? postAtc.scope.trkorr : undefined,
    postAtc.scope?.trkorr,
    postAtc.targetLabel,
  ];
  for (const raw of candidates) {
    const trimmed = cleanString(raw).toUpperCase();
    if (!trimmed || trimmed.startsWith("$")) continue;
    if (TRANSPORT_CODE_PATTERN.test(trimmed)) return trimmed;
  }
  return undefined;
}

export function resolvePostAtcTargetLabel(
  postAtc: Pick<SapPostAtcResult, "scope" | "targetLabel" | "status"> | null | undefined,
): string {
  const transport = resolvePostAtcTransport(postAtc);
  if (transport) return transport;
  return "Объекты публикации";
}

export function isPostAtcSkippedWithoutTargets(
  postAtc: Pick<SapPostAtcResult, "status" | "targets" | "scope"> | null | undefined,
): boolean {
  if (!postAtc || postAtc.status !== "skipped") return false;
  const hasTargets = Array.isArray(postAtc.targets) && postAtc.targets.length > 0;
  const scope = postAtc.scope;
  const hasScopeTarget = Boolean(
    cleanString(scope?.trkorr) || cleanString(scope?.objectName) || cleanString(scope?.package),
  );
  return !hasTargets && !hasScopeTarget;
}

export function normalizePostAtcSummary(value: unknown): SapAtcSummary {
  const record = isRecord(value) ? value : {};
  return {
    p1: cleanPositiveInt(record.p1),
    p2: cleanPositiveInt(record.p2),
    p3: cleanPositiveInt(record.p3),
    total: cleanPositiveInt(
      record.total ??
        cleanPositiveInt(record.p1) + cleanPositiveInt(record.p2) + cleanPositiveInt(record.p3),
    ),
  };
}

export function postAtcToCheckResult(postAtc: SapPostAtcResult): SapAtcCheckResult {
  return normalizeAtcCheckResult(
    {
      summary: postAtc.summary,
      variant: postAtc.variant,
      scope: postAtc.scope,
      env: postAtc.env,
      ...(postAtc.system ? { system: postAtc.system } : {}),
      ...(postAtc.client ? { client: postAtc.client } : {}),
      findings: postAtc.findings ?? [],
    },
    postAtc.scope,
  );
}

export function formatPostAtcSummaryCounts(
  summary: SapAtcSummary | null | undefined,
  options: { readonly onlyNonZero?: boolean | undefined } = {},
): string {
  const normalized = normalizePostAtcSummary(summary);
  const parts = [
    normalized.p1 > 0 || !options.onlyNonZero ? `${normalized.p1} P1` : "",
    normalized.p2 > 0 || !options.onlyNonZero ? `${normalized.p2} P2` : "",
    normalized.p3 > 0 || !options.onlyNonZero ? `${normalized.p3} P3` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

export function formatBlockedByPostAtcMessage(
  blocker: Pick<SapPostAtcBlocker, "prNumber" | "summary" | "violatingSummary">,
  kind: "pending" | "child" = "pending",
): string {
  const countsSource =
    blocker.violatingSummary && blocker.violatingSummary.total > 0
      ? blocker.violatingSummary
      : blocker.summary;
  const counts = formatPostAtcSummaryCounts(countsSource, { onlyNonZero: true });
  const prefix =
    kind === "child"
      ? `Ждёт исправления ATC в PR #${blocker.prNumber}`
      : `Сначала исправьте замечания ATC в PR #${blocker.prNumber}`;
  return counts ? `${prefix}: ${counts}` : prefix;
}

export function selectPostAtcActionableFindings(
  postAtc: Pick<SapPostAtcResult, "findings" | "threshold" | "violatingCount">,
): readonly SapAtcFinding[] {
  const normalized = sortAtcFindings(
    (postAtc.findings ?? [])
      .map(normalizeAtcFinding)
      .filter((item): item is SapAtcFinding => item !== null),
  );
  let scoped =
    postAtc.threshold === "p1"
      ? normalized.filter((item) => item.priority === "P1")
      : postAtc.threshold === "p2"
        ? normalized.filter((item) => item.priority === "P1" || item.priority === "P2")
        : normalized;
  const expectedCount = Math.max(0, Math.trunc(postAtc.violatingCount ?? 0));
  if (expectedCount > 0 && scoped.length > expectedCount) {
    scoped = scoped.slice(0, expectedCount);
  }
  if (expectedCount > 0 && scoped.length === 0) {
    return normalized.slice(0, expectedCount);
  }
  return scoped.length > 0 ? scoped : normalized;
}

export function formatPostAtcBelowThresholdHint(
  postAtc: Pick<SapPostAtcResult, "threshold" | "summary" | "findings">,
): string | undefined {
  const summary = summarizeAtcFindings(postAtc.findings ?? [], postAtc.summary);
  if (summary.total <= 0) return undefined;
  if (postAtc.threshold === "p2") return "Ниже порога P1–P2";
  if (postAtc.threshold === "p3") return "Ниже порога P1–P3";
  return "Ниже порога P1";
}

export function formatPostAtcErrorMessage(postAtc: {
  readonly error?: string | undefined;
  readonly errorCode?: string | undefined;
}): {
  readonly unavailable: boolean;
  readonly reason: string;
  readonly title: string;
} {
  const title = "Не удалось выполнить ATC после публикации";
  if (
    postAtc.errorCode === "SAP_ATC_UNAVAILABLE" ||
    isAtcUnavailableError({ code: postAtc.errorCode, message: postAtc.error })
  ) {
    return { unavailable: true, reason: "ATC временно недоступна в SAP.", title };
  }
  const firstLine = (postAtc.error ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return {
    unavailable: false,
    reason: firstLine || "Проверка ATC не выполнена.",
    title,
  };
}

export async function openAtcFindingSource(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly nav: Pick<SapLaneNavigation, "openLocalFile" | "openObjectDefinition">;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly finding: SapAtcFinding;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const targetName = input.finding.objectName.trim().toUpperCase();
  const targetType = input.finding.objectType.trim().toUpperCase() || "CLAS";
  const line = input.finding.line > 0 ? input.finding.line : undefined;
  if (!targetName) return;

  if (!input.profileId) {
    try {
      const local = await input.client.request(
        "sap.openLocal",
        { workspaceId: input.workspaceId, object: { type: targetType, name: targetName } },
        {
          ...(input.signal ? { signal: input.signal } : {}),
          timeoutMs: 25_000,
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: input.workspaceId,
          },
        },
      );
      if (local?.path) {
        input.nav.openLocalFile(local.path, line);
        return;
      }
    } catch {
      if (input.signal?.aborted) return;
    }
  }

  try {
    const remote = await input.client.request(
      "sap.repository.openSource",
      {
        workspaceId: input.workspaceId,
        object: { type: targetType, name: targetName },
        ...(input.profileId ? { profileId: input.profileId } : {}),
      },
      {
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 45_000,
        caller: {
          surface: "panel",
          contributionId: "repository",
          workspaceId: input.workspaceId,
        },
      },
    );
    if (remote?.path) {
      input.nav.openLocalFile(remote.path, line);
      return;
    }
  } catch {
    if (input.signal?.aborted) return;
  }

  input.nav.openObjectDefinition({ type: targetType, name: targetName });
}
