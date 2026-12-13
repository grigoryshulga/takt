import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import { SapRpcError } from "../core/sapApiClient";
import type { SapHoverDecodeResult } from "../core/sapRpcTypes";
import {
  buildRichHoverCard,
  createHoverDecodeCache,
  decodeAbapHoverTarget,
  detectHoverDecodeTarget,
  findLocalDeclarationFallback,
  parseAbapSignatureParameters,
  type SapRichHoverCard,
} from "./hoverDecode";
import { SapCodeNavigationTooltip } from "./SapCodeNavigationTooltip";

function makeMockClient(
  handler: (method: string, params: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test",
    request: vi.fn(handler) as unknown as SapApiClient["request"],
    getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
    subscribeEvents: () => () => {},
  };
}

describe("detectHoverDecodeTarget", () => {
  it("detects short MESSAGE syntax including namespace classes and WITH clauses", () => {
    const line1 = "  MESSAGE e042(zmsg) WITH lv_vbeln.";
    const col1 = line1.indexOf("e042") + 2;
    expect(detectHoverDecodeTarget(line1, col1)).toEqual({
      kind: "message",
      messageType: "E",
      messageNumber: "042",
      messageClass: "ZMSG",
      rawToken: "e042(zmsg)",
      startCol: line1.indexOf("e042") + 1,
      endCol: line1.indexOf("e042") + 1 + "e042(zmsg)".length,
    });

    const line2 = "MESSAGE i001(z_msg) WITH lv_a lv_b.";
    expect(detectHoverDecodeTarget(line2, 12)).toMatchObject({
      kind: "message",
      messageType: "I",
      messageNumber: "001",
      messageClass: "Z_MSG",
      rawToken: "i001(z_msg)",
    });

    const line3 = "  message s010(/ns/msg).";
    expect(detectHoverDecodeTarget(line3, line3.indexOf("/ns/") + 1)).toMatchObject({
      kind: "message",
      messageType: "S",
      messageNumber: "010",
      messageClass: "/NS/MSG",
      rawToken: "s010(/ns/msg)",
    });
  });

  it("detects long MESSAGE ID/TYPE/NUMBER syntax in any clause order and with optional TYPE", () => {
    const line1 = "MESSAGE ID 'ZMSG' TYPE 'W' NUMBER '042'.";
    expect(detectHoverDecodeTarget(line1, 16)).toMatchObject({
      kind: "message",
      messageClass: "ZMSG",
      messageType: "W",
      messageNumber: "042",
    });

    const line2 = "  MESSAGE NUMBER '007' ID '/ns/ord'.";
    expect(detectHoverDecodeTarget(line2, 14)).toMatchObject({
      kind: "message",
      messageClass: "/NS/ORD",
      messageNumber: "007",
      messageType: undefined,
    });
  });

  it("detects TEXT-xxx and 'Fallback'(xxx) text symbol patterns", () => {
    const line1 = "lv_label = text-001.";
    const target1 = detectHoverDecodeTarget(line1, line1.indexOf("text-001") + 3, {
      objectType: "CLASS",
      objectName: "zcl_order_processor",
    });
    expect(target1).toEqual({
      kind: "textSymbol",
      symbolKey: "001",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      rawToken: "text-001",
      startCol: line1.indexOf("text-001") + 1,
      endCol: line1.indexOf("text-001") + 1 + "text-001".length,
    });

    const line2 = "lv_title = TEXT-a01.";
    expect(detectHoverDecodeTarget(line2, line2.indexOf("TEXT-a01") + 2)).toMatchObject({
      kind: "textSymbol",
      symbolKey: "A01",
    });

    const line3 = "lv_txt = 'Итоговая сумма'(001).";
    expect(detectHoverDecodeTarget(line3, line3.indexOf("(001)") + 2)).toMatchObject({
      kind: "textSymbol",
      symbolKey: "001",
      fallbackText: "Итоговая сумма",
    });

    const line4 = "lv_txt = 'Fallback'(a01).";
    expect(detectHoverDecodeTarget(line4, line4.indexOf("Fallback") + 1)).toMatchObject({
      kind: "textSymbol",
      symbolKey: "A01",
      fallbackText: "Fallback",
    });
  });

  it("ignores commented lines and inline comments", () => {
    expect(detectHoverDecodeTarget("* MESSAGE e042(zmsg).", 12)).toBeNull();
    const inline = 'lv_x = 1. " MESSAGE e042(zmsg)';
    expect(detectHoverDecodeTarget(inline, inline.indexOf("e042") + 1)).toBeNull();
  });
});

