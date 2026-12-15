import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type IssueActor,
  type IssueCapabilities,
  type IssueLabel,
  type IssueState,
  type IssueViewerPermissions,
  type StandaloneIssueTrackerDescriptor,
} from "@t3tools/contracts";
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
  sapTransportIssueUrl,
  type SapTransportDetail,
  type SapTransportImportHistory,
  type SapTransportListItem,
  type SapTransportObjectRecord,
  type SapTransportStmsRouteStage,
  type SapTransportTrackerBridge,
  type SapTransportTrackerScope,
  type SapTransportTrackerScopesResult,
} from "./bridge.ts";

const UNAUTHENTICATED_DETAIL = "Подключите профиль SAP в настройках SAP ADE.";
const CREATE_FORBIDDEN_DETAIL =
  "Создание транспортных запросов разрешено только в DEV-системах и запрещено на TEST/PRD и в режиме read-only.";
const FALLBACK_ISO = "1970-01-01T00:00:00.000Z";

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

const READ_ONLY_PERMISSIONS: IssueViewerPermissions = {
  setState: false,
  comment: false,
  edit: false,
  labels: false,
  assignees: false,
};

function fail(
  operation: string,
  reason: IssueTrackerError["reason"],
  detail: string,
  cause?: unknown,
): IssueTrackerError {
  return new IssueTrackerError({
    tracker: SAP_TRANSPORT_TRACKER_KIND,
    operation,
    reason,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });
}

function normalizeIso(value: string | null | undefined, fallback = FALLBACK_ISO): string {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  return Option.match(DateTime.make(trimmed), {
    onNone: () => {
      const parsed = Date.parse(trimmed);
      if (Number.isNaN(parsed)) return fallback;
      return DateTime.formatIso(DateTime.makeUnsafe(parsed));
    },
    onSome: DateTime.formatIso,
  });
}

function isReleasedStatus(status: string): boolean {
  const upper = status.trim().toUpperCase();
  return upper === "R" || upper === "RELEASED" || upper === "O";
}

function toIssueState(status: string): IssueState {
  if (isReleasedStatus(status)) {
    return { category: "closed", name: "Выпущен (R)", closeReason: "completed" };
  }
  const upper = status.trim().toUpperCase();
  if (upper === "" || upper === "D" || upper === "MODIFIABLE") {
    return { category: "open", name: "Открыт (D)" };
  }
  return { category: "open", name: `Открыт (${upper})` };
}

const COPY_TRANSPORT_TITLE_PATTERN = /^(?:[A-Z][A-Z0-9]+-\d+[\s:.-]+)?COPY(?:\b|[\s:.-])/iu;
const COPY_QUERY_WORD_PATTERN = /(?:^|[^a-z0-9_])copy(?:$|[^a-z0-9_])/iu;

function toRequestTypeLabel(requestType: string, requestTypeLabel: string): string {
  const upper = requestType.trim().toUpperCase();
  if (upper === "K") return "Workbench";
  if (upper === "W") return "Customizing";
  if (upper === "T") return "Transport of Copies";
  if (upper === "S") return "Development/Correction";
  const trimmed = requestTypeLabel.trim();
  return trimmed.length > 0 ? trimmed : "Workbench";
}

export function isSapCopyTransportTitle(title: string): boolean {
  return COPY_TRANSPORT_TITLE_PATTERN.test(title.trim());
}

export function isSapCopyTransport(item: {
  readonly requestType: string;
  readonly requestTypeLabel?: string;
  readonly title: string;
}): boolean {
  return (
    item.requestType.trim().toUpperCase() === "T" ||
    item.requestTypeLabel?.trim().toLowerCase() === "transport of copies" ||
    isSapCopyTransportTitle(item.title)
  );
}

export function queryExplicitlyAllowsCopyTransports(
  query: string | undefined,
  itemKey: string,
): boolean {
  const trimmed = query?.trim();
  if (!trimmed) return false;
  return (
    normalizeSapTransportKey(trimmed) === normalizeSapTransportKey(itemKey) ||
    COPY_QUERY_WORD_PATTERN.test(trimmed)
  );
}

function formatRequestTypeWithCode(requestType: string, requestTypeLabel: string): string {
  const label = toRequestTypeLabel(requestType, requestTypeLabel);
  const code = requestType.trim().toUpperCase();
  return code.length > 0 ? `${label} (${code})` : label;
}

