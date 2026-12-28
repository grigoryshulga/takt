import { afterEach, describe, expect, it } from "@effect/vitest";
import { SourceControlProviderError } from "@t3tools/contracts/sourceControl";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import { SAP_PR_HOST, SAP_PR_PROVIDER_KIND, definition } from "../shared/definition.ts";
import {
  registerActiveSapPullRequestBridge,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "./bridge.ts";
import { driver } from "./driver.ts";

const SAMPLE_PR: SapPullRequestRecord = {
  id: "pr-7",
  number: 7,
  repository: "sap-pr/dev-main",
  baseEnv: "DEV",
  profileId: "dev-main",
  title: "Add report variant",
  body: "Detailed description",
  state: "open",
  isDraft: false,
  headCommitOid: "7".repeat(40),
  commits: [],
  checks: [],
  author: { login: "devuser", name: "Dev User", avatarUrl: null },
  createdAt: "2026-01-01T09:00:00.000Z",
  updatedAt: "2026-01-01T10:00:00.000Z",
};

function makeBridge(authenticated: boolean): SapPullRequestBridge {
  return {
    getViewer: async () => (authenticated ? "DEVUSER" : null),
    getAuthStatus: async () => ({
      authenticated,
      account: authenticated ? "DEVUSER" : null,
      detail: authenticated ? "Connected to SAP DEV" : "Not connected",
    }),
    listPrs: async () => ({ items: [SAMPLE_PR], viewer: "DEVUSER" }),
    getPr: async ({ number }) => (number === 7 ? SAMPLE_PR : null),
    getActivity: async () => ({ comments: [], reviewThreads: [], commits: [] }),
    getDiff: async () => ({ patch: "", truncated: false, nextCursor: null }),
    getDiffFileContents: async () => ({ oldContents: "", newContents: "" }),
    recheck: async () => ({}),
    updatePr: async () => undefined,
    comment: async () => undefined,
    submitReview: async () => undefined,
    replyThread: async () => undefined,
    resolveThread: async () => undefined,
    merge: async () => undefined,
    reconcile: async () => undefined,
    resumeMerge: async () => undefined,
    acceptSapState: async () => undefined,
    close: async () => undefined,
    listJobs: async () => [],
  };
}

describe("SAP PR source control driver", () => {
  afterEach(() => {
    registerActiveSapPullRequestBridge(null);
  });

  it.effect(
    "builds driver instance, probes discovery auth, and handles sourceControl methods",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(driver.kind).toBe(SAP_PR_PROVIDER_KIND);
          expect(driver.definition).toBe(definition);

          const instance =
            yield* driver.make as unknown as Effect.Effect<SourceControlDriverInstance>;
          expect(instance.pullRequests).not.toBeNull();
          expect(instance.discovery.type).toBe("api");

          if (instance.discovery.type !== "api") return;

          const unauth = yield* instance.discovery.probeAuth;
          expect(unauth.status).toBe("unauthenticated");

          registerActiveSapPullRequestBridge(makeBridge(true));
          const auth = yield* instance.discovery.probeAuth;
          expect(auth.status).toBe("authenticated");
          expect(Option.getOrUndefined(auth.account)).toBe("DEVUSER");
          expect(Option.getOrUndefined(auth.host)).toBe(SAP_PR_HOST);

          const defaultBranch = yield* instance.sourceControl.getDefaultBranch({
            cwd: "/workspace",
          });
          expect(defaultBranch).toBe("DEV");

          const changeRequest = yield* instance.sourceControl.getChangeRequest({
            cwd: "/workspace",
            reference: "https://sap-pr.local/sap-pr/dev-main/pull/7",
          });
          expect(changeRequest.number).toBe(7);
          expect(changeRequest.baseRefName).toBe("DEV");
          expect(changeRequest.headRefName).toBe("sap-pr/7");

          const resolved = yield* instance.sourceControl.resolveLink!({
            cwd: "/workspace",
            url: new URL("https://sap-pr.local/sap-pr/dev-main/pull/7"),
          })!;
          expect(resolved).toEqual({ title: "Add report variant", body: "Detailed description" });
          expect(
            instance.sourceControl.resolveLink!({
              cwd: "/workspace",
              url: new URL("https://github.com/org/repo/pull/7"),
            }),
          ).toBeUndefined();

          const cloneExit = yield* Effect.exit(
            instance.sourceControl.getRepositoryCloneUrls({
              cwd: "/workspace",
              repository: "sap-pr/dev-main",
            }),
          );
          expect(Exit.isFailure(cloneExit)).toBe(true);
          if (Exit.isFailure(cloneExit) && cloneExit.cause.reasons[0]?._tag === "Fail") {
            expect(cloneExit.cause.reasons[0].error).toBeInstanceOf(SourceControlProviderError);
            expect(cloneExit.cause.reasons[0].error.reason).toBe("invalid");
          }

          const checkoutExit = yield* Effect.exit(
            instance.sourceControl.checkoutChangeRequest({
              cwd: "/workspace",
              reference: "https://sap-pr.local/sap-pr/dev-main/pull/7",
            }),
          );
          expect(Exit.isFailure(checkoutExit)).toBe(true);
        }),
      ),
  );
});
