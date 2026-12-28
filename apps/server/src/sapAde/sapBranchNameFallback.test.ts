import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFallbackBranchNameFromMessage,
  catchWithBranchNameFallback,
  type SapBranchNameSettings,
} from "./sapBranchNameFallback.ts";

const THREAD_ID = ThreadId.make("thread:branch-fallback-test");

const baseSettings: SapBranchNameSettings = {
  branchNamingMode: "semantic",
  branchNamePrefix: "t3",
  branchNameInstructions: "",
};

describe("buildFallbackBranchNameFromMessage", () => {
  it("transliterates Cyrillic prompts including digraphs, signs, and uppercase letters", () => {
    expect(buildFallbackBranchNameFromMessage("Нулевая поставка при сканировании TASK-123")).toBe(
      "nulevaya-postavka-pri-skanirovanii-task-123",
    );
    expect(buildFallbackBranchNameFromMessage("Ёжик Жар Царь Час Шар Щука")).toBe(
      "yozhik-zhar-tsar-chas-shar-schuka",
    );
    expect(buildFallbackBranchNameFromMessage("Объезд подъём мышь эхо юг яма")).toBe(
      "obezd-podyom-mysh-eho-yug-yama",
    );
    expect(buildFallbackBranchNameFromMessage("Флаг весна грусть и йод ьъ")).toBe(
      "flag-vesna-grust-i-yod",
    );
  });

  it("builds a clean ASCII slug, strips URLs and markdown, and caps words and length", () => {
    expect(
      buildFallbackBranchNameFromMessage("Fix TASK-123 zero delivery on scan", {
        mode: "static",
        prefix: "fix",
        instructions: "",
      }),
    ).toBe("fix/fix-task-123-zero-delivery-on-scan");

    expect(
      buildFallbackBranchNameFromMessage(
        "\n   \n  **Check** [https://example.com/a/b] `ZCL_ORDER` (v2) #123\nsecond line ignored",
      ),
    ).toBe("check-zcl-order-v2-123");

    expect(buildFallbackBranchNameFromMessage("one two three four five six seven eight")).toBe(
      "one-two-three-four-five-six",
    );

    expect(
      buildFallbackBranchNameFromMessage("abcdefghij klmnopqrst uvwxyz0123 456789abcd efghijklmn"),
    ).toBe("abcdefghij-klmnopqrst-uvwxyz0123-456789abcd-efgh");

    expect(
      buildFallbackBranchNameFromMessage("abcdefghij klmnopqrst uvwxyz0123 456789abcdefgx next"),
    ).toBe("abcdefghij-klmnopqrst-uvwxyz0123-456789abcdefgx");
  });

  it("returns null for empty, punctuation-only, URL-only, or placeholder prompts", () => {
    for (const input of [
      "",
      "   \n\t  ",
      "https://example.com/issue/123 *** []",
      "🚀 — …",
      "update",
      "UPDATE!!!",
    ]) {
      expect(buildFallbackBranchNameFromMessage(input), JSON.stringify(input)).toBeNull();
    }
  });

  it("respects branch prefix normalization for static, semantic, and custom modes", () => {
    expect(
      buildFallbackBranchNameFromMessage("Add Search", {
        mode: "static",
        prefix: " Team / Jules.lock/",
        instructions: "",
      }),
    ).toBe("Team/Jules-lock/add-search");

    expect(
      buildFallbackBranchNameFromMessage("Add Search", {
        mode: "static",
        prefix: "",
        instructions: "",
      }),
    ).toBe("add-search");

    expect(
      buildFallbackBranchNameFromMessage("Add Search", {
        mode: "semantic",
        prefix: "t3code",
        instructions: "",
      }),
    ).toBe("add-search");

    expect(
      buildFallbackBranchNameFromMessage("Add Search", {
        mode: "custom",
        prefix: "ignored",
        instructions: "",
      }),
    ).toBe("add-search");
  });

  it("keeps system instructions out of the fallback slug across naming modes", () => {
    const instructions = "Always include ticket key and write in English";
    expect(
      buildFallbackBranchNameFromMessage("Исправить выгрузку остатков", {
        mode: "static",
        prefix: "bugfix",
        instructions,
      }),
    ).toBe("bugfix/ispravit-vygruzku-ostatkov");
    expect(
      buildFallbackBranchNameFromMessage("Исправить выгрузку остатков", {
        mode: "semantic",
        prefix: "bugfix",
        instructions,
      }),
    ).toBe("ispravit-vygruzku-ostatkov");
    expect(
      buildFallbackBranchNameFromMessage("Исправить выгрузку остатков", {
        mode: "custom",
        prefix: "bugfix",
        instructions,
      }),
    ).toBe("ispravit-vygruzku-ostatkov");
  });
});

