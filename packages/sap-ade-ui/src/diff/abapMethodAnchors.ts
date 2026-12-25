import type { FileDiffMetadata } from "@pierre/diffs";
import type { AbaplintOutlineNode } from "../abaplint/abaplintTypes";
import type {
  NormalizedAbapUnitMethod,
  NormalizedAbapUnitResult,
} from "../inspector/abapUnitModel";

/**
 * Structural subset matching both legacy `AbaplintOutlineNode` and `#129` (`takt!275`)
 * `sap.navigation.outline` nodes so this module integrates cleanly with zero merge conflicts.
 */
export type AbapMethodOutlineNode = Pick<AbaplintOutlineNode, "name" | "kind" | "line"> &
  Partial<
    Pick<
      AbaplintOutlineNode,
      "endLine" | "definitionLine" | "implementationLine" | "implementationEndLine"
    >
  > & {
    readonly children?: readonly AbapMethodOutlineNode[] | undefined;
  };

export interface AbapMethodAnchor {
  readonly name: string;
  readonly normalizedName: string;
  /** 1-based line number on the new/addition side. */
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

const METHOD_HEADER_RE =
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

export function normalizeAbapMethodName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

function stripMethodInterfaceQualifier(normalizedName: string): string {
  const tilde = normalizedName.lastIndexOf("~");
  return tilde >= 0 ? normalizedName.slice(tilde + 1) : normalizedName;
}

function collectOutlineMethodAnchors(
  nodes: readonly AbapMethodOutlineNode[],
  out: AbapMethodAnchor[],
  seenKeys: Set<string>,
): void {
  for (const node of nodes) {
    if (node.kind === "method" && node.name.trim()) {
      const resolvedLine =
        (typeof node.implementationLine === "number" && node.implementationLine > 0
          ? node.implementationLine
          : undefined) ??
        (typeof node.definitionLine === "number" && node.definitionLine > 0
          ? node.definitionLine
          : undefined) ??
        (typeof node.line === "number" && node.line > 0 ? node.line : undefined);
      if (resolvedLine !== undefined) {
        const name = node.name.trim();
        const normalizedName = normalizeAbapMethodName(name);
        const key = `${normalizedName}:${resolvedLine}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          const endLine =
            typeof node.implementationEndLine === "number" && node.implementationEndLine > 0
              ? node.implementationEndLine
              : typeof node.endLine === "number" && node.endLine > 0
                ? node.endLine
                : undefined;
          out.push({
            name,
            normalizedName,
            line: resolvedLine,
            ...(endLine !== undefined ? { endLine } : {}),
            source: "outline",
          });
        }
      }
    }
    if (node.children && node.children.length > 0) {
      collectOutlineMethodAnchors(node.children, out, seenKeys);
    }
  }
}

function parseMethodHeaderFromLine(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("*") || trimmed.startsWith('"')) return null;
  const match = METHOD_HEADER_RE.exec(trimmed);
  return match?.[1]?.trim() ?? null;
}

function extractFallbackMethodAnchors(
  fileDiff: FileDiffMetadata,
  existingByName: ReadonlySet<string>,
): AbapMethodAnchor[] {
  const anchors: AbapMethodAnchor[] = [];
  const seenKeys = new Set<string>();
  const { hunks, additionLines } = fileDiff;

  const pushAnchor = (name: string, line: number) => {
    const normalizedName = normalizeAbapMethodName(name);
    if (existingByName.has(normalizedName)) return;
    const key = `${normalizedName}:${line}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    anchors.push({
      name,
      normalizedName,
      line,
      source: "fallback",
    });
  };

  if (!fileDiff.isPartial && additionLines.length > 0) {
    for (let i = 0; i < additionLines.length; i += 1) {
      const methodName = parseMethodHeaderFromLine(additionLines[i] ?? "");
      if (methodName) pushAnchor(methodName, i + 1);
    }
    return anchors;
  }

  if (hunks.length > 0) {
    for (const hunk of hunks) {
      let addLine = hunk.additionStart;
      for (const content of hunk.hunkContent) {
        if (content.type === "context") {
          for (let i = 0; i < content.lines; i += 1) {
            const text = additionLines[content.additionLineIndex + i] ?? "";
            const methodName = parseMethodHeaderFromLine(text);
            if (methodName) pushAnchor(methodName, addLine + i);
          }
          addLine += content.lines;
          continue;
        }
        for (let i = 0; i < content.additions; i += 1) {
          const text = additionLines[content.additionLineIndex + i] ?? "";
          const methodName = parseMethodHeaderFromLine(text);
          if (methodName) pushAnchor(methodName, addLine + i);
        }
        addLine += content.additions;
      }
    }
    return anchors;
  }

  for (let i = 0; i < additionLines.length; i += 1) {
    const methodName = parseMethodHeaderFromLine(additionLines[i] ?? "");
    if (methodName) pushAnchor(methodName, i + 1);
  }
  return anchors;
}

/**
 * Extracts `METHOD <name>.` anchors from tree-sitter outline nodes (when provided by `#129`)
 * with a deterministic fallback parser over the diff lines when outline data is absent or loading.
 */
export function extractAbapMethodAnchors(input: {
  readonly fileDiff: FileDiffMetadata;
  readonly outlineNodes?: readonly AbapMethodOutlineNode[] | null | undefined;
}): readonly AbapMethodAnchor[] {
  const anchors: AbapMethodAnchor[] = [];
  const seenKeys = new Set<string>();
  if (input.outlineNodes && input.outlineNodes.length > 0) {
    collectOutlineMethodAnchors(input.outlineNodes, anchors, seenKeys);
  }
  const outlineNames = new Set(anchors.map((anchor) => anchor.normalizedName));
  const fallback = extractFallbackMethodAnchors(input.fileDiff, outlineNames);
  return [...anchors, ...fallback].sort((left, right) => left.line - right.line);
}

function stripTestPrefix(name: string): string {
  for (const prefix of TEST_PREFIXES) {
    if (name.startsWith(prefix) && name.length > prefix.length) {
      return name.slice(prefix.length);
    }
  }
  return name;
}

function matchAnchorForTestMethod(
  testMethod: NormalizedAbapUnitMethod,
  anchors: readonly AbapMethodAnchor[],
): AbapMethodAnchor | null {
  if (anchors.length === 0) return null;
  const rawTestName = normalizeAbapMethodName(testMethod.name);
  const strippedTestName = stripTestPrefix(rawTestName);
  const haystack = `${testMethod.message ?? ""} ${testMethod.detail ?? ""}`.toLowerCase();

  let bestAnchor: AbapMethodAnchor | null = null;
  let bestScore = 0;

  for (const anchor of anchors) {
    const bare = stripMethodInterfaceQualifier(anchor.normalizedName);
    if (!bare) continue;
    let score = 0;

    if (rawTestName === anchor.normalizedName || rawTestName === bare) {
      score = 1000 + bare.length;
    } else if (strippedTestName === anchor.normalizedName || strippedTestName === bare) {
      score = 900 + bare.length;
    } else if (strippedTestName.startsWith(`${bare}_`) || strippedTestName === bare) {
      score = 700 + bare.length;
    } else if (rawTestName.includes(`_${bare}_`) || rawTestName.endsWith(`_${bare}`)) {
      score = 500 + bare.length;
    } else if (rawTestName.includes(bare) && bare.length >= 4) {
      score = 300 + bare.length;
    } else if (haystack.includes(`=>${bare}`) || haystack.includes(`method ${bare}`)) {
      score = 200 + bare.length;
    }

    if (score > bestScore) {
      bestScore = score;
      bestAnchor = anchor;
    }
  }

  return bestAnchor;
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
  if (input.anchors.length === 0 || allMethods.length === 0) {
    return { badgesByLine, targetMethodByTestKey };
  }

  const grouped = new Map<
    number,
    { anchor: AbapMethodAnchor; tests: NormalizedAbapUnitMethod[] }
  >();

  for (const testMethod of allMethods) {
    const matched = matchAnchorForTestMethod(testMethod, input.anchors);
    if (!matched) continue;
    targetMethodByTestKey.set(testMethod.key, matched.name);
    const existing = grouped.get(matched.line);
    if (existing) {
      existing.tests.push(testMethod);
    } else {
      grouped.set(matched.line, { anchor: matched, tests: [testMethod] });
    }
  }

  for (const [line, entry] of grouped) {
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    for (const test of entry.tests) {
      if (test.status === "failed") failed += 1;
      else if (test.status === "skipped") skipped += 1;
      else passed += 1;
    }
    badgesByLine.set(line, {
      methodName: entry.anchor.name,
      normalizedName: entry.anchor.normalizedName,
      line,
      total: entry.tests.length,
      passed,
      failed,
      skipped,
      status: failed > 0 ? "failed" : "passed",
      testMethods: entry.tests,
    });
  }

  return { badgesByLine, targetMethodByTestKey };
}

export function formatMethodUnitBadgeLabel(
  badge: Pick<MethodUnitBadgeSummary, "passed" | "failed" | "total" | "status">,
): string {
  return badge.status === "failed"
    ? `× ${badge.passed}/${badge.total}`
    : `✓ ${badge.passed}/${badge.total}`;
}
