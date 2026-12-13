// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  BugIcon,
  CheckIcon,
  ExternalLinkIcon,
  FilterIcon,
  MessageSquareShareIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  extractUnitTestLine,
  extractUnitTestMethod,
  formatFailedUnitTestsChatMessage,
} from "../core/chatBridge";
import type { SapApiClient } from "../core/sapApiClient";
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
import { SapCardProgressOverlay } from "../core/ui/SapCardProgressOverlay";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";
import { copyToClipboard, downloadTextFile } from "../core/ui/fileActions";

export const abapUnitRunModes = [
  { value: "A", label: "Все тесты (A)" },
  { value: "S", label: "Короткие (S)" },
  { value: "D", label: "С опасными (D)" },
  { value: "C", label: "С критическими (C)" },
] as const;

export interface AbapUnitOpenSourceTarget {
  readonly method?: string | undefined;
  readonly line?: number | undefined;
}

export interface AbapUnitPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly onSendToChat?: ((text: string) => void) | undefined;
  readonly onOpenSource?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
  readonly onCheckSt22?: (() => void) | undefined;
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

function testStatus(test: AbapUnitTest): string {
  return String(test.status ?? "").toUpperCase();
}

export function isFailedUnitTest(test: AbapUnitTest): boolean {
  const status = testStatus(test);
  return status === "FAILED" || status === "ERROR";
}

function testText(test: AbapUnitTest): string {
  const assertions = (test.assertions ?? []).map((assertion) => {
    const pair = assertionPair(assertion.message);
    if (pair) return `  Ожидалось: ${pair.expected}; Получено: ${pair.received}`;
    return `  ${assertion.kind ?? "Проверка"}: ${assertion.message ?? ""}`;
  });
  return [
    `${test.name}: ${testStatus(test)}`,
    ...(test.message ? [`  ${test.message}`] : []),
    ...assertions,
  ].join("\n");
}

