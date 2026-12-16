import { LockIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatEnvLabel, normalizeSapEnvironmentTone, type SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLocksStatusResult } from "../core/sapRpcTypes";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";

export interface Sm12LockBadgeProps {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly client?: SapApiClient | undefined;
  readonly refreshToken?: number | undefined;
  readonly status?: SapLocksStatusResult | null | undefined;
  readonly initialStatus?: SapLocksStatusResult | null | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onStatusChange?: ((status: SapLocksStatusResult | null) => void) | undefined;
  readonly className?: string | undefined;
}

const ENV_TEXT_CLASSES = {
  dev: "text-[var(--sap-env-dev-fg)]",
  test: "text-[var(--sap-env-test-fg)]",
  prd: "text-[var(--sap-env-prd-fg)]",
} as const;

export function resolveSm12LockOwnership(
  status: SapLocksStatusResult | null | undefined,
): "none" | "own_sap_gui" | "foreign" {
  if (!status || !status.supported || !status.locked) return "none";
  if (status.ownership === "foreign" || status.foreignLock) return "foreign";
  if (status.ownership === "own_sap_gui" || status.ownLock) return "own_sap_gui";
  return "none";
}

export function Sm12LockBadge({
  workspaceId,
  profileId,
  targetEnv,
  objectType,
  objectName,
  client,
  refreshToken = 0,
  status: controlledStatus,
  initialStatus,
  defaultOpen = false,
  onStatusChange,
  className,
}: Sm12LockBadgeProps) {
  const [fetchedStatus, setFetchedStatus] = useState<SapLocksStatusResult | null>(
    initialStatus ?? null,
  );
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(defaultOpen);
  const [manualRefreshCount, setManualRefreshCount] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const isControlled = controlledStatus !== undefined;
  const activeStatus = isControlled ? controlledStatus : fetchedStatus;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches live SM12 lock status from SAP RPC for the inspected object
  useEffect(() => {
    if (isControlled || !client) return;
    if (initialStatus !== undefined && refreshToken === 0 && manualRefreshCount === 0) return;
    const cleanType = objectType.trim().toUpperCase();
    const cleanName = objectName.trim().toUpperCase();
    if (!cleanType || !cleanName) return;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    void client
      .request(
        "sap.locks.status",
        {
          ...(workspaceId ? { workspaceId } : {}),
          ...(profileId ? { profileId } : {}),
          ...(targetEnv && targetEnv !== "DEV" ? { targetEnv } : {}),
          objectType: cleanType,
          objectName: cleanName,
        },
        {
          signal: controller.signal,
          timeoutMs: 12_000,
          caller: {
            surface: "editor",
            contributionId: "sap-inspect",
            ...(workspaceId ? { workspaceId } : {}),
          },
        },
      )
      .then((result) => {
        if (controller.signal.aborted) return;
        setFetchedStatus(result);
        onStatusChange?.(result);
      })
      .catch(() => {
        // Best-effort SM12 lock check: silently degrade on error or abort without alerting.
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [
    client,
    initialStatus,
    isControlled,
    manualRefreshCount,
    objectName,
    objectType,
    onStatusChange,
    profileId,
    refreshToken,
    targetEnv,
    workspaceId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes SM12 popover on Escape or outside click
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const ownership = resolveSm12LockOwnership(activeStatus);
  if (ownership === "none" || !activeStatus) {
    return null;
  }

  const isForeign = ownership === "foreign";
  const transaction = activeStatus.transaction?.trim() || undefined;
  const owner = activeStatus.owner?.trim() || undefined;
  const since = activeStatus.since?.trim() || undefined;
  const lockObject = activeStatus.lockObject?.trim() || undefined;
  const envLabel = formatEnvLabel(activeStatus.env);
  const envTone = normalizeSapEnvironmentTone(activeStatus.env);

  const pillLabel = isForeign
    ? owner
      ? `Заблокировано · ${owner}`
      : "Заблокировано в SM12"
    : transaction
      ? `Заблокировано вами · ${transaction}`
      : "Заблокировано вами";

  const canManualRefresh =
    Boolean(client) && !isControlled && Boolean(objectType.trim() && objectName.trim());

  const handleManualRefresh = () => {
    if (!canManualRefresh || loading) return;
    setLoading(true);
    setManualRefreshCount((count) => count + 1);
  };

  return (
    <div
      className={cn("relative inline-flex shrink-0 items-center", className)}
      data-slot="sm12-lock-badge-root"
      ref={rootRef}
    >
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn(
          "inline-flex h-5.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm border px-2 font-medium text-3xs leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isForeign
            ? "border-error/45 bg-error/10 text-error-foreground hover:bg-error/16 dark:bg-error/16"
            : "border-warning/45 bg-warning/10 text-warning-foreground hover:bg-warning/16 dark:bg-warning/16",
        )}
        data-lock-ownership={ownership}
        data-slot="sm12-lock-badge"
        onClick={() => setOpen((prev) => !prev)}
        type="button"
      >
        <LockIcon aria-hidden className="size-3 shrink-0" />
        <span className="font-mono tracking-tight">{pillLabel}</span>
      </button>

      {open ? (
        <div
          aria-label="Детали блокировки SM12"
          className="dropdown-glass absolute top-full right-0 z-50 mt-1.5 w-[300px] rounded-lg border border-border/80 p-3 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
          data-lock-ownership={ownership}
          data-slot="sm12-lock-popover"
          role="dialog"
        >
          <div className="flex items-center gap-1.5 font-medium text-foreground text-xs">
            <LockIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0",
                isForeign ? "text-error-foreground" : "text-warning-foreground",
              )}
            />
            <span>
              {isForeign
                ? "Заблокировано другим пользователем (SM12)"
                : "Заблокировано вашей сессией в SAP GUI"}
            </span>
          </div>

          <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-border/60 border-y py-2 text-2xs">
            {isForeign && owner ? (
              <>
                <dt className="text-muted-foreground">Пользователь</dt>
                <dd className="truncate text-right font-mono font-semibold text-error-foreground">
                  {owner}
                </dd>
              </>
            ) : null}
            {transaction ? (
              <>
                <dt className="text-muted-foreground">Транзакция</dt>
                <dd className="truncate text-right font-mono text-foreground">{transaction}</dd>
              </>
            ) : null}
            {lockObject ? (
              <>
                <dt className="text-muted-foreground">Объект</dt>
                <dd className="truncate text-right font-mono text-foreground">{lockObject}</dd>
              </>
            ) : null}
            {since ? (
              <>
                <dt className="text-muted-foreground">С</dt>
                <dd className="truncate text-right font-mono text-foreground tabular-nums">
                  {since}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Контур</dt>
            <dd
              className={cn("truncate text-right font-medium font-mono", ENV_TEXT_CLASSES[envTone])}
              data-slot="sm12-lock-env"
            >
              {envLabel}
            </dd>
          </dl>

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <p
              className={cn(
                "min-w-0 text-3xs leading-snug",
                isForeign ? "font-medium text-error-foreground" : "text-muted-foreground",
              )}
            >
              {isForeign
                ? "Активация заблокирована до снятия блокировки"
                : "Закройте режим редактирования в SAP GUI перед активацией из Takt."}
            </p>
            {canManualRefresh ? (
              <SapButton
                className="shrink-0"
                data-slot="sm12-lock-refresh"
                disabled={loading}
                onClick={handleManualRefresh}
                pending={loading}
                pendingLabel="Проверяем…"
                size="xs"
                variant="outline"
              >
                <RefreshCwIcon aria-hidden />
                Обновить
              </SapButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