describe("decodeAbapHoverTarget caching and fallbacks", () => {
  it("caches sap.hover.decode results per targetEnv and key", async () => {
    const cache = createHoverDecodeCache();
    const client = makeMockClient(
      async () =>
        ({
          found: true,
          kind: "message",
          env: "DEV",
          system: "DEV",
          client: "100",
          messageClass: "ZMSG",
          messageNumber: "042",
          messageType: "E",
          text: "Заказ &1 заблокирован для расчёта скидки",
          language: "RU",
        }) satisfies SapHoverDecodeResult,
    );

    const target = detectHoverDecodeTarget("MESSAGE e042(zmsg).", 10)!;
    const first = await decodeAbapHoverTarget({
      target,
      apiClient: client,
      workspaceId: "ws-1",
      targetEnv: "DEV",
      cache,
    });
    const second = await decodeAbapHoverTarget({
      target,
      apiClient: client,
      workspaceId: "ws-1",
      targetEnv: "DEV",
      cache,
    });

    expect(client.request).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({
      kind: "message",
      status: "found",
      messageClass: "ZMSG",
      messageNumber: "042",
      messageType: "E",
      typeLabel: "Error",
      text: "Заказ &1 заблокирован для расчёта скидки",
      languageLabel: "RU",
    });
    expect(second).toEqual(first);
    expect(cache.size).toBe(1);

    // Different targetEnv triggers a new request.
    await decodeAbapHoverTarget({
      target,
      apiClient: client,
      workspaceId: "ws-1",
      targetEnv: "TEST",
      cache,
    });
    expect(client.request).toHaveBeenCalledTimes(2);
  });

  it("handles found: false, unsupported: true, and RPC errors gracefully", async () => {
    const cache = createHoverDecodeCache();
    const targetText = detectHoverDecodeTarget("lv_x = 'Локальный фоллбек'(001).", 15, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    })!;

    const notFoundClient = makeMockClient(
      async () =>
        ({
          found: false,
          kind: "textSymbol",
          env: "DEV",
          system: "DEV",
          client: "100",
          symbolKey: "001",
          language: "RU",
          fallbackLanguage: "EN",
        }) satisfies SapHoverDecodeResult,
    );

    const notFoundCard = await decodeAbapHoverTarget({
      target: targetText,
      apiClient: notFoundClient,
      cache,
    });
    expect(notFoundCard).toMatchObject({
      kind: "textSymbol",
      status: "not_found",
      symbolKey: "001",
      fallbackText: "Локальный фоллбек",
      languageLabel: "RU / EN",
    });

    const unsupportedClient = makeMockClient(
      async () =>
        ({
          found: false,
          kind: "message",
          env: "DEV",
          system: "DEV",
          client: "100",
          unsupported: true,
          reason: "T100 decode requires bridge v2",
          language: "RU",
        }) satisfies SapHoverDecodeResult,
    );

    const msgTarget = detectHoverDecodeTarget("MESSAGE w012(zmsg).", 10)!;
    const unsupportedCard = await decodeAbapHoverTarget({
      target: msgTarget,
      apiClient: unsupportedClient,
      cache: createHoverDecodeCache(),
    });
    expect(unsupportedCard).toMatchObject({
      kind: "message",
      status: "unsupported",
      reason: "T100 decode requires bridge v2",
    });

    const errorClient = makeMockClient(async () => {
      throw new SapRpcError({
        message: "Unknown RPC method",
        code: "not_found",
        httpStatus: 404,
        deterministicRejection: true,
      });
    });
    const errorCard = await decodeAbapHoverTarget({
      target: msgTarget,
      apiClient: errorClient,
      cache: createHoverDecodeCache(),
    });
    expect(errorCard).toMatchObject({
      kind: "message",
      status: "unsupported",
      typeLabel: "Warning",
    });
  });
});

