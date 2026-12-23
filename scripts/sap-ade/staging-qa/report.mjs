// Structured report.json builder, schema validator, and atomic writer for Layer B staging QA.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const VALID_SCENARIO_STATUSES = new Set(["pass", "fail", "blocked", "skipped"]);
export const VALID_OVERALL_STATUSES = new Set(["pass", "fail"]);

export function createScenarioResult({
  id,
  theme,
  status = "fail",
  durationMs = 0,
  assertions = [],
  screenshots = [],
  consoleErrors = [],
  pageErrors = [],
  domViolations = [],
  error = null,
  reason = null,
}) {
  return {
    id,
    theme,
    status,
    durationMs: Math.max(0, Math.round(durationMs)),
    assertions: assertions.map((item) => ({
      name: String(item.name),
      passed: Boolean(item.passed),
      ...(item.detail !== undefined ? { detail: String(item.detail) } : {}),
    })),
    screenshots: [...screenshots],
    consoleErrors: [...consoleErrors],
    pageErrors: [...pageErrors],
    domViolations: [...domViolations],
    error: error === undefined ? null : error,
    ...(reason ? { reason: String(reason) } : {}),
  };
}

export function buildStagingQaReport({
  version,
  commit,
  sidecarVersion,
  startedAt,
  finishedAt,
  themes,
  scenarios,
  readOnlyViolations = [],
  teardownVerified = false,
  fatalError = null,
}) {
  const hasFailedScenario = scenarios.some((scenario) => scenario.status === "fail");
  const hasReadOnlyViolations = readOnlyViolations.length > 0;
  const overallStatus =
    hasFailedScenario || hasReadOnlyViolations || !teardownVerified || fatalError !== null
      ? "fail"
      : "pass";

  const summary = {
    total: scenarios.length,
    passed: scenarios.filter((item) => item.status === "pass").length,
    failed: scenarios.filter((item) => item.status === "fail").length,
    blocked: scenarios.filter((item) => item.status === "blocked").length,
    skipped: scenarios.filter((item) => item.status === "skipped").length,
  };

  return {
    version: String(version ?? "0.0.0"),
    commit: String(commit ?? "unknown"),
    sidecarVersion: String(sidecarVersion ?? "unknown"),
    startedAt: String(startedAt),
    finishedAt: String(finishedAt),
    overallStatus,
    themes: [...themes],
    summary,
    scenarios,
    readOnlyViolations: [...readOnlyViolations],
    teardownVerified: Boolean(teardownVerified),
    ...(fatalError !== null ? { fatalError: String(fatalError) } : {}),
  };
}

export function validateReportSchema(report) {
  const errors = [];
  if (typeof report !== "object" || report === null || Array.isArray(report)) {
    return { ok: false, errors: ["Report must be a JSON object."] };
  }

  for (const field of ["version", "commit", "sidecarVersion", "startedAt", "finishedAt"]) {
    if (typeof report[field] !== "string" || report[field].trim().length === 0) {
      errors.push(`Field "${field}" must be a non-empty string.`);
    }
  }
  if (!VALID_OVERALL_STATUSES.has(report.overallStatus)) {
    errors.push(`Field "overallStatus" must be "pass" or "fail".`);
  }
  if (!Array.isArray(report.themes) || report.themes.length === 0) {
    errors.push(`Field "themes" must be a non-empty array.`);
  }
  if (!Array.isArray(report.scenarios)) {
    errors.push(`Field "scenarios" must be an array.`);
  } else {
    for (let i = 0; i < report.scenarios.length; i += 1) {
      const entry = report.scenarios[i];
      const prefix = `scenarios[${i}]`;
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        errors.push(`${prefix} must be an object.`);
        continue;
      }
      if (typeof entry.id !== "string" || !/^B0[1-9]$/.test(entry.id)) {
        errors.push(`${prefix}.id must match B01..B09.`);
      }
      if (typeof entry.theme !== "string" || !["dark", "light"].includes(entry.theme)) {
        errors.push(`${prefix}.theme must be "dark" or "light".`);
      }
      if (!VALID_SCENARIO_STATUSES.has(entry.status)) {
        errors.push(`${prefix}.status must be one of pass, fail, blocked, skipped.`);
      }
      if (
        typeof entry.durationMs !== "number" ||
        !Number.isFinite(entry.durationMs) ||
        entry.durationMs < 0
      ) {
        errors.push(`${prefix}.durationMs must be a non-negative finite number.`);
      }
      for (const arrayField of [
        "assertions",
        "screenshots",
        "consoleErrors",
        "pageErrors",
        "domViolations",
      ]) {
        if (!Array.isArray(entry[arrayField])) {
          errors.push(`${prefix}.${arrayField} must be an array.`);
        }
      }
      if (entry.error !== null && typeof entry.error !== "string") {
        errors.push(`${prefix}.error must be a string or null.`);
      }
    }
  }
  if (!Array.isArray(report.readOnlyViolations)) {
    errors.push(`Field "readOnlyViolations" must be an array.`);
  }
  if (typeof report.teardownVerified !== "boolean") {
    errors.push(`Field "teardownVerified" must be a boolean.`);
  }
  if (report.overallStatus === "pass") {
    if (!report.teardownVerified) {
      errors.push(`"overallStatus" cannot be "pass" when "teardownVerified" is false.`);
    }
    if (Array.isArray(report.readOnlyViolations) && report.readOnlyViolations.length > 0) {
      errors.push(`"overallStatus" cannot be "pass" when readOnlyViolations is non-empty.`);
    }
    if (
      Array.isArray(report.scenarios) &&
      report.scenarios.some((entry) => entry?.status === "fail")
    ) {
      errors.push(`"overallStatus" cannot be "pass" when any scenario failed.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function writeReportAtomic(outDir, report) {
  const validation = validateReportSchema(report);
  if (!validation.ok) {
    throw new Error(`Invalid staging QA report schema: ${validation.errors.join("; ")}`);
  }
  NodeFS.mkdirSync(outDir, { recursive: true });
  const destination = NodePath.join(outDir, "report.json");
  const tempPath = NodePath.join(
    outDir,
    `.report.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
  );
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tempPath, destination);
  return destination;
}
