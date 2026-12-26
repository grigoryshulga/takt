import type { Plan, WhereUsedResult } from "../core/models";
import { SapRpcError } from "../core/sapApiClient";
import type {
  SapObjectChangeEntry,
  SapPackageGroup,
  SapPackageNode,
  SapTransportObject,
  SapWhereUsedResult,
  SapWorkspacePackagesResult,
} from "../core/sapRpcTypes";

export function parseObjectKey(
  key: string | null | undefined,
): { readonly type: string; readonly name: string } | null {
  const idx = key ? key.indexOf(":") : -1;
  return key && idx > 0 && idx < key.length - 1
    ? { type: key.slice(0, idx), name: key.slice(idx + 1) }
    : null;
}

export const errorText = (error: unknown, fallback = "Операция не выполнена."): string =>
  error instanceof Error && error.message.trim() ? error.message.trim() : fallback;

export const localFileName = (path: string): string =>
  path.replaceAll("\\", "/").split("/").at(-1) ?? path;

export const isUncertainFailure = (error: unknown): boolean =>
  error instanceof SapRpcError &&
  (error.code === "uncertain" || error.code === "timeout" || error.httpStatus === 504);

export const formatUncertainFailureMessage = (error: unknown): string =>
  errorText(error, "Итог операции неизвестен. Проверьте состояние в SAP и CTS.");

export const objectChangeGlyph = (change: SapObjectChangeEntry | undefined) =>
  !change
    ? null
    : change.kind === "added"
      ? ({ code: "A", label: "Добавлен" } as const)
      : change.kind === "deleted"
        ? ({ code: "D", label: "Удалён" } as const)
        : ({ code: "M", label: "Изменён" } as const);

export function buildPackageTreeFromWorkspacePackages(
  result: SapWorkspacePackagesResult,
  objectsByGroup: ReadonlyMap<string, readonly SapTransportObject[]>,
  childGroupsByParent?: ReadonlyMap<string, readonly SapPackageGroup[]>,
): SapPackageNode[] {
  const build = (groups: readonly SapPackageGroup[], seen: ReadonlySet<string>): SapPackageNode[] =>
    groups.map((g) => {
      const k = g.name ?? "";
      const next = k ? new Set(seen).add(k) : seen;
      const nested = k && !seen.has(k) ? (childGroupsByParent?.get(k) ?? []) : [];
      return {
        name: g.name ?? "Без пакета",
        type: "DEVC",
        children: [
          ...build(nested, next),
          ...(objectsByGroup.get(k) ?? []).map((i) => ({
            name: i.name,
            type: i.type,
            ...(i.packageName ? { packageName: i.packageName } : {}),
            ...(i.comparable !== undefined ? { comparable: i.comparable } : {}),
          })),
        ],
      };
    });
  return build(result.groups ?? [], new Set());
}

export const transportStatusLabel = (status: "D" | "R"): string =>
  status === "R" ? "Освобождён" : "Изменяемый";

const TABLE_TYPES = new Set(["TABL", "TABLE", "VIEW", "DDLS", "CDS"]);
const CLASS_TYPES = new Set(["CLAS", "CLASS", "INTF", "INTERFACE"]);
const UNIT_TYPES = new Set(["CLAS", "CLASS", "PROG", "REPORT", "FUGR", "FUNC"]);
const DEF_TYPES = new Set(["TABL", "TABLE", "VIEW", "DTEL", "DOMA", "TTYP", "SHLP", "DDLS", "CDS"]);

export const isTableObject = (type: string): boolean => TABLE_TYPES.has(type.toUpperCase());
export const isClassObject = (type: string): boolean => CLASS_TYPES.has(type.toUpperCase());
export const isUnitObject = (type: string): boolean => UNIT_TYPES.has(type.toUpperCase());
export const isDefinitionObject = (type: string): boolean => DEF_TYPES.has(type.toUpperCase());

export const toWhereUsedResult = (result: SapWhereUsedResult): WhereUsedResult => ({
  hits: (result.hits ?? []).map((h) => ({
    objectType: h.objectType ?? null,
    objectName: h.objectName ?? null,
    include: h.include ?? null,
    evidenceStatus: h.evidenceStatus ?? null,
    sourceReadError: h.sourceReadError ?? null,
    sourceLineCount: h.sourceLineCount ?? null,
    snippets: (h.snippets ?? []).map((s) => ({
      snippet: s.snippet ?? null,
      snippetStartLine: s.snippetStartLine ?? null,
      lineNumber: s.lineNumber ?? null,
    })),
  })),
});

const PENDING_BATCH_STATES = new Set(["pending", "prepared", "submitting", "partial_stopped"]);
export function collectPendingBatchTransportNumbers(plans: readonly Plan[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const p of plans)
    if (
      p.kind === "batch" &&
      PENDING_BATCH_STATES.has((p.state ?? "").toLowerCase()) &&
      p.createdTransport?.trim()
    )
      set.add(p.createdTransport.trim().toUpperCase());
  return set;
}
