import { useEffect } from "react";
import {
  extractSapPrList,
  hasSapPrListPayload,
  type SapConnectionConfig,
} from "../core/sapApiClient";
import { useSapStore, selectPendingApprovalCount } from "../core/sapStore";
import { cn } from "../core/ui/cn";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { SapTooltip } from "../core/ui/SapTooltip";
import { SapBadgeIndicator } from "./SapBadgeIndicator";
import { useSapClient } from "./useSapClient";

export interface SapTabButtonProps {
  readonly workspaceId: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly threadId?: string | undefined;
  readonly connection: SapConnectionConfig;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly pendingCount?: number | undefined;
  readonly onClick?: (() => void) | undefined;
}

export function SapTabButton({
  workspaceId,
  workspaceRoot,
  projectId,
  threadId,
  connection,
  active = false,
  disabled = false,
  pendingCount,
  onClick,
}: SapTabButtonProps) {
  const client = useSapClient(connection);
  const storePending = useSapStore((state) =>
    selectPendingApprovalCount(state, workspaceId, { environmentId: client.environmentId }),
  );
  const pending = pendingCount ?? storePending;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP context and open SAP PRs for the tab badge from the RPC service
  useEffect(() => {
    if (!workspaceId) return;
    void useSapStore
      .getState()
      .loadWorkspaceContext(
        client,
        workspaceId,
        { workspaceRoot, projectId: projectId ?? undefined, threadId },
        "context",
      );
    void useSapStore
      .getState()
      .runGuarded(workspaceId, "prs", async ({ signal, isCurrent }) => {
        const result = await client.request(
          "sap.pr.list",
          { workspaceId, includeClosed: true },
          { signal },
        );
        if (!isCurrent()) return;
        if (hasSapPrListPayload(result)) {
          useSapStore.getState().hydratePrs(extractSapPrList(result), {
            environmentId: client.environmentId,
            workspaceId,
          });
        }
      })
      .catch(() => {
        // Silently ignore unsupported RPC or transient errors on older sidecars.
      });
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the approval badge in step with the SAP ADE event stream
  useEffect(() => {
    if (!workspaceId) return;
    return client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      const store = useSapStore.getState();
      if (event.topic === "sap.status.changed") {
        store.applyStatusPatch(workspaceId, event);
        return;
      }
      if (event.topic === "sap.pr.changed") {
        store.applyPrEvent({ ...event, environmentId: client.environmentId });
        if (!event.pr) {
          void store
            .runGuarded(workspaceId, "prs", async ({ signal, isCurrent }) => {
              const result = await client.request(
                "sap.pr.list",
                { workspaceId, includeClosed: true },
                { signal },
              );
              if (!isCurrent()) return;
              if (hasSapPrListPayload(result)) {
                useSapStore.getState().hydratePrs(extractSapPrList(result), {
                  environmentId: client.environmentId,
                  workspaceId,
                });
              }
            })
            .catch(() => {});
        }
        return;
      }
      if (event.topic === "sap.pr.mergeProgress") {
        store.applyMergeProgressEvent({ ...event, environmentId: client.environmentId });
        return;
      }
      if (event.topic === "sap.job.changed") {
        store.applyJobEvent({ ...event, environmentId: client.environmentId });
        return;
      }
      if (
        event.topic === "sap.operations.changed" ||
        event.topic === "sap.agent.changed" ||
        event.topic === "sap.binding.changed"
      ) {
        void store.loadWorkspaceContext(
          client,
          workspaceId,
          { workspaceRoot, projectId: projectId ?? undefined, threadId },
          "context",
        );
      }
    });
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

  return (
    <SapTooltip label={pending > 0 ? `SAP · Ожидают публикации: ${pending}` : "SAP"}>
      <button
        aria-label="SAP"
        aria-pressed={active}
        className={cn(
          "relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-transparent px-1.5 font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64",
          active
            ? "bg-accent text-foreground"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )}
        disabled={disabled || !workspaceId}
        onClick={onClick}
        type="button"
      >
        <SapLogoIcon className="size-3.5 shrink-0" />
        <span>SAP</span>
        {pending > 0 ? (
          <SapBadgeIndicator
            count={pending}
            environmentId={client.environmentId}
            workspaceId={workspaceId}
          />
        ) : null}
      </button>
    </SapTooltip>
  );
}
