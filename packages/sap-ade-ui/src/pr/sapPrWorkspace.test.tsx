import { parsePatchFiles } from "@pierre/diffs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapPullRequest } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapHostProvider } from "../host/SapHostContext";
import { createTestSapHost } from "../host/testHost.test-util";
import {
  FORBIDDEN_HEX,
  FORBIDDEN_MIDDOT,
  RAW_TAILWIND_COLORS,
  SAMPLE_DIFF,
  SAMPLE_PATCH,
  THICK_LEFT_BORDER,
  makePr,
  noop,
  renderWithLiveStore,
} from "./prTestFixtures.test-util";
import {
  createSapDiffExpandFailureTracker,
  createSapDiffFileContentsLoader,
} from "./sapPrDiffExpansion";
import { SapPrReviewPopover, formatSapPrReviewToastCopy } from "./SapPrReviewPopover";
import { buildSapPrReviewDraftKey } from "./sapPrReviewDrafts";
import { SapPrStaleBanner } from "./SapPrStaleBanner";
import { SapPrWorkspace } from "./SapPrWorkspace";

const wsPr = (overrides: Partial<SapPullRequest> = {}) =>
  makePr({
    id: "pr-236",
    number: 236,
    workspaceId: "ws-236",
    profileId: "erp-dev/100",
    ownerThreadId: "thr-owner-236",
    title: "Сборка предметного рабочего пространства SAP PR",
    resolvedTransport: "DEVK900236",
    additions: 14,
    deletions: 3,
    changedFiles: 2,
    commits: [
      {
        oid: "1111111aaaaaaa",
        seq: 1,
        title: "Каркас пространства",
        additions: 10,
        deletions: 2,
        changedFiles: 1,
      },
      {
        oid: "2222222bbbbbbb",
        seq: 2,
        title: "Интерактивный дифф",
        additions: 4,
        deletions: 1,
        changedFiles: 1,
      },
    ],
    checks: [{ id: "syntax", kind: "syntax", status: "success" }],
    comments: [
      {
        id: "c-1",
        kind: "issue-comment",
        author: { kind: "user", name: "Ревьюер" },
        body: "Проверьте вёрстку.",
        createdAt: "2026-12-23T10:00:00Z",
        replyToCommentId: null,
      },
    ],
    reviewThreads: [],
    ...overrides,
  });

function renderWs(
  pr: SapPullRequest,
  props: Partial<Parameters<typeof SapPrWorkspace>[0]> = {},
  hostOverrides: Parameters<typeof createTestSapHost>[0] = {},
) {
  useSapStore.getState().hydratePrs([pr], { environmentId: "env-236" });
  const host = createTestSapHost({
    environment: {
      environmentId: "env-236",
      readConnection: () => ({ environmentId: "env-236", httpBaseUrl: "" }),
      createClient: () => ({
        environmentId: "env-236",
        request: vi.fn(async () => ({})) as never,
        getHealth: vi.fn() as never,
        subscribeEvents: () => () => {},
      }),
      hasOperateScope: () => true,
    },
    navigation: { openThread: vi.fn(), openLink: vi.fn() },
    agent: {
      sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
      dispatchAction: vi.fn(async () => ({ status: "sent" as const, text: "ok" })),
    },
    ...hostOverrides,
  });
  return renderWithLiveStore(() =>
    renderToStaticMarkup(
      <SapHostProvider value={host}>
        <SapPrWorkspace
          environmentId="env-236"
          initialDiff={SAMPLE_DIFF}
          initialTab="summary"
          prNumber={pr.number}
          repository={pr.repository ?? "sap-pr/dev-main"}
          workspaceId={pr.workspaceId}
          {...props}
        />
      </SapHostProvider>,
    ),
  );
}

