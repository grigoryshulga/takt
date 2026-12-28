import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BranchNamingMode, BranchNamingOptions } from "@t3tools/contracts/settings";
import { formatGeneratedBranchName, sanitizeBranchFragment } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";

const CYR =
  "а:a,б:b,в:v,г:g,д:d,е:e,ё:yo,ж:zh,з:z,и:i,й:y,к:k,л:l,м:m,н:n,о:o,п:p,р:r,с:s,т:t,у:u,ф:f,х:h,ц:ts,ч:ch,ш:sh,щ:sch,ъ:,ы:y,ь:,э:e,ю:yu,я:ya"
    .split(",")
    .reduce<Record<string, string>>((acc, pair) => {
      const [k, v = ""] = pair.split(":");
      acc[k!] = v;
      return acc;
    }, {});

export function buildFallbackBranchNameFromMessage(
  message: string,
  naming?: BranchNamingOptions,
): string | null {
  const first = message
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!first) return null;
  const cleaned = [...first.toLowerCase()]
    .map((c) => CYR[c] ?? c)
    .join("")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_#[\]()<>]+/g, " ")
    .replace(/[^a-z0-9/_-]+/g, " ")
    .trim();
  if (!cleaned) return null;
  const slug = sanitizeBranchFragment(
    cleaned
      .split(/\s+/)
      .slice(0, 6)
      .join("-")
      .slice(0, 48)
      .replace(/[./_-]+$/g, ""),
  );
  return !slug || slug === "update" ? null : formatGeneratedBranchName(slug, naming);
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

export const catchWithBranchNameFallback =
  (message: string, settings: SapBranchNameSettings, threadId: ThreadId) =>
  <A, E extends { readonly message: string }, R>(
    self: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | SapBranchNameFallbackResult, E, R> =>
    self.pipe(
      Effect.catch((error) => {
        const branch = buildFallbackBranchNameFromMessage(message, {
          mode: settings.branchNamingMode,
          prefix: settings.branchNamePrefix,
          instructions: settings.branchNameInstructions,
        });
        return branch === null
          ? Effect.fail(error)
          : Effect.logWarning(
              "Branch name generation failed; using deterministic message slug fallback",
              { threadId, fallback: branch, error: error.message },
            ).pipe(Effect.as({ branch, exactName: false }));
      }),
    );
