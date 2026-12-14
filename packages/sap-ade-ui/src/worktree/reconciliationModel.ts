import type { BatchStep, JsonObject, JsonValue, Plan, RecoveryReview } from "../core/models";
import {
  asJsonObject,
  emptyCell,
  fieldName,
  operationName,
  proposalSummary,
  stepCountRu,
} from "../core/models";
import { batchRecovery, operationTarget, operationTransport } from "./worktreeHelpers";

export type ReconciliationStatus = "match" | "mismatch" | "error";

export type ReconciliationFieldStatus = "match" | "mismatch" | "info";

export type ReconciliationItemKind = "object" | "transport" | "source" | "system";

export interface ReconciliationField {
  readonly key: string;
  readonly label: string;
  readonly expected: string;
  readonly actual: string;
  readonly status: ReconciliationFieldStatus;
  readonly mono?: boolean | undefined;
  readonly rawExpected?: string | undefined;
  readonly rawActual?: string | undefined;
}

export interface ReconciliationErrorDetail {
  readonly code?: string | undefined;
  readonly message: string;
  readonly phase?: string | undefined;
  readonly httpStatus?: number | undefined;
  readonly evidence?: readonly { readonly label: string; readonly value: string }[] | undefined;
}

export interface ReconciliationItem {
  readonly id: string;
  readonly kind: ReconciliationItemKind;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly toolName?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly status: ReconciliationStatus;
  readonly summaryText?: string | undefined;
  readonly fields: readonly ReconciliationField[];
  readonly notes?: readonly string[] | undefined;
  readonly error?: ReconciliationErrorDetail | undefined;
}

export interface ReconciliationSummary {
  readonly status: ReconciliationStatus;
  readonly complete: boolean;
  readonly canResolve: boolean;
  readonly reconciledApplied?: boolean | undefined;
  readonly canResumeAfterReconcile: boolean;
  readonly resumeFromStepIndex?: number | undefined;
  readonly resumeStepCount?: number | undefined;
  readonly totalItems: number;
  readonly matchCount: number;
  readonly mismatchCount: number;
  readonly errorCount: number;
  readonly mismatchFieldCount: number;
  readonly operationTitle: string;
  readonly operationCode: string;
  readonly targetLabel?: string | undefined;
  readonly transportLabel?: string | undefined;
  readonly batchStepLabel?: string | undefined;
  readonly planDiagnostic?: string | undefined;
  readonly items: readonly ReconciliationItem[];
  readonly rawJson: string;
}

interface PlanContext {
  readonly operationCode: string;
  readonly summary: JsonObject | undefined;
  readonly preview: JsonObject | undefined;
  readonly result: JsonObject | undefined;
  readonly targetType: string | undefined;
  readonly targetName: string | undefined;
  readonly transport: string | undefined;
  readonly parentTransport: string | undefined;
  readonly packageName: string | undefined;
  readonly transportLayer: string | undefined;
  readonly expectedEtag: string | undefined;
  readonly specs: readonly JsonObject[];
  readonly uncertainStep: BatchStep | null;
}

const HEX64_PATTERN = /^[a-f0-9]{64}$/i;

const transportStatusLabels: Readonly<Record<string, string>> = {
  D: "D (изменяемый)",
  L: "L (защищён)",
  N: "N (изменяемый, защищён)",
  R: "R (выпущен)",
};

const draftStateLabels: Readonly<Record<string, string>> = {
  ACTIVATED: "Активирован (ACTIVE)",
  INACTIVE: "Неактивный черновик (INACTIVE)",
  UNCHANGED: "Без изменений (ACTIVE)",
};

const reconciliationFieldLabels: Readonly<Record<string, string>> = {
  activeHash: "Активная версия",
  available: "Доступных возможностей",
  classDigest: "Хеш класса",
  classParts: "Локальные части класса",
  componentDigest: "Хеш состава компонентов",
  componentPresent: "Компонент в классе",
  count: "Всего запросов со статусом",
  ctsEntries: "Запись в запросе CTS",
  definitionDigest: "Хеш определения DDIC",
  draftState: "Состояние черновика",
  etag: "Версия (ETag)",
  exists: "Существование объекта",
  exposure: "Секция видимости",
  functionGroup: "Группа функций",
  functionName: "Функциональный модуль",
  group: "Группа функций моста",
  inactive: "Неактивный черновик",
  installedCount: "Установлено модулей",
  linesDigest: "Хеш исходного кода",
  locks: "Блокировка редактора (SM12)",
  matchingObjects: "Объект в запросе",
  matchingRequests: "Совпадающие запросы",
  missing: "Отсутствующие модули",
  name: "Имя объекта",
  objectCount: "Всего объектов в запросе",
  objectsDigest: "Контрольная сумма состава",
  objectType: "Тип объекта",
  outcome: "Результат проверки",
  packageName: "Пакет",
  parent: "Родительский пакет",
  part: "Часть пула класса",
  previousHash: "Исходный хеш до операции",
  previousTask: "Предыдущая задача CTS",
  section: "Секция класса",
  shortText: "Краткое описание",
  sourceHash: "Хеш исходного кода",
  state: "Версия исходного кода",
  status: "Статус запроса",
  strkorr: "Родительский запрос",
  task: "Задача CTS",
  transport: "Запрос CTS",
  transportLayer: "Транспортный слой",
  trkorr: "Номер запроса",
  type: "Тип объекта",
};

