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
  const report = (err: unknown, fallback: string) => onError?.(errorText(err, fallback));

  return {
    async openSource(target) {
      const object = { type: objectTypeCode(target.type), name: target.name };
      try {
        const local = await client.request("sap.openLocal", { workspaceId, object });
        if (local?.path) {
          nav.openLocalFile(local.path);
          return;
        }
      } catch {
        /* fallback */
      }
      try {
        const remote = await client.request("sap.repository.openSource", { workspaceId, object });
        if (remote?.path) {
          nav.openLocalFile(remote.path);
          return;
        }
        onInfo?.("Исходник объекта не найден.");
      } catch (err) {
        report(err, "Не удалось открыть исходник.");
      }
    },

    async openDiff(target) {
      const object = { type: objectTypeCode(target.type), name: target.name };
      try {
        const res = await client.request("sap.compare", { workspaceId, object });
        nav.openDiff({
          version: 1,
          title: `${object.type} ${object.name}`,
          target: object,
          files: res.files,
          warnings: res.warnings,
          rawText: res.patch,
        });
      } catch (err) {
        report(err, "Не удалось загрузить сравнение.");
      }
    },

    async openClassOverview(target) {
      try {
        const res = await client.request("sap.classOverview", { workspaceId, name: target.name });
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "class",
            objectType: objectTypeCode(target.type),
            objectName: target.name,
            overview: res,
          }),
        );
      } catch (err) {
        report(err, "Не удалось открыть обзор класса.");
      }
    },

    openTable(target) {
      nav.openTable({ tableName: target.name, mode: "data" });
    },

    openDefinition(target) {
      nav.openObjectDefinition({ type: objectTypeCode(target.type), name: target.name });
    },

    async openWhereUsed(target) {
      try {
        const res = await client.request("sap.whereUsed", { workspaceId, name: target.name });
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "whereUsed",
            objectType: objectTypeCode(target.type),
            objectName: target.name,
            whereUsed: toWhereUsedResult(res),
          }),
        );
      } catch (err) {
        report(err, "Не удалось выполнить поиск использований.");
      }
    },

    openHistory(target) {
      nav.openHistory({ type: objectTypeCode(target.type), name: target.name });
    },

    async runUnit(target) {
      try {
        const res = await client.request(
          "sap.unit.run",
          { workspaceId, type: objectTypeCode(target.type), name: target.name },
          { timeoutMs: 180_000 },
        );
        nav.openInspector(
          normalizeInspectorDocument({
            viewKind: "unit",
            objectType: objectTypeCode(target.type),
            objectName: target.name,
            unit: res,
          }),
        );
      } catch (err) {
        report(err, "Не удалось запустить ABAP Unit.");
      }
    },

    async runAtc(target) {
      nav.openAtc?.({
        scopeKind: "object",
        objectType: objectTypeCode(target.type),
        objectName: target.name,
      });
    },
  };
}
