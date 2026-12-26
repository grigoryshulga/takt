import { objectTypeCode } from "../core/models";
import type { SapRepositoryObject } from "../core/sapRpcTypes";

export const MAX_TRANSPARENT_TABLE_NAME_LENGTH = 16;
export const repositoryPageSize = 30;

export interface RepoEntry {
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly packageName: string;
  readonly isStructure?: boolean | undefined;
}

type RawRepositoryObject = SapRepositoryObject & {
  readonly isStructure?: boolean | undefined;
  readonly objectKind?: string | undefined;
  readonly tabClass?: string | undefined;
  readonly subType?: string | undefined;
};

const structureMetaKinds = new Set(["STRU", "STRUCTURE", "INTTAB", "APPEND"]);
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
const viewableTypes = new Set([...SUPPORTED_DDIC_DEFINITION_TYPES, "VIEW", "ENQU", "SHLP", "MSAG"]);

export function entryFromObject(obj: RawRepositoryObject): RepoEntry {
  const isStructure =
    obj.isStructure === true ||
    [obj.objectKind, obj.tabClass, obj.subType].some(
      (f) => typeof f === "string" && structureMetaKinds.has(f.trim().toUpperCase()),
    );
  return {
    type: objectTypeCode(String(obj.type ?? "")),
    name: String(obj.name ?? ""),
    description: String(obj.description ?? ""),
    packageName: String(obj.packageName ?? ""),
    ...(isStructure ? { isStructure: true } : {}),
  };
}

export const pageOffset = (page: number, pageSize: number) =>
  Math.max(0, Math.trunc(page)) * Math.max(1, Math.trunc(pageSize));

export const isDirectory = (entry: RepoEntry | null | undefined) =>
  entry?.type === "DEVC" || entry?.type === "FUGR";

export const isPackageObject = (entry: RepoEntry | null | undefined) =>
  objectTypeCode(entry?.type ?? "") === "DEVC";

export const isSourceObject = (entry: RepoEntry) => sourceTypes.has(entry.type);

export function isStructureObject(entry: RepoEntry): boolean {
  if (entry.isStructure === true) return true;
  const raw = entry.type.trim().toUpperCase();
  const norm = objectTypeCode(entry.type);
  return (
    structureTypes.has(raw) ||
    structureTypes.has(norm) ||
    ((raw === "TABL" || norm === "TABL") &&
      entry.name.trim().length > MAX_TRANSPARENT_TABLE_NAME_LENGTH)
  );
}

export function isDdicDefinitionObject(entry: RepoEntry): boolean {
  if (entry.isStructure === true) return true;
  return (
    SUPPORTED_DDIC_DEFINITION_TYPES.has(entry.type.trim().toUpperCase()) ||
    SUPPORTED_DDIC_DEFINITION_TYPES.has(objectTypeCode(entry.type))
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

export const isTableObject = (entry: RepoEntry) =>
  !isStructureObject(entry) && tableTypes.has(objectTypeCode(entry.type));
export const isClassObject = (entry: RepoEntry) => classTypes.has(entry.type);
export const isUnitObject = (entry: RepoEntry) => unitTypes.has(entry.type);
export const canViewDefinition = (entry: RepoEntry) =>
  viewableTypes.has(entry.type.trim().toUpperCase()) ||
  viewableTypes.has(objectTypeCode(entry.type));
export const canOpenEntry = (entry: RepoEntry) => canViewDefinition(entry) || isSourceObject(entry);
export const isCustomerFunction = (entry: RepoEntry) =>
  entry.type === "FUNC" && /^[ZY][A-Z0-9_]{0,29}$/i.test(entry.name);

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
