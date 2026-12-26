// Anonymized Russian SAP fixtures for local dev, contract tests, and E2E scenarios.
import * as NodeFS from "node:fs";

const data = JSON.parse(NodeFS.readFileSync(new URL("./fixtures.json", import.meta.url), "utf8"));
export const { meta, projects, threads, mock, sap: sapFixtures } = data;
export const leakPattern = new RegExp(data.leakPattern, "i");
export const loadRuSapFixtures = () => structuredClone(data);
export const claudeTurns = () => {
  const t = data.turns;
  return [...t.title, t.rounding, t.whereUsed, t.atc].map((e) =>
    e.steps
      ? {
          ...e,
          steps: e.steps.map((s) =>
            s.write ? { write: s.write.path, content: s.write.content } : s,
          ),
        }
      : e,
  );
};

function collectStrings(v, path = "$", out = []) {
  if (typeof v === "string") out.push({ path, text: v });
  else if (Array.isArray(v)) v.forEach((x, i) => collectStrings(x, `${path}[${i}]`, out));
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v))
      if (!(path === "$" && k === "leakPattern")) collectStrings(x, `${path}.${k}`, out);
  return out;
}

export function findFixtureLeaks(input = data) {
  const re = new RegExp(data.leakPattern, "gi");
  return collectStrings(input).flatMap(({ path, text }) =>
    [...text.matchAll(re)].map((m) => ({
      match: m[0],
      context: `${path}: ${text.slice(Math.max(0, (m.index ?? 0) - 24), (m.index ?? 0) + m[0].length + 24)}`,
    })),
  );
}

export function assertNoFixtureLeaks(input = data) {
  const hits = findFixtureLeaks(input);
  if (hits.length) {
    const sample = hits
      .slice(0, 5)
      .map((h) => `${h.match} in ...${h.context}...`)
      .join("; ");
    throw new Error(`Fixture leak pattern matched (${hits.length}): ${sample}`);
  }
}
