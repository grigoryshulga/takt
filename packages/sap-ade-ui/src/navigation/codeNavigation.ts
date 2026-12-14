import { formatEnvLabel, objectTypeCode, type SapEnvironment } from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapNavigationResolveResult } from "../core/sapRpcTypes";
import type { AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintHoverInfo, AbaplintResolvedLocation } from "../abaplint/abaplintTypes";
import type { SapNavigationEntryInput } from "./navigationHistory";

export type AbapTokenKindHint =
  | "static_call"
  | "interface_call"
  | "instance_call"
  | "ddic_field"
  | "function"
  | "form"
  | "include"
  | "type_ref"
  | "identifier";

export interface ExtractedAbapToken {
  /** Symbol passed to the resolver (e.g. `ZCL_FOO=>METH`, `lo_val->check_items`, `MARA-MATNR`, `ZFM_TEST`). */
  readonly symbol: string;
  /** Raw token text at the highlighted span. */
  readonly rawToken: string;
  /** 1-based start column of the highlighted visual token. */
  readonly startCol: number;
  /** 1-based exclusive end column of the highlighted visual token. */
  readonly endCol: number;
  /** 1-based column to pass into abaplint `resolveDefinition` (lands on member for `lo->meth`). */
  readonly resolveCol: number;
  readonly kindHint: AbapTokenKindHint;
  readonly receiver?: string | undefined;
  readonly member?: string | undefined;
  readonly preferDdic: boolean;
}

export interface SapCodeNavigationPreview {
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string;
}

export type SapCodeNavigationAction =
  | {
      readonly kind: "inFileLine";
      readonly line: number;
      readonly col?: number | undefined;
      readonly objectType?: string | undefined;
      readonly objectName?: string | undefined;
      readonly method?: string | undefined;
      readonly symbolName?: string | undefined;
      readonly preview: SapCodeNavigationPreview;
    }
  | {
      readonly kind: "localFile";
      readonly relativePath: string;
      readonly line?: number | undefined;
      readonly objectType?: string | undefined;
      readonly objectName?: string | undefined;
      readonly method?: string | undefined;
      readonly preview: SapCodeNavigationPreview;
    }
  | {
      readonly kind: "classMethod";
      readonly objectType: "CLAS" | "INTF";
      readonly objectName: string;
      readonly method?: string | undefined;
      readonly line?: number | undefined;
      readonly targetEnv?: SapEnvironment | undefined;
      readonly preview: SapCodeNavigationPreview;
    }
  | {
      readonly kind: "objectSource";
      readonly objectType: string;
      readonly objectName: string;
      readonly line?: number | undefined;
      readonly targetEnv?: SapEnvironment | undefined;
      readonly preview: SapCodeNavigationPreview;
    }
  | {
      readonly kind: "ddic";
      readonly objectType: string;
      readonly objectName: string;
      readonly field?: string | undefined;
      readonly description?: string | undefined;
      readonly targetEnv?: SapEnvironment | undefined;
      readonly preview: SapCodeNavigationPreview;
    }
  | {
      readonly kind: "notFound";
      readonly symbol: string;
      readonly reason?: string | undefined;
    };

export const DDIC_OBJECT_TYPES: ReadonlySet<string> = new Set([
  "TABL",
  "STRU",
  "STRUCTURE",
  "INTTAB",
  "TTYP",
  "DTEL",
  "DOMA",
  "VIEW",
  "SHLP",
  "ENQU",
]);

