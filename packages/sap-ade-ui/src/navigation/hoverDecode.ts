import type {
  AbaplintHoverInfo,
  AbaplintSymbolKind,
  AbaplintVisibility,
} from "../abaplint/abaplintTypes";
import { objectTypeCode, type SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { SapRpcError } from "../core/sapApiClient";
import type {
  SapHoverDecodeKind,
  SapHoverDecodeParams,
  SapHoverDecodeResult,
  SapHoverMessageType,
} from "../core/sapRpcTypes";

export type HoverDecodeTarget =
  | {
      readonly kind: "message";
      readonly messageClass: string;
      readonly messageNumber: string;
      readonly messageType?: SapHoverMessageType | undefined;
      readonly rawToken: string;
      /** 1-based inclusive start column. */
      readonly startCol: number;
      /** 1-based exclusive end column. */
      readonly endCol: number;
    }
  | {
      readonly kind: "textSymbol";
      readonly symbolKey: string;
      readonly objectType?: string | undefined;
      readonly objectName?: string | undefined;
      readonly fallbackText?: string | undefined;
      readonly rawToken: string;
      /** 1-based inclusive start column. */
      readonly startCol: number;
      /** 1-based exclusive end column. */
      readonly endCol: number;
    };

export interface HoverDecodeFileContext {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export type AbapSignatureDirection =
  | "IMPORTING"
  | "EXPORTING"
  | "CHANGING"
  | "RETURNING"
  | "RAISING"
  | "EXCEPTIONS";

export interface AbapSignatureParameter {
  readonly direction: AbapSignatureDirection;
  readonly name: string;
  readonly typeText: string;
  readonly description?: string | undefined;
}

export type SapRichHoverCard =
  | {
      readonly kind: "signature";
      readonly badge: string;
      readonly title: string;
      readonly visibility?: "Public" | "Protected" | "Private" | undefined;
      readonly parameters: readonly AbapSignatureParameter[];
      readonly typeText?: string | undefined;
      readonly signatureLine?: string | undefined;
      readonly sourceLabel: "SAP metadata" | "Local";
      readonly ownerName?: string | undefined;
      readonly hint?: string | undefined;
    }
  | {
      readonly kind: "message";
      readonly messageClass: string;
      readonly messageNumber: string;
      readonly messageType?: SapHoverMessageType | undefined;
      readonly typeLabel: string;
      readonly text?: string | undefined;
      readonly languageLabel: string;
      readonly status: "found" | "not_found" | "unsupported" | "error";
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "textSymbol";
      readonly symbolKey: string;
      readonly text?: string | undefined;
      readonly fallbackText?: string | undefined;
      readonly languageLabel: string;
      readonly status: "found" | "not_found" | "unsupported" | "error";
      readonly reason?: string | undefined;
    };

const VALID_MESSAGE_TYPES = new Set<string>(["E", "W", "I", "S", "A", "X"]);

function normalizeMessageType(raw: string | undefined): SapHoverMessageType | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  return VALID_MESSAGE_TYPES.has(upper) ? (upper as SapHoverMessageType) : undefined;
}

export function formatMessageTypeLabel(type: SapHoverMessageType | string | undefined): string {
  switch (normalizeMessageType(type)) {
    case "E":
      return "Error";
    case "W":
      return "Warning";
    case "I":
      return "Info";
    case "S":
      return "Success";
    case "A":
      return "Abort";
    case "X":
      return "Exit";
    default:
      return "Message";
  }
}

export function formatHoverLanguageLabel(
  language?: string | undefined,
  fallbackLanguage?: string | undefined,
): string {
  const primary = (language ?? "").trim().toUpperCase();
  const fallback = (fallbackLanguage ?? "").trim().toUpperCase();
  if (primary && fallback && primary !== fallback) {
    return `${primary} / ${fallback}`;
  }
  return primary || fallback || "EN";
}

function stripInlineCommentPrefix(lineText: string): string {
  const trimmed = lineText.trimStart();
  if (trimmed.startsWith("*")) return "";
  let inQuotes = false;
  for (let i = 0; i < lineText.length; i += 1) {
    const ch = lineText[i];
    if (ch === "'") {
      inQuotes = !inQuotes;
    } else if (ch === '"' && !inQuotes) {
      return lineText.slice(0, i);
    }
  }
  return lineText;
}

/**
 * Detects `MESSAGE` (short & long syntax) and `TEXT-xxx` / `'Fallback'(xxx)` targets under 1-based column `col`.
 */
export function detectHoverDecodeTarget(
  lineText: string,
  col: number,
  fileContext?: HoverDecodeFileContext | null | undefined,
): HoverDecodeTarget | null {
  if (!lineText || col < 1) return null;
  const code = stripInlineCommentPrefix(lineText);
  if (!code || col > code.length + 1) return null;

  // 1. Short MESSAGE syntax: MESSAGE e042(zmsg) / MESSAGE s010(/ns/msg)
  const shortMsgRe = /\bMESSAGE\s+(([EWIASX])(\d{3})\(([A-Za-z0-9_/]+)\))/gi;
  for (const match of code.matchAll(shortMsgRe)) {
    const fullStart = (match.index ?? 0) + 1;
    const fullEnd = fullStart + match[0].length;
    if (col >= fullStart && col <= fullEnd) {
      const tokenText = match[1]!;
      const tokenOffset = match[0].indexOf(tokenText);
      const tokenStart = fullStart + Math.max(0, tokenOffset);
      const tokenEnd = tokenStart + tokenText.length;
      return {
        kind: "message",
        messageType: normalizeMessageType(match[2]),
        messageNumber: match[3]!,
        messageClass: match[4]!.toUpperCase(),
        rawToken: tokenText,
        startCol: tokenStart,
        endCol: tokenEnd,
      };
    }
  }

  // 2. Long MESSAGE syntax: MESSAGE ID 'ZMSG' TYPE 'E' NUMBER '042' (any clause order, TYPE optional)
  const longMsgRe =
    /\bMESSAGE\b(?:\s+(?:ID\s+'([A-Za-z0-9_/]+)'|TYPE\s+'([EWIASX])'|NUMBER\s+'(\d{3})')){2,3}/gi;
  for (const match of code.matchAll(longMsgRe)) {
    const fullStart = (match.index ?? 0) + 1;
    const fullEnd = fullStart + match[0].length;
    if (col < fullStart || col > fullEnd) continue;
    const idMatch = /\bID\s+'([A-Za-z0-9_/]+)'/i.exec(match[0]);
    const numMatch = /\bNUMBER\s+'(\d{3})'/i.exec(match[0]);
    if (!idMatch?.[1] || !numMatch?.[1]) continue;
    const typeMatch = /\bTYPE\s+'([EWIASX])'/i.exec(match[0]);
    return {
      kind: "message",
      messageClass: idMatch[1].toUpperCase(),
      messageNumber: numMatch[1],
      messageType: normalizeMessageType(typeMatch?.[1]),
      rawToken: match[0],
      startCol: fullStart,
      endCol: fullEnd,
    };
  }

  // 3a. Direct text symbol: TEXT-001 / text-a01
  const textSymRe = /\bTEXT-([A-Za-z0-9]{3})\b/gi;
  for (const match of code.matchAll(textSymRe)) {
    const startCol = (match.index ?? 0) + 1;
    const endCol = startCol + match[0].length;
    if (col >= startCol && col <= endCol) {
      return {
        kind: "textSymbol",
        symbolKey: match[1]!.toUpperCase(),
        ...(fileContext?.objectType ? { objectType: objectTypeCode(fileContext.objectType) } : {}),
        ...(fileContext?.objectName ? { objectName: fileContext.objectName.toUpperCase() } : {}),
        rawToken: match[0],
        startCol,
        endCol,
      };
    }
  }

  // 3b. Text literal with symbol key: 'Fallback'(001) / 'Fallback'(a01)
  const literalSymRe = /'([^']*)'\(([A-Za-z0-9]{3})\)/gi;
  for (const match of code.matchAll(literalSymRe)) {
    const startCol = (match.index ?? 0) + 1;
    const endCol = startCol + match[0].length;
    if (col >= startCol && col <= endCol) {
      return {
        kind: "textSymbol",
        symbolKey: match[2]!.toUpperCase(),
        fallbackText: match[1],
        ...(fileContext?.objectType ? { objectType: objectTypeCode(fileContext.objectType) } : {}),
        ...(fileContext?.objectName ? { objectName: fileContext.objectName.toUpperCase() } : {}),
        rawToken: match[0],
        startCol,
        endCol,
      };
    }
  }

  return null;
}

