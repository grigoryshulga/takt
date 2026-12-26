export type SapDiffCommentSide = "new" | "old";

export interface SapDiffCommentDraft {
  readonly id: string;
  readonly text: string;
  readonly path: string;
  readonly lineNumber: number;
  readonly endLineNumber?: number | undefined;
  readonly side: SapDiffCommentSide;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly methodOrPart?: string | undefined;
  readonly codeQuote: string;
}

export type SapDiffCommentAnchor = Omit<SapDiffCommentDraft, "id" | "text">;

export function formatSapDiffCommentsMarkdown(input: {
  readonly title?: string | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly transport?: string | null | undefined;
  readonly comments: readonly SapDiffCommentDraft[];
}): string {
  const valid = input.comments.filter((c) => c.text.trim().length > 0);
  if (!valid.length) return "";
  const ctx = [
    input.target?.type && input.target?.name
      ? `${input.target.type} ${input.target.name}`
      : input.title?.trim(),
    input.transport?.trim() ? `запрос ${input.transport.trim()}` : "",
  ].filter(Boolean);
  const lines = [
    ctx.length ? `## Замечания по Diff SAP (${ctx.join(" · ")})` : "## Замечания по Diff SAP",
    "Внеси правки по замечаниям ниже и переподготовь публикацию:",
    "",
  ];
  valid.forEach((c, i) => {
    const obj =
      c.objectType && c.objectName
        ? `${c.objectType} ${c.objectName}`
        : c.objectName ||
          (input.target?.type && input.target?.name
            ? `${input.target.type} ${input.target.name}`
            : "");
    const method = c.methodOrPart?.trim() ? ` (${c.methodOrPart.trim()})` : "";
    const range =
      c.endLineNumber && c.endLineNumber > c.lineNumber
        ? `${c.lineNumber}-${c.endLineNumber}`
        : String(c.lineNumber);
    const prefix = obj ? `**${obj}**${method}: ` : method ? `**${c.methodOrPart?.trim()}**: ` : "";
    lines.push(`${i + 1}. ${prefix}\`${c.path}:${range}\` (${c.side})`);
    if (c.codeQuote.trim()) lines.push(`   > \`${c.codeQuote.replace(/`/g, "'")}\``);
    for (const line of c.text.trim().split(/\r?\n/)) lines.push(`   ${line}`);
  });
  return lines.join("\n");
}
