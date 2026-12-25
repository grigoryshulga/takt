import { Popover } from "@base-ui/react/popover";
import { CalendarIcon, CheckIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect, type SapSelectOption } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";
import type {
  SapDatasetColumnSchema,
  SapDatasetDistinctValue,
  SapDatasetFilter,
  SapDatasetFilterOp,
} from "./types";
import {
  formatGroupedInteger,
  formatSapDatsValue,
  isDatsColumn,
  normalizeDateInputToSapDats,
  normalizeDatsToInputIso,
  resolveColumnLabel,
} from "./utils";

export interface DataExplorerFilterPopoverProps {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly column: SapDatasetColumnSchema;
  readonly activeFilter?: SapDatasetFilter | undefined;
  readonly allFilters: readonly SapDatasetFilter[];
  readonly globalSearch?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApply: (nextFilter: SapDatasetFilter | null) => void;
  readonly trigger: React.ReactElement;
}

const QUICK_OPERATORS: readonly { readonly op: SapDatasetFilterOp; readonly label: string }[] = [
  { op: "eq", label: "=" },
  { op: "neq", label: "≠" },
  { op: "in", label: "in" },
  { op: "not_in", label: "not_in" },
  { op: "between", label: "between" },
  { op: "gt", label: ">" },
  { op: "lt", label: "<" },
  { op: "is_empty", label: "пусто" },
];

const ALL_OPERATOR_OPTIONS: readonly SapSelectOption[] = [
  { value: "in", label: "in (выбор значений)" },
  { value: "not_in", label: "not_in (исключить значения)" },
  { value: "eq", label: "= (равно)" },
  { value: "neq", label: "≠ (не равно)" },
  { value: "contains", label: "содержит" },
  { value: "between", label: "between (диапазон)" },
  { value: "gt", label: "> (больше)" },
  { value: "gte", label: "≥ (больше или равно)" },
  { value: "lt", label: "< (меньше)" },
  { value: "lte", label: "≤ (меньше или равно)" },
  { value: "is_empty", label: "пусто" },
  { value: "is_not_empty", label: "не пусто" },
];

