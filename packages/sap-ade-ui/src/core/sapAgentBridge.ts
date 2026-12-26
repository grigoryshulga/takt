// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- browser debounce timers and timestamps outside Effect.
import {
  AUTO_NOTIFY_CHAT_STORAGE_KEY,
  formatApprovalChatMessage,
  formatFailedUnitTestsChatMessage,
  formatReconciliationChatMessage,
  formatSapDiffUri,
  formatSapObjectUri,
  formatSapTransportUri,
  isSyntheticSapTargetType,
  normalizeSapTransportCode,
  type ApprovalChatStatus,
} from "./chatBridge";
import type { SapDiffCommentDraft } from "../diff/diffComments";
import { formatSapDiffCommentsMarkdown } from "../diff/diffComments";
import type { SapLaneNavigation } from "./laneContracts";
import {
  normalizeAbapObjectTarget,
  objectTypeCode,
  type AbapUnitTest,
  type BranchOverlapOwnerMetadata,
  type BranchOverlapReason,
  type BranchOverlapSeverity,
  type BranchOverlapTransition,
  type BugReportStatus,
  type Collision,
} from "./models";
import type { WorkspaceSapSlice } from "./sapStore";
import { parseSapViewKey, type SapViewDescriptor } from "./sapViews";
import type { ReconciliationSummary } from "../worktree/reconciliationModel";

export type SapAgentDeliveryMode = "immediate" | "errors_only" | "draft";
export type SapLandscapeEnv = "DEV" | "TEST" | "PRD";
export const AGENT_DELIVERY_MODE_STORAGE_KEY = "sap-ade:agent-delivery-mode";
export const DEFAULT_SAP_AGENT_DELIVERY_MODE: SapAgentDeliveryMode = "immediate";
export const WORKTREE_COLLISION_DEDUP_WINDOW_MS = 60_000;

export function normalizeSapAgentDeliveryMode(value: unknown): SapAgentDeliveryMode | null {
  const n = typeof value === "string" ? value.trim().toLowerCase() : "";
  return n === "immediate" || n === "errors_only"
    ? n
    : n === "draft" || n === "manual"
      ? "draft"
      : null;
}

export function readAgentDeliveryModePreference(): SapAgentDeliveryMode {
  try {
    const ls = globalThis.localStorage;
    if (!ls) return DEFAULT_SAP_AGENT_DELIVERY_MODE;
    return (
      normalizeSapAgentDeliveryMode(ls.getItem(AGENT_DELIVERY_MODE_STORAGE_KEY)) ??
      (ls.getItem(AUTO_NOTIFY_CHAT_STORAGE_KEY) === "0" ? "draft" : DEFAULT_SAP_AGENT_DELIVERY_MODE)
    );
  } catch {
    return DEFAULT_SAP_AGENT_DELIVERY_MODE;
  }
}

export function writeAgentDeliveryModePreference(mode: SapAgentDeliveryMode): void {
  try {
    globalThis.localStorage?.setItem(AGENT_DELIVERY_MODE_STORAGE_KEY, mode);
    globalThis.localStorage?.setItem(AUTO_NOTIFY_CHAT_STORAGE_KEY, mode === "draft" ? "0" : "1");
  } catch {
    /* ignore */
  }
}

export interface SapProfileLike {
  readonly system?: string | null | undefined;
  readonly client?: string | null | undefined;
  readonly label?: string | null | undefined;
  readonly id?: string | null | undefined;
  readonly environment?: string | null | undefined;
}

export function normalizeSapLandscapeEnv(
  rawOrProfile: string | SapProfileLike | null | undefined,
  fallback?: SapProfileLike | null | undefined,
): SapLandscapeEnv | undefined {
  const raw = typeof rawOrProfile === "string" ? rawOrProfile : undefined;
  const p = typeof rawOrProfile === "object" && rawOrProfile !== null ? rawOrProfile : fallback;
  for (const item of [raw, p?.environment, p?.system, p?.label, p?.id]) {
    const c = (item ?? "").trim().toUpperCase();
    if (!c) continue;
    if (c === "PRD" || c === "PROD" || c.includes("PROD") || /\bPRD\b/.test(c)) return "PRD";
    if (
      c === "TEST" ||
      c === "TST" ||
      c === "QA" ||
      c === "QAS" ||
      c.includes("TEST") ||
      /\b(?:QAS|TST|QA)\b/.test(c)
    )
      return "TEST";
    if (c === "DEV" || c.includes("DEV")) return "DEV";
  }
  return undefined;
}

