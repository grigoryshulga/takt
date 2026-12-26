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

const T_LBL = { off: "Выкл", p1: "P1", p2: "P2", p3: "P3" } as const;
const A_LBL = { warn: "Предупреждение", block: "Блок" } as const;
const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const parseEnum = <T extends string>(v: unknown, xs: readonly T[]): T | undefined =>
  typeof v === "string" && xs.includes(v.trim().toLowerCase() as T)
    ? (v.trim().toLowerCase() as T)
    : undefined;

export const parseAtcGateMode = (v: unknown) =>
  parseEnum<SapAtcGateMode>(v, ["off", "warn", "block"]);
export const parseAtcGateThreshold = (v: unknown) =>
  parseEnum<SapAtcGateThreshold>(v, ["off", "p1", "p2", "p3"]);
export const parseAtcGateAction = (v: unknown) => parseEnum<SapAtcGateAction>(v, ["warn", "block"]);
export const hasAtcGatePolicyFields = (v: unknown) =>
  isRec(v) &&
  (parseAtcGateThreshold(v.atcGateThreshold) !== undefined ||
    parseAtcGateAction(v.atcGateAction) !== undefined ||
    parseAtcGateMode(v.atcGateMode) !== undefined);
export const legacyAtcGateModeToPolicy = (mode: unknown): AtcGatePolicyPair => {
  const m = parseAtcGateMode(mode);
  return m === "warn"
    ? { threshold: "p3", action: "warn" }
    : m === "block"
      ? { threshold: "p1", action: "block" }
      : { threshold: "off", action: "warn" };
};
export const atcGatePolicyToLegacyMode = (
  t: SapAtcGateThreshold,
  a: SapAtcGateAction,
): SapAtcGateMode => (t === "off" ? "off" : a === "block" ? "block" : "warn");

const mk = (t: SapAtcGateThreshold, a: SapAtcGateAction): AtcGatePolicyTriple => ({
  atcGateThreshold: t,
  atcGateAction: a,
  atcGateMode: atcGatePolicyToLegacyMode(t, a),
});

function resolveAgainst(input: unknown, base: AtcGatePolicyPair): AtcGatePolicyTriple {
  if (!isRec(input)) return mk(base.threshold, base.action);
  const t = parseAtcGateThreshold(input.atcGateThreshold);
  const a = parseAtcGateAction(input.atcGateAction);
  const lm = parseAtcGateMode(input.atcGateMode);
  const lp = lm !== undefined ? legacyAtcGateModeToPolicy(lm) : undefined;
  return t !== undefined || a !== undefined
    ? mk(t ?? lp?.threshold ?? base.threshold, a ?? lp?.action ?? base.action)
    : lp
      ? mk(lp.threshold, lp.action)
      : mk(base.threshold, base.action);
}

export const resolveAtcGatePolicy = (
  input: unknown,
  fallback: AtcGatePolicyInput = DEFAULT_ATC_GATE_POLICY,
) => {
  const fb = resolveAgainst(fallback, {
    threshold: DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_ATC_GATE_POLICY.atcGateAction,
  });
  return resolveAgainst(input, { threshold: fb.atcGateThreshold, action: fb.atcGateAction });
};
export const applyAtcThresholdChange = (cur: AtcGatePolicyInput, next: SapAtcGateThreshold) =>
  mk(next, resolveAtcGatePolicy(cur).atcGateAction);
export const applyAtcActionChange = (cur: AtcGatePolicyInput, next: SapAtcGateAction) =>
  mk(resolveAtcGatePolicy(cur).atcGateThreshold, next);
export const formatAtcGatePolicyLabel = (policy: AtcGatePolicyInput) => {
  const r = resolveAtcGatePolicy(policy);
  return r.atcGateThreshold === "off"
    ? T_LBL.off
    : `${T_LBL[r.atcGateThreshold]} · ${A_LBL[r.atcGateAction]}`;
};

const SCOPE = {
  p1: ["P1", "критических", "только критические"],
  p2: ["P1–P2", "критических и важных", "критические и важные"],
  p3: ["P1–P3", "любых", "все"],
} as const;
export function describeAtcGatePolicy(policy: AtcGatePolicyInput): string {
  const r = resolveAtcGatePolicy(policy);
  if (r.atcGateThreshold === "off")
    return "Автозапуск выключен. Доступен ручной запуск «Проверить ATC» на опубликованной публикации, транспорте и в поиске по репозиторию.";
  const [s, bk, wk] = SCOPE[r.atcGateThreshold];
  return r.atcGateAction === "block"
    ? `Порог ${s}: при ${bk} замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.`
    : `Порог ${s}: показываем ${wk} замечания. Исправлять не обязательно, продвижение не блокируется.`;
}

export const atcGateCanonicalKey = (
  wf: AtcGatePolicyInput & { readonly atcCheckVariant?: string | undefined },
) => {
  const r = resolveAtcGatePolicy(wf),
    v = typeof wf.atcCheckVariant === "string" ? wf.atcCheckVariant.trim() : "";
  return r.atcGateThreshold === "off"
    ? `off\0${v}`
    : `${r.atcGateThreshold}\0${r.atcGateAction}\0${v}`;
};
export const normalizeArchitectureRulesPath = (p: string | undefined) =>
  p?.trim() || DEFAULT_ARCHITECTURE_RULES_FILE;
export const architecturePathForProfile = (p: string | undefined) => {
  const n = normalizeArchitectureRulesPath(p);
  return n === DEFAULT_ARCHITECTURE_RULES_FILE ? "" : n;
};
export const resolveEffectiveArchitecturePath = (pp: string | undefined, wp: string | undefined) =>
  architecturePathForProfile(pp) ||
  architecturePathForProfile(wp) ||
  DEFAULT_ARCHITECTURE_RULES_FILE;

export function buildAtcProfileSyncPayload(
  profile: SettingsProfile,
  revision: number,
  workflow: SapWorkflowSettings,
  archOverride?: string,
): SapSettingsSaveProfileRequest {
  const architecturePath =
    archOverride === undefined
      ? profile.architecturePath
      : architecturePathForProfile(archOverride);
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
      ...resolveAtcGatePolicy(workflow),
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
  const revs = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();
  return {
    enqueue(targets, onSnapshot, onError) {
      const list = targets.filter(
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
      if (!list.length) return Promise.resolve([]);
      const run = queue
        .catch(() => {})
        .then(async () => {
          const failures: AtcProfileSyncFailure[] = [];
          for (const it of list) {
            try {
              const rev = Math.max(revs.get(it.envId) ?? 0, it.snapshot.revision);
              const upd = await it.client.request(
                "sap.settingsSaveProfile",
                buildAtcProfileSyncPayload(it.profile, rev, it.workflow, it.architecturePath),
              );
              if (upd && typeof upd.revision === "number") {
                revs.set(it.envId, upd.revision);
                onSnapshot?.(it.envId, upd);
              }
            } catch (cause) {
              const f = { envId: it.envId, cause };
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
