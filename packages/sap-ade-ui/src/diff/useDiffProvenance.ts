import {
  hydratePartialDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type FileDiffMetadata,
} from "@pierre/diffs";
import {
  orderedDiffFiles,
  pickProposalLifecycleFields,
  readDiffDocument,
  reviewIdentity,
  type DiffApproval,
  type DiffDocument,
  type DiffFileEntry,
  type DiffReviewIdentity,
  type DiffSnapshotPayload,
} from "../core/models";

export interface ParsedDiffFile {
  readonly entry: DiffFileEntry;
  readonly metadata: FileDiffMetadata;
}

export interface ParsedDiffPayload {
  readonly document: DiffDocument;
  readonly rawText: string;
  readonly files: readonly ParsedDiffFile[];
  readonly identity: DiffReviewIdentity | undefined;
  readonly approval: DiffApproval | null | undefined;
  readonly stale: boolean;
  readonly payloadState?: string | undefined;
}

export const normalizeDiffPath = (path: string): string =>
  path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/u, "")
    .replace(/^[ab]\//u, "")
    .replace(/^(?:\.\/|\/)+/u, "");

type SourcePair = {
  readonly oldFile: { readonly contents: string; readonly name: string };
  readonly newFile: { readonly contents: string; readonly name: string };
};

function hydrateOrReconstruct(parsed: FileDiffMetadata, src?: SourcePair): FileDiffMetadata {
  if (!parsed.isPartial) return parsed;
  if (src) {
    try {
      if (
        parsed.type === "change" ||
        parsed.type === "rename-changed" ||
        parsed.type === "rename-pure"
      ) {
        const h = hydratePartialDiff(
          "merge",
          parsed,
          parsed.type === "rename-pure" ? { oldFile: null, newFile: src.newFile } : src,
        );
        if (!h.isPartial) return h;
      }
    } catch {
      /* fallback */
    }
    return parseDiffFromFile(src.oldFile, src.newFile);
  }
  const h = parsed.hunks.length === 1 ? parsed.hunks[0]! : null;
  const isNew = Boolean(
    h && h.deletionCount === 0 && h.deletionStart === 0 && h.additionStart === 1,
  );
  const isDel = Boolean(
    h && h.additionCount === 0 && h.additionStart === 0 && h.deletionStart === 1,
  );
  if (!h || (!isNew && !isDel)) return parsed;
  const lines = isNew ? parsed.additionLines : parsed.deletionLines;
  const parts: string[] = [];
  for (const c of h.hunkContent) {
    const count = c.type === "context" ? c.lines : isNew ? c.additions : c.deletions;
    const start = isNew ? c.additionLineIndex : c.deletionLineIndex;
    if (
      (c.type !== "context" && (isNew ? c.deletions : c.additions) > 0) ||
      start < 0 ||
      start + count > lines.length
    )
      return parsed;
    for (let i = start; i < start + count; i += 1) parts.push(lines[i]!);
  }
  const full = { name: parsed.name, contents: parts.join("") };
  const empty = { name: parsed.name, contents: "" };
  return isNew ? parseDiffFromFile(empty, full) : parseDiffFromFile(full, empty);
}

export function parseDiffPayload(payload: DiffSnapshotPayload): ParsedDiffPayload {
  const document = readDiffDocument(payload.rawText);
  const normalizedFiles: FileDiffMetadata[] = parsePatchFiles(document.patch, {
    throwOnError: true,
  })
    .flatMap((p) => p.files)
    .map((f) => {
      const name = normalizeDiffPath(f.name);
      const prev = f.prevName ? normalizeDiffPath(f.prevName) : undefined;
      if (name === f.name && prev === f.prevName) return f;
      const normPrev = prev && prev !== name ? prev : undefined;
      const { prevName: _d, ...rest } = f;
      return {
        ...rest,
        name,
        type: f.type === "rename-changed" && !normPrev ? "change" : f.type,
        ...(normPrev ? { prevName: normPrev } : {}),
      };
    });

  const headerFiles: DiffFileEntry[] = document.files.length
    ? document.files.map((e) => ({ ...e, path: normalizeDiffPath(e.path) }))
    : normalizedFiles.map((m) => {
        let added = 0;
        let deleted = 0;
        for (const h of m.hunks)
          for (const c of h.hunkContent)
            if (c.type === "change") {
              added += c.additions;
              deleted += c.deletions;
            }
        return {
          path: normalizeDiffPath(m.name),
          status:
            m.type === "new"
              ? "added"
              : m.type === "deleted"
                ? "deleted"
                : m.type === "rename-pure"
                  ? "renamed"
                  : "modified",
          added,
          deleted,
        };
      });

  const { byPath, ordered } = orderedDiffFiles(headerFiles, normalizedFiles);
  if (ordered.length !== normalizedFiles.length)
    throw new Error("Имена файлов в файле .patch и в сводке различаются.");

  const srcMap = new Map<string, SourcePair>();
  for (const [path, before, after] of document.sources ?? payload.sources ?? []) {
    const norm = normalizeDiffPath(path);
    const pair: SourcePair = {
      oldFile: { contents: before, name: norm },
      newFile: { contents: after, name: norm },
    };
    srcMap.set(norm, pair);
    if (!srcMap.has(norm.toLowerCase())) srcMap.set(norm.toLowerCase(), pair);
  }
  const getSrc = (p?: string) => (p ? (srcMap.get(p) ?? srcMap.get(p.toLowerCase())) : undefined);

  const files = ordered.flatMap((entry) => {
    const parsed = byPath.get(entry.path);
    const src =
      getSrc(entry.path) ??
      getSrc(parsed?.prevName ? normalizeDiffPath(parsed.prevName) : undefined);
    return parsed
      ? [{ entry, metadata: hydrateOrReconstruct(parsed, src) }]
      : src
        ? [{ entry, metadata: parseDiffFromFile(src.oldFile, src.newFile) }]
        : [];
  });

  const approval =
    document.approval && payload.approval
      ? { ...document.approval, ...pickProposalLifecycleFields(payload.approval) }
      : (document.approval ?? payload.approval);
  return {
    document: { ...document, ...pickProposalLifecycleFields(payload) },
    rawText: payload.rawText,
    files,
    identity: reviewIdentity(document) ?? reviewIdentity(payload),
    approval,
    stale: payload.stale === true || document.stale === true || payload.state === "stale",
    ...(payload.state ? { payloadState: payload.state } : {}),
  };
}
