import { LockIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { formatEnvLabel, type SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLocksStatusResult } from "../core/sapRpcTypes";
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
  const [fetched, setFetched] = useState<SapLocksStatusResult | null>(initialStatus ?? null);
  const [open, setOpen] = useState(defaultOpen);
  const effective = controlledStatus !== undefined ? controlledStatus : fetched;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SM12 lock status for inspected object
  useEffect(() => {
    if (controlledStatus !== undefined || !client) return;
    if (refreshToken === 0 && initialStatus !== undefined) return;
    let cancelled = false;
    void client
      .request("sap.locks.status", {
        ...(workspaceId ? { workspaceId } : {}),
        ...(profileId ? { profileId } : {}),
        ...(targetEnv ? { targetEnv } : {}),
        objectType,
        objectName,
      })
      .then((res) => {
        if (!cancelled) {
          setFetched(res);
          onStatusChange?.(res);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    client,
    controlledStatus,
    initialStatus,
    objectName,
    objectType,
    onStatusChange,
    profileId,
    refreshToken,
    targetEnv,
    workspaceId,
  ]);

  const ownership = resolveSm12LockOwnership(effective);
  if (ownership === "none" || !effective) return null;

  const isForeign = ownership === "foreign";
  const owner = effective.owner?.trim() || "SM12";
  const tx = effective.transaction?.trim() || "";
  const envLabel = formatEnvLabel(effective.env);
  const pillLabel = isForeign
    ? `Заблокировано · ${owner}`
    : tx
      ? `Заблокировано вами · ${tx}`
      : "Заблокировано вами";

  return (
    <div
      className={cn("relative inline-flex", className)}
      data-lock-ownership={ownership}
      data-slot="sm12-lock-badge"
    >
      <button
        aria-expanded={open}
        className={cn(
          "inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border px-2 font-mono text-3xs leading-none",
          isForeign
            ? "border-destructive/40 bg-destructive/10 text-destructive"
            : "border-warning/40 bg-warning/10 text-warning-foreground",
        )}
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <LockIcon aria-hidden className="size-3 shrink-0" />
        <span>{pillLabel}</span>
      </button>
      {open ? (
        <div
          className="dropdown-glass absolute top-full right-0 z-50 mt-1 w-72 rounded-lg border border-border/70 p-2.5 text-xs text-popover-foreground shadow-sm"
          data-slot="sm12-lock-popover"
          role="dialog"
        >
          <div className="font-medium">
            {isForeign
              ? "Заблокировано другим пользователем (SM12)"
              : "Заблокировано вашей сессией в SAP GUI"}
          </div>
          <div className="mt-1.5 flex flex-col gap-0.5 font-mono text-2xs text-muted-foreground">
            <div>{`${envLabel} · ${owner}${tx ? ` · ${tx}` : ""}`}</div>
            {effective.since ? <div>{`С ${effective.since}`}</div> : null}
            {effective.lockObject ? <div className="truncate">{effective.lockObject}</div> : null}
          </div>
          <p className="mt-2 text-2xs text-muted-foreground">
            {isForeign
              ? "Активация заблокирована до снятия блокировки."
              : "Закройте режим редактирования в SAP GUI перед активацией из Takt."}
          </p>
        </div>
      ) : null}
    </div>
  );
}
