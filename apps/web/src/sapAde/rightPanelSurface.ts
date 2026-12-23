export const SAP_VIEW_SURFACE_PREFIX = "sap-view:";

export type SapRightPanelSurface =
  | { id: "sap"; kind: "sap" }
  | { id: `sap-view:${string}`; kind: "sap-view"; title: string };

type SapRightPanelKind = SapRightPanelSurface["kind"];

const SAP_RIGHT_PANEL_KINDS = ["sap", "sap-view"] as const satisfies readonly SapRightPanelKind[];

const SAP_SINGLETON_SURFACE: Extract<SapRightPanelSurface, { kind: "sap" }> = {
  id: "sap",
  kind: "sap",
};

function isSapSurfaceKind(kind: unknown): kind is SapRightPanelKind {
  return kind === "sap" || kind === "sap-view";
}

function isSapRightPanelSurface(surface: {
  readonly kind: string;
}): surface is SapRightPanelSurface {
  return isSapSurfaceKind(surface.kind);
}

function isSapViewSurface(surface: {
  readonly kind: string;
}): surface is Extract<SapRightPanelSurface, { kind: "sap-view" }> {
  return surface.kind === "sap-view";
}

function migrateSapSurface(surface: SapRightPanelSurface): SapRightPanelSurface[] {
  if (surface.kind === "sap") return [SAP_SINGLETON_SURFACE];
  const rawId: unknown = surface.id;
  const rawTitle: unknown = surface.title;
  if (
    typeof rawId !== "string" ||
    typeof rawTitle !== "string" ||
    !rawId.startsWith(SAP_VIEW_SURFACE_PREFIX)
  ) {
    return [];
  }
  return [surface];
}

function sapSurfaceTitle(surface: SapRightPanelSurface): string {
  return surface.kind === "sap-view" ? surface.title : "SAP";
}

export const sapSurface = {
  kinds: SAP_RIGHT_PANEL_KINDS,
  singleton: SAP_SINGLETON_SURFACE,
  isKind: isSapSurfaceKind,
  is: isSapRightPanelSurface,
  isView: isSapViewSurface,
  migrate: migrateSapSurface,
  title: sapSurfaceTitle,
} as const;
