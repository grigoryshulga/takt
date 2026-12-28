// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Browser timers drive 5s Undo expiry and delayed skeleton visibility.
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  LockIcon,
  PlusIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { normalizeSapEnvironment, type SapEnvironment, type SettingsProfile } from "../models";
import { SapRpcError, type SapApiClient } from "../sapApiClient";
import type { SapCallerContext, SapThreadBinding, SapThreadBindingSetResult } from "../sapRpcTypes";
import { cn } from "./cn";
import { SapContourBadge } from "./SapContourBadge";
import { SapLogoIcon } from "./SapLogoIcon";
import { SapSkeleton } from "./SapSkeleton";
import { useDelayedLoading } from "./useDelayedLoading";

export const SAP_PROFILE_UNDO_MS = 5_000;
const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "SAND", "TEST", "PRD"];
const NEW_THREAD_HINT = "Чтобы работать с другим профилем, откройте новый тред";
const NEW_THREAD_NOTE = "В новом треде выберите нужный профиль";

export interface SapProfileChoice {
  readonly id: string;
  readonly label: string;
  readonly disambiguator?: string | undefined;
  readonly availableEnvs: readonly SapEnvironment[];
  readonly verified: boolean;
}
export const formatProfileChoiceLabel = (
  c: Pick<SapProfileChoice, "label" | "disambiguator">,
): string => (c.disambiguator ? `${c.label} (${c.disambiguator})` : c.label);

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
  readonly triggerRender?: ReactElement | undefined;
  readonly className?: string | undefined;
}

const defaultNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

function normalizeEnvs(p: SettingsProfile): readonly SapEnvironment[] {
  const seen = new Set<SapEnvironment>();
  const add = (r: string) => {
    const t = r.trim().toUpperCase();
    if (t && t !== "UNKNOWN") seen.add(normalizeSapEnvironment(t));
  };
  if (Array.isArray(p.availableEnvs)) {
    for (const r of p.availableEnvs) if (typeof r === "string") add(r);
  } else if (p.environments && typeof p.environments === "object") {
    for (const [k, v] of Object.entries(p.environments)) if (v && v.enabled !== false) add(k);
  } else if (p.defaultEnv && p.defaultEnv.trim().toUpperCase() !== "UNKNOWN") add(p.defaultEnv);
  else if (p.verification !== "unverified" && p.system.trim()) add(p.system);
  return ENV_ORDER.filter((e) => seen.has(e));
}

export function projectProfileChoices(
  profiles: readonly SettingsProfile[] | null | undefined,
): readonly SapProfileChoice[] {
  if (!Array.isArray(profiles)) return [];
  const raw = profiles.flatMap((p) => {
    const id = typeof p?.id === "string" ? p.id.trim() : "";
    if (!id) return [];
    const availableEnvs = normalizeEnvs(p);
    return [
      {
        id,
        label: typeof p.label === "string" && p.label.trim() ? p.label.trim() : id,
        system: typeof p.system === "string" && p.system.trim() ? p.system.trim() : undefined,
        availableEnvs,
        verified: p.verification !== "unverified" && availableEnvs.length > 0,
      },
    ];
  });
  const byLbl = new Map<string, number>();
  const byLblSys = new Map<string, number>();
  for (const i of raw) {
    const lk = i.label.toLowerCase();
    byLbl.set(lk, (byLbl.get(lk) ?? 0) + 1);
    const lsk = `${lk}\0${(i.system ?? "").toLowerCase()}`;
    byLblSys.set(lsk, (byLblSys.get(lsk) ?? 0) + 1);
  }
  return raw.map((i) => {
    const lk = i.label.toLowerCase();
    const dis =
      (byLbl.get(lk) ?? 0) > 1
        ? i.system
          ? (byLblSys.get(`${lk}\0${i.system.toLowerCase()}`) ?? 0) > 1
            ? `${i.system} / ${i.id}`
            : i.system
          : i.id
        : undefined;
    return {
      id: i.id,
      label: i.label,
      ...(dis !== undefined ? { disambiguator: dis } : {}),
      availableEnvs: i.availableEnvs,
      verified: i.verified,
    };
  });
}

export const remainingUndoMs = (u: SapProfileUndoState | null, nowMs: number): number =>
  u ? Math.max(0, u.deadlineMs - nowMs) : 0;
