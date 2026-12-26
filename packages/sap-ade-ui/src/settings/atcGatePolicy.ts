import type {
  SapAtcGateAction,
  SapAtcGateMode,
  SapAtcGateThreshold,
  SettingsProfile,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapSettingsSaveProfileRequest,
  SapSettingsSnapshot,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";

export interface AtcGatePolicyPair {
  readonly threshold: SapAtcGateThreshold;
  readonly action: SapAtcGateAction;
}
export interface AtcGatePolicyTriple {
  readonly atcGateMode: SapAtcGateMode;
  readonly atcGateThreshold: SapAtcGateThreshold;
  readonly atcGateAction: SapAtcGateAction;
}
export interface AtcGatePolicyInput {
  readonly atcGateMode?: unknown;
  readonly atcGateThreshold?: unknown;
  readonly atcGateAction?: unknown;
}

export const DEFAULT_ATC_GATE_POLICY: AtcGatePolicyTriple = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
};
export const ATC_THRESHOLD_OPTIONS = [
  { value: "off", label: "Выкл" },
  { value: "p1", label: "P1" },
  { value: "p2", label: "P2" },
  { value: "p3", label: "P3" },
] as const;
export const ATC_ACTION_ITEMS = [
  { id: "warn", label: "Предупреждение" },
  { id: "block", label: "Блок" },
] as const;
export const ATC_POST_PUBLISH_BASE_HINT = "Проверяет код в SAP после публикации в DEV.";
export const ATC_BLOCK_ACTION_TOOLTIP =
  "Требует исправить замечания до дальнейшего продвижения. Запись в SAP и повторная публикация исправлений не блокируются.";
export const DEFAULT_ARCHITECTURE_RULES_FILE = "sap-architecture.json";

const THRESHOLD_LBL = { off: "Выкл", p1: "P1", p2: "P2", p3: "P3" } as const;
const ACTION_LBL = { warn: "Предупреждение", block: "Блок" } as const;

const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const parseEnum = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => {
  if (typeof v !== "string") return undefined;
  const n = v.trim().toLowerCase() as T;
  return allowed.includes(n) ? n : undefined;
};

export const parseAtcGateMode = (v: unknown) =>
  parseEnum<SapAtcGateMode>(v, ["off", "warn", "block"]);
export const parseAtcGateThreshold = (v: unknown) =>
  parseEnum<SapAtcGateThreshold>(v, ["off", "p1", "p2", "p3"]);
export const parseAtcGateAction = (v: unknown) => parseEnum<SapAtcGateAction>(v, ["warn", "block"]);

export const hasAtcGatePolicyFields = (v: unknown): boolean =>
  isRec(v) &&
  (parseAtcGateThreshold(v.atcGateThreshold) !== undefined ||
    parseAtcGateAction(v.atcGateAction) !== undefined ||
    parseAtcGateMode(v.atcGateMode) !== undefined);

export function legacyAtcGateModeToPolicy(mode: unknown): AtcGatePolicyPair {
  const m = parseAtcGateMode(mode);
  if (m === "warn") return { threshold: "p3", action: "warn" };
  if (m === "block") return { threshold: "p1", action: "block" };
  return { threshold: "off", action: "warn" };
}

export const atcGatePolicyToLegacyMode = (
  t: SapAtcGateThreshold,
  a: SapAtcGateAction,
): SapAtcGateMode => (t === "off" ? "off" : a === "block" ? "block" : "warn");

function resolveAgainst(input: unknown, base: AtcGatePolicyPair): AtcGatePolicyTriple {
  const make = (threshold: SapAtcGateThreshold, action: SapAtcGateAction): AtcGatePolicyTriple => ({
    atcGateThreshold: threshold,
    atcGateAction: action,
    atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
  });
  if (!isRec(input)) return make(base.threshold, base.action);
  const t = parseAtcGateThreshold(input.atcGateThreshold);
  const a = parseAtcGateAction(input.atcGateAction);
  const lm = parseAtcGateMode(input.atcGateMode);
  const lp = lm !== undefined ? legacyAtcGateModeToPolicy(lm) : undefined;
  if (t !== undefined || a !== undefined)
    return make(t ?? lp?.threshold ?? base.threshold, a ?? lp?.action ?? base.action);
  return lp ? make(lp.threshold, lp.action) : make(base.threshold, base.action);
}

export function resolveAtcGatePolicy(
  input: unknown,
  fallback: AtcGatePolicyInput = DEFAULT_ATC_GATE_POLICY,
): AtcGatePolicyTriple {
  const fb = resolveAgainst(fallback, {
    threshold: DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_ATC_GATE_POLICY.atcGateAction,
  });
  return resolveAgainst(input, { threshold: fb.atcGateThreshold, action: fb.atcGateAction });
}

export function applyAtcThresholdChange(
  cur: AtcGatePolicyInput,
  next: SapAtcGateThreshold,
): AtcGatePolicyTriple {
  const r = resolveAtcGatePolicy(cur);
  return {
    atcGateThreshold: next,
    atcGateAction: r.atcGateAction,
    atcGateMode: atcGatePolicyToLegacyMode(next, r.atcGateAction),
  };
}

export function applyAtcActionChange(
  cur: AtcGatePolicyInput,
  next: SapAtcGateAction,
): AtcGatePolicyTriple {
  const r = resolveAtcGatePolicy(cur);
  return {
    atcGateThreshold: r.atcGateThreshold,
    atcGateAction: next,
    atcGateMode: atcGatePolicyToLegacyMode(r.atcGateThreshold, next),
  };
}

