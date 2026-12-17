import { objectTypeCode } from "../core/models";
import type { SapRepositoryObject } from "../core/sapRpcTypes";

export const MAX_TRANSPARENT_TABLE_NAME_LENGTH = 16;

export interface RepoEntry {
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly packageName: string;
  readonly isStructure?: boolean | undefined;
}

export const repositoryPageSize = 30;

const structureMetadataKinds = new Set(["STRU", "STRUCTURE", "INTTAB", "APPEND"]);

type RawRepositoryObject = SapRepositoryObject & {
  readonly isStructure?: boolean | undefined;
  readonly objectKind?: string | undefined;
  readonly tabClass?: string | undefined;
  readonly subType?: string | undefined;
};

function hasStructureMetadata(object: RawRepositoryObject): boolean {
  if (object.isStructure === true) return true;
  for (const field of [object.objectKind, object.tabClass, object.subType]) {
    if (typeof field === "string" && structureMetadataKinds.has(field.trim().toUpperCase())) {
      return true;
    }
  }
  return false;
}

export function entryFromObject(object: RawRepositoryObject): RepoEntry {
  const isStructure = hasStructureMetadata(object);
  return {
    type: objectTypeCode(String(object.type ?? "")),
    name: String(object.name ?? ""),
    description: String(object.description ?? ""),
    packageName: String(object.packageName ?? ""),
    ...(isStructure ? { isStructure: true } : {}),
  };
}

/** Converts a 0-based `SapPagination` page index into a row offset. */
export function pageOffset(page: number, pageSize: number): number {
  return Math.max(0, Math.trunc(page)) * Math.max(1, Math.trunc(pageSize));
}

export function isDirectory(entry: RepoEntry | null | undefined): boolean {
  return entry?.type === "DEVC" || entry?.type === "FUGR";
}

export function isPackageObject(entry: RepoEntry | null | undefined): boolean {
  return objectTypeCode(entry?.type ?? "") === "DEVC";
}

const sourceTypes = new Set([
  "CLAS",
  "CLASS",
  "INTF",
  "INTERFACE",
  "PROG",
  "REPORT",
  "INCL",
  "INCLUDE",
  "FUNC",
  "FUNCTION",
]);

const structureTypes = new Set(["STRU", "STRUCTURE", "INTTAB"]);

const tableTypes = new Set(["TABL", "VIEW"]);

const classTypes = new Set(["CLAS", "INTF"]);

const unitTypes = new Set(["CLAS", "PROG", "FUGR"]);

export const SUPPORTED_DDIC_DEFINITION_TYPES = new Set([
  "TTYP",
  "TABL",
  "STRU",
  "STRUCTURE",
  "INTTAB",
  "DTEL",
  "DOMA",
]);

const viewableTypes = new Set([
  "TABL",
  "STRU",
  "STRUCTURE",
  "INTTAB",
  "DOMA",
  "DTEL",
  "TTYP",
  "VIEW",
  "ENQU",
  "SHLP",
  "MSAG",
]);

export function isSourceObject(entry: RepoEntry): boolean {
  return sourceTypes.has(entry.type);
}

export function isStructureObject(entry: RepoEntry): boolean {
  if (entry.isStructure === true) return true;
  const rawType = entry.type.trim().toUpperCase();
  const normalizedType = objectTypeCode(entry.type);
  if (structureTypes.has(rawType) || structureTypes.has(normalizedType)) {
    return true;
  }
  return (
    (rawType === "TABL" || normalizedType === "TABL") &&
    entry.name.trim().length > MAX_TRANSPARENT_TABLE_NAME_LENGTH
  );
}

export function isDdicDefinitionObject(entry: RepoEntry): boolean {
  if (entry.isStructure === true) return true;
  const rawType = entry.type.trim().toUpperCase();
  const normalizedType = objectTypeCode(entry.type);
  return (
    SUPPORTED_DDIC_DEFINITION_TYPES.has(rawType) ||
    SUPPORTED_DDIC_DEFINITION_TYPES.has(normalizedType)
  );
}

export function resolveRepositoryRowAction(
  entry: RepoEntry,
): "package" | "code" | "definition" | null {
  if (isPackageObject(entry)) return "package";
  if (isSourceObject(entry)) return "code";
  if (isDdicDefinitionObject(entry)) return "definition";
  return null;
}

export function isTableObject(entry: RepoEntry): boolean {
  if (isStructureObject(entry)) return false;
  return tableTypes.has(objectTypeCode(entry.type));
}

export function isClassObject(entry: RepoEntry): boolean {
  return classTypes.has(entry.type);
}

export function isUnitObject(entry: RepoEntry): boolean {
  return unitTypes.has(entry.type);
}

export function canViewDefinition(entry: RepoEntry): boolean {
  const rawType = entry.type.trim().toUpperCase();
  return viewableTypes.has(rawType) || viewableTypes.has(objectTypeCode(entry.type));
}

export function canOpenEntry(entry: RepoEntry): boolean {
  return canViewDefinition(entry) || isSourceObject(entry);
}

export function isCustomerFunction(entry: RepoEntry): boolean {
  return entry.type === "FUNC" && /^[ZY][A-Z0-9_]{0,29}$/i.test(entry.name);
}

export interface RepositoryTypeOption {
  readonly value: string;
  readonly label: string;
}

export const repositoryTypeOptions: readonly RepositoryTypeOption[] = [
  { value: "all", label: "Все типы" },
  { value: "DEVC", label: "Пакеты" },
  { value: "CLAS", label: "Классы" },
  { value: "INTF", label: "Интерфейсы" },
  { value: "PROG", label: "Программы" },
  { value: "INCL", label: "Инклуды" },
  { value: "FUGR", label: "Функциональные группы" },
  { value: "FUNC", label: "Функциональные модули" },
  { value: "TABL", label: "Таблицы и структуры" },
  { value: "DOMA", label: "Домены" },
  { value: "DTEL", label: "Элементы данных" },
  { value: "TTYP", label: "Табличные типы" },
  { value: "VIEW", label: "Ракурсы" },
  { value: "ENQU", label: "Объекты блокировки" },
  { value: "SHLP", label: "Средства поиска" },
  { value: "MSAG", label: "Классы сообщений" },
];
