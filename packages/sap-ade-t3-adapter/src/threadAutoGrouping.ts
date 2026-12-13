// oxlint-disable effecttsgo/node-builtin-import -- Deterministic SHA-256 suffix keeps long auto-group IDs within ThreadGroup's 64-char limit.
import * as NodeCrypto from "node:crypto";

import type { ThreadGroup } from "@t3tools/contracts";
import {
  SAP_TRANSPORT_TRACKER_KIND,
  isValidSapTransportKey,
  normalizeSapTransportKey,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";

import type { SapAdeThreadIssueSummary } from "./protocol.ts";

export const SAP_ADE_AUTO_GROUP_ID_PREFIX = "sap-ade_" as const;
export const SAP_ADE_AUTO_GROUP_JIRA_PREFIX = "sap-ade_jira_" as const;
export const SAP_ADE_AUTO_GROUP_CTS_PREFIX = "sap-ade_cts_" as const;

const THREAD_GROUP_ID_MAX_LENGTH = 64;
const THREAD_GROUP_NAME_MAX_LENGTH = 80;
const HASH_SUFFIX_LENGTH = 8;

const nameGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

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

export function isSapAdeAutoThreadGroupId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_ID_PREFIX);
}

export function isSapAdeJiraThreadGroupId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_JIRA_PREFIX);
}

export function isSapAdeCtsThreadGroupId(id: string | null | undefined): boolean {
  return typeof id === "string" && id.startsWith(SAP_ADE_AUTO_GROUP_CTS_PREFIX);
}

export function normalizeSapJiraGroupKey(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toUpperCase();
}

export function normalizeSapCtsGroupKey(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const normalized = normalizeSapTransportKey(raw);
  return isValidSapTransportKey(normalized) ? normalized : "";
}

const sanitizeGroupIdSegment = (rawKey: string): string => {
  const sanitized = rawKey
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return sanitized;
};

const shortSha256 = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, HASH_SUFFIX_LENGTH);

export function buildSapAdeThreadGroupId(kind: SapThreadAutoGroupKind, rawKey: string): string {
  const prefix = kind === "jira" ? SAP_ADE_AUTO_GROUP_JIRA_PREFIX : SAP_ADE_AUTO_GROUP_CTS_PREFIX;
  const canonical =
    kind === "jira" ? normalizeSapJiraGroupKey(rawKey) : normalizeSapCtsGroupKey(rawKey);
  const segment = sanitizeGroupIdSegment(canonical);
  const hash = shortSha256(`${kind}:${canonical || rawKey}`);
  const effectiveSegment = segment.length > 0 ? segment : hash;
  const candidate = `${prefix}${effectiveSegment}`;
  if (candidate.length <= THREAD_GROUP_ID_MAX_LENGTH) {
    return candidate;
  }
  const maxBodyLength = THREAD_GROUP_ID_MAX_LENGTH - prefix.length - HASH_SUFFIX_LENGTH - 1;
  const truncated = effectiveSegment.slice(0, Math.max(1, maxBodyLength)).replace(/[_-]+$/g, "");
  const safeBody =
    truncated.length > 0 ? truncated : effectiveSegment.slice(0, Math.max(1, maxBodyLength));
  return `${prefix}${safeBody}_${hash}`;
}

const truncateGraphemeSafe = (text: string, maxLength: number): string => {
  const cleaned = text.replace(/[\p{Cc}\s]+/gu, " ").trim();
  const kept: string[] = [];
  let length = 0;
  let next = "";
  for (const { segment } of nameGraphemes.segment(cleaned)) {
    if (length + segment.length > maxLength) {
      next = segment;
      break;
    }
    kept.push(segment);
    length += segment.length;
  }
  while (kept.length > 0 && /^\p{M}/u.test(next)) {
    next = kept.pop() ?? "";
  }
  return kept.join("").trim();
};

