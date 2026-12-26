import { AlertTriangleIcon, LockIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { PrForeignLockList } from "./prUiPrimitives";
import type { SapPrForeignLockDetail, SapPrStaleBannerState } from "./sapPrDataModel";

export interface SapPrStaleBannerProps {
  readonly state?: Exclude<SapPrStaleBannerState, "none"> | undefined;
  readonly foreignLockDetails?: readonly SapPrForeignLockDetail[] | undefined;
  readonly onSync: () => Promise<void>;
  readonly onResolveInThread?: (() => Promise<void> | void) | undefined;
  readonly className?: string | undefined;
}

const lockHeading = (d: readonly SapPrForeignLockDetail[]) =>
  d.length > 0 && d.every((x) => Boolean(x.method))
    ? d.length === 1
      ? "Метод заблокирован другим запросом"
      : "Методы заблокированы другим запросом"
    : "Объект заблокирован другим запросом";

export function SapPrStaleBanner({
  state = "sync-conflict",
  foreignLockDetails = [],
  onSync,
  onResolveInThread,
  className,
}: SapPrStaleBannerProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"sync" | "resolve" | null>(null);
  const inFlight = useRef(false);

  const run = async (kind: "sync" | "resolve", fn: () => Promise<void> | void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    try {
      await fn();
    } catch {
      // Error toast is handled by the caller; keep banner visible for retry.
    } finally {
      inFlight.current = false;
      setBusy(null);
      if (kind === "sync") setConfirming(false);
    }
  };

  const isLock = state === "foreign-lock";
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-2 rounded-lg border px-3 py-2.5",
        isLock ? "border-error/30 bg-error/5" : "border-warning/30 bg-warning/5",
        className,
      )}
      data-slot="sap-pr-stale-banner"
      data-state={state}
      role="alert"
    >
      <div className="flex w-full min-w-0 flex-col gap-1">
        <div className="flex items-center gap-1.5 font-medium text-foreground text-xs">
          {isLock ? (
            <LockIcon aria-hidden className="size-3.5 shrink-0 text-error" />
          ) : (
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          )}
          <span>{isLock ? lockHeading(foreignLockDetails) : "Объект изменён в SAP"}</span>
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {isLock
            ? "Изменения в SAP удерживаются другим запросом. Публикация PR заблокирована до освобождения блокировки."
            : "Автоматическая синхронизация не смогла объединить правки PR с изменениями в SAP. Разберите конфликт в треде или выполните ручную синхронизацию базы с SAP. При следующем слиянии правки из PR перезапишут внешние изменения."}
        </p>
        {isLock && <PrForeignLockList details={foreignLockDetails} stripMiddot />}
      </div>
      {!isLock && (
        <div className="flex flex-wrap items-center gap-1.5">
          {busy === "sync" ? (
            <SapButton pending pendingLabel="Синхронизация…" size="xs" variant="outline">
              Синхронизировать с SAP
            </SapButton>
          ) : confirming ? (
            <>
              <SapButton onClick={() => void run("sync", onSync)} size="xs" variant="destructive">
                Подтвердить синхронизацию?
              </SapButton>
              <SapButton onClick={() => setConfirming(false)} size="xs" variant="ghost">
                Отмена
              </SapButton>
            </>
          ) : (
            <>
              {onResolveInThread && (
                <SapButton
                  onClick={() => void run("resolve", onResolveInThread)}
                  pending={busy === "resolve"}
                  pendingLabel="Открываем тред…"
                  size="xs"
                  variant="outline"
                >
                  Разобрать в треде
                </SapButton>
              )}
              <SapButton
                disabled={busy === "resolve"}
                onClick={() => setConfirming(true)}
                size="xs"
                variant="outline"
              >
                Синхронизировать с SAP
              </SapButton>
            </>
          )}
        </div>
      )}
    </div>
  );
}