describe("parseAbapSignatureParameters & buildRichHoverCard", () => {
  it("parses IMPORTING, EXPORTING, CHANGING, RETURNING, and RAISING parameters with inline comments", () => {
    const signature = [
      "METHODS calc_net_amount",
      '  IMPORTING iv_gross TYPE netwr " Брутто-сумма позиции',
      '            iv_curr TYPE waers OPTIONAL " Валюта документа',
      "  EXPORTING ev_tax TYPE netwr",
      "  CHANGING  cs_ctx TYPE zst_calc_ctx",
      '  RETURNING VALUE(rv_net) TYPE netwr " Итоговая сумма нетто',
      "  RAISING   zcx_discount_limit.",
    ].join("\n");

    const params = parseAbapSignatureParameters(signature);
    expect(params).toEqual([
      {
        direction: "IMPORTING",
        name: "iv_gross",
        typeText: "TYPE netwr",
        description: "Брутто-сумма позиции",
      },
      {
        direction: "IMPORTING",
        name: "iv_curr",
        typeText: "TYPE waers",
        description: "Валюта документа",
      },
      {
        direction: "EXPORTING",
        name: "ev_tax",
        typeText: "TYPE netwr",
      },
      {
        direction: "CHANGING",
        name: "cs_ctx",
        typeText: "TYPE zst_calc_ctx",
      },
      {
        direction: "RETURNING",
        name: "rv_net",
        typeText: "TYPE netwr",
        description: "Итоговая сумма нетто",
      },
      {
        direction: "RAISING",
        name: "zcx_discount_limit",
        typeText: "",
      },
    ]);
  });

  it("extracts local variable, constant, and type declarations as fallback", () => {
    const lines = [
      "DATA lv_disc TYPE zde_discount.",
      "CONSTANTS lc_max_pct TYPE i VALUE 25.",
      "TYPES ty_items TYPE STANDARD TABLE OF zst_order_item.",
    ];
    expect(findLocalDeclarationFallback(lines, "lv_disc")).toEqual({
      kind: "variable",
      symbol: "lv_disc",
      typeText: "TYPE zde_discount",
    });
    expect(findLocalDeclarationFallback(lines, "lc_max_pct")).toEqual({
      kind: "constant",
      symbol: "lc_max_pct",
      typeText: "TYPE i",
    });
    expect(findLocalDeclarationFallback(lines, "ty_items")).toEqual({
      kind: "type",
      symbol: "ty_items",
      typeText: "TYPE STANDARD TABLE OF zst_order_item",
    });
  });

  it("builds a rich signature card from AbaplintHoverInfo", () => {
    const card = buildRichHoverCard({
      hoverInfo: {
        found: true,
        symbol: "calc_net_amount",
        kind: "method",
        visibility: "PUBLIC",
        ownerName: "ZCL_PRICE_CALC",
        ownerType: "CLAS",
        origin: "dependency_metadata",
        signature:
          "METHODS calc_net_amount IMPORTING iv_gross TYPE netwr RETURNING VALUE(rv_net) TYPE netwr",
      },
    });
    expect(card).toEqual({
      kind: "signature",
      badge: "M",
      title: "ZCL_PRICE_CALC=>CALC_NET_AMOUNT",
      visibility: "Public",
      parameters: [
        { direction: "IMPORTING", name: "iv_gross", typeText: "TYPE netwr" },
        { direction: "RETURNING", name: "rv_net", typeText: "TYPE netwr" },
      ],
      sourceLabel: "SAP metadata",
      ownerName: "ZCL_PRICE_CALC",
      hint: "⌘Click to open",
    });
  });
});

describe("SapCodeNavigationTooltip rich card rendering", () => {
  const anchorRect = { left: 100, top: 180, width: 96, height: 18 };

  it("renders method signature card matching design 5.6 with uniform 1px border", () => {
    const card: SapRichHoverCard = {
      kind: "signature",
      badge: "M",
      title: "ZCL_PRICE_CALC=>CALC_NET_AMOUNT",
      visibility: "Public",
      parameters: [
        {
          direction: "IMPORTING",
          name: "iv_gross",
          typeText: "TYPE netwr",
          description: "Брутто-сумма позиции",
        },
        {
          direction: "RETURNING",
          name: "rv_net",
          typeText: "TYPE netwr",
          description: "Итоговая сумма нетто",
        },
      ],
      sourceLabel: "SAP metadata",
      ownerName: "ZCL_PRICE_CALC",
      hint: "⌘Click to open",
    };
    const html = renderToStaticMarkup(
      createElement(SapCodeNavigationTooltip, {
        anchorRect,
        preview: null,
        richCard: card,
      }),
    );

    expect(html).toContain('data-hover-card="signature"');
    expect(html).toContain("ZCL_PRICE_CALC=&gt;CALC_NET_AMOUNT");
    expect(html).toContain("Public");
    expect(html).toContain("IMPORTING");
    expect(html).toContain("iv_gross");
    expect(html).toContain("Брутто-сумма позиции");
    expect(html).toContain("RETURNING");
    expect(html).toContain("rv_net");
    expect(html).toContain("SAP metadata · ⌘Click to open");
    expect(html).toContain("border border-border");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("renders T100 message decode card and TEXT-xxx decode card", () => {
    const msgHtml = renderToStaticMarkup(
      createElement(SapCodeNavigationTooltip, {
        anchorRect,
        preview: null,
        richCard: {
          kind: "message",
          messageClass: "ZMSG",
          messageNumber: "042",
          messageType: "E",
          typeLabel: "Error",
          text: "Заказ &1 заблокирован для расчёта скидки",
          languageLabel: "RU / EN",
          status: "found",
        },
      }),
    );
    expect(msgHtml).toContain('data-hover-card="message"');
    expect(msgHtml).toContain("T100");
    expect(msgHtml).toContain("ZMSG / 042");
    expect(msgHtml).toContain("SE91 · Error");
    expect(msgHtml).toContain("«Заказ &amp;1 заблокирован для расчёта скидки»");
    expect(msgHtml).toContain("RU / EN");
    expect(msgHtml).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);

    const textHtml = renderToStaticMarkup(
      createElement(SapCodeNavigationTooltip, {
        anchorRect,
        preview: null,
        richCard: {
          kind: "textSymbol",
          symbolKey: "001",
          text: "Итоговая сумма заказа",
          languageLabel: "RU / EN",
          status: "found",
        },
      }),
    );
    expect(textHtml).toContain('data-hover-card="textSymbol"');
    expect(textHtml).toContain("TEXT-001");
    expect(textHtml).toContain("«Итоговая сумма заказа»");
    expect(textHtml).toContain("RU / EN");
    expect(textHtml).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });
});
