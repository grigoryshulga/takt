import { useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  canOpenMethodSource,
  filterMembers,
  memberDeclaration,
  memberParameters,
  memberTitle,
  members,
  objectTypeCode,
  overviewInterfaces,
  type ClassOverview,
  type ClassMember,
  type InspectorViewDocument,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";

const exposureOptions = [
  { value: "all", label: "Все области" },
  { value: "PUBLIC", label: "Публичные" },
  { value: "PROTECTED", label: "Защищённые" },
  { value: "PRIVATE", label: "Приватные" },
];

const kindOptions = [
  { value: "all", label: "Все участники" },
  { value: "METHOD", label: "Методы" },
  { value: "ATTRIBUTE", label: "Атрибуты" },
  { value: "EVENT", label: "События" },
  { value: "TYPE", label: "Типы" },
  { value: "ALIAS", label: "Псевдонимы" },
];

export interface ClassOverviewPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly onNavigateObject: (type: "CLAS" | "INTF", name: string) => void;
  readonly onOpenSource: (part?: string) => void;
  readonly onOpenUnit: () => void;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось прочитать класс SAP.";
}

async function loadOverview(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  objectName: string,
  signal: AbortSignal,
): Promise<ClassOverview | null> {
  const options = {
    signal,
    timeoutMs: 60_000,
    caller: { surface: "editor" as const, contributionId: "sap-inspect" as const, workspaceId },
  };
  if (viewId) {
    return client.request("sap.view.classOverview", { viewId, name: objectName }, options);
  }
  return client.request("sap.classOverview", { workspaceId, name: objectName }, options);
}

export function ClassOverviewPane({
  workspaceId,
  client,
  document,
  reloadToken,
  onNavigateObject,
  onOpenSource,
  onOpenUnit,
}: ClassOverviewPaneProps) {
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <ClassOverviewBody
      client={client}
      document={document}
      key={`${workspaceId}:${objectType}:${objectName}:${reloadToken}:${nonce}`}
      onNavigateObject={onNavigateObject}
      onOpenSource={onOpenSource}
      onOpenUnit={onOpenUnit}
      onRetry={() => setNonce((value) => value + 1)}
      skipInitialFetch={document.overview !== undefined && reloadToken === 0 && nonce === 0}
      workspaceId={workspaceId}
    />
  );
}

interface ClassOverviewBodyProps extends Omit<ClassOverviewPaneProps, "reloadToken"> {
  readonly onRetry: () => void;
  readonly skipInitialFetch: boolean;
}

