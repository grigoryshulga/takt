import * as NodePath from "node:path";

export const GIF_MAX_BYTES = 3_145_728;
export const MP4_FPS = 30;
export const MP4_MIN_DURATION_SEC = 4.0;
export const MP4_MAX_DURATION_SEC = 8.0;
export const ALLOWED_SECTIONS = ["hero", "sap", "t3", "docs"];

const spec = (id, width, height, kind, slots) => ({
  id,
  viewport: { width, height },
  deviceScaleFactor: 2,
  pixelWidth: width * 2,
  pixelHeight: height * 2,
  kind,
  themes: kind === "static" ? ["light", "dark"] : ["dark"],
  formats: kind === "static" ? ["png", "webp"] : ["mp4", "gif", "png"],
  slots: slots.map(([slotId, title, route = "/", openSap = false]) => ({
    id: slotId,
    title,
    route,
    openSap,
  })),
});

export const SECTION_SPECS = {
  hero: spec("hero", 1200, 720, "static", [
    ["hero-01-sap-objects", "SAP Objects Panel & Minimal MCP App", "/", true],
    ["hero-02-sap-transports", "SAP Transports (CTS) & STMS Route", "/", true],
    ["hero-03-class-viewer", "Unified Class Viewer", "/", true],
    ["hero-04-pr-post-atc", "Native SAP PR Filter & Post-Publish ATC", "/pull-requests"],
  ]),
  sap: spec("sap", 696, 444, "video", [
    ["sap-01-pr-post-atc", "Native SAP PR & Post-Publish ATC", "/pull-requests"],
    ["sap-02-objects-transports", "Objects & Transports (CTS) Switching", "/", true],
    ["sap-03-legacy-diff", "Legacy Diff Context Expansion", "/", true],
    ["sap-04-radar-st22-unit", "Collision Radar, ST22 & ABAP Unit", "/", true],
  ]),
  t3: spec("t3", 620, 396, "video", [
    ["t3-01-multi-agent", "Multi-Agent Model Switching", "/"],
    ["t3-02-worktrees-rollback", "Git Worktrees & Checkpoint Rollback", "/"],
    ["t3-03-composer-tools", "Composer Triggers & Embedded Tools", "/"],
    ["t3-04-background-mobile", "Background Threads & Remote Status", "/"],
  ]),
  docs: spec("docs", 720, 450, "static", [
    ["docs-sap-panel", "SAP Panel Objects & Transports", "/", true],
    ["docs-se16-table", "SE16 / DDIC Table Viewer", "/", true],
    ["docs-mcp-app", "Minimal Interactive MCP App in Chat", "/"],
    ["docs-pr-post-atc", "Native SAP PR Filter & Post-Publish ATC", "/pull-requests"],
    ["docs-settings-sap", "Settings / SAP Landscape & Profiles", "/settings/sap/landscape"],
    ["docs-settings-reporting", "Settings / SAP Error Reporting", "/settings/sap/reporting"],
    ["docs-profile-switcher", "Thread SAP Profile Switcher", "/"],
  ]),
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
  { name: "personal home path", regex: /\/(?:home|Users)\/(?!devuser\b)[a-z][a-z0-9._-]+\b/i },
];

export function buildExpectedAssets(sections = ALLOWED_SECTIONS) {
  const expected = [];
  for (const section of sections) {
    const s = SECTION_SPECS[section];
    if (!s) throw new Error(`Unknown asset section: ${section}`);
    for (const slot of s.slots)
      for (const theme of s.themes)
        for (const format of s.formats) {
          const fileName =
            s.kind === "static" ? `${slot.id}-${theme}.${format}` : `${slot.id}.${format}`;
          const relativePath = NodePath.posix.join(section, fileName);
          expected.push({
            section,
            slotId: slot.id,
            theme,
            format,
            relativePath,
            width: s.pixelWidth,
            height: s.pixelHeight,
          });
        }
  }
  return expected;
}
