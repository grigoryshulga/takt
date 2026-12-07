import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAdeThreadIssueSummary } from "../core/wave1Contracts";
import { postTaskCloseToJira, resolveFallbackJiraKey } from "./TaskCloseModal";
import { TransportAddView, formatJiraTransportDescription } from "./TransportAddView";

function createStubClient(
  handler: (method: string, params: unknown) => Promise<unknown> = () =>
    Promise.reject(new Error("Unexpected RPC call")),
): SapApiClient {
  return {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

function makeWorkspace(issues?: readonly SapAdeThreadIssueSummary[]): Workspace {
  const base: Workspace & { readonly issues?: readonly SapAdeThreadIssueSummary[] | undefined } = {
    workspaceId: "ws-1",
    profile: { id: "dev", system: "S4D", client: "100", label: "DEV" },
    transports: [],
    ...(issues ? { issues } : {}),
  };
  return base;
}

describe("formatJiraTransportDescription", () => {
  it("formats displayKey and title within the 60-character SAP E07T-AS4TEXT limit", () => {
    const longTitle =
      "Implement   automated   pricing\ncondition   check   for   SD   sales   orders   in   ZCL_PRICING";
    const formatted = formatJiraTransportDescription({
      displayKey: "ERP-4210",
      title: longTitle,
    });
    expect(formatted.length).toBeLessThanOrEqual(60);
    expect(formatted.startsWith("ERP-4210: Implement automated pricing")).toBe(true);
    expect(formatted).not.toContain("\n");
    expect(formatted).not.toContain("  ");
    expect(formatted.endsWith(" ")).toBe(false);
  });

  it("handles missing title, missing displayKey, and null issues", () => {
    expect(formatJiraTransportDescription({ displayKey: "ERP-12", title: "" })).toBe("ERP-12");
    expect(formatJiraTransportDescription({ displayKey: "  ", title: "Ignored" })).toBe("");
    expect(formatJiraTransportDescription(null)).toBe("");
    expect(formatJiraTransportDescription(undefined)).toBe("");
  });
});

describe("TransportAddView Jira pre-fill", () => {
  it("pre-fills Описание запроса in create mode from workspace.issues[0]", () => {
    const workspace = makeWorkspace([
      {
        tracker: "jira",
        displayKey: "SAP-108",
        title: "Fix pricing exit in ZCL_ORDER",
      },
    ]);
    const html = renderToStaticMarkup(
      <TransportAddView
        client={createStubClient()}
        initialMode="create"
        onBound={() => {}}
        onCancel={() => {}}
        onCreated={() => {}}
        onRefresh={() => {}}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('value="SAP-108: Fix pricing exit in ZCL_ORDER"');
  });

  it("prefers explicit linkedIssue prop over workspace.issues[0]", () => {
    const workspace = makeWorkspace([
      { tracker: "jira", displayKey: "SAP-100", title: "Fallback issue" },
    ]);
    const html = renderToStaticMarkup(
      <TransportAddView
        client={createStubClient()}
        initialMode="create"
        linkedIssue={{ tracker: "jira", displayKey: "SAP-200", title: "Explicit linked issue" }}
        onBound={() => {}}
        onCancel={() => {}}
        onCreated={() => {}}
        onRefresh={() => {}}
        workspace={workspace}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('value="SAP-200: Explicit linked issue"');
  });
});

describe("TaskCloseModal Jira fallback and postToJira helper", () => {
  it("resolves fallback Jira key in priority order: suggested -> linkedIssues -> previewIssues -> storeIssues", () => {
    expect(
      resolveFallbackJiraKey({
        suggestedJiraKey: "ERP-1",
        linkedIssues: [{ tracker: "jira", displayKey: "ERP-2", title: "Linked" }],
      }),
    ).toBe("ERP-1");

    expect(
      resolveFallbackJiraKey({
        suggestedJiraKey: "",
        linkedIssues: [{ tracker: "jira", displayKey: "ERP-2", title: "Linked" }],
        previewIssues: [{ tracker: "jira", displayKey: "ERP-3", title: "Preview" }],
      }),
    ).toBe("ERP-2");

    expect(
      resolveFallbackJiraKey({
        suggestedJiraKey: undefined,
        previewIssues: [{ tracker: "jira", displayKey: "ERP-3", title: "Preview" }],
        storeIssues: [{ tracker: "jira", displayKey: "ERP-4", title: "Store" }],
      }),
    ).toBe("ERP-3");

    expect(
      resolveFallbackJiraKey({
        storeIssues: [{ tracker: "jira", displayKey: "ERP-4", title: "Store" }],
      }),
    ).toBe("ERP-4");
  });

  it("dispatches sap.taskClose.postToJira with confirmed: true and handles errors cleanly", async () => {
    const spy = vi.fn(async (method: string, params: unknown) => {
      expect(method).toBe("sap.taskClose.postToJira");
      expect(params).toEqual({
        workspaceId: "ws-close",
        jiraKey: "ERP-99",
        markdown: "# Итог\n- ZCL_DEMO",
        confirmed: true,
      });
      return { posted: true, jiraKey: "ERP-99", commentId: "c-1" };
    });

    const result = await postTaskCloseToJira(createStubClient(spy), {
      workspaceId: "ws-close",
      jiraKey: "ERP-99",
      markdown: "# Итог\n- ZCL_DEMO",
      confirmed: true,
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ posted: true, jiraKey: "ERP-99", commentId: "c-1" });

    const failingClient = createStubClient(async () => {
      throw new Error("Jira token expired");
    });
    await expect(
      postTaskCloseToJira(failingClient, {
        workspaceId: "ws-close",
        jiraKey: "ERP-99",
        markdown: "# Итог",
        confirmed: true,
      }),
    ).rejects.toThrow("Jira token expired");
  });
});
