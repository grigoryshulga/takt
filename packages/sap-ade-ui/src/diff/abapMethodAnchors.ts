import type { FileDiffMetadata } from "@pierre/diffs";
import type { AbapOutlineNode } from "../navigation/abapOutlineTypes";
import type {
  NormalizedAbapUnitMethod,
  NormalizedAbapUnitResult,
} from "../inspector/abapUnitModel";

export type AbapMethodOutlineNode = Pick<AbapOutlineNode, "name" | "kind" | "line"> &
  Partial<
    Pick<
      AbapOutlineNode,
      "endLine" | "definitionLine" | "implementationLine" | "implementationEndLine"
    >
  > & {
    readonly children?: readonly AbapMethodOutlineNode[] | undefined;
  };

export interface AbapMethodAnchor {
  readonly name: string;
  readonly normalizedName: string;
  readonly line: number;
  readonly endLine?: number | undefined;
  readonly source: "outline" | "fallback";
}

export interface MethodUnitBadgeSummary {
  readonly methodName: string;
  readonly normalizedName: string;
  readonly line: number;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly status: "passed" | "failed";
  readonly testMethods: readonly NormalizedAbapUnitMethod[];
}

const METHOD_RE =
  /^\s*METHOD\s+((?:\/[A-Za-z0-9_]+\/)?[A-Za-z_][A-Za-z0-9_~/]*)(?:\s*\.\s*(?:".*)?|\s+BY\s+DATABASE\s+(?:PROCEDURE|FUNCTION)\b.*)$/i;
const TEST_PREFIXES = [
  "test_should_",
  "should_fail_",
  "should_",
  "test_",
  "unit_",
  "when_",
  "ut_",
  "t_",
] as const;
const posNum = (...vals: readonly (number | undefined)[]) =>
  vals.find((v): v is number => typeof v === "number" && v > 0);

export const normalizeAbapMethodName = (name: string): string =>
  name.trim().toLowerCase().replace(/\s+/g, "");

export function extractAbapMethodAnchors(input: {
  readonly fileDiff: FileDiffMetadata;
  readonly outlineNodes?: readonly AbapMethodOutlineNode[] | null | undefined;
}): readonly AbapMethodAnchor[] {
  const anchors: AbapMethodAnchor[] = [];
  const seen = new Set<string>();
  const walk = (nodes: readonly AbapMethodOutlineNode[]) => {
    for (const n of nodes) {
      const line =
        n.kind === "method" && n.name.trim()
          ? posNum(n.implementationLine, n.definitionLine, n.line)
          : undefined;
      if (line !== undefined) {
        const name = n.name.trim();
        const normalizedName = normalizeAbapMethodName(name);
        const key = `${normalizedName}:${line}`;
        if (!seen.has(key)) {
          seen.add(key);
          const endLine = posNum(n.implementationEndLine, n.endLine);
          anchors.push({
            name,
            normalizedName,
            line,
            ...(endLine ? { endLine } : {}),
            source: "outline",
          });
        }
      }
      if (n.children?.length) walk(n.children);
    }
  };
  if (input.outlineNodes?.length) walk(input.outlineNodes);
  const outlineNames = new Set(anchors.map((a) => a.normalizedName));
  const check = (t: string, line: number) => {
    const s = t.trim();
    const m =
      !s || s.startsWith("*") || s.startsWith('"')
        ? null
        : (METHOD_RE.exec(s)?.[1]?.trim() ?? null);
    if (!m) return;
    const normalizedName = normalizeAbapMethodName(m);
    const key = `${normalizedName}:${line}`;
    if (!outlineNames.has(normalizedName) && !seen.has(key)) {
      seen.add(key);
      anchors.push({ name: m, normalizedName, line, source: "fallback" });
    }
  };
  const { hunks, additionLines, isPartial } = input.fileDiff;
  if (isPartial && hunks.length) {
    for (const h of hunks) {
      let line = h.additionStart;
      for (const c of h.hunkContent) {
        const count = c.type === "context" ? c.lines : c.additions;
        for (let i = 0; i < count; i += 1)
          check(additionLines[c.additionLineIndex + i] ?? "", line + i);
        line += count;
      }
    }
  } else additionLines.forEach((t, i) => check(t, i + 1));
  return anchors.sort((a, b) => a.line - b.line);
}

export function matchUnitTestsToMethods(input: {
  readonly anchors: readonly AbapMethodAnchor[];
  readonly unitResult: NormalizedAbapUnitResult | null | undefined;
}): {
  readonly badgesByLine: ReadonlyMap<number, MethodUnitBadgeSummary>;
  readonly targetMethodByTestKey: ReadonlyMap<string, string>;
} {
  const badgesByLine = new Map<number, MethodUnitBadgeSummary>();
  const targetMethodByTestKey = new Map<string, string>();
  const allMethods = input.unitResult?.allMethods ?? [];
  if (!input.anchors.length || !allMethods.length) return { badgesByLine, targetMethodByTestKey };

  const grouped = new Map<
    number,
    { anchor: AbapMethodAnchor; tests: NormalizedAbapUnitMethod[] }
  >();
  for (const tm of allMethods) {
    const raw = normalizeAbapMethodName(tm.name);
    const stripped = TEST_PREFIXES.reduce(
      (acc, p) =>
        acc === raw && raw.startsWith(p) && raw.length > p.length ? raw.slice(p.length) : acc,
      raw,
    );
    const hay = `${tm.message ?? ""} ${tm.detail ?? ""}`.toLowerCase();
    let best: AbapMethodAnchor | null = null;
    let bestScore = 0;
    for (const a of input.anchors) {
      const bare = a.normalizedName.includes("~")
        ? a.normalizedName.slice(a.normalizedName.lastIndexOf("~") + 1)
        : a.normalizedName;
      if (!bare) continue;
      const score =
        raw === a.normalizedName || raw === bare
          ? 1000 + bare.length
          : stripped === a.normalizedName || stripped === bare
            ? 900 + bare.length
            : stripped.startsWith(`${bare}_`)
              ? 700 + bare.length
              : raw.includes(`_${bare}_`) || raw.endsWith(`_${bare}`)
                ? 500 + bare.length
                : bare.length >= 4 && raw.includes(bare)
                  ? 300 + bare.length
                  : hay.includes(`=>${bare}`) || hay.includes(`method ${bare}`)
                    ? 200 + bare.length
                    : 0;
      if (score > bestScore) {
        bestScore = score;
        best = a;
      }
    }
    if (!best) continue;
    targetMethodByTestKey.set(tm.key, best.name);
    const g = grouped.get(best.line) ?? { anchor: best, tests: [] };
    g.tests.push(tm);
    grouped.set(best.line, g);
  }
  for (const [line, { anchor, tests }] of grouped) {
    const failed = tests.filter((t) => t.status === "failed").length;
    const skipped = tests.filter((t) => t.status === "skipped").length;
    badgesByLine.set(line, {
      methodName: anchor.name,
      normalizedName: anchor.normalizedName,
      line,
      total: tests.length,
      passed: tests.length - failed - skipped,
      failed,
      skipped,
      status: failed > 0 ? "failed" : "passed",
      testMethods: tests,
    });
  }
  return { badgesByLine, targetMethodByTestKey };
}

export const formatMethodUnitBadgeLabel = (
  b: Pick<MethodUnitBadgeSummary, "passed" | "failed" | "total" | "status">,
): string => `${b.status === "failed" ? "×" : "✓"} ${b.passed}/${b.total}`;
