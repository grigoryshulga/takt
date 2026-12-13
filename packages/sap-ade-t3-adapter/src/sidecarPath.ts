// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export type SapAdeSidecarSource = "configured" | "resources" | "workspace" | "path" | "missing";

export interface SapAdeSidecarResolution {
  readonly available: boolean;
  readonly executable: string;
  readonly source: SapAdeSidecarSource;
}

export interface SapAdeSidecarSearch {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly env: NodeJS.ProcessEnv;
  readonly configuredPath?: string | undefined;
  readonly resourcesPath?: string | undefined;
  /** Defaults to the monorepo `packages/sap-ade-core/bin` directory beside this package. */
  readonly workspaceBinDir?: string | undefined;
}

export const sapAdeSidecarBinaryName = (platform: NodeJS.Platform): string =>
  platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";

export const defaultSapAdeWorkspaceBinDir = (): string =>
  NodeURL.fileURLToPath(new URL("../../sap-ade-core/bin/", import.meta.url));

const isExecutableFile = (platform: NodeJS.Platform, candidate: string): boolean => {
  try {
    if (!NodeFS.statSync(candidate).isFile()) return false;
    NodeFS.accessSync(
      candidate,
      platform === "win32" ? NodeFS.constants.F_OK : NodeFS.constants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
};

const isAbsoluteExecutable = (
  platform: NodeJS.Platform,
  configuredPath: string | undefined,
): configuredPath is string =>
  configuredPath !== undefined &&
  NodePath.isAbsolute(configuredPath) &&
  isExecutableFile(platform, configuredPath);

const pathEntries = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] =>
  (env.PATH ?? env.Path ?? env.path ?? "")
    .split(platform === "win32" ? ";" : ":")
    .filter((entry) => entry.length > 0);

const findOnPath = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  binaryName: string,
): string | undefined => {
  const hasExtension = platform === "win32" && binaryName.toLowerCase().endsWith(".exe");
  const extensions =
    platform === "win32" && !hasExtension ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const directory of pathEntries(platform, env)) {
    for (const extension of extensions) {
      const candidate = NodePath.join(directory, binaryName + extension);
      if (isExecutableFile(platform, candidate)) return candidate;
    }
  }
  return undefined;
};

/**
 * Finds `sap-ade-sidecar` in the same order the blueprint pins: explicit setting, Electron
 * `extraResources`, the workspace `packages/sap-ade-core/bin` tree, then PATH.
 */
export function resolveSapAdeSidecar(input: SapAdeSidecarSearch): SapAdeSidecarResolution {
  const binaryName = sapAdeSidecarBinaryName(input.platform);
  if (isAbsoluteExecutable(input.platform, input.configuredPath)) {
    return { available: true, executable: input.configuredPath, source: "configured" };
  }

  const targetDir = `${input.platform}-${input.arch}`;
  if (input.resourcesPath !== undefined) {
    const packaged = NodePath.join(input.resourcesPath, "sap-ade", "bin", targetDir, binaryName);
    if (isExecutableFile(input.platform, packaged)) {
      return { available: true, executable: packaged, source: "resources" };
    }
  }

  const workspaceBinDir = input.workspaceBinDir ?? defaultSapAdeWorkspaceBinDir();
  const workspace = NodePath.join(workspaceBinDir, targetDir, binaryName);
  if (isExecutableFile(input.platform, workspace)) {
    return { available: true, executable: workspace, source: "workspace" };
  }

  const onPath = findOnPath(input.platform, input.env, binaryName);
  if (onPath !== undefined) return { available: true, executable: onPath, source: "path" };

  return { available: false, executable: binaryName, source: "missing" };
}
