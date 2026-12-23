// oxlint-disable effecttsgo/node-builtin-import -- uses lstat (no-follow symlink guard), wx exclusive writes with 0o600/0o700 modes, and sha256/randomUUID without adding FileSystem/Path requirements to IssueTrackerRegistry.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { JiraAttachment } from "./JiraApi.ts";

export const DEFAULT_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const ATTACHMENT_DOWNLOAD_CONCURRENCY = 4;
const MAX_FILENAME_LENGTH = 120;
const MAX_ID_LENGTH = 64;
const ADF_ATTACHMENT_PLACEHOLDER = "_(attachment, open in Jira to view)_";

export interface JiraAttachmentResult {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string | null;
  readonly size: number;
  readonly contentUrl: string;
  readonly thumbnailUrl: string | null;
  readonly status: "downloaded" | "skipped" | "failed";
  readonly localPath?: string | undefined;
  readonly reason?: string | undefined;
}

export interface DownloadIssueAttachmentsInput {
  readonly origin: string;
  readonly issueKey: string;
  readonly attachments: ReadonlyArray<JiraAttachment>;
  readonly download: (
    contentUrl: string,
    maxBytes: number,
  ) => Effect.Effect<
    { readonly bytes: Uint8Array; readonly contentType: string | null },
    { readonly detail: string } | Error
  >;
  readonly cacheDir?: string | undefined;
  readonly maxBytes?: number | undefined;
}

export function sanitizeAttachmentFilename(raw: string): string {
  const base = raw.replaceAll("\\", "/").split("/").pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/gu, "_")
    .trim()
    .replace(/^[.\s]+/u, "")
    .replace(/[.\s]+$/u, "");
  const candidate =
    cleaned.length === 0 || cleaned === "." || cleaned === ".." ? "attachment" : cleaned;
  if (candidate.length <= MAX_FILENAME_LENGTH) return candidate;
  const dot = candidate.lastIndexOf(".");
  if (dot > 0 && candidate.length - dot <= 16) {
    const ext = candidate.slice(dot);
    return `${candidate.slice(0, MAX_FILENAME_LENGTH - ext.length)}${ext}`;
  }
  return candidate.slice(0, MAX_FILENAME_LENGTH);
}

function sanitizeAttachmentId(id: string, contentUrl: string): string {
  const cleaned = id
    .trim()
    .replace(/[^a-zA-Z0-9_-]/gu, "_")
    .slice(0, MAX_ID_LENGTH);
  if (cleaned.length > 0) return cleaned;
  return NodeCrypto.createHash("sha256").update(contentUrl).digest("hex").slice(0, 16);
}

export function attachmentCacheDir(origin: string, issueKey: string, baseDir?: string): string {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  const root = baseDir ?? NodePath.join(NodeOS.tmpdir(), `t3code-jira-attachments-${uid}`);
  const workspaceKey = NodeCrypto.createHash("sha256")
    .update(origin.toLowerCase())
    .digest("hex")
    .slice(0, 16);
  const safeIssueKey =
    issueKey
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/gu, "_") || "ISSUE";
  return NodePath.join(root, workspaceKey, safeIssueKey);
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function errorReason(error: unknown): string {
  if (typeof error === "object" && error !== null && "detail" in error) {
    const detail = error.detail;
    if (typeof detail === "string" && detail.trim().length > 0) return detail.trim();
  }
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  return "Download failed.";
}

