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

const entryLabel = (d: SapPrForeignLockDetail) =>
  d.objectName && d.method
    ? `${d.objectName} ${d.method}`
    : d.label.replace(/\s*[·•]\s*/g, " ").trim();

const lockHeading = (details: readonly SapPrForeignLockDetail[]) =>
  details.length > 0 && details.every((d) => Boolean(d.method))
    ? details.length === 1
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
            <span>{lockHeading(foreignLockDetails)}</span>
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            Изменения в SAP удерживаются другим запросом. Публикация PR заблокирована до
            освобождения блокировки.
          </p>
          {foreignLockDetails.length > 0 && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs leading-relaxed"
              data-slot="sap-pr-foreign-lock-details"
            >
              {foreignLockDetails.map((d, i) => (
                <span
                  className="inline-flex max-w-full min-w-0 flex-wrap items-baseline"
                  key={`${d.objectName ?? ""}:${d.method ?? ""}:${d.transport ?? ""}:${d.label}`}
                >
                  <span className="min-w-0 break-words font-medium font-mono text-foreground">
                    {entryLabel(d)}
                  </span>
                  {d.transport && (
                    <span className="ml-1 shrink-0 font-mono text-muted-foreground tabular-nums">{`(запрос ${d.transport})`}</span>
                  )}
                  {i < foreignLockDetails.length - 1 && (
                    <span aria-hidden className="text-muted-foreground">
                      ,
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const runGuarded = async (kind: "sync" | "resolve", fn: () => Promise<void> | void) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(kind);
    try {
      await fn();
    } catch {
      // Error toast is handled by the caller; keep banner visible for retry.
    } finally {
      inFlightRef.current = false;
      setBusy(null);
      if (kind === "sync") setConfirming(false);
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
        {busy === "sync" ? (
          <SapButton pending pendingLabel="Синхронизация…" size="xs" variant="outline">
            Синхронизировать с SAP
          </SapButton>
        ) : confirming ? (
          <>
            <SapButton
              onClick={() => void runGuarded("sync", onSync)}
              size="xs"
              variant="destructive"
            >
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
                onClick={() => void runGuarded("resolve", onResolveInThread)}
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
    </div>
  );
}
