import type { RpcEnvelope } from "@sap-ade/core/ports";

export type SapAdeReviewState = "stale" | "unknown";

export type SapAdeRpcOutcome = RpcEnvelope & {
  readonly reviewState?: SapAdeReviewState | undefined;
};
