import { describe, expect, it } from "@effect/vitest";

import {
  createSapAdeUiContextStore,
  enrichSapTaskContextMcpResponse,
  normalizeUiContextEnvironment,
  sanitizeSapUiContextInput,
} from "./uiContextStore.ts";

describe("SAP ADE UI context store & MCP enrichment", () => {
  it("normalizes landscape environments to pure DEV / TEST / PROD without QAS or mandant", () => {
    expect(normalizeUiContextEnvironment("DEV")).toBe("DEV");
    expect(normalizeUiContextEnvironment("QAS")).toBe("TEST");
    expect(normalizeUiContextEnvironment("qa")).toBe("TEST");
    expect(normalizeUiContextEnvironment("TEST")).toBe("TEST");
    expect(normalizeUiContextEnvironment("PRD")).toBe("PROD");
    expect(normalizeUiContextEnvironment("PROD")).toBe("PROD");
    expect(normalizeUiContextEnvironment("unknown")).toBeUndefined();
  });

  it("sanitizes payloads, prefers threadId lookup over workspaceId, and clears workspace entries", () => {
    const store = createSapAdeUiContextStore(2);

    const recA = sanitizeSapUiContextInput({
      workspaceId: "wt:alpha",
      threadId: "thread-1",
      environment: "QAS",
      transport: "devk900123 extra",
      activeSurface: "view",
      activeObject: { type: "clas", name: "zcl_order", method: "create" },
    });
    expect(recA).not.toBeNull();
    expect(recA?.environment).toBe("TEST");
    expect(recA?.transport).toBe("DEVK900123");
    expect(recA?.activeObject).toEqual({ type: "CLAS", name: "ZCL_ORDER", method: "create" });

    store.set(recA!);

    const recB = sanitizeSapUiContextInput({
      workspaceId: "wt:alpha",
      threadId: "thread-2",
      environment: "DEV",
      activeSurface: "view",
      activeTable: { tableName: "vbak", mode: "data", where: "VBELN = '0001'" },
    });
    store.set(recB!);

    expect(store.get({ threadId: "thread-1", workspaceId: "wt:alpha" })?.activeObject?.name).toBe(
      "ZCL_ORDER",
    );
    expect(
      store.get({ threadId: "thread-2", workspaceId: "wt:alpha" })?.activeTable?.tableName,
    ).toBe("VBAK");
    expect(store.get({ workspaceId: "wt:alpha" })?.activeTable?.tableName).toBe("VBAK");

    store.clearWorkspace("wt:alpha");
    expect(store.get({ workspaceId: "wt:alpha" })).toBeNull();
    expect(store.get({ threadId: "thread-1" })).toBeNull();
  });

  it("enriches sap_task_context MCP responses in both structuredContent and JSON text", () => {
    const uiContext = sanitizeSapUiContextInput({
      workspaceId: "wt:alpha",
      threadId: "thread-1",
      environment: "DEV",
      transport: "DEVK900555",
      activeSurface: "view",
      activeDump: {
        date: "20260414",
        time: "120000",
        user: "DEVELOPER",
        runtimeError: "RAISE_EXCEPTION",
      },
    })!;

    const baseResponse = {
      jsonrpc: "2.0",
      id: 7,
      result: {
        content: [{ type: "text", text: JSON.stringify({ status: "bound", system: "DEV" }) }],
        structuredContent: { status: "bound", system: "DEV" },
      },
    };

    // Unchanged when uiContext is null
    expect(enrichSapTaskContextMcpResponse(baseResponse, null)).toBe(baseResponse);

    const enriched = enrichSapTaskContextMcpResponse(baseResponse, uiContext) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent: Record<string, unknown>;
      };
    };

    expect(enriched.result.structuredContent.uiContext).toEqual(uiContext);
    expect(JSON.parse(enriched.result.content[0]!.text)).toEqual({
      status: "bound",
      system: "DEV",
      uiContext,
    });
  });
});
