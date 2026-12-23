import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapAtcCheckResult, SapPrThread, SapUnitRunResult } from "../core/sapRpcTypes";
import { TestSapHostProvider } from "../host/testHost";
import {
  buildCreateUnitTestsActionEvent,
  buildUnitFixActionEvent,
  filterUnitClasses,
  formatCleanRunBannerText,
  formatUnitDurationRu,
  normalizeAbapUnitResult,
  summarizeUnitClass,
} from "../inspector/abapUnitModel";
import {
  formatSapPrTestClassesToggleLabel,
  resolvePrReviewerLabel,
  SapPrCodeTab,
} from "../pr/SapPrCodeTab";
import { SapPrTestsTab } from "../pr/SapPrTestsTab";
import {
  extractAbapMethodAnchors,
  formatMethodUnitBadgeLabel,
  matchUnitTestsToMethods,
  type AbapMethodOutlineNode,
} from "./abapMethodAnchors";
import {
  formatAtcSummaryChipDesktop,
  formatAtcSummaryChipNarrow,
  mapAtcFindingsToDiffFiles,
  resolveNextAtcIndex,
} from "./diffAtcMarkers";
import { SapAtcDockedPanel } from "./SapAtcDockedPanel";

const renderMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const sampleClassPatch = [
  "diff --git a/src/zcl_price_calc.clas.abap b/src/zcl_price_calc.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_price_calc.clas.abap",
  "+++ b/src/zcl_price_calc.clas.abap",
  "@@ -1,7 +1,11 @@",
  " CLASS zcl_price_calc IMPLEMENTATION.",
  "   METHOD calc_discount.",
  "-    rv_amount = iv_base.",
  "+    SELECT SINGLE * FROM mara INTO @DATA(ls_mara).",
  "+    rv_amount = iv_base - 10.",
  "   ENDMETHOD.",
  "   METHOD validate_input.",
  "+    IF iv_base < 0.",
  "+      rv_ok = abap_false.",
  "+    ENDIF.",
  "   ENDMETHOD.",
  " ENDCLASS.",
  "",
].join("\n");

const sampleTestClassPatch = [
  "diff --git a/src/zcl_price_calc.clas.testclasses.abap b/src/zcl_price_calc.clas.testclasses.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_price_calc.clas.testclasses.abap",
  "+++ b/src/zcl_price_calc.clas.testclasses.abap",
  "@@ -1,5 +1,5 @@",
  " CLASS ltc_price_calc IMPLEMENTATION.",
  "   METHOD test_calc_discount_vip.",
  "-    cl_abap_unit_assert=>assert_equals( exp = 90 act = 100 ).",
  "+    cl_abap_unit_assert=>assert_equals( exp = 90 act = lv_act ).",
  "   ENDMETHOD.",
  " ENDCLASS.",
  "",
].join("\n");

function parseSampleFile(patch = sampleClassPatch): FileDiffMetadata {
  const file = parsePatchFiles(patch)[0]?.files[0];
  if (!file) throw new Error("Expected parsed FileDiffMetadata");
  return file;
}

const sampleAtcResult: SapAtcCheckResult = {
  summary: { p1: 1, p2: 1, p3: 1, total: 3 },
  variant: "DEFAULT",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_PRICE_CALC" },
  env: "DEV",
  findings: [
    {
      priority: "P3",
      checkTitle: "Naming hint",
      message: "Consider a shorter local variable name",
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      line: 4,
      column: 1,
      sapUri: "",
      suppressible: false,
    },
    {
      priority: "P1",
      checkTitle: "SELECT * without WHERE",
      message: "Avoid unrestricted SELECT * on large tables",
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      line: 3,
      column: 1,
      sapUri: "",
      suppressible: false,
    },
    {
      priority: "P2",
      checkTitle: "Missing authority check",
      message: "Add authorization validation before reading data",
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      line: 3,
      column: 1,
      sapUri: "",
      suppressible: true,
    },
  ],
};

const sampleUnitResult: SapUnitRunResult = {
  testsFound: true,
  passed: false,
  failureCount: 1,
  summary: { total: 3, passed: 2, failed: 1, skipped: 0, durationMs: 42 },
  testClasses: [
    {
      name: "ltc_price_calc",
      methods: [
        {
          name: "test_calc_discount_base",
          status: "passed",
          durationMs: 12,
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
        },
        {
          name: "test_calc_discount_vip",
          status: "failed",
          durationMs: 21,
          message: "Unexpected discount amount",
          expected: "90.00",
          actual: "100.00",
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
          line: 4,
        },
        {
          name: "test_validate_input",
          status: "passed",
          durationMs: 9,
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
        },
      ],
    },
  ],
};

