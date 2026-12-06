import { ArrowLeftIcon, PlayIcon, RefreshCwIcon, SearchCodeIcon } from "lucide-react";
import { useState } from "react";
import type { SapInspectorPaneProps } from "../core/laneContracts";
import type { InspectorViewDocument } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapTabs } from "../core/ui/SapTabs";
import { AbapUnitPane } from "./AbapUnitPane";
import { ClassOverviewPane } from "./ClassOverviewPane";
import { FmDiagnosticsPane } from "./FmDiagnosticsPane";
import { WhereUsedPane } from "./WhereUsedPane";

const viewKindLabels: Readonly<Record<string, string>> = {
  class: "Класс",
  whereUsed: "Где используется",
  unit: "ABAP Unit",
  fm: "SE37",
};

function documentKey(document: InspectorViewDocument): string {
  return (
    document.viewId ??
    `${document.viewKind}:${document.objectType ?? ""}:${document.objectName ?? ""}:${document.functionName ?? ""}`
  );
}

export function SapInspectorPane(props: SapInspectorPaneProps) {
  const { document } = props;
  if (!document) {
    return (
      <SapEmptyState
        description="Откройте обзор класса, где используется, ABAP Unit или черновик SE37 из репозитория SAP."
        icon={SearchCodeIcon}
        title="Инспектор SAP"
      />
    );
  }
  return (
    <InspectorSession
      key={`${props.workspaceId}|${documentKey(document)}`}
      {...props}
      document={document}
    />
  );
}

function InspectorSession({
  workspaceId,
  document,
  client,
  nav,
}: SapInspectorPaneProps & { readonly document: InspectorViewDocument }) {
  const [current, setCurrent] = useState<InspectorViewDocument>(document);
  const [stack, setStack] = useState<readonly InspectorViewDocument[]>([]);
  const [tab, setTab] = useState<"overview" | "where">(
    document.viewKind === "whereUsed" ? "where" : "overview",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  const objectType = current.objectType ?? "CLAS";
  const objectName = current.objectName ?? current.functionName ?? "";

  const navigate = (next: InspectorViewDocument) => {
    setStack((previous) => [...previous, current].slice(-8));
    setCurrent(next);
    setTab(next.viewKind === "whereUsed" ? "where" : "overview");
    setError("");
  };

  const goBack = () => {
    const previous = stack[stack.length - 1];
    if (!previous) return;
    setStack((entries) => entries.slice(0, -1));
    setCurrent(previous);
    setTab(previous.viewKind === "whereUsed" ? "where" : "overview");
    setError("");
  };

  const openSource = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await client.request(
        "sap.view.openSource",
        { workspaceId, type: objectType, name: objectName },
        { timeoutMs: 75_000, caller: { surface: "editor", contributionId: "sap-inspect" } },
      );
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник SAP.",
      );
    } finally {
      setBusy(false);
    }
  };

  const openUnit = () => navigate({ viewKind: "unit", objectType, objectName });

  const classView = current.viewKind === "class";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {stack.length > 0 ? (
          <SapIconButton icon={ArrowLeftIcon} label="Назад" onClick={goBack} size="icon-sm" />
        ) : null}
        <SapObjectIcon type={objectType} />
        <SapBadge variant="outline">
          {viewKindLabels[current.viewKind] ?? current.viewKind}
        </SapBadge>
        <span className="min-w-0 truncate font-mono font-semibold text-xs">{objectName}</span>
        <span className="min-w-0 flex-1" />
        {objectType === "CLAS" && current.viewKind !== "unit" ? (
          <SapButton disabled={busy} onClick={openUnit} size="xs" variant="ghost">
            <PlayIcon aria-hidden />
            ABAP Unit
          </SapButton>
        ) : null}
        {current.viewKind !== "fm" ? (
          <SapButton disabled={busy} onClick={() => void openSource()} size="xs" variant="outline">
            Открыть код
          </SapButton>
        ) : null}
        <SapIconButton
          icon={RefreshCwIcon}
          label="Обновить представление"
          onClick={() => {
            setError("");
            setReloadToken((token) => token + 1);
          }}
          size="icon-sm"
        />
      </div>

      {error ? (
        <SapAlert title="Действие не выполнено" tone="danger">
          {error}
        </SapAlert>
      ) : null}

      {classView ? (
        <SapTabs
          ariaLabel="Вид инспектора SAP"
          items={[
            { id: "overview", label: "Структура" },
            { id: "where", label: "Где используется" },
          ]}
          onValueChange={(id) => setTab(id === "where" ? "where" : "overview")}
          size="sm"
          value={tab}
        />
      ) : null}

      {classView && tab === "overview" ? (
        <ClassOverviewPane
          client={client}
          document={current}
          onNavigateClass={(name) =>
            navigate({ viewKind: "class", objectType: "CLAS", objectName: name })
          }
          onOpenSource={() => void openSource()}
          onOpenUnit={openUnit}
          reloadToken={reloadToken}
          workspaceId={workspaceId}
        />
      ) : classView || current.viewKind === "whereUsed" ? (
        <WhereUsedPane
          client={client}
          document={current}
          reloadToken={reloadToken}
          workspaceId={workspaceId}
        />
      ) : current.viewKind === "unit" ? (
        <AbapUnitPane
          client={client}
          document={current}
          reloadToken={reloadToken}
          workspaceId={workspaceId}
        />
      ) : (
        <FmDiagnosticsPane
          client={client}
          document={current}
          nav={nav}
          reloadToken={reloadToken}
          workspaceId={workspaceId}
        />
      )}
    </div>
  );
}
