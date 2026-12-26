import type {
  SapPrStepAction,
  SapPrStepDetail,
  SapPrStepsView,
  SapPrStepView,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { parseSapDiffObjectLabel } from "./sapDiffObjectLabel";

export interface SapPrStepActionMeta {
  readonly glyph: string;
  readonly verb: string;
  readonly tone: "add" | "modify" | "delete" | "activate" | "neutral";
}

export const STEP_ACTION_META: Record<SapPrStepAction, SapPrStepActionMeta> = {
  create: { glyph: "+", verb: "Создать", tone: "add" },
  update: { glyph: "✎", verb: "Изменить", tone: "modify" },
  write: { glyph: "✎", verb: "Записать", tone: "modify" },
  delete: { glyph: "−", verb: "Удалить", tone: "delete" },
  activate: { glyph: "✓", verb: "Активировать", tone: "activate" },
  move: { glyph: "→", verb: "Переместить", tone: "neutral" },
  record: { glyph: "↳", verb: "Зафиксировать", tone: "neutral" },
  revert: { glyph: "↺", verb: "Откатить", tone: "neutral" },
  other: { glyph: "↳", verb: "Выполнить", tone: "neutral" },
};

const OBJECT_TYPE_NOUNS: Readonly<Record<string, string>> = {
  DOMA: "домен",
  DTEL: "элемент данных",
  TABL: "таблицу",
  STRUCTURE: "структуру",
  STRU: "структуру",
  TTYP: "табличный тип",
  CLAS: "класс",
  INTF: "интерфейс",
  PROG: "программу",
  FUGR: "группу функций",
  FUNC: "ФМ",
  DEVC: "пакет",
  MSAG: "класс сообщений",
  SRVD: "сервис",
  DDLS: "CDS-представление",
  SHLP: "средство поиска",
  ENQU: "объект блокировки",
  METH: "метод",
};

const DETAIL_KIND_NOUNS: Readonly<Record<SapPrStepDetail["kind"], string>> = {
  field: "Поле",
  component: "Компонент",
  method: "Метод",
  part: "Часть",
  package: "Пакет",
  visibility: "Видимость",
};

export function getStepActionMeta(
  action: SapPrStepAction | string | undefined,
): SapPrStepActionMeta {
  if (action && action in STEP_ACTION_META) {
    return STEP_ACTION_META[action as SapPrStepAction];
  }
  return STEP_ACTION_META.other;
}

export function formatStepObjectTypeLabel(
  step: Pick<SapPrStepView, "objectType" | "operation">,
): string {
  const raw = (step.objectType ?? "").trim().toUpperCase();
  if (raw === "TABL" && /struct/i.test(step.operation ?? "")) return "STRUCTURE";
  return raw;
}

export function formatStepOperationLabel(step: SapPrStepView): string {
  const meta = getStepActionMeta(step.action);
  if (step.method?.trim()) return `${meta.verb} метод`;
  const typeKey = formatStepObjectTypeLabel(step);
  const noun = OBJECT_TYPE_NOUNS[typeKey];
  if (noun) return `${meta.verb} ${noun}`;
  if (step.component?.trim()) return `${meta.verb} компонент`;
  return meta.verb;
}

export function formatStepTargetLabel(step: SapPrStepView): string {
  const name = step.objectName?.trim();
  const method = step.method?.trim();
  if (name && method) return `${name} → ${method}`;
  if (name) return name;
  if (step.path?.trim()) return step.path.trim();
  return step.operation;
}

export function formatStepDetailItem(detail: SapPrStepDetail): {
  readonly prefix: "+" | "~" | "−" | "";
  readonly label: string;
  readonly tone: "add" | "modify" | "remove" | "neutral";
} {
  const noun = DETAIL_KIND_NOUNS[detail.kind] ?? detail.kind;
  const prefix =
    detail.action === "add"
      ? "+"
      : detail.action === "modify"
        ? "~"
        : detail.action === "remove"
          ? "−"
          : "";
  const tone =
    detail.action === "add"
      ? "add"
      : detail.action === "modify"
        ? "modify"
        : detail.action === "remove"
          ? "remove"
          : "neutral";
  return {
    prefix,
    label: prefix ? `${prefix} ${noun} ${detail.name}` : `${noun} ${detail.name}`,
    tone,
  };
}

export function formatStepDetailsInlineSummary(
  details: readonly SapPrStepDetail[] | undefined,
  maxItems = 3,
): string {
  if (!details?.length) return "";
  const shown = details.slice(0, maxItems).map((d) => formatStepDetailItem(d).label);
  const rest = details.length - shown.length;
  return rest > 0 ? `${shown.join("  ")} +${rest}` : shown.join("  ");
}

export interface SapPrStepFilter {
  readonly query?: string | undefined;
  readonly action?: SapPrStepAction | "all" | undefined;
  readonly objectType?: string | "all" | undefined;
  readonly onlyDeletes?: boolean | undefined;
}

export function filterSapPrSteps(
  steps: readonly SapPrStepView[],
  filter: SapPrStepFilter,
): readonly SapPrStepView[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  const action = filter.action && filter.action !== "all" ? filter.action : null;
  const objectType =
    filter.objectType && filter.objectType !== "all" ? filter.objectType.toUpperCase() : null;
  const onlyDeletes = Boolean(filter.onlyDeletes);

  return steps.filter((s) => {
    if (onlyDeletes && s.action !== "delete") return false;
    if (action && s.action !== action) return false;
    if (objectType && formatStepObjectTypeLabel(s) !== objectType) return false;
    if (!q) return true;
    const hay = [
      formatStepOperationLabel(s),
      s.objectType ?? "",
      s.objectName ?? "",
      s.method ?? "",
      s.component ?? "",
      s.path ?? "",
      s.operation ?? "",
      ...(s.details ?? []).map((d) => `${d.kind} ${d.name}`),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export function findDiffFilePathForStep(
  step: Pick<SapPrStepView, "path" | "objectType" | "objectName">,
  diffPaths: readonly string[],
): string | null {
  if (!diffPaths.length) return null;
  if (step.path?.trim()) {
    const exact = diffPaths.find((p) => p.toLowerCase() === step.path!.trim().toLowerCase());
    if (exact) return exact;
  }
  const objName = step.objectName?.trim().toUpperCase();
  if (!objName) return null;
  const objType = (step.objectType ?? "").trim().toUpperCase();
  let fallback: string | null = null;
  for (const p of diffPaths) {
    const parsed = parseSapDiffObjectLabel(p);
    if (parsed.kind === "sap-object" && parsed.name.toUpperCase() === objName) {
      if (!objType || parsed.objectType.toUpperCase() === objType) return p;
      if (!fallback) fallback = p;
    }
  }
  return fallback;
}

export function extractPlanStepCount(
  pr: Pick<SapPullRequest, "planStepCount"> | null | undefined,
  steps?: SapPrStepsView | null | undefined,
  planStepCountOverride?: number | undefined,
): number {
  if (
    typeof planStepCountOverride === "number" &&
    Number.isFinite(planStepCountOverride) &&
    planStepCountOverride > 0
  ) {
    return Math.trunc(planStepCountOverride);
  }
  if (
    pr &&
    typeof pr.planStepCount === "number" &&
    Number.isFinite(pr.planStepCount) &&
    pr.planStepCount > 0
  ) {
    return Math.trunc(pr.planStepCount);
  }
  return steps?.plan?.length ?? 0;
}
