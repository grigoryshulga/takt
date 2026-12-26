// oxlint-disable effecttsgo/global-date -- browser wall-clock timestamps outside Effect.
import { create } from "zustand";
import { sanitizeBugReportEnvironment } from "../bugreport/bugReportModel";
import type {
  BugReportComponent,
  BugReportDraft,
  BugReportErrorCode,
  BugReportingConfig,
  BugReportingMode,
  BugReportMetadata,
  BugReportRecord,
  BugReportSeverity,
  BugReportStatus,
  SapBugReportConfirmResult,
  SapBugReportEvent,
  SapBugReportListResult,
  SapBugReportRejectResult,
} from "./models";

const isPlain = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const finNum = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const pickEnum = <T extends string>(v: unknown, words: string): T | undefined =>
  typeof v === "string" && words.split(" ").includes(v) ? (v as T) : undefined;
const compact = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };

const STATUSES = "disabled pending_consent submitted rejected deduplicated rate_limited failed";
const MODES = "off consent auto";
const COMPONENTS = "ui sidecar mcp publish ddic other";
const SEVERITIES = "low medium high critical";
const ERR_CODES =
  "not_configured glab_not_installed glab_not_authenticated project_inaccessible network_error timeout rate_limited";

export function parseSapBugReportEvent(
  topic: "sap.bugReport.pending" | "sap.bugReport.updated" | "sap.bugReport.submitted",
  p: Readonly<Record<string, unknown>>,
): SapBugReportEvent | null {
  const reportId = nonEmpty(p.reportId);
  if (!reportId) return null;
  const status =
    pickEnum<BugReportStatus>(p.status, STATUSES) ??
    (topic === "sap.bugReport.submitted" ? "submitted" : "pending_consent");
  const mode = pickEnum<BugReportingMode>(p.mode, MODES) ?? "consent";
  const component = pickEnum<BugReportComponent>(p.component, COMPONENTS);
  const severity = pickEnum<BugReportSeverity>(p.severity, SEVERITIES);
  const rawMeta = isPlain(p.metadata) ? p.metadata : {};
  const rawEnv = typeof rawMeta.environment === "string" ? rawMeta.environment : undefined;
  const metadata: BugReportMetadata = {
    taktVersion: nonEmpty(rawMeta.taktVersion) ?? "",
    sidecarVersion: nonEmpty(rawMeta.sidecarVersion) ?? "",
    os: nonEmpty(rawMeta.os) ?? "",
    ...compact({
      environment: sanitizeBugReportEnvironment(rawEnv) ?? (rawEnv === "" ? "" : undefined),
    }),
  };
  const rd = isPlain(p.draft) ? p.draft : undefined;
  const draft: BugReportDraft | undefined =
    rd && typeof rd.title === "string"
      ? {
          title: rd.title,
          summary: typeof rd.summary === "string" ? rd.summary : "",
          stepsToReproduce: typeof rd.stepsToReproduce === "string" ? rd.stepsToReproduce : "",
          expected: typeof rd.expected === "string" ? rd.expected : "",
          actual: typeof rd.actual === "string" ? rd.actual : "",
          severity: pickEnum<BugReportSeverity>(rd.severity, SEVERITIES) ?? severity ?? "medium",
          component: pickEnum<BugReportComponent>(rd.component, COMPONENTS) ?? component ?? "other",
          ...compact({
            errorDetails: typeof rd.errorDetails === "string" ? rd.errorDetails : undefined,
          }),
        }
      : undefined;
  const out: Record<string, unknown> = {
    reportId,
    status,
    mode,
    metadata,
    ...compact({
      component,
      severity,
      draft,
      redactionsApplied: Array.isArray(p.redactionsApplied)
        ? p.redactionsApplied.filter((i): i is string => typeof i === "string")
        : undefined,
      deduplicated: typeof p.deduplicated === "boolean" ? p.deduplicated : undefined,
      transportConfigured:
        typeof p.transportConfigured === "boolean" ? p.transportConfigured : undefined,
      errorCode: pickEnum<BugReportErrorCode>(p.errorCode, ERR_CODES),
      transportErrorCode: pickEnum<BugReportErrorCode>(p.transportErrorCode, ERR_CODES),
    }),
  };
  for (const k of "fingerprint title issueUrl error hint reason agentSignal transportKind transportHint effectiveGitlabHost effectiveGitlabProject createdAt updatedAt workspaceId threadId".split(
    " ",
  )) {
    const v = nonEmpty(p[k]);
    if (v) out[k] = v;
  }
  for (const k of ["redactionCount", "issueId", "issueIid"]) {
    const v = finNum(p[k]);
    if (v !== undefined) out[k] = v;
  }
  return out as unknown as SapBugReportEvent;
}

