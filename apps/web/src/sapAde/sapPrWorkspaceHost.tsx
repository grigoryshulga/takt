import {
  SapCodeThemeProvider,
  SapPrWorkspace,
  type SapAgentActionEvent,
  type SapPrWorkspaceTab,
} from "@sap-ade/ui";

import { useRenderedAppearance } from "../hooks/useTheme";
import { DIFF_THEME_NAMES, useDiffThemeName } from "../lib/diffRendering";
import { useThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import type { SapPrWorkspaceRendererProps } from "./prRendererBoundary";
import { dispatchSapActionToAgent } from "./sapChatBridge";
import { useSapActiveWorkspaceId } from "./sapRuntime";

function mapInitialTab(tab: SapPrWorkspaceRendererProps["initialTab"]): SapPrWorkspaceTab {
  if (tab === "summary" || tab === "code" || tab === "commits") return tab;
  return "code";
}

export function SapPrWorkspaceHost({
  environmentId,
  resolvedReference,
  threadRef = null,
  initialTab,
  onTabChange,
  onBack,
}: SapPrWorkspaceRendererProps) {
  const resolvedAppearance = useRenderedAppearance();
  const activeDiffThemeName = useDiffThemeName(resolvedAppearance);
  const codeThemes = {
    light: resolvedAppearance === "light" ? activeDiffThemeName : DIFF_THEME_NAMES.light,
    dark: resolvedAppearance === "dark" ? activeDiffThemeName : DIFF_THEME_NAMES.dark,
  };
  const threadShell = useThreadShell(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId) ?? undefined;

  const dispatchAction = async (event: SapAgentActionEvent) => {
    if (!threadRef) {
      return {
        status: "empty" as const,
        text: "",
        reason: "Связанный тред не найден.",
      };
    }
    return dispatchSapActionToAgent(threadRef, event, {
      workspaceId: activeWorkspaceId ?? null,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: threadRef.environmentId, input }),
    });
  };

  return (
    <T3SapHostProvider
      agent={{ dispatchAction }}
      availability="enabled"
      environmentId={environmentId}
      reuseIfPresent
      threadRef={threadRef}
    >
      <SapCodeThemeProvider value={codeThemes}>
        <SapPrWorkspace
          autoRunChecks
          environmentId={environmentId}
          initialTab={mapInitialTab(initialTab)}
          key={`${environmentId}:${resolvedReference.repository}#${resolvedReference.number}`}
          onBack={onBack}
          onTabChange={(tab) => {
            if (tab === "summary" || tab === "code" || tab === "commits") {
              onTabChange?.(tab);
            }
          }}
          prNumber={resolvedReference.number}
          reference={resolvedReference}
          repository={resolvedReference.repository}
          threadId={threadRef?.threadId}
          workspaceId={activeWorkspaceId}
        />
      </SapCodeThemeProvider>
    </T3SapHostProvider>
  );
}
