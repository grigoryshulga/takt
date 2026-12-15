import { ChevronDownIcon, ChevronRightIcon, FileTextIcon } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { cn } from "../core/ui/cn";

export interface SapDiffBodySectionProps {
  readonly body?: string | null | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly className?: string | undefined;
}

interface MarkdownTextItem {
  readonly id: string;
  readonly text: string;
}

type MarkdownBlock =
  | {
      readonly id: string;
      readonly kind: "heading";
      readonly level: 1 | 2 | 3 | 4;
      readonly text: string;
    }
  | { readonly id: string; readonly kind: "code"; readonly language: string; readonly code: string }
  | { readonly id: string; readonly kind: "ul"; readonly items: readonly MarkdownTextItem[] }
  | { readonly id: string; readonly kind: "ol"; readonly items: readonly MarkdownTextItem[] }
  | { readonly id: string; readonly kind: "quote"; readonly lines: readonly MarkdownTextItem[] }
  | { readonly id: string; readonly kind: "paragraph"; readonly text: string };

function isSafeHref(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

const INLINE_TOKEN_RE =
  /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*)/g;

function renderInlineMarkdown(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIndex = 0;

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      nodes.push(text.slice(lastIndex, index));
    }
    const key = `${keyPrefix}:${tokenIndex++}`;
    if (match[1]) {
      nodes.push(
        <code
          className="rounded-sm border border-border/40 bg-code px-1 py-0.5 font-mono text-2xs text-foreground"
          key={key}
        >
          {match[1].slice(1, -1)}
        </code>,
      );
    } else if (match[2] && match[3] && match[4]) {
      const label = match[3];
      const href = match[4];
      if (isSafeHref(href)) {
        nodes.push(
          <a
            className="text-primary underline underline-offset-2 hover:text-primary/80"
            href={href}
            key={key}
            rel="noopener noreferrer"
            target="_blank"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key}>{label}</Fragment>);
      }
    } else if (match[5] && match[6]) {
      nodes.push(
        <strong className="font-semibold text-foreground" key={key}>
          {match[6]}
        </strong>,
      );
    } else if (match[7] && match[8]) {
      nodes.push(
        <em className="italic" key={key}>
          {match[8]}
        </em>,
      );
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseListItems(
  lines: readonly string[],
  startIndex: number,
  pattern: RegExp,
  blockId: string,
): { readonly items: readonly MarkdownTextItem[]; readonly nextIndex: number } {
  const items: MarkdownTextItem[] = [];
  let i = startIndex;
  let itemSeq = 0;
  while (i < lines.length) {
    const match = pattern.exec(lines[i] ?? "");
    if (!match?.[1]) break;
    items.push({ id: `${blockId}-item-${itemSeq++}`, text: match[1].trim() });
    i += 1;
  }
  return { items, nextIndex: i };
}

function parseMarkdownBlocks(source: string): readonly MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  let blockSeq = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```(\S*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const language = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test((lines[i] ?? "").trim())) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ id: `code-${blockSeq++}`, kind: "code", language, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4;
      blocks.push({
        id: `heading-${blockSeq++}`,
        kind: "heading",
        level,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const blockId = `ul-${blockSeq++}`;
      const parsed = parseListItems(lines, i, /^\s*[-*]\s+(.+)$/, blockId);
      i = parsed.nextIndex;
      if (parsed.items.length > 0) {
        blocks.push({ id: blockId, kind: "ul", items: parsed.items });
        continue;
      }
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const blockId = `ol-${blockSeq++}`;
      const parsed = parseListItems(lines, i, /^\s*\d+\.\s+(.+)$/, blockId);
      i = parsed.nextIndex;
      if (parsed.items.length > 0) {
        blocks.push({ id: blockId, kind: "ol", items: parsed.items });
        continue;
      }
    }

    if (/^>\s?/.test(trimmed)) {
      const blockId = `quote-${blockSeq++}`;
      const quoteLines: MarkdownTextItem[] = [];
      let lineSeq = 0;
      while (i < lines.length) {
        const match = /^\s*>\s?(.*)$/.exec(lines[i] ?? "");
        if (!match) break;
        quoteLines.push({ id: `${blockId}-line-${lineSeq++}`, text: (match[1] ?? "").trim() });
        i += 1;
      }
      if (quoteLines.length > 0) {
        blocks.push({ id: blockId, kind: "quote", lines: quoteLines });
        continue;
      }
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const current = lines[i] ?? "";
      const currentTrimmed = current.trim();
      if (
        !currentTrimmed ||
        /^```/.test(currentTrimmed) ||
        /^#{1,4}\s+/.test(currentTrimmed) ||
        /^[-*]\s+/.test(currentTrimmed) ||
        /^\d+\.\s+/.test(currentTrimmed) ||
        /^>\s?/.test(currentTrimmed)
      ) {
        break;
      }
      paragraphLines.push(currentTrimmed);
      i += 1;
    }
    if (paragraphLines.length > 0) {
      blocks.push({
        id: `paragraph-${blockSeq++}`,
        kind: "paragraph",
        text: paragraphLines.join(" "),
      });
    } else {
      i += 1;
    }
  }

  return blocks;
}

