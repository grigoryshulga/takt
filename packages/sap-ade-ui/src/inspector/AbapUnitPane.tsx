import {
  ArrowUpRightIcon,
  BugIcon,
  CheckIcon,
  CircleIcon,
  CopyIcon,
  DownloadIcon,
  LoaderCircleIcon,
  MessageSquareShareIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  extractUnitTestLine,
  extractUnitTestMethod,
  formatFailedUnitTestsChatMessage,
} from "../core/chatBridge";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapUnitRunResult,
  SapUnitSummary,
  SapUnitTestClass,
  SapUnitTestMethod,
  SapUnitTestStatus,
} from "../core/sapRpcTypes";
import {
  assertionPair,
  objectTypeCode,
  unitVerdict,
  type AbapUnitAssertion,
  type AbapUnitResult,
  type AbapUnitTest,
  type InspectorViewDocument,
  type UnitVerdict,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapSelect } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";
import { copyToClipboard, downloadTextFile } from "../core/ui/fileActions";
import { useAsyncAction } from "../core/ui/useAsyncAction";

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

export interface AbapUnitPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly onSendToChat?: ((text: string) => void | Promise<unknown>) | undefined;
  readonly onOpenSource?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
  readonly onCheckSt22?: (() => void) | undefined;
  readonly openingSource?: boolean | undefined;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось запустить ABAP Unit.";
}

function unitType(objectType: string): string {
  const value = objectType.toUpperCase();
  if (value === "CLAS" || value === "CLASS" || value === "INTF") return "CLASS";
  if (value === "PROG") return "REPORT";
  return value;
}

const verdictVariants = {
  quiet: "outline",
  pass: "success",
  fail: "error",
  warn: "warning",
} as const;

function normalizeStatus(raw: string | undefined | null): SapUnitTestStatus {
  const upper = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (upper === "FAILED" || upper === "ERROR" || upper === "FAIL") return "failed";
  if (upper === "SKIPPED" || upper === "IGNORED" || upper === "SKIP") return "skipped";
  return "passed";
}

export function isFailedUnitTest(test: AbapUnitTest): boolean {
  return normalizeStatus(test.status) === "failed";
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
  const status = normalizeStatus(method.status);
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
  const status = normalizeStatus(test.status);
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

function methodPlainText(method: NormalizedAbapUnitMethod): string {
  const lines: string[] = [
    `${method.className}=>${method.name}: ${method.status.toUpperCase()}${
      method.durationMs !== undefined ? ` (${formatUnitDurationMs(method.durationMs)})` : ""
    }`,
  ];
  if (method.message) lines.push(`  ${method.message}`);
  if (method.detail && method.detail !== method.message) lines.push(`  ${method.detail}`);
  if (method.expected !== undefined || method.actual !== undefined) {
    lines.push(`  Expected: ${method.expected ?? ""} · Actual: ${method.actual ?? ""}`);
  }
  if (method.line !== undefined) {
    const locObj = method.objectName ? `${method.objectName} · ` : "";
    lines.push(`  ${locObj}L${method.line}`);
  }
  return lines.join("\n");
}

function buildOpenSourceTarget(
  method: NormalizedAbapUnitMethod,
  fallbackObjectType: string,
  fallbackObjectName: string,
): AbapUnitOpenSourceTarget {
  const resolvedMethod = method.rawTest ? extractUnitTestMethod(method.rawTest) : method.name;
  const resolvedObjectType = method.objectType ?? fallbackObjectType;
  const resolvedObjectName = method.objectName ?? fallbackObjectName;
  return {
    ...(resolvedMethod ? { method: resolvedMethod } : {}),
    ...(method.line !== undefined ? { line: method.line } : {}),
    ...(resolvedObjectType ? { objectType: resolvedObjectType } : {}),
    ...(resolvedObjectName ? { objectName: resolvedObjectName } : {}),
  };
}

async function runUnit(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  objectType: string,
  objectName: string,
  mode: string,
  signal: AbortSignal,
): Promise<SapUnitRunResult | null> {
  const requestOptions = {
    signal,
    timeoutMs: 120_000,
    caller: {
      surface: "editor" as const,
      contributionId: "sap-inspect" as const,
      workspaceId,
    },
  };
  const runMode = mode === "S" || mode === "D" || mode === "C" ? mode : "A";
  if (viewId) {
    return client.request(
      "sap.view.unitRun",
      { viewId, type: unitType(objectType), name: objectName, runMode },
      requestOptions,
    );
  }
  return client.request(
    "sap.unit.run",
    { workspaceId, type: unitType(objectType), name: objectName, runMode },
    requestOptions,
  );
}

export function AbapUnitPane({
  workspaceId,
  client,
  document,
  reloadToken,
  onSendToChat,
  onOpenSource,
  onCheckSt22,
  openingSource = false,
}: AbapUnitPaneProps) {
  const [mode, setMode] = useState<string>(document.runMode ?? "A");
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <AbapUnitBody
      client={client}
      document={document}
      key={`${workspaceId}:${objectType}:${objectName}:${reloadToken}:${nonce}:${mode}`}
      mode={mode}
      onCheckSt22={onCheckSt22}
      onModeChange={(value) => {
        setMode(value);
        setNonce((current) => current + 1);
      }}
      onOpenSource={onOpenSource}
      onRetry={() => setNonce((value) => value + 1)}
      onSendToChat={onSendToChat}
      openingSource={openingSource}
      skipInitialFetch={document.unit !== undefined && reloadToken === 0 && nonce === 0}
      workspaceId={workspaceId}
    />
  );
}

