import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { formatReconciliationChatMessage } from "../core/chatBridge";
import type { Plan, RecoveryReview, TargetProfile } from "../core/models";
import { BatchApprovalCard } from "./BatchApprovalCard";
import {
  ReconciliationCardSummary,
  ReconciliationContent,
  ReconciliationFooter,
  ReconciliationModal,
} from "./ReconciliationModal";
import {
  buildReconciliationSummary,
  formatReconciliationValue,
  formatResumeBatchStatus,
  reconciliationCompactSummary,
  reconciliationStatusLabel,
} from "./reconciliationModel";

const devProfile: TargetProfile = { client: "100", label: "DEV", system: "erp-dev-100" };
const shaA = "a".repeat(64);
const shaB = "b".repeat(64);
const shaC = "c".repeat(64);

function createPackagePlan(patch: Partial<Plan> = {}): Plan {
  return {
    id: "plan-pkg-1",
    name: "sap_create_package",
    state: "unknown",
    summary: {
      title: "Создать пакет ZTEST_PKG",
      packageName: "ZTEST_PKG",
      transportLayer: "ZDEV",
      transport: "DEVK900123",
    },
    preview: {
      packageName: "ZTEST_PKG",
      transportLayer: "ZDEV",
      transport: "DEVK900123",
      writeState: "TOP_LEVEL_PACKAGE",
    },
    error: {
      code: "UNVERIFIED_RESULT",
      message: "SAP не подтвердил создание пакета верхнего уровня.",
    },
    ...patch,
  };
}

