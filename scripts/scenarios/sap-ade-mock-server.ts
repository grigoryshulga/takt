// Thin E2E dataset wrapper around the unified SAP REST/MCP mock server.
import { loadRuSapFixtures } from "../sap-ade/fixtures/ru-sap/load.mjs";
import {
  normalizeClassOverviewContract,
  startRuSapMockServer,
  type RuSapMockServer,
  type SapMockClientPushLog,
  type SapMockFaultOptions,
  type SapMockRequestLog,
  type SapMockWriteBarrier,
  type SapMockWriteMatcher,
} from "../sap-ade/sap-mock-server.mjs";

export type {
  SapMockClientPushLog,
  SapMockFaultOptions,
  SapMockRequestLog,
  SapMockWriteBarrier,
  SapMockWriteMatcher,
};
export type SapMockServer = Pick<
  RuSapMockServer,
  | "baseUrl"
  | "port"
  | "systemId"
  | "client"
  | "label"
  | "primaryTransport"
  | "secondaryTransport"
  | "requests"
  | "unhandledRequests"
  | "clientPushes"
  | "pauseNextWrite"
  | "failNextActivationOnce"
  | "getObjectLines"
  | "close"
>;
type CfgKeys =
  | "label"
  | "systemId"
  | "client"
  | "transportPrefix"
  | "primaryTransport"
  | "secondaryTransport";
export type SapMockServerOptions = Partial<Record<CfgKeys, string>> & {
  readonly whereUsedDelayMs?: number;
};

export const MOCK_CLASS_SOURCE = `CLASS zcl_order_service DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES zif_order_api.
    DATA mv_default_currency TYPE waers VALUE 'RUB'.
    METHODS create_order
      IMPORTING iv_customer TYPE kunnr
                iv_amount   TYPE wrbtr
      RETURNING VALUE(rv_order_id) TYPE char10.
    METHODS get_order
      IMPORTING iv_order_id TYPE char10
      RETURNING VALUE(rs_order) TYPE ztab_orders.
ENDCLASS.

CLASS zcl_order_service IMPLEMENTATION.
  METHOD create_order.
    rv_order_id = 'ORD-0004'.
  ENDMETHOD.

  METHOD get_order.
    SELECT SINGLE * FROM ztab_orders INTO rs_order WHERE order_id = iv_order_id.
  ENDMETHOD.
ENDCLASS.`.split("\n");

export const MOCK_REPORT_SOURCE = `REPORT zrep_order_list.

DATA go_service TYPE REF TO zcl_order_service.
DATA gv_order_id TYPE char10.

START-OF-SELECTION.
  CREATE OBJECT go_service.
  gv_order_id = go_service->create_order( iv_customer = 'CUST-100' iv_amount = '1250.00' ).
  WRITE: / 'Created order:', gv_order_id.`.split("\n");

const FK = "position fieldname keyflag datatype leng decimals domname rollname description".split(
  " ",
);
const mkTbl = (
  kind: string,
  packageName: string,
  description: string,
  spec: string,
  rowSpec = "",
) => ({
  kind,
  packageName,
  description,
  fields: spec
    .trim()
    .split("\n")
    .map((l) => Object.fromEntries(FK.map((k, i) => [k, l.split("|")[i] ?? ""]))),
  rows: rowSpec
    ? rowSpec
        .trim()
        .split("\n")
        .map((l) => {
          const [ORDER_ID = "", CUSTOMER = "", AMOUNT = "", STATUS = ""] = l.split("|");
          return { MANDT: "100", ORDER_ID, CUSTOMER, AMOUNT, STATUS };
        })
    : [],
});

const ORDER_DDIC = {
  ZTAB_ORDERS: mkTbl(
    "table",
    "ZPKG_ORDERS",
    "Таблица заказов",
    "0001|MANDT|X|CLNT|3|0|MANDT|MANDT|Мандант\n0002|ORDER_ID|X|CHAR|10|0|CHAR10|ZORDER_ID|Номер заказа\n0003|CUSTOMER||CHAR|10|0|KUNNR|KUNNR|Клиент\n0004|AMOUNT||CURR|13|2|WERT7|WRBTR|Сумма заказа\n0005|STATUS||CHAR|12|0|CHAR12|ZORDER_STAT|Статус",
    "ORD-0001|CUST-100|1250.00|OPEN\nORD-0002|CUST-200|3490.50|SHIPPED\nORD-0003|CUST-300|890.00|CLOSED",
  ),
  ZSTR_ORDER_ITEM: mkTbl(
    "structure",
    "ZPKG_ORDERS",
    "Структура позиции заказа",
    "0001|ITEM_NO||NUMC|6|0|POSNR|POSNR|Позиция документа\n0002|MATNR||CHAR|18|0|MATNR|MATNR|Код материала\n0003|QTY||QUAN|13|3|MENG13|KWMENG|Количество\n0004|MEINS||UNIT|3|0|MEINS|MEINS|Базовая ЕИ",
  ),
};

