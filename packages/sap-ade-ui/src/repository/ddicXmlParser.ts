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
  const n = filePath.trim().toLowerCase();
  return n.endsWith(".tabl.xml")
    ? "TABL"
    : n.endsWith(".dtel.xml")
      ? "DTEL"
      : n.endsWith(".doma.xml")
        ? "DOMA"
        : null;
}

const ENT: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decodeXml = (s: string) =>
  s.replace(
    /&(?:(lt|gt|quot|apos|amp)|#x([0-9a-fA-F]+)|#(\d+));/g,
    (m, k?: string, hx?: string, dc?: string) =>
      k
        ? ENT[k]!
        : hx
          ? String.fromCodePoint(Number.parseInt(hx, 16))
          : dc
            ? String.fromCodePoint(Number.parseInt(dc, 10))
            : m,
  );
const tag1 = (xml: string, t: string) =>
  new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, "i").exec(xml)?.[1];
const tags = (xml: string, t: string) =>
  Array.from(
    xml.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, "gi")),
    (m) => m[1]!,
  );
const txt = (b: string, t: string) => {
  const r = tag1(b, t);
  return r !== undefined ? decodeXml(r).trim() || undefined : undefined;
};
const up = (b: string, t: string) => txt(b, t)?.toUpperCase();
const num = (b: string, t: string) => {
  const n = Number.parseInt(txt(b, t) ?? "", 10);
  return Number.isFinite(n) ? n : undefined;
};
const pos = (b: string, t: string) => {
  const n = num(b, t);
  return n && n > 0 ? n : undefined;
};
const flg = (b: string, t: string) => up(b, t) === "X";
const inferName = (p?: string) =>
  p
    ? (/^([a-z0-9_#/$%-]+)\.(?:tabl|dtel|doma)\.xml$/i
        .exec(p.replaceAll("\\", "/").split("/").at(-1) ?? "")?.[1]
        ?.replaceAll("#", "/")
        .toUpperCase() ?? "")
    : "";

export function parseLocalDdicXml(xml: string, filePath?: string): ParseLocalDdicXmlResult {
  const s = xml.trim();
  if (!s.startsWith("<")) return { ok: false, error: "Пустой или некорректный DDIC XML." };
  const kind: LocalDdicKind | null =
    (filePath ? detectLocalDdicKind(filePath) : null) ??
    (/<DD02V(?:\s|>)|<DD03P_TABLE(?:\s|>)/i.test(s)
      ? "TABL"
      : /<DD04V(?:\s|>)/i.test(s)
        ? "DTEL"
        : /<DD01V(?:\s|>)|<DD07V_TAB(?:\s|>)/i.test(s)
          ? "DOMA"
          : null);
  if (!kind)
    return {
      ok: false,
      error: "Не удалось определить тип DDIC (поддерживаются TABL, DTEL, DOMA).",
    };

  if (kind === "TABL") {
    const h = tag1(s, "DD02V") ?? "";
    const tabName = (up(h, "TABNAME") ?? inferName(filePath)).toUpperCase();
    if (!tabName) return { ok: false, error: "Не найдено имя таблицы (TABNAME) в .tabl.xml." };
    const tabClass = up(h, "TABCLASS");
    const fields: ParsedLocalDdicTableField[] = [];
    for (const b of tags(tag1(s, "DD03P_TABLE") ?? s, "DD03P")) {
      const fieldName = up(b, "FIELDNAME");
      if (!fieldName) continue;
      fields.push({
        fieldName,
        isKey: flg(b, "KEYFLAG"),
        rollName: up(b, "ROLLNAME"),
        dataType: up(b, "DATATYPE"),
        length: num(b, "LENG") ?? num(b, "INTLEN"),
        decimals: pos(b, "DECIMALS"),
        domainName: up(b, "DOMNAME"),
        description: txt(b, "DDTEXT"),
        notNull: flg(b, "NOTNULL"),
        precField: up(b, "PRECFIELD"),
        isInclude: fieldName === ".INCLUDE" || fieldName === ".APPEND",
      });
    }
    return {
      ok: true,
      data: {
        kind: "TABL",
        tabName,
        description: txt(h, "DDTEXT"),
        tabClass,
        deliveryClass: up(h, "CONTFLAG"),
        isTransparentTable: tabClass === "TRANSP" || tabClass === "POOL" || tabClass === "CLUSTER",
        fields,
        fieldCount: fields.length,
        keyCount: fields.filter((f) => f.isKey).length,
      },
    };
  }

  if (kind === "DTEL") {
    const h = tag1(s, "DD04V") ?? "";
    const rollName = (up(h, "ROLLNAME") ?? inferName(filePath)).toUpperCase();
    if (!rollName)
      return { ok: false, error: "Не найдено имя элемента данных (ROLLNAME) в .dtel.xml." };
    const [heading, short, medium, long] = [
      txt(h, "REPTEXT"),
      txt(h, "SCRTEXT_S"),
      txt(h, "SCRTEXT_M"),
      txt(h, "SCRTEXT_L"),
    ];
    return {
      ok: true,
      data: {
        kind: "DTEL",
        rollName,
        domainName: up(h, "DOMNAME"),
        dataType: up(h, "DATATYPE"),
        length: num(h, "LENG"),
        decimals: pos(h, "DECIMALS"),
        outputLength: num(h, "OUTPUTLEN"),
        description: txt(h, "DDTEXT"),
        searchHelp: up(h, "SHLPNAME"),
        labels: {
          ...(heading ? { heading } : {}),
          ...(short ? { short } : {}),
          ...(medium ? { medium } : {}),
          ...(long ? { long } : {}),
        },
      },
    };
  }

  const h = tag1(s, "DD01V") ?? "";
  const domainName = (up(h, "DOMNAME") ?? inferName(filePath)).toUpperCase();
  if (!domainName) return { ok: false, error: "Не найдено имя домена (DOMNAME) в .doma.xml." };
  const fixedValues: ParsedLocalDdicFixedValue[] = [];
  for (const b of tags(tag1(s, "DD07V_TAB") ?? s, "DD07V")) {
    const low = txt(b, "DOMVALUE_L");
    if (low === undefined) continue;
    const high = txt(b, "DOMVALUE_H");
    const description = txt(b, "DDTEXT");
    fixedValues.push({ low, ...(high ? { high } : {}), ...(description ? { description } : {}) });
  }
  return {
    ok: true,
    data: {
      kind: "DOMA",
      domainName,
      description: txt(h, "DDTEXT"),
      dataType: up(h, "DATATYPE"),
      length: num(h, "LENG"),
      decimals: pos(h, "DECIMALS"),
      outputLength: num(h, "OUTPUTLEN"),
      lowercase: flg(h, "LOWERCASE"),
      signFlag: flg(h, "SIGNFLAG"),
      conversionExit: up(h, "CONVEXIT"),
      valueTable: up(h, "ENTITYTAB"),
      fixedValues,
    },
  };
}

export function parseDdicXml(xml: string, filePath?: string): ParsedLocalDdicObject {
  const res = parseLocalDdicXml(xml, filePath);
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