function toActor(owner: string | null | undefined): IssueActor | null {
  const login = owner?.trim();
  if (!login) return null;
  return { login, name: login, avatarUrl: null };
}

function normalizeDisplayEnvLabel(raw: string): "DEV" | "TEST" | "PROD" | string {
  const upper = raw.trim().toUpperCase();
  if (upper === "PRD" || upper === "PROD") return "PROD";
  if (upper === "QAS" || upper === "QA" || upper === "TST" || upper === "TEST") return "TEST";
  if (upper === "DEV") return "DEV";
  return raw
    .trim()
    .replace(/\bQAS\b/giu, "TEST")
    .replace(/\bPRD\b/giu, "PROD");
}

function formatScopeDisplayName(entry: SapTransportTrackerScope): string {
  const raw = entry.label.trim() || entry.system.trim() || entry.scope.trim();
  return raw
    .replace(/\s*\(\s*\d{3}\s*\)/gu, "")
    .replace(/\s*\/\s*\d{3}\b/gu, "")
    .replace(/\bQAS\b/giu, "TEST")
    .replace(/\bPRD\b/giu, "PROD")
    .trim();
}

function formatStmsLabel(
  importHistory: SapTransportImportHistory | null | undefined,
  explicitSummary?: string | null | undefined,
  route?: ReadonlyArray<SapTransportStmsRouteStage> | null | undefined,
): string | null {
  const summary = explicitSummary?.trim();
  if (summary && summary.length > 0) {
    const cleaned = summary
      .replace(/^STMS:\s*/iu, "")
      .replace(/\s*RC\s*=?\s*\d+/giu, "")
      .replace(/\bQAS\b/giu, "TEST")
      .replace(/\bPRD\b/giu, "PROD")
      .replace(/\s{2,}/gu, " ")
      .trim();
    return cleaned.length > 0 ? `STMS: ${cleaned}` : null;
  }
  if (Array.isArray(route) && route.length > 0) {
    const reached = route.filter((stage) => !stage.capabilityBlocked && stage.state !== "pending");
    const picked =
      [...reached].reverse().find((stage) => stage.env !== "DEV") ?? reached[reached.length - 1];
    if (picked) {
      const envLabel = normalizeDisplayEnvLabel(picked.env);
      if (picked.state === "error") return `STMS: ${envLabel} (Error)`;
      if (picked.state === "warning") return `STMS: ${envLabel} (Warning)`;
      return `STMS: ${envLabel}`;
    }
  }
  if (!importHistory || !importHistory.available || importHistory.systems.length === 0) {
    return null;
  }
  const imported = importHistory.systems.filter((entry) => entry.maxRc !== null);
  const picked =
    [...imported]
      .reverse()
      .find((entry) => normalizeDisplayEnvLabel(entry.role || entry.system) !== "DEV") ??
    imported[imported.length - 1] ??
    importHistory.systems[importHistory.systems.length - 1];
  if (picked === undefined) return null;
  const labelSystem = normalizeDisplayEnvLabel(picked.role.trim() || picked.system.trim());
  if (labelSystem.length === 0) return null;
  if (picked.status === "error" || (picked.maxRc !== null && picked.maxRc >= 8)) {
    return `STMS: ${labelSystem} (Error)`;
  }
  if (picked.status === "warning" || (picked.maxRc !== null && picked.maxRc >= 4)) {
    return `STMS: ${labelSystem} (Warning)`;
  }
  if (picked.maxRc !== null || picked.status === "ok") {
    return `STMS: ${labelSystem}`;
  }
  return `STMS: ${labelSystem} (Pending)`;
}

function toLabels(
  scope: string,
  requestType: string,
  requestTypeLabel: string,
  importHistory?: SapTransportImportHistory | null | undefined,
  stmsSummary?: string | null | undefined,
  opts?: {
    readonly isOwn?: boolean | undefined;
    readonly route?: ReadonlyArray<SapTransportStmsRouteStage> | null | undefined;
  },
): Array<IssueLabel> {
  const labels: Array<IssueLabel> = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    const trimmed = name.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length === 0 || seen.has(key)) return;
    seen.add(key);
    labels.push({ name: trimmed, color: null });
  };
  add(toRequestTypeLabel(requestType, requestTypeLabel));
  add(normalizeSapTransportScope(scope));
  if (opts?.isOwn === false) {
    add("Чужой");
  }
  const stmsLabel = formatStmsLabel(importHistory, stmsSummary, opts?.route);
  if (stmsLabel !== null) add(stmsLabel);
  return labels;
}

