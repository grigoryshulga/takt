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
} from "./sapPrListFilterModel";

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

function commentAuthorLabel(comment: SapPrComment): string {
  return (
    comment.author?.name?.trim() ||
    comment.author?.login?.trim() ||
    (comment.author?.kind === "agent" || comment.author?.isBot ? "Агент" : "Участник")
  );
}

/**
 * General PR Activity discussion list matching Figma `74` (middle) and Decision #7.
 * Legacy comments without `replyToCommentId` (`unknown`) never render a `Без ответа` badge.
 */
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
    await onSubmitComment({
      body,
      replyToCommentId: replyTarget ? replyTarget.id : null,
    });
    setDraft("");
    setReplyTarget(null);
  });

  const classified = classifySapPrGeneralComments(comments);

  const renderReplyNode = (node: SapPrClassifiedComment, parentId: string, depth: number) => (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-sm border border-border/60 bg-muted/40 px-2.5 py-2",
        depth > 1 && "ml-3",
      )}
      data-answer-state={node.answerState}
      data-comment-id={node.comment.id}
      data-reply-to={parentId}
      data-slot="sap-pr-comment-reply"
      key={node.comment.id}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-2xs text-foreground">
            {commentAuthorLabel(node.comment)}
          </span>
          {node.answerState === "unanswered" ? (
            <SapBadge data-slot="sap-pr-unanswered-badge" size="sm" variant="warning">
              Без ответа
            </SapBadge>
          ) : null}
        </div>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {formatSapPrListTimestamp(node.comment.createdAt)}
        </span>
      </div>
      <SapMarkdown
        className="text-xs text-foreground leading-relaxed"
        data-slot="sap-pr-comment-body"
        text={node.comment.body}
      />
      {onSubmitComment ? (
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
      ) : null}
      {node.directReplies.length > 0 ? (
        <div className="flex flex-col gap-1.5 pt-1">
          {node.directReplies.map((child) => renderReplyNode(child, node.comment.id, depth + 1))}
        </div>
      ) : null}
    </div>
  );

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
      {classified.items.map((item) => {
        const author = commentAuthorLabel(item.comment);
        const time = formatSapPrListTimestamp(item.comment.createdAt);

        return (
          <article
            className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5"
            data-answer-state={item.answerState}
            data-comment-id={item.comment.id}
            data-slot="sap-pr-comment-item"
            key={item.comment.id}
          >
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-semibold text-xs text-foreground">{author}</span>
                {item.answerState === "unanswered" ? (
                  <SapBadge data-slot="sap-pr-unanswered-badge" size="sm" variant="warning">
                    Без ответа
                  </SapBadge>
                ) : null}
              </div>
              {time ? (
                <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{time}</span>
              ) : null}
            </div>

            <SapMarkdown
              className="text-xs text-foreground leading-relaxed"
              data-slot="sap-pr-comment-body"
              text={item.comment.body}
            />

            {item.directReplies.length > 0 ? (
              <div className="flex flex-col gap-1.5 pl-3">
                {item.directReplies.map((reply) => renderReplyNode(reply, item.comment.id, 1))}
              </div>
            ) : null}

            {onSubmitComment ? (
              <div className="pt-0.5">
                <button
                  className="inline-flex cursor-pointer items-center gap-1 text-2xs font-medium text-warning-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  data-slot="sap-pr-comment-reply-btn"
                  onClick={() => setReplyTarget(item.comment)}
                  type="button"
                >
                  <CornerDownLeftIcon aria-hidden className="size-3" />
                  <span>Ответить</span>
                </button>
              </div>
            ) : null}
          </article>
        );
      })}

      {onSubmitComment ? (
        <div className="flex flex-col gap-2 px-3 py-2.5">
          {replyTarget ? (
            <div
              className="flex items-center justify-between gap-2 rounded-sm border border-border/60 bg-muted/40 px-2 py-1 text-2xs text-muted-foreground"
              data-slot="sap-pr-reply-target"
            >
              <span className="truncate">{`Ответ на комментарий: ${commentAuthorLabel(replyTarget)}`}</span>
              <button
                aria-label="Отменить ответ"
                className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                onClick={() => setReplyTarget(null)}
                type="button"
              >
                <XIcon aria-hidden className="size-3" />
              </button>
            </div>
          ) : null}
          <div className="flex min-w-0 items-center gap-2">
            <input
              aria-label="Написать общий комментарий к PR"
              className="h-8 min-w-0 flex-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
              data-slot="sap-pr-comment-input"
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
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
              disabled={draft.trim().length === 0}
              onClick={() => void submitAction.run()}
              pending={submitAction.pending}
              pendingLabel="Отправка…"
              size="compact"
              variant="default"
            >
              Отправить
            </SapButton>
          </div>
          {classified.unknownCount > 0 ? (
            <p className="text-2xs text-muted-foreground" data-slot="sap-pr-legacy-comment-note">
              Архивный комментарий без связи не получает бейдж «Без ответа»
            </p>
          ) : null}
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
