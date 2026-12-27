import { describe, expect, it } from "vite-plus/test";
import type { SapPrComment } from "../core/sapRpcTypes";
import { SapPrActivityComments } from "./SapPrActivityComments";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrRecoveryCard } from "./SapPrRecoveryCard";
import { SapPrVersionCompareCard } from "./SapPrVersionCompareCard";
import { THICK_LEFT_BORDER, makePr, noop, renderWithHost } from "./prTestFixtures.test-util";
import { EMPTY_DRAFT_TRANSPORT_HINT, classifySapPrGeneralComments } from "./sapPrFormatting";

describe("Native SAP PR UI & comments (Figma 72-74, Decision #7)", () => {
  it("classifies multi-level comments strictly by replyToCommentId and omits 'Без ответа' on legacy comments", () => {
    const comments: readonly SapPrComment[] = [
      {
        id: "c-a",
        kind: "issue-comment",
        author: { kind: "user", name: "Анна К." },
        body: "Root A",
        createdAt: "2026-12-20T12:35:00Z",
        replyToCommentId: null,
      },
      {
        id: "c-b",
        kind: "issue-comment",
        body: "Root B",
        createdAt: "2026-12-20T12:36:00Z",
        replyToCommentId: null,
      },
      {
        id: "c-c",
        kind: "issue-comment",
        author: { kind: "agent", name: "Агент" },
        body: "Reply C",
        createdAt: "2026-12-20T12:38:00Z",
        replyToCommentId: "c-a",
      },
      {
        id: "c-d",
        kind: "issue-comment",
        body: "Reply D",
        createdAt: "2026-12-20T12:39:00Z",
        replyToCommentId: "c-c",
      },
      { id: "c-legacy", kind: "issue-comment", body: "Legacy", createdAt: "2026-12-14T10:00:00Z" },
    ];
    const classified = classifySapPrGeneralComments(comments);
    expect([classified.answeredCount, classified.unansweredCount, classified.unknownCount]).toEqual(
      [2, 2, 1],
    );
    expect(classified.items[0]?.directReplies[0]?.directReplies[0]?.comment.id).toBe("c-d");

    const html = renderWithHost(
      <SapPrActivityComments comments={comments} onSubmitComment={noop} />,
    );
    expect(html).toContain('data-unanswered-count="2"');
    expect(html).toContain('data-unknown-count="1"');
    const legacyStart = html.indexOf('data-comment-id="c-legacy"');
    const legacyBlock = html.slice(legacyStart, html.indexOf("</article>", legacyStart));
    expect(legacyBlock).not.toContain("sap-pr-unanswered-badge");
  });

  it("renders draft transport hint and SapPrVersionCompareCard states", () => {
    const draftHtml = renderWithHost(
      <SapPrMergeStatusBanner
        pr={makePr({
          isDraft: true,
          resolvedTransport: undefined,
          transport: "$NEW_TRANSPORT",
          commits: [],
          checks: [],
        })}
      />,
    );
    expect(draftHtml).toContain(EMPTY_DRAFT_TRANSPORT_HINT);
    expect(draftHtml).not.toMatch(THICK_LEFT_BORDER);

    const diffHtml = renderWithHost(
      <SapPrVersionCompareCard
        fromLabel="v2"
        lines={[
          { kind: "del", text: "old" },
          { kind: "add", text: "new" },
        ]}
        provenance="Источник: архив"
        systemLabel="ERP-DEV"
        toLabel="v3"
      />,
    );
    expect(diffHtml).toContain("v2 → v3 (ERP-DEV)");
    expect(diffHtml).toContain("Источник: архив");

    const unavailHtml = renderWithHost(
      <SapPrVersionCompareCard
        errorCode="PR_ARCHIVE_VERSION_UNAVAILABLE"
        fromLabel="v2"
        systemLabel="ERP-DEV"
        toLabel="v3"
      />,
    );
    expect(unavailHtml).toContain('data-error-code="PR_ARCHIVE_VERSION_UNAVAILABLE"');
    expect(unavailHtml).toContain("Подмена текущим исходником запрещена");
  });

  it("renders SapPrRecoveryCard linear actions and hides resume/accept on safety blocks (#229, #317)", () => {
    const resumable = renderWithHost(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={noop}
        onReconcile={noop}
        onResume={noop}
        sourceSystem="ERP-DEV"
        steps={[
          { id: "s1", label: "Сохранение", status: "recorded" },
          { id: "s2", label: "Активация", status: "remaining" },
        ]}
      />,
    );
    expect(resumable).toContain("Записано 1 из 2 шагов, остановка на шаге 2");
    expect(resumable).toContain("Повторить с шага 2");
    expect(resumable).toContain("Оставить записанное и править");
    expect(resumable).not.toContain("Принять состояние SAP");
    expect(resumable).not.toMatch(THICK_LEFT_BORDER);

    const zeroRec = renderWithHost(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={noop}
        onReconcile={noop}
        onResume={noop}
        recordedCount={0}
        remainingCount={2}
        sourceSystem="ERP-DEV"
        steps={[{ id: "s1", label: "Сохранение", status: "remaining" }]}
      />,
    );
    expect(zeroRec).toContain("В SAP ничего не записано");
    expect(zeroRec).toContain("Повторить публикацию");
    expect(zeroRec).toContain("Вернуть в правку");
    expect(zeroRec).not.toContain("Принять состояние SAP");

    const allRec = renderWithHost(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={noop}
        onReconcile={noop}
        onResume={noop}
        recordedCount={2}
        remainingCount={0}
        sourceSystem="ERP-DEV"
        steps={[
          { id: "s1", label: "Сохранение", status: "recorded" },
          { id: "s2", label: "Активация", status: "recorded" },
        ]}
      />,
    );
    expect(allRec).toContain("Все 2 из 2 шагов записаны в SAP");
    expect(allRec).toContain("Отметить опубликованным");
    expect(allRec).not.toContain("Принять состояние SAP");

    const blocked = renderWithHost(
      <SapPrRecoveryCard
        environment="DEV"
        onAcceptSapState={noop}
        onReconcile={noop}
        onResume={noop}
        pendingTransportCreate
        recordedCount={2}
        remainingCount={3}
        sourceSystem="ERP-DEV"
        steps={[{ id: "s2", label: "Создание транспорта", status: "unknown" }]}
        unknownCount={1}
      />,
    );
    expect(blocked).toContain('data-recovery-blocked="true"');
    expect(blocked).toContain("SE09/SE10");
    expect(blocked).toContain("Сверить с SAP");
    expect(blocked).not.toContain("Повторить с шага");
    expect(blocked).not.toContain("Принять состояние SAP");

    for (const reason of [
      "cts_missing (E071 empty)",
      "RECONCILE_START_FAILED",
      "RECONCILE_REQUIRED",
      "SAP_PR_PENDING_PUBLICATION",
    ]) {
      const html = renderWithHost(
        <SapPrRecoveryCard
          conflictReason={reason}
          environment="DEV"
          onReconcile={noop}
          onResume={noop}
          remainingCount={2}
          sourceSystem="ERP-DEV"
          steps={[{ id: "s1", label: "Активация", status: "remaining" }]}
        />,
      );
      expect(html, reason).toContain('data-recovery-blocked="true"');
      expect(html, reason).not.toContain("Повторить с шага");
      expect(html, reason).not.toContain("Повторить публикацию");
    }
  });
});
