import type { SapPullRequest } from "@sap-ade/ui/rpc-types";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  fixSapPrWithAgent,
  resetSapPrActionsCachesForTests,
  tryOpenSyntheticSapUrl,
} from "./sapPrActions";

describe("sapPrActions", () => {
  it("intercepts synthetic sap-pr.local and sap-transport.local URLs and ignores external URLs", () => {
    resetSapPrActionsCachesForTests();
    expect(tryOpenSyntheticSapUrl("https://sap-pr.local/sap-pr/dev/pull/12")).toBe(true);
    expect(tryOpenSyntheticSapUrl("https://sap-transport.local/DEVK900123")).toBe(true);
    expect(tryOpenSyntheticSapUrl("https://example.com/foo")).toBe(false);
  });

  it("dispatches Zero Human Proxying fix prompt directly via sendTurn", async () => {
    const sentPrompts: string[] = [];
    const sendTurn = vi.fn(
      async (args: { readonly input: { readonly message: { readonly text: string } } }) => {
        sentPrompts.push(args.input.message.text);
        return { _tag: "Success" as const };
      },
    );
    const pr = {
      id: "pr-1",
      number: 7,
      title: "Fix order pricing",
      workspaceId: "ws-1",
      repository: "sap-pr/dev",
      profileId: "dev",
      state: "open",
      checks: [],
    } as unknown as SapPullRequest;

    const result = await fixSapPrWithAgent({
      environmentId: EnvironmentId.make("env-1"),
      pr,
      threadRef: { environmentId: EnvironmentId.make("env-1"), threadId: ThreadId.make("t-1") },
      deps: { hasOperateScope: () => true, sendTurn },
    });

    expect(result.ok).toBe(true);
    expect(sendTurn).toHaveBeenCalledTimes(1);
    expect(sentPrompts[0]).toContain("SAP PR #7");
  });
});
