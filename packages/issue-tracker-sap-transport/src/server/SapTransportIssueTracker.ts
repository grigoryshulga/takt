import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  IssueCapabilities,
  IssueLabel,
  IssueState,
  IssueViewerPermissions,
  StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts/issue";
import {
  IssueTrackerError,
  type StandaloneIssueTrackerApi,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  deduplicateSapTransportObjects,
  getActiveSapTransportTrackerBridge,
  normalizeSapTransportKey,
  normalizeSapTransportScope,
  parseSapTransportIssueUrl,
  parseSapTransportKey,
  safeTrim,
  sapTransportIssueUrl,
  type SapTransportDetail,
  type SapTransportListItem,
  type SapTransportObjectRecord,
  type SapTransportTrackerScope,
} from "./bridge.ts";

const UNAUTH = "Подключите профиль SAP в настройках SAP ADE.";
const CREATE_DENIED =
  "Создание транспортных запросов разрешено только в DEV-системах и запрещено на TEST/PRD и в режиме read-only.";
const FALLBACK_ISO = "1970-01-01T00:00:00.000Z";
const COPY_TITLE_RE = /^(?:[A-Z][A-Z0-9]+-\d+[\s:.-]+)?COPY(?:\b|[\s:.-])/iu;
const COPY_QUERY_RE = /(?:^|[^a-z0-9_])copy(?:$|[^a-z0-9_])/iu;
const REQ_TYPES: Record<string, string> = {
  K: "Workbench",
  W: "Customizing",
  T: "Transport of Copies",
  S: "Development/Correction",
};
const STMS_STATUS = { ok: "OK", warning: "Warning", error: "Error", pending: "Pending" } as const;

export const DESCRIPTOR: StandaloneIssueTrackerDescriptor = {
  tracker: SAP_TRANSPORT_TRACKER_KIND,
  displayName: "Транспортные запросы SAP",
  host: SAP_TRANSPORT_TRACKER_HOST,
  scopeNoun: "system",
  credential: {
    label: "Профили SAP ADE (подключается автоматически)",
    helpUrl: null,
    fields: [
      {
        key: "profiles",
        label: "Настройка профилей SAP",
        placeholder: "Подключение автоматически использует профили из настроек SAP ADE",
        optional: true,
      },
    ],
  },
};

export const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: false,
  comment: false,
  labels: false,
  assignees: false,
  reactions: false,
  templates: false,
  linkedPullRequests: false,
  events: false,
  search: true,
  internalComments: false,
};

const RO_PERMS: IssueViewerPermissions = {
  setState: false,
  comment: false,
  edit: false,
  labels: false,
  assignees: false,
};