async function runUnit(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  objectType: string,
  objectName: string,
  mode: string,
  signal: AbortSignal,
): Promise<AbapUnitResult | null> {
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
  readonly onSendToChat?: ((text: string) => void) | undefined;
  readonly onOpenSource?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
  readonly onCheckSt22?: (() => void) | undefined;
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
  skipInitialFetch,
}: AbapUnitBodyProps) {
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const [unit, setUnit] = useState<AbapUnitResult | null>(document.unit ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copied, setCopied] = useState(false);
  const [sentFailedToChat, setSentFailedToChat] = useState(false);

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

  const verdict: UnitVerdict = unitVerdict(
    unit
      ? {
          testsFound: unit.testsFound ?? null,
          passed: unit.passed ?? null,
          failureCount: unit.failureCount ?? null,
        }
      : null,
  );
  const tests = unit?.tests ?? [];
  const failedTests = tests.filter(isFailedUnitTest);
  const needle = filter.trim().toLocaleLowerCase();
  const visible = tests.filter((test) => {
    if (onlyFailed && !isFailedUnitTest(test)) return false;
    if (!needle) return true;
    return `${test.name} ${test.message ?? ""} ${testStatus(test)}`
      .toLocaleLowerCase()
      .includes(needle);
  });
  const selected = visible[selectedIndex] ?? visible[0];
  const selectedLine = selected ? extractUnitTestLine(selected) : undefined;
  const selectedMethod = selected ? extractUnitTestMethod(selected) : undefined;
  const testKeys = new Map<string, number>();
  const assertionKeys = new Map<string, number>();

  const exportText = () => {
    const text = [`ABAP Unit ${objectName}`, verdict.text, "", ...tests.map(testText)].join("\n");
    downloadTextFile({ filename: `${objectName}-abap-unit.txt`, text });
  };

  const copyForAgent = async () => {
    const ok = await copyToClipboard(
      [`ABAP Unit ${objectName}: ${verdict.text}`, ...tests.map(testText)].join("\n"),
    );
    setCopied(ok);
  };

  const sendFailedToChat = () => {
    if (!onSendToChat || failedTests.length === 0) return;
    onSendToChat(formatFailedUnitTestsChatMessage(objectType, objectName, failedTests));
    setSentFailedToChat(true);
    setTimeout(() => setSentFailedToChat(false), 1800);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <SapBadge variant={verdictVariants[verdict.tone]}>{verdict.text}</SapBadge>
        <SapSelect
          ariaLabel="Режим ABAP Unit"
          className="w-44"
          onValueChange={onModeChange}
          options={abapUnitRunModes}
          value={mode}
        />
        <span className="min-w-0 flex-1" />
        {onCheckSt22 && (failedTests.length > 0 || Boolean(error) || verdict.tone === "fail") ? (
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
        {onSendToChat && failedTests.length > 0 ? (
          <SapButton onClick={sendFailedToChat} size="xs" variant="outline">
            {sentFailedToChat ? (
              <>
                <CheckIcon aria-hidden className="size-3" />
                Отправлено в чат
              </>
            ) : (
              <>
                <MessageSquareShareIcon aria-hidden className="size-3" />
                Отправить упавшие в чат
              </>
            )}
          </SapButton>
        ) : null}
        <SapButton onClick={() => void copyForAgent()} size="xs" variant="ghost">
          {copied ? "Скопировано" : "Для агента"}
        </SapButton>
        <SapButton onClick={exportText} size="xs" variant="ghost">
          Экспорт .txt
        </SapButton>
        <SapButton
          disabled={pending}
          loading={pending}
          onClick={onRetry}
          size="xs"
          variant="default"
        >
          Повторить
        </SapButton>
      </div>

      <div className="relative flex min-h-[200px] min-w-0 flex-1 flex-col">
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col gap-2",
            pending && "pointer-events-none select-none opacity-45",
          )}
        >
          {error ? (
            <SapAlert
              action={
                <SapButton disabled={pending} onClick={onRetry} size="xs" variant="outline">
                  Повторить
                </SapButton>
              }
              title="ABAP Unit не выполнен"
              tone="danger"
            >
              {error}
            </SapAlert>
          ) : null}

          {!pending && !error && tests.length === 0 ? (
            <SapEmptyState compact title={verdict.text} />
          ) : null}

          {tests.length > 0 ? (
            <div className="flex min-h-0 min-w-0 flex-1 gap-2.5">
              <div className="flex min-h-0 w-[38%] min-w-0 flex-col gap-1.5 border-border/50 border-r pr-2.5">
                <div className="flex min-w-0 items-center gap-1">
                  <SapSearchInput
                    aria-label="Фильтр результатов ABAP Unit"
                    className="h-7 min-w-0 flex-1 rounded-md text-xs sm:h-7"
                    onChange={(event) => {
                      setFilter(event.currentTarget.value);
                      setSelectedIndex(0);
                    }}
                    placeholder="Фильтр результатов"
                    value={filter}
                  />
                  <button
                    aria-pressed={onlyFailed}
                    className={cn(
                      "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      onlyFailed
                        ? "border-error/45 bg-error-surface text-error-foreground"
                        : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                    data-slot="sap-unit-only-failed"
                    onClick={() => {
                      setOnlyFailed((current) => !current);
                      setSelectedIndex(0);
                    }}
                    type="button"
                  >
                    <FilterIcon aria-hidden className="size-3 shrink-0" />
                    <span>
                      {failedTests.length > 0
                        ? `Только упавшие (${failedTests.length})`
                        : "Только упавшие"}
                    </span>
                  </button>
                </div>
                <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    {visible.map((test) => {
                      const active = selected !== undefined && selected.name === test.name;
                      const baseKey = `${test.name}:${testStatus(test)}`;
                      const occurrence = testKeys.get(baseKey) ?? 0;
                      testKeys.set(baseKey, occurrence + 1);
                      const line = extractUnitTestLine(test);
                      return (
                        <button
                          className={[
                            "flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                          ].join(" ")}
                          key={`${baseKey}:${occurrence}`}
                          onClick={() => setSelectedIndex(visible.indexOf(test))}
                          type="button"
                        >
                          <span
                            aria-hidden
                            className={[
                              "size-1.5 shrink-0 rounded-full",
                              isFailedUnitTest(test)
                                ? "bg-error"
                                : testStatus(test) === "PASSED"
                                  ? "bg-success"
                                  : "bg-muted-foreground",
                            ].join(" ")}
                          />
                          <span className="min-w-0 flex-1 truncate font-mono text-xs">
                            {test.name}
                          </span>
                          {line ? (
                            <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                              :{line}
                            </span>
                          ) : null}
                          <span className="shrink-0 font-mono text-muted-foreground text-2xs">
                            {testStatus(test) || "-"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {visible.length === 0 ? (
                    <p className="px-2 py-2 text-muted-foreground text-xs">
                      {onlyFailed ? "Упавших тестов нет." : "Нет совпадений с фильтром."}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto scrollbar-gutter-both pr-0.5">
                {selected ? (
                  <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 truncate font-mono font-semibold text-xs">
                        {selected.name}
                      </span>
                      {isFailedUnitTest(selected) ? (
                        <SapBadge size="sm" variant="error">
                          {testStatus(selected)}
                        </SapBadge>
                      ) : null}
                      {onOpenSource ? (
                        <SapButton
                          className="ml-auto"
                          data-slot="sap-unit-open-source"
                          onClick={() =>
                            onOpenSource({
                              ...(selectedMethod ? { method: selectedMethod } : {}),
                              ...(selectedLine !== undefined ? { line: selectedLine } : {}),
                            })
                          }
                          size="xs"
                          variant="outline"
                        >
                          <ExternalLinkIcon aria-hidden className="size-3" />
                          {selectedLine !== undefined
                            ? `Перейти к строке :${selectedLine}`
                            : "Перейти к коду"}
                        </SapButton>
                      ) : null}
                    </div>
                    {selected.message ? <p className="text-xs">{selected.message}</p> : null}
                    {(selected.assertions ?? []).map((assertion) => {
                      const baseKey = `${assertion.kind ?? "assertion"}:${assertion.message ?? ""}:${String(assertion.expected ?? "")}`;
                      const occurrence = assertionKeys.get(baseKey) ?? 0;
                      assertionKeys.set(baseKey, occurrence + 1);
                      const assertionLine = assertion.lineNumber ?? assertion.line;
                      return (
                        <AssertionCard
                          assertion={assertion}
                          key={`${baseKey}:${occurrence}`}
                          onOpenLine={
                            onOpenSource && assertionLine !== undefined && assertionLine > 0
                              ? () =>
                                  onOpenSource({
                                    ...(selectedMethod ? { method: selectedMethod } : {}),
                                    line: assertionLine,
                                  })
                              : undefined
                          }
                        />
                      );
                    })}
                    {(selected.assertions ?? []).length === 0 ? (
                      <p className="text-muted-foreground text-xs">Проверок в тесте нет.</p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-muted-foreground text-xs">Выберите результат теста.</p>
                )}
              </div>
            </div>
          ) : null}
        </div>
        {pending ? (
          <SapCardProgressOverlay
            monoSubtitle
            status="Выполнение модульных тестов..."
            subtitle={`${objectType} ${objectName} · режим ${mode}`}
            title="Запуск ABAP Unit..."
          />
        ) : null}
      </div>
    </div>
  );
}

interface AssertionCardProps {
  readonly assertion: AbapUnitAssertion;
  readonly onOpenLine?: (() => void) | undefined;
}

function AssertionCard({ assertion, onOpenLine }: AssertionCardProps) {
  const assertionLine = assertion.lineNumber ?? assertion.line;
  const textPair = assertionPair(assertion.message);
  const pair =
    textPair ??
    (assertion.expected !== undefined || assertion.actual !== undefined
      ? {
          expected: String(assertion.expected ?? ""),
          received: String(assertion.actual ?? ""),
        }
      : null);
  if (pair) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="grid min-w-0 grid-cols-2 gap-2">
          <div className="min-w-0 rounded-[var(--control-radius)] border border-success/32 bg-success/8 p-2.5 dark:bg-success/16">
            <div className="font-medium text-2xs text-success-foreground">Ожидалось</div>
            <div className="mt-1 break-words font-mono text-2xs tabular-nums">{pair.expected}</div>
          </div>
          <div className="min-w-0 rounded-[var(--control-radius)] border border-error/32 bg-error-surface p-2.5">
            <div className="font-medium text-2xs text-error-foreground">Получено</div>
            <div className="mt-1 break-words font-mono text-2xs tabular-nums">{pair.received}</div>
          </div>
        </div>
        {onOpenLine && assertionLine !== undefined && assertionLine > 0 ? (
          <div className="flex justify-end">
            <SapButton onClick={onOpenLine} size="xs" variant="ghost">
              <ExternalLinkIcon aria-hidden className="size-3" />
              Строка :{assertionLine}
            </SapButton>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="min-w-0 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-2xs text-muted-foreground">
          {assertion.kind ?? "Проверка"}
        </span>
        {onOpenLine && assertionLine !== undefined && assertionLine > 0 ? (
          <SapButton onClick={onOpenLine} size="xs" variant="ghost">
            <ExternalLinkIcon aria-hidden className="size-3" />
            Строка :{assertionLine}
          </SapButton>
        ) : null}
      </div>
      {assertion.message ? (
        <p className="mt-1 break-words font-mono text-2xs">{assertion.message}</p>
      ) : null}
    </div>
  );
}
