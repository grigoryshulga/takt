import { DownloadIcon, PlayIcon } from "lucide-react";
import { useEffect, useState } from "react";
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
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { copyToClipboard, downloadTextFile } from "../core/ui/fileActions";

const runModes = [
  { value: "A", label: "Режим A" },
  { value: "S", label: "Режим S" },
  { value: "D", label: "Режим D" },
  { value: "C", label: "Режим C" },
];

export interface AbapUnitPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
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

export function AbapUnitPane({ workspaceId, client, document, reloadToken }: AbapUnitPaneProps) {
  const [mode, setMode] = useState("A");
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <AbapUnitBody
      client={client}
      document={document}
      key={`${workspaceId}:${objectType}:${objectName}:${reloadToken}:${nonce}:${mode}`}
      mode={mode}
      onModeChange={(value) => {
        setMode(value);
        setNonce((current) => current + 1);
      }}
      onRetry={() => setNonce((value) => value + 1)}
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
  readonly skipInitialFetch: boolean;
}

function AbapUnitBody({
  workspaceId,
  client,
  document,
  mode,
  onModeChange,
  onRetry,
  skipInitialFetch,
}: AbapUnitBodyProps) {
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const [unit, setUnit] = useState<AbapUnitResult | null>(document.unit ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copied, setCopied] = useState(false);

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
  const needle = filter.trim().toLocaleLowerCase();
  const visible = needle
    ? tests.filter((test) =>
        `${test.name} ${test.message ?? ""} ${testStatus(test)}`
          .toLocaleLowerCase()
          .includes(needle),
      )
    : tests;
  const selected = visible[selectedIndex] ?? visible[0];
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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <SapBadge variant={verdictVariants[verdict.tone]}>{verdict.text}</SapBadge>
        <SapSelect
          ariaLabel="Режим ABAP Unit"
          className="w-32"
          onValueChange={onModeChange}
          options={runModes}
          value={mode}
        />
        <span className="min-w-0 flex-1" />
        <SapButton onClick={() => void copyForAgent()} size="xs" variant="ghost">
          {copied ? "Скопировано" : "Для агента"}
        </SapButton>
        <SapButton onClick={exportText} size="xs" variant="ghost">
          <DownloadIcon aria-hidden />
          Экспорт .txt
        </SapButton>
        <SapButton onClick={onRetry} size="xs" variant="default">
          <PlayIcon aria-hidden />
          Повторить
        </SapButton>
      </div>

      {pending ? <SapSkeleton className="h-3 w-48" label="Запускаем ABAP Unit" /> : null}

      {error ? (
        <SapAlert
          action={
            <SapButton onClick={onRetry} size="xs" variant="outline">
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
        <SapEmptyState
          compact
          description="В выбранном объекте нет тестов ABAP Unit или тесты не найдены."
          icon={PlayIcon}
          title={verdict.text}
        />
      ) : null}

      {tests.length > 0 ? (
        <div className="flex min-h-0 min-w-0 flex-1 gap-2.5">
          <div className="flex min-h-0 w-[38%] min-w-0 flex-col gap-1.5 border-border/50 border-r pr-2.5">
            <SapSearchInput
              aria-label="Фильтр результатов ABAP Unit"
              className="h-7 rounded-md text-xs sm:h-7"
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Фильтр результатов"
              value={filter}
            />
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                {visible.map((test) => {
                  const active = selected !== undefined && selected.name === test.name;
                  const baseKey = `${test.name}:${testStatus(test)}`;
                  const occurrence = testKeys.get(baseKey) ?? 0;
                  testKeys.set(baseKey, occurrence + 1);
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
                          testStatus(test) === "FAILED"
                            ? "bg-error"
                            : testStatus(test) === "PASSED"
                              ? "bg-success"
                              : "bg-muted-foreground",
                        ].join(" ")}
                      />
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{test.name}</span>
                      <span className="shrink-0 font-mono text-muted-foreground text-2xs">
                        {testStatus(test) || "-"}
                      </span>
                    </button>
                  );
                })}
              </div>
              {visible.length === 0 ? (
                <p className="px-2 py-2 text-muted-foreground text-xs">
                  Нет совпадений с фильтром.
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto scrollbar-gutter-both pr-0.5">
            {selected ? (
              <>
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 truncate font-mono font-semibold text-xs">
                    {selected.name}
                  </span>
                  <SapBadge variant={testStatus(selected) === "FAILED" ? "error" : "outline"}>
                    {testStatus(selected) || "Результат"}
                  </SapBadge>
                </div>
                {selected.message ? <p className="text-xs">{selected.message}</p> : null}
                {(selected.assertions ?? []).map((assertion) => {
                  const baseKey = `${assertion.kind ?? "assertion"}:${assertion.message ?? ""}:${String(assertion.expected ?? "")}`;
                  const occurrence = assertionKeys.get(baseKey) ?? 0;
                  assertionKeys.set(baseKey, occurrence + 1);
                  return <AssertionCard assertion={assertion} key={`${baseKey}:${occurrence}`} />;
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
  );
}

interface AssertionCardProps {
  readonly assertion: AbapUnitAssertion;
}

function AssertionCard({ assertion }: AssertionCardProps) {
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
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <div className="min-w-0 rounded-xl border border-success/32 bg-success/8 p-2.5 dark:bg-success/16">
          <div className="font-medium text-2xs text-success-foreground">Ожидалось</div>
          <div className="mt-1 break-words font-mono text-2xs tabular-nums">{pair.expected}</div>
        </div>
        <div className="min-w-0 rounded-xl border border-error/32 bg-error-surface p-2.5">
          <div className="font-medium text-2xs text-error-foreground">Получено</div>
          <div className="mt-1 break-words font-mono text-2xs tabular-nums">{pair.received}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="min-w-0 rounded-xl border border-border/60 bg-card/40 p-2.5">
      <div className="font-medium text-2xs text-muted-foreground">
        {assertion.kind ?? "Проверка"}
      </div>
      {assertion.message ? (
        <p className="mt-1 break-words font-mono text-2xs">{assertion.message}</p>
      ) : null}
    </div>
  );
}
