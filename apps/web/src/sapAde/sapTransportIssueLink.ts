import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { createSapLinkDispatchContext } from "../sapAde";
import { dispatchSapLink } from "./sapLinks";

/**
 * Shows the request's CTS viewer beside the thread. The tracker URL is synthetic, so it must
 * never reach the external browser; a missing connection or workspace is reported by the same
 * dispatcher every `sap://transport/...` link uses.
 */
export function openSapTransportIssue(input: {
  readonly trkorr: string;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
}): void {
  const context = createSapLinkDispatchContext({
    environmentId: input.environmentId,
    threadRef: input.threadRef,
    cwd: input.cwd,
  });
  void dispatchSapLink({ kind: "transport", trkorr: input.trkorr, tab: "transports" }, context);
}
