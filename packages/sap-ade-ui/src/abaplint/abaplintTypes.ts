export type AbaplintSymbolKind =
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

export type AbaplintVisibility = "PUBLIC" | "PROTECTED" | "PRIVATE";

export interface AbaplintVirtualFile {
  /** Logical filename (ideally abapGit style like `zcl_foo.clas.abap` or relative worktree path). */
  readonly filename: string;
  readonly content: string;
  /** Optional precomputed content hash for incremental skipping; computed automatically when omitted. */
  readonly contentHash?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly relativePath?: string | undefined;
  /** True for synthetic metadata stubs fetched lazily from SAP via `sap.navigation.typeMetadata`. */
  readonly dependency?: boolean | undefined;
}

export interface AbaplintSyncResult {
  readonly added: number;
  readonly updated: number;
  readonly removed: number;
  readonly unchanged: number;
  readonly totalFiles: number;
}

export interface AbaplintResolveRequest {
  readonly filename: string;
  /** 1-based line number in `filename`. */
  readonly line: number;
  /** 1-based column number in `filename`. */
  readonly col: number;
  readonly lineText?: string | undefined;
  readonly symbol?: string | undefined;
}

export interface AbaplintMissingTypeRef {
  readonly objectType: "CLAS" | "INTF";
  readonly objectName: string;
  /** Higher priority values are fetched first (3 = clicked receiver/target, 2 = superclass/interface, 1 = other TYPE REF TO). */
  readonly priority: number;
  readonly reason: "clicked_target" | "receiver_type" | "superclass" | "interface" | "type_ref";
}

export interface AbaplintResolvedLocation {
  readonly filename: string;
  readonly relativePath?: string | undefined;
  /** 1-based line number (prefers implementation line for class methods when available). */
  readonly line: number;
  /** 1-based column number. */
  readonly col: number;
  readonly endLine?: number | undefined;
  readonly endCol?: number | undefined;
  readonly definitionLine?: number | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly method?: string | undefined;
  readonly symbolName?: string | undefined;
  readonly symbolKind?: AbaplintSymbolKind | undefined;
  readonly visibility?: AbaplintVisibility | undefined;
  readonly origin: "local_worktree" | "dependency_metadata";
}

export interface AbaplintHoverInfo {
  readonly found: boolean;
  readonly symbol?: string | undefined;
  readonly kind?: AbaplintSymbolKind | undefined;
  readonly typeText?: string | undefined;
  readonly visibility?: AbaplintVisibility | undefined;
  readonly signature?: string | undefined;
  readonly ownerName?: string | undefined;
  readonly ownerType?: string | undefined;
  readonly markdown?: string | undefined;
  readonly origin?: "local_worktree" | "dependency_metadata" | undefined;
}

export interface AbaplintResolveResult {
  readonly found: boolean;
  readonly location?: AbaplintResolvedLocation | undefined;
  readonly missingTypes: readonly AbaplintMissingTypeRef[];
  readonly hover?: AbaplintHoverInfo | undefined;
}

export interface AbaplintOutlineNode {
  readonly name: string;
  readonly kind: AbaplintSymbolKind;
  readonly visibility?: AbaplintVisibility | undefined;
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
  readonly children: readonly AbaplintOutlineNode[];
}

export interface AbaplintHoverRequest {
  readonly filename: string;
  /** 1-based line number. */
  readonly line: number;
  /** 1-based column number. */
  readonly col: number;
}

export type AbaplintWorkerRequest =
  | {
      readonly id: number;
      readonly type: "syncFiles";
      readonly files: readonly AbaplintVirtualFile[];
      readonly replaceAll?: boolean | undefined;
    }
  | {
      readonly id: number;
      readonly type: "resolveDefinition";
      readonly request: AbaplintResolveRequest;
    }
  | { readonly id: number; readonly type: "getOutline"; readonly filename: string }
  | { readonly id: number; readonly type: "getHoverInfo"; readonly request: AbaplintHoverRequest }
  | { readonly id: number; readonly type: "reset" };

export type AbaplintWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: string };

/** Fast deterministic FNV-1a 32-bit hash paired with content length (zero-dependency). */
export function computeAbapContentHash(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${content.length}:${(hash >>> 0).toString(16)}`;
}
