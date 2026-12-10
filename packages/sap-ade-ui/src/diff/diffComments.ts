import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";

export type SapDiffCommentSide = "new" | "old";

export interface SapDiffCommentAnchor {
  readonly path: string;
  readonly lineNumber: number;
  readonly endLineNumber?: number | undefined;
  readonly side: SapDiffCommentSide;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly methodOrPart?: string | undefined;
  readonly codeQuote: string;
}

export interface SapDiffCommentDraft extends SapDiffCommentAnchor {
  readonly id: string;
  readonly text: string;
}

export interface SapDiffCommentsMarkdownInput {
  readonly title?: string | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly transport?: string | null | undefined;
  readonly comments: readonly SapDiffCommentDraft[];
}

const MAX_QUOTE_LENGTH = 160;

function normalizeLineQuote(raw: string): string {
  const collapsed = raw.replace(/\r?\n/g, " ").trim();
  if (collapsed.length <= MAX_QUOTE_LENGTH) return collapsed;
  return `${collapsed.slice(0, MAX_QUOTE_LENGTH - 1)}…`;
}

export function extractDiffLineQuote(
  fileDiff: FileDiffMetadata,
  side: SapDiffCommentSide,
  lineNumber: number,
  endLineNumber?: number | undefined,
): string {
  const start = Math.max(1, lineNumber);
  const end = Math.max(start, endLineNumber ?? start);
  const collected: string[] = [];

  for (const hunk of fileDiff.hunks) {
    let addLine = hunk.additionStart;
    let delLine = hunk.deletionStart;
    for (const content of hunk.hunkContent) {
      if (content.type === "context") {
        for (let i = 0; i < content.lines; i += 1) {
          const currentLine = side === "old" ? delLine + i : addLine + i;
          if (currentLine >= start && currentLine <= end) {
            const text =
              side === "old"
                ? (fileDiff.deletionLines[content.deletionLineIndex + i] ??
                  fileDiff.additionLines[content.additionLineIndex + i] ??
                  "")
                : (fileDiff.additionLines[content.additionLineIndex + i] ??
                  fileDiff.deletionLines[content.deletionLineIndex + i] ??
                  "");
            collected.push(text);
          }
        }
        addLine += content.lines;
        delLine += content.lines;
        continue;
      }

      if (side === "old") {
        for (let i = 0; i < content.deletions; i += 1) {
          const currentLine = delLine + i;
          if (currentLine >= start && currentLine <= end) {
            collected.push(fileDiff.deletionLines[content.deletionLineIndex + i] ?? "");
          }
        }
      } else {
        for (let i = 0; i < content.additions; i += 1) {
          const currentLine = addLine + i;
          if (currentLine >= start && currentLine <= end) {
            collected.push(fileDiff.additionLines[content.additionLineIndex + i] ?? "");
          }
        }
      }
      delLine += content.deletions;
      addLine += content.additions;
    }
  }

  if (collected.length === 0) return "";
  const firstNonEmpty = collected.find((line) => line.trim().length > 0) ?? collected[0] ?? "";
  return normalizeLineQuote(firstNonEmpty);
}

export function buildDiffCommentAnchor(input: {
  readonly path: string;
  readonly fileDiff: FileDiffMetadata;
  readonly range: SelectedLineRange;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly methodOrPart?: string | undefined;
}): SapDiffCommentAnchor {
  const viewerSide = input.range.endSide ?? input.range.side ?? "additions";
  const side: SapDiffCommentSide = viewerSide === "deletions" ? "old" : "new";
  const lineNumber = Math.max(1, Math.min(input.range.start, input.range.end));
  const rawEnd = Math.max(lineNumber, Math.max(input.range.start, input.range.end));
  const endLineNumber = rawEnd > lineNumber ? rawEnd : undefined;
  const codeQuote = extractDiffLineQuote(input.fileDiff, side, lineNumber, endLineNumber);
  return {
    path: input.path,
    lineNumber,
    ...(endLineNumber !== undefined ? { endLineNumber } : {}),
    side,
    ...(input.objectType ? { objectType: input.objectType } : {}),
    ...(input.objectName ? { objectName: input.objectName } : {}),
    ...(input.methodOrPart ? { methodOrPart: input.methodOrPart } : {}),
    codeQuote,
  };
}

export function formatDiffCommentLineLabel(
  anchor: Pick<SapDiffCommentAnchor, "lineNumber" | "endLineNumber" | "side">,
): string {
  const rangePart =
    anchor.endLineNumber !== undefined && anchor.endLineNumber > anchor.lineNumber
      ? `${anchor.lineNumber}-${anchor.endLineNumber}`
      : String(anchor.lineNumber);
  return `${rangePart} (${anchor.side})`;
}

export function formatSapDiffCommentsMarkdown(input: SapDiffCommentsMarkdownInput): string {
  const validComments = input.comments.filter((comment) => comment.text.trim().length > 0);
  if (validComments.length === 0) return "";

  const headerContext: string[] = [];
  if (input.target?.type && input.target?.name) {
    headerContext.push(`${input.target.type} ${input.target.name}`);
  } else if (input.title?.trim()) {
    headerContext.push(input.title.trim());
  }
  const transport = input.transport?.trim();
  if (transport) {
    headerContext.push(`запрос ${transport}`);
  }

  const header =
    headerContext.length > 0
      ? `## Замечания по Diff SAP (${headerContext.join(" · ")})`
      : "## Замечания по Diff SAP";

  const lines: string[] = [
    header,
    "Внеси правки по замечаниям ниже и переподготовь публикацию:",
    "",
  ];

  validComments.forEach((comment, index) => {
    const objectLabel =
      comment.objectType && comment.objectName
        ? `${comment.objectType} ${comment.objectName}`
        : comment.objectName ||
          (input.target?.type && input.target?.name
            ? `${input.target.type} ${input.target.name}`
            : "");
    const methodPart = comment.methodOrPart?.trim() ? ` (${comment.methodOrPart.trim()})` : "";
    const lineRange =
      comment.endLineNumber !== undefined && comment.endLineNumber > comment.lineNumber
        ? `${comment.lineNumber}-${comment.endLineNumber}`
        : String(comment.lineNumber);
    const location = `\`${comment.path}:${lineRange}\` (${comment.side})`;
    const titlePrefix = objectLabel
      ? `**${objectLabel}**${methodPart}: `
      : methodPart
        ? `**${comment.methodOrPart?.trim()}**: `
        : "";

    lines.push(`${index + 1}. ${titlePrefix}${location}`);
    if (comment.codeQuote.trim()) {
      const safeQuote = comment.codeQuote.replace(/`/g, "'");
      lines.push(`   > \`${safeQuote}\``);
    }
    const commentLines = comment.text.trim().split(/\r?\n/);
    for (const commentLine of commentLines) {
      lines.push(`   ${commentLine}`);
    }
  });

  return lines.join("\n");
}