export interface EnvironmentBugReportsState {
  readonly reportsById: Readonly<Record<string, BugReportRecord>>;
  readonly reportOrder: readonly string[];
  readonly pendingCount: number;
  readonly config: BugReportingConfig;
  readonly transportConfigured?: boolean | undefined;
  readonly transportKind?: string | undefined;
  readonly transportErrorCode?: BugReportErrorCode | undefined;
  readonly transportHint?: string | undefined;
  readonly effectiveGitlabHost?: string | undefined;
  readonly effectiveGitlabProject?: string | undefined;
  readonly dismissedIds: Readonly<Record<string, true>>;
  readonly hydrated: boolean;
}

export const isBugReportTransportConfigured = (
  c: BugReportingConfig,
  explicit?: boolean,
): boolean =>
  typeof explicit === "boolean"
    ? explicit
    : Boolean((c.gitlabHost?.trim() && c.gitlabProject?.trim()) || c.endpointUrl?.trim());

let settingsOpener: (() => void) | null = null;
export function registerBugReportSettingsOpener(opener: (() => void) | null): () => void {
  settingsOpener = opener;
  return () => {
    if (settingsOpener === opener) settingsOpener = null;
  };
}
export function openBugReportSettings(): boolean {
  if (!settingsOpener) return false;
  settingsOpener();
  return true;
}

export const EMPTY_BUG_REPORT_CONFIG: BugReportingConfig = { mode: "off" };
export const EMPTY_ENVIRONMENT_BUG_REPORTS: EnvironmentBugReportsState = {
  reportsById: {},
  reportOrder: [],
  pendingCount: 0,
  config: EMPTY_BUG_REPORT_CONFIG,
  dismissedIds: {},
  hydrated: false,
};

const countPending = (rs: Readonly<Record<string, BugReportRecord>>) =>
  Object.values(rs).filter((r) => r.status === "pending_consent").length;
const isFail = (s: BugReportStatus) => s === "failed" || s === "rate_limited";
const isSub = (s: BugReportStatus) => s === "submitted" || s === "deduplicated";

function recordFromEvent(ev: SapBugReportEvent, ex?: BugReportRecord): BugReportRecord {
  const now = ev.updatedAt ?? ex?.updatedAt ?? new Date().toISOString();
  const baseDraft = ex?.draft ?? {
    title: ev.title ?? "",
    summary: "",
    stepsToReproduce: "",
    expected: "",
    actual: "",
    severity: ev.severity ?? "medium",
    component: ev.component ?? "other",
  };
  const rec: Record<string, unknown> = {
    reportId: ev.reportId,
    status: ev.status,
    mode: ev.mode ?? ex?.mode ?? "consent",
    fingerprint: ev.fingerprint ?? ex?.fingerprint ?? "",
    draft: ev.draft ?? {
      ...baseDraft,
      ...compact({ title: ev.title || undefined, severity: ev.severity, component: ev.component }),
    },
    metadata: ev.metadata ?? ex?.metadata ?? { taktVersion: "", sidecarVersion: "", os: "" },
    redactionsApplied: ev.redactionsApplied ?? ex?.redactionsApplied ?? [],
    createdAt: ev.createdAt ?? ex?.createdAt ?? now,
    updatedAt: now,
    ...compact({
      rejectionReason: ev.reason ?? ex?.rejectionReason,
      submittedAt: isSub(ev.status) ? (ex?.submittedAt ?? now) : ex?.submittedAt,
    }),
  };
  for (const k of [
    "redactionCount",
    "issueId",
    "issueIid",
    "issueUrl",
    "deduplicated",
    "workspaceId",
    "threadId",
  ] as const)
    if ((ev[k] ?? ex?.[k]) !== undefined) rec[k] = ev[k] ?? ex?.[k];
  for (const k of ["error", "errorCode", "hint"] as const) {
    const v = ev[k] !== undefined ? ev[k] : isFail(ev.status) ? ex?.[k] : undefined;
    if (v !== undefined) rec[k] = v;
  }
  return rec as unknown as BugReportRecord;
}

