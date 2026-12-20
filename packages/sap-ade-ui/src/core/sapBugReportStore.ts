// oxlint-disable effecttsgo/global-date -- SAP ADE UI store records browser wall-clock timestamps outside the Effect runtime.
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

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Shared parser for `sap.bugReport.*` WebSocket event payloads used by both
 * `sapApiClient` and `sapNotifications`. Normalizes environment strictly to DEV/TEST/PRD.
 */
export function parseSapBugReportEvent(
  topic: "sap.bugReport.pending" | "sap.bugReport.updated" | "sap.bugReport.submitted",
  payload: Readonly<Record<string, unknown>>,
): SapBugReportEvent | null {
  const reportId = asNonEmptyString(payload.reportId);
  if (!reportId) return null;
  const rawStatus = payload.status;
  const status: BugReportStatus =
    rawStatus === "disabled" ||
    rawStatus === "pending_consent" ||
    rawStatus === "submitted" ||
    rawStatus === "rejected" ||
    rawStatus === "deduplicated" ||
    rawStatus === "rate_limited" ||
    rawStatus === "failed"
      ? rawStatus
      : topic === "sap.bugReport.submitted"
        ? "submitted"
        : "pending_consent";
  const rawMode = payload.mode;
  const mode: BugReportingMode =
    rawMode === "off" || rawMode === "consent" || rawMode === "auto" ? rawMode : "consent";
  const rawComponent = payload.component;
  const component: BugReportComponent | undefined =
    rawComponent === "ui" ||
    rawComponent === "sidecar" ||
    rawComponent === "mcp" ||
    rawComponent === "publish" ||
    rawComponent === "ddic" ||
    rawComponent === "other"
      ? rawComponent
      : undefined;
  const rawSeverity = payload.severity;
  const severity: BugReportSeverity | undefined =
    rawSeverity === "low" ||
    rawSeverity === "medium" ||
    rawSeverity === "high" ||
    rawSeverity === "critical"
      ? rawSeverity
      : undefined;
  const rawMeta = isPlainRecord(payload.metadata) ? payload.metadata : {};
  const rawEnv = typeof rawMeta.environment === "string" ? rawMeta.environment : undefined;
  const sanitizedEnv = sanitizeBugReportEnvironment(rawEnv);
  const metadata: BugReportMetadata = {
    taktVersion: asNonEmptyString(rawMeta.taktVersion) ?? "",
    sidecarVersion: asNonEmptyString(rawMeta.sidecarVersion) ?? "",
    os: asNonEmptyString(rawMeta.os) ?? "",
    ...(sanitizedEnv !== null
      ? { environment: sanitizedEnv }
      : rawEnv === ""
        ? { environment: "" }
        : {}),
  };
  const rawDraft = isPlainRecord(payload.draft) ? payload.draft : undefined;
  const draft: BugReportDraft | undefined =
    rawDraft && typeof rawDraft.title === "string"
      ? {
          title: rawDraft.title,
          summary: typeof rawDraft.summary === "string" ? rawDraft.summary : "",
          stepsToReproduce:
            typeof rawDraft.stepsToReproduce === "string" ? rawDraft.stepsToReproduce : "",
          expected: typeof rawDraft.expected === "string" ? rawDraft.expected : "",
          actual: typeof rawDraft.actual === "string" ? rawDraft.actual : "",
          severity:
            rawDraft.severity === "low" ||
            rawDraft.severity === "medium" ||
            rawDraft.severity === "high" ||
            rawDraft.severity === "critical"
              ? rawDraft.severity
              : (severity ?? "medium"),
          component:
            rawDraft.component === "ui" ||
            rawDraft.component === "sidecar" ||
            rawDraft.component === "mcp" ||
            rawDraft.component === "publish" ||
            rawDraft.component === "ddic" ||
            rawDraft.component === "other"
              ? rawDraft.component
              : (component ?? "other"),
          ...(typeof rawDraft.errorDetails === "string"
            ? { errorDetails: rawDraft.errorDetails }
            : {}),
        }
      : undefined;
  const redactionsApplied = Array.isArray(payload.redactionsApplied)
    ? payload.redactionsApplied.filter((item): item is string => typeof item === "string")
    : undefined;
  const rawErrorCode = payload.errorCode;
  const parseErrorCode = (value: unknown): BugReportErrorCode | undefined =>
    value === "not_configured" ||
    value === "glab_not_installed" ||
    value === "glab_not_authenticated" ||
    value === "project_inaccessible" ||
    value === "network_error" ||
    value === "timeout" ||
    value === "rate_limited"
      ? value
      : undefined;
  const errorCode = parseErrorCode(rawErrorCode);
  const transportErrorCode = parseErrorCode(payload.transportErrorCode);

  const fingerprint = asNonEmptyString(payload.fingerprint);
  const title = asNonEmptyString(payload.title);
  const redactionCount = asFiniteNumber(payload.redactionCount);
  const issueId = asFiniteNumber(payload.issueId);
  const issueIid = asFiniteNumber(payload.issueIid);
  const issueUrl = asNonEmptyString(payload.issueUrl);
  const error = asNonEmptyString(payload.error);
  const hint = asNonEmptyString(payload.hint);
  const reason = asNonEmptyString(payload.reason);
  const agentSignal = asNonEmptyString(payload.agentSignal);
  const transportKind = asNonEmptyString(payload.transportKind);
  const transportHint = asNonEmptyString(payload.transportHint);
  const effectiveGitlabHost = asNonEmptyString(payload.effectiveGitlabHost);
  const effectiveGitlabProject = asNonEmptyString(payload.effectiveGitlabProject);
  const createdAt = asNonEmptyString(payload.createdAt);
  const updatedAt = asNonEmptyString(payload.updatedAt);
  const workspaceId = asNonEmptyString(payload.workspaceId);
  const threadId = asNonEmptyString(payload.threadId);

  return {
    reportId,
    status,
    mode,
    metadata,
    ...(fingerprint ? { fingerprint } : {}),
    ...(title ? { title } : {}),
    ...(component ? { component } : {}),
    ...(severity ? { severity } : {}),
    ...(draft ? { draft } : {}),
    ...(redactionsApplied ? { redactionsApplied } : {}),
    ...(redactionCount !== undefined ? { redactionCount } : {}),
    ...(issueId !== undefined ? { issueId } : {}),
    ...(issueIid !== undefined ? { issueIid } : {}),
    ...(issueUrl ? { issueUrl } : {}),
    ...(typeof payload.deduplicated === "boolean" ? { deduplicated: payload.deduplicated } : {}),
    ...(error ? { error } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(hint ? { hint } : {}),
    ...(reason ? { reason } : {}),
    ...(agentSignal ? { agentSignal } : {}),
    ...(typeof payload.transportConfigured === "boolean"
      ? { transportConfigured: payload.transportConfigured }
      : {}),
    ...(transportKind ? { transportKind } : {}),
    ...(transportErrorCode ? { transportErrorCode } : {}),
    ...(transportHint ? { transportHint } : {}),
    ...(effectiveGitlabHost ? { effectiveGitlabHost } : {}),
    ...(effectiveGitlabProject ? { effectiveGitlabProject } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(threadId ? { threadId } : {}),
  };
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

export function isBugReportTransportConfigured(
  config: BugReportingConfig,
  explicitConfigured?: boolean | undefined,
): boolean {
  if (typeof explicitConfigured === "boolean") return explicitConfigured;
  return Boolean(
    (config.gitlabHost?.trim() && config.gitlabProject?.trim()) || config.endpointUrl?.trim(),
  );
}

let bugReportSettingsOpener: (() => void) | null = null;

export function registerBugReportSettingsOpener(opener: (() => void) | null): () => void {
  bugReportSettingsOpener = opener;
  return () => {
    if (bugReportSettingsOpener === opener) {
      bugReportSettingsOpener = null;
    }
  };
}

export function openBugReportSettings(): boolean {
  if (!bugReportSettingsOpener) return false;
  bugReportSettingsOpener();
  return true;
}

export const EMPTY_BUG_REPORT_CONFIG: BugReportingConfig = {
  mode: "off",
};

export const EMPTY_ENVIRONMENT_BUG_REPORTS: EnvironmentBugReportsState = {
  reportsById: {},
  reportOrder: [],
  pendingCount: 0,
  config: EMPTY_BUG_REPORT_CONFIG,
  dismissedIds: {},
  hydrated: false,
};

function countPending(reportsById: Readonly<Record<string, BugReportRecord>>): number {
  let count = 0;
  for (const record of Object.values(reportsById)) {
    if (record.status === "pending_consent") count += 1;
  }
  return count;
}

function recordFromEvent(
  event: SapBugReportEvent,
  existing: BugReportRecord | undefined,
): BugReportRecord {
  const now = event.updatedAt ?? existing?.updatedAt ?? new Date().toISOString();
  const createdAt = event.createdAt ?? existing?.createdAt ?? now;
  const fallbackDraft = existing?.draft ?? {
    title: event.title ?? "",
    summary: "",
    stepsToReproduce: "",
    expected: "",
    actual: "",
    severity: event.severity ?? "medium",
    component: event.component ?? "other",
  };
  const draft = event.draft ?? {
    ...fallbackDraft,
    ...(event.title ? { title: event.title } : {}),
    ...(event.severity ? { severity: event.severity } : {}),
    ...(event.component ? { component: event.component } : {}),
  };
  const metadata = event.metadata ??
    existing?.metadata ?? {
      taktVersion: "",
      sidecarVersion: "",
      os: "",
    };

  return {
    reportId: event.reportId,
    status: event.status,
    mode: event.mode ?? existing?.mode ?? "consent",
    fingerprint: event.fingerprint ?? existing?.fingerprint ?? "",
    draft,
    metadata,
    redactionsApplied: event.redactionsApplied ?? existing?.redactionsApplied ?? [],
    ...(event.redactionCount !== undefined
      ? { redactionCount: event.redactionCount }
      : existing?.redactionCount !== undefined
        ? { redactionCount: existing.redactionCount }
        : {}),
    ...(event.issueId !== undefined
      ? { issueId: event.issueId }
      : existing?.issueId !== undefined
        ? { issueId: existing.issueId }
        : {}),
    ...(event.issueIid !== undefined
      ? { issueIid: event.issueIid }
      : existing?.issueIid !== undefined
        ? { issueIid: existing.issueIid }
        : {}),
    ...(event.issueUrl !== undefined
      ? { issueUrl: event.issueUrl }
      : existing?.issueUrl !== undefined
        ? { issueUrl: existing.issueUrl }
        : {}),
    ...(event.deduplicated !== undefined
      ? { deduplicated: event.deduplicated }
      : existing?.deduplicated !== undefined
        ? { deduplicated: existing.deduplicated }
        : {}),
    ...(event.error !== undefined
      ? { error: event.error }
      : event.status === "failed" || event.status === "rate_limited"
        ? existing?.error !== undefined
          ? { error: existing.error }
          : {}
        : {}),
    ...(event.errorCode !== undefined
      ? { errorCode: event.errorCode }
      : event.status === "failed" || event.status === "rate_limited"
        ? existing?.errorCode !== undefined
          ? { errorCode: existing.errorCode }
          : {}
        : {}),
    ...(event.hint !== undefined
      ? { hint: event.hint }
      : event.status === "failed" || event.status === "rate_limited"
        ? existing?.hint !== undefined
          ? { hint: existing.hint }
          : {}
        : {}),
    ...(event.reason !== undefined
      ? { rejectionReason: event.reason }
      : existing?.rejectionReason !== undefined
        ? { rejectionReason: existing.rejectionReason }
        : {}),
    ...(event.workspaceId !== undefined
      ? { workspaceId: event.workspaceId }
      : existing?.workspaceId !== undefined
        ? { workspaceId: existing.workspaceId }
        : {}),
    ...(event.threadId !== undefined
      ? { threadId: event.threadId }
      : existing?.threadId !== undefined
        ? { threadId: existing.threadId }
        : {}),
    createdAt,
    updatedAt: now,
    ...(event.status === "submitted" || event.status === "deduplicated"
      ? { submittedAt: existing?.submittedAt ?? now }
      : existing?.submittedAt !== undefined
        ? { submittedAt: existing.submittedAt }
        : {}),
  };
}

function mergeActionResult(
  existing: BugReportRecord | undefined,
  result: SapBugReportConfirmResult | SapBugReportRejectResult,
): BugReportRecord | null {
  if (result.record) return result.record;
  if (!existing) return null;
  const now = new Date().toISOString();
  const isFailure = result.status === "failed" || result.status === "rate_limited";
  const { error: _prevErr, errorCode: _prevCode, hint: _prevHint, ...base } = existing;
  return {
    ...base,
    status: result.status,
    ...(result.issueId !== undefined ? { issueId: result.issueId } : {}),
    ...(result.issueIid !== undefined ? { issueIid: result.issueIid } : {}),
    ...(result.issueUrl !== undefined ? { issueUrl: result.issueUrl } : {}),
    ...(result.deduplicated !== undefined ? { deduplicated: result.deduplicated } : {}),
    ...(isFailure && result.error !== undefined ? { error: result.error } : {}),
    ...(isFailure && result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
    ...(isFailure && result.hint !== undefined ? { hint: result.hint } : {}),
    ...(result.reason !== undefined ? { rejectionReason: result.reason } : {}),
    updatedAt: now,
    ...(result.status === "submitted" || result.status === "deduplicated"
      ? { submittedAt: existing.submittedAt ?? now }
      : {}),
  };
}

export interface SapBugReportStoreState {
  readonly byEnvironmentId: Readonly<Record<string, EnvironmentBugReportsState>>;
  readonly hydrate: (environmentId: string, result: SapBugReportListResult) => void;
  readonly upsertFromEvent: (environmentId: string, event: SapBugReportEvent) => BugReportRecord;
  readonly applyConfirmResult: (
    environmentId: string,
    result: SapBugReportConfirmResult,
  ) => BugReportRecord | null;
  readonly applyRejectResult: (
    environmentId: string,
    result: SapBugReportRejectResult,
  ) => BugReportRecord | null;
  readonly setConfig: (environmentId: string, config: BugReportingConfig) => void;
  readonly dismissReport: (environmentId: string, reportId: string) => void;
  readonly clearEnvironment: (environmentId: string) => void;
}

export function createSapBugReportStore() {
  return create<SapBugReportStoreState>((set, get) => ({
    byEnvironmentId: {},

    hydrate: (environmentId, result) => {
      set((state) => {
        const prev = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        const reportsById: Record<string, BugReportRecord> = {};
        const reportOrder: string[] = [];
        for (const report of result.reports) {
          if (!report?.reportId) continue;
          reportsById[report.reportId] = report;
          reportOrder.push(report.reportId);
        }
        const nextConfig = result.config ?? prev.config;
        const nextTransportConfigured = isBugReportTransportConfigured(
          nextConfig,
          result.transportConfigured,
        );
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...prev,
              reportsById,
              reportOrder,
              pendingCount:
                typeof result.pendingCount === "number"
                  ? result.pendingCount
                  : countPending(reportsById),
              config: nextConfig,
              transportConfigured: nextTransportConfigured,
              transportKind: result.transportKind,
              transportErrorCode: result.transportErrorCode,
              transportHint: result.transportHint,
              effectiveGitlabHost: result.effectiveGitlabHost,
              effectiveGitlabProject: result.effectiveGitlabProject,
              hydrated: true,
            },
          },
        };
      });
    },

    upsertFromEvent: (environmentId, event) => {
      const prev = get().byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
      const existing = prev.reportsById[event.reportId];
      const nextRecord = recordFromEvent(event, existing);
      set((state) => {
        const current = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        const reportsById = {
          ...current.reportsById,
          [nextRecord.reportId]: nextRecord,
        };
        const reportOrder = current.reportOrder.includes(nextRecord.reportId)
          ? current.reportOrder
          : [...current.reportOrder, nextRecord.reportId];
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...current,
              reportsById,
              reportOrder,
              pendingCount: countPending(reportsById),
              ...(event.transportConfigured !== undefined
                ? { transportConfigured: event.transportConfigured }
                : {}),
              ...(event.transportKind !== undefined ? { transportKind: event.transportKind } : {}),
              ...(event.transportErrorCode !== undefined
                ? { transportErrorCode: event.transportErrorCode }
                : event.transportConfigured === true
                  ? { transportErrorCode: undefined }
                  : {}),
              ...(event.transportHint !== undefined
                ? { transportHint: event.transportHint }
                : event.transportConfigured === true
                  ? { transportHint: undefined }
                  : {}),
              ...(event.effectiveGitlabHost !== undefined
                ? { effectiveGitlabHost: event.effectiveGitlabHost }
                : {}),
              ...(event.effectiveGitlabProject !== undefined
                ? { effectiveGitlabProject: event.effectiveGitlabProject }
                : {}),
            },
          },
        };
      });
      return nextRecord;
    },

    applyConfirmResult: (environmentId, result) => {
      const prev = get().byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
      const merged = mergeActionResult(prev.reportsById[result.reportId], result);
      if (!merged) return null;
      set((state) => {
        const current = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        const reportsById = {
          ...current.reportsById,
          [merged.reportId]: merged,
        };
        const reportOrder = current.reportOrder.includes(merged.reportId)
          ? current.reportOrder
          : [...current.reportOrder, merged.reportId];
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...current,
              reportsById,
              reportOrder,
              pendingCount: countPending(reportsById),
            },
          },
        };
      });
      return merged;
    },

    applyRejectResult: (environmentId, result) => {
      const prev = get().byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
      const merged = mergeActionResult(prev.reportsById[result.reportId], result);
      if (!merged) return null;
      set((state) => {
        const current = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        const reportsById = {
          ...current.reportsById,
          [merged.reportId]: merged,
        };
        const reportOrder = current.reportOrder.includes(merged.reportId)
          ? current.reportOrder
          : [...current.reportOrder, merged.reportId];
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...current,
              reportsById,
              reportOrder,
              pendingCount: countPending(reportsById),
            },
          },
        };
      });
      return merged;
    },

    setConfig: (environmentId, config) => {
      set((state) => {
        const current = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        const transportConfigured = isBugReportTransportConfigured(config);
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...current,
              config,
              transportConfigured,
              effectiveGitlabHost: config.gitlabHost?.trim() || undefined,
              effectiveGitlabProject: config.gitlabProject?.trim() || undefined,
              ...(transportConfigured
                ? { transportErrorCode: undefined, transportHint: undefined }
                : {}),
            },
          },
        };
      });
    },

    dismissReport: (environmentId, reportId) => {
      set((state) => {
        const current = state.byEnvironmentId[environmentId] ?? EMPTY_ENVIRONMENT_BUG_REPORTS;
        return {
          byEnvironmentId: {
            ...state.byEnvironmentId,
            [environmentId]: {
              ...current,
              dismissedIds: {
                ...current.dismissedIds,
                [reportId]: true,
              },
            },
          },
        };
      });
    },

    clearEnvironment: (environmentId) => {
      set((state) => {
        if (!Object.hasOwn(state.byEnvironmentId, environmentId)) return state;
        const next = { ...state.byEnvironmentId };
        delete next[environmentId];
        return { byEnvironmentId: next };
      });
    },
  }));
}

