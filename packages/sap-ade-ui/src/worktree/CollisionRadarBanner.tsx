// oxlint-disable effecttsgo/global-timers -- UI confirmation badge timeout runs in the browser renderer.
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitBranchIcon,
  SendIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapCollisionThreadTarget } from "../core/laneContracts";
import { objectTypeCode, type Collision } from "../core/models";
import type { SapLandscapeEnv } from "../core/sapAgentBridge";
import { normalizeAbapMethodToken } from "../pr/sapPrFormatting";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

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

function formatOwnerContext(
  collision: Collision,
  ownerLabel: string,
  environment: SapLandscapeEnv | undefined,
): string {
  const parts: string[] = [];
  const ownerBranch = collision.ownerBranch?.trim();
  if (ownerBranch && ownerBranch !== ownerLabel) {
    parts.push(ownerBranch);
  }
  if (environment) {
    parts.push(`активный батч в ${environment}`);
  } else if (collision.ownerBatchId?.trim()) {
    parts.push(`активный батч ${collision.ownerBatchId.trim()}`);
  }
  return parts.length > 0 ? ` (${parts.join(" · ")})` : "";
}

function normalizeCollisionMethods(
  methods: readonly string[] | undefined,
  objectName?: string,
): readonly string[] {
  if (!methods || methods.length === 0) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of methods) {
    const cleaned = normalizeAbapMethodToken(raw, objectName).method;
    if (!cleaned) continue;
    const key = cleaned.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(cleaned);
  }
  return normalized;
}

function errorBannerHeading(collisions: readonly Collision[]): string {
  if (collisions.length === 0) return "Объект занят подготовленной публикацией";
  let totalMethods = 0;
  for (const collision of collisions) {
    const methods = normalizeCollisionMethods(collision.methods, collision.objectName);
    if (methods.length === 0) return "Объект занят подготовленной публикацией";
    totalMethods += methods.length;
  }
  return totalMethods === 1
    ? "Метод занят подготовленной публикацией"
    : "Методы заняты подготовленной публикацией";
}

function collisionSignature(collision: Collision): string {
  return [
    collision.objectKey ?? `${collision.objectType}:${collision.objectName}`,
    collision.ownerWorkspaceId ?? collision.siblingWorkspaceId ?? "",
    collision.ownerBatchId ?? "",
    collision.ownerThreadId ?? "",
    collision.ownerBranch ?? "",
    normalizeCollisionMethods(collision.methods, collision.objectName).join(","),
  ].join("|");
}

interface CollisionRadarErrorBannerProps {
  readonly collisions: readonly Collision[];
  readonly environment?: SapLandscapeEnv | undefined;
  readonly resolveCollisionThread?:
    | ((collision: Collision) => SapCollisionThreadTarget | null)
    | undefined;
  readonly onOpenThread?: ((threadId: string) => void) | undefined;
}

