import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapPrComment, SapPullRequest } from "../core/sapRpcTypes";
import { SapPrActivityComments } from "./SapPrActivityComments";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrRecoveryCard } from "./SapPrRecoveryCard";
import { SapPrVersionCompareCard } from "./SapPrVersionCompareCard";
import { EMPTY_DRAFT_TRANSPORT_HINT, classifySapPrGeneralComments } from "./sapPrFormatting";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const THICK_LEFT_BORDER = /\bborder-l-[234]\b/;

function makeItem(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: `pr-${overrides.number ?? 42}`,
    number: 42,
    repository: "sap-pr/erp-dev",
    workspaceId: "ws-1",
    profileId: "erp-dev",
    baseEnv: "DEV",
    title: "Расчёт скидок по контракту",
    state: "open",
    resolvedTransport: "DEVK900123",
    author: { kind: "user", name: "Анна К.", login: "anna" },
    checks: [{ id: "atc", kind: "atc", status: "success" }],
    createdAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T12:40:00.000Z",
    commits: [
      {
        oid: "abc1234",
        seq: 1,
        title: "Init",
        additions: 12,
        deletions: 3,
        changedFiles: 1,
        touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_DISCOUNT_CALC" }],
      },
    ],
    ...overrides,
  };
}

describe("classifySapPrGeneralComments (Decision #7)", () => {
  it("classifies multi-level general comments (A <- C <- D) strictly by explicit replyToCommentId (Decision #7 / C1)", () => {
    const comments: readonly SapPrComment[] = [
      {
        id: "c-a",
        kind: "issue-comment",
        body: "Root A: добавили проверку отрицательной ставки?",
        createdAt: "2026-12-20T12:35:00.000Z",
        replyToCommentId: null,
      },
      {
        id: "c-b",
        kind: "issue-comment",
        body: "Root B: нужно ли округлять сумму скидки?",
        createdAt: "2026-12-20T12:36:00.000Z",
        replyToCommentId: null,
      },
      {
        id: "c-c",
        kind: "issue-comment",
        body: "Reply C to A: да, добавлена проверка iv_rate < 0.",
        createdAt: "2026-12-20T12:38:00.000Z",
        replyToCommentId: "c-a",
      },
      {
        id: "c-d",
        kind: "issue-comment",
        body: "Reply D to C: проверь ещё нулевую ставку.",
        createdAt: "2026-12-20T12:39:00.000Z",
        replyToCommentId: "c-c",
      },
      {
        id: "c-legacy",
        kind: "issue-comment",
        body: "Архивное замечание без связи.",
        createdAt: "2026-12-14T10:00:00.000Z",
        // replyToCommentId intentionally omitted -> unknown
      },
    ];
    const classified = classifySapPrGeneralComments(comments);
    expect(classified.answeredCount).toBe(2);
    expect(classified.unansweredCount).toBe(2);
    expect(classified.unknownCount).toBe(1);
    expect(classified.all.map((item) => [item.comment.id, item.answerState])).toEqual([
      ["c-d", "unanswered"],
      ["c-c", "answered"],
      ["c-a", "answered"],
      ["c-b", "unanswered"],
      ["c-legacy", "unknown"],
    ]);
    expect(classified.items[0]?.directReplies[0]?.directReplies[0]?.comment.id).toBe("c-d");
  });
});

