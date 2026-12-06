import { objectTypeCode } from "../core/models";
import type { SapRepositoryNode, SapRepositoryObject } from "../core/sapRpcTypes";

export interface RepoEntry {
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly packageName: string;
}

export const repositoryPageSize = 30;
export const repositoryCacheLimit = 48;
export const repositoryFetchLimit = 500;

export function entryFromNode(node: SapRepositoryNode): RepoEntry {
  return {
    type: objectTypeCode(String(node.type ?? "")),
    name: String(node.name ?? ""),
    description: String(node.description ?? ""),
    packageName: String(node.packageName ?? ""),
  };
}

export function entryFromObject(object: SapRepositoryObject): RepoEntry {
  return {
    type: objectTypeCode(String(object.type ?? "")),
    name: String(object.name ?? ""),
    description: String(object.description ?? ""),
    packageName: String(object.packageName ?? ""),
  };
}

export function listingKey(entry: RepoEntry | null): string {
  return entry ? JSON.stringify([entry.type, entry.name]) : "root";
}

/** Converts a 0-based `SapPagination` page index into a row offset. */
export function pageOffset(page: number, pageSize: number): number {
  return Math.max(0, Math.trunc(page)) * Math.max(1, Math.trunc(pageSize));
}

export function isDirectory(entry: RepoEntry | null | undefined): boolean {
  return entry?.type === "DEVC" || entry?.type === "FUGR";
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

const tableTypes = new Set(["TABL", "VIEW", "STRU"]);

const classTypes = new Set(["CLAS", "INTF"]);

const unitTypes = new Set(["CLAS", "PROG", "FUGR"]);

const viewableTypes = new Set([
  "TABL",
  "STRU",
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

export function isTableObject(entry: RepoEntry): boolean {
  return tableTypes.has(entry.type);
}

export function isClassObject(entry: RepoEntry): boolean {
  return classTypes.has(entry.type);
}

export function isUnitObject(entry: RepoEntry): boolean {
  return unitTypes.has(entry.type);
}

export function canViewDefinition(entry: RepoEntry): boolean {
  return viewableTypes.has(entry.type);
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
