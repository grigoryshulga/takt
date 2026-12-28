import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import { SAP_PR_HOST, SAP_PR_PROVIDER_KIND } from "@t3tools/source-control-sap/shared/definition";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";
import { expect } from "vite-plus/test";

import * as BuiltInDrivers from "./builtInDrivers.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

it("registers sap-ade in sourceControlDefinitions and claims sap-pr.local URLs before wildcard hosts", () => {
  expect(sourceControlDefinitions.get(SAP_PR_PROVIDER_KIND)?.label).toBe("SAP PR");

  const parsedSap = sourceControlDefinitions.parseChangeRequestUrl(
    `https://${SAP_PR_HOST}/sap-pr/dev-erp/pull/42`,
  );
  expect(parsedSap?.definition.kind).toBe(SAP_PR_PROVIDER_KIND);
  expect(parsedSap?.link).toEqual({
    host: SAP_PR_HOST,
    repository: "sap-pr/dev-erp",
    number: 42,
    repositoryUrl: `https://${SAP_PR_HOST}/sap-pr/dev-erp`,
  });

  const parsedGitHub = sourceControlDefinitions.parseChangeRequestUrl(
    "https://github.com/acme/repo/pull/17",
  );
  expect(parsedGitHub?.definition.kind).toBe(SourceControlProviderKind.make("github"));

  const parsedGitLab = sourceControlDefinitions.parseChangeRequestUrl(
    "https://gitlab.example.com/group/project/-/merge_requests/9",
  );
  expect(parsedGitLab?.definition.kind).toBe(SourceControlProviderKind.make("gitlab"));
});

it.effect("lazily loads the sap-ade driver through SourceControlDrivers", () =>
  Effect.gen(function* () {
    const drivers = yield* BuiltInDrivers.make;
    expect(drivers.kinds).toContain(SAP_PR_PROVIDER_KIND);

    const instance = yield* drivers.get(SAP_PR_PROVIDER_KIND);
    expect(instance).not.toBeNull();
    expect(instance?.sourceControl.kind).toBe(SAP_PR_PROVIDER_KIND);
    expect(instance?.pullRequests?.kind).toBe(SAP_PR_PROVIDER_KIND);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        NodeCrypto.layer,
        TestSourceControlHost.layer(),
        SourceControlRateLimit.layer,
        FeatureFlags.layerTest(),
      ),
    ),
  ),
);
