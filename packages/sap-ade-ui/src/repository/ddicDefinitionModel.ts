import { objectTypeCode } from "../core/models";
import type {
  SapDdicDefinition,
  SapDdicFixedValue,
  SapDdicKind,
  SapDdicLinkTarget,
} from "../core/sapRpcTypes";

export function formatCountRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = mod100 % 10;
  const word =
    mod100 >= 11 && mod100 <= 14 ? many : mod10 === 1 ? one : mod10 >= 2 && mod10 <= 4 ? few : many;
  return `${abs} ${word}`;
}

export function formatDdicAccessMode(mode: string | undefined): string {
  const code = mode?.trim().toUpperCase();
  if (!code) return "-";
  switch (code) {
    case "STANDARD":
    case "T":
      return "Стандартная (STANDARD)";
    case "SORTED":
    case "S":
      return "Сортированная (SORTED)";
    case "HASHED":
    case "H":
      return "Хешированная (HASHED)";
    case "INDEX":
    case "I":
      return "Индексная (INDEX)";
    case "ANY":
    case "A":
      return "Любая (ANY)";
    default:
      return mode?.trim() || "-";
  }
}

export function formatDdicKeyDef(keyDef: string | undefined): string {
  const code = keyDef?.trim().toUpperCase();
  if (!code) return "-";
  switch (code) {
    case "USER_DEFINED":
    case "KEY_COMPONENTS":
    case "COMPONENTS":
    case "K":
      return `Заданный (${code})`;
    case "DEFAULT":
    case "STANDARD":
    case "D":
      return `Стандартный (${code})`;
    case "ROW_TYPE":
    case "ENTIRE_LINE":
    case "R":
      return `Вся строка (${code})`;
    case "EMPTY":
    case "E":
      return `Пустой (${code})`;
    default:
      return keyDef?.trim() || "-";
  }
}

export function formatDdicKeyKind(keyKind: string | undefined): string {
  const code = keyKind?.trim().toUpperCase();
  if (!code) return "-";
  switch (code) {
    case "UNIQUE":
    case "U":
      return "Уникальный";
    case "NON_UNIQUE":
    case "NON-UNIQUE":
    case "N":
      return "Неуникальный";
    case "NOT_SPECIFIED":
    case "GENERIC":
    case "G":
      return "Не задан";
    default:
      return keyKind?.trim() || "-";
  }
}

export function formatDdicTabClass(tabClass: string | undefined): string {
  const code = tabClass?.trim().toUpperCase();
  if (!code) return "";
  switch (code) {
    case "TRANSP":
      return "Прозрачная таблица";
    case "INTTAB":
      return "Структура";
    case "APPEND":
      return "Append-структура";
    case "POOL":
      return "Пул-таблица";
    case "CLUSTER":
      return "Кластер-таблица";
    case "VIEW":
      return "Ракурс";
    default:
      return tabClass?.trim() || "";
  }
}

export function formatDdicKindLabel(kind: SapDdicKind | string): string {
  const code = objectTypeCode(kind);
  switch (code) {
    case "TTYP":
      return "Табличный тип";
    case "TABL":
      return "Таблица";
    case "STRU":
    case "INTTAB":
      return "Структура";
    case "DTEL":
      return "Элемент данных";
    case "DOMA":
      return "Домен";
    default:
      return "Объект DDIC";
  }
}

export function formatDdicLabelKind(kind: string): string {
  const code = kind.trim().toUpperCase();
  switch (code) {
    case "SHORT":
    case "S":
    case "SCRTEXT_S":
      return "Краткая";
    case "MEDIUM":
    case "M":
    case "SCRTEXT_M":
      return "Средняя";
    case "LONG":
    case "L":
    case "SCRTEXT_L":
      return "Длинная";
    case "HEADING":
    case "H":
    case "REPTEXT":
      return "Заголовок";
    default:
      return kind.trim() || "-";
  }
}

export function formatDdicTechnicalType(
  dataType?: string | undefined,
  length?: number | undefined,
  decimals?: number | undefined,
): string {
  const cleanType = dataType?.trim().toUpperCase();
  if (!cleanType) return "";
  if (length !== undefined && length > 0) {
    if (decimals !== undefined && decimals > 0) {
      return `${cleanType}(${length},${decimals})`;
    }
    return `${cleanType}(${length})`;
  }
  return cleanType;
}

export function isTransparentTable(
  ddic: SapDdicDefinition | undefined,
  resolvedType: string,
  isStructure: boolean,
): boolean {
  if (ddic) {
    return ddic.kind === "TABL" && ddic.tabClass?.trim().toUpperCase() === "TRANSP";
  }
  return objectTypeCode(resolvedType) === "TABL" && !isStructure;
}

export function formatDdicFixedValueRange(item: SapDdicFixedValue): string {
  const low = item.low.trim();
  const high = item.high?.trim();
  if (low && high && high !== low) {
    return `${low}–${high}`;
  }
  return low || high || "-";
}

export function formatDdicLinkChipText(target: SapDdicLinkTarget): string {
  const code = objectTypeCode(target.type);
  const name = target.name.trim().toUpperCase();
  return `${code} ${name}`;
}
