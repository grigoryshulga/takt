import { formatEnvLabel, objectTypeCode, type SapEnvironment } from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapNavigationResolveResult } from "../core/sapRpcTypes";
import type { SapNavigationEntryInput } from "./navigationHistory";

type Opt<T> = T | undefined;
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
  readonly receiver?: Opt<string>;
  readonly member?: Opt<string>;
  readonly preferDdic: boolean;
}

export interface SapCodeNavigationPreview {
  readonly badge: string;
  readonly title: string;
  readonly subtitle: string;
}

type NavBase = {
  readonly preview: SapCodeNavigationPreview;
  readonly targetEnv?: Opt<SapEnvironment>;
};
export type SapCodeNavigationAction =
  | (NavBase & {
      readonly kind: "inFileLine";
      readonly line: number;
      readonly col?: Opt<number>;
      readonly objectType?: Opt<string>;
      readonly objectName?: Opt<string>;
      readonly method?: Opt<string>;
      readonly symbolName?: Opt<string>;
    })
  | (NavBase & {
      readonly kind: "localFile";
      readonly relativePath: string;
      readonly line?: Opt<number>;
      readonly objectType?: Opt<string>;
      readonly objectName?: Opt<string>;
      readonly method?: Opt<string>;
    })
  | (NavBase & {
      readonly kind: "classMethod";
      readonly objectType: "CLAS" | "INTF";
      readonly objectName: string;
      readonly method?: Opt<string>;
      readonly line?: Opt<number>;
    })
  | (NavBase & {
      readonly kind: "objectSource";
      readonly objectType: string;
      readonly objectName: string;
      readonly line?: Opt<number>;
    })
  | (NavBase & {
      readonly kind: "ddic";
      readonly objectType: string;
      readonly objectName: string;
      readonly field?: Opt<string>;
      readonly description?: Opt<string>;
    })
  | { readonly kind: "notFound"; readonly symbol: string; readonly reason?: Opt<string> };

export const DDIC_OBJECT_TYPES: ReadonlySet<string> = new Set(
  "TABL STRU STRUCTURE INTTAB TTYP DTEL DOMA VIEW SHLP ENQU".split(" "),
);

const ABAP_KEYWORDS = new Set(
  "ABAP_BOOL ABAP_FALSE ABAP_TRUE ABAP_UNDEFINED ABSTRACT ADD ALL AND APPEND AS ASSERT ASSIGN ASSIGNING AT BEGIN BETWEEN BINARY BY CALL CASE CATCH CHANGING CHECK CLASS CLASS-DATA CLASS-METHODS CLEAR COLLECT CONCATENATE CONDENSE CONSTANTS CONTINUE CREATE DATA DEFAULT DEFINITION DELETE DESCRIBE DISTINCT DO ELSE ELSEIF END ENDAT ENDCASE ENDCATCH ENDCLASS ENDDO ENDFORM ENDFUNCTION ENDIF ENDINTERFACE ENDLOOP ENDMETHOD ENDMODULE ENDSELECT ENDTRY ENDWHILE EQ EXCEPTIONS EXIT EXPORTING FIELD-SYMBOLS FINAL FIND FOR FORM FREE FROM FUNCTION GE GT HASHED IF IMPLEMENTATION IMPORTING IN INCLUDE INDEX INHERITING INITIAL INNER INSERT INTERFACE INTERFACES INTO IS JOIN KEY LE LEFT LIKE LINE LINES LOCAL LOOP LT MESSAGE METHOD METHODS MODIFY MOVE NE NEW NOT OBJECT OF ON OPTIONAL OR ORDER OTHERS PACKAGE PARAMETERS PERFORM PRIVATE PROTECTED PUBLIC RAISE RAISING RANGE READ RECEIVING REDEFINITION REF REFRESH REPLACE REPORT RESULT RETURN RETURNING SEARCH SECTION SELECT SINGLE SORT SORTED SPLIT STANDARD START-OF-SELECTION STATICS STRUCTURE SUBTRACT SUPER SY SYST TABLE TABLES THEN TO TRANSPORTING TRY TYPE TYPES UNIQUE UP UPDATE USING VALUE WHEN WHERE WHILE WITH WRITE".split(
    " ",
  ),
);

