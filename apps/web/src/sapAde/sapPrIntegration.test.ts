import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { selectActiveJobForPr, selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it } from "vite-plus/test";
import { isSapMarkdownHref, parseSapUri } from "./sapLinks";
import { getSapMcpAppMetadata, isSapPrCardMcpApp, SAP_PR_CARD_RESOURCE_URI } from "./sapMcpApps";

describe("SAP PR web integration (links & MCP app routing)", () => {
  it("parses canonical sap://pr/<number> and sap://pr/<profileId>/<number> deep links and rejects invalid URIs", () => {
    expect(parseSapUri("sap://pr/42")).toEqual({ kind: "pr", prNumber: 42 });
    expect(parseSapUri("sap://pr/dev-main/42")).toEqual({
      kind: "pr",
      prNumber: 42,
      profileId: "dev-main",
    });
    expect(parseSapUri("sap://pr/7?profile=erp-dev")).toEqual({
      kind: "pr",
      prNumber: 7,
      profileId: "erp-dev",
    });

    expect(isSapMarkdownHref("sap://pr/42")).toBe(true);
    expect(isSapMarkdownHref("sap://pr/dev-main/42")).toBe(true);

    expect(parseSapUri("sap://pr/0")).toBeNull();
    expect(parseSapUri("sap://pr/-5")).toBeNull();
    expect(parseSapUri("sap://pr/abc")).toBeNull();
    expect(parseSapUri("sap://pr/../42")).toBeNull();
    expect(parseSapUri("sap://pr/dev/42/extra")).toBeNull();
    expect(isSapMarkdownHref("sap://pr/0")).toBe(false);
  });

  it("recognizes ui://sap-ade/sap-pr-card as native SAP PR card MCP app", () => {
    const app = { resourceUri: SAP_PR_CARD_RESOURCE_URI, server: "sap-ade" };
    expect(isSapPrCardMcpApp(app)).toBe(true);
    expect(isSapPrCardMcpApp({ resourceUri: "ui://sap-ade/sap-pr-card?pr=2" })).toBe(true);
    expect(isSapPrCardMcpApp({ resourceUri: "ui://sap-ade/table-preview" })).toBe(false);
    expect(getSapMcpAppMetadata(app)).toEqual({
      resourceUri: SAP_PR_CARD_RESOURCE_URI,
      title: "SAP Pull Request",
      kind: "sap-pr-card",
    });
  });

  it("syncs global sapStore PR & job state across events without unmount loss", () => {
    const envId = EnvironmentId.make("env-test");
    const threadId = ThreadId.make("thread-test");
    expect(envId).toBe("env-test");
    expect(threadId).toBe("thread-test");

    useSapStore.getState().applyPrEvent({
      prId: "pr-web-1",
      pr: {
        id: "pr-web-1",
        number: 101,
        repository: "sap-pr/dev-main",
        workspaceId: "ws-web-1",
        profileId: "dev-main",
        baseEnv: "DEV",
        title: "Web PR test",
        state: "merging",
        commits: [],
        createdAt: "2026-12-16T08:00:00.000Z",
        updatedAt: "2026-12-16T08:10:00.000Z",
      },
    });
    useSapStore.getState().applyJobEvent({
      job: {
        id: "job-web-1",
        kind: "pr_merge",
        workspaceId: "ws-web-1",
        profileId: "dev-main",
        prId: "pr-web-1",
        prNumber: 101,
        commitOid: "1234567",
        state: "running",
        phase: "executing",
        label: "Запись (1/3)",
        completedSteps: 1,
        totalSteps: 3,
        pct: 33,
        startedAt: "2026-12-16T08:09:00.000Z",
        updatedAt: "2026-12-16T08:10:00.000Z",
      },
    });

    const pr = selectSapPrByNumber(useSapStore.getState(), 101, { profileId: "dev-main" });
    const job = selectActiveJobForPr(useSapStore.getState(), { prId: "pr-web-1" });
    expect(pr?.state).toBe("merging");
    expect(job?.pct).toBe(33);
  });
});
