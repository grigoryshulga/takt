import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeUnitObjectType,
  objectTypeCode,
} from "../core/models";
import type { FooterObject } from "./ObjectFooterCard";
import { isDefinitionObject, isTableObject, objectKeyOf } from "./worktreeHelpers";

const defaultSourceTypes = new Set(["CLAS", "INTF", "PROG", "INCL", "FUNC", "DDLS"]);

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
  allDiff(signal: AbortSignal | undefined, isCurrent: () => boolean): Promise<string>;
  source(
    object: FooterObject,
    signal: AbortSignal | undefined,
    isCurrent: () => boolean,
  ): Promise<string>;
  defaultOpen(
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
    async compare(object, _transport, signal, isCurrent) {
      const opened = await client.request(
        "sap.openDiff",
        {
          workspaceId,
          object: {
            type: object.type,
            name: object.name,
            ...(object.comparable !== undefined ? { comparable: object.comparable } : {}),
          },
        },
        { signal },
      );
      if (!isCurrent()) return "";
      const payload = await loadDiffSnapshotPayload(
        client,
        workspaceId,
        { path: opened.path },
        { signal },
      ).catch(() => null);
      if (!isCurrent()) return "";
      if (payload) nav.openDiff(payload);
      return "Diff SAP открыт.";
    },

    async localDiff(object, signal, isCurrent) {
      const opened = await client.request(
        "sap.local.objectDiff",
        { workspaceId, object: objectKeyOf(object.type, object.name) },
        { signal },
      );
      if (!isCurrent()) return "";
      const payload = await loadDiffSnapshotPayload(
        client,
        workspaceId,
        { path: opened.path },
        { signal },
      ).catch(() => null);
      if (!isCurrent()) return "";
      if (payload) nav.openDiff(payload);
      return "Diff SAP открыт.";
    },

    async allDiff(signal, isCurrent) {
      const opened = await client.request("sap.local.allDiff", { workspaceId }, { signal });
      if (!isCurrent()) return "";
      const payload = await loadDiffSnapshotPayload(
        client,
        workspaceId,
        { path: opened.path },
        { signal },
      ).catch(() => null);
      if (!isCurrent()) return "";
      if (payload) nav.openDiff(payload);
      return "Сводный diff открыт.";
    },

    async source(object, signal, isCurrent) {
      try {
        const result = await client.request(
          "sap.openLocal",
          {
            workspaceId,
            object: {
              type: object.type,
              name: object.name,
              ...(object.comparable !== undefined ? { comparable: object.comparable } : {}),
            },
          },
          { signal },
        );
        if (!isCurrent()) return "";
        if (result.path) {
          nav.openLocalFile(result.path);
          return "Исходник открыт.";
        }
      } catch (error) {
        if (signal?.aborted || !isCurrent()) throw error;
      }
      if (!isCurrent()) return "";
      const opened = await client.request(
        "sap.repository.openSource",
        {
          workspaceId,
          object: {
            type: objectTypeCode(object.type),
            name: object.name,
          },
        },
        {
          signal,
          timeoutMs: 75_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (!isCurrent()) return "";
      if (opened.path) {
        nav.openLocalFile(opened.path);
        return "Исходник открыт.";
      }
      return "Исходник не найден.";
    },

    async defaultOpen(object, signal, isCurrent) {
      const code = objectTypeCode(object.type);
      if (isTableObject(code)) {
        return this.table(
          object,
          code === "STRU" || code === "STRUCTURE" ? "struct" : "data",
          signal,
          isCurrent,
        );
      }
      if (defaultSourceTypes.has(code)) {
        return this.source(object, signal, isCurrent);
      }
      if (isDefinitionObject(code)) {
        nav.openObjectDefinition({ type: object.type, name: object.name });
        return "";
      }
      return this.source(object, signal, isCurrent);
    },

    async table(object, mode, signal, isCurrent) {
      const opened = await client.request(
        "sap.view.openTable",
        {
          workspaceId,
          name: object.name,
          ...(mode === "struct" ? { mode: "struct" as const } : { mode: "data" as const }),
        },
        { signal, timeoutMs: 120_000 },
      );
      if (!isCurrent()) return "";
      if (opened.document) {
        nav.openTable(normalizeTableDocument(opened.document, opened.viewId));
      }
      return mode === "struct" ? "Структура SAP открыта." : "Данные SAP открыты.";
    },

    async inspector(object, kind, signal, isCurrent) {
      const viewKind = kind === "where" ? "whereUsed" : kind;
      const objectType = kind === "unit" ? normalizeUnitObjectType(object.type) : object.type;
      const opened = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          kind: viewKind,
          name: object.name,
          objectType,
        },
        { signal, timeoutMs: 120_000 },
      );
      if (!isCurrent()) return "";
      if (opened.document) {
        nav.openInspector(normalizeInspectorDocument(opened.document, opened.viewId));
      }
      if (kind === "class") return "Обзор класса открыт.";
      if (kind === "where") return "Где используется открыто.";
      if (kind === "unit") return "ABAP Unit открыт.";
      return "Диагностика SE37 открыта.";
    },
  };
}
