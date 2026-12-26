import { formatEnvLabel, objectTypeCode, type SapEnvironment } from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapNavigationResolveResult } from "../core/sapRpcTypes";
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
  readonly symbol: string;
  readonly rawToken: string;
  readonly startCol: number;
  readonly endCol: number;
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
  | { readonly kind: "notFound"; readonly symbol: string; readonly reason?: string | undefined };

export const DDIC_OBJECT_TYPES: ReadonlySet<string> = new Set(
  "TABL STRU STRUCTURE INTTAB TTYP DTEL DOMA VIEW SHLP ENQU".split(" "),
);

const ABAP_KEYWORDS = new Set(
  (
    "ABAP_BOOL ABAP_FALSE ABAP_TRUE ABAP_UNDEFINED ABSTRACT ADD ALL AND APPEND AS ASSERT ASSIGN " +
    "ASSIGNING AT BEGIN BETWEEN BINARY BY CALL CASE CATCH CHANGING CHECK CLASS CLASS-DATA CLASS-METHODS " +
    "CLEAR COLLECT CONCATENATE CONDENSE CONSTANTS CONTINUE CREATE DATA DEFAULT DEFINITION DELETE " +
    "DESCRIBE DISTINCT DO ELSE ELSEIF END ENDAT ENDCASE ENDCATCH ENDCLASS ENDDO ENDFORM ENDFUNCTION " +
    "ENDIF ENDINTERFACE ENDLOOP ENDMETHOD ENDMODULE ENDSELECT ENDTRY ENDWHILE EQ EXCEPTIONS EXIT " +
    "EXPORTING FIELD-SYMBOLS FINAL FIND FOR FORM FREE FROM FUNCTION GE GT HASHED IF IMPLEMENTATION " +
    "IMPORTING IN INCLUDE INDEX INHERITING INITIAL INNER INSERT INTERFACE INTERFACES INTO IS JOIN KEY " +
    "LE LEFT LIKE LINE LINES LOCAL LOOP LT MESSAGE METHOD METHODS MODIFY MOVE NE NEW NOT OBJECT OF ON " +
    "OPTIONAL OR ORDER OTHERS PACKAGE PARAMETERS PERFORM PRIVATE PROTECTED PUBLIC RAISE RAISING RANGE " +
    "READ RECEIVING REDEFINITION REF REFRESH REPLACE REPORT RESULT RETURN RETURNING SEARCH SECTION " +
    "SELECT SINGLE SORT SORTED SPLIT STANDARD START-OF-SELECTION STATICS STRUCTURE SUBTRACT SUPER SY " +
    "SYST TABLE TABLES THEN TO TRANSPORTING TRY TYPE TYPES UNIQUE UP UPDATE USING VALUE WHEN WHERE " +
    "WHILE WITH WRITE"
  ).split(" "),
);

const TARGET_TYPE_ALIASES: Record<string, string> = {
  CLASS: "CLAS",
  CLAS: "CLAS",
  INTERFACE: "INTF",
  INTF: "INTF",
  FUNCTION: "FUNC",
  FUNC: "FUNC",
  REPORT: "PROG",
  PROGRAM: "PROG",
  PROG: "PROG",
  INCLUDE: "INCL",
  INCL: "INCL",
  TABLE: "TABL",
  TABL: "TABL",
  STRUCTURE: "STRU",
  STRU: "STRU",
  INTTAB: "STRU",
  TABLE_TYPE: "TTYP",
  TTYP: "TTYP",
  DATA_ELEMENT: "DTEL",
  DTEL: "DTEL",
  DOMAIN: "DOMA",
  DOMA: "DOMA",
};

const isIdent = (ch: string) => /[A-Za-z0-9_/$#]/.test(ch);
const isSimpleIdent = (v: string) => /^[A-Za-z_/$#][A-Za-z0-9_/$#-]*$/.test(v);

function findCommentStart(line: string): number {
  let inQuote = false;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "'") inQuote = !inQuote;
    else if (!inQuote && line[i] === '"') return i;
  }
  return line.length;
}

function normalizeTargetTypeCode(raw?: string): string {
  const upper = (raw ?? "").trim().toUpperCase();
  return !upper ? "ABAP" : (TARGET_TYPE_ALIASES[upper] ?? objectTypeCode(upper));
}

function detectPreferDdic(before: string): boolean {
  if (/\bTYPE\s+REF\s+TO\s*$/i.test(before)) return false;
  return /\b(?:TYPE|LIKE)(?:\s+(?:STANDARD|SORTED|HASHED|INDEX|ANY)?\s*(?:TABLE|LINE|RANGE)\s+OF)?\s*$/i.test(
    before,
  );
}

