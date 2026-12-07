import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { AvailableProfile, BatchStep, Collision, Plan, TargetProfile } from "../core/models";
import type { SapRollbackPreviewResult } from "../core/sapRpcTypes";
import { AgentReviewCard } from "./AgentReviewCard";
import { SapWorktreePane } from "./index";
import { AttachmentPicker } from "./WorktreeAttachmentCard";
import { BatchApprovalCard } from "./BatchApprovalCard";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { RollbackReview } from "./LocalRollbackView";
import { MrApprovalCard } from "./MrApprovalCard";
import { ObjectFooterCard } from "./ObjectFooterCard";
import { PublishSafetyAlerts } from "./WorktreePublishWizard";
import {
  argsFileMissing,
  attachmentProfileOptions,
  attachParams,
  batchRecovery,
  collisionEntries,
  isUncertainFailure,
  isUncertainState,
  mergeChangeCatalogue,
  operationConfirmGate,
  publishGate,
  rollbackGate,
  selectedChangesOf,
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
    expect(first?.label).toContain("ERP/100");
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

  it("renders one warning line per colliding sibling object", () => {
    const html = renderToStaticMarkup(<CollisionRadarBanner collisions={collisions} />);
    expect(html).toContain("Пересечение с другим worktree");
    expect(html).toContain("CLAS · ZCL_A · RUN, SAVE · feature-other");
  });

  it("stays empty when the radar has no collisions", () => {
    expect(collisionEntries([])).toEqual([]);
    expect(renderToStaticMarkup(<CollisionRadarBanner collisions={[]} />)).toBe("");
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

  it("renders a disabled confirm action until the proof exists", () => {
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
    const confirmButton = html.match(/<button[^>]*>Подтвердить<\/button>/);
    expect(confirmButton?.[0]).toContain('disabled=""');
    expect(html).toContain("Откройте Diff SAP");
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

  it("renders the prepare-remaining action with the remaining count", () => {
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
    expect(html).toContain("Подготовить оставшиеся (2)");
    expect(html).toContain("Шаг 2");
  });
});

describe("local rollback confirmation", () => {
  const preview: SapRollbackPreviewResult = {
    files: [
      { path: "src/zcl_a.clas.abap", sha: "0123456789abcdef" },
      { path: "src/zcl_b.clas.abap", sha: "fedcba9876543210" },
    ],
    token: "rollback-token",
    total: 2,
  };

  it("requires a token and at least one fingerprinted file", () => {
    expect(rollbackGate(null).canApply).toBe(false);
    expect(rollbackGate({ files: [], token: "t", total: 0 }).canApply).toBe(false);
    expect(rollbackGate({ files: preview.files, token: "", total: 2 }).canApply).toBe(false);
    expect(rollbackGate(preview)).toEqual({ canApply: true, count: 2, reason: "" });
  });

  it("lists fingerprint-verified paths before the destructive apply", () => {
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
          { number: "DEVK900123", status: "D", text: "SAP ADE task" },
          { number: "DEVK900124", status: "D", text: "Second" },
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
      sha: `${index}`.padStart(16, "0"),
    }));
    const html = renderToStaticMarkup(
      <RollbackReview
        offset={50}
        onOffset={() => {}}
        preview={{ files, token: "t", total: 120 }}
      />,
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
      setTaskCloseMode() {},
      async refreshShellMetrics() {},
    };
    const element = SapWorktreePane({
      activeTab: "objects",
      attachable: null,
      client: { request: async () => ({}) } as unknown as SapApiClient,
      nav,
      objectFilter: "",
      taskCloseMode: null,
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
        preview={{ reviewDigest: "c".repeat(64), token: "t", warnings: ["SAP предупреждает"] }}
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
    const actions = (card.props as { actions?: ReactNode }).actions;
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
    walk(actions);
    const reject = buttons.find((button) => button.props.children === "Отклонить");
    expect(reject).toBeDefined();
    reject?.props.onClick?.();
    expect(started).toBe(1);
    expect(confirmed).toBe(0);
  });
});

describe("local change catalogue", () => {
  it("resolves selected files from pages that are no longer loaded", () => {
    const first = {
      group: "new" as const,
      objectName: "ZCL_A",
      objectType: "CLAS",
      path: "src/a.clas.abap",
    };
    const second = {
      group: "new" as const,
      objectName: "ZCL_B",
      objectType: "CLAS",
      path: "src/b.clas.abap",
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
    }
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
  });
});
