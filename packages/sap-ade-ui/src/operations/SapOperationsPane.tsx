import { WorkflowIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { SapOperationsPaneProps } from "../core/laneContracts";
import type { Plan, Tool } from "../core/models";
import type { OperationsTab } from "../core/sapStore";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { BridgeStatusCard } from "./BridgeStatusCard";
import { OperationsCatalogTab } from "./OperationsCatalogTab";
import { OperationsPlansTab } from "./OperationsPlansTab";
import { OperationsRecoveryTab } from "./OperationsRecoveryTab";
import { operationErrorMessage as errorMessage } from "./errorText";

export function SapOperationsPane(props: SapOperationsPaneProps) {
  const [tab, setTab] = useState<OperationsTab>(props.initialTab ?? "catalog");
  const [seenInitialTab, setSeenInitialTab] = useState<OperationsTab | undefined>(props.initialTab);
  const [catalog, setCatalog] = useState<readonly Tool[] | null>(null);
  const [plans, setPlans] = useState<readonly Plan[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  if (seenInitialTab !== props.initialTab) {
    setSeenInitialTab(props.initialTab);
    if (props.initialTab) setTab(props.initialTab);
  }

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      const list = await props.client.request(
        "sap.operations.list",
        { workspaceId: props.workspaceId },
        { signal },
      );
      setPlans(list.plans);
    },
    [props.client, props.workspaceId],
  );

  const refreshPlans = useCallback(() => {
    setRefreshing(true);
    void (async () => {
      try {
        await loadList();
        setLoadError("");
      } catch (error) {
        setLoadError(errorMessage(error, "Не удалось загрузить планы."));
      } finally {
        setRefreshing(false);
      }
    })();
  }, [loadList]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the SAP operations catalog and plans from the RPC service when the lane opens
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [catalogResult, plansResult] = await Promise.all([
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
        ]);
        if (controller.signal.aborted) return;
        setCatalog(catalogResult.tools);
        setPlans(plansResult.plans);
        setLoadError("");
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(errorMessage(error, "Не удалось открыть операции SAP."));
        }
      }
    })();
    return () => controller.abort();
  }, [props.client, props.workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the SAP operations WebSocket topic and reloads plans when the server reports a change
  useEffect(() => {
    return props.client.subscribeEvents((event) => {
      if (event.topic !== "sap.operations.changed") return;
      if (event.workspaceId && event.workspaceId !== props.workspaceId) return;
      refreshPlans();
    });
  }, [props.client, props.workspaceId, refreshPlans]);

  if (!props.workspace) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" hidden={!props.visible}>
        <SapEmptyState
          description="Привяжите worktree к профилю SAP, чтобы готовить запросы и планы изменений."
          icon={WorkflowIcon}
          title="Нет SAP-worktree"
          action={
            <SapButton
              onClick={() => props.nav.openWorktreeTab("objects")}
              size="sm"
              variant="outline"
            >
              Открыть Worktree
            </SapButton>
          }
        />
      </div>
    );
  }

  const pendingPlans = plans?.filter((plan) => plan.state === "pending").length ?? 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" hidden={!props.visible}>
      <div className="flex shrink-0 items-center gap-1.5 border-border/64 border-b px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate font-semibold text-xs">Операции SAP</span>
        <SapTargetBadge profile={props.workspace.profile} />
        {props.workspace.agentRequests?.length ? (
          <SapBadge variant="outline">{props.workspace.agentRequests.length} агент</SapBadge>
        ) : null}
      </div>
      <div className="shrink-0 border-border/64 border-b px-1 py-0.5">
        <SapTabs
          ariaLabel="Операции SAP"
          items={[
            { id: "catalog", label: "Каталог" },
            { id: "plans", label: "Планы", ...(pendingPlans > 0 ? { badge: pendingPlans } : {}) },
            { id: "recovery", label: "Восстановление" },
            { id: "bridge", label: "SAP Bridge" },
          ]}
          onValueChange={(id) => setTab(id as OperationsTab)}
          size="sm"
          value={tab}
        />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {loadError ? (
          <div className="shrink-0 p-2">
            <SapButton onClick={refreshPlans} size="xs" variant="outline">
              Повторить
            </SapButton>
            <span className="ml-2 text-error-foreground text-xs">{loadError}</span>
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
        ) : tab === "recovery" ? (
          <OperationsRecoveryTab client={props.client} workspaceId={props.workspaceId} />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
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
