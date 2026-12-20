// oxlint-disable effecttsgo/node-builtin-import -- Local mock SAP REST HTTP server for E2E scenarios against the real Go sidecar.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

import {
  computeSourceEtag as etagFor,
  createSapWriteBarrierQueue,
  extractAbapMethodLines as extractMethodLines,
  matchesObjectMask as matchesMask,
  normalizeSapObjectType as normalizeObjectTypeForLookup,
} from "../sap-ade/sap-mock-server.mjs";

export interface SapMockRequestLog {
  readonly method: string;
  readonly pathname: string;
  readonly search: string;
  readonly userAgent: string;
  readonly sapSystem: string;
  readonly status: number;
}

export interface SapMockWriteBarrier {
  readonly entered: Promise<void>;
  readonly release: () => void;
}

export interface SapMockWriteMatcher {
  readonly objectName?: string;
  readonly timeoutMs?: number;
}

export interface SapMockFaultOptions {
  readonly objectName?: string;
  readonly skipCount?: number;
  readonly message?: string;
}

export interface SapMockServer {
  readonly baseUrl: string;
  readonly port: number;
  readonly systemId: string;
  readonly client: string;
  readonly label: string;
  readonly primaryTransport: string;
  readonly secondaryTransport: string;
  readonly requests: ReadonlyArray<SapMockRequestLog>;
  readonly unhandledRequests: ReadonlyArray<SapMockRequestLog>;
  readonly pauseNextWrite: (matcher?: SapMockWriteMatcher) => SapMockWriteBarrier;
  readonly failNextActivationOnce: (options?: SapMockFaultOptions) => void;
  readonly getObjectLines: (name: string) => ReadonlyArray<string> | undefined;
  readonly close: () => Promise<void>;
}

interface MockTransportObjectRecord {
  readonly pgmid: string;
  readonly type: string;
  readonly name: string;
  readonly devclass: string;
  readonly description: string;
}

interface MockTransportRecord {
  readonly trkorr: string;
  readonly strkorr: string;
  readonly status: "D" | "R";
  readonly user: string;
  readonly text: string;
  readonly trfunction: "K" | "S";
  readonly objects: MockTransportObjectRecord[];
}

interface MockObjectRecord {
  readonly type: "CLAS" | "PROG" | "TABL" | "STRU";
  readonly apiType: "CLASS" | "REPORT" | "TABLE" | "STRUCTURE";
  readonly name: string;
  readonly devclass: string;
  readonly description: string;
  lines?: ReadonlyArray<string>;
}

export const MOCK_CLASS_SOURCE = [
  "CLASS zcl_order_service DEFINITION PUBLIC FINAL CREATE PUBLIC.",
  "  PUBLIC SECTION.",
  "    INTERFACES zif_order_api.",
  "    DATA mv_default_currency TYPE waers VALUE 'RUB'.",
  "    METHODS create_order",
  "      IMPORTING iv_customer TYPE kunnr",
  "                iv_amount   TYPE wrbtr",
  "      RETURNING VALUE(rv_order_id) TYPE char10.",
  "    METHODS get_order",
  "      IMPORTING iv_order_id TYPE char10",
  "      RETURNING VALUE(rs_order) TYPE ztab_orders.",
  "ENDCLASS.",
  "",
  "CLASS zcl_order_service IMPLEMENTATION.",
  "  METHOD create_order.",
  "    rv_order_id = 'ORD-0004'.",
  "  ENDMETHOD.",
  "",
  "  METHOD get_order.",
  "    SELECT SINGLE * FROM ztab_orders INTO rs_order WHERE order_id = iv_order_id.",
  "  ENDMETHOD.",
  "ENDCLASS.",
] as const;

export const MOCK_REPORT_SOURCE = [
  "REPORT zrep_order_list.",
  "",
  "DATA go_service TYPE REF TO zcl_order_service.",
  "DATA gv_order_id TYPE char10.",
  "",
  "START-OF-SELECTION.",
  "  CREATE OBJECT go_service.",
  "  gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '1250.00' ).",
  "  WRITE: / 'Created order:', gv_order_id.",
] as const;

const MOCK_OBJECTS: ReadonlyArray<MockObjectRecord> = [
  {
    type: "CLAS",
    apiType: "CLASS",
    name: "ZCL_ORDER_SERVICE",
    devclass: "ZPKG_ORDERS",
    description: "Сервис обработки заказов",
    lines: MOCK_CLASS_SOURCE,
  },
  {
    type: "PROG",
    apiType: "REPORT",
    name: "ZREP_ORDER_LIST",
    devclass: "ZPKG_ORDERS",
    description: "Отчёт по заказам",
    lines: MOCK_REPORT_SOURCE,
  },
  {
    type: "TABL",
    apiType: "TABLE",
    name: "ZTAB_ORDERS",
    devclass: "ZPKG_ORDERS",
    description: "Таблица заказов",
  },
  {
    type: "STRU",
    apiType: "STRUCTURE",
    name: "ZSTR_ORDER_ITEM",
    devclass: "ZPKG_ORDERS",
    description: "Структура позиции заказа",
  },
];

const MOCK_TABLES: Readonly<
  Record<
    string,
    {
      readonly kind: "table" | "structure";
      readonly description: string;
      readonly fields: ReadonlyArray<{
        readonly position: string;
        readonly fieldname: string;
        readonly keyflag: string;
        readonly datatype: string;
        readonly leng: string;
        readonly decimals: string;
        readonly domname: string;
        readonly rollname: string;
        readonly description: string;
      }>;
      readonly rows: ReadonlyArray<Readonly<Record<string, string>>>;
    }
  >