export function formatAtcGatePolicyLabel(policy: AtcGatePolicyInput): string {
  const r = resolveAtcGatePolicy(policy);
  return r.atcGateThreshold === "off"
    ? THRESHOLD_LBL.off
    : `${THRESHOLD_LBL[r.atcGateThreshold]} · ${ACTION_LBL[r.atcGateAction]}`;
}

export function describeAtcGatePolicy(policy: AtcGatePolicyInput): string {
  const r = resolveAtcGatePolicy(policy);
  if (r.atcGateThreshold === "off") {
    return "Автозапуск выключен. Доступен ручной запуск «Проверить ATC» на опубликованной публикации, транспорте и в поиске по репозиторию.";
  }
  const scope =
    r.atcGateThreshold === "p1" ? "P1" : r.atcGateThreshold === "p2" ? "P1–P2" : "P1–P3";
  if (r.atcGateAction === "block") {
    const kind =
      r.atcGateThreshold === "p1"
        ? "критических"
        : r.atcGateThreshold === "p2"
          ? "критических и важных"
          : "любых";
    return `Порог ${scope}: при ${kind} замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.`;
  }
  const kind =
    r.atcGateThreshold === "p1"
      ? "только критические"
      : r.atcGateThreshold === "p2"
        ? "критические и важные"
        : "все";
  return `Порог ${scope}: показываем ${kind} замечания. Исправлять не обязательно, продвижение не блокируется.`;
}

export function atcGateCanonicalKey(
  wf: AtcGatePolicyInput & { readonly atcCheckVariant?: string | undefined },
): string {
  const r = resolveAtcGatePolicy(wf);
  const v = typeof wf.atcCheckVariant === "string" ? wf.atcCheckVariant.trim() : "";
  return r.atcGateThreshold === "off"
    ? `off\0${v}`
    : `${r.atcGateThreshold}\0${r.atcGateAction}\0${v}`;
}

export const normalizeArchitectureRulesPath = (path: string | undefined): string =>
  path?.trim() || DEFAULT_ARCHITECTURE_RULES_FILE;

export const architecturePathForProfile = (path: string | undefined): string => {
  const n = normalizeArchitectureRulesPath(path);
  return n === DEFAULT_ARCHITECTURE_RULES_FILE ? "" : n;
};

export const resolveEffectiveArchitecturePath = (
  profilePath: string | undefined,
  wfPath: string | undefined,
): string =>
  architecturePathForProfile(profilePath) ||
  architecturePathForProfile(wfPath) ||
  DEFAULT_ARCHITECTURE_RULES_FILE;

export function buildAtcProfileSyncPayload(
  profile: SettingsProfile,
  revision: number,
  workflow: SapWorkflowSettings,
  architecturePathOverride?: string,
): SapSettingsSaveProfileRequest {
  const policy = resolveAtcGatePolicy(workflow);
  const architecturePath =
    architecturePathOverride === undefined
      ? profile.architecturePath
      : architecturePathForProfile(architecturePathOverride);
  return {
    revision,
    verify: false,
    profile: {
      id: profile.id,
      label: profile.label,
      system: profile.system,
      client: profile.client,
      baseUrl: profile.baseUrl,
      ...(profile.defaultEnv ? { defaultEnv: profile.defaultEnv } : {}),
      ...(profile.allowedNamespaces ? { allowedNamespaces: profile.allowedNamespaces } : {}),
      git: profile.git ?? null,
      ...(architecturePath !== undefined ? { architecturePath } : {}),
      ...policy,
      defaultCheckVariant: workflow.atcCheckVariant.trim(),
    },
  };
}

export interface AtcProfileSyncTarget {
  readonly envId: string;
  readonly client: Pick<SapApiClient, "request">;
  readonly snapshot: SapSettingsSnapshot | null;
  readonly profile: SettingsProfile | null;
  readonly workflow: SapWorkflowSettings;
  readonly architecturePath?: string | undefined;
}
export interface AtcProfileSyncFailure {
  readonly envId: string;
  readonly cause: unknown;
}
export interface AtcProfileSyncController {
  enqueue(
    targets: readonly AtcProfileSyncTarget[],
    onSnapshot?: ((envId: string, snapshot: SapSettingsSnapshot) => void) | undefined,
    onError?: ((failure: AtcProfileSyncFailure) => void) | undefined,
  ): Promise<readonly AtcProfileSyncFailure[]>;
}

export function createAtcProfileSyncController(): AtcProfileSyncController {
  const revisions = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();
  return {
    enqueue(targets, onSnapshot, onError) {
      const eligible = targets.filter(
        (
          i,
        ): i is AtcProfileSyncTarget & {
          snapshot: SapSettingsSnapshot;
          profile: SettingsProfile;
        } =>
          Boolean(
            i.snapshot &&
            i.profile?.id &&
            i.profile.label &&
            i.profile.system &&
            i.profile.client &&
            i.profile.baseUrl,
          ),
      );
      if (eligible.length === 0) return Promise.resolve([]);
      const run = queue
        .catch(() => {})
        .then(async () => {
          const failures: AtcProfileSyncFailure[] = [];
          for (const item of eligible) {
            try {
              const rev = Math.max(revisions.get(item.envId) ?? 0, item.snapshot.revision);
              const updated = await item.client.request(
                "sap.settingsSaveProfile",
                buildAtcProfileSyncPayload(item.profile, rev, item.workflow, item.architecturePath),
              );
              if (updated && typeof updated.revision === "number") {
                revisions.set(item.envId, updated.revision);
                onSnapshot?.(item.envId, updated);
              }
            } catch (cause) {
              const f = { envId: item.envId, cause };
              failures.push(f);
              onError?.(f);
            }
          }
          return failures;
        });
      queue = run;
      return run;
    },
  };
}
