// Structured report.json builder, schema validator, and atomic writer for Layer B staging QA.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as RC from "../lib/releaseCommon.mjs";

export const VALID_SCENARIO_STATUSES = new Set("pass fail blocked skipped".split(" "));
export const VALID_OVERALL_STATUSES = new Set(["pass", "fail"]);

export function createScenarioResult(o) {
  const { id, theme, status = "fail", durationMs = 0, assertions = [], screenshots = [] } = o;
  const {
    consoleErrors = [],
    pageErrors = [],
    domViolations = [],
    error = null,
    reason = null,
  } = o;
  return {
    id,
    theme,
    status,
    durationMs: Math.max(0, Math.round(durationMs)),
    assertions: assertions.map((a) => ({
      name: String(a.name),
      passed: Boolean(a.passed),
      ...(a.detail !== undefined && { detail: String(a.detail) }),
    })),
    screenshots: [...screenshots],
    consoleErrors: [...consoleErrors],
    pageErrors: [...pageErrors],
    domViolations: [...domViolations],
    error: error === undefined ? null : error,
    ...(reason && { reason: String(reason) }),
  };
}

export function buildStagingQaReport(o) {
  const { version, commit, sidecarVersion, startedAt, finishedAt, themes, scenarios } = o;
  const { readOnlyViolations = [], teardownVerified = false, fatalError = null } = o;
  const cnt = (s) => scenarios.filter((x) => x.status === s).length;
  const failed = cnt("fail");
  const bad = failed || readOnlyViolations.length || !teardownVerified || fatalError !== null;
  return {
    version: String(version ?? "0.0.0"),
    commit: String(commit ?? "unknown"),
    sidecarVersion: String(sidecarVersion ?? "unknown"),
    startedAt: String(startedAt),
    finishedAt: String(finishedAt),
    overallStatus: bad ? "fail" : "pass",
    themes: [...themes],
    summary: {
      total: scenarios.length,
      passed: cnt("pass"),
      failed,
      blocked: cnt("blocked"),
      skipped: cnt("skipped"),
    },
    scenarios,
    readOnlyViolations: [...readOnlyViolations],
    teardownVerified: Boolean(teardownVerified),
    ...(fatalError !== null && { fatalError: String(fatalError) }),
  };
}

export function validateReportSchema(r) {
  if (!RC.isRecord(r)) return { ok: false, errors: ["Report must be a JSON object."] };
  const errors = [];
  const chk = (bad, msg) => bad && errors.push(msg);
  for (const f of "version commit sidecarVersion startedAt finishedAt".split(" "))
    chk(typeof r[f] !== "string" || !r[f].trim(), `Field "${f}" must be a non-empty string.`);
  chk(!VALID_OVERALL_STATUSES.has(r.overallStatus), 'Field "overallStatus" invalid.');
  chk(!Array.isArray(r.themes) || !r.themes.length, 'Field "themes" must be non-empty array.');
  chk(!Array.isArray(r.readOnlyViolations), 'Field "readOnlyViolations" must be array.');
  chk(typeof r.teardownVerified !== "boolean", 'Field "teardownVerified" must be boolean.');
  if (!Array.isArray(r.scenarios)) errors.push('Field "scenarios" must be an array.');
  else {
    r.scenarios.forEach((e, i) => {
      const p = `scenarios[${i}]`;
      if (!RC.isRecord(e)) return errors.push(`${p} must be an object.`);
      chk(typeof e.id !== "string" || !/^B0[1-9]$/.test(e.id), `${p}.id must match B01..B09.`);
      chk(e.theme !== "dark" && e.theme !== "light", `${p}.theme must be dark or light.`);
      chk(!VALID_SCENARIO_STATUSES.has(e.status), `${p}.status invalid.`);
      chk(
        typeof e.durationMs !== "number" || !Number.isFinite(e.durationMs) || e.durationMs < 0,
        `${p}.durationMs invalid.`,
      );
      for (const af of "assertions screenshots consoleErrors pageErrors domViolations".split(" "))
        chk(!Array.isArray(e[af]), `${p}.${af} must be an array.`);
      chk(e.error !== null && typeof e.error !== "string", `${p}.error must be string or null.`);
    });
  }
  if (r.overallStatus === "pass") {
    chk(!r.teardownVerified, '"overallStatus" cannot be pass when teardownVerified is false.');
    chk(
      Array.isArray(r.readOnlyViolations) && r.readOnlyViolations.length > 0,
      '"overallStatus" cannot be pass with readOnlyViolations.',
    );
    chk(
      Array.isArray(r.scenarios) && r.scenarios.some((e) => e?.status === "fail"),
      '"overallStatus" cannot be pass when scenario failed.',
    );
  }
  return { ok: !errors.length, errors };
}

export function writeReportAtomic(outDir, report) {
  const v = validateReportSchema(report);
  if (!v.ok) throw new Error(`Invalid staging QA report schema: ${v.errors.join("; ")}`);
  NodeFS.mkdirSync(outDir, { recursive: true });
  const dest = NodePath.join(outDir, "report.json");
  const tmp = NodePath.join(outDir, `.report.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`);
  NodeFS.writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  NodeFS.renameSync(tmp, dest);
  return dest;
}