const isTrackerErr = Schema.is(IssueTrackerError);
const fail = (op: string, reason: IssueTrackerError["reason"], detail: string, cause?: unknown) =>
  new IssueTrackerError({
    tracker: SAP_TRANSPORT_TRACKER_KIND,
    operation: op,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const normIso = (v: string | null | undefined, fb = FALLBACK_ISO): string => {
  const t = safeTrim(v);
  if (!t) return fb;
  return Option.match(DateTime.make(t), {
    onNone: () => {
      const p = Date.parse(t);
      return Number.isNaN(p) ? fb : DateTime.formatIso(DateTime.makeUnsafe(p));
    },
    onSome: DateTime.formatIso,
  });
};

const toState = (status: string): IssueState => {
  const u = safeTrim(status).toUpperCase();
  return u === "R" || u === "RELEASED" || u === "O"
    ? { category: "closed", name: "Выпущен (R)", closeReason: "completed" }
    : {
        category: "open",
        name: !u || u === "D" || u === "MODIFIABLE" ? "Открыт (D)" : `Открыт (${u})`,
      };
};

const reqLabel = (t: string, fb: string) =>
  REQ_TYPES[safeTrim(t).toUpperCase()] ?? (safeTrim(fb) || "Workbench");
export const isSapCopyTransportTitle = (title: string) => COPY_TITLE_RE.test(safeTrim(title));
export const isSapCopyTransport = (i: {
  readonly requestType: string;
  readonly requestTypeLabel?: string;
  readonly title: string;
}) =>
  safeTrim(i.requestType).toUpperCase() === "T" ||
  safeTrim(i.requestTypeLabel).toLowerCase() === "transport of copies" ||
  isSapCopyTransportTitle(i.title);
export const queryExplicitlyAllowsCopyTransports = (q: string | undefined, key: string) =>
  Boolean(
    safeTrim(q) &&
    (normalizeSapTransportKey(safeTrim(q)) === normalizeSapTransportKey(key) ||
      COPY_QUERY_RE.test(safeTrim(q))),
  );

const normEnv = (raw: string): string => {
  const t = safeTrim(raw);
  const u = t.toUpperCase();
  if (u === "PRD" || u === "PROD") return "PROD";
  if (u === "QAS" || u === "QA" || u === "TST" || u === "TEST") return "TEST";
  return u === "DEV" ? "DEV" : t.replace(/\bQAS\b/giu, "TEST").replace(/\bPRD\b/giu, "PROD");
};

const scopeName = (e: SapTransportTrackerScope) =>
  (safeTrim(e.label) || safeTrim(e.system) || safeTrim(e.scope))
    .replace(/\s*\(\s*\d{3}\s*\)|\s*\/\s*\d{3}\b/gu, "")
    .replace(/\bQAS\b/giu, "TEST")
    .replace(/\bPRD\b/giu, "PROD")
    .trim();

type SummarySource = Pick<
  SapTransportListItem,
  | "key"
  | "title"
  | "status"
  | "requestType"
  | "requestTypeLabel"
  | "owner"
  | "updatedAt"
  | "createdAt"
  | "isOwn"
  | "importHistory"
  | "route"
  | "stmsSummary"
>;

function formatStmsLabel(i: Pick<SummarySource, "importHistory" | "stmsSummary" | "route">) {
  const summary = safeTrim(i.stmsSummary);
  if (summary) {
    const c = summary
      .replace(/^STMS:\s*/iu, "")
      .replace(/\s*RC\s*=?\s*\d+/giu, "")
      .replace(/\bQAS\b/giu, "TEST")
      .replace(/\bPRD\b/giu, "PROD")
      .replace(/\s{2,}/gu, " ")
      .trim();
    return c ? `STMS: ${c}` : null;
  }
  const stages = i.route?.length
    ? i.route
        .filter((s) => !s.capabilityBlocked && s.state !== "pending")
        .map((s) => ({ env: normEnv(s.env), st: s.state }))
    : i.importHistory?.available
      ? i.importHistory.systems
          .filter((s) => s.maxRc !== null || s.status !== "pending")
          .map((s) => ({
            env: normEnv(safeTrim(s.role) || safeTrim(s.system)),
            st:
              s.status === "error" || (s.maxRc !== null && s.maxRc >= 8)
                ? ("error" as const)
                : s.status === "warning" || (s.maxRc !== null && s.maxRc >= 4)
                  ? ("warning" as const)
                  : ("ok" as const),
          }))
      : [];
  const p = [...stages].reverse().find((s) => s.env !== "DEV") ?? stages.at(-1);
  if (!p?.env) return null;
  return p.st === "ok" ? `STMS: ${p.env}` : `STMS: ${p.env} (${STMS_STATUS[p.st]})`;
}

function toSummary(scope: string, i: SummarySource): TrackerIssueSummary {
  const key = normalizeSapTransportKey(i.key);
  const state = toState(i.status);
  const login = safeTrim(i.owner);
  const actor = login ? { login, name: login, avatarUrl: null } : null;
  const updatedAt = normIso(i.updatedAt, normIso(i.createdAt));
  const seen = new Set<string>();
  const labels: Array<IssueLabel> = [];
  for (const raw of [
    reqLabel(i.requestType, i.requestTypeLabel),
    normalizeSapTransportScope(scope),
    i.isOwn === false ? "Чужой" : null,
    formatStmsLabel(i),
  ]) {
    const t = safeTrim(raw);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      labels.push({ name: t, color: null });
    }
  }
  return {
    key,
    displayKey: key,
    title: safeTrim(i.title) || key,
    url: sapTransportIssueUrl(scope, key),
    author: actor,
    state,
    createdAt: normIso(i.createdAt, updatedAt),
    updatedAt,
    closedAt: state.category === "closed" ? updatedAt : null,
    assignees: actor ? [actor] : [],
    labels,
    commentCount: 0,
  };
}

const esc = (v: unknown) => safeTrim(v).replaceAll("|", "\\|").replaceAll(/\r?\n/gu, " ").trim();
const objLink = (o: SapTransportObjectRecord) => {
  if (!o.navigable) return "-";
  const u = safeTrim(o.sapUri);
  if (u.startsWith("sap://")) return `[Открыть](${u})`;
  const t = safeTrim(o.object).toUpperCase();
  const n = safeTrim(o.objName).toUpperCase();
  return t && n ? `[Открыть](sap://object/${encodeURIComponent(t)}/${encodeURIComponent(n)})` : "-";
};

export function renderSapTransportMarkdown(scope: string, d: SapTransportDetail): string {
  const code = safeTrim(d.requestType).toUpperCase();
  const owner = safeTrim(d.owner) || "-";
  const viewer = safeTrim(d.viewer).toUpperCase();
  const isOwn =
    typeof d.isOwn === "boolean"
      ? d.isOwn
      : Boolean(owner !== "-" && viewer && owner.toUpperCase() === viewer);
  const own = d.isOwn !== undefined || viewer ? (isOwn ? " (Мой запрос)" : " (Чужой запрос)") : "";
  const tasks = Array.isArray(d.tasks) ? d.tasks : [];
  const objs = deduplicateSapTransportObjects(Array.isArray(d.objects) ? d.objects : []);
  const hasRoute = Boolean(d.route?.length);
  const hasHist = Boolean(d.importHistory?.available && d.importHistory.systems.length);

  return [
    `- **Система:** \`${normalizeSapTransportScope(scope)}\``,
    `- **Владелец:** \`${owner}\`${own}`,
    `- **Тип:** ${reqLabel(d.requestType, d.requestTypeLabel)}${code ? ` (${code})` : ""}`,
    `- **Статус:** ${toState(d.status).name}`,
    `- **Целевая система:** \`${safeTrim(d.targetSystem) ? normEnv(d.targetSystem) : "-"}\``,
    `- **Обновлён:** ${normIso(d.updatedAt, normIso(d.createdAt))}`,
    "",
    "## Подзадачи",
    ...(tasks.length
      ? tasks.map((t) => {
          const cnt = typeof t.objectCount === "number" ? t.objectCount : t.objects?.length;
          return `- \`${normalizeSapTransportKey(t.number) || "-"}\` (${safeTrim(t.owner) || "-"}, статус \`${safeTrim(t.status).toUpperCase() || "D"}\`${cnt !== undefined ? `, ${cnt} об.` : ""}): ${safeTrim(t.description) || "Без описания"}`;
        })
      : ["_Подзадачи отсутствуют._"]),
    "",
    "## Объекты (E071)",
    ...(objs.length
      ? [
          "| Тип | Объект | Задача | Описание | Ссылка |",
          "| --- | --- | --- | --- | --- |",
          ...objs.map(
            (o) =>
              `| \`${esc(o.object) || "-"}\` | \`${esc(o.objName) || "-"}\` | \`${esc(o.taskTrkorr) || "-"}\` | ${esc(o.description) || "-"} | ${objLink(o)} |`,
          ),
          ...(d.objectsTruncated
            ? ["", "_Список объектов сокращён (показана часть записей)._"]
            : []),
        ]
      : ["_Объекты ещё не записаны в запрос._"]),
    "",
    "## История пролива (STMS)",
    ...(hasRoute || hasHist
      ? [
          "Маршрут: `DEV -> TEST -> PROD`",
          "",
          "| Контур | Система | Статус | RC | Импорт |",
          "| --- | --- | --- | --- | --- |",
          ...(["DEV", "TEST", "PROD"] as const).map((env) => {
            const r = hasRoute ? d.route!.find((x) => normEnv(x.env) === env) : undefined;
            const h = !hasRoute
              ? d.importHistory!.systems.find((x) => normEnv(safeTrim(x.role) || x.system) === env)
              : undefined;
            const st = r ? (r.capabilityBlocked ? "pending" : r.state) : (h?.status ?? "pending");
            const note = r?.capabilityBlocked
              ? safeTrim(r.note) || "STMS недоступен по настройкам профиля"
              : safeTrim(r?.note);
            const rc = r ? r.rc : (h?.maxRc ?? null);
            return `| ${env} | \`${esc(r?.system ?? h?.system) || "-"}\` | ${note ? `${STMS_STATUS[st]} (${esc(note)})` : STMS_STATUS[st]} | ${rc === null ? "-" : `RC=${rc}`} | ${safeTrim(r ? r.importedAt : h?.lastImportedAt) || "-"} |`;
          }),
        ]
      : ["_Данные STMS недоступны._"]),
  ].join("\n");
}

function toTrackerErr(op: string, e: unknown): IssueTrackerError {
  if (isTrackerErr(e)) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (op === "create" && /ENV_POLICY_DENIED|read-only|только в DEV|(?:TEST|QAS)\/PRD/iu.test(msg)) {
    return fail(op, "failed", CREATE_DENIED, e);
  }
  return /not[\s_-]?found|не найден/iu.test(msg)
    ? fail(op, "not-found", msg || "Транспортный запрос не найден.", e)
    : fail(op, "failed", msg || "Не удалось выполнить запрос к SAP ADE.", e);
}

export const make: Effect.Effect<StandaloneIssueTrackerApi> = Effect.sync(() => {
  const reqCfg = Effect.fn("SapTransportIssueTracker.reqCfg")(function* (op: string) {
    const bridge = getActiveSapTransportTrackerBridge();
    if (!bridge) return yield* fail(op, "unauthenticated", UNAUTH);
    const res = yield* Effect.tryPromise({
      try: () => bridge.getScopes(),
      catch: (e) => toTrackerErr(op, e),
    });
    if (!res.configured || !res.scopes.length) return yield* fail(op, "unauthenticated", UNAUTH);
    return { bridge, scopes: res.scopes };
  });

  return {
    kind: SAP_TRANSPORT_TRACKER_KIND,
    capabilities: CAPABILITIES,
    standalone: DESCRIPTOR,
    parseIssueUrl: parseSapTransportIssueUrl,
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    probeCredential: Effect.fn("SapTransportIssueTracker.probeCredential")(function* () {
      const { scopes } = yield* reqCfg("probeCredential");
      return {
        account:
          [...new Set(scopes.map((e) => safeTrim(e.user)).filter(Boolean))].join(", ") || "SAP ADE",
        workspace: SAP_TRANSPORT_TRACKER_HOST,
        scopes: scopes.map((e) => ({
          key: normalizeSapTransportScope(e.scope),
          name: scopeName(e),
        })),
      };
    }),
    getViewer: Effect.fn("SapTransportIssueTracker.getViewer")(function* () {
      const { scopes } = yield* reqCfg("getViewer");
      return scopes.map((e) => safeTrim(e.user)).find(Boolean) ?? "SAP";
    }),
    listIssues: Effect.fn("SapTransportIssueTracker.listIssues")(function* (input) {
      const { bridge } = yield* reqCfg("listIssues");
      const scope = normalizeSapTransportScope(input.scope);
      const assignee = safeTrim(input.assignee);
      const owner = input.involvement === "all" && assignee ? assignee : undefined;
      const page = yield* Effect.tryPromise({
        try: () =>
          bridge.listTransports({
            scope,
            state: input.state,
            involvement: input.involvement,
            sort: input.sort,
            limit: input.limit,
            ...(input.involvement === "all" ? {} : { viewer: input.viewer }),
            ...(owner ? { owner } : {}),
            ...(input.query !== undefined ? { query: input.query } : {}),
            ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
          }),
        catch: (e) => toTrackerErr("listIssues", e),
      });
      const reqLabels = input.labels?.map((l) => safeTrim(l).toLowerCase()) ?? [];
      const wanted = assignee.toLowerCase();
      const needle = safeTrim(input.query).toLowerCase();
      const isCopyQ = COPY_QUERY_RE.test(needle);
      const items = page.items
        .filter(
          (i) => !isSapCopyTransport(i) || queryExplicitlyAllowsCopyTransports(input.query, i.key),
        )
        .map((i) => toSummary(scope, i))
        .filter(
          (i) =>
            (!reqLabels.length ||
              reqLabels.every((l) => i.labels.some((x) => x.name.toLowerCase() === l))) &&
            (!wanted || i.assignees.some((a) => a.login.toLowerCase() === wanted)) &&
            (!needle ||
              [
                i.key,
                i.title,
                i.author?.login ?? "",
                ...i.assignees.map((a) => a.login),
                ...i.labels.map((l) => l.name),
              ].some((s) => s.toLowerCase().includes(needle)) ||
              (isCopyQ && i.labels.some((l) => l.name.toLowerCase() === "transport of copies"))),
        );
      const sf = input.sort === "created" ? "createdAt" : "updatedAt";
      items.sort((a, b) => Date.parse(b[sf]) - Date.parse(a[sf]) || b[sf].localeCompare(a[sf]));
      return { items, nextCursor: page.nextCursor };
    }),
    getIssue: Effect.fn("SapTransportIssueTracker.getIssue")(function* (input) {
      const key = parseSapTransportKey(input.key);
      if (!key) {
        return yield* fail(
          "getIssue",
          "not-found",
          "Укажите корректный номер транспортного запроса SAP (например, DEVK900123).",
        );
      }
      const { bridge } = yield* reqCfg("getIssue");
      const scope = normalizeSapTransportScope(input.scope);
      const detail = yield* Effect.tryPromise({
        try: () => bridge.getTransport({ scope, key }),
        catch: (e) => toTrackerErr("getIssue", e),
      });
      if (!detail) {
        return yield* fail(
          "getIssue",
          "not-found",
          `Транспортный запрос ${key} не найден в системе ${scope}.`,
        );
      }
      return {
        ...toSummary(scope, detail),
        body: renderSapTransportMarkdown(scope, detail),
        viewer: safeTrim(detail.viewer) || null,
        viewerPermissions: RO_PERMS,
        states: [],
        comments: [],
        commentsCursor: null,
        events: [],
        linkedPullRequests: [],
      };
    }),
    create: Effect.fn("SapTransportIssueTracker.create")(function* (input) {
      const { bridge, scopes } = yield* reqCfg("create");
      if (bridge.isReadOnlyMode?.()) return yield* fail("create", "failed", CREATE_DENIED);
      const ns = normalizeSapTransportScope(input.scope);
      const matched = scopes.find((s) => normalizeSapTransportScope(s.scope) === ns);
      if (!matched) {
        return yield* fail(
          "create",
          "not-found",
          `SAP-система ${ns} не найдена в настройках SAP ADE.`,
        );
      }
      if (!matched.writable || matched.env !== "DEV")
        return yield* fail("create", "failed", CREATE_DENIED);
      const title = safeTrim(input.title);
      if (!title)
        return yield* fail("create", "failed", "Укажите описание нового транспортного запроса.");
      const created = yield* Effect.tryPromise({
        try: () => bridge.createTransport({ scope: matched.scope, title }),
        catch: (e) => toTrackerErr("create", e),
      });
      const key = normalizeSapTransportKey(created.key);
      return { key, displayKey: key, url: sapTransportIssueUrl(matched.scope, key) };
    }),
  };
});
