import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeInspectorDocument, objectTypeCode } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { errorText, toWhereUsedResult } from "./worktreeHelpers";

export interface ObjectTarget {
  readonly type: string;
  readonly name: string;
}

export interface ObjectLaunchers {
  openSource(target: ObjectTarget): Promise<void>;
  openDiff(target: ObjectTarget): Promise<void>;
  openClassOverview(target: ObjectTarget): Promise<void>;
  openTable(target: ObjectTarget): void;
  openDefinition(target: ObjectTarget): void;
  openWhereUsed(target: ObjectTarget): Promise<void>;
  openHistory(target: ObjectTarget): void;
  runUnit(target: ObjectTarget): Promise<void>;
  runAtc(target: ObjectTarget): Promise<void>;
}

export function createObjectLaunchers({
  client,
  workspaceId,
  nav,
  onError,
  onInfo,
}: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly nav: SapLaneNavigation;
  readonly onError?: ((message: string) => void) | undefined;
  readonly onInfo?: ((message: string) => void) | undefined;
}): ObjectLaunchers {
  const safe = async (fallback: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      onError?.(errorText(err, fallback));
    }
  };
  const norm = (t: ObjectTarget) => ({ type: objectTypeCode(t.type), name: t.name });

  return {
    openSource: (target) =>
      safe("Не удалось открыть исходник.", async () => {
        const object = norm(target);
        const remote = await client.request("sap.repository.openSource", { workspaceId, object });
        if (remote?.path) nav.openLocalFile(remote.path);
        else onInfo?.("Исходник объекта не найден.");
      }),
    openDiff: (target) =>
      safe("Не удалось загрузить сравнение.", async () => {
        const object = norm(target);
        onInfo?.(`Сравнение ${object.type} ${object.name} доступно в SAP PR Diff.`);
      }),
    openClassOverview: (target) =>
      safe("Не удалось открыть обзор класса.", async () => {
        const res = await client.request("sap.classOverview", { workspaceId, name: target.name });
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "class",
            objectType: objectTypeCode(target.type),
            objectName: target.name,
            overview: res,
          }),
        );
      }),
    openTable: (target) => nav.openTable({ tableName: target.name, mode: "data" }),
    openDefinition: (target) => nav.openObjectDefinition(norm(target)),
    openWhereUsed: (target) =>
      safe("Не удалось выполнить поиск использований.", async () => {
        const res = await client.request("sap.whereUsed", { workspaceId, name: target.name });
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "whereUsed",
            objectType: objectTypeCode(target.type),
            objectName: target.name,
            whereUsed: toWhereUsedResult(res),
          }),
        );
      }),
    openHistory: (target) => nav.openHistory(norm(target)),
    runUnit: (target) =>
      safe("Не удалось запустить ABAP Unit.", async () => {
        const object = norm(target);
        const res = await client.request(
          "sap.unit.run",
          { workspaceId, ...object },
          { timeoutMs: 180_000 },
        );
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "unit",
            objectType: object.type,
            objectName: object.name,
            unit: res,
          }),
        );
      }),
    runAtc: async (target) => {
      const object = norm(target);
      nav.openAtc?.({ scopeKind: "object", objectType: object.type, objectName: object.name });
    },
  };
}
