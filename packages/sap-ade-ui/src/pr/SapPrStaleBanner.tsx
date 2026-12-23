import { AlertTriangleIcon, LockIcon } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import type { SapPrForeignLockDetail, SapPrStaleBannerState } from "./sapPrDataModel";

export interface SapPrStaleBannerProps {
  readonly state?: Exclude<SapPrStaleBannerState, "none"> | undefined;
  readonly foreignLockDetails?: readonly SapPrForeignLockDetail[] | undefined;
  readonly onSync: () => Promise<void>;
  readonly onResolveInThread?: (() => Promise<void> | void) | undefined;
  readonly className?: string | undefined;
}

function formatForeignLockEntryLabel(detail: SapPrForeignLockDetail): string {
  if (detail.objectName && detail.method) return `${detail.objectName} ${detail.method}`;
  return detail.label.replace(/\s*[·•]\s*/g, " ").trim();
}

function foreignLockHeading(details: readonly SapPrForeignLockDetail[]): string {
  if (details.length > 0 && details.every((detail) => Boolean(detail.method))) {
    return details.length === 1
      ? "Метод заблокирован другим запросом"
      : "Методы заблокированы другим запросом";
  }
  return "Объект заблокирован другим запросом";
}

/**
 * Shared stale/lock banner (`ADR-D2-05`) used by both `SapPrWorkspace` and legacy PR slots.
 * Enforces a hard-block without bypass for `foreign-lock` and a 2-click inline confirmation
 * without modals for `sync-conflict`.
 */
export function SapPrStaleBanner({
  state = "sync-conflict",
  foreignLockDetails = [],
  onSync,
  onResolveInThread,
  className,
}: SapPrStaleBannerProps) {
  const [confirming, setConfirming] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [resolving, setResolving] = useState(false);
  const inFlightRef = useRef(false);

  if (state === "foreign-lock") {
    return (
      <div
        className={cn(
          "flex flex-col items-start gap-2 rounded-lg border border-error/30 bg-error/5 px-3 py-2.5",
          className,
        )}
        data-slot="sap-pr-stale-banner"
        data-state="foreign-lock"
        role="alert"
      >
        <div className="flex w-full min-w-0 flex-col gap-1">
          <div className="flex items-center gap-1.5 font-medium text-foreground text-xs">
            <LockIcon aria-hidden className="size-3.5 shrink-0 text-error" />
            <span>{foreignLockHeading(foreignLockDetails)}</span>
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            Изменения в SAP удерживаются другим запросом. Публикация PR заблокирована до
            освобождения блокировки.
          </p>
          {foreignLockDetails.length > 0 ? (
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs leading-relaxed"
              data-slot="sap-pr-foreign-lock-details"
            >
              {foreignLockDetails.map((detail, index) => (
                <span
                  className="inline-flex max-w-full min-w-0 flex-wrap items-baseline"
                  key={`${detail.objectName ?? ""}:${detail.method ?? ""}:${detail.transport ?? ""}:${detail.label}`}
                >
                  <span className="min-w-0 break-words font-medium font-mono text-foreground">
                    {formatForeignLockEntryLabel(detail)}
                  </span>
                  {detail.transport ? (
                    <span className="ml-1 shrink-0 font-mono text-muted-foreground tabular-nums">
                      {`(запрос ${detail.transport})`}
                    </span>
                  ) : null}
                  {index < foreignLockDetails.length - 1 ? (
                    <span aria-hidden className="text-muted-foreground">
                      ,
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const handleConfirm = async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setSyncing(true);
    try {
      await onSync();
    } catch {
      // Error toast is handled by syncSapPrBaselineCore; keep banner visible for retry.
    } finally {
      inFlightRef.current = false;
      setSyncing(false);
      setConfirming(false);
    }
  };

  const handleResolveInThread = async () => {
    if (!onResolveInThread || inFlightRef.current) return;
    inFlightRef.current = true;
    setResolving(true);
    try {
      await onResolveInThread();
    } catch {
      // Error toast is handled by the caller; keep banner visible for retry.
    } finally {
      inFlightRef.current = false;
      setResolving(false);
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5",
        className,
      )}
      data-slot="sap-pr-stale-banner"
      data-state="sync-conflict"
      role="alert"
    >
      <div className="flex w-full min-w-0 flex-col gap-1">
        <div className="flex items-center gap-1.5 font-medium text-foreground text-xs">
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          <span>Объект изменён в SAP</span>
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          Автоматическая синхронизация не смогла объединить правки PR с изменениями в SAP. Разберите
          конфликт в треде или выполните ручную синхронизацию базы с SAP. При следующем слиянии
          правки из PR перезапишут внешние изменения.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {syncing ? (
          <SapButton pending pendingLabel="Синхронизация…" size="xs" variant="outline">
            Синхронизировать с SAP
          </SapButton>
        ) : confirming ? (
          <>
            <SapButton onClick={() => void handleConfirm()} size="xs" variant="destructive">
              Подтвердить синхронизацию?
            </SapButton>
            <SapButton onClick={() => setConfirming(false)} size="xs" variant="ghost">
              Отмена
            </SapButton>
          </>
        ) : (
          <>
            {onResolveInThread ? (
              <SapButton
                onClick={() => void handleResolveInThread()}
                pending={resolving}
                pendingLabel="Открываем тред…"
                size="xs"
                variant="outline"
              >
                Разобрать в треде
              </SapButton>
            ) : null}
            <SapButton
              disabled={resolving}
              onClick={() => setConfirming(true)}
              size="xs"
              variant="outline"
            >
              Синхронизировать с SAP
            </SapButton>
          </>
        )}
      </div>
    </div>
  );
}