function toSummary(
  scope: string,
  item: Pick<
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
  >,
): TrackerIssueSummary {
  const key = normalizeSapTransportKey(item.key);
  const title = item.title.trim() || key;
  const state = toIssueState(item.status);
  const actor = toActor(item.owner);
  const updatedAt = normalizeIso(item.updatedAt, normalizeIso(item.createdAt));
  const createdAt = normalizeIso(item.createdAt, updatedAt);
  return {
    key,
    displayKey: key,
    title,
    url: sapTransportIssueUrl(scope, key),
    author: actor,
    state,
    createdAt,
    updatedAt,
    closedAt: state.category === "closed" ? updatedAt : null,
    assignees: actor === null ? [] : [actor],
    labels: toLabels(
      scope,
      item.requestType,
      item.requestTypeLabel,
      item.importHistory,
      item.stmsSummary,
      { isOwn: item.isOwn, route: item.route },
    ),
    commentCount: 0,
  };
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll(/\r?\n/gu, " ").trim();
}

function formatStmsStatus(status: "ok" | "warning" | "error" | "pending"): string {
  switch (status) {
    case "ok":
      return "OK";
    case "warning":
      return "Warning";
    case "error":
      return "Error";
    case "pending":
      return "Pending";
  }
}

function formatObjectLink(obj: SapTransportObjectRecord): string {
  if (!obj.navigable) return "-";
  const rawUri = obj.sapUri?.trim() ?? "";
  if (rawUri.startsWith("sap://")) {
    return `[Открыть](${rawUri})`;
  }
  const type = obj.object.trim().toUpperCase();
  const name = obj.objName.trim().toUpperCase();
  if (type && name) {
    return `[Открыть](sap://object/${encodeURIComponent(type)}/${encodeURIComponent(name)})`;
  }
  return "-";
}

function buildCanonicalRouteRows(detail: SapTransportDetail): ReadonlyArray<{
  readonly env: "DEV" | "TEST" | "PROD";
  readonly system: string;
  readonly state: "ok" | "warning" | "error" | "pending";
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly note?: string | undefined;
}> | null {
  const canonicalEnvs = ["DEV", "TEST", "PROD"] as const;
  if (Array.isArray(detail.route) && detail.route.length > 0) {
    const byEnv = new Map<string, SapTransportStmsRouteStage>();
    for (const stage of detail.route) {
      const env = normalizeDisplayEnvLabel(stage.env);
      if (!byEnv.has(env)) byEnv.set(env, stage);
    }
    return canonicalEnvs.map((env) => {
      const stage = byEnv.get(env);
      const note = stage?.capabilityBlocked
        ? stage.note?.trim() || "STMS недоступен по настройкам профиля"
        : stage?.note?.trim();
      return {
        env,
        system: stage?.system.trim() || "-",
        state: stage?.capabilityBlocked ? "pending" : (stage?.state ?? "pending"),
        rc: stage?.rc ?? null,
        importedAt: stage?.importedAt ?? null,
        ...(note ? { note } : {}),
      };
    });
  }

  const history = detail.importHistory;
  if (history === null || !history.available || history.systems.length === 0) {
    return null;
  }

  const byEnv = new Map<string, (typeof history.systems)[number]>();
  for (const sys of history.systems) {
    const env = normalizeDisplayEnvLabel(sys.role || sys.system);
    if (!byEnv.has(env)) byEnv.set(env, sys);
  }
  return canonicalEnvs.map((env) => {
    const sys = byEnv.get(env);
    return {
      env,
      system: sys?.system.trim() || "-",
      state: sys?.status ?? "pending",
      rc: sys?.maxRc ?? null,
      importedAt: sys?.lastImportedAt ?? null,
    };
  });
}

