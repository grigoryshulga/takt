import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import { useEffect, useSyncExternalStore } from "react";

type ScenarioTitleCaller = (
  name: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<McpAppCallToolResult>;

const scenarioTitles = new Map<string, string>();
const listeners = new Set<() => void>();

const FAILURE_COOLDOWN_MS = 60_000;
let inFlightListFetch: Promise<void> | null = null;
let listFetchedOnce = false;
let failedUntil = 0;
let snapshotVersion = 0;

const notify = () => {
  snapshotVersion += 1;
  for (const listener of listeners) listener();
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

export function getDatagenScenarioTitle(scenarioId: string | undefined): string | undefined {
  if (!scenarioId) return undefined;
  return scenarioTitles.get(scenarioId);
}

export function rememberDatagenScenarioTitle(
  scenarioId: string | undefined,
  title: string | undefined,
): void {
  const id = asStr(scenarioId);
  const cleanTitle = asStr(title);
  if (!id || !cleanTitle || cleanTitle === id) return;
  if (scenarioTitles.get(id) === cleanTitle) return;
  scenarioTitles.set(id, cleanTitle);
  notify();
}

export function rememberDatagenScenarios(
  items: ReadonlyArray<{ readonly scenarioId?: string; readonly title?: string }>,
): void {
  let changed = false;
  for (const item of items) {
    const id = asStr(item.scenarioId);
    const cleanTitle = asStr(item.title);
    if (!id || !cleanTitle || cleanTitle === id) continue;
    if (scenarioTitles.get(id) !== cleanTitle) {
      scenarioTitles.set(id, cleanTitle);
      changed = true;
    }
  }
  if (changed) notify();
}

export function resetDatagenScenarioTitleCache(): void {
  scenarioTitles.clear();
  inFlightListFetch = null;
  listFetchedOnce = false;
  failedUntil = 0;
  notify();
}

function extractScenariosFromToolResult(
  result: McpAppCallToolResult | undefined,
): ReadonlyArray<{ readonly scenarioId?: string; readonly title?: string }> {
  if (!result || result.isError === true) return [];
  let record: Record<string, unknown> | undefined;
  if (isRec(result.structuredContent)) {
    record = result.structuredContent;
  } else if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (isRec(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (isRec(parsed)) {
            record = parsed;
            break;
          }
        } catch {}
      }
    }
  }
  if (!record || !Array.isArray(record.scenarios)) return [];
  return record.scenarios.filter(isRec).map((s) => ({
    scenarioId: asStr(s.scenarioId) ?? asStr(s.id),
    title: asStr(s.title) ?? asStr(s.scenarioName) ?? asStr(s.name),
  }));
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => snapshotVersion;

export function useDatagenScenarioTitle(
  scenarioId: string | undefined,
  callAppTool: ScenarioTitleCaller | undefined,
): string | undefined {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const cached = getDatagenScenarioTitle(scenarioId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves human-readable scenario title once via cached datagen_scenario_list lookup
  useEffect(() => {
    if (!scenarioId || cached || !callAppTool || listFetchedOnce) return;
    if (Date.now() < failedUntil) return;
    if (inFlightListFetch) return;
    inFlightListFetch = (async () => {
      try {
        const res = await callAppTool("datagen_scenario_list", {});
        const items = extractScenariosFromToolResult(res);
        if (items.length > 0) {
          listFetchedOnce = true;
          rememberDatagenScenarios(items);
        } else {
          failedUntil = Date.now() + FAILURE_COOLDOWN_MS;
        }
      } catch {
        failedUntil = Date.now() + FAILURE_COOLDOWN_MS;
      } finally {
        inFlightListFetch = null;
      }
    })();
  }, [scenarioId, cached, callAppTool]);

  return cached;
}
