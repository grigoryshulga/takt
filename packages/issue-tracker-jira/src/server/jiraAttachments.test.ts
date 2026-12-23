// oxlint-disable effecttsgo/node-builtin-import -- tests jiraAttachments symlink guards and temp-dir cleanup directly on the filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { JiraAttachment } from "./JiraApi.ts";
import {
  attachmentCacheDir,
  downloadIssueAttachments,
  formatAttachmentSize,
  formatBodyWithAttachments,
  sanitizeAttachmentFilename,
  type JiraAttachmentResult,
} from "./jiraAttachments.ts";

const tempDirs: Array<string> = [];

async function makeTempDir(): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-jira-att-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

const att = (overrides: Partial<JiraAttachment> = {}): JiraAttachment => ({
  id: "1001",
  filename: "screenshot.png",
  mimeType: "image/png",
  size: 5,
  content: "https://jira.example.com/rest/api/2/attachment/content/1001",
  thumbnail: null,
  ...overrides,
});

describe("jiraAttachments", () => {
  it("sanitizes filenames against path traversal, control chars, and excessive length", () => {
    expect(sanitizeAttachmentFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeAttachmentFilename("..\\..\\windows\\system32\\cmd.exe")).toBe("cmd.exe");
    expect(sanitizeAttachmentFilename(".")).toBe("attachment");
    expect(sanitizeAttachmentFilename("..")).toBe("attachment");
    expect(sanitizeAttachmentFilename("   ")).toBe("attachment");
    expect(sanitizeAttachmentFilename("a/b/c/")).toBe("attachment");
    expect(sanitizeAttachmentFilename(".hidden")).toBe("hidden");
    expect(sanitizeAttachmentFilename('file\x00name<>:"|?*.png')).toBe("file_name_______.png");
    expect(sanitizeAttachmentFilename("отчёт (1).pdf")).toBe("отчёт (1).pdf");

    const longName = `${"a".repeat(200)}.png`;
    const sanitized = sanitizeAttachmentFilename(longName);
    expect(sanitized.length).toBe(120);
    expect(sanitized.endsWith(".png")).toBe(true);
  });

  it("isolates cache directories by site origin and issue key", () => {
    const base = "/tmp/jira-cache";
    const a = attachmentCacheDir("https://acme.test/jira-a", "lt-1", base);
    const b = attachmentCacheDir("https://acme.test/jira-b", "lt-1", base);
    const c = attachmentCacheDir("https://acme.test/jira-a", "LT-1", base);
    expect(a).not.toBe(b);
    expect(a).toBe(c);
    expect(a.endsWith(NodePath.join(NodePath.sep, "LT-1"))).toBe(true);
  });

  it("formats byte sizes cleanly", () => {
    expect(formatAttachmentSize(0)).toBe("0 B");
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(1536)).toBe("1.5 KB");
    expect(formatAttachmentSize(20 * 1024 * 1024)).toBe("20.0 MB");
    expect(formatAttachmentSize(-1)).toBe("unknown size");
  });

  it.effect(
    "downloads attachments idempotently, skips oversize files, isolates partial failures, and refuses symlinks",
    () =>
      Effect.gen(function* () {
        const cacheDir = yield* Effect.promise(makeTempDir);
        const downloads: Array<string> = [];
        const payload = new Uint8Array([1, 2, 3, 4, 5]);
        const issueDir = attachmentCacheDir("https://jira.example.com/jira", "LT-10", cacheDir);
        const symlinkTarget = NodePath.join(issueDir, "sym-link.txt");

        const first = yield* downloadIssueAttachments({
          origin: "https://jira.example.com/jira",
          issueKey: "LT-10",
          cacheDir,
          maxBytes: 10,
          attachments: [
            att({ id: "1", filename: "../evil/screen.png", size: 5 }),
            att({
              id: "2",
              filename: "too-big.zip",
              mimeType: "application/zip",
              size: 11,
              content: "https://jira.example.com/rest/api/2/attachment/content/2",
            }),
            att({
              id: "3",
              filename: "broken.pdf",
              mimeType: "application/pdf",
              size: 4,
              content: "https://jira.example.com/rest/api/2/attachment/content/3",
            }),
            att({
              id: "4",
              filename: "actual-big.bin",
              mimeType: "application/octet-stream",
              size: 5,
              content: "https://jira.example.com/rest/api/2/attachment/content/4",
            }),
            att({
              id: "sym",
              filename: "link.txt",
              mimeType: "text/plain",
              size: 5,
              content: "https://jira.example.com/rest/api/2/attachment/content/sym",
            }),
          ],
          download: (url) => {
            downloads.push(url);
            if (url.endsWith("/3")) {
              return Effect.fail({ detail: "HTTP 403 Forbidden" });
            }
            if (url.endsWith("/4")) {
              return Effect.succeed({
                bytes: new Uint8Array(12),
                contentType: "application/octet-stream",
              });
            }
            return Effect.succeed({ bytes: payload, contentType: "image/png" });
          },
        });

        expect(first[0]).toMatchObject({ status: "downloaded", id: "1" });
        expect(first[0]?.localPath?.startsWith(issueDir + NodePath.sep)).toBe(true);
        expect(NodePath.basename(first[0]!.localPath!)).toBe("1-screen.png");
        const diskBytes = yield* Effect.promise(() => NodeFSP.readFile(first[0]!.localPath!));
        expect(new Uint8Array(diskBytes)).toEqual(payload);

        expect(first[1]).toMatchObject({
          status: "skipped",
          reason: "exceeds 10 B limit (11 B)",
        });
        expect(first[2]).toMatchObject({ status: "failed", reason: "HTTP 403 Forbidden" });
        expect(first[3]).toMatchObject({
          status: "skipped",
          reason: "exceeds 10 B limit (12 B)",
        });
        expect(downloads).not.toContain("https://jira.example.com/rest/api/2/attachment/content/2");

        // Second run reuses the cached file for id 1 without re-downloading.
        const secondDownloads: Array<string> = [];
        const second = yield* downloadIssueAttachments({
          origin: "https://jira.example.com/jira",
          issueKey: "LT-10",
          cacheDir,
          maxBytes: 10,
          attachments: [att({ id: "1", filename: "../evil/screen.png", size: 5 })],
          download: (url) => {
            secondDownloads.push(url);
            return Effect.succeed({ bytes: payload, contentType: "image/png" });
          },
        });
        expect(secondDownloads).toEqual([]);
        expect(second[0]).toMatchObject({ status: "downloaded", localPath: first[0]!.localPath });

        // Replace target with symlink and confirm refusal.
        yield* Effect.promise(() => NodeFSP.rm(symlinkTarget, { force: true }));
        yield* Effect.promise(() => NodeFSP.symlink("/etc/passwd", symlinkTarget));
        const symlinkResult = yield* downloadIssueAttachments({
          origin: "https://jira.example.com/jira",
          issueKey: "LT-10",
          cacheDir,
          maxBytes: 10,
          attachments: [
            att({
              id: "sym",
              filename: "link.txt",
              mimeType: "text/plain",
              size: 5,
              content: "https://jira.example.com/rest/api/2/attachment/content/sym",
            }),
          ],
          download: () => Effect.succeed({ bytes: payload, contentType: "text/plain" }),
        });
        expect(symlinkResult[0]).toMatchObject({
          status: "failed",
          reason: "Refusing to overwrite symlink in attachment cache.",
        });
      }),
  );

  it("enriches ADF placeholders and wiki embeds outside code while preserving extra placeholders", () => {
    const entries: ReadonlyArray<JiraAttachmentResult> = [
      {
        id: "1",
        filename: "screen.png",
        mimeType: "image/png",
        size: 2048,
        contentUrl: "https://jira.example.com/content/1",
        thumbnailUrl: null,
        status: "downloaded",
        localPath: "/tmp/cache/1-screen.png",
      },
      {
        id: "2",
        filename: "spec.pdf",
        mimeType: "application/pdf",
        size: 4096,
        contentUrl: "https://jira.example.com/content/2",
        thumbnailUrl: null,
        status: "failed",
        reason: "HTTP 500",
      },
    ];

    expect(formatBodyWithAttachments("plain body", [])).toBe("plain body");

    const adfBody = [
      "First: _(attachment, open in Jira to view)_",
      "Second: _(attachment, open in Jira to view)_",
      "Third: _(attachment, open in Jira to view)_",
      "Inline `_(attachment, open in Jira to view)_` stays.",
      "```md\n_(attachment, open in Jira to view)_\n!screen.png!\n```",
    ].join("\n\n");
    const enrichedAdf = formatBodyWithAttachments(adfBody, entries);
    expect(enrichedAdf).toContain("_(image: `screen.png` - `/tmp/cache/1-screen.png`)_");
    expect(enrichedAdf).toContain(
      "_(attachment: `spec.pdf` - failed: HTTP 500, https://jira.example.com/content/2)_",
    );
    expect(enrichedAdf).toContain("Third: _(attachment, open in Jira to view)_");
    expect(enrichedAdf).toContain("Inline `_(attachment, open in Jira to view)_` stays.");
    expect(enrichedAdf).toContain("```md\n_(attachment, open in Jira to view)_\n!screen.png!\n```");
    expect(enrichedAdf).toContain("## Attachments");
    expect(enrichedAdf).toContain("`localPath`: `/tmp/cache/1-screen.png`");
    expect(enrichedAdf).toContain("failed: HTTP 500");

    const wikiBody = "Done! Check !screen.png|thumbnail! and [^spec.pdf] plus [^unknown.txt].";
    const enrichedWiki = formatBodyWithAttachments(wikiBody, entries);
    expect(enrichedWiki).toContain(
      "Done! Check _(image: `screen.png` - `/tmp/cache/1-screen.png`)_ and _(attachment: `spec.pdf` - failed: HTTP 500, https://jira.example.com/content/2)_ plus [^unknown.txt].",
    );
    expect(formatBodyWithAttachments("", entries).startsWith("## Attachments")).toBe(true);

    // Inline triple-backtick code does not swallow subsequent lines, and triple-backtick inside
    // single-backtick spans does not close early.
    const trickyCode = [
      "```inline``` then _(attachment, open in Jira to view)_",
      "Next: `a ```b` and !screen.png!",
    ].join("\n");
    const enrichedTricky = formatBodyWithAttachments(trickyCode, entries);
    expect(enrichedTricky).toContain(
      "```inline``` then _(image: `screen.png` - `/tmp/cache/1-screen.png`)_",
    );
    expect(enrichedTricky).toContain(
      "Next: `a ```b` and _(image: `screen.png` - `/tmp/cache/1-screen.png`)_",
    );

    // Injected ADF filenames containing wiki markup are not double-processed.
    const wikiInFilename: ReadonlyArray<JiraAttachmentResult> = [
      {
        id: "3",
        filename: "note_!screen.png!_[^spec.pdf].txt",
        mimeType: "text/plain",
        size: 12,
        contentUrl: "https://jira.example.com/content/3",
        thumbnailUrl: null,
        status: "downloaded",
        localPath: "/tmp/cache/3-note.txt",
      },
      ...entries,
    ];
    const adfWithWikiName = formatBodyWithAttachments(
      "_(attachment, open in Jira to view)_",
      wikiInFilename,
    );
    expect(adfWithWikiName).toContain(
      "_(attachment: `note_!screen.png!_[^spec.pdf].txt` - `/tmp/cache/3-note.txt`)_",
    );
  });

  it.effect("rejects non-file targets and symlinked workspace directories in the cache", () =>
    Effect.gen(function* () {
      const cacheDir = yield* Effect.promise(makeTempDir);
      const issueDir = attachmentCacheDir("https://jira.example.com/jira", "LT-11", cacheDir);
      yield* Effect.promise(() => NodeFSP.mkdir(issueDir, { recursive: true, mode: 0o700 }));
      yield* Effect.promise(() =>
        NodeFSP.mkdir(NodePath.join(issueDir, "1-screenshot.png"), { mode: 0o700 }),
      );
      const dirCollision = yield* downloadIssueAttachments({
        origin: "https://jira.example.com/jira",
        issueKey: "LT-11",
        cacheDir,
        attachments: [att({ id: "1", filename: "screenshot.png", size: 5 })],
        download: () => Effect.succeed({ bytes: new Uint8Array([1]), contentType: "image/png" }),
      });
      expect(dirCollision[0]).toMatchObject({
        status: "failed",
        reason: "Refusing to overwrite non-file entry in attachment cache.",
      });

      const symBase = yield* Effect.promise(makeTempDir);
      const symIssueDir = attachmentCacheDir("https://jira.example.com/jira", "LT-12", symBase);
      const symWorkspaceDir = NodePath.dirname(symIssueDir);
      const externalTarget = yield* Effect.promise(makeTempDir);
      yield* Effect.promise(() => NodeFSP.symlink(externalTarget, symWorkspaceDir));
      const symParent = yield* downloadIssueAttachments({
        origin: "https://jira.example.com/jira",
        issueKey: "LT-12",
        cacheDir: symBase,
        attachments: [att({ id: "2", filename: "shot.png", size: 5 })],
        download: () => Effect.succeed({ bytes: new Uint8Array([1]), contentType: "image/png" }),
      });
      expect(symParent[0]).toMatchObject({
        status: "failed",
        reason: "Attachment cache path is not a regular directory.",
      });
    }),
  );
});