export const shouldInvalidateUndoOnBinding = (
  u: SapProfileUndoState | null,
  b: SapThreadBinding,
): boolean => u !== null && b.threadId === u.threadId && b.version > u.version;

type ErrRow = readonly [
  msg: string,
  action: SapProfileBlockActionKind,
  label?: string,
  flags?: string,
  subNote?: string,
];
const ERR_TABLE: Readonly<Record<string, ErrRow>> = {
  BINDING_PR_ACTIVE: [
    "В этом треде открыт SAP PR. Проверьте незавершённые действия в PR перед сменой профиля.",
    "open_pr",
    "Открыть PR",
    "H",
  ],
  BINDING_BUSY: [
    "Выполняется операция SAP. Дождитесь её завершения.",
    "open_operation",
    "Открыть операцию",
    "H",
  ],
  BINDING_PLAN_PENDING: [
    "План не завершён. Проверьте выполненные шаги и завершите работу в исходной системе.",
    "open_plan",
    "Открыть план",
    "H",
  ],
  BINDING_TRANSPORT_OPEN: [
    "Релиз связанного транспорта не подтверждён. Проверьте запрос в CTS.",
    "check_transport",
    "Проверить транспорт",
    "H",
  ],
  BINDING_STATE_UNKNOWN: [
    "Не удалось проверить незавершённую работу. Профиль не изменён.",
    "refresh",
    "Обновить",
    "H",
  ],
  BINDING_OWNER_REQUIRED: [
    "У этой работы пока нет треда-владельца. Просмотр доступен. Чтобы продолжить запись или сменить профиль, назначьте владельца.",
    "assign_owner",
    "Назначить тред-владелец",
    "H",
    "Работа останется в исходной SAP-системе.",
  ],
  BINDING_OWNER_UNAVAILABLE: [
    "Тред-владелец недоступен. Работу можно просмотреть. Для записи и смены профиля назначьте нового владельца.",
    "assign_new_owner",
    "Назначить нового владельца",
    "H",
  ],
  BINDING_WORK_TARGET_UNKNOWN: [
    "Исходная SAP-система работы не определена. Доступно только чтение.",
    "open_history",
    "Открыть историю",
    "H",
  ],
  BINDING_OWNER_MISMATCH: [
    "Выберите тред исходного проекта, каталога и SAP-системы. Если подходящего нет, откройте пустой тред и вручную выберите профиль исходной системы.",
    "select_thread",
    "Выбрать тред",
    "B",
  ],
  PROFILE_NOT_FOUND: [
    "Профиль недоступен. Выберите другой профиль.",
    "open_settings",
    "Настройки",
    "P",
  ],
  PROFILE_UNVERIFIED: [
    "Проверьте и сохраните профиль в настройках SAP.",
    "open_settings",
    "Настройки",
    "P",
  ],
  PROFILE_ROUTE_CHANGED: [
    "Цель профиля изменилась. Проверьте маршрут и заново выберите профиль.",
    "open_settings",
    "Настройки",
    "P",
  ],
  THREAD_REQUIRED: [
    "Откройте тред Takt и повторите действие.",
    "reopen_thread",
    "Открыть тред заново",
    "D",
  ],
  THREAD_SCOPE_MISMATCH: [
    "Тред недоступен в этой сессии. Откройте его заново.",
    "reopen_thread",
    "Открыть тред заново",
    "D",
  ],
  BINDING_UNDO_EXPIRED: ["Время для отмены истекло", "refresh", "Обновить", "R"],
  TEST_READ_ONLY: ["В TEST разрешено только чтение. Для записи выберите DEV.", "none"],
  PRD_READ_ONLY: ["В PRD разрешено только чтение. Для записи выберите DEV.", "none"],
  LANDSCAPE_WRITE_FORBIDDEN: [
    "В выбранном контуре разрешено только чтение. Для записи выберите DEV.",
    "none",
  ],
  LANDSCAPE_ENV_NOT_CONFIGURED: [
    "Контур SAP не настроен или отключён. Проверьте профиль и контур в настройках.",
    "open_settings",
    "Настройки",
  ],
  LANDSCAPE_ENV_UNKNOWN: [
    "Контур SAP не определён. Проверьте профиль и контур в настройках.",
    "open_settings",
    "Настройки",
  ],
};
const NET_CODES = new Set(
  "timeout network_error invalid_json invalid_response http_error auth_unavailable".split(" "),
);