export function renderSapTransportMarkdown(scope: string, detail: SapTransportDetail): string {
  const state = toIssueState(detail.status);
  const normalizedScope = normalizeSapTransportScope(scope);
  const requestType = formatRequestTypeWithCode(detail.requestType, detail.requestTypeLabel);
  const owner = detail.owner.trim() || "-";
  const viewer = detail.viewer.trim().toUpperCase();
  const isOwn =
    typeof detail.isOwn === "boolean"
      ? detail.isOwn
      : Boolean(owner !== "-" && viewer && owner.toUpperCase() === viewer);
  const ownershipSuffix =
    detail.isOwn !== undefined || viewer ? (isOwn ? " (Мой запрос)" : " (Чужой запрос)") : "";
  const rawTarget = detail.targetSystem.trim();
  const targetSystem = rawTarget ? normalizeDisplayEnvLabel(rawTarget) : "-";
  const updatedAt = normalizeIso(detail.updatedAt, normalizeIso(detail.createdAt));

  const lines: Array<string> = [
    `- **Система:** \`${normalizedScope}\``,
    `- **Владелец:** \`${owner}\`${ownershipSuffix}`,
    `- **Тип:** ${requestType}`,
    `- **Статус:** ${state.name}`,
    `- **Целевая система:** \`${targetSystem}\``,
    `- **Обновлён:** ${updatedAt}`,
    "",
    "## Подзадачи",
  ];

  if (detail.tasks.length === 0) {
    lines.push("_Подзадачи отсутствуют._");
  } else {
    for (const task of detail.tasks) {
      const taskNumber = normalizeSapTransportKey(task.number);
      const taskOwner = task.owner.trim() || "-";
      const taskStatus = task.status.trim().toUpperCase() || "D";
      const taskDesc = task.description.trim() || "Без описания";
      const objCount =
        typeof task.objectCount === "number"
          ? task.objectCount
          : Array.isArray(task.objects)
            ? task.objects.length
            : undefined;
      const countPart = objCount !== undefined ? `, ${objCount} об.` : "";
      lines.push(
        `- \`${taskNumber}\` (${taskOwner}, статус \`${taskStatus}\`${countPart}): ${taskDesc}`,
      );
    }
  }

  lines.push("", "## Объекты (E071)");
  const objects = deduplicateSapTransportObjects(detail.objects);
  if (objects.length === 0) {
    lines.push("_Объекты ещё не записаны в запрос._");
  } else {
    lines.push("| Тип | Объект | Задача | Описание | Ссылка |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const obj of objects) {
      const objectType = escapeMarkdownCell(obj.object || "-");
      const objName = escapeMarkdownCell(obj.objName || "-");
      const taskCell = escapeMarkdownCell(obj.taskTrkorr ?? "") || "-";
      const description = escapeMarkdownCell(obj.description ?? "") || "-";
      const linkCell = formatObjectLink(obj);
      lines.push(
        `| \`${objectType}\` | \`${objName}\` | \`${taskCell}\` | ${description} | ${linkCell} |`,
      );
    }
    if (detail.objectsTruncated) {
      lines.push("", "_Список объектов сокращён (показана часть записей)._");
    }
  }

  lines.push("", "## История пролива (STMS)");
  const routeRows = buildCanonicalRouteRows(detail);
  if (routeRows === null) {
    lines.push("_Данные STMS недоступны._");
  } else {
    lines.push("Маршрут: `DEV -> TEST -> PROD`", "");
    lines.push("| Контур | Система | Статус | RC | Импорт |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const row of routeRows) {
      const systemCell = escapeMarkdownCell(row.system || "-");
      const statusCell = row.note
        ? `${formatStmsStatus(row.state)} (${escapeMarkdownCell(row.note)})`
        : formatStmsStatus(row.state);
      const rcCell = row.rc === null ? "-" : `RC=${row.rc}`;
      const tsCell = row.importedAt?.trim() || "-";
      lines.push(`| ${row.env} | \`${systemCell}\` | ${statusCell} | ${rcCell} | ${tsCell} |`);
    }
  }

  return lines.join("\n");
}

function isPolicyDeniedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENV_POLICY_DENIED|read-only|только в DEV|(?:TEST|QAS)\/PRD/iu.test(message);
}

function isNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not[\s_-]?found|не найден/iu.test(message);
}

const isIssueTrackerError = Schema.is(IssueTrackerError);