const stripDuplicateKeyPrefix = (key: string, title: string): string => {
  const upperTitle = title.toUpperCase();
  if (upperTitle === key) return "";
  if (!upperTitle.startsWith(key)) return title;
  const remainder = title.slice(key.length);
  if (/^[\s:·\-–—]+/u.test(remainder)) {
    return remainder.replace(/^[\s:·\-–—]+/u, "").trim();
  }
  return title;
};

export function formatSapAdeThreadGroupName(
  rawKey: string,
  rawTitle?: string | null | undefined,
): string {
  const cleanKey = truncateGraphemeSafe(rawKey, THREAD_GROUP_NAME_MAX_LENGTH) || "SAP";
  const cleanTitle =
    typeof rawTitle === "string" ? rawTitle.replace(/[\p{Cc}\s]+/gu, " ").trim() : "";
  const dedupedTitle =
    cleanTitle.length > 0 ? stripDuplicateKeyPrefix(cleanKey.toUpperCase(), cleanTitle) : "";
  const combined = dedupedTitle.length > 0 ? `${cleanKey} · ${dedupedTitle}` : cleanKey;
  return truncateGraphemeSafe(combined, THREAD_GROUP_NAME_MAX_LENGTH) || cleanKey;
}

export function buildSapAdeAutoGroupCommandId(threadId: string, groupId: string): string {
  return `sap-ade-auto-group:${threadId}:${groupId}`;
}

export function resolveSapThreadAutoGroupKey(
  issues: ReadonlyArray<SapAdeThreadIssueSummary> | undefined,
  hint?: SapThreadAutoGroupHint | undefined,
  currentGroupId?: string | null | undefined,
): SapThreadAutoGroupKey | null {
  const jiraCandidates: Array<SapThreadAutoGroupKey> = [];
  const ctsCandidates: Array<SapThreadAutoGroupKey> = [];
  const seenJira = new Set<string>();
  const seenCts = new Set<string>();

  const pushJira = (rawKey: string | undefined, rawTitle: string | undefined) => {
    const key = normalizeSapJiraGroupKey(rawKey);
    if (key.length === 0 || seenJira.has(key)) return;
    seenJira.add(key);
    jiraCandidates.push({ kind: "jira", key, title: rawTitle?.trim() ?? "" });
  };

  const pushCts = (rawKey: string | undefined, rawTitle: string | undefined) => {
    const key = normalizeSapCtsGroupKey(rawKey);
    if (key.length === 0 || seenCts.has(key)) return;
    seenCts.add(key);
    ctsCandidates.push({ kind: "cts", key, title: rawTitle?.trim() ?? "" });
  };

  if (issues !== undefined) {
    for (const issue of issues) {
      const tracker = issue.tracker.trim().toLowerCase();
      if (tracker === "jira") {
        const key = issue.displayKey?.trim() || issue.key?.trim();
        pushJira(key, issue.title);
      } else if (tracker === SAP_TRANSPORT_TRACKER_KIND) {
        const key = issue.key?.trim() || issue.displayKey?.trim();
        pushCts(key, issue.title);
      }
    }
  }

  pushJira(hint?.jiraKey, hint?.jiraTitle);
  pushCts(hint?.transportId, hint?.transportTitle);

  if (jiraCandidates.length > 0) {
    if (isSapAdeJiraThreadGroupId(currentGroupId)) {
      const stableMatch = jiraCandidates.find(
        (candidate) => buildSapAdeThreadGroupId("jira", candidate.key) === currentGroupId,
      );
      if (stableMatch !== undefined) return stableMatch;
    }
    return jiraCandidates[0]!;
  }

  if (ctsCandidates.length > 0) {
    if (isSapAdeCtsThreadGroupId(currentGroupId)) {
      const stableMatch = ctsCandidates.find(
        (candidate) => buildSapAdeThreadGroupId("cts", candidate.key) === currentGroupId,
      );
      if (stableMatch !== undefined) return stableMatch;
    }
    return ctsCandidates[0]!;
  }

  return null;
}

