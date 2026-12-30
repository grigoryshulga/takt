/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE MCP App header summaries are domain copy outside T3Code's English i18n catalog */
import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";

import { getDatagenScenarioTitle } from "./datagenScenarioTitles";
import {
  extractSapToolResultMetaEnv,
  parseSapAppResult,
  type SapMcpAppMetadata,
} from "./sapMcpApps";
import { standIdToSapTargetEnv } from "./sapLinks";

export type SapMcpAppEnv = "DEV" | "DEV_DATA" | "TEST" | "PRD";
export type SapMcpAppStmsEnv = "DEV" | "TEST" | "PRD";
export type SapMcpAppHeaderTone = "neutral" | "error" | "warning" | "loading";
export type SapMcpAppStmsStageStatus = "ok" | "warning" | "error" | "pending";

export interface SapMcpAppStmsStageSummary {
  readonly env: SapMcpAppStmsEnv;
  readonly status: SapMcpAppStmsStageStatus;
  readonly tooltip: string;
}

export type SapMcpAppStatusBadge =
  | { readonly kind: "ready"; readonly label: string }
  | { readonly kind: "faster"; readonly label: string }
  | { readonly kind: "error"; readonly label: string }
  | { readonly kind: "warning"; readonly label: string }
  | { readonly kind: "loading"; readonly label: string }
  | { readonly kind: "stms"; readonly stages: ReadonlyArray<SapMcpAppStmsStageSummary> };

export interface SapMcpAppSummary {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly env?: SapMcpAppEnv | undefined;
  readonly showEnvBadge: boolean;
  readonly tone: SapMcpAppHeaderTone;
  readonly status: SapMcpAppStatusBadge;
}

export interface ExtractSapMcpAppSummaryInput {
  readonly meta: SapMcpAppMetadata;
  readonly toolInput?: unknown;
  readonly toolResult?: McpAppCallToolResult | undefined;
  readonly isLoading?: boolean | undefined;
  readonly fallbackEnv?: SapMcpAppEnv | undefined;
}

export function pluralizeRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export function formatIntRu(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? "-" : "";
  const grouped = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
  return `${sign}${grouped}`;
}

export function normalizeSapMcpAppEnv(raw: unknown): SapMcpAppEnv | undefined {
  if (typeof raw !== "string") return undefined;
  const tokens = raw
    .trim()
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  if (tokens.length === 0) return undefined;
  if (
    tokens.includes("DEVDATA") ||
    (tokens.includes("DEV") && (tokens.includes("DATA") || tokens.includes("D")))
  ) {
    return "DEV_DATA";
  }
  if (tokens.some((t) => t === "PRD" || t === "PROD" || t === "PRODUCTION")) return "PRD";
  if (tokens.some((t) => t === "TEST" || t === "QAS" || t === "QA" || t === "TST")) return "TEST";
  if (tokens.includes("DEV")) return "DEV";
  return undefined;
}

