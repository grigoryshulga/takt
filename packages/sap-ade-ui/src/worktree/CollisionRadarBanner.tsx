import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  SendIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapCollisionThreadTarget } from "../core/laneContracts";
import { formatEnvLabel, objectTypeCode, type Collision } from "../core/models";
import type { SapLandscapeEnv } from "../core/sapAgentBridge";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";

export interface CollisionRadarBannerProps {
  readonly collisions: readonly Collision[];
  readonly environment?: SapLandscapeEnv | undefined;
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
  environment,
  resolveCollisionThread,
  onOpenThread,
  onWarnAgent,
}: CollisionRadarBannerProps) {
  const [errorOpen, setErrorOpen] = useState(true);
  const [dismissedErr, setDismissedErr] = useState(false);
  const [dismissedWarn, setDismissedWarn] = useState(false);
  const [warned, setWarned] = useState(false);

  const errors = dismissedErr ? [] : collisions.filter((c) => c.severity === "error");
  const warnings = dismissedWarn ? [] : collisions.filter((c) => c.severity !== "error");
  if (!errors.length && !warnings.length) return null;

  const resolveThread = (c: Collision): SapCollisionThreadTarget | null =>
    c.ownerThreadId
      ? { threadId: c.ownerThreadId, title: c.ownerName || c.siblingName }
      : (resolveCollisionThread?.(c) ?? null);

  return (
    <div
      className="flex shrink-0 flex-col gap-1.5 px-2.5 py-2 text-xs"
      data-slot="sap-collision-radar"
    >
      {errors.length > 0 ? (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-destructive/35 bg-destructive/10 px-2.5 py-2 text-destructive"
          data-slot="sap-collision-radar-error"
          role="alert"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              aria-controls="sap-collision-radar-error-body"
              aria-expanded={errorOpen}
              aria-label={errorOpen ? "Свернуть" : "Развернуть"}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium"
              data-slot="sap-collision-toggle"
              onClick={() => setErrorOpen((v) => !v)}
              type="button"
            >
              {errorOpen ? (
                <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
              )}
              <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">Метод занят подготовленной публикацией</span>
              <span className="rounded bg-destructive/15 px-1 font-mono text-3xs tabular-nums">
                {errors.length}
              </span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <SapBadge data-slot="sap-collision-agent-notified" size="sm" variant="outline">
                Агент уведомлён
              </SapBadge>
              <button
                aria-label="Закрыть уведомление"
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded hover:bg-destructive/15"
                data-slot="sap-collision-dismiss"
                onClick={() => setDismissedErr(true)}
                type="button"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </div>
          </div>
          {errorOpen ? (
            <div className="flex flex-col gap-1 pl-5 text-2xs" id="sap-collision-radar-error-body">
              {errors.map((c) => {
                const target = resolveThread(c);
                const code = objectTypeCode(c.objectType);
                const owner = c.ownerName || c.siblingName || c.ownerBranch || "";
                const batchInfo = environment
                  ? `активный батч в ${formatEnvLabel(environment)}`
                  : c.ownerBatchId
                    ? `активный батч ${c.ownerBatchId}`
                    : "";
                return (
                  <div
                    className="flex flex-wrap items-center justify-between gap-1.5"
                    key={`${code}:${c.objectName}:${c.ownerBatchId ?? c.ownerBranch ?? owner}:${(c.methods ?? []).join(",")}`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="font-mono font-medium">{`${code} ${c.objectName}${c.methods?.length ? ` (${c.methods.join(", ")})` : ""}`}</span>
                      {owner ? `: закреплён за тредом «${owner}»` : ""}
                      {batchInfo ? ` (${batchInfo})` : ""}
                    </span>
                    {target && onOpenThread ? (
                      <SapButton
                        data-slot="sap-collision-open-thread"
                        onClick={() => onOpenThread(target.threadId)}
                        size="xs"
                        variant="outline"
                      >
                        <ArrowUpRightIcon aria-hidden className="size-3" />
                        Открыть тред
                      </SapButton>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-warning/35 bg-warning/10 px-2.5 py-2 text-warning-foreground"
          role="status"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate">{`Пересечение с другой веткой (${warnings.length})`}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {onWarnAgent ? (
                <SapButton
                  data-slot="sap-collision-warn-agent"
                  onClick={() =>
                    void Promise.resolve(onWarnAgent(warnings)).then(
                      (ok) => ok !== false && setWarned(true),
                    )
                  }
                  size="xs"
                  variant="outline"
                >
                  {warned ? (
                    <CheckIcon aria-hidden className="size-3" />
                  ) : (
                    <SendIcon aria-hidden className="size-3" />
                  )}
                  {warned ? "Отправлено" : "Предупредить агента"}
                </SapButton>
              ) : null}
              <button
                aria-label="Закрыть уведомление"
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded"
                onClick={() => setDismissedWarn(true)}
                type="button"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-1 pl-5 text-2xs">
            {warnings.map((c) => {
              const target = resolveCollisionThread?.(c) ?? null;
              const code = objectTypeCode(c.objectType);
              return (
                <div
                  className="flex flex-wrap items-center justify-between gap-1.5"
                  key={`${code}:${c.objectName}:${c.siblingBranch ?? c.siblingName ?? ""}`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 font-mono">
                    <span>{`${code} ${c.objectName}`}</span>
                    {c.siblingBranch ? (
                      <SapBadge data-slot="sap-collision-branch-chip" size="sm" variant="outline">
                        {c.siblingBranch}
                      </SapBadge>
                    ) : null}
                  </span>
                  {target && onOpenThread ? (
                    <SapButton
                      data-slot="sap-collision-open-thread"
                      onClick={() => onOpenThread(target.threadId)}
                      size="xs"
                      variant="ghost"
                    >
                      <ArrowUpRightIcon aria-hidden className="size-3" />
                      {target.title || "Тред"}
                    </SapButton>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