export function extractAbapTokenAtColumn(
  lineText: string,
  col1Based: number,
): ExtractedAbapToken | null {
  if (!lineText || col1Based < 1 || lineText.startsWith("*")) return null;
  const commentStart = findCommentStart(lineText);
  const index = Math.min(Math.max(0, Math.trunc(col1Based) - 1), lineText.length - 1);
  if (index >= commentStart) return null;
  const code = lineText.slice(0, commentStart);

  for (const m of code.matchAll(/\bCALL\s+FUNCTION\s+'([A-Za-z0-9_/$#-]+)'/gi)) {
    const fn = m[1];
    if (!fn) continue;
    const q = code.indexOf("'", m.index ?? 0);
    const start = q + 1;
    const end = start + fn.length;
    if (index >= q && index <= end) {
      return {
        symbol: fn.toUpperCase(),
        rawToken: fn,
        startCol: start + 1,
        endCol: end + 1,
        resolveCol: start + 1,
        kindHint: "function",
        preferDdic: false,
      };
    }
  }

  let inQuote = false;
  for (let i = 0; i <= index; i += 1) if (code[i] === "'") inQuote = !inQuote;
  if (inQuote) return null;

  let probe = index;
  if (!isIdent(code[probe] ?? "")) {
    if (probe > 0 && isIdent(code[probe - 1] ?? "")) probe -= 1;
    else return null;
  }

  let start = probe;
  while (start > 0) {
    const p1 = code[start - 1] ?? "";
    const p2 = start >= 2 ? code.slice(start - 2, start) : "";
    if (isIdent(p1)) start -= 1;
    else if (p2 === "=>" || p2 === "->") start -= 2;
    else if ((p1 === "~" || p1 === "-") && start >= 2 && isIdent(code[start - 2] ?? "")) start -= 1;
    else break;
  }

  let end = probe + 1;
  while (end < code.length) {
    const c1 = code[end] ?? "";
    const n2 = code.slice(end, end + 2);
    if (isIdent(c1)) end += 1;
    else if ((n2 === "=>" || n2 === "->") && end + 2 < code.length && isIdent(code[end + 2] ?? ""))
      end += 2;
    else if ((c1 === "~" || c1 === "-") && end + 1 < code.length && isIdent(code[end + 1] ?? ""))
      end += 1;
    else break;
  }

  const expr = code.slice(start, end);
  if (!expr) return null;
  const before = code.slice(0, start);
  const mk = (
    symbol: string,
    kindHint: AbapTokenKindHint,
    extra: Partial<ExtractedAbapToken> = {},
  ): ExtractedAbapToken => ({
    symbol,
    rawToken: expr,
    startCol: start + 1,
    endCol: end + 1,
    resolveCol: start + 1,
    kindHint,
    preferDdic: false,
    ...extra,
  });

  const lastArrow = expr.lastIndexOf("->");
  if (lastArrow > 0) {
    const member = expr.slice(lastArrow + 2);
    const receiver = expr.slice(0, lastArrow);
    if (member && isSimpleIdent(member)) {
      const mStart = start + lastArrow + 2;
      const recvUpper = receiver.toUpperCase();
      if (probe >= mStart || recvUpper === "ME" || recvUpper === "SUPER") {
        return mk(`${receiver}->${member}`, "instance_call", {
          rawToken: member,
          startCol: mStart + 1,
          resolveCol: mStart + 1,
          receiver,
          member,
        });
      }
      return mk(receiver, "identifier", { rawToken: receiver, endCol: start + lastArrow + 1 });
    }
  }

  const staticIdx = expr.indexOf("=>");
  if (staticIdx > 0) {
    const receiver = expr.slice(0, staticIdx);
    const member = expr.slice(staticIdx + 2);
    if (receiver && member && isSimpleIdent(receiver) && isSimpleIdent(member)) {
      return mk(`${receiver}=>${member}`, "static_call", {
        resolveCol: start + staticIdx + 3,
        receiver,
        member,
      });
    }
  }

  const tildeIdx = expr.indexOf("~");
  if (tildeIdx > 0) {
    const receiver = expr.slice(0, tildeIdx);
    const member = expr.slice(tildeIdx + 1);
    if (receiver && member && isSimpleIdent(receiver) && isSimpleIdent(member)) {
      return mk(`${receiver}~${member}`, "interface_call", {
        resolveCol: start + tildeIdx + 2,
        receiver,
        member,
      });
    }
  }

  if (/\bPERFORM\s+$/i.test(before)) return mk(expr, "form");
  if (/\bINCLUDE\s+$/i.test(before)) return mk(expr.toUpperCase(), "include");

  const dashIdx = expr.indexOf("-");
  if (dashIdx > 0 && !ABAP_KEYWORDS.has(expr.toUpperCase())) {
    const receiver = expr.slice(0, dashIdx);
    const member = expr.slice(dashIdx + 1);
    const ru = receiver.toUpperCase();
    if (ru === "SY" || ru === "SYST") return null;
    if (receiver && member && !ABAP_KEYWORDS.has(ru)) {
      return mk(expr, "ddic_field", {
        receiver,
        member,
        preferDdic: detectPreferDdic(before) || /^[A-Za-z_/$#][A-Za-z0-9_/$#]*$/.test(receiver),
      });
    }
  }

  const upper = expr.toUpperCase();
  if (ABAP_KEYWORDS.has(upper) || /^\d+$/.test(expr)) return null;
  if (/\bTYPE\s+REF\s+TO\s*$/i.test(before)) return mk(upper, "type_ref");
  return mk(expr, "identifier", { preferDdic: detectPreferDdic(before) });
}

export function buildOptimisticNavigationPreview(
  token: ExtractedAbapToken,
  ctx?: { readonly inDiff?: boolean | undefined; readonly targetEnv?: SapEnvironment | undefined },
): SapCodeNavigationPreview {
  const suffix = ctx?.inDiff
    ? "Opens in side pane, keeps diff · ⌘Click / F12"
    : `SAP ${formatEnvLabel(ctx?.targetEnv ?? "DEV")} · ⌘Click / F12`;
  const sym = token.symbol.toUpperCase();
  switch (token.kindHint) {
    case "static_call":
      return { badge: "CLAS", title: sym, subtitle: suffix };
    case "interface_call":
      return { badge: "INTF", title: sym, subtitle: suffix };
    case "function":
      return { badge: "FUNC", title: sym, subtitle: suffix };
    case "include":
      return { badge: "INCL", title: sym, subtitle: suffix };
    case "form":
      return {
        badge: "FORM",
        title: sym,
        subtitle: ctx?.inDiff ? suffix : "Local subroutine · ⌘Click / F12",
      };
    case "ddic_field":
      return { badge: token.preferDdic ? "DDIC" : "DATA", title: sym, subtitle: suffix };
    case "instance_call":
      return {
        badge: "METH",
        title: (token.member ?? token.symbol).toUpperCase(),
        subtitle: ctx?.inDiff ? suffix : "Resolving definition… · ⌘Click / F12",
      };
    case "type_ref":
      return {
        badge: sym.startsWith("ZIF_") || sym.startsWith("IF_") ? "INTF" : "CLAS",
        title: sym,
        subtitle: suffix,
      };
    default:
      return { badge: token.preferDdic ? "DDIC" : "ABAP", title: sym, subtitle: suffix };
  }
}

export function mapServerResolveResultToAction(
  result: SapNavigationResolveResult,
  symbol: string,
  opts?: { readonly inDiff?: boolean | undefined },
): SapCodeNavigationAction {
  if (!result.found || result.source === "none" || !result.targetName?.trim()) {
    return { kind: "notFound", symbol, reason: result.reason };
  }
  const objectType = normalizeTargetTypeCode(result.targetType);
  const objectName = result.targetName.trim().toUpperCase();
  const method = result.method?.trim().toUpperCase() || undefined;
  const line = typeof result.line === "number" && result.line > 0 ? result.line : undefined;
  const subtitle = opts?.inDiff
    ? "Opens in side pane, keeps diff · ⌘Click / F12"
    : [result.description?.trim(), `SAP ${formatEnvLabel(result.env)}`, "⌘Click / F12"]
        .filter(Boolean)
        .join(" · ");

  if (result.source === "ddic" || DDIC_OBJECT_TYPES.has(objectType)) {
    const field = result.field?.trim().toUpperCase() || undefined;
    return {
      kind: "ddic",
      objectType,
      objectName,
      ...(field ? { field } : {}),
      ...(result.description ? { description: result.description } : {}),
      targetEnv: result.env,
      preview: {
        badge: objectType,
        title: field ? `${objectName}-${field}` : objectName,
        subtitle,
      },
    };
  }
  if (objectType === "CLAS" || objectType === "INTF") {
    return {
      kind: "classMethod",
      objectType,
      objectName,
      ...(method ? { method } : {}),
      ...(line ? { line } : {}),
      targetEnv: result.env,
      preview: {
        badge: objectType,
        title: method ? `${objectName}=>${method}` : objectName,
        subtitle,
      },
    };
  }
  return {
    kind: "objectSource",
    objectType,
    objectName,
    ...(line ? { line } : {}),
    targetEnv: result.env,
    preview: { badge: objectType, title: objectName, subtitle },
  };
}

export interface HybridCodeNavigationInput {
  readonly filename: string;
  readonly line: number;
  readonly lineText: string;
  readonly token: ExtractedAbapToken;
  readonly apiClient?: SapApiClient | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly inDiff?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly previewOnly?: boolean | undefined;
}

export async function resolveHybridCodeNavigation(
  input: HybridCodeNavigationInput,
): Promise<SapCodeNavigationAction> {
  const { token, apiClient, signal } = input;
  if (input.previewOnly || !apiClient) return { kind: "notFound", symbol: token.symbol };
  try {
    const res = await apiClient.request(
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
    return mapServerResolveResultToAction(res, token.symbol, { inDiff: input.inDiff });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) throw err;
    return {
      kind: "notFound",
      symbol: token.symbol,
      reason: err instanceof Error ? err.message || undefined : undefined,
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
    const body = action.reason
      ? `Определение для ${action.symbol} не найдено: ${action.reason}`
      : `Определение для ${action.symbol} не найдено.`;
    if (ctx.onStatusMessage) ctx.onStatusMessage(body);
    else ctx.nav.notify?.({ title: "Переход к определению", body, tone: "info" });
    return false;
  }

  if (ctx.originEntry) ctx.nav.recordNavigationEntry?.(ctx.originEntry);
  const record = (entry: SapNavigationEntryInput) => {
    ctx.nav.recordNavigationEntry?.(entry);
    return true;
  };

  if (action.kind === "inFileLine") {
    ctx.onJumpToLine?.(action.line, action.col);
    return record({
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
  }
  if (action.kind === "localFile") {
    ctx.nav.openLocalFile(action.relativePath, action.line);
    return record({
      kind: "file",
      file: action.relativePath,
      objectType: action.objectType,
      objectName: action.objectName,
      method: action.method,
      line: action.line,
      targetEnv: ctx.targetEnv,
      label: action.preview.title,
    });
  }
  if (action.kind === "classMethod") {
    const viewKey = `class:${action.objectType}:${action.objectName}${ctx.profileId ? `@${ctx.profileId}` : ""}`;
    ctx.nav.openInspector({
      viewKind: "class",
      objectType: action.objectType,
      objectName: action.objectName,
      ...(action.method ? { initialMethod: action.method } : {}),
      ...(action.line ? { highlightLine: action.line } : {}),
      ...(ctx.profileId ? { profileId: ctx.profileId } : {}),
    });
    return record({
      kind: "view",
      viewKey,
      objectType: action.objectType,
      objectName: action.objectName,
      method: action.method,
      line: action.line,
      targetEnv: action.targetEnv ?? ctx.targetEnv,
      label: action.preview.title,
    });
  }
  if (action.kind === "ddic") {
    ctx.nav.openObjectDefinition({ type: action.objectType, name: action.objectName });
    return record({
      kind: "ddic",
      objectType: action.objectType,
      objectName: action.objectName,
      targetEnv: action.targetEnv ?? ctx.targetEnv,
      label: action.preview.title,
    });
  }

  const code = objectTypeCode(action.objectType);
  const env = action.targetEnv ?? ctx.targetEnv;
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
    return record({
      kind: "view",
      viewKey,
      objectType: "FUNC",
      objectName: action.objectName,
      line: action.line,
      targetEnv: env,
      label: action.preview.title,
    });
  }

  try {
    if (!ctx.profileId && (!env || env === "DEV")) {
      try {
        const local = await ctx.apiClient.request("sap.openLocal", {
          workspaceId: ctx.workspaceId,
          object: { type: code, name: action.objectName },
        });
        if (local?.path) {
          ctx.nav.openLocalFile(local.path, action.line);
          return record({
            kind: "file",
            file: local.path,
            objectType: code,
            objectName: action.objectName,
            line: action.line,
            targetEnv: env,
            label: action.preview.title,
          });
        }
      } catch {
        // Fall back to repository snapshot.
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
      return record({
        kind: "source",
        file: remote.path,
        objectType: code,
        objectName: action.objectName,
        line: action.line,
        targetEnv: env,
        label: action.preview.title,
      });
    }
  } catch {
    ctx.nav.openObjectDefinition({ type: code, name: action.objectName });
    return record({
      kind: "source",
      objectType: code,
      objectName: action.objectName,
      targetEnv: env,
      label: action.preview.title,
    });
  }
  return false;
}