export function extractSapMcpAppSummary(input: ExtractSapMcpAppSummaryInput): SapMcpAppSummary {
  const { meta, toolInput, toolResult, isLoading = false, fallbackEnv } = input;
  const env = normalizeSapMcpAppEnv(extractSapToolResultMetaEnv(toolResult)) ?? fallbackEnv;
  const base = { title: meta.title, env, showEnvBadge: env !== undefined };

  if (isLoading) {
    return { ...base, tone: "loading", status: { kind: "loading", label: "Загрузка…" } };
  }
  if (toolResult?.isError === true) {
    return { ...base, tone: "error", status: { kind: "error", label: "Ошибка" } };
  }

  const parsed = parseSapAppResult(meta.kind, toolResult, toolInput);
  if (!parsed) {
    return { ...base, tone: "neutral", status: { kind: "ready", label: "Готово" } };
  }

  const resolveDatagenEnv = (standId?: string): SapMcpAppEnv | undefined => {
    const mapped = standIdToSapTargetEnv(standId);
    if (mapped === "DEV_DATA" || mapped === "TEST") return mapped;
    return standId ? undefined : env;
  };

  switch (parsed.kind) {
    case "table-preview": {
      const p = parsed.payload;
      const count = formatIntRu(p.totalCount ?? p.rows.length);
      return {
        ...base,
        title: p.tableName,
        subtitle: p.description,
        tone: p.truncated ? "warning" : "neutral",
        status: p.truncated
          ? { kind: "warning", label: `${count}+ строк` }
          : {
              kind: "ready",
              label: `${count} ${pluralizeRu(p.rows.length, "строка", "строки", "строк")}`,
            },
      };
    }
    case "data-explorer": {
      const m = parsed.payload.initialMeta;
      return {
        ...base,
        title: m.title ?? m.tableName,
        tone: m.truncated ? "warning" : "neutral",
        status: { kind: "ready", label: `${formatIntRu(m.rowCount)} строк` },
      };
    }
    case "atc-report": {
      const s = parsed.payload.result.summary;
      const tone: SapMcpAppHeaderTone = s.p1 > 0 ? "error" : s.p2 > 0 ? "warning" : "neutral";
      const label = s.total === 0 ? "0 замечаний" : `P1: ${s.p1}, P2: ${s.p2}, P3: ${s.p3}`;
      return {
        ...base,
        subtitle: parsed.payload.targetLabel,
        tone,
        status:
          tone === "error"
            ? { kind: "error", label }
            : tone === "warning"
              ? { kind: "warning", label }
              : { kind: "ready", label },
      };
    }
    case "benchmark": {
      const best = parsed.payload.variants.reduce((a, b) => (b.p50Ms < a.p50Ms ? b : a));
      const speedup = parsed.payload.variants.find((v) => v.speedup && v.speedup > 1)?.speedup;
      return {
        ...base,
        subtitle: parsed.payload.tableName ?? parsed.payload.title,
        tone: "neutral",
        status: speedup
          ? { kind: "faster", label: `${speedup.toFixed(1)}× быстрее` }
          : { kind: "ready", label: `p50 ${best.p50Ms.toFixed(1)} мс` },
      };
    }
    case "transport-status": {
      const first = parsed.payload.items[0];
      return {
        ...base,
        title: first
          ? parsed.payload.items.length === 1
            ? first.trkorr
            : `Переносы (${parsed.payload.items.length})`
          : meta.title,
        subtitle: parsed.payload.items.length === 1 ? first?.description : undefined,
        tone: "neutral",
        status:
          first && first.stages.length > 0
            ? { kind: "stms", stages: first.stages }
            : { kind: "ready", label: `${parsed.payload.items.length} перен.` },
      };
    }
    case "abap-unit": {
      const p = parsed.payload;
      return {
        ...base,
        subtitle: p.objectName,
        tone: p.failed > 0 ? "error" : "neutral",
        status:
          p.failed > 0
            ? { kind: "error", label: `${p.failed} упало` }
            : { kind: "ready", label: `${p.passed} пройдено` },
      };
    }
    case "st22-dump": {
      const p = parsed.payload;
      return {
        ...base,
        tone: p.total > 0 ? "error" : "neutral",
        status:
          p.total > 0
            ? {
                kind: "error",
                label: `${p.total} ${pluralizeRu(p.total, "дамп", "дампа", "дампов")}`,
              }
            : { kind: "ready", label: "0 дампов" },
      };
    }
    case "where-used":
      return {
        ...base,
        subtitle: parsed.payload.targetName,
        tone: "neutral",
        status: { kind: "ready", label: `${formatIntRu(parsed.payload.total)} вхожд.` },
      };
    case "enhancements":
      return {
        ...base,
        subtitle: parsed.payload.targetName,
        tone: "neutral",
        status: { kind: "ready", label: `${formatIntRu(parsed.payload.total)} реализ.` },
      };
    case "version-timeline":
      return {
        ...base,
        subtitle: parsed.payload.objectName,
        tone: "neutral",
        status: { kind: "ready", label: `${parsed.payload.versions.length} верс.` },
      };
    case "locks-queue":
      return {
        ...base,
        tone: "neutral",
        status: { kind: "ready", label: `${parsed.payload.items.length} записей` },
      };
    case "code-exec": {
      const p = parsed.payload;
      const tone: SapMcpAppHeaderTone =
        p.status === "error" ? "error" : p.commit ? "warning" : "neutral";
      const label =
        p.status === "executed"
          ? "Выполнено"
          : p.status === "dismissed"
            ? "Отклонено"
            : p.commit
              ? "DB COMMIT"
              : "ROLLBACK-only";
      return {
        ...base,
        subtitle: p.functionName ?? p.objectName,
        tone,
        status:
          tone === "error"
            ? { kind: "error", label: "Ошибка" }
            : p.commit
              ? { kind: "warning", label }
              : { kind: "ready", label },
      };
    }
    case "datagen-run": {
      const p = parsed.payload;
      const dgEnv = resolveDatagenEnv(p.standId);
      const tone: SapMcpAppHeaderTone =
        p.status === "failed" ? "error" : p.status === "running" ? "loading" : "neutral";
      return {
        ...base,
        env: dgEnv,
        showEnvBadge: dgEnv !== undefined,
        title:
          p.scenarioTitle ??
          (p.scenarioId ? getDatagenScenarioTitle(p.scenarioId) : undefined) ??
          p.scenarioId ??
          meta.title,
        subtitle: p.standId,
        tone,
        status:
          p.status === "failed"
            ? { kind: "error", label: "Ошибка" }
            : p.status === "running"
              ? { kind: "loading", label: "Выполняется" }
              : p.status === "succeeded"
                ? { kind: "faster", label: "Успешно" }
                : { kind: "ready", label: "Готово" },
      };
    }
    case "datagen-inspect": {
      const p = parsed.payload;
      const dgEnv = resolveDatagenEnv(p.standId);
      const blockersCount = p.blockers.length;
      const docsCount = p.documents.length;
      return {
        ...base,
        env: dgEnv,
        showEnvBadge: dgEnv !== undefined,
        title: p.target ? `${p.target.type} ${p.target.number}` : meta.title,
        subtitle: p.standId,
        tone: blockersCount > 0 ? "error" : "neutral",
        status:
          blockersCount > 0
            ? {
                kind: "error",
                label: `${formatIntRu(blockersCount)} ${pluralizeRu(blockersCount, "блокер", "блокера", "блокеров")}`,
              }
            : {
                kind: "ready",
                label: `${formatIntRu(docsCount)} ${pluralizeRu(docsCount, "документ", "документа", "документов")}`,
              },
      };
    }
    case "datagen-cleanup": {
      const p = parsed.payload;
      const dgEnv = resolveDatagenEnv(p.standId);
      const tone: SapMcpAppHeaderTone =
        p.summary.failed > 0 || p.status === "failed"
          ? "error"
          : p.dryRun || p.status === "partial"
            ? "warning"
            : "neutral";
      return {
        ...base,
        env: dgEnv,
        showEnvBadge: dgEnv !== undefined,
        title: p.dryRun ? "План очистки Datagen" : "Очистка Datagen",
        subtitle: p.standId,
        tone,
        status: p.dryRun
          ? { kind: "warning", label: "План" }
          : p.summary.failed > 0 || p.status === "failed"
            ? {
                kind: "error",
                label: `${formatIntRu(p.summary.failed)} ${pluralizeRu(p.summary.failed, "ошибка", "ошибки", "ошибок")}`,
              }
            : p.status === "partial"
              ? { kind: "warning", label: "Частично" }
              : { kind: "faster", label: `Очищено ${formatIntRu(p.summary.cleaned)}` },
      };
    }
    case "datagen-catalog": {
      const p = parsed.payload;
      if (p.mode === "stands") {
        const enabled = p.stands.filter((s) => s.enabled).length;
        return {
          ...base,
          showEnvBadge: false,
          title: "Стенды Datagen",
          tone: "neutral",
          status: { kind: "ready", label: `${enabled} из ${p.stands.length}` },
        };
      }
      const dgEnv = resolveDatagenEnv(p.standId);
      const enabledFlags = p.flags.filter((f) => f.enabled).length;
      return {
        ...base,
        env: dgEnv,
        showEnvBadge: dgEnv !== undefined,
        title: "Каталог стенда",
        subtitle: p.standId,
        tone: "neutral",
        status: {
          kind: "ready",
          label:
            p.operations.length > 0
              ? `${formatIntRu(p.operations.length)} ${pluralizeRu(p.operations.length, "операция", "операции", "операций")}`
              : p.flags.length > 0
                ? `${formatIntRu(enabledFlags)}/${formatIntRu(p.flags.length)} флагов`
                : "0 операций",
        },
      };
    }
    case "datagen-scenarios": {
      const p = parsed.payload;
      const dgEnv = resolveDatagenEnv(p.standId);
      if (p.mode === "scenarios") {
        return {
          ...base,
          env: dgEnv,
          showEnvBadge: dgEnv !== undefined,
          title: "Сценарии Datagen",
          subtitle: p.standId,
          tone: "neutral",
          status: {
            kind: "ready",
            label: `${formatIntRu(p.scenarios.length)} ${pluralizeRu(p.scenarios.length, "сценарий", "сценария", "сценариев")}`,
          },
        };
      }
      return {
        ...base,
        env: dgEnv,
        showEnvBadge: dgEnv !== undefined,
        title: "Подбор данных",
        subtitle: p.standId,
        tone: "neutral",
        status: {
          kind: "ready",
          label: `${formatIntRu(p.items.length)} ${pluralizeRu(p.items.length, "запись", "записи", "записей")}`,
        },
      };
    }
    default:
      return { ...base, tone: "neutral", status: { kind: "ready", label: "Готово" } };
  }
}
