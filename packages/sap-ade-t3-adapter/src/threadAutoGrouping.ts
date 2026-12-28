// oxlint-disable effecttsgo/node-builtin-import -- Deterministic SHA-256 suffix keeps long auto-group IDs within ThreadGroup's 64-char limit.
import * as NodeCrypto from "node:crypto";

import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  SAP_TRANSPORT_TRACKER_KIND,
  isValidSapTransportKey,
  normalizeSapTransportKey,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import type { SapAdeThreadIssueSummary } from "./protocol.ts";

export const SAP_ADE_AUTO_GROUP_ID_PREFIX = "sap-ade_" as const;
export const SAP_ADE_AUTO_GROUP_JIRA_PREFIX = "sap-ade_jira_" as const;
export const SAP_ADE_AUTO_GROUP_CTS_PREFIX = "sap-ade_cts_" as const;

export type SapThreadAutoGroupKind = "jira" | "cts";
export interface SapThreadAutoGroupHint {
  readonly jiraKey?: string | undefined;
  readonly jiraTitle?: string | undefined;
  readonly transportId?: string | undefined;
  readonly transportTitle?: string | undefined;
}
export interface SapThreadAutoGroupKey {
  readonly kind: SapThreadAutoGroupKind;
  readonly key: string;
  readonly title: string;
}
export interface SapThreadAutoGroupExistingThread {
  readonly id: string;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
  readonly group?: ThreadGroup | null | undefined;
}
export interface SapThreadAutoGroupCandidate {
  readonly id: string;
  readonly isListedTopLevel: boolean;
  readonly archivedAt: unknown;
  readonly deletedAt: unknown;
  readonly group?: ThreadGroup | null | undefined;
  readonly issues?: ReadonlyArray<SapAdeThreadIssueSummary> | undefined;
}
export interface SapThreadAutoGroupPlan {
  readonly kind: SapThreadAutoGroupKind;
  readonly key: string;
  readonly group: ThreadGroup;
  readonly expectedGroup: ThreadGroup | null;
  readonly commandId: string;
}

const MAX_ID_LEN = 64;
const MAX_NAME_LEN = 80;
const HASH_LEN = 8;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const isSapAdeAutoThreadGroupId = (id: string | null | undefined): boolean =>
  typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_ID_PREFIX);
export const isSapAdeJiraThreadGroupId = (id: string | null | undefined): boolean =>
  typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_JIRA_PREFIX);
export const isSapAdeCtsThreadGroupId = (id: string | null | undefined): boolean =>
  typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_CTS_PREFIX);
export const normalizeSapJiraGroupKey = (raw: string | null | undefined): string =>
  typeof raw === "string" ? raw.trim().toUpperCase() : "";
export const normalizeSapCtsGroupKey = (raw: string | null | undefined): string => {
  if (typeof raw !== "string") return "";
  const n = normalizeSapTransportKey(raw);
  return isValidSapTransportKey(n) ? n : "";
};