export interface HoverDecodeCache {
  get(key: string): SapHoverDecodeResult | undefined;
  set(key: string, value: SapHoverDecodeResult): void;
  has(key: string): boolean;
  clear(): void;
  readonly size: number;
}

export function createHoverDecodeCache(maxEntries = 200): HoverDecodeCache {
  const store = new Map<string, SapHoverDecodeResult>();
  return {
    get(key: string): SapHoverDecodeResult | undefined {
      return store.get(key);
    },
    set(key: string, value: SapHoverDecodeResult): void {
      if (store.size >= maxEntries && !store.has(key)) {
        const oldest = store.keys().next().value;
        if (typeof oldest === "string") store.delete(oldest);
      }
      store.set(key, value);
    },
    has(key: string): boolean {
      return store.has(key);
    },
    clear(): void {
      store.clear();
    },
    get size(): number {
      return store.size;
    },
  };
}

export const defaultHoverDecodeCache: HoverDecodeCache = createHoverDecodeCache();

export function buildHoverDecodeCacheKey(input: {
  readonly targetEnv?: SapEnvironment | undefined;
  readonly kind: SapHoverDecodeKind;
  readonly messageClass?: string | undefined;
  readonly messageNumber?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly symbolKey?: string | undefined;
  readonly language?: string | undefined;
}): string {
  const env = input.targetEnv ?? "DEV";
  const lang = (input.language ?? "").trim().toUpperCase();
  if (input.kind === "message") {
    return [
      env,
      "message",
      (input.messageClass ?? "").trim().toUpperCase(),
      (input.messageNumber ?? "").trim(),
      lang,
    ].join(":");
  }
  return [
    env,
    "textSymbol",
    (input.objectType ?? "").trim().toUpperCase(),
    (input.objectName ?? "").trim().toUpperCase(),
    (input.symbolKey ?? "").trim().toUpperCase(),
    lang,
  ].join(":");
}

