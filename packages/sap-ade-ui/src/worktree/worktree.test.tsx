import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import { createSapStore } from "../core/sapStore";
import { SapTabButton } from "../shell/SapTabButton";
import {
  batchStepStatus,
  batchTransport,
  writeDiffDocument,
  type AvailableProfile,
  type BatchStep,
  type Collision,
  type DiffDocumentMetadata,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type Plan,
  type TableViewDocument,
  type TargetProfile,
  type Workspace,
} from "../core/models";
import type {
  SapLocalFileChange,
  SapPublicationsHistoryResult,
  SapPullRequest,
  SapReviewDiffOpened,
  SapRollbackPreviewResult,
} from "../core/sapRpcTypes";
import { AgentReviewCard, WorktreeActionErrorAlert } from "./AgentReviewCard";
import { PrPendingCard } from "./PrPendingCard";
import { isSapPrListUnsupportedError, matchesSapPrFilter } from "./usePendingSapPrs";
import { SapWorktreePane, resolveWorktreeApprovalsCount } from "./index";
import {
  AttachmentPicker,
  LAST_WORKTREE_PROFILE_STORAGE_KEY,
  attachWorktreeProfile,
  loadAttachmentProfiles,
  readLastWorktreeProfileId,
  resolveSelectedProfileId,
  writeLastWorktreeProfileId,
} from "./WorktreeAttachmentCard";
import { BatchApprovalCard, extractArchitectureDiagnostics } from "./BatchApprovalCard";
import { SapRightPanel } from "../shell/SapRightPanel";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { RollbackReview } from "./LocalRollbackView";
import { MrApprovalCard } from "./MrApprovalCard";
import { ObjectFooterCard } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import { PublishSafetyAlerts } from "./WorktreePublishWizard";
import {
  TransportDescriptionPreviewBlock,
  WorktreeApprovalsTab,
  applyWorktreeActionFailure,
  extractFailedPreflightMessage,
  handleOperationConfirmFailureOutcome,
  isSettledApprovalState,
  openWorkspaceApprovalDiff,
  resolveWorktreeActionErrorPlacement,
  runAgentReviewPrepareFlow,
  runAgentReviewReconcileFlow,
  type WorktreeActionErrorState,
} from "./WorktreeApprovalsTab";
import {
  OVERFLOW_TOLERANCE_PX,
  hasClampedOverflow,
  measureClampedOverflow,
} from "./useClampedOverflow";
import {
  PublicationsHistorySection,
  buildFallbackPublicationsHistory,
  isPublicationsHistoryUnsupportedError,
  normalizePublicationsHistoryResult,
  resolvePublicationEntryStatusMeta,
  resolvePublicationStepStatusMeta,
} from "./PublicationsHistorySection";
import {
  STMS_CACHE_TTL_MS,
  TransportStmsBadge,
  clearStmsImportHistoryCache,
  getCachedStmsImportHistory,
  isStmsTrackableTransport,
  isStmsUnsupportedError,
  resolveStmsRcTone,
  resolveStmsSystemTone,
} from "./TransportStmsBadge";
import { WorktreeHeader } from "./WorktreeHeader";
import { fetchWorkspacePackageTree } from "./useWorktreeChanges";
import { WorktreeObjectsTab } from "./WorktreeObjectsTab";
import {
  WorktreeTransportsTab,
  ctsTaskStatusLabel,
  ctsTaskTypeLabel,
  evaluateOwnOpenTaskState,
  isTransportNumberQuery,
  parseE070TransportTasks,
} from "./WorktreeTransportsTab";
import {
  LOCAL_UNBOUND_PACKAGE_LABEL,
  buildUnifiedObjectTree,
  collapseAllObjectsTree,
  countUnifiedObjects,
  createEmptyObjectsTreeExpansion,
  expandAllObjectsTree,
  filterUnifiedObjectTree,
  inferSapObjectFromPath,
  isObjectFilesExpanded,
  isPackageGroupOpen,
  toggleObjectFilesExpansion,
  togglePackageGroupExpansion,
} from "./unifiedObjectsModel";
import { attachMountRef, shouldAutoRecoverWorktreeTab } from "./useWorktreeChanges";
import { extractTransportDescriptionChange } from "./worktreeHelpers";
import {
  argsFileMissing,
  attachmentProfileOptions,
  attachParams,
  batchPipelineStages,
  batchRecovery,
  buildPackageTreeFromWorkspacePackages,
  classifyWorktreeActionError,
  collisionEntries,
  formatResultLabel,
  isUncertainFailure,
  isUncertainState,
  mergeChangeCatalogue,
  mergeSummary,
  objectChangeGlyph,
  operationConfirmGate,
  publishGate,
  rollbackGate,
  selectedChangesOf,
  extractBlockerRef,
  formatBlockerBannerMessage,
  formatUncertainFailureMessage,
  resolvePlanWorkspaceId,
  resolveReconcileTarget,
  syntheticPlanFromBlocker,
  type BlockerRef,
} from "./worktreeHelpers";

const devProfile: TargetProfile = { client: "100", label: "DEV", system: "erp-dev-100" };

function step(index: number, state: BatchStep["state"]): BatchStep {
  return {
    index,
    name: "sap_write_source",
    state,
    target: { name: `ZCL_A${index}`, type: "CLAS" },
    transport: "DEVK900123",
    syntaxMode: "verified_at_preflight",
  };
}

function batchPlan(patch: Partial<Plan> = {}): Plan {
  return {
    id: "plan-batch",
    kind: "batch",
    name: "sap_write_source",
    preview: {},
    state: "partial_stopped",
    steps: [step(0, "confirmed"), step(1, "unattempted"), step(2, "unattempted")],
    failedStepIndex: 1,
    canPrepareRemaining: true,
    diffStats: { added: 2, deleted: 1 },
    ...patch,
  };
}

describe("SAP worktree attachment flow", () => {
  const profiles: readonly AvailableProfile[] = [
    {
      baseUrl: "https://gw-one.example",
      client: "100",
      id: "one",
      label: "",
      system: "ERP",
    },
    {
      baseUrl: "https://gw-two.example",
      client: "100",
      id: "two",
      label: "",
      system: "ERP",
    },
    {
      client: "200",
      id: "unverified",
      label: "Песочница",
      system: "QA9",
      verification: "unverified",
    },
  ];

  it("disambiguates duplicate system and client routes by gateway host", () => {
    const options = attachmentProfileOptions(profiles);
    expect(options).toHaveLength(3);
    const first = options[0];
    const second = options[1];
    expect(first?.label).toContain("ERP");
    expect(first?.label).not.toContain("/100");
    expect(first?.label).toContain("gw-one.example");
    expect(second?.label).toContain("gw-two.example");
    expect(first?.label).not.toBe(second?.label);
    expect(options[2]?.label).toContain("Требуется проверка");
    expect(options[2]?.unverified).toBe(true);
  });

  it("sends the expected route only for profiles bound to an explicit gateway", () => {
    const explicit = profiles[0];
    const local = profiles[2];
    expect(explicit && attachParams("ws-1", explicit)).toEqual({
      expectedRoute: {
        baseUrl: "https://gw-one.example",
        client: "100",
        system: "ERP",
      },
      profileId: "one",
      workspaceId: "ws-1",
    });
    expect(local && attachParams("ws-1", local)).toEqual({
      profileId: "unverified",
      workspaceId: "ws-1",
    });
  });

  it("blocks binding an unverified profile and offers the verify shortcut", () => {
    const html = renderToStaticMarkup(
      <AttachmentPicker
        branch="feat/x"
        disabled={false}
        error=""
        name="worktree-one"
        onAttach={() => {}}
        onCreateProfile={() => {}}
        onOpenSettings={() => {}}
        onQueryChange={() => {}}
        onRefresh={() => {}}
        onSelect={() => {}}
        onVerify={() => {}}
        profiles={[profiles[2] ?? profiles[0]!]}
        query=""
        selectedProfileId="unverified"
      />,
    );
    expect(html).toContain("Проверить профиль");
    expect(html).toContain("Требуется проверка");
    const attachButton = html.match(/<button[^>]*>Привязать<\/button>/);
    expect(attachButton?.[0]).toContain('disabled=""');
    expect(html).toContain("worktree-one");
    expect(html).toContain("feat/x");
  });

  it("reads raw AvailableProfile[] from sap.attachmentOptions and flat Workspace from sap.attach", async () => {
    const calls: { method: string; params: unknown }[] = [];
    const expectedWorkspace: Workspace = {
      workspaceId: "ws-1",
      profile: { id: "one", label: "ERP/100", system: "ERP", client: "100" },
      transports: [],
    };
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.attachmentOptions") return profiles;
        if (method === "sap.attach") return expectedWorkspace;
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };

    const loaded = await loadAttachmentProfiles(client, "ws-1");
    expect(loaded).toEqual(profiles);
    expect(resolveSelectedProfileId(loaded, "")).toBe("");
    expect(resolveSelectedProfileId(loaded, "two")).toBe("two");
    expect(resolveSelectedProfileId([profiles[0]!], "")).toBe("one");

    const goWrappedClient: SapApiClient = {
      ...client,
      request: (async (method: string) => {
        if (method === "sap.attachmentOptions") {
          return { workspaceId: "ws-1", profiles };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };
    expect(await loadAttachmentProfiles(goWrappedClient, "ws-1")).toEqual(profiles);

    const attached = await attachWorktreeProfile(client, "ws-1", profiles[0]!);
    expect(attached).toEqual(expectedWorkspace);
    expect(calls).toEqual([
      { method: "sap.attachmentOptions", params: { workspaceId: "ws-1" } },
      {
        method: "sap.attach",
        params: {
          workspaceId: "ws-1",
          profileId: "one",
          expectedRoute: { baseUrl: "https://gw-one.example", client: "100", system: "ERP" },
        },
      },
    ]);
  });
});

describe("Collision Radar", () => {
  const collisions: readonly Collision[] = [
    {
      methods: ["RUN", "SAVE"],
      objectName: "ZCL_A",
      objectType: "CLAS",
      paths: ["src/zcl_a.clas.abap"],
      siblingBranch: "feat/other",
      siblingName: "feature-other",
      siblingWorkspaceId: "ws-2",
    },
  ];

  it("renders a structured warning card with object badge, methods, branch chip, and optional thread link", () => {
    const htmlWithoutLink = renderToStaticMarkup(<CollisionRadarBanner collisions={collisions} />);
    expect(htmlWithoutLink).toContain('data-slot="sap-collision-radar"');
    expect(htmlWithoutLink).toContain("Пересечение с другой веткой");
    expect(htmlWithoutLink).toContain("CLAS");
    expect(htmlWithoutLink).toContain("ZCL_A");
    expect(htmlWithoutLink).toContain("RUN, SAVE");
    expect(htmlWithoutLink).toContain('data-slot="sap-collision-branch-chip"');
    expect(htmlWithoutLink).toContain("feat/other");
    expect(htmlWithoutLink).not.toContain('data-slot="sap-collision-open-thread"');

    const htmlWithLink = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={collisions}
        onOpenThread={() => {}}
        onWarnAgent={() => true}
        resolveCollisionThread={() => ({
          threadId: "thread-other",
          title: "LT-4835 · Другой тред",
        })}
      />,
    );
    expect(htmlWithLink).toContain('data-slot="sap-collision-open-thread"');
    expect(htmlWithLink).toContain("Открыть тред");
    expect(htmlWithLink).toContain('data-slot="sap-collision-warn-agent"');
    expect(htmlWithLink).toContain("Предупредить агента");
    expect(htmlWithLink).not.toContain("border-l-2");
    expect(htmlWithLink).not.toContain("border-l-3");
    expect(htmlWithLink).not.toContain("border-l-4");
    expect(htmlWithLink).not.toContain("Авто-сообщать агенту в чат");

    const htmlWithMultiple = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[
          ...collisions,
          {
            objectName: "ZIF_B",
            objectType: "INTF",
            paths: ["src/zif_b.intf.abap"],
            siblingBranch: null,
            siblingName: "wt-b",
            siblingWorkspaceId: "ws-3",
          },
        ]}
        onOpenThread={() => {}}
        resolveCollisionThread={() => null}
      />,
    );
    expect(htmlWithMultiple).toContain(">2<");
    expect(htmlWithMultiple).toContain("wt-b");
    expect(htmlWithMultiple).not.toContain('data-slot="sap-collision-open-thread"');
  });

  it("stays empty when the radar has no collisions", () => {
    expect(collisionEntries([])).toEqual([]);
    expect(renderToStaticMarkup(<CollisionRadarBanner collisions={[]} />)).toBe("");
  });

  it("renders error ownership banner before warning banner for mixed collisions", () => {
    const html = renderToStaticMarkup(
      <CollisionRadarBanner
        collisions={[
          ...collisions,
          {
            objectType: "CLAS",
            objectName: "ZCL_LOCKED",
            objectKey: "CLASS:ZCL_LOCKED",
            paths: ["src/zcl_locked.clas.abap"],
            siblingWorkspaceId: "ws-owner",
            siblingName: "Расчёт НДС",
            siblingBranch: "feat/vat",
            severity: "error",
            ownerThreadId: "thread-owner",
            ownerName: "Расчёт НДС",
            ownerBatchId: "batch-7",
          },
        ]}
        environment="DEV"
        onOpenThread={() => {}}
      />,
    );
    const errorIdx = html.indexOf('data-slot="sap-collision-radar-error"');
    const warningIdx = html.indexOf("Пересечение с другой веткой");
    expect(errorIdx).toBeGreaterThan(-1);
    expect(warningIdx).toBeGreaterThan(errorIdx);
    expect(html).toContain('data-slot="sap-collision-agent-notified"');
    expect(html).toContain("Агент уведомлён");
    expect(html).not.toContain("Zero Human Proxying");
    expect(html).toContain('data-slot="sap-collision-toggle"');
    expect(html).toContain('data-slot="sap-collision-dismiss"');
    expect(html).not.toMatch(/border-l-[234]/);
  });
});

describe("ADR-0003 confirmation gating", () => {
  const proof = { canApprove: true, reviewDigest: "a".repeat(64), token: "token-1" };

  it("requires an opened diff and a comparison token before publishing", () => {
    expect(publishGate(null, false, false).canSubmit).toBe(false);
    expect(publishGate(proof, false, false).canSubmit).toBe(false);
    expect(publishGate(proof, false, false).reason).toContain("Diff SAP");
    expect(publishGate(proof, true, false).canSubmit).toBe(true);
    expect(publishGate(proof, true, true).canSubmit).toBe(false);
  });

  it("refuses to confirm an operation plan without a diff proof", () => {
    const pending = batchPlan({
      canPrepareRemaining: false,
      failedStepIndex: null,
      state: "pending",
    });
    expect(operationConfirmGate(pending, null).canConfirm).toBe(false);
    expect(operationConfirmGate(pending, proof).canConfirm).toBe(true);
    expect(operationConfirmGate(batchPlan({ state: "confirmed" }), proof).canConfirm).toBe(false);
  });

  it("renders always-visible Diff and disabled Опубликовать в SAP until proof exists", () => {
    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onStartReject={() => {}}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        plan={batchPlan({ canPrepareRemaining: false, failedStepIndex: null, state: "pending" })}
        profile={devProfile}
        proof={null}
      />,
    );
    expect(html).toContain(">Diff<");
    expect(html).toContain("Опубликовать в SAP");
    expect(html).toMatch(/disabled=""[^>]*>.*Опубликовать в SAP/);
    expect(html).not.toContain("Откройте Diff SAP");
    expect(html).not.toContain("Состав (");

    const withProofHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onStartReject={() => {}}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        plan={batchPlan({ canPrepareRemaining: false, failedStepIndex: null, state: "pending" })}
        profile={devProfile}
        proof={proof}
      />,
    );
    expect(withProofHtml).toContain("Опубликовать в SAP");
    expect(withProofHtml).not.toMatch(/disabled=""[^>]*>.*Опубликовать в SAP/);
    expect(withProofHtml).toContain(">Diff<");
  });

  it("keeps generic MR cards readable for agent proposals", () => {
    const html = renderToStaticMarkup(
      <MrApprovalCard
        actions={<span>Подтвердить</span>}
        description="Агент предлагает изменить метод RUN."
        meta={[{ label: "Класс", value: "ZCL_A" }]}
        title="Предложение агента"
      />,
    );
    expect(html).toContain("Предложение агента");
    expect(html).toContain("ZCL_A");
  });
});

describe("batch partial_stopped recovery", () => {
  it("counts the remaining steps after the failed one", () => {
    const recovery = batchRecovery(batchPlan());
    expect(recovery.failed?.index).toBe(1);
    expect(recovery.remaining).toBe(2);
    expect(recovery.canPrepareRemaining).toBe(true);
    expect(batchRecovery(batchPlan({ canPrepareRemaining: false })).canPrepareRemaining).toBe(
      false,
    );
  });

  it("renders the partial-resume action with the remaining count", () => {
    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onStartReject={() => {}}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        plan={batchPlan()}
        profile={devProfile}
        proof={null}
      />,
    );
    expect(html).toContain("Повторить с упавшего шага (2)");
    expect(html).toContain("Шаг 2");
  });

  it("renders the full multi-stage batch pipeline with step-1 transport creation and hides $NEW_TRANSPORT", () => {
    const comprehensivePlan = batchPlan({
      name: "sap_publish_batch",
      state: "pending",
      failedStepIndex: null,
      canPrepareRemaining: false,
      deferredTransport: true,
      transportPending: true,
      summary: {
        title: "Новая таблица и класс с тестами",
        transports: ["$NEW_TRANSPORT"],
      },
      steps: [
        {
          index: 0,
          name: "sap_create_transport",
          state: "pending",
          tier: 0,
          subTier: "0a",
          tierLabel: "Транспортный запрос",
          target: { type: "TRKORR", name: "$NEW_TRANSPORT" },
          transport: null,
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_write_ddic",
          state: "pending",
          tier: 3,
          subTier: "3b",
          tierLabel: "DDIC Таблица",
          target: { type: "TABL", name: "ZTEST_ORDER" },
          transport: "$NEW_TRANSPORT",
          deferredTransport: true,
          transportPending: true,
          syntaxMode: "backend_post_write",
        },
        {
          index: 2,
          name: "sap_write_source",
          state: "pending",
          tier: 6,
          subTier: "6",
          tierLabel: "Класс",
          target: { type: "CLAS", name: "ZCL_ORDER" },
          transport: "$NEW_TRANSPORT",
          deferredTransport: true,
          transportPending: true,
          dependsOn: ["TABL:ZTEST_ORDER"],
          syntaxMode: "deferred_upstream",
        },
        {
          index: 3,
          name: "sap_write_class_part",
          state: "pending",
          tier: 6,
          subTier: "6c",
          tierLabel: "Часть пула класса",
          target: { type: "CLAS", name: "ZCL_ORDER" },
          transport: "$NEW_TRANSPORT",
          deferredTransport: true,
          transportPending: true,
          dependsOn: ["CLAS:ZCL_ORDER"],
          syntaxMode: "deferred_upstream",
        },
        {
          index: 4,
          name: "sap_activate",
          state: "pending",
          tier: 8,
          subTier: "8",
          tierLabel: "Активация",
          target: { type: "FUNC", name: "Z_ORDER_SAVE" },
          transport: "$NEW_TRANSPORT",
          deferredTransport: true,
          transportPending: true,
          syntaxMode: "verified_at_preflight",
        },
      ],
    });

    const stages = batchPipelineStages(comprehensivePlan);
    expect(stages.map((stage) => [stage.id, stage.label, stage.count])).toEqual([
      ["transport", "Шаг 1: Запрос (+ задача)", 1],
      ["packages_ddic", "Пакеты / DDIC", 1],
      ["code", "Классы / части / ФМ", 2],
      ["activation", "Активация", 1],
    ]);
    expect(batchTransport(comprehensivePlan)).toBeUndefined();
    expect(batchStepStatus(comprehensivePlan.steps![1]!, comprehensivePlan.steps!)).toBe(
      "Ждёт TRKORR",
    );

    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onOpenTransport={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={comprehensivePlan}
        profile={devProfile}
        proof={null}
      />,
    );

    expect(html).not.toContain('data-slot="sap-batch-pipeline"');
    expect(html).not.toContain("ZCL_ORDER_PROCESSOR");
    expect(html).not.toContain("Z_ORDER_SAVE");
    expect(html).not.toContain("$NEW_TRANSPORT");
    expect(html).not.toContain("Состав (");
    expect(html).not.toContain('data-slot="sap-batch-steps-section"');
    expect(html).not.toContain('data-slot="sap-batch-steps-trigger"');
    expect(html).not.toContain('data-slot="sap-batch-deferred-steps"');
    expect(html).not.toContain('data-slot="sap-batch-step-card"');
    expect(html).not.toContain('aria-label="Шаги пакета"');
    expect(html).not.toContain("Шаги (5)");
  });

  it("displays created TRKORR and task after step 1 and offers partial resume without recreating transport", () => {
    const stoppedPlan = batchPlan({
      name: "sap_publish_batch",
      state: "partial_stopped",
      failedStepIndex: 2,
      canPrepareRemaining: true,
      createdTransport: "DEVK900555",
      createdTask: "DEVK900556",
      deferredTransport: true,
      transportPending: false,
      summary: {
        title: "Пакетное развёртывание",
        transports: [],
      },
      steps: [
        {
          index: 0,
          name: "sap_create_transport",
          state: "confirmed",
          tier: 0,
          subTier: "0a",
          tierLabel: "Транспортный запрос",
          target: { type: "TRKORR", name: "DEVK900555" },
          transport: "DEVK900555",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_write_ddic",
          state: "confirmed",
          tier: 3,
          subTier: "3b",
          tierLabel: "DDIC Таблица",
          target: { type: "TABL", name: "ZTEST_ORDER" },
          transport: "DEVK900555",
          deferredTransport: true,
          transportPending: false,
          resolvedTransport: "DEVK900555",
          syntaxMode: "backend_post_write",
        },
        {
          index: 2,
          name: "sap_write_source",
          state: "failed_preflight",
          tier: 6,
          subTier: "6",
          tierLabel: "Класс",
          target: { type: "CLAS", name: "ZCL_ORDER" },
          transport: "DEVK900555",
          deferredTransport: true,
          transportPending: false,
          resolvedTransport: "DEVK900555",
          syntaxMode: "deferred_upstream",
          error: { message: "Объект заблокирован другим пользователем." },
        },
        {
          index: 3,
          name: "sap_activate",
          state: "unattempted",
          tier: 8,
          subTier: "8",
          tierLabel: "Активация",
          target: { type: "CLAS", name: "ZCL_ORDER" },
          transport: "DEVK900555",
          deferredTransport: true,
          transportPending: false,
          resolvedTransport: "DEVK900555",
          syntaxMode: "verified_at_preflight",
        },
      ],
    });

    const recovery = batchRecovery(stoppedPlan);
    expect(recovery.createdTransport).toBe("DEVK900555");
    expect(recovery.createdTask).toBe("DEVK900556");
    expect(recovery.reusesCreatedTransport).toBe(true);
    expect(recovery.remaining).toBe(2);
    expect(batchTransport(stoppedPlan)).toBe("DEVK900555");

    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onOpenTransport={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={stoppedPlan}
        profile={devProfile}
        proof={null}
      />,
    );

    expect(html).toContain("DEVK900555");
    expect(html).toContain("DEVK900556");
    expect(html).toContain("Объект заблокирован другим пользователем.");
    expect(html).toContain("без пересоздания запроса");
    expect(html).toContain("Повторить с упавшего шага (2)");
    expect(html).not.toContain('data-slot="sap-batch-pipeline"');
  });
});