export const useSapBugReportStore = createSapBugReportStore();

export function selectBugReportsForThread(
  state: Pick<SapBugReportStoreState, "byEnvironmentId">,
  environmentId: string,
  threadId: string | null | undefined,
  workspaceId?: string | null | undefined,
): readonly BugReportRecord[] {
  const slice = state.byEnvironmentId[environmentId];
  if (!slice) return [];
  const visible: BugReportRecord[] = [];
  for (const id of slice.reportOrder) {
    if (slice.dismissedIds[id]) continue;
    const record = slice.reportsById[id];
    if (!record) continue;
    if (record.status === "disabled" || record.status === "rejected") continue;
    if (record.threadId) {
      if (!threadId || record.threadId !== threadId) continue;
    } else if (record.workspaceId) {
      if (!workspaceId || record.workspaceId !== workspaceId) continue;
    } else if (!threadId && !workspaceId) {
      continue;
    }
    visible.push(record);
  }
  return visible;
}

export function selectActionableBugReports(
  state: Pick<SapBugReportStoreState, "byEnvironmentId">,
  environmentId: string,
  workspaceId?: string | null | undefined,
): readonly BugReportRecord[] {
  const slice = state.byEnvironmentId[environmentId];
  if (!slice) return [];
  const items: BugReportRecord[] = [];
  for (const id of slice.reportOrder) {
    if (slice.dismissedIds[id]) continue;
    const record = slice.reportsById[id];
    if (!record) continue;
    if (
      record.status !== "pending_consent" &&
      record.status !== "failed" &&
      record.status !== "rate_limited"
    ) {
      continue;
    }
    if (workspaceId && record.workspaceId && record.workspaceId !== workspaceId) continue;
    items.push(record);
  }
  return items;
}