function ClassOverviewBody({
  workspaceId,
  client,
  document,
  onNavigateObject,
  onOpenSource,
  onOpenUnit,
  onRetry,
  skipInitialFetch,
}: ClassOverviewBodyProps) {
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  const [overview, setOverview] = useState<ClassOverview | null>(document.overview ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [exposure, setExposure] = useState("all");
  const [kind, setKind] = useState("all");
  const [selectedName, setSelectedName] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP class structure for the inspected class from the RPC service
  useEffect(() => {
    if (skipInitialFetch) return;
    const controller = new AbortController();
    void loadOverview(client, workspaceId, document.viewId, objectName, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setOverview(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause));
        setPending(false);
      });
    return () => controller.abort();
  }, [client, workspaceId, document.viewId, objectName, skipInitialFetch]);

  const allMembers = members(overview);
  const visible = filterMembers(allMembers, { query, exposure, kind });
  const selected: ClassMember | undefined =
    visible.find((member) => member.name === selectedName) ?? visible[0];
  const parameters = selected ? memberParameters(overview, selected.name) : [];
  const superClass = typeof overview?.superClass === "string" ? overview.superClass : "";
  const interfaces = overviewInterfaces(overview);

  if (pending) {
    return <SapSkeleton className="h-3 w-48" label="Читаем структуру класса SAP" />;
  }

  if (error) {
    return (
      <SapAlert
        action={
          <SapButton onClick={onRetry} size="xs" variant="outline">
            Повторить
          </SapButton>
        }
        title="Не удалось прочитать класс"
        tone="danger"
      >
        {error}
      </SapAlert>
    );
  }

  if (!overview) {
    return <SapEmptyState compact title="Структура недоступна" />;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-4">
      <div className="flex min-h-0 w-[42%] min-w-0 flex-col gap-2.5 border-border/50 border-r pr-4">
        <SapSearchInput
          aria-label="Фильтр участников класса"
          className="h-8 rounded-md text-xs sm:h-8"
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Фильтр участников"
          value={query}
        />
        <div className="grid min-w-0 grid-cols-2 gap-1.5">
          <SapSelect
            ariaLabel="Область видимости"
            onValueChange={(value) => {
              setExposure(value);
              setSelectedName("");
            }}
            options={exposureOptions}
            value={exposure}
          />
          <SapSelect
            ariaLabel="Вид участника"
            onValueChange={(value) => {
              setKind(value);
              setSelectedName("");
            }}
            options={kindOptions}
            value={kind}
          />
        </div>
        {superClass ? (
          <div className="flex min-w-0 items-center gap-1.5 text-2xs">
            <span className="shrink-0 text-muted-foreground">Суперкласс</span>
            <button
              className="min-w-0 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onNavigateObject("CLAS", superClass)}
              type="button"
            >
              {superClass}
            </button>
          </div>
        ) : null}
        {interfaces.length > 0 ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs">
            <span className="shrink-0 text-muted-foreground">Интерфейсы</span>
            {interfaces.map((iface) => (
              <SapTooltip key={iface.name} label={iface.description ?? ""}>
                <button
                  className="min-w-0 cursor-pointer truncate font-mono text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => onNavigateObject("INTF", iface.name)}
                  type="button"
                >
                  {iface.name}
                </button>
              </SapTooltip>
            ))}
          </div>
        ) : null}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          <div className="flex min-w-0 flex-col gap-1">
            {visible.map((member) => {
              const key = `${member.kind ?? ""}:${member.exposure ?? ""}:${member.name}`;
              const active = selected?.name === member.name;
              const openable = canOpenMethodSource(objectType, member);
              return (
                <button
                  className={[
                    "flex min-h-8.5 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                  ].join(" ")}
                  key={key}
                  onClick={() => setSelectedName(member.name)}
                  onDoubleClick={() => {
                    if (openable) onOpenSource(member.name);
                  }}
                  type="button"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs">{member.name}</span>
                  <span className="shrink-0 text-muted-foreground text-2xs">
                    {memberTitle(member)}
                  </span>
                </button>
              );
            })}
          </div>
          {visible.length === 0 ? (
            <p className="px-2.5 py-2.5 text-muted-foreground text-xs">
              {allMembers.length > 0 ? "Совпадений нет." : "Участников нет."}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto scrollbar-gutter-both pr-0.5">
        {selected ? (
          <>
            <div className="flex min-w-0 items-start justify-between gap-2.5">
              <div className="min-w-0">
                <div className="min-w-0 truncate font-mono font-semibold text-xs">
                  {selected.name}
                </div>
                {selected.description ? (
                  <p className="mt-0.5 text-muted-foreground text-2xs">{selected.description}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {canOpenMethodSource(objectType, selected) ? (
                  <SapButton
                    onClick={() => onOpenSource(selected.name)}
                    size="xs"
                    variant="outline"
                  >
                    Код метода
                  </SapButton>
                ) : null}
                {objectType === "INTF" ? null : (
                  <SapButton onClick={onOpenUnit} size="xs" variant="ghost">
                    ABAP Unit
                  </SapButton>
                )}
              </div>
            </div>
            <pre className="min-w-0 overflow-x-auto rounded-lg border border-border/60 bg-code p-3 font-mono text-2xs tabular-nums">
              {memberDeclaration(overview, selected)}
            </pre>
            {parameters.length > 0 ? (
              <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
                <table className="w-full caption-bottom border-collapse text-2xs">
                  <thead className="border-border/60 border-b bg-muted/30 text-left text-muted-foreground">
                    <tr>
                      <th className="h-8 px-3 font-medium">Параметр</th>
                      <th className="h-8 px-3 font-medium">Описание</th>
                    </tr>
                  </thead>
                  <tbody className="[&_tr:last-child]:border-0">
                    {parameters.map((parameter) => (
                      <tr
                        className="border-border/50 border-b"
                        key={`${parameter.name}:${parameter.description}`}
                      >
                        <td className="px-3 py-1.5 font-mono">{parameter.name}</td>
                        <td className="px-3 py-1.5">{parameter.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {selected.interfaceName ? (
              <p className="font-mono text-muted-foreground text-2xs">
                {`Интерфейс ${selected.interfaceName}`}
              </p>
            ) : null}
          </>
        ) : (
          <p className="text-muted-foreground text-xs">Выберите участника класса.</p>
        )}
      </div>
    </div>
  );
}
