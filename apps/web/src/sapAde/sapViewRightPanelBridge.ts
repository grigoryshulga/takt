import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useSapStore } from "@sap-ade/ui/store";
import { sapViewSurfaceId } from "@sap-ade/ui/views";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { rightPanelHostRef, useRightPanelStore, type RightPanelSurface } from "../rightPanelStore";
import { SAP_VIEW_SURFACE_PREFIX, sapSurface } from "./rightPanelSurface";

const defaultSapPanelsLoader = () => import("../sapAdePanels");
let sapPanelsLoader: () => Promise<unknown> = defaultSapPanelsLoader;
let sapPanelsPreloadPromise: Promise<unknown> | null = null;

export function preloadSapPanelsChunk(): void {
  if (sapPanelsPreloadPromise !== null) return;
  const currentLoader = sapPanelsLoader;
  const promise = loadOptionalChunk(currentLoader).catch(() => {
    if (sapPanelsPreloadPromise === promise) {
      sapPanelsPreloadPromise = null;
    }
  });
  sapPanelsPreloadPromise = promise;
}

export function resetSapPanelsPreloadForTests(loader?: () => Promise<unknown>): void {
  sapPanelsPreloadPromise = null;
  sapPanelsLoader = loader ?? defaultSapPanelsLoader;
}

const workspaceThreadRefs = new Map<string, ScopedThreadRef>();
const threadKeyWorkspaces = new Map<string, string>();

export function bindSapWorkspaceThread(
  workspaceId: string | null | undefined,
  threadRef: ScopedThreadRef | null | undefined,
): void {
  if (!workspaceId || !threadRef) return;
  const hostRef = rightPanelHostRef(threadRef);
  workspaceThreadRefs.set(workspaceId, hostRef);
  threadKeyWorkspaces.set(scopedThreadKey(hostRef), workspaceId);
}

export function readSapBoundWorkspaceId(threadRef: ScopedThreadRef): string | undefined {
  return threadKeyWorkspaces.get(scopedThreadKey(rightPanelHostRef(threadRef)));
}

export function readSapBoundThreadRef(workspaceId: string): ScopedThreadRef | undefined {
  return workspaceThreadRefs.get(workspaceId);
}

export function openSapViewRightPanelTab(
  ref: ScopedThreadRef,
  viewKey: string,
  title: string,
  activate = true,
): void {
  const hostRef = rightPanelHostRef(ref);
  const threadKey = scopedThreadKey(hostRef);
  const surfaceId = sapViewSurfaceId(viewKey);
  const surface: RightPanelSurface = { id: surfaceId, kind: "sap-view", title };
  useRightPanelStore.setState((state) => {
    const current = state.byThreadKey[threadKey] ?? {
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    };
    const exists = current.surfaces.some((entry) => entry.id === surfaceId);
    const surfaces = exists
      ? current.surfaces.map((entry) =>
          entry.id === surfaceId && entry.kind === "sap-view" && entry.title !== title
            ? surface
            : entry,
        )
      : [...current.surfaces, surface];
    const nextThreadState = {
      ...current,
      isOpen: true,
      surfaces,
      activeSurfaceId: activate ? surfaceId : (current.activeSurfaceId ?? surfaceId),
    };
    const visibility = state.threadPanelVisibilityByThreadKey[threadKey];
    const threadPanelVisibilityByThreadKey =
      !current.isOpen && visibility?.popoverOpen
        ? {
            ...state.threadPanelVisibilityByThreadKey,
            [threadKey]: { ...visibility, popoverOpen: false },
          }
        : state.threadPanelVisibilityByThreadKey;
    return {
      byThreadKey: { ...state.byThreadKey, [threadKey]: nextThreadState },
      threadPanelVisibilityByThreadKey,
      userActionRevisionByThreadKey: {
        ...state.userActionRevisionByThreadKey,
        [threadKey]: (state.userActionRevisionByThreadKey[threadKey] ?? 0) + 1,
      },
    };
  });
}

useSapStore.getState().subscribeViewOpen(({ workspaceId, view }) => {
  const ref = workspaceThreadRefs.get(workspaceId);
  if (!ref) return;
  openSapViewRightPanelTab(ref, view.viewKey, view.title, true);
});

useRightPanelStore.subscribe((next, previous) => {
  if (next.byThreadKey === previous.byThreadKey) return;
  for (const [threadKey, prevState] of Object.entries(previous.byThreadKey)) {
    const nextSurfaces = next.byThreadKey[threadKey]?.surfaces ?? [];
    const removedSapViews = prevState.surfaces.filter(
      (surface) =>
        sapSurface.isView(surface) && !nextSurfaces.some((entry) => entry.id === surface.id),
    );
    if (removedSapViews.length === 0) continue;
    const mappedWorkspaceId = threadKeyWorkspaces.get(threadKey);
    for (const removed of removedSapViews) {
      const viewKey = removed.id.slice(SAP_VIEW_SURFACE_PREFIX.length);
      if (!viewKey) continue;
      if (mappedWorkspaceId) {
        const stillOpenInSameWorkspace = Object.entries(next.byThreadKey).some(
          ([otherThreadKey, otherState]) =>
            threadKeyWorkspaces.get(otherThreadKey) === mappedWorkspaceId &&
            otherState.surfaces.some((entry) => entry.id === removed.id),
        );
        if (!stillOpenInSameWorkspace) {
          useSapStore.getState().closeSapView(mappedWorkspaceId, viewKey);
        }
        continue;
      }
      const stillOpenAnywhere = Object.values(next.byThreadKey).some((threadState) =>
        threadState.surfaces.some((entry) => entry.id === removed.id),
      );
      if (!stillOpenAnywhere) {
        const slices = useSapStore.getState().byWorkspaceId;
        for (const [workspaceId, slice] of Object.entries(slices)) {
          if (slice.openViews[viewKey]) {
            useSapStore.getState().closeSapView(workspaceId, viewKey);
          }
        }
      }
    }
  }
});
