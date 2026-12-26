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
export type SapUnitRpcObjectType = "CLASS" | "REPORT" | "FUNCTION_GROUP";

export function normalizeAbapUnitStatus(raw: string | undefined | null): SapUnitTestStatus {
  const u = String(raw ?? "")
    .trim()
    .toUpperCase();
  return u === "FAILED" || u === "ERROR" || u === "FAIL"
    ? "failed"
    : u === "SKIPPED" || u === "IGNORED" || u === "SKIP"
      ? "skipped"
      : "passed";
}

export const isFailedUnitTest = (test: AbapUnitTest): boolean =>
  normalizeAbapUnitStatus(test.status) === "failed";

export function pluralizeUnitTests(count: number): string {
  const n = Math.abs(count);
  return `${count} ${n % 100 >= 11 && n % 100 <= 19 ? "тестов" : n % 10 === 1 ? "тест" : n % 10 >= 2 && n % 10 <= 4 ? "теста" : "тестов"}`;
}

const formatDur = (ms: number | undefined, sec: string, msec: string) =>
  ms === undefined || !Number.isFinite(ms) || ms < 0
    ? ""
    : ms >= 1000
      ? `${(ms / 1000).toFixed(2)} ${sec}`
      : `${Math.round(ms)} ${msec}`;
export const formatUnitDurationMs = (ms: number | undefined): string => formatDur(ms, "s", "ms");
export const formatUnitDurationRu = (ms: number | undefined): string => formatDur(ms, "с", "мс");

