import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { FooterObject } from "./ObjectFooterCard";
import { asDiffPayload, toWhereUsedResult } from "./worktreeHelpers";

export interface ObjectLaunchers {
  compare(
    object: FooterObject,
    transport: string | undefined,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
  localDiff(
    object: FooterObject,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
  source(
    object: FooterObject,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
  table(
    object: FooterObject,
    mode: "data" | "struct",
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
  inspector(
    object: FooterObject,
    kind: "class" | "where" | "unit" | "fm",
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
}

export function createObjectLaunchers({
  client,
  workspaceId,
  nav,
}: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly nav: SapLaneNavigation;
}): ObjectLaunchers {
  return {
    async compare(object, transport, signal, isCurrent) {
      const snapshot = await client.request(
        "sap.openDiff",
        {
          workspaceId,
          type: object.type,
          name: object.name,
          ...(transport ? { transport } : {}),
        },
        { signal },
      );
      if (!isCurrent()) return "";
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    },

    async localDiff(object, signal, isCurrent) {
      const snapshot = await client.request(
        "sap.local.objectDiff",
        { workspaceId, type: object.type, name: object.name },
        { signal },
      );
      if (!isCurrent()) return "";
      const payload = asDiffPayload(snapshot);
      if (!payload) return "Снимок сравнения недоступен.";
      nav.openDiff(payload);
      return "Diff SAP открыт.";
    },

    async source(object, signal, isCurrent) {
      const result = await client.request(
        "sap.openLocal",
        { workspaceId, type: object.type, name: object.name },
        { signal },
      );
      if (!isCurrent()) return "";
      if (!result.opened || !result.path) return "Локальный исходник не найден.";
      nav.openLocalFile(result.path);
      return "Исходник открыт.";
    },

    async table(object, mode, signal, isCurrent) {
      if (mode === "struct") {
        const opened = await client.request(
          "sap.view.openTable",
          { workspaceId, table: object.name, mode: "struct" },
          { signal },
        );
        if (!isCurrent()) return "";
        if (opened.document && "tableName" in opened.document) {
          nav.openTable(opened.document);
          return "Структура SAP открыта.";
        }
        const details = await client.request(
          "sap.objectDetails",
          { workspaceId, type: "STRU", name: object.name },
          { signal },
        );
        if (!isCurrent()) return "";
        nav.openTable({
          tableName: object.name,
          kind: "structure",
          definition: { fields: details.fields ?? [] },
        });
        return "Структура SAP открыта.";
      }
      const document = await client.request(
        "sap.table.data",
        { workspaceId, table: object.name, maxRows: 500 },
        { signal },
      );
      if (!isCurrent()) return "";
      nav.openTable(document);
      return "Данные SAP открыты.";
    },

    async inspector(object, kind, signal, isCurrent) {
      const viewKind = kind === "where" ? "whereUsed" : kind;
      const opened = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          document: { viewKind, objectType: object.type, objectName: object.name },
        },
        { signal },
      );
      if (!isCurrent()) return "";
      if (opened.document && "objectName" in opened.document) {
        nav.openInspector(opened.document);
        return "Представление SAP открыто.";
      }
      if (kind === "class") {
        const overview = await client.request(
          "sap.classOverview",
          { workspaceId, type: object.type, name: object.name },
          { signal },
        );
        if (!isCurrent()) return "";
        nav.openInspector({
          viewKind: "class",
          objectType: object.type,
          objectName: object.name,
          overview,
        });
        return "Обзор класса открыт.";
      }
      if (kind === "where") {
        const result = await client.request(
          "sap.whereUsed",
          { workspaceId, type: object.type, name: object.name },
          { signal },
        );
        if (!isCurrent()) return "";
        nav.openInspector({
          viewKind: "whereUsed",
          objectType: object.type,
          objectName: object.name,
          whereUsed: toWhereUsedResult(result),
        });
        return "Где используется открыто.";
      }
      if (kind === "unit") {
        const unit = await client.request(
          "sap.unit.run",
          { workspaceId, type: object.type, name: object.name },
          { signal },
        );
        if (!isCurrent()) return "";
        nav.openInspector({
          viewKind: "unit",
          objectType: object.type,
          objectName: object.name,
          unit,
        });
        return "ABAP Unit открыт.";
      }
      const diagnostics = await client.request(
        "sap.view.fmDiagnostics",
        { workspaceId, functionName: object.name },
        { signal },
      );
      if (!isCurrent()) return "";
      if (diagnostics.document && "objectName" in diagnostics.document) {
        nav.openInspector(diagnostics.document);
        return "Диагностика SE37 открыта.";
      }
      return "Диагностика SE37 недоступна.";
    },
  };
}
