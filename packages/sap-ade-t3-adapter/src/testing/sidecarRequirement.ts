import * as NodeProcess from "node:process";

export const skipWhenSidecarUnavailable = (available: boolean): boolean => {
  if (available) return false;
  if (NodeProcess.env.CI === "true" || NodeProcess.env.SAP_ADE_REQUIRE_SIDECAR === "1") {
    throw new Error(
      "SAP ADE sidecar binary is required when CI=true or SAP_ADE_REQUIRE_SIDECAR=1. Run: node scripts/sap-ade/ensure-sidecar.mjs --source auto",
    );
  }
  return true;
};
