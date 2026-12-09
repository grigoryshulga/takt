import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useComposerDraftStore } from "../composerDraftStore";
import { appendSapTextToComposer } from "./sapChatBridge";
import { parseSapUri } from "./sapLinks";

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));

describe("appendSapTextToComposer (SAP panel -> Chat bridge)", () => {
  beforeEach(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  it("writes text into an empty active thread composer and appends new entries on new lines", () => {
    expect(appendSapTextToComposer(threadRef, "   ")).toBe(false);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");

    expect(appendSapTextToComposer(threadRef, "SAP DEV/100 CLAS ZCL_ORDER")).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "SAP DEV/100 CLAS ZCL_ORDER",
    );

    // Repeating the exact trailing entry does not duplicate it.
    expect(appendSapTextToComposer(threadRef, "SAP DEV/100 CLAS ZCL_ORDER")).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      "SAP DEV/100 CLAS ZCL_ORDER",
    );

    const approvalNotice =
      "Подтверждено в SAP: [CLAS ZCL_ORDER](sap://object/CLAS/ZCL_ORDER) · запрос [DEVK900123](sap://transport/DEVK900123)";
    expect(appendSapTextToComposer(threadRef, approvalNotice)).toBe(true);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(
      `SAP DEV/100 CLAS ZCL_ORDER\n${approvalNotice}`,
    );

    expect(parseSapUri("sap://object/CLAS/ZCL_ORDER")).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
    expect(parseSapUri("sap://transport/DEVK900123")).toEqual({
      kind: "transport",
      trkorr: "DEVK900123",
      tab: "transports",
    });
    expect(parseSapUri("sap://unit/CLAS/ZCL_ORDER")).toEqual({
      kind: "unit",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
  });
});