function parseLine(text?: string): number | undefined {
  const m = text
    ? (/(?:line|строка)\s*[:=#]?\s*(\d{1,6})/i.exec(text) ?? /:(\d{1,6})(?:\b|$)/.exec(text))
    : null;
  const n = m?.[1] ? Number.parseInt(m[1], 10) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function extractPair(
  m: Pick<SapUnitTestMethod, "expected" | "actual" | "message" | "detail">,
  assertions?: readonly AbapUnitAssertion[],
) {
  if (m.expected !== undefined || m.actual !== undefined) {
    return {
      ...(m.expected !== undefined ? { expected: String(m.expected) } : {}),
      ...(m.actual !== undefined ? { actual: String(m.actual) } : {}),
    };
  }
  for (const t of [m.message, m.detail]) {
    const p = assertionPair(t);
    if (p) return { expected: p.expected, actual: p.received };
  }
  for (const a of assertions ?? []) {
    const p = assertionPair(a.message);
    if (p) return { expected: p.expected, actual: p.received };
    if (a.expected !== undefined || a.actual !== undefined)
      return { expected: String(a.expected ?? ""), actual: String(a.actual ?? "") };
  }
  return {};
}

export function normalizeAbapUnitResult(
  result: SapUnitRunResult | AbapUnitResult | null | undefined,
  options?: { readonly objectType?: string | undefined; readonly objectName?: string | undefined },
): NormalizedAbapUnitResult {
  const s = result as SapUnitRunResult | null | undefined;
  const fbType = options?.objectType ?? s?.type;
  const fbName = options?.objectName ?? s?.name;
  const fbClass = fbName?.trim() ? fbName.trim().toUpperCase() : "ABAP_UNIT";
  const testClasses: NormalizedAbapUnitClass[] = [];
  const counts = new Map<string, number>();
  const nextOcc = (k: string) => {
    const c = counts.get(k) ?? 0;
    counts.set(k, c + 1);
    return c;
  };

  if (Array.isArray(s?.testClasses) && s.testClasses.length) {
    for (const tc of s.testClasses as readonly SapUnitTestClass[]) {
      const cls = tc.name?.trim() || fbClass;
      const methods: NormalizedAbapUnitMethod[] = (tc.methods ?? []).map((m) => {
        const line =
          typeof m.line === "number" && Number.isFinite(m.line) && m.line > 0
            ? m.line
            : (parseLine(m.message) ?? parseLine(m.detail));
        const oType = m.objectType?.trim()
          ? objectTypeCode(m.objectType)
          : fbType
            ? objectTypeCode(fbType)
            : undefined;
        const oName =
          m.objectName?.trim()?.toUpperCase() || fbName?.trim()?.toUpperCase() || undefined;
        return {
          key: `${cls}:${m.name}:${nextOcc(`${cls}:${m.name}`)}`,
          className: cls,
          name: m.name,
          status: normalizeAbapUnitStatus(m.status),
          ...(typeof m.durationMs === "number" && Number.isFinite(m.durationMs)
            ? { durationMs: m.durationMs }
            : {}),
          ...(m.message?.trim() ? { message: m.message.trim() } : {}),
          ...(m.detail?.trim() ? { detail: m.detail.trim() } : {}),
          ...extractPair(m),
          ...(oType ? { objectType: oType } : {}),
          ...(oName ? { objectName: oName } : {}),
          ...(line !== undefined ? { line } : {}),
          assertions: [],
        };
      });
      if (methods.length) testClasses.push({ name: cls, methods });
    }
  } else if (Array.isArray(result?.tests) && result.tests.length) {
    const grouped = new Map<string, NormalizedAbapUnitMethod[]>();
    for (const t of result.tests) {
      const raw = t.name.trim();
      const arrow = raw.indexOf("=>");
      const cls = t.className?.trim() || (arrow > 0 ? raw.slice(0, arrow).trim() : fbClass);
      const mName =
        t.className?.trim() && raw.toUpperCase().startsWith(`${cls.toUpperCase()}=>`)
          ? raw.slice(cls.length + 2).trim() || raw
          : arrow > 0
            ? raw.slice(arrow + 2).trim()
            : raw;
      const assertions = t.assertions ?? [];
      const line = extractUnitTestLine(t);
      const firstMsg = assertions
        .find((a: { message?: string }) => a.message?.trim())
        ?.message?.trim();
      const detail = firstMsg && firstMsg !== t.message?.trim() ? firstMsg : undefined;
      const norm: NormalizedAbapUnitMethod = {
        key: `${cls}:${mName}:${nextOcc(`${cls}:${mName}`)}`,
        className: cls,
        name: mName,
        status: normalizeAbapUnitStatus(t.status),
        ...(t.message?.trim() ? { message: t.message.trim() } : {}),
        ...(detail ? { detail } : {}),
        ...extractPair({ message: t.message }, assertions),
        ...(fbType ? { objectType: objectTypeCode(fbType) } : {}),
        ...(fbName?.trim() ? { objectName: fbName.trim().toUpperCase() } : {}),
        ...(line !== undefined ? { line } : {}),
        assertions,
        rawTest: t,
      };
      const list = grouped.get(cls) ?? [];
      list.push(norm);
      grouped.set(cls, list);
    }
    for (const [name, methods] of grouped) testClasses.push({ name, methods });
  }

  const allMethods = testClasses.flatMap((c) => c.methods);
  const failedMethods = allMethods.filter((m) => m.status === "failed");
  const passed = allMethods.filter((m) => m.status === "passed").length;
  const skipped = allMethods.filter((m) => m.status === "skipped").length;
  const durationMs = allMethods.reduce((a, m) => a + (m.durationMs ?? 0), 0);
  const rs = s?.summary;
  const summary: SapUnitSummary =
    rs && typeof rs.total === "number"
      ? {
          total: Math.max(0, rs.total),
          passed: Math.max(0, rs.passed),
          failed: Math.max(0, rs.failed),
          skipped: Math.max(0, rs.skipped),
          durationMs:
            typeof rs.durationMs === "number" && Number.isFinite(rs.durationMs)
              ? Math.max(0, rs.durationMs)
              : durationMs,
        }
      : {
          total: allMethods.length,
          passed,
          failed: failedMethods.length || Math.max(0, result?.failureCount ?? 0),
          skipped,
          durationMs,
        };

  return {
    summary,
    testClasses,
    allMethods,
    failedMethods,
    testsFound: result?.testsFound ?? (summary.total > 0 || allMethods.length > 0),
    warning: s?.warning?.trim() || null,
    message: s?.message?.trim() || null,
    details: (s?.details ?? []).map((d) => d.trim()).filter(Boolean),
  };
}

export function normalizedMethodToLegacyTest(m: NormalizedAbapUnitMethod): AbapUnitTest {
  if (m.rawTest) return m.rawTest;
  const assertions: AbapUnitAssertion[] = m.assertions.length
    ? [...m.assertions]
    : m.expected !== undefined || m.actual !== undefined
      ? [
          {
            kind: "ASSERT",
            message: `Expected: ${m.expected ?? ""}, Actual: ${m.actual ?? ""}`,
            expected: m.expected,
            actual: m.actual,
            ...(m.line !== undefined ? { line: m.line } : {}),
          },
        ]
      : [];
  return {
    name: m.className ? `${m.className}=>${m.name}` : m.name,
    status: m.status.toUpperCase(),
    className: m.className,
    method: m.name,
    ...(m.message || m.detail ? { message: m.message ?? m.detail } : {}),
    ...(m.line !== undefined ? { line: m.line } : {}),
    ...(assertions.length ? { assertions } : {}),
  };
}

export function summarizeUnitClass(cls: NormalizedAbapUnitClass) {
  const failed = cls.methods.filter((m) => m.status === "failed").length;
  const skipped = cls.methods.filter((m) => m.status === "skipped").length;
  return {
    total: cls.methods.length,
    passed: cls.methods.length - failed - skipped,
    failed,
    skipped,
    durationMs: cls.methods.reduce((a, m) => a + (m.durationMs ?? 0), 0),
  };
}

export const filterUnitClasses = (
  testClasses: readonly NormalizedAbapUnitClass[],
  filter: AbapUnitFilterMode,
): readonly NormalizedAbapUnitClass[] =>
  filter === "all"
    ? testClasses
    : testClasses
        .map((c) => ({ name: c.name, methods: c.methods.filter((m) => m.status === filter) }))
        .filter((c) => c.methods.length > 0);

export function buildUnitFixActionEvent(i: {
  readonly objectType: string;
  readonly objectName: string;
  readonly failedMethods: readonly NormalizedAbapUnitMethod[];
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "unit_fix" }> {
  const objectType = objectTypeCode(i.objectType || "CLAS");
  const objectName = i.objectName.trim().toUpperCase();
  const failedTests = i.failedMethods.map(normalizedMethodToLegacyTest);
  return {
    kind: "unit_fix",
    explicit: true,
    objectType,
    objectName,
    ...(i.environment ? { environment: i.environment } : {}),
    failedTests,
    markdown: formatFailedUnitTestsChatMessage(objectType, objectName, failedTests),
  };
}

export function buildCreateUnitTestsActionEvent(i: {
  readonly objectType: string;
  readonly objectName: string;
  readonly environment?: SapLandscapeEnv | undefined;
}): Extract<SapAgentActionEvent, { readonly kind: "custom" }> {
  const objectType = objectTypeCode(i.objectType || "CLAS");
  const objectName = i.objectName.trim().toUpperCase();
  return {
    kind: "custom",
    explicit: true,
    title: "Создать тесты ABAP Unit",
    ...(i.environment ? { environment: i.environment } : {}),
    markdown: `Создай тесты ABAP Unit для ${objectName ? `${objectType} ${objectName}` : objectType} в локальных тест-классах (testclasses), проверь синтаксис и запусти прогон.`,
  };
}

export function unitObjectRpcType(objectType: string): SapUnitRpcObjectType | null {
  const u = objectType.trim().toUpperCase();
  return u === "CLAS" || u === "CLASS"
    ? "CLASS"
    : u === "PROG" || u === "PROGRAM" || u === "REPORT"
      ? "REPORT"
      : u === "FUGR" || u === "FGRP" || u === "FUNCTION_GROUP"
        ? "FUNCTION_GROUP"
        : null;
}

export const isUnitTestableObjectType = (objectType: string): boolean =>
  unitObjectRpcType(objectType) !== null;
export const formatCleanRunBannerText = (passedTests: number): string =>
  `Замечаний ATC не найдено, все ${pluralizeUnitTests(passedTests)} ABAP Unit пройдены`;
