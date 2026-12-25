// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Browser UI timers drive monotonic 5s Undo expiry and delayed skeleton visibility.
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  LockIcon,
  PlusIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeSapEnvironment, type SapEnvironment, type SettingsProfile } from "../models";
import { SapRpcError, type SapApiClient } from "../sapApiClient";
import type { SapCallerContext, SapThreadBinding, SapThreadBindingSetResult } from "../sapRpcTypes";
import { cn } from "./cn";
import { SapLogoIcon } from "./SapLogoIcon";
import { SapSkeleton } from "./SapSkeleton";
import { useDelayedLoading } from "./useDelayedLoading";

export const SAP_PROFILE_UNDO_MS = 5_000;

const CANONICAL_ENV_ORDER: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];
const GENERIC_NEW_THREAD_HINT = "Чтобы работать с другим профилем, откройте новый тред";
const NEW_THREAD_INSTRUCTION = "В новом треде выберите нужный профиль";
const UNSUPPORTED_SERVER_MESSAGE = "Обновите сервер для выбора профиля SAP";

export interface SapProfileChoice {
  readonly id: string;
  readonly label: string;
  readonly disambiguator?: string | undefined;
  readonly availableEnvs: readonly SapEnvironment[];
  readonly verified: boolean;
}

export function formatProfileChoiceLabel(
  choice: Pick<SapProfileChoice, "label" | "disambiguator">,
): string {
  return choice.disambiguator ? `${choice.label} (${choice.disambiguator})` : choice.label;
}

export type SapProfileBlockActionKind =
  | "open_pr"
  | "open_operation"
  | "open_plan"
  | "check_transport"
  | "refresh"
  | "assign_owner"
  | "assign_new_owner"
  | "open_history"
  | "select_thread"
  | "open_settings"
  | "reopen_thread"
  | "none";

export interface SapProfileErrorDescriptor {
  readonly code: string;
  readonly message: string;
  readonly showNewThread: boolean;
  readonly newThreadHint?: string | undefined;
  readonly actionKind: SapProfileBlockActionKind;
  readonly actionLabel?: string | undefined;
  readonly subNote?: string | undefined;
  readonly shouldRefreshBinding?: boolean | undefined;
  readonly shouldRefreshProfiles?: boolean | undefined;
  readonly disableWrites?: boolean | undefined;
  readonly isHardBlock?: boolean | undefined;
  readonly isUnknownFallback?: boolean | undefined;
}

export interface SapProfileUndoState {
  readonly environmentId: string;
  readonly threadId: string;
  readonly previousProfileId: string;
  readonly nextProfileId: string;
  readonly nextLabel: string;
  readonly version: number;
  readonly receivedAtMs: number;
  readonly deadlineMs: number;
}

export interface SapProfileNotification {
  readonly tone: "info" | "warning" | "error";
  readonly title: string;
  readonly description?: string | undefined;
}

export interface SapProfileSwitcherProps {
  readonly client: SapApiClient;
  readonly environmentId: string;
  readonly threadId: string;
  readonly workspaceId?: string | undefined;
  readonly caller?: SapCallerContext | undefined;
  readonly canOperate: boolean;
  readonly canCreateThread?: boolean | undefined;
  readonly readOnlyReason?: string | undefined;
  readonly portalContainer?: HTMLElement | null | undefined;
  readonly now?: (() => number) | undefined;
  readonly onOpenSettings: () => void;
  readonly onNewThread?: (() => boolean | void | Promise<boolean | void>) | undefined;
  readonly onBlockAction?: ((action: SapProfileBlockActionKind, code: string) => void) | undefined;
  readonly onBindingChanged?: ((binding: SapThreadBinding) => void) | undefined;
  readonly onNotify?: ((notification: SapProfileNotification) => void) | undefined;
  readonly className?: string | undefined;
}

function defaultMonotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function normalizeAvailableEnvs(profile: SettingsProfile): readonly SapEnvironment[] {
  const seen = new Set<SapEnvironment>();
  if (Array.isArray(profile.availableEnvs)) {
    for (const raw of profile.availableEnvs) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim().toUpperCase();
      if (!trimmed || trimmed === "UNKNOWN") continue;
      seen.add(normalizeSapEnvironment(trimmed));
    }
    return CANONICAL_ENV_ORDER.filter((env) => seen.has(env));
  }
  if (profile.environments && typeof profile.environments === "object") {
    for (const [key, value] of Object.entries(profile.environments)) {
      if (!value || value.enabled === false) continue;
      if (key.trim().toUpperCase() === "UNKNOWN") continue;
      seen.add(normalizeSapEnvironment(key));
    }
    return CANONICAL_ENV_ORDER.filter((env) => seen.has(env));
  }
  if (profile.defaultEnv && profile.defaultEnv.trim().toUpperCase() !== "UNKNOWN") {
    seen.add(normalizeSapEnvironment(profile.defaultEnv));
    return CANONICAL_ENV_ORDER.filter((env) => seen.has(env));
  }
  if (profile.verification !== "unverified" && profile.system.trim().length > 0) {
    seen.add(normalizeSapEnvironment(profile.system));
    return CANONICAL_ENV_ORDER.filter((env) => seen.has(env));
  }
  return [];
}

