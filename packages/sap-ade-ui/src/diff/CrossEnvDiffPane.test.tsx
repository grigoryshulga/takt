import type { FileDiffMetadata } from "@pierre/diffs";
import type { FileDiff, FileDiffOptions } from "@pierre/diffs/react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapCompareEnvsResult } from "../core/sapRpcTypes";
import {
  CrossEnvCompareButton,
  CrossEnvDiffPane,
  buildFileDiffFromCompareResult,
  isCrossEnvComparableObjectType,
  resolveCandidateTargetEnvs,
  swapCrossEnvPair,
} from "./CrossEnvDiffPane";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const capturedFileDiffs: Array<{
  readonly fileDiff: FileDiffMetadata;
  readonly options: FileDiffOptions<unknown, undefined> | undefined;
}> = [];

function StubFileDiff(props: {
  readonly fileDiff: FileDiffMetadata;
  readonly options?: FileDiffOptions<unknown, undefined> | undefined;
}) {
  capturedFileDiffs.push({ fileDiff: props.fileDiff, options: props.options });
  return (
    <div
      data-diff-style={props.options?.diffStyle ?? "unified"}
      data-file-name={props.fileDiff.name}
      data-slot="stub-file-diff"
    />
  );
}

function stubClient(): SapApiClient {
  return {
    environmentId: "test",
    request: vi.fn() as unknown as SapApiClient["request"],
    getHealth: vi.fn() as unknown as SapApiClient["getHealth"],
    subscribeEvents: () => () => {},
  };
}

function sampleCompareResult(overrides: Partial<SapCompareEnvsResult> = {}): SapCompareEnvsResult {
  return {
    objectType: "CLASS",
    objectName: "ZCL_ORDER_PROCESSOR",
    method: "IF_PROCESSOR~EXECUTE",
    sourceEnv: "DEV",
    targetEnv: "TEST",
    source: {
      env: "DEV",
      system: "DEV",
      client: "100",
      exists: true,
      source: [
        "METHOD if_processor~execute.",
        "  IF iv_discount_pct > 25.",
        "    RAISE EXCEPTION TYPE zcx_discount_limit.",
        "  ENDIF.",
        "  lv_disc = iv_discount_pct.",
        "ENDMETHOD.",
      ].join("\n"),
      etag: "etag-dev-1",
    },
    target: {
      env: "TEST",
      system: "QAS",
      client: "200",
      exists: true,
      source: ["METHOD if_processor~execute.", "  lv_disc = iv_discount_pct.", "ENDMETHOD."].join(
        "\n",
      ),
      etag: "etag-test-1",
    },
    identical: false,
    additions: 8,
    deletions: 3,
    unifiedDiff: "",
    ...overrides,
  };
}

beforeEach(() => {
  capturedFileDiffs.length = 0;
});