export interface SapAtcFindingSummary {
  readonly priority?: "P1" | "P2" | "P3" | undefined;
  readonly rule?: string | undefined;
  readonly message: string;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line?: number | undefined;
  readonly severity?: "error" | "warning" | "info" | undefined;
  readonly sapUri?: string | undefined;
}

type ActionBase = {
  readonly eventKey?: string | undefined;
  readonly explicit?: boolean | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
};
type TargetRef = { readonly type: string; readonly name: string } | null | undefined;
type DiffKind = "review" | "operation" | "publish" | "object" | undefined;
type PropFields = {
  readonly proposalId?: string | undefined;
  readonly displayRef?: string | undefined;
  readonly title?: string | undefined;
  readonly target?: TargetRef;
  readonly transport?: string | null | undefined;
  readonly diffKind?: DiffKind;
};
type PrFields = { readonly prId: string; readonly prNumber?: number | undefined };
type ObjFields = { readonly objectType: string; readonly objectName: string };

export type SapAgentActionEvent = ActionBase &
  (
    | (PropFields & {
        readonly kind: "batch_confirmed";
        readonly state?: "confirmed" | "partial_stopped" | "failed_preflight" | undefined;
        readonly createdTransport?: string | null | undefined;
        readonly detail?: string | undefined;
        readonly syntaxErrors?: readonly string[] | undefined;
        readonly activationErrors?: readonly string[] | undefined;
      })
    | (PropFields & {
        readonly kind: "batch_rejected";
        readonly reason?: string | undefined;
        readonly comments?: readonly SapDiffCommentDraft[] | undefined;
      })
    | (Omit<PropFields, "displayRef" | "diffKind"> & {
        readonly kind: "diff_comments";
        readonly comments: readonly SapDiffCommentDraft[];
        readonly markdown?: string | undefined;
      })
    | { readonly kind: "worktree_collision"; readonly collisions: readonly Collision[] }
    | (BranchOverlapOwnerMetadata &
        ObjFields & {
          readonly kind: "worktree_collision_ownership";
          readonly transition: BranchOverlapTransition;
          readonly severity: BranchOverlapSeverity | "none";
          readonly reason: BranchOverlapReason;
          readonly objectKey: string;
          readonly methods?: readonly string[] | undefined;
          readonly agentSignal: string;
        })
    | {
        readonly kind: "st22_analyze";
        readonly dump?:
          | {
              readonly date: string;
              readonly time: string;
              readonly user: string;
              readonly runtimeError?: string | null | undefined;
              readonly exception?: string | null | undefined;
              readonly program?: string | null | undefined;
              readonly objectType?: string | null | undefined;
              readonly objectName?: string | null | undefined;
            }
          | undefined;
        readonly markdown: string;
      }
    | (ObjFields & {
        readonly kind: "unit_fix";
        readonly failedTests?: readonly AbapUnitTest[] | undefined;
        readonly markdown?: string | undefined;
      })
    | {
        readonly kind: "reconcile_report";
        readonly planId?: string | undefined;
        readonly summary?: ReconciliationSummary | undefined;
        readonly title?: string | undefined;
        readonly target?: TargetRef;
        readonly transport?: string | null | undefined;
        readonly markdown?: string | undefined;
      }
    | {
        readonly kind: "transport_bound";
        readonly transport: string;
        readonly title?: string | undefined;
        readonly detail?: string | undefined;
      }
    | (ObjFields & {
        readonly kind: "atc_fix";
        readonly trkorr?: string | undefined;
        readonly packageName?: string | undefined;
        readonly variant?: string | undefined;
        readonly findings: readonly SapAtcFindingSummary[];
        readonly markdown?: string | undefined;
      })
    | {
        readonly kind: "bug_report_decision";
        readonly reportId: string;
        readonly status: BugReportStatus;
        readonly title?: string | undefined;
        readonly issueIid?: number | undefined;
        readonly issueUrl?: string | undefined;
        readonly reason?: string | undefined;
        readonly error?: string | undefined;
        readonly updatedAt?: string | undefined;
        readonly agentSignal: string;
      }
    | (PrFields & {
        readonly kind: "sap_pr_review_submitted";
        readonly verdict: "comment" | "approve" | "request-changes";
        readonly body?: string | undefined;
        readonly inlineComments?:
          | readonly { readonly path: string; readonly line: number; readonly body: string }[]
          | undefined;
        readonly reviewId?: string | undefined;
      })
    | (PrFields & {
        readonly kind: "sap_pr_state_changed";
        readonly state: "merged" | "needs_attention" | "closed";
        readonly actorKind?: "agent" | "user" | "system" | undefined;
        readonly title?: string | undefined;
        readonly transport?: string | undefined;
        readonly reason?: string | undefined;
        readonly errorCode?: string | undefined;
        readonly errorMessage?: string | undefined;
      })
    | (PrFields & {
        readonly kind: "sap_pr_checks_failed";
        readonly commitId?: string | undefined;
        readonly failedChecks: readonly {
          readonly name: string;
          readonly summary?: string | undefined;
        }[];
      })
    | {
        readonly kind: "custom";
        readonly title?: string | undefined;
        readonly markdown: string;
        readonly isError?: boolean | undefined;
      }
  );

