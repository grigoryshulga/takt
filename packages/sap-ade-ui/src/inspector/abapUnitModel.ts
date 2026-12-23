import { extractUnitTestLine, formatFailedUnitTestsChatMessage } from "../core/chatBridge";
import {
  assertionPair,
  objectTypeCode,
  type AbapUnitAssertion,
  type AbapUnitResult,
  type AbapUnitTest,
} from "../core/models";
import type { SapAgentActionEvent, SapLandscapeEnv } from "../core/sapAgentBridge";
import type {
  SapUnitRunResult,
  SapUnitSummary,
  SapUnitTestClass,
  SapUnitTestMethod,
  SapUnitTestStatus,
} from "../core/sapRpcTypes";

export const abapUnitRunModes = [
  { value: "A", label: "Все тесты (A)" },
  { value: "S", label: "Короткие (S)" },
  { value: "D", label: "С опасными (D)" },
  { value: "C", label: "С критическими (C)" },
] as const;

export interface AbapUnitOpenSourceTarget {
  readonly method?: string | undefined;
  readonly line?: number | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export interface NormalizedAbapUnitMethod {
  readonly key: string;
  readonly className: string;
  readonly name: string;
  readonly status: SapUnitTestStatus;
  readonly durationMs?: number | undefined;
  readonly message?: string | undefined;
  readonly detail?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line?: number | undefined;
  readonly assertions: readonly AbapUnitAssertion[];
  readonly rawTest?: AbapUnitTest | undefined;
}

export interface NormalizedAbapUnitClass {
  readonly name: string;
  readonly methods: readonly NormalizedAbapUnitMethod[];
}

export interface NormalizedAbapUnitResult {
  readonly summary: SapUnitSummary;
  readonly testClasses: readonly NormalizedAbapUnitClass[];
  readonly allMethods: readonly NormalizedAbapUnitMethod[];
  readonly failedMethods: readonly NormalizedAbapUnitMethod[];
  readonly testsFound: boolean;
  readonly warning: string | null;
  readonly message: string | null;
  readonly details: readonly string[];
}

export type AbapUnitFilterMode = "all" | "failed" | "passed";

export function normalizeAbapUnitStatus(raw: string | undefined | null): SapUnitTestStatus {
  const upper = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (upper === "FAILED" || upper === "ERROR" || upper === "FAIL") return "failed";
  if (upper === "SKIPPED" || upper === "IGNORED" || upper === "SKIP") return "skipped";
  return "passed";
}

export function isFailedUnitTest(test: AbapUnitTest): boolean {
  return normalizeAbapUnitStatus(test.status) === "failed";
}

export function pluralizeUnitTests(count: number): string {
  const abs = Math.abs(count);
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 19) return `${count} тестов`;
  if (mod10 === 1) return `${count} тест`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} теста`;
  return `${count} тестов`;
}

export function formatUnitDurationMs(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return "";
  if (durationMs >= 1000) {
    return `${(durationMs / 1000).toFixed(2)} s`;
  }
  return `${Math.round(durationMs)} ms`;
}

export function formatUnitDurationRu(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return "";
  if (durationMs >= 1000) {
    return `${(durationMs / 1000).toFixed(2)} с`;
  }
  return `${Math.round(durationMs)} мс`;
}

function parseLineFromText(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const match =
    /(?:line|строка)\s*[:=#]?\s*(\d{1,6})/i.exec(text) ?? /:(\d{1,6})(?:\b|$)/.exec(text);
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function extractPairFromMethod(
  method: Pick<SapUnitTestMethod, "expected" | "actual" | "message" | "detail">,
  assertions?: readonly AbapUnitAssertion[],
): { readonly expected?: string | undefined; readonly actual?: string | undefined } {
  if (method.expected !== undefined || method.actual !== undefined) {
    return {
      ...(method.expected !== undefined ? { expected: String(method.expected) } : {}),
      ...(method.actual !== undefined ? { actual: String(method.actual) } : {}),
    };
  }
  for (const text of [method.message, method.detail]) {
    const pair = assertionPair(text);
    if (pair) return { expected: pair.expected, actual: pair.received };
  }
  for (const assertion of assertions ?? []) {
    const pair = assertionPair(assertion.message);
    if (pair) return { expected: pair.expected, actual: pair.received };
    if (assertion.expected !== undefined || assertion.actual !== undefined) {
      return {
        expected: String(assertion.expected ?? ""),
        actual: String(assertion.actual ?? ""),
      };
    }
  }
  return {};
}

function splitLegacyTestName(
  test: AbapUnitTest,
  fallbackClassName: string,
): { readonly className: string; readonly methodName: string } {
  if (test.className?.trim()) {
    const cleanClass = test.className.trim();
    const raw = test.name.trim();
    const prefix = `${cleanClass}=>`;
    const methodName = raw.toUpperCase().startsWith(prefix.toUpperCase())
      ? raw.slice(prefix.length).trim() || raw
      : raw;
    return { className: cleanClass, methodName };
  }
  const raw = test.name.trim();
  const arrowIndex = raw.indexOf("=>");
  if (arrowIndex > 0) {
    const cls = raw.slice(0, arrowIndex).trim();
    const mth = raw.slice(arrowIndex + 2).trim();
    if (cls && mth) return { className: cls, methodName: mth };
  }
  return { className: fallbackClassName, methodName: raw || test.name };
}

function normalizeStructuredMethod(
  className: string,
  method: SapUnitTestMethod,
  occurrence: number,
  fallbackObjectType?: string,
  fallbackObjectName?: string,
): NormalizedAbapUnitMethod {
  const status = normalizeAbapUnitStatus(method.status);
  const pair = extractPairFromMethod(method);
  const line =
    typeof method.line === "number" && Number.isFinite(method.line) && method.line > 0
      ? method.line
      : (parseLineFromText(method.message) ?? parseLineFromText(method.detail));
  const objectType = method.objectType?.trim()
    ? objectTypeCode(method.objectType)
    : fallbackObjectType
      ? objectTypeCode(fallbackObjectType)
      : undefined;
  const objectName = method.objectName?.trim()
    ? method.objectName.trim().toUpperCase()
    : fallbackObjectName?.trim()
      ? fallbackObjectName.trim().toUpperCase()
      : undefined;

  return {
    key: `${className}:${method.name}:${occurrence}`,
    className,
    name: method.name,
    status,
    ...(typeof method.durationMs === "number" && Number.isFinite(method.durationMs)
      ? { durationMs: method.durationMs }
      : {}),
    ...(method.message?.trim() ? { message: method.message.trim() } : {}),
    ...(method.detail?.trim() ? { detail: method.detail.trim() } : {}),
    ...(pair.expected !== undefined ? { expected: pair.expected } : {}),
    ...(pair.actual !== undefined ? { actual: pair.actual } : {}),
    ...(objectType ? { objectType } : {}),
    ...(objectName ? { objectName } : {}),
    ...(line !== undefined ? { line } : {}),
    assertions: [],
  };
}

function normalizeLegacyTest(
  test: AbapUnitTest,
  className: string,
  methodName: string,
  occurrence: number,
  fallbackObjectType?: string,
  fallbackObjectName?: string,
): NormalizedAbapUnitMethod {
  const status = normalizeAbapUnitStatus(test.status);
  const assertions = test.assertions ?? [];
  const pair = extractPairFromMethod({ message: test.message }, assertions);
  const line = extractUnitTestLine(test);
  const firstAssertionMsg = assertions.find((item) => item.message?.trim())?.message?.trim();
  const detail =
    firstAssertionMsg && firstAssertionMsg !== test.message?.trim() ? firstAssertionMsg : undefined;
  const objectType = fallbackObjectType ? objectTypeCode(fallbackObjectType) : undefined;
  const objectName = fallbackObjectName?.trim()
    ? fallbackObjectName.trim().toUpperCase()
    : undefined;

  return {
    key: `${className}:${methodName}:${occurrence}`,
    className,
    name: methodName,
    status,
    ...(test.message?.trim() ? { message: test.message.trim() } : {}),
    ...(detail ? { detail } : {}),
    ...(pair.expected !== undefined ? { expected: pair.expected } : {}),
    ...(pair.actual !== undefined ? { actual: pair.actual } : {}),
    ...(objectType ? { objectType } : {}),
    ...(objectName ? { objectName } : {}),
    ...(line !== undefined ? { line } : {}),
    assertions,
    rawTest: test,
  };
}

export function normalizeAbapUnitResult(
  result: SapUnitRunResult | AbapUnitResult | null | undefined,
  options?: {
    readonly objectType?: string | undefined;
    readonly objectName?: string | undefined;
  },
): NormalizedAbapUnitResult {
  const structured = result as SapUnitRunResult | null | undefined;
  const fallbackObjectType = options?.objectType ?? structured?.type;
  const fallbackObjectName = options?.objectName ?? structured?.name;
  const fallbackClassName = fallbackObjectName?.trim()
    ? fallbackObjectName.trim().toUpperCase()
    : "ABAP_UNIT";

  const testClasses: NormalizedAbapUnitClass[] = [];
  const keyCounts = new Map<string, number>();

  const nextOccurrence = (base: string): number => {
    const count = keyCounts.get(base) ?? 0;
    keyCounts.set(base, count + 1);
    return count;
  };

  if (Array.isArray(structured?.testClasses) && structured.testClasses.length > 0) {
    for (const tc of structured.testClasses as readonly SapUnitTestClass[]) {
      const clsName = tc.name?.trim() || fallbackClassName;
      const methods = (tc.methods ?? []).map((method) =>
        normalizeStructuredMethod(
          clsName,
          method,
          nextOccurrence(`${clsName}:${method.name}`),
          fallbackObjectType,
          fallbackObjectName,
        ),
      );
      if (methods.length > 0) {
        testClasses.push({ name: clsName, methods });
      }
    }
  } else if (Array.isArray(result?.tests) && result.tests.length > 0) {
    const grouped = new Map<string, NormalizedAbapUnitMethod[]>();
    for (const test of result.tests) {
      const { className, methodName } = splitLegacyTestName(test, fallbackClassName);
      const normalized = normalizeLegacyTest(
        test,
        className,
        methodName,
        nextOccurrence(`${className}:${methodName}`),
        fallbackObjectType,
        fallbackObjectName,
      );
      const bucket = grouped.get(className);
      if (bucket) {
        bucket.push(normalized);
      } else {
        grouped.set(className, [normalized]);
      }
    }
    for (const [name, methods] of grouped.entries()) {
      testClasses.push({ name, methods });
    }
  }

  const allMethods = testClasses.flatMap((tc) => tc.methods);
  const failedMethods = allMethods.filter((method) => method.status === "failed");
  const passedCount = allMethods.filter((method) => method.status === "passed").length;
  const skippedCount = allMethods.filter((method) => method.status === "skipped").length;
  const summedDuration = allMethods.reduce((acc, item) => acc + (item.durationMs ?? 0), 0);

  const rawSummary = structured?.summary;
  const summary: SapUnitSummary =
    rawSummary && typeof rawSummary.total === "number"
      ? {
          total: Math.max(0, rawSummary.total),
          passed: Math.max(0, rawSummary.passed),
          failed: Math.max(0, rawSummary.failed),
          skipped: Math.max(0, rawSummary.skipped),
          durationMs:
            typeof rawSummary.durationMs === "number" && Number.isFinite(rawSummary.durationMs)
              ? Math.max(0, rawSummary.durationMs)
              : summedDuration,
        }
      : {
          total: allMethods.length,
          passed: passedCount,
          failed:
            failedMethods.length > 0
              ? failedMethods.length
              : Math.max(0, result?.failureCount ?? 0),
          skipped: skippedCount,
          durationMs: summedDuration,
        };

  const testsFound =
    result?.testsFound !== undefined && result.testsFound !== null
      ? result.testsFound
      : summary.total > 0 || allMethods.length > 0;

  return {
    summary,
    testClasses,
    allMethods,
    failedMethods,
    testsFound,
    warning: structured?.warning?.trim() ? structured.warning.trim() : null,
    message: structured?.message?.trim() ? structured.message.trim() : null,
    details: (structured?.details ?? []).map((item) => item.trim()).filter(Boolean),
  };
}

export function normalizedMethodToLegacyTest(method: NormalizedAbapUnitMethod): AbapUnitTest {
  if (method.rawTest) return method.rawTest;
  const hasExpectedActual = method.expected !== undefined || method.actual !== undefined;
  const assertions: AbapUnitAssertion[] =
    method.assertions.length > 0
      ? [...method.assertions]
      : hasExpectedActual
        ? [
            {
              kind: "ASSERT",
              message: `Expected: ${method.expected ?? ""}, Actual: ${method.actual ?? ""}`,
              expected: method.expected,
              actual: method.actual,
              ...(method.line !== undefined ? { line: method.line } : {}),
            },
          ]
        : [];
  return {
    name: method.className ? `${method.className}=>${method.name}` : method.name,
    status: method.status.toUpperCase(),
    className: method.className,
    method: method.name,
    ...(method.message || method.detail ? { message: method.message ?? method.detail } : {}),
    ...(method.line !== undefined ? { line: method.line } : {}),
    ...(assertions.length > 0 ? { assertions } : {}),
  };
}

export function summarizeUnitClass(cls: NormalizedAbapUnitClass): {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly durationMs: number;
} {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let durationMs = 0;
  for (const method of cls.methods) {
    if (method.status === "failed") failed += 1;
    else if (method.status === "skipped") skipped += 1;
    else passed += 1;
    durationMs += method.durationMs ?? 0;
  }
  return { total: cls.methods.length, passed, failed, skipped, durationMs };
}

export function filterUnitClasses(
  testClasses: readonly NormalizedAbapUnitClass[],
  filter: AbapUnitFilterMode,
): readonly NormalizedAbapUnitClass[] {
  if (filter === "all") return testClasses;
  return testClasses
    .map((cls) => ({
      name: cls.name,
      methods: cls.methods.filter((method) =>
        filter === "failed" ? method.status === "failed" : method.status === "passed",
      ),
    }))
    .filter((cls) => cls.methods.length > 0);
}

export function buildUnitFixActionEvent(input: {
  readonly objectType: string;
  readonly objectName: string;
  readonly failedMethods: readonly NormalizedAbapUnitMethod[];
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "unit_fix" }> {
  const normalizedType = objectTypeCode(input.objectType || "CLAS");
  const normalizedName = input.objectName.trim().toUpperCase();
  const legacyTests = input.failedMethods.map(normalizedMethodToLegacyTest);
  return {
    kind: "unit_fix",
    explicit: true,
    objectType: normalizedType,
    objectName: normalizedName,
    ...(input.environment ? { environment: input.environment } : {}),
    failedTests: legacyTests,
    markdown: formatFailedUnitTestsChatMessage(normalizedType, normalizedName, legacyTests),
  };
}

export function buildCreateUnitTestsActionEvent(input: {
  readonly objectType: string;
  readonly objectName: string;
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "custom" }> {
  const normalizedType = objectTypeCode(input.objectType || "CLAS");
  const normalizedName = input.objectName.trim().toUpperCase();
  const targetLabel = normalizedName ? `${normalizedType} ${normalizedName}` : normalizedType;
  return {
    kind: "custom",
    explicit: true,
    title: "Создать тесты ABAP Unit",
    ...(input.environment ? { environment: input.environment } : {}),
    markdown: `Создай тесты ABAP Unit для ${targetLabel} в локальных тест-классах (testclasses), проверь синтаксис и запусти прогон.`,
  };
}

export type SapUnitRpcObjectType = "CLASS" | "REPORT" | "FUNCTION_GROUP";

/**
 * Mirrors takt-core `NormalizeUnitTestType` (`object_types.go`).
 * Returns `null` for object types that do not support ABAP Unit execution.
 */
export function unitObjectRpcType(objectType: string): SapUnitRpcObjectType | null {
  const upper = objectType.trim().toUpperCase();
  if (upper === "CLAS" || upper === "CLASS") return "CLASS";
  if (upper === "PROG" || upper === "PROGRAM" || upper === "REPORT") return "REPORT";
  if (upper === "FUGR" || upper === "FGRP" || upper === "FUNCTION_GROUP") return "FUNCTION_GROUP";
  return null;
}

export function isUnitTestableObjectType(objectType: string): boolean {
  return unitObjectRpcType(objectType) !== null;
}

export function formatCleanRunBannerText(passedTests: number): string {
  return `Замечаний ATC не найдено, все ${pluralizeUnitTests(passedTests)} ABAP Unit пройдены`;
}