function str(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function nonEmptyStr(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function upperStr(value: JsonValue | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().toUpperCase() : undefined;
}

function shortenHash(value: string): string {
  if (HEX64_PATTERN.test(value)) {
    return `${value.slice(0, 8)}…${value.slice(-4)}`;
  }
  return value;
}

export function formatReconciliationValue(value: JsonValue | undefined): {
  readonly display: string;
  readonly raw?: string | undefined;
} {
  if (value === undefined || value === null) return { display: emptyCell };
  if (typeof value === "boolean") return { display: value ? "Да" : "Нет" };
  if (typeof value === "number") return { display: String(value) };
  if (typeof value === "string") {
    if (value === "") return { display: '"" (пусто)', raw: '""' };
    if (HEX64_PATTERN.test(value)) {
      return { display: shortenHash(value), raw: value };
    }
    return { display: value, raw: value };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { display: "Нет (0)" };
    const compact = value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    )
      ? value.map(String).join(", ")
      : JSON.stringify(value);
    return { display: compact, raw: compact };
  }
  const serialized = JSON.stringify(value);
  return { display: serialized, raw: serialized };
}

function formatTransportStatus(status: string | undefined): string {
  if (!status) return emptyCell;
  return transportStatusLabels[status.toUpperCase()] ?? status;
}

function labelForField(key: string): string {
  return reconciliationFieldLabels[key] ?? fieldName(key);
}

function comparedField(
  key: string,
  expected: string,
  actual: string,
  matches: boolean,
  options?: {
    readonly label?: string | undefined;
    readonly mono?: boolean | undefined;
    readonly rawExpected?: string | undefined;
    readonly rawActual?: string | undefined;
  },
): ReconciliationField {
  return {
    key,
    label: options?.label ?? labelForField(key),
    expected,
    actual,
    status: matches ? "match" : "mismatch",
    mono: options?.mono ?? true,
    ...(options?.rawExpected !== undefined ? { rawExpected: options.rawExpected } : {}),
    ...(options?.rawActual !== undefined ? { rawActual: options.rawActual } : {}),
  };
}

function infoField(
  key: string,
  actual: string,
  options?: {
    readonly label?: string | undefined;
    readonly mono?: boolean | undefined;
    readonly rawActual?: string | undefined;
  },
): ReconciliationField {
  return {
    key,
    label: options?.label ?? labelForField(key),
    expected: emptyCell,
    actual,
    status: "info",
    mono: options?.mono ?? true,
    ...(options?.rawActual !== undefined ? { rawActual: options.rawActual } : {}),
  };
}

function compareStringField(
  key: string,
  expected: string,
  actual: string | undefined,
  options?: {
    readonly caseInsensitive?: boolean | undefined;
    readonly label?: string | undefined;
  },
): ReconciliationField {
  const formattedExpected = formatReconciliationValue(expected);
  const formattedActual = formatReconciliationValue(actual);
  const matches =
    actual !== undefined &&
    (options?.caseInsensitive
      ? expected.trim().toUpperCase() === actual.trim().toUpperCase()
      : expected === actual);
  return comparedField(key, formattedExpected.display, formattedActual.display, matches, {
    label: options?.label,
    mono: true,
    rawExpected: formattedExpected.raw,
    rawActual: formattedActual.raw,
  });
}

function extractErrorDetail(value: JsonValue | undefined): ReconciliationErrorDetail | undefined {
  const obj = asJsonObject(value);
  if (!obj) {
    if (typeof value === "string" && value.trim()) {
      return { message: value.trim() };
    }
    return undefined;
  }
  const code = nonEmptyStr(obj.code);
  const message =
    nonEmptyStr(obj.message) ??
    (code ? `Ошибка чтения SAP (${code}).` : "Не удалось прочитать состояние в SAP.");
  const phase = nonEmptyStr(obj.phase);
  const httpStatus = typeof obj.status === "number" ? obj.status : undefined;
  const evidenceObj = asJsonObject(obj.evidence);
  const evidence = evidenceObj
    ? Object.entries(evidenceObj)
        .filter(([, item]) => item !== undefined && item !== null)
        .slice(0, 6)
        .map(([key, item]) => ({
          label: labelForField(key),
          value: formatReconciliationValue(item).display,
        }))
    : undefined;
  return {
    ...(code ? { code } : {}),
    message,
    ...(phase ? { phase } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(evidence && evidence.length > 0 ? { evidence } : {}),
  };
}

function extractPlanContext(plan: Plan): PlanContext {
  const recovery = plan.kind === "batch" ? batchRecovery(plan) : null;
  const uncertainStep =
    recovery?.uncertain ??
    (plan.steps ?? []).find((step) => step.state === "unknown" || step.state === "submitted") ??
    null;
  const summary = asJsonObject(plan.summary);
  const preview = asJsonObject(plan.preview);
  const result = asJsonObject(uncertainStep?.result ?? plan.result);
  const previewTarget = asJsonObject(preview?.target);
  const summaryTarget = asJsonObject(summary?.target);
  const request = asJsonObject(preview?.request);
  const parentRequest = asJsonObject(request?.parent);
  const selectedRequest = asJsonObject(request?.selected);
  const previewOccupancy = asJsonObject(preview?.occupancy);

  const operationCode = uncertainStep?.name ?? plan.name;
  const targetType =
    uncertainStep?.target?.type ??
    nonEmptyStr(summaryTarget?.type) ??
    nonEmptyStr(previewTarget?.type);
  const targetName =
    uncertainStep?.target?.name ??
    nonEmptyStr(summaryTarget?.name) ??
    nonEmptyStr(previewTarget?.name);
  const rawStepTransport =
    uncertainStep?.resolvedTransport ??
    (uncertainStep?.transport && uncertainStep.transport !== "$NEW_TRANSPORT"
      ? uncertainStep.transport
      : undefined);
  const transport =
    rawStepTransport ??
    nonEmptyStr(plan.createdTransport) ??
    nonEmptyStr(summary?.transport) ??
    nonEmptyStr(preview?.transport) ??
    nonEmptyStr(selectedRequest?.trkorr);
  const parentTransport = nonEmptyStr(parentRequest?.trkorr);
  const packageName =
    uncertainStep?.packageName ??
    nonEmptyStr(summary?.packageName) ??
    nonEmptyStr(preview?.packageName) ??
    nonEmptyStr(previewOccupancy?.packageName);
  const transportLayer =
    nonEmptyStr(summary?.transportLayer) ?? nonEmptyStr(preview?.transportLayer);
  const expectedEtag =
    uncertainStep?.expectedEtag ??
    nonEmptyStr(summary?.expectedEtag) ??
    nonEmptyStr(preview?.expectedEtag);
  const specs = Array.isArray(plan.reconciliation)
    ? plan.reconciliation
        .map((entry) => asJsonObject(entry))
        .filter((entry): entry is JsonObject => entry !== undefined)
    : [];

  return {
    operationCode,
    summary,
    preview,
    result,
    targetType,
    targetName,
    transport,
    parentTransport,
    packageName,
    transportLayer,
    expectedEtag,
    specs,
    uncertainStep,
  };
}

function findMatchingSpec(
  specs: readonly JsonObject[],
  index: number,
  name: string,
  args: JsonObject | undefined,
): JsonObject | undefined {
  const byIndex = specs[index];
  if (byIndex && byIndex.name === name) return byIndex;
  const argsJson = args ? JSON.stringify(args) : "";
  return specs.find((spec) => {
    if (spec.name !== name) return false;
    if (!argsJson) return true;
    const specArgs = asJsonObject(spec.args);
    return specArgs ? JSON.stringify(specArgs) === argsJson : false;
  });
}

function itemStatusFromFields(fields: readonly ReconciliationField[]): ReconciliationStatus {
  return fields.some((field) => field.status === "mismatch") ? "mismatch" : "match";
}

function formatCtsEntry(entry: JsonObject): string {
  const trkorr = nonEmptyStr(entry.trkorr) ?? "";
  const task = nonEmptyStr(entry.task);
  const owner = nonEmptyStr(entry.owner);
  const part = nonEmptyStr(entry.part);
  const modifiable = entry.modifiable === true ? "изменяемый" : "выпущен";
  const details = [task ? `задача ${task}` : "", part ?? "", owner ?? "", modifiable]
    .filter(Boolean)
    .join(", ");
  return details ? `${trkorr} (${details})` : trkorr || emptyCell;
}

function buildPackageReadItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  ctx: PlanContext,
): ReconciliationItem {
  const expectedPkg = upperStr(ctx.packageName ?? args?.packageName);
  const actualPkg = upperStr(result.packageName);
  const verifiedAbsent = result.outcome === "verified_absent";
  const actualExists = verifiedAbsent ? false : result.exists === true;
  const isCreatePackage = ctx.operationCode === "sap_create_package";
  const expectedParent = upperStr(ctx.summary?.superPackage ?? ctx.preview?.superPackage);
  const expectParent =
    isCreatePackage ||
    ctx.preview?.writeState === "TOP_LEVEL_PACKAGE" ||
    ctx.preview?.writeState === "SUBPACKAGE" ||
    expectedParent !== undefined;

  const fields: ReconciliationField[] = [];
  if (expectedPkg) {
    fields.push(
      compareStringField("packageName", expectedPkg, actualPkg, { caseInsensitive: true }),
    );
  } else if (actualPkg) {
    fields.push(infoField("packageName", actualPkg));
  }

  if (isCreatePackage) {
    fields.push(
      comparedField(
        "exists",
        "Да (существует)",
        actualExists ? "Да (существует)" : "Нет (отсутствует в SAP)",
        actualExists,
        { label: "Существование пакета", mono: false },
      ),
    );
  } else {
    fields.push(
      infoField("exists", actualExists ? "Да (существует)" : "Нет (отсутствует в SAP)", {
        label: "Существование пакета",
        mono: false,
      }),
    );
  }

  if (actualExists) {
    const actualParent = str(result.parent);
    if (expectParent) {
      fields.push(
        compareStringField("parent", expectedParent ?? "", actualParent, {
          caseInsensitive: true,
        }),
      );
    } else if (actualParent !== undefined) {
      const formatted = formatReconciliationValue(actualParent);
      fields.push(infoField("parent", formatted.display, { rawActual: formatted.raw }));
    }

    const actualLayer = str(result.transportLayer);
    if (ctx.transportLayer !== undefined) {
      fields.push(
        compareStringField("transportLayer", ctx.transportLayer, actualLayer, {
          caseInsensitive: true,
        }),
      );
    } else if (actualLayer !== undefined) {
      const formatted = formatReconciliationValue(actualLayer);
      fields.push(infoField("transportLayer", formatted.display, { rawActual: formatted.raw }));
    }
  } else if (expectParent && ctx.transportLayer) {
    fields.push(
      comparedField("transportLayer", ctx.transportLayer, emptyCell, false, {
        rawExpected: ctx.transportLayer,
      }),
    );
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Пакет SAP",
    subtitle: expectedPkg ?? actualPkg,
    toolName: "sap_read_package",
    targetLabel: expectedPkg ? `DEVC ${expectedPkg}` : undefined,
    status,
    summaryText: verifiedAbsent
      ? "Пакет не найден в SAP."
      : status === "mismatch"
        ? "Параметры пакета в SAP отличаются от ожидаемых."
        : "Параметры пакета в SAP соответствуют ожидаемым.",
    fields,
  };
}

function buildTransportReadItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  ctx: PlanContext,
): ReconciliationItem {
  const header = asJsonObject(result.header);
  const expectedTransport = upperStr(args?.transport ?? ctx.transport);
  const actualTrkorr = upperStr(header?.trkorr);
  const actualStatus = upperStr(header?.status);
  const actualParent = str(header?.strkorr) ?? "";
  const actualText = str(header?.text);
  const isCreateTransport = ctx.operationCode === "sap_create_transport";
  const isUpdateTransportDescription = ctx.operationCode === "sap_update_transport_description";

  const fields: ReconciliationField[] = [];
  if (expectedTransport) {
    fields.push(
      compareStringField("trkorr", expectedTransport, actualTrkorr, { caseInsensitive: true }),
    );
  } else if (actualTrkorr) {
    fields.push(infoField("trkorr", actualTrkorr));
  }

  if (actualStatus !== undefined) {
    const requestObj = asJsonObject(ctx.preview?.request);
    const selectedReq = asJsonObject(requestObj?.selected);
    const expectedStatus = upperStr(selectedReq?.status) ?? "D";
    fields.push(
      comparedField(
        "status",
        formatTransportStatus(expectedStatus),
        formatTransportStatus(actualStatus),
        actualStatus === expectedStatus,
        { mono: false },
      ),
    );
  }

  if (isCreateTransport) {
    fields.push(
      comparedField(
        "strkorr",
        '"" (основной запрос)',
        actualParent ? actualParent : '"" (основной запрос)',
        actualParent === "",
      ),
    );
  } else if (actualParent) {
    fields.push(infoField("strkorr", actualParent));
  }

  if (isUpdateTransportDescription) {
    const expectedText = nonEmptyStr(ctx.summary?.text ?? ctx.preview?.text);
    if (expectedText !== undefined) {
      const normalizedActual = actualText?.trim() ?? "";
      fields.push(
        comparedField(
          "text",
          expectedText,
          normalizedActual || emptyCell,
          normalizedActual === expectedText,
          {
            mono: false,
          },
        ),
      );
    } else if (actualText !== undefined) {
      fields.push(infoField("text", actualText.trim() || emptyCell, { mono: false }));
    }
  }

  const matchingObjects = Array.isArray(result.matchingObjects)
    ? result.matchingObjects
        .map((item) => asJsonObject(item))
        .filter((item): item is JsonObject => item !== undefined)
    : [];
  const expectedObjName = upperStr(ctx.targetName ?? ctx.packageName);
  if (!isCreateTransport && expectedObjName) {
    const matchedLabels = matchingObjects
      .map((item) => [nonEmptyStr(item.type), nonEmptyStr(item.name)].filter(Boolean).join(" "))
      .filter(Boolean);
    fields.push(
      comparedField(
        "matchingObjects",
        `Присутствует (${expectedObjName})`,
        matchedLabels.length > 0 ? matchedLabels.join(", ") : "Не найден в запросе",
        matchedLabels.length > 0,
        { mono: true },
      ),
    );
  }

  if (typeof result.objectCount === "number") {
    fields.push(infoField("objectCount", String(result.objectCount)));
  }
  const objectsDigest = nonEmptyStr(result.objectsDigest);
  if (objectsDigest) {
    const formatted = formatReconciliationValue(objectsDigest);
    fields.push(infoField("objectsDigest", formatted.display, { rawActual: formatted.raw }));
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "transport",
    title: "Запрос CTS",
    subtitle: actualTrkorr ?? expectedTransport,
    toolName: "sap_get_transport",
    targetLabel: actualTrkorr ?? expectedTransport,
    status,
    summaryText:
      status === "mismatch"
        ? "Состояние запроса CTS отличается от ожидаемого."
        : "Запрос CTS подтверждён.",
    fields,
  };
}

function buildTransportListItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  ctx: PlanContext,
): ReconciliationItem {
  const statusCode = upperStr(args?.status) ?? "";
  const matchingRequests = Array.isArray(result.matchingRequests)
    ? result.matchingRequests
        .map((item) => asJsonObject(item))
        .filter((item): item is JsonObject => item !== undefined)
    : [];
  const formattedMatches = matchingRequests
    .map((item) => {
      const code = nonEmptyStr(item.trkorr) ?? "?";
      const st = nonEmptyStr(item.status);
      return st ? `${code} (${st})` : code;
    })
    .join(", ");

  const prevMatching = Array.isArray(ctx.preview?.matchingRequests)
    ? ctx.preview.matchingRequests.length
    : 0;
  const expectedText = nonEmptyStr(ctx.summary?.text) ?? nonEmptyStr(ctx.preview?.text);

  const fields: ReconciliationField[] = [
    infoField("status", formatTransportStatus(statusCode), {
      label: "Проверяемый статус",
      mono: false,
    }),
  ];

  if (statusCode === "D") {
    const expectedLabel = expectedText
      ? `Найден запрос «${expectedText}»`
      : "Найден изменяемый запрос";
    const foundNew = matchingRequests.length > prevMatching;
    fields.push(
      comparedField(
        "matchingRequests",
        expectedLabel,
        formattedMatches || "Не найдено (0)",
        foundNew,
        { mono: formattedMatches.length > 0 },
      ),
    );
  } else {
    fields.push(
      comparedField(
        "matchingRequests",
        "Не найдено (0)",
        formattedMatches || "Не найдено (0)",
        matchingRequests.length === 0,
        { mono: formattedMatches.length > 0 },
      ),
    );
  }

  if (typeof result.count === "number") {
    fields.push(infoField("count", String(result.count)));
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "transport",
    title: `Поиск запросов CTS (${formatTransportStatus(statusCode)})`,
    subtitle: expectedText,
    toolName: "sap_list_transports",
    targetLabel: statusCode ? `Статус ${statusCode}` : undefined,
    status,
    summaryText:
      statusCode === "D"
        ? status === "match"
          ? "В списке изменяемых запросов найден подходящий запрос."
          : "Новый запрос с таким описанием не найден среди изменяемых."
        : status === "match"
          ? "Запросов с таким описанием в этом статусе не обнаружено."
          : "Обнаружен запрос с таким описанием в неожиданном статусе.",
    fields,
  };
}

function buildObjectStatusItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const occupancy = asJsonObject(result.occupancy);
  const locks = asJsonObject(result.locks);
  const entries = Array.isArray(occupancy?.entries)
    ? occupancy.entries
        .map((entry) => asJsonObject(entry))
        .filter((entry): entry is JsonObject => entry !== undefined)
    : [];

  const targetType = upperStr(occupancy?.type ?? args?.type ?? ctx.targetType);
  const targetName = upperStr(occupancy?.name ?? args?.name ?? ctx.targetName);
  const targetLabel = [targetType, targetName].filter(Boolean).join(" ") || undefined;

  const fields: ReconciliationField[] = [];
  const actualPkg = str(occupancy?.packageName);
  const expectTadirAbsent =
    spec?.expectTadirAbsent === true || ctx.operationCode === "sap_delete_object";
  const expectMovePkg =
    nonEmptyStr(spec?.expectPackage) ??
    (ctx.operationCode === "sap_move_object_package" ? ctx.packageName : undefined);

  if (expectTadirAbsent) {
    fields.push(
      comparedField(
        "packageName",
        '"" (удалён из TADIR)',
        actualPkg ? actualPkg : '"" (удалён из TADIR)',
        actualPkg === "",
      ),
    );
  } else if (expectMovePkg) {
    fields.push(
      compareStringField("packageName", expectMovePkg, actualPkg, { caseInsensitive: true }),
    );
  } else if (ctx.packageName && actualPkg !== undefined) {
    fields.push(
      compareStringField("packageName", ctx.packageName, actualPkg, { caseInsensitive: true }),
    );
  } else if (actualPkg !== undefined) {
    const formatted = formatReconciliationValue(actualPkg);
    fields.push(infoField("packageName", formatted.display, { rawActual: formatted.raw }));
  }

  const expectedTransports = new Set(
    [ctx.transport, ctx.parentTransport]
      .filter((value): value is string => Boolean(value && value !== "$TMP"))
      .map((value) => value.toUpperCase()),
  );
  if (expectedTransports.size > 0 && !expectTadirAbsent) {
    const matching = entries.filter((entry) => {
      const trkorr = upperStr(entry.trkorr);
      const task = upperStr(entry.task);
      return (
        entry.modifiable === true &&
        ((trkorr !== undefined && expectedTransports.has(trkorr)) ||
          (task !== undefined && expectedTransports.has(task)))
      );
    });
    const actualSummary =
      matching.length > 0
        ? matching.map(formatCtsEntry).join("; ")
        : entries.length > 0
          ? entries.map(formatCtsEntry).join("; ")
          : "Нет записей в CTS";
    fields.push(
      comparedField(
        "ctsEntries",
        `Запрос ${ctx.transport} (изменяемый)`,
        actualSummary,
        matching.length > 0,
      ),
    );
  } else if (entries.length > 0) {
    fields.push(infoField("ctsEntries", entries.map(formatCtsEntry).join("; ")));
  }

  if (locks && typeof locks.locked === "boolean") {
    const lockOwner = nonEmptyStr(locks.owner);
    fields.push(
      comparedField(
        "locks",
        "Не заблокирован",
        locks.locked ? `Заблокирован${lockOwner ? ` (${lockOwner})` : ""}` : "Не заблокирован",
        locks.locked === false,
        { mono: false },
      ),
    );
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Статус объекта и CTS",
    subtitle: targetLabel,
    toolName: "sap_object_status",
    targetLabel,
    status,
    summaryText:
      status === "mismatch"
        ? "Статус объекта в SAP или его привязка к CTS расходятся с ожидаемыми."
        : "Статус объекта и CTS соответствуют ожидаемым.",
    fields,
  };
}

