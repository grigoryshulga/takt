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

export interface AbapOutlineNode {
  readonly name: string;
  readonly kind: AbapSymbolKind;
  readonly visibility?: AbapSymbolVisibility | undefined;
  readonly line: number;
  readonly col: number;
  readonly endLine?: number | undefined;
  readonly definitionLine?: number | undefined;
  readonly definitionEndLine?: number | undefined;
  readonly implementationLine?: number | undefined;
  readonly implementationEndLine?: number | undefined;
  readonly signature?: string | undefined;
  readonly isLocal?: boolean | undefined;
  readonly children: readonly AbapOutlineNode[];
}

export function computeAbapContentHash(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${content.length}:${(hash >>> 0).toString(16)}`;
}