const ALIASES: Record<string, string> = Object.fromEntries(
  "CLASS:CLAS INTERFACE:INTF FUNCTION:FUNC REPORT:PROG PROGRAM:PROG INCLUDE:INCL TABLE:TABL STRUCTURE:STRU INTTAB:STRU TABLE_TYPE:TTYP DATA_ELEMENT:DTEL DOMAIN:DOMA"
    .split(" ")
    .map((p) => p.split(":")),
);
const isIdent = (ch: string) => /[A-Za-z0-9_/$#]/.test(ch);
const isSimple = (v: string) => /^[A-Za-z_/$#][A-Za-z0-9_/$#-]*$/.test(v);
const normType = (raw?: string) => {
  const u = (raw ?? "").trim().toUpperCase();
  return !u ? "ABAP" : (ALIASES[u] ?? objectTypeCode(u));
};
const preferDdic = (before: string) =>
  !/\bTYPE\s+REF\s+TO\s*$/i.test(before) &&
  /\b(?:TYPE|LIKE)(?:\s+(?:STANDARD|SORTED|HASHED|INDEX|ANY)?\s*(?:TABLE|LINE|RANGE)\s+OF)?\s*$/i.test(
    before,
  );

export function extractAbapTokenAtColumn(
  lineText: string,
  col1Based: number,
): ExtractedAbapToken | null {
  if (!lineText || col1Based < 1 || lineText.startsWith("*")) return null;
  let commentStart = lineText.length;
  for (let i = 0, q = false; i < lineText.length; i += 1) {
    if (lineText[i] === "'") q = !q;
    else if (!q && lineText[i] === '"') {
      commentStart = i;
      break;
    }
  }
  const index = Math.min(Math.max(0, Math.trunc(col1Based) - 1), lineText.length - 1);
  if (index >= commentStart) return null;
  const code = lineText.slice(0, commentStart);

  for (const m of code.matchAll(/\bCALL\s+FUNCTION\s+'([A-Za-z0-9_/$#-]+)'/gi)) {
    const fn = m[1];
    if (!fn) continue;
    const q = code.indexOf("'", m.index ?? 0);
    if (index >= q && index <= q + 1 + fn.length) {
      return {
        symbol: fn.toUpperCase(),
        rawToken: fn,
        startCol: q + 2,
        endCol: q + 2 + fn.length,
        resolveCol: q + 2,
        kindHint: "function",
        preferDdic: false,
      };
    }
  }

  let inQuote = false;
  for (let i = 0; i <= index; i += 1) if (code[i] === "'") inQuote = !inQuote;
  if (inQuote) return null;

  const probe = isIdent(code[index] ?? "")
    ? index
    : index > 0 && isIdent(code[index - 1] ?? "")
      ? index - 1
      : -1;
  if (probe < 0) return null;

  let start = probe;
  while (start > 0) {
    const p1 = code[start - 1] ?? "",
      p2 = start >= 2 ? code.slice(start - 2, start) : "";
    if (isIdent(p1)) start -= 1;
    else if (p2 === "=>" || p2 === "->") start -= 2;
    else if ((p1 === "~" || p1 === "-") && start >= 2 && isIdent(code[start - 2] ?? "")) start -= 1;
    else break;
  }
  let end = probe + 1;
  while (end < code.length) {
    const c1 = code[end] ?? "",
      n2 = code.slice(end, end + 2);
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

  const arrow = expr.lastIndexOf("->");
  if (arrow > 0) {
    const receiver = expr.slice(0, arrow),
      member = expr.slice(arrow + 2);
    if (member && isSimple(member)) {
      const mStart = start + arrow + 2;
      if (probe >= mStart || /^(?:ME|SUPER)$/i.test(receiver)) {
        return mk(`${receiver}->${member}`, "instance_call", {
          rawToken: member,
          startCol: mStart + 1,
          resolveCol: mStart + 1,
          receiver,
          member,
        });
      }
      return mk(receiver, "identifier", { rawToken: receiver, endCol: start + arrow + 1 });
    }
  }

  for (const [sep, hint] of [
    [":", ""],
    ["=>", "static_call"],
    ["~", "interface_call"],
  ] as const) {
    if (!hint) continue;
    const idx = expr.indexOf(sep);
    if (idx > 0) {
      const receiver = expr.slice(0, idx),
        member = expr.slice(idx + sep.length);
      if (receiver && member && isSimple(receiver) && isSimple(member)) {
        return mk(`${receiver}${sep}${member}`, hint, {
          resolveCol: start + idx + sep.length + 1,
          receiver,
          member,
        });
      }
    }
  }

  if (/\bPERFORM\s+$/i.test(before)) return mk(expr, "form");
  if (/\bINCLUDE\s+$/i.test(before)) return mk(expr.toUpperCase(), "include");

  const dash = expr.indexOf("-");
  if (dash > 0 && !ABAP_KEYWORDS.has(expr.toUpperCase())) {
    const receiver = expr.slice(0, dash),
      member = expr.slice(dash + 1),
      ru = receiver.toUpperCase();
    if (ru === "SY" || ru === "SYST") return null;
    if (receiver && member && !ABAP_KEYWORDS.has(ru)) {
      return mk(expr, "ddic_field", {
        receiver,
        member,
        preferDdic: preferDdic(before) || /^[A-Za-z_/$#][A-Za-z0-9_/$#]*$/.test(receiver),
      });
    }
  }

  const upper = expr.toUpperCase();
  if (ABAP_KEYWORDS.has(upper) || /^\d+$/.test(expr)) return null;
  if (/\bTYPE\s+REF\s+TO\s*$/i.test(before)) return mk(upper, "type_ref");
  return mk(expr, "identifier", { preferDdic: preferDdic(before) });
}

const PREVIEW_BADGE: Partial<Record<AbapTokenKindHint, string>> = {
  static_call: "CLAS",
  interface_call: "INTF",
  function: "FUNC",
  include: "INCL",
  form: "FORM",
  instance_call: "METH",
};

export function buildOptimisticNavigationPreview(
  token: ExtractedAbapToken,
  ctx?: { readonly inDiff?: Opt<boolean>; readonly targetEnv?: Opt<SapEnvironment> },
): SapCodeNavigationPreview {
  const suffix = ctx?.inDiff
    ? "Opens in side pane, keeps diff · ⌘Click / F12"
    : `SAP ${formatEnvLabel(ctx?.targetEnv ?? "DEV")} · ⌘Click / F12`;
  const sym = token.symbol.toUpperCase();
  const badge =
    PREVIEW_BADGE[token.kindHint] ??
    (token.kindHint === "type_ref"
      ? sym.startsWith("ZIF_") || sym.startsWith("IF_")
        ? "INTF"
        : "CLAS"
      : token.kindHint === "ddic_field"
        ? token.preferDdic
          ? "DDIC"
          : "DATA"
        : token.preferDdic
          ? "DDIC"
          : "ABAP");
  const title =
    token.kindHint === "instance_call" ? (token.member ?? token.symbol).toUpperCase() : sym;
  const subtitle =
    !ctx?.inDiff && token.kindHint === "form"
      ? "Local subroutine · ⌘Click / F12"
      : !ctx?.inDiff && token.kindHint === "instance_call"
        ? "Resolving definition… · ⌘Click / F12"
        : suffix;
  return { badge, title, subtitle };
}

export function mapServerResolveResultToAction(
  result: SapNavigationResolveResult,
  symbol: string,
  opts?: { readonly inDiff?: Opt<boolean> },
): SapCodeNavigationAction {
  if (!result.found || result.source === "none" || !result.targetName?.trim())
    return { kind: "notFound", symbol, reason: result.reason };
  const objectType = normType(result.targetType);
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
  readonly apiClient?: Opt<SapApiClient | null>;
  readonly workspaceId?: Opt<string>;
  readonly profileId?: Opt<string>;
  readonly targetEnv?: Opt<SapEnvironment>;
  readonly objectType?: Opt<string>;
  readonly objectName?: Opt<string>;
  readonly inDiff?: Opt<boolean>;
  readonly signal?: Opt<AbortSignal>;
  readonly previewOnly?: Opt<boolean>;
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
  readonly originEntry?: Opt<SapNavigationEntryInput>;
  readonly targetEnv?: Opt<SapEnvironment>;
  readonly profileId?: Opt<string>;
  readonly inDiff?: Opt<boolean>;
  readonly onJumpToLine?: Opt<(line: number, col?: Opt<number>) => void>;
  readonly onStatusMessage?: Opt<(message: string) => void>;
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
  const rec = (
    entry: Omit<SapNavigationEntryInput, "label" | "targetEnv"> & {
      targetEnv?: Opt<SapEnvironment>;
    },
  ) => {
    ctx.nav.recordNavigationEntry?.({
      targetEnv: action.targetEnv ?? ctx.targetEnv,
      label: action.preview.title,
      ...entry,
    });
    return true;
  };

  if (action.kind === "inFileLine") {
    ctx.onJumpToLine?.(action.line, action.col);
    return rec({
      kind: ctx.originEntry?.kind ?? "source",
      ...(ctx.originEntry?.viewKey ? { viewKey: ctx.originEntry.viewKey } : {}),
      ...(ctx.originEntry?.file ? { file: ctx.originEntry.file } : {}),
      objectType: action.objectType ?? ctx.originEntry?.objectType,
      objectName: action.objectName ?? ctx.originEntry?.objectName,
      method: action.method ?? ctx.originEntry?.method,
      line: action.line,
      targetEnv: ctx.targetEnv,
    });
  }
  if (action.kind === "localFile") {
    ctx.nav.openLocalFile(action.relativePath, action.line);
    return rec({
      kind: "file",
      file: action.relativePath,
      objectType: action.objectType,
      objectName: action.objectName,
      method: action.method,
      line: action.line,
      targetEnv: ctx.targetEnv,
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
    return rec({
      kind: "view",
      viewKey,
      objectType: action.objectType,
      objectName: action.objectName,
      method: action.method,
      line: action.line,
    });
  }
  if (action.kind === "ddic") {
    ctx.nav.openObjectDefinition({ type: action.objectType, name: action.objectName });
    return rec({ kind: "ddic", objectType: action.objectType, objectName: action.objectName });
  }

  const code = objectTypeCode(action.objectType),
    env = action.targetEnv ?? ctx.targetEnv;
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
    return rec({
      kind: "view",
      viewKey,
      objectType: "FUNC",
      objectName: action.objectName,
      line: action.line,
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
          return rec({
            kind: "file",
            file: local.path,
            objectType: code,
            objectName: action.objectName,
            line: action.line,
          });
        }
      } catch {
        /* fall back to repository snapshot */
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
      return rec({
        kind: "source",
        file: remote.path,
        objectType: code,
        objectName: action.objectName,
        line: action.line,
      });
    }
  } catch {
    ctx.nav.openObjectDefinition({ type: code, name: action.objectName });
    return rec({ kind: "source", objectType: code, objectName: action.objectName });
  }
  return false;
}
