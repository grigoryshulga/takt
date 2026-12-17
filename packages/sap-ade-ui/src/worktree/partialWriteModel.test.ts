import { describe, expect, it } from "vite-plus/test";
import type { Plan, RecoveryReview, Workspace } from "../core/models";
import type { SapPublicationHistoryEntry } from "../core/sapRpcTypes";
import { parseDiffPayload } from "../diff/useDiffProvenance";
import {
  buildRecoveryDiffPayload,
  classifyFallbackPlanOutcome,
  isCancelledEntry,
  isPartialWriteEntry,
  pluralizeChangedFilesRu,
  resolvePartialWriteStepRows,
  resolveReconcileRemainingCount,
  resolveReconcileSummaryText,
} from "./partialWriteModel";
import { buildFallbackPublicationsHistory } from "./PublicationsHistorySection";
import { countConfirmedEntries } from "./publicationsSummaryModel";

const WORKSPACE: Workspace = {
  workspaceId: "ws-partial-write",
  profile: { id: "p-dev", label: "DEV", system: "DEV", client: "100" },
  transports: ["DEVK900184"],
};

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: "plan-1",
    kind: "batch",
    name: "sap_publish_batch",
    state: "confirmed",
    preview: { title: "Обновить расчёт скидки в заказах" },
    createdAt: "2026-12-17T10:00:00.000Z",
    ...overrides,
  };
}

function makePartialEntry(
  overrides: Partial<SapPublicationHistoryEntry> = {},
): SapPublicationHistoryEntry {
  return {
    id: "plan-pw-1",
    kind: "batch",
    status: "partial_write_possible",
    timestamp: "2026-12-17T10:00:00.000Z",
    title: "Обновить расчёт скидки в заказах",
    description: "",
    operation: "sap_publish_batch",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_DISCOUNT",
    method: null,
    blocks: [],
    transport: "DEVK900184",
    task: "DEVK900185",
    localPath: "src/zcl_order_discount.clas.abap",
    diffPlanId: "plan-pw-1",
    diffAvailable: false,
    diffStats: null,
    errorMessage: "Отменено на этапе записи. Нужна сверка с SAP и CTS.",
    mutationMayHaveOccurred: true,
    canReconcile: true,
    remainingStepCount: 2,
    uncertainStepIndex: 1,
    steps: [
      {
        index: 0,
        operation: "sap_create_transport",
        title: "Создание запроса",
        objectType: null,
        objectName: null,
        method: null,
        blocks: [],
        status: "published",
        transport: "DEVK900184",
        task: null,
        localPath: null,
        diffStats: null,
        errorMessage: null,
      },
      {
        index: 1,
        operation: "sap_write_source",
        title: "Запись изменений в DEV",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_DISCOUNT",
        method: null,
        blocks: [],
        status: "unknown",
        transport: "DEVK900184",
        task: "DEVK900185",
        localPath: "src/zcl_order_discount.clas.abap",
        diffStats: null,
        errorMessage: "Отменено во время записи",
      },
      {
        index: 2,
        operation: "sap_activate",
        title: "Активация и проверка",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_DISCOUNT",
        method: null,
        blocks: [],
        status: "unattempted",
        transport: "DEVK900184",
        task: "DEVK900185",
        localPath: null,
        diffStats: null,
        errorMessage: null,
      },
    ],
    ...overrides,
  };
}