function buildSourceReadItem(
  id: string,
  toolName: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const isPart = toolName === "sap_read_class_part";
  const argName = upperStr(args?.name ?? ctx.targetName);
  const argMethod = upperStr(args?.method);
  const argSection = nonEmptyStr(args?.section);
  const argPart = upperStr(args?.part);
  const argState = upperStr(args?.state);
  const expectedName = argMethod && argName ? `${argName}.${argMethod}` : argName;
  const targetLabel = [
    isPart ? "CLASS" : upperStr(args?.type ?? ctx.targetType),
    expectedName,
    argPart ?? argSection ?? (argState ? `(${argState})` : undefined),
  ]
    .filter(Boolean)
    .join(" ");

  const requireAbsent = spec?.requireAbsent === true || ctx.operationCode === "sap_delete_object";
  const fields: ReconciliationField[] = [];

  if (result.outcome === "verified_absent") {
    fields.push(
      comparedField(
        "outcome",
        requireAbsent ? "Отсутствует (удалён)" : "Присутствует в SAP",
        "Отсутствует (удалён)",
        requireAbsent,
        { label: "Наличие объекта", mono: false },
      ),
    );
    const status = itemStatusFromFields(fields);
    return {
      id,
      kind: "source",
      title: isPart ? "Часть пула класса" : "Исходный код SAP",
      subtitle: targetLabel || undefined,
      toolName,
      targetLabel: targetLabel || undefined,
      status,
      summaryText: requireAbsent
        ? "Подтверждено отсутствие объекта в SAP."
        : "Объект отсутствует в SAP.",
      fields,
    };
  }

  if (result.outcome === "NO_CODE") {
    const allowNoCode = spec?.noCode === true;
    fields.push(
      comparedField(
        "outcome",
        allowNoCode ? "Пустая часть (NO_CODE)" : "Исходный код",
        "Пустая часть (NO_CODE)",
        allowNoCode,
        { label: "Содержимое части", mono: false },
      ),
    );
    const status = itemStatusFromFields(fields);
    return {
      id,
      kind: "source",
      title: "Часть пула класса",
      subtitle: targetLabel || undefined,
      toolName,
      targetLabel: targetLabel || undefined,
      status,
      fields,
    };
  }

  if (requireAbsent) {
    fields.push(
      comparedField("outcome", "Отсутствует (удалён)", "Объект существует в SAP", false, {
        label: "Наличие объекта",
        mono: false,
      }),
    );
  }

  const actualName = upperStr(result.name);
  if (expectedName && actualName) {
    fields.push(compareStringField("name", expectedName, actualName, { caseInsensitive: true }));
  }

  const actualState = upperStr(result.state);
  const expectedWriteState =
    ctx.operationCode === "sap_revert_source" || ctx.operationCode === "sap_activate"
      ? "ACTIVE"
      : ctx.operationCode === "sap_create_function_module"
        ? "INACTIVE"
        : upperStr(ctx.preview?.writeState);
  if (actualState) {
    if (expectedWriteState) {
      fields.push(
        compareStringField("state", expectedWriteState, actualState, { caseInsensitive: true }),
      );
    } else {
      fields.push(infoField("state", actualState));
    }
  }

  if (typeof result.inactive === "boolean") {
    const expectNoDraft =
      spec?.requireDraftAbsent === true ||
      ctx.operationCode === "sap_revert_source" ||
      ctx.operationCode === "sap_activate";
    if (expectNoDraft) {
      fields.push(
        comparedField(
          "inactive",
          "Нет (черновик отсутствует)",
          result.inactive ? "Да (есть черновик)" : "Нет (черновик отсутствует)",
          result.inactive === false,
          { mono: false },
        ),
      );
    } else {
      fields.push(
        infoField("inactive", result.inactive ? "Да (есть черновик)" : "Нет", { mono: false }),
      );
    }
  }

  const actualEtag = nonEmptyStr(result.etag);
  const specExpectedEtag = nonEmptyStr(spec?.expectedEtag);
  const resultExpectedEtag = nonEmptyStr(ctx.result?.etag);
  if (actualEtag) {
    if (specExpectedEtag) {
      fields.push(compareStringField("etag", specExpectedEtag, actualEtag));
    } else if (resultExpectedEtag) {
      fields.push(compareStringField("etag", resultExpectedEtag, actualEtag));
    } else if (ctx.expectedEtag && ctx.preview?.changed === true) {
      const changed = actualEtag !== ctx.expectedEtag;
      fields.push(
        comparedField(
          "etag",
          `Обновлён (не ${shortenHash(ctx.expectedEtag)})`,
          shortenHash(actualEtag),
          changed,
          { rawExpected: ctx.expectedEtag, rawActual: actualEtag },
        ),
      );
    } else {
      const formatted = formatReconciliationValue(actualEtag);
      fields.push(infoField("etag", formatted.display, { rawActual: formatted.raw }));
    }
  }

  const linesDigest = nonEmptyStr(result.linesDigest);
  if (linesDigest) {
    const formatted = formatReconciliationValue(linesDigest);
    fields.push(infoField("linesDigest", formatted.display, { rawActual: formatted.raw }));
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "source",
    title: isPart ? "Часть пула класса" : "Исходный код SAP",
    subtitle: targetLabel || undefined,
    toolName,
    targetLabel: targetLabel || undefined,
    status,
    summaryText:
      status === "mismatch"
        ? "Фактическое состояние исходного кода отличается от ожидаемого."
        : "Состояние исходного кода в SAP прочитано без расхождений.",
    fields,
  };
}

function buildDdicReadItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const targetType = upperStr(args?.type ?? result.type ?? ctx.targetType);
  const targetName = upperStr(args?.name ?? result.name ?? ctx.targetName);
  const targetLabel = [targetType, targetName].filter(Boolean).join(" ") || undefined;
  const requireAbsent = spec?.requireAbsent === true || ctx.operationCode === "sap_delete_ddic";
  const fields: ReconciliationField[] = [];

  if (result.outcome === "verified_absent") {
    fields.push(
      comparedField(
        "outcome",
        requireAbsent ? "Отсутствует (удалён)" : "Присутствует в SAP",
        "Отсутствует (удалён)",
        requireAbsent,
        { label: "Наличие объекта DDIC", mono: false },
      ),
    );
  } else {
    if (requireAbsent) {
      fields.push(
        comparedField("outcome", "Отсутствует (удалён)", "Объект DDIC существует в SAP", false, {
          label: "Наличие объекта DDIC",
          mono: false,
        }),
      );
    }
    if (targetType && result.type !== undefined) {
      fields.push(
        compareStringField("type", targetType, upperStr(result.type), { caseInsensitive: true }),
      );
    }
    if (targetName && result.name !== undefined) {
      fields.push(
        compareStringField("name", targetName, upperStr(result.name), { caseInsensitive: true }),
      );
    }
    const actualEtag = nonEmptyStr(result.etag);
    const resultExpectedEtag = nonEmptyStr(ctx.result?.etag);
    if (actualEtag) {
      if (resultExpectedEtag) {
        fields.push(compareStringField("etag", resultExpectedEtag, actualEtag));
      } else if (ctx.expectedEtag && ctx.preview?.changed === true) {
        fields.push(
          comparedField(
            "etag",
            `Обновлён (не ${shortenHash(ctx.expectedEtag)})`,
            shortenHash(actualEtag),
            actualEtag !== ctx.expectedEtag,
            { rawExpected: ctx.expectedEtag, rawActual: actualEtag },
          ),
        );
      } else {
        const formatted = formatReconciliationValue(actualEtag);
        fields.push(infoField("etag", formatted.display, { rawActual: formatted.raw }));
      }
    }
    const definitionDigest = nonEmptyStr(result.definitionDigest);
    if (definitionDigest) {
      const formatted = formatReconciliationValue(definitionDigest);
      fields.push(infoField("definitionDigest", formatted.display, { rawActual: formatted.raw }));
    }
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Объект DDIC",
    subtitle: targetLabel,
    toolName: "sap_read_ddic",
    targetLabel,
    status,
    summaryText:
      status === "mismatch"
        ? "Определение DDIC в SAP отличается от ожидаемого."
        : "Определение DDIC в SAP подтверждено.",
    fields,
  };
}

function buildClassOverviewItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const expectedName = upperStr(args?.name ?? ctx.targetName);
  const actualName = upperStr(result.name);
  const objectType = upperStr(result.objectType);
  const targetLabel = [objectType ?? "CLAS", expectedName ?? actualName].filter(Boolean).join(" ");
  const fields: ReconciliationField[] = [];

  if (expectedName) {
    fields.push(compareStringField("name", expectedName, actualName, { caseInsensitive: true }));
  }
  const expectedAbsentComponent = upperStr(spec?.expectComponentAbsent);
  const componentName =
    expectedAbsentComponent ?? upperStr(ctx.summary?.component ?? ctx.summary?.method);
  if (typeof result.componentPresent === "boolean") {
    const expectAbsent =
      Boolean(expectedAbsentComponent) || ctx.operationCode === "sap_delete_class_component";
    const expectedPresent = !expectAbsent;
    fields.push(
      comparedField(
        "componentPresent",
        expectedPresent ? "Присутствует" : "Отсутствует (удалён)",
        result.componentPresent ? "Присутствует" : "Отсутствует",
        result.componentPresent === expectedPresent,
        {
          label: componentName ? `Компонент ${componentName}` : "Компонент класса",
          mono: false,
        },
      ),
    );
  }
  const expectedVisibility = upperStr(ctx.summary?.visibility);
  const actualExposure = upperStr(result.exposure);
  if (ctx.operationCode === "sap_move_method_visibility" && expectedVisibility) {
    fields.push(
      compareStringField("exposure", expectedVisibility, actualExposure, { caseInsensitive: true }),
    );
  } else if (actualExposure) {
    fields.push(infoField("exposure", actualExposure));
  }

  const digestVal = nonEmptyStr(result.componentDigest);
  if (digestVal) {
    const formatted = formatReconciliationValue(digestVal);
    fields.push(infoField("componentDigest", formatted.display, { rawActual: formatted.raw }));
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Структура класса / интерфейса",
    subtitle: targetLabel || undefined,
    toolName: "sap_class_overview",
    targetLabel: targetLabel || undefined,
    status,
    summaryText:
      status === "mismatch"
        ? "Состав класса в SAP отличается от ожидаемого."
        : "Состав класса в SAP соответствует ожидаемому.",
    fields,
  };
}

function buildFunctionGroupItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const expectedGroup = upperStr(args?.functionGroup ?? ctx.targetName);
  const actualGroup = upperStr(result.functionGroup);
  const expectedPkg = upperStr(spec?.expectPackage ?? ctx.packageName);
  const actualPkg = upperStr(result.packageName);

  const fields: ReconciliationField[] = [];
  if (expectedGroup) {
    fields.push(
      compareStringField("functionGroup", expectedGroup, actualGroup, { caseInsensitive: true }),
    );
  }
  if (expectedPkg) {
    fields.push(
      compareStringField("packageName", expectedPkg, actualPkg, { caseInsensitive: true }),
    );
  } else if (actualPkg !== undefined) {
    fields.push(infoField("packageName", actualPkg));
  }
  const shortText = str(result.shortText);
  if (shortText !== undefined) {
    const formatted = formatReconciliationValue(shortText);
    fields.push(
      infoField("shortText", formatted.display, { mono: false, rawActual: formatted.raw }),
    );
  }

  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Группа функций",
    subtitle: expectedGroup ?? actualGroup,
    toolName: "sap_read_function_group",
    targetLabel: expectedGroup ? `FUGR ${expectedGroup}` : undefined,
    status,
    fields,
  };
}

function buildEditorBufferItem(
  id: string,
  args: JsonObject | undefined,
  result: JsonObject,
  spec: JsonObject | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const expectedName = upperStr(args?.name ?? ctx.targetName);
  const actualName = upperStr(result.functionName);
  const expectAbsent =
    spec?.expectBufferAbsent === true || ctx.operationCode === "sap_delete_editor_buffer";
  const fields: ReconciliationField[] = [];
  if (expectedName) {
    fields.push(
      compareStringField("functionName", expectedName, actualName, { caseInsensitive: true }),
    );
  }
  if (typeof result.exists === "boolean") {
    fields.push(
      expectAbsent
        ? comparedField(
            "exists",
            "Нет (буфер удалён)",
            result.exists ? "Да (буфер присутствует)" : "Нет (буфер удалён)",
            result.exists === false,
            { label: "Буфер SE37", mono: false },
          )
        : infoField("exists", result.exists ? "Да" : "Нет", { label: "Буфер SE37", mono: false }),
    );
  }
  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "object",
    title: "Буфер редактора SE37",
    subtitle: expectedName ?? actualName,
    toolName: "sap_read_editor_buffer",
    targetLabel: expectedName ? `FUNCTION ${expectedName}` : undefined,
    status,
    fields,
  };
}

function buildBridgeStatusItem(id: string, result: JsonObject): ReconciliationItem {
  const missing = Array.isArray(result.missing)
    ? result.missing.filter((entry): entry is string => typeof entry === "string")
    : [];
  const fields: ReconciliationField[] = [];
  const group = nonEmptyStr(result.group);
  if (group) {
    fields.push(compareStringField("group", "ZMCP_BRIDGE", group, { caseInsensitive: true }));
  }
  fields.push(
    comparedField(
      "missing",
      "Нет (0)",
      missing.length === 0 ? "Нет (0)" : missing.join(", "),
      missing.length === 0,
      { mono: missing.length > 0 },
    ),
  );
  if (typeof result.installedCount === "number") {
    fields.push(infoField("installedCount", String(result.installedCount)));
  }
  if (typeof result.available === "number") {
    fields.push(infoField("available", String(result.available)));
  }
  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: "system",
    title: "Мост SAP (ZMCP_BRIDGE)",
    subtitle: group,
    toolName: "sap_bridge_status",
    targetLabel: group ? `FUGR ${group}` : "ZMCP_BRIDGE",
    status,
    fields,
  };
}

function buildGenericReadItem(
  id: string,
  toolName: string,
  args: JsonObject | undefined,
  result: JsonValue | undefined,
  ctx: PlanContext,
): ReconciliationItem {
  const fields: ReconciliationField[] = [];
  const resultObj = asJsonObject(result);
  if (resultObj) {
    for (const [key, actualValue] of Object.entries(resultObj)) {
      const expectedValue =
        ctx.summary?.[key] !== undefined
          ? ctx.summary[key]
          : ctx.preview?.[key] !== undefined
            ? ctx.preview[key]
            : args?.[key];
      const formattedActual = formatReconciliationValue(actualValue);
      if (
        expectedValue !== undefined &&
        (typeof expectedValue === "string" ||
          typeof expectedValue === "number" ||
          typeof expectedValue === "boolean")
      ) {
        const formattedExpected = formatReconciliationValue(expectedValue);
        const matches =
          typeof expectedValue === "string" && typeof actualValue === "string"
            ? expectedValue.trim() === actualValue.trim()
            : expectedValue === actualValue;
        fields.push(
          comparedField(key, formattedExpected.display, formattedActual.display, matches, {
            rawExpected: formattedExpected.raw,
            rawActual: formattedActual.raw,
          }),
        );
      } else {
        fields.push(infoField(key, formattedActual.display, { rawActual: formattedActual.raw }));
      }
    }
  } else if (result !== undefined) {
    const formatted = formatReconciliationValue(result);
    fields.push(infoField("outcome", formatted.display, { rawActual: formatted.raw }));
  }

  const target = nonEmptyStr(args?.name ?? args?.packageName ?? args?.transport);
  const status = itemStatusFromFields(fields);
  return {
    id,
    kind: toolName.includes("transport") ? "transport" : "object",
    title: operationName(toolName),
    subtitle: target,
    toolName,
    targetLabel: target,
    status,
    fields,
  };
}