export interface DecodeAbapHoverInput {
  readonly target: HoverDecodeTarget;
  readonly apiClient?: SapApiClient | null | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly language?: string | undefined;
  readonly cache?: HoverDecodeCache | undefined;
  readonly signal?: AbortSignal | undefined;
}

export function hoverDecodeResultToCard(
  target: HoverDecodeTarget,
  result: SapHoverDecodeResult,
): SapRichHoverCard {
  const languageLabel = formatHoverLanguageLabel(result.language, result.fallbackLanguage);
  if (target.kind === "message") {
    const messageType = normalizeMessageType(result.messageType ?? target.messageType);
    const status = result.unsupported ? "unsupported" : result.found ? "found" : "not_found";
    return {
      kind: "message",
      messageClass: (result.messageClass ?? target.messageClass).toUpperCase(),
      messageNumber: result.messageNumber ?? target.messageNumber,
      ...(messageType ? { messageType } : {}),
      typeLabel: formatMessageTypeLabel(messageType),
      ...(result.text ? { text: result.text } : {}),
      languageLabel,
      status,
      ...(result.reason ? { reason: result.reason } : {}),
    };
  }
  const status = result.unsupported ? "unsupported" : result.found ? "found" : "not_found";
  return {
    kind: "textSymbol",
    symbolKey: (result.symbolKey ?? target.symbolKey).toUpperCase(),
    ...(result.text ? { text: result.text } : {}),
    ...(target.fallbackText ? { fallbackText: target.fallbackText } : {}),
    languageLabel,
    status,
    ...(result.reason ? { reason: result.reason } : {}),
  };
}

