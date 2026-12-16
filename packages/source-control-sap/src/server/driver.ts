import { defineSourceControlDriver } from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";

import { definition } from "../shared/definition.ts";
import { makeSapPullRequestProvider } from "./SapPullRequestProvider.ts";
import { makeSapDiscovery, makeSapSourceControlProvider } from "./SapSourceControlProvider.ts";

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: Effect.sync(() => ({
    sourceControl: makeSapSourceControlProvider(),
    discovery: makeSapDiscovery(),
    pullRequests: makeSapPullRequestProvider(),
  })),
});