const ABAP_KEYWORDS: ReadonlySet<string> = new Set([
  "ABAP_BOOL",
  "ABAP_FALSE",
  "ABAP_TRUE",
  "ABAP_UNDEFINED",
  "ABSTRACT",
  "ADD",
  "ALL",
  "AND",
  "APPEND",
  "AS",
  "ASSERT",
  "ASSIGN",
  "ASSIGNING",
  "AT",
  "BEGIN",
  "BETWEEN",
  "BINARY",
  "BY",
  "CALL",
  "CASE",
  "CATCH",
  "CHANGING",
  "CHECK",
  "CLASS",
  "CLASS-DATA",
  "CLASS-METHODS",
  "CLEAR",
  "COLLECT",
  "CONCATENATE",
  "CONDENSE",
  "CONSTANTS",
  "CONTINUE",
  "CREATE",
  "DATA",
  "DEFAULT",
  "DEFINITION",
  "DELETE",
  "DESCRIBE",
  "DISTINCT",
  "DO",
  "ELSE",
  "ELSEIF",
  "END",
  "ENDAT",
  "ENDCASE",
  "ENDCATCH",
  "ENDCLASS",
  "ENDDO",
  "ENDFORM",
  "ENDFUNCTION",
  "ENDIF",
  "ENDINTERFACE",
  "ENDLOOP",
  "ENDMETHOD",
  "ENDMODULE",
  "ENDSELECT",
  "ENDTRY",
  "ENDWHILE",
  "EQ",
  "EXCEPTIONS",
  "EXIT",
  "EXPORTING",
  "FIELD-SYMBOLS",
  "FINAL",
  "FIND",
  "FOR",
  "FORM",
  "FREE",
  "FROM",
  "FUNCTION",
  "GE",
  "GT",
  "HASHED",
  "IF",
  "IMPLEMENTATION",
  "IMPORTING",
  "IN",
  "INCLUDE",
  "INDEX",
  "INHERITING",
  "INITIAL",
  "INNER",
  "INSERT",
  "INTERFACE",
  "INTERFACES",
  "INTO",
  "IS",
  "JOIN",
  "KEY",
  "LE",
  "LEFT",
  "LIKE",
  "LINE",
  "LINES",
  "LOCAL",
  "LOOP",
  "LT",
  "MESSAGE",
  "METHOD",
  "METHODS",
  "MODIFY",
  "MOVE",
  "NE",
  "NEW",
  "NOT",
  "OBJECT",
  "OF",
  "ON",
  "OPTIONAL",
  "OR",
  "ORDER",
  "OTHERS",
  "PACKAGE",
  "PARAMETERS",
  "PERFORM",
  "PRIVATE",
  "PROTECTED",
  "PUBLIC",
  "RAISE",
  "RAISING",
  "RANGE",
  "READ",
  "RECEIVING",
  "REDEFINITION",
  "REF",
  "REFRESH",
  "REPLACE",
  "REPORT",
  "RESULT",
  "RETURN",
  "RETURNING",
  "SEARCH",
  "SECTION",
  "SELECT",
  "SINGLE",
  "SORT",
  "SORTED",
  "SPLIT",
  "STANDARD",
  "START-OF-SELECTION",
  "STATICS",
  "STRUCTURE",
  "SUBTRACT",
  "SUPER",
  "SY",
  "SYST",
  "TABLE",
  "TABLES",
  "THEN",
  "TO",
  "TRANSPORTING",
  "TRY",
  "TYPE",
  "TYPES",
  "UNIQUE",
  "UP",
  "UPDATE",
  "USING",
  "VALUE",
  "WHEN",
  "WHERE",
  "WHILE",
  "WITH",
  "WRITE",
]);

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_/$#]/.test(ch);
}

function isSimpleIdent(value: string): boolean {
  return /^[A-Za-z_/$#][A-Za-z0-9_/$#-]*$/.test(value);
}

function findUnquotedInlineCommentStart(lineText: string): number {
  let inQuote = false;
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (ch === "'") {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote && ch === '"') {
      return i;
    }
  }
  return lineText.length;
}

function normalizeVisibilityLabel(vis: string | undefined): string {
  const upper = (vis ?? "").trim().toUpperCase();
  if (upper === "PUBLIC") return "Public";
  if (upper === "PROTECTED") return "Protected";
  if (upper === "PRIVATE") return "Private";
  return "";
}

function normalizeTargetTypeCode(rawType: string | undefined): string {
  const upper = (rawType ?? "").trim().toUpperCase();
  if (!upper) return "ABAP";
  if (upper === "CLASS" || upper === "CLAS") return "CLAS";
  if (upper === "INTERFACE" || upper === "INTF") return "INTF";
  if (upper === "FUNCTION" || upper === "FUNC") return "FUNC";
  if (upper === "REPORT" || upper === "PROGRAM" || upper === "PROG") return "PROG";
  if (upper === "INCLUDE" || upper === "INCL") return "INCL";
  if (upper === "TABLE" || upper === "TABL") return "TABL";
  if (upper === "STRUCTURE" || upper === "STRU" || upper === "INTTAB") return "STRU";
  if (upper === "TABLE_TYPE" || upper === "TTYP") return "TTYP";
  if (upper === "DATA_ELEMENT" || upper === "DTEL") return "DTEL";
  if (upper === "DOMAIN" || upper === "DOMA") return "DOMA";
  return objectTypeCode(upper);
}

function detectPreferDdicContext(beforeToken: string): boolean {
  if (/\bTYPE\s+REF\s+TO\s*$/i.test(beforeToken)) return false;
  return /\b(?:TYPE|LIKE)(?:\s+(?:STANDARD|SORTED|HASHED|INDEX|ANY)?\s*(?:TABLE|LINE|RANGE)\s+OF)?\s*$/i.test(
    beforeToken,
  );
}