export function buildSapAdeThreadGroupId(kind: SapThreadAutoGroupKind, rawKey: string): string {
  const prefix = kind === "jira" ? SAP_ADE_AUTO_GROUP_JIRA_PREFIX : SAP_ADE_AUTO_GROUP_CTS_PREFIX;
  const canonical =
    kind === "jira" ? normalizeSapJiraGroupKey(rawKey) : normalizeSapCtsGroupKey(rawKey);
  const seg = canonical.replace(/[^A-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  const hash = NodeCrypto.createHash("sha256")
    .update(`${kind}:${canonical || rawKey}`)
    .digest("hex")
    .slice(0, HASH_LEN);
  const body = seg || hash;
  if (`${prefix}${body}`.length <= MAX_ID_LEN) return `${prefix}${body}`;
  const maxBody = Math.max(1, MAX_ID_LEN - prefix.length - HASH_LEN - 1);
  return `${prefix}${body.slice(0, maxBody).replace(/[_-]+$/g, "") || body.slice(0, maxBody)}_${hash}`;
}

const truncateGraphemeSafe = (text: string, max: number): string => {
  const kept: string[] = [];
  let len = 0;
  let next = "";
  for (const { segment } of graphemes.segment(text.replace(/[\p{Cc}\s]+/gu, " ").trim())) {
    if (len + segment.length > max) {
      next = segment;
      break;
    }
    kept.push(segment);
    len += segment.length;
  }
  while (kept.length > 0 && /^\p{M}/u.test(next)) next = kept.pop() ?? "";
  return kept.join("").trim();
};

export function formatSapAdeThreadGroupName(rawKey: string, rawTitle?: string | null): string {
  const cleanKey = truncateGraphemeSafe(rawKey, MAX_NAME_LEN) || "SAP";
  const cleanTitle =
    typeof rawTitle === "string" ? rawTitle.replace(/[\p{Cc}\s]+/gu, " ").trim() : "";
  const upperKey = cleanKey.toUpperCase();
  const deduped =
    cleanTitle.toUpperCase() === upperKey
      ? ""
      : cleanTitle.toUpperCase().startsWith(upperKey) &&
          /^[\s:·\-–—]+/u.test(cleanTitle.slice(upperKey.length))
        ? cleanTitle
            .slice(upperKey.length)
            .replace(/^[\s:·\-–—]+/u, "")
            .trim()
        : cleanTitle;
  return (
    truncateGraphemeSafe(deduped ? `${cleanKey} · ${deduped}` : cleanKey, MAX_NAME_LEN) || cleanKey
  );
}

export const buildSapAdeAutoGroupCommandId = (threadId: string, groupId: string): string =>
  `sap-ade-auto-group:${threadId}:${groupId}`;

export function resolveSapThreadAutoGroupKey(
  issues: ReadonlyArray<SapAdeThreadIssueSummary> | undefined,
  hint?: SapThreadAutoGroupHint,
  currentGroupId?: string | null,
): SapThreadAutoGroupKey | null {
  const collect = (kind: SapThreadAutoGroupKind) => {
    const out: SapThreadAutoGroupKey[] = [];
    const seen = new Set<string>();
    const add = (rawKey?: string, rawTitle?: string) => {
      const key =
        kind === "jira" ? normalizeSapJiraGroupKey(rawKey) : normalizeSapCtsGroupKey(rawKey);
      if (key && !seen.has(key)) {
        seen.add(key);
        out.push({ kind, key, title: rawTitle?.trim() ?? "" });
      }
    };
    for (const i of issues ?? []) {
      const tr = i.tracker.trim().toLowerCase();
      if (kind === "jira" && tr === "jira") add(i.displayKey?.trim() || i.key?.trim(), i.title);
      else if (kind === "cts" && tr === SAP_TRANSPORT_TRACKER_KIND)
        add(i.key?.trim() || i.displayKey?.trim(), i.title);
    }
    if (kind === "jira") add(hint?.jiraKey, hint?.jiraTitle);
    else add(hint?.transportId, hint?.transportTitle);
    return out;
  };
  for (const [kind, isCurrent] of [
    ["jira", isSapAdeJiraThreadGroupId(currentGroupId)],
    ["cts", isSapAdeCtsThreadGroupId(currentGroupId)],
  ] as const) {
    const items = collect(kind);
    if (items.length > 0)
      return (
        (isCurrent
          ? items.find((c) => buildSapAdeThreadGroupId(kind, c.key) === currentGroupId)
          : undefined) ?? items[0]!
      );
  }
  return null;
}

export function computeSapThreadAutoGroupPlan(input: {
  readonly thread: SapThreadAutoGroupCandidate;
  readonly activeThreads?: ReadonlyArray<SapThreadAutoGroupExistingThread> | undefined;
  readonly hint?: SapThreadAutoGroupHint | undefined;
}): SapThreadAutoGroupPlan | null {
  const { thread } = input;
  if (!thread.isListedTopLevel || thread.archivedAt !== null || thread.deletedAt !== null)
    return null;
  const currentGroup = thread.group ?? null;
  if (currentGroup !== null && !isSapAdeAutoThreadGroupId(currentGroup.id)) return null;
  const resolved = resolveSapThreadAutoGroupKey(thread.issues, input.hint, currentGroup?.id);
  if (!resolved) return null;
  const targetId = buildSapAdeThreadGroupId(resolved.kind, resolved.key);
  if (currentGroup?.id === targetId) return null;
  const existingName = input.activeThreads?.find(
    (c) => c.deletedAt == null && c.archivedAt == null && c.group?.id === targetId,
  )?.group?.name;
  return {
    kind: resolved.kind,
    key: resolved.key,
    group: {
      id: targetId,
      name: existingName?.trim() || formatSapAdeThreadGroupName(resolved.key, resolved.title),
    },
    expectedGroup: currentGroup,
    commandId: buildSapAdeAutoGroupCommandId(thread.id, targetId),
  };
}

export const mergeSapThreadAutoGroupHint = (
  a?: SapThreadAutoGroupHint,
  b?: SapThreadAutoGroupHint,
): SapThreadAutoGroupHint | undefined =>
  !a
    ? b
    : !b
      ? a
      : {
          jiraKey: b.jiraKey ?? a.jiraKey,
          jiraTitle: b.jiraTitle ?? a.jiraTitle,
          transportId: b.transportId ?? a.transportId,
          transportTitle: b.transportTitle ?? a.transportTitle,
        };

export function createSapThreadAutoGroupSerializer() {
  const entries = new Map<
    string,
    { running: Promise<boolean>; rerun: boolean; pending: SapThreadAutoGroupHint | undefined }
  >();
  return {
    run(
      threadId: string,
      hint: SapThreadAutoGroupHint | undefined,
      execute: (h?: SapThreadAutoGroupHint) => Promise<boolean>,
    ): Promise<boolean> {
      const ex = entries.get(threadId);
      if (ex) {
        ex.rerun = true;
        ex.pending = mergeSapThreadAutoGroupHint(ex.pending, hint);
        return ex.running;
      }
      const entry: {
        running: Promise<boolean>;
        rerun: boolean;
        pending: SapThreadAutoGroupHint | undefined;
      } = { running: Promise.resolve(false), rerun: false, pending: undefined };
      entry.running = (async () => {
        let applied = false;
        let nextHint = hint;
        try {
          while (true) {
            if (await execute(nextHint).catch(() => false)) applied = true;
            if (!entry.rerun) break;
            entry.rerun = false;
            nextHint = mergeSapThreadAutoGroupHint(nextHint, entry.pending);
            entry.pending = undefined;
          }
          return applied;
        } finally {
          entries.delete(threadId);
        }
      })();
      entries.set(threadId, entry);
      return entry.running;
    },
  };
}
