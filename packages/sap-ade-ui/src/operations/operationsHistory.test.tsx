import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { createSapApiClient } from "../core/sapApiClient";
import type {
  AuditEvent,
  DryRunPreviewResult,
  EnvPolicyStatus,
  PendingPolicyRelaxation,
} from "../core/models";
import {
  AuditEventRow,
  PolicyStatusCard,
  auditKindLabel,
  auditOutcomeMeta,
  formatAuditTarget,
  policyDecisionMeta,
} from "./OperationsHistoryTab";

const sampleEvent: AuditEvent = {
  schemaVersion: 1,
  id: "ev-1",
  timestamp: "2026-12-08T15:00:00.000Z",
  actor: "agent",
  kind: "confirm",
  threadId: "thread-audit-9",
  worktreeId: "wt-1",
  profileId: "p-dev",
  system: "erp-dev-100",
  client: "100",
  env: "DEV",
  tool: "sap.operations.confirm",
  operation: "sap_write_source",
  target: { type: "CLASS", name: "ZCL_DEMO", method: "RUN" },
  proposalId: "proposal-abcdef123456",
  ctsReceipt: { transport: "DEVK900100", task: "DEVK900101", status: "confirmed" },
  decision: "confirm",
  outcome: "confirmed",
  durationMs: 245,
};

const sampleRelaxation: PendingPolicyRelaxation = {
  id: "relax-1",
  env: "PRD",
  scope: "category",
  key: "write",
  from: "deny",
  to: "confirm",
  candidateDigest: "abc123",
  sourcePath: ".sap-ade-policy.json",
  detectedAt: "2026-12-08T15:00:00.000Z",
};

const samplePolicyStatus: EnvPolicyStatus = {
  workspaceId: "wt-1",
  env: "PRD",
  effectivePolicy: {
    schemaVersion: 1,
    environments: {
      DEV: {
        read: "allow",
        dryRun: "allow",
        local: "allow",
        write: "confirm",
        cts: "confirm",
        destructive: "confirm",
        operations: {},
      },
      TEST: {
        read: "allow",
        dryRun: "allow",
        local: "allow",
        write: "confirm",
        cts: "confirm",
        destructive: "deny",
        operations: {},
      },
      PRD: {
        read: "allow",
        dryRun: "allow",
        local: "confirm",
        write: "deny",
        cts: "deny",
        destructive: "deny",
        operations: {},
      },
    },
  },
  sourcePath: ".sap-ade-policy.json",
  localFilePresent: true,
  fileDigest: "digest-1",
  parseError: null,
  pendingRelaxations: [sampleRelaxation],
  approvedRelaxationCount: 0,
};