describe("reconciliationModel", () => {
  it("detects parent mismatch on sap_create_package while marking matching transport as match", () => {
    const plan = createPackagePlan();
    const inspection: RecoveryReview = {
      token: "rec-token-1",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: {
            packageName: "ZTEST_PKG",
            exists: true,
            parent: "ZMOBILE_PICKING",
            transportLayer: "ZDEV",
          },
        },
        {
          name: "sap_get_transport",
          args: { transport: "DEVK900123" },
          result: {
            header: { trkorr: "DEVK900123", status: "D", strkorr: "" },
            objectCount: 3,
            objectsDigest: shaA,
            matchingObjects: [{ type: "DEVC", name: "ZTEST_PKG" }],
          },
        },
      ],
    };

    const summary = buildReconciliationSummary(plan, inspection);
    expect(summary.status).toBe("mismatch");
    expect(summary.canResolve).toBe(true);
    expect(summary.complete).toBe(true);
    expect(summary.totalItems).toBe(2);
    expect(summary.matchCount).toBe(1);
    expect(summary.mismatchCount).toBe(1);
    expect(summary.errorCount).toBe(0);
    expect(summary.mismatchFieldCount).toBe(1);
    expect(summary.planDiagnostic).toContain("UNVERIFIED_RESULT");

    const pkgItem = summary.items[0];
    expect(pkgItem?.status).toBe("mismatch");
    expect(pkgItem?.toolName).toBe("sap_read_package");
    const parentField = pkgItem?.fields.find((field) => field.key === "parent");
    expect(parentField).toMatchObject({
      key: "parent",
      expected: '"" (пусто)',
      actual: "ZMOBILE_PICKING",
      status: "mismatch",
    });

    const ctsItem = summary.items[1];
    expect(ctsItem?.status).toBe("match");
    expect(ctsItem?.toolName).toBe("sap_get_transport");
    expect(ctsItem?.fields.find((field) => field.key === "matchingObjects")).toMatchObject({
      status: "match",
      actual: "DEVC ZTEST_PKG",
    });
    expect(reconciliationCompactSummary(summary)).toBe("совпадает: 1 · расхождений: 1");
  });

  it("compares parent against superPackage for subpackage sap_create_package plans", () => {
    const subpackagePlan = createPackagePlan({
      summary: {
        title: "Создать пакет ZMOB_PICK_STATS",
        packageName: "ZMOB_PICK_STATS",
        superPackage: "ZMOBILE_PICKING",
        transportLayer: "ZRD0",
        transport: "RD0K900123",
      },
      preview: {
        packageName: "ZMOB_PICK_STATS",
        superPackage: "ZMOBILE_PICKING",
        transportLayer: "ZRD0",
        transport: "RD0K900123",
        writeState: "SUBPACKAGE",
      },
    });
    const matched = buildReconciliationSummary(subpackagePlan, {
      token: "rec-subpkg-match",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZMOB_PICK_STATS" },
          result: {
            packageName: "ZMOB_PICK_STATS",
            exists: true,
            parent: "ZMOBILE_PICKING",
            transportLayer: "ZRD0",
          },
        },
      ],
    });
    expect(matched.status).toBe("match");
    expect(matched.items[0]?.fields.find((field) => field.key === "parent")).toMatchObject({
      expected: "ZMOBILE_PICKING",
      actual: "ZMOBILE_PICKING",
      status: "match",
    });

    const mismatched = buildReconciliationSummary(subpackagePlan, {
      token: "rec-subpkg-mismatch",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZMOB_PICK_STATS" },
          result: {
            packageName: "ZMOB_PICK_STATS",
            exists: true,
            parent: "ZOTHER_PARENT",
            transportLayer: "ZRD0",
          },
        },
      ],
    });
    expect(mismatched.status).toBe("mismatch");
    expect(mismatched.items[0]?.fields.find((field) => field.key === "parent")).toMatchObject({
      expected: "ZMOBILE_PICKING",
      actual: "ZOTHER_PARENT",
      status: "mismatch",
    });
  });

  it("marks sap_create_package as fully matching when package and transport match", () => {
    const summary = buildReconciliationSummary(createPackagePlan(), {
      token: "rec-token-2",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: {
            packageName: "ZTEST_PKG",
            exists: true,
            parent: "",
            transportLayer: "ZDEV",
          },
        },
        {
          name: "sap_get_transport",
          args: { transport: "DEVK900123" },
          result: {
            header: { trkorr: "DEVK900123", status: "D", strkorr: "" },
            objectCount: 1,
            matchingObjects: [{ type: "DEVC", name: "ZTEST_PKG" }],
          },
        },
      ],
    });

    expect(summary.status).toBe("match");
    expect(summary.matchCount).toBe(2);
    expect(summary.mismatchCount).toBe(0);
  });

  it("flags verified_absent on sap_create_package as mismatch", () => {
    const summary = buildReconciliationSummary(createPackagePlan(), {
      token: "rec-token-3",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: { packageName: "ZTEST_PKG", outcome: "verified_absent" },
        },
      ],
    });

    expect(summary.status).toBe("mismatch");
    expect(summary.items[0]?.fields.find((field) => field.key === "exists")?.status).toBe(
      "mismatch",
    );
  });

  it("compares source ETag, object status locks, and CTS entries for sap_write_source", () => {
    const plan: Plan = {
      id: "plan-src-1",
      name: "sap_write_source",
      state: "unknown",
      summary: {
        target: { type: "REPORT", name: "Z_ORDER_REPORT" },
        transport: "DEVK900555",
        expectedEtag: "20261201120000",
      },
      preview: {
        target: { type: "REPORT", name: "Z_ORDER_REPORT" },
        transport: "DEVK900555",
        expectedEtag: "20261201120000",
        writeState: "ACTIVE",
        changed: true,
        occupancy: { packageName: "ZORDERS" },
      },
    };

    const summary = buildReconciliationSummary(plan, {
      token: "rec-token-4",
      reads: [
        {
          name: "sap_read_source",
          args: { type: "REPORT", name: "Z_ORDER_REPORT" },
          result: {
            type: "REPORT",
            name: "Z_ORDER_REPORT",
            etag: "20261201120000",
            linesDigest: shaB,
          },
        },
        {
          name: "sap_object_status",
          args: { type: "REPORT", name: "Z_ORDER_REPORT" },
          result: {
            occupancy: {
              type: "REPORT",
              name: "Z_ORDER_REPORT",
              packageName: "ZORDERS",
              supported: true,
              entries: [],
            },
            locks: {
              type: "REPORT",
              name: "Z_ORDER_REPORT",
              locked: true,
              owner: "ABAPER1",
              own: false,
            },
          },
        },
      ],
    });

    expect(summary.status).toBe("mismatch");
    expect(summary.mismatchCount).toBe(2);
    expect(summary.items[0]?.fields.find((field) => field.key === "etag")?.status).toBe("mismatch");
    expect(summary.items[1]?.fields.find((field) => field.key === "ctsEntries")?.status).toBe(
      "mismatch",
    );
    expect(summary.items[1]?.fields.find((field) => field.key === "locks")).toMatchObject({
      status: "mismatch",
      actual: "Заблокирован (ABAPER1)",
    });
  });

  it("handles sap_write_ddic and sap_delete_ddic absence verification", () => {
    const deletePlan: Plan = {
      id: "plan-ddic-del",
      name: "sap_delete_ddic",
      state: "unknown",
      summary: {
        target: { type: "DTEL", name: "Z_OLD_ELEM" },
        transport: "DEVK900777",
      },
      preview: {},
      reconciliation: [
        { name: "sap_read_ddic", args: { type: "DTEL", name: "Z_OLD_ELEM" }, requireAbsent: true },
      ],
    };

    const summary = buildReconciliationSummary(deletePlan, {
      token: "rec-ddic-1",
      reads: [
        {
          name: "sap_read_ddic",
          args: { type: "DTEL", name: "Z_OLD_ELEM" },
          result: { type: "DTEL", name: "Z_OLD_ELEM", outcome: "verified_absent" },
        },
      ],
    });

    expect(summary.status).toBe("match");
    expect(summary.items[0]?.fields[0]).toMatchObject({
      status: "match",
      expected: "Отсутствует (удалён)",
      actual: "Отсутствует (удалён)",
    });
  });

  it("handles sap_create_transport inventory checks across D and R statuses", () => {
    const plan: Plan = {
      id: "plan-tr-1",
      name: "sap_create_transport",
      state: "unknown",
      summary: { text: "JIRA-42 New picking flow" },
      preview: { text: "JIRA-42 New picking flow", matchingRequests: [] },
    };

    const summary = buildReconciliationSummary(plan, {
      token: "rec-tr-1",
      reads: [
        {
          name: "sap_list_transports",
          args: { status: "D" },
          result: {
            count: 10,
            matchingRequests: [{ trkorr: "DEVK901001", status: "D" }],
          },
        },
        {
          name: "sap_list_transports",
          args: { status: "R" },
          result: {
            count: 50,
            matchingRequests: [],
          },
        },
      ],
    });

    expect(summary.status).toBe("match");
    expect(summary.matchCount).toBe(2);
    expect(summary.items[0]?.fields.find((field) => field.key === "matchingRequests")?.actual).toBe(
      "DEVK901001 (D)",
    );
  });

  it("handles sap_update_transport_description header text comparison", () => {
    const plan: Plan = {
      id: "plan-tr-rename-1",
      name: "sap_update_transport_description",
      state: "unknown",
      summary: { transport: "DEVK900101", text: "TASK-102 New title" },
      preview: {
        transport: "DEVK900101",
        oldText: "TASK-101 Old title",
        text: "TASK-102 New title",
      },
    };

    const matched = buildReconciliationSummary(plan, {
      token: "rec-rename-1",
      reads: [
        {
          name: "sap_get_transport",
          args: { transport: "DEVK900101" },
          result: {
            header: {
              trkorr: "DEVK900101",
              status: "D",
              strkorr: "",
              text: "TASK-102 New title",
            },
            objectCount: 2,
          },
        },
      ],
    });
    expect(matched.status).toBe("match");
    expect(matched.items[0]?.fields.find((field) => field.key === "text")).toMatchObject({
      expected: "TASK-102 New title",
      actual: "TASK-102 New title",
      status: "match",
    });

    const mismatched = buildReconciliationSummary(plan, {
      token: "rec-rename-2",
      reads: [
        {
          name: "sap_get_transport",
          args: { transport: "DEVK900101" },
          result: {
            header: {
              trkorr: "DEVK900101",
              status: "D",
              strkorr: "",
              text: "TASK-101 Old title",
            },
            objectCount: 2,
          },
        },
      ],
    });
    expect(mismatched.status).toBe("mismatch");
    expect(mismatched.items[0]?.fields.find((field) => field.key === "text")).toMatchObject({
      expected: "TASK-102 New title",
      actual: "TASK-101 Old title",
      status: "mismatch",
    });
  });

  it("extracts uncertain batch step context for multi-step batch reconciliation", () => {
    const batchPlan: Plan = {
      id: "plan-batch-1",
      kind: "batch",
      name: "sap_write_source",
      state: "unknown",
      preview: {},
      summary: { title: "Пакетная загрузка picking" },
      uncertainStepIndex: 1,
      steps: [
        {
          index: 0,
          name: "sap_write_ddic",
          state: "confirmed",
          target: { type: "TABL", name: "ZTAB_A" },
          transport: "DEVK900200",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_write_source",
          state: "unknown",
          target: { type: "CLAS", name: "ZCL_PICKING" },
          transport: "DEVK900200",
          packageName: "ZPICKING",
          syntaxMode: "verified_at_preflight",
          error: { code: "SUBMISSION_INTERRUPTED", message: "Соединение с SAP прервано." },
        },
      ],
    };

    const summary = buildReconciliationSummary(batchPlan, {
      token: "rec-batch-1",
      reads: [
        {
          name: "sap_get_transport",
          args: { transport: "DEVK900200" },
          result: {
            header: { trkorr: "DEVK900200", status: "D", strkorr: "" },
            objectCount: 4,
            matchingObjects: [],
          },
        },
      ],
    });

    expect(summary.batchStepLabel).toBe("Шаг 2 из 2 · CLAS ZCL_PICKING");
    expect(summary.planDiagnostic).toContain("SUBMISSION_INTERRUPTED");
    expect(summary.status).toBe("mismatch");
    expect(summary.items[0]?.fields.find((field) => field.key === "matchingObjects")).toMatchObject(
      {
        status: "mismatch",
        expected: "Присутствует (ZCL_PICKING)",
        actual: "Не найден в запросе",
      },
    );
  });

  it("classifies read errors and missing token as error status", () => {
    const summary = buildReconciliationSummary(createPackagePlan(), {
      token: null,
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          error: {
            code: "GATEWAY_404",
            message: "Шлюз SAP вернул 404, не подтвердив отсутствие объекта.",
            phase: "package_readback",
            status: 404,
          },
        },
        {
          error: {
            code: "SAP_PRINCIPAL_UNRECORDED",
            message: "Не сохранён пользователь SAP исходной попытки.",
          },
        },
      ],
    });

    expect(summary.status).toBe("error");
    expect(summary.canResolve).toBe(false);
    expect(summary.errorCount).toBe(2);
    expect(summary.items[0]?.error).toMatchObject({
      code: "GATEWAY_404",
      phase: "package_readback",
      httpStatus: 404,
    });
    expect(summary.items[1]?.title).toBe("Ошибка чтения из SAP / CTS");
  });

  it("renders journal comparison payloads for method/source publications", () => {
    const plan: Plan = {
      id: "plan-journal-1",
      name: "sap_write_source",
      state: "unknown",
      preview: {},
      summary: { target: { type: "CLASS", name: "ZCL_ORDER" }, transport: "DEVK900321" },
    };

    const summary = buildReconciliationSummary(plan, {
      token: "rec-journal-1",
      reads: [],
      comparison: {
        source: { actual: shaA, expected: shaB, previous: shaA, outcome: "previous" },
        class: { actual: shaC, expected: shaC, matches: true },
        cts: {
          transport: "DEVK900321",
          status: "D",
          task: null,
          packageName: "ZACTUAL",
          expectedPackage: "ZEXPECTED",
          entries: [],
        },
      },
    });

    expect(summary.status).toBe("mismatch");
    expect(summary.totalItems).toBe(3);
    expect(summary.matchCount).toBe(1);
    expect(summary.mismatchCount).toBe(2);
    expect(summary.items[0]?.fields.find((f) => f.key === "sourceHash")).toMatchObject({
      status: "mismatch",
      rawExpected: shaB,
      rawActual: shaA,
    });
    expect(summary.items[2]?.fields.find((f) => f.key === "packageName")).toMatchObject({
      status: "mismatch",
      expected: "ZEXPECTED",
      actual: "ZACTUAL",
    });
  });

  it("falls back gracefully for unknown read tool shapes", () => {
    const plan: Plan = {
      id: "plan-custom",
      name: "sap_custom_op",
      state: "unknown",
      preview: { customFlag: true },
      summary: { customKey: "EXPECTED_VAL" },
    };
    const summary = buildReconciliationSummary(plan, {
      token: "rec-custom-1",
      reads: [
        {
          name: "sap_custom_read",
          args: { name: "Z_CUSTOM" },
          result: { customKey: "ACTUAL_VAL", extraCount: 7 },
        },
      ],
    });

    expect(summary.status).toBe("mismatch");
    expect(summary.items[0]?.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "customKey",
          expected: "EXPECTED_VAL",
          actual: "ACTUAL_VAL",
          status: "mismatch",
        }),
        expect.objectContaining({
          key: "extraCount",
          expected: "-",
          actual: "7",
          status: "info",
        }),
      ]),
    );
    expect(formatReconciliationValue("").display).toBe('"" (пусто)');
    expect(reconciliationStatusLabel("match")).toBe("Совпадает");
    expect(reconciliationStatusLabel("mismatch")).toBe("Есть расхождения");
    expect(reconciliationStatusLabel("error")).toBe("Ошибка чтения");
  });
});

