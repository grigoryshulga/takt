export type LocalDdicKind = "TABL" | "DTEL" | "DOMA";

export interface ParsedLocalDdicTableField {
  readonly fieldName: string;
  readonly isKey: boolean;
  readonly rollName?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly domainName?: string | undefined;
  readonly description?: string | undefined;
  readonly notNull: boolean;
  readonly precField?: string | undefined;
  readonly isInclude: boolean;
}

export interface ParsedLocalDdicTabl {
  readonly kind: "TABL";
  readonly tabName: string;
  readonly description?: string | undefined;
  readonly tabClass?: string | undefined;
  readonly deliveryClass?: string | undefined;
  readonly isTransparentTable: boolean;
  readonly fields: readonly ParsedLocalDdicTableField[];
  readonly fieldCount: number;
  readonly keyCount: number;
}

export interface ParsedLocalDdicDtelLabels {
  readonly heading?: string | undefined;
  readonly short?: string | undefined;
  readonly medium?: string | undefined;
  readonly long?: string | undefined;
}

export interface ParsedLocalDdicDtel {
  readonly kind: "DTEL";
  readonly rollName: string;
  readonly domainName?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly outputLength?: number | undefined;
  readonly description?: string | undefined;
  readonly labels: ParsedLocalDdicDtelLabels;
  readonly searchHelp?: string | undefined;
}

export interface ParsedLocalDdicFixedValue {
  readonly low: string;
  readonly high?: string | undefined;
  readonly description?: string | undefined;
}

export interface ParsedLocalDdicDoma {
  readonly kind: "DOMA";
  readonly domainName: string;
  readonly description?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly outputLength?: number | undefined;
  readonly lowercase: boolean;
  readonly signFlag: boolean;
  readonly conversionExit?: string | undefined;
  readonly valueTable?: string | undefined;
  readonly fixedValues: readonly ParsedLocalDdicFixedValue[];
}

export type ParsedLocalDdicObject = ParsedLocalDdicTabl | ParsedLocalDdicDtel | ParsedLocalDdicDoma;

export type ParseLocalDdicXmlResult =
  | { readonly ok: true; readonly data: ParsedLocalDdicObject }
  | { readonly ok: false; readonly error: string };

export function detectLocalDdicKind(filePath: string): LocalDdicKind | null {
  const normalized = filePath.trim().toLowerCase();
  if (normalized.endsWith(".tabl.xml")) return "TABL";
  if (normalized.endsWith(".dtel.xml")) return "DTEL";
  if (normalized.endsWith(".doma.xml")) return "DOMA";
  return null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function extractFirstTagBlock(xml: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i");
  const match = re.exec(xml);
  return match?.[1];
}

function extractAllTagBlocks(xml: string, tagName: string): readonly string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "gi");
  const results: string[] = [];
  for (const match of xml.matchAll(re)) {
    if (match[1] !== undefined) {
      results.push(match[1]);
    }
  }
  return results;
}

function readTagText(block: string, tagName: string): string | undefined {
  const raw = extractFirstTagBlock(block, tagName);
  if (raw === undefined) return undefined;
  const decoded = decodeXmlEntities(raw).trim();
  return decoded.length > 0 ? decoded : undefined;
}

