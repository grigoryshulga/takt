import type { BranchNamingMode, BranchNamingOptions, ThreadId } from "@t3tools/contracts";
import { formatGeneratedBranchName, sanitizeBranchFragment } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "yo",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

function transliterateForBranch(input: string): string {
  let out = "";
  for (const ch of input.toLowerCase()) {
    out += CYRILLIC_TO_LATIN[ch] ?? ch;
  }
  return out;
}

/** Deterministic slug fallback used when LLM branch-name generation times out or fails. */
export function buildFallbackBranchNameFromMessage(
  message: string,
  naming?: BranchNamingOptions,
): string | null {
  const firstLine = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;
  const cleaned = transliterateForBranch(firstLine)
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_#[\]()<>]+/g, " ")
    .replace(/[^a-z0-9/_-]+/g, " ")
    .trim();
  if (cleaned.length === 0) return null;
  const slug = sanitizeBranchFragment(
    cleaned
      .split(/\s+/)
      .slice(0, 6)
      .join("-")
      .slice(0, 48)
      .replace(/[./_-]+$/g, ""),
  );
  if (slug.length === 0 || slug === "update") return null;
  return formatGeneratedBranchName(slug, naming);
}

export interface SapBranchNameSettings {
  readonly branchNamingMode: BranchNamingMode;
  readonly branchNamePrefix: string;
  readonly branchNameInstructions: string;
}

export interface SapBranchNameFallbackResult {
  readonly branch: string;
  readonly exactName: boolean;
}

export function catchWithBranchNameFallback(
  message: string,
  settings: SapBranchNameSettings,
  threadId: ThreadId,
) {
  return <A, E extends { readonly message: string }, R>(
    self: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | SapBranchNameFallbackResult, E, R> =>
    self.pipe(
      Effect.catch((error) => {
        const fallback = buildFallbackBranchNameFromMessage(message, {
          mode: settings.branchNamingMode,
          prefix: settings.branchNamePrefix,
          instructions: settings.branchNameInstructions,
        });
        if (fallback === null) return Effect.fail(error);
        return Effect.logWarning(
          "Branch name generation failed; using deterministic message slug fallback",
          { threadId, fallback, error: error.message },
        ).pipe(
          Effect.as({
            branch: fallback,
            exactName: false,
          }),
        );
      }),
    );
}
