import type { TargetProfile } from "../core/models";
import type { RepoEntry } from "./repositoryModel";

export function repositoryReference(entry: RepoEntry, profile: TargetProfile): string | null {
  if (
    !/^[\w-]+$/.test(profile.system) ||
    !/^\d{3}$/.test(profile.client) ||
    !/^[A-Z0-9]+$/i.test(entry.type) ||
    !/^[A-Z0-9_<>/$]+$/i.test(entry.name)
  ) {
    return null;
  }
  return `SAP ${profile.system}/${profile.client} ${entry.type} ${entry.name}`;
}
