import { CornerDownLeftIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { SapPrComment } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapMarkdown } from "../core/ui/SapMarkdown";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  classifySapPrGeneralComments,
  formatSapPrListTimestamp,
  type SapPrClassifiedComment,
} from "./sapPrFormatting";

export interface SapPrActivityCommentsProps {
  readonly comments: readonly SapPrComment[];
  readonly onSubmitComment?:
    | ((input: {
        readonly body: string;
        readonly replyToCommentId?: string | null | undefined;
      }) => Promise<void> | void)
    | undefined;
  readonly className?: string | undefined;
}

const authorOf = (c: SapPrComment) =>
  c.author?.name?.trim() ||
  c.author?.login?.trim() ||
  (c.author?.kind === "agent" || c.author?.isBot ? "Агент" : "Участник");

export function SapPrActivityComments({
  comments,
  onSubmitComment,
  className,
}: SapPrActivityCommentsProps) {
  const [replyTarget, setReplyTarget] = useState<SapPrComment | null>(null);
  const [draft, setDraft] = useState("");
  const submitAction = useAsyncAction(async () => {
    const body = draft.trim();
    if (!body || !onSubmitComment) return;
    await onSubmitComment({ body, replyToCommentId: replyTarget ? replyTarget.id : null });
    setDraft("");
    setReplyTarget(null);
  });

  const classified = classifySapPrGeneralComments(comments);

  const renderNode = (node: SapPrClassifiedComment, parentId: string | null, depth: number) => {
    const isRoot = parentId === null;
    const Tag = isRoot ? "article" : "div";
    const time = formatSapPrListTimestamp(node.comment.createdAt);
    return (
      <Tag
        className={cn(
          "flex min-w-0 flex-col",
          isRoot
            ? "gap-1.5 px-3 py-2.5"
            : "gap-1 rounded-sm border border-border/60 bg-muted/40 px-2.5 py-2",
          depth > 1 && "ml-3",
        )}
        data-answer-state={node.answerState}
        data-comment-id={node.comment.id}
        data-reply-to={parentId ?? undefined}
        data-slot={isRoot ? "sap-pr-comment-item" : "sap-pr-comment-reply"}
        key={node.comment.id}
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "truncate text-foreground",
                isRoot ? "font-semibold text-xs" : "font-medium text-2xs",
              )}
            >
              {authorOf(node.comment)}
            </span>
            {node.answerState === "unanswered" && (
              <SapBadge data-slot="sap-pr-unanswered-badge" size="sm" variant="warning">
                Без ответа
              </SapBadge>
            )}
          </div>
          {time && (
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{time}</span>
          )}
        </div>
        <SapMarkdown
          className="text-xs text-foreground leading-relaxed"
          data-slot="sap-pr-comment-body"
          text={node.comment.body}
        />
        {isRoot && node.directReplies.length > 0 && (
          <div className="flex flex-col gap-1.5 pl-3">
            {node.directReplies.map((r) => renderNode(r, node.comment.id, 1))}
          </div>
        )}
        {onSubmitComment && (
          <div className="pt-0.5">
            <button
              className="inline-flex cursor-pointer items-center gap-1 text-2xs font-medium text-warning-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              data-slot="sap-pr-comment-reply-btn"
              onClick={() => setReplyTarget(node.comment)}
              type="button"
            >
              <CornerDownLeftIcon aria-hidden className="size-3" />
              <span>Ответить</span>
            </button>
          </div>
        )}
        {!isRoot && node.directReplies.length > 0 && (
          <div className="flex flex-col gap-1.5 pt-1">
            {node.directReplies.map((r) => renderNode(r, node.comment.id, depth + 1))}
          </div>
        )}
      </Tag>
    );
  };

  return (
    <section
      aria-label="Комментарии PR"
      className={cn(
        "flex min-w-0 flex-col divide-y divide-border/50 rounded-[var(--control-radius)] border border-border/60 bg-background",
        className,
      )}
      data-slot="sap-pr-activity-comments"
      data-unanswered-count={classified.unansweredCount}
      data-unknown-count={classified.unknownCount}
    >
      {classified.items.map((item) => renderNode(item, null, 0))}

      {onSubmitComment ? (
        <div className="flex flex-col gap-2 px-3 py-2.5">
          {replyTarget && (
            <div
              className="flex items-center justify-between gap-2 rounded-sm border border-border/60 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground"
              data-slot="sap-pr-reply-target"
            >
              <span className="truncate">{`Ответ на комментарий: ${authorOf(replyTarget)}`}</span>
              <button
                aria-label="Отменить ответ"
                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                onClick={() => setReplyTarget(null)}
                type="button"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </div>
          )}
          <div className="flex min-w-0 items-center gap-2">
            <input
              aria-label="Написать общий комментарий к PR"
              className="h-8 min-w-0 flex-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              data-slot="sap-pr-comment-input"
              onChange={(e) => setDraft(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void submitAction.run();
                }
              }}
              placeholder="Написать общий комментарий к PR…"
              type="text"
              value={draft}
            />
            <SapButton
              actionStatus={submitAction.status}
              data-slot="sap-pr-comment-submit"
              disabled={!draft.trim()}
              onClick={() => void submitAction.run()}
              pending={submitAction.pending}
              pendingLabel="Отправка…"
              size="compact"
              variant="default"
            >
              Отправить
            </SapButton>
          </div>
          {classified.unknownCount > 0 && (
            <p className="text-2xs text-muted-foreground" data-slot="sap-pr-legacy-comment-note">
              Архивный комментарий без связи не получает бейдж «Без ответа»
            </p>
          )}
        </div>
      ) : classified.unknownCount > 0 ? (
        <div
          className="px-3 py-2 text-2xs text-muted-foreground"
          data-slot="sap-pr-legacy-comment-note"
        >
          Архивный комментарий без связи не получает бейдж «Без ответа»
        </div>
      ) : null}
    </section>
  );
}
