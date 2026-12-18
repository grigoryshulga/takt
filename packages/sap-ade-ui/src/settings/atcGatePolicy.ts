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

const THRESHOLD_LABELS = Object.fromEntries(
  ATC_THRESHOLD_OPTIONS.map((item) => [item.value, item.label]),
) as Readonly<Record<SapAtcGateThreshold, string>>;

const ACTION_LABELS = Object.fromEntries(
  ATC_ACTION_ITEMS.map((item) => [item.id, item.label]),
) as Readonly<Record<SapAtcGateAction, string>>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAtcGateMode(value: unknown): SapAtcGateMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "warn" || normalized === "block"
    ? normalized
    : undefined;
}

export function parseAtcGateThreshold(value: unknown): SapAtcGateThreshold | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "p1" || normalized === "p2" || normalized === "p3"
    ? normalized
    : undefined;
}

export function parseAtcGateAction(value: unknown): SapAtcGateAction | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "warn" || normalized === "block" ? normalized : undefined;
}

export function hasAtcGatePolicyFields(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    parseAtcGateThreshold(value.atcGateThreshold) !== undefined ||
    parseAtcGateAction(value.atcGateAction) !== undefined ||
    parseAtcGateMode(value.atcGateMode) !== undefined
  );
}

export function legacyAtcGateModeToPolicy(mode: unknown): AtcGatePolicyPair {
  const parsed = parseAtcGateMode(mode);
  if (parsed === "warn") return { threshold: "p3", action: "warn" };
  if (parsed === "block") return { threshold: "p1", action: "block" };
  return { threshold: "off", action: "warn" };
}

export function atcGatePolicyToLegacyMode(
  threshold: SapAtcGateThreshold,
  action: SapAtcGateAction,
): SapAtcGateMode {
  if (threshold === "off") return "off";
  return action === "block" ? "block" : "warn";
}

function resolveAgainstPair(input: unknown, base: AtcGatePolicyPair): AtcGatePolicyTriple {
  if (!isRecord(input)) {
    return {
      atcGateThreshold: base.threshold,
      atcGateAction: base.action,
      atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
    };
  }

  const explicitThreshold = parseAtcGateThreshold(input.atcGateThreshold);
  const explicitAction = parseAtcGateAction(input.atcGateAction);
  const legacyMode = parseAtcGateMode(input.atcGateMode);
  const legacyPair = legacyMode !== undefined ? legacyAtcGateModeToPolicy(legacyMode) : undefined;

  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    const threshold = explicitThreshold ?? legacyPair?.threshold ?? base.threshold;
    const action = explicitAction ?? legacyPair?.action ?? base.action;
    return {
      atcGateThreshold: threshold,
      atcGateAction: action,
      atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
    };
  }

  if (legacyPair !== undefined) {
    return {
      atcGateThreshold: legacyPair.threshold,
      atcGateAction: legacyPair.action,
      atcGateMode: atcGatePolicyToLegacyMode(legacyPair.threshold, legacyPair.action),
    };
  }

  return {
    atcGateThreshold: base.threshold,
    atcGateAction: base.action,
    atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
  };
}

export function resolveAtcGatePolicy(
  input: unknown,
  fallback: AtcGatePolicyInput = DEFAULT_ATC_GATE_POLICY,
): AtcGatePolicyTriple {
  const resolvedFallback = resolveAgainstPair(fallback, {
    threshold: DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_ATC_GATE_POLICY.atcGateAction,
  });
  return resolveAgainstPair(input, {
    threshold: resolvedFallback.atcGateThreshold,
    action: resolvedFallback.atcGateAction,
  });
}

export function applyAtcThresholdChange(
  current: AtcGatePolicyInput,
  nextThreshold: SapAtcGateThreshold,
): AtcGatePolicyTriple {
  const resolved = resolveAtcGatePolicy(current);
  return {
    atcGateThreshold: nextThreshold,
    atcGateAction: resolved.atcGateAction,
    atcGateMode: atcGatePolicyToLegacyMode(nextThreshold, resolved.atcGateAction),
  };
}

export function applyAtcActionChange(
  current: AtcGatePolicyInput,
  nextAction: SapAtcGateAction,
): AtcGatePolicyTriple {
  const resolved = resolveAtcGatePolicy(current);
  return {
    atcGateThreshold: resolved.atcGateThreshold,
    atcGateAction: nextAction,
    atcGateMode: atcGatePolicyToLegacyMode(resolved.atcGateThreshold, nextAction),
  };
}

export function formatAtcGatePolicyLabel(policy: AtcGatePolicyInput): string {
  const resolved = resolveAtcGatePolicy(policy);
  if (resolved.atcGateThreshold === "off") {
    return THRESHOLD_LABELS.off;
  }
  return `${THRESHOLD_LABELS[resolved.atcGateThreshold]} · ${ACTION_LABELS[resolved.atcGateAction]}`;
}

