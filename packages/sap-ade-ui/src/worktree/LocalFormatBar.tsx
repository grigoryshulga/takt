import { WandSparklesIcon } from "lucide-react";
import { useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapSelect } from "../core/ui/SapSelect";
import type { SapLocalFormatResult } from "../core/sapRpcTypes";
import { useWorktreeAction } from "./useWorktreeAction";
import { formatResultLabel } from "./worktreeHelpers";

export interface LocalFormatBarProps {
  readonly workspaceId: string;
  readonly path: string;
  readonly client: SapApiClient;
  onClose(): void;
  onApplied(): void;
}

export function LocalFormatBar({
  workspaceId,
  path,
  client,
  onClose,
  onApplied,
}: LocalFormatBarProps) {
  const action = useWorktreeAction(workspaceId);
  const [indentSize, setIndentSize] = useState("2");
  const [keywordCase, setKeywordCase] = useState("preserve");
  const [result, setResult] = useState<SapLocalFormatResult | null>(null);

  const format = (write: boolean) =>
    action.run(async ({ isCurrent, signal }) => {
      const next = await client.request(
        "sap.local.format",
        {
          workspaceId,
          paths: [path],
          write,
          indentSize: Number(indentSize),
          keywordCase:
            keywordCase === "upper" ? "upper" : keywordCase === "lower" ? "lower" : "preserve",
          includeDiff: !write,
        },
        { signal },
      );
      if (!isCurrent()) return;
      setResult(next);
      if (write) onApplied();
      return write ? "Формат записан в файл." : formatResultLabel(next);
    });

  return (
    <SapCard className="border-border/60 bg-card/60 dark:bg-card" padding="sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <WandSparklesIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs">Формат ABAP · {path}</span>
        <SapButton onClick={onClose} size="xs" variant="ghost">
          Закрыть
        </SapButton>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-1.5">
        <span className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">Отступ</span>
          <SapSelect
            ariaLabel="Отступ форматтера"
            disabled={action.busy}
            onValueChange={setIndentSize}
            options={[
              { value: "2", label: "2 пробела" },
              { value: "4", label: "4 пробела" },
            ]}
            value={indentSize}
          />
        </span>
        <span className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">Ключевые слова</span>
          <SapSelect
            ariaLabel="Регистр ключевых слов"
            disabled={action.busy}
            onValueChange={setKeywordCase}
            options={[
              { value: "preserve", label: "Как есть" },
              { value: "upper", label: "ВЕРХНИЙ" },
              { value: "lower", label: "нижний" },
            ]}
            value={keywordCase}
          />
        </span>
      </div>
      <div className="mt-2 flex items-center justify-end gap-1.5">
        <SapButton
          disabled={action.busy}
          onClick={() => void format(false)}
          size="xs"
          variant="outline"
        >
          Предпросмотр
        </SapButton>
        <SapButton disabled={action.busy} onClick={() => void format(true)} size="xs">
          Применить
        </SapButton>
      </div>
      {action.error ? (
        <SapAlert className="mt-2" title="Формат не выполнен" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {action.notice ? (
        <SapAlert className="mt-2" tone="success">
          {action.notice}
        </SapAlert>
      ) : null}
      {result && result.changedCount > 0 && result.files[0]?.diff ? (
        <pre className="mt-2 max-h-56 overflow-auto scrollbar-gutter-both rounded-lg border border-border/60 bg-code p-2 font-mono text-2xs">
          {result.files[0].diff.slice(0, 8000)}
        </pre>
      ) : null}
    </SapCard>
  );
}