describe("Reconciliation UI components", () => {
  it("renders structured expected vs actual table and hides raw JSON inside collapsible", () => {
    const plan = createPackagePlan();
    const inspection: RecoveryReview = {
      token: "rec-ui-1",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: {
            packageName: "ZTEST_PKG",
            exists: true,
            parent: "ZMOBILE_PICKING",
            transportLayer: "ZDEV",
          },
        },
      ],
    };
    const summary = buildReconciliationSummary(plan, inspection);

    const html = renderToStaticMarkup(<ReconciliationContent summary={summary} />);
    expect(html).toContain("Есть расхождения");
    expect(html).toContain("Ожидалось");
    expect(html).toContain("Фактически в SAP / CTS");
    expect(html).toContain("Родительский пакет");
    expect(html).toContain("parent");
    expect(html).toContain("&quot;&quot; (пусто)");
    expect(html).toContain("ZMOBILE_PICKING");
    expect(html).toContain("Расхождение");
    expect(html).toContain("Показать JSON");
    // Collapsible starts closed, so the raw JSON <pre> is not dumped directly into the initial view.
    expect(html).not.toContain("Копировать JSON");
    expect(typeof ReconciliationModal).toBe("function");
  });

  it("enforces ADR-0003 gating in ReconciliationFooter", () => {
    const summary = buildReconciliationSummary(createPackagePlan(), {
      token: "rec-ui-2",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: { packageName: "ZTEST_PKG", exists: true, parent: "", transportLayer: "ZDEV" },
        },
      ],
    });

    const uncheckedHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={false}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onRetry={() => {}}
        summary={summary}
      />,
    );
    expect(uncheckedHtml).toContain("Результат сверен в SAP и CTS");
    const disabledResolve = uncheckedHtml.match(/<button[^>]*>Завершить сверку<\/button>/);
    expect(disabledResolve?.[0]).toContain('disabled=""');

    const checkedHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={true}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onRetry={() => {}}
        summary={summary}
      />,
    );
    const enabledResolve = checkedHtml.match(/<button[^>]*>Завершить сверку<\/button>/);
    expect(enabledResolve?.[0]).not.toContain('disabled=""');

    const incompleteSummary = buildReconciliationSummary(createPackagePlan(), {
      token: null,
      reads: [{ error: { code: "TIMEOUT", message: "Таймаут SAP." } }],
    });
    const incompleteHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={true}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onRetry={() => {}}
        summary={incompleteSummary}
      />,
    );
    expect(incompleteHtml).toContain("Сверка не завершена");
    expect(incompleteHtml).not.toContain("Завершить сверку");
  });

  it("renders compact card summary instead of raw JSON <pre> in BatchApprovalCard", () => {
    const plan: Plan = {
      id: "plan-batch-ui",
      kind: "batch",
      name: "sap_create_package",
      state: "unknown",
      preview: {},
      summary: { packageName: "ZTEST_PKG", transportLayer: "ZDEV", transport: "DEVK900123" },
      uncertainStepIndex: 0,
      steps: [
        {
          index: 0,
          name: "sap_create_package",
          state: "unknown",
          target: { type: "DEVC", name: "ZTEST_PKG" },
          transport: "DEVK900123",
          packageName: "ZTEST_PKG",
          syntaxMode: "verified_at_preflight",
        },
      ],
    };
    const inspection: RecoveryReview = {
      token: "rec-batch-ui",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: {
            packageName: "ZTEST_PKG",
            exists: true,
            parent: "ZMOBILE_PICKING",
            transportLayer: "ZDEV",
          },
        },
      ],
    };

    const cardHtml = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        inspection={inspection}
        onCheckedChange={() => {}}
        onCloseBatch={() => {}}
        onConfirm={() => {}}
        onDiff={() => {}}
        onInspect={() => {}}
        onOpenReconciliation={() => {}}
        onPrepareRemaining={() => {}}
        onResolve={() => {}}
        onStartReject={() => {}}
        plan={plan}
        profile={devProfile}
        proof={null}
      />,
    );
    expect(cardHtml).toContain("Есть расхождения");
    expect(cardHtml).toContain("Открыть сверку");
    expect(cardHtml).not.toContain("<pre");

    const summaryHtml = renderToStaticMarkup(
      <ReconciliationCardSummary
        busy={false}
        inspection={inspection}
        onOpenModal={() => {}}
        onRetry={() => {}}
        plan={plan}
      />,
    );
    expect(summaryHtml).toContain("Есть расхождения");
    expect(summaryHtml).toContain("расхождений: 1");
    expect(summaryHtml).toContain("Открыть сверку");
  });

  it("renders 'Отправить сводку агенту' button in ReconciliationFooter and builds compact chat summary", () => {
    const plan = createPackagePlan();
    const summary = buildReconciliationSummary(plan, {
      token: "rec-chat-1",
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: {
            packageName: "ZTEST_PKG",
            exists: true,
            parent: "ZMOBILE_PICKING",
            transportLayer: "ZDEV",
          },
        },
      ],
    });

    const footerHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={false}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onRetry={() => {}}
        onSendToChat={() => {}}
        summary={summary}
      />,
    );
    expect(footerHtml).toContain("Отправить сводку агенту");

    const chatText = formatReconciliationChatMessage(summary, plan.id);
    expect(chatText).toContain("Сверка SAP/CTS (есть расхождения)");
    expect(chatText).toContain("sap://object/DEVC/ZTEST_PKG");
    expect(chatText).toContain("sap://transport/DEVK900123");
    expect(chatText).toContain("UNVERIFIED_RESULT");
    expect(chatText).toContain("ZMOBILE_PICKING");
  });

  it("renders 'Продолжить батч с шага K+1' button only when reconciliation is complete and resumable", () => {
    const plan = createPackagePlan({
      kind: "batch",
      steps: [
        {
          index: 0,
          name: "sap_create_package",
          state: "confirmed",
          target: { type: "DEVC", name: "ZTEST_PKG" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_write_ddic",
          state: "unknown",
          target: { type: "STRUCTURE", name: "ZTASK_DOCUMENT_ITEM_S" },
          transport: "DEVK900123",
          syntaxMode: "backend_post_write",
        },
        {
          index: 2,
          name: "sap_write_source",
          state: "unattempted",
          target: { type: "INTF", name: "ZIF_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "deferred_upstream",
          dependsOn: ["STRUCTURE:ZTASK_DOCUMENT_ITEM_S"],
        },
      ],
      uncertainStepIndex: 1,
    });

    const resumableSummary = buildReconciliationSummary(plan, {
      token: "rec-resume-1",
      complete: true,
      reconciledApplied: true,
      canResumeAfterReconcile: true,
      resumeFromStepIndex: 2,
      resumeStepCount: 1,
      reads: [
        {
          name: "sap_read_package",
          args: { packageName: "ZTEST_PKG" },
          result: { packageName: "ZTEST_PKG", exists: true, parent: "", transportLayer: "ZDEV" },
        },
      ],
    });
    expect(resumableSummary.canResumeAfterReconcile).toBe(true);
    expect(resumableSummary.resumeFromStepIndex).toBe(2);
    expect(resumableSummary.resumeStepCount).toBe(1);

    const uncheckedHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={false}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onResumeBatch={() => {}}
        onRetry={() => {}}
        summary={resumableSummary}
      />,
    );
    expect(uncheckedHtml).toContain("Продолжить батч с шага 3");
    const disabledResume = uncheckedHtml.match(
      /<button[^>]*>[\s\S]*?Продолжить батч с шага 3<\/button>/,
    );
    expect(disabledResume?.[0]).toContain('disabled=""');

    const checkedHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={true}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onResumeBatch={() => {}}
        onRetry={() => {}}
        summary={resumableSummary}
      />,
    );
    const enabledResume = checkedHtml.match(
      /<button[^>]*>[\s\S]*?Продолжить батч с шага 3<\/button>/,
    );
    expect(enabledResume?.[0]).not.toContain('disabled=""');
    expect(checkedHtml).toContain("Завершить сверку");

    const incompleteSummary = buildReconciliationSummary(plan, {
      token: "rec-resume-2",
      complete: false,
      canResumeAfterReconcile: true,
      resumeFromStepIndex: 2,
      reads: [],
    });
    expect(incompleteSummary.canResumeAfterReconcile).toBe(false);
    const incompleteHtml = renderToStaticMarkup(
      <ReconciliationFooter
        busy={false}
        checked={true}
        onCheckedChange={() => {}}
        onClose={() => {}}
        onResolve={() => {}}
        onResumeBatch={() => {}}
        onRetry={() => {}}
        summary={incompleteSummary}
      />,
    );
    expect(incompleteHtml).not.toContain("Продолжить батч с шага");

    expect(formatResumeBatchStatus(2, 1)).toBe("Подготовлен батч с шага 3 (остался 1 шаг)");
    expect(formatResumeBatchStatus(1, 3)).toBe("Подготовлен батч с шага 2 (осталось 3 шага)");
    expect(formatResumeBatchStatus(4, 5)).toBe("Подготовлен батч с шага 5 (осталось 5 шагов)");
  });
});