export async function decodeAbapHoverTarget(
  input: DecodeAbapHoverInput,
): Promise<SapRichHoverCard | null> {
  const { target, apiClient, workspaceId, profileId, targetEnv, language, signal } = input;
  const cache = input.cache ?? defaultHoverDecodeCache;

  const cacheKey = buildHoverDecodeCacheKey({
    targetEnv,
    kind: target.kind,
    ...(target.kind === "message"
      ? { messageClass: target.messageClass, messageNumber: target.messageNumber }
      : {
          objectType: target.objectType,
          objectName: target.objectName,
          symbolKey: target.symbolKey,
        }),
    language,
  });

  const cached = cache.get(cacheKey);
  if (cached) {
    return hoverDecodeResultToCard(target, { ...cached, cached: true });
  }

  if (!apiClient) {
    if (target.kind === "textSymbol" && target.fallbackText) {
      return {
        kind: "textSymbol",
        symbolKey: target.symbolKey,
        fallbackText: target.fallbackText,
        languageLabel: "LOCAL",
        status: "not_found",
      };
    }
    return null;
  }

  const params: SapHoverDecodeParams =
    target.kind === "message"
      ? {
          kind: "message",
          messageClass: target.messageClass,
          messageNumber: target.messageNumber,
          ...(target.messageType ? { messageType: target.messageType } : {}),
          ...(targetEnv ? { targetEnv } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(profileId ? { profileId } : {}),
          ...(language ? { language } : {}),
        }
      : {
          kind: "textSymbol",
          symbolKey: target.symbolKey,
          ...(target.objectType ? { objectType: target.objectType } : {}),
          ...(target.objectName ? { objectName: target.objectName } : {}),
          ...(targetEnv ? { targetEnv } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(profileId ? { profileId } : {}),
          ...(language ? { language } : {}),
        };

  try {
    const result = await apiClient.request("sap.hover.decode", params, {
      signal,
      timeoutMs: 8_000,
      caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
    });
    if (signal?.aborted) return null;
    cache.set(cacheKey, result);
    return hoverDecodeResultToCard(target, result);
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      return null;
    }
    const isUnsupported =
      error instanceof SapRpcError &&
      (error.code === "not_found" || error.code === "SAP_ENV_CAPABILITY_DISABLED");
    const reason = isUnsupported
      ? "Расшифровка недоступна в текущей версии шлюза"
      : error instanceof Error && error.message
        ? error.message
        : "Не удалось расшифровать текст в SAP";
    if (target.kind === "message") {
      return {
        kind: "message",
        messageClass: target.messageClass,
        messageNumber: target.messageNumber,
        ...(target.messageType ? { messageType: target.messageType } : {}),
        typeLabel: formatMessageTypeLabel(target.messageType),
        languageLabel: (language ?? "RU").toUpperCase(),
        status: isUnsupported ? "unsupported" : "error",
        reason,
      };
    }
    return {
      kind: "textSymbol",
      symbolKey: target.symbolKey,
      ...(target.fallbackText ? { fallbackText: target.fallbackText } : {}),
      languageLabel: (language ?? "RU").toUpperCase(),
      status: isUnsupported ? "unsupported" : "error",
      reason,
    };
  }
}

const DIRECTION_KEYWORDS: ReadonlySet<string> = new Set<AbapSignatureDirection>([
  "IMPORTING",
  "EXPORTING",
  "CHANGING",
  "RETURNING",
  "RAISING",
  "EXCEPTIONS",
]);

/**
 * Parses an ABAP method signature declaration into structured parameter rows.
 */
export function parseAbapSignatureParameters(signatureText: string): AbapSignatureParameter[] {
  const cleaned = signatureText.trim();
  if (!cleaned) return [];

  // Extract inline descriptions per line before collapsing whitespace.
  const lines = cleaned.split(/\r?\n/);
  const descriptionByParam = new Map<string, string>();
  const codeLines: string[] = [];

  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf('"');
    const codePart = commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
    const commentPart = commentIdx >= 0 ? rawLine.slice(commentIdx + 1).trim() : "";
    codeLines.push(codePart);
    if (commentPart) {
      const paramMatch =
        /(?:VALUE\s*\(\s*([A-Za-z0-9_/~-]+)\s*\)|REFERENCE\s*\(\s*([A-Za-z0-9_/~-]+)\s*\)|\b([A-Za-z_][A-Za-z0-9_]*)\b)\s+(?:TYPE|LIKE)\b/i.exec(
          codePart,
        );
      const paramName = (paramMatch?.[1] ?? paramMatch?.[2] ?? paramMatch?.[3])?.toLowerCase();
      if (paramName) {
        descriptionByParam.set(paramName, commentPart);
      }
    }
  }

  const normalized = codeLines.join(" ").replace(/\.$/, "").replace(/\s+/g, " ").trim();

  const sectionRe = /\b(IMPORTING|EXPORTING|CHANGING|RETURNING|RAISING|EXCEPTIONS)\b/gi;
  const sections: Array<{
    readonly dir: AbapSignatureDirection;
    readonly start: number;
    readonly bodyStart: number;
  }> = [];
  for (const match of normalized.matchAll(sectionRe)) {
    const dir = match[1]!.toUpperCase();
    if (!DIRECTION_KEYWORDS.has(dir)) continue;
    sections.push({
      dir: dir as AbapSignatureDirection,
      start: match.index ?? 0,
      bodyStart: (match.index ?? 0) + match[0].length,
    });
  }

  if (sections.length === 0) return [];

  const results: AbapSignatureParameter[] = [];

  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i]!;
    const nextStart = sections[i + 1]?.start ?? normalized.length;
    const body = normalized.slice(section.bodyStart, nextStart).trim();
    if (!body) continue;

    if (section.dir === "RAISING" || section.dir === "EXCEPTIONS") {
      const tokens = body
        .split(/[\s,]+/)
        .map((item) => item.replace(/^RESUMABLE\((.+)\)$/i, "$1").trim())
        .filter((item) => item.length > 0 && item !== "RESUMABLE");
      for (const token of tokens) {
        results.push({
          direction: section.dir,
          name: token,
          typeText: "",
        });
      }
      continue;
    }

    const paramRe =
      /(?:VALUE\s*\(\s*([A-Za-z0-9_/~-]+)\s*\)|REFERENCE\s*\(\s*([A-Za-z0-9_/~-]+)\s*\)|(!?[A-Za-z_][A-Za-z0-9_]*))\s+(TYPE(?:\s+(?:REF\s+TO|STANDARD\s+TABLE\s+OF|SORTED\s+TABLE\s+OF|HASHED\s+TABLE\s+OF|TABLE\s+OF|RANGE\s+OF|LINE\s+OF))?|LIKE(?:\s+(?:REF\s+TO|TABLE\s+OF|LINE\s+OF))?)\s+([A-Za-z0-9_/~=>-]+(?:\s+WITH\s+[A-Za-z0-9_\s]+?)?)(?=\s+(?:OPTIONAL|DEFAULT\b|VALUE\s*\(|REFERENCE\s*\(|!?[A-Za-z_][A-Za-z0-9_]*\s+(?:TYPE|LIKE)\b)|$)/gi;

    for (const match of body.matchAll(paramRe)) {
      const name = (match[1] ?? match[2] ?? match[3] ?? "").replace(/^!/, "");
      if (!name) continue;
      const typeKw = match[4]!.replace(/\s+/g, " ").trim().toUpperCase();
      const typeName = match[5]!.trim();
      const typeText = `${typeKw} ${typeName}`;
      const description = descriptionByParam.get(name.toLowerCase());
      results.push({
        direction: section.dir,
        name,
        typeText,
        ...(description ? { description } : {}),
      });
    }
  }

  return results;
}