function CollisionRadarErrorBanner({
  collisions,
  environment,
  resolveCollisionThread,
  onOpenThread,
}: CollisionRadarErrorBannerProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) return null;

  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-destructive/35 bg-[color-mix(in_srgb,var(--destructive)_7%,var(--card))] px-3 py-2 shadow-xs/5 dark:bg-[color-mix(in_srgb,var(--destructive)_12%,var(--card))]"
      data-slot="sap-collision-radar-error"
      role="alert"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
          <span className="min-w-0 flex-1 font-medium text-destructive text-xs leading-snug">
            {errorBannerHeading(collisions)}
          </span>
          {collisions.length > 1 ? (
            <SapBadge className="font-sans font-semibold" size="sm" variant="error">
              {collisions.length}
            </SapBadge>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <span
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-destructive/35 bg-[color-mix(in_srgb,var(--destructive)_8%,var(--card))] px-2 py-0.5 font-medium text-2xs text-destructive leading-none"
            data-slot="sap-collision-agent-notified"
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
            <span>Агент уведомлён</span>
          </span>
          <SapIconButton
            aria-controls="sap-collision-radar-error-body"
            aria-expanded={!collapsed}
            className="text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
            data-slot="sap-collision-toggle"
            icon={collapsed ? ChevronRightIcon : ChevronDownIcon}
            label={collapsed ? "Развернуть" : "Свернуть"}
            onClick={() => setCollapsed((value) => !value)}
            size="icon-xs"
            variant="ghost"
          />
          <SapIconButton
            className="text-destructive/80 hover:bg-destructive/10 hover:text-destructive"
            data-slot="sap-collision-dismiss"
            icon={XIcon}
            label="Закрыть уведомление"
            onClick={() => setDismissed(true)}
            size="icon-xs"
            variant="ghost"
          />
        </div>
      </div>
      {collapsed ? null : (
        <ul
          className="flex min-w-0 flex-col divide-y divide-destructive/15"
          id="sap-collision-radar-error-body"
        >
          {collisions.map((collision) => {
            const typeCode = objectTypeCode(collision.objectType);
            const methodsLabel = normalizeCollisionMethods(
              collision.methods,
              collision.objectName,
            ).join(", ");
            const key = `${collision.objectKey ?? `${collision.objectType}:${collision.objectName}`}:${collision.ownerWorkspaceId ?? collision.siblingWorkspaceId}:${collision.ownerBatchId ?? ""}:${methodsLabel}`;
            const ownerLabel =
              collision.ownerName?.trim() ||
              collision.ownerBranch?.trim() ||
              collision.siblingName.trim() ||
              collision.siblingBranch?.trim() ||
              "";
            const contextSuffix = formatOwnerContext(collision, ownerLabel, environment);
            const ownerText = ownerLabel
              ? `закреплён за тредом «${ownerLabel}»${contextSuffix}`
              : `закреплён за другим тредом${contextSuffix}`;
            const directOwnerThreadId = collision.ownerThreadId?.trim() || "";
            const resolvedTarget = resolveCollisionThread?.(collision) ?? null;
            const targetThreadId = directOwnerThreadId || resolvedTarget?.threadId || "";
            const targetTitle = resolvedTarget?.title || ownerLabel;

            return (
              <li
                className="flex min-w-0 flex-col gap-1.5 py-1.5 first:pt-0 last:pb-0"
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
                  <span className="min-w-0 font-sans text-2xs text-foreground/90 leading-snug">
                    {ownerText}
                  </span>
                </div>
                {targetThreadId && onOpenThread ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <SapTooltip
                      label={targetTitle ? `Открыть тред: ${targetTitle}` : "Открыть тред-владелец"}
                    >
                      <SapButton
                        className="h-6 shrink-0 px-1.5 font-medium text-2xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                        data-slot="sap-collision-open-thread"
                        onClick={() => onOpenThread(targetThreadId)}
                        size="xs"
                        variant="ghost"
                      >
                        <span>Открыть тред</span>
                        <ArrowUpRightIcon aria-hidden className="size-3" />
                      </SapButton>
                    </SapTooltip>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function CollisionRadarBanner({
  collisions,
  environment,
  resolveCollisionThread,
  onOpenThread,
  onWarnAgent,
}: CollisionRadarBannerProps) {
  const errorCollisions = collisions.filter((collision) => collision.severity === "error");
  const warningCollisions = collisions.filter((collision) => collision.severity !== "error");
  const errorKey = errorCollisions.map(collisionSignature).sort().join(";;");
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
      const result = await Promise.resolve(onWarnAgent(warningCollisions));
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
    <div className="flex shrink-0 flex-col gap-2 px-3 pt-2.5" data-slot="sap-collision-radar">
      {errorCollisions.length > 0 ? (
        <CollisionRadarErrorBanner
          collisions={errorCollisions}
          environment={environment}
          key={errorKey}
          onOpenThread={onOpenThread}
          resolveCollisionThread={resolveCollisionThread}
        />
      ) : null}
      {warningCollisions.length > 0 ? (
        <div
          className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/35 bg-[color-mix(in_srgb,var(--warning)_6%,var(--card))] px-3 py-2 shadow-xs/5 dark:bg-[color-mix(in_srgb,var(--warning)_10%,var(--card))]"
          role="alert"
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <TriangleAlertIcon
                aria-hidden
                className="size-3.5 shrink-0 text-warning-foreground"
              />
              <span className="min-w-0 truncate font-medium text-foreground text-xs leading-snug">
                Пересечение с другой веткой
              </span>
              {warningCollisions.length > 1 ? (
                <SapBadge className="font-sans font-semibold" size="sm" variant="warning">
                  {warningCollisions.length}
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
            {warningCollisions.map((collision) => {
              const typeCode = objectTypeCode(collision.objectType);
              const methodsLabel = normalizeCollisionMethods(
                collision.methods,
                collision.objectName,
              ).join(", ");
              const key = `${collision.siblingWorkspaceId}:${collision.objectType}:${collision.objectName}:${methodsLabel}`;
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
      ) : null}
    </div>
  );
}