interface AbapUnitBodyProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly mode: string;
  readonly onModeChange: (mode: string) => void;
  readonly onRetry: () => void;
  readonly onSendToChat?: ((text: string) => void | Promise<unknown>) | undefined;
  readonly onOpenSource?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
  readonly onCheckSt22?: (() => void) | undefined;
  readonly openingSource?: boolean | undefined;
  readonly skipInitialFetch: boolean;
}

function AbapUnitBody({
  workspaceId,
  client,
  document,
  mode,
  onModeChange,
  onRetry,
  onSendToChat,
  onOpenSource,
  onCheckSt22,
  openingSource = false,
  skipInitialFetch,
}: AbapUnitBodyProps) {
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const [unit, setUnit] = useState<SapUnitRunResult | null>(
    (document.unit as SapUnitRunResult | undefined) ?? null,
  );
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [expandedOverrides, setExpandedOverrides] = useState<Readonly<Record<string, boolean>>>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the SAP ABAP Unit runner for the inspected object from the RPC service
  useEffect(() => {
    if (skipInitialFetch) return;
    const controller = new AbortController();
    void runUnit(
      client,
      workspaceId,
      document.viewId,
      objectType,
      objectName,
      mode,
      controller.signal,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setUnit(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause));
        setPending(false);
      });
    return () => controller.abort();
  }, [client, workspaceId, document.viewId, objectType, objectName, mode, skipInitialFetch]);

  const normalized = normalizeAbapUnitResult(unit, { objectType, objectName });
  const { summary, allMethods, failedMethods } = normalized;

  const verdict: UnitVerdict = unitVerdict(
    unit
      ? {
          testsFound: normalized.testsFound,
          passed: unit.passed ?? (normalized.testsFound ? summary.failed === 0 : null),
          failureCount: summary.failed,
        }
      : null,
  );

  const needle = filter.trim().toLocaleLowerCase();
  const visibleClasses = normalized.testClasses
    .map((tc) => ({
      name: tc.name,
      totalCount: tc.methods.length,
      methods: tc.methods.filter((method) => {
        if (onlyFailed && method.status !== "failed") return false;
        if (!needle) return true;
        return `${tc.name} ${method.name} ${method.message ?? ""} ${method.detail ?? ""} ${method.status}`
          .toLocaleLowerCase()
          .includes(needle);
      }),
    }))
    .filter((tc) => tc.methods.length > 0);

  const isMethodExpanded = (method: NormalizedAbapUnitMethod): boolean => {
    const override = expandedOverrides[method.key];
    if (override !== undefined) return override;
    return method.status === "failed";
  };

  const toggleMethodExpanded = (method: NormalizedAbapUnitMethod) => {
    const current = isMethodExpanded(method);
    setExpandedOverrides((prev) => ({ ...prev, [method.key]: !current }));
  };

  const exportTextAction = useAsyncAction(async () => {
    const text = [
      `ABAP Unit ${objectName}`,
      verdict.text,
      `${summary.passed} passed · ${summary.failed} failed${summary.skipped > 0 ? ` · ${summary.skipped} skipped` : ""}`,
      "",
      ...allMethods.map(methodPlainText),
    ].join("\n");
    downloadTextFile({ filename: `${objectName}-abap-unit.txt`, text });
  });

  const copyForAgentAction = useAsyncAction(
    async () => {
      const ok = await copyToClipboard(
        [`ABAP Unit ${objectName}: ${verdict.text}`, ...allMethods.map(methodPlainText)].join("\n"),
      );
      if (!ok) throw new Error("copy failed");
    },
    { resetDelayMs: 1800 },
  );

  const sendFailedToChatAction = useAsyncAction(
    async () => {
      if (!onSendToChat || failedMethods.length === 0) return;
      await onSendToChat(
        formatFailedUnitTestsChatMessage(
          objectType,
          objectName,
          failedMethods.map(normalizedMethodToLegacyTest),
        ),
      );
    },
    { resetDelayMs: 1800 },
  );

  const durationText = formatUnitDurationMs(summary.durationMs);
  const hasFailures = failedMethods.length > 0 || summary.failed > 0 || verdict.tone === "fail";
  const detailCounts = new Map<string, number>();
  const detailRows = normalized.details.map((line) => {
    const occurrence = detailCounts.get(line) ?? 0;
    detailCounts.set(line, occurrence + 1);
    return { key: `${line}:${occurrence}`, line };
  });

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-slot="sap-unit-pane">
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card/60 px-2.5 py-1.5"
        data-slot="sap-unit-toolbar"
      >
        <div
          className="flex min-w-0 flex-wrap items-center gap-2 font-mono text-2xs tabular-nums"
          data-slot="sap-unit-summary-counts"
        >
          {summary.total > 0 ? (
            <>
              <span className="font-semibold text-success-foreground">
                {`${summary.passed} passed`}
              </span>
              {summary.failed > 0 ? (
                <span className="font-semibold text-error-foreground">
                  {`${summary.failed} failed`}
                </span>
              ) : null}
              {summary.skipped > 0 ? (
                <span className="text-muted-foreground">{`${summary.skipped} skipped`}</span>
              ) : null}
              {durationText ? <span className="text-muted-foreground">{durationText}</span> : null}
            </>
          ) : (
            <SapBadge variant={verdictVariants[verdict.tone]}>{verdict.text}</SapBadge>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {allMethods.length > 0 ? (
            <div
              className="inline-flex items-center rounded-[var(--control-radius)] border border-border/70 bg-background p-0.5"
              data-slot="sap-unit-filter-toggle"
              role="group"
            >
              <button
                aria-pressed={!onlyFailed}
                className={cn(
                  "cursor-pointer rounded-[calc(var(--control-radius)-2px)] px-2 py-0.5 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  !onlyFailed
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                data-slot="sap-unit-filter-all"
                onClick={() => setOnlyFailed(false)}
                type="button"
              >
                Все
              </button>
              <button
                aria-pressed={onlyFailed}
                className={cn(
                  "cursor-pointer rounded-[calc(var(--control-radius)-2px)] px-2 py-0.5 font-medium text-2xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  onlyFailed
                    ? "bg-error-surface text-error-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                data-slot="sap-unit-only-failed"
                onClick={() => setOnlyFailed(true)}
                type="button"
              >
                {failedMethods.length > 0 ? `Упавшие (${failedMethods.length})` : "Упавшие"}
              </button>
            </div>
          ) : null}

          <SapSelect
            ariaLabel="Режим ABAP Unit"
            className="w-36"
            disabled={pending}
            onValueChange={onModeChange}
            options={abapUnitRunModes}
            size="compact"
            value={mode}
          />

          <SapButton
            data-slot="sap-unit-rerun"
            disabled={pending}
            onClick={onRetry}
            pending={pending}
            pendingLabel="Запускаем…"
            size="xs"
            variant="outline"
          >
            <RefreshCwIcon aria-hidden className="size-3" />
            Перезапустить
          </SapButton>
        </div>
      </div>

      {allMethods.length > 0 || hasFailures ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {allMethods.length > 0 ? (
            <SapSearchInput
              aria-label="Поиск по тестам ABAP Unit"
              className="h-7 min-w-[160px] flex-1 rounded-md text-xs sm:h-7"
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Поиск по тестам..."
              value={filter}
            />
          ) : (
            <span className="min-w-0 flex-1" />
          )}

          {onCheckSt22 && (hasFailures || Boolean(error)) ? (
            <SapButton
              data-slot="sap-unit-check-st22"
              onClick={onCheckSt22}
              size="xs"
              variant="outline"
            >
              <BugIcon aria-hidden className="size-3" />
              Проверить ST22
            </SapButton>
          ) : null}

          {onSendToChat && failedMethods.length > 0 ? (
            <SapButton
              actionStatus={sendFailedToChatAction.status}
              data-slot="sap-unit-send-chat"
              errorLabel="Ошибка"
              onClick={() => void sendFailedToChatAction.run()}
              pending={sendFailedToChatAction.pending}
              pendingLabel="Отправка…"
              size="xs"
              successLabel="Отправлено в чат"
              variant="outline"
            >
              <MessageSquareShareIcon aria-hidden className="size-3" />
              Отправить упавшие в чат
            </SapButton>
          ) : null}

          {allMethods.length > 0 ? (
            <>
              <SapButton
                actionStatus={copyForAgentAction.status}
                errorLabel="Ошибка"
                onClick={() => void copyForAgentAction.run()}
                pending={copyForAgentAction.pending}
                pendingLabel="Копируем…"
                size="xs"
                successLabel="Скопировано"
                variant="ghost"
              >
                <CopyIcon aria-hidden className="size-3" />
                Для агента
              </SapButton>
              <SapButton
                actionStatus={exportTextAction.status}
                onClick={() => void exportTextAction.run()}
                pending={exportTextAction.pending}
                pendingLabel="Экспорт…"
                size="xs"
                successLabel=".txt"
                variant="ghost"
              >
                <DownloadIcon aria-hidden className="size-3" />
                .txt
              </SapButton>
            </>
          ) : null}
        </div>
      ) : null}

      {pending ? (
        <div
          className="shrink-0 rounded-[var(--control-radius)] border border-border/60 bg-card/40 px-3 py-2"
          data-slot="sap-unit-progress"
        >
          <SapPhasedProgressBar
            label="Выполняются тесты ABAP Unit…"
            pct={35}
            phase="executing"
            rightLabel={`${objectType} ${objectName} · режим ${mode}`}
            state="running"
            steps={[]}
            tone="info"
            variant="detail"
          />
        </div>
      ) : null}

      <div className="relative flex min-h-[200px] min-w-0 flex-1 flex-col">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5",
            pending && "pointer-events-none select-none opacity-60",
          )}
        >
          {error ? (
            <SapAlert
              action={
                <SapButton
                  disabled={pending}
                  onClick={onRetry}
                  pending={pending}
                  pendingLabel="Запускаем…"
                  size="xs"
                  variant="outline"
                >
                  Перезапустить
                </SapButton>
              }
              size="compact"
              title="ABAP Unit не выполнен"
              tone="danger"
            >
              {error}
            </SapAlert>
          ) : null}

          {normalized.warning ? (
            <SapAlert size="compact" title="Предупреждение ABAP Unit" tone="warning">
              {normalized.warning}
            </SapAlert>
          ) : null}

          {!error && normalized.message && allMethods.length === 0 ? (
            <SapAlert
              size="compact"
              title={verdict.text}
              tone={verdict.tone === "fail" ? "danger" : "info"}
            >
              {normalized.message}
            </SapAlert>
          ) : null}

          {detailRows.length > 0 && allMethods.length === 0 ? (
            <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/50 p-2.5 font-mono text-2xs text-muted-foreground">
              {detailRows.map((row) => (
                <div key={row.key}>{row.line}</div>
              ))}
            </div>
          ) : null}

          {!pending &&
          !error &&
          allMethods.length === 0 &&
          !normalized.message &&
          !normalized.warning ? (
            <SapEmptyState compact title={verdict.text} />
          ) : null}

          {allMethods.length > 0 && visibleClasses.length === 0 ? (
            <p className="px-2 py-3 text-center text-muted-foreground text-xs">
              {onlyFailed ? "Упавших тестов нет." : "Нет совпадений с фильтром."}
            </p>
          ) : null}

          {visibleClasses.map((testClass) => (
            <section
              className="flex min-w-0 flex-col overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40"
              data-slot="sap-unit-test-class"
              key={testClass.name}
            >
              <div className="flex min-w-0 items-center justify-between gap-2 border-border/50 border-b bg-card/70 px-3 py-1.5">
                <span className="min-w-0 truncate font-mono font-semibold text-2xs text-foreground">
                  {testClass.name}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {pluralizeUnitTests(testClass.totalCount)}
                </span>
              </div>

              <div className="flex flex-col divide-y divide-border/40">
                {testClass.methods.map((method) => {
                  const isFailed = method.status === "failed";
                  const isSkipped = method.status === "skipped";
                  const hasDetails = Boolean(
                    method.message ||
                    method.detail ||
                    method.expected !== undefined ||
                    method.actual !== undefined ||
                    method.line !== undefined ||
                    method.assertions.length > 0,
                  );
                  const expanded = hasDetails && isMethodExpanded(method);
                  const methodDuration = formatUnitDurationMs(method.durationMs);
                  const jumpObjectName = method.objectName || objectName;
                  const jumpLabel =
                    jumpObjectName && method.line !== undefined
                      ? `${jumpObjectName} · L${method.line}`
                      : method.line !== undefined
                        ? `L${method.line}`
                        : jumpObjectName || "Открыть код";

                  return (
                    <div
                      className="flex min-w-0 flex-col"
                      data-slot="sap-unit-test-method"
                      data-status={method.status}
                      key={method.key}
                    >
                      <button
                        aria-expanded={hasDetails ? expanded : undefined}
                        className={cn(
                          "flex min-h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          expanded && isFailed && "bg-error-surface/35",
                        )}
                        onClick={() => {
                          if (hasDetails) {
                            toggleMethodExpanded(method);
                          } else if (onOpenSource) {
                            onOpenSource(buildOpenSourceTarget(method, objectType, objectName));
                          }
                        }}
                        type="button"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {isFailed ? (
                            <XIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-error-foreground"
                            />
                          ) : isSkipped ? (
                            <CircleIcon
                              aria-hidden
                              className="size-3 shrink-0 text-muted-foreground"
                            />
                          ) : (
                            <CheckIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-success-foreground"
                            />
                          )}
                          <span
                            className={cn(
                              "min-w-0 truncate font-mono text-xs",
                              isFailed
                                ? "font-medium text-error-foreground"
                                : isSkipped
                                  ? "text-muted-foreground"
                                  : "text-foreground",
                            )}
                          >
                            {method.name}
                          </span>
                        </div>

                        {methodDuration ? (
                          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                            {methodDuration}
                          </span>
                        ) : null}
                      </button>

                      {expanded ? (
                        <div className="px-3 pb-2.5">
                          <div
                            className={cn(
                              "flex min-w-0 flex-col gap-1.5 rounded-[var(--control-radius)] border px-3 py-2",
                              isFailed
                                ? "border-error/45 bg-error-surface"
                                : "border-border/60 bg-background/70",
                            )}
                            data-slot="sap-unit-method-detail"
                          >
                            {method.message ? (
                              <p
                                className={cn(
                                  "break-words font-mono text-2xs leading-relaxed",
                                  isFailed ? "text-error-foreground" : "text-foreground",
                                )}
                              >
                                {method.message}
                              </p>
                            ) : null}

                            {method.detail && method.detail !== method.message ? (
                              <p className="break-words font-mono text-2xs text-muted-foreground leading-relaxed">
                                {method.detail}
                              </p>
                            ) : null}

                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                              {method.expected !== undefined || method.actual !== undefined ? (
                                <div
                                  className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-2xs text-foreground tabular-nums"
                                  data-slot="sap-unit-expected-actual"
                                >
                                  <span className="text-muted-foreground">Expected:</span>
                                  <span className="break-all font-medium">
                                    {method.expected ?? ""}
                                  </span>
                                  <span aria-hidden className="text-muted-foreground/70">
                                    ·
                                  </span>
                                  <span className="text-muted-foreground">Actual:</span>
                                  <span className="break-all font-medium">
                                    {method.actual ?? ""}
                                  </span>
                                </div>
                              ) : (
                                <span />
                              )}

                              {onOpenSource ? (
                                <button
                                  aria-busy={openingSource || undefined}
                                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2 py-0.5 font-mono text-2xs text-foreground tabular-nums outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                                  data-slot="sap-unit-open-source"
                                  disabled={openingSource}
                                  onClick={() =>
                                    onOpenSource(
                                      buildOpenSourceTarget(method, objectType, objectName),
                                    )
                                  }
                                  type="button"
                                >
                                  <span>{jumpLabel}</span>
                                  {openingSource ? (
                                    <LoaderCircleIcon
                                      aria-hidden
                                      className="size-3 shrink-0 sap-spinner"
                                    />
                                  ) : (
                                    <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                                  )}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