async function ensureOwnedDir(dir: string): Promise<string> {
  try {
    await NodeFSP.mkdir(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await NodeFSP.lstat(dir);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error("Attachment cache path is not a regular directory.");
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new Error("Attachment cache directory is not owned by the current user.");
  }
  if ((info.mode & 0o777) !== 0o700) {
    await NodeFSP.chmod(dir, 0o700).catch(() => undefined);
  }
  return NodePath.resolve(dir);
}

function ensureIssueDir(issueDir: string, baseDir?: string) {
  const workspaceDir = NodePath.dirname(issueDir);
  const rootDir = NodePath.dirname(workspaceDir);
  return Effect.tryPromise({
    try: async () => {
      if (baseDir !== undefined) {
        await NodeFSP.mkdir(NodePath.dirname(rootDir), { recursive: true, mode: 0o700 });
      }
      await ensureOwnedDir(rootDir);
      await ensureOwnedDir(workspaceDir);
      return await ensureOwnedDir(issueDir);
    },
    catch: (error) => errorReason(error),
  });
}

function resolveTargetPath(resolvedIssueDir: string, attachment: JiraAttachment): string | null {
  const safeId = sanitizeAttachmentId(attachment.id, attachment.content);
  const safeName = sanitizeAttachmentFilename(attachment.filename);
  const targetPath = NodePath.resolve(resolvedIssueDir, `${safeId}-${safeName}`);
  return targetPath.startsWith(`${resolvedIssueDir}${NodePath.sep}`) ? targetPath : null;
}

function inlineCodeSpan(value: string): string {
  const singleLine = value.replace(/[\r\n]+/gu, " ");
  const maxRun = Math.max(0, ...[...singleLine.matchAll(/`+/gu)].map((match) => match[0].length));
  const ticks = "`".repeat(maxRun + 1);
  const pad = /^`|`$|^ .*[^ ].* $/u.test(singleLine) ? " " : "";
  return `${ticks}${pad}${singleLine}${pad}${ticks}`;
}

export function downloadIssueAttachments(
  input: DownloadIssueAttachmentsInput,
): Effect.Effect<ReadonlyArray<JiraAttachmentResult>> {
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
  if (input.attachments.length === 0) return Effect.succeed([]);

  const issueDir = attachmentCacheDir(input.origin, input.issueKey, input.cacheDir);

  return Effect.forEach(
    input.attachments,
    (attachment): Effect.Effect<JiraAttachmentResult> => {
      const base: Omit<JiraAttachmentResult, "status"> = {
        id: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType ?? null,
        size: attachment.size,
        contentUrl: attachment.content,
        thumbnailUrl: attachment.thumbnail ?? null,
      };

      if (Number.isFinite(attachment.size) && attachment.size > maxBytes) {
        return Effect.succeed({
          ...base,
          status: "skipped",
          reason: `exceeds ${formatAttachmentSize(maxBytes)} limit (${formatAttachmentSize(attachment.size)})`,
        });
      }

      return Effect.gen(function* () {
        const resolvedIssueDir = yield* ensureIssueDir(issueDir, input.cacheDir);
        const targetPath = resolveTargetPath(resolvedIssueDir, attachment);
        if (targetPath === null) {
          return {
            ...base,
            status: "failed",
            reason: "Refusing unsafe attachment path outside cache directory.",
          } satisfies JiraAttachmentResult;
        }

        const existing = yield* Effect.tryPromise({
          try: () => NodeFSP.lstat(targetPath),
          catch: errorReason,
        }).pipe(Effect.option);
        if (Option.isSome(existing)) {
          if (existing.value.isSymbolicLink()) {
            return {
              ...base,
              status: "failed",
              reason: "Refusing to overwrite symlink in attachment cache.",
            } satisfies JiraAttachmentResult;
          }
          if (!existing.value.isFile()) {
            return {
              ...base,
              status: "failed",
              reason: "Refusing to overwrite non-file entry in attachment cache.",
            } satisfies JiraAttachmentResult;
          }
          if (
            Number.isFinite(attachment.size) &&
            attachment.size >= 0 &&
            existing.value.size === attachment.size
          ) {
            return {
              ...base,
              status: "downloaded",
              localPath: targetPath,
            } satisfies JiraAttachmentResult;
          }
        }

        const downloaded = yield* input
          .download(attachment.content, maxBytes)
          .pipe(Effect.mapError(errorReason));
        if (downloaded.bytes.byteLength > maxBytes) {
          return {
            ...base,
            status: "skipped",
            reason: `exceeds ${formatAttachmentSize(maxBytes)} limit (${formatAttachmentSize(downloaded.bytes.byteLength)})`,
          } satisfies JiraAttachmentResult;
        }

        const tempPath = `${targetPath}.${process.pid}.${NodeCrypto.randomUUID()}.tmp`;
        yield* Effect.tryPromise({
          try: async () => {
            try {
              await NodeFSP.writeFile(tempPath, downloaded.bytes, { mode: 0o600, flag: "wx" });
              await NodeFSP.rename(tempPath, targetPath);
            } catch (error) {
              await NodeFSP.unlink(tempPath).catch(() => undefined);
              throw error;
            }
          },
          catch: errorReason,
        });

        return {
          ...base,
          mimeType: base.mimeType ?? downloaded.contentType,
          size: downloaded.bytes.byteLength,
          status: "downloaded",
          localPath: targetPath,
        } satisfies JiraAttachmentResult;
      }).pipe(
        Effect.catch((reason) =>
          Effect.succeed({
            ...base,
            status: "failed",
            reason,
          } satisfies JiraAttachmentResult),
        ),
      );
    },
    { concurrency: ATTACHMENT_DOWNLOAD_CONCURRENCY },
  );
}

function formatInlineAttachment(entry: JiraAttachmentResult): string {
  const kind = entry.mimeType?.toLowerCase().startsWith("image/") ? "image" : "attachment";
  const name = inlineCodeSpan(entry.filename);
  if (entry.status === "downloaded" && entry.localPath !== undefined) {
    return `_(${kind}: ${name} - ${inlineCodeSpan(entry.localPath)})_`;
  }
  const detail = entry.reason ? `${entry.status}: ${entry.reason}` : entry.status;
  return `_(${kind}: ${name} - ${detail}, ${entry.contentUrl})_`;
}

function replaceWikiImages(
  text: string,
  byLowerFilename: ReadonlyMap<string, JiraAttachmentResult>,
): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "!") {
      out += text[index];
      index += 1;
      continue;
    }
    const lineEnd = text.indexOf("\n", index + 1);
    const limit = lineEnd === -1 ? text.length : lineEnd;
    const close = text.indexOf("!", index + 1);
    if (close === -1 || close > limit) {
      out += "!";
      index += 1;
      continue;
    }
    const inside = text.slice(index + 1, close);
    const pipe = inside.indexOf("|");
    const candidateName = (pipe === -1 ? inside : inside.slice(0, pipe)).trim();
    const matched = byLowerFilename.get(candidateName.toLowerCase());
    if (matched === undefined || candidateName.length === 0) {
      out += "!";
      index += 1;
      continue;
    }
    out += formatInlineAttachment(matched);
    index = close + 1;
  }
  return out;
}

function transformOutsideCode(markdown: string, transform: (segment: string) => string): string {
  const lines = markdown.split("\n");
  const out: Array<string> = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (
      fenceChar === null &&
      fenceMatch !== null &&
      !(fenceMatch[1]![0] === "`" && fenceMatch[2]!.includes("`"))
    ) {
      fenceChar = fenceMatch[1]![0]!;
      fenceLen = fenceMatch[1]!.length;
      out.push(line);
      continue;
    }
    if (fenceChar !== null) {
      const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`, "u");
      if (closeRe.test(line)) {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push(line);
      continue;
    }

    let lineOut = "";
    let cursor = 0;
    while (cursor < line.length) {
      const tickStart = line.indexOf("`", cursor);
      if (tickStart === -1) {
        lineOut += transform(line.slice(cursor));
        break;
      }
      lineOut += transform(line.slice(cursor, tickStart));
      let tickEnd = tickStart;
      while (tickEnd < line.length && line[tickEnd] === "`") tickEnd += 1;
      const run = line.slice(tickStart, tickEnd);
      const close = line.indexOf(run, tickEnd);
      if (close === -1) {
        lineOut += run + transform(line.slice(tickEnd));
        break;
      }
      let realClose = close;
      while (
        realClose !== -1 &&
        (line[realClose - 1] === "`" || line[realClose + run.length] === "`")
      ) {
        let next = realClose + run.length;
        while (next < line.length && line[next] === "`") next += 1;
        realClose = line.indexOf(run, next);
      }
      if (realClose === -1) {
        lineOut += run + transform(line.slice(tickEnd));
        break;
      }
      lineOut += line.slice(tickStart, realClose + run.length);
      cursor = realClose + run.length;
    }
    out.push(lineOut);
  }

  return out.join("\n");
}

