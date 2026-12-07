import type { Baseline } from "../core/models";
import { objectTypeCode, relativeTimeRu } from "../core/models";
import type { SapObjectChangeEntry } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapKeyValue, type SapKeyValueItem } from "../core/ui/SapKeyValue";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import {
  isClassObject,
  isCustomerFunction,
  isDefinitionObject,
  isTableObject,
  isUnitObject,
} from "./worktreeHelpers";

const checkoutTypes = new Set(["CLAS", "INTF", "PROG", "INCL", "FUNC"]);

export interface FooterObject {
  readonly type: string;
  readonly name: string;
  readonly packageName?: string | undefined;
  readonly comparable?: boolean | undefined;
}

export interface ObjectFooterCardProps {
  readonly object: FooterObject;
  readonly transports: readonly string[];
  readonly selectedTransport: string;
  readonly baseline?: Baseline | undefined;
  readonly change?: SapObjectChangeEntry | undefined;
  readonly busy?: boolean | undefined;
  readonly checkoutWarnings?: readonly string[] | undefined;
  onSelectTransport(number: string): void;
  onCheckout(transport: string): void;
  onCompare(): void;
  onOpenLocalDiff(): void;
  onOpenSource(): void;
  onHistory(): void;
  onDefinition(): void;
  onTable(mode: "data" | "struct"): void;
  onInspector(kind: "class" | "where" | "unit" | "fm"): void;
  onLocalChanges(): void;
}

export function ObjectFooterCard({
  object,
  transports,
  selectedTransport,
  baseline,
  change,
  busy = false,
  checkoutWarnings = [],
  onSelectTransport,
  onCheckout,
  onCompare,
  onOpenLocalDiff,
  onOpenSource,
  onHistory,
  onDefinition,
  onTable,
  onInspector,
  onLocalChanges,
}: ObjectFooterCardProps) {
  const code = objectTypeCode(object.type);
  const comparable = object.comparable === true;
  const canCheckout =
    comparable && checkoutTypes.has(code) && transports.length > 0 && Boolean(selectedTransport);
  const deleted = change?.kind === "deleted";
  const metadata: SapKeyValueItem[] = [
    ...(object.packageName !== undefined
      ? [{ label: "Пакет", value: object.packageName || "Не определён" }]
      : []),
    ...(transports.length
      ? [{ label: transports.length === 1 ? "Запрос" : "Запросы", value: transports.join(" · ") }]
      : []),
    ...(baseline || comparable
      ? [{ label: "Git-база", mono: true, value: baseline?.sha ?? "Не зафиксирована" }]
      : []),
    ...(baseline?.transport && !transports.includes(baseline.transport)
      ? [{ label: "База из", mono: true, value: baseline.transport }]
      : []),
    ...(baseline?.paths.length
      ? [
          {
            label: baseline.paths.length === 1 ? "Файл базы" : "Файлы базы",
            value:
              baseline.paths.length === 1
                ? (baseline.paths[0] ?? "")
                : `${baseline.paths[0] ?? ""} · +${baseline.paths.length - 1}`,
          },
        ]
      : []),
  ];
  const recordedAt = baseline?.recordedAt;
  const mainAction = change ? (
    <SapButton disabled={busy} onClick={onOpenLocalDiff} size="sm">
      Открыть Diff SAP
    </SapButton>
  ) : comparable ? (
    <SapButton disabled={busy} onClick={onCompare} size="sm">
      Сравнить с SAP
    </SapButton>
  ) : isDefinitionObject(code) ? (
    <SapButton disabled={busy} onClick={onDefinition} size="sm" variant="outline">
      Открыть
    </SapButton>
  ) : isClassObject(code) ? (
    <SapButton disabled={busy} onClick={() => onInspector("class")} size="sm" variant="outline">
      Обзор класса
    </SapButton>
  ) : null;

  return (
    <div className="shrink-0 border-border/60 border-t bg-card/80 p-2.5 surface-glass">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SapObjectIcon type={object.type} />
          <span className="min-w-0 truncate font-mono font-semibold text-xs">{object.name}</span>
          <SapBadge className="font-mono" size="sm" variant="outline">
            {code || "SAP"}
          </SapBadge>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {change ? (
            <SapButton
              disabled={busy || !comparable}
              onClick={onCompare}
              size="xs"
              variant="outline"
            >
              Сравнить с SAP
            </SapButton>
          ) : null}
          {mainAction}
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-1">
        {canCheckout ? (
          <SapButton
            disabled={busy}
            onClick={() => onCheckout(selectedTransport)}
            size="xs"
            variant="outline"
          >
            Выгрузить
          </SapButton>
        ) : null}
        {comparable ? (
          <SapButton disabled={busy || deleted} onClick={onOpenSource} size="xs" variant="ghost">
            Исходник
          </SapButton>
        ) : null}
        {comparable ? (
          <SapButton disabled={busy} onClick={onHistory} size="xs" variant="ghost">
            История версий
          </SapButton>
        ) : null}
        {isDefinitionObject(code) ? (
          <SapButton disabled={busy} onClick={onDefinition} size="xs" variant="ghost">
            Определение
          </SapButton>
        ) : null}
        {isTableObject(code) ? (
          <SapButton
            disabled={busy}
            onClick={() => onTable(code === "STRU" ? "struct" : "data")}
            size="xs"
            variant="ghost"
          >
            {code === "STRU" ? "Структура" : "Данные"}
          </SapButton>
        ) : null}
        {isClassObject(code) ? (
          <SapButton disabled={busy} onClick={() => onInspector("class")} size="xs" variant="ghost">
            Обзор класса
          </SapButton>
        ) : null}
        <SapButton disabled={busy} onClick={() => onInspector("where")} size="xs" variant="ghost">
          Где используется
        </SapButton>
        {isUnitObject(code) ? (
          <SapButton disabled={busy} onClick={() => onInspector("unit")} size="xs" variant="ghost">
            ABAP Unit
          </SapButton>
        ) : null}
        {isCustomerFunction(code, object.name) ? (
          <SapButton disabled={busy} onClick={() => onInspector("fm")} size="xs" variant="ghost">
            Черновик SE37
          </SapButton>
        ) : null}
        {change || baseline ? (
          <SapButton disabled={busy} onClick={onLocalChanges} size="xs" variant="ghost">
            Правки
          </SapButton>
        ) : null}
      </div>

      {metadata.length ? (
        <div className="mt-1.5">
          <SapCollapsible title="Сведения">
            <SapKeyValue dense items={metadata} />
            {typeof recordedAt === "number" ? (
              <p className="mt-1 text-2xs text-muted-foreground tabular-nums">
                Дата базы · {relativeTimeRu(recordedAt)}
              </p>
            ) : null}
          </SapCollapsible>
        </div>
      ) : null}

      {canCheckout && transports.length > 1 ? (
        <div className="mt-2">
          <span className="mb-1 block font-medium text-2xs text-muted-foreground">
            Запрос для выгрузки
          </span>
          <SapSelect
            ariaLabel="Запрос для выгрузки"
            disabled={busy}
            onValueChange={onSelectTransport}
            options={transports.map((number) => ({ value: number, label: number }))}
            value={selectedTransport}
          />
        </div>
      ) : null}

      {checkoutWarnings.length ? (
        <SapAlert className="mt-2" title="Доступность в SAP" tone="warning">
          {checkoutWarnings.join(" ")}
        </SapAlert>
      ) : null}
    </div>
  );
}
