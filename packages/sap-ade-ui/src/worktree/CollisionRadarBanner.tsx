// oxlint-disable effecttsgo/global-timers -- UI confirmation badge timeout runs in the browser renderer.
import {
  ArrowUpRightIcon,
  CheckIcon,
  GitBranchIcon,
  SendIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapCollisionThreadTarget } from "../core/laneContracts";
import { objectTypeCode, type Collision } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export interface CollisionRadarBannerProps {
  readonly collisions: readonly Collision[];
  readonly resolveCollisionThread?:
    | ((collision: Collision) => SapCollisionThreadTarget | null)
    | undefined;
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
  readonly onWarnAgent?:
    | ((collisions: readonly Collision[]) => Promise<boolean> | boolean | void)
    | undefined;
}

export function CollisionRadarBanner({
  collisions,
  resolveCollisionThread,
  onOpenThread,
  onWarnAgent,
}: CollisionRadarBannerProps) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the transient button feedback timer on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  if (collisions.length === 0) return null;

  const handleWarnAgent = async () => {
    if (!onWarnAgent || sending) return;
    setSending(true);
    try {
      const result = await Promise.resolve(onWarnAgent(collisions));
      if (result !== false) {
        setSent(true);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setSent(false);
        }, 2_000);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="shrink-0 px-3 pt-2.5" data-slot="sap-collision-radar">
      <div
        className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/35 bg-[color-mix(in_srgb,var(--warning)_6%,var(--card))] px-3 py-2 shadow-xs/5 dark:bg-[color-mix(in_srgb,var(--warning)_10%,var(--card))]"
        role="alert"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
            <span className="min-w-0 truncate font-medium text-foreground text-xs leading-snug">
              Пересечение с другой веткой
            </span>
            {collisions.length > 1 ? (
              <SapBadge className="font-sans font-semibold" size="sm" variant="warning">
                {collisions.length}
              </SapBadge>
            ) : null}
          </div>
          {onWarnAgent ? (
            <SapButton
              className="h-6 shrink-0 px-2 text-2xs"
              data-slot="sap-collision-warn-agent"
              disabled={sending}
              onClick={() => void handleWarnAgent()}
              size="xs"
              variant="outline"
            >
              {sent ? (
                <>
                  <CheckIcon aria-hidden className="size-3" />
                  <span>Отправлено</span>
                </>
              ) : (
                <>
                  <SendIcon aria-hidden className="size-3" />
                  <span>{sending ? "Отправка…" : "Предупредить агента"}</span>
                </>
              )}
            </SapButton>
          ) : null}
        </div>
        <ul className="flex min-w-0 flex-col divide-y divide-border/40">
          {collisions.map((collision) => {
            const key = `${collision.siblingWorkspaceId}:${collision.objectType}:${collision.objectName}`;
            const typeCode = objectTypeCode(collision.objectType);
            const methodsLabel = collision.methods?.filter(Boolean).join(", ") ?? "";
            const branchLabel = collision.siblingBranch?.trim() || collision.siblingName.trim();
            const targetThread = resolveCollisionThread?.(collision) ?? null;

            return (
              <li
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1 first:pt-0 last:pb-0"
                data-slot="sap-collision-radar-item"
                key={key}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <SapBadge
                    className={cn(
                      "font-mono font-semibold uppercase",
                      typeCode === "CLAS" && "bg-[var(--sap-obj-clas-surface)]",
                      sapObjectToneClass(collision.objectType),
                    )}
                    size="sm"
                    variant="secondary"
                  >
                    {typeCode}
                  </SapBadge>
                  <span className="sap-cap-trim min-w-0 truncate font-medium font-mono text-2xs text-foreground leading-none">
                    {collision.objectName}
                  </span>
                  {methodsLabel ? (
                    <span className="sap-cap-trim min-w-0 truncate font-mono text-2xs text-muted-foreground leading-none">
                      {`· ${methodsLabel}`}
                    </span>
                  ) : null}
                  {branchLabel ? (
                    <span
                      className="inline-flex max-w-full min-w-0 items-center gap-1 pl-0.5 font-sans text-2xs text-muted-foreground leading-none"
                      data-slot="sap-collision-branch-chip"
                    >
                      <GitBranchIcon aria-hidden className="size-3 shrink-0 opacity-70" />
                      <span className="sap-cap-trim truncate leading-none">{branchLabel}</span>
                    </span>
                  ) : null}
                </div>
                {targetThread && onOpenThread ? (
                  <SapTooltip
                    label={
                      targetThread.title
                        ? `Открыть тред: ${targetThread.title}`
                        : "Открыть конфликтующий тред"
                    }
                  >
                    <SapButton
                      className="h-6 shrink-0 px-1.5 text-2xs text-foreground hover:bg-foreground/6"
                      data-slot="sap-collision-open-thread"
                      onClick={() => onOpenThread(targetThread.threadId)}
                      size="xs"
                      variant="ghost"
                    >
                      <span>Открыть тред</span>
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                    </SapButton>
                  </SapTooltip>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