> = {
  ZTAB_ORDERS: {
    kind: "table",
    description: "Таблица заказов",
    fields: [
      {
        position: "0001",
        fieldname: "MANDT",
        keyflag: "X",
        datatype: "CLNT",
        leng: "3",
        decimals: "0",
        domname: "MANDT",
        rollname: "MANDT",
        description: "Мандант",
      },
      {
        position: "0002",
        fieldname: "ORDER_ID",
        keyflag: "X",
        datatype: "CHAR",
        leng: "10",
        decimals: "0",
        domname: "CHAR10",
        rollname: "ZORDER_ID",
        description: "Номер заказа",
      },
      {
        position: "0003",
        fieldname: "CUSTOMER",
        keyflag: "",
        datatype: "CHAR",
        leng: "10",
        decimals: "0",
        domname: "KUNNR",
        rollname: "KUNNR",
        description: "Клиент",
      },
      {
        position: "0004",
        fieldname: "AMOUNT",
        keyflag: "",
        datatype: "CURR",
        leng: "13",
        decimals: "2",
        domname: "WERT7",
        rollname: "WRBTR",
        description: "Сумма заказа",
      },
      {
        position: "0005",
        fieldname: "STATUS",
        keyflag: "",
        datatype: "CHAR",
        leng: "12",
        decimals: "0",
        domname: "CHAR12",
        rollname: "ZORDER_STAT",
        description: "Статус",
      },
    ],
    rows: [
      {
        MANDT: "100",
        ORDER_ID: "ORD-0001",
        CUSTOMER: "CUST-100",
        AMOUNT: "1250.00",
        STATUS: "OPEN",
      },
      {
        MANDT: "100",
        ORDER_ID: "ORD-0002",
        CUSTOMER: "CUST-200",
        AMOUNT: "3490.50",
        STATUS: "SHIPPED",
      },
      {
        MANDT: "100",
        ORDER_ID: "ORD-0003",
        CUSTOMER: "CUST-300",
        AMOUNT: "890.00",
        STATUS: "CLOSED",
      },
    ],
  },
  ZSTR_ORDER_ITEM: {
    kind: "structure",
    description: "Структура позиции заказа",
    fields: [
      {
        position: "0001",
        fieldname: "ITEM_NO",
        keyflag: "",
        datatype: "NUMC",
        leng: "6",
        decimals: "0",
        domname: "POSNR",
        rollname: "POSNR",
        description: "Позиция документа",
      },
      {
        position: "0002",
        fieldname: "MATNR",
        keyflag: "",
        datatype: "CHAR",
        leng: "18",
        decimals: "0",
        domname: "MATNR",
        rollname: "MATNR",
        description: "Код материала",
      },
      {
        position: "0003",
        fieldname: "QTY",
        keyflag: "",
        datatype: "QUAN",
        leng: "13",
        decimals: "3",
        domname: "MENG13",
        rollname: "KWMENG",
        description: "Количество",
      },
      {
        position: "0004",
        fieldname: "MEINS",
        keyflag: "",
        datatype: "UNIT",
        leng: "3",
        decimals: "0",
        domname: "MEINS",
        rollname: "MEINS",
        description: "Базовая ЕИ",
      },
    ],
    rows: [],
  },
  SEOMETAREL: {
    kind: "table",
    description: "Meta relationship",
    fields: [
      {
        position: "0001",
        fieldname: "CLSNAME",
        keyflag: "X",
        datatype: "CHAR",
        leng: "30",
        decimals: "0",
        domname: "SEOCLSNAME",
        rollname: "SEOCLSNAME",
        description: "Class/Interface Name",
      },
      {
        position: "0002",
        fieldname: "REFCLSNAME",
        keyflag: "X",
        datatype: "CHAR",
        leng: "30",
        decimals: "0",
        domname: "SEOCLSNAME",
        rollname: "SEOCLSNAME",
        description: "Referenced Class/Interface Name",
      },
      {
        position: "0003",
        fieldname: "VERSION",
        keyflag: "X",
        datatype: "NUMC",
        leng: "1",
        decimals: "0",
        domname: "SEOVERSION",
        rollname: "SEOVERSION",
        description: "Version",
      },
      {
        position: "0004",
        fieldname: "STATE",
        keyflag: "",
        datatype: "NUMC",
        leng: "1",
        decimals: "0",
        domname: "SEOSTATE",
        rollname: "SEOSTATE",
        description: "State",
      },
      {
        position: "0005",
        fieldname: "RELTYPE",
        keyflag: "",
        datatype: "NUMC",
        leng: "1",
        decimals: "0",
        domname: "SEORELTYPE",
        rollname: "SEORELTYPE",
        description: "Relationship Type",
      },
    ],
    rows: [],
  },
  E070: {
    kind: "table",
    description: "Change & Transport System: Header of Requests/Tasks",
    fields: [
      {
        position: "0001",
        fieldname: "TRKORR",
        keyflag: "X",
        datatype: "CHAR",
        leng: "20",
        decimals: "0",
        domname: "TRKORR",
        rollname: "TRKORR",
        description: "Request/Task",
      },
      {
        position: "0002",
        fieldname: "TRFUNCTION",
        keyflag: "",
        datatype: "CHAR",
        leng: "1",
        decimals: "0",
        domname: "TRFUNCTION",
        rollname: "TRFUNCTION",
        description: "Type of request/task",
      },
      {
        position: "0003",
        fieldname: "TRSTATUS",
        keyflag: "",
        datatype: "CHAR",
        leng: "1",
        decimals: "0",
        domname: "TRSTATUS",
        rollname: "TRSTATUS",
        description: "Status of request/task",
      },
      {
        position: "0004",
        fieldname: "TARSYSTEM",
        keyflag: "",
        datatype: "CHAR",
        leng: "10",
        decimals: "0",
        domname: "TR_TARGET",
        rollname: "TR_TARGET",
        description: "Transport Target of Request",
      },
      {
        position: "0005",
        fieldname: "AS4USER",
        keyflag: "",
        datatype: "CHAR",
        leng: "12",
        decimals: "0",
        domname: "AS4USER",
        rollname: "AS4USER",
        description: "Owner of a Request or Task",
      },
      {
        position: "0006",
        fieldname: "AS4DATE",
        keyflag: "",
        datatype: "DATS",
        leng: "8",
        decimals: "0",
        domname: "AS4DATE",
        rollname: "AS4DATE",
        description: "Last Changed On",
      },
      {
        position: "0007",
        fieldname: "AS4TIME",
        keyflag: "",
        datatype: "TIMS",
        leng: "6",
        decimals: "0",
        domname: "AS4TIME",
        rollname: "AS4TIME",
        description: "Last Changed At",
      },
      {
        position: "0008",
        fieldname: "STRKORR",
        keyflag: "",
        datatype: "CHAR",
        leng: "20",
        decimals: "0",
        domname: "TRKORR",
        rollname: "STRKORR",
        description: "Higher-Level Request",
      },
    ],
    rows: [],
  },
  TDEVC: {
    kind: "table",
    description: "Packages",
    fields: [
      {
        position: "0001",
        fieldname: "DEVCLASS",
        keyflag: "X",
        datatype: "CHAR",
        leng: "30",
        decimals: "0",
        domname: "DEVCLASS",
        rollname: "DEVCLASS",
        description: "Package",
      },
      {
        position: "0002",
        fieldname: "PARENTCL",
        keyflag: "",
        datatype: "CHAR",
        leng: "30",
        decimals: "0",
        domname: "DEVCLASS",
        rollname: "PACKPARENT",
        description: "Superpackage",
      },
      {
        position: "0003",
        fieldname: "PDEVCLASS",
        keyflag: "",
        datatype: "CHAR",
        leng: "4",
        decimals: "0",
        domname: "TR_TARGET",
        rollname: "PDEVCLASS",
        description: "Transport Layer",
      },
    ],
    rows: [],
  },
  TADIR: {
    kind: "table",
    description: "Directory of Repository Objects",
    fields: [
      {
        position: "0001",
        fieldname: "PGMID",
        keyflag: "X",
        datatype: "CHAR",
        leng: "4",
        decimals: "0",
        domname: "PGMID",
        rollname: "PGMID",
        description: "Program ID in Requests and Tasks",
      },
      {
        position: "0002",
        fieldname: "OBJECT",
        keyflag: "X",
        datatype: "CHAR",
        leng: "4",
        decimals: "0",
        domname: "TROBJTYPE",
        rollname: "TROBJTYPE",
        description: "Object Type",
      },
      {
        position: "0003",
        fieldname: "OBJ_NAME",
        keyflag: "X",
        datatype: "CHAR",
        leng: "40",
        decimals: "0",
        domname: "SOBJ_NAME",
        rollname: "SOBJ_NAME",
        description: "Object Name in Object Directory",
      },
      {
        position: "0004",
        fieldname: "DEVCLASS",
        keyflag: "",
        datatype: "CHAR",
        leng: "30",
        decimals: "0",
        domname: "DEVCLASS",
        rollname: "DEVCLASS",
        description: "Package",
      },
    ],
    rows: [],
  },
};

