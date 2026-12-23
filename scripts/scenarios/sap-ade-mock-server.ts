// Thin E2E dataset wrapper around the unified SAP REST/MCP mock server.
import { loadRuSapFixtures } from "../sap-ade/fixtures/ru-sap/load.mjs";
import {
  normalizeClassOverviewContract,
  startRuSapMockServer,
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
  readonly clientPushes: ReadonlyArray<SapMockClientPushLog>;
  readonly pauseNextWrite: (matcher?: SapMockWriteMatcher) => SapMockWriteBarrier;
  readonly failNextActivationOnce: (options?: SapMockFaultOptions) => void;
  readonly getObjectLines: (name: string) => ReadonlyArray<string> | undefined;
  readonly close: () => Promise<void>;
}

export interface SapMockServerOptions {
  readonly label?: string;
  readonly systemId?: string;
  readonly client?: string;
  readonly transportPrefix?: string;
  readonly primaryTransport?: string;
  readonly secondaryTransport?: string;
  readonly whereUsedDelayMs?: number;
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

const MOCK_OBJECTS = [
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
] as const;

const field = (
  position: string,
  fieldname: string,
  keyflag: string,
  datatype: string,
  leng: string,
  decimals: string,
  domname: string,
  rollname: string,
  description: string,
) => ({ position, fieldname, keyflag, datatype, leng, decimals, domname, rollname, description });

const MOCK_DDIC = {
  ZTAB_ORDERS: {
    kind: "table",
    packageName: "ZPKG_ORDERS",
    description: "Таблица заказов",
    fields: [
      field("0001", "MANDT", "X", "CLNT", "3", "0", "MANDT", "MANDT", "Мандант"),
      field("0002", "ORDER_ID", "X", "CHAR", "10", "0", "CHAR10", "ZORDER_ID", "Номер заказа"),
      field("0003", "CUSTOMER", "", "CHAR", "10", "0", "KUNNR", "KUNNR", "Клиент"),
      field("0004", "AMOUNT", "", "CURR", "13", "2", "WERT7", "WRBTR", "Сумма заказа"),
      field("0005", "STATUS", "", "CHAR", "12", "0", "CHAR12", "ZORDER_STAT", "Статус"),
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
    packageName: "ZPKG_ORDERS",
    description: "Структура позиции заказа",
    fields: [
      field("0001", "ITEM_NO", "", "NUMC", "6", "0", "POSNR", "POSNR", "Позиция документа"),
      field("0002", "MATNR", "", "CHAR", "18", "0", "MATNR", "MATNR", "Код материала"),
      field("0003", "QTY", "", "QUAN", "13", "3", "MENG13", "KWMENG", "Количество"),
      field("0004", "MEINS", "", "UNIT", "3", "0", "MEINS", "MEINS", "Базовая ЕИ"),
    ],
    rows: [],
  },
  SEOMETAREL: {
    kind: "table",
    packageName: "SEOC",
    description: "Meta relationship",
    fields: [
      field("0001", "CLSNAME", "X", "CHAR", "30", "0", "SEOCLSNAME", "SEOCLSNAME", "Class Name"),
      field("0002", "REFCLSNAME", "X", "CHAR", "30", "0", "SEOCLSNAME", "SEOCLSNAME", "Referenced"),
      field("0003", "VERSION", "X", "NUMC", "1", "0", "SEOVERSION", "SEOVERSION", "Version"),
      field("0004", "STATE", "", "NUMC", "1", "0", "SEOSTATE", "SEOSTATE", "State"),
      field("0005", "RELTYPE", "", "NUMC", "1", "0", "SEORELTYPE", "SEORELTYPE", "Rel Type"),
    ],
    rows: [],
  },
  E070: {
    kind: "table",
    packageName: "SCTS_REQ",
    description: "Change & Transport System: Header of Requests/Tasks",
    fields: [
      field("0001", "TRKORR", "X", "CHAR", "20", "0", "TRKORR", "TRKORR", "Request/Task"),
      field("0002", "TRFUNCTION", "", "CHAR", "1", "0", "TRFUNCTION", "TRFUNCTION", "Type"),
      field("0003", "TRSTATUS", "", "CHAR", "1", "0", "TRSTATUS", "TRSTATUS", "Status"),
      field("0004", "TARSYSTEM", "", "CHAR", "10", "0", "TR_TARGET", "TR_TARGET", "Target"),
      field("0005", "AS4USER", "", "CHAR", "12", "0", "AS4USER", "AS4USER", "Owner"),
      field("0006", "AS4DATE", "", "DATS", "8", "0", "AS4DATE", "AS4DATE", "Changed On"),
      field("0007", "AS4TIME", "", "TIMS", "6", "0", "AS4TIME", "AS4TIME", "Changed At"),
      field("0008", "STRKORR", "", "CHAR", "20", "0", "STRKORR", "STRKORR", "Parent Request"),
    ],
    rows: [],
  },
  TDEVC: {
    kind: "table",
    packageName: "S_PACK",
    description: "Packages",
    fields: [
      field("0001", "DEVCLASS", "X", "CHAR", "30", "0", "DEVCLASS", "DEVCLASS", "Package"),
      field("0002", "PARENTCL", "", "CHAR", "30", "0", "DEVCLASS", "PACKPARENT", "Superpackage"),
      field("0003", "PDEVCLASS", "", "CHAR", "4", "0", "TR_TARGET", "PDEVCLASS", "Transport Layer"),
    ],
    rows: [],
  },
  TADIR: {
    kind: "table",
    packageName: "SCTS_CAT",
    description: "Directory of Repository Objects",
    fields: [
      field("0001", "PGMID", "X", "CHAR", "4", "0", "PGMID", "PGMID", "Program ID"),
      field("0002", "OBJECT", "X", "CHAR", "4", "0", "TROBJTYPE", "TROBJTYPE", "Object Type"),
      field("0003", "OBJ_NAME", "X", "CHAR", "40", "0", "SOBJ_NAME", "SOBJ_NAME", "Object Name"),
      field("0004", "DEVCLASS", "", "CHAR", "30", "0", "DEVCLASS", "DEVCLASS", "Package"),
    ],
    rows: [],
  },
} as const;

function buildOrdersDataset(config: {
  readonly systemId: string;
  readonly client: string;
  readonly label: string;
  readonly transportPrefix: string;
  readonly primaryTransport: string;
  readonly secondaryTransport: string;
}): Record<string, unknown> {
  const baseSap = loadRuSapFixtures().sap;
  return {
    ...baseSap,
    system: {
      ...baseSap.system,
      id: config.systemId,
      client: config.client,
      label: config.label,
      environment: "DEV",
      bridgeVersion: "1.0.0",
      transportPrefix: config.transportPrefix,
      primaryTransport: config.primaryTransport,
      secondaryTransport: config.secondaryTransport,
      defaultUser: "DEVUSER",
    },
    packages: [
      {
        name: "ZPKG_ORDERS",
        parent: "ZPKG_ROOT",
        description: "Обработка заказов",
      },
    ],
    objects: MOCK_OBJECTS.map((object) => ({ ...object })),
    classOverviews: {
      ZCL_ORDER_SERVICE: normalizeClassOverviewContract({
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
      }),
    },
    ddic: MOCK_DDIC,
    transports: [
      {
        trkorr: config.primaryTransport,
        strkorr: "",
        status: "D",
        user: "DEVUSER",
        text: "Заказы: базовые правки сервиса",
        trfunction: "K",
        targetSystem: "TST",
        date: "20261210",
        time: "100000",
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
      {
        trkorr: config.secondaryTransport,
        strkorr: "",
        status: "D",
        user: "DEVUSER",
        text: "Заказы: отчётность",
        trfunction: "K",
        targetSystem: "TST",
        date: "20261210",
        time: "101500",
        objects: [],
      },
    ],
    whereUsed: [
      {
        objectType: "PROG",
        objectName: "ZREP_ORDER_LIST",
        include: "ZREP_ORDER_LIST",
        kind: "REF",
        line: 3,
        snippet: [
          "REPORT zrep_order_list.",
          "",
          "DATA go_service TYPE REF TO zcl_order_service.",
          "DATA gv_order_id TYPE char10.",
        ].join("\n"),
      },
    ],
    atc: {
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
      findings: [],
    },
    dumps: [
      {
        date: "20261210",
        time: "101500",
        user: "DEVUSER",
        runtimeError: "OBJECTS_OBJREF_NOT_ASSIGNED",
        exception: "CX_SY_REF_IS_INITIAL",
        program: "ZCL_ORDER_SERVICE=============CP",
        whatHappened: "Dereferencing of the NULL reference in order service",
        errorAnalysis: "Check lo_item reference before calling process().",
        sourceExtract: ["   14  METHOD create_order.", ">>>>>  15    rv_order_id = 'ORD-0004'."],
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
      },
      {
        date: "20261210",
        time: "094512",
        user: "BATCHUSER",
        runtimeError: "TIME_OUT",
        exception: "",
        program: "ZREP_ORDER_LIST",
      },
    ],
  };
}

export async function startSapMockServer(
  options: SapMockServerOptions = {},
): Promise<SapMockServer> {
  const systemId = options.systemId ?? "erp-dev-100";
  const client = options.client ?? "100";
  const label = options.label ?? "ERP DEV 100";
  const transportPrefix = (options.transportPrefix ?? "RD0K900").toUpperCase();
  const primaryTransport = (options.primaryTransport ?? `${transportPrefix}101`).toUpperCase();
  const secondaryTransport = (options.secondaryTransport ?? `${transportPrefix}102`).toUpperCase();

  return startRuSapMockServer({
    host: "127.0.0.1",
    port: 0,
    enableControlApi: false,
    systemId,
    client,
    label,
    transportPrefix,
    primaryTransport,
    secondaryTransport,
    ...(options.whereUsedDelayMs !== undefined
      ? { whereUsedDelayMs: options.whereUsedDelayMs }
      : {}),
    dataset: () =>
      buildOrdersDataset({
        systemId,
        client,
        label,
        transportPrefix,
        primaryTransport,
        secondaryTransport,
      }),
  });
}
