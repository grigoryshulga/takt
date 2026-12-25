export interface SapPrReviewDraftComment {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
  readonly body: string;
}

export const EMPTY_SAP_PR_REVIEW_DRAFTS: readonly SapPrReviewDraftComment[] = [];

let nextDraftCounter = 0;

export function nextSapPrReviewDraftId(): string {
  nextDraftCounter += 1;
  return `sap-pr-review-draft-${nextDraftCounter}`;
}

export function buildSapPrReviewDraftKey(input: {
  readonly environmentId?: string | null | undefined;
  readonly repository: string;
  readonly prNumber: number;
}): string {
  return `${(input.environmentId ?? "").trim()}:${input.repository.trim().toLowerCase()}#${input.prNumber}`;
}