describe("mapAtcFindingsToDiffFiles", () => {
  it("sorts P1/P2/P3, picks highest severity per line, ignores testclasses for main findings, and wraps navigation", () => {
    const mapped = mapAtcFindingsToDiffFiles({
      files: [
        { path: "src/zcl_price_calc.clas.testclasses.abap" },
        { path: "src/zcl_price_calc.clas.abap" },
      ],
      findings: sampleAtcResult.findings,
      declaredSummary: sampleAtcResult.summary,
    });

    expect(mapped.orderedFindings.map((item) => item.finding.priority)).toEqual(["P1", "P2", "P3"]);
    expect(mapped.orderedFindings.every((item) => item.fileIndex === 1)).toBe(true);
    expect(mapped.markersByFileIndex.get(1)?.get(3)?.highestPriority).toBe("P1");
    expect(mapped.markersByFileIndex.get(1)?.get(3)?.findings).toHaveLength(2);
    expect(mapped.markersByFileIndex.get(1)?.get(4)?.highestPriority).toBe("P3");
    expect(formatAtcSummaryChipDesktop(mapped.summary)).toBe("ATC P1 1 P2 1 P3 1");
    expect(formatAtcSummaryChipNarrow(mapped.summary)).toBe("ATC 3");
    expect(resolveNextAtcIndex(2, 3, 1)).toBe(0);
    expect(resolveNextAtcIndex(0, 3, -1)).toBe(2);
  });
});

describe("abapMethodAnchors", () => {
  it("uses outlineNodes implementationLine when provided (#129 integration) and falls back cleanly when absent", () => {
    const fileDiff = parseSampleFile();

    const outlineNodes: readonly AbapMethodOutlineNode[] = [
      {
        name: "ZCL_PRICE_CALC",
        kind: "class",
        line: 1,
        children: [
          {
            name: "calc_discount",
            kind: "method",
            line: 2,
            definitionLine: 10,
            implementationLine: 25,
            implementationEndLine: 40,
            children: [],
          },
        ],
      },
    ];

    const withOutline = extractAbapMethodAnchors({ fileDiff, outlineNodes });
    expect(withOutline.find((a) => a.normalizedName === "calc_discount")).toMatchObject({
      line: 25,
      endLine: 40,
      source: "outline",
    });
    // Missing method from outline is still picked up by deterministic fallback parser.
    expect(withOutline.find((a) => a.normalizedName === "validate_input")).toMatchObject({
      line: 6,
      source: "fallback",
    });

    const fallbackOnly = extractAbapMethodAnchors({ fileDiff });
    expect(
      fallbackOnly.map((a) => ({ name: a.normalizedName, line: a.line, source: a.source })),
    ).toEqual([
      { name: "calc_discount", line: 2, source: "fallback" },
      { name: "validate_input", line: 6, source: "fallback" },
    ]);
  });

  it("matches unit tests to METHOD anchors and formats ✓/× badges", () => {
    const fileDiff = parseSampleFile();
    const anchors = extractAbapMethodAnchors({ fileDiff });
    const normalized = normalizeAbapUnitResult(sampleUnitResult);
    const { badgesByLine, targetMethodByTestKey } = matchUnitTestsToMethods({
      anchors,
      unitResult: normalized,
    });

    const calcBadge = badgesByLine.get(2);
    expect(calcBadge).toMatchObject({
      methodName: "calc_discount",
      passed: 1,
      failed: 1,
      total: 2,
      status: "failed",
    });
    expect(formatMethodUnitBadgeLabel(calcBadge!)).toBe("× 1/2");

    const validateBadge = badgesByLine.get(6);
    expect(validateBadge).toMatchObject({
      methodName: "validate_input",
      passed: 1,
      failed: 0,
      total: 1,
      status: "passed",
    });
    expect(formatMethodUnitBadgeLabel(validateBadge!)).toBe("✓ 1/1");

    expect(targetMethodByTestKey.get("ltc_price_calc:test_calc_discount_vip:0")).toBe(
      "calc_discount",
    );
  });
});

describe("abapUnitModel and Zero Human Proxying events", () => {
  it("normalizes, filters, summarizes, formats Russian durations, and builds agent events", () => {
    const normalized = normalizeAbapUnitResult(sampleUnitResult);
    expect(filterUnitClasses(normalized.testClasses, "failed")[0]?.methods).toHaveLength(1);
    expect(filterUnitClasses(normalized.testClasses, "passed")[0]?.methods).toHaveLength(2);
    expect(summarizeUnitClass(normalized.testClasses[0]!)).toEqual({
      total: 3,
      passed: 2,
      failed: 1,
      skipped: 0,
      durationMs: 42,
    });
    expect(formatUnitDurationRu(42)).toBe("42 мс");
    expect(formatUnitDurationRu(1250)).toBe("1.25 с");
    expect(formatCleanRunBannerText(2)).toBe(
      "Замечаний ATC не найдено, все 2 теста ABAP Unit пройдены",
    );

    const fixEvent = buildUnitFixActionEvent({
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      failedMethods: normalized.failedMethods,
      environment: "DEV",
    });
    expect(fixEvent.kind).toBe("unit_fix");
    expect(fixEvent.explicit).toBe(true);
    expect(fixEvent.failedTests).toHaveLength(1);

    const createEvent = buildCreateUnitTestsActionEvent({
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      environment: "DEV",
    });
    expect(createEvent.kind).toBe("custom");
    expect(createEvent.explicit).toBe(true);
    expect(createEvent.markdown).toContain("ZCL_PRICE_CALC");
  });
});

