/* oxlint-disable effecttsgo/node-builtin-import -- synchronous realpath/stat boundary check for Antigravity spillover files */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const MAX_ANTIGRAVITY_SPILLOVER_BYTES = 10 * 1024 * 1024;
const ANTIGRAVITY_STEP_OUTPUT_RE = /[\\/]\.system_generated[\\/]steps[\\/]\d+[\\/]output\.txt$/;

export const isAntigravitySpilloverFileUri = (filePath: string | undefined): boolean =>
  typeof filePath === "string" && filePath.trim().startsWith("file://");

export type AntigravitySpilloverOutcome =
  | {
      readonly ok: true;
      readonly data: { readonly found: true; readonly data: Record<string, unknown> };
    }
  | { readonly ok: true; readonly data: { readonly found: false; readonly expired: true } }
  | { readonly ok: false; readonly error: string };

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function readAntigravitySpilloverJson(
  stateDir: string,
  fileUri: string,
): AntigravitySpilloverOutcome {
  let targetPath: string;
  try {
    targetPath = NodeURL.fileURLToPath(fileUri.trim());
  } catch {
    return { ok: false, error: "Invalid spillover file URI." };
  }

  let allowedRoot: string;
  try {
    allowedRoot = NodePath.join(NodeFS.realpathSync(stateDir), "providers", "antigravity");
  } catch {
    return { ok: true, data: { found: false, expired: true } };
  }

  let targetReal: string;
  try {
    targetReal = NodeFS.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { ok: true, data: { found: false, expired: true } };
    }
    return { ok: false, error: "Spillover artifact could not be resolved." };
  }

  const normalizedRoot = allowedRoot.endsWith(NodePath.sep)
    ? allowedRoot
    : `${allowedRoot}${NodePath.sep}`;
  if (!targetReal.startsWith(normalizedRoot) || !ANTIGRAVITY_STEP_OUTPUT_RE.test(targetReal)) {
    return { ok: false, error: "Spillover path is outside allowed Antigravity output directory." };
  }

  try {
    const stat = NodeFS.statSync(targetReal);
    if (!stat.isFile()) {
      return { ok: false, error: "Spillover path is not a regular file." };
    }
    if (stat.size > MAX_ANTIGRAVITY_SPILLOVER_BYTES) {
      return { ok: false, error: "Spillover artifact exceeds maximum supported size." };
    }
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(targetReal, "utf8"));
    if (!isPlainRecord(parsed)) {
      return { ok: false, error: "Spillover artifact is not a JSON object." };
    }
    return { ok: true, data: { found: true, data: parsed } };
  } catch {
    return { ok: false, error: "Failed to parse spillover JSON artifact." };
  }
}
