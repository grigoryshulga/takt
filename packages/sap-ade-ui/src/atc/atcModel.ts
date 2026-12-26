import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeAbapObjectTarget, objectTypeCode } from "../core/models";
import {
  dispatchSapAgentActionViaNav,
  normalizeSapLandscapeEnv,
  type SapAgentActionEvent,
  type SapLandscapeEnv,
  type SapProfileLike,
} from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckRequest,
  SapAtcCheckResult,
  SapAtcFinding,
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

export type AtcPriorityFilter = "all" | SapAtcPriority;
export interface ComputedAtcSummary extends SapAtcSummary {
  readonly blockingP1Count: number;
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

export const ATC_SUPPORTED_OBJECT_TYPES: ReadonlySet<string> = new Set(
  "CLAS PROG FUGR INTF DEVC".split(" "),
);
export const ATC_PRIORITY_VARIANT: Record<SapAtcPriority, "error" | "warning" | "secondary"> = {
  P1: "error",
  P2: "warning",
  P3: "secondary",
};

const UNSUPPORTED_RE =
  /SAP_ATC_UNAVAILABLE|unknown sap ade rpc method|method not found|not_found|\b404\b|atc.*unavail|atc.*недоступ/i;
const RANK: Record<SapAtcPriority, number> = { P1: 1, P2: 2, P3: 3 };
const TR_RE = /^[A-Z][A-Z0-9]{3,19}$/;
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const posInt = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.floor(v)
    : typeof v === "string" && /^\d+$/.test(v.trim())
      ? Number.parseInt(v.trim(), 10)
      : 0;

export const isAtcCheckableObjectType = (raw?: string | null) =>
  Boolean(raw && ATC_SUPPORTED_OBJECT_TYPES.has(objectTypeCode(raw)));

export function normalizeAtcPriority(v: unknown): SapAtcPriority {
  if (v === 1) return "P1";
  if (v === 2) return "P2";
  const u = str(v).toUpperCase();
  return u === "P1" || u === "1" || u === "ERROR" || u === "E"
    ? "P1"
    : u === "P2" || u === "2" || u === "WARNING" || u === "W"
      ? "P2"
      : "P3";
}

export const formatAtcDisplayEnv = (env?: string | null, profile?: SapProfileLike | null) =>
  normalizeSapLandscapeEnv(env, profile) ?? "DEV";

export function extractAtcCheckId(
  f: Pick<SapAtcFinding, "checkId" | "checkTitle" | "message">,
): string {
  const explicit = str(f.checkId);
  if (explicit) return explicit;
  for (const s of [f.checkTitle, f.message]) {
    const m = /\(([A-Z][A-Z0-9_]{2,})\)/.exec(s);
    if (m?.[1]) return m[1];
  }
  const code = str(f.checkTitle);
  return /^[A-Z][A-Z0-9_]{2,}$/.test(code) ? code : "";
}

export function normalizeAtcFinding(raw: unknown): SapAtcFinding | null {
  if (!isRec(raw)) return null;
  const message = str(raw.message) || str(raw.checkTitle) || str(raw.title);
  if (!message) return null;
  const target = normalizeAbapObjectTarget(
    str(raw.objectType) || str(raw.type) || "CLAS",
    (str(raw.objectName) || str(raw.name)).toUpperCase(),
  );
  const pragma = str(raw.pragma) || undefined;
  const pseudoComment = str(raw.pseudoComment) || undefined;
  return {
    priority: normalizeAtcPriority(raw.priority ?? raw.severity),
    checkTitle: str(raw.checkTitle) || str(raw.rule) || message,
    checkId: str(raw.checkId) || str(raw.rule) || undefined,
    message,
    objectType: target.type,
    objectName: target.name,
    include: str(raw.include) || undefined,
    line: posInt(raw.line ?? raw.lineNumber),
    column: posInt(raw.column),
    sapUri: str(raw.sapUri),
    snippet: str(raw.snippet ?? raw.codeSnippet ?? raw.sourceLine) || undefined,
    pragma,
    pseudoComment,
    suppressible: raw.suppressible === true || Boolean(pragma || pseudoComment),
  };
}

export const sortAtcFindings = (findings: readonly SapAtcFinding[]): readonly SapAtcFinding[] =>
  [...findings].sort(
    (a, b) =>
      RANK[a.priority] - RANK[b.priority] ||
      a.objectName.localeCompare(b.objectName) ||
      a.line - b.line ||
      a.message.localeCompare(b.message),
  );

export function summarizeAtcFindings(
  findings: readonly SapAtcFinding[],
  declared?: Partial<SapAtcSummary> | null,
): ComputedAtcSummary {
  const c = { P1: 0, P2: 0, P3: 0 };
  for (const f of findings) c[f.priority] += 1;
  const has = findings.length > 0;
  const [p1, p2, p3] = has
    ? [c.P1, c.P2, c.P3]
    : [posInt(declared?.p1), posInt(declared?.p2), posInt(declared?.p3)];
  return {
    p1,
    p2,
    p3,
    total: has ? findings.length : Math.max(posInt(declared?.total), p1 + p2 + p3),
    blockingP1Count: p1,
  };
}

export const filterAtcFindings = (findings: readonly SapAtcFinding[], filter: AtcPriorityFilter) =>
  filter === "all" ? findings : findings.filter((f) => f.priority === filter);

export interface AtcFindingObjectGroup {
  readonly objectKey: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly findings: readonly SapAtcFinding[];
}

export function groupAtcFindingsByObject(
  findings: readonly SapAtcFinding[],
): readonly AtcFindingObjectGroup[] {
  const byKey = new Map<
    string,
    { objectType: string; objectName: string; list: SapAtcFinding[] }
  >();
  for (const f of findings) {
    const objectName = f.objectName.trim().toUpperCase() || "SAP";
    const objectType = f.objectType.trim().toUpperCase() || "CLAS";
    const key = `${objectType}:${objectName}`;
    const bucket = byKey.get(key);
    if (bucket) bucket.list.push(f);
    else byKey.set(key, { objectType, objectName, list: [f] });
  }
  return [...byKey.entries()]
    .sort(([, a], [, b]) => a.objectName.localeCompare(b.objectName))
    .map(([objectKey, { objectType, objectName, list }]) => ({
      objectKey,
      objectType,
      objectName,
      findings: sortAtcFindings(list),
    }));
}

export function normalizeAtcVariantsResult(raw: unknown): SapAtcVariantsResult {
  if (!isRec(raw))
    return { env: "DEV", system: "", client: "", defaultVariant: "", variants: [], count: 0 };
  const seen = new Set<string>();
  const variants: SapAtcVariant[] = [];
  for (const e of Array.isArray(raw.variants) ? raw.variants : []) {
    const name = typeof e === "string" ? e.trim() : isRec(e) ? str(e.name) : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    variants.push(
      isRec(e)
        ? {
            name,
            description: str(e.description) || undefined,
            isDefault: e.isDefault === true,
            owner: str(e.owner) || undefined,
            global: typeof e.global === "boolean" ? e.global : undefined,
          }
        : { name, isDefault: false },
    );
  }
  const defaultVariant =
    str(raw.defaultVariant) || variants.find((v) => v.isDefault)?.name || variants[0]?.name || "";
  if (defaultVariant && !seen.has(defaultVariant))
    variants.unshift({ name: defaultVariant, isDefault: true });
  return {
    env: formatAtcDisplayEnv(str(raw.env)),
    system: str(raw.system),
    client: str(raw.client),
    defaultVariant,
    variants,
    count: Math.max(posInt(raw.count), variants.length),
  };
}

export function normalizeAtcCheckResult(raw: unknown, fallback?: SapAtcScope): SapAtcCheckResult {
  const rec = isRec(raw) ? raw : {};
  const findings = sortAtcFindings(
    (Array.isArray(rec.findings) ? rec.findings : [])
      .map(normalizeAtcFinding)
      .filter((f): f is SapAtcFinding => f !== null),
  );
  const rs = isRec(rec.summary) ? rec.summary : null;
  const sum = summarizeAtcFindings(findings, rs ? normalizePostAtcSummary(rs) : null);
  const sc = isRec(rec.scope) ? rec.scope : null;
  const kind =
    sc?.kind === "transport" || sc?.kind === "package" || sc?.kind === "object"
      ? sc.kind
      : (fallback?.kind ?? "object");
  const ot = str(sc?.objectType) || fallback?.objectType;
  return {
    summary: { p1: sum.p1, p2: sum.p2, p3: sum.p3, total: sum.total },
    variant: str(rec.variant) || "DEFAULT",
    scope: {
      kind,
      objectType: ot ? objectTypeCode(ot) : undefined,
      objectName: (str(sc?.objectName) || fallback?.objectName || "").toUpperCase() || undefined,
      package: (str(sc?.package) || fallback?.package || "").toUpperCase() || undefined,
      trkorr: (str(sc?.trkorr) || fallback?.trkorr || "").toUpperCase() || undefined,
    },
    env: formatAtcDisplayEnv(str(rec.env)),
    system: str(rec.system) || undefined,
    client: str(rec.client) || undefined,
    findings,
  };
}

export function formatAtcFindingLocation(f: Pick<SapAtcFinding, "objectName" | "line">): string {
  const name = f.objectName.trim().toUpperCase();
  return !name ? (f.line > 0 ? `:${f.line}` : "") : f.line > 0 ? `${name}:${f.line}` : name;
}

export const formatAtcTargetLabel = (s: SapAtcScope) =>
  (
    (s.kind === "transport" && s.trkorr) ||
    (s.kind === "package" && s.package) ||
    s.objectName ||
    s.trkorr ||
    s.package ||
    "SAP"
  ).toUpperCase();

export function isAtcUnavailableError(cause: unknown): boolean {
  const code =
    cause instanceof SapRpcError
      ? String(cause.code)
      : isRec(cause)
        ? String(cause.code ?? "")
        : "";
  const status =
    cause instanceof SapRpcError ? cause.httpStatus : isRec(cause) ? cause.httpStatus : undefined;
  if (status === 404 || code === "not_found" || code === "SAP_ATC_UNAVAILABLE") return true;
  const msg =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : isRec(cause)
          ? str(cause.message)
          : "";
  return UNSUPPORTED_RE.test(msg);
}

export function formatAtcErrorMessage(cause: unknown) {
  return isAtcUnavailableError(cause)
    ? {
        unavailable: true,
        title: "ATC проверки недоступны",
        message:
          "Сервер SAP или текущий адаптер SAP ADE не поддерживает удалённые ATC проверки (SAP_ATC_UNAVAILABLE).",
      }
    : {
        unavailable: false,
        title: "Ошибка ATC проверки",
        message:
          cause instanceof Error && cause.message.trim()
            ? cause.message.trim()
            : "Не удалось выполнить ATC проверку в SAP.",
      };
}

export function buildAtcFixActionEvent(input: {
  readonly scope: SapAtcScope;
  readonly findings: readonly SapAtcFinding[];
  readonly variant?: string | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "atc_fix" }> {
  const first = input.findings[0];
  const objectType =
    input.scope.kind === "package"
      ? "DEVC"
      : objectTypeCode(
          (input.scope.kind === "object" ? input.scope.objectType : undefined) ||
            first?.objectType ||
            "CLAS",
        );
  const objectName =
    (input.scope.kind === "object"
      ? input.scope.objectName || first?.objectName
      : input.scope.kind === "package"
        ? input.scope.package || first?.objectName
        : first?.objectName || input.scope.trkorr
    )?.toUpperCase() ?? "";
  return {
    kind: "atc_fix",
    explicit: true,
    objectType,
    objectName,
    trkorr: input.scope.trkorr || undefined,
    packageName: input.scope.package || undefined,
    variant: input.variant || undefined,
    environment: input.environment,
    findings: input.findings.map((f) => ({
      priority: f.priority,
      rule: extractAtcCheckId(f) || f.checkTitle || undefined,
      message: f.message,
      objectType: f.objectType || undefined,
      objectName: f.objectName || undefined,
      line: f.line > 0 ? f.line : undefined,
      severity: f.priority === "P1" ? "error" : f.priority === "P2" ? "warning" : "info",
      sapUri: f.sapUri || undefined,
    })),
  };
}

export async function dispatchAtcFixToAgent(
  nav: SapLaneNavigation,
  input: Parameters<typeof buildAtcFixActionEvent>[0],
) {
  const out = await dispatchSapAgentActionViaNav(
    nav,
    buildAtcFixActionEvent(input),
    useSapStore.getState().agentDeliveryMode,
  );
  if (out.status === "sent") {
    nav.notify?.({
      title: "Замечания ATC переданы агенту",
      body: `Отправлено замечаний: ${input.findings.length}`,
      tone: "success",
    });
  }
  return out;
}

export function buildAtcCheckRpcPayload(input: BuildAtcCheckRpcPayloadInput): SapAtcCheckRequest {
  const ot = str(input.objectType);
  const raw = {
    workspaceId: str(input.workspaceId),
    profileId: str(input.profileId) || undefined,
    checkVariant: str(input.checkVariant) || undefined,
    ...(input.scopeKind === "transport"
      ? { trkorr: str(input.trkorr).toUpperCase() || undefined }
      : input.scopeKind === "package"
        ? { package: str(input.packageName).toUpperCase() || undefined }
        : {
            objectType: ot ? objectTypeCode(ot) : undefined,
            objectName: str(input.objectName).toUpperCase() || undefined,
          }),
  };
  return Object.fromEntries(
    Object.entries(raw).filter(([, v]) => v !== undefined),
  ) as SapAtcCheckRequest;
}

export async function requestAtcCheck(
  client: Pick<SapApiClient, "request">,
  input: BuildAtcCheckRpcPayloadInput,
  options?: {
    readonly signal?: AbortSignal | undefined;
    readonly timeoutMs?: number | undefined;
    readonly threadId?: string | undefined;
  },
): Promise<SapAtcCheckResult> {
  const payload = buildAtcCheckRpcPayload(input);
  const raw = await client.request("sap.atc.check", payload, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 120_000,
    caller: {
      surface: "panel",
      contributionId: "sap",
      workspaceId: payload.workspaceId ?? "",
      threadId: options?.threadId,
    },
  });
  return normalizeAtcCheckResult(raw, {
    kind: input.scopeKind,
    trkorr: payload.trkorr,
    package: payload.package,
    objectType: payload.objectType,
    objectName: payload.objectName,
  });
}

export const openAtcView = (
  workspaceId: string,
  nav: Pick<SapLaneNavigation, "openAtc">,
  target: SapAtcOpenTarget,
) => (nav.openAtc ? nav.openAtc(target) : useSapStore.getState().openAtc(workspaceId, target));

export function resolvePostAtcTransport(
  postAtc?: Pick<SapPostAtcResult, "scope" | "targetLabel"> | null,
): string | undefined {
  if (postAtc?.scope?.kind !== "transport") return undefined;
  const c = (str(postAtc.scope.trkorr) || str(postAtc.targetLabel)).toUpperCase();
  return c && !c.startsWith("$") && TR_RE.test(c) ? c : undefined;
}

export const resolvePostAtcTargetLabel = (
  postAtc?: Pick<SapPostAtcResult, "scope" | "targetLabel" | "status"> | null,
) => resolvePostAtcTransport(postAtc) ?? "Объекты публикации";

export function isPostAtcSkippedWithoutTargets(
  postAtc?: Pick<SapPostAtcResult, "status" | "targets" | "scope"> | null,
): boolean {
  if (!postAtc || postAtc.status !== "skipped") return false;
  if (postAtc.targets?.length || resolvePostAtcTransport(postAtc)) return false;
  return ![postAtc.scope?.objectName, postAtc.scope?.package].some(
    (v) => str(v) && str(v).toUpperCase() !== "$TMP",
  );
}

export const isPostAtcRenderable = (
  postAtc?: Pick<SapPostAtcResult, "status" | "targets" | "scope"> | null,
) => Boolean(postAtc && (postAtc.status !== "skipped" || !isPostAtcSkippedWithoutTargets(postAtc)));

export function normalizePostAtcSummary(value: unknown): SapAtcSummary {
  const rec = isRec(value) ? value : {};
  const [p1, p2, p3] = [posInt(rec.p1), posInt(rec.p2), posInt(rec.p3)];
  return { p1, p2, p3, total: posInt(rec.total ?? p1 + p2 + p3) };
}

export const postAtcToCheckResult = (p: SapPostAtcResult): SapAtcCheckResult =>
  normalizeAtcCheckResult({ ...p, findings: p.findings ?? [] }, p.scope);

export function formatPostAtcSummaryCounts(
  summary?: SapAtcSummary | null,
  opts: { readonly onlyNonZero?: boolean | undefined } = {},
): string {
  const s = normalizePostAtcSummary(summary);
  return (
    [
      ["P1", s.p1],
      ["P2", s.p2],
      ["P3", s.p3],
    ] as const
  )
    .filter(([, n]) => n > 0 || !opts.onlyNonZero)
    .map(([l, n]) => `${n} ${l}`)
    .join(" · ");
}

export function formatBlockedByPostAtcMessage(
  blocker: Pick<SapPostAtcBlocker, "prNumber" | "summary" | "violatingSummary">,
  kind: "pending" | "child" = "pending",
): string {
  const counts = formatPostAtcSummaryCounts(
    blocker.violatingSummary?.total ? blocker.violatingSummary : blocker.summary,
    {
      onlyNonZero: true,
    },
  );
  const prefix =
    kind === "child"
      ? `Ждёт исправления ATC в PR #${blocker.prNumber}`
      : `Сначала исправьте замечания ATC в PR #${blocker.prNumber}`;
  return counts ? `${prefix}: ${counts}` : prefix;
}

export function selectPostAtcActionableFindings(
  postAtc: Pick<SapPostAtcResult, "findings" | "threshold" | "violatingCount">,
): readonly SapAtcFinding[] {
  const all = sortAtcFindings(
    (postAtc.findings ?? []).map(normalizeAtcFinding).filter((f): f is SapAtcFinding => f !== null),
  );
  let scoped =
    postAtc.threshold === "p1"
      ? all.filter((f) => f.priority === "P1")
      : postAtc.threshold === "p2"
        ? all.filter((f) => f.priority !== "P3")
        : all;
  const expected = Math.max(0, Math.trunc(postAtc.violatingCount ?? 0));
  if (expected > 0 && scoped.length > expected) scoped = scoped.slice(0, expected);
  return expected > 0 && !scoped.length ? all.slice(0, expected) : scoped.length ? scoped : all;
}

export function formatPostAtcBelowThresholdHint(
  postAtc: Pick<SapPostAtcResult, "threshold" | "summary" | "findings">,
): string | undefined {
  if (summarizeAtcFindings(postAtc.findings ?? [], postAtc.summary).total <= 0) return undefined;
  return postAtc.threshold === "p2"
    ? "Ниже порога P1–P2"
    : postAtc.threshold === "p3"
      ? "Ниже порога P1–P3"
      : "Ниже порога P1";
}

export function formatPostAtcErrorMessage(postAtc: {
  readonly error?: string | undefined;
  readonly errorCode?: string | undefined;
}) {
  const title = "Не удалось выполнить ATC после публикации";
  if (
    postAtc.errorCode === "SAP_ATC_UNAVAILABLE" ||
    isAtcUnavailableError({ code: postAtc.errorCode, message: postAtc.error })
  ) {
    return { unavailable: true, reason: "ATC временно недоступна в SAP.", title };
  }
  const firstLine = (postAtc.error ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return { unavailable: false, reason: firstLine || "Проверка ATC не выполнена.", title };
}

export async function openAtcFindingSource(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly nav: {
    readonly openLocalFile: (relativePath: string, line?: number) => boolean | void;
    readonly openObjectDefinition: (target: {
      readonly type: string;
      readonly name: string;
      readonly profileId?: string | null;
    }) => void;
  };
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly finding: SapAtcFinding;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const name = input.finding.objectName.trim().toUpperCase();
  const type = input.finding.objectType.trim().toUpperCase() || "CLAS";
  const line = input.finding.line > 0 ? input.finding.line : undefined;
  if (!name) return;
  try {
    const res = await input.client.request(
      "sap.repository.openSource",
      {
        workspaceId: input.workspaceId,
        object: { type, name },
        ...(input.profileId ? { profileId: input.profileId } : {}),
      },
      {
        signal: input.signal,
        timeoutMs: 45_000,
        caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
      },
    );
    if (res?.path && input.nav.openLocalFile(res.path, line) !== false) return;
  } catch {
    if (input.signal?.aborted) return;
  }
  if (!input.signal?.aborted) input.nav.openObjectDefinition({ type, name });
}