function symbolKindBadge(kind: AbaplintSymbolKind | undefined): string {
  switch (kind) {
    case "method":
      return "M";
    case "attribute":
      return "A";
    case "variable":
      return "V";
    case "type":
      return "T";
    case "constant":
      return "C";
    case "event":
      return "E";
    case "form":
    case "function":
      return "F";
    case "class":
      return "CL";
    case "interface":
      return "IF";
    default:
      return "S";
  }
}

function formatVisibilityLabel(
  visibility: AbaplintVisibility | string | undefined,
): "Public" | "Protected" | "Private" | undefined {
  const upper = (visibility ?? "").trim().toUpperCase();
  if (upper === "PUBLIC") return "Public";
  if (upper === "PROTECTED") return "Protected";
  if (upper === "PRIVATE") return "Private";
  return undefined;
}

export interface LocalDeclarationFallback {
  readonly kind: AbaplintSymbolKind;
  readonly symbol: string;
  readonly typeText: string;
}

/**
 * Lightweight local fallback for variable/type/constant declarations when abaplint hover returns no match.
 */
export function findLocalDeclarationFallback(
  lines: readonly string[] | undefined,
  symbolName: string,
): LocalDeclarationFallback | null {
  if (!lines || lines.length === 0) return null;
  const clean = symbolName.trim();
  if (!clean || clean.length < 2) return null;
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declRe = new RegExp(
    `\\b(DATA|CONSTANTS|TYPES|CLASS-DATA|STATICS|FIELD-SYMBOLS)\\b[^.]*?\\b${escaped}\\b\\s+(TYPE(?:\\s+(?:REF\\s+TO|STANDARD\\s+TABLE\\s+OF|SORTED\\s+TABLE\\s+OF|HASHED\\s+TABLE\\s+OF|TABLE\\s+OF|RANGE\\s+OF))?|LIKE(?:\\s+(?:REF\\s+TO|TABLE\\s+OF))?)\\s+([A-Za-z0-9_/~=>-]+)`,
    "i",
  );
  for (const line of lines) {
    const code = stripInlineCommentPrefix(line);
    const match = declRe.exec(code);
    if (!match) continue;
    const kw = match[1]!.toUpperCase();
    const kind: AbaplintSymbolKind =
      kw === "CONSTANTS"
        ? "constant"
        : kw === "TYPES"
          ? "type"
          : kw === "CLASS-DATA"
            ? "attribute"
            : "variable";
    const typeText = `${match[2]!.replace(/\s+/g, " ").trim().toUpperCase()} ${match[3]!.trim()}`;
    return { kind, symbol: clean, typeText };
  }
  return null;
}

