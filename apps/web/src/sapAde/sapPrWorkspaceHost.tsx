import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import type { SapAgentActionEvent } from "@sap-ade/ui/agent-bridge";
import { SapPrWorkspace, type SapPrWorkspaceTab } from "@sap-ade/ui/pr";
import { selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider } from "@sap-ade/ui/ui";

import { useRenderedAppearance } from "../hooks/useTheme";
import { DIFF_THEME_NAMES, useDiffThemeName } from "../lib/diffRendering";
import { useThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import type { SapPrWorkspaceRendererProps } from "./prRendererBoundary";
import { dispatchSapActionToAgent } from "./sapChatBridge";
import { dispatchSapLink, parseSapUri } from "./sapLinks";
import { openSapPrAtcFinding } from "./sapPrActions";
import { createSapLinkDispatchContext, useSapActiveWorkspaceId } from "./sapRuntime";
import { readSapBoundThreadRef } from "./sapViewRightPanelBridge";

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
  onSelectPullRequest,
  onActed,
}: SapPrWorkspaceRendererProps) {
  const resolvedAppearance = useRenderedAppearance();
  const activeDiffThemeName = useDiffThemeName(resolvedAppearance);
  const codeThemes = {
    light: resolvedAppearance === "light" ? activeDiffThemeName : DIFF_THEME_NAMES.light,
    dark: resolvedAppearance === "dark" ? activeDiffThemeName : DIFF_THEME_NAMES.dark,
  };
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId) ?? undefined;
  const sapPr = useSapStore((state) =>
    selectSapPrByNumber(state, resolvedReference.number, {
      environmentId,
      repository: resolvedReference.repository,
    }),
  );
  const effectiveWorkspaceId = activeWorkspaceId ?? sapPr?.workspaceId ?? undefined;
  const ownerThreadId = sapPr?.ownerThreadId?.trim() || undefined;
  const boundThreadRef = effectiveWorkspaceId ? readSapBoundThreadRef(effectiveWorkspaceId) : null;
  const effectiveThreadRef: ScopedThreadRef | null =
    threadRef ??
    (ownerThreadId
      ? scopeThreadRef(environmentId, ThreadId.make(ownerThreadId))
      : boundThreadRef && boundThreadRef.environmentId === environmentId
        ? boundThreadRef
        : null);
  const threadShell = useThreadShell(effectiveThreadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const dispatchAction = async (event: SapAgentActionEvent) => {
    if (!effectiveThreadRef) {
      return {
        status: "empty" as const,
        text: "",
        reason: "Связанный тред не найден.",
      };
    }
    return dispatchSapActionToAgent(effectiveThreadRef, event, {
      workspaceId: effectiveWorkspaceId ?? null,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: effectiveThreadRef.environmentId, input }),
    });
  };

  const openLink = async (href: string) => {
    const parsed = parseSapUri(href);
    if (!parsed) return;
    const context = createSapLinkDispatchContext({
      environmentId,
      threadRef: effectiveThreadRef ?? undefined,
      cwd: undefined,
    });
    await dispatchSapLink(parsed, context);
  };

  return (
    <T3SapHostProvider
      agent={{ dispatchAction }}
      availability="enabled"
      environmentId={environmentId}
      navigation={{ openLink }}
      reuseIfPresent
      threadRef={effectiveThreadRef}
    >
      <SapCodeThemeProvider value={codeThemes}>
        <SapPrWorkspace
          autoRunChecks
          environmentId={environmentId}
          initialTab={mapInitialTab(initialTab)}
          key={`${environmentId}:${resolvedReference.repository}#${resolvedReference.number}`}
          onActed={(action) => {
            if (action === "close") {
              onActed?.("close", "done");
            } else {
              // Async sap.pr.merge only starts StartMerge; refresh without forcing state: "merged".
              onActed?.();
            }
          }}
          onBack={onBack}
          onOpenAtcFinding={
            effectiveWorkspaceId
              ? (finding) => {
                  void openSapPrAtcFinding({
                    environmentId,
                    workspaceId: effectiveWorkspaceId,
                    profileId: sapPr?.profileId,
                    finding,
                    threadRef: effectiveThreadRef,
                  });
                }
              : undefined
          }
          onOpenParentPr={
            onSelectPullRequest
              ? (parentPrNumber) => {
                  onSelectPullRequest({
                    projectId: resolvedReference.projectId,
                    host: resolvedReference.host,
                    repository: resolvedReference.repository,
                    number: parentPrNumber,
                  });
                }
              : undefined
          }
          onTabChange={(tab) => {
            if (tab === "summary" || tab === "code" || tab === "commits") {
              onTabChange?.(tab);
            }
          }}
          prNumber={resolvedReference.number}
          reference={resolvedReference}
          repository={resolvedReference.repository}
          threadId={effectiveThreadRef?.threadId}
          workspaceId={effectiveWorkspaceId}
        />
      </SapCodeThemeProvider>
    </T3SapHostProvider>
  );
}