export function describeSapBindingError(
  error: unknown,
  action: "read_binding" | "read_profiles" | "set" | "undo",
): SapProfileErrorDescriptor {
  const rec =
    error instanceof SapRpcError
      ? error
      : error && typeof error === "object"
        ? (error as Readonly<Record<string, unknown>>)
        : null;
  const code = typeof rec?.code === "string" ? rec.code : "";
  const status = typeof rec?.httpStatus === "number" ? rec.httpStatus : 0;
  const msg = typeof rec?.message === "string" ? rec.message : "";
  const mk = (
    c: string,
    message: string,
    actionKind: SapProfileBlockActionKind,
    actionLabel?: string,
    extra?: Partial<SapProfileErrorDescriptor>,
  ): SapProfileErrorDescriptor => ({
    code: c,
    message,
    showNewThread: false,
    actionKind,
    ...(actionLabel ? { actionLabel } : {}),
    ...extra,
  });

  if (
    code === "unknown_method" ||
    code === "method_not_found" ||
    code === "rpc_unknown" ||
    (status === 404 && /unknown|not found|method|sap\.binding/i.test(msg))
  )
    return mk(
      code || "unknown_method",
      "Обновите сервер для выбора профиля SAP",
      "none",
      undefined,
      { disableWrites: true },
    );
  if (code === "BINDING_STALE")
    return mk(
      code,
      action === "undo"
        ? "Профиль уже изменён. Отмена недоступна"
        : "Привязка уже изменилась. Профиль обновлён.",
      "refresh",
      "Обновить",
      { shouldRefreshBinding: true },
    );
  if (code === "BINDING_STORE_ERROR")
    return mk(code, "Не удалось прочитать или сохранить привязку.", "refresh", "Повторить", {
      shouldRefreshBinding: action !== "read_binding",
    });
  if (code === "FORBIDDEN" || code === "insufficient_scope" || code === "not_permitted")
    return mk(code || "FORBIDDEN", "Недостаточно прав для этого действия.", "none", undefined, {
      disableWrites: true,
    });

  const row = ERR_TABLE[code];
  if (row) {
    const [m, ak, al, f = "", subNote] = row;
    const hard = f.includes("H") || f.includes("B");
    return {
      code,
      message: m,
      showNewThread: hard,
      actionKind: ak,
      ...(al ? { actionLabel: al } : {}),
      ...(f.includes("H") ? { newThreadHint: NEW_THREAD_HINT } : {}),
      ...(hard ? { isHardBlock: true } : {}),
      ...(f.includes("P") ? { shouldRefreshProfiles: true } : {}),
      ...(f.includes("R") ? { shouldRefreshBinding: true } : {}),
      ...(f.includes("D") ? { disableWrites: true } : {}),
      ...(subNote ? { subNote } : {}),
    };
  }
  if (
    code === "sap_unreachable" ||
    code === "connection_refused" ||
    /нет связи с sap|sap unreachable/i.test(msg)
  )
    return mk(code || "sap_unreachable", "Нет связи с SAP", "refresh", "Повторить");
  if (action === "read_profiles")
    return mk(
      code || "read_profiles_error",
      "Не удалось загрузить профили",
      "refresh",
      "Повторить",
    );
  if (action === "read_binding")
    return mk(
      code || "read_binding_error",
      "Не удалось получить профиль треда",
      "refresh",
      "Повторить",
    );
  if (NET_CODES.has(code) || status === 408 || status >= 500)
    return mk(
      code || "network_error",
      action === "undo"
        ? "Не удалось проверить результат отмены"
        : "Не удалось проверить смену профиля",
      "refresh",
      "Обновить",
      { shouldRefreshBinding: true },
    );
  return mk(
    code || "unknown_binding_error",
    "Не удалось выполнить действие. Проверьте текущий профиль треда",
    "refresh",
    "Обновить",
    { shouldRefreshBinding: true, isUnknownFallback: true },
  );
}

const buildCaller = (threadId: string, wsId?: string, c?: SapCallerContext): SapCallerContext => ({
  surface: c?.surface ?? "panel",
  contributionId: c?.contributionId ?? "sap",
  threadId,
  ...(wsId || c?.workspaceId ? { workspaceId: wsId ?? c?.workspaceId } : {}),
});
const resolveLabel = (b: SapThreadBinding | null, ps: readonly SapProfileChoice[]): string | null =>
  !b || b.mode === "unbound" || !b.profileId
    ? null
    : ps.find((p) => p.id === b.profileId)
      ? formatProfileChoiceLabel(ps.find((p) => p.id === b.profileId)!)
      : b.profileId;