function formatAttachmentLine(entry: JiraAttachmentResult): string {
  const name = entry.filename.replace(/[\r\n]+/gu, " ");
  const mime = entry.mimeType?.trim() || "application/octet-stream";
  const size = formatAttachmentSize(entry.size);
  const statusPart =
    entry.status === "downloaded" && entry.localPath !== undefined
      ? `\`localPath\`: ${inlineCodeSpan(entry.localPath)}`
      : `${entry.status}: ${(entry.reason ?? "unavailable").replace(/[\r\n]+/gu, " ")}`;
  return `- **${name}** (${inlineCodeSpan(mime)}, ${size}) - ${statusPart} (source: ${entry.contentUrl})`;
}

export function formatBodyWithAttachments(
  body: string,
  attachments: ReadonlyArray<JiraAttachmentResult>,
): string {
  if (attachments.length === 0) return body;

  const byLowerFilename = new Map<string, JiraAttachmentResult>();
  for (const entry of attachments) {
    const key = entry.filename.trim().toLowerCase();
    if (key.length > 0 && !byLowerFilename.has(key)) {
      byLowerFilename.set(key, entry);
    }
  }

  let adfIndex = 0;
  const replaceWiki = (text: string): string =>
    replaceWikiImages(text, byLowerFilename).replace(
      /\[\^([^\]\n]+)\]/gu,
      (match, rawName: string) => {
        const entry = byLowerFilename.get(rawName.trim().toLowerCase());
        return entry === undefined ? match : formatInlineAttachment(entry);
      },
    );
  const enriched = transformOutsideCode(body, (segment) => {
    const parts = segment.split(ADF_ATTACHMENT_PLACEHOLDER);
    let out = replaceWiki(parts[0]!);
    for (let index = 1; index < parts.length; index += 1) {
      const entry = attachments[adfIndex];
      if (entry === undefined) {
        out += ADF_ATTACHMENT_PLACEHOLDER;
      } else {
        adfIndex += 1;
        out += formatInlineAttachment(entry);
      }
      out += replaceWiki(parts[index]!);
    }
    return out;
  });

  const section = ["## Attachments", "", ...attachments.map(formatAttachmentLine)].join("\n");
  return enriched.trim().length === 0 ? section : `${enriched}\n\n${section}`;
}