function mergeAction(
  ex: BugReportRecord | undefined,
  r: SapBugReportConfirmResult | SapBugReportRejectResult,
): BugReportRecord | null {
  if (r.record) return r.record;
  if (!ex) return null;
  const now = new Date().toISOString();
  const { error: _e, errorCode: _ec, hint: _h, ...base } = ex;
  const fail = isFail(r.status);
  return {
    ...base,
    status: r.status,
    updatedAt: now,
    ...compact({
      issueId: r.issueId,
      issueIid: r.issueIid,
      issueUrl: r.issueUrl,
      deduplicated: r.deduplicated,
      error: fail ? r.error : undefined,
      errorCode: fail ? r.errorCode : undefined,
      hint: fail ? r.hint : undefined,
      rejectionReason: r.reason,
      submittedAt: isSub(r.status) ? (ex.submittedAt ?? now) : undefined,
    }),
  };
}

type BugStoreData = {
  readonly byEnvironmentId: Readonly<Record<string, EnvironmentBugReportsState>>;
};
function buildBugReportStore(
  set: (fn: (s: BugStoreData) => Partial<BugStoreData> | BugStoreData) => void,
  get: () => BugStoreData,
) {
  const patchEnv = (
    id: string,
    fn: (c: EnvironmentBugReportsState) => EnvironmentBugReportsState,
  ) =>
    set((s) => ({
      byEnvironmentId: {
        ...s.byEnvironmentId,
        [id]: fn(s.byEnvironmentId[id] ?? EMPTY_ENVIRONMENT_BUG_REPORTS),
      },
    }));
  const upsert = (id: string, rec: BugReportRecord, extra?: Partial<EnvironmentBugReportsState>) =>
    patchEnv(id, (cur) => {
      const reportsById = { ...cur.reportsById, [rec.reportId]: rec };
      return {
        ...cur,
        reportsById,
        reportOrder: cur.reportOrder.includes(rec.reportId)
          ? cur.reportOrder
          : [...cur.reportOrder, rec.reportId],
        pendingCount: countPending(reportsById),
        ...extra,
      };
    });
  const applyAction = (id: string, r: SapBugReportConfirmResult | SapBugReportRejectResult) => {
    const m = mergeAction(
      (get().byEnvironmentId[id] ?? EMPTY_ENVIRONMENT_BUG_REPORTS).reportsById[r.reportId],
      r,
    );
    if (m) upsert(id, m);
    return m;
  };
  return {
    byEnvironmentId: {} as Readonly<Record<string, EnvironmentBugReportsState>>,
    hydrate: (id: string, r: SapBugReportListResult) =>
      patchEnv(id, (prev) => {
        const reportsById: Record<string, BugReportRecord> = {};
        const reportOrder: string[] = [];
        for (const rep of r.reports)
          if (rep?.reportId) {
            reportsById[rep.reportId] = rep;
            reportOrder.push(rep.reportId);
          }
        const config = r.config ?? prev.config;
        return {
          ...prev,
          reportsById,
          reportOrder,
          config,
          hydrated: true,
          pendingCount:
            typeof r.pendingCount === "number" ? r.pendingCount : countPending(reportsById),
          transportConfigured: isBugReportTransportConfigured(config, r.transportConfigured),
          transportKind: r.transportKind,
          transportErrorCode: r.transportErrorCode,
          transportHint: r.transportHint,
          effectiveGitlabHost: r.effectiveGitlabHost,
          effectiveGitlabProject: r.effectiveGitlabProject,
        };
      }),
    upsertFromEvent: (id: string, ev: SapBugReportEvent) => {
      const next = recordFromEvent(
        ev,
        (get().byEnvironmentId[id] ?? EMPTY_ENVIRONMENT_BUG_REPORTS).reportsById[ev.reportId],
      );
      upsert(id, next, {
        ...compact({
          transportConfigured: ev.transportConfigured,
          transportKind: ev.transportKind,
          transportErrorCode: ev.transportErrorCode,
          transportHint: ev.transportHint,
          effectiveGitlabHost: ev.effectiveGitlabHost,
          effectiveGitlabProject: ev.effectiveGitlabProject,
        }),
        ...(ev.transportConfigured === true && ev.transportErrorCode === undefined
          ? { transportErrorCode: undefined }
          : {}),
        ...(ev.transportConfigured === true && ev.transportHint === undefined
          ? { transportHint: undefined }
          : {}),
      });
      return next;
    },
    applyConfirmResult: (id: string, r: SapBugReportConfirmResult) => applyAction(id, r),
    applyRejectResult: (id: string, r: SapBugReportRejectResult) => applyAction(id, r),
    setConfig: (id: string, config: BugReportingConfig) =>
      patchEnv(id, (cur) => {
        const transportConfigured = isBugReportTransportConfigured(config);
        return {
          ...cur,
          config,
          transportConfigured,
          effectiveGitlabHost: config.gitlabHost?.trim() || undefined,
          effectiveGitlabProject: config.gitlabProject?.trim() || undefined,
          ...(transportConfigured
            ? { transportErrorCode: undefined, transportHint: undefined }
            : {}),
        };
      }),
    dismissReport: (id: string, reportId: string) =>
      patchEnv(id, (cur) => ({ ...cur, dismissedIds: { ...cur.dismissedIds, [reportId]: true } })),
    clearEnvironment: (id: string) =>
      set((s) => {
        if (!Object.hasOwn(s.byEnvironmentId, id)) return s;
        const { [id]: _, ...byEnvironmentId } = s.byEnvironmentId;
        return { byEnvironmentId };
      }),
  };
}