function readTagInt(block: string, tagName: string): number | undefined {
  const raw = readTagText(block, tagName);
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readTagFlag(block: string, tagName: string): boolean {
  const raw = readTagText(block, tagName);
  return raw?.toUpperCase() === "X";
}

function inferNameFromPath(filePath: string | undefined): string {
  if (!filePath) return "";
  const clean = filePath.replaceAll("\\", "/");
  const base = clean.slice(clean.lastIndexOf("/") + 1);
  const match = /^([a-z0-9_#/$%-]+)\.(?:tabl|dtel|doma)\.xml$/i.exec(base);
  return match?.[1]?.replaceAll("#", "/").toUpperCase() ?? "";
}

function inferKindFromXml(xml: string): LocalDdicKind | null {
  if (/<DD02V(?:\s|>)/i.test(xml) || /<DD03P_TABLE(?:\s|>)/i.test(xml)) return "TABL";
  if (/<DD04V(?:\s|>)/i.test(xml)) return "DTEL";
  if (/<DD01V(?:\s|>)/i.test(xml) || /<DD07V_TAB(?:\s|>)/i.test(xml)) return "DOMA";
  return null;
}

function parseTablXml(xml: string, filePath?: string): ParseLocalDdicXmlResult {
  const header = extractFirstTagBlock(xml, "DD02V") ?? "";
  const tabName = (readTagText(header, "TABNAME") ?? inferNameFromPath(filePath)).toUpperCase();
  if (!tabName) {
    return { ok: false, error: "Не найдено имя таблицы (TABNAME) в .tabl.xml." };
  }
  const description = readTagText(header, "DDTEXT");
  const tabClass = readTagText(header, "TABCLASS")?.toUpperCase();
  const deliveryClass = readTagText(header, "CONTFLAG")?.toUpperCase();
  const isTransparentTable = tabClass === "TRANSP" || tabClass === "POOL" || tabClass === "CLUSTER";

  const tableBlock = extractFirstTagBlock(xml, "DD03P_TABLE") ?? xml;
  const fieldBlocks = extractAllTagBlocks(tableBlock, "DD03P");
  const fields: ParsedLocalDdicTableField[] = [];

  for (const block of fieldBlocks) {
    const fieldName = readTagText(block, "FIELDNAME");
    if (!fieldName) continue;
    const upperField = fieldName.toUpperCase();
    const isInclude = upperField === ".INCLUDE" || upperField === ".APPEND";
    const isKey = readTagFlag(block, "KEYFLAG");
    const rollName = readTagText(block, "ROLLNAME")?.toUpperCase();
    const dataType = readTagText(block, "DATATYPE")?.toUpperCase();
    const length = readTagInt(block, "LENG") ?? readTagInt(block, "INTLEN");
    const decimals = readTagInt(block, "DECIMALS");
    const domainName = readTagText(block, "DOMNAME")?.toUpperCase();
    const fieldDesc = readTagText(block, "DDTEXT");
    const notNull = readTagFlag(block, "NOTNULL");
    const precField = readTagText(block, "PRECFIELD")?.toUpperCase();

    fields.push({
      fieldName: upperField,
      isKey,
      ...(rollName ? { rollName } : {}),
      ...(dataType ? { dataType } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(decimals !== undefined && decimals > 0 ? { decimals } : {}),
      ...(domainName ? { domainName } : {}),
      ...(fieldDesc ? { description: fieldDesc } : {}),
      notNull,
      ...(precField ? { precField } : {}),
      isInclude,
    });
  }

  const keyCount = fields.filter((field) => field.isKey).length;
  return {
    ok: true,
    data: {
      kind: "TABL",
      tabName,
      ...(description ? { description } : {}),
      ...(tabClass ? { tabClass } : {}),
      ...(deliveryClass ? { deliveryClass } : {}),
      isTransparentTable,
      fields,
      fieldCount: fields.length,
      keyCount,
    },
  };
}

function parseDtelXml(xml: string, filePath?: string): ParseLocalDdicXmlResult {
  const header = extractFirstTagBlock(xml, "DD04V") ?? "";
  const rollName = (readTagText(header, "ROLLNAME") ?? inferNameFromPath(filePath)).toUpperCase();
  if (!rollName) {
    return { ok: false, error: "Не найдено имя элемента данных (ROLLNAME) в .dtel.xml." };
  }
  const domainName = readTagText(header, "DOMNAME")?.toUpperCase();
  const dataType = readTagText(header, "DATATYPE")?.toUpperCase();
  const length = readTagInt(header, "LENG");
  const decimals = readTagInt(header, "DECIMALS");
  const outputLength = readTagInt(header, "OUTPUTLEN");
  const description = readTagText(header, "DDTEXT");
  const searchHelp = readTagText(header, "SHLPNAME")?.toUpperCase();

  const heading = readTagText(header, "REPTEXT");
  const short = readTagText(header, "SCRTEXT_S");
  const medium = readTagText(header, "SCRTEXT_M");
  const long = readTagText(header, "SCRTEXT_L");

  return {
    ok: true,
    data: {
      kind: "DTEL",
      rollName,
      ...(domainName ? { domainName } : {}),
      ...(dataType ? { dataType } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(decimals !== undefined && decimals > 0 ? { decimals } : {}),
      ...(outputLength !== undefined ? { outputLength } : {}),
      ...(description ? { description } : {}),
      labels: {
        ...(heading ? { heading } : {}),
        ...(short ? { short } : {}),
        ...(medium ? { medium } : {}),
        ...(long ? { long } : {}),
      },
      ...(searchHelp ? { searchHelp } : {}),
    },
  };
}

function parseDomaXml(xml: string, filePath?: string): ParseLocalDdicXmlResult {
  const header = extractFirstTagBlock(xml, "DD01V") ?? "";
  const domainName = (readTagText(header, "DOMNAME") ?? inferNameFromPath(filePath)).toUpperCase();
  if (!domainName) {
    return { ok: false, error: "Не найдено имя домена (DOMNAME) в .doma.xml." };
  }
  const description = readTagText(header, "DDTEXT");
  const dataType = readTagText(header, "DATATYPE")?.toUpperCase();
  const length = readTagInt(header, "LENG");
  const decimals = readTagInt(header, "DECIMALS");
  const outputLength = readTagInt(header, "OUTPUTLEN");
  const lowercase = readTagFlag(header, "LOWERCASE");
  const signFlag = readTagFlag(header, "SIGNFLAG");
  const conversionExit = readTagText(header, "CONVEXIT")?.toUpperCase();
  const valueTable = readTagText(header, "ENTITYTAB")?.toUpperCase();

  const valuesBlock = extractFirstTagBlock(xml, "DD07V_TAB") ?? xml;
  const valueItems = extractAllTagBlocks(valuesBlock, "DD07V");
  const fixedValues: ParsedLocalDdicFixedValue[] = [];
  for (const item of valueItems) {
    const low = readTagText(item, "DOMVALUE_L");
    if (low === undefined) continue;
    const high = readTagText(item, "DOMVALUE_H");
    const valDesc = readTagText(item, "DDTEXT");
    fixedValues.push({
      low,
      ...(high ? { high } : {}),
      ...(valDesc ? { description: valDesc } : {}),
    });
  }

  return {
    ok: true,
    data: {
      kind: "DOMA",
      domainName,
      ...(description ? { description } : {}),
      ...(dataType ? { dataType } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(decimals !== undefined && decimals > 0 ? { decimals } : {}),
      ...(outputLength !== undefined ? { outputLength } : {}),
      lowercase,
      signFlag,
      ...(conversionExit ? { conversionExit } : {}),
      ...(valueTable ? { valueTable } : {}),
      fixedValues,
    },
  };
}

export function parseLocalDdicXml(xml: string, filePath?: string): ParseLocalDdicXmlResult {
  const trimmed = xml.trim();
  if (!trimmed || !trimmed.startsWith("<")) {
    return { ok: false, error: "Пустой или некорректный DDIC XML." };
  }

  const kind = (filePath ? detectLocalDdicKind(filePath) : null) ?? inferKindFromXml(trimmed);
  if (!kind) {
    return {
      ok: false,
      error: "Не удалось определить тип DDIC (поддерживаются TABL, DTEL, DOMA).",
    };
  }

  if (kind === "TABL") return parseTablXml(trimmed, filePath);
  if (kind === "DTEL") return parseDtelXml(trimmed, filePath);
  return parseDomaXml(trimmed, filePath);
}

export function parseDdicXml(xml: string, filePath?: string): ParsedLocalDdicObject {
  const result = parseLocalDdicXml(xml, filePath);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.data;
}
