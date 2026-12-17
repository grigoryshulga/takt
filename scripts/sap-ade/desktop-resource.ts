// oxlint-disable effecttsgo/node-builtin-import -- Build-script path helper for electron-builder extraResources.
import * as NodePath from "node:path";

type SapAdeDesktopPlatform = "mac" | "linux" | "win";
type SapAdeDesktopArch = string;

const SAP_ADE_TARGETS = new Set(["darwin-arm64", "linux-x64", "win32-x64"]);

const resolveTarget = (platform: SapAdeDesktopPlatform, arch: SapAdeDesktopArch): string => {
  const target =
    platform === "mac" ? `darwin-${arch}` : platform === "win" ? `win32-${arch}` : `linux-${arch}`;
  if (!SAP_ADE_TARGETS.has(target)) {
    throw new Error(`Unsupported SAP ADE desktop target: ${platform}/${arch}.`);
  }
  return target;
};

export function sapAdeExtraResource(
  repoRoot: string,
  platform?: SapAdeDesktopPlatform,
  arch?: SapAdeDesktopArch,
) {
  if (platform === undefined || arch === undefined) {
    throw new Error("SAP ADE desktop extraResources requires both platform and arch.");
  }
  const target = resolveTarget(platform, arch);
  return {
    from: NodePath.join(repoRoot, "packages", "sap-ade-core", "bin"),
    to: "sap-ade/bin",
    filter: [`${target}/**/*`],
  };
}