function extractBodyExcerpt(source: string): string {
  const plain = source
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|\n)\s{0,3}#{1,6}\s+/g, " ")
    .replace(/(^|\n)\s*[-*+]\s+/g, " ")
    .replace(/(^|\n)\s*\d+\.\s+/g, " ")
    .replace(/(^|\n)\s*>\s?/g, " ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain;
}

export function SapDiffBodySection({
  body,
  defaultExpanded = true,
  className,
}: SapDiffBodySectionProps) {
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const trimmed = body?.trim() ?? "";
  if (!trimmed) return null;

  const expanded = userExpanded ?? defaultExpanded;
  const excerpt = extractBodyExcerpt(trimmed);
  const blocks = parseMarkdownBlocks(trimmed);

  return (
    <section
      aria-label="Описание изменений"
      className={cn("shrink-0 px-2.5 pt-2", className)}
      data-expanded={expanded ? "true" : "false"}
      data-slot="sap-diff-body-section"
    >
      <div className="overflow-hidden rounded-md border border-border/60 bg-card/40">
        <button
          aria-expanded={expanded}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-diff-body-toggle"
          onClick={() => setUserExpanded(!expanded)}
          type="button"
        >
          <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
            {expanded ? (
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="shrink-0 font-medium text-foreground">Описание изменений</span>
            {!expanded && excerpt ? (
              <span
                className="min-w-0 flex-1 truncate font-normal text-2xs text-muted-foreground"
                data-slot="sap-diff-body-excerpt"
              >
                {` – ${excerpt}`}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {expanded ? "Свернуть" : "Развернуть"}
          </span>
        </button>

        {expanded ? (
          <div
            className="max-h-56 space-y-2 overflow-y-auto border-border/50 border-t px-3 py-2 text-foreground text-xs leading-relaxed"
            data-slot="sap-diff-body-content"
          >
            {blocks.map((block) => {
              const key = block.id;
              if (block.kind === "heading") {
                const headingClass =
                  block.level === 1
                    ? "font-semibold text-sm text-foreground"
                    : block.level === 2
                      ? "font-semibold text-xs text-foreground"
                      : "font-medium text-xs text-foreground";
                return (
                  <p className={headingClass} key={key}>
                    {renderInlineMarkdown(block.text, key)}
                  </p>
                );
              }
              if (block.kind === "code") {
                return (
                  <pre
                    className="overflow-x-auto rounded-md border border-border/50 bg-code px-2.5 py-1.5 font-mono text-2xs text-foreground leading-relaxed"
                    data-language={block.language || undefined}
                    key={key}
                  >
                    <code>{block.code}</code>
                  </pre>
                );
              }
              if (block.kind === "ul") {
                return (
                  <ul className="list-disc space-y-0.5 pl-4" key={key}>
                    {block.items.map((item) => (
                      <li className="break-words" key={item.id}>
                        {renderInlineMarkdown(item.text, item.id)}
                      </li>
                    ))}
                  </ul>
                );
              }
              if (block.kind === "ol") {
                return (
                  <ol className="list-decimal space-y-0.5 pl-4" key={key}>
                    {block.items.map((item) => (
                      <li className="break-words" key={item.id}>
                        {renderInlineMarkdown(item.text, item.id)}
                      </li>
                    ))}
                  </ol>
                );
              }
              if (block.kind === "quote") {
                return (
                  <blockquote
                    className="rounded-sm border border-border/60 bg-muted/30 px-2.5 py-1.5 text-2xs text-muted-foreground"
                    key={key}
                  >
                    {block.lines.map((line) => (
                      <p className="break-words" key={line.id}>
                        {renderInlineMarkdown(line.text, line.id)}
                      </p>
                    ))}
                  </blockquote>
                );
              }
              return (
                <p className="break-words" key={key}>
                  {renderInlineMarkdown(block.text, key)}
                </p>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