describe("CrossEnvDiffPane", () => {
  it("renders +N/-M stats, env pills, Unified/Split toggle, and hides QAS and client numbers", () => {
    const html = renderToStaticMarkup(
      <CrossEnvDiffPane
        FileDiffComponent={StubFileDiff as unknown as typeof FileDiff}
        client={stubClient()}
        initialResult={sampleCompareResult()}
        initialSourceEnv="DEV"
        initialTargetEnv="TEST"
        method="IF_PROCESSOR~EXECUTE"
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
      />,
    );

    expect(html).toContain('data-slot="cross-env-diff-pane"');
    expect(html).toContain('data-slot="cross-env-diff-stats"');
    expect(html).toContain("+8");
    expect(html).toContain("-3");
    expect(html).toContain("DEV");
    expect(html).toContain("TEST");
    expect(html).toContain("PRD");
    expect(html).toContain("Unified");
    expect(html).toContain("Split");
    expect(html).toContain("TEST → DEV");
    expect(html).toContain('data-slot="cross-env-swap-button"');
    expect(html).toContain('data-diff-style="unified"');
    expect(capturedFileDiffs).toHaveLength(1);
    expect(capturedFileDiffs[0]?.fileDiff.name).toBe("zcl_order_processor.clas.abap");

    // Invariants: no QAS, no client numbers (100/200), no thick left borders.
    expect(html).not.toMatch(/\bQAS\b/);
    expect(html).not.toMatch(/\b100\b|\b200\b/);
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose/);
  });

  it("renders Split diff layout when initialLayout is split", () => {
    const html = renderToStaticMarkup(
      <CrossEnvDiffPane
        FileDiffComponent={StubFileDiff as unknown as typeof FileDiff}
        client={stubClient()}
        initialLayout="split"
        initialResult={sampleCompareResult({ targetEnv: "PRD" })}
        initialSourceEnv="DEV"
        initialTargetEnv="PRD"
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
      />,
    );

    expect(html).toContain('data-diff-style="split"');
    expect(html).toContain("PRD → DEV");
    expect(html).toContain('data-target-env="PRD"');
  });

  it("renders identical badge and banner when identical is true", () => {
    const sameSource = "METHOD execute.\n  rv_ok = abap_true.\nENDMETHOD.";
    const html = renderToStaticMarkup(
      <CrossEnvDiffPane
        FileDiffComponent={StubFileDiff as unknown as typeof FileDiff}
        client={stubClient()}
        initialResult={sampleCompareResult({
          identical: true,
          additions: 0,
          deletions: 0,
          source: {
            env: "DEV",
            system: "DEV",
            client: "100",
            exists: true,
            source: sameSource,
            etag: "e1",
          },
          target: {
            env: "TEST",
            system: "TEST",
            client: "200",
            exists: true,
            source: sameSource,
            etag: "e1",
          },
        })}
        initialSourceEnv="DEV"
        initialTargetEnv="TEST"
        objectName="ZCL_ORDER_PROCESSOR"
        objectType="CLAS"
      />,
    );

    expect(html).toContain('data-slot="cross-env-identical-badge"');
    expect(html).toContain("Идентично");
    expect(html).toContain("Объект идентичен в DEV и TEST");
    expect(html).toContain("Показать исходник");
    expect(html).not.toContain('data-slot="cross-env-diff-stats"');
  });

  it("renders explicit missing banner and shows diff from existing side when target.exists is false", () => {
    const html = renderToStaticMarkup(
      <CrossEnvDiffPane
        FileDiffComponent={StubFileDiff as unknown as typeof FileDiff}
        client={stubClient()}
        initialResult={sampleCompareResult({
          targetEnv: "PRD",
          target: {
            env: "PRD",
            system: "PRD",
            client: "300",
            exists: false,
            source: "",
            etag: "",
          },
        })}
        initialSourceEnv="DEV"
        initialTargetEnv="PRD"
        objectName="ZCL_NEW_FEATURE"
        objectType="CLAS"
      />,
    );

    expect(html).toContain('data-slot="cross-env-missing-banner"');
    expect(html).toContain("Объект отсутствует в PRD (есть в DEV).");
    expect(html).toContain('data-slot="cross-env-diff-viewer"');
    expect(capturedFileDiffs).toHaveLength(1);
    expect(html).not.toMatch(/\b300\b|\bQAS\b/);
  });

  it("renders explicit missing banner when source.exists is false", () => {
    const html = renderToStaticMarkup(
      <CrossEnvDiffPane
        FileDiffComponent={StubFileDiff as unknown as typeof FileDiff}
        client={stubClient()}
        initialResult={sampleCompareResult({
          source: {
            env: "DEV",
            system: "DEV",
            client: "100",
            exists: false,
            source: "",
            etag: "",
          },
        })}
        initialSourceEnv="DEV"
        initialTargetEnv="TEST"
        objectName="ZCL_LEGACY"
        objectType="CLAS"
      />,
    );

    expect(html).toContain("Объект отсутствует в DEV (есть в TEST).");
    expect(html).toContain('data-slot="cross-env-diff-viewer"');
  });

  it("renders CrossEnvCompareButton menu with clean TEST/PROD labels and no duplicates", () => {
    const html = renderToStaticMarkup(
      <CrossEnvCompareButton
        defaultOpen
        onSelectTargetEnv={() => {}}
        selectedTargetEnv="TEST"
        sourceEnv="DEV"
      />,
    );

    expect(html).toContain('data-slot="cross-env-compare-button"');
    expect(html).toContain('data-slot="cross-env-compare-menu"');
    expect(html).toContain("Сравнить DEV со средой");
    expect(html).toContain("TEST");
    expect(html).toContain("Только чтение");
    expect(html).toContain("PRD");
    expect(html).toContain("Ограничено");
    expect(html).not.toMatch(/\bQAS\b|border-l-[234]|emerald|amber|rose/);
  });

  it("supports swapping source/target environments, deduplicating target candidates, and filtering comparable object types", () => {
    expect(swapCrossEnvPair("DEV", "TEST")).toEqual({ sourceEnv: "TEST", targetEnv: "DEV" });
    expect(swapCrossEnvPair("TEST", "PRD")).toEqual({ sourceEnv: "PRD", targetEnv: "TEST" });

    expect(resolveCandidateTargetEnvs("DEV", ["DEV", "DEV_DATA", "TEST", "TEST", "PRD"])).toEqual([
      "TEST",
      "PRD",
    ]);
    expect(resolveCandidateTargetEnvs("TEST", ["DEV", "DEV_DATA", "TEST", "PRD"])).toEqual([
      "DEV",
      "PRD",
    ]);

    expect(isCrossEnvComparableObjectType("CLAS")).toBe(true);
    expect(isCrossEnvComparableObjectType("INTERFACE")).toBe(true);
    expect(isCrossEnvComparableObjectType("PROG")).toBe(true);
    expect(isCrossEnvComparableObjectType("INCL")).toBe(true);
    expect(isCrossEnvComparableObjectType("FUNC")).toBe(true);
    expect(isCrossEnvComparableObjectType("TABL")).toBe(false);
    expect(isCrossEnvComparableObjectType("DTEL")).toBe(false);

    const diffMeta = buildFileDiffFromCompareResult(
      sampleCompareResult(),
      "zcl_order_processor.clas.abap",
    );
    expect(diffMeta?.name).toBe("zcl_order_processor.clas.abap");
  });
});