function buildComparisonItems(comparison: JsonObject): ReconciliationItem[] {
  const items: ReconciliationItem[] = [];

  const source = asJsonObject(comparison.source);
  if (source) {
    const outcome = nonEmptyStr(source.outcome);
    const actual = nonEmptyStr(source.actual);
    const expected = nonEmptyStr(source.expected);
    const previous = nonEmptyStr(source.previous);
    const matches = outcome === "expected" || (Boolean(expected) && actual === expected);
    const outcomeLabel =
      outcome === "expected"
        ? "Совпадает с ожидаемой версией"
        : outcome === "previous"
          ? "Осталась предыдущая версия"
          : outcome === "other"
            ? "Отличается от ожидаемой и исходной версий"
            : (outcome ?? emptyCell);
    const fields: ReconciliationField[] = [
      comparedField("outcome", "Ожидаемая версия", outcomeLabel, matches, {
        label: "Состояние исходного кода",
        mono: false,
      }),
    ];
    if (expected || actual) {
      const expFmt = formatReconciliationValue(expected);
      const actFmt = formatReconciliationValue(actual);
      fields.push(
        comparedField("sourceHash", expFmt.display, actFmt.display, actual === expected, {
          rawExpected: expFmt.raw,
          rawActual: actFmt.raw,
        }),
      );
    }
    if (previous) {
      const prevFmt = formatReconciliationValue(previous);
      fields.push(infoField("previousHash", prevFmt.display, { rawActual: prevFmt.raw }));
    }
    const draftState = nonEmptyStr(comparison.draftState);
    if (draftState) {
      fields.push(
        infoField("draftState", draftStateLabels[draftState] ?? draftState, { mono: false }),
      );
    }
    const active = asJsonObject(comparison.active);
    if (active) {
      const activeActual = formatReconciliationValue(active.actual);
      fields.push(infoField("activeHash", activeActual.display, { rawActual: activeActual.raw }));
    }
    items.push({
      id: "comparison:source",
      kind: "source",
      title: "Исходный код в SAP",
      status: itemStatusFromFields(fields),
      summaryText: matches
        ? "Исходный код в SAP совпадает с ожидаемой версией."
        : outcome === "previous"
          ? "В SAP сохранилась версия до отправки операции."
          : "Исходный код в SAP отличается от ожидаемой версии.",
      fields,
    });
  }

  const classSnapshot = asJsonObject(comparison.class) ?? asJsonObject(comparison.classParts);
  if (classSnapshot) {
    const isParts = comparison.class === undefined;
    const expected = formatReconciliationValue(classSnapshot.expected);
    const actual = formatReconciliationValue(classSnapshot.actual);
    const matches = classSnapshot.matches === true;
    const fields: ReconciliationField[] = [
      comparedField(
        isParts ? "classParts" : "classDigest",
        expected.display,
        actual.display,
        matches,
        {
          label: isParts ? "Хеш локальных частей" : "Хеш класса",
          rawExpected: expected.raw,
          rawActual: actual.raw,
        },
      ),
    ];
    items.push({
      id: isParts ? "comparison:classParts" : "comparison:class",
      kind: "object",
      title: isParts ? "Локальные части класса" : "Снимок класса SAP",
      status: matches ? "match" : "mismatch",
      fields,
    });
  }

  const cts = asJsonObject(comparison.cts);
  if (cts) {
    const transport = nonEmptyStr(cts.transport);
    const ctsStatus = upperStr(cts.status);
    const actualPkg = nonEmptyStr(cts.packageName);
    const expectedPkg = nonEmptyStr(cts.expectedPackage);
    const task = nonEmptyStr(cts.task);
    const previousTask = nonEmptyStr(cts.previousTask);
    const entries = Array.isArray(cts.entries)
      ? cts.entries
          .map((entry) => asJsonObject(entry))
          .filter((entry): entry is JsonObject => entry !== undefined)
      : [];

    const fields: ReconciliationField[] = [];
    if (transport) fields.push(infoField("transport", transport));
    if (ctsStatus) {
      fields.push(
        comparedField(
          "status",
          formatTransportStatus("D"),
          formatTransportStatus(ctsStatus),
          ctsStatus === "D",
          {
            mono: false,
          },
        ),
      );
    }
    if (expectedPkg) {
      fields.push(
        compareStringField("packageName", expectedPkg, actualPkg, { caseInsensitive: true }),
      );
    } else if (actualPkg) {
      fields.push(infoField("packageName", actualPkg));
    }
    fields.push(
      comparedField("task", "Назначена задача CTS", task ?? "Не найдена", Boolean(task), {
        mono: Boolean(task),
      }),
    );
    if (previousTask) {
      fields.push(infoField("previousTask", previousTask));
    }
    if (entries.length > 0) {
      fields.push(infoField("ctsEntries", entries.map(formatCtsEntry).join("; ")));
    }
    const status = itemStatusFromFields(fields);
    items.push({
      id: "comparison:cts",
      kind: "transport",
      title: "Запрос CTS",
      subtitle: transport,
      targetLabel: transport,
      status,
      fields,
    });
  }

  return items;
}