/** Projects settings profiles to the minimal non-secret UI choice shape (no defaultEnv, URLs, or credential paths). */
export function projectProfileChoices(
  profiles: readonly SettingsProfile[] | null | undefined,
): readonly SapProfileChoice[] {
  if (!Array.isArray(profiles)) return [];
  const raw: Array<{
    readonly id: string;
    readonly label: string;
    readonly system: string | undefined;
    readonly availableEnvs: readonly SapEnvironment[];
    readonly verified: boolean;
  }> = [];
  for (const profile of profiles) {
    if (!profile || typeof profile.id !== "string" || !profile.id.trim()) continue;
    const availableEnvs = normalizeAvailableEnvs(profile);
    const verified = profile.verification !== "unverified" && availableEnvs.length > 0;
    const id = profile.id.trim();
    const label =
      typeof profile.label === "string" && profile.label.trim().length > 0
        ? profile.label.trim()
        : id;
    const system =
      typeof profile.system === "string" && profile.system.trim().length > 0
        ? profile.system.trim()
        : undefined;
    raw.push({
      id,
      label,
      system,
      availableEnvs,
      verified,
    });
  }
  const labelCounts = new Map<string, number>();
  const labelSystemCounts = new Map<string, number>();
  for (const item of raw) {
    const labelKey = item.label.toLowerCase();
    labelCounts.set(labelKey, (labelCounts.get(labelKey) ?? 0) + 1);
    const labelSystemKey = `${labelKey}\u0000${(item.system ?? "").toLowerCase()}`;
    labelSystemCounts.set(labelSystemKey, (labelSystemCounts.get(labelSystemKey) ?? 0) + 1);
  }
  return raw.map((item) => {
    const labelKey = item.label.toLowerCase();
    const isDuplicateLabel = (labelCounts.get(labelKey) ?? 0) > 1;
    let disambiguator: string | undefined;
    if (isDuplicateLabel) {
      const labelSystemKey = `${labelKey}\u0000${(item.system ?? "").toLowerCase()}`;
      const isDuplicateSystem = (labelSystemCounts.get(labelSystemKey) ?? 0) > 1;
      if (item.system && !isDuplicateSystem) {
        disambiguator = item.system;
      } else if (item.system) {
        disambiguator = `${item.system} / ${item.id}`;
      } else {
        disambiguator = item.id;
      }
    }
    return {
      id: item.id,
      label: item.label,
      ...(disambiguator === undefined ? {} : { disambiguator }),
      availableEnvs: item.availableEnvs,
      verified: item.verified,
    };
  });
}

export function remainingUndoMs(undo: SapProfileUndoState | null, nowMs: number): number {
  if (undo === null) return 0;
  return Math.max(0, undo.deadlineMs - nowMs);
}

export function shouldInvalidateUndoOnBinding(
  undo: SapProfileUndoState | null,
  binding: SapThreadBinding,
): boolean {
  if (undo === null) return false;
  if (binding.threadId !== undo.threadId) return false;
  return binding.version > undo.version;
}

function readErrorCode(error: unknown): {
  readonly code: string;
  readonly httpStatus: number;
  readonly message: string;
} {
  if (error instanceof SapRpcError) {
    return { code: error.code, httpStatus: error.httpStatus, message: error.message };
  }
  if (error && typeof error === "object") {
    const rec = error as Readonly<Record<string, unknown>>;
    const code = typeof rec.code === "string" ? rec.code : "";
    const httpStatus = typeof rec.httpStatus === "number" ? rec.httpStatus : 0;
    const message = typeof rec.message === "string" ? rec.message : "";
    return { code, httpStatus, message };
  }
  return { code: "", httpStatus: 0, message: "" };
}

function isUnsupportedServerError(code: string, httpStatus: number, message: string): boolean {
  if (code === "unknown_method" || code === "method_not_found" || code === "rpc_unknown") {
    return true;
  }
  if (httpStatus === 404 && /unknown|not found|method|sap\.binding/i.test(message)) {
    return true;
  }
  return false;
}

function isTransportOrNetworkError(code: string, httpStatus: number): boolean {
  return (
    code === "timeout" ||
    code === "network_error" ||
    code === "invalid_json" ||
    code === "invalid_response" ||
    code === "http_error" ||
    code === "auth_unavailable" ||
    httpStatus === 408 ||
    httpStatus >= 500
  );
}

function isSapUnreachableError(code: string, message: string): boolean {
  return (
    code === "sap_unreachable" ||
    code === "connection_refused" ||
    /нет связи с sap|sap unreachable/i.test(message)
  );
}

