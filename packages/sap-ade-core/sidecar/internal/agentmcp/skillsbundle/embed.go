package skillsbundle

import "embed"

// FS embeds the canonical built-in Takt MCP skills bundle: skills-manifest.json
// and all skill markdown/reference/asset files under skills/. This directory is
// the single source of truth; validate with `npm run skills:check` and
// regenerate the manifest with `npm run skills:sync`.
//
//go:embed skills-manifest.json skills
var FS embed.FS