describe("operations history and monotonic policy UI", () => {
  it("formats audit labels, outcomes, decisions, and target summaries", () => {
    expect(auditKindLabel("dry_run")).toBe("Dry-run");
    expect(auditKindLabel("cts")).toBe("CTS");
    expect(auditOutcomeMeta("denied")).toEqual({ label: "Запрещено", variant: "error" });
    expect(policyDecisionMeta("deny")).toEqual({ label: "deny", variant: "error" });
    expect(formatAuditTarget(sampleEvent)).toBe("CLASS ZCL_DEMO RUN");
  });

  it("renders end-to-end trace fields in AuditEventRow", () => {
    const html = renderToStaticMarkup(
      <ul>
        <AuditEventRow event={sampleEvent} onSelectThread={() => {}} />
      </ul>,
    );
    expect(html).toContain("Агент");
    expect(html).toContain("Подтверждение");
    expect(html).toContain("DEV");
    expect(html).toContain("CLASS ZCL_DEMO RUN");
    expect(html).toContain("DEVK900100 / DEVK900101");
    expect(html).toContain("thread:");
    expect(html).toContain("plan:");
    expect(html).toContain("245 мс");
  });

  it("renders effective envPolicy badges and blocked relaxation confirmation controls in PolicyStatusCard", () => {
    const html = renderToStaticMarkup(
      <PolicyStatusCard
        busy={false}
        onApprove={() => {}}
        onReject={() => {}}
        status={samplePolicyStatus}
      />,
    );
    expect(html).toContain("Политика среды (монотонная)");
    expect(html).toContain("PRD");
    expect(html).toContain("Заблокировано ослабление политики");
    expect(html).toContain("deny → confirm");
    expect(html).toContain("Подтвердить ослабление");
    expect(html).toContain("Отклонить");
  });

  it("normalizes legacy QAS audit events and policy.status payloads to TEST", () => {
    const legacyEvent = { ...sampleEvent, env: "QAS" } as unknown as AuditEvent;
    const rowHtml = renderToStaticMarkup(
      <ul>
        <AuditEventRow event={legacyEvent} />
      </ul>,
    );
    expect(rowHtml).toContain("TEST");
    expect(rowHtml).not.toContain("QAS");

    const legacyPolicy = {
      ...samplePolicyStatus,
      env: "QAS",
      effectivePolicy: {
        schemaVersion: 1,
        environments: {
          DEV: samplePolicyStatus.effectivePolicy.environments.DEV,
          QAS: samplePolicyStatus.effectivePolicy.environments.TEST,
          PRD: samplePolicyStatus.effectivePolicy.environments.PRD,
        },
      },
      pendingRelaxations: [{ ...sampleRelaxation, env: "QAS" }],
    } as unknown as EnvPolicyStatus;
    const policyHtml = renderToStaticMarkup(
      <PolicyStatusCard
        busy={false}
        onApprove={() => {}}
        onReject={() => {}}
        status={legacyPolicy}
      />,
    );
    expect(policyHtml).toContain("TEST");
    expect(policyHtml).not.toContain("QAS");
  });

  it("supports sap.audit.list, sap.operations.dryRun, and sap.policy.* RPC contracts on SapApiClient", async () => {
    const dryRunPayload: DryRunPreviewResult = {
      dryRun: true,
      name: "sap_write_source",
      env: "PRD",
      policyDecision: "deny",
      canPropose: false,
      summary: { target: { type: "REPORT", name: "ZTEST" } },
      target: { type: "REPORT", name: "ZTEST" },
      transport: "PRDK900001",
      argsDigest: "a".repeat(64),
      preflightDigest: "b".repeat(64),
      preview: { diff: "+WRITE 1." },
      warnings: [],
      checkedAt: "2026-12-08T15:00:00.000Z",
    };

    const client = createSapApiClient(
      { environmentId: "test", httpBaseUrl: "https://t3.example" },
      {
        fetch: (async (input: RequestInfo | URL) => {
          const method = String(input).split("/").at(-1);
          const data =
            method === "sap.audit.list"
              ? {
                  schemaVersion: 1,
                  events: [sampleEvent],
                  total: 1,
                  hasMore: false,
                  facets: {
                    threads: ["thread-audit-9"],
                    tools: ["sap.operations.confirm"],
                    operations: ["sap_write_source"],
                  },
                }
              : method === "sap.operations.dryRun"
                ? dryRunPayload
                : samplePolicyStatus;
          return new Response(JSON.stringify({ ok: true, data }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }) as typeof fetch,
      },
    );

    const history = await client.request("sap.audit.list", {
      workspaceId: "wt-1",
      threadId: "thread-audit-9",
      env: "DEV",
    });
    expect(history.total).toBe(1);
    expect(history.events[0]?.ctsReceipt?.task).toBe("DEVK900101");

    const dryRun = await client.request("sap.operations.dryRun", {
      workspaceId: "wt-1",
      name: "sap_write_source",
      args: { type: "REPORT", name: "ZTEST", source: "WRITE 1." },
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.policyDecision).toBe("deny");
    expect(dryRun.canPropose).toBe(false);

    const policy = await client.request("sap.policy.status", { workspaceId: "wt-1" });
    expect(policy.pendingRelaxations).toHaveLength(1);

    const approved = await client.request("sap.policy.approveRelaxation", {
      workspaceId: "wt-1",
      relaxationId: "relax-1",
      candidateDigest: "abc123",
      confirmed: true,
    });
    expect(approved.env).toBe("PRD");
  });
});
