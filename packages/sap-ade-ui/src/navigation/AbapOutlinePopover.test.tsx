import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost";

import { describe, expect, it } from "vite-plus/test";
import type { AbaplintOutlineNode } from "../abaplint/abaplintTypes";
import { AbapBreadcrumbsBar, AbapOutlineHeader } from "./AbapBreadcrumbsBar";
import { AbapOutlinePopover } from "./AbapOutlinePopover";
import { resolveOutlineBreadcrumbs } from "./abapOutline";
import type { SapApiClient } from "../core/sapApiClient";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const SAMPLE_OUTLINE: readonly AbaplintOutlineNode[] = [
  {
    name: "ZCL_ORDER_PROCESSOR",
    kind: "class",
    line: 1,
    col: 1,
    definitionLine: 1,
    implementationLine: 18,
    endLine: 50,
    children: [
      {
        name: "ZIF_PROCESSOR~EXECUTE",
        kind: "method",
        visibility: "PUBLIC",
        line: 22,
        col: 3,
        implementationLine: 22,
        endLine: 30,
        children: [],
      },
      {
        name: "CONSTRUCTOR",
        kind: "method",
        visibility: "PUBLIC",
        line: 19,
        col: 3,
        definitionLine: 5,
        implementationLine: 19,
        endLine: 21,
        children: [],
      },
      {
        name: "VALIDATE_HEADER",
        kind: "method",
        visibility: "PROTECTED",
        line: 32,
        col: 3,
        definitionLine: 8,
        implementationLine: 32,
        endLine: 38,
        children: [],
      },
      {
        name: "MV_CURRENCY",
        kind: "attribute",
        visibility: "PRIVATE",
        line: 11,
        col: 5,
        definitionLine: 11,
        endLine: 11,
        children: [],
      },
      {
        name: "TY_ORDER_LINE",
        kind: "type",
        visibility: "PUBLIC",
        line: 3,
        col: 5,
        definitionLine: 3,
        endLine: 4,
        children: [],
      },
    ],
  },
];

describe("AbapOutlinePopover & AbapBreadcrumbsBar", () => {
  it("renders grouped symbols with kind badges, line numbers, Def+Impl footer, and uniform 1px borders", () => {
    const html = renderToStaticMarkup(
      <AbapOutlinePopover
        activeLine={24}
        nodes={SAMPLE_OUTLINE}
        onClose={() => {}}
        onSelectSymbol={() => {}}
        open
      />,
    );

    expect(html).toContain('data-slot="abap-outline-popover"');
    expect(html).toContain("Public section");
    expect(html).toContain("Protected section");
    expect(html).toContain("Private section");
    expect(html).toContain("Types &amp; constants");
    expect(html).toContain("ZIF_PROCESSOR~EXECUTE");
    expect(html).toContain("L22");
    expect(html).toContain('data-outline-badge="I"');
    expect(html).toContain('data-outline-badge="M"');
    expect(html).toContain('data-outline-badge="A"');
    expect(html).toContain('data-outline-badge="T"');
    expect(html).toContain('data-slot="abap-outline-def-impl"');
    expect(html).toContain("Def+Impl");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("renders loading and empty states cleanly", () => {
    const loadingHtml = renderToStaticMarkup(
      <AbapOutlinePopover loading nodes={[]} onClose={() => {}} onSelectSymbol={() => {}} open />,
    );
    expect(loadingHtml).toContain('data-slot="abap-outline-loading"');

    const emptyHtml = renderToStaticMarkup(
      <AbapOutlinePopover nodes={[]} onClose={() => {}} onSelectSymbol={() => {}} open />,
    );
    expect(emptyHtml).toContain("Символы не найдены");
  });

  it("renders AbapBreadcrumbsBar with object type, section, active symbol shortcut, and clean env pill without client", () => {
    const segments = resolveOutlineBreadcrumbs(SAMPLE_OUTLINE, 24, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });

    const html = renderToStaticMarkup(
      <AbapBreadcrumbsBar
        env="DEV"
        objectType="CLAS"
        onToggleOutline={() => {}}
        segments={segments}
      />,
    );

    expect(html).toContain('data-slot="abap-breadcrumbs-bar"');
    expect(html).toContain("CLAS");
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
    expect(html).toContain("Public");
    expect(html).toContain("ZIF_PROCESSOR~EXECUTE");
    expect(html).toContain("⌘⇧O");
    expect(html).toContain("DEV");
    expect(html).not.toMatch(/\b100\b|\b800\b|border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("renders AbapOutlineHeader uniformly for CLAS, INTF, PROG, INCL, FUNC and hides fallback 'Outline' label when fallbackSymbol is supplied", () => {
    const stubClient: SapApiClient = {
      environmentId: "test",
      request: (() =>
        Promise.resolve({ engine: "tree-sitter", nodes: [] })) as SapApiClient["request"],
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
    };
    for (const [objectType, objectName] of [
      ["CLAS", "ZCL_DEMO_ORDER"],
      ["INTF", "ZIF_DEMO_ORDER"],
      ["PROG", "ZDEMO_ORDER_REPORT"],
      ["INCL", "ZDEMO_ORDER_TOP"],
      ["FUNC", "Z_DEMO_ORDER_CALC"],
    ] as const) {
      const html = renderToStaticMarkup(
        <AbapOutlineHeader
          client={stubClient}
          env="DEV"
          objectName={objectName}
          objectType={objectType}
          source={`* ${objectName}`}
        />,
      );
      expect(html).toContain('data-slot="abap-outline-header"');
      expect(html).toContain(objectType);
      expect(html).toContain(objectName);
      expect(html).not.toMatch(/border-l-[234]|\bQAS\b/);
    }

    const withFallback = renderToStaticMarkup(
      <AbapOutlineHeader
        client={stubClient}
        env="DEV"
        fallbackSymbol="CALCULATE_ITEM"
        objectName="ZCL_DEMO_ORDER"
        objectType="CLAS"
        source="METHOD calculate_item.\nENDMETHOD."
      />,
    );
    expect(withFallback).toContain("CALCULATE_ITEM");
    expect(withFallback).not.toContain("Outline");
  });
});
