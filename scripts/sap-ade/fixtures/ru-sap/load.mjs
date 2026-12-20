// Anonymized Russian SAP fixtures for local dev, contract tests, and E2E scenarios.
import * as NodeFS from "node:fs";

const FIXTURES_URL = new URL("./fixtures.json", import.meta.url);
const RAW_FIXTURES_TEXT = NodeFS.readFileSync(FIXTURES_URL, "utf8");
const data = JSON.parse(RAW_FIXTURES_TEXT);

export const meta = data.meta;
export const projects = data.projects;
export const threads = data.threads;
export const mock = data.mock;
export const sapFixtures = data.sap;
export const leakPattern = new RegExp(data.leakPattern, "i");

export function loadRuSapFixtures() {
  return structuredClone(data);
}

export function claudeTurns() {
  const t = data.turns;
  return [...t.title, t.rounding, t.whereUsed, t.atc].map((entry) =>
    entry.steps
      ? {
          ...entry,
          steps: entry.steps.map((step) =>
            step.write ? { write: step.write.path, content: step.write.content } : step,
          ),
        }
      : entry,
  );
}

function collectStringValues(value, path = "$", out = []) {
  if (typeof value === "string") {
    out.push({ path, text: value });
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      collectStringValues(value[i], `${path}[${i}]`, out);
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (path === "$" && key === "leakPattern") continue;
      collectStringValues(entry, `${path}.${key}`, out);
    }
  }
  return out;
}

export function findFixtureLeaks(input = data) {
  const strings = collectStringValues(input);
  const matcher = new RegExp(data.leakPattern, "gi");
  const hits = [];
  for (const { path, text } of strings) {
    for (const match of text.matchAll(matcher)) {
      const index = match.index ?? 0;
      hits.push({
        match: match[0],
        context: `${path}: ${text.slice(Math.max(0, index - 24), index + match[0].length + 24)}`,
      });
    }
  }
  return hits;
}

export function assertNoFixtureLeaks(input = data) {
  const hits = findFixtureLeaks(input);
  if (hits.length > 0) {
    const preview = hits
      .slice(0, 5)
      .map((hit) => `${hit.match} in ...${hit.context}...`)
      .join("; ");
    throw new Error(`Fixture leak pattern matched (${hits.length}): ${preview}`);
  }
}