/** Canonical #91 §3 -> #90 UI localization map (1:1 by SapRpcError.code). */
export function describeSapBindingError(
  error: unknown,
  action: "read_binding" | "read_profiles" | "set" | "undo",
): SapProfileErrorDescriptor {
  const { code, httpStatus, message } = readErrorCode(error);

  if (isUnsupportedServerError(code, httpStatus, message)) {
    return {
      code: code || "unknown_method",
      message: UNSUPPORTED_SERVER_MESSAGE,
      showNewThread: false,
      actionKind: "none",
      disableWrites: true,
    };
  }

  switch (code) {
    case "BINDING_PR_ACTIVE":
      return {
        code,
        message:
          "В этом треде открыт SAP PR. Проверьте незавершённые действия в PR перед сменой профиля.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "open_pr",
        actionLabel: "Открыть PR",
        isHardBlock: true,
      };
    case "BINDING_BUSY":
      return {
        code,
        message: "Выполняется операция SAP. Дождитесь её завершения.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "open_operation",
        actionLabel: "Открыть операцию",
        isHardBlock: true,
      };
    case "BINDING_PLAN_PENDING":
      return {
        code,
        message:
          "План не завершён. Проверьте выполненные шаги и завершите работу в исходной системе.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "open_plan",
        actionLabel: "Открыть план",
        isHardBlock: true,
      };
    case "BINDING_TRANSPORT_OPEN":
      return {
        code,
        message: "Релиз связанного транспорта не подтверждён. Проверьте запрос в CTS.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "check_transport",
        actionLabel: "Проверить транспорт",
        isHardBlock: true,
      };
    case "BINDING_STATE_UNKNOWN":
      return {
        code,
        message: "Не удалось проверить незавершённую работу. Профиль не изменён.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "refresh",
        actionLabel: "Обновить",
        isHardBlock: true,
      };
    case "BINDING_OWNER_REQUIRED":
      return {
        code,
        message:
          "У этой работы пока нет треда-владельца. Просмотр доступен. Чтобы продолжить запись или сменить профиль, назначьте владельца.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "assign_owner",
        actionLabel: "Назначить тред-владелец",
        subNote: "Работа останется в исходной SAP-системе.",
        isHardBlock: true,
      };
    case "BINDING_OWNER_UNAVAILABLE":
      return {
        code,
        message:
          "Тред-владелец недоступен. Работу можно просмотреть. Для записи и смены профиля назначьте нового владельца.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "assign_new_owner",
        actionLabel: "Назначить нового владельца",
        isHardBlock: true,
      };
    case "BINDING_WORK_TARGET_UNKNOWN":
      return {
        code,
        message: "Исходная SAP-система работы не определена. Доступно только чтение.",
        showNewThread: true,
        newThreadHint: GENERIC_NEW_THREAD_HINT,
        actionKind: "open_history",
        actionLabel: "Открыть историю",
        isHardBlock: true,
      };
    case "BINDING_OWNER_MISMATCH":
      return {
        code,
        message:
          "Выберите тред исходного проекта, каталога и SAP-системы. Если подходящего нет, откройте пустой тред и вручную выберите профиль исходной системы.",
        showNewThread: true,
        actionKind: "select_thread",
        actionLabel: "Выбрать тред",
        isHardBlock: true,
      };
    case "PROFILE_NOT_FOUND":
    case "PROFILE_UNVERIFIED":
    case "PROFILE_ROUTE_CHANGED":
      return {
        code,
        message:
          code === "PROFILE_NOT_FOUND"
            ? "Профиль недоступен. Выберите другой профиль."
            : code === "PROFILE_UNVERIFIED"
              ? "Проверьте и сохраните профиль в настройках SAP."
              : "Цель профиля изменилась. Проверьте маршрут и заново выберите профиль.",
        showNewThread: false,
        actionKind: "open_settings",
        actionLabel: "Настройки",
        shouldRefreshProfiles: true,
      };
    case "THREAD_REQUIRED":
    case "THREAD_SCOPE_MISMATCH":
      return {
        code,
        message:
          code === "THREAD_REQUIRED"
            ? "Откройте тред Takt и повторите действие."
            : "Тред недоступен в этой сессии. Откройте его заново.",
        showNewThread: false,
        actionKind: "reopen_thread",
        actionLabel: "Открыть тред заново",
        disableWrites: true,
      };
    case "BINDING_STALE":
      return {
        code,
        message:
          action === "undo"
            ? "Профиль уже изменён. Отмена недоступна"
            : "Привязка уже изменилась. Профиль обновлён.",
        showNewThread: false,
        actionKind: "refresh",
        actionLabel: "Обновить",
        shouldRefreshBinding: true,
      };
    case "BINDING_UNDO_EXPIRED":
      return {
        code,
        message: "Время для отмены истекло",
        showNewThread: false,
        actionKind: "refresh",
        actionLabel: "Обновить",
        shouldRefreshBinding: true,
      };
    case "BINDING_STORE_ERROR":
      return {
        code,
        message: "Не удалось прочитать или сохранить привязку.",
        showNewThread: false,
        actionKind: "refresh",
        actionLabel: "Повторить",
        shouldRefreshBinding: action !== "read_binding",
      };
    case "TEST_READ_ONLY":
      return {
        code,
        message: "В TEST разрешено только чтение. Для записи выберите DEV.",
        showNewThread: false,
        actionKind: "none",
      };
    case "PRD_READ_ONLY":
      return {
        code,
        message: "В PRD разрешено только чтение. Для записи выберите DEV.",
        showNewThread: false,
        actionKind: "none",
      };
    case "LANDSCAPE_WRITE_FORBIDDEN":
      return {
        code,
        message: "В выбранном контуре разрешено только чтение. Для записи выберите DEV.",
        showNewThread: false,
        actionKind: "none",
      };
    case "LANDSCAPE_ENV_NOT_CONFIGURED":
      return {
        code,
        message: "Контур SAP не настроен или отключён. Проверьте профиль и контур в настройках.",
        showNewThread: false,
        actionKind: "open_settings",
        actionLabel: "Настройки",
      };
    case "LANDSCAPE_ENV_UNKNOWN":
      return {
        code,
        message: "Контур SAP не определён. Проверьте профиль и контур в настройках.",
        showNewThread: false,
        actionKind: "open_settings",
        actionLabel: "Настройки",
      };
    case "FORBIDDEN":
    case "insufficient_scope":
    case "not_permitted":
      return {
        code: code || "FORBIDDEN",
        message: "Недостаточно прав для этого действия.",
        showNewThread: false,
        actionKind: "none",
        disableWrites: true,
      };
    default:
      break;
  }

  if (isSapUnreachableError(code, message)) {
    return {
      code: code || "sap_unreachable",
      message: "Нет связи с SAP",
      showNewThread: false,
      actionKind: "refresh",
      actionLabel: "Повторить",
    };
  }

  if (action === "read_profiles") {
    return {
      code: code || "read_profiles_error",
      message: "Не удалось загрузить профили",
      showNewThread: false,
      actionKind: "refresh",
      actionLabel: "Повторить",
    };
  }

  if (action === "read_binding") {
    return {
      code: code || "read_binding_error",
      message: "Не удалось получить профиль треда",
      showNewThread: false,
      actionKind: "refresh",
      actionLabel: "Повторить",
    };
  }

  if (isTransportOrNetworkError(code, httpStatus)) {
    return {
      code: code || "network_error",
      message:
        action === "undo"
          ? "Не удалось проверить результат отмены"
          : "Не удалось проверить смену профиля",
      showNewThread: false,
      actionKind: "refresh",
      actionLabel: "Обновить",
      shouldRefreshBinding: true,
    };
  }

  return {
    code: code || "unknown_binding_error",
    message: "Не удалось выполнить действие. Проверьте текущий профиль треда",
    showNewThread: false,
    actionKind: "refresh",
    actionLabel: "Обновить",
    shouldRefreshBinding: true,
    isUnknownFallback: true,
  };
}

function envPillClasses(env: SapEnvironment): string {
  switch (env) {
    case "DEV":
      return "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]";
    case "TEST":
      return "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]";
    case "PRD":
      return "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]";
  }
}

function buildBindingCaller(
  threadId: string,
  workspaceId: string | undefined,
  caller: SapCallerContext | undefined,
): SapCallerContext {
  return {
    surface: caller?.surface ?? "panel",
    contributionId: caller?.contributionId ?? "sap",
    threadId,
    ...(workspaceId
      ? { workspaceId }
      : caller?.workspaceId
        ? { workspaceId: caller.workspaceId }
        : {}),
  };
}

function resolveBindingLabel(
  binding: SapThreadBinding | null,
  profiles: readonly SapProfileChoice[],
): string | null {
  if (!binding || binding.mode === "unbound" || !binding.profileId) return null;
  const matched = profiles.find((profile) => profile.id === binding.profileId);
  return matched ? formatProfileChoiceLabel(matched) : binding.profileId;
}

function formatUndoCountdown(remainingMs: number): string {
  return `${Math.max(1, Math.ceil(remainingMs / 1000))}с`;
}