export function buildReconciliationSummary(
  plan: Plan,
  inspection: RecoveryReview,
): ReconciliationSummary {
  const ctx = extractPlanContext(plan);
  const summaryLabel = proposalSummary(plan);
  const planTarget = operationTarget(plan);
  const targetLabel =
    [ctx.targetType ?? planTarget.type, ctx.targetName ?? planTarget.name]
      .filter(Boolean)
      .join(" ") || undefined;
  const transportLabel = ctx.transport ?? (operationTransport(plan) || undefined);
  const batchSteps = plan.steps ?? [];
  const batchStepLabel =
    plan.kind === "batch" && ctx.uncertainStep
      ? [
          `Шаг ${ctx.uncertainStep.index + 1} из ${batchSteps.length}`,
          ctx.uncertainStep.target
            ? `${ctx.uncertainStep.target.type} ${ctx.uncertainStep.target.name}`
            : operationName(ctx.uncertainStep.name),
        ].join(" · ")
      : undefined;

  const planError = extractErrorDetail(ctx.uncertainStep?.error ?? plan.error);
  const planDiagnostic = planError
    ? [planError.code ? `[${planError.code}]` : "", planError.message].filter(Boolean).join(" ")
    : undefined;

  const rawPayload = inspection.comparison ?? inspection.reads;
  const rawJson = JSON.stringify(rawPayload ?? null, null, 2);

  const items: ReconciliationItem[] = [];
  const comparisonObj = asJsonObject(inspection.comparison);
  if (comparisonObj) {
    items.push(...buildComparisonItems(comparisonObj));
  } else if (Array.isArray(inspection.reads)) {
    inspection.reads.forEach((rawRead, index) => {
      const entry = asJsonObject(rawRead);
      const id = `read:${index}`;
      if (!entry) {
        items.push({
          id,
          kind: "system",
          title: `Проверка #${index + 1}`,
          status: "error",
          fields: [],
          error: { message: "Некорректный формат записи сверки." },
        });
        return;
      }
      const toolName = nonEmptyStr(entry.name);
      const args = asJsonObject(entry.args);
      const errorDetail = extractErrorDetail(entry.error);
      if (errorDetail) {
        const argTarget = nonEmptyStr(
          args?.packageName ?? args?.transport ?? args?.name ?? args?.functionGroup,
        );
        items.push({
          id,
          kind: toolName?.includes("transport") ? "transport" : toolName ? "object" : "system",
          title: toolName ? operationName(toolName) : "Ошибка чтения из SAP / CTS",
          subtitle: argTarget,
          ...(toolName ? { toolName } : {}),
          ...(argTarget ? { targetLabel: argTarget } : {}),
          status: "error",
          summaryText: errorDetail.message,
          fields: [],
          error: errorDetail,
        });
        return;
      }

      if (!toolName) {
        items.push(buildGenericReadItem(id, `Проверка #${index + 1}`, args, entry.result, ctx));
        return;
      }

      const spec = findMatchingSpec(ctx.specs, index, toolName, args);
      const resultObj = asJsonObject(entry.result);
      if (!resultObj) {
        items.push(buildGenericReadItem(id, toolName, args, entry.result, ctx));
        return;
      }

      switch (toolName) {
        case "sap_read_package":
          items.push(buildPackageReadItem(id, args, resultObj, ctx));
          break;
        case "sap_get_transport":
          items.push(buildTransportReadItem(id, args, resultObj, ctx));
          break;
        case "sap_list_transports":
          items.push(buildTransportListItem(id, args, resultObj, ctx));
          break;
        case "sap_object_status":
          items.push(buildObjectStatusItem(id, args, resultObj, spec, ctx));
          break;
        case "sap_read_source":
        case "sap_read_class_part":
          items.push(buildSourceReadItem(id, toolName, args, resultObj, spec, ctx));
          break;
        case "sap_read_ddic":
          items.push(buildDdicReadItem(id, args, resultObj, spec, ctx));
          break;
        case "sap_class_overview":
          items.push(buildClassOverviewItem(id, args, resultObj, spec, ctx));
          break;
        case "sap_read_function_group":
          items.push(buildFunctionGroupItem(id, args, resultObj, spec, ctx));
          break;
        case "sap_read_editor_buffer":
          items.push(buildEditorBufferItem(id, args, resultObj, spec, ctx));
          break;
        case "sap_bridge_status":
          items.push(buildBridgeStatusItem(id, resultObj));
          break;
        default:
          items.push(buildGenericReadItem(id, toolName, args, entry.result, ctx));
          break;
      }
    });
  } else if (inspection.reads !== null && inspection.reads !== undefined) {
    items.push(buildGenericReadItem("read:0", ctx.operationCode, undefined, inspection.reads, ctx));
  }

  let matchCount = 0;
  let mismatchCount = 0;
  let errorCount = 0;
  let mismatchFieldCount = 0;
  for (const item of items) {
    if (item.status === "error") errorCount += 1;
    else if (item.status === "mismatch") mismatchCount += 1;
    else matchCount += 1;
    mismatchFieldCount += item.fields.filter((field) => field.status === "mismatch").length;
  }

  const canResolve = Boolean(inspection.token) && inspection.complete !== false;
  const complete =
    inspection.complete !== undefined
      ? inspection.complete && Boolean(inspection.token) && errorCount === 0
      : canResolve && errorCount === 0;
  const canResumeAfterReconcile = Boolean(
    complete &&
    inspection.token &&
    inspection.canResumeAfterReconcile === true &&
    typeof inspection.resumeFromStepIndex === "number" &&
    Number.isInteger(inspection.resumeFromStepIndex) &&
    inspection.resumeFromStepIndex >= 0,
  );
  const resumeFromStepIndex = canResumeAfterReconcile ? inspection.resumeFromStepIndex : undefined;
  const resumeStepCount =
    canResumeAfterReconcile &&
    typeof inspection.resumeStepCount === "number" &&
    inspection.resumeStepCount > 0
      ? inspection.resumeStepCount
      : canResumeAfterReconcile &&
          resumeFromStepIndex !== undefined &&
          batchSteps.length > resumeFromStepIndex
        ? batchSteps.length - resumeFromStepIndex
        : undefined;
  const status: ReconciliationStatus =
    errorCount > 0 || !canResolve ? "error" : mismatchCount > 0 ? "mismatch" : "match";

  return {
    status,
    complete,
    canResolve,
    ...(inspection.reconciledApplied !== undefined
      ? { reconciledApplied: inspection.reconciledApplied }
      : {}),
    canResumeAfterReconcile,
    ...(resumeFromStepIndex !== undefined ? { resumeFromStepIndex } : {}),
    ...(resumeStepCount !== undefined ? { resumeStepCount } : {}),
    totalItems: items.length,
    matchCount,
    mismatchCount,
    errorCount,
    mismatchFieldCount,
    operationTitle: summaryLabel.title ?? operationName(ctx.operationCode),
    operationCode: ctx.operationCode,
    ...(targetLabel ? { targetLabel } : {}),
    ...(transportLabel ? { transportLabel } : {}),
    ...(batchStepLabel ? { batchStepLabel } : {}),
    ...(planDiagnostic ? { planDiagnostic } : {}),
    items,
    rawJson,
  };
}

export function formatResumeBatchStatus(
  resumeFromStepIndex: number,
  remainingSteps?: number | undefined,
): string {
  const stepNumber = resumeFromStepIndex + 1;
  if (typeof remainingSteps === "number" && remainingSteps > 0) {
    const mod100 = Math.abs(remainingSteps) % 100;
    const mod10 = mod100 % 10;
    const verb = mod100 !== 11 && mod10 === 1 ? "остался" : "осталось";
    return `Подготовлен батч с шага ${stepNumber} (${verb} ${stepCountRu(remainingSteps)})`;
  }
  return `Подготовлен батч с шага ${stepNumber}`;
}

export function reconciliationStatusLabel(status: ReconciliationStatus): string {
  if (status === "match") return "Совпадает";
  if (status === "mismatch") return "Есть расхождения";
  return "Ошибка чтения";
}

export function reconciliationCompactSummary(summary: ReconciliationSummary): string {
  if (summary.totalItems === 0) {
    return summary.canResolve ? "Сверка прочитана" : "Сверка не завершена";
  }
  const parts: string[] = [];
  if (summary.matchCount > 0) parts.push(`совпадает: ${summary.matchCount}`);
  if (summary.mismatchCount > 0) parts.push(`расхождений: ${summary.mismatchCount}`);
  if (summary.errorCount > 0) parts.push(`ошибок чтения: ${summary.errorCount}`);
  return parts.join(" · ");
}