function serializeDistinctKey(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function defaultOpForColumn(
  column: SapDatasetColumnSchema,
  activeFilter: SapDatasetFilter | undefined,
): SapDatasetFilterOp {
  if (activeFilter) return activeFilter.op;
  return isDatsColumn(column) ? "between" : "in";
}

function FilterPopoverBody({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  column,
  activeFilter,
  allFilters,
  globalSearch,
  onClose,
  onApply,
}: Omit<DataExplorerFilterPopoverProps, "open" | "onOpenChange" | "trigger"> & {
  readonly onClose: () => void;
}) {
  const dats = isDatsColumn(column);
  const humanLabel = resolveColumnLabel(column);

  const [op, setOp] = useState<SapDatasetFilterOp>(() => defaultOpForColumn(column, activeFilter));
  const [selectedValues, setSelectedValues] = useState<readonly string[]>(() =>
    activeFilter?.values
      ? activeFilter.values.map((v) => String(v))
      : activeFilter?.op === "eq" && activeFilter.value !== undefined
        ? [String(activeFilter.value)]
        : [],
  );
  const [singleValue, setSingleValue] = useState<string>(() =>
    activeFilter?.value !== undefined
      ? dats
        ? normalizeDatsToInputIso(activeFilter.value)
        : String(activeFilter.value)
      : "",
  );
  const [rangeToValue, setRangeToValue] = useState<string>(() =>
    activeFilter?.valueTo !== undefined
      ? dats
        ? normalizeDatsToInputIso(activeFilter.valueTo)
        : String(activeFilter.valueTo)
      : "",
  );
  const [distinctSearch, setDistinctSearch] = useState("");
  const [distinctState, setDistinctState] = useState<{
    readonly key: string;
    readonly items: readonly SapDatasetDistinctValue[];
    readonly total: number;
    readonly error: string | null;
  }>({
    key: "",
    items: [],
    total: 0,
    error: null,
  });
  const requestSeqRef = useRef(0);

  const otherFilters = useMemo(
    () => allFilters.filter((item) => item.field !== column.name),
    [allFilters, column.name],
  );

  const needsDistinct = op === "in" || op === "not_in" || op === "eq" || op === "neq";
  const trimmedSearch = distinctSearch.trim();
  const distinctRequestKey = needsDistinct
    ? `${datasetId}|${column.name}|${trimmedSearch}|${globalSearch ?? ""}|${JSON.stringify(otherFilters)}`
    : "";

  // Load distinct facet values via direct sap.dataset.distinct RPC while open.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches live faceted DISTINCT values from sap.dataset.distinct while the filter popover is open
  useEffect(() => {
    if (!needsDistinct) return;
    const controller = new AbortController();
    const seq = (requestSeqRef.current += 1);
    const activeKey = distinctRequestKey;

    const run = () => {
      void client
        .request(
          "sap.dataset.distinct",
          {
            datasetId,
            field: column.name,
            ...(workspaceId ? { workspaceId } : {}),
            ...(workspaceRoot ? { workspaceRoot } : {}),
            ...(otherFilters.length > 0 ? { filters: otherFilters } : {}),
            ...(globalSearch?.trim() ? { globalSearch: globalSearch.trim() } : {}),
            ...(trimmedSearch ? { search: trimmedSearch } : {}),
            limit: 100,
          },
          { signal: controller.signal },
        )
        .then((res) => {
          if (controller.signal.aborted || requestSeqRef.current !== seq) return;
          setDistinctState({
            key: activeKey,
            items: Array.isArray(res.values) ? res.values : [],
            total: typeof res.totalDistinct === "number" ? res.totalDistinct : 0,
            error: null,
          });
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted || requestSeqRef.current !== seq) return;
          setDistinctState((prev) => ({
            ...prev,
            key: activeKey,
            error:
              cause instanceof Error && cause.message
                ? cause.message
                : "Не удалось загрузить значения колонки.",
          }));
        });
    };

    if (!trimmedSearch) {
      run();
      return () => controller.abort();
    }
    // oxlint-disable-next-line effecttsgo/global-timers -- debounces distinct search input in browser renderer
    const timer = globalThis.setTimeout(run, 160);
    return () => {
      globalThis.clearTimeout(timer);
      controller.abort();
    };
  }, [
    client,
    column.name,
    datasetId,
    distinctRequestKey,
    globalSearch,
    needsDistinct,
    otherFilters,
    trimmedSearch,
    workspaceId,
    workspaceRoot,
  ]);

  const distinctLoading = needsDistinct && distinctState.key !== distinctRequestKey;
  const distinctItems = distinctState.items;
  const distinctTotal = distinctState.total;
  const distinctError = distinctState.error;

  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);

  const toggleDistinctValue = (rawKey: string) => {
    setSelectedValues((prev) =>
      prev.includes(rawKey) ? prev.filter((item) => item !== rawKey) : [...prev, rawKey],
    );
  };

  const handleApply = () => {
    if (op === "is_empty" || op === "is_not_empty" || op === "is_null" || op === "not_null") {
      onApply({ field: column.name, op });
      onClose();
      return;
    }
    if (op === "in" || op === "not_in") {
      if (selectedValues.length === 0) {
        onApply(null);
      } else {
        onApply({
          field: column.name,
          op,
          values: selectedValues,
        });
      }
      onClose();
      return;
    }
    if (op === "between") {
      const from = dats ? normalizeDateInputToSapDats(singleValue) : singleValue.trim();
      const to = dats ? normalizeDateInputToSapDats(rangeToValue) : rangeToValue.trim();
      if (!from && !to) {
        onApply(null);
      } else if (from && to) {
        onApply({ field: column.name, op: "between", value: from, valueTo: to });
      } else if (from) {
        onApply({ field: column.name, op: "gte", value: from });
      } else {
        onApply({ field: column.name, op: "lte", value: to });
      }
      onClose();
      return;
    }
    const normalizedVal = dats ? normalizeDateInputToSapDats(singleValue) : singleValue.trim();
    if (!normalizedVal) {
      onApply(null);
    } else {
      onApply({ field: column.name, op, value: normalizedVal });
    }
    onClose();
  };

  const handleReset = () => {
    onApply(null);
    onClose();
  };

  const selectOptions = useMemo(() => {
    if (op === "in" && selectedValues.length > 0) {
      return ALL_OPERATOR_OPTIONS.map((item) =>
        item.value === "in" ? { ...item, label: `in (выбрано ${selectedValues.length})` } : item,
      );
    }
    if (op === "between" && dats) {
      return ALL_OPERATOR_OPTIONS.map((item) =>
        item.value === "between" ? { ...item, label: "between (DATS)" } : item,
      );
    }
    return ALL_OPERATOR_OPTIONS;
  }, [dats, op, selectedValues.length]);

  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium text-foreground text-xs">{humanLabel}</span>
          <span className="shrink-0 rounded-sm border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
            {column.name}
          </span>
        </div>
        <SapIconButton
          icon={XIcon}
          label="Закрыть фильтр"
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        />
      </div>

      {/* Operator selector + quick pills */}
      <div className="flex flex-col gap-2 border-b border-border/60 p-2.5">
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-2xs text-muted-foreground">Условие</span>
          <SapSelect
            aria-label="Оператор фильтра"
            className="h-7 flex-1 text-xs"
            data-slot="dataset-filter-operator-select"
            onValueChange={(next) => setOp(next as SapDatasetFilterOp)}
            options={selectOptions}
            size="compact"
            value={op}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1" data-slot="dataset-filter-quick-ops">
          {QUICK_OPERATORS.map((item) => {
            const selected = op === item.op;
            return (
              <button
                className={cn(
                  "h-6 cursor-pointer rounded-sm border px-1.5 font-mono text-3xs transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  selected
                    ? "border-[var(--sap-env-dev)] bg-[var(--sap-env-dev-surface)] font-medium text-[var(--sap-env-dev-fg)]"
                    : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                data-filter-op={item.op}
                key={item.op}
                onClick={() => setOp(item.op)}
                type="button"
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div className="flex flex-col gap-2 p-2.5">
        {op === "is_empty" || op === "is_not_empty" || op === "is_null" || op === "not_null" ? (
          <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-2 text-2xs text-muted-foreground">
            {op === "is_empty" || op === "is_null"
              ? "Показать только строки с пустым значением в этой колонке."
              : "Показать только строки с заполненным значением в этой колонке."}
          </p>
        ) : op === "between" ? (
          <div className="grid grid-cols-2 gap-2" data-slot="dataset-filter-between-inputs">
            <div className="flex flex-col gap-1">
              <span className="text-3xs text-muted-foreground">От</span>
              <div className="relative flex items-center">
                {dats ? (
                  <CalendarIcon
                    aria-hidden
                    className="pointer-events-none absolute left-2 z-10 size-3.5 text-muted-foreground"
                  />
                ) : null}
                <SapInput
                  aria-label="Значение от"
                  className={cn("h-7 font-mono text-xs", dats && "pl-7")}
                  data-testid="dataset-filter-from"
                  onChange={(event) => setSingleValue(event.currentTarget.value)}
                  placeholder={dats ? "01.02.2026" : "От..."}
                  size="compact"
                  type={dats ? "date" : "text"}
                  value={singleValue}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-3xs text-muted-foreground">До</span>
              <div className="relative flex items-center">
                {dats ? (
                  <CalendarIcon
                    aria-hidden
                    className="pointer-events-none absolute left-2 z-10 size-3.5 text-muted-foreground"
                  />
                ) : null}
                <SapInput
                  aria-label="Значение до"
                  className={cn("h-7 font-mono text-xs", dats && "pl-7")}
                  data-testid="dataset-filter-to"
                  onChange={(event) => setRangeToValue(event.currentTarget.value)}
                  placeholder={dats ? "30.04.2026" : "До..."}
                  size="compact"
                  type={dats ? "date" : "text"}
                  value={rangeToValue}
                />
              </div>
            </div>
          </div>
        ) : op === "in" || op === "not_in" ? (
          <>
            <SapSearchInput
              aria-label="Поиск значений фильтра"
              className="h-7 text-xs"
              data-testid="dataset-filter-distinct-search"
              onChange={(event) => setDistinctSearch(event.currentTarget.value)}
              placeholder="Поиск значений..."
              size="compact"
              value={distinctSearch}
            />
            <div
              className="flex max-h-48 min-h-20 flex-col gap-0.5 overflow-y-auto scrollbar-gutter-both"
              data-slot="dataset-filter-distinct-list"
            >
              {distinctError ? (
                <div className="rounded-md border border-error/32 bg-error-surface px-2 py-1.5 text-2xs text-error-foreground">
                  {distinctError}
                </div>
              ) : distinctLoading && distinctItems.length === 0 ? (
                <div className="flex flex-col gap-1.5 py-1" data-slot="distinct-loading">
                  <div className="h-5 w-full rounded-sm bg-muted/60" />
                  <div className="h-5 w-4/5 rounded-sm bg-muted/60" />
                  <div className="h-5 w-3/4 rounded-sm bg-muted/60" />
                </div>
              ) : distinctItems.length === 0 ? (
                <div className="py-4 text-center text-2xs text-muted-foreground">Нет значений</div>
              ) : (
                distinctItems.map((entry) => {
                  const rawKey = serializeDistinctKey(entry.value);
                  const checked = selectedSet.has(rawKey);
                  const displayVal =
                    rawKey === ""
                      ? "(пусто)"
                      : dats
                        ? formatSapDatsValue(rawKey) || rawKey
                        : rawKey;
                  return (
                    <label
                      className="flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs transition-colors hover:bg-accent/60"
                      data-distinct-value={rawKey}
                      key={rawKey}
                    >
                      <input
                        checked={checked}
                        className="sr-only"
                        onChange={() => toggleDistinctValue(rawKey)}
                        type="checkbox"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                          checked
                            ? "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)]"
                            : "border-input bg-background",
                        )}
                      >
                        {checked ? <CheckIcon className="size-3 stroke-[2.5]" /> : null}
                      </span>
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate font-mono text-2xs",
                          rawKey === "" ? "italic text-muted-foreground" : "text-foreground",
                        )}
                      >
                        {displayVal}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                        {formatGroupedInteger(entry.count)}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            {distinctTotal > distinctItems.length ? (
              <div className="text-3xs text-muted-foreground tabular-nums">
                Показано {distinctItems.length} из {formatGroupedInteger(distinctTotal)} значений
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="relative flex items-center">
              {dats ? (
                <CalendarIcon
                  aria-hidden
                  className="pointer-events-none absolute left-2 z-10 size-3.5 text-muted-foreground"
                />
              ) : null}
              <SapInput
                aria-label="Значение фильтра"
                className={cn("h-7 font-mono text-xs", dats && "pl-7")}
                data-testid="dataset-filter-value"
                onChange={(event) => setSingleValue(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleApply();
                  }
                }}
                placeholder={dats ? "01.02.2026" : "Введите значение..."}
                size="compact"
                type={dats ? "date" : "text"}
                value={singleValue}
              />
            </div>
            {(op === "eq" || op === "neq") && distinctItems.length > 0 ? (
              <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto border-t border-border/50 pt-1.5 scrollbar-gutter-both">
                {distinctItems.slice(0, 20).map((entry) => {
                  const rawKey = serializeDistinctKey(entry.value);
                  const displayVal =
                    rawKey === ""
                      ? "(пусто)"
                      : dats
                        ? formatSapDatsValue(rawKey) || rawKey
                        : rawKey;
                  const active = (dats ? normalizeDatsToInputIso(rawKey) : rawKey) === singleValue;
                  return (
                    <button
                      className={cn(
                        "flex h-6.5 w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-1.5 text-left text-2xs transition-colors hover:bg-accent/60",
                        active && "bg-accent text-foreground",
                      )}
                      key={rawKey}
                      onClick={() =>
                        setSingleValue(dats ? normalizeDatsToInputIso(rawKey) : rawKey)
                      }
                      type="button"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono">{displayVal}</span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                        {formatGroupedInteger(entry.count)}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 py-2">
        <SapButton data-slot="dataset-filter-reset" onClick={handleReset} size="xs" variant="ghost">
          Сбросить
        </SapButton>
        <SapButton
          data-slot="dataset-filter-apply"
          onClick={handleApply}
          size="xs"
          variant="accent"
        >
          Применить
        </SapButton>
      </div>
    </>
  );
}

export function DataExplorerFilterPopover({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  column,
  activeFilter,
  allFilters,
  globalSearch,
  open,
  onOpenChange,
  onApply,
  trigger,
}: DataExplorerFilterPopoverProps) {
  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner align="start" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className="flex w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-lg border border-border/60 bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-filter-column={column.name}
            data-slot="dataset-filter-popover"
          >
            {open ? (
              <FilterPopoverBody
                activeFilter={activeFilter}
                allFilters={allFilters}
                client={client}
                column={column}
                datasetId={datasetId}
                globalSearch={globalSearch}
                key={`${column.name}|${JSON.stringify(activeFilter ?? null)}`}
                onApply={onApply}
                onClose={() => onOpenChange(false)}
                workspaceId={workspaceId}
                workspaceRoot={workspaceRoot}
              />
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
