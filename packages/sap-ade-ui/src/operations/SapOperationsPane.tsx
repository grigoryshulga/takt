import { useCallback, useEffect, useRef, useState } from "react";
import type { SapOperationsPaneProps } from "../core/laneContracts";
import type { EnvPolicyStatus, Plan, Tool } from "../core/models";
import type { OperationsTab } from "../core/sapStore";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTabs } from "../core/ui/SapTabs";
import { BridgeStatusCard } from "./BridgeStatusCard";
import { OperationsCatalogTab } from "./OperationsCatalogTab";
import { OperationsHistoryTab } from "./OperationsHistoryTab";
import { OperationsPlansTab } from "./OperationsPlansTab";
import { OperationsRecoveryTab } from "./OperationsRecoveryTab";
import {
  clearPlanDiffTokensForWorkspace,
  clearRenderedProofsForWorkspace,
  prunePlanDiffTokens,
  pruneRenderedProofs,
} from "../diff/renderedProofRegistry";
import { operationErrorMessage as errorMessage } from "./errorText";

export function SapOperationsPane(props: SapOperationsPaneProps) {
  const [tab, setTab] = useState<OperationsTab>(props.initialTab ?? "catalog");
  const [seenInitialTab, setSeenInitialTab] = useState<OperationsTab | undefined>(props.initialTab);
  const [catalog, setCatalog] = useState<readonly Tool[] | null>(null);
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [pendingRelaxations, setPendingRelaxations] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const refreshAbort = useRef<AbortController | null>(null);
  const catalogAbort = useRef<AbortController | null>(null);

  if (seenInitialTab !== props.initialTab) {
    setSeenInitialTab(props.initialTab);
    if (props.initialTab) setTab(props.initialTab);
  }

  const refreshPlans = useCallback(() => {
    refreshAbort.current?.abort();
    const controller = new AbortController();
    refreshAbort.current = controller;
    setRefreshing(true);
    void (async () => {
      try {
        const list = await props.client.request(
          "sap.operations.list",
          { workspaceId: props.workspaceId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setPlans(Array.isArray(list) ? list : []);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(errorMessage(error, "Не удалось загрузить планы."));
        }
      } finally {
        if (refreshAbort.current === controller) {
          refreshAbort.current = null;
          setRefreshing(false);
        }
      }
    })();
  }, [props.client, props.workspaceId]);

  const loadCatalog = useCallback(() => {
    catalogAbort.current?.abort();
    const controller = new AbortController();
    catalogAbort.current = controller;
    void (async () => {
      try {
        const result = await props.client.request(
          "sap.operations.catalog",
          { workspaceId: props.workspaceId },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setCatalog(Array.isArray(result) ? result : []);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(errorMessage(error, "Не удалось загрузить каталог операций."));
        }
      } finally {
        if (catalogAbort.current === controller) catalogAbort.current = null;
      }
    })();
  }, [props.client, props.workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the SAP operations catalog and plans from the RPC service when the lane opens
  useEffect(() => {
    const controller = new AbortController();
    pruneRenderedProofs(props.workspaceId);
    prunePlanDiffTokens(props.workspaceId);
    void (async () => {
      try {
        const [catalogResult, plansResult, policyResult] = await Promise.all([
          props.client.request(
            "sap.operations.catalog",
            { workspaceId: props.workspaceId },
            { signal: controller.signal },
          ),
          props.client.request(
            "sap.operations.list",
            { workspaceId: props.workspaceId },
            { signal: controller.signal },
          ),
          props.client
            .request(
              "sap.policy.status",
              { workspaceId: props.workspaceId },
              { signal: controller.signal },
            )
            .catch(() => null),
        ]);
        if (controller.signal.aborted) return;
        setCatalog(Array.isArray(catalogResult) ? catalogResult : []);
        setPlans(Array.isArray(plansResult) ? plansResult : []);
        setPendingRelaxations(policyResult?.pendingRelaxations.length ?? 0);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(errorMessage(error, "Не удалось открыть операции SAP."));
        }
      }
    })();
    return () => controller.abort();
  }, [props.client, props.workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows SAP operations and policy WebSocket topics and refreshes state on server changes
  useEffect(() => {
    return props.client.subscribeEvents((event) => {
      if (event.topic === "sap.policy.changed") {
        if (event.workspaceId && event.workspaceId !== props.workspaceId) return;
        void props.client
          .request("sap.policy.status", { workspaceId: props.workspaceId })
          .then((status) => setPendingRelaxations(status.pendingRelaxations.length))
          .catch(() => undefined);
        return;
      }
      if (event.topic !== "sap.operations.changed" && event.topic !== "sap.binding.changed") {
        return;
      }
      if (event.workspaceId && event.workspaceId !== props.workspaceId) return;
      clearRenderedProofsForWorkspace(props.workspaceId);
      clearPlanDiffTokensForWorkspace(props.workspaceId);
      refreshPlans();
    });
  }, [props.client, props.workspaceId, refreshPlans]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight operations refreshes when the lane unmounts
  useEffect(() => {
    return () => {
      refreshAbort.current?.abort();
      catalogAbort.current?.abort();
    };
  }, []);

  const handlePolicyUpdated = useCallback((status: EnvPolicyStatus) => {
    setPendingRelaxations(status.pendingRelaxations.length);
  }, []);

  if (!props.workspace) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background" hidden={!props.visible}>
        <SapEmptyState
          action={
            <SapButton
              onClick={() => props.nav.openWorktreeTab("objects")}
              size="xs"
              variant="outline"
            >
              Открыть Worktree
            </SapButton>
          }
          compact
          title="Worktree не привязан"
        />
      </div>
    );
  }

  const pendingPlans = plans?.filter((plan) => plan.state === "pending").length ?? 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" hidden={!props.visible}>
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-background px-2.5 py-1.5"
        data-surface-subheader
      >
        <SapTabs
          ariaLabel="Операции SAP"
          items={[
            { id: "catalog", label: "Каталог" },
            {
              id: "plans",
              label: "Планы",
              ...(pendingPlans > 0 ? { badge: pendingPlans, badgeTone: "warning" as const } : {}),
            },
            {
              id: "history",
              label: "История",
              ...(pendingRelaxations > 0
                ? { badge: pendingRelaxations, badgeTone: "danger" as const }
                : {}),
            },
            { id: "recovery", label: "Восстановление" },
            { id: "bridge", label: "SAP Bridge" },
          ]}
          onValueChange={(id) => setTab(id as OperationsTab)}
          size="sm"
          value={tab}
        />
        {props.workspace.agentRequests?.length ? (
          <SapBadge className="shrink-0 tabular-nums" size="sm" variant="outline">
            {props.workspace.agentRequests.length} агент
          </SapBadge>
        ) : null}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {loadError ? (
          <div className="flex shrink-0 items-center gap-2 border-border/50 border-b bg-error-surface px-2.5 py-1.5">
            <SapButton
              onClick={() => {
                if (catalog === null) loadCatalog();
                refreshPlans();
              }}
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
            <span className="min-w-0 flex-1 truncate text-error-foreground text-xs">
              {loadError}
            </span>
          </div>
        ) : null}
        {tab === "catalog" ? (
          <OperationsCatalogTab
            client={props.client}
            tools={catalog}
            workspaceId={props.workspaceId}
            onPrepared={() => {
              refreshPlans();
              setTab("plans");
            }}
          />
        ) : tab === "plans" ? (
          <OperationsPlansTab
            client={props.client}
            loading={plans === null}
            nav={props.nav}
            onRefresh={refreshPlans}
            plans={plans}
            profile={props.workspace.profile}
            refreshing={refreshing}
            workspaceId={props.workspaceId}
          />
        ) : tab === "history" ? (
          <OperationsHistoryTab
            client={props.client}
            onPolicyUpdated={handlePolicyUpdated}
            workspaceId={props.workspaceId}
          />
        ) : tab === "recovery" ? (
          <OperationsRecoveryTab client={props.client} workspaceId={props.workspaceId} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            <BridgeStatusCard
              client={props.client}
              onOpenDiff={(payload) => props.nav.openDiff(payload)}
              workspaceId={props.workspaceId}
            />
          </div>
        )}
      </div>
    </div>
  );
}