const STATIC_EXTRA = JSON.parse(`{
  "packages": [{"name":"ZPKG_ORDERS","parent":"ZPKG_ROOT","description":"Обработка заказов"}],
  "whereUsed": [{"objectType":"PROG","objectName":"ZREP_ORDER_LIST","include":"ZREP_ORDER_LIST","kind":"REF","line":3,"snippet":"REPORT zrep_order_list.\\n\\nDATA go_service TYPE REF TO zcl_order_service.\\nDATA gv_order_id TYPE char10."}],
  "atc": {"defaultVariant":"DEFAULT","variants":[{"name":"DEFAULT","description":"Default ATC","isDefault":true,"owner":"SAP","global":true}],"findings":[]},
  "dumps": [
    {"date":"20261210","time":"101500","user":"DEVUSER","runtimeError":"OBJECTS_OBJREF_NOT_ASSIGNED","exception":"CX_SY_REF_IS_INITIAL","program":"ZCL_ORDER_SERVICE=============CP","whatHappened":"Dereferencing of the NULL reference in order service","errorAnalysis":"Check lo_item reference before calling process().","sourceExtract":["   14  METHOD create_order.",">>>>>  15    rv_order_id = 'ORD-0004'."],"stack":[{"index":1,"eventType":"METHOD","eventName":"CREATE_ORDER","program":"ZCL_ORDER_SERVICE=============CP","include":"ZCL_ORDER_SERVICE=============CM001","line":15}],"variables":[{"name":"IV_CUSTOMER","value":"CUST-100","type":"KUNNR"}]},
    {"date":"20261210","time":"094512","user":"BATCHUSER","runtimeError":"TIME_OUT","exception":"","program":"ZREP_ORDER_LIST"}
  ],
  "overview": {"name":"ZCL_ORDER_SERVICE","objectName":"ZCL_ORDER_SERVICE","objectType":"CLAS","description":"Сервис обработки заказов","packageName":"ZPKG_ORDERS","interfaces":[{"name":"ZIF_ORDER_API","description":"Контракт сервиса заказов"}],"methods":[{"name":"CREATE_ORDER","exposure":"PUBLIC","kind":"METHOD","description":"Создаёт новый заказ","declaration":"METHODS create_order IMPORTING iv_customer TYPE kunnr."},{"name":"GET_ORDER","exposure":"PUBLIC","kind":"METHOD","description":"Читает заказ по номеру","declaration":"METHODS get_order IMPORTING iv_order_id TYPE char10."}],"attributes":[{"name":"MV_DEFAULT_CURRENCY","exposure":"PUBLIC","kind":"ATTRIBUTE","type":"WAERS","description":"Валюта по умолчанию"}],"events":[],"types":[],"aliases":[],"parameters":[{"method":"CREATE_ORDER","name":"IV_CUSTOMER","description":"Код клиента"},{"method":"CREATE_ORDER","name":"IV_AMOUNT","description":"Сумма"},{"method":"CREATE_ORDER","name":"RV_ORDER_ID","description":"Номер заказа"},{"method":"GET_ORDER","name":"IV_ORDER_ID","description":"Номер заказа"}]}
}`) as Record<string, unknown>;

function buildOrdersDataset(cfg: Record<CfgKeys, string>): Record<string, unknown> {
  const baseSap = loadRuSapFixtures().sap;
  const obj = (
    type: string,
    apiType: string,
    name: string,
    description: string,
    lines?: ReadonlyArray<string>,
  ) => ({ type, apiType, name, devclass: "ZPKG_ORDERS", description, ...(lines && { lines }) });
  const tr = (trkorr: string, text: string, time: string, objects: unknown[]) => ({
    trkorr,
    strkorr: "",
    status: "D",
    user: "DEVUSER",
    text,
    trfunction: "K",
    targetSystem: "TST",
    date: "20261210",
    time,
    objects,
  });
  return {
    ...baseSap,
    ...STATIC_EXTRA,
    system: {
      ...baseSap.system,
      id: cfg.systemId,
      client: cfg.client,
      label: cfg.label,
      environment: "DEV",
      bridgeVersion: "1.0.0",
      transportPrefix: cfg.transportPrefix,
      primaryTransport: cfg.primaryTransport,
      secondaryTransport: cfg.secondaryTransport,
      defaultUser: "DEVUSER",
    },
    objects: [
      obj("CLAS", "CLASS", "ZCL_ORDER_SERVICE", "Сервис обработки заказов", MOCK_CLASS_SOURCE),
      obj("PROG", "REPORT", "ZREP_ORDER_LIST", "Отчёт по заказам", MOCK_REPORT_SOURCE),
      obj("TABL", "TABLE", "ZTAB_ORDERS", "Таблица заказов"),
      obj("STRU", "STRUCTURE", "ZSTR_ORDER_ITEM", "Структура позиции заказа"),
    ],
    classOverviews: {
      ZCL_ORDER_SERVICE: normalizeClassOverviewContract(
        STATIC_EXTRA.overview as Record<string, unknown>,
      ),
    },
    ddic: { ...baseSap.ddic, ...ORDER_DDIC },
    transports: [
      tr(cfg.primaryTransport, "Заказы: базовые правки сервиса", "100000", [
        {
          pgmid: "R3TR",
          type: "CLAS",
          name: "ZCL_ORDER_SERVICE",
          devclass: "ZPKG_ORDERS",
          description: "Сервис обработки заказов",
        },
      ]),
      tr(cfg.secondaryTransport, "Заказы: отчётность", "101500", []),
    ],
  };
}

export async function startSapMockServer(
  options: SapMockServerOptions = {},
): Promise<SapMockServer> {
  const trPrefix = (options.transportPrefix ?? "RD0K900").toUpperCase();
  const cfg: Record<CfgKeys, string> = {
    systemId: options.systemId ?? "erp-dev-100",
    client: options.client ?? "100",
    label: options.label ?? "ERP DEV 100",
    transportPrefix: trPrefix,
    primaryTransport: (options.primaryTransport ?? `${trPrefix}101`).toUpperCase(),
    secondaryTransport: (options.secondaryTransport ?? `${trPrefix}102`).toUpperCase(),
  };
  return startRuSapMockServer({
    host: "127.0.0.1",
    port: 0,
    enableControlApi: false,
    ...cfg,
    ...(options.whereUsedDelayMs !== undefined && { whereUsedDelayMs: options.whereUsedDelayMs }),
    dataset: () => buildOrdersDataset(cfg),
  });
}