describe("local rollback confirmation", () => {
  const preview: SapRollbackPreviewResult = {
    files: [
      { path: "src/zcl_a.clas.abap", action: "restore" },
      { path: "src/zcl_b.clas.abap", action: "remove" },
    ],
    id: "rollback-preview-1",
  };

  it("requires a preview id and at least one file", () => {
    expect(rollbackGate(null).canApply).toBe(false);
    expect(rollbackGate({ files: [], id: "p1" }).canApply).toBe(false);
    expect(rollbackGate({ files: preview.files, id: "" }).canApply).toBe(false);
    expect(rollbackGate(preview)).toEqual({ canApply: true, count: 2, reason: "" });
  });

  it("lists preview paths before the destructive apply", () => {
    const html = renderToStaticMarkup(
      <RollbackReview offset={0} onOffset={() => {}} preview={preview} />,
    );
    expect(html).toContain("src/zcl_a.clas.abap");
    expect(html).toContain("src/zcl_b.clas.abap");
    expect(html).toContain("Восстановить из HEAD");
  });
});

describe("uncertain SAP write outcomes (ADR-0003)", () => {
  it("treats a non-deterministic SapRpcError as an uncertain outcome", () => {
    const lostSocket = new SapRpcError({
      deterministicRejection: false,
      httpStatus: 0,
      message: "Соединение прервано.",
    });
    const rejectedBeforeDispatch = new SapRpcError({
      deterministicRejection: true,
      httpStatus: 422,
      message: "Некорректные параметры.",
    });
    expect(isUncertainFailure(lostSocket)).toBe(true);
    expect(isUncertainFailure(rejectedBeforeDispatch)).toBe(false);
    expect(isUncertainState("unknown")).toBe(true);
    expect(isUncertainState("partial_stopped")).toBe(true);
    expect(isUncertainState("pending")).toBe(false);
  });

  it("locks submit when the proof was cleared after an uncertain result", () => {
    expect(publishGate(null, false, false).canSubmit).toBe(false);
    expect(publishGate(null, true, false).canSubmit).toBe(false);
  });
});

describe("incomplete diff provenance", () => {
  const token = { canApprove: false, reviewDigest: "b".repeat(64), token: "token-2" };

  it("blocks publish and confirm when canApprove is false", () => {
    const publish = publishGate(token, true, false);
    expect(publish.canSubmit).toBe(false);
    expect(publish.reason).toContain("Сравнение неполное");
    const pending = batchPlan({
      canPrepareRemaining: false,
      failedStepIndex: null,
      state: "pending",
    });
    const confirm = operationConfirmGate(pending, token);
    expect(confirm.canConfirm).toBe(false);
    expect(confirm.reason).toContain("Сравнение неполное");
  });
});

describe("orphaned cross-worktree plans", () => {
  it("blocks confirm and shows the unverified-gateway notice", () => {
    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        orphaned
        plan={batchPlan({ canPrepareRemaining: false, failedStepIndex: null, state: "pending" })}
        profile={devProfile}
        proof={null}
        routeProven={false}
      />,
    );
    expect(html).toContain("Исходное worktree удалено");
    expect(html).toContain("Выберите исходный профиль SAP для подтверждения шлюза.");
    expect(html).not.toContain(">Подтвердить<");
    expect(html).not.toContain(">Diff<");
  });
});

describe("agent review transport selector", () => {
  it("keeps the transport picker visible while no transport is chosen", () => {
    const html = renderToStaticMarkup(
      <AgentReviewCard
        canSubmit={false}
        chosenTransport=""
        onCancelReject={() => {}}
        onChooseTransport={() => {}}
        onDismiss={() => {}}
        onOpenDiff={() => {}}
        onPrepare={() => {}}
        onReconcile={() => {}}
        onSubmit={() => {}}
        pending={false}
        prepared={false}
        profile={devProfile}
        reason=""
        rejecting={false}
        review={{
          description: "Изменить метод RUN.",
          id: "review-1",
          kind: "review",
          state: "pending",
          title: "Метод RUN",
          transport: null,
        }}
        transports={[
          {
            number: "DEVK900123",
            status: "D",
            text: "SAP ADE task",
            objects: [],
            offset: 0,
            total: 0,
            pageSize: 50,
          },
          {
            number: "DEVK900124",
            status: "D",
            text: "Second",
            objects: [],
            offset: 0,
            total: 0,
            pageSize: 50,
          },
        ]}
      />,
    );
    expect(html).toContain("DEVK900123");
    expect(html).toContain("Выберите запрос для предложения агента.");
  });
});

describe("profile search filtering", () => {
  it("filters the profile catalog by query while keeping the selection visible", () => {
    const many: AvailableProfile[] = Array.from({ length: 10 }, (_, index) => ({
      client: "100",
      id: `profile-${index}`,
      label: `ZCL_${index}`,
      system: `SYS${index}`,
    }));
    many[0] = {
      client: "100",
      id: "selected-profile",
      label: "ZCL_TARGET",
      system: "SYS_TARGET",
    };
    const filtered = renderToStaticMarkup(
      <AttachmentPicker
        branch="feat/x"
        disabled={false}
        error=""
        name="worktree"
        onAttach={() => {}}
        onCreateProfile={() => {}}
        onOpenSettings={() => {}}
        onQueryChange={() => {}}
        onRefresh={() => {}}
        onSelect={() => {}}
        onVerify={() => {}}
        profiles={many}
        query="TARGET"
        selectedProfileId="selected-profile"
      />,
    );
    expect(filtered).toContain("ZCL_TARGET");
    expect(filtered).not.toContain("ZCL_9");
  });
});

describe("rollback pagination", () => {
  it("slices by page offset instead of a page index", () => {
    const files = Array.from({ length: 120 }, (_, index) => ({
      path: `src/file_${index}.clas.abap`,
      action: "restore" as const,
    }));
    const html = renderToStaticMarkup(
      <RollbackReview offset={50} onOffset={() => {}} preview={{ files, id: "p1" }} />,
    );
    expect(html).toContain("src/file_50.clas.abap");
    expect(html).not.toContain("src/file_49.clas.abap");
    expect(html).toContain("2 / 3");
  });
});

describe("A -> B -> A workspace isolation", () => {
  it("keys the worktree content by workspace id so local state remounts", () => {
    const nav = {
      insertChatReference() {},
      openDiff() {},
      openHistory() {},
      openInspector() {},
      openLocalFile() {},
      openObjectDefinition() {},
      openOperations() {},
      openRepository() {},
      openSettings() {},
      openTable() {},
      openWorktreeTab() {},
      requestMaximize() {},
      async refreshShellMetrics() {},
    };
    const element = SapWorktreePane({
      activeTab: "objects",
      attachable: null,
      client: { request: async () => ({}) } as unknown as SapApiClient,
      nav,
      objectFilter: "",
      visible: true,
      workspace: null,
      workspaceId: "ws-A",
    });
    expect(element.key).toBe("ws-A");
  });
});

describe("publish safety alerts", () => {
  it("shows PRD, destructive and SAP warnings before confirmation", () => {
    const html = renderToStaticMarkup(
      <PublishSafetyAlerts
        plan={batchPlan({ destructiveWarning: "Столбцы ZFIELD будут удалены." })}
        preview={{ warnings: ["SAP предупреждает"] }}
        profile={{ client: "300", label: "PRD", system: "erp-prd-300" }}
      />,
    );
    expect(html).toContain("Маршрут PRD");
    expect(html).toContain("Столбцы ZFIELD будут удалены.");
    expect(html).toContain("SAP предупреждает");
  });
});

describe("two-step destructive confirmation", () => {
  it("opens confirmation on the first reject click instead of dismissing immediately", () => {
    let started = 0;
    let confirmed = 0;
    const card = BatchApprovalCard({
      busy: false,
      checked: false,
      inspection: null,
      onCheckedChange: () => {},
      onCloseBatch: () => {},
      onConfirm: () => {
        confirmed += 1;
      },
      onDiff: () => {},
      onInspect: () => {},
      onPrepareRemaining: () => {},
      onResolve: () => {},
      onStartReject: () => {
        started += 1;
      },
      plan: batchPlan({ canPrepareRemaining: false, failedStepIndex: null, state: "pending" }),
      profile: devProfile,
      proof: null,
    });
    const buttons: ReactElement<{ children?: ReactNode; onClick?: () => void }>[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node && typeof node === "object" && "props" in node) {
        const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
        if (typeof element.props?.onClick === "function") buttons.push(element);
        walk(element.props?.children);
      }
    };
    walk(card);
    const reject = buttons.find((button) => button.props.children === "Отклонить");
    expect(reject).toBeDefined();
    reject?.props.onClick?.();
    expect(started).toBe(1);
    expect(confirmed).toBe(0);
  });
});

describe("local change catalogue", () => {
  it("resolves selected files from pages that are no longer loaded", () => {
    const first: SapLocalFileChange = {
      added: 1,
      baseSha: null,
      baseTransport: null,
      canPrepare: true,
      deleted: 0,
      label: "src/a.clas.abap",
      object: "CLAS:ZCL_A",
      path: "src/a.clas.abap",
      side: "working",
      staged: false,
      status: "added",
      unstaged: true,
    };
    const second: SapLocalFileChange = {
      added: 2,
      baseSha: null,
      baseTransport: null,
      canPrepare: true,
      deleted: 1,
      label: "src/b.clas.abap",
      object: "CLAS:ZCL_B",
      path: "src/b.clas.abap",
      side: "working",
      staged: false,
      status: "modified",
      unstaged: true,
    };
    const catalogue = mergeChangeCatalogue({}, [first]);
    const merged = mergeChangeCatalogue(catalogue, [second]);
    const resolved = selectedChangesOf(merged, [
      "src/a.clas.abap",
      "src/b.clas.abap",
      "src/missing",
    ]);
    expect(resolved.map((change) => change.path)).toEqual(["src/a.clas.abap", "src/b.clas.abap"]);
  });

  it("requires an arguments file only when the plan asks for one", () => {
    expect(argsFileMissing(batchPlan({ recoveryArgsFileRequired: true }), " ")).toBe(true);
    expect(argsFileMissing(batchPlan({ recoveryArgsFileRequired: true }), "hint/args.json")).toBe(
      false,
    );
    expect(argsFileMissing(batchPlan(), "")).toBe(false);
  });
});

describe("round-2 regressions", () => {
  it("does not classify a confirmed state as uncertain", () => {
    expect(isUncertainState("confirmed")).toBe(false);
    expect(isUncertainState("unknown")).toBe(true);
    expect(isUncertainState("partial_stopped")).toBe(true);
  });

  it("offers the SE37 draft action for FUNCTION and FUNC objects", () => {
    for (const type of ["FUNCTION", "FUNC"]) {
      const html = renderToStaticMarkup(
        <ObjectFooterCard
          busy={false}
          object={{ comparable: true, name: "Z_FM_TEST", type }}
          onCheckout={() => {}}
          onCompare={() => {}}
          onDefinition={() => {}}
          onHistory={() => {}}
          onInspector={() => {}}
          onLocalChanges={() => {}}
          onOpenLocalDiff={() => {}}
          onOpenSource={() => {}}
          onSelectTransport={() => {}}
          onTable={() => {}}
          selectedTransport=""
          transports={[]}
        />,
      );
      expect(html).toContain("Черновик SE37");
      expect(html).not.toContain("Определение");
    }
  });

  it("shows Определение only for DDIC/MSAG objects and Обзор класса for CLAS", () => {
    const commonProps = {
      busy: false,
      onCheckout: () => {},
      onCompare: () => {},
      onDefinition: () => {},
      onHistory: () => {},
      onInspector: () => {},
      onLocalChanges: () => {},
      onOpenLocalDiff: () => {},
      onOpenSource: () => {},
      onSelectTransport: () => {},
      onTable: () => {},
      selectedTransport: "",
      transports: [],
    };
    const classHtml = renderToStaticMarkup(
      <ObjectFooterCard
        {...commonProps}
        object={{ comparable: true, name: "ZCL_ORDER", type: "CLAS" }}
      />,
    );
    expect(classHtml).toContain("Обзор класса");
    expect(classHtml).not.toContain("Определение");

    const dtelHtml = renderToStaticMarkup(
      <ObjectFooterCard {...commonProps} object={{ name: "ZORDER_ID", type: "DTEL" }} />,
    );
    expect(dtelHtml).toContain("Определение");
    expect(dtelHtml).not.toContain("Обзор класса");
  });

  it("renders live sap.operations.progress percentage and running step state in BatchApprovalCard", () => {
    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={true}
        checked={false}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={batchPlan({
          state: "pending",
          steps: [step(0, "pending"), step(1, "pending"), step(2, "pending")],
        })}
        profile={devProfile}
        progress={{
          topic: "sap.operations.progress",
          workspaceId: "ws-1",
          planId: "plan-batch",
          kind: "batch",
          phase: "step_running",
          state: "submitting",
          stepIndex: 1,
          totalSteps: 3,
          objectType: "CLAS",
          objectName: "ZCL_A1",
          stepStates: ["confirmed", "running", "pending"],
          pct: 52,
        }}
        proof={null}
        submitting={true}
      />,
    );
    expect(html).toContain("Шаг 2 из 3 · CLAS ZCL_A1");
    expect(html).toContain("52%");
    expect(html).toContain("Выполняется");
    expect(html).toContain('data-slot="sap-card-progress-overlay"');
    expect(html).toContain("2 / 3");
  });

  it("renders SapCardProgressOverlay over batch body during preflight checking without shifting footer", () => {
    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={true}
        checked={false}
        checking={true}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={batchPlan({
          state: "pending",
          steps: [step(0, "pending"), step(1, "pending"), step(2, "pending"), step(3, "pending")],
        })}
        profile={devProfile}
        progress={{
          topic: "sap.operations.progress",
          workspaceId: "ws-1",
          planId: "plan-batch",
          kind: "batch",
          phase: "step_running",
          state: "unknown",
          stepIndex: 1,
          totalSteps: 4,
          objectType: "TABL",
          objectName: "ZTAKT_ORD_HDR",
          stepStates: ["confirmed", "running", "pending", "pending"],
          pct: 50,
        }}
        proof={null}
      />,
    );
    expect(html).toContain('data-slot="sap-card-progress-overlay"');
    expect(html).toContain('data-slot="sap-batch-preflight-status"');
    expect(html).toContain("Preflight");
    expect(html).toContain("Проверка зависимостей 2/4...");
    expect(html).toContain("2 / 4");
    expect(html).toContain("Подготовка diff и проверка зависимостей");
    expect(html).toContain("50%");
    expect(html).toContain("opacity-45");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders SapCardProgressOverlay on AgentReviewCard while checking", () => {
    const html = renderToStaticMarkup(
      <AgentReviewCard
        canSubmit={false}
        checking={true}
        chosenTransport="DEVK900123"
        onCancelReject={() => {}}
        onChooseTransport={() => {}}
        onDismiss={() => {}}
        onOpenDiff={() => {}}
        onPrepare={() => {}}
        onReconcile={() => {}}
        onSubmit={() => {}}
        pending={true}
        prepared={false}
        profile={devProfile}
        reason=""
        rejecting={false}
        review={{
          description: "Изменить метод RUN.",
          id: "review-check-1",
          kind: "review",
          state: "pending",
          target: { name: "ZCL_ORDER_PROCESSOR", type: "CLAS" },
          title: "Метод RUN",
          transport: "DEVK900123",
        }}
        transports={[
          {
            number: "DEVK900123",
            status: "D",
            text: "SAP ADE task",
            objects: [],
            offset: 0,
            total: 0,
            pageSize: 50,
          },
        ]}
      />,
    );
    expect(html).toContain('data-slot="sap-card-progress-overlay"');
    expect(html).toContain("Проверка предложения агента...");
    expect(html).toContain("Подготовка diff и проверка в SAP");
    expect(html).not.toContain("Объект");
    expect(html).not.toContain("CLAS ZCL_ORDER_PROCESSOR");
    expect(html).toContain("opacity-45");
    expect(html).toContain("disabled");
  });

  it("maps core workspacePackages, objectChanges, merge, format, and object launcher contracts", async () => {
    const objectsByGroup = new Map([
      ["ZPKG", [{ type: "CLAS", name: "ZCL_ORDER", transports: ["DEVK900123"] }]],
    ]);
    const tree = buildPackageTreeFromWorkspacePackages(
      {
        total: 1,
        incomplete: false,
        hierarchyIncomplete: false,
        pageSize: 50,
        groupOffset: 0,
        groupTotal: 1,
        groups: [{ name: "ZPKG", total: 1 }],
        contents: null,
        version: 1,
        generation: 1,
        stale: [],
        failures: [],
        summaries: [],
      },
      objectsByGroup,
    );
    expect(tree).toHaveLength(1);
    expect(tree[0]?.children?.[0]).toMatchObject({
      type: "CLAS",
      name: "ZCL_ORDER",
      transport: "DEVK900123",
    });
    expect(objectChangeGlyph({ state: "uncommitted", kind: "added" })?.glyph).toBe("+");
    expect(objectChangeGlyph({ state: "uncommitted", kind: "deleted" })?.glyph).toBe("-");
    expect(objectChangeGlyph({ state: "committed", kind: "modified" })?.glyph).toBe("✓");
    expect(
      mergeSummary({ path: "src/a.clas.abap", status: "merged", conflicts: 0, message: "" }).tone,
    ).toBe("success");
    expect(
      mergeSummary({ path: "src/a.clas.abap", status: "conflicts", conflicts: 2, message: "" })
        .text,
    ).toContain("2");
    expect(
      formatResultLabel({
        write: true,
        indentSize: 2,
        keywordCase: "preserve",
        changedCount: 0,
        writtenCount: 0,
        files: [],
        diffTruncated: false,
      }),
    ).toBe("Формат не изменил файл.");
    expect(
      formatResultLabel({
        write: true,
        indentSize: 2,
        keywordCase: "preserve",
        changedCount: 2,
        writtenCount: 2,
        files: [],
        diffTruncated: false,
      }),
    ).toBe("Формат изменил файл.");

    const openedDiffs: DiffSnapshotPayload[] = [];
    const openedInspectors: InspectorViewDocument[] = [];
    const openedTables: TableViewDocument[] = [];
    const openedFiles: string[] = [];
    const metadata: DiffDocumentMetadata = {
      version: 1,
      files: [],
      warnings: [],
      reviewDigest: "d".repeat(64),
      token: "diff-tok-1",
      workspaceId: "ws-1",
    };
    const rawText = writeDiffDocument(metadata, "");
    const rpcCalls: { method: string; params: unknown }[] = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        rpcCalls.push({ method, params });
        if (method === "sap.openDiff") return { path: "/tmp/zcl.sapdiff" };
        if (method === "sap.local.objectDiff") return { path: "/tmp/local.sapdiff" };
        if (method === "sap.local.allDiff") return { path: "/tmp/all-local.sapdiff" };
        if (method === "sap.diff.readSnapshot") {
          return {
            rawText,
            contentBytes: rawText.length,
            contentDigest: "e".repeat(64),
            document: { ...metadata, rawText },
          };
        }
        if (method === "sap.openLocal") return { path: "src/zcl_order.clas.abap", opened: true };
        if (method === "sap.view.openTable") {
          return {
            viewId: "tbl-1",
            path: "/tmp/tbl-1.json",
            document: { table: "MARA", kind: "table", where: "MATNR = '1'" },
          };
        }
        if (method === "sap.view.openInspector") {
          return {
            viewId: "ins-1",
            path: "/tmp/ins-1.json",
            document: {
              kind: "fm",
              objectType: "FUNC",
              objectName: "Z_ORDER",
              fm: { active: { inactive: true }, lock: { locked: false } },
            },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };
    const launchers = createObjectLaunchers({
      client,
      nav: {
        openDiff: (doc) => openedDiffs.push(doc),
        openInspector: (doc) => openedInspectors.push(doc),
        openTable: (doc) => openedTables.push(doc),
        openHistory: () => {},
        openObjectDefinition: () => {},
        openWorktreeTab: () => {},
        openOperations: () => {},
        openRepository: () => {},
        openLocalFile: (path) => openedFiles.push(path),
        openSettings: () => {},
        insertChatReference: () => {},
        requestMaximize: () => {},
        refreshShellMetrics: () => Promise.resolve(),
      },
      workspaceId: "ws-1",
    });

    const signal = new AbortController().signal;
    const isCurrent = () => true;
    await launchers.compare({ type: "CLAS", name: "ZCL_ORDER" }, undefined, signal, isCurrent);
    await launchers.localDiff({ type: "CLAS", name: "ZCL_ORDER" }, signal, isCurrent);
    await launchers.allDiff(signal, isCurrent);
    await launchers.source({ type: "CLAS", name: "ZCL_ORDER" }, signal, isCurrent);
    await launchers.table({ type: "TABL", name: "MARA" }, "data", signal, isCurrent);
    await launchers.inspector({ type: "FUNC", name: "Z_ORDER" }, "fm", signal, isCurrent);
    await launchers.inspector({ type: "CLAS", name: "ZCL_ORDER" }, "unit", signal, isCurrent);

    expect(openedDiffs).toHaveLength(3);
    expect(openedDiffs[0]?.rawText).toBe(rawText);
    expect(openedDiffs[2]?.rawText).toBe(rawText);
    expect(rpcCalls.find((c) => c.method === "sap.local.allDiff")?.params).toEqual({
      workspaceId: "ws-1",
    });
    expect(openedFiles).toEqual(["src/zcl_order.clas.abap"]);
    expect(openedTables[0]).toMatchObject({ tableName: "MARA", where: "MATNR = '1'" });
    expect(openedInspectors[0]).toMatchObject({
      viewKind: "fm",
      diagnostics: { active: { inactive: true }, lock: { locked: false } },
    });
    expect(rpcCalls.find((c) => c.method === "sap.view.openTable")?.params).toEqual({
      workspaceId: "ws-1",
      name: "MARA",
      mode: "data",
    });
    expect(
      rpcCalls.filter((c) => c.method === "sap.view.openInspector").map((c) => c.params),
    ).toEqual([
      { workspaceId: "ws-1", kind: "fm", name: "Z_ORDER", objectType: "FUNC" },
      { workspaceId: "ws-1", kind: "unit", name: "ZCL_ORDER", objectType: "CLASS" },
    ]);
  });

  it("falls back from sap.openLocal to sap.repository.openSource and dispatches defaultOpen by object type", async () => {
    const calls: { method: string; params: unknown }[] = [];
    const openedFiles: string[] = [];
    const openedTables: TableViewDocument[] = [];
    const openedDefinitions: { type: string; name: string }[] = [];
    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.openLocal") {
          throw new Error("Локальные файлы объекта не найдены.");
        }
        if (method === "sap.repository.openSource") {
          return { path: ".sap-ade/cache/zcl_remote.clas.abap", opened: true };
        }
        if (method === "sap.view.openTable") {
          return {
            viewId: "tbl-2",
            path: "/tmp/tbl-2.json",
            document: { table: "VBAK", kind: "table" },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };
    const launchers = createObjectLaunchers({
      client,
      nav: {
        openDiff: () => {},
        openInspector: () => {},
        openTable: (doc) => openedTables.push(doc),
        openHistory: () => {},
        openObjectDefinition: (ref) => openedDefinitions.push(ref),
        openWorktreeTab: () => {},
        openOperations: () => {},
        openRepository: () => {},
        openLocalFile: (path) => openedFiles.push(path),
        openSettings: () => {},
        insertChatReference: () => {},
        requestMaximize: () => {},
        refreshShellMetrics: () => Promise.resolve(),
      },
      workspaceId: "ws-1",
    });

    const signal = new AbortController().signal;
    const isCurrent = () => true;
    await launchers.defaultOpen({ type: "CLAS", name: "ZCL_REMOTE" }, signal, isCurrent);
    await launchers.defaultOpen({ type: "TABL", name: "VBAK" }, signal, isCurrent);
    await launchers.defaultOpen({ type: "DTEL", name: "ZORDER_ID" }, signal, isCurrent);

    expect(calls.map((c) => c.method)).toEqual([
      "sap.openLocal",
      "sap.repository.openSource",
      "sap.view.openTable",
    ]);
    expect(openedFiles).toEqual([".sap-ade/cache/zcl_remote.clas.abap"]);
    expect(openedTables[0]).toMatchObject({ tableName: "VBAK" });
    expect(openedDefinitions).toEqual([{ type: "DTEL", name: "ZORDER_ID" }]);
  });

  it("renders WorktreeObjectsTab and WorktreeTransportsTab with SapObjectActionMenu and transport query detection", () => {
    expect(isTransportNumberQuery("DEVK900123")).toBe(true);
    expect(isTransportNumberQuery("S4DK900142")).toBe(true);
    expect(isTransportNumberQuery("order fix")).toBe(false);
    expect(isTransportNumberQuery("AB")).toBe(false);

    const nav = {
      insertChatReference() {},
      openDiff() {},
      openHistory() {},
      openInspector() {},
      openLocalFile() {},
      openObjectDefinition() {},
      openOperations() {},
      openRepository() {},
      openSettings() {},
      openTable() {},
      openWorktreeTab() {},
      requestMaximize() {},
      async refreshShellMetrics() {},
    };
    const client = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: async () => ({}),
    } as unknown as SapApiClient;
    const workspace: Workspace = {
      workspaceId: "ws-1",
      profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
      transports: ["DEVK900123"],
    };
    const data = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {},
      packageFailures: [],
      packageTransport: { ZPKG: "DEVK900123" },
      packages: [
        {
          name: "ZPKG",
          type: "DEVC",
          children: [{ name: "ZCL_ORDER", type: "CLAS" }],
        },
      ],
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: [
        {
          number: "DEVK900123",
          status: "D" as const,
          text: "Order feature",
          objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
          offset: 0,
          total: 1,
          pageSize: 30,
        },
      ],
      transportsError: "",
    };

    const objectsHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={data}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(objectsHtml).toContain("ZPKG");
    expect(objectsHtml).not.toContain("Дата базы");

    const transportsHtml = renderToStaticMarkup(
      <WorktreeTransportsTab
        client={client}
        data={data}
        filter="DEVK900123"
        nav={nav}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(transportsHtml).toContain("DEVK900123");
    expect(transportsHtml).toContain("ZCL_ORDER");
    expect(transportsHtml).toContain('data-slot="sap-object-action-menu-trigger"');
  });
});