function toTrackerError(operation: string, error: unknown): IssueTrackerError {
  if (isIssueTrackerError(error)) return error;
  if (operation === "create" && isPolicyDeniedError(error)) {
    return fail(operation, "failed", CREATE_FORBIDDEN_DETAIL, error);
  }
  if (isNotFoundError(error)) {
    const message = error instanceof Error ? error.message : String(error);
    return fail(operation, "not-found", message || "Транспортный запрос не найден.", error);
  }
  const message = error instanceof Error ? error.message : String(error);
  return fail(operation, "failed", message || "Не удалось выполнить запрос к SAP ADE.", error);
}

function isScopeWritable(scope: SapTransportTrackerScope): boolean {
  return scope.writable && scope.env === "DEV";
}

export const make: Effect.Effect<StandaloneIssueTrackerApi> = Effect.sync(() => {
  const requireBridge = (
    operation: string,
  ): Effect.Effect<SapTransportTrackerBridge, IssueTrackerError> => {
    const bridge = getActiveSapTransportTrackerBridge();
    if (bridge === null) {
      return Effect.fail(fail(operation, "unauthenticated", UNAUTHENTICATED_DETAIL));
    }
    return Effect.succeed(bridge);
  };

  const requireConfiguredScopes = (
    bridge: SapTransportTrackerBridge,
    operation: string,
  ): Effect.Effect<SapTransportTrackerScopesResult, IssueTrackerError> =>
    Effect.tryPromise({
      try: () => bridge.getScopes(),
      catch: (error) => toTrackerError(operation, error),
    }).pipe(
      Effect.filterOrFail(
        (result) => result.configured && result.scopes.length > 0,
        () => fail(operation, "unauthenticated", UNAUTHENTICATED_DETAIL),
      ),
    );

  const api: StandaloneIssueTrackerApi = {
    kind: SAP_TRANSPORT_TRACKER_KIND,
    capabilities: CAPABILITIES,
    standalone: DESCRIPTOR,
    parseIssueUrl: parseSapTransportIssueUrl,

    probeCredential: Effect.fn("SapTransportIssueTracker.probeCredential")(function* () {
      const bridge = yield* requireBridge("probeCredential");
      const { scopes } = yield* requireConfiguredScopes(bridge, "probeCredential");
      const users = [...new Set(scopes.map((entry) => entry.user.trim()).filter(Boolean))];
      return {
        account: users.length > 0 ? users.join(", ") : "SAP ADE",
        workspace: SAP_TRANSPORT_TRACKER_HOST,
        scopes: scopes.map((entry) => ({
          key: normalizeSapTransportScope(entry.scope),
          name: formatScopeDisplayName(entry),
        })),
      };
    }),

    getViewer: Effect.fn("SapTransportIssueTracker.getViewer")(function* () {
      const bridge = yield* requireBridge("getViewer");
      const { scopes } = yield* requireConfiguredScopes(bridge, "getViewer");
      return scopes.find((entry) => entry.user.trim().length > 0)?.user.trim() ?? "SAP";
    }),

    listIssues: Effect.fn("SapTransportIssueTracker.listIssues")(function* (input) {
      const bridge = yield* requireBridge("listIssues");
      yield* requireConfiguredScopes(bridge, "listIssues");
      const scope = normalizeSapTransportScope(input.scope);
      const explicitOwner =
        input.involvement === "all" &&
        input.assignee !== undefined &&
        input.assignee.trim().length > 0
          ? input.assignee.trim()
          : undefined;
      const page = yield* Effect.tryPromise({
        try: () =>
          bridge.listTransports({
            scope,
            state: input.state,
            involvement: input.involvement,
            ...(input.involvement === "all" ? {} : { viewer: input.viewer }),
            ...(explicitOwner === undefined ? {} : { owner: explicitOwner }),
            ...(input.query === undefined ? {} : { query: input.query }),
            sort: input.sort,
            limit: input.limit,
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          }),
        catch: (error) => toTrackerError("listIssues", error),
      });

      let summaries = page.items
        .filter(
          (item) =>
            !isSapCopyTransport(item) || queryExplicitlyAllowsCopyTransports(input.query, item.key),
        )
        .map((item) => toSummary(scope, item));
      if (input.labels !== undefined && input.labels.length > 0) {
        const required = input.labels.map((label) => label.trim().toLowerCase());
        summaries = summaries.filter((item) => {
          const names = new Set(item.labels.map((label) => label.name.toLowerCase()));
          return required.every((label) => names.has(label));
        });
      }
      if (input.assignee !== undefined && input.assignee.trim().length > 0) {
        const wanted = input.assignee.trim().toLowerCase();
        summaries = summaries.filter((item) =>
          item.assignees.some((assignee) => assignee.login.toLowerCase() === wanted),
        );
      }
      if (input.query !== undefined && input.query.trim().length > 0) {
        const needle = input.query.trim().toLowerCase();
        const isCopyWordQuery = COPY_QUERY_WORD_PATTERN.test(needle);
        summaries = summaries.filter(
          (item) =>
            item.key.toLowerCase().includes(needle) ||
            item.title.toLowerCase().includes(needle) ||
            (item.author?.login.toLowerCase().includes(needle) ?? false) ||
            item.assignees.some((assignee) => assignee.login.toLowerCase().includes(needle)) ||
            item.labels.some(
              (label) =>
                label.name.toLowerCase().includes(needle) ||
                (isCopyWordQuery && label.name.toLowerCase() === "transport of copies"),
            ),
        );
      }
      const sortField = input.sort === "created" ? "createdAt" : "updatedAt";
      summaries.sort((left, right) => {
        const leftTime = Date.parse(left[sortField]);
        const rightTime = Date.parse(right[sortField]);
        if (!Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime !== rightTime) {
          return rightTime - leftTime;
        }
        return right[sortField].localeCompare(left[sortField]);
      });
      return {
        items: summaries,
        nextCursor: page.nextCursor,
      };
    }),

    getIssue: Effect.fn("SapTransportIssueTracker.getIssue")(function* (input) {
      const key = parseSapTransportKey(input.key);
      if (key === null) {
        return yield* fail(
          "getIssue",
          "not-found",
          "Укажите корректный номер транспортного запроса SAP (например, DEVK900123).",
        );
      }
      const bridge = yield* requireBridge("getIssue");
      yield* requireConfiguredScopes(bridge, "getIssue");
      const scope = normalizeSapTransportScope(input.scope);
      const detail = yield* Effect.tryPromise({
        try: () => bridge.getTransport({ scope, key }),
        catch: (error) => toTrackerError("getIssue", error),
      });
      if (detail === null) {
        return yield* fail(
          "getIssue",
          "not-found",
          `Транспортный запрос ${key} не найден в системе ${scope}.`,
        );
      }
      const summary = toSummary(scope, detail);
      return {
        ...summary,
        body: renderSapTransportMarkdown(scope, detail),
        viewer: detail.viewer.trim() || null,
        viewerPermissions: READ_ONLY_PERMISSIONS,
        states: [],
        comments: [],
        commentsCursor: null,
        events: [],
        linkedPullRequests: [],
      };
    }),

    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),

    create: Effect.fn("SapTransportIssueTracker.create")(function* (input) {
      const bridge = yield* requireBridge("create");
      if (bridge.isReadOnlyMode?.() === true) {
        return yield* fail("create", "failed", CREATE_FORBIDDEN_DETAIL);
      }
      const { scopes } = yield* requireConfiguredScopes(bridge, "create");
      const normalizedScope = normalizeSapTransportScope(input.scope);
      const matchedScope = scopes.find(
        (candidate) => normalizeSapTransportScope(candidate.scope) === normalizedScope,
      );
      if (matchedScope === undefined) {
        return yield* fail(
          "create",
          "not-found",
          `SAP-система ${normalizedScope} не найдена в настройках SAP ADE.`,
        );
      }
      if (!isScopeWritable(matchedScope)) {
        return yield* fail("create", "failed", CREATE_FORBIDDEN_DETAIL);
      }
      const title = input.title.trim();
      if (title.length === 0) {
        return yield* fail("create", "failed", "Укажите описание нового транспортного запроса.");
      }
      const created = yield* Effect.tryPromise({
        try: () => bridge.createTransport({ scope: matchedScope.scope, title }),
        catch: (error) => toTrackerError("create", error),
      });
      const key = normalizeSapTransportKey(created.key);
      return {
        key,
        displayKey: key,
        url: sapTransportIssueUrl(matchedScope.scope, key),
      };
    }),
  };

  return api;
});