describe("SapPrWorkspace (#236, #237, #238, #270)", () => {
  beforeEach(() => useSapStore.getState().disposeWorkspace("ws-236"));

  it("renders 4 zones, sanitized metadata, transport link, and 2-col overview without hygiene violations", () => {
    const html = renderWs(wsPr(), { onBack: noop });
    for (const expected of [
      'data-slot="sap-pr-zone-a"',
      "Назад к списку PR",
      "#236",
      'href="sap://transport/DEVK900236"',
      "2 файла",
      "+14",
      "-3",
      'data-slot="sap-pr-overview-meta-column"',
    ]) {
      expect(html).toContain(expected);
    }
    expect(html).not.toContain("/100");
    expect(html).not.toMatch(THICK_LEFT_BORDER);
    expect(html).not.toMatch(RAW_TAILWIND_COLORS);
    expect(html.replace(/#236\b/g, "")).not.toMatch(FORBIDDEN_HEX);
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(FORBIDDEN_MIDDOT);
    expect(renderWs(wsPr())).not.toContain("Назад к списку PR");
  });

  it("handles foreign-lock hard-block, MERGE_FAILED open-retry, and needs_attention recovery card", () => {
    const lockHtml = renderWs(
      wsPr({
        reasons: {
          foreignLock: true,
          foreignTransport: "DEVK900999",
          lockConflicts: [
            { objectName: "ZCL_BILLING_SYNC", method: "RUN", transport: "DEVK900999" },
          ],
        },
        mergeJob: {
          jobId: "j-lock",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "LOCKED_BY_OTHER_TRANSPORT",
        },
      }),
    );
    expect(lockHtml).toContain('data-banner-kind="foreign-lock"');
    expect(lockHtml).toContain("ZCL_BILLING_SYNC");
    expect(lockHtml).toMatch(/data-slot="sap-pr-publish-button"[^>]*disabled/);

    const domainErr = renderWs(
      wsPr({
        mergeJob: {
          jobId: "j-err",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "MERGE_FAILED",
          errorMessage: "THREAD_REQUIRED: нет профиля.",
        },
      }),
    );
    expect(domainErr).toContain("THREAD_REQUIRED: нет профиля.");
    expect(domainErr).toContain("Исправить с агентом");
    expect(domainErr).toContain("Повторить публикацию");
    expect(domainErr).not.toContain("SAP недоступен");
    expect(domainErr.match(/data-slot="sap-pr-publish-button"/g)).toHaveLength(1);

    const attention = renderWs(
      wsPr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T10:20:00Z",
          recordedSteps: [{ id: "s1", label: "Сохранение" }],
          remainingSteps: [{ id: "s2", label: "Активация" }],
          conflictReason: "PARTIAL_WRITE",
        },
      }),
    );
    expect(attention).toContain('data-slot="sap-pr-recovery-card"');
    expect(attention).toContain("Записано 1 из 2 шагов, остановка на шаге 2");
    expect(attention).toContain("Повторить с шага 2");
    expect(attention).toContain("Оставить записанное и править");
    expect(attention).not.toContain("Принять состояние SAP");
    expect(attention).not.toContain('data-slot="sap-pr-publish-button"');
  });

  it("renders Code tab, VersionCompareCard, ReviewPopover (Zero Human Proxying), and StaleBanner", () => {
    const code = renderWs(wsPr(), { initialTab: "code" });
    expect(code).toContain('data-slot="sap-pr-object-list-panel"');
    expect(code).toContain("ZCL_BILLING_SYNC");
    expect(code).toContain('data-slot="sap-pr-commit-select"');

    const vc = renderWs(wsPr(), {
      versionCompare: {
        fromLabel: "111",
        toLabel: "222",
        systemLabel: "DEV",
        errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
      },
    });
    expect(vc).toContain('data-error-code="PR_ARCHIVE_VERSION_UNAVAILABLE"');

    const pop = renderToStaticMarkup(
      <SapHostProvider value={createTestSapHost()}>
        <SapPrReviewPopover hasOwnerThread onSubmitReview={noop} open />
      </SapHostProvider>,
    );
    expect(pop).toContain("Событие ревью будет передано агенту напрямую.");
    expect(pop).not.toContain('type="checkbox"');
    expect(formatSapPrReviewToastCopy({ verdict: "approve", hasOwnerThread: false })).toEqual({
      title: "Ревью одобрено",
    });
    expect(
      formatSapPrReviewToastCopy({ verdict: "request-changes", hasOwnerThread: false }).description,
    ).toBe("Комментарий добавлен в PR");

    const stale = renderToStaticMarkup(
      <SapHostProvider value={createTestSapHost()}>
        <SapPrStaleBanner onResolveInThread={noop} onSync={async () => {}} state="sync-conflict" />
      </SapHostProvider>,
    );
    expect(stale).toContain("Объект изменён в SAP");
    expect(stale).toContain("Синхронизировать с SAP");
  });

  it("supports diff file-contents expansion, batched review drafts, and host.controls.Markdown (#270)", async () => {
    const pr = wsPr();
    const prKey = buildSapPrReviewDraftKey({
      environmentId: "env-236",
      repository: pr.repository!,
      prNumber: pr.number,
    });
    useSapStore.getState().clearSapPrReviewDrafts(prKey);
    try {
      const opts: Record<string, unknown>[] = [];
      const Stub = ((p: { options?: Record<string, unknown> }) => (
        p.options && opts.push(p.options),
        (<div data-stub="1" />)
      )) as never;
      expect(renderWs(pr, { initialTab: "code", FileDiffComponent: Stub })).toContain(
        'data-stub="1"',
      );
      expect(opts[0]?.hunkSeparators).toBe("line-info");
      expect(typeof opts[0]?.loadDiffFiles).toBe("function");

      const parsed = parsePatchFiles(SAMPLE_PATCH).flatMap((g) => g.files)[0]!;
      const before =
        "CLASS zcl_billing_sync IMPLEMENTATION.\n  METHOD run.\n    rv_ok = abap_false.\n  ENDMETHOD.\n";
      const after =
        "CLASS zcl_billing_sync IMPLEMENTATION.\n  METHOD run.\n    rv_ok = abap_true.\n    ev_msg = 'OK'.\n  ENDMETHOD.\n";
      const loaded = await createSapDiffFileContentsLoader(
        async ({ path }) => ({ path, beforeContent: before, afterContent: after }),
        { cacheKey: "c" },
      )(parsed);
      expect(loaded.newFile.contents).toBe(after);
      await expect(
        createSapDiffFileContentsLoader(
          async ({ path }) => ({ path, beforeContent: "", afterContent: "", binary: true }),
          { cacheKey: "b" },
        )(parsed),
      ).rejects.toThrow("бинарного файла");
      await expect(
        createSapDiffFileContentsLoader(
          async ({ path }) => ({ path, beforeContent: "X\n", afterContent: "X\n" }),
          { cacheKey: "s" },
        )(parsed),
      ).rejects.toThrow("изменился");

      const tracker = createSapDiffExpandFailureTracker();
      const onFail = vi.fn();
      await expect(
        tracker.wrapLoader(
          "sc",
          async () => {
            throw new Error("ADT timeout");
          },
          { fallbackMessage: "fb", onFailure: onFail },
        )(parsed),
      ).rejects.toThrow("ADT timeout");
      expect(tracker.getFailure("sc", parsed)).toBe("ADT timeout");
      tracker.clear();
      expect(tracker.getFailure("sc", parsed)).toBeNull();

      useSapStore.getState().addSapPrReviewDraft(prKey, {
        path: "src/zcl_billing_sync.clas.abap",
        line: 3,
        side: "RIGHT",
        body: "Черновик 1",
      });
      expect(renderWs(pr, { initialTab: "code" })).toContain("Ревью (1)");
      expect(renderWs(wsPr({ id: "pr-999", number: 999 }), { initialTab: "code" })).not.toContain(
        "Ревью (1)",
      );

      const mdTexts: string[] = [];
      const mdHtml = renderWs(
        wsPr({ body: "## Заголовок" }),
        {},
        {
          controls: {
            Markdown: ({ text, "data-slot": slot }) => (
              mdTexts.push(text),
              (
                <div data-md="1" data-slot={slot}>
                  {text}
                </div>
              )
            ),
          },
        },
      );
      expect(mdHtml).toContain('data-md="1"');
      expect(mdTexts).toContain("## Заголовок");
    } finally {
      useSapStore.getState().clearSapPrReviewDrafts(prKey);
    }
  });
});