export function SapProfileSwitcher(props: SapProfileSwitcherProps) {
  const scopeKey = `${props.environmentId}\n${props.threadId}`;
  return <SapProfileSwitcherInner key={scopeKey} {...props} scopeKey={scopeKey} />;
}

function SapProfileSwitcherInner({
  client,
  environmentId,
  threadId,
  workspaceId,
  caller,
  canOperate,
  canCreateThread = true,
  readOnlyReason = "Только чтение: недостаточно прав для смены профиля",
  portalContainer,
  now = defaultMonotonicNow,
  onOpenSettings,
  onNewThread,
  onBlockAction,
  onBindingChanged,
  onNotify,
  className,
  scopeKey,
}: SapProfileSwitcherProps & { readonly scopeKey: string }) {
  const activeKeyRef = useRef(scopeKey);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const undoButtonRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const nowRef = useRef(now);
  const onBindingChangedRef = useRef(onBindingChanged);
  const onNotifyRef = useRef(onNotify);

  const [menuOpen, setMenuOpen] = useState(false);
  const [binding, setBinding] = useState<SapThreadBinding | null>(null);
  const [profiles, setProfiles] = useState<readonly SapProfileChoice[] | null>(null);
  const [bindingLoading, setBindingLoading] = useState(true);
  const [profilesLoading, setProfilesLoading] = useState(true);
  const [bindingError, setBindingError] = useState<SapProfileErrorDescriptor | null>(null);
  const [profilesError, setProfilesError] = useState<SapProfileErrorDescriptor | null>(null);
  const [actionError, setActionError] = useState<SapProfileErrorDescriptor | null>(null);
  const [pendingAction, setPendingAction] = useState<"set" | "undo" | null>(null);
  const [writesDisabled, setWritesDisabled] = useState(false);
  const [undo, setUndo] = useState<SapProfileUndoState | null>(null);
  const [undoNotice, setUndoNotice] = useState<string | null>(null);
  const [undoRemainingMs, setUndoRemainingMs] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const [newThreadPending, setNewThreadPending] = useState(false);
  const [newThreadError, setNewThreadError] = useState<string | null>(null);

  const bindingRef = useRef<SapThreadBinding | null>(null);
  const undoRef = useRef<SapProfileUndoState | null>(null);

  // Per-scope fetch state to ensure stale in-flight reads never overwrite newer state or loop.
  const bindingReqSeqRef = useRef(0);
  const bindingInFlightRef = useRef(false);
  const bindingStaleRef = useRef(false);
  const bindingAbortRef = useRef<AbortController | null>(null);
  const profilesReqSeqRef = useRef(0);
  const profilesInFlightRef = useRef(false);
  const profilesStaleRef = useRef(false);
  const profilesAbortRef = useRef<AbortController | null>(null);
  const mutationSeqRef = useRef(0);
  const pendingActionRef = useRef<"set" | "undo" | null>(null);
  const newThreadPendingRef = useRef(false);
  const effectiveWritesRef = useRef(false);

  const showSkeleton = useDelayedLoading(bindingLoading && binding === null, {
    delayMs: 150,
    minVisibleMs: 300,
  });

  const canWrite = canOperate && !writesDisabled && bindingError?.disableWrites !== true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callback and state refs for async RPC handlers without re-subscribing
  useEffect(() => {
    nowRef.current = now;
    onBindingChangedRef.current = onBindingChanged;
    onNotifyRef.current = onNotify;
    bindingRef.current = binding;
    undoRef.current = undo;
    pendingActionRef.current = pendingAction;
    effectiveWritesRef.current = canWrite;
  });

  const returnFocusIfNeeded = useCallback((el: HTMLElement | null) => {
    if (el && el.ownerDocument.activeElement === el) {
      triggerRef.current?.focus();
    }
  }, []);

  const clearUndo = useCallback(
    (restoreFocus = false) => {
      if (restoreFocus) {
        returnFocusIfNeeded(undoButtonRef.current);
      }
      undoRef.current = null;
      setUndo(null);
      setUndoRemainingMs(0);
    },
    [returnFocusIfNeeded],
  );

  const applyBinding = useCallback(
    (next: SapThreadBinding) => {
      const current = bindingRef.current;
      if (current && current.threadId === next.threadId && next.version < current.version) {
        return false;
      }
      bindingRef.current = next;
      setBinding(next);
      setBindingError(null);
      if (shouldInvalidateUndoOnBinding(undoRef.current, next)) {
        clearUndo(true);
      }
      onBindingChangedRef.current?.(next);
      return true;
    },
    [clearUndo],
  );

  const fetchBindingRef = useRef<(options?: { readonly preserveError?: boolean }) => Promise<void>>(
    async () => {},
  );
  const fetchProfilesRef = useRef<() => Promise<void>>(async () => {});

  const fetchBinding = useCallback(
    async (options?: { readonly preserveError?: boolean }) => {
      const key = activeKeyRef.current;
      if (bindingInFlightRef.current) {
        bindingStaleRef.current = true;
        return;
      }
      bindingInFlightRef.current = true;
      bindingStaleRef.current = false;
      const reqSeq = ++bindingReqSeqRef.current;
      const controller = new AbortController();
      bindingAbortRef.current = controller;
      if (!bindingRef.current) {
        setBindingLoading(true);
      }
      try {
        const callCaller = buildBindingCaller(threadId, workspaceId, caller);
        const result = await client.request(
          "sap.binding.get",
          { threadId },
          { signal: controller.signal, caller: callCaller },
        );
        if (
          !mountedRef.current ||
          activeKeyRef.current !== key ||
          reqSeq !== bindingReqSeqRef.current
        ) {
          return;
        }
        applyBinding(result);
        if (!options?.preserveError) {
          setActionError(null);
        }
      } catch (error) {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          activeKeyRef.current !== key ||
          reqSeq !== bindingReqSeqRef.current
        ) {
          return;
        }
        const desc = describeSapBindingError(error, "read_binding");
        if (desc.disableWrites) {
          setWritesDisabled(true);
        }
        setBindingError(desc);
      } finally {
        if (bindingAbortRef.current === controller) {
          bindingAbortRef.current = null;
        }
        if (activeKeyRef.current === key && reqSeq === bindingReqSeqRef.current) {
          bindingInFlightRef.current = false;
          setBindingLoading(false);
          if (bindingStaleRef.current && mountedRef.current) {
            bindingStaleRef.current = false;
            void fetchBindingRef.current(options);
          }
        }
      }
    },
    [applyBinding, caller, client, threadId, workspaceId],
  );

  const fetchProfiles = useCallback(async () => {
    const key = activeKeyRef.current;
    if (profilesInFlightRef.current) {
      profilesStaleRef.current = true;
      return;
    }
    profilesInFlightRef.current = true;
    profilesStaleRef.current = false;
    const reqSeq = ++profilesReqSeqRef.current;
    const controller = new AbortController();
    profilesAbortRef.current = controller;
    setProfilesLoading(true);
    try {
      const snapshot = await client.request(
        "sap.settings",
        {},
        { signal: controller.signal, caller: buildBindingCaller(threadId, workspaceId, caller) },
      );
      if (
        !mountedRef.current ||
        activeKeyRef.current !== key ||
        reqSeq !== profilesReqSeqRef.current
      ) {
        return;
      }
      setProfiles(projectProfileChoices(snapshot?.profiles));
      setProfilesError(null);
    } catch (error) {
      if (
        controller.signal.aborted ||
        !mountedRef.current ||
        activeKeyRef.current !== key ||
        reqSeq !== profilesReqSeqRef.current
      ) {
        return;
      }
      setProfilesError(describeSapBindingError(error, "read_profiles"));
    } finally {
      if (profilesAbortRef.current === controller) {
        profilesAbortRef.current = null;
      }
      if (activeKeyRef.current === key && reqSeq === profilesReqSeqRef.current) {
        profilesInFlightRef.current = false;
        setProfilesLoading(false);
        if (profilesStaleRef.current && mountedRef.current) {
          profilesStaleRef.current = false;
          void fetchProfilesRef.current();
        }
      }
    }
  }, [caller, client, threadId, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest fetch callbacks for subscription and stale re-read paths
  useEffect(() => {
    fetchBindingRef.current = fetchBinding;
    fetchProfilesRef.current = fetchProfiles;
  }, [fetchBinding, fetchProfiles]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes before initial parallel reads and aborts on unmount
  useEffect(() => {
    mountedRef.current = true;
    activeKeyRef.current = scopeKey;
    const unsubscribe = client.subscribeEvents(
      (event) => {
        if (!mountedRef.current || activeKeyRef.current !== scopeKey) return;
        if (event.topic === "sap.binding.changed") {
          if (event.threadId === undefined || event.threadId !== threadId) {
            return;
          }
          void fetchBindingRef.current({ preserveError: true });
        } else if (event.topic === "sap.settings.changed") {
          void fetchProfilesRef.current();
        }
      },
      {
        onReady: ({ reconnected }) => {
          if (!reconnected || !mountedRef.current || activeKeyRef.current !== scopeKey) return;
          void fetchBindingRef.current({ preserveError: true });
          void fetchProfilesRef.current();
        },
      },
    );

    void fetchBindingRef.current();
    void fetchProfilesRef.current();

    return () => {
      mountedRef.current = false;
      unsubscribe();
      bindingAbortRef.current?.abort();
      profilesAbortRef.current?.abort();
    };
  }, [client, scopeKey, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears Undo timer and state if operate permission is revoked
  useEffect(() => {
    if (!canOperate && undoRef.current !== null) {
      clearUndo(true);
    }
  }, [canOperate, clearUndo]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives monotonic 5s Undo countdown and checks expiry on tab visibility restore
  useEffect(() => {
    if (!undo) return;
    const syncRemaining = () => {
      const activeUndo = undoRef.current;
      if (!activeUndo) return;
      const remaining = remainingUndoMs(activeUndo, nowRef.current());
      if (remaining <= 0) {
        clearUndo(true);
        return;
      }
      setUndoRemainingMs(remaining);
    };
    syncRemaining();
    const interval = globalThis.setInterval(syncRemaining, 250);
    const doc =
      triggerRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const onVisibility = () => {
      if (doc && doc.visibilityState === "visible") {
        syncRemaining();
      }
    };
    if (doc) {
      doc.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      globalThis.clearInterval(interval);
      if (doc) {
        doc.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [undo, clearUndo]);

  const handleSelectProfile = useCallback(
    async (nextProfileId: string) => {
      if (!effectiveWritesRef.current || pendingActionRef.current !== null) return;
      const current = bindingRef.current;
      if (current && current.profileId === nextProfileId && current.mode !== "unbound") {
        setMenuOpen(false);
        return;
      }
      if (nextProfileId === "" && (!current || current.mode === "unbound")) {
        setMenuOpen(false);
        return;
      }

      const key = activeKeyRef.current;
      const previousProfileId = current && current.mode !== "unbound" ? current.profileId : "";
      const mutationSeq = ++mutationSeqRef.current;
      setMenuOpen(false);
      setActionError(null);
      setUndoNotice(null);
      setNewThreadError(null);
      clearUndo(false);
      setPendingAction("set");

      try {
        const result: SapThreadBindingSetResult = await client.request(
          "sap.binding.set",
          { threadId, profileId: nextProfileId },
          { caller: buildBindingCaller(threadId, workspaceId, caller) },
        );
        if (
          !mountedRef.current ||
          activeKeyRef.current !== key ||
          mutationSeq !== mutationSeqRef.current
        ) {
          return;
        }
        const applied = applyBinding(result);
        const resolvedLabel = resolveBindingLabel(result, profiles ?? []) ?? nextProfileId;
        if (applied && typeof result.undoUntil === "number" && Number.isFinite(result.undoUntil)) {
          const receivedAtMs = nowRef.current();
          const nextUndo: SapProfileUndoState = {
            environmentId,
            threadId,
            previousProfileId,
            nextProfileId: result.profileId,
            nextLabel: resolvedLabel,
            version: result.version,
            receivedAtMs,
            deadlineMs: receivedAtMs + SAP_PROFILE_UNDO_MS,
          };
          undoRef.current = nextUndo;
          setUndo(nextUndo);
          setUndoRemainingMs(SAP_PROFILE_UNDO_MS);
        }
        setStatusMessage(
          nextProfileId === "" ? "Профиль отвязан" : `Профиль этого треда: ${resolvedLabel}`,
        );
      } catch (error) {
        if (
          !mountedRef.current ||
          activeKeyRef.current !== key ||
          mutationSeq !== mutationSeqRef.current
        ) {
          return;
        }
        const desc = describeSapBindingError(error, "set");
        if (desc.disableWrites) {
          setWritesDisabled(true);
        }
        setActionError(desc);
        setStatusMessage(desc.message);
        if (desc.shouldRefreshProfiles) {
          void fetchProfiles();
        }
        if (desc.shouldRefreshBinding) {
          void fetchBinding({ preserveError: true });
        }
      } finally {
        if (
          mountedRef.current &&
          activeKeyRef.current === key &&
          mutationSeq === mutationSeqRef.current
        ) {
          setPendingAction(null);
        }
      }
    },
    [
      applyBinding,
      caller,
      clearUndo,
      client,
      environmentId,
      fetchBinding,
      fetchProfiles,
      profiles,
      threadId,
      workspaceId,
    ],
  );

  const handleUndo = useCallback(async () => {
    const activeUndo = undoRef.current;
    if (!activeUndo || !effectiveWritesRef.current || pendingActionRef.current !== null) return;
    if (remainingUndoMs(activeUndo, nowRef.current()) <= 0) {
      clearUndo(true);
      return;
    }

    const key = activeKeyRef.current;
    const mutationSeq = ++mutationSeqRef.current;
    setActionError(null);
    setPendingAction("undo");
    setStatusMessage("Отменяем смену…");

    try {
      const result = await client.request(
        "sap.binding.set",
        {
          threadId,
          profileId: activeUndo.previousProfileId,
          expectedVersion: activeUndo.version,
        },
        { caller: buildBindingCaller(threadId, workspaceId, caller) },
      );
      if (
        !mountedRef.current ||
        activeKeyRef.current !== key ||
        mutationSeq !== mutationSeqRef.current
      ) {
        return;
      }
      clearUndo(true);
      applyBinding(result);
      setUndoNotice(null);
      setStatusMessage("Смена профиля отменена");
    } catch (error) {
      if (
        !mountedRef.current ||
        activeKeyRef.current !== key ||
        mutationSeq !== mutationSeqRef.current
      ) {
        return;
      }
      clearUndo(true);
      const desc = describeSapBindingError(error, "undo");
      if (desc.disableWrites) {
        setWritesDisabled(true);
      }
      if (desc.code === "BINDING_STALE" || desc.code === "BINDING_UNDO_EXPIRED") {
        setUndoNotice(desc.message);
        setStatusMessage(desc.message);
      } else {
        setActionError(desc);
        setStatusMessage(desc.message);
      }
      if (desc.shouldRefreshBinding) {
        void fetchBinding({ preserveError: true });
      }
    } finally {
      if (
        mountedRef.current &&
        activeKeyRef.current === key &&
        mutationSeq === mutationSeqRef.current
      ) {
        setPendingAction(null);
      }
    }
  }, [applyBinding, caller, clearUndo, client, fetchBinding, threadId, workspaceId]);

  const handleNewThread = useCallback(async () => {
    if (!canCreateThread || !onNewThread || newThreadPendingRef.current) return;
    newThreadPendingRef.current = true;
    setNewThreadPending(true);
    setNewThreadError(null);
    try {
      const result = await onNewThread();
      if (!mountedRef.current) return;
      if (result === false) {
        setNewThreadError("Не удалось открыть новый тред");
      } else {
        setStatusMessage(NEW_THREAD_INSTRUCTION);
        onNotifyRef.current?.({
          tone: "info",
          title: NEW_THREAD_INSTRUCTION,
        });
      }
    } catch {
      if (mountedRef.current) {
        setNewThreadError("Не удалось открыть новый тред");
      }
    } finally {
      newThreadPendingRef.current = false;
      if (mountedRef.current) {
        setNewThreadPending(false);
      }
    }
  }, [canCreateThread, onNewThread]);

  const handleOpenSettings = useCallback(() => {
    setMenuOpen(false);
    onOpenSettings();
  }, [onOpenSettings]);

  const profileList = profiles ?? [];
  const isBound = binding !== null && binding.mode !== "unbound" && binding.profileId.length > 0;
  const matchedProfile = isBound
    ? (profileList.find((profile) => profile.id === binding.profileId) ?? null)
    : null;
  const hasDiagnosticProblem =
    binding?.diagnostic === "missing" || binding?.diagnostic === "unverified";
  const allUnverified =
    profiles !== null &&
    profileList.length > 0 &&
    profileList.every((profile) => !profile.verified);
  const noProfiles =
    profiles !== null && profilesError === null && !profilesLoading && profileList.length === 0;

  let displayLabel: string;
  if (pendingAction === "set") {
    displayLabel =
      (isBound
        ? matchedProfile
          ? formatProfileChoiceLabel(matchedProfile)
          : binding.profileId
        : null) || "Выбрать профиль SAP";
  } else if (hasDiagnosticProblem) {
    displayLabel = "Профиль недоступен";
  } else if (isBound) {
    displayLabel = matchedProfile ? formatProfileChoiceLabel(matchedProfile) : binding.profileId;
  } else if (noProfiles) {
    displayLabel = "Добавить профиль SAP";
  } else {
    displayLabel = "Выбрать профиль SAP";
  }

  const accessibleName = `Профиль SAP этого треда, ${displayLabel}`;
  const isBusy = pendingAction !== null;
  const visibleError: SapProfileErrorDescriptor | null =
    actionError && bindingError
      ? {
          ...actionError,
          actionKind: "refresh",
          actionLabel: "Повторить",
          subNote:
            bindingError.message !== actionError.message
              ? bindingError.message
              : actionError.subNote,
        }
      : (actionError ?? bindingError);
  const canSwitchDespiteBindingError =
    bindingError === null ||
    bindingError.code === "sap_unreachable" ||
    bindingError.code === "connection_refused";
  const effectiveCanSelect =
    canWrite &&
    !isBusy &&
    (binding !== null || canSwitchDespiteBindingError) &&
    canSwitchDespiteBindingError &&
    profilesError === null &&
    profiles !== null;

  if (bindingLoading && binding === null) {
    return (
      <div
        aria-busy="true"
        className={cn("min-h-8 w-full min-w-0 px-2.5 py-0.5", className)}
        data-slot="sap-profile-switcher"
        data-state="loading"
      >
        {showSkeleton ? (
          <div className="flex h-7 items-center gap-2.5">
            <SapLogoIcon className="size-4 shrink-0 text-muted-foreground/70" />
            <SapSkeleton className="h-3.5 w-24" />
            <span className="ml-auto text-3xs text-muted-foreground">Загрузка…</span>
          </div>
        ) : (
          <div className="h-7" />
        )}
      </div>
    );
  }

  return (
    <div
      className={cn("flex w-full min-w-0 flex-col gap-1.5", className)}
      data-slot="sap-profile-switcher"
      data-state={
        isBusy
          ? "pending"
          : bindingError
            ? "error"
            : noProfiles
              ? "empty"
              : isBound
                ? binding.mixed
                  ? "mixed"
                  : "bound"
                : "unbound"
      }
    >
      {noProfiles && !isBound && !bindingError ? (
        <button
          aria-label="Профиль SAP этого треда, Добавить профиль SAP"
          className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-profile-empty"
          onClick={handleOpenSettings}
          ref={triggerRef}
          type="button"
        >
          <PlusIcon aria-hidden className="size-3.5 shrink-0 text-[var(--sap-cta-batch)]" />
          <span className="min-w-0 flex-1 truncate font-medium text-[var(--sap-cta-batch)]">
            Добавить профиль SAP
          </span>
          <span className="shrink-0 text-3xs text-muted-foreground">Настройки</span>
        </button>
      ) : (
        <MenuPrimitive.Root
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (open) {
              void fetchProfiles();
            }
          }}
          open={menuOpen}
        >
          <MenuPrimitive.Trigger
            aria-busy={isBusy || undefined}
            aria-haspopup="menu"
            aria-label={accessibleName}
            className={cn(
              "flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-foreground/80 outline-none transition-colors hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] disabled:cursor-default disabled:opacity-70 dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
              hasDiagnosticProblem && "text-[var(--warning-foreground)]",
            )}
            data-slot="sap-profile-trigger"
            disabled={isBusy || (!canWrite && !isBound && profileList.length === 0)}
            ref={triggerRef}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              <SapLogoIcon
                className={cn(
                  "size-4 shrink-0",
                  hasDiagnosticProblem
                    ? "text-[var(--warning-foreground)]"
                    : "text-muted-foreground",
                )}
              />
              <span
                className={cn(
                  "min-w-0 truncate",
                  !isBound && !hasDiagnosticProblem && "text-muted-foreground",
                )}
              >
                {displayLabel}
              </span>
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {pendingAction === "set" ? (
                <span className="text-3xs text-muted-foreground">Меняем профиль…</span>
              ) : pendingAction === "undo" ? (
                <span className="text-3xs text-muted-foreground">Отменяем смену…</span>
              ) : hasDiagnosticProblem ? (
                <span className="text-3xs text-muted-foreground">Выбрать другой</span>
              ) : null}
              <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </span>
          </MenuPrimitive.Trigger>

          <MenuPrimitive.Portal container={portalContainer ?? undefined}>
            <MenuPrimitive.Positioner
              align="start"
              className="z-[130] select-none"
              data-slot="sap-profile-positioner"
              side="bottom"
              sideOffset={4}
            >
              <MenuPrimitive.Popup
                className="dropdown-glass w-[min(19rem,calc(100vw-16px))] max-w-[calc(100vw-16px)] origin-(--transform-origin) overflow-hidden rounded-lg border border-border/80 bg-popover text-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none [-webkit-app-region:no-drag] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
                data-slot="sap-profile-menu"
              >
                <MenuPrimitive.Group>
                  {profilesError ? (
                    <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-xs text-error-foreground">
                      <span className="min-w-0 truncate">{profilesError.message}</span>
                      <button
                        className="shrink-0 cursor-pointer font-medium underline underline-offset-2"
                        onClick={() => void fetchProfiles()}
                        type="button"
                      >
                        Повторить
                      </button>
                    </div>
                  ) : null}

                  {allUnverified ? (
                    <div className="px-2.5 py-2 text-xs text-muted-foreground">
                      Все профили не проверены. Проверьте их в настройках SAP.
                    </div>
                  ) : null}

                  {profileList.length > 0 ? (
                    <div className="max-h-[min(var(--available-height),18rem)] overflow-y-auto p-1">
                      <MenuPrimitive.RadioGroup
                        onValueChange={(value) => {
                          if (!effectiveCanSelect) return;
                          void handleSelectProfile(value);
                        }}
                        value={isBound ? binding.profileId : ""}
                      >
                        {profileList.map((profile) => {
                          const itemDisabled = !effectiveCanSelect || !profile.verified;
                          return (
                            <MenuPrimitive.RadioItem
                              className="flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-checked:bg-foreground/[0.08] data-disabled:cursor-not-allowed data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-60"
                              data-profile-id={profile.id}
                              data-slot="sap-profile-option"
                              disabled={itemDisabled}
                              key={profile.id}
                              value={profile.id}
                            >
                              <span className="flex min-w-0 flex-1 items-center gap-2">
                                <span
                                  aria-hidden
                                  className="flex size-3.5 shrink-0 items-center justify-center rounded-full border border-input"
                                >
                                  <MenuPrimitive.RadioItemIndicator className="size-1.5 rounded-full bg-[var(--sap-cta-batch)]" />
                                </span>
                                <span className="min-w-0 flex-1 truncate font-medium">
                                  {profile.label}
                                  {profile.disambiguator ? (
                                    <span
                                      className="ml-1 font-normal text-muted-foreground"
                                      data-slot="sap-profile-disambiguator"
                                    >
                                      ({profile.disambiguator})
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                {profile.verified ? (
                                  profile.availableEnvs.map((env) => (
                                    <span
                                      className={cn(
                                        "rounded-sm px-1.5 py-0.5 font-sans text-3xs font-medium leading-none",
                                        envPillClasses(env),
                                      )}
                                      key={env}
                                    >
                                      {env}
                                    </span>
                                  ))
                                ) : (
                                  <span className="text-3xs text-muted-foreground">
                                    Не проверен
                                  </span>
                                )}
                              </span>
                            </MenuPrimitive.RadioItem>
                          );
                        })}
                      </MenuPrimitive.RadioGroup>
                    </div>
                  ) : null}
                </MenuPrimitive.Group>

                {isBound && canWrite ? (
                  <>
                    <MenuPrimitive.Separator className="my-0.5 h-px bg-border/50" />
                    <div className="p-1">
                      <MenuPrimitive.Item
                        className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-disabled:pointer-events-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-60"
                        data-slot="sap-profile-unbind"
                        disabled={isBusy}
                        onClick={() => void handleSelectProfile("")}
                      >
                        <XIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <span>Отвязать профиль</span>
                      </MenuPrimitive.Item>
                    </div>
                  </>
                ) : null}

                <MenuPrimitive.Separator className="my-0.5 h-px bg-border/50" />
                <div className="p-1">
                  <MenuPrimitive.Item
                    className="flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                    data-slot="sap-profile-settings"
                    onClick={handleOpenSettings}
                  >
                    <Settings2Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span>Настройки профилей</span>
                  </MenuPrimitive.Item>
                </div>
              </MenuPrimitive.Popup>
            </MenuPrimitive.Positioner>
          </MenuPrimitive.Portal>
        </MenuPrimitive.Root>
      )}

      {!canOperate && readOnlyReason ? (
        <div className="px-2 text-3xs text-muted-foreground" data-slot="sap-profile-readonly">
          {readOnlyReason}
        </div>
      ) : null}

      {profilesError && !menuOpen ? (
        <div
          className="flex items-center justify-between gap-2 rounded-md border border-error/35 bg-error-surface px-2 py-1.5 text-xs text-error-foreground"
          data-slot="sap-profile-profiles-error"
          role="alert"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{profilesError.message}</span>
          </span>
          <button
            className="shrink-0 cursor-pointer font-medium hover:underline"
            onClick={() => void fetchProfiles()}
            type="button"
          >
            Повторить
          </button>
        </div>
      ) : null}

      {undo ? (
        <div
          className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-1.5 text-xs text-foreground"
          data-slot="sap-profile-undo"
          role="status"
          aria-live="polite"
        >
          <span className="min-w-0 truncate font-medium">
            {pendingAction === "undo"
              ? "Отменяем смену…"
              : undo.nextProfileId === ""
                ? "Профиль отвязан"
                : `Профиль этого треда: ${undo.nextLabel}`}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="tabular-nums text-3xs text-muted-foreground">
              {formatUndoCountdown(undoRemainingMs)}
            </span>
            <button
              className="cursor-pointer rounded border border-border/80 bg-background px-2 py-0.5 text-xs font-medium outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              data-slot="sap-profile-undo-button"
              disabled={pendingAction === "undo"}
              onClick={() => void handleUndo()}
              ref={undoButtonRef}
              type="button"
            >
              Отменить
            </button>
            <button
              aria-label="Скрыть отмену"
              className="cursor-pointer rounded p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => clearUndo(true)}
              type="button"
            >
              <XIcon aria-hidden className="size-3.5" />
            </button>
          </span>
        </div>
      ) : null}

      {undoNotice ? (
        <div
          className="flex items-center justify-between gap-2 rounded-md border border-warning/45 bg-warning-surface px-2.5 py-1.5 text-xs text-warning-foreground"
          data-slot="sap-profile-undo-notice"
          role="status"
          aria-live="polite"
        >
          <span className="min-w-0 truncate">{undoNotice}</span>
          <button
            aria-label="Закрыть уведомление"
            className="shrink-0 cursor-pointer rounded p-0.5 outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setUndoNotice(null)}
            type="button"
          >
            <XIcon aria-hidden className="size-3.5" />
          </button>
        </div>
      ) : null}

      {visibleError ? (
        <div
          className={cn(
            "flex flex-col gap-2 rounded-lg border px-2.5 py-2 text-xs",
            visibleError.isHardBlock
              ? "border-warning/45 bg-warning-surface text-foreground"
              : "border-error/35 bg-error-surface text-error-foreground",
          )}
          data-error-code={visibleError.code}
          data-slot="sap-profile-error"
          role="alert"
        >
          <div className="flex items-start gap-2">
            {visibleError.isHardBlock ? (
              <LockIcon
                aria-hidden
                className="mt-0.5 size-3.5 shrink-0 text-[var(--warning-foreground)]"
              />
            ) : (
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="leading-snug">{visibleError.message}</p>
              {visibleError.subNote ? (
                <p className="text-3xs text-muted-foreground">{visibleError.subNote}</p>
              ) : null}
              {visibleError.newThreadHint ? (
                <p className="text-3xs text-muted-foreground">{visibleError.newThreadHint}</p>
              ) : null}
              {visibleError.showNewThread && !canCreateThread ? (
                <p className="text-3xs text-muted-foreground">
                  Нет прав на создание нового треда в этом проекте.
                </p>
              ) : null}
              {newThreadError ? (
                <p className="text-3xs text-error-foreground">{newThreadError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {visibleError.actionKind === "refresh" && visibleError.actionLabel ? (
              <button
                className="cursor-pointer rounded-md border border-border/80 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="sap-profile-error-action"
                onClick={() => void fetchBinding({ preserveError: false })}
                type="button"
              >
                {visibleError.actionLabel}
              </button>
            ) : visibleError.actionKind === "open_settings" && visibleError.actionLabel ? (
              <button
                className="cursor-pointer rounded-md border border-border/80 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="sap-profile-error-action"
                onClick={handleOpenSettings}
                type="button"
              >
                {visibleError.actionLabel}
              </button>
            ) : visibleError.actionKind !== "none" && visibleError.actionLabel ? (
              <button
                className="cursor-pointer rounded-md border border-border/80 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                data-slot="sap-profile-error-action"
                onClick={() => onBlockAction?.(visibleError.actionKind, visibleError.code)}
                type="button"
              >
                {visibleError.actionLabel}
              </button>
            ) : null}

            {visibleError.showNewThread && canCreateThread && onNewThread ? (
              <button
                className="cursor-pointer rounded-md bg-[var(--sap-cta-batch)] px-2.5 py-1 text-xs font-medium text-[var(--sap-cta-batch-fg)] outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                data-slot="sap-profile-new-thread"
                disabled={newThreadPending}
                onClick={() => void handleNewThread()}
                type="button"
              >
                Новый тред
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <span className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </span>
    </div>
  );
}