export interface SapAgentDispatchResult {
  readonly status:
    | "sent"
    | "drafted"
    | "fallback_draft"
    | "context_only"
    | "deduplicated"
    | "empty";
  readonly text: string;
  readonly eventKey?: string | undefined;
  readonly dispatchMode?: "auto" | "queue" | "start" | undefined;
  readonly reason?: string | undefined;
}

export interface SapUiModelContext {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly environment?: SapLandscapeEnv | undefined;
  readonly profileId?: string | undefined;
  readonly profileLabel?: string | undefined;
  readonly transport?: string | undefined;
  readonly activeSurface: "worktree" | "diff" | "repository" | "operations" | "view";
  readonly worktreeTab?: string | undefined;
  readonly activeObject?:
    | { readonly type: string; readonly name: string; readonly method?: string | undefined }
    | undefined;
  readonly activeTable?:
    | {
        readonly tableName: string;
        readonly mode?: "data" | "struct" | undefined;
        readonly where?: string | undefined;
      }
    | undefined;
  readonly activeDump?:
    | {
        readonly date: string;
        readonly time: string;
        readonly user: string;
        readonly runtimeError?: string | undefined;
        readonly program?: string | undefined;
      }
    | undefined;
  readonly activeDiff?:
    | {
        readonly proposalId?: string | undefined;
        readonly title?: string | undefined;
        readonly transport?: string | undefined;
      }
    | undefined;
  readonly lastAction?:
    | { readonly kind: SapAgentActionEvent["kind"]; readonly summary: string; readonly at: string }
    | undefined;
  readonly updatedAt?: string | undefined;
}

const opt = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
const envTag = (env: SapLandscapeEnv | undefined) => (env ? `[${env}] ` : "");
const prRef = (id: string, n?: number) =>
  n !== undefined ? `[PR#${n}](sap://pr/${n})` : `SAP PR (${id})`;
const pathBase = (raw: string | null | undefined) =>
  (raw ?? "")
    .trim()
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]+/u)
    .filter(Boolean)
    .at(-1) ?? "";
const isAbs = (v: string) =>
  v.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(v) || v.startsWith("\\\\");

function normAttnErr(raw: string | undefined, code: string | undefined): string | undefined {
  if (!raw) return undefined;
  let norm = raw.replace(/\s+/gu, " ").trim();
  const http = code?.match(/^HTTP_(\d{3})$/u)?.[1];
  if (http)
    norm = norm
      .replace(
        new RegExp(`^SAP\\s+REST\\s+request\\s+returned\\s+HTTP\\s+${http}\\s*:\\s*`, "iu"),
        "",
      )
      .trim();
  if (!norm || (code && norm.toUpperCase() === code.toUpperCase())) return undefined;
  return norm.length > 320 ? `${norm.slice(0, 319).trimEnd()}…` : norm;
}

function fmtAttnReason(i: {
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}): string | undefined {
  const code = i.errorCode?.trim().toUpperCase() || undefined;
  const msg = normAttnErr(i.errorMessage, code);
  // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — errorMessage" in Russian wake copy.
  if (code && msg) return `${code} — ${msg}`;
  const reason = normAttnErr(i.reason, code);
  // oxlint-disable-next-line t3code/no-em-dash-copy -- #292 requires "errorCode — reason" in Russian wake copy.
  if (code && reason) return `${code} — ${reason}`;
  return reason ?? msg ?? code;
}