describe("approval diff opening lifecycle", () => {
  it("keeps sap.operations.diff alive across same-workspace surface switch and aborts on workspace switch", async () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-1");

    const metadata: DiffDocumentMetadata = {
      version: 1,
      files: [],
      warnings: [],
      reviewDigest: "c".repeat(64),
      token: "tok-approval-1",
      workspaceId: "ws-1",
    };
    const rawText = writeDiffDocument(metadata, "");
    let capturedSignal: AbortSignal | undefined;
    let capturedCaller: unknown;
    const finishDiff = Promise.withResolvers<{
      readonly path: string;
      readonly token: string;
      readonly reviewDigest: string;
      readonly canApprove: boolean;
    }>();

    const client: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, _params: unknown, options?: unknown) => {
        if (method === "sap.operations.diff") {
          const opts = options as { signal?: AbortSignal; caller?: unknown } | undefined;
          capturedSignal = opts?.signal;
          capturedCaller = opts?.caller;
          return finishDiff.promise;
        }
        if (method === "sap.diff.readSnapshot") {
          return {
            rawText,
            contentBytes: rawText.length,
            contentDigest: "f".repeat(64),
            document: { ...metadata, rawText },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };

    const pending = openWorkspaceApprovalDiff(
      client,
      "ws-1",
      (options) =>
        client.request("sap.operations.diff", { workspaceId: "ws-1", id: "p1" }, options),
      store,
    );

    // Switching the right panel surface to "diff" (as sap.view.opened does) must not abort the request.
    store.getState().setSurface("ws-1", "diff");
    expect(capturedSignal?.aborted).toBe(false);
    expect(capturedCaller).toEqual({
      surface: "panel",
      contributionId: "sap",
      workspaceId: "ws-1",
    });

    finishDiff.resolve({
      path: ".sap-ade/diffs/p1.sap-review.diff",
      token: "tok-approval-1",
      reviewDigest: metadata.reviewDigest!,
      canApprove: true,
    });
    const opened = await pending;
    expect(opened?.review.token).toBe("tok-approval-1");
    expect(opened?.payload?.rawText).toBe(rawText);

    // Switching to another workspace must abort an in-flight diff request for the previous workspace.
    let secondSignal: AbortSignal | undefined;
    const pendingSecond = openWorkspaceApprovalDiff(
      client,
      "ws-1",
      (options) => {
        secondSignal = options.signal;
        return new Promise<SapReviewDiffOpened>((_resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      },
      store,
    );
    store.getState().setActiveWorkspace("ws-2");
    expect(secondSignal?.aborted).toBe(true);
    expect(await pendingSecond).toBeNull();
  });
});

describe("worktree skeleton & StrictMode mount recovery (#17)", () => {
  it("restores mounted.current = true after a StrictMode cleanup-and-remount cycle", () => {
    const mounted = { current: true };
    const firstCleanup = attachMountRef(mounted);
    expect(mounted.current).toBe(true);

    // React StrictMode / <Activity> invokes cleanup before re-running the effect.
    firstCleanup();
    expect(mounted.current).toBe(false);

    const secondCleanup = attachMountRef(mounted);
    expect(mounted.current).toBe(true);

    secondCleanup();
    expect(mounted.current).toBe(false);
  });

  it("re-triggers Objects or Transports load when returning to a tab with null data after cancellation", () => {
    expect(
      shouldAutoRecoverWorktreeTab({
        bound: true,
        visible: true,
        activeTab: "objects",
        packages: null,
        packagesLoading: false,
        packagesError: "",
        transports: null,
        transportsLoading: false,
        transportsError: "",
      }),
    ).toEqual({ recoverPackages: true, recoverTransports: false });

    expect(
      shouldAutoRecoverWorktreeTab({
        bound: true,
        visible: true,
        activeTab: "transports",
        packages: null,
        packagesLoading: false,
        packagesError: "",
        transports: null,
        transportsLoading: false,
        transportsError: "",
      }),
    ).toEqual({ recoverPackages: false, recoverTransports: true });

    // Never loops while loading, after error, or once populated.
    expect(
      shouldAutoRecoverWorktreeTab({
        bound: true,
        visible: true,
        activeTab: "objects",
        packages: null,
        packagesLoading: true,
        packagesError: "",
        transports: [],
        transportsLoading: false,
        transportsError: "",
      }),
    ).toEqual({ recoverPackages: false, recoverTransports: false });

    expect(
      shouldAutoRecoverWorktreeTab({
        bound: true,
        visible: true,
        activeTab: "objects",
        packages: null,
        packagesLoading: false,
        packagesError: "RFC timeout",
        transports: null,
        transportsLoading: false,
        transportsError: "RFC timeout",
      }),
    ).toEqual({ recoverPackages: false, recoverTransports: false });
  });

  it("renders error + retry instead of an infinite skeleton when initial Objects or Transports load fails", () => {
    const nav = {
      openDiff: () => {},
      openInspector: () => {},
      openTable: () => {},
      openHistory: () => {},
      openObjectDefinition: () => {},
      openWorktreeTab: () => {},
      openOperations: () => {},
      openRepository: () => {},
      openLocalFile: () => {},
      openSettings: () => {},
      insertChatReference: () => {},
      requestMaximize: () => {},
      refreshShellMetrics: async () => {},
    };
    const client = {
      environmentId: "test",
      getHealth: async () => ({ ok: true }),
      subscribeEvents: () => () => {},
      request: async () => ({}),
    } as unknown as SapApiClient;
    const workspace: Workspace = {
      workspaceId: "ws-err",
      profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
      transports: ["DEVK900123"],
    };

    const loadingData = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {},
      packageFailures: [],
      packageTransport: {},
      packages: null,
      packagesLoading: true,
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: null,
      transportsLoading: true,
      transportsError: "",
    };

    const objectsLoadingHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={loadingData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-err"
      />,
    );
    expect(objectsLoadingHtml).toContain("Загружаем пакеты SAP");

    const transportsLoadingHtml = renderToStaticMarkup(
      <WorktreeTransportsTab
        client={client}
        data={loadingData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-err"
      />,
    );
    expect(transportsLoadingHtml).toContain("Читаем запросы SAP");

    const failedData = {
      ...loadingData,
      packagesLoading: false,
      packagesError: "Сервер SAP недоступен.",
      transportsLoading: false,
      transportsError: "Не удалось прочитать DEVK900123.",
    };

    const objectsFailedHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={failedData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-err"
      />,
    );
    expect(objectsFailedHtml).not.toContain("Загружаем пакеты SAP");
    expect(objectsFailedHtml).toContain("Сервер SAP недоступен.");
    expect(objectsFailedHtml).toContain("Повторить");

    const transportsFailedHtml = renderToStaticMarkup(
      <WorktreeTransportsTab
        client={client}
        data={failedData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-err"
      />,
    );
    expect(transportsFailedHtml).not.toContain("Читаем запросы SAP");
    expect(transportsFailedHtml).toContain("Не удалось прочитать DEVK900123.");
    expect(transportsFailedHtml).toContain("Повторить");
  });
});

describe("unified objects tree, sync statuses, and header refresh (#19)", () => {
  const nav = {
    openDiff: () => {},
    openInspector: () => {},
    openTable: () => {},
    openHistory: () => {},
    openObjectDefinition: () => {},
    openWorktreeTab: () => {},
    openOperations: () => {},
    openRepository: () => {},
    openLocalFile: () => {},
    openSettings: () => {},
    insertChatReference: () => {},
    requestMaximize: () => {},
    refreshShellMetrics: async () => {},
  };
  const client = {
    environmentId: "test",
    getHealth: async () => ({ ok: true }),
    subscribeEvents: () => () => {},
    request: async () => ({}),
  } as unknown as SapApiClient;
  const workspace: Workspace = {
    workspaceId: "ws-unified",
    profile: { id: "dev", label: "DEV", system: "ERP", client: "100" },
    transports: ["RD0K900123"],
  };

  function makeLocalFile(
    overrides: Partial<SapLocalFileChange> & { readonly path: string },
  ): SapLocalFileChange {
    return {
      object: null,
      baseTransport: null,
      baseSha: null,
      canPrepare: false,
      label: "HEAD → диск",
      side: "working",
      status: "modified",
      added: 0,
      deleted: 0,
      staged: false,
      unstaged: true,
      ...overrides,
    };
  }

  it("infers SAP object types from ABAP, class parts, DDIC XML, and namespaced filenames", () => {
    expect(inferSapObjectFromPath("src/zcl_order.clas.abap")).toEqual({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
    expect(inferSapObjectFromPath("src/zcl_order.clas.locals_imp.abap")).toEqual({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
    expect(inferSapObjectFromPath("src/zcl_order.clas.testclasses.abap")).toEqual({
      type: "CLAS",
      name: "ZCL_ORDER",
    });
    expect(inferSapObjectFromPath("src/ztab_order.tabl.xml")).toEqual({
      type: "TABL",
      name: "ZTAB_ORDER",
    });
    expect(inferSapObjectFromPath("src/ez_order.enqu.xml")).toEqual({
      type: "ENQU",
      name: "EZ_ORDER",
    });
    expect(inferSapObjectFromPath("src/#scwm#cl_pack.clas.abap")).toEqual({
      type: "CLAS",
      name: "/SCWM/CL_PACK",
    });
    expect(inferSapObjectFromPath("README.md")).toBeNull();
  });

  it("merges local files into SAP packages and synthetic local group with DEV/local statuses and +N/-M stats", () => {
    const groups = buildUnifiedObjectTree({
      packages: [
        {
          name: "ZCLEAN",
          type: "DEVC",
          transport: "RD0K900123",
          children: [{ name: "ZCL_CLEAN", type: "CLAS", transport: "RD0K900123" }],
        },
        {
          name: "ZORDER",
          type: "DEVC",
          transport: "RD0K900123",
          children: [
            { name: "ZCL_ORDER", type: "CLAS", transport: "RD0K900123" },
            { name: "ZCL_HELPER", type: "CLAS", transport: "RD0K900123" },
          ],
        },
      ],
      objectChanges: {
        "CLASS:ZCL_ORDER": { state: "uncommitted", kind: "modified" },
      },
      localList: {
        files: [
          makeLocalFile({
            path: "src/zcl_order.clas.abap",
            object: "CLASS:ZCL_ORDER",
            baseTransport: "RD0K900123",
            canPrepare: true,
            status: "modified",
            added: 12,
            deleted: 4,
          }),
        ],
        other: {
          files: [
            makeLocalFile({
              path: "src/zcl_order.clas.testclasses.abap",
              object: null,
              status: "added",
              added: 30,
              deleted: 0,
            }),
            makeLocalFile({
              path: "src/ztab_new.tabl.xml",
              object: null,
              status: "added",
              added: 45,
              deleted: 0,
            }),
            makeLocalFile({
              path: "src/ez_lock.enqu.xml",
              object: null,
              status: "deleted",
              added: 0,
              deleted: 18,
            }),
          ],
          offset: 0,
          pageSize: 20,
          total: 3,
        },
        committed: {
          files: [
            makeLocalFile({
              path: "src/zcl_helper.clas.abap",
              object: "CLASS:ZCL_HELPER",
              baseTransport: "RD0K900123",
              publication: "published",
              status: "unchanged",
              added: 0,
              deleted: 0,
            }),
          ],
          offset: 0,
          pageSize: 20,
          total: 1,
        },
        offset: 0,
        pageSize: 20,
        total: 1,
        hasUncommitted: true,
        uncommittedCount: 4,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      },
    });

    // Groups with edits sort above clean groups; synthetic local group comes first among active groups.
    expect(groups.map((group) => group.name)).toEqual([
      LOCAL_UNBOUND_PACKAGE_LABEL,
      "ZORDER",
      "ZCLEAN",
    ]);

    const localGroup = groups[0]!;
    expect(localGroup.objects.map((item) => item.name)).toEqual(["EZ_LOCK", "ZTAB_NEW"]);
    expect(localGroup.objects[0]).toMatchObject({
      code: "ENQU",
      changeKind: "deleted",
      syncStatus: "local",
      diffStats: { added: 0, deleted: 18 },
    });
    expect(localGroup.objects[1]).toMatchObject({
      code: "TABL",
      changeKind: "added",
      syncStatus: "local",
      diffStats: { added: 45, deleted: 0 },
    });

    const orderGroup = groups[1]!;
    // Edited ZCL_ORDER floats above untouched ZCL_HELPER inside ZORDER.
    expect(orderGroup.objects.map((item) => item.name)).toEqual(["ZCL_ORDER", "ZCL_HELPER"]);
    expect(orderGroup.objects[0]).toMatchObject({
      syncStatus: "dev_and_local",
      changeKind: "modified",
      transport: "RD0K900123",
      diffStats: { added: 42, deleted: 4 },
    });
    expect(orderGroup.objects[0]?.files.map((file) => file.syncStatus)).toEqual([
      "dev_and_local",
      "local",
    ]);
    expect(orderGroup.objects[1]).toMatchObject({
      syncStatus: "in_dev",
      changeKind: null,
      transport: "RD0K900123",
    });

    expect(countUnifiedObjects(groups)).toMatchObject({
      totalObjects: 5,
      changedObjects: 3,
    });

    const onlyChanged = filterUnifiedObjectTree(groups, { query: "", onlyChanged: true });
    expect(countUnifiedObjects(onlyChanged).totalObjects).toBe(3);
    expect(onlyChanged.map((group) => group.name)).toEqual([LOCAL_UNBOUND_PACKAGE_LABEL, "ZORDER"]);
  });

  it("renders unified WorktreeObjectsTab without duplicate count or refresh row, and expands files in onlyChanged mode", () => {
    const data = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {
        "CLASS:ZCL_ORDER": { state: "uncommitted" as const, kind: "modified" as const },
      },
      localList: {
        files: [
          makeLocalFile({
            path: "src/zcl_order.clas.abap",
            object: "CLASS:ZCL_ORDER",
            baseTransport: "RD0K900123",
            canPrepare: true,
            status: "modified",
            added: 7,
            deleted: 2,
          }),
        ],
        other: {
          files: [
            makeLocalFile({
              path: "src/ztab_new.tabl.xml",
              status: "added",
              added: 19,
              deleted: 0,
            }),
          ],
          offset: 0,
          pageSize: 20,
          total: 1,
        },
        committed: { files: [], offset: 0, pageSize: 20, total: 0 },
        offset: 0,
        pageSize: 20,
        total: 1,
        hasUncommitted: true,
        uncommittedCount: 2,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      },
      packageFailures: [],
      packageTransport: { ZORDER: "RD0K900123" },
      packages: [
        {
          name: "ZORDER",
          type: "DEVC",
          transport: "RD0K900123",
          children: [
            { name: "ZCL_ORDER", type: "CLAS", transport: "RD0K900123" },
            { name: "ZCL_CLEAN", type: "CLAS", transport: "RD0K900123" },
          ],
        },
      ],
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshLocalList: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: [
        {
          number: "RD0K900123",
          status: "D" as const,
          text: "Unified tree test",
          objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
          offset: 0,
          total: 1,
          pageSize: 30,
        },
      ],
      transportsError: "",
    };

    const allHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={data}
        filter=""
        nav={nav}
        onlyChanged={false}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    // No duplicate "Объектов: N" counter and no "Найдено X из Y" without active search.
    expect(allHtml).not.toContain("Объектов:");
    expect(allHtml).not.toContain("Найдено ");
    expect(allHtml).toContain("Только с правками");
    expect(allHtml).toContain("Откатить…");
    expect(allHtml).toContain("К загрузке");
    expect(allHtml).toContain("В DEV + локально");
    expect(allHtml).toContain("В DEV");
    expect(allHtml).toContain("Локально");
    expect(allHtml).toContain("RD0K900123");
    expect(allHtml).toContain("+7");
    expect(allHtml).toContain("-2");
    expect(allHtml).toContain("+19");

    // Active search displays "Найдено X из Y".
    const searchHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={data}
        filter="ZTAB_NEW"
        nav={nav}
        onlyChanged={false}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    expect(searchHtml).toContain("Найдено 1 из 3");

    // onlyChanged mode hides clean DEV objects and expands modified file rows.
    const onlyChangedHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={client}
        data={data}
        filter=""
        nav={nav}
        onlyChanged={true}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    expect(onlyChangedHtml).toContain("zcl_order.clas.abap");
    expect(onlyChangedHtml).toContain("ztab_new.tabl.xml");
    expect(onlyChangedHtml).not.toContain("ZCL_CLEAN");
  });

  it("places the refresh button in the WorktreeHeader tab row and keeps activeTab='local' backwards-compatible", () => {
    const headerHtml = renderToStaticMarkup(
      <WorktreeHeader
        activeTab="objects"
        counts={{ objects: 5, transports: 1, local: 2, approvals: 0 }}
        filter=""
        onFilterChange={() => {}}
        onRefresh={() => {}}
        onTabChange={() => {}}
      />,
    );
    expect(headerHtml).toContain("Объекты");
    expect(headerHtml).toContain("Запросы");
    expect(headerHtml).toContain("Публикация");
    expect(headerHtml).not.toContain("Подтверждения");
    expect(headerHtml).toContain("Обновить объекты и локальные правки");
    expect(headerHtml).not.toContain("Локальные правки");

    const approvalsHeaderHtml = renderToStaticMarkup(
      <WorktreeHeader
        activeTab="approvals"
        counts={{ objects: 5, transports: 1, local: 2, approvals: 3 }}
        filter=""
        onFilterChange={() => {}}
        onRefresh={() => {}}
        onTabChange={() => {}}
      />,
    );
    expect(approvalsHeaderHtml).toContain("Обновить публикации");
    expect(approvalsHeaderHtml).toContain("Публикация");
    expect(approvalsHeaderHtml).toContain(">3<");

    const localCompatHtml = renderToStaticMarkup(
      <SapWorktreePane
        activeTab="local"
        attachable={null}
        client={client}
        nav={nav}
        objectFilter=""
        visible={true}
        workspace={workspace}
        workspaceId="ws-compat"
      />,
    );
    expect(localCompatHtml).not.toContain("Запросы");
    expect(localCompatHtml).not.toContain("Разделы SAP Worktree");
    expect(localCompatHtml).toContain("Загружаем сводку");
  });

  it("shows 'Посмотреть все изменения' only when local changes exist and renders expand/collapse-all controls (#26)", async () => {
    const metadata: DiffDocumentMetadata = {
      version: 1,
      files: [],
      warnings: [],
      reviewDigest: "a".repeat(64),
      token: "all-diff-tok-1",
      workspaceId: "ws-unified",
    };
    const rawText = writeDiffDocument(
      metadata,
      "diff --git a/src/zcl_order.clas.abap b/src/zcl_order.clas.abap\n",
    );
    const openedDiffs: DiffSnapshotPayload[] = [];
    const calls: { method: string; params: unknown }[] = [];
    const diffClient: SapApiClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.local.allDiff") {
          return { path: ".sap-ade-diffs/all-local.sap-review.diff" };
        }
        if (method === "sap.diff.readSnapshot") {
          return {
            rawText,
            contentBytes: rawText.length,
            contentDigest: "b".repeat(64),
            document: { ...metadata, rawText },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      }) as SapApiClient["request"],
    };

    const launchers = createObjectLaunchers({
      client: diffClient,
      nav: { ...nav, openDiff: (doc) => openedDiffs.push(doc) },
      workspaceId: "ws-unified",
    });

    const signal = new AbortController().signal;
    const notice = await launchers.allDiff(signal, () => true);
    expect(notice).toBe("Сводный diff открыт.");
    expect(calls).toEqual([
      { method: "sap.local.allDiff", params: { workspaceId: "ws-unified" } },
      {
        method: "sap.diff.readSnapshot",
        params: {
          workspaceId: "ws-unified",
          token: ".sap-ade-diffs/all-local.sap-review.diff",
        },
      },
    ]);
    expect(openedDiffs).toHaveLength(1);
    expect(openedDiffs[0]?.rawText).toBe(rawText);

    // Aborted / non-current invocation must not open SapDiffPane.
    await launchers.allDiff(signal, () => false);
    expect(openedDiffs).toHaveLength(1);

    const baseData = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {},
      packageFailures: [],
      packageTransport: { ZORDER: "RD0K900123", ZCLEAN: "RD0K900123" },
      packages: [
        {
          name: "ZORDER",
          type: "DEVC",
          transport: "RD0K900123",
          children: [{ name: "ZCL_ORDER", type: "CLAS", transport: "RD0K900123" }],
        },
        {
          name: "ZCLEAN",
          type: "DEVC",
          transport: "RD0K900123",
          children: [{ name: "ZCL_CLEAN", type: "CLAS", transport: "RD0K900123" }],
        },
      ],
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshLocalList: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: [
        {
          number: "RD0K900123",
          status: "D" as const,
          text: "All diff test",
          objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
          offset: 0,
          total: 1,
          pageSize: 30,
        },
      ],
      transportsError: "",
    };

    // 0 local changes: hide 'Посмотреть все изменения'; all clean packages start collapsed so 'Свернуть всё' is disabled.
    const cleanHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={diffClient}
        data={baseData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    expect(cleanHtml).not.toContain("Посмотреть все изменения");
    expect(cleanHtml).toContain('aria-label="Развернуть всё"');
    expect(cleanHtml).toContain('aria-label="Свернуть всё"');
    expect(cleanHtml).toMatch(/aria-label="Свернуть всё"[^>]*disabled=""/);
    expect(cleanHtml).not.toMatch(/aria-label="Развернуть всё"[^>]*disabled=""/);

    // With local changes: show 'Посмотреть все изменения', and both expand-all and collapse-all are enabled.
    const dirtyData = {
      ...baseData,
      objectChanges: {
        "CLASS:ZCL_ORDER": { state: "uncommitted" as const, kind: "modified" as const },
      },
      localList: {
        files: [
          makeLocalFile({
            path: "src/zcl_order.clas.abap",
            object: "CLASS:ZCL_ORDER",
            baseTransport: "RD0K900123",
            canPrepare: true,
            status: "modified",
            added: 5,
            deleted: 1,
          }),
        ],
        other: {
          files: [
            makeLocalFile({
              path: "src/ztab_new.tabl.xml",
              status: "added",
              added: 12,
              deleted: 0,
            }),
          ],
          offset: 0,
          pageSize: 20,
          total: 1,
        },
        committed: { files: [], offset: 0, pageSize: 20, total: 0 },
        offset: 0,
        pageSize: 20,
        total: 1,
        hasUncommitted: true,
        uncommittedCount: 2,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      },
    };
    const dirtyHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={diffClient}
        data={dirtyData}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    expect(dirtyHtml).toContain("Посмотреть все изменения");
    expect(dirtyHtml).toContain('aria-label="Развернуть всё"');
    expect(dirtyHtml).toContain('aria-label="Свернуть всё"');
    expect(dirtyHtml).not.toMatch(/aria-label="Свернуть всё"[^>]*disabled=""/);
    expect(dirtyHtml).not.toMatch(/aria-label="Развернуть всё"[^>]*disabled=""/);

    // Empty tree hides expand/collapse-all controls.
    const emptyHtml = renderToStaticMarkup(
      <WorktreeObjectsTab
        client={diffClient}
        data={{ ...baseData, packages: [] }}
        filter=""
        nav={nav}
        workspace={workspace}
        workspaceId="ws-unified"
      />,
    );
    expect(emptyHtml).not.toContain('data-slot="worktree-tree-expand-controls"');
  });

  it("collapses and expands all package groups and nested object file lists across modes (#26)", () => {
    const groups = buildUnifiedObjectTree({
      packages: [
        {
          name: "ZORDER",
          type: "DEVC",
          transport: "RD0K900123",
          children: [
            { name: "ZCL_ORDER", type: "CLAS", transport: "RD0K900123" },
            { name: "ZCL_HELPER", type: "CLAS", transport: "RD0K900123" },
          ],
        },
        {
          name: "ZCLEAN",
          type: "DEVC",
          transport: "RD0K900123",
          children: [{ name: "ZCL_CLEAN", type: "CLAS", transport: "RD0K900123" }],
        },
      ],
      objectChanges: {
        "CLASS:ZCL_ORDER": { state: "uncommitted", kind: "modified" },
      },
      localList: {
        files: [
          makeLocalFile({
            path: "src/zcl_order.clas.abap",
            object: "CLASS:ZCL_ORDER",
            baseTransport: "RD0K900123",
            canPrepare: true,
            status: "modified",
            added: 4,
            deleted: 1,
          }),
        ],
        other: {
          files: [
            makeLocalFile({
              path: "src/ztab_new.tabl.xml",
              status: "added",
              added: 10,
              deleted: 0,
            }),
          ],
          offset: 0,
          pageSize: 20,
          total: 1,
        },
        committed: { files: [], offset: 0, pageSize: 20, total: 0 },
        offset: 0,
        pageSize: 20,
        total: 1,
        hasUncommitted: true,
        uncommittedCount: 2,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      },
    });

    const localGroup = groups.find((group) => group.isSyntheticLocal)!;
    const orderGroup = groups.find((group) => group.name === "ZORDER")!;
    const cleanGroup = groups.find((group) => group.name === "ZCLEAN")!;
    const orderObject = orderGroup.objects.find((item) => item.name === "ZCL_ORDER")!;
    const newTableObject = localGroup.objects.find((item) => item.name === "ZTAB_NEW")!;

    const normalOpts = { query: "", onlyChanged: false };
    const onlyChangedOpts = { query: "", onlyChanged: true };
    const searchOpts = { query: "ZCL", onlyChanged: false };

    // Initial state: groups with edits auto-expand; clean groups and file lists start collapsed.
    let state = createEmptyObjectsTreeExpansion();
    expect(isPackageGroupOpen(localGroup, state, normalOpts)).toBe(true);
    expect(isPackageGroupOpen(orderGroup, state, normalOpts)).toBe(true);
    expect(isPackageGroupOpen(cleanGroup, state, normalOpts)).toBe(false);
    expect(isObjectFilesExpanded(orderObject, state, normalOpts)).toBe(false);
    expect(isObjectFilesExpanded(orderObject, state, onlyChangedOpts)).toBe(true);

    // Expand all visible groups and objects with files.
    state = expandAllObjectsTree(state, groups);
    expect(isPackageGroupOpen(localGroup, state, normalOpts)).toBe(true);
    expect(isPackageGroupOpen(orderGroup, state, normalOpts)).toBe(true);
    expect(isPackageGroupOpen(cleanGroup, state, normalOpts)).toBe(true);
    expect(isObjectFilesExpanded(orderObject, state, normalOpts)).toBe(true);
    expect(isObjectFilesExpanded(newTableObject, state, normalOpts)).toBe(true);

    // Collapse all collapses every package (including auto-expanded edited/synthetic groups) and all file lists,
    // even in onlyChanged and active search modes.
    state = collapseAllObjectsTree(groups);
    for (const opts of [normalOpts, onlyChangedOpts, searchOpts]) {
      expect(isPackageGroupOpen(localGroup, state, opts)).toBe(false);
      expect(isPackageGroupOpen(orderGroup, state, opts)).toBe(false);
      expect(isPackageGroupOpen(cleanGroup, state, opts)).toBe(false);
      expect(isObjectFilesExpanded(orderObject, state, opts)).toBe(false);
      expect(isObjectFilesExpanded(newTableObject, state, opts)).toBe(false);
    }

    // Individual toggle after collapse-all re-opens just that package/object.
    state = togglePackageGroupExpansion(state, orderGroup, normalOpts);
    expect(isPackageGroupOpen(orderGroup, state, normalOpts)).toBe(true);
    expect(isPackageGroupOpen(cleanGroup, state, normalOpts)).toBe(false);
    state = toggleObjectFilesExpansion(state, orderObject.key, orderObject, normalOpts);
    expect(isObjectFilesExpanded(orderObject, state, normalOpts)).toBe(true);
    expect(isObjectFilesExpanded(newTableObject, state, normalOpts)).toBe(false);
  });
});

describe("CTS subtasks visibility and missing own open task warning", () => {
  const noop = () => {};
  const client: SapApiClient = {
    environmentId: "test",
    getHealth: (() => Promise.reject(new Error("unused"))) as SapApiClient["getHealth"],
    request: (() => Promise.reject(new Error("unused"))) as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
  const nav = {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };

  it("parses E070 task rows and evaluates own open task state for modifiable vs released transports", () => {
    const tasks = parseE070TransportTasks({
      data: {
        rows: [
          {
            TRKORR: "DEVK900125",
            AS4USER: "OTHERDEV",
            TRFUNCTION: "S",
            TRSTATUS: "D",
          },
          {
            TRKORR: "DEVK900124",
            AS4USER: "GSHULGA",
            TRFUNCTION: "X",
            TRSTATUS: "R",
          },
        ],
      },
    });
    expect(tasks).toEqual([
      { number: "DEVK900124", owner: "GSHULGA", type: "X", status: "R" },
      { number: "DEVK900125", owner: "OTHERDEV", type: "S", status: "D" },
    ]);
    expect(ctsTaskTypeLabel("S")).toBe("Разработка/коррекция");
    expect(ctsTaskTypeLabel("X")).toBe("Неклассифицированная");
    expect(ctsTaskStatusLabel("D")).toContain("Открыта");
    expect(ctsTaskStatusLabel("R")).toBe("Деблокирована");

    const missing = evaluateOwnOpenTaskState({
      transportStatus: "D",
      tasks,
      currentUser: "GSHULGA",
    });
    expect(missing.checked).toBe(true);
    expect(missing.hasOwnOpenTask).toBe(false);

    const present = evaluateOwnOpenTaskState({
      transportStatus: "D",
      tasks,
      currentUser: "OTHERDEV",
    });
    expect(present.checked).toBe(true);
    expect(present.hasOwnOpenTask).toBe(true);
    expect(present.ownOpenTasks).toEqual(["DEVK900125"]);

    const released = evaluateOwnOpenTaskState({
      transportStatus: "R",
      tasks,
      currentUser: "GSHULGA",
    });
    expect(released.hasOwnOpenTask).toBe(true);
  });

  it("renders CTS subtasks (number, owner, type S/X, status D/R) and preventive warning badge", () => {
    const workspace: Workspace = {
      profile: { id: "prof-dev", label: "DEV", system: "S4D", client: "100" },
      transports: ["DEVK900123"],
      workspaceId: "ws-cts-tasks",
    };
    const data = {
      collisions: [],
      hierarchyIncomplete: false,
      objectChanges: {},
      packageFailures: [],
      packageTransport: {},
      packages: [],
      packagesError: "",
      packagesIncomplete: false,
      refreshCollisions: async () => {},
      refreshObjectChanges: async () => {},
      refreshPackages: async () => {},
      refreshTransports: async () => {},
      transports: [
        {
          number: "DEVK900123",
          text: "Запрос без моей открытой задачи",
          status: "D" as const,
          objects: [{ type: "CLAS", name: "ZCL_ORDER" }],
          offset: 0,
          total: 1,
          pageSize: 30,
          currentUser: "GSHULGA",
          tasks: [
            { number: "DEVK900124", owner: "GSHULGA", type: "X", status: "R" },
            { number: "DEVK900125", owner: "COLLEAGUE", type: "S", status: "D" },
          ],
        },
      ],
      transportsError: "",
    };

    const html = renderToStaticMarkup(
      <WorktreeTransportsTab
        client={client}
        data={data}
        filter="DEVK900123"
        nav={nav}
        workspace={workspace}
        workspaceId="ws-cts-tasks"
      />,
    );
    expect(html).toContain("Нет вашей задачи");
    expect(html).toContain("OWN_TASK_REQUIRED");
    expect(html).toContain("Задачи · 2");
    expect(html).toContain("DEVK900124");
    expect(html).toContain("DEVK900125");
    expect(html).toContain("COLLEAGUE");
    expect(html).toContain("Открыта");
    expect(html).toContain("Деблокирована");
  });
});

describe("WorktreeAttachmentCard profile memory", () => {
  it("prefers current selection, then remembered profile id, then single profile", () => {
    const profiles = [
      { id: "dev-100", label: "DEV 100", system: "DEV", client: "100" },
      { id: "test-800", label: "TEST 800", system: "TEST", client: "800" },
    ];
    expect(resolveSelectedProfileId(profiles, "", "test-800")).toBe("test-800");
    expect(resolveSelectedProfileId(profiles, "dev-100", "test-800")).toBe("dev-100");
    expect(resolveSelectedProfileId(profiles, "", "deleted-profile")).toBe("");
    expect(resolveSelectedProfileId([profiles[0]!], "", "deleted-profile")).toBe("dev-100");
    expect(LAST_WORKTREE_PROFILE_STORAGE_KEY).toBe("sap-ade:last-worktree-profile-id");
    expect(readLastWorktreeProfileId()).toBe("");
    writeLastWorktreeProfileId("dev-100");
  });
});

describe("fetchWorkspacePackageTree recursive subpackages and pagination", () => {
  it("loads nested subpackages, unassigned objects, and paginated pages into unified objects", async () => {
    const calls: unknown[] = [];
    const client = {
      environmentId: "test",
      getHealth: async () => ({ ok: true }),
      subscribeEvents: () => () => {},
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        const pkg = params.packageName;
        const offset = Number(params.offset ?? 0);
        if (pkg === "ZTDG") {
          return {
            total: 4,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 2,
            groupOffset: 0,
            groupTotal: 2,
            groups: [
              { name: "ZTDG_HTTP", total: 2 },
              { name: "ZTDG_RUN", total: 1 },
            ],
            contents: {
              name: "ZTDG",
              offset: 0,
              total: 1,
              objects: [{ type: "SICF", name: "TDG_ROOT", transports: ["RD0K9A4XBI"] }],
            },
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          };
        }
        if (pkg === "ZTDG_HTTP" && offset === 0) {
          return {
            total: 4,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 1,
            groupOffset: 0,
            groupTotal: 0,
            groups: [],
            contents: {
              name: "ZTDG_HTTP",
              offset: 0,
              total: 2,
              objects: [{ type: "CLAS", name: "ZCL_TDTG_API", transports: ["RD0K9A4XBI"] }],
            },
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          };
        }
        if (pkg === "ZTDG_HTTP" && offset === 1) {
          return {
            total: 4,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 1,
            groupOffset: 0,
            groupTotal: 0,
            groups: [],
            contents: {
              name: "ZTDG_HTTP",
              offset: 1,
              total: 2,
              objects: [{ type: "CLAS", name: "ZCL_TDTG_AUDIT", transports: ["RD0K9A4XBI"] }],
            },
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          };
        }
        if (pkg === "ZTDG_RUN") {
          return {
            total: 4,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 2,
            groupOffset: 0,
            groupTotal: 0,
            groups: [],
            contents: {
              name: "ZTDG_RUN",
              offset: 0,
              total: 1,
              objects: [{ type: "CLAS", name: "ZCL_TDTG_ACTOR", transports: ["RD0K9A4XBI"] }],
            },
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          };
        }
        if (pkg === "") {
          return {
            total: 4,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 2,
            groupOffset: 0,
            groupTotal: 0,
            groups: [],
            contents: {
              name: null,
              offset: 0,
              total: 1,
              objects: [{ type: "TABU", name: "TDDAT", transports: ["RD0K9A4XBI"] }],
            },
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          };
        }
        throw new Error(`Unexpected call: ${JSON.stringify(params)}`);
      },
    } as unknown as SapApiClient;

    const rootResult = {
      total: 5,
      incomplete: false,
      hierarchyIncomplete: false,
      pageSize: 2,
      groupOffset: 0,
      groupTotal: 2,
      groups: [
        { name: "ZTDG", total: 1 },
        { name: null, total: 1 },
      ],
      contents: null,
      version: 1,
      generation: 1,
      failures: [],
      stale: [],
      summaries: [],
    };

    const tree = await fetchWorkspacePackageTree(client, "ws-1", rootResult, {
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    const unified = buildUnifiedObjectTree({
      packages: tree,
      objectChanges: {},
    });

    const byName = new Map(unified.map((group) => [group.name, group.objects.map((o) => o.name)]));
    expect(byName.get("ZTDG")).toEqual(["TDG_ROOT"]);
    expect(byName.get("ZTDG_HTTP")).toEqual(["ZCL_TDTG_API", "ZCL_TDTG_AUDIT"]);
    expect(byName.get("ZTDG_RUN")).toEqual(["ZCL_TDTG_ACTOR"]);
    expect(byName.get("Без пакета")).toEqual(["TDDAT"]);
    expect(calls.length).toBe(5);
  });
});

describe("Publication tab live badge, optimistic settlement helpers, and Russian copy", () => {
  const noop = () => {};
  const stubClient: SapApiClient = {
    environmentId: "test",
    getHealth: (() => Promise.reject(new Error("unused"))) as SapApiClient["getHealth"],
    request: (() => Promise.reject(new Error("unused"))) as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
  const stubNav = {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };
  const baseWorkspace: Workspace = {
    workspaceId: "ws-pub-badge",
    profile: { id: "dev", system: "S4D", client: "100", label: "DEV" },
    transports: ["DEVK900123"],
  };

  it("shows live reportedPendingApprovals on Публикация tab and SapTabButton before opening the tab", () => {
    const store = createSapStore();
    store.getState().applyStatusPatch("ws-pub-badge", { pendingApprovals: 2 });
    const slice = store.getState().byWorkspaceId["ws-pub-badge"] ?? null;
    expect(resolveWorktreeApprovalsCount(slice, baseWorkspace)).toBe(2);

    // Syncing loaded unresolvedPlans clears reportedPendingApprovals and reflects exact list count.
    store.getState().patchWorkspaceMetrics("ws-pub-badge", {
      unresolvedPlans: [{ id: "p-1", name: "sap_write_source", state: "pending", preview: null }],
      orphanedRecoveryPlans: [],
    });
    expect(
      resolveWorktreeApprovalsCount(
        store.getState().byWorkspaceId["ws-pub-badge"] ?? null,
        baseWorkspace,
      ),
    ).toBe(1);

    // Optimistic settlement updates count immediately before server refresh.
    store.getState().markApprovalSettled("ws-pub-badge", "p-1");
    expect(
      resolveWorktreeApprovalsCount(
        store.getState().byWorkspaceId["ws-pub-badge"] ?? null,
        baseWorkspace,
      ),
    ).toBe(0);

    // Rendering SapWorktreePane on pending tab renders the pending agent review without second-floor WorktreeHeader tabs.
    const paneHtml = renderToStaticMarkup(
      <SapWorktreePane
        activeTab="pending"
        attachable={null}
        client={stubClient}
        nav={stubNav}
        objectFilter=""
        visible
        workspace={{
          ...baseWorkspace,
          agentRequests: [{ id: "req-1", kind: "review", state: "pending", title: "Review" }],
        }}
        workspaceId="ws-pub-badge"
      />,
    );
    expect(paneHtml).toContain("Review");
    expect(paneHtml).not.toContain("Разделы SAP Worktree");
    expect(paneHtml).not.toContain("Подтверждения");

    const tabBtnHtml = renderToStaticMarkup(
      <SapTabButton
        connection={{ environmentId: "test", httpBaseUrl: "http://localhost" }}
        pendingCount={4}
        workspaceId="ws-pub-badge"
      />,
    );
    expect(tabBtnHtml).toContain("Ожидают публикации: 4");
    expect(tabBtnHtml).toContain(">4<");
  });

  it("classifies settled approval states and renders Публикация skeleton copy", () => {
    expect(isSettledApprovalState("confirmed")).toBe(true);
    expect(isSettledApprovalState("dismissed")).toBe(true);
    expect(isSettledApprovalState("rejected")).toBe(true);
    expect(isSettledApprovalState("failed_preflight")).toBe(true);
    expect(isSettledApprovalState("partial_stopped")).toBe(false);
    expect(isSettledApprovalState("unknown")).toBe(false);
    expect(isSettledApprovalState("pending")).toBe(false);
    expect(isUncertainState("failed_preflight")).toBe(false);

    const html = renderToStaticMarkup(
      <WorktreeApprovalsTab
        client={stubClient}
        data={{
          collisions: [],
          hierarchyIncomplete: false,
          objectChanges: {},
          packageFailures: [],
          packageTransport: {},
          packages: [],
          packagesError: "",
          packagesIncomplete: false,
          refreshCollisions: async () => {},
          refreshLocalList: async () => {},
          refreshObjectChanges: async () => {},
          refreshPackages: async () => {},
          refreshTransports: async () => {},
          transports: [],
          transportsError: "",
        }}
        filter=""
        nav={stubNav}
        workspace={baseWorkspace}
        workspaceId="ws-pub-skeleton"
      />,
    );
    expect(html).toContain("Загружаем публикации");
    expect(html).not.toContain("Загружаем подтверждения");
  });
});

describe("Publications history and removal of task-close header controls (Issue #29)", () => {
  const noop = () => {};
  const stubNav = {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };

  const sampleHistory: SapPublicationsHistoryResult = {
    workspaceId: "ws-hist-1",
    worktreeName: "feat-order-pricing",
    branch: "feat/order-pricing",
    system: "S4D",
    client: "100",
    summary: {
      publishedCount: 2,
      errorCount: 1,
      rejectedCount: 1,
      objectCount: 2,
      objects: [
        {
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PRICING",
          label: "CLAS ZCL_ORDER_PRICING",
          lastOperation: "sap_write_class_blocks",
          actionLabel: "Обновление класса",
          sourceState: "INACTIVE",
          activationIssues: true,
          methods: ["CALC_PRICE", "VALIDATE"],
          transport: "S4DK900321",
          task: "S4DK900322",
          localPath: "src/zcl_order_pricing.clas.abap",
          updatedAt: "2026-12-10T08:00:00.000Z",
          publishCount: 2,
        },
        {
          objectType: "TABL",
          objectName: "ZORDER_CFG",
          label: "TABL ZORDER_CFG",
          lastOperation: "sap_write_ddic",
          actionLabel: "Изменение таблицы",
          sourceState: "REVERTED",
          activationIssues: false,
          methods: [],
          transport: "$TMP",
          task: null,
          localPath: null,
          updatedAt: "2026-12-10T07:30:00.000Z",
          publishCount: 1,
        },
      ],
      transports: [
        { transport: "S4DK900321", tasks: ["S4DK900322"], objectCount: 1 },
        { transport: "$TMP", tasks: [], objectCount: 1 },
      ],
      markdown: "## Итог публикаций SAP (S4D/100)\n- CLAS ZCL_ORDER_PRICING (S4DK900321)",
    },
    entries: [
      {
        id: "hist-1",
        kind: "batch",
        status: "published",
        timestamp: "2026-12-10T08:00:00.000Z",
        title: "Обновление расчёта цены",
        description: "Обновлены методы CALC_PRICE и VALIDATE",
        operation: "sap_propose_publish_batch",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PRICING",
        method: "CALC_PRICE",
        blocks: ["PUBLIC", "IMPL"],
        transport: "S4DK900321",
        task: "S4DK900322",
        localPath: "src/zcl_order_pricing.clas.abap",
        diffPlanId: "plan-hist-1",
        diffAvailable: true,
        diffStats: { added: 18, deleted: 4, fileCount: 2 },
        errorMessage: null,
        steps: [
          {
            index: 0,
            operation: "sap_write_class_blocks",
            title: "Запись блоков класса",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_PRICING",
            method: "CALC_PRICE",
            blocks: ["IMPL"],
            status: "published",
            transport: "S4DK900321",
            task: "S4DK900322",
            localPath: "src/zcl_order_pricing.clas.abap",
            diffStats: { added: 18, deleted: 4 },
            errorMessage: null,
          },
        ],
      },
      {
        id: "hist-2",
        kind: "operation",
        status: "error",
        timestamp: "2026-12-10T07:45:00.000Z",
        title: "Активация таблицы",
        description: "",
        operation: "sap_activate",
        objectType: "TABL",
        objectName: "ZORDER_CFG",
        method: null,
        blocks: [],
        transport: "S4DK900321",
        task: null,
        localPath: null,
        diffPlanId: null,
        diffAvailable: false,
        diffStats: null,
        errorMessage: "Syntax error in ZORDER_CFG field NETWR",
        steps: [],
      },
      {
        id: "hist-3",
        kind: "method",
        status: "rejected",
        timestamp: "2026-12-10T07:00:00.000Z",
        title: "Удаление устаревшего метода",
        description: "",
        operation: "sap_request_approval",
        objectType: "CLAS",
        objectName: "ZCL_LEGACY",
        method: "OLD_STEP",
        blocks: [],
        transport: "$TMP",
        task: null,
        localPath: null,
        diffPlanId: null,
        diffAvailable: false,
        diffStats: null,
        errorMessage: null,
        steps: [],
      },
    ],
  };

  it("omits Закрыть SAP-задачу and Итоги SAP-задач buttons from WorktreeHeader while keeping Refresh", () => {
    const html = renderToStaticMarkup(
      <WorktreeHeader
        activeTab="approvals"
        counts={{ objects: 3, transports: 1, local: 0, approvals: 0 }}
        filter=""
        onFilterChange={noop}
        onRefresh={noop}
        onTabChange={noop}
      />,
    );
    expect(html).toContain("Обновить публикации");
    expect(html).not.toContain("Закрыть SAP-задачу");
    expect(html).not.toContain("Итоги SAP-задач");
  });

  it("renders Сводка objects, compact confirmed cards without transport numbers, and respects search filter", () => {
    const html = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={sampleHistory}
        nav={stubNav}
        onOpenDiff={noop}
      />,
    );
    expect(html).toContain("Объектов: 2 · Публикаций: 2");
    expect(html).toContain("Скопировать сводку");
    expect(html).toContain("S4DK900321 · S4DK900322");
    expect(html).toContain("CLAS ZCL_ORDER_PRICING");
    expect(html).toContain("×2");
    expect(html).toContain("Черновик");
    expect(html).toContain("Ошибки активации");
    expect(html).toContain("TABL ZORDER_CFG");
    expect(html).toContain("Сброшен");
    expect(html).toContain("Опубликовано");
    expect(html).toContain("Ошибка");
    // Rejected entries are hidden behind the quiet toggle by default.
    expect(html).toContain("Отклонённые (1)");
    expect(html).toContain("Шаги (1)");
    expect(html).toContain("+18");
    expect(html).toContain("−4");
    expect(html).toContain("Syntax error in ZORDER_CFG field NETWR");

    // Confirmed feed cards must NOT render transport numbers or nested error boxes.
    const confirmedOnlyHtml = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={sampleHistory}
        initialExpandedStepIds={["hist-1"]}
        nav={stubNav}
        onOpenDiff={noop}
        view="confirmed"
      />,
    );
    expect(confirmedOnlyHtml).not.toContain("S4DK900321");
    expect(confirmedOnlyHtml).not.toContain("S4DK900322");
    expect(confirmedOnlyHtml).toContain("line-clamp-1");
    expect(confirmedOnlyHtml).toContain("border-error/40");
    expect(confirmedOnlyHtml).not.toContain("border-l-2");
    expect(confirmedOnlyHtml).not.toContain("bg-error-surface");
    expect(confirmedOnlyHtml).toContain('data-slot="sap-publication-steps-trigger"');

    const filteredHtml = renderToStaticMarkup(
      <PublicationsHistorySection
        filter="ZORDER_CFG"
        history={sampleHistory}
        nav={stubNav}
        onOpenDiff={noop}
      />,
    );
    expect(filteredHtml).toContain("TABL ZORDER_CFG");
    expect(filteredHtml).not.toContain("CLAS ZCL_ORDER_PRICING");
    expect(filteredHtml).toContain("Активация таблицы");
    expect(filteredHtml).not.toContain("Обновление расчёта цены");
  });

  it("detects unsupported sap.publications.history errors and builds client fallback from sap.operations.list plans", () => {
    expect(
      isPublicationsHistoryUnsupportedError(
        new SapRpcError({
          message: "Unknown SAP ADE RPC method",
          code: "not_found",
          httpStatus: 404,
          deterministicRejection: true,
        }),
      ),
    ).toBe(true);
    expect(isPublicationsHistoryUnsupportedError(new Error("Method not found"))).toBe(true);
    expect(
      isPublicationsHistoryUnsupportedError(
        new SapRpcError({
          message: "Backend timeout",
          code: "timeout",
          httpStatus: 504,
          deterministicRejection: false,
        }),
      ),
    ).toBe(false);

    expect(normalizePublicationsHistoryResult({})).toBeNull();
    expect(normalizePublicationsHistoryResult(sampleHistory)).toBe(sampleHistory);

    const workspace: Workspace = {
      workspaceId: "ws-fallback",
      profile: { id: "dev", system: "S4D", client: "100", label: "DEV" },
      transports: ["S4DK900111"],
    };
    const fallbackPlans: readonly Plan[] = [
      {
        id: "p-ok",
        name: "sap_write_source",
        state: "confirmed",
        createdAt: "2026-12-10T09:00:00.000Z",
        createdTask: "S4DK900112",
        preview: {
          target: { type: "CLAS", name: "ZCL_FALLBACK" },
          transport: "S4DK900111",
        },
        diffStats: { added: 10, deleted: 2 },
      },
      {
        id: "p-rej",
        name: "sap_write_ddic",
        state: "dismissed",
        createdAt: "2026-12-10T08:30:00.000Z",
        preview: { target: { type: "TABL", name: "ZTAB_SKIP" } },
      },
      {
        id: "p-pending",
        name: "sap_write_source",
        state: "pending",
        createdAt: "2026-12-10T09:30:00.000Z",
        preview: { target: { type: "CLAS", name: "ZCL_STILL_PENDING" } },
      },
    ];

    const fallback = buildFallbackPublicationsHistory("ws-fallback", workspace, fallbackPlans);
    expect(fallback.summary.publishedCount).toBe(1);
    expect(fallback.summary.rejectedCount).toBe(1);
    expect(fallback.summary.errorCount).toBe(0);
    expect(fallback.summary.objectCount).toBe(1);
    expect(fallback.summary.objects[0]?.objectName).toBe("ZCL_FALLBACK");
    expect(fallback.summary.transports).toEqual([
      { transport: "S4DK900111", tasks: ["S4DK900112"], objectCount: 1 },
    ]);
    expect(fallback.summary.markdown).toContain("ZCL_FALLBACK");
    expect(fallback.entries.map((entry) => entry.id)).toEqual(["p-ok", "p-rej"]);
  });

  it("Issue #31: renders TransportStmsBadge tones, hides $TMP, enforces 5-min cache & graceful 404/unavailable degradation, and shows Проверить ST22 on error cards", () => {
    clearStmsImportHistoryCache();
    expect(STMS_CACHE_TTL_MS).toBe(300_000);
    expect(isStmsTrackableTransport("RD0K900123")).toBe(true);
    expect(isStmsTrackableTransport("$TMP")).toBe(false);
    expect(isStmsTrackableTransport(" $tmp ")).toBe(false);
    expect(isStmsTrackableTransport("")).toBe(false);

    expect(resolveStmsSystemTone({ status: "ok", maxRc: 0 })).toBe("ok");
    expect(resolveStmsSystemTone({ status: "warning", maxRc: 4 })).toBe("warning");
    expect(resolveStmsSystemTone({ status: "error", maxRc: 8 })).toBe("error");
    expect(resolveStmsSystemTone({ status: "pending", maxRc: null })).toBe("pending");
    expect(resolveStmsRcTone(0)).toBe("ok");
    expect(resolveStmsRcTone(4)).toBe("warning");
    expect(resolveStmsRcTone(8)).toBe("error");
    expect(resolveStmsRcTone(12)).toBe("error");
    expect(resolveStmsRcTone(null)).toBe("pending");

    expect(
      isStmsUnsupportedError(
        new SapRpcError({
          message: "Unknown SAP ADE RPC method: sap.transport.importHistory",
          code: "not_found",
          httpStatus: 404,
          deterministicRejection: true,
        }),
      ),
    ).toBe(true);
    expect(isStmsUnsupportedError(new Error("404 not found"))).toBe(true);
    expect(getCachedStmsImportHistory("ws-stms", "RD0K900123")).toBeNull();

    const stubClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      request: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
    } as unknown as SapApiClient;

    // $TMP never renders an STMS badge
    const tmpHtml = renderToStaticMarkup(
      <TransportStmsBadge client={stubClient} transport="$TMP" workspaceId="ws-stms" />,
    );
    expect(tmpHtml).toBe("");

    // Transportable request renders neutral unavailable placeholder before hydration without any error alert
    const uncachedHtml = renderToStaticMarkup(
      <TransportStmsBadge client={stubClient} transport="RD0K900123" workspaceId="ws-stms" />,
    );
    expect(uncachedHtml).toContain('data-stms-state="loading"');
    expect(uncachedHtml).toContain('data-slot="sap-skeleton"');
    expect(uncachedHtml).toContain('aria-label="Обновить статус STMS для RD0K900123"');
    expect(uncachedHtml).not.toContain('data-slot="sap-alert"');

    // PublicationsHistorySection renders STMS badge for RD0K900123 (and not for $TMP) + Проверить ST22 only on error entries
    const historyWithTmpAndError: SapPublicationsHistoryResult = {
      ...sampleHistory,
      summary: {
        ...sampleHistory.summary,
        transports: [
          { transport: "RD0K900123", tasks: ["RD0K900124"], objectCount: 2 },
          { transport: "$TMP", tasks: [], objectCount: 1 },
        ],
      },
    };
    const noop = () => {};
    const sectionHtml = renderToStaticMarkup(
      <PublicationsHistorySection
        client={stubClient}
        filter=""
        history={historyWithTmpAndError}
        nav={{
          openDiff: noop,
          openInspector: noop,
          openTable: noop,
          openHistory: noop,
          openDumpsList: noop,
          openObjectDefinition: noop,
          openWorktreeTab: noop,
          openOperations: noop,
          openRepository: noop,
          openLocalFile: noop,
          openSettings: noop,
          insertChatReference: noop,
          requestMaximize: noop,
          refreshShellMetrics: () => Promise.resolve(),
        }}
        onOpenDiff={noop}
        workspaceId="ws-stms"
      />,
    );
    expect(sectionHtml).toContain('data-transport="RD0K900123"');
    expect(sectionHtml).not.toContain('data-transport="$TMP"');
    expect(sectionHtml).toContain('data-slot="sap-publication-check-st22"');
    expect(sectionHtml).toContain(">ST22<");
    expect(sectionHtml).not.toContain("text-emerald-");
    expect(sectionHtml).not.toContain("text-rose-");
    expect(sectionHtml).not.toContain("bg-emerald-");
    expect(sectionHtml).not.toContain("bg-amber-");
    expect(sectionHtml).not.toContain("bg-rose-");
  });

  it("Issue #36: resolves canonical, skipped, and unknown publication statuses without crashing when expanding batch steps", () => {
    expect(resolvePublicationEntryStatusMeta("published")).toEqual({
      label: "Опубликовано",
      variant: "success",
    });
    expect(resolvePublicationEntryStatusMeta("confirmed")).toEqual({
      label: "Опубликовано",
      variant: "success",
    });
    expect(resolvePublicationEntryStatusMeta("unknown")).toEqual({
      label: "Ошибка",
      variant: "error",
    });
    expect(resolvePublicationEntryStatusMeta("partial_stopped")).toEqual({
      label: "Ошибка",
      variant: "error",
    });
    expect(resolvePublicationEntryStatusMeta("dismissed")).toEqual({
      label: "Отклонено",
      variant: "outline",
    });
    expect(resolvePublicationEntryStatusMeta("")).toEqual({
      label: "Неизвестно",
      variant: "outline",
    });
    expect(resolvePublicationEntryStatusMeta(undefined)).toEqual({
      label: "Неизвестно",
      variant: "outline",
    });
    expect(resolvePublicationEntryStatusMeta("future_custom_status")).toEqual({
      label: "future_custom_status",
      variant: "outline",
    });

    expect(resolvePublicationStepStatusMeta("skipped")).toEqual({
      label: "Пропущен",
      variant: "outline",
    });
    expect(resolvePublicationStepStatusMeta(" SKIPPED ")).toEqual({
      label: "Пропущен",
      variant: "outline",
    });
    expect(resolvePublicationStepStatusMeta("confirmed")).toEqual({
      label: "Опубликовано",
      variant: "success",
    });
    expect(resolvePublicationStepStatusMeta("failed_preflight")).toEqual({
      label: "Ошибка",
      variant: "error",
    });
    expect(resolvePublicationStepStatusMeta("submitted")).toEqual({
      label: "Ожидает",
      variant: "warning",
    });
    expect(resolvePublicationStepStatusMeta("unattempted")).toEqual({
      label: "Не выполнен",
      variant: "outline",
    });
    expect(resolvePublicationStepStatusMeta("")).toEqual({
      label: "Неизвестно",
      variant: "outline",
    });
    expect(resolvePublicationStepStatusMeta(undefined)).toEqual({
      label: "Неизвестно",
      variant: "outline",
    });
    expect(resolvePublicationStepStatusMeta("future_custom_status")).toEqual({
      label: "future_custom_status",
      variant: "outline",
    });

    const historyWithSkippedSteps: SapPublicationsHistoryResult = {
      ...sampleHistory,
      entries: [
        {
          id: "hist-batch-skipped",
          kind: "batch",
          status: "error",
          timestamp: "2026-12-10T09:00:00.000Z",
          title: "Пакетная публикация с пропущенными шагами",
          description: "Остановлено на шаге 2",
          operation: "sap_propose_publish_batch",
          objectType: null,
          objectName: null,
          method: null,
          blocks: undefined as unknown as readonly string[],
          transport: "S4DK900321",
          task: "S4DK900322",
          localPath: null,
          diffPlanId: null,
          diffAvailable: false,
          diffStats: null,
          errorMessage: "Шаг 2 не прошёл проверку",
          steps: [
            {
              index: 0,
              operation: "sap_write_source",
              title: "Запись класса",
              objectType: "CLAS",
              objectName: "ZCL_ONE",
              method: null,
              blocks: [],
              status: "published",
              transport: "S4DK900321",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
            {
              index: 1,
              operation: "sap_activate",
              title: "Активация класса",
              objectType: "CLAS",
              objectName: "ZCL_ONE",
              method: null,
              blocks: undefined as unknown as readonly string[],
              status: "error",
              transport: "S4DK900321",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: "Syntax error",
            },
            {
              index: 2,
              operation: "sap_write_source",
              title: "Запись зависимого класса",
              objectType: "CLAS",
              objectName: "ZCL_TWO",
              method: null,
              blocks: [],
              status: "skipped",
              transport: "S4DK900321",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
            {
              index: 3,
              operation: "sap_custom_step",
              title: "Нестандартный шаг",
              objectType: "CLAS",
              objectName: "ZCL_THREE",
              method: null,
              blocks: [],
              status: "custom_unknown_status" as unknown as "skipped",
              transport: "S4DK900321",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={historyWithSkippedSteps}
        initialExpandedStepIds={["hist-batch-skipped"]}
        nav={stubNav}
        onOpenDiff={noop}
      />,
    );

    expect(html).toContain('data-slot="sap-publication-steps"');
    expect(html).toContain("Шаги (4)");
    expect(html).toContain("Опубликовано");
    expect(html).toContain("Ошибка");
    expect(html).toContain("Пропущен");
    expect(html).toContain("custom_unknown_status");
  });

  it("Issue #38: renders intermediate state chain in Summary (backend states and v0.10 client fallback + local edits)", () => {
    const historyWithStates: SapPublicationsHistoryResult = {
      ...sampleHistory,
      summary: {
        ...sampleHistory.summary,
        objects: [
          {
            ...sampleHistory.summary.objects[0]!,
            hasLocalChanges: true,
            diffStats: { added: 30, deleted: 6, fileCount: 2 },
            cumulativeDiffAvailable: true,
            states: [
              {
                id: "baseline",
                kind: "baseline",
                stepNumber: 0,
                label: "Исходная версия",
                diffAvailable: false,
              },
              {
                id: "rev:1",
                kind: "publication",
                stepNumber: 1,
                label: "Публикация #1",
                operation: "sap_write_class_blocks",
                entryId: "hist-1",
                timestamp: "2026-12-10T07:30:00.000Z",
                blocks: ["CINC", "CCAU"],
                diffAvailable: true,
                diffStats: { added: 18, deleted: 4 },
              },
              {
                id: "rev:2",
                kind: "publication",
                stepNumber: 2,
                label: "Публикация #2",
                operation: "sap_write_class_blocks",
                entryId: "hist-2",
                timestamp: "2026-12-10T08:00:00.000Z",
                methods: ["CALC_PRICE"],
                diffAvailable: true,
                diffStats: { added: 8, deleted: 2 },
              },
              {
                id: "current",
                kind: "current",
                stepNumber: 3,
                label: "Текущие правки",
                isCurrent: true,
                diffAvailable: true,
                diffStats: { added: 4, deleted: 0 },
              },
            ],
          },
        ],
      },
    };

    const summaryHtml = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={historyWithStates}
        initialExpandedObjectKeys={["CLAS:ZCL_ORDER_PRICING"]}
        nav={stubNav}
        objectChanges={{
          "PROG:ZREP_LOCAL_ONLY": { state: "uncommitted", kind: "modified" },
        }}
        onOpenDiff={noop}
        onOpenObjectDiff={noop}
        onOpenObjectSource={noop}
        view="summary"
      />,
    );

    expect(summaryHtml).toContain('data-slot="sap-object-state-chain"');
    expect(summaryHtml).toContain("Исходная версия");
    expect(summaryHtml).toContain("Публикация #1");
    expect(summaryHtml).toContain("Публикация #2");
    expect(summaryHtml).toContain("Текущие правки");
    expect(summaryHtml).toContain("Не опубликовано");
    expect(summaryHtml).not.toContain("CINC CCAU");
    expect(summaryHtml).not.toContain("bg-emerald-500");
    expect(summaryHtml).not.toContain("bg-sky-500");
    expect(summaryHtml).toContain("Diff шага");
    expect(summaryHtml).toContain("С начала");
    expect(summaryHtml).toContain("Суммарный Diff");
    expect(summaryHtml.indexOf('data-slot="sap-state-baseline-diff"')).toBeLessThan(
      summaryHtml.indexOf(
        'data-slot="sap-state-step-diff"',
        summaryHtml.indexOf('data-state-id="rev:2"'),
      ),
    );
    expect(summaryHtml.indexOf('data-slot="sap-state-cumulative-diff"')).toBeLessThan(
      summaryHtml.indexOf(
        'data-slot="sap-state-step-diff"',
        summaryHtml.indexOf('data-state-id="current"'),
      ),
    );
    // Unpublished local-only SAP object is merged into Summary automatically.
    expect(summaryHtml).toContain("PROG ZREP_LOCAL_ONLY");
    expect(summaryHtml).toContain("Локально");

    // Client fallback synthesis when sidecar v0.10.x does not send `states`.
    const fallbackHtml = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={sampleHistory}
        initialExpandedObjectKeys={["CLAS:ZCL_ORDER_PRICING"]}
        nav={stubNav}
        objectChanges={{
          "CLAS:ZCL_ORDER_PRICING": { state: "uncommitted", kind: "modified" },
        }}
        onOpenDiff={noop}
        onOpenObjectDiff={noop}
        view="summary"
      />,
    );
    expect(fallbackHtml).toContain('data-slot="sap-object-state-chain"');
    expect(fallbackHtml).toContain("Исходная версия");
    expect(fallbackHtml).toContain("Публикация #1");
    expect(fallbackHtml).toContain("Текущие правки");
  });

  it("Issue #44: renders architecture diagnostics banner, batch pipeline statuses without steps disclosure, CTS header pill, and compact SapRightPanel header", () => {
    const plan44: Plan = {
      id: "batch-44",
      name: "sap_publish_batch",
      state: "pending",
      preview: {},
      summary: {
        title: "Пакетная загрузка",
        transports: ["RD0K901122"],
        architecture: {
          warnings: [
            {
              rule: "layer-boundary",
              severity: "warning",
              message: "ZCL_ORDER_UI вызывает таблицу напрямую в обход DAO.",
            },
          ],
          errors: [
            {
              rule: "no-forbidden-call",
              severity: "error",
              message: "Прямой вызов SY-SUBRC без проверки.",
            },
          ],
        },
      },
      steps: [
        {
          index: 0,
          name: "sap_create_transport",
          target: { type: "TR", name: "RD0K901122" },
          transport: "RD0K901122",
          state: "confirmed",
          syntaxMode: "backend_post_write",
        },
        {
          index: 1,
          name: "sap_write_ddic",
          target: { type: "TABL", name: "ZORDER_CFG" },
          transport: "RD0K901122",
          state: "pending",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 2,
          name: "sap_write_source",
          target: { type: "CLAS", name: "ZCL_ORDER_PRICING" },
          transport: "RD0K901122",
          state: "pending",
          syntaxMode: "deferred_upstream",
        },
        {
          index: 3,
          name: "sap_write_source",
          target: { type: "PROG", name: "ZREP_ORDER_RUN" },
          transport: "RD0K901122",
          state: "failed_preflight",
          syntaxMode: "verified_at_preflight",
          error: "Activation error in line 18",
        },
      ],
    };

    const arch = extractArchitectureDiagnostics(plan44);
    expect(arch).toMatchObject({ errors: 1, warnings: 1 });

    const cardHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={noop}
        onCloseBatch={noop}
        onConfirm={noop}
        onDiff={noop}
        onInspect={noop}
        onOpenTransport={noop}
        onPrepareRemaining={noop}
        onResolve={noop}
        onStartReject={noop}
        plan={plan44}
        profile={{ system: "DEV", client: "100" }}
        proof={null}
      />,
    );

    expect(cardHtml).toContain('data-slot="sap-batch-transport-chip"');
    expect(cardHtml).toContain("RD0K901122");
    expect(cardHtml).toContain('data-slot="sap-batch-architecture-banner"');
    expect(cardHtml).toContain("sap-architecture.json");
    expect(cardHtml).toContain("layer-boundary");
    expect(cardHtml).toContain("no-forbidden-call");
    expect(cardHtml).not.toContain('data-slot="sap-batch-pipeline"');
    expect(cardHtml).not.toContain('data-slot="sap-batch-steps-section"');
    expect(cardHtml).not.toContain('data-slot="sap-batch-steps-trigger"');
    expect(cardHtml).not.toContain('data-slot="sap-batch-step-card"');
    expect(cardHtml).not.toContain('aria-label="Шаги пакета"');
    expect(cardHtml).not.toContain("Шаги (4)");
    expect(cardHtml).toContain("bg-[var(--sap-cta-batch)]");
    expect(cardHtml).not.toContain("border-l-2");
    expect(cardHtml).not.toContain("border-l-3");
    expect(cardHtml).not.toContain("border-l-4");

    const panelHtml = renderToStaticMarkup(
      <SapRightPanel
        connection={{
          httpBaseUrl: "http://127.0.0.1:4100",
          environmentId: "env-44",
        }}
        visible
        workspaceId="ws-44"
        workspaceRoot="/repo"
      />,
    );
    expect(panelHtml).toContain("@container/sap-header");
    expect(panelHtml).toContain("h-10");
    expect(panelHtml).toContain('data-slot="sap-header-repository-button"');
    expect(panelHtml).toContain('aria-label="Обновить SAP"');
  });

  it("renders sap_update_transport_description approval card with request, affected task, old/new preview, and Takt 1px border rules", () => {
    const renamePlan: Plan = {
      id: "plan-rename-tr-66",
      name: "sap_update_transport_description",
      state: "pending",
      summary: {
        transport: "DEVK900101",
        text: "TASK-102 Обновление описания запроса разработки",
        updateTasks: true,
      },
      preview: {
        transport: "DEVK900101",
        parentTransport: "",
        isTask: false,
        owner: "DEVUSER",
        status: "D",
        oldText: "TASK-101 Обновление описания запроса разработки",
        text: "TASK-102 Обновление описания запроса разработки",
        updateTasks: true,
        affectedTasks: [
          {
            trkorr: "DEVK900102",
            oldText: "TASK-101 Задача разработки",
            text: "TASK-102 Обновление описания запроса разработки",
          },
        ],
        changed: true,
      },
    };

    const change = extractTransportDescriptionChange(renamePlan);
    expect(change).not.toBeNull();
    expect(change?.transport).toBe("DEVK900101");
    expect(change?.affectedTasks).toHaveLength(1);

    const html = renderToStaticMarkup(
      <MrApprovalCard
        description="Обновить ключ задачи"
        planName={renamePlan.name}
        profile={{ system: "DEV", client: "100", label: "DEV" }}
        showTarget
        state={renamePlan.state}
        title="Переименовать запрос DEVK900101"
      >
        <TransportDescriptionPreviewBlock change={change!} onOpenTransport={noop} />
      </MrApprovalCard>,
    );

    expect(html).toContain('data-slot="sap-transport-description-preview"');
    expect(html).toContain('data-slot="sap-transport-description-trkorr"');
    expect(html).toContain("DEVK900101");
    expect(html).toContain('data-slot="sap-transport-description-task"');
    expect(html).toContain("DEVK900102");
    expect(html).toContain("TASK-101 Обновление описания запроса разработки");
    expect(html).toContain("TASK-102 Обновление описания запроса разработки");
    expect(html).toContain("TASK-101 Задача разработки");
    expect(html).not.toContain("border-l-2");
    expect(html).not.toContain("border-l-3");
    expect(html).not.toContain("border-l-4");
    expect(html).not.toContain("DEV/100");

    const taskPlan: Plan = {
      id: "plan-rename-task-66",
      name: "sap_update_transport_description",
      state: "pending",
      summary: { transport: "DEVK900102", text: "TASK-102 Разработка" },
      preview: {
        transport: "DEVK900102",
        parentTransport: "DEVK900101",
        isTask: true,
        oldText: "TASK-101 Разработка",
        text: "TASK-102 Разработка",
        affectedTasks: [],
      },
    };
    const taskChange = extractTransportDescriptionChange(taskPlan);
    expect(taskChange?.isTask).toBe(true);
    expect(taskChange?.parentTransport).toBe("DEVK900101");
    const taskHtml = renderToStaticMarkup(
      <TransportDescriptionPreviewBlock change={taskChange!} onOpenTransport={noop} />,
    );
    expect(taskHtml).toContain("DEVK900102");
    expect(taskHtml).toContain("DEVK900101");
    expect(taskHtml).toContain("задача");
  });
});

describe("v1.2.4 PR numbering, withdraw/supersedes, and zero-object cards", () => {
  it("renders PR#1 and superseding PR#2 cards with top-right HH:MM / обн. HH:MM, updateNote, and zero ABAP objects or body", () => {
    const primaryPlan = batchPlan({
      id: "a".repeat(64),
      state: "pending",
      failedStepIndex: null,
      canPrepareRemaining: false,
      displayNumber: 1,
      displayRef: "PR#1",
      createdAt: "2026-12-15T11:08:00",
      diffStats: { added: 18, deleted: 4, fileCount: 2 },
      summary: {
        title: "Обновление расчёта скидок по заказам",
        transports: ["DEVK900777"],
      },
      body: "## Контекст\nПодробное Markdown-тело PR, которое НЕ должно показываться на карточке.",
      steps: [
        {
          index: 0,
          name: "sap_write_class_blocks",
          state: "pending",
          target: { type: "CLAS", name: "ZCL_SECRET_DISCOUNT_CALC" },
          transport: "DEVK900777",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_write_source",
          state: "pending",
          target: { type: "PROG", name: "ZPROG_HIDDEN_ON_CARD" },
          transport: "DEVK900777",
          syntaxMode: "verified_at_preflight",
        },
      ],
    });

    const primaryHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onOpenTransport={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={primaryPlan}
        profile={{ system: "DEV", client: "100", label: "DEV / 100" }}
        proof={null}
      />,
    );

    expect(primaryHtml).toContain('data-slot="sap-batch-display-ref"');
    expect(primaryHtml).toContain("PR#1");
    expect(primaryHtml).toContain("Ожидает подтверждения");
    expect(primaryHtml).toContain("DEVK900777");
    expect(primaryHtml).toContain('data-slot="sap-batch-header-time"');
    expect(primaryHtml).toContain("11:08");
    expect(primaryHtml).not.toContain("обн. 11:08");
    expect(primaryHtml).toContain("Обновление расчёта скидок по заказам");
    expect(primaryHtml).toContain("+18");
    expect(primaryHtml).toContain("−4");
    expect(primaryHtml).toContain("Preflight пройден");
    expect(primaryHtml).toContain("Отклонить");
    expect(primaryHtml).toContain(">Diff<");
    expect(primaryHtml).toContain("Опубликовать в SAP");
    expect(primaryHtml).not.toContain("ZCL_SECRET_DISCOUNT_CALC");
    expect(primaryHtml).not.toContain("ZPROG_HIDDEN_ON_CARD");
    expect(primaryHtml).not.toContain("Подробное Markdown-тело PR");
    expect(primaryHtml.replace(/<[^>]+>/g, " ")).not.toContain("100");
    expect(primaryHtml).not.toMatch(/border-l-[234]/);

    const updatedPlan = batchPlan({
      id: "b".repeat(64),
      state: "pending",
      failedStepIndex: null,
      canPrepareRemaining: false,
      displayNumber: 2,
      displayRef: "PR#2",
      supersedes: "a".repeat(64),
      supersedesRef: "PR#1",
      createdAt: "2026-12-15T11:08:00",
      updatedAt: "2026-12-15T11:15:00",
      updateNote: "Добавлена проверка пустого списка позиций по замечанию ревью",
      summary: {
        title: "Обновление расчёта скидок по заказам",
        transports: ["DEVK900777"],
      },
      body: "### Изменения в PR#2\n- Исправлена граничная проверка",
    });

    const updatedHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onOpenTransport={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={updatedPlan}
        profile={{ system: "DEV", client: "100" }}
        proof={{ token: "tok-pr2", reviewDigest: "b".repeat(64), canApprove: true }}
      />,
    );

    expect(updatedHtml).toContain("PR#2");
    expect(updatedHtml).toContain("Обновлён взамен PR#1");
    expect(updatedHtml).toContain("обн. 11:15");
    expect(updatedHtml).toContain('data-slot="sap-batch-update-note"');
    expect(updatedHtml).toContain("Добавлена проверка пустого списка позиций по замечанию ревью");
    expect(updatedHtml).not.toContain("Изменения в PR#2");
    expect(updatedHtml).not.toMatch(/border-l-[234]/);
  });

  it("renders superseded and agent-withdrawn terminal cards in PublicationsHistorySection without ABAP objects", () => {
    const supersededId = "b".repeat(64);
    const history: SapPublicationsHistoryResult = {
      workspaceId: "ws-v124",
      worktreeName: "feat/v124",
      branch: "feat/v124",
      system: "DEV",
      client: "100",
      summary: {
        publishedCount: 0,
        errorCount: 0,
        rejectedCount: 2,
        objectCount: 0,
        objects: [],
        transports: [],
        markdown: "",
      },
      entries: [
        {
          id: "a".repeat(64),
          kind: "batch",
          status: "rejected",
          timestamp: "2026-12-15T11:08:00",
          withdrawnAt: "2026-12-15T11:15:00",
          displayNumber: 1,
          displayRef: "PR#1",
          supersededBy: supersededId,
          supersededByRef: "PR#2",
          dismissedBy: "agent",
          withdrawnByAgent: true,
          withdrawReason: "Обновлено с учётом новой валидации позиций",
          title: "Обновление расчёта скидок",
          description: "",
          operation: "sap_publish_batch",
          objectType: "CLAS",
          objectName: "ZCL_MUST_NOT_APPEAR_ON_HISTORY_CARD",
          method: "CALCULATE",
          blocks: ["METHOD"],
          transport: "DEVK900777",
          task: null,
          localPath: null,
          diffPlanId: "a".repeat(64),
          diffAvailable: true,
          diffStats: { added: 10, deleted: 2, fileCount: 1 },
          errorMessage: null,
          steps: [],
        },
        {
          id: "c".repeat(64),
          kind: "batch",
          status: "rejected",
          timestamp: "2026-12-15T11:20:00",
          withdrawnAt: "2026-12-15T11:22:00",
          displayNumber: 3,
          displayRef: "PR#3",
          dismissedBy: "agent",
          withdrawnByAgent: true,
          withdrawReason: "Агент обнаружил конфликт зависимостей и отозвал предложение",
          title: "Правка вспомогательной таблицы",
          description: "",
          operation: "sap_publish_batch",
          objectType: "TABL",
          objectName: "ZTAB_MUST_NOT_APPEAR",
          method: null,
          blocks: [],
          transport: "DEVK900778",
          task: null,
          localPath: null,
          diffPlanId: "c".repeat(64),
          diffAvailable: true,
          diffStats: null,
          errorMessage: null,
          steps: [],
        },
      ],
    };

    const html = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={history}
        nav={
          {
            openDiff: () => {},
            openInspector: () => {},
            openTable: () => {},
            openHistory: () => {},
            openObjectDefinition: () => {},
            openWorktreeTab: () => {},
            openOperations: () => {},
            openRepository: () => {},
            openLocalFile: () => {},
            openSettings: () => {},
            insertChatReference: () => {},
            requestMaximize: () => {},
            refreshShellMetrics: async () => {},
          } as Parameters<typeof PublicationsHistorySection>[0]["nav"]
        }
        onOpenDiff={() => {}}
        view="confirmed"
        workspace={
          {
            workspaceId: "ws-v124",
            profile: { id: "p-dev", label: "DEV / 100", system: "DEV", client: "100" },
            transports: ["DEVK900777"],
          } as Workspace
        }
      />,
    );

    expect(html).toContain("PR#1");
    expect(html).toContain("Заменён на PR#2");
    expect(html).toContain("Открыть PR#2 →");
    expect(html).toContain('data-slot="sap-publication-open-superseded"');
    expect(html).toContain("Обновлено с учётом новой валидации позиций");
    expect(html).toContain("11:15");
    expect(html).toContain("PR#3");
    expect(html).toContain("Отозван агентом");
    expect(html).toContain("Агент обнаружил конфликт зависимостей и отозвал предложение");
    expect(html).toContain("11:22");
    expect(html).not.toContain("ZCL_MUST_NOT_APPEAR_ON_HISTORY_CARD");
    expect(html).not.toContain("ZTAB_MUST_NOT_APPEAR");
    expect(html.replace(/<[^>]+>/g, " ")).not.toContain("100");
    expect(html).not.toMatch(/border-l-[234]/);
  });
});

describe("Issue #73: reconcile banner, blocker routing, and uncertain diagnostics", () => {
  it("parses details.blocker and formats banner text without ABAP object names", () => {
    const error = new SapRpcError({
      message: "Сначала сверьте заявку #42.",
      code: "SAP_OPERATION_UNRESOLVED",
      httpStatus: 200,
      deterministicRejection: true,
      details: {
        blocker: {
          kind: "operation_plan",
          id: "plan-blocker-42",
          workspaceId: "ws-other",
          title: "Обновление расчёта скидок",
          displayRef: "PR#42",
          state: "unknown",
          diagnostic: "Ответ от SAP не получен после отправки.",
          uncertainStepIndex: 1,
        },
      },
    });

    const blocker = extractBlockerRef(error);
    expect(blocker).toEqual({
      kind: "operation_plan",
      id: "plan-blocker-42",
      workspaceId: "ws-other",
      title: "Обновление расчёта скидок",
      displayRef: "PR#42",
      state: "unknown",
      diagnostic: "Ответ от SAP не получен после отправки.",
      uncertainStepIndex: 1,
    });

    const bannerText = formatBlockerBannerMessage(blocker, error.message);
    expect(bannerText).toContain("PR#42");
    expect(bannerText).toContain("Обновление расчёта скидок");
    expect(bannerText).toContain("Ответ от SAP не получен после отправки.");
    expect(bannerText).not.toContain("CLAS");
    expect(bannerText).not.toContain("ZCL_");
    expect(bannerText).not.toContain("100");
  });

  it("preserves cause.message on real uncertain failures instead of swallowing diagnostics", () => {
    const error = new SapRpcError({
      message: "Таймаут активации в DEV: проверьте запрос.",
      code: "timeout",
      httpStatus: 0,
      deterministicRejection: false,
    });
    const message = formatUncertainFailureMessage(error);
    expect(message).toContain("Таймаут активации в DEV: проверьте запрос.");
    expect(message).toContain("Сверьте состояние в SAP и CTS.");
  });

  it("prioritizes blocker > uncertainPlans > server unknown/submitted plans > reviewProposal", () => {
    const blocker: BlockerRef = {
      kind: "operation_plan",
      id: "plan-blocker",
      workspaceId: "ws-other",
      title: "Блокирующая заявка",
    };
    const localPlan: Plan = {
      id: "plan-local-uncertain",
      name: "sap_publish_batch",
      preview: {},
      state: "pending",
      steps: [],
    };
    const serverUnknownPlan: Plan = {
      id: "plan-server-unknown",
      name: "sap_publish_batch",
      preview: {},
      state: "unknown",
      steps: [],
    };
    const review = {
      id: "rev-new",
      kind: "review" as const,
      state: "pending" as const,
      title: "Новая заявка",
      description: "",
      transport: "DEVK900123",
    };

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: blocker,
        uncertainPlanIds: new Set([localPlan.id]),
        plans: [localPlan, serverUnknownPlan],
        reviewProposal: review,
      }),
    ).toEqual({
      kind: "operation_plan",
      id: "plan-blocker",
      workspaceId: "ws-other",
      blocker,
    });

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: undefined,
        uncertainPlanIds: new Set([localPlan.id]),
        plans: [localPlan, serverUnknownPlan],
        reviewProposal: review,
      }),
    ).toEqual({
      kind: "operation_plan",
      id: "plan-local-uncertain",
      workspaceId: "ws-current",
      plan: localPlan,
    });

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: undefined,
        uncertainPlanIds: new Set(),
        plans: [serverUnknownPlan],
        reviewProposal: review,
      }),
    ).toEqual({
      kind: "operation_plan",
      id: "plan-server-unknown",
      workspaceId: "ws-current",
      plan: serverUnknownPlan,
    });

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: undefined,
        uncertainPlanIds: new Set(),
        plans: [],
        reviewProposal: review,
      }),
    ).toEqual({
      kind: "method_publish",
      id: "rev-new",
      workspaceId: "ws-current",
    });
  });

  it("opens Diff SAP on AgentReview Проверить without a false reconcile banner", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const openedDiffs: DiffSnapshotPayload[] = [];
    const rawText = writeDiffDocument(
      {
        version: 1,
        files: [
          {
            added: 2,
            deleted: 1,
            object: { name: "ZCL_DEMO", type: "CLAS" },
            path: "src/zcl_demo.clas.abap",
            status: "modified",
          },
        ],
        warnings: [],
        approval: {
          canApprove: true,
          id: "rev-1",
          kind: "method",
          systemLabel: "DEV",
          transport: "DEVK900123",
        },
        reviewDigest: "a".repeat(64),
        target: { name: "ZCL_DEMO", type: "CLAS" },
        token: "tok-rev-1",
        workspaceId: "ws-1",
      },
      "--- a/src/zcl_demo.clas.abap\n+++ b/src/zcl_demo.clas.abap\n@@ -1,1 +1,1 @@\n-a\n+b\n",
    );
    const client: SapApiClient = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method === "sap.agent.prepareReview") {
          return {
            id: "preview-1",
            name: "ZCL_DEMO",
            method: "RUN",
            transport: "DEVK900123",
            system: "DEV",
            client: "100",
            user: "DEVUSER",
            taskBefore: null,
            patch: "",
            source: "",
            truncated: false,
            from: "sap",
          };
        }
        if (method === "sap.agent.reviewDiff") {
          return {
            path: "/tmp/diff.txt",
            token: "tok-rev-1",
            reviewDigest: "a".repeat(64),
            canApprove: true,
          };
        }
        if (method === "sap.diff.readSnapshot") {
          return { rawText, state: "pending" };
        }
        throw new Error(`Unexpected RPC ${method}`);
      }) as SapApiClient["request"],
    };

    const store = createSapStore();
    const result = await runAgentReviewPrepareFlow({
      client,
      workspaceId: "ws-1",
      reviewId: "rev-1",
      transport: "DEVK900123",
      signal: new AbortController().signal,
      store,
      onOpenDiff: (payload) => openedDiffs.push(payload),
    });

    expect(result.ok).toBe(true);
    expect(openedDiffs).toHaveLength(1);
    expect(calls.map((c) => c.method)).toEqual([
      "sap.agent.prepareReview",
      "sap.agent.reviewDiff",
      "sap.diff.readSnapshot",
    ]);
  });

  it("preserves blocker workspaceId on cross-worktree operation_plan retry and supports method/source blockers", () => {
    const blocker: BlockerRef = {
      kind: "operation_plan",
      id: "plan-blocker-42",
      workspaceId: "ws-other",
      title: "Обновление класса",
      displayRef: "PR#42",
      state: "unknown",
    };
    const synthetic = syntheticPlanFromBlocker(blocker);
    expect(resolvePlanWorkspaceId(synthetic, "ws-current")).toBe("ws-other");
    expect(resolvePlanWorkspaceId(synthetic, "ws-current", "ws-explicit")).toBe("ws-explicit");

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: {
          kind: "method_publish",
          id: "rev-blocker",
          workspaceId: "ws-other",
        },
        uncertainPlanIds: new Set(),
        plans: [],
      }),
    ).toEqual({
      kind: "method_publish",
      id: "rev-blocker",
      workspaceId: "ws-other",
      blocker: {
        kind: "method_publish",
        id: "rev-blocker",
        workspaceId: "ws-other",
      },
    });

    expect(
      resolveReconcileTarget({
        workspaceId: "ws-current",
        bannerBlocker: {
          kind: "source_publish",
          id: "PROG:ZTEST_REP",
          workspaceId: "ws-other",
        },
        uncertainPlanIds: new Set(),
        plans: [],
      }),
    ).toEqual({
      kind: "source_publish",
      id: "PROG:ZTEST_REP",
      workspaceId: "ws-other",
      blocker: {
        kind: "source_publish",
        id: "PROG:ZTEST_REP",
        workspaceId: "ws-other",
      },
    });
  });

  it("clears reconcile banner and returns diagnostic when reconcileReview responds pending/notSubmitted", async () => {
    let bannerCleared = false;
    const client: SapApiClient = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        if (method === "sap.agent.reconcileReview") {
          return {
            state: "pending",
            notSubmitted: true,
            canPrepare: true,
            requestId: "rev-1",
            diagnostic: "Изменение не отправлялось в SAP, можно выполнить проверку.",
          };
        }
        throw new Error(`Unexpected RPC ${method}`);
      }) as SapApiClient["request"],
    };

    const outcome = await runAgentReviewReconcileFlow({
      client,
      workspaceId: "ws-1",
      reviewId: "rev-1",
      signal: new AbortController().signal,
      onClearBanner: () => {
        bannerCleared = true;
      },
    });

    expect(bannerCleared).toBe(true);
    expect(outcome.clearedBanner).toBe(true);
    expect(outcome.settled).toBe(false);
    expect(outcome.message).toBe("Изменение не отправлялось в SAP, можно выполнить проверку.");
  });
});