const ACTION_BTN_CLS =
  "cursor-pointer rounded-md border border-border/80 bg-background px-2 py-1 text-xs font-medium text-foreground outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring";
const MENU_ITEM_CLS =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";

type FetchSlot = { seq: number; inFlight: boolean; stale: boolean; abort: AbortController | null };
const mkSlot = (): FetchSlot => ({ seq: 0, inFlight: false, stale: false, abort: null });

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
  now = defaultNow,
  onOpenSettings,
  onNewThread,
  onBlockAction,
  onBindingChanged,
  onNotify,
  triggerRender,
  className,
  scopeKey,
}: SapProfileSwitcherProps & { readonly scopeKey: string }) {
  const activeKeyRef = useRef(scopeKey);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const undoBtnRef = useRef<HTMLButtonElement>(null);
  const mountedRef = useRef(true);
  const refs = useRef({
    now,
    onBindingChanged,
    onNotify,
    binding: null as SapThreadBinding | null,
    undo: null as SapProfileUndoState | null,
    pending: null as "set" | "undo" | null,
    canWrite: false,
  });
  const bSlot = useRef(mkSlot());
  const pSlot = useRef(mkSlot());
  const mutSeq = useRef(0);
  const newThreadLock = useRef(false);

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

  const showSkeleton = useDelayedLoading(bindingLoading && binding === null, {
    delayMs: 150,
    minVisibleMs: 300,
  });
  const canWrite = canOperate && !writesDisabled && bindingError?.disableWrites !== true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest refs for async RPC callbacks without re-subscribing
  useEffect(() => {
    refs.current = {
      now,
      onBindingChanged,
      onNotify,
      binding,
      undo,
      pending: pendingAction,
      canWrite,
    };
  });

  const clearUndo = useCallback((restoreFocus = false) => {
    const el = undoBtnRef.current;
    if (restoreFocus && el && el.ownerDocument.activeElement === el) triggerRef.current?.focus();
    refs.current.undo = null;
    setUndo(null);
    setUndoRemainingMs(0);
  }, []);

  const applyBinding = useCallback(
    (next: SapThreadBinding) => {
      const cur = refs.current.binding;
      if (cur && cur.threadId === next.threadId && next.version < cur.version) return false;
      refs.current.binding = next;
      setBinding(next);
      setBindingError(null);
      if (shouldInvalidateUndoOnBinding(refs.current.undo, next)) clearUndo(true);
      refs.current.onBindingChanged?.(next);
      return true;
    },
    [clearUndo],
  );

  const runSlot = useCallback(
    async (
      slot: FetchSlot,
      setLoading: (v: boolean) => void,
      skipLoading: boolean,
      run: (sig: AbortSignal) => Promise<void>,
      onErr: (e: unknown) => void,
      rerun: () => void,
    ) => {
      const key = activeKeyRef.current;
      if (slot.inFlight) {
        slot.stale = true;
        return;
      }
      slot.inFlight = true;
      slot.stale = false;
      const seq = ++slot.seq;
      const ctrl = new AbortController();
      slot.abort = ctrl;
      if (!skipLoading) setLoading(true);
      try {
        await run(ctrl.signal);
      } catch (err) {
        if (
          !ctrl.signal.aborted &&
          mountedRef.current &&
          activeKeyRef.current === key &&
          seq === slot.seq
        )
          onErr(err);
      } finally {
        if (slot.abort === ctrl) slot.abort = null;
        if (activeKeyRef.current === key && seq === slot.seq) {
          slot.inFlight = false;
          setLoading(false);
          if (slot.stale && mountedRef.current) {
            slot.stale = false;
            rerun();
          }
        }
      }
    },
    [],
  );

  const fetchBindingRef = useRef<(opts?: { readonly preserveError?: boolean }) => Promise<void>>(
    async () => {},
  );
  const fetchProfilesRef = useRef<() => Promise<void>>(async () => {});

  const fetchBinding = useCallback(
    (opts?: { readonly preserveError?: boolean }) => {
      const key = activeKeyRef.current;
      return runSlot(
        bSlot.current,
        setBindingLoading,
        Boolean(refs.current.binding),
        async (signal) => {
          const res = await client.request(
            "sap.binding.get",
            { threadId },
            { signal, caller: buildCaller(threadId, workspaceId, caller) },
          );
          if (!mountedRef.current || activeKeyRef.current !== key) return;
          applyBinding(res);
          if (!opts?.preserveError) setActionError(null);
        },
        (err) => {
          const d = describeSapBindingError(err, "read_binding");
          if (d.disableWrites) setWritesDisabled(true);
          setBindingError(d);
        },
        () => {
          void fetchBindingRef.current(opts);
        },
      );
    },
    [applyBinding, caller, client, runSlot, threadId, workspaceId],
  );

  const fetchProfiles = useCallback(() => {
    const key = activeKeyRef.current;
    return runSlot(
      pSlot.current,
      setProfilesLoading,
      false,
      async (signal) => {
        const snap = await client.request(
          "sap.settings",
          {},
          { signal, caller: buildCaller(threadId, workspaceId, caller) },
        );
        if (!mountedRef.current || activeKeyRef.current !== key) return;
        setProfiles(projectProfileChoices(snap?.profiles));
        setProfilesError(null);
      },
      (err) => setProfilesError(describeSapBindingError(err, "read_profiles")),
      () => {
        void fetchProfilesRef.current();
      },
    );
  }, [caller, client, runSlot, threadId, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest fetch callbacks for subscription and stale re-read paths
  useEffect(() => {
    fetchBindingRef.current = fetchBinding;
    fetchProfilesRef.current = fetchProfiles;
  }, [fetchBinding, fetchProfiles]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes before initial parallel reads and aborts on unmount
  useEffect(() => {
    mountedRef.current = true;
    activeKeyRef.current = scopeKey;
    const unsub = client.subscribeEvents(
      (ev) => {
        if (!mountedRef.current || activeKeyRef.current !== scopeKey) return;
        if (ev.topic === "sap.binding.changed" && ev.threadId === threadId)
          void fetchBindingRef.current({ preserveError: true });
        else if (ev.topic === "sap.settings.changed") void fetchProfilesRef.current();
      },
      {
        onReady: ({ reconnected }) => {
          if (reconnected && mountedRef.current && activeKeyRef.current === scopeKey) {
            void fetchBindingRef.current({ preserveError: true });
            void fetchProfilesRef.current();
          }
        },
      },
    );
    void fetchBindingRef.current();
    void fetchProfilesRef.current();
    return () => {
      mountedRef.current = false;
      unsub();
      bSlot.current.abort?.abort();
      pSlot.current.abort?.abort();
    };
  }, [client, scopeKey, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears Undo state if operate permission is revoked
  useEffect(() => {
    if (!canOperate && refs.current.undo !== null) clearUndo(true);
  }, [canOperate, clearUndo]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives 5s Undo countdown and checks expiry on tab visibility restore
  useEffect(() => {
    if (!undo) return;
    const sync = () => {
      if (!refs.current.undo) return;
      const rem = remainingUndoMs(refs.current.undo, refs.current.now());
      if (rem <= 0) clearUndo(true);
      else setUndoRemainingMs(rem);
    };
    sync();
    const timer = globalThis.setInterval(sync, 250);
    const doc =
      triggerRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    const onVis = () => {
      if (doc?.visibilityState === "visible") sync();
    };
    doc?.addEventListener("visibilitychange", onVis);
    return () => {
      globalThis.clearInterval(timer);
      doc?.removeEventListener("visibilitychange", onVis);
    };
  }, [undo, clearUndo]);

  const handleSelectProfile = useCallback(
    async (nextPid: string) => {
      if (!refs.current.canWrite || refs.current.pending !== null) return;
      const cur = refs.current.binding;
      if (
        (cur && cur.profileId === nextPid && cur.mode !== "unbound") ||
        (nextPid === "" && (!cur || cur.mode === "unbound"))
      ) {
        setMenuOpen(false);
        return;
      }
      const [key, prevPid, seq] = [
        activeKeyRef.current,
        cur && cur.mode !== "unbound" ? cur.profileId : "",
        ++mutSeq.current,
      ];
      setMenuOpen(false);
      setActionError(null);
      setUndoNotice(null);
      setNewThreadError(null);
      clearUndo(false);
      setPendingAction("set");
      try {
        const res: SapThreadBindingSetResult = await client.request(
          "sap.binding.set",
          { threadId, profileId: nextPid },
          { caller: buildCaller(threadId, workspaceId, caller) },
        );
        if (!mountedRef.current || activeKeyRef.current !== key || seq !== mutSeq.current) return;
        const applied = applyBinding(res);
        const label = resolveLabel(res, profiles ?? []) ?? nextPid;
        if (applied && typeof res.undoUntil === "number" && Number.isFinite(res.undoUntil)) {
          const receivedAtMs = refs.current.now();
          const nextUndo: SapProfileUndoState = {
            environmentId,
            threadId,
            previousProfileId: prevPid,
            nextProfileId: res.profileId,
            nextLabel: label,
            version: res.version,
            receivedAtMs,
            deadlineMs: receivedAtMs + SAP_PROFILE_UNDO_MS,
          };
          refs.current.undo = nextUndo;
          setUndo(nextUndo);
          setUndoRemainingMs(SAP_PROFILE_UNDO_MS);
        }
        setStatusMessage(nextPid === "" ? "Профиль отвязан" : `Профиль этого треда: ${label}`);
      } catch (err) {
        if (!mountedRef.current || activeKeyRef.current !== key || seq !== mutSeq.current) return;
        const d = describeSapBindingError(err, "set");
        if (d.disableWrites) setWritesDisabled(true);
        setActionError(d);
        setStatusMessage(d.message);
        if (d.shouldRefreshProfiles) void fetchProfiles();
        if (d.shouldRefreshBinding) void fetchBinding({ preserveError: true });
      } finally {
        if (mountedRef.current && activeKeyRef.current === key && seq === mutSeq.current)
          setPendingAction(null);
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
    const activeUndo = refs.current.undo;
    if (!activeUndo || !refs.current.canWrite || refs.current.pending !== null) return;
    if (remainingUndoMs(activeUndo, refs.current.now()) <= 0) {
      clearUndo(true);
      return;
    }
    const [key, seq] = [activeKeyRef.current, ++mutSeq.current];
    setActionError(null);
    setPendingAction("undo");
    setStatusMessage("Отменяем смену…");
    try {
      const res = await client.request(
        "sap.binding.set",
        { threadId, profileId: activeUndo.previousProfileId, expectedVersion: activeUndo.version },
        { caller: buildCaller(threadId, workspaceId, caller) },
      );
      if (!mountedRef.current || activeKeyRef.current !== key || seq !== mutSeq.current) return;
      clearUndo(true);
      applyBinding(res);
      setUndoNotice(null);
      setStatusMessage("Смена профиля отменена");
    } catch (err) {
      if (!mountedRef.current || activeKeyRef.current !== key || seq !== mutSeq.current) return;
      clearUndo(true);
      const d = describeSapBindingError(err, "undo");
      if (d.disableWrites) setWritesDisabled(true);
      if (d.code === "BINDING_STALE" || d.code === "BINDING_UNDO_EXPIRED") setUndoNotice(d.message);
      else setActionError(d);
      setStatusMessage(d.message);
      if (d.shouldRefreshBinding) void fetchBinding({ preserveError: true });
    } finally {
      if (mountedRef.current && activeKeyRef.current === key && seq === mutSeq.current)
        setPendingAction(null);
    }
  }, [applyBinding, caller, clearUndo, client, fetchBinding, threadId, workspaceId]);

  const handleNewThread = useCallback(async () => {
    if (!canCreateThread || !onNewThread || newThreadLock.current) return;
    newThreadLock.current = true;
    setNewThreadPending(true);
    setNewThreadError(null);
    try {
      if ((await onNewThread()) === false && mountedRef.current)
        setNewThreadError("Не удалось открыть новый тред");
      else if (mountedRef.current) {
        setStatusMessage(NEW_THREAD_NOTE);
        refs.current.onNotify?.({ tone: "info", title: NEW_THREAD_NOTE });
      }
    } catch {
      if (mountedRef.current) setNewThreadError("Не удалось открыть новый тред");
    } finally {
      newThreadLock.current = false;
      if (mountedRef.current) setNewThreadPending(false);
    }
  }, [canCreateThread, onNewThread]);

  const handleOpenSettings = useCallback(() => {
    setMenuOpen(false);
    onOpenSettings();
  }, [onOpenSettings]);

  const profileList = profiles ?? [];
  const isBound = binding !== null && binding.mode !== "unbound" && binding.profileId.length > 0;
  const matched = isBound ? (profileList.find((p) => p.id === binding.profileId) ?? null) : null;
  const hasDiag = binding?.diagnostic === "missing" || binding?.diagnostic === "unverified";
  const allUnverified =
    profiles !== null && profileList.length > 0 && profileList.every((p) => !p.verified);
  const noProfiles =
    profiles !== null && profilesError === null && !profilesLoading && profileList.length === 0;
  const boundLabel = isBound
    ? matched
      ? formatProfileChoiceLabel(matched)
      : binding.profileId
    : null;
  const displayLabel =
    pendingAction === "set"
      ? boundLabel || "Выбрать профиль SAP"
      : hasDiag
        ? "Профиль недоступен"
        : (boundLabel ?? (noProfiles ? "Добавить профиль SAP" : "Выбрать профиль SAP"));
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
  const canSwitchErr =
    bindingError === null ||
    bindingError.code === "sap_unreachable" ||
    bindingError.code === "connection_refused";
  const effectiveCanSelect =
    canWrite && !isBusy && canSwitchErr && profilesError === null && profiles !== null;

  if (bindingLoading && binding === null) {
    return (
      <div
        aria-busy="true"
        className={cn("flex h-8 w-full min-w-0 items-center px-2.5", className)}
        data-slot="sap-profile-switcher"
        data-state="loading"
      >
        {showSkeleton ? (
          <div className="flex h-full w-full items-center gap-2.5">
            <SapLogoIcon className="size-4 shrink-0 text-muted-foreground/70" />
            <SapSkeleton className="h-3.5 w-24" />
            <span className="ml-auto text-3xs text-muted-foreground">Загрузка…</span>
          </div>
        ) : null}
      </div>
    );
  }

  const triggerStatusHint =
    pendingAction === "set"
      ? "Меняем профиль…"
      : pendingAction === "undo"
        ? "Отменяем смену…"
        : hasDiag
          ? "Выбрать другой"
          : null;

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
          className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-transparent bg-transparent px-2.5 text-left text-[13px] font-medium text-foreground/80 shadow-none outline-none transition-colors hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
          data-slot="sap-profile-empty"
          onClick={handleOpenSettings}
          ref={triggerRef}
          type="button"
        >
          <PlusIcon aria-hidden className="size-4 shrink-0 text-[var(--sap-cta-batch)]" />
          <span className="min-w-0 flex-1 truncate text-[var(--sap-cta-batch)] [text-box:trim-both_cap_alphabetic]">
            Добавить профиль SAP
          </span>
          <span className="shrink-0 text-3xs text-muted-foreground">Настройки</span>
        </button>
      ) : (
        <MenuPrimitive.Root
          onOpenChange={(o) => {
            setMenuOpen(o);
            if (o) void fetchProfiles();
          }}
          open={menuOpen}
        >
          <MenuPrimitive.Trigger
            aria-busy={isBusy || undefined}
            aria-haspopup="menu"
            aria-label={`Профиль SAP этого треда, ${displayLabel}`}
            className={
              triggerRender
                ? cn(
                    "min-w-0 max-w-full active:scale-100",
                    hasDiag && "text-[var(--warning-foreground)]",
                  )
                : cn(
                    "flex h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 rounded-lg border border-transparent bg-transparent px-2.5 text-left text-[13px] font-medium text-foreground/80 shadow-none outline-none transition-colors hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] disabled:cursor-default disabled:opacity-70 dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
                    hasDiag && "text-[var(--warning-foreground)]",
                  )
            }
            data-slot="sap-profile-trigger"
            disabled={isBusy || (!canWrite && !isBound && profileList.length === 0)}
            ref={triggerRef}
            {...(triggerRender ? { render: triggerRender } : {})}
          >
            {triggerRender ? (
              <>
                <SapLogoIcon
                  className={cn(
                    "size-4 shrink-0",
                    hasDiag ? "text-[var(--warning-foreground)]" : "text-muted-foreground",
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate [text-box:trim-both_cap_alphabetic]",
                    !isBound && !hasDiag && "text-muted-foreground",
                  )}
                >
                  {displayLabel}
                </span>
                {triggerStatusHint ? (
                  <span className="ml-auto shrink-0 text-3xs text-muted-foreground">
                    {triggerStatusHint}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <SapLogoIcon
                    className={cn(
                      "size-4 shrink-0",
                      hasDiag ? "text-[var(--warning-foreground)]" : "text-muted-foreground",
                    )}
                  />
                  <span
                    className={cn(
                      "min-w-0 truncate [text-box:trim-both_cap_alphabetic]",
                      !isBound && !hasDiag && "text-muted-foreground",
                    )}
                  >
                    {displayLabel}
                  </span>
                </span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5">
                  {triggerStatusHint ? (
                    <span className="text-3xs text-muted-foreground">{triggerStatusHint}</span>
                  ) : null}
                  <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </span>
              </>
            )}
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
                        onValueChange={(v) => {
                          if (effectiveCanSelect) void handleSelectProfile(v);
                        }}
                        value={isBound ? binding.profileId : ""}
                      >
                        {profileList.map((p) => (
                          <MenuPrimitive.RadioItem
                            className="flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs outline-none data-checked:bg-foreground/[0.08] data-disabled:cursor-not-allowed data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-60"
                            data-profile-id={p.id}
                            data-slot="sap-profile-option"
                            disabled={!effectiveCanSelect || !p.verified}
                            key={p.id}
                            value={p.id}
                          >
                            <span className="flex min-w-0 flex-1 items-center gap-2">
                              <span
                                aria-hidden
                                className="flex size-3.5 shrink-0 items-center justify-center rounded-full border border-input"
                              >
                                <MenuPrimitive.RadioItemIndicator className="size-1.5 rounded-full bg-[var(--sap-cta-batch)]" />
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium">
                                {p.label}
                                {p.disambiguator ? (
                                  <span
                                    className="ml-1 font-normal text-muted-foreground"
                                    data-slot="sap-profile-disambiguator"
                                  >
                                    ({p.disambiguator})
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              {p.verified ? (
                                p.availableEnvs.map((env) => (
                                  <SapContourBadge env={env} key={env} size="sm" />
                                ))
                              ) : (
                                <span className="text-3xs text-muted-foreground">Не проверен</span>
                              )}
                            </span>
                          </MenuPrimitive.RadioItem>
                        ))}
                      </MenuPrimitive.RadioGroup>
                    </div>
                  ) : null}
                </MenuPrimitive.Group>
                {isBound && canWrite ? (
                  <>
                    <MenuPrimitive.Separator className="my-0.5 h-px bg-border/50" />
                    <div className="p-1">
                      <MenuPrimitive.Item
                        className={cn(
                          MENU_ITEM_CLS,
                          "data-disabled:pointer-events-none data-disabled:opacity-60",
                        )}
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
                    className={MENU_ITEM_CLS}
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
          aria-live="polite"
          className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-card px-2.5 py-1.5 text-xs text-foreground"
          data-slot="sap-profile-undo"
          role="status"
        >
          <span className="min-w-0 truncate font-medium">
            {pendingAction === "undo"
              ? "Отменяем смену…"
              : undo.nextProfileId === ""
                ? "Профиль отвязан"
                : `Профиль этого треда: ${undo.nextLabel}`}
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="tabular-nums text-3xs text-muted-foreground">{`${Math.max(1, Math.ceil(undoRemainingMs / 1000))}с`}</span>
            <button
              className="cursor-pointer rounded border border-border/80 bg-background px-2 py-0.5 text-xs font-medium outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              data-slot="sap-profile-undo-button"
              disabled={pendingAction === "undo"}
              onClick={() => void handleUndo()}
              ref={undoBtnRef}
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
          aria-live="polite"
          className="flex items-center justify-between gap-2 rounded-md border border-warning/45 bg-warning-surface px-2.5 py-1.5 text-xs text-warning-foreground"
          data-slot="sap-profile-undo-notice"
          role="status"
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
            {visibleError.actionKind !== "none" && visibleError.actionLabel ? (
              <button
                className={ACTION_BTN_CLS}
                data-slot="sap-profile-error-action"
                onClick={
                  visibleError.actionKind === "refresh"
                    ? () => void fetchBinding({ preserveError: false })
                    : visibleError.actionKind === "open_settings"
                      ? handleOpenSettings
                      : () => onBlockAction?.(visibleError.actionKind, visibleError.code)
                }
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
      <span aria-live="polite" className="sr-only" role="status">
        {statusMessage}
      </span>
    </div>
  );
}
