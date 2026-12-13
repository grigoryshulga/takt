// oxlint-disable effecttsgo/node-builtin-import -- Build-script path helper for electron-builder extraResources.
import * as NodePath from "node:path";

export function sapAdeExtraResource(
  repoRoot: string,
  platform?: "mac" | "linux" | "win",
  arch?: "arm64" | "x64" | "universal",
) {
  const filter =
    platform === "mac"
      ? arch === "universal" || arch === undefined
        ? ["darwin-arm64/**/*", "darwin-x64/**/*"]
        : [`darwin-${arch}/**/*`]
      : platform === "win"
        ? arch === undefined
          ? ["win32-arm64/**/*", "win32-x64/**/*"]
          : [`win32-${arch}/**/*`]
        : platform === "linux"
          ? arch === undefined
            ? ["linux-x64/**/*"]
            : [`linux-${arch}/**/*`]
          : ["**/*"];

  return {
    from: NodePath.join(repoRoot, "packages", "sap-ade-core", "bin"),
    to: "sap-ade/bin",
    filter,
  };
}