describe("Issue #74: pre-send errors, stale ETag reset, and AgentReviewCard inline alerts", () => {
  const noop = () => {};
  const sampleReview = {
    id: "rev-74",
    kind: "review" as const,
    state: "pending" as const,
    title: "Обновить расчёт скидки",
    description: "Добавлена проверка порога перед сохранением",
    target: { type: "CLAS", name: "ZCL_DEMO_CALC" },
    transport: "DEVK900740",
  };
  const sampleTransports = [
    {
      number: "DEVK900740",
      status: "D" as const,
      text: "Задача расчёта скидки",
      objects: [],
      offset: 0,
      total: 0,
      pageSize: 50,
    },
  ];

  it.each([
    {
      label: "blocker (SAP_OPERATION_UNRESOLVED)",
      cause: new SapRpcError({
        code: "SAP_OPERATION_UNRESOLVED",
        deterministicRejection: true,
        httpStatus: 409,
        message: "Есть незавершённая публикация.",
      }),
      expected: {
        kind: "blocker",
        message: "Есть незавершённая публикация.",
        retryable: false,
      },
    },
    {
      label: "uncertain (reviewState: unknown)",
      cause: new SapRpcError({
        code: "rpc_error",
        deterministicRejection: false,
        httpStatus: 200,
        message: "Неизвестный итог записи.",
        reviewState: "unknown",
      }),
      expected: {
        kind: "uncertain",
        message: "Неизвестный итог записи.",
        retryable: false,
      },
    },
    {
      label: "uncertain (5xx / network)",
      cause: new SapRpcError({
        code: "network_error",
        deterministicRejection: false,
        httpStatus: 502,
        message: "Bad Gateway",
      }),
      expected: {
        kind: "uncertain",
        message: "Bad Gateway",
        retryable: false,
      },
    },
    {
      label: "stale (reviewState: stale)",
      cause: new SapRpcError({
        code: "rpc_error",
        deterministicRejection: true,
        httpStatus: 409,
        message: "ETag изменился в SAP.",
        reviewState: "stale",
      }),
      expected: {
        kind: "stale",
        message: "ETag изменился в SAP.",
        retryable: true,
      },
    },
    {
      label: "stale (code: STALE_SOURCE)",
      cause: new SapRpcError({
        code: "STALE_SOURCE",
        deterministicRejection: true,
        httpStatus: 409,
        message: "Исходник в SAP обновлён другим пользователем.",
      }),
      expected: {
        kind: "stale",
        message: "Исходник в SAP обновлён другим пользователем.",
        retryable: true,
      },
    },
    {
      label: "pre_send (HTTP 200 ok:false rpc_error)",
      cause: new SapRpcError({
        code: "rpc_error",
        deterministicRejection: true,
        httpStatus: 200,
        message: "Шлюз отклонил проверку до отправки.",
      }),
      expected: {
        kind: "pre_send",
        message: "Шлюз отклонил проверку до отправки.",
        retryable: true,
      },
    },
    {
      label: "pre_send (plain Error)",
      cause: new Error("Локальная валидация не пройдена."),
      expected: {
        kind: "pre_send",
        message: "Локальная валидация не пройдена.",
        retryable: true,
      },
    },
  ])("classifies worktree action error: $label", ({ cause, expected }) => {
    expect(classifyWorktreeActionError(cause)).toEqual(expected);
  });

  it("keeps inline pre_send error visible even when nav.notify is provided, never shows reconcile banner, and allows retry", async () => {
    const notifications: Array<{ title: string; body: string; tone?: string | undefined }> = [];
    let reconcileBanner: unknown = null;
    let actionError: WorktreeActionErrorState | null = null;
    const clearedEvidence: string[] = [];

    const preSendCause = new SapRpcError({
      code: "rpc_error",
      deterministicRejection: true,
      httpStatus: 200,
      message: "Ошибка шлюза: метод заблокирован до проверки.",
    });

    const kind = await applyWorktreeActionFailure({
      id: sampleReview.id,
      cause: preSendCause,
      targetReviewId: sampleReview.id,
      clearEvidence: (id) => clearedEvidence.push(id),
      setReconcileBanner: (banner) => {
        reconcileBanner = banner;
      },
      setActionError: (next) => {
        actionError = next;
      },
      notify: (entry) => {
        notifications.push({
          title: entry.title,
          body: entry.body ?? "",
          tone: entry.tone,
        });
      },
      refreshShellMetrics: async () => {},
      reload: async () => {},
    });

    expect(kind).toBe("pre_send");
    expect(reconcileBanner).toBeNull();
    expect(clearedEvidence).toEqual([]);
    expect(actionError).toEqual({
      kind: "pre_send",
      targetReviewId: "rev-74",
      title: "Изменения не отправлялись в SAP",
      message: "Ошибка шлюза: метод заблокирован до проверки.",
    });
    expect(notifications).toHaveLength(1);

    const cardHtml = renderToStaticMarkup(
      <AgentReviewCard
        canSubmit={false}
        chosenTransport="DEVK900740"
        onCancelReject={noop}
        onChooseTransport={noop}
        onDismiss={noop}
        onOpenDiff={noop}
        onPrepare={noop}
        onReconcile={noop}
        onSubmit={noop}
        pending={false}
        prepared={false}
        prepareError={{
          kind: "pre_send",
          message: "Ошибка шлюза: метод заблокирован до проверки.",
          onRetry: noop,
          onDismiss: noop,
        }}
        profile={devProfile}
        reason=""
        rejecting={false}
        review={sampleReview}
        transports={sampleTransports}
      />,
    );

    expect(cardHtml).toContain('data-slot="sap-alert"');
    expect(cardHtml).toContain('data-tone="danger"');
    expect(cardHtml).toContain("Изменения не отправлялись в SAP");
    expect(cardHtml).toContain("Ошибка шлюза: метод заблокирован до проверки.");
    expect(cardHtml).toContain("Повторить проверку");
    expect(cardHtml).not.toContain("Требуется сверка");
    expect(cardHtml).not.toMatch(/border-l-[234]/);
    expect(cardHtml).not.toContain("ZCL_DEMO_CALC");
    expect(cardHtml).not.toContain("CLAS");
    expect(cardHtml).not.toContain("100");

    // Verify retry calls sap.agent.prepareReview again.
    let prepareCalls = 0;
    const retryClient: SapApiClient = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        if (method === "sap.agent.prepareReview") {
          prepareCalls += 1;
          return {
            id: "preview-retry",
            name: "ZCL_DEMO_CALC",
            method: "RUN",
            transport: "DEVK900740",
            system: "DEV",
            client: "100",
            user: "DEVUSER",
            taskBefore: null,
            patch: "",
            source: "",
            truncated: false,
            from: "sap",
          };
        }
        if (method === "sap.agent.reviewDiff") {
          return {
            path: "/tmp/retry.diff",
            token: "tok-retry",
            reviewDigest: "b".repeat(64),
            canApprove: true,
          };
        }
        if (method === "sap.diff.readSnapshot") {
          return { rawText: "", state: "pending" };
        }
        throw new Error(`Unexpected RPC ${method}`);
      }) as SapApiClient["request"],
    };
    const retryResult = await runAgentReviewPrepareFlow({
      client: retryClient,
      workspaceId: "ws-1",
      reviewId: sampleReview.id,
      transport: "DEVK900740",
      signal: new AbortController().signal,
      store: createSapStore(),
      onOpenDiff: noop,
    });
    expect(prepareCalls).toBe(1);
    expect(retryResult.ok).toBe(true);
  });

  it("shows reconcile banner and triggers sap.agent.reconcileReview on uncertain submitReview failure", async () => {
    let reconcileBanner: { message: string } | null = null;
    let actionError: WorktreeActionErrorState | null = null;
    let uncertainHookCalled = false;
    const clearedEvidence: string[] = [];

    const uncertainCause = new SapRpcError({
      code: "rpc_error",
      deterministicRejection: false,
      httpStatus: 504,
      message: "Таймаут записи в SAP.",
      reviewState: "unknown",
    });

    const kind = await applyWorktreeActionFailure({
      id: sampleReview.id,
      cause: uncertainCause,
      targetReviewId: sampleReview.id,
      clearEvidence: (id) => clearedEvidence.push(id),
      onUncertain: () => {
        uncertainHookCalled = true;
      },
      setReconcileBanner: (banner) => {
        reconcileBanner = banner;
      },
      setActionError: (next) => {
        actionError = next;
      },
      refreshShellMetrics: async () => {},
      reload: async () => {},
    });

    expect(kind).toBe("uncertain");
    expect(actionError).toBeNull();
    expect(uncertainHookCalled).toBe(true);
    expect(clearedEvidence).toEqual(["rev-74"]);
    expect(reconcileBanner).not.toBeNull();
    expect(reconcileBanner!.message).toContain("Таймаут записи в SAP.");
    expect(reconcileBanner!.message).toContain("Сверьте состояние в SAP и CTS.");

    const target = resolveReconcileTarget({
      workspaceId: "ws-1",
      uncertainPlanIds: new Set(),
      plans: [],
      reviewProposal: sampleReview,
    });
    expect(target).toEqual({
      kind: "method_publish",
      id: "rev-74",
      workspaceId: "ws-1",
    });
    if (target.kind !== "method_publish") {
      throw new Error(`Expected method_publish target, got ${target.kind}`);
    }

    const reconcileCalls: string[] = [];
    const reconcileClient: SapApiClient = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string) => {
        reconcileCalls.push(method);
        return {
          state: "confirmed",
          requestId: "rev-74",
          diagnostic: "Запись подтверждена в SAP.",
        };
      }) as SapApiClient["request"],
    };

    const outcome = await runAgentReviewReconcileFlow({
      client: reconcileClient,
      workspaceId: "ws-1",
      reviewId: target.id,
      signal: new AbortController().signal,
      onClearBanner: () => {
        reconcileBanner = null;
      },
    });
    expect(reconcileCalls).toEqual(["sap.agent.reconcileReview"]);
    expect(outcome.settled).toBe(true);
    expect(reconcileBanner).toBeNull();
  });

  it("clears agentPrepared and shows warning alert on stale submitReview ETag drift without reconcile banner", async () => {
    let reconcileBanner: unknown = null;
    let actionError: WorktreeActionErrorState | null = null;
    const preparedMap: Record<string, boolean> = { "rev-74": true };
    let staleHookCalled = false;

    const staleCause = new SapRpcError({
      code: "STALE_SOURCE",
      deterministicRejection: true,
      httpStatus: 409,
      message: "Метод изменился в SAP с момента последней проверки.",
      reviewState: "stale",
    });

    const kind = await applyWorktreeActionFailure({
      id: sampleReview.id,
      cause: staleCause,
      targetReviewId: sampleReview.id,
      clearEvidence: (id) => {
        delete preparedMap[id];
      },
      onStale: () => {
        staleHookCalled = true;
      },
      setReconcileBanner: (banner) => {
        reconcileBanner = banner;
      },
      setActionError: (next) => {
        actionError = next;
      },
      refreshShellMetrics: async () => {},
      reload: async () => {},
    });

    expect(kind).toBe("stale");
    expect(preparedMap["rev-74"]).toBeUndefined();
    expect(staleHookCalled).toBe(true);
    expect(reconcileBanner).toBeNull();
    expect(actionError).toEqual({
      kind: "stale",
      targetReviewId: "rev-74",
      title: "Версия в SAP изменилась",
      message: "Метод изменился в SAP с момента последней проверки.",
    });

    const staleCardHtml = renderToStaticMarkup(
      <AgentReviewCard
        canSubmit={false}
        chosenTransport="DEVK900740"
        onCancelReject={noop}
        onChooseTransport={noop}
        onDismiss={noop}
        onOpenDiff={noop}
        onPrepare={noop}
        onReconcile={noop}
        onSubmit={noop}
        pending={false}
        prepared={false}
        prepareError={{
          kind: "stale",
          message: "Метод изменился в SAP с момента последней проверки.",
          onRetry: noop,
          onDismiss: noop,
        }}
        profile={devProfile}
        reason=""
        rejecting={false}
        review={sampleReview}
        transports={sampleTransports}
      />,
    );

    expect(staleCardHtml).toContain('data-tone="warning"');
    expect(staleCardHtml).toContain("Версия в SAP изменилась");
    expect(staleCardHtml).toContain("Метод изменился в SAP с момента последней проверки.");
    expect(staleCardHtml).toContain("Повторить проверку");
    expect(staleCardHtml).toContain(">Проверить<");
    expect(staleCardHtml).not.toContain(">Подтвердить<");
    expect(staleCardHtml).not.toContain("Требуется сверка");
    expect(staleCardHtml).not.toMatch(/border-l-[234]/);
    expect(staleCardHtml).not.toContain("ZCL_DEMO_CALC");
    expect(staleCardHtml).not.toContain("CLAS");
    expect(staleCardHtml).not.toContain("100");
  });

  it("never duplicates an action error between the top SapAlert and AgentReviewCard", () => {
    const targeted: WorktreeActionErrorState = {
      kind: "pre_send",
      targetReviewId: "rev-74",
      title: "Изменения не отправлялись в SAP",
      message: "Ошибка проверки.",
    };

    // Visible review card owns the alert; top alert stays empty.
    expect(resolveWorktreeActionErrorPlacement(targeted, "rev-74")).toEqual({
      cardError: targeted,
      topError: null,
    });

    // Hidden or different review card falls back to top alert; card alert stays empty.
    expect(resolveWorktreeActionErrorPlacement(targeted, undefined)).toEqual({
      cardError: null,
      topError: targeted,
    });
    expect(resolveWorktreeActionErrorPlacement(targeted, "rev-other")).toEqual({
      cardError: null,
      topError: targeted,
    });

    // Unscoped action error always renders in the top alert only.
    const general: WorktreeActionErrorState = {
      kind: "pre_send",
      title: "Изменения не отправлялись в SAP",
      message: "Общая ошибка.",
    };
    expect(resolveWorktreeActionErrorPlacement(general, "rev-74")).toEqual({
      cardError: null,
      topError: general,
    });
  });
});

