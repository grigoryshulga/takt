export interface RenderedDiffProof {
  readonly workspaceId: string;
  readonly token: string;
  readonly reviewDigest: string;
  readonly renderedDigest: string;
  readonly canApprove: boolean;
}

const proofs = new Map<string, RenderedDiffProof>();
const planTokens = new Map<string, string>();

function proofKey(workspaceId: string, token: string): string {
  return `${workspaceId}:${token}`;
}

function planTokenKey(workspaceId: string, planId: string): string {
  return `${workspaceId}:${planId}`;
}

/**
 * ADR-0004: only a confirmed `sap.diff.rendered` call may register a proof.
 * Operations confirm reads this registry instead of minting a proof when the
 * diff snapshot is merely opened.
 */
export function recordRenderedProof(proof: RenderedDiffProof): boolean {
  if (!proof.canApprove || !proof.token || !proof.renderedDigest) return false;
  proofs.set(proofKey(proof.workspaceId, proof.token), proof);
  return true;
}

export function getRenderedProof(
  workspaceId: string,
  token: string | null | undefined,
): RenderedDiffProof | undefined {
  if (!token) return undefined;
  return proofs.get(proofKey(workspaceId, token));
}

export function clearRenderedProof(workspaceId: string, token: string): void {
  proofs.delete(proofKey(workspaceId, token));
}

export function clearRenderedProofsForWorkspace(workspaceId: string): void {
  const prefix = `${workspaceId}:`;
  for (const key of proofs.keys()) {
    if (key.startsWith(prefix)) proofs.delete(key);
  }
}

export function pruneRenderedProofs(workspaceId: string): void {
  const prefix = `${workspaceId}:`;
  for (const key of proofs.keys()) {
    if (!key.startsWith(prefix)) proofs.delete(key);
  }
}

export function rememberPlanDiffToken(workspaceId: string, planId: string, token: string): void {
  planTokens.set(planTokenKey(workspaceId, planId), token);
}

export function getPlanDiffToken(workspaceId: string, planId: string): string | undefined {
  return planTokens.get(planTokenKey(workspaceId, planId));
}

export function forgetPlanDiffToken(workspaceId: string, planId: string): void {
  planTokens.delete(planTokenKey(workspaceId, planId));
}

export function clearPlanDiffTokensForWorkspace(workspaceId: string): void {
  const prefix = `${workspaceId}:`;
  for (const key of planTokens.keys()) {
    if (key.startsWith(prefix)) planTokens.delete(key);
  }
}

export function prunePlanDiffTokens(workspaceId: string): void {
  const prefix = `${workspaceId}:`;
  for (const key of planTokens.keys()) {
    if (!key.startsWith(prefix)) planTokens.delete(key);
  }
}
