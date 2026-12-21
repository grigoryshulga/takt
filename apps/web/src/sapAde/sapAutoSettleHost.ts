import {
  createAutoSettleCoordinator,
  evaluateAutoSettleForGroup,
  type AutoSettleCoordinator,
  type AutoSettleDecision,
  type AutoSettleStmsStage,
  type AutoSettleThreadSnapshot,
  type AutoSettleUndoEntry,
  type AutoSettleUndoRecord,
  type AutoSettleUndoResult,
  type SapAutoSettleAction,
} from "@sap-ade/ui/auto-settle";
import { useSapStore } from "@sap-ade/ui/store";

const sharedAutoSettleCoordinator: AutoSettleCoordinator = createAutoSettleCoordinator();

export interface SapStmsAutoSettleEventInput {
  readonly threads: readonly AutoSettleThreadSnapshot[];
  readonly route: readonly AutoSettleStmsStage[];
  readonly apply: (
    entries: readonly AutoSettleUndoEntry[],
    action: SapAutoSettleAction,
  ) => Promise<void> | void;
  readonly coordinator?: AutoSettleCoordinator | undefined;
}

export type SapStmsAutoSettleEventResult =
  | { readonly executed: true; readonly record: AutoSettleUndoRecord }
  | {
      readonly executed: false;
      readonly decision: Extract<AutoSettleDecision, { readonly eligible: false }>;
    };

export async function handleSapStmsAutoSettleEvent(
  input: SapStmsAutoSettleEventInput,
): Promise<SapStmsAutoSettleEventResult> {
  const { autoSettleTrigger, autoSettleAction } = useSapStore.getState().workflowSettings;
  const decision = evaluateAutoSettleForGroup(
    {
      trigger: autoSettleTrigger,
      action: autoSettleAction,
    },
    input.threads,
    input.route,
  );
  if (!decision.eligible) {
    return { executed: false, decision };
  }
  const coordinator = input.coordinator ?? sharedAutoSettleCoordinator;
  const record = await coordinator.execute(decision, input.apply);
  return { executed: true, record };
}

export async function undoSapAutoSettle(
  token: string,
  restore: (entries: readonly AutoSettleUndoEntry[]) => Promise<void> | void,
  coordinator: AutoSettleCoordinator = sharedAutoSettleCoordinator,
): Promise<AutoSettleUndoResult> {
  return coordinator.undo(token, restore);
}