export function computeSapThreadAutoGroupPlan(input: {
  readonly thread: SapThreadAutoGroupCandidate;
  readonly activeThreads?: ReadonlyArray<SapThreadAutoGroupExistingThread> | undefined;
  readonly hint?: SapThreadAutoGroupHint | undefined;
}): SapThreadAutoGroupPlan | null {
  const { thread } = input;
  if (!thread.isListedTopLevel || thread.archivedAt !== null || thread.deletedAt !== null) {
    return null;
  }

  const currentGroup = thread.group ?? null;
  if (currentGroup !== null && !isSapAdeAutoThreadGroupId(currentGroup.id)) {
    return null;
  }

  const resolved = resolveSapThreadAutoGroupKey(thread.issues, input.hint, currentGroup?.id);
  if (resolved === null) return null;

  const targetId = buildSapAdeThreadGroupId(resolved.kind, resolved.key);
  if (currentGroup !== null && currentGroup.id === targetId) {
    return null;
  }

  const existingName = input.activeThreads?.find(
    (candidate) =>
      candidate.deletedAt == null &&
      candidate.archivedAt == null &&
      candidate.group?.id === targetId,
  )?.group?.name;

  const targetName =
    existingName !== undefined && existingName.trim().length > 0
      ? existingName
      : formatSapAdeThreadGroupName(resolved.key, resolved.title);

  return {
    kind: resolved.kind,
    key: resolved.key,
    group: {
      id: targetId,
      name: targetName,
    },
    expectedGroup: currentGroup,
    commandId: buildSapAdeAutoGroupCommandId(thread.id, targetId),
  };
}

export function mergeSapThreadAutoGroupHint(
  current: SapThreadAutoGroupHint | undefined,
  next: SapThreadAutoGroupHint | undefined,
): SapThreadAutoGroupHint | undefined {
  if (current === undefined) return next;
  if (next === undefined) return current;
  return {
    jiraKey: next.jiraKey ?? current.jiraKey,
    jiraTitle: next.jiraTitle ?? current.jiraTitle,
    transportId: next.transportId ?? current.transportId,
    transportTitle: next.transportTitle ?? current.transportTitle,
  };
}

interface ThreadAutoGroupQueueEntry {
  running: Promise<boolean>;
  rerunNeeded: boolean;
  pendingHint: SapThreadAutoGroupHint | undefined;
}

/**
 * Serializes auto-grouping per threadId and coalesces bursts (e.g. parallel
 * linkTransportJiraIssue + linkSapTransportIssue) into one follow-up pass.
 */
export function createSapThreadAutoGroupSerializer() {
  const entries = new Map<string, ThreadAutoGroupQueueEntry>();

  const run = (
    threadId: string,
    hint: SapThreadAutoGroupHint | undefined,
    execute: (effectiveHint: SapThreadAutoGroupHint | undefined) => Promise<boolean>,
  ): Promise<boolean> => {
    const existing = entries.get(threadId);
    if (existing !== undefined) {
      existing.rerunNeeded = true;
      existing.pendingHint = mergeSapThreadAutoGroupHint(existing.pendingHint, hint);
      return existing.running;
    }

    const entry: ThreadAutoGroupQueueEntry = {
      running: Promise.resolve(false),
      rerunNeeded: false,
      pendingHint: undefined,
    };

    const loop = (async (): Promise<boolean> => {
      let applied = false;
      let nextHint = hint;
      try {
        while (true) {
          const changed = await execute(nextHint).catch(() => false);
          if (changed) applied = true;
          if (!entry.rerunNeeded) break;
          entry.rerunNeeded = false;
          nextHint = mergeSapThreadAutoGroupHint(nextHint, entry.pendingHint);
          entry.pendingHint = undefined;
        }
        return applied;
      } finally {
        entries.delete(threadId);
      }
    })();

    entry.running = loop;
    entries.set(threadId, entry);
    return loop;
  };

  return { run };
}