function fmtOwnership(
  e: Extract<SapAgentActionEvent, { readonly kind: "worktree_collision_ownership" }>,
): string {
  const prefix = envTag(e.environment);
  const [rt, rn] = [e.objectType.trim(), e.objectName.trim()];
  if (!rt || !rn || isSyntheticSapTargetType(rt)) {
    const s = e.agentSignal
      .trim()
      .replace(/\b[0-9a-f]{64}\b/gi, "публикации")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "публикации")
      .replace(/\b[A-Za-z]:\\(?:[^\s\\'",;)\]]+\\)+([^\s\\'",;)\]]+)\\?/g, "$1")
      .replace(/(?<![:\w/])\/(?:[^\s/'",;)\]]+\/)+([^\s/'",;)\]]+)\/?/g, "$1")
      .replace(/\s{2,}/g, " ")
      .trim();
    return !s ? "" : /^\[(?:DEV|TEST|PROD)\]\s/u.test(s) ? s : `${prefix}${s}`;
  }
  const t = normalizeAbapObjectTarget(rt, rn);
  const objRef = `[${t.type} ${t.name}](${formatSapObjectUri(t.type, t.name)})`;
  const ms = (e.methods ?? []).map((m) => m.trim()).filter(Boolean);
  const mSfx = ms.length ? ` (методы: ${ms.join(", ")})` : "";
  const ownerRef = e.ownerDisplayRef?.trim() || "";
  const rawLoc = e.ownerBranch?.trim() || e.ownerName?.trim() || "";
  const loc = rawLoc ? (isAbs(rawLoc) ? pathBase(rawLoc) : rawLoc) : pathBase(e.ownerWorktreePath);
  const locSfx = loc ? ` (ветка \`${loc}\`)` : "";
  if (e.transition === "claimed") {
    return `${prefix}${objRef}${mSfx} занят ${ownerRef ? `публикацией ${ownerRef}` : "подготовленной публикацией"}${locSfx || (ownerRef ? "" : " в соседнем worktree")}. Приостанови правки этого объекта.`;
  }
  return `${prefix}Блокировка ${ownerRef ? `публикации ${ownerRef}` : "подготовленной публикации"}${locSfx} с ${objRef}${mSfx} снята (${e.reason === "published" ? "изменения опубликованы" : "публикация отменена"}).`;
}

export function formatWorktreeCollisionMessage(
  collisions: readonly Collision[],
  environment?: SapLandscapeEnv | undefined,
): string {
  if (!collisions.length) return "";
  const lines = collisions.slice(0, 10).map((c) => {
    const t = normalizeAbapObjectTarget(c.objectType, c.objectName);
    const ms = c.methods?.filter(Boolean).join(", ");
    const br = c.siblingBranch?.trim() || c.siblingName.trim();
    return `- ${[`[${t.type} ${t.name}](${formatSapObjectUri(t.type, t.name)})`, ...(ms ? [`методы: ${ms}`] : []), ...(br ? [`ветка \`${br}\``] : [])].join(" · ")}`;
  });
  if (collisions.length > 10) lines.push(`- …и ещё ${collisions.length - 10}`);
  return [
    `${envTag(environment)}Обнаружено пересечение с другой веткой (${collisions.length}). Проверь пересекающиеся объекты перед продолжением правок:`,
    ...lines,
  ].join("\n");
}

export function formatAtcFindingsChatMessage(i: {
  readonly objectType: string;
  readonly objectName: string;
  readonly trkorr?: string | undefined;
  readonly packageName?: string | undefined;
  readonly variant?: string | undefined;
  readonly findings: readonly SapAtcFindingSummary[];
  readonly environment?: SapLandscapeEnv | undefined;
}): string {
  const [tr, pkg, t] = [
    normalizeSapTransportCode(i.trkorr),
    i.packageName?.trim().toUpperCase() ?? "",
    normalizeAbapObjectTarget(i.objectType, i.objectName),
  ];
  const scope = tr
    ? `[CTS ${tr}](${formatSapTransportUri(tr)})`
    : pkg && !t.name
      ? `[DEVC ${pkg}](${formatSapObjectUri("DEVC", pkg)})`
      : `[${t.type} ${t.name}](${formatSapObjectUri(t.type, t.name)})`;
  const v = i.variant?.trim() ? ` (вариант ${i.variant.trim()})` : "";
  if (!i.findings.length) return `${envTag(i.environment)}ATC ${scope}${v}: замечаний нет.`;
  const lines = [
    `${envTag(i.environment)}ATC ${scope}${v}: найдено замечаний: ${i.findings.length}. Исправь:`,
  ];
  for (const f of i.findings.slice(0, 12)) {
    const on = f.objectName?.trim().toUpperCase();
    const loc = on ? ` (${f.line ? `${on}:${f.line}` : on})` : f.line ? ` (строка ${f.line})` : "";
    lines.push(
      `- ${f.priority ? `${f.priority} ` : ""}${f.rule?.trim() ? `[${f.rule.trim()}] ` : ""}${f.message.trim()}${loc}`,
    );
  }
  if (i.findings.length > 12) lines.push(`- …и ещё ${i.findings.length - 12}`);
  return lines.join("\n");
}

export function formatSapAgentActionMessage(event: SapAgentActionEvent): string {
  const prefix = envTag(event.environment);
  switch (event.kind) {
    case "batch_confirmed": {
      const status: ApprovalChatStatus =
        event.state === "partial_stopped" || event.state === "failed_preflight"
          ? event.state
          : "confirmed";
      const head = `${prefix}${formatApprovalChatMessage({ ...event, status, detail: event.detail?.trim() || undefined })}`;
      const errs = [
        ...(event.syntaxErrors ?? []).map((x) => `- Синтаксис: ${x.trim()}`),
        ...(event.activationErrors ?? []).map((x) => `- Активация: ${x.trim()}`),
      ].filter((l) => l.length > 14);
      return errs.length
        ? [head, "Ошибки проверки/активации:", ...errs.slice(0, 10)].join("\n")
        : head;
    }
    case "batch_rejected": {
      const tr = normalizeSapTransportCode(event.transport) || undefined;
      const head = `${prefix}${formatApprovalChatMessage({ ...event, status: "rejected", transport: tr, detail: event.reason })}`;
      const cs = (event.comments ?? []).filter((c) => c.text.trim().length > 0);
      const md = cs.length
        ? formatSapDiffCommentsMarkdown({
            title: event.title,
            target: event.target,
            transport: tr,
            comments: cs,
          })
        : "";
      return md ? `${head}\n\n${md}` : head;
    }
    case "diff_comments": {
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      const r = formatSapDiffCommentsMarkdown({
        title: event.title,
        target: event.target,
        transport: event.transport,
        comments: event.comments,
      });
      return r
        ? `${prefix}${r}${event.proposalId?.trim() ? `\n[Открыть Diff](${formatSapDiffUri(event.proposalId, "operation")})` : ""}`
        : "";
    }
    case "worktree_collision":
      return formatWorktreeCollisionMessage(event.collisions, event.environment);
    case "worktree_collision_ownership":
      return fmtOwnership(event);
    case "st22_analyze":
    case "custom":
      return event.markdown.trim();
    case "unit_fix":
      return `${prefix}${event.markdown?.trim() || formatFailedUnitTestsChatMessage(event.objectType, event.objectName, event.failedTests ?? [])}`;
    case "reconcile_report":
      if (event.markdown?.trim()) return `${prefix}${event.markdown.trim()}`;
      return `${prefix}${event.summary ? formatReconciliationChatMessage(event.summary, event.planId) : formatApprovalChatMessage({ status: "reconciled", title: event.title, target: event.target, transport: event.transport, proposalId: event.planId, diffKind: "operation" })}`;
    case "transport_bound": {
      const tr = normalizeSapTransportCode(event.transport);
      return tr
        ? `${prefix}${formatApprovalChatMessage({ status: "transport_bound", title: event.title ?? `Запрос ${tr}`, transport: tr, detail: event.detail })}`
        : "";
    }
    case "atc_fix":
      return event.markdown?.trim()
        ? `${prefix}${event.markdown.trim()}`
        : formatAtcFindingsChatMessage(event);
    case "bug_report_decision": {
      if (event.agentSignal.trim()) return event.agentSignal.trim();
      if (event.status === "submitted" || event.status === "deduplicated")
        return `Отчёт об ошибке отправлен${event.issueIid !== undefined ? ` (#${event.issueIid})` : ""}.`;
      if (event.status === "rejected")
        return `Отчёт об ошибке отклонён разработчиком${event.reason?.trim() ? `: ${event.reason.trim()}` : ""}.`;
      return event.status === "failed" || event.status === "rate_limited"
        ? `Не удалось отправить отчёт об ошибке${event.error?.trim() ? `: ${event.error.trim()}` : ""}.`
        : "";
    }
    case "sap_pr_review_submitted": {
      const v =
        event.verdict === "approve"
          ? "одобрено"
          : event.verdict === "request-changes"
            ? "запрошены правки"
            : "оставлен комментарий";
      return [
        `Ревью ${prRef(event.prId, event.prNumber)}: ${v}.`,
        ...(event.body?.trim() ? [event.body.trim()] : []),
        ...(event.inlineComments ?? []).map((i) => `- ${i.path}:${i.line}: ${i.body.trim()}`),
      ].join("\n");
    }
    case "sap_pr_state_changed": {
      if (event.state === "closed" && event.actorKind === "agent") return "";
      const [ref, title] = [
        prRef(event.prId, event.prNumber),
        event.title?.trim() ? ` «${event.title.trim()}»` : "",
      ];
      if (event.state === "merged")
        return `SAP ${ref}${title} опубликован в SAP${event.transport?.trim() ? ` (транспорт ${event.transport.trim()})` : ""}.`;
      if (event.state === "needs_attention") {
        const d = fmtAttnReason(event);
        return d
          ? `SAP ${ref}${title} требует внимания: ${d}${/[.…]$/u.test(d) ? "" : "."}`
          : `SAP ${ref}${title} требует внимания.`;
      }
      return `SAP ${ref}${title} закрыт без публикации${event.reason?.trim() ? `: ${event.reason.trim()}` : ""}.`;
    }
    case "sap_pr_checks_failed":
      return event.failedChecks.length
        ? `Не пройдены обязательные проверки ${prRef(event.prId, event.prNumber)}: ${event.failedChecks.map((i) => (i.summary?.trim() ? `${i.name} (${i.summary.trim()})` : i.name)).join(", ")}.`
        : "";
  }
}

export function isErrorOrActionEvent(e: SapAgentActionEvent): boolean {
  if (e.kind === "batch_confirmed")
    return (
      e.state === "partial_stopped" ||
      e.state === "failed_preflight" ||
      Boolean(e.syntaxErrors?.length || e.activationErrors?.length)
    );
  if (e.kind === "sap_pr_state_changed")
    return (
      !(e.state === "closed" && e.actorKind === "agent") &&
      (e.state === "needs_attention" || e.explicit === true)
    );
  if (e.kind === "reconcile_report") return e.explicit === true || e.summary?.status !== "match";
  if (e.kind === "transport_bound") return false;
  return e.kind === "custom" ? e.isError === true || e.explicit === true : true;
}

export const resolveSapActionRoute = (
  e: SapAgentActionEvent,
  mode: SapAgentDeliveryMode,
): "send" | "draft" | "context_only" =>
  e.explicit === true
    ? "send"
    : mode === "draft"
      ? "draft"
      : mode === "errors_only"
        ? isErrorOrActionEvent(e)
          ? "send"
          : "context_only"
        : "send";

function fnv1a(v: string): string {
  let h = 2166136261;
  for (let i = 0; i < v.length; i += 1) h = Math.imul(h ^ v.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function deriveSapAgentActionEventKey(e: SapAgentActionEvent, renderedText: string): string {
  if (e.eventKey?.trim()) return e.eventKey.trim();
  const sfx = fnv1a(renderedText);
  switch (e.kind) {
    case "batch_confirmed":
      return `batch_confirmed:${e.proposalId ?? e.title ?? ""}:${e.state ?? "confirmed"}:${sfx}`;
    case "batch_rejected":
    case "diff_comments":
      return `${e.kind}:${e.proposalId ?? e.title ?? ""}:${sfx}`;
    case "worktree_collision":
      return `worktree_collision:${e.collisions
        .map((c) => `${c.siblingWorkspaceId}:${c.objectType}:${c.objectName}`)
        .sort()
        .join(",")}`;
    case "worktree_collision_ownership":
      return `worktree_collision_ownership:${e.transition}:${e.objectKey}:${e.ownerWorkspaceId ?? e.ownerBatchId ?? ""}`;
    case "st22_analyze":
      return `st22_analyze:${e.dump ? `${e.dump.date}:${e.dump.time}:${e.dump.user}` : sfx}`;
    case "unit_fix":
    case "atc_fix":
      return `${e.kind}:${objectTypeCode(e.objectType)}:${e.objectName.trim().toUpperCase()}:${sfx}`;
    case "reconcile_report":
      return `reconcile_report:${e.planId ?? ""}:${sfx}`;
    case "transport_bound":
      return `transport_bound:${normalizeSapTransportCode(e.transport)}:${sfx}`;
    case "bug_report_decision":
      return `bug_report_decision:${e.reportId}:${e.status}:${e.issueIid ?? ""}${e.updatedAt?.trim() ? `:${e.updatedAt.trim()}` : ""}`;
    case "sap_pr_review_submitted":
      return `sap_pr_review_submitted:${e.prId}:${e.reviewId ?? e.verdict}:${sfx}`;
    case "sap_pr_state_changed":
      return `sap_pr_state_changed:${e.prId}:${e.state}:${sfx}`;
    case "sap_pr_checks_failed": {
      const sig = [
        ...new Set(e.failedChecks.map((i) => i.name.trim().toLowerCase()).filter(Boolean)),
      ]
        .sort()
        .join(",");
      return e.commitId?.trim()
        ? `sap_pr_checks_failed:${e.prId}:${e.commitId.trim()}:${sig}`
        : `sap_pr_checks_failed:${e.prId}:${sig}:${sfx}`;
    }
    case "custom":
      return `custom:${sfx}`;
  }
}

export interface SapAgentEventDeduplicator {
  tryAcquire(key: string): boolean;
  complete(key: string, succeeded: boolean): void;
  clear(): void;
}

export function createSapAgentEventDeduplicator(opts?: {
  readonly windowMs?: number | undefined;
  readonly collisionWindowMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}): SapAgentEventDeduplicator {
  const [defMs, longMs, now] = [
    opts?.windowMs ?? 2_500,
    opts?.collisionWindowMs ?? WORKTREE_COLLISION_DEDUP_WINDOW_MS,
    opts?.now ?? (() => Date.now()),
  ];
  const recent = new Map<string, number>();
  const inFlight = new Set<string>();
  return {
    tryAcquire(key) {
      const ts = now();
      for (const [k, exp] of recent) if (ts >= exp) recent.delete(k);
      if (inFlight.has(key) || (recent.get(key) ?? 0) > ts) return false;
      inFlight.add(key);
      return true;
    },
    complete(key, ok) {
      inFlight.delete(key);
      if (ok)
        recent.set(
          key,
          now() +
            (/worktree_collision_ownership:|bug_report_decision:|sap_pr_checks_failed:/.test(key)
              ? longMs
              : defMs),
        );
    },
    clear() {
      recent.clear();
      inFlight.clear();
    },
  };
}

export function summarizeSapActionForContext(e: SapAgentActionEvent, renderedText: string) {
  const first = renderedText.split(/\r?\n/)[0]?.trim() ?? "";
  return {
    kind: e.kind,
    summary: first.length > 180 ? `${first.slice(0, 179)}…` : first,
    at: new Date().toISOString(),
  };
}

function descObj(d: SapViewDescriptor | null | undefined): SapUiModelContext["activeObject"] {
  if (!d) return undefined;
  if (d.kind === "fm") return { type: "FUNC", name: d.functionName.trim().toUpperCase() };
  if (d.kind === "atc") {
    if (d.scopeKind === "object" && d.objectName)
      return {
        type: objectTypeCode(d.objectType || "CLAS"),
        name: d.objectName.trim().toUpperCase(),
      };
    return d.scopeKind === "package" && d.packageName
      ? { type: "DEVC", name: d.packageName.trim().toUpperCase() }
      : undefined;
  }
  return "objectType" in d && "objectName" in d && d.objectType && d.objectName
    ? { type: objectTypeCode(d.objectType), name: d.objectName.trim().toUpperCase() }
    : undefined;
}

export function deriveSapUiModelContext(i: {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly slice: WorkspaceSapSlice | null | undefined;
  readonly activeViewDescriptor?: SapViewDescriptor | null | undefined;
  readonly lastAction?: SapUiModelContext["lastAction"];
}): SapUiModelContext | null {
  const { workspaceId, threadId, slice, activeViewDescriptor: desc, lastAction } = i;
  if (!workspaceId) return null;
  const profile = slice?.workspace?.profile;
  const transport =
    (desc?.kind === "atc" && desc.trkorr ? normalizeSapTransportCode(desc.trkorr) : "") ||
    normalizeSapTransportCode(slice?.workspace?.transports?.[0]);
  let activeSurface: SapUiModelContext["activeSurface"] = "worktree";
  let activeObject: SapUiModelContext["activeObject"];
  let activeTable: SapUiModelContext["activeTable"];
  let activeDump: SapUiModelContext["activeDump"];
  let activeDiff: SapUiModelContext["activeDiff"];

  if (desc) {
    activeSurface = "view";
    const opened = slice?.openViews[desc.viewKey];
    if (desc.kind === "table") {
      const td = opened?.kind === "table" ? opened.document : undefined;
      activeTable = {
        tableName: (td?.tableName ?? desc.tableName).trim().toUpperCase(),
        ...opt({
          mode: td?.mode === "data" || td?.mode === "struct" ? td.mode : undefined,
          where: td?.where?.trim(),
        }),
      };
    } else if (desc.kind === "dump") {
      const dv = opened?.kind === "dump" ? opened : undefined;
      activeDump = {
        date: dv?.date ?? desc.date,
        time: dv?.time ?? desc.time,
        user: dv?.user ?? desc.user,
        ...opt({ runtimeError: dv?.runtimeError ?? desc.runtimeError }),
      };
    } else if (desc.kind === "dumpsList") {
      const prog = opened?.kind === "dumpsList" ? opened.program?.trim() : undefined;
      if (prog) activeObject = { type: "PROG", name: prog.toUpperCase() };
    } else activeObject = descObj(desc);
  } else if (slice) {
    activeSurface =
      slice.activeSurface === "worktree" ||
      slice.activeSurface === "diff" ||
      slice.activeSurface === "repository" ||
      slice.activeSurface === "operations"
        ? slice.activeSurface
        : "view";
    if (slice.activeSurface === "diff" && slice.activeDiff) {
      const diff = slice.activeDiff;
      activeDiff = opt({
        proposalId: diff.approval?.id,
        title: diff.title,
        transport: normalizeSapTransportCode(diff.approval?.transport),
      });
      if (diff.target?.type && diff.target?.name)
        activeObject = {
          type: objectTypeCode(diff.target.type),
          name: diff.target.name.trim().toUpperCase(),
        };
    } else if (slice.activeSurface === "repository" && slice.inspectObjectTarget) {
      activeObject = {
        type: objectTypeCode(slice.inspectObjectTarget.type),
        name: slice.inspectObjectTarget.name.trim().toUpperCase(),
      };
    } else if (slice.lastOpenedViewKey && slice.openViews[slice.lastOpenedViewKey]) {
      const fb = parseSapViewKey(slice.lastOpenedViewKey);
      if (fb?.kind === "table") activeTable = { tableName: fb.tableName.trim().toUpperCase() };
      else if (fb?.kind === "dump")
        activeDump = {
          date: fb.date,
          time: fb.time,
          user: fb.user,
          ...opt({ runtimeError: fb.runtimeError }),
        };
      else activeObject = descObj(fb);
    }
  }

  return {
    workspaceId,
    activeSurface,
    ...opt({
      threadId,
      environment: normalizeSapLandscapeEnv(profile),
      profileId: profile?.id,
      profileLabel: profile?.label?.trim(),
      transport,
      worktreeTab: activeSurface === "worktree" ? slice?.worktreeTab : undefined,
      activeObject,
      activeTable,
      activeDump,
      activeDiff,
      lastAction,
    }),
  };
}

export function sapUiModelContextSignature(ctx: SapUiModelContext | null): string {
  if (!ctx) return "";
  const { updatedAt: _, ...rest } = ctx;
  return JSON.stringify(rest);
}

export interface SapContextSynchronizer {
  schedule(context: SapUiModelContext | null): void;
  flush(): Promise<void>;
  dispose(): void;
}

export function createSapContextSynchronizer(opts: {
  readonly debounceMs?: number | undefined;
  readonly sync: (ctx: SapUiModelContext) => Promise<void> | void;
}): SapContextSynchronizer {
  const ms = opts.debounceMs ?? 350;
  let lastSig = "";
  let pending: SapUiModelContext | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const clr = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const sendNow = async () => {
    if (disposed || !pending) return;
    const ctx = pending;
    pending = null;
    const sig = sapUiModelContextSignature(ctx);
    if (!sig || sig === lastSig) return;
    lastSig = sig;
    try {
      await Promise.resolve(
        opts.sync({ ...ctx, updatedAt: ctx.updatedAt ?? new Date().toISOString() }),
      );
    } catch {
      if (lastSig === sig) lastSig = "";
    }
  };
  return {
    schedule(ctx) {
      if (disposed || !ctx) return;
      const sig = sapUiModelContextSignature(ctx);
      if (!sig || sig === lastSig) return;
      pending = ctx;
      clr();
      timer = setTimeout(() => {
        timer = null;
        void sendNow();
      }, ms);
    },
    async flush() {
      clr();
      await sendNow();
    },
    dispose() {
      disposed = true;
      pending = null;
      clr();
    },
  };
}

export async function dispatchSapAgentActionViaNav(
  nav: Pick<SapLaneNavigation, "dispatchAgentAction" | "sendChatMessage" | "insertChatReference">,
  event: SapAgentActionEvent,
  mode: SapAgentDeliveryMode = DEFAULT_SAP_AGENT_DELIVERY_MODE,
): Promise<SapAgentDispatchResult> {
  if (nav.dispatchAgentAction) return await Promise.resolve(nav.dispatchAgentAction(event));
  const text = formatSapAgentActionMessage(event);
  if (!text) return { status: "empty", text: "" };
  const route = resolveSapActionRoute(event, mode);
  if (route === "context_only") return { status: "context_only", text };
  if (route === "draft") {
    nav.insertChatReference(text);
    return { status: "drafted", text };
  }
  if (nav.sendChatMessage && (await Promise.resolve(nav.sendChatMessage(text))))
    return { status: "sent", text };
  nav.insertChatReference(text);
  return { status: "fallback_draft", text };
}