/**
 * Extracts a navigable ABAP symbol at a 1-based column inside a source line.
 * Handles `ZCL=>METH`, `ZIF~METH`, `lo_ref->meth`, `me->meth`, `super->meth`,
 * `MARA-MATNR`, `CALL FUNCTION 'ZFM_NAME'`, `PERFORM form`, `INCLUDE incl`, and DDIC/local identifiers.
 */
export function extractAbapTokenAtColumn(
  lineText: string,
  col1Based: number,
): ExtractedAbapToken | null {
  if (!lineText || col1Based < 1) return null;
  if (lineText.startsWith("*")) return null;

  const commentStart = findUnquotedInlineCommentStart(lineText);
  const index = Math.min(Math.max(0, Math.trunc(col1Based) - 1), lineText.length - 1);
  if (index >= commentStart) return null;

  const codeSlice = lineText.slice(0, commentStart);

  // 1. Check `CALL FUNCTION 'ZFM_NAME'` when cursor is inside the quoted FM literal.
  const callFnRe = /\bCALL\s+FUNCTION\s+'([A-Za-z0-9_/$#-]+)'/gi;
  for (const match of codeSlice.matchAll(callFnRe)) {
    const fnName = match[1];
    if (!fnName) continue;
    const matchIndex = match.index ?? 0;
    const quoteStart = codeSlice.indexOf("'", matchIndex);
    const nameStart = quoteStart + 1;
    const nameEnd = nameStart + fnName.length;
    if (index >= quoteStart && index <= nameEnd) {
      return {
        symbol: fnName.toUpperCase(),
        rawToken: fnName,
        startCol: nameStart + 1,
        endCol: nameEnd + 1,
        resolveCol: nameStart + 1,
        kindHint: "function",
        preferDdic: false,
      };
    }
  }

  // Ignore cursor inside any other single-quoted string literal.
  let inQuote = false;
  for (let i = 0; i <= index; i += 1) {
    if (codeSlice[i] === "'") inQuote = !inQuote;
  }
  if (inQuote) return null;

  // 2. Expand around cursor to find compound ABAP expression (`a=>b`, `a->b`, `a~b`, `a-b`).
  let probeIndex = index;
  if (!isIdentChar(codeSlice[probeIndex] ?? "")) {
    if (probeIndex > 0 && isIdentChar(codeSlice[probeIndex - 1] ?? "")) {
      probeIndex -= 1;
    } else {
      return null;
    }
  }

  let exprStart = probeIndex;
  while (exprStart > 0) {
    const prev = codeSlice[exprStart - 1] ?? "";
    const prev2 = exprStart >= 2 ? codeSlice.slice(exprStart - 2, exprStart) : "";
    if (isIdentChar(prev)) {
      exprStart -= 1;
    } else if (prev2 === "=>" || prev2 === "->") {
      exprStart -= 2;
    } else if (prev === "~" || prev === "-") {
      if (exprStart >= 2 && isIdentChar(codeSlice[exprStart - 2] ?? "")) {
        exprStart -= 1;
      } else {
        break;
      }
    } else {
      break;
    }
  }

  let exprEnd = probeIndex + 1;
  while (exprEnd < codeSlice.length) {
    const curr = codeSlice[exprEnd] ?? "";
    const next2 = codeSlice.slice(exprEnd, exprEnd + 2);
    if (isIdentChar(curr)) {
      exprEnd += 1;
    } else if (next2 === "=>" || next2 === "->") {
      if (exprEnd + 2 < codeSlice.length && isIdentChar(codeSlice[exprEnd + 2] ?? "")) {
        exprEnd += 2;
      } else {
        break;
      }
    } else if (curr === "~" || curr === "-") {
      if (exprEnd + 1 < codeSlice.length && isIdentChar(codeSlice[exprEnd + 1] ?? "")) {
        exprEnd += 1;
      } else {
        break;
      }
    } else {
      break;
    }
  }

  const expr = codeSlice.slice(exprStart, exprEnd);
  if (!expr) return null;

  const beforeExpr = codeSlice.slice(0, exprStart);

  // 2a. Instance call/access: `lo_ref->member`, `me->member`, `super->member` (or chained `a->b->c`).
  const lastArrow = expr.lastIndexOf("->");
  if (lastArrow > 0) {
    const memberStart = exprStart + lastArrow + 2;
    const member = expr.slice(lastArrow + 2);
    const receiver = expr.slice(0, lastArrow);
    if (member && isSimpleIdent(member)) {
      if (probeIndex >= memberStart) {
        // Highlight only the member (`check_items` in `lo_validator->check_items`) like in the mockup.
        return {
          symbol: `${receiver}->${member}`,
          rawToken: member,
          startCol: memberStart + 1,
          endCol: exprEnd + 1,
          resolveCol: memberStart + 1,
          kindHint: "instance_call",
          receiver,
          member,
          preferDdic: false,
        };
      }
      // Cursor on receiver (`lo_validator` in `lo_validator->check_items`): jump to variable declaration unless `me`/`super`.
      const recvUpper = receiver.toUpperCase();
      if (recvUpper === "ME" || recvUpper === "SUPER") {
        return {
          symbol: `${receiver}->${member}`,
          rawToken: member,
          startCol: memberStart + 1,
          endCol: exprEnd + 1,
          resolveCol: memberStart + 1,
          kindHint: "instance_call",
          receiver,
          member,
          preferDdic: false,
        };
      }
      return {
        symbol: receiver,
        rawToken: receiver,
        startCol: exprStart + 1,
        endCol: exprStart + lastArrow + 1,
        resolveCol: exprStart + 1,
        kindHint: "identifier",
        preferDdic: false,
      };
    }
  }

  // 2b. Static access: `ZCL_FOO=>METH` (highlight the full qualified call like in the diff mockup).
  const staticArrow = expr.indexOf("=>");
  if (staticArrow > 0) {
    const receiver = expr.slice(0, staticArrow);
    const member = expr.slice(staticArrow + 2);
    if (receiver && member && isSimpleIdent(receiver) && isSimpleIdent(member)) {
      return {
        symbol: `${receiver}=>${member}`,
        rawToken: expr,
        startCol: exprStart + 1,
        endCol: exprEnd + 1,
        resolveCol: exprStart + staticArrow + 3,
        kindHint: "static_call",
        receiver,
        member,
        preferDdic: false,
      };
    }
  }

  // 2c. Interface component: `ZIF_FOO~METH`.
  const tildeIndex = expr.indexOf("~");
  if (tildeIndex > 0) {
    const receiver = expr.slice(0, tildeIndex);
    const member = expr.slice(tildeIndex + 1);
    if (receiver && member && isSimpleIdent(receiver) && isSimpleIdent(member)) {
      return {
        symbol: `${receiver}~${member}`,
        rawToken: expr,
        startCol: exprStart + 1,
        endCol: exprEnd + 1,
        resolveCol: exprStart + tildeIndex + 2,
        kindHint: "interface_call",
        receiver,
        member,
        preferDdic: false,
      };
    }
  }

  // 2d. `PERFORM form_name` / `INCLUDE incl_name`.
  if (/\bPERFORM\s+$/i.test(beforeExpr)) {
    return {
      symbol: expr,
      rawToken: expr,
      startCol: exprStart + 1,
      endCol: exprEnd + 1,
      resolveCol: exprStart + 1,
      kindHint: "form",
      preferDdic: false,
    };
  }
  if (/\bINCLUDE\s+$/i.test(beforeExpr)) {
    return {
      symbol: expr.toUpperCase(),
      rawToken: expr,
      startCol: exprStart + 1,
      endCol: exprEnd + 1,
      resolveCol: exprStart + 1,
      kindHint: "include",
      preferDdic: false,
    };
  }

  // 2e. Structure/table-field reference `MARA-MATNR` (when not an ABAP keyword like `START-OF-SELECTION`).
  const dashIndex = expr.indexOf("-");
  if (dashIndex > 0 && !ABAP_KEYWORDS.has(expr.toUpperCase())) {
    const receiver = expr.slice(0, dashIndex);
    const member = expr.slice(dashIndex + 1);
    const preferDdic =
      detectPreferDdicContext(beforeExpr) || /^[A-Za-z_/$#][A-Za-z0-9_/$#]*$/.test(receiver);
    if (receiver.toUpperCase() === "SY" || receiver.toUpperCase() === "SYST") {
      return null;
    }
    if (receiver && member && !ABAP_KEYWORDS.has(receiver.toUpperCase())) {
      return {
        symbol: expr,
        rawToken: expr,
        startCol: exprStart + 1,
        endCol: exprEnd + 1,
        resolveCol: exprStart + 1,
        kindHint: "ddic_field",
        receiver,
        member,
        preferDdic,
      };
    }
  }

  // 2f. Simple identifier (class, interface, variable, constant, DDIC type).
  const upper = expr.toUpperCase();
  if (ABAP_KEYWORDS.has(upper) || /^\d+$/.test(expr)) {
    return null;
  }
  if (/\bTYPE\s+REF\s+TO\s*$/i.test(beforeExpr)) {
    return {
      symbol: upper,
      rawToken: expr,
      startCol: exprStart + 1,
      endCol: exprEnd + 1,
      resolveCol: exprStart + 1,
      kindHint: "type_ref",
      preferDdic: false,
    };
  }

  const preferDdic = detectPreferDdicContext(beforeExpr);
  return {
    symbol: expr,
    rawToken: expr,
    startCol: exprStart + 1,
    endCol: exprEnd + 1,
    resolveCol: exprStart + 1,
    kindHint: "identifier",
    preferDdic,
  };
}

export function buildOptimisticNavigationPreview(
  token: ExtractedAbapToken,
  ctx?: { readonly inDiff?: boolean | undefined; readonly targetEnv?: SapEnvironment | undefined },
): SapCodeNavigationPreview {
  const envLabel = formatEnvLabel(ctx?.targetEnv ?? "DEV");
  const suffix = ctx?.inDiff
    ? "Opens in side pane, keeps diff · ⌘Click / F12"
    : `SAP ${envLabel} · ⌘Click / F12`;

  switch (token.kindHint) {
    case "static_call":
      return {
        badge: "CLAS",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    case "interface_call":
      return {
        badge: "INTF",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    case "function":
      return {
        badge: "FUNC",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    case "include":
      return {
        badge: "INCL",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    case "form":
      return {
        badge: "FORM",
        title: token.symbol.toUpperCase(),
        subtitle: ctx?.inDiff ? suffix : "Local subroutine · ⌘Click / F12",
      };
    case "ddic_field":
      return {
        badge: token.preferDdic ? "DDIC" : "DATA",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    case "instance_call":
      return {
        badge: "METH",
        title: (token.member ?? token.symbol).toUpperCase(),
        subtitle: ctx?.inDiff ? suffix : "Resolving definition… · ⌘Click / F12",
      };
    case "type_ref":
      return {
        badge:
          token.symbol.toUpperCase().startsWith("ZIF_") ||
          token.symbol.toUpperCase().startsWith("IF_")
            ? "INTF"
            : "CLAS",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
    default:
      return {
        badge: token.preferDdic ? "DDIC" : "ABAP",
        title: token.symbol.toUpperCase(),
        subtitle: suffix,
      };
  }
}

function buildPreviewFromWorkerLocation(input: {
  readonly location: AbaplintResolvedLocation;
  readonly hover?: AbaplintHoverInfo | undefined;
  readonly inDiff?: boolean | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}): SapCodeNavigationPreview {
  const { location, hover, inDiff, targetEnv } = input;
  const badge = normalizeTargetTypeCode(location.objectType ?? hover?.ownerType ?? "ABAP");
  const title =
    location.objectName && location.method
      ? `${location.objectName}=>${location.method}`
      : (location.objectName ?? location.symbolName?.toUpperCase() ?? location.filename);

  if (inDiff) {
    return {
      badge,
      title,
      subtitle: "Opens in side pane, keeps diff · ⌘Click / F12",
    };
  }

  const parts: string[] = [];
  const vis = normalizeVisibilityLabel(location.visibility ?? hover?.visibility);
  if (location.symbolKind === "method" || location.method) {
    parts.push(vis ? `${vis} method` : "Method");
  } else if (location.symbolKind === "form") {
    parts.push("Subroutine");
  } else if (location.symbolKind === "variable") {
    parts.push("Local variable");
  } else if (location.symbolKind === "attribute") {
    parts.push(vis ? `${vis} attribute` : "Attribute");
  } else if (location.symbolKind === "constant") {
    parts.push("Constant");
  } else if (location.symbolKind === "type") {
    parts.push("Type");
  }
  parts.push(
    location.origin === "local_worktree"
      ? "Local worktree"
      : `SAP ${formatEnvLabel(targetEnv ?? "DEV")}`,
  );
  parts.push("⌘Click / F12");

  return {
    badge,
    title,
    subtitle: parts.join(" · "),
  };
}

function mapWorkerLocationToAction(input: {
  readonly location: AbaplintResolvedLocation;
  readonly hover?: AbaplintHoverInfo | undefined;
  readonly currentFilename: string;
  readonly inDiff?: boolean | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}): SapCodeNavigationAction {
  const { location, hover, currentFilename, inDiff, targetEnv } = input;
  const preview = buildPreviewFromWorkerLocation({ location, hover, inDiff, targetEnv });
  const sameFile = location.filename.trim().toLowerCase() === currentFilename.trim().toLowerCase();

  if (sameFile && !inDiff) {
    return {
      kind: "inFileLine",
      line: location.line,
      col: location.col,
      objectType: location.objectType,
      objectName: location.objectName,
      method: location.method,
      symbolName: location.symbolName,
      preview,
    };
  }

  if (location.relativePath && location.origin === "local_worktree") {
    return {
      kind: "localFile",
      relativePath: location.relativePath,
      line: location.line,
      objectType: location.objectType,
      objectName: location.objectName,
      method: location.method,
      preview,
    };
  }

  const normalizedType = normalizeTargetTypeCode(location.objectType);
  if ((normalizedType === "CLAS" || normalizedType === "INTF") && location.objectName) {
    return {
      kind: "classMethod",
      objectType: normalizedType,
      objectName: location.objectName.toUpperCase(),
      ...(location.method ? { method: location.method.toUpperCase() } : {}),
      line: location.line,
      ...(targetEnv ? { targetEnv } : {}),
      preview,
    };
  }

  if (location.objectName) {
    return {
      kind: "objectSource",
      objectType: normalizedType,
      objectName: location.objectName.toUpperCase(),
      line: location.line,
      ...(targetEnv ? { targetEnv } : {}),
      preview,
    };
  }

  return {
    kind: "inFileLine",
    line: location.line,
    col: location.col,
    symbolName: location.symbolName,
    preview,
  };
}

export function mapServerResolveResultToAction(
  result: SapNavigationResolveResult,
  symbol: string,
  opts?: { readonly inDiff?: boolean | undefined },
): SapCodeNavigationAction {
  if (!result.found || result.source === "none" || !result.targetName?.trim()) {
    return {
      kind: "notFound",
      symbol,
      reason: result.reason,
    };
  }

  const targetType = normalizeTargetTypeCode(result.targetType);
  const targetName = result.targetName.trim().toUpperCase();
  const method = result.method?.trim().toUpperCase() || undefined;
  const envLabel = formatEnvLabel(result.env);
  const subtitle = opts?.inDiff
    ? "Opens in side pane, keeps diff · ⌘Click / F12"
    : [result.description?.trim(), `SAP ${envLabel}`, "⌘Click / F12"].filter(Boolean).join(" · ");

  if (result.source === "ddic" || DDIC_OBJECT_TYPES.has(targetType)) {
    const title = result.field?.trim()
      ? `${targetName}-${result.field.trim().toUpperCase()}`
      : targetName;
    return {
      kind: "ddic",
      objectType: targetType,
      objectName: targetName,
      ...(result.field?.trim() ? { field: result.field.trim().toUpperCase() } : {}),
      ...(result.description ? { description: result.description } : {}),
      targetEnv: result.env,
      preview: {
        badge: targetType,
        title,
        subtitle,
      },
    };
  }

  if (targetType === "CLAS" || targetType === "INTF") {
    return {
      kind: "classMethod",
      objectType: targetType,
      objectName: targetName,
      ...(method ? { method } : {}),
      ...(typeof result.line === "number" && result.line > 0 ? { line: result.line } : {}),
      targetEnv: result.env,
      preview: {
        badge: targetType,
        title: method ? `${targetName}=>${method}` : targetName,
        subtitle,
      },
    };
  }

  return {
    kind: "objectSource",
    objectType: targetType,
    objectName: targetName,
    ...(typeof result.line === "number" && result.line > 0 ? { line: result.line } : {}),
    targetEnv: result.env,
    preview: {
      badge: targetType,
      title: targetName,
      subtitle,
    },
  };
}

export interface HybridCodeNavigationInput {
  readonly filename: string;
  readonly line: number;
  readonly lineText: string;
  readonly token: ExtractedAbapToken;
  readonly abaplintClient?: AbaplintClient | null | undefined;
  readonly apiClient?: SapApiClient | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly inDiff?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Preview-only mode avoids network calls when a local worker resolution already succeeded or when offline. */
  readonly previewOnly?: boolean | undefined;
}

/**
 * Hybrid Go to Definition pipeline:
 * 1. `@abaplint/core` Web Worker (local scope, `me->`, `lo_ref->`, local classes, uncommitted worktree)
 * 2. Lazy `sap.navigation.typeMetadata` fetch for missing supertypes / `TYPE REF TO`, then retry worker
 * 3. Server-side `sap.navigation.resolve` (SAP definition + DDIC fallback)
 */
export async function resolveHybridCodeNavigation(
  input: HybridCodeNavigationInput,
): Promise<SapCodeNavigationAction> {
  const { token, abaplintClient, apiClient, signal } = input;

  // 1. Try local @abaplint/core worker first (fast, supports lo_ref->, me->, local classes, worktree).
  if (
    abaplintClient &&
    !token.preferDdic &&
    token.kindHint !== "function" &&
    token.kindHint !== "include"
  ) {
    try {
      let workerResult = await abaplintClient.resolveDefinition(
        {
          filename: input.filename,
          line: input.line,
          col: token.resolveCol,
          lineText: input.lineText,
          symbol: token.symbol,
        },
        {
          signal,
          ...(input.previewOnly
            ? { cancelPreviousKey: "abaplint-hover-preview", timeoutMs: 2_000 }
            : {}),
        },
      );

      // 2. If unresolved and missing supertypes / TYPE REF TO were identified, lazily fetch metadata & retry.
      if (
        !workerResult.found &&
        !input.previewOnly &&
        apiClient &&
        workerResult.missingTypes.length > 0 &&
        !signal?.aborted
      ) {
        const fetched = await abaplintClient.fetchMissingTypes({
          apiClient,
          workspaceId: input.workspaceId,
          profileId: input.profileId,
          targetEnv: input.targetEnv,
          missingTypes: workerResult.missingTypes,
          signal,
        });
        if (fetched.addedFiles > 0 && !signal?.aborted) {
          workerResult = await abaplintClient.resolveDefinition(
            {
              filename: input.filename,
              line: input.line,
              col: token.resolveCol,
              lineText: input.lineText,
              symbol: token.symbol,
            },
            { signal },
          );
        }
      }

      if (workerResult.found && workerResult.location) {
        return mapWorkerLocationToAction({
          location: workerResult.location,
          hover: workerResult.hover,
          currentFilename: input.filename,
          inDiff: input.inDiff,
          targetEnv: input.targetEnv,
        });
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
        throw error;
      }
      // Fall through to server-side resolution.
    }
  }

  if (input.previewOnly || !apiClient) {
    return { kind: "notFound", symbol: token.symbol };
  }

  // 3. Server-side `sap.navigation.resolve` (definition + DDIC).
  try {
    const serverResult = await apiClient.request(
      "sap.navigation.resolve",
      {
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.targetEnv && input.targetEnv !== "DEV" ? { targetEnv: input.targetEnv } : {}),
        ...(input.objectType ? { objectType: objectTypeCode(input.objectType) } : {}),
        ...(input.objectName ? { objectName: input.objectName.trim().toUpperCase() } : {}),
        symbol: token.symbol,
        lineText: input.lineText,
        preferDdic: token.preferDdic,
      },
      {
        signal,
        timeoutMs: 12_000,
        caller: {
          surface: "editor",
          contributionId: input.inDiff ? "sap-diff" : "sap-inspect",
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        },
      },
    );
    return mapServerResolveResultToAction(serverResult, token.symbol, { inDiff: input.inDiff });
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      throw error;
    }
    return {
      kind: "notFound",
      symbol: token.symbol,
      reason: error instanceof Error && error.message ? error.message : undefined,
    };
  }
}

export interface ExecuteCodeNavigationContext {
  readonly workspaceId: string;
  readonly apiClient: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly originEntry?: SapNavigationEntryInput | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly profileId?: string | undefined;
  readonly inDiff?: boolean | undefined;
  readonly onJumpToLine?: ((line: number, col?: number | undefined) => void) | undefined;
  readonly onStatusMessage?: ((message: string) => void) | undefined;
}

export async function executeCodeNavigationAction(
  action: SapCodeNavigationAction,
  ctx: ExecuteCodeNavigationContext,
): Promise<boolean> {
  if (action.kind === "notFound") {
    const message = action.reason
      ? `Определение для ${action.symbol} не найдено: ${action.reason}`
      : `Определение для ${action.symbol} не найдено.`;
    if (ctx.onStatusMessage) {
      ctx.onStatusMessage(message);
    } else {
      ctx.nav.notify?.({
        title: "Переход к определению",
        body: message,
        tone: "info",
      });
    }
    return false;
  }

  // Record origin position first so Back returns exactly where the user navigated from.
  if (ctx.originEntry) {
    ctx.nav.recordNavigationEntry?.(ctx.originEntry);
  }

  switch (action.kind) {
    case "inFileLine": {
      ctx.onJumpToLine?.(action.line, action.col);
      ctx.nav.recordNavigationEntry?.({
        kind: ctx.originEntry?.kind ?? "source",
        ...(ctx.originEntry?.viewKey ? { viewKey: ctx.originEntry.viewKey } : {}),
        ...(ctx.originEntry?.file ? { file: ctx.originEntry.file } : {}),
        objectType: action.objectType ?? ctx.originEntry?.objectType,
        objectName: action.objectName ?? ctx.originEntry?.objectName,
        method: action.method ?? ctx.originEntry?.method,
        line: action.line,
        targetEnv: ctx.targetEnv,
        label: action.preview.title,
      });
      return true;
    }

    case "localFile": {
      ctx.nav.openLocalFile(action.relativePath, action.line);
      ctx.nav.recordNavigationEntry?.({
        kind: "file",
        file: action.relativePath,
        ...(action.objectType ? { objectType: action.objectType } : {}),
        ...(action.objectName ? { objectName: action.objectName } : {}),
        ...(action.method ? { method: action.method } : {}),
        ...(action.line ? { line: action.line } : {}),
        targetEnv: ctx.targetEnv,
        label: action.preview.title,
      });
      return true;
    }

    case "classMethod": {
      const viewKey = `class:${action.objectType}:${action.objectName}${ctx.profileId ? `@${ctx.profileId}` : ""}`;
      ctx.nav.openInspector({
        viewKind: "class",
        objectType: action.objectType,
        objectName: action.objectName,
        ...(action.method ? { initialMethod: action.method } : {}),
        ...(action.line ? { highlightLine: action.line } : {}),
        ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
      });
      ctx.nav.recordNavigationEntry?.({
        kind: "view",
        viewKey,
        objectType: action.objectType,
        objectName: action.objectName,
        ...(action.method ? { method: action.method } : {}),
        ...(action.line ? { line: action.line } : {}),
        targetEnv: action.targetEnv ?? ctx.targetEnv,
        label: action.preview.title,
      });
      return true;
    }

    case "ddic": {
      ctx.nav.openObjectDefinition({
        type: action.objectType,
        name: action.objectName,
      });
      ctx.nav.recordNavigationEntry?.({
        kind: "ddic",
        objectType: action.objectType,
        objectName: action.objectName,
        targetEnv: action.targetEnv ?? ctx.targetEnv,
        label: action.preview.title,
      });
      return true;
    }

    case "objectSource": {
      const code = objectTypeCode(action.objectType);
      if (code === "FUNC") {
        const viewKey = `fm:FUNC:${action.objectName}${ctx.profileId ? `@${ctx.profileId}` : ""}`;
        ctx.nav.openInspector({
          viewKind: "fm",
          objectType: "FUNC",
          objectName: action.objectName,
          functionName: action.objectName,
          ...(action.line ? { highlightLine: action.line } : {}),
          ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
        });
        ctx.nav.recordNavigationEntry?.({
          kind: "view",
          viewKey,
          objectType: "FUNC",
          objectName: action.objectName,
          ...(action.line ? { line: action.line } : {}),
          targetEnv: action.targetEnv ?? ctx.targetEnv,
          label: action.preview.title,
        });
        return true;
      }

      // Open PROG/INCL source via local worktree first, then read-only repository snapshot.
      const env = action.targetEnv ?? ctx.targetEnv;
      try {
        if (!ctx.profileId && (!env || env === "DEV")) {
          try {
            const local = await ctx.apiClient.request("sap.openLocal", {
              workspaceId: ctx.workspaceId,
              object: { type: code, name: action.objectName },
            });
            if (local?.path) {
              ctx.nav.openLocalFile(local.path, action.line);
              ctx.nav.recordNavigationEntry?.({
                kind: "file",
                file: local.path,
                objectType: code,
                objectName: action.objectName,
                ...(action.line ? { line: action.line } : {}),
                targetEnv: env,
                label: action.preview.title,
              });
              return true;
            }
          } catch {
            // Fall back to repository source snapshot.
          }
        }
        const remote = await ctx.apiClient.request("sap.repository.openSource", {
          workspaceId: ctx.workspaceId,
          object: { type: code, name: action.objectName },
          ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
          ...(env && env !== "DEV" ? { targetEnv: env } : {}),
        });
        if (remote?.path) {
          ctx.nav.openLocalFile(remote.path, action.line);
          ctx.nav.recordNavigationEntry?.({
            kind: "source",
            file: remote.path,
            objectType: code,
            objectName: action.objectName,
            ...(action.line ? { line: action.line } : {}),
            targetEnv: env,
            label: action.preview.title,
          });
          return true;
        }
      } catch {
        ctx.nav.openObjectDefinition({ type: code, name: action.objectName });
        ctx.nav.recordNavigationEntry?.({
          kind: "source",
          objectType: code,
          objectName: action.objectName,
          targetEnv: env,
          label: action.preview.title,
        });
        return true;
      }
      return false;
    }
  }
}