describe("failed_preflight handling in WorktreeApprovalsTab, helpers, and cards (#76)", () => {
  it("extracts failed_preflight error message and nextAction cleanly without partial_stopped hints", () => {
    const formatted = extractFailedPreflightMessage({
      code: "OPERATION_UNSUPPORTED",
      message: "Создание задачи не поддерживается.",
      detail: "Нет подходящей операции на шлюзе.",
      nextAction: "Создайте задачу вручную в SE09.",
    });
    expect(formatted).toContain("Создание задачи не поддерживается.");
    expect(formatted).toContain("Создайте задачу вручную в SE09.");
    expect(formatted).not.toContain("Повторите с упавшего шага");

    expect(extractFailedPreflightMessage("Сырой текст ошибки")).toBe("Сырой текст ошибки");
    expect(extractFailedPreflightMessage({ detail: "Детали ошибки проверки" })).toBe(
      "Детали ошибки проверки",
    );
    expect(extractFailedPreflightMessage(undefined)).toBe("Ошибка проверки до записи в SAP");
  });

  it("renders failed_preflight and unknown future states safely in MrApprovalCard, BatchApprovalCard, and operationConfirmGate", () => {
    const failedPlan: Plan = {
      id: "plan-fp-1",
      name: "sap_create_transport_task",
      state: "failed_preflight",
      preview: {},
    };
    const futurePlan = {
      id: "plan-future-1",
      name: "sap_write_source",
      state: "future_state" as Plan["state"],
      preview: {},
    } satisfies Plan;

    expect(operationConfirmGate(failedPlan, null)).toEqual({
      canConfirm: false,
      reason: "Ошибка проверки",
    });
    expect(operationConfirmGate(futurePlan, null)).toEqual({
      canConfirm: false,
      reason: "future_state",
    });

    const mrHtml = renderToStaticMarkup(
      <div>
        <MrApprovalCard
          planName="sap_create_transport_task"
          state="failed_preflight"
          title="Задача"
        />
        <MrApprovalCard
          planName="sap_write_source"
          state={"future_state" as Plan["state"]}
          title="Будущее состояние"
        />
      </div>,
    );
    expect(mrHtml).toContain("Ошибка проверки");
    expect(mrHtml).toContain('data-tone="danger"');
    expect(mrHtml).toContain("future_state");

    const batchHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={null}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={{ ...failedPlan, kind: "batch", steps: [] }}
        profile={devProfile}
        proof={null}
      />,
    );
    expect(batchHtml).toContain("Ошибка проверки");
    expect(batchHtml).toContain('data-tone="danger"');
    expect(batchHtml).not.toContain("Preflight пройден");
  });

  it("handles confirm failed_preflight outcome without uncertainPlans, reconcileBanner, or partial_stopped copy", () => {
    const removed: Array<{ id: string; state?: string | undefined }> = [];
    const uncertain: string[] = [];
    const banners: Array<unknown> = [];
    const actionErrors: Array<WorktreeActionErrorState | null> = [];
    const notifications: Array<unknown> = [];

    const notice = handleOperationConfirmFailureOutcome({
      planId: "plan-fp-confirm",
      resultState: "failed_preflight",
      resultError: {
        code: "OPERATION_UNSUPPORTED",
        message: "Создание задачи не поддерживается.",
        nextAction: "Создайте задачу вручную в SE09.",
      },
      optimisticallyRemoveApproval: (id, state) => removed.push({ id, state }),
      addUncertainPlan: (id) => uncertain.push(id),
      setReconcileBanner: (banner) => banners.push(banner),
      setActionError: (err) => actionErrors.push(err),
      notify: (n) => notifications.push(n),
    });

    expect(notice).toBeUndefined();
    expect(removed).toEqual([{ id: "plan-fp-confirm", state: "failed_preflight" }]);
    expect(uncertain).toEqual([]);
    expect(banners).toEqual([]);
    expect(actionErrors).toEqual([
      {
        kind: "pre_send",
        title: "Ошибка проверки до записи в SAP",
        message: "Создание задачи не поддерживается. Создайте задачу вручную в SE09.",
      },
    ]);
    expect(actionErrors[0]?.message).not.toContain("Повторите с упавшего шага");
    expect(notifications).toHaveLength(1);
  });

  it("WorktreeActionErrorAlert delegates dismiss control to SapAlert with unified 1px border", () => {
    const html = renderToStaticMarkup(
      <WorktreeActionErrorAlert
        kind="pre_send"
        message="Синтаксическая ошибка в ZCL_DEMO."
        onAction={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(html).toContain('data-slot="sap-alert-dismiss"');
    expect(html).toContain('aria-label="Закрыть предупреждение"');
    expect(html).toContain("Повторить проверку");
    expect(html).not.toMatch(/\bborder-l-[234]\b/);
  });
});

describe("Issue #78: clamped overflow measurement and SSR safety", () => {
  it("enforces OVERFLOW_TOLERANCE_PX = 1 for subpixel and fractional DPI scaling", () => {
    expect(OVERFLOW_TOLERANCE_PX).toBe(1);
    expect(hasClampedOverflow(100, 100)).toBe(false);
    expect(hasClampedOverflow(101, 100)).toBe(false);
    expect(hasClampedOverflow(102, 100)).toBe(true);
  });

  it("measures collapsed, hidden, and expanded cloned elements cleanly", () => {
    expect(
      measureClampedOverflow(null, { expanded: false, clampClassName: "line-clamp-2" }),
    ).toBeNull();

    const hiddenEl = { clientWidth: 0 } as unknown as HTMLElement;
    expect(
      measureClampedOverflow(hiddenEl, { expanded: false, clampClassName: "line-clamp-2" }),
    ).toBeNull();

    const collapsedOk = {
      clientWidth: 320,
      scrollHeight: 33,
      clientHeight: 32,
    } as unknown as HTMLElement;
    expect(
      measureClampedOverflow(collapsedOk, { expanded: false, clampClassName: "line-clamp-2" }),
    ).toBe(false);

    const collapsedOverflow = {
      clientWidth: 320,
      scrollHeight: 48,
      clientHeight: 32,
    } as unknown as HTMLElement;
    expect(
      measureClampedOverflow(collapsedOverflow, {
        expanded: false,
        clampClassName: "line-clamp-2",
      }),
    ).toBe(true);

    const appended: unknown[] = [];
    let removed = false;
    const addedClasses: string[] = [];
    const removedAttrs: string[] = [];
    const setAttrs: Array<[string, string]> = [];
    const cloneStub = {
      style: {} as CSSStyleDeclaration,
      classList: { add: (...tokens: string[]) => addedClasses.push(...tokens) },
      removeAttribute: (name: string) => removedAttrs.push(name),
      setAttribute: (name: string, value: string) => setAttrs.push([name, value]),
      remove: () => {
        removed = true;
      },
      scrollHeight: 54,
      clientHeight: 32,
    };
    const expandedEl = {
      clientWidth: 320,
      parentElement: {
        appendChild: (node: unknown) => {
          appended.push(node);
          return node;
        },
      },
      getBoundingClientRect: () => ({ width: 320 }),
      cloneNode: () => cloneStub,
    } as unknown as HTMLElement;

    expect(
      measureClampedOverflow(expandedEl, { expanded: true, clampClassName: "line-clamp-2" }),
    ).toBe(true);
    expect(appended).toEqual([cloneStub]);
    expect(removed).toBe(true);
    expect(addedClasses).toEqual(["line-clamp-2"]);
    expect(removedAttrs).toEqual(["id"]);
    expect(setAttrs).toEqual([["aria-hidden", "true"]]);
    expect(cloneStub.style.position).toBe("fixed");
    expect(cloneStub.style.visibility).toBe("hidden");
    expect(cloneStub.style.width).toBe("320px");
  });

  it("renders PublicationsHistorySection via SSR without ResizeObserver or useLayoutEffect warnings", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const longError = `${"E".repeat(160)}\nLine 2\nLine 3`;
      const html = renderToStaticMarkup(
        <PublicationsHistorySection
          filter=""
          history={{
            workspaceId: "ws-ssr",
            worktreeName: "wt-ssr",
            branch: "main",
            system: "DEV",
            client: "100",
            summary: {
              publishedCount: 0,
              errorCount: 1,
              rejectedCount: 0,
              objectCount: 0,
              objects: [],
              transports: [],
              markdown: "",
            },
            entries: [
              {
                id: "hist-err-ssr",
                kind: "operation",
                status: "error",
                timestamp: "2026-12-10T08:00:00.000Z",
                title: "Ошибка активации ZCL_SSR",
                description: "",
                operation: "sap_activate",
                objectType: "CLAS",
                objectName: "ZCL_SSR",
                method: null,
                blocks: [],
                transport: "DEVK900101",
                task: null,
                localPath: null,
                diffPlanId: null,
                diffAvailable: false,
                diffStats: null,
                errorMessage: longError,
                steps: [],
              },
            ],
          }}
          nav={{
            openDiff: () => {},
            openInspector: () => {},
            openTable: () => {},
            openHistory: () => {},
            openObjectDefinition: () => {},
            openWorktreeTab: () => {},
            openOperations: () => {},
            openRepository: () => {},
            openLocalFile: () => {},
            openSettings: () => {},
            insertChatReference: () => {},
            requestMaximize: () => {},
            refreshShellMetrics: () => Promise.resolve(),
          }}
          onOpenDiff={() => {}}
          view="confirmed"
        />,
      );

      expect(html).toContain('data-slot="sap-publication-error"');
      expect(html).toContain("whitespace-pre-wrap");
      expect(html).toContain("line-clamp-2");
      expect(html).not.toContain("Подробнее");
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe("Open SAP PRs in Pending tab (Issue #84)", () => {
  const makePr = (overrides: Partial<SapPullRequest> = {}): SapPullRequest => ({
    id: "pr-42",
    number: 42,
    repository: "sap-pr/dev-erp",
    workspaceId: "ws-pr-84",
    profileId: "dev-erp",
    baseEnv: "DEV",
    title: "Проверка кредитного лимита в заказах",
    body: "Скорректирована проверка доступного лимита при сохранении документа.",
    state: "open",
    resolvedTransport: "DEVK900123",
    additions: 88,
    deletions: 12,
    commits: [],
    createdAt: "2026-12-17T09:45:00.000Z",
    updatedAt: "2026-12-17T10:00:00.000Z",
    ...overrides,
  });

  it("extends resolveWorktreeApprovalsCount with optional openSapPrCount while preserving 2-arg compatibility", () => {
    const store = createSapStore();
    store.getState().applyStatusPatch("ws-pr-84", { pendingApprovals: 1 });
    const slice = store.getState().byWorkspaceId["ws-pr-84"] ?? null;
    const ws: Workspace = {
      workspaceId: "ws-pr-84",
      profile: { id: "dev-erp", system: "S4D", client: "100", label: "DEV" },
      transports: [],
    };
    expect(resolveWorktreeApprovalsCount(slice, ws)).toBe(1);
    expect(resolveWorktreeApprovalsCount(slice, ws, 2)).toBe(3);
  });

  it("renders PrPendingCard cleanly with Takt Classic invariants and handles $NEW_TRANSPORT, draft, stack, merging, needs_attention", () => {
    const html = renderToStaticMarkup(
      <PrPendingCard onOpenDiff={() => {}} onOpenPr={() => {}} pr={makePr()} />,
    );
    expect(html).toContain("#42");
    expect(html).toContain("Проверка кредитного лимита в заказах");
    expect(html).toContain("SAP PR");
    expect(html).toContain("DEV");
    expect(html).toContain("DEVK900123");
    expect(html).toContain("+88");
    expect(html).toContain("-12");
    expect(html).toContain("Diff");
    expect(html).toContain("Открыть PR");
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toMatch(/[·•]/);
    expect(html).not.toContain("DEV/100");
    expect(html).not.toContain("QAS");

    // $NEW_TRANSPORT renders a human label and never leaks raw sentinel text.
    const newTransportHtml = renderToStaticMarkup(
      <PrPendingCard
        onOpenDiff={() => {}}
        onOpenPr={() => {}}
        pr={makePr({
          resolvedTransport: undefined,
          transport: "$NEW_TRANSPORT",
          isDraft: true,
          dependsOnNumber: 40,
          checks: [{ kind: "atc", status: "failure" }],
        })}
      />,
    );
    expect(newTransportHtml).toContain("Новый транспорт");
    expect(newTransportHtml).toContain("Черновик");
    expect(newTransportHtml).toContain("После #40");
    expect(newTransportHtml).toContain("Ошибки проверок: 1");
    expect(newTransportHtml).not.toContain("$NEW_TRANSPORT");

    const attentionHtml = renderToStaticMarkup(
      <PrPendingCard
        onOpenDiff={() => {}}
        onOpenPr={() => {}}
        pr={makePr({
          state: "needs_attention",
          reconcileReport: { checkedAt: "2026-12-17T10:00:00.000Z", summary: "Нужна сверка CTS" },
        })}
      />,
    );
    expect(attentionHtml).toContain("Требует внимания");
    expect(attentionHtml).toContain("Нужна сверка CTS");
  });

  it("filters PRs by number, title, branch, and transport and classifies unsupported sap.pr.list errors", () => {
    const pr = makePr({ branch: "feat/credit-limit" });
    expect(matchesSapPrFilter(pr, "")).toBe(true);
    expect(matchesSapPrFilter(pr, "pr#42")).toBe(true);
    expect(matchesSapPrFilter(pr, "#42")).toBe(true);
    expect(matchesSapPrFilter(pr, "кредитного")).toBe(true);
    expect(matchesSapPrFilter(pr, "credit-limit")).toBe(true);
    expect(matchesSapPrFilter(pr, "devk900123")).toBe(true);
    expect(matchesSapPrFilter(pr, "nonexistent")).toBe(false);

    expect(
      isSapPrListUnsupportedError(
        new SapRpcError({
          message: "unknown",
          code: "METHOD_NOT_FOUND",
          httpStatus: 404,
          deterministicRejection: true,
        }),
      ),
    ).toBe(true);
    expect(isSapPrListUnsupportedError(new Error("Unknown RPC method: sap.pr.list"))).toBe(true);
    expect(isSapPrListUnsupportedError(new Error("SAP backend timeout"))).toBe(false);
  });
});

describe("Partial-write history card and clean cancel entries (Issue #86)", () => {
  it("renders collapsed partial_write_possible card without ABAP names, calm cancelled card, and excludes cancelled from error filter count", () => {
    const history: SapPublicationsHistoryResult = {
      workspaceId: "ws-issue86",
      worktreeName: "wt-issue86",
      branch: "fix/issue86",
      system: "DEV",
      client: "100",
      summary: {
        publishedCount: 1,
        partialWriteCount: 1,
        cancelledCount: 1,
        errorCount: 0,
        rejectedCount: 0,
        objectCount: 0,
        objects: [],
        transports: [],
        markdown: "",
      },
      entries: [
        {
          id: "pw-1",
          kind: "batch",
          status: "partial_write_possible",
          timestamp: "2026-12-17T09:48:00.000Z",
          title: "Обновить расчёт скидки в заказах",
          description: "",
          operation: "sap_publish_batch",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_DISCOUNT",
          method: null,
          blocks: [],
          transport: "DEVK900184",
          task: null,
          localPath: null,
          diffPlanId: "pw-1",
          diffAvailable: false,
          diffStats: null,
          errorMessage: "Отменено на этапе записи. Нужна сверка с SAP и CTS.",
          mutationMayHaveOccurred: true,
          canReconcile: true,
          remainingStepCount: 2,
          steps: [
            {
              index: 0,
              operation: "sap_create_transport",
              title: "Создание запроса",
              objectType: null,
              objectName: null,
              method: null,
              blocks: [],
              status: "published",
              transport: "DEVK900184",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
            {
              index: 1,
              operation: "sap_write_source",
              title: "Запись изменений в DEV",
              objectType: "CLAS",
              objectName: "ZCL_ORDER_DISCOUNT",
              method: null,
              blocks: [],
              status: "unknown",
              transport: "DEVK900184",
              task: null,
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
          ],
        },
        {
          id: "cancel-1",
          kind: "operation",
          status: "cancelled",
          timestamp: "2026-12-17T09:00:00.000Z",
          title: "Проверка прав доступа к таблице скидок",
          description: "",
          operation: "sap_write_source",
          objectType: "CLAS",
          objectName: "ZCL_DISCOUNT_AUTH",
          method: null,
          blocks: [],
          transport: null,
          task: null,
          localPath: null,
          diffPlanId: null,
          diffAvailable: false,
          diffStats: null,
          errorMessage: "Отменено до начала записи в SAP. Изменений в системе нет.",
          mutationMayHaveOccurred: false,
          canReconcile: false,
          steps: [],
        },
      ],
    };

    const noop = () => {};
    const html = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={history}
        nav={{
          openDiff: noop,
          openInspector: noop,
          openTable: noop,
          openHistory: noop,
          openObjectDefinition: noop,
          openWorktreeTab: noop,
          openOperations: noop,
          openRepository: noop,
          openLocalFile: noop,
          openSettings: noop,
          insertChatReference: noop,
          requestMaximize: noop,
          refreshShellMetrics: () => Promise.resolve(),
        }}
        onOpenDiff={() => {}}
        view="confirmed"
        workspaceId="ws-issue86"
      />,
    );

    expect(html).toContain("Обновить расчёт скидки в заказах");
    expect(html).toContain("Возможна частичная запись");
    expect(html).toContain("DEVK900184");
    expect(html).toContain("Отменено на этапе записи. Нужна сверка с SAP и CTS.");
    expect(html).toContain("Проверка прав доступа к таблице скидок");
    expect(html).toContain("Отменено");
    expect(html).toContain("Отменено до начала записи в SAP. Изменений в системе нет.");
    expect(html).toContain("Ошибки (1)");
    expect(html).not.toContain("ZCL_ORDER_DISCOUNT");
    expect(html).not.toContain("ZCL_DISCOUNT_AUTH");
    expect(html).not.toContain('data-slot="sap-publication-error"');
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toContain("DEV/100");
  });
});
