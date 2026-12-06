import { Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapRollbackPreviewResult } from "../core/sapRpcTypes";
import { useWorktreeAction } from "./useWorktreeAction";
import { rollbackGate } from "./worktreeHelpers";

const pageSize = 50;

export interface RollbackReviewProps {
  readonly preview: SapRollbackPreviewResult;
  readonly offset: number;
  onOffset(page: number): void;
}

export function RollbackReview({ preview, offset, onOffset }: RollbackReviewProps) {
  const page = preview.files.slice(offset, offset + pageSize);
  const pageCount = Math.max(1, Math.ceil(preview.files.length / pageSize));
  return (
    <div className="flex flex-col gap-1">
      <div className="divide-y divide-border/50 rounded-md border border-border/50 bg-muted/20">
        {page.map((file) => (
          <div className="flex min-w-0 flex-col px-2 py-1" key={file.path}>
            <span className="truncate font-mono text-xs">{file.path}</span>
            <span className="font-mono text-2xs text-muted-foreground">
              {file.sha.slice(0, 7)} · Восстановить из HEAD
            </span>
          </div>
        ))}
      </div>
      <SapPagination
        onPageChange={(nextPage) => onOffset(nextPage * pageSize)}
        page={Math.floor(offset / pageSize)}
        pageCount={pageCount}
        total={preview.files.length}
      />
    </div>
  );
}

export interface LocalRollbackViewProps {
  readonly workspaceId: string;
  readonly selection: "all" | readonly string[];
  readonly client: SapApiClient;
  onClose(): void;
  onApplied(): void;
}

export function LocalRollbackView({
  workspaceId,
  selection,
  client,
  onClose,
  onApplied,
}: LocalRollbackViewProps) {
  const action = useWorktreeAction(workspaceId);
  const [preview, setPreview] = useState<SapRollbackPreviewResult | null>(null);
  const [offset, setOffset] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [restored, setRestored] = useState<number | null>(null);
  const selectionRef = useRef(selection);
  const setActionError = action.setError;
  const gate = rollbackGate(preview);

  const prepare = () =>
    action.run(async ({ isCurrent, signal }) => {
      const next = await client.request(
        "sap.local.rollback.preview",
        { workspaceId, selection },
        { signal },
      );
      if (!isCurrent()) return;
      setPreview(next);
      setOffset(0);
    });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the rollback preview and file fingerprints for this worktree
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void client
      .request(
        "sap.local.rollback.preview",
        { workspaceId, selection: selectionRef.current },
        { signal: controller.signal },
      )
      .then((next) => {
        if (!active) return;
        setPreview(next);
        setOffset(0);
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          setPreview(null);
          setActionError(
            error instanceof Error && error.message
              ? error.message
              : "Не удалось подготовить откат.",
          );
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [client, setActionError, workspaceId]);

  const apply = () => {
    if (!preview || !gate.canApply) return;
    setConfirming(false);
    void action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.rollback.apply",
        { workspaceId, token: preview.token },
        { signal },
      );
      if (!isCurrent()) return;
      setRestored(result.restored);
      setPreview(null);
      onApplied();
      return result.failed?.length
        ? `Восстановлено файлов: ${result.restored}. Не удалось: ${result.failed.join(", ")}`
        : `Откат завершён · файлов: ${result.restored}`;
    });
  };

  return (
    <SapCard className="border-border/60 bg-card/60 dark:bg-card" padding="sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <Undo2Icon aria-hidden className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-semibold text-xs">
          Откат локальных изменений
        </span>
        <SapButton onClick={onClose} size="xs" variant="ghost">
          Закрыть
        </SapButton>
      </div>
      {action.error ? (
        <SapAlert className="mt-2" title="Откат не выполнен" tone="danger">
          {action.error}
        </SapAlert>
      ) : null}
      {action.notice ? (
        <SapAlert className="mt-2" tone={restored !== null ? "success" : "info"}>
          {action.notice}
        </SapAlert>
      ) : null}
      <div className="mt-2">
        {preview === null ? (
          restored !== null ? null : (
            <SapSkeleton className="h-10" label="Проверяем изменения в индексе и на диске" />
          )
        ) : gate.canApply ? (
          <RollbackReview offset={offset} onOffset={setOffset} preview={preview} />
        ) : (
          <p className="text-xs text-muted-foreground">{gate.reason}</p>
        )}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1">
        {preview === null ? (
          <SapButton
            disabled={action.busy}
            onClick={() => void prepare()}
            size="xs"
            variant="outline"
          >
            Проверить снова
          </SapButton>
        ) : null}
        <SapButton
          disabled={action.busy || !gate.canApply}
          onClick={() => setConfirming(true)}
          size="xs"
          variant="destructive"
        >
          {gate.count ? `Откатить (${gate.count})` : "Откатить"}
        </SapButton>
      </div>
      <SapConfirmDialog
        busy={action.busy}
        confirmLabel="Откатить"
        description="Индекс и рабочие файлы будут восстановлены из HEAD. Новые файлы из списка будут удалены с диска."
        onConfirm={apply}
        onOpenChange={setConfirming}
        open={confirming}
        title="Откатить локальные изменения?"
        tone="danger"
      />
    </SapCard>
  );
}
