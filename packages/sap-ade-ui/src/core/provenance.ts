import { writeDiffDocument, type DiffDocumentMetadata, type DiffSource } from "./models";

const SHA_256_HEX = /^[a-f0-9]{64}$/;

export function hexFromBytes(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * ADR-0004: the digest sent to `sap.diff.rendered` must cover the exact bytes
 * the reader sees. The viewer and the server both hash the raw comparison text,
 * never a re-serialized or prettified diff.
 */
export async function computeRenderedDiffDigest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return hexFromBytes(digest);
}

export function isSha256Hex(value: string): boolean {
  return SHA_256_HEX.test(value);
}

/**
 * Canonical `.sap-review.diff` document, matching ADR-0004 `writeDiffDocument`:
 * a JSON header (version, files, warnings and optional review identity) followed
 * by one blank line and the unified patch.
 */
export function serializeDiffReviewDocument(
  metadata: DiffDocumentMetadata,
  patch: string,
  sources: readonly DiffSource[] = [],
): string {
  return writeDiffDocument(metadata, patch, sources);
}

export async function computeDiffReviewDigest(
  metadata: DiffDocumentMetadata,
  patch: string,
  sources: readonly DiffSource[] = [],
): Promise<string> {
  return computeRenderedDiffDigest(serializeDiffReviewDocument(metadata, patch, sources));
}
