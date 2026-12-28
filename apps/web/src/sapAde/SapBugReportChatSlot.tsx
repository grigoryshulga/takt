import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { SapAgentActionEvent } from "@sap-ade/ui/agent-bridge";
import {
  createSapApiClient,
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import {
  isBugReportTransportConfigured,
  selectBugReportsForThread,
  useSapBugReportStore,
} from "@sap-ade/ui/bug-report-store";
import { BugReportAutoBanner, BugReportCard } from "@sap-ade/ui/bugreport";
import type { BugReportRecord } from "@sap-ade/ui/rpc-types";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useSapActiveWorkspaceId, useSapAdeConnection } from "../sapAde";
import { readThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { dispatchSapActionToAgent } from "./sapChatBridge";

export interface SapBugReportChatSlotContentProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly reports: readonly BugReportRecord[];
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
  readonly transportConfigured?: boolean | undefined;
  readonly transportHint?: string | undefined;
  readonly busyReportId?: string | null | undefined;
  readonly onConfirm?: ((reportId: string) => void | Promise<void>) | undefined;
  readonly onReject?: ((reportId: string) => void | Promise<void>) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function SapBugReportChatSlotContent({
  reports,
  gitlabHost,
  gitlabProject,
  transportConfigured,
  transportHint,
  busyReportId = null,
  onConfirm,
  onReject,
  onOpenSettings,
}: SapBugReportChatSlotContentProps) {
  if (reports.length === 0) return null;

  return (
    <div className="mt-2.5 flex flex-col gap-2" data-slot="sap-bug-report-chat-slot">
      {reports.map((record) => {
        if (
          record.mode === "auto" &&
          (record.status === "submitted" || record.status === "deduplicated")
        ) {
          return (
            <BugReportAutoBanner
              gitlabProject={gitlabProject}
              key={record.reportId}
              onOpenSettings={onOpenSettings}
              record={record}
            />
          );
        }
        return (
          <BugReportCard
            busy={busyReportId === record.reportId}
            gitlabHost={gitlabHost}
            gitlabProject={gitlabProject}
            key={record.reportId}
            onConfirm={onConfirm}
            onOpenSettings={onOpenSettings}
            onReject={onReject}
            record={record}
            transportConfigured={transportConfigured}
            transportHint={transportHint}
          />
        );
      })}
    </div>
  );
}

export interface SapBugReportChatSlotProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly isLatestRunTerminalRow: boolean;
  readonly clientOverride?: SapApiClient | undefined;
}

function buildBugReportClient(connection: SapConnectionConfig | null): SapApiClient | null {
  if (!connection) return null;
  return createSapApiClient(connection);
}

export function SapBugReportChatSlot({
  environmentId,
  threadRef,
  isLatestRunTerminalRow,
  clientOverride,
}: SapBugReportChatSlotProps) {
  const navigate = useNavigate();
  const connection = useSapAdeConnection(environmentId);
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busyReportId, setBusyReportId] = useState<string | null>(null);

  const slice = useSapBugReportStore((state) => state.byEnvironmentId[environmentId]);
  const reports = (() => {
    if (!isLatestRunTerminalRow || !slice) return [];
    return selectBugReportsForThread(
      { byEnvironmentId: { [environmentId]: slice } },
      environmentId,
      threadRef?.threadId ?? null,
      activeWorkspaceId,
    );
  })();

  const client = clientOverride ?? buildBugReportClient(connection);

  if (!isLatestRunTerminalRow || reports.length === 0) return null;

  const dispatchDecisionToAgent = (
    reportId: string,
    status: BugReportRecord["status"],
    extra: {
      readonly issueIid?: number | undefined;
      readonly issueUrl?: string | undefined;
      readonly reason?: string | undefined;
      readonly error?: string | undefined;
      readonly updatedAt?: string | undefined;
      readonly agentSignal?: string | undefined;
    },
  ) => {
    if (!threadRef || !extra.agentSignal?.trim()) return;
    const actionEvent: SapAgentActionEvent = {
      kind: "bug_report_decision",
      reportId,
      status,
      ...(extra.issueIid !== undefined ? { issueIid: extra.issueIid } : {}),
      ...(extra.issueUrl ? { issueUrl: extra.issueUrl } : {}),
      ...(extra.reason ? { reason: extra.reason } : {}),
      ...(extra.error ? { error: extra.error } : {}),
      ...(extra.updatedAt ? { updatedAt: extra.updatedAt } : {}),
      agentSignal: extra.agentSignal,
      explicit: true,
    };
    const threadShell = readThreadShell(threadRef);
    void dispatchSapActionToAgent(threadRef, actionEvent, {
      workspaceId: activeWorkspaceId,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: threadRef.environmentId, input }),
      allowComposerFallback: false,
    });
  };

  const handleConfirm = async (reportId: string) => {
    if (!client) return;
    setBusyReportId(reportId);
    try {
      const result = client.bugReportsConfirm
        ? await client.bugReportsConfirm({ reportId })
        : await client.request("sap.bugReports.confirm", { reportId });
      useSapBugReportStore.getState().applyConfirmResult(environmentId, result);
      dispatchDecisionToAgent(reportId, result.status, {
        issueIid: result.issueIid,
        issueUrl: result.issueUrl,
        error: result.error,
        updatedAt: result.record?.updatedAt,
        agentSignal: result.agentSignal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось отправить отчёт.";
      useSapBugReportStore.getState().applyConfirmResult(environmentId, {
        ok: false,
        status: "failed",
        reportId,
        error: message,
        errorCode: "network_error",
      });
    } finally {
      setBusyReportId((current) => (current === reportId ? null : current));
    }
  };

  const handleReject = async (reportId: string) => {
    if (!client) return;
    setBusyReportId(reportId);
    try {
      const result = client.bugReportsReject
        ? await client.bugReportsReject({ reportId })
        : await client.request("sap.bugReports.reject", { reportId });
      useSapBugReportStore.getState().applyRejectResult(environmentId, result);
      useSapBugReportStore.getState().dismissReport(environmentId, reportId);
      dispatchDecisionToAgent(reportId, result.status, {
        reason: result.reason,
        updatedAt: result.record?.updatedAt,
        agentSignal: result.agentSignal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось отклонить отчёт.";
      useSapBugReportStore.getState().applyRejectResult(environmentId, {
        ok: false,
        status: "failed",
        reportId,
        error: message,
        errorCode: "network_error",
      });
    } finally {
      setBusyReportId((current) => (current === reportId ? null : current));
    }
  };

  const handleOpenSettings = () => {
    void navigate({ to: "/settings/sap/reporting" });
  };

  const effectiveGitlabHost = slice?.config.gitlabHost?.trim() || slice?.effectiveGitlabHost;
  const effectiveGitlabProject =
    slice?.config.gitlabProject?.trim() || slice?.effectiveGitlabProject;
  const transportConfigured = slice
    ? isBugReportTransportConfigured(slice.config, slice.transportConfigured)
    : undefined;

  return (
    <T3SapHostProvider
      environmentId={environmentId}
      navigation={{ openSettings: handleOpenSettings }}
      reuseIfPresent
      threadRef={threadRef}
    >
      <SapBugReportChatSlotContent
        busyReportId={busyReportId}
        environmentId={environmentId}
        gitlabHost={effectiveGitlabHost}
        gitlabProject={effectiveGitlabProject}
        onConfirm={handleConfirm}
        onOpenSettings={handleOpenSettings}
        onReject={handleReject}
        reports={reports}
        threadRef={threadRef}
        transportConfigured={transportConfigured}
        transportHint={slice?.transportHint}
      />
    </T3SapHostProvider>
  );
}
