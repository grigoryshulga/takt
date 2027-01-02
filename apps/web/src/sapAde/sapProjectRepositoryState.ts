import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useSyncExternalStore } from "react";

import { postSapRpcJson } from "./sapRuntime";

const repoFlagCache = new Map<string, boolean>();
const inFlightRequests = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

const notify = () => {
  snapshotVersion += 1;
  for (const listener of listeners) listener();
};

const makeKey = (environmentId: EnvironmentId, projectId: ProjectId | string): string =>
  `${environmentId}\0${projectId}`;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function setCachedIsSapRepository(
  environmentId: EnvironmentId,
  projectId: ProjectId | string,
  isSapRepository: boolean,
): void {
  const key = makeKey(environmentId, projectId);
  if (repoFlagCache.get(key) === isSapRepository) return;
  repoFlagCache.set(key, isSapRepository);
  notify();
}

export function invalidateCachedIsSapRepository(environmentId: EnvironmentId): void {
  const prefix = `${environmentId}\0`;
  let changed = false;
  for (const key of [...repoFlagCache.keys()]) {
    if (key.startsWith(prefix)) {
      repoFlagCache.delete(key);
      changed = true;
    }
  }
  for (const key of [...inFlightRequests.keys()]) {
    if (key.startsWith(prefix)) inFlightRequests.delete(key);
  }
  if (changed) notify();
}

export function resetIsSapRepositoryCache(): void {
  repoFlagCache.clear();
  inFlightRequests.clear();
  notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => snapshotVersion;

/**
 * Returns true only once the project is confirmed to be marked as a SAP ADE repository
 * (`isSapRepository === true`). Defaults to false while loading or on non-SAP projects so
 * the SAP profile switcher never flashes in non-SAP repositories.
 */
export function useIsSapRepository(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  workspaceRoot: string | undefined,
  connection: SapConnectionConfig | null,
): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const key = makeKey(environmentId, projectId);
  const cached = repoFlagCache.get(key);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads project isSapRepository flag once per environment/project via sap.projectSettings.get
  useEffect(() => {
    if (cached !== undefined || connection === null) return;
    if (inFlightRequests.has(key)) return;
    const req = (async () => {
      try {
        const res = await postSapRpcJson(connection, "sap.projectSettings.get", {
          params: {
            projectId,
            ...(workspaceRoot ? { workspaceRoot } : {}),
          },
          caller: {
            surface: "panel",
            contributionId: "sap",
          },
        });
        if (isObj(res) && res.ok === true && isObj(res.data)) {
          setCachedIsSapRepository(environmentId, projectId, res.data.isSapRepository === true);
        }
      } catch {
        // Leave uncached on transient network errors so a future render can retry.
      } finally {
        inFlightRequests.delete(key);
      }
    })();
    inFlightRequests.set(key, req);
  }, [cached, connection, environmentId, key, projectId, workspaceRoot]);

  return cached === true;
}
