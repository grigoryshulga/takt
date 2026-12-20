import * as NodePath from "node:path";

export const GIF_MAX_BYTES = 3_145_728;
export const MP4_FPS = 30;
export const MP4_MIN_DURATION_SEC = 4.0;
export const MP4_MAX_DURATION_SEC = 8.0;

export const ALLOWED_SECTIONS = ["hero", "sap", "t3", "docs"];

export const SECTION_SPECS = {
  hero: {
    id: "hero",
    viewport: { width: 1200, height: 720 },
    deviceScaleFactor: 2,
    pixelWidth: 2400,
    pixelHeight: 1440,
    kind: "static",
    themes: ["light", "dark"],
    formats: ["png", "webp"],
    slots: [
      { id: "hero-01-sap-objects", title: "SAP Objects Panel & Minimal MCP App" },
      { id: "hero-02-sap-transports", title: "SAP Transports (CTS) & STMS Route" },
      { id: "hero-03-class-viewer", title: "Unified Class Viewer" },
      { id: "hero-04-pr-post-atc", title: "Native SAP PR Filter & Post-Publish ATC" },
    ],
  },
  sap: {
    id: "sap",
    viewport: { width: 696, height: 444 },
    deviceScaleFactor: 2,
    pixelWidth: 1392,
    pixelHeight: 888,
    kind: "video",
    themes: ["dark"],
    formats: ["mp4", "gif", "png"],
    slots: [
      { id: "sap-01-pr-post-atc", title: "Native SAP PR & Post-Publish ATC" },
      { id: "sap-02-objects-transports", title: "Objects & Transports (CTS) Switching" },
      { id: "sap-03-legacy-diff", title: "Legacy Diff Context Expansion" },
      { id: "sap-04-radar-st22-unit", title: "Collision Radar, ST22 & ABAP Unit" },
    ],
  },
  t3: {
    id: "t3",
    viewport: { width: 620, height: 396 },
    deviceScaleFactor: 2,
    pixelWidth: 1240,
    pixelHeight: 792,
    kind: "video",
    themes: ["dark"],
    formats: ["mp4", "gif", "png"],
    slots: [
      { id: "t3-01-multi-agent", title: "Multi-Agent Model Switching" },
      { id: "t3-02-worktrees-rollback", title: "Git Worktrees & Checkpoint Rollback" },
      { id: "t3-03-composer-tools", title: "Composer Triggers & Embedded Tools" },
      { id: "t3-04-background-mobile", title: "Background Threads & Remote Status" },
    ],
  },
  docs: {
    id: "docs",
    viewport: { width: 720, height: 450 },
    deviceScaleFactor: 2,
    pixelWidth: 1440,
    pixelHeight: 900,
    kind: "static",
    themes: ["light", "dark"],
    formats: ["png", "webp"],
    slots: [
      { id: "docs-sap-panel", title: "SAP Panel Objects & Transports" },
      { id: "docs-se16-table", title: "SE16 / DDIC Table Viewer" },
      { id: "docs-mcp-app", title: "Minimal Interactive MCP App in Chat" },
      { id: "docs-pr-post-atc", title: "Native SAP PR Filter & Post-Publish ATC" },
      { id: "docs-settings-sap", title: "Settings / SAP Landscape & Profiles" },
      { id: "docs-settings-reporting", title: "Settings / SAP Error Reporting" },
      { id: "docs-profile-switcher", title: "Thread SAP Profile Switcher" },
    ],
  },
};

export const SYNTHETIC_ENTITIES = {
  className: "ZCL_ORDER_SERVICE",
  structureName: "ZTASK_DOCUMENT_ITEM_S",
  interfaceName: "ZIF_TASK_DOCUMENT",
  transport: "E01K900142",
  issueKey: "LT-4821",
  user: "DEVUSER",
  systems: ["DEV", "TEST", "PRD"],
};

export const FORBIDDEN_LEAK_PATTERNS = [
  { name: "legacy QAS system label", regex: /\bQAS\b/ },
  {
    name: "SAP client number label",
    regex: /\b(?:DEV|TEST|PRD|PROD)\s*(?:\/|-)\s*\d{3}\b|["']?client["']?\s*:\s*["']\d{3}["']/i,
  },
  {
    name: "internal corporate domain",
    regex:
      /\bhttps?:\/\/(?!sap-pr\.local(?:\/|$|[:?#]))[a-z0-9.-]+\.(?:corp|internal|local|lan)\b/i,
  },
  { name: "corporate sap host", regex: /\bsap-(?:dev|prd|erp)\.[a-z0-9.-]+\.[a-z]{2,}\b/i },
  {
    name: "personal home path",
    regex: /\/(?:home|Users)\/(?!devuser\b)[a-z][a-z0-9._-]+\b/i,
  },
];

export function buildExpectedAssets(sections = ALLOWED_SECTIONS) {
  const expected = [];
  for (const sectionId of sections) {
    const spec = SECTION_SPECS[sectionId];
    if (!spec) {
      throw new Error(`Unknown asset section: ${sectionId}`);
    }
    for (const slot of spec.slots) {
      if (spec.kind === "static") {
        for (const theme of spec.themes) {
          for (const format of spec.formats) {
            expected.push({
              section: sectionId,
              slotId: slot.id,
              theme,
              format,
              relativePath: NodePath.posix.join(sectionId, `${slot.id}-${theme}.${format}`),
              width: spec.pixelWidth,
              height: spec.pixelHeight,
            });
          }
        }
      } else {
        for (const format of spec.formats) {
          expected.push({
            section: sectionId,
            slotId: slot.id,
            theme: "dark",
            format,
            relativePath: NodePath.posix.join(sectionId, `${slot.id}.${format}`),
            width: spec.pixelWidth,
            height: spec.pixelHeight,
          });
        }
      }
    }
  }
  return expected;
}