export function describeAtcGatePolicy(policy: AtcGatePolicyInput): string {
  const resolved = resolveAtcGatePolicy(policy);
  if (resolved.atcGateThreshold === "off") {
    return "Автозапуск выключен. Доступен ручной запуск «Проверить ATC» на опубликованной публикации, транспорте и в поиске по репозиторию.";
  }
  if (resolved.atcGateAction === "block") {
    if (resolved.atcGateThreshold === "p1") {
      return "Порог P1: при критических замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.";
    }
    if (resolved.atcGateThreshold === "p2") {
      return "Порог P1–P2: при критических и важных замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.";
    }
    return "Порог P1–P3: при любых замечаниях публикация получает «Требует исправления», дальнейшее продвижение блокируется до исправления и повторной публикации. Запись в SAP не блокируется.";
  }
  if (resolved.atcGateThreshold === "p1") {
    return "Порог P1: показываем только критические замечания. Исправлять не обязательно, продвижение не блокируется.";
  }
  if (resolved.atcGateThreshold === "p2") {
    return "Порог P1–P2: показываем критические и важные замечания. Исправлять не обязательно, продвижение не блокируется.";
  }
  return "Порог P1–P3: показываем все замечания. Исправлять не обязательно, продвижение не блокируется.";
}

export function atcGateCanonicalKey(
  workflow: AtcGatePolicyInput & { readonly atcCheckVariant?: string | undefined },
): string {
  const resolved = resolveAtcGatePolicy(workflow);
  const variant =
    typeof workflow.atcCheckVariant === "string" ? workflow.atcCheckVariant.trim() : "";
  if (resolved.atcGateThreshold === "off") {
    return `off\0${variant}`;
  }
  return `${resolved.atcGateThreshold}\0${resolved.atcGateAction}\0${variant}`;
}

export const DEFAULT_ARCHITECTURE_RULES_FILE = "sap-architecture.json";

export function normalizeArchitectureRulesPath(path: string | undefined): string {
  const normalized = path?.trim();
  return normalized || DEFAULT_ARCHITECTURE_RULES_FILE;
}

export function architecturePathForProfile(path: string | undefined): string {
  const normalized = normalizeArchitectureRulesPath(path);
  return normalized === DEFAULT_ARCHITECTURE_RULES_FILE ? "" : normalized;
}

export function resolveEffectiveArchitecturePath(
  profileArchitecturePath: string | undefined,
  workflowArchitectureRulesPath: string | undefined,
): string {
  return (
    architecturePathForProfile(profileArchitecturePath) ||
    architecturePathForProfile(workflowArchitectureRulesPath) ||
    DEFAULT_ARCHITECTURE_RULES_FILE
  );
}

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
      atcGateMode: policy.atcGateMode,
      atcGateThreshold: policy.atcGateThreshold,
      atcGateAction: policy.atcGateAction,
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

/**
 * Serializes `sap.settingsSaveProfile` calls and tracks the latest snapshot revision per environment
 * so rapid ATC control clicks never collide on optimistic revision checks.
 */
export function createAtcProfileSyncController(): AtcProfileSyncController {
  const revisions = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();

  return {
    enqueue(targets, onSnapshot, onError) {
      const eligible = targets.filter(
        (
          item,
        ): item is AtcProfileSyncTarget & {
          readonly snapshot: SapSettingsSnapshot;
          readonly profile: SettingsProfile;
        } =>
          item.snapshot !== null &&
          item.profile !== null &&
          Boolean(
            item.profile.id &&
            item.profile.label &&
            item.profile.system &&
            item.profile.client &&
            item.profile.baseUrl,
          ),
      );
      if (eligible.length === 0) return Promise.resolve([]);

      const run = queue
        .catch(() => {})
        .then(async () => {
          const failures: AtcProfileSyncFailure[] = [];
          for (const item of eligible) {
            try {
              const tracked = revisions.get(item.envId) ?? 0;
              const revision = Math.max(tracked, item.snapshot.revision);
              const payload = buildAtcProfileSyncPayload(
                item.profile,
                revision,
                item.workflow,
                item.architecturePath,
              );
              const updated = await item.client.request("sap.settingsSaveProfile", payload);
              if (updated && typeof updated.revision === "number") {
                revisions.set(item.envId, updated.revision);
                onSnapshot?.(item.envId, updated);
              }
            } catch (cause) {
              const failure = { envId: item.envId, cause };
              failures.push(failure);
              onError?.(failure);
            }
          }
          return failures;
        });
      queue = run;
      return run;
    },
  };
}