export interface BuildRichHoverCardInput {
  readonly hoverInfo?: AbaplintHoverInfo | null | undefined;
  readonly localFallback?: LocalDeclarationFallback | null | undefined;
  readonly canNavigate?: boolean | undefined;
}

/**
 * Builds a structured signature/type hover card from abaplint hover info or local declaration fallback.
 */
export function buildRichHoverCard(input: BuildRichHoverCardInput): SapRichHoverCard | null {
  const { hoverInfo, localFallback, canNavigate = true } = input;
  if (hoverInfo?.found) {
    const owner = hoverInfo.ownerName?.trim().toUpperCase();
    const symbol = (hoverInfo.symbol ?? "").trim();
    const title =
      owner && symbol && !symbol.includes("=>") && hoverInfo.kind === "method"
        ? `${owner}=>${symbol.toUpperCase()}`
        : owner && symbol && !symbol.includes("=>") && hoverInfo.kind === "attribute"
          ? `${owner}=>${symbol}`
          : symbol || owner || "";
    if (!title) return null;

    const parameters = hoverInfo.signature ? parseAbapSignatureParameters(hoverInfo.signature) : [];
    const visibility = formatVisibilityLabel(hoverInfo.visibility);
    const sourceLabel = hoverInfo.origin === "dependency_metadata" ? "SAP metadata" : "Local";
    return {
      kind: "signature",
      badge: symbolKindBadge(hoverInfo.kind),
      title,
      ...(visibility ? { visibility } : {}),
      parameters,
      ...(hoverInfo.typeText ? { typeText: hoverInfo.typeText } : {}),
      ...(hoverInfo.signature && parameters.length === 0
        ? { signatureLine: hoverInfo.signature }
        : {}),
      sourceLabel,
      ...(owner ? { ownerName: owner } : {}),
      ...(canNavigate ? { hint: "⌘Click to open" } : {}),
    };
  }

  if (localFallback) {
    return {
      kind: "signature",
      badge: symbolKindBadge(localFallback.kind),
      title: localFallback.symbol,
      parameters: [],
      typeText: localFallback.typeText,
      sourceLabel: "Local",
      ...(canNavigate ? { hint: "⌘Click to open" } : {}),
    };
  }

  return null;
}
