import { describe, expect, it } from "vite-plus/test";

import { getSapMcpAppMetadata } from "./sapMcpApps";
import {
  extractSapMcpAppSummary,
  formatIntRu,
  normalizeSapMcpAppEnv,
  pluralizeRu,
} from "./sapMcpAppSummary";

describe("sapMcpAppSummary", () => {
  it("formats Russian plurals, thousands separators, and clean DEV/TEST/PRD env labels", () => {
    expect(pluralizeRu(1, "строка", "строки", "строк")).toBe("строка");
    expect(pluralizeRu(2, "строка", "строки", "строк")).toBe("строки");
    expect(pluralizeRu(5, "строка", "строки", "строк")).toBe("строк");
    expect(pluralizeRu(11, "строка", "строки", "строк")).toBe("строк");
    expect(pluralizeRu(21, "строка", "строки", "строк")).toBe("строка");
    expect(pluralizeRu(42, "строка", "строки", "строк")).toBe("строки");

    expect(formatIntRu(42)).toBe("42");
    expect(formatIntRu(14820)).toBe("14\u00A0820");
    expect(formatIntRu(1234567)).toBe("1\u00A0234\u00A0567");

    expect(normalizeSapMcpAppEnv("dev")).toBe("DEV");
    expect(normalizeSapMcpAppEnv("DEV_100")).toBe("DEV");
    expect(normalizeSapMcpAppEnv("development")).toBe("DEV");
    expect(normalizeSapMcpAppEnv("test")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("TEST_200")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("tst")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("staging")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("prod")).toBe("PRD");
    expect(normalizeSapMcpAppEnv("ERP_PRD")).toBe("PRD");
    expect(normalizeSapMcpAppEnv("production")).toBe("PRD");
    expect(normalizeSapMcpAppEnv("unknown-env")).toBeUndefined();
  });

  it("summarizes table-preview in ready and truncated/spilled states", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/table-preview",
      server: "sap-ade",
    });

    const ready = extractSapMcpAppSummary({
      meta,
      toolInput: { table: "zt_wm_pick", targetEnv: "DEV" },
      toolResult: {
        content: [],
        structuredContent: {
          name: "ZT_WM_PICK",
          rows: Array.from({ length: 42 }, (_, idx) => ({ id: idx })),
        },
      },
    });
    expect(ready).toEqual({
      title: "Таблица ZT_WM_PICK",
      subtitle: "42 строки",
      env: "DEV",
      showEnvBadge: true,
      tone: "neutral",
      status: { kind: "ready", label: "Готово" },
    });

    const truncated = extractSapMcpAppSummary({
      meta,
      toolInput: { table: "mara" },
      toolResult: {
        content: [],
        structuredContent: {
          name: "MARA",
          env: "DEV",
          shownRows: 200,
          totalRows: 14820,
          truncated: true,
        },
      },
    });
    expect(truncated).toEqual({
      title: "Таблица MARA (выборка)",
      subtitle: "200 из 14\u00A0820",
      env: "DEV",
      showEnvBadge: true,
      tone: "warning",
      status: { kind: "warning", label: "Обрезано" },
    });
  });

  it("summarizes data-explorer with JSON text fallback and loading state", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/data-explorer",
      server: "sap-ade",
    });

    const fromTextBlock = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              table: "MARA",
              env: "TEST",
              sampleRows: [{ MATNR: "1" }, { MATNR: "2" }],
              rowCount: 14820,
              truncated: true,
            }),
          },
        ],
      },
    });
    expect(fromTextBlock.title).toBe("Таблица MARA (выборка)");
    expect(fromTextBlock.subtitle).toBe("2 из 14\u00A0820");
    expect(fromTextBlock.env).toBe("TEST");
    expect(fromTextBlock.tone).toBe("warning");
    expect(fromTextBlock.status).toEqual({ kind: "warning", label: "Обрезано" });

    const loading = extractSapMcpAppSummary({
      meta,
      toolInput: { title: "Сверка данных с TEST", targetEnv: "TEST" },
      isLoading: true,
    });
    expect(loading).toEqual({
      title: "Сверка данных с TEST",
      subtitle: undefined,
      env: "TEST",
      showEnvBadge: true,
      tone: "loading",
      status: { kind: "loading", label: "Загрузка..." },
    });
  });

  it("summarizes transport-status with STMS chain (no RC digits in labels, RC in tooltip) and hides duplicate env badge", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/transport-status",
      server: "sap-ade",
    });

    const withStms = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: {
          transport: "DEVK904812",
          env: "DEV",
          result: { objectCount: 3 },
          stms: {
            systems: [
              { role: "DEV", maxRc: 0, status: "ok" },
              { role: "TEST", maxRc: 4, status: "warning" },
              { role: "PRD", maxRc: null, status: "pending" },
            ],
          },
        },
      },
    });
    expect(withStms.title).toBe("Транспорт DEVK904812");
    expect(withStms.subtitle).toBe("3 объекта");
    expect(withStms.showEnvBadge).toBe(false);
    expect(withStms.tone).toBe("neutral");
    expect(withStms.status.kind).toBe("stms");
    if (withStms.status.kind === "stms") {
      expect(withStms.status.stages.map((s) => s.env)).toEqual(["DEV", "TEST", "PRD"]);
      expect(withStms.status.stages.map((s) => s.status)).toEqual(["ok", "warning", "pending"]);
      expect(withStms.status.stages[0]?.tooltip).toContain("RC 0");
      expect(withStms.status.stages[1]?.tooltip).toContain("RC 4");
      expect(withStms.status.stages[2]?.tooltip).toContain("Ожидает импорта");
    }

    const withoutStms = extractSapMcpAppSummary({
      meta,
      toolInput: { transport: "DEVK900100" },
      fallbackEnv: "DEV",
    });
    expect(withoutStms.title).toBe("Транспорт DEVK900100");
    expect(withoutStms.showEnvBadge).toBe(true);
    expect(withoutStms.env).toBe("DEV");
    expect(withoutStms.status).toEqual({ kind: "ready", label: "Готово" });

    const batch = extractSapMcpAppSummary({
      meta,
      toolInput: { transportRequests: ["DEVK900100", "DEVK900101", "DEVK900102"] },
      toolResult: {
        content: [],
        structuredContent: {
          transports: [
            { trkorr: "DEVK900100", description: "One" },
            { trkorr: "DEVK900101", description: "Two" },
            { trkorr: "DEVK900102", description: "Three" },
          ],
        },
      },
    });
    expect(batch.title).toBe("Транспорты (3)");
    expect(batch.subtitle).toBe("3 запроса");
    expect(batch.showEnvBadge).toBe(false);
    expect(batch.status).toEqual({ kind: "ready", label: "Готово" });
    if (withStms.status.kind === "stms") {
      expect(withStms.status.stages[0]?.tooltip).not.toContain("·");
    }
  });

  it("summarizes benchmark speedup and plain timing", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/benchmark",
      server: "sap-ade",
    });

    const faster = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: {
          env: "DEV",
          winner: "v2",
          variants: [
            { name: "v1", p50Ms: 100 },
            { name: "v2", p50Ms: 38 },
          ],
        },
      },
    });
    expect(faster).toEqual({
      title: "Бенчмарк SQL-запроса",
      subtitle: "38 мс, -62%",
      env: "DEV",
      showEnvBadge: true,
      tone: "neutral",
      status: { kind: "faster", label: "Быстрее" },
    });

    const single = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: {
          variants: [{ name: "v1", p50Ms: 45 }],
        },
      },
    });
    expect(single.subtitle).toBe("45 мс");
    expect(single.status).toEqual({ kind: "ready", label: "Готово" });
  });

  it("summarizes atc-report across P1 error, P2 warning, and clean pass", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/atc-report",
      server: "sap-ade",
    });

    const withP1 = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: { env: "DEV", summary: { p1: 2, p2: 1, p3: 0 } },
      },
    });
    expect(withP1).toEqual({
      title: "Отчёт ATC Gate",
      env: "DEV",
      showEnvBadge: true,
      tone: "error",
      status: { kind: "error", label: "2 ошибки P1, 1 P2" },
    });

    const withP2Only = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: { env: "DEV", summary: { p1: 0, p2: 3, p3: 4 } },
      },
    });
    expect(withP2Only.tone).toBe("warning");
    expect(withP2Only.status).toEqual({ kind: "warning", label: "3 предупреждения P2" });

    const clean = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: { env: "DEV", summary: { p1: 0, p2: 0, p3: 0 } },
      },
    });
    expect(clean.tone).toBe("neutral");
    expect(clean.status).toEqual({ kind: "ready", label: "Готово" });

    // Error (P1) takes precedence over warning (truncated).
    const truncatedWithP1 = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: { env: "DEV", truncated: true, summary: { p1: 1, p2: 0, p3: 0 } },
      },
    });
    expect(truncatedWithP1.tone).toBe("error");
    expect(truncatedWithP1.status).toEqual({ kind: "error", label: "1 ошибка P1" });
  });

  it("summarizes publish-batch with aggregate count only and never exposes ABAP object names", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/publish-batch",
      server: "sap-ade",
    });

    const confirmed = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: {
          env: "DEV",
          transport: "DEVK904812",
          state: "confirmed",
          steps: [
            { objectType: "CLAS", objectName: "ZCL_WM_PICKING_ORDER" },
            { objectType: "TABL", objectName: "ZT_WM_PICK" },
            { objectType: "PROG", objectName: "Z_WM_PICK_REPORT" },
          ],
        },
      },
    });
    expect(confirmed.title).toBe("Пакет публикации DEVK904812");
    expect(confirmed.subtitle).toBe("3 объекта");
    expect(confirmed.title).not.toContain("ZCL_WM_PICKING_ORDER");
    expect(confirmed.title).not.toContain("CLAS");
    expect(confirmed.status).toEqual({ kind: "ready", label: "Готово" });

    const failed = extractSapMcpAppSummary({
      meta,
      toolResult: {
        content: [],
        structuredContent: { state: "failed", steps: [{ objectName: "ZCL_WM_PICKING_ORDER" }] },
      },
    });
    expect(failed.tone).toBe("error");
    expect(failed.status).toEqual({ kind: "error", label: "Ошибка" });
  });

  it("handles generic apps, asset errors, and missing env without empty badges", () => {
    const meta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/custom-widget",
      server: "sap-ade",
    });

    const assetError = extractSapMcpAppSummary({
      meta,
      isAssetError: true,
    });
    expect(assetError).toEqual({
      title: "sap-ade",
      env: undefined,
      showEnvBadge: false,
      tone: "error",
      status: { kind: "error", label: "Ошибка" },
    });
  });

  it("summarizes the 4 v1.5.0 native MCP Apps and silently normalizes QAS to TEST", () => {
    expect(normalizeSapMcpAppEnv("QAS")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("QA1")).toBe("TEST");
    expect(normalizeSapMcpAppEnv("DEV_DATA")).toBe("DEV_DATA");
    expect(normalizeSapMcpAppEnv("DEV-D")).toBe("DEV_DATA");
    expect(normalizeSapMcpAppEnv("DEV_100")).toBe("DEV");

    const devDataTable = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/table-preview", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: { table: "MARA", env: "DEV_DATA", totalRows: 12, rows: [{}, {}] },
      },
    });
    expect(devDataTable.env).toBe("DEV_DATA");
    expect(devDataTable.showEnvBadge).toBe(true);

    const stmsWithDevData = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({
        resourceUri: "ui://sap-ade/transport-status",
        server: "sap-ade",
      }),
      toolResult: {
        content: [],
        structuredContent: {
          trkorr: "DEVK900100",
          systems: [
            { env: "DEV", rc: 0 },
            { env: "DEV_DATA", rc: 0 },
            { env: "TEST", rc: 0 },
            { env: "PRD", state: "pending" },
          ],
        },
      },
    });
    expect(stmsWithDevData.status.kind).toBe("stms");
    if (stmsWithDevData.status.kind === "stms") {
      expect(stmsWithDevData.status.stages.map((stage) => stage.env)).toEqual([
        "DEV",
        "TEST",
        "PRD",
      ]);
    }

    const whereUsed = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/where-used", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: { objectName: "ZCL_ORDER_VALIDATOR", env: "DEV", hitCount: 5 },
      },
    });
    expect(whereUsed.title).toBe("Где используется ZCL_ORDER_VALIDATOR");
    expect(whereUsed.subtitle).toBe("5 использований");
    expect(whereUsed.env).toBe("DEV");

    const enhancements = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/enhancements", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: {
          spotName: "ES_ORDER_PROCESSING",
          env: "QAS",
          badis: [{ name: "BADI_ORDER_VALIDATE" }, { name: "BADI_ORDER_POST_SAVE" }],
        },
      },
    });
    expect(enhancements.title).toBe("Точки расширения и BAdI ES_ORDER_PROCESSING");
    expect(enhancements.subtitle).toBe("2 BAdI");
    expect(enhancements.env).toBe("TEST");

    const versions = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({
        resourceUri: "ui://sap-ade/version-timeline",
        server: "sap-ade",
      }),
      toolResult: {
        content: [],
        structuredContent: {
          objectName: "ZCL_ORDER_VALIDATOR",
          env: "DEV",
          versions: [{ version: 4 }, { version: 3 }, { version: 2 }, { version: 1 }],
        },
      },
    });
    expect(versions.title).toBe("История версий ZCL_ORDER_VALIDATOR");
    expect(versions.subtitle).toBe("4 версии");

    const locked = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/locks-queue", server: "sap-ade" }),
      toolResult: {
        content: [],
        structuredContent: {
          objectName: "ZCL_ORDER_VALIDATOR",
          env: "DEV",
          locks: { locked: true },
          transports: [{ trkorr: "DEVK904182" }],
        },
      },
    });
    expect(locked.tone).toBe("warning");
    expect(locked.status).toEqual({ kind: "warning", label: "Заблокирован" });
    expect(locked.subtitle).toBe("1 запрос");
  });

  it("handles takt-core!193 real formats: moments[], occupancy.entries/transports, single trkorr, _meta.ui.env, sap_operation_read unwrap, and mixed enhancements", () => {
    const historyMeta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/version-timeline",
      server: "sap-ade",
    });
    const historySummary = extractSapMcpAppSummary({
      meta: historyMeta,
      toolInput: {
        name: "sap_list_object_history",
        targetEnv: "TEST",
        arguments: { type: "CLASS", name: "ZCL_HIST" },
      },
      toolResult: {
        content: [],
        _meta: { ui: { resourceUri: "ui://sap-ade/version-timeline", env: "PRD" } },
        structuredContent: {
          env: "DEV",
          versions: [],
          moments: [
            { at: "20261222100000", trkorr: "DEVK900302" },
            { at: "20261220100000", trkorr: "DEVK900301" },
          ],
        },
      } as never,
    });
    expect(historySummary.title).toBe("История версий ZCL_HIST");
    expect(historySummary.subtitle).toBe("2 момента");
    expect(historySummary.env).toBe("PRD");

    const locksMeta = getSapMcpAppMetadata({
      resourceUri: "ui://sap-ade/locks-queue",
      server: "sap-ade",
    });
    const locksByEntries = extractSapMcpAppSummary({
      meta: locksMeta,
      toolInput: {
        name: "sap_object_status",
        targetEnv: "TEST",
        arguments: { type: "CLASS", name: "ZCL_LOCKED" },
      },
      toolResult: {
        content: [],
        structuredContent: {
          locks: { name: "ZCL_LOCKED", locked: true },
          occupancy: {
            entries: [{ trkorr: "DEVK900111" }, { trkorr: "DEVK900112" }],
          },
        },
      },
    });
    expect(locksByEntries.title).toBe("Блокировки и очередь ZCL_LOCKED");
    expect(locksByEntries.subtitle).toBe("2 запроса");
    expect(locksByEntries.env).toBe("TEST");
    expect(locksByEntries.title).not.toContain("SAP_OBJECT_STATUS");

    const locksByTransports = extractSapMcpAppSummary({
      meta: locksMeta,
      toolInput: { name: "sap_object_status", targetEnv: "TEST" },
      toolResult: {
        content: [],
        structuredContent: {
          occupancy: {
            entries: [],
            transports: [{ trkorr: "DEVK900222", modifiable: false }],
          },
        },
      },
    });
    expect(locksByTransports.title).toBe("Блокировки и очередь");
    expect(locksByTransports.subtitle).toBe("1 запрос");
    expect(locksByTransports.env).toBe("TEST");

    const singleTransport = extractSapMcpAppSummary({
      meta: locksMeta,
      toolResult: {
        content: [],
        structuredContent: {
          trkorr: "DEVK900999",
          modifiable: false,
        },
      },
    });
    expect(singleTransport.title).toBe("Блокировки и очередь DEVK900999");
    expect(singleTransport.subtitle).toBe("1 запрос");

    const enhSummary = extractSapMcpAppSummary({
      meta: getSapMcpAppMetadata({ resourceUri: "ui://sap-ade/enhancements", server: "sap-ade" }),
      toolInput: {
        name: "sap_read_enhancement_implementation",
        targetEnv: "TEST",
        arguments: { enhancementName: "ZENH_MIXED" },
      },
      toolResult: {
        content: [],
        structuredContent: {
          badis: [],
          hooks: [{ name: "ZHOOK_1", active: true }],
          spots: [
            {
              name: "ZES_EXTRA",
              badis: [
                { name: "ZBADI_EXTRA", implementations: [{ name: "ZIMPL_E", active: true }] },
              ],
            },
          ],
        },
      },
    });
    expect(enhSummary.title).toBe("Точки расширения и BAdI ZENH_MIXED");
    expect(enhSummary.subtitle).toBe("2 BAdI");
    expect(enhSummary.env).toBe("TEST");
  });
});