describe("catchWithBranchNameFallback", () => {
  const captureLogs = () => {
    const entries: Array<{ readonly logLevel: string; readonly message: ReadonlyArray<unknown> }> =
      [];
    const logger = Logger.make(({ logLevel, message }) => {
      entries.push({
        logLevel: String(logLevel),
        message: Array.isArray(message) ? message : [message],
      });
    });
    return { entries, layer: Logger.layer([logger], { mergeWithExisting: false }) };
  };

  it("passes through successful generation results without logging a warning", async () => {
    const logs = captureLogs();
    const result = await Effect.succeed({ branch: "feat/generated", exactName: true }).pipe(
      catchWithBranchNameFallback("Нулевая поставка", baseSettings, THREAD_ID),
      Effect.provide(logs.layer),
      Effect.runPromise,
    );

    expect(result).toEqual({ branch: "feat/generated", exactName: true });
    expect(logs.entries).toEqual([]);
  });

  it("recovers from generation failure with a deterministic fallback and logs warning metadata", async () => {
    const logs = captureLogs();
    const error = new TextGenerationError({
      operation: "generateBranchName",
      detail: "provider timed out",
    });
    const result = await Effect.fail(error).pipe(
      catchWithBranchNameFallback(
        "Нулевая поставка TASK-123",
        {
          branchNamingMode: "static",
          branchNamePrefix: "fix",
          branchNameInstructions: "Use lowercase kebab-case",
        },
        THREAD_ID,
      ),
      Effect.provide(logs.layer),
      Effect.runPromise,
    );

    expect(result).toEqual({ branch: "fix/nulevaya-postavka-task-123", exactName: false });
    expect(logs.entries).toHaveLength(1);
    expect(logs.entries[0]?.logLevel).toBe("Warn");
    expect(logs.entries[0]?.message).toEqual([
      "Branch name generation failed; using deterministic message slug fallback",
      {
        threadId: THREAD_ID,
        fallback: "fix/nulevaya-postavka-task-123",
        error: error.message,
      },
    ]);
  });

  it("sets exactName to false even when branchNamingMode is custom", async () => {
    const logs = captureLogs();
    const error = new TextGenerationError({
      operation: "generateBranchName",
      detail: "rate limited",
    });
    const result = await Effect.fail(error).pipe(
      catchWithBranchNameFallback(
        "Fix parser",
        {
          branchNamingMode: "custom",
          branchNamePrefix: "ignored",
          branchNameInstructions: "Custom format",
        },
        THREAD_ID,
      ),
      Effect.provide(logs.layer),
      Effect.runPromise,
    );

    expect(result).toEqual({ branch: "fix-parser", exactName: false });
    expect(logs.entries).toHaveLength(1);
  });

  it("re-fails with the original error when prompt yields no fallback", async () => {
    const logs = captureLogs();
    const error = new TextGenerationError({
      operation: "generateBranchName",
      detail: "provider unavailable",
    });
    const exit = await Effect.fail(error).pipe(
      catchWithBranchNameFallback("   \n  ", baseSettings, THREAD_ID),
      Effect.provide(logs.layer),
      Effect.runPromiseExit,
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(exit).toEqual(Exit.fail(error));
    expect(logs.entries).toEqual([]);
  });
});