describe("Native SAP PR UI components (Figma 72a/72b/73/74)", () => {
  it("renders empty draft hint 'Транспорт будет создан при записи в SAP' and never 'при мерже'", () => {
    const draft = makeItem({
      number: 45,
      title: "Новый черновик без изменений",
      state: "open",
      isDraft: true,
      resolvedTransport: undefined,
      transport: "$NEW_TRANSPORT",
      commits: [],
      checks: [],
    });

    const bannerHtml = renderToStaticMarkup(<SapPrMergeStatusBanner pr={draft} />);
    expect(bannerHtml).toContain(EMPTY_DRAFT_TRANSPORT_HINT);
    expect(bannerHtml).not.toContain("при мерже");
    expect(bannerHtml).not.toMatch(THICK_LEFT_BORDER);
    expect(bannerHtml).not.toContain("песочниц");
  });

  it("renders SapPrRecoveryCard without sandbox controls or thick left borders", () => {
    const html = renderToStaticMarkup(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={() => {}}
        onReconcile={() => {}}
        onResume={() => {}}
        sourceSystem="ERP-DEV"
        steps={[
          { id: "s1", label: "Сохранение исходного кода", status: "recorded" },
          { id: "s2", label: "Обновление описания", status: "recorded" },
          { id: "s3", label: "Активация в DEVK900118", status: "remaining" },
        ]}
      />,
    );
    expect(html).toContain("Сверка незавершённой операции");
    expect(html).toContain(
      "Исходная система ERP-DEV. Выполненные шаги не будут записаны повторно.",
    );
    expect(html).toContain("Выполнено");
    expect(html).toContain("Остаток");
    expect(html).toContain("Сверить с SAP");
    expect(html).toContain("Продолжить остаток");
    expect(html).toContain("Принять состояние SAP");
    expect(html).not.toMatch(THICK_LEFT_BORDER);
    expect(html).not.toContain("песочниц");
  });

  it("renders SapPrVersionCompareCard diff and PR_ARCHIVE_VERSION_UNAVAILABLE state", () => {
    const diffHtml = renderToStaticMarkup(
      <SapPrVersionCompareCard
        fromLabel="v2"
        lines={[
          { kind: "del", text: "lv_discount = lv_base * 5 / 100." },
          { kind: "add", text: "lv_discount = lv_base * iv_rate / 100." },
        ]}
        provenance="Источник: архивный снимок от 11:20"
        systemLabel="ERP-DEV"
        toLabel="v3"
      />,
    );
    expect(diffHtml).toContain("Сравнение версий");
    expect(diffHtml).toContain("v2 → v3 (ERP-DEV)");
    expect(diffHtml).toContain("Источник: архивный снимок от 11:20");

    const unavailableHtml = renderToStaticMarkup(
      <SapPrVersionCompareCard
        errorCode="PR_ARCHIVE_VERSION_UNAVAILABLE"
        fromLabel="v2"
        systemLabel="ERP-DEV"
        toLabel="v3"
      />,
    );
    expect(unavailableHtml).toContain('data-error-code="PR_ARCHIVE_VERSION_UNAVAILABLE"');
    expect(unavailableHtml).toContain(
      "Сохранённый снимок запрошенной версии недоступен. Подмена текущим исходником запрещена.",
    );
  });

  it("renders SapPrActivityComments with multi-level replies and no 'Без ответа' on legacy comments", () => {
    const html = renderToStaticMarkup(
      <SapPrActivityComments
        comments={[
          {
            id: "a",
            kind: "issue-comment",
            author: { kind: "user", name: "Анна К." },
            body: "Проверьте округление.",
            createdAt: "2026-12-20T12:35:00.000Z",
            replyToCommentId: null,
          },
          {
            id: "c",
            kind: "issue-comment",
            author: { kind: "agent", name: "Агент" },
            body: "Округление добавлено.",
            createdAt: "2026-12-20T12:37:00.000Z",
            replyToCommentId: "a",
          },
          {
            id: "d",
            kind: "issue-comment",
            author: { kind: "user", name: "Анна К." },
            body: "Проверь ещё нулевую ставку.",
            createdAt: "2026-12-20T12:39:00.000Z",
            replyToCommentId: "c",
          },
          {
            id: "legacy",
            kind: "issue-comment",
            author: { kind: "user", name: "Архив (v1.3)" },
            body: "Старое замечание.",
            createdAt: "2026-12-14T10:00:00.000Z",
          },
        ]}
        onSubmitComment={() => {}}
      />,
    );
    expect(html).toContain('data-unanswered-count="1"');
    expect(html).toContain('data-unknown-count="1"');
    expect(html).toContain('data-comment-id="d"');
    expect(html).toContain("Проверь ещё нулевую ставку.");
    expect(html).toContain("Архивный комментарий без связи не получает бейдж «Без ответа»");
    const legacyStart = html.indexOf('data-comment-id="legacy"');
    const legacyBlock = html.slice(legacyStart, html.indexOf("</article>", legacyStart));
    expect(legacyBlock).not.toContain("Без ответа");
    expect(legacyBlock).not.toContain("sap-pr-unanswered-badge");
  });

  it("hides resume on SapPrRecoveryCard when unknown steps, recoveryBlock, or pendingTransportCreate are active (#229)", () => {
    const unknownHtml = renderToStaticMarkup(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={() => {}}
        onReconcile={() => {}}
        onResume={() => {}}
        pendingTransportCreate
        recordedCount={2}
        remainingCount={3}
        sourceSystem="ERP-DEV"
        steps={[
          { id: "s1", label: "Сохранение исходного кода", status: "recorded" },
          { id: "s2", label: "Создание транспорта", status: "unknown" },
          { id: "s3", label: "Активация объекта", status: "remaining" },
        ]}
        unknownCount={1}
      />,
    );
    expect(unknownHtml).toContain('data-recovery-blocked="true"');
    expect(unknownHtml).toContain("Не удалось подтвердить создание транспорта");
    expect(unknownHtml).toContain("Записано: 2");
    expect(unknownHtml).toContain("Осталось: 3");
    expect(unknownHtml).toContain("Неизвестно: 1");
    expect(unknownHtml).toContain("SE09/SE10");
    expect(unknownHtml).toContain("Сверить с SAP");
    expect(unknownHtml).not.toContain("Продолжить остаток");
    expect(unknownHtml).not.toMatch(THICK_LEFT_BORDER);

    const reasonBlockedHtml = renderToStaticMarkup(
      <SapPrRecoveryCard
        conflictReason="cts_missing (E071 empty)"
        environment="DEV"
        onReconcile={() => {}}
        onResume={() => {}}
        remainingCount={2}
        sourceSystem="ERP-DEV"
        steps={[{ id: "s1", label: "Активация", status: "remaining" }]}
      />,
    );
    expect(reasonBlockedHtml).toContain('data-recovery-blocked="true"');
    expect(reasonBlockedHtml).toContain("Не подтверждено включение в транспорт CTS");
    expect(reasonBlockedHtml).not.toContain("Продолжить остаток");

    const conflictCardHtml = renderToStaticMarkup(
      <SapPrRecoveryCard
        environment="DEV"
        onReconcile={() => {}}
        onResume={() => {}}
        outcome="conflict"
        remainingCount={2}
        sourceSystem="ERP-DEV"
        steps={[{ id: "s1", label: "Запись класса", status: "conflict" }]}
      />,
    );
    expect(conflictCardHtml).toContain("Конфликт публикации");
    expect(conflictCardHtml).not.toContain("Продолжить остаток");

    for (const reason of [
      "RECONCILE_START_FAILED",
      "RECONCILE_REQUIRED",
      "SAP_PR_PENDING_PUBLICATION",
    ]) {
      const html = renderToStaticMarkup(
        <SapPrRecoveryCard
          conflictReason={reason}
          environment="DEV"
          onReconcile={() => {}}
          onResume={() => {}}
          recordedCount={1}
          remainingCount={2}
          sourceSystem="ERP-DEV"
          steps={[{ id: "s1", label: "Активация", status: "remaining" }]}
        />,
      );
      expect(html, reason).toContain('data-recovery-blocked="true"');
      expect(html, reason).toContain("Сверить с SAP");
      expect(html, reason).not.toContain("Продолжить остаток");
    }
  });
});
