import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { AvailableProfile, BatchStep, Collision, Plan, TargetProfile } from "../core/models";
import type { SapRollbackPreviewResult } from "../core/sapRpcTypes";
import { AttachmentPicker } from "./WorktreeAttachmentCard";
import { BatchApprovalCard } from "./BatchApprovalCard";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { RollbackReview } from "./LocalRollbackView";
import { MrApprovalCard } from "./MrApprovalCard";
import {
  attachmentProfileOptions,
  attachParams,
  batchRecovery,
  collisionEntries,
  operationConfirmGate,
  publishGate,
  rollbackGate,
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
  const proof = { reviewDigest: "a".repeat(64), token: "token-1" };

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
        onCancelReject={() => {}}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onReject={() => {}}
        onResolve={() => {}}
        plan={batchPlan({ canPrepareRemaining: false, failedStepIndex: null, state: "pending" })}
        profile={devProfile}
        proof={null}
        rejecting={false}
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
        onCancelReject={() => {}}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onPrepareRemaining={() => {}}
        onReject={() => {}}
        onResolve={() => {}}
        plan={batchPlan()}
        profile={devProfile}
        proof={null}
        rejecting={false}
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
