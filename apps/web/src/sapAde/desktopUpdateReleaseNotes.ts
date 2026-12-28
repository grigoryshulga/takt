import type { DesktopUpdateReleaseNote, DesktopUpdateState } from "@t3tools/contracts/ipc";

import {
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
} from "../components/desktopUpdate.logic";

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function normalizeSapReleaseTag(rawTag: string | null | undefined): string | null {
  const cleaned = rawTag?.trim().replace(/^refs\/tags\//, "") ?? "";
  if (
    !cleaned ||
    cleaned === "." ||
    /[\s\\?#]/.test(cleaned) ||
    hasControlChar(cleaned) ||
    cleaned.includes("..") ||
    cleaned.startsWith("/")
  ) {
    return null;
  }
  return cleaned;
}

export function resolveSapReleaseTagUrl(
  version: string | null,
  repository: string | undefined = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
  releaseTag?: string | null,
): string | null {
  const normalizedTag = normalizeSapReleaseTag(releaseTag);
  if (normalizedTag) {
    return `${getDesktopUpdateReleaseHistoryUrl(repository)}/tag/${encodeURIComponent(normalizedTag)}`;
  }
  return getDesktopUpdateReleaseUrl(version, repository);
}

export function resolveSapReleaseNoteUrl(
  note: Pick<DesktopUpdateReleaseNote, "version" | "releaseTag">,
  repository: string | undefined = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
): string | null {
  return resolveSapReleaseTagUrl(note.version, repository, note.releaseTag);
}

export function resolveSapReleaseUrlForState(
  state: Pick<
    DesktopUpdateState,
    "availableVersion" | "downloadedVersion" | "releaseNotes" | "releaseTag"
  >,
  repository: string | undefined = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
): string | null {
  const version = state.downloadedVersion ?? state.availableVersion;
  if (!version) return null;
  const matchingNoteTag = state.releaseNotes.find((note) => note.version === version)?.releaseTag;
  const hasVersionConflict =
    state.downloadedVersion !== null &&
    state.availableVersion !== null &&
    state.downloadedVersion !== state.availableVersion;
  const stateTag = !hasVersionConflict ? state.releaseTag : undefined;
  return resolveSapReleaseTagUrl(version, repository, matchingNoteTag ?? stateTag);
}