export interface SapMockServerOptions {
  readonly label?: string;
  readonly systemId?: string;
  readonly client?: string;
  readonly transportPrefix?: string;
  readonly primaryTransport?: string;
  readonly secondaryTransport?: string;
  readonly whereUsedDelayMs?: number;
}

export async function startSapMockServer(
  options: SapMockServerOptions = {},
): Promise<SapMockServer> {
  const systemId = options.systemId ?? "erp-dev-100";
  const client = options.client ?? "100";
  const label = options.label ?? "ERP DEV 100";
  const whereUsedDelayMs = Math.max(0, options.whereUsedDelayMs ?? 0);
  const transportPrefix = (options.transportPrefix ?? "RD0K900").toUpperCase();
  const primaryTransport = (options.primaryTransport ?? `${transportPrefix}101`).toUpperCase();
  const secondaryTransport = (options.secondaryTransport ?? `${transportPrefix}102`).toUpperCase();

  const objects: MockObjectRecord[] = MOCK_OBJECTS.map((object) => ({
    ...object,
    ...(object.lines ? { lines: [...object.lines] } : {}),
  }));

  interface PendingActivationFault {
    readonly objectName?: string;
    remainingSkips: number;
    readonly message: string;
  }

  const barrierQueue = createSapWriteBarrierQueue();
  const activationFaults: PendingActivationFault[] = [];

  const pauseNextWrite = barrierQueue.pauseNextWrite;

  const failNextActivationOnce = (fault: SapMockFaultOptions = {}): void => {
    activationFaults.push({
      ...(fault.objectName ? { objectName: fault.objectName.trim().toUpperCase() } : {}),
      remainingSkips: Math.max(0, fault.skipCount ?? 0),
      message: fault.message ?? "Mock SAP activation failed",
    });
  };

  const takeMatchingBarrier = barrierQueue.takeMatching;

  const takeMatchingActivationFault = (objectName: string): PendingActivationFault | undefined => {
    const upper = objectName.toUpperCase();
    const index = activationFaults.findIndex(
      (entry) => entry.objectName === undefined || entry.objectName === upper,
    );
    if (index < 0) return undefined;
    const entry = activationFaults[index]!;
    if (entry.remainingSkips > 0) {
      entry.remainingSkips -= 1;
      return undefined;
    }
    return activationFaults.splice(index, 1)[0];
  };

  const addObjectToTransport = (trkorr: string, object: MockObjectRecord): void => {
    const record = transports.get(trkorr.toUpperCase());
    if (!record) return;
    if (record.objects.some((entry) => entry.type === object.type && entry.name === object.name)) {
      return;
    }
    record.objects.push({
      pgmid: "R3TR",
      type: object.type,
      name: object.name,
      devclass: object.devclass,
      description: object.description,
    });
  };

  const transports = new Map<string, MockTransportRecord>([
    [
      primaryTransport,
      {
        trkorr: primaryTransport,
        strkorr: "",
        status: "D",
        user: "DEVUSER",
        text: "Orders service workbench v0.8.0",
        trfunction: "K",
        objects: objects.map((object) => ({
          pgmid: "R3TR",
          type: object.type,
          name: object.name,
          devclass: object.devclass,
          description: object.description,
        })),
      },
    ],
    [
      secondaryTransport,
      {
        trkorr: secondaryTransport,
        strkorr: "",
        status: "D",
        user: "DEVUSER",
        text: "Orders auxiliary helpers",
        trfunction: "K",
        objects: [
          {
            pgmid: "R3TR",
            type: "CLAS",
            name: "ZCL_ORDER_SERVICE",
            devclass: "ZPKG_ORDERS",
            description: "Сервис обработки заказов",
          },
        ],
      },
    ],
  ]);

  let createdSeq = 200;
  const requests: SapMockRequestLog[] = [];
  const unhandledRequests: SapMockRequestLog[] = [];

  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = (req.method ?? "GET").toUpperCase();
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const userAgent = String(req.headers["user-agent"] ?? "");
      const sapSystem = String(req.headers["x-sap-system"] ?? "");

      const send = (status: number, body: unknown) => {
        if (barrierQueue.isClosed() || res.writableEnded || res.destroyed) return;
        const entry: SapMockRequestLog = {
          method,
          pathname: url.pathname,
          search: url.search,
          userAgent,
          sapSystem,
          status,
        };
        requests.push(entry);
        if (status === 404) unhandledRequests.push(entry);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };

      // System catalog
      if (method === "GET" && url.pathname === "/system/systems") {
        return send(200, [{ id: systemId, client, label }]);
      }

      // Bridge status
      if (method === "GET" && url.pathname === "/api/ide/bridge/status") {
        return send(200, { installed: true, status: "INSTALLED", version: "1.0.0" });
      }

      // Transports list & creation
      if (url.pathname === "/api/ide/transports") {
        if (method === "GET") {
          const statusFilter = (url.searchParams.get("status") ?? "D").toUpperCase();
          const list = [...transports.values()]
            .filter((item) => item.status === statusFilter)
            .map((item) => ({
              trkorr: item.trkorr,
              strkorr: item.strkorr,
              status: item.status,
              user: item.user,
              text: item.text,
              trfunction: item.trfunction,
            }));
          return send(200, list);
        }
        if (method === "POST") {
          let payload: { text?: string; packageName?: string } = {};
          try {
            payload = JSON.parse(bodyText) as { text?: string; packageName?: string };
          } catch {
            return send(400, { detail: "Invalid JSON body" });
          }
          createdSeq += 1;
          const trkorr = `${transportPrefix}${createdSeq}`;
          const text = payload.text?.trim() || "Created transport";
          const record: MockTransportRecord = {
            trkorr,
            strkorr: "",
            status: "D",
            user: "DEVUSER",
            text,
            trfunction: "K",
            objects: [],
          };
          transports.set(trkorr, record);
          return send(200, {
            trkorr,
            status: "D",
            user: "DEVUSER",
            text,
            strkorr: "",
          });
        }
      }

      const transportObjectsMatch = /^\/api\/ide\/transports\/([^/]+)\/objects$/.exec(url.pathname);
      if (transportObjectsMatch) {
        const number = decodeURIComponent(transportObjectsMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Transport ${number} not found` });
        if (method === "GET") {
          return send(
            200,
            record.objects.map((object) => ({
              pgmid: object.pgmid,
              object: object.type,
              type: object.type,
              objName: object.name,
              name: object.name,
              devclass: object.devclass,
              packageName: object.devclass,
              description: object.description,
            })),
          );
        }
        if (method === "POST") {
          let payload: { type?: string; name?: string } = {};
          try {
            payload = JSON.parse(bodyText) as { type?: string; name?: string };
          } catch {
            return send(400, { detail: "Invalid JSON body" });
          }
          const reqType = normalizeObjectTypeForLookup(String(payload.type ?? ""));
          const reqName = String(payload.name ?? "")
            .trim()
            .toUpperCase();
          const found = objects.find((object) => object.name === reqName);
          addObjectToTransport(
            number,
            found ?? {
              type: (reqType as MockObjectRecord["type"]) || "CLAS",
              apiType: reqType === "PROG" ? "REPORT" : "CLASS",
              name: reqName,
              devclass: "ZPKG_ORDERS",
              description: reqName,
            },
          );
          return send(200, { status: "ADDED", trkorr: number, type: reqType, name: reqName });
        }
      }

      const transportHeaderMatch = /^\/api\/ide\/transports\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && transportHeaderMatch) {
        const number = decodeURIComponent(transportHeaderMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Transport ${number} not found` });
        return send(200, {
          trkorr: record.trkorr,
          strkorr: record.strkorr,
          status: record.status,
          user: record.user,
          text: record.text,
          trfunction: record.trfunction,
        });
      }

      // Object search
      if (method === "GET" && url.pathname === "/api/ide/objects/search") {
        const q = url.searchParams.get("q") ?? url.searchParams.get("query") ?? "*";
        const typeFilter = (url.searchParams.get("type") ?? "").trim().toUpperCase();
        const max = Number(url.searchParams.get("max") ?? url.searchParams.get("limit") ?? 100);
        const matched = objects
          .filter((object) => {
            if (typeFilter && object.type !== typeFilter) return false;
            return matchesMask(object.name, q);
          })
          .slice(0, Number.isFinite(max) && max > 0 ? max : 100);
        return send(
          200,
          matched.map((object) => ({
            type: object.type,
            name: object.name,
            devclass: object.devclass,
            description: object.description,
          })),
        );
      }

      // Class part source read (`GET /api/ide/source/CLASS/{name}/part/{part}`)
      const classPartMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)\/part\/([^/]+)$/.exec(
        url.pathname,
      );
      if (method === "GET" && classPartMatch) {
        const reqType = decodeURIComponent(classPartMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(classPartMatch[2] ?? "").toUpperCase();
        const reqPart = decodeURIComponent(classPartMatch[3] ?? "");
        const normalized = normalizeObjectTypeForLookup(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized,
        );
        if (!found) {
          return send(404, {
            detail: `Class part ${reqType} ${reqName} ${reqPart} not found`,
          });
        }
        return send(200, {
          type: found.apiType,
          name: found.name,
          part: reqPart,
          lines: [],
          etag: etagFor([]),
        });
      }

      // Class method source read
      const methodSourceMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)\/method\/([^/]+)$/.exec(
        url.pathname,
      );
      if (method === "GET" && methodSourceMatch) {
        const reqType = decodeURIComponent(methodSourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(methodSourceMatch[2] ?? "").toUpperCase();
        const reqMethod = decodeURIComponent(methodSourceMatch[3] ?? "").toUpperCase();
        const normalized = normalizeObjectTypeForLookup(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (!found || !found.lines) {
          return send(404, {
            detail: `Source ${reqType} ${reqName} method ${reqMethod} not found`,
          });
        }
        const methodLines = extractMethodLines(found.lines, reqMethod);
        return send(200, {
          type: "METHOD",
          name: `${found.name}.${reqMethod}`,
          method: reqMethod,
          lines: [...methodLines],
          etag: etagFor(methodLines),
        });
      }

      // Object version history source read (`sap_read_history_source` / `sap.history.compare`)
      const historySourceMatch = /^\/api\/ide\/history\/([^/]+)\/([^/]+)\/source$/.exec(
        url.pathname,
      );
      if (method === "GET" && historySourceMatch) {
        const reqType = decodeURIComponent(historySourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(historySourceMatch[2] ?? "").toUpperCase();
        const normalized = normalizeObjectTypeForLookup(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (!found || !found.lines) {
          return send(404, { detail: `History source ${reqType} ${reqName} not found` });
        }
        const at = url.searchParams.get("at") ?? "20261210101500";
        const lines =
          at === "20261209153000"
            ? found.lines.map((line) =>
                line.includes("ORD-0004") ? "    rv_order_id = 'ORD-0001'." : line,
              )
            : found.lines.map((line) =>
                line.includes("ORD-0004") ? "    rv_order_id = 'ORD-0003'." : line,
              );
        return send(200, {
          type: found.apiType,
          name: found.name,
          at,
          lines,
          etag: etagFor(lines),
        });
      }

      // Object version history list (`sap_list_object_history` / `sap.history.list`)
      const historyListMatch = /^\/api\/ide\/history\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && historyListMatch) {
        const reqType = decodeURIComponent(historyListMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(historyListMatch[2] ?? "").toUpperCase();
        const normalized = normalizeObjectTypeForLookup(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized,
        );
        if (!found) {
          return send(404, { detail: `History ${reqType} ${reqName} not found` });
        }
        return send(200, {
          type: found.apiType,
          name: found.name,
          offset: 0,
          pageSize: 20,
          total: 2,
          moments: [
            {
              at: "20261210101500",
              trkorr: primaryTransport,
              text: "Orders service workbench v0.8.0",
              author: "DEVUSER",
              parts: [],
              wholeObject: true,
            },
            {
              at: "20261209153000",
              trkorr: secondaryTransport,
              text: "Initial orders service",
              author: "DEVUSER",
              parts: [],
              wholeObject: true,
            },
          ],
        });
      }

      // Syntax check (buffer or repository)
      const checkMatch = /^\/api\/ide\/check\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && checkMatch) {
        let parsed: { lines?: unknown } = {};
        if (bodyText.trim().length > 0) {
          try {
            parsed = JSON.parse(bodyText) as { lines?: unknown };
          } catch {
            return send(400, { detail: "Invalid JSON body" });
          }
        }
        const checkedSource = Array.isArray(parsed.lines) ? "BUFFER" : "REPOSITORY";
        return send(200, {
          subrc: 0,
          status: "OK",
          checkedSource,
          errors: [],
          warnings: [],
        });
      }

      // Source read & write
      const sourceMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (sourceMatch) {
        const reqType = decodeURIComponent(sourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(sourceMatch[2] ?? "").toUpperCase();
        const normalized = normalizeObjectTypeForLookup(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (method === "GET") {
          if (!found || !found.lines) {
            return send(404, { detail: `Source ${reqType} ${reqName} not found` });
          }
          return send(200, {
            type: found.apiType,
            name: found.name,
            lines: [...found.lines],
            etag: etagFor(found.lines),
          });
        }
        if (method === "PUT") {
          if (!found || !found.lines) {
            return send(404, { detail: `Source ${reqType} ${reqName} not found` });
          }
          let parsed: { lines?: ReadonlyArray<string>; transport?: string } = {};
          try {
            parsed = JSON.parse(bodyText) as typeof parsed;
          } catch {
            return send(400, { detail: "Invalid JSON body" });
          }
          if (!Array.isArray(parsed.lines)) {
            return send(400, { detail: "Expected lines array in PUT /api/ide/source body" });
          }
          const currentEtag = etagFor(found.lines);
          const ifMatch = String(req.headers["if-match"] ?? "").trim();
          if (ifMatch && ifMatch !== "*" && ifMatch !== "new" && ifMatch !== currentEtag) {
            return send(412, {
              detail: `ETag mismatch for ${found.name}: expected ${ifMatch}, got ${currentEtag}`,
              etag: currentEtag,
            });
          }
          const nextLines = parsed.lines.map((line) => String(line));
          const nextEtag = etagFor(nextLines);
          const requestedTransport =
            typeof parsed.transport === "string" && parsed.transport.trim().length > 0
              ? parsed.transport.trim().toUpperCase()
              : String(req.headers["x-sap-transport"] ?? "")
                  .trim()
                  .toUpperCase();

          const finishWrite = () => {
            const fault = takeMatchingActivationFault(found.name);
            if (fault) {
              return send(200, {
                type: found.apiType,
                name: found.name,
                status: "WRITTEN_ACTIVE",
                etag: nextEtag,
                activation: {
                  name: found.name,
                  status: "ACTIVATION_FAILED",
                  errors: [{ message: fault.message }],
                },
              });
            }
            found.lines = nextLines;
            if (requestedTransport) {
              addObjectToTransport(requestedTransport, found);
            }
            return send(200, {
              type: found.apiType,
              name: found.name,
              status: "WRITTEN_ACTIVE",
              etag: nextEtag,
              activation: {
                name: found.name,
                status: "ACTIVATED",
                errors: [],
              },
            });
          };

          const barrier = takeMatchingBarrier(found.name);
          if (barrier) {
            barrier.onEntered();
            barrier.armTimeout();
            res.once("close", barrier.release);
            void barrier.gate.then(() => {
              if (barrierQueue.isClosed() || res.writableEnded || res.destroyed) return;
              finishWrite();
            });
            return;
          }
          return finishWrite();
        }
      }

      // Explicit object activation
      const activateMatch = /^\/api\/ide\/activate\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && activateMatch) {
        const reqName = decodeURIComponent(activateMatch[2] ?? "").toUpperCase();
        const fault = takeMatchingActivationFault(reqName);
        if (fault) {
          return send(200, {
            name: reqName,
            status: "ACTIVATION_FAILED",
            errors: [{ message: fault.message }],
          });
        }
        return send(200, {
          name: reqName,
          status: "ACTIVATED",
          errors: [],
        });
      }

      // Class overview
      const overviewMatch = /^\/api\/ide\/class\/([^/]+)\/overview$/.exec(url.pathname);
      if (method === "GET" && overviewMatch) {
        const name = decodeURIComponent(overviewMatch[1] ?? "").toUpperCase();
        if (name !== "ZCL_ORDER_SERVICE") {
          return send(404, { detail: `Class ${name} not found` });
        }
        return send(200, {
          name: "ZCL_ORDER_SERVICE",
          objectName: "ZCL_ORDER_SERVICE",
          objectType: "CLAS",
          description: "Сервис обработки заказов",
          packageName: "ZPKG_ORDERS",
          interfaces: [{ name: "ZIF_ORDER_API", description: "Контракт сервиса заказов" }],
          methods: [
            {
              name: "CREATE_ORDER",
              exposure: "PUBLIC",
              kind: "METHOD",
              description: "Создаёт новый заказ",
              declaration: "METHODS create_order IMPORTING iv_customer TYPE kunnr.",
            },
            {
              name: "GET_ORDER",
              exposure: "PUBLIC",
              kind: "METHOD",
              description: "Читает заказ по номеру",
              declaration: "METHODS get_order IMPORTING iv_order_id TYPE char10.",
            },
          ],
          attributes: [
            {
              name: "MV_DEFAULT_CURRENCY",
              exposure: "PUBLIC",
              kind: "ATTRIBUTE",
              type: "WAERS",
              description: "Валюта по умолчанию",
            },
          ],
          events: [],
          types: [],
          aliases: [],
          parameters: [
            { method: "CREATE_ORDER", name: "IV_CUSTOMER", description: "Код клиента" },
            { method: "CREATE_ORDER", name: "IV_AMOUNT", description: "Сумма" },
            { method: "CREATE_ORDER", name: "RV_ORDER_ID", description: "Номер заказа" },
            { method: "GET_ORDER", name: "IV_ORDER_ID", description: "Номер заказа" },
          ],
        });
      }

      // Class outline
      const outlineMatch = /^\/api\/ide\/outline\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && outlineMatch) {
        const name = decodeURIComponent(outlineMatch[2] ?? "").toUpperCase();
        return send(200, {
          name,
          type: "CLASS",
          methods: [{ name: "CREATE_ORDER" }, { name: "GET_ORDER" }],
        });
      }

      const whereUsedMatch = /^\/api\/ide\/where-used\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && whereUsedMatch) {
        const name = decodeURIComponent(whereUsedMatch[1] ?? "").toUpperCase();
        const maxResults = Number(url.searchParams.get("max") ?? 50);
        const contextLines = Number(url.searchParams.get("context") ?? 3);
        const payload = {
          objectName: name,
          maxResults: Number.isFinite(maxResults) ? maxResults : 50,
          contextLines: Number.isFinite(contextLines) ? contextLines : 3,
          hitCount: 1,
          hits: [
            {
              objectType: "PROG",
              objectName: "ZREP_ORDER_LIST",
              include: "ZREP_ORDER_LIST",
              evidenceStatus: "verified",
              sourceLineCount: MOCK_REPORT_SOURCE.length,
              snippets: [
                {
                  lineNumber: 3,
                  snippetStartLine: 1,
                  snippet: [
                    "REPORT zrep_order_list.",
                    "",
                    "DATA go_service TYPE REF TO zcl_order_service.",
                    "DATA gv_order_id TYPE char10.",
                  ].join("\n"),
                },
              ],
            },
          ],
        };
        if (whereUsedDelayMs > 0) {
          const cancelTimer = barrierQueue.scheduleTimer(() => {
            send(200, payload);
          }, whereUsedDelayMs);
          res.once("close", cancelTimer);
          return;
        }
        return send(200, payload);
      }

      // DDIC structure read (`sap_read_ddic` for STRUCTURE / classifyTable)
      const structureMatch = /^\/api\/ide\/structures\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && structureMatch) {
        const name = decodeURIComponent(structureMatch[1] ?? "").toUpperCase();
        const table = MOCK_TABLES[name];
        if (!table || table.kind !== "structure") {
          return send(404, { detail: `Structure ${name} not found` });
        }
        const hash = NodeCrypto.createHash("sha256")
          .update(`STRUCTURE:${name}:${JSON.stringify(table.fields)}`)
          .digest("hex");
        return send(200, {
          name,
          type: "STRUCTURE",
          tableClass: "INTTAB",
          packageName: "ZPKG_ORDERS",
          description: table.description,
          hash,
          inactiveVersion: false,
          components: table.fields.map((field) => ({
            name: field.fieldname,
            kind: "dataElement",
            type: field.rollname,
            dataType: field.datatype,
            length: Number(field.leng),
            decimals: Number(field.decimals),
            description: field.description,
          })),
        });
      }

      // DDIC object read (used by Go sidecar classifyTable / sap_read_ddic)
      const ddicMatch = /^\/api\/ide\/ddic\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && ddicMatch) {
        const ddicKind = decodeURIComponent(ddicMatch[1] ?? "").toUpperCase();
        const name = decodeURIComponent(ddicMatch[2] ?? "").toUpperCase();
        const table = MOCK_TABLES[name];
        if (!table) return send(404, { detail: `DDIC ${ddicKind} ${name} not found` });
        if ((ddicKind === "TABL" || ddicKind === "TABLE") && table.kind !== "table") {
          return send(404, { detail: `${name} is not a transparent table` });
        }
        if (ddicKind === "STRUCTURE" && table.kind !== "structure") {
          return send(404, { detail: `${name} is not a structure` });
        }
        const hash = NodeCrypto.createHash("sha256")
          .update(`${ddicKind}:${name}:${JSON.stringify(table.fields)}`)
          .digest("hex");
        return send(200, {
          name,
          type: ddicKind === "TABLE" ? "TABL" : ddicKind,
          packageName: "ZPKG_ORDERS",
          description: table.description,
          hash,
          tables: {
            DD02V: [
              {
                TABNAME: name,
                TABCLASS: table.kind === "structure" ? "INTTAB" : "TRANSP",
                CONTFLAG: "A",
                DDTEXT: table.description,
              },
            ],
            DD03P: table.fields.map((field) => ({
              TABNAME: name,
              FIELDNAME: field.fieldname,
              POSITION: field.position,
              KEYFLAG: field.keyflag,
              ROLLNAME: field.rollname,
              DATATYPE: field.datatype,
              LENG: field.leng,
              DECIMALS: field.decimals,
              DOMNAME: field.domname,
              DDTEXT: field.description,
            })),
          },
        });
      }

      // Table definition
      const tableDefMatch = /^\/api\/ide\/tables\/([^/]+)\/definition$/.exec(url.pathname);
      if (method === "GET" && tableDefMatch) {
        const tableName = decodeURIComponent(tableDefMatch[1] ?? "").toUpperCase();
        const table = MOCK_TABLES[tableName];
        if (!table) return send(404, { detail: `Table ${tableName} not found` });
        return send(200, {
          name: tableName,
          kind: table.kind,
          description: table.description,
          fields: table.fields,
        });
      }

      // Table data (including system tables TDEVC, TADIR, E070)
      const tableDataMatch = /^\/api\/ide\/tables\/([^/]+)\/data$/.exec(url.pathname);
      if (method === "GET" && tableDataMatch) {
        const tableName = decodeURIComponent(tableDataMatch[1] ?? "").toUpperCase();
        if (tableName === "TDEVC") {
          const allPackages = [{ DEVCLASS: "ZPKG_ORDERS", PARENTCL: "", PDEVCLASS: "" }];
          const where = url.searchParams.get("where") ?? "";
          const eqMatch = /DEVCLASS\s*=\s*'([^']+)'/i.exec(where);
          const inMatch = /DEVCLASS\s+IN\s*\(([^)]+)\)/i.exec(where);
          let rows = allPackages;
          if (eqMatch?.[1]) {
            const target = eqMatch[1].trim().toUpperCase();
            rows = allPackages.filter((row) => row.DEVCLASS === target);
          } else if (inMatch?.[1]) {
            const targets = new Set(
              [...inMatch[1].matchAll(/'([^']+)'/g)].map((m) => (m[1] ?? "").trim().toUpperCase()),
            );
            rows = allPackages.filter((row) => targets.has(row.DEVCLASS));
          }
          return send(200, {
            name: "TDEVC",
            fields: ["DEVCLASS", "PARENTCL", "PDEVCLASS"],
            rows,
          });
        }
        if (tableName === "TADIR") {
          return send(200, {
            name: "TADIR",
            rows: objects.map((object) => ({
              PGMID: "R3TR",
              OBJECT: object.type,
              OBJ_NAME: object.name,
              DEVCLASS: object.devclass,
            })),
          });
        }
        if (tableName === "E070") {
          const where = url.searchParams.get("where") ?? "";
          const trMatches = [...where.matchAll(/(?:TRKORR|STRKORR)\s*=\s*'([^']+)'/gi)].map((m) =>
            (m[1] ?? "").trim().toUpperCase(),
          );
          const filterSet = new Set(trMatches.filter(Boolean));
          const allRows: Array<Record<string, string>> = [];
          for (const item of transports.values()) {
            const taskNumber = `${item.trkorr.slice(0, -1)}${((Number(item.trkorr.slice(-1)) + 5) % 10).toString()}`;
            const headerRow = {
              TRKORR: item.trkorr,
              STRKORR: item.strkorr,
              TRFUNCTION: item.trfunction,
              TRSTATUS: item.status,
              AS4USER: item.user,
              TARSYSTEM: "DEV",
              AS4DATE: "20261216",
              AS4TIME: "101500",
            };
            const taskRow = {
              TRKORR: taskNumber,
              STRKORR: item.trkorr,
              TRFUNCTION: "S",
              TRSTATUS: item.status,
              AS4USER: item.user,
              TARSYSTEM: "",
              AS4DATE: "20261216",
              AS4TIME: "101501",
            };
            if (filterSet.size === 0 || filterSet.has(item.trkorr)) {
              allRows.push(headerRow);
              if (item.trfunction === "K") {
                allRows.push(taskRow);
              }
            }
          }
          return send(200, {
            name: "E070",
            fields: [
              "TRKORR",
              "TRFUNCTION",
              "TRSTATUS",
              "TARSYSTEM",
              "AS4USER",
              "AS4DATE",
              "AS4TIME",
              "STRKORR",
            ],
            rows: allRows,
          });
        }
        if (tableName === "E07T") {
          const where = url.searchParams.get("where") ?? "";
          const trMatches = [...where.matchAll(/TRKORR\s*=\s*'([^']+)'/gi)].map((m) =>
            (m[1] ?? "").trim().toUpperCase(),
          );
          const filterSet = new Set(trMatches.filter(Boolean));
          const rows = [...transports.values()]
            .filter((item) => filterSet.size === 0 || filterSet.has(item.trkorr))
            .map((item) => ({
              TRKORR: item.trkorr,
              LANGU: "E",
              AS4TEXT: item.text,
            }));
          return send(200, {
            name: "E07T",
            fields: ["TRKORR", "LANGU", "AS4TEXT"],
            rows,
          });
        }
        if (tableName === "E071") {
          const where = url.searchParams.get("where") ?? "";
          const trMatches = [...where.matchAll(/TRKORR\s*=\s*'([^']+)'/gi)].map((m) =>
            (m[1] ?? "").trim().toUpperCase(),
          );
          const filterSet = new Set(trMatches.filter(Boolean));
          const rows: Array<Record<string, string>> = [];
          for (const item of transports.values()) {
            if (filterSet.size > 0 && !filterSet.has(item.trkorr)) continue;
            for (const obj of item.objects) {
              rows.push({
                TRKORR: item.trkorr,
                PGMID: obj.pgmid,
                OBJECT: obj.type,
                OBJ_NAME: obj.name,
                LOCKFLAG: "X",
              });
            }
          }
          return send(200, {
            name: "E071",
            fields: ["TRKORR", "PGMID", "OBJECT", "OBJ_NAME", "LOCKFLAG"],
            rows,
          });
        }
        const table = MOCK_TABLES[tableName];
        if (!table) return send(404, { detail: `Table ${tableName} not found` });
        const max = Number(url.searchParams.get("max") ?? 100);
        const rows = table.rows.slice(0, Number.isFinite(max) && max > 0 ? max : 100);
        return send(200, {
          name: tableName,
          fields: table.fields.map((field) => field.fieldname),
          rows,
          totalRows: table.rows.length,
        });
      }

      // Object locks
      const locksMatch = /^\/api\/ide\/locks\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && locksMatch) {
        const reqType = decodeURIComponent(locksMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(locksMatch[2] ?? "").toUpperCase();
        return send(200, {
          locked: false,
          type: reqType,
          name: reqName,
          own: false,
          owner: null,
        });
      }

      // CTS transport-status
      if (method === "POST" && url.pathname === "/api/ide/objects/transport-status") {
        let parsed: { objects?: ReadonlyArray<{ type?: string; name?: string }> } = {};
        try {
          parsed = JSON.parse(bodyText) as typeof parsed;
        } catch {
          return send(400, { detail: "Invalid JSON body" });
        }
        const response = (parsed.objects ?? []).map((item) => {
          const name = String(item.name ?? "").toUpperCase();
          const type = String(item.type ?? "").toUpperCase();
          const found = objects.find((object) => object.name === name);
          const matchingTransports = [...transports.values()].filter((tr) =>
            tr.objects.some((obj) => obj.name === name),
          );
          const matchedTransport =
            matchingTransports.find((tr) => tr.trkorr === primaryTransport) ??
            matchingTransports[0] ??
            transports.get(primaryTransport);
          const entries = (matchedTransport ? [matchedTransport] : []).map((tr) => ({
            trkorr: tr.trkorr,
            task: null,
            owner: tr.user,
            modifiable: tr.status === "D",
            part: null,
          }));
          return {
            type,
            name,
            packageName: found?.devclass ?? "ZPKG_ORDERS",
            supported: true,
            entries,
          };
        });
        return send(200, response);
      }

      // Packages lookup
      if (method === "GET" && url.pathname.startsWith("/api/ide/packages")) {
        const suffix = url.pathname.slice("/api/ide/packages".length).replace(/^\/+/, "");
        if (!suffix) {
          return send(200, {
            objects: [
              {
                type: "DEVC",
                name: "ZPKG_ORDERS",
                devclass: "ZPKG_ROOT",
                description: "Обработка заказов",
              },
            ],
            limitReached: false,
          });
        }
        const pkgName = decodeURIComponent(suffix.split("/")[0] ?? "").toUpperCase();
        return send(200, {
          name: pkgName,
          objects: objects
            .filter((object) => object.devclass === pkgName)
            .map((object) => ({
              type: object.type,
              name: object.name,
              devclass: object.devclass,
              description: object.description,
            })),
          limitReached: false,
        });
      }

      // ATC REST endpoints introduced in v1.1.0
      if (method === "GET" && url.pathname === "/api/ide/atc/variants") {
        return send(200, {
          defaultVariant: "DEFAULT",
          variants: [
            {
              name: "DEFAULT",
              description: "Default ATC",
              isDefault: true,
              owner: "SAP",
              global: true,
            },
          ],
        });
      }
      if (method === "POST" && url.pathname === "/api/ide/atc/check") {
        return send(200, {
          variant: "DEFAULT",
          findings: [],
        });
      }

      // Stateless SAP MCP passthrough endpoint (/mcp/{systemId}) introduced in v0.10.0
      if (method === "POST" && /^\/mcp\/[^/]+$/.test(url.pathname)) {
        let rpc: {
          id?: unknown;
          method?: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        } = {};
        try {
          rpc = JSON.parse(bodyText) as typeof rpc;
        } catch {
          return send(400, { detail: "Invalid JSON-RPC body" });
        }
        if (rpc.method === "initialize") {
          return send(200, {
            jsonrpc: "2.0",
            id: rpc.id ?? 1,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-sap-mcp", version: "1.0.0" },
            },
          });
        }
        if (rpc.method === "notifications/initialized") {
          return send(202, {});
        }
        if (rpc.method === "tools/list") {
          return send(200, {
            jsonrpc: "2.0",
            id: rpc.id ?? 1,
            result: {
              tools: [
                {
                  name: "list_dumps",
                  description: "List ST22 short dumps",
                  inputSchema: { type: "object", properties: {} },
                },
                {
                  name: "read_dump",
                  description: "Read ST22 short dump details",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          });
        }
        if (rpc.method === "tools/call") {
          const toolName = rpc.params?.name ?? "";
          const toolArgs = rpc.params?.arguments ?? {};
          const rawDate = typeof toolArgs.date === "string" ? toolArgs.date.replace(/\D/g, "") : "";
          const dumpDate = rawDate.length === 8 ? rawDate : "20261210";
          const rawTime = typeof toolArgs.time === "string" ? toolArgs.time.replace(/\D/g, "") : "";
          const dumpTime = rawTime.length === 6 ? rawTime : "101500";
          const requestedUser =
            typeof toolArgs.user === "string" ? toolArgs.user.trim().toUpperCase() : "";
          const filterUser = requestedUser === "*" ? "" : requestedUser;
          const dumpUser = filterUser || "DEVUSER";

          if (toolName === "list_dumps") {
            const allDumps = [
              {
                date: dumpDate,
                time: dumpTime,
                user: "DEVUSER",
                runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
                exception: "CX_SY_REF_IS_INITIAL",
                program: "ZCL_ORDER_SERVICE=============CP",
              },
              {
                date: dumpDate,
                time: "094512",
                user: "BATCHUSER",
                runtimeError: "TIME_OUT",
                exception: "",
                program: "ZREP_ORDER_LIST",
              },
            ];
            const payload = {
              dumps: filterUser ? allDumps.filter((item) => item.user === filterUser) : allDumps,
            };
            return send(200, {
              jsonrpc: "2.0",
              id: rpc.id ?? 1,
              result: {
                structuredContent: payload,
                content: [{ type: "text", text: JSON.stringify(payload) }],
                isError: false,
              },
            });
          }

          if (toolName === "read_dump") {
            const payload = {
              date: dumpDate,
              time: dumpTime,
              user: dumpUser,
              runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
              exception: "CX_SY_REF_IS_INITIAL",
              program: "ZCL_ORDER_SERVICE=============CP",
              whatHappened: "Dereferencing of the NULL reference in order service",
              errorAnalysis: "Check lo_item reference before calling process().",
              sourceExtract: [
                "   14  METHOD create_order.",
                ">>>>>  15    rv_order_id = 'ORD-0004'.",
              ],
              stack: [
                {
                  index: 1,
                  eventType: "METHOD",
                  eventName: "CREATE_ORDER",
                  program: "ZCL_ORDER_SERVICE=============CP",
                  include: "ZCL_ORDER_SERVICE=============CM001",
                  line: 15,
                },
              ],
              variables: [{ name: "IV_CUSTOMER", value: "CUST-100", type: "KUNNR" }],
            };
            return send(200, {
              jsonrpc: "2.0",
              id: rpc.id ?? 1,
              result: {
                structuredContent: payload,
                content: [{ type: "text", text: JSON.stringify(payload) }],
                isError: false,
              },
            });
          }

          return send(200, {
            jsonrpc: "2.0",
            id: rpc.id ?? 1,
            result: {
              content: [{ type: "text", text: JSON.stringify({ entries: [], dumps: [] }) }],
              isError: false,
            },
          });
        }
        return send(200, { jsonrpc: "2.0", id: rpc.id ?? 1, result: {} });
      }

      return send(404, { detail: `Unhandled mock SAP endpoint: ${method} ${url.pathname}` });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind mock SAP HTTP server.");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    port: address.port,
    systemId,
    client,
    label,
    primaryTransport,
    secondaryTransport,
    requests,
    unhandledRequests,
    pauseNextWrite,
    failNextActivationOnce,
    getObjectLines: (name: string) => {
      const found = objects.find((object) => object.name === name.trim().toUpperCase());
      return found?.lines ? [...found.lines] : undefined;
    },
    close: () => {
      barrierQueue.close();
      activationFaults.length = 0;
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