describe("partialWriteModel", () => {
  it("detects partial_write_possible and cancelled entries accurately", () => {
    expect(isPartialWriteEntry({ status: "partial_write_possible" })).toBe(true);
    expect(isPartialWriteEntry({ status: "error", mutationMayHaveOccurred: true })).toBe(true);
    expect(isPartialWriteEntry({ status: "published", mutationMayHaveOccurred: true })).toBe(false);
    expect(isPartialWriteEntry({ status: "cancelled", mutationMayHaveOccurred: false })).toBe(
      false,
    );
    expect(isCancelledEntry({ status: "cancelled" })).toBe(true);
    expect(isCancelledEntry({ status: "rejected" })).toBe(false);
  });

  it("classifies fallback plans with full parity to analyzePlanOutcome", () => {
    const confirmed = classifyFallbackPlanOutcome(makePlan({ state: "confirmed" }));
    expect(confirmed?.status).toBe("published");

    const cancelledDuringWrite = classifyFallbackPlanOutcome(
      makePlan({
        id: "pw-cancel",
        state: "unknown",
        uncertainStepIndex: 1,
        createdTransport: "DEVK900184",
        error: { code: "CANCELLED", phase: "write", mutationMayHaveOccurred: true },
        steps: [
          {
            index: 0,
            name: "sap_create_transport",
            state: "confirmed",
            target: null,
            transport: null,
            resolvedTransport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
          },
          {
            index: 1,
            name: "sap_write_source",
            state: "unknown",
            target: { type: "CLAS", name: "ZCL_ORDER_DISCOUNT" },
            transport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
          },
          {
            index: 2,
            name: "sap_activate",
            state: "unattempted",
            target: { type: "CLAS", name: "ZCL_ORDER_DISCOUNT" },
            transport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
          },
        ],
      }),
    );
    expect(cancelledDuringWrite).toMatchObject({
      status: "partial_write_possible",
      mutationMayHaveOccurred: true,
      canReconcile: true,
      remainingStepCount: 2,
      uncertainStepIndex: 1,
      cancelPhase: "write",
      errorCode: "CANCELLED",
      errorMessage: "Отменено на этапе записи. Нужна сверка с SAP и CTS.",
    });

    const dismissedUnknown = classifyFallbackPlanOutcome(
      makePlan({
        id: "pw-dismissed",
        state: "dismissed",
        dismissedUnknown: true,
        error: { code: "TIMEOUT" },
      }),
    );
    expect(dismissedUnknown).toMatchObject({
      status: "partial_write_possible",
      mutationMayHaveOccurred: true,
      canReconcile: true,
      dismissedUnknown: true,
      errorMessage: "Возможна частичная запись в SAP. Нужна сверка с SAP и CTS.",
    });

    const cleanCancel = classifyFallbackPlanOutcome(
      makePlan({
        id: "clean-cancel",
        state: "failed_preflight",
        error: { code: "CANCELLED", phase: "preflight", mutationMayHaveOccurred: false },
        steps: [
          {
            index: 0,
            name: "sap_write_source",
            state: "failed_preflight",
            target: { type: "CLAS", name: "ZCL_CHECK" },
            transport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
            error: { code: "CANCELLED", mutationMayHaveOccurred: false },
          },
        ],
      }),
    );
    expect(cleanCancel).toMatchObject({
      status: "cancelled",
      mutationMayHaveOccurred: false,
      canReconcile: false,
      errorCode: "CANCELLED",
    });

    const cancelAfterTransportStep = classifyFallbackPlanOutcome(
      makePlan({
        id: "cancel-after-tr",
        state: "partial_stopped",
        failedStepIndex: 1,
        error: { code: "CANCELLED", phase: "preflight", mutationMayHaveOccurred: false },
        steps: [
          {
            index: 0,
            name: "sap_create_transport",
            state: "confirmed",
            target: null,
            transport: null,
            resolvedTransport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
          },
          {
            index: 1,
            name: "sap_write_source",
            state: "failed_preflight",
            target: { type: "CLAS", name: "ZCL_CHECK" },
            transport: "DEVK900184",
            syntaxMode: "verified_at_preflight",
          },
        ],
      }),
    );
    expect(cancelAfterTransportStep?.status).toBe("error");

    const cleanDismissed = classifyFallbackPlanOutcome(
      makePlan({ id: "clean-dismissed", state: "dismissed" }),
    );
    expect(cleanDismissed?.status).toBe("rejected");

    const history = buildFallbackPublicationsHistory(WORKSPACE.workspaceId, WORKSPACE, [
      makePlan({ id: "p-ok", state: "confirmed" }),
      makePlan({
        id: "p-pw",
        state: "unknown",
        error: { code: "CANCELLED", mutationMayHaveOccurred: true },
      }),
      makePlan({
        id: "p-cancel",
        state: "failed_preflight",
        error: { code: "CANCELLED", mutationMayHaveOccurred: false },
      }),
      makePlan({ id: "p-err", state: "failed_preflight", error: "Syntax error" }),
      makePlan({ id: "p-rej", state: "dismissed" }),
    ]);

    expect(history.summary.publishedCount).toBe(1);
    expect(history.summary.partialWriteCount).toBe(1);
    expect(history.summary.cancelledCount).toBe(1);
    expect(history.summary.errorCount).toBe(1);
    expect(history.summary.rejectedCount).toBe(1);
    expect(countConfirmedEntries(history)).toBe(4);
  });

  it("formats step rows with transport title and merges recovery verdicts", () => {
    const entry = makePartialEntry();
    const initialRows = resolvePartialWriteStepRows(entry, null);
    expect(initialRows).toEqual([
      {
        index: 0,
        title: "Создать транспорт DEVK900184",
        statusLabel: "Выполнен",
        tone: "success",
        statusKey: "published",
      },
      {
        index: 1,
        title: "Запись изменений в DEV",
        statusLabel: "Не определено",
        tone: "warning",
        statusKey: "unknown",
      },
      {
        index: 2,
        title: "Активация и проверка",
        statusLabel: "Не выполнен",
        tone: "muted",
        statusKey: "unattempted",
      },
    ]);

    const review: RecoveryReview = {
      token: "tok-1",
      reads: null,
      verdict: "diverged",
      canResumeAfterReconcile: true,
      reconciledTransport: "DEVK900184",
      remainingStepCount: 2,
      steps: [
        {
          index: 0,
          operation: "sap_create_transport",
          title: "Создание запроса",
          objectType: "",
          objectName: "",
          stepState: "confirmed",
          status: "confirmed",
          transport: "DEVK900184",
          willResume: false,
        },
        {
          index: 1,
          operation: "sap_write_source",
          title: "Запись изменений в DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_DISCOUNT",
          stepState: "unknown",
          status: "diverged",
          willResume: true,
        },
        {
          index: 2,
          operation: "sap_activate",
          title: "Активация и проверка",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_DISCOUNT",
          stepState: "unattempted",
          status: "unattempted",
          willResume: true,
        },
      ],
    };

    const mergedRows = resolvePartialWriteStepRows(entry, review);
    expect(mergedRows[1]).toMatchObject({
      statusLabel: "Расхождение",
      tone: "warning",
      statusKey: "diverged",
    });
    expect(resolveReconcileRemainingCount(entry, review)).toBe(2);

    expect(
      resolveReconcileRemainingCount(entry, {
        token: "tok-no-resume",
        reads: null,
        verdict: "matched",
      }),
    ).toBe(0);

    const singleEntry = makePartialEntry({
      kind: "operation",
      operation: "sap_write_source",
      title: "Записать класс",
      steps: [],
    });
    expect(resolvePartialWriteStepRows(singleEntry, null)).toHaveLength(1);
  });

  it("formats Russian pluralization and reconcile summaries for matched, diverged, and error", () => {
    expect(pluralizeChangedFilesRu(1)).toBe("1 файл изменён");
    expect(pluralizeChangedFilesRu(2)).toBe("2 файла изменены");
    expect(pluralizeChangedFilesRu(5)).toBe("5 файлов изменены");
    expect(pluralizeChangedFilesRu(11)).toBe("11 файлов изменены");
    expect(pluralizeChangedFilesRu(21)).toBe("21 файл изменён");

    const entry = makePartialEntry();
    expect(
      resolveReconcileSummaryText(entry, {
        token: "tok-1",
        reads: null,
        verdict: "matched",
        canResumeAfterReconcile: true,
        remainingStepCount: 2,
        reconciledTransport: "DEVK900184",
        steps: [
          {
            index: 1,
            operation: "sap_write_source",
            title: "Запись изменений в DEV",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_DISCOUNT",
            stepState: "unknown",
            status: "not_applied",
            willResume: true,
          },
        ],
      }),
    ).toBe(
      "Сверка завершена: транспорт DEVK900184 создан, запись изменений не применена. Можно продолжить в этот же транспорт.",
    );

    expect(
      resolveReconcileSummaryText(entry, {
        token: "tok-1",
        reads: null,
        verdict: "matched",
        canResumeAfterReconcile: false,
        remainingStepCount: 0,
      }),
    ).toBe("Сверка завершена: состояние в SAP совпадает, дополнительные шаги не требуются.");

    expect(
      resolveReconcileSummaryText(entry, {
        token: "tok-1",
        reads: null,
        verdict: "diverged",
        diffs: [
          {
            stepIndex: 1,
            operation: "sap_write_source",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_DISCOUNT",
            sapSource: "a",
            localSource: "b",
            unifiedDiff: "",
            added: 1,
            deleted: 1,
          },
        ],
      }),
    ).toBe("В DEV обнаружены расхождения (1 файл изменён). Проверьте Diff перед продолжением.");

    expect(
      resolveReconcileSummaryText(entry, {
        token: null,
        reads: null,
        verdict: "error",
        errorMessage: "SAP RFC timeout",
      }),
    ).toBe("SAP RFC timeout");
  });

  it("builds a read-only DiffSnapshotPayload that passes parseDiffPayload cleanly for unified, synthesized, and duplicate paths", () => {
    const entry = makePartialEntry();
    const review: RecoveryReview = {
      token: "tok-diff",
      reads: null,
      verdict: "diverged",
      diffs: [
        {
          stepIndex: 1,
          operation: "sap_write_source",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_DISCOUNT",
          localPath: "src/zcl_order_discount.clas.abap",
          sapSource: "METHOD calc.\n  rv_discount = 5.\nENDMETHOD.\n",
          localSource: "METHOD calc.\n  rv_discount = 10.\nENDMETHOD.\n",
          unifiedDiff: [
            "--- a/src/zcl_order_discount.clas.abap",
            "+++ b/src/zcl_order_discount.clas.abap",
            "@@ -1,3 +1,3 @@",
            " METHOD calc.",
            "-  rv_discount = 5.",
            "+  rv_discount = 10.",
            " ENDMETHOD.",
          ].join("\n"),
          added: 1,
          deleted: 1,
        },
        {
          stepIndex: 2,
          operation: "sap_write_class_part",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_DISCOUNT",
          part: "locals_imp",
          localPath: "src/zcl_order_discount.clas.abap",
          sapSource: "CLASS lcl_helper IMPLEMENTATION.\nENDCLASS.\n",
          localSource: 'CLASS lcl_helper IMPLEMENTATION.\n  " updated\nENDCLASS.\n',
          unifiedDiff: "",
          added: 1,
          deleted: 0,
        },
      ],
    };

    const payload = buildRecoveryDiffPayload(entry, review, WORKSPACE);
    expect(payload).not.toBeNull();
    expect(payload?.approval).toBeUndefined();

    const parsed = parseDiffPayload(payload!);
    expect(parsed.approval).toBeUndefined();
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]?.entry.path).toBe("src/zcl_order_discount.clas.abap");
    expect(parsed.files[1]?.entry.path).toBe("src/zcl_order_discount.clas.abap.locals_imp");
    expect(parsed.document.sources).toHaveLength(2);
  });
});