const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");

describe("UI hygiene and state rendering", () => {
  it("renders ATC docked panel, Code tab, and Tests tab without thick left borders, legacy aliases, or middots", () => {
    const mapped = mapAtcFindingsToDiffFiles({
      files: [{ path: "src/zcl_price_calc.clas.abap" }],
      findings: sampleAtcResult.findings,
    });
    const first = mapped.orderedFindings[0]!;
    const panelHtml = renderMarkup(
      <SapAtcDockedPanel
        finding={first}
        index={0}
        onClose={() => {}}
        onFixWithAgent={() => {}}
        onNext={() => {}}
        onPrev={() => {}}
        total={mapped.orderedFindings.length}
      />,
    );
    expect(panelHtml).toContain("P1");
    expect(panelHtml).toContain("SELECT * without WHERE");
    expect(panelHtml).toContain("Строка 3");
    expect(panelHtml).toContain("Исправить с агентом");
    expect(panelHtml).not.toMatch(/border-l-[234]/);
    expect(panelHtml).not.toMatch(/[·•]/);

    const anonThread: SapPrThread = {
      id: "t-1",
      path: "src/zcl_price_calc.clas.abap",
      line: 4,
      side: "RIGHT",
      comments: [
        {
          id: "c-1",
          body: "Проверьте граничный случай",
          createdAt: "2026-12-23T08:00:00.000Z",
        },
      ],
      createdAt: "2026-12-23T08:00:00.000Z",
      updatedAt: "2026-12-23T08:00:00.000Z",
    };
    expect(resolvePrReviewerLabel(anonThread.comments[0]!)).toBe("Ревьюер");
    expect(formatSapPrTestClassesToggleLabel(false, 2)).toBe("Скрыть тест-классы (2)");
    expect(formatSapPrTestClassesToggleLabel(true, 2)).toBe("Показать тест-классы (2)");

    const codeHtml = renderMarkup(
      <SapPrCodeTab
        atcError="Таймаут ATC"
        atcResult={null}
        onDismissAtcError={() => {}}
        onRetryAtc={() => {}}
        patch={sampleClassPatch + sampleTestClassPatch}
        reviewThreads={[anonThread]}
        unitResult={sampleUnitResult}
      />,
    );
    expect(codeHtml).toContain("Скрыть тест-классы (1)");
    expect(codeHtml).not.toContain("ABAP Unit");
    expect(codeHtml).toContain("Не удалось выполнить проверку ATC");
    expect(codeHtml).toContain("Повторить ATC");
    expect(codeHtml).not.toMatch(/border-l-[234]/);
    expect(codeHtml).not.toMatch(/[·•]/);
    expect(codeHtml).not.toContain(LEGACY_TEST_TIER);

    const testsHtml = renderMarkup(
      <SapPrTestsTab
        baseEnv={LEGACY_TEST_TIER}
        loading={false}
        objectName="ZCL_PRICE_CALC"
        objectType="CLAS"
        onFixWithAgent={() => {}}
        onOpenSourceLine={() => {}}
        onRerunTest={() => {}}
        onRunAll={() => {}}
        unitResult={sampleUnitResult}
      />,
    );
    expect(testsHtml).toContain("ABAP Unit");
    expect(testsHtml).toContain("TEST");
    expect(testsHtml).not.toContain(LEGACY_TEST_TIER);
    expect(testsHtml).toContain("Все 3");
    expect(testsHtml).toContain("Сбой 1");
    expect(testsHtml).toContain("Пройдены 2");
    expect(testsHtml).toContain("Ожидалось");
    expect(testsHtml).toContain("Получено");
    expect(testsHtml).toContain("Повторить тест");
    expect(testsHtml).toContain("Исправить с агентом");
    expect(testsHtml).not.toMatch(/border-l-[234]/);
    expect(testsHtml).not.toMatch(/[·•]/);

    const emptyHtml = renderMarkup(
      <SapPrTestsTab
        baseEnv="DEV"
        loading={false}
        objectName="ZCL_PRICE_CALC"
        objectType="CLAS"
        onCreateTestsWithAgent={() => {}}
        onRunAll={() => {}}
        unitResult={{ testsFound: false, passed: null, failureCount: 0, testClasses: [] }}
      />,
    );
    expect(emptyHtml).toContain("Тесты ABAP Unit не найдены");
    expect(emptyHtml).toContain("Создать тесты с агентом");

    const errHtml = renderMarkup(
      <SapPrTestsTab
        baseEnv="DEV"
        error="Сеть недоступна"
        loading={false}
        objectName="ZCL_PRICE_CALC"
        objectType="CLAS"
        onDismissError={() => {}}
        onRunAll={() => {}}
        unitResult={null}
      />,
    );
    expect(errHtml).toContain("Не удалось запустить ABAP Unit");
    expect(errHtml).toContain("Повторить запуск");
  });
});