export type SapBugReportStoreState = ReturnType<typeof buildBugReportStore>;
export const createSapBugReportStore = () =>
  create<SapBugReportStoreState>()((set, get) => buildBugReportStore(set, get));
export const useSapBugReportStore = createSapBugReportStore();

const selectVisible = (
  s: Pick<SapBugReportStoreState, "byEnvironmentId">,
  id: string,
  pred: (r: BugReportRecord) => boolean,
): readonly BugReportRecord[] => {
  const sl = s.byEnvironmentId[id];
  return sl
    ? sl.reportOrder.flatMap((rid) =>
        !sl.dismissedIds[rid] && sl.reportsById[rid] && pred(sl.reportsById[rid]!)
          ? [sl.reportsById[rid]!]
          : [],
      )
    : [];
};
export const selectBugReportsForThread = (
  s: Pick<SapBugReportStoreState, "byEnvironmentId">,
  envId: string,
  threadId: string | null | undefined,
  wsId?: string | null,
): readonly BugReportRecord[] =>
  selectVisible(
    s,
    envId,
    (r) =>
      r.status !== "disabled" &&
      r.status !== "rejected" &&
      (r.threadId
        ? Boolean(threadId && r.threadId === threadId)
        : r.workspaceId
          ? Boolean(wsId && r.workspaceId === wsId)
          : Boolean(threadId || wsId)),
  );
export const selectActionableBugReports = (
  s: Pick<SapBugReportStoreState, "byEnvironmentId">,
  envId: string,
  wsId?: string | null,
): readonly BugReportRecord[] =>
  selectVisible(
    s,
    envId,
    (r) =>
      (r.status === "pending_consent" || isFail(r.status)) &&
      (!wsId || !r.workspaceId || r.workspaceId === wsId),
  );
