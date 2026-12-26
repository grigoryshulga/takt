import { objectTypeCode } from "../core/models";
import type {
  SapDdicDefinition,
  SapDdicFixedValue,
  SapDdicKind,
  SapDdicLinkTarget,
} from "../core/sapRpcTypes";

const ACCESS: Record<string, string> = {
  STANDARD: "Стандартная (STANDARD)",
  T: "Стандартная (STANDARD)",
  SORTED: "Сортированная (SORTED)",
  S: "Сортированная (SORTED)",
  HASHED: "Хешированная (HASHED)",
  H: "Хешированная (HASHED)",
  INDEX: "Индексная (INDEX)",
  I: "Индексная (INDEX)",
  ANY: "Любая (ANY)",
  A: "Любая (ANY)",
};
const KEY_DEF: Record<string, string> = {
  USER_DEFINED: "Заданный",
  KEY_COMPONENTS: "Заданный",
  COMPONENTS: "Заданный",
  K: "Заданный",
  DEFAULT: "Стандартный",
  STANDARD: "Стандартный",
  D: "Стандартный",
  ROW_TYPE: "Вся строка",
  ENTIRE_LINE: "Вся строка",
  R: "Вся строка",
  EMPTY: "Пустой",
  E: "Пустой",
};
const KEY_KIND: Record<string, string> = {
  UNIQUE: "Уникальный",
  U: "Уникальный",
  NON_UNIQUE: "Неуникальный",
  "NON-UNIQUE": "Неуникальный",
  N: "Неуникальный",
  NOT_SPECIFIED: "Не задан",
  GENERIC: "Не задан",
  G: "Не задан",
};
const TAB_CLASS: Record<string, string> = {
  TRANSP: "Прозрачная таблица",
  INTTAB: "Структура",
  APPEND: "Append-структура",
  POOL: "Пул-таблица",
  CLUSTER: "Кластер-таблица",
  VIEW: "Ракурс",
};
const KIND_LABEL: Record<string, string> = {
  TTYP: "Табличный тип",
  TABL: "Таблица",
  STRU: "Структура",
  INTTAB: "Структура",
  DTEL: "Элемент данных",
  DOMA: "Домен",
};
const LABEL_KIND: Record<string, string> = {
  SHORT: "Краткая",
  S: "Краткая",
  SCRTEXT_S: "Краткая",
  MEDIUM: "Средняя",
  M: "Средняя",
  SCRTEXT_M: "Средняя",
  LONG: "Длинная",
  L: "Длинная",
  SCRTEXT_L: "Длинная",
  HEADING: "Заголовок",
  H: "Заголовок",
  REPTEXT: "Заголовок",
};

const lookup = (map: Record<string, string>, raw: string | undefined, empty: string) => {
  const c = raw?.trim().toUpperCase();
  return c ? (map[c] ?? raw?.trim() ?? empty) : empty;
};

export function formatCountRu(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(count));
  const m100 = n % 100;
  const m10 = m100 % 10;
  return `${n} ${m100 >= 11 && m100 <= 14 ? many : m10 === 1 ? one : m10 >= 2 && m10 <= 4 ? few : many}`;
}

export const formatDdicAccessMode = (m: string | undefined) => lookup(ACCESS, m, "-");
export const formatDdicKeyKind = (k: string | undefined) => lookup(KEY_KIND, k, "-");
export const formatDdicTabClass = (t: string | undefined) => lookup(TAB_CLASS, t, "");
export const formatDdicKindLabel = (k: SapDdicKind | string) =>
  KIND_LABEL[objectTypeCode(k)] ?? "Объект DDIC";
export const formatDdicLabelKind = (k: string) => lookup(LABEL_KIND, k, "-");

export function formatDdicKeyDef(keyDef: string | undefined): string {
  const c = keyDef?.trim().toUpperCase();
  if (!c) return "-";
  return KEY_DEF[c] ? `${KEY_DEF[c]} (${c})` : keyDef?.trim() || "-";
}

export function formatDdicTechnicalType(t?: string, len?: number, dec?: number): string {
  const c = t?.trim().toUpperCase();
  if (!c) return "";
  if (len !== undefined && len > 0)
    return dec !== undefined && dec > 0 ? `${c}(${len},${dec})` : `${c}(${len})`;
  return c;
}

export const isTransparentTable = (
  ddic: SapDdicDefinition | undefined,
  resolvedType: string,
  isStructure: boolean,
) =>
  ddic
    ? ddic.kind === "TABL" && ddic.tabClass?.trim().toUpperCase() === "TRANSP"
    : objectTypeCode(resolvedType) === "TABL" && !isStructure;

export function formatDdicFixedValueRange(item: SapDdicFixedValue): string {
  const lo = item.low.trim();
  const hi = item.high?.trim();
  return lo && hi && hi !== lo ? `${lo}–${hi}` : lo || hi || "-";
}

export const formatDdicLinkChipText = (t: SapDdicLinkTarget) =>
  `${objectTypeCode(t.type)} ${t.name.trim().toUpperCase()}`;
