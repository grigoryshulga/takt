export type AbapSymbolKind =
  | "class"
  | "interface"
  | "method"
  | "attribute"
  | "constant"
  | "type"
  | "event"
  | "alias"
  | "form"
  | "variable"
  | "include"
  | "function"
  | "program"
  | "unknown";

export type AbapSymbolVisibility = "PUBLIC" | "PROTECTED" | "PRIVATE";

export interface AbapHoverInfo {
  readonly found: boolean;
  readonly symbol?: string | undefined;
  readonly kind?: AbapSymbolKind | undefined;
  readonly typeText?: string | undefined;
  readonly visibility?: AbapSymbolVisibility | undefined;
  readonly signature?: string | undefined;
  readonly ownerName?: string | undefined;
  readonly ownerType?: string | undefined;
  readonly markdown?: string | undefined;
  readonly origin?: "local_worktree" | "dependency_metadata" | undefined;
}

export interface AbapOutlineNode {
  readonly name: string;
  readonly kind: AbapSymbolKind;
  readonly visibility?: AbapSymbolVisibility | undefined;
  /** 1-based primary jump line (implementation line for methods when present, else definition line). */
  readonly line: number;
  readonly col: number;
  /** 1-based inclusive end line of the primary block (method implementation, class, form, etc.). */
  readonly endLine?: number | undefined;
  readonly definitionLine?: number | undefined;
  readonly definitionEndLine?: number | undefined;
  readonly implementationLine?: number | undefined;
  readonly implementationEndLine?: number | undefined;
  readonly signature?: string | undefined;
  readonly isLocal?: boolean | undefined;
  readonly children: readonly AbapOutlineNode[];
}

/** Fast deterministic FNV-1a 32-bit hash paired with content length (zero-dependency). */
export function computeAbapContentHash(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${content.length}:${(hash >>> 0).toString(16)}`;
}
