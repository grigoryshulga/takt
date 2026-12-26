import type { SecretStorePort, SettingsPort, StoragePort } from "@sap-ade/core/ports";

import { callSidecarReadOnlyTool, resolveReadOnlyProfile } from "./profileReadOnly.ts";
import type { SapAdeSidecarResolution } from "./sidecarPath.ts";

export interface ProfileTransportOption {
  readonly number: string;
  readonly text: string;
}

export interface ProfileTransportOptionsResult {
  readonly transports: readonly ProfileTransportOption[];
  readonly limitReached: boolean;
}

export interface ListProfileTransportsDeps {
  readonly settings: Pick<SettingsPort, "get" | "getAll">;
  readonly storage: Pick<StoragePort, "get">;
  readonly secrets: Pick<SecretStorePort, "get">;
  readonly sidecar: SapAdeSidecarResolution;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const extractRows = (payload: unknown): ReadonlyArray<Record<string, unknown>> => {
  if (Array.isArray(payload)) return payload.filter(isRec);
  if (isRec(payload)) {
    if (Array.isArray(payload.transports)) return payload.transports.filter(isRec);
    if (Array.isArray(payload.data)) return payload.data.filter(isRec);
  }
  return [];
};

/** Lists SAP transports directly against a configured profile before a worktree exists. */
export async function listTransportsForProfile(
  deps: ListProfileTransportsDeps,
  input: {
    readonly profileId: string;
    readonly status: "D" | "R";
    readonly signal?: AbortSignal | undefined;
  },
): Promise<ProfileTransportOptionsResult> {
  const profile = await resolveReadOnlyProfile(deps, input.profileId, { allowUnverified: true });
  const raw = await callSidecarReadOnlyTool(
    deps.sidecar.executable,
    profile,
    "sap_list_transports",
    { status: input.status },
    input.signal,
    15_000,
  );
  const rows = extractRows(raw);
  const unique = new Map<string, ProfileTransportOption>();
  for (const row of rows) {
    if (typeof row.strkorr === "string" && row.strkorr.trim()) continue;
    const number = String(row.trkorr ?? row.number ?? "")
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(number)) continue;
    const text =
      typeof row.text === "string"
        ? row.text
        : typeof row.description === "string"
          ? row.description
          : "";
    unique.set(number, { number, text });
  }
  return { transports: [...unique.values()], limitReached: rows.length >= 100 };
}
