import { parsePatchFiles } from "@pierre/diffs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapPrDiffResult, SapPullRequest } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapHostProvider } from "../host/SapHostContext";
import { createTestSapHost } from "../host/testHost.test-util";
import {
  createSapDiffExpandFailureTracker,
  createSapDiffFileContentsLoader,
} from "./sapPrDiffExpansion";
import { buildSapPrReviewDraftKey } from "./sapPrReviewDrafts";
import { SapPrStaleBanner } from "./SapPrStaleBanner";
import { SapPrReviewPopover, formatSapPrReviewToastCopy } from "./SapPrReviewPopover";
import { SapPrWorkspace } from "./SapPrWorkspace";

const FORBIDDEN_BORDER = /\bborder-l-[234]\b/;
const FORBIDDEN_PALETTE = /\b(?:emerald|amber|rose|slate|zinc)-(?:\d{2,3})\b/;
const FORBIDDEN_HEX = /#[0-9a-fA-F]{3,8}\b/;
const FORBIDDEN_MIDDOT = /[·•]/;
const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");

const samplePatch = [
  "diff --git a/src/zcl_billing_sync.clas.abap b/src/zcl_billing_sync.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_billing_sync.clas.abap",
  "+++ b/src/zcl_billing_sync.clas.abap",
  "@@ -1,4 +1,5 @@",
  " CLASS zcl_billing_sync IMPLEMENTATION.",
  "   METHOD run.",
  "-    rv_ok = abap_false.",
  "+    rv_ok = abap_true.",
  "+    ev_msg = 'OK'.",
  "   ENDMETHOD.",
  "diff --git a/src/zcl_billing_sync.clas.testclasses.abap b/src/zcl_billing_sync.clas.testclasses.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_billing_sync.clas.testclasses.abap",
  "+++ b/src/zcl_billing_sync.clas.testclasses.abap",
  "@@ -1,4 +1,4 @@",
  " CLASS ltc_billing IMPLEMENTATION.",
  "   METHOD test_run.",
  "-    cl_abap_unit_assert=>fail( ).",
  "+    cl_abap_unit_assert=>assert_true( abap_true ).",
  "   ENDMETHOD.",
  "",
].join("\n");

const sampleDiff: SapPrDiffResult = {
  prId: "pr-236",
  prNumber: 236,
  patch: samplePatch,
};

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-236",
    number: 236,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-236",
    profileId: "erp-dev/100",
    ownerThreadId: "thr-owner-236",
    baseEnv: "DEV",
    title: "Сборка предметного рабочего пространства SAP PR",
    body: "Перевод обзора, диффа и публикаций в единый контур.",
    state: "open",
    resolvedTransport: "DEVK900236",
    author: { kind: "user", name: "Разработчик", login: "dev" },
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
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "architecture", kind: "architecture", status: "success" },
    ],
    comments: [
      {
        id: "c-1",
        kind: "issue-comment",
        author: { kind: "user", name: "Ревьюер" },
        body: "Проверьте адаптивную вёрстку.",
        createdAt: "2026-12-23T10:00:00.000Z",
        replyToCommentId: null,
      },
    ],
    reviewThreads: [],
    createdAt: "2026-12-23T09:00:00.000Z",
    updatedAt: "2026-12-23T10:30:00.000Z",
    ...overrides,
  };
}

function renderWorkspace(
  pr: SapPullRequest,
  props: Partial<Parameters<typeof SapPrWorkspace>[0]> = {},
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
    navigation: {
      openThread: vi.fn(),
      openLink: vi.fn(),
    },
    agent: {
      sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
      dispatchAction: vi.fn(async () => ({ status: "sent" as const, text: "ok" })),
    },
  });

  // renderToStaticMarkup invokes useSyncExternalStore's server snapshot (empty initialState in
  // Zustand v5); route SSR snapshots to getSnapshot so Node tests exercise live useSapStore.
  const useSyncSpy = vi
    .spyOn(React, "useSyncExternalStore")
    .mockImplementation((_subscribe, getSnapshot) => getSnapshot());
  try {
    return renderToStaticMarkup(
      <SapHostProvider value={host}>
        <SapPrWorkspace
          environmentId="env-236"
          initialDiff={sampleDiff}
          initialTab="summary"
          prNumber={pr.number}
          repository={pr.repository ?? "sap-pr/dev-main"}
          workspaceId={pr.workspaceId}
          {...props}
        />
      </SapHostProvider>,
    );
  } finally {
    useSyncSpy.mockRestore();
  }
}

describe("SapPrWorkspace (#236, #237, #238)", () => {
  beforeEach(() => {
    useSapStore.getState().disposeWorkspace("ws-236");
  });

  it("renders all 4 zones, single-row header, sanitized metadata, clickable transport link, and adaptive 2-column overview without forbidden patterns", () => {
    const html = renderWorkspace(makePr(), { onBack: () => {} });

    // Zone A
    expect(html).toContain('data-slot="sap-pr-zone-a"');
    expect(html).toContain("@container/pr-header");
    expect(html).toContain("h-10");
    expect(html).toContain("flex-nowrap");
    expect(html).toContain("Назад к списку PR");
    expect(html).toContain("#236");
    expect(html).toContain('data-slot="sap-pr-header-progress-badge"');
    expect(html).toContain('data-slot="sap-pr-publish-button"');
    expect(html).toContain('data-slot="sap-pr-overflow-menu"');
    expect(html).toContain("Открыть в треде");
    expect(html).toContain("Сравнить версии");
    expect(html).toContain("Сверить с SAP");
    expect(html).toContain("Закрыть PR");

    // Zone B: no mandant, no middot, clickable sap://transport/<TRKORR>, file count + diff stats
    expect(html).toContain('data-slot="sap-pr-zone-b"');
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("erp-dev");
    expect(html).not.toContain("/100");
    expect(html).not.toContain(LEGACY_TEST_TIER);
    expect(html).toContain('href="sap://transport/DEVK900236"');
    expect(html).toContain("2 файла");
    expect(html).toContain("+14");
    expect(html).toContain("-3");

    // Zone D: adaptive 2-column grid + sticky meta column with thin 1px border-l
    expect(html).toContain('data-slot="sap-pr-summary-tab"');
    expect(html).toContain("grid-cols-[minmax(0,1fr)_320px]");
    expect(html).toContain('data-slot="sap-pr-overview-meta-column"');
    expect(html).toContain('data-slot="sap-pr-narrow-checks-toggle"');
    expect(html).toContain('data-slot="sap-pr-activity-comments"');

    // Hygiene vetoes (strip `#236` PR reference text before checking color hex values).
    expect(html).not.toMatch(FORBIDDEN_BORDER);
    expect(html).not.toMatch(FORBIDDEN_PALETTE);
    expect(html.replace(/#236\b/g, "")).not.toMatch(FORBIDDEN_HEX);
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toMatch(FORBIDDEN_MIDDOT);
  });

  it("hides back button when onBack is omitted", () => {
    const html = renderWorkspace(makePr());
    expect(html).not.toContain("Назад к списку PR");
  });

  it("enforces Zone C priority 1 foreign-lock hard-block, suppresses open-retry, and disables publish without middots", () => {
    const html = renderWorkspace(
      makePr({
        reasons: {
          foreignLock: true,
          foreignTransport: "DEVK900999",
          lockConflicts: [
            {
              objectName: "ZCL_BILLING_SYNC",
              method: "RUN",
              transport: "DEVK900999",
            },
          ],
        },
        mergeJob: {
          jobId: "j-lock",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "LOCKED_BY_OTHER_TRANSPORT",
          errorMessage: "LOCKED_BY_OTHER_TRANSPORT in DEVK900999",
        },
      }),
    );

    expect(html).toContain('data-slot="sap-pr-stale-banner"');
    expect(html).toContain('data-state="foreign-lock"');
    expect(html).toContain("ZCL_BILLING_SYNC RUN");
    expect(html).toContain("(запрос DEVK900999)");
    expect(html).not.toContain('data-banner-kind="open-retry"');
    expect(html).not.toContain('data-slot="sap-pr-merge-status-banner"');
    expect(html).toMatch(/data-slot="sap-pr-publish-button"[^>]*disabled/);
    expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(FORBIDDEN_MIDDOT);
    expect(html).not.toMatch(FORBIDDEN_BORDER);
  });

  it("shows real MERGE_FAILED reason without masking as 'SAP недоступен' and without duplicate publish button", () => {
    const html = renderWorkspace(
      makePr({
        mergeJob: {
          jobId: "j-domain-err",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "MERGE_FAILED",
          errorMessage: "THREAD_REQUIRED: Для этого треда не задан SAP-профиль.",
        },
      }),
    );

    expect(html).toContain('data-banner-kind="open-retry"');
    expect(html).toContain("THREAD_REQUIRED: Для этого треда не задан SAP-профиль.");
    expect(html).not.toContain("SAP недоступен");
    // Only the single Zone A publish button may exist.
    expect(html.match(/data-slot="sap-pr-publish-button"/g)?.length).toBe(1);
    expect(html.match(/Опубликовать в SAP/g)?.length).toBe(1);
  });

  it("renders SapPrRecoveryCard on Overview for needs_attention without duplicating merge banner recovery buttons", () => {
    const html = renderWorkspace(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T10:20:00.000Z",
          recordedSteps: [{ id: "s1", label: "Сохранение исходного кода" }],
          remainingSteps: [{ id: "s2", label: "Активация класса" }],
          conflictReason: "PARTIAL_WRITE",
        },
      }),
    );

    expect(html).toContain('data-slot="sap-pr-recovery-card"');
    expect(html).not.toContain('data-slot="sap-pr-merge-status-banner"');
    expect(html).not.toContain('data-slot="sap-pr-publish-button"');
    expect(html.match(/data-slot="sap-pr-recovery-reconcile"/g)?.length).toBe(1);
    expect(html).toContain("Продолжить остаток");
  });

  it("renders SapPrCodeTab with collapsible 240px object list panel and commit selector on Code tab", () => {
    const html = renderWorkspace(makePr(), { initialTab: "code" });

    expect(html).toContain('data-slot="sap-pr-code-toolbar"');
    expect(html).toContain("flex-nowrap");
    expect(html).toContain('data-slot="sap-pr-object-list-toggle"');
    expect(html).toContain('data-slot="sap-pr-object-list-panel"');
    expect(html).toContain("w-[240px]");
    expect(html).toContain("ZCL_BILLING_SYNC");
    expect(html).toContain('data-slot="sap-pr-commit-select"');
    expect(html).toContain("Весь PR");
    expect(html).toContain("1111111 Каркас пространства");
    expect(html).not.toMatch(FORBIDDEN_BORDER);
  });

  it("renders SapPrVersionCompareCard when provided including PR_ARCHIVE_VERSION_UNAVAILABLE", () => {
    const html = renderWorkspace(makePr(), {
      initialTab: "summary",
      versionCompare: {
        fromLabel: "1111111",
        toLabel: "2222222",
        systemLabel: "DEV",
        errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
      },
    });

    expect(html).toContain('data-slot="sap-pr-version-compare-card"');
    expect(html).toContain('data-error-code="PR_ARCHIVE_VERSION_UNAVAILABLE"');
  });

  it("renders SapPrReviewPopover with Zero Human Proxying (no checkbox) and exact toast copy", () => {
    const host = createTestSapHost();
    const html = renderToStaticMarkup(
      <SapHostProvider value={host}>
        <SapPrReviewPopover hasOwnerThread onSubmitReview={() => {}} open />
      </SapHostProvider>,
    );

    expect(html).toContain("Одобрить");
    expect(html).toContain("Комментарий");
    expect(html).toContain("Требует правок");
    expect(html).toContain("Событие ревью будет передано агенту напрямую.");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("Отправить агенту");
    expect(formatSapPrReviewToastCopy({ verdict: "approve", hasOwnerThread: true })).toEqual({
      title: "Ревью одобрено",
    });
    expect(formatSapPrReviewToastCopy({ verdict: "approve", hasOwnerThread: false })).toEqual({
      title: "Ревью одобрено",
    });
    expect(
      formatSapPrReviewToastCopy({ verdict: "request-changes", hasOwnerThread: false }),
    ).toEqual({
      title: "Запрошены изменения",
      description: "Комментарий добавлен в PR",
    });
  });

  it("renders shared SapPrStaleBanner cleanly for sync-conflict without thick left border or hardcoded palette", () => {
    const host = createTestSapHost();
    const html = renderToStaticMarkup(
      <SapHostProvider value={host}>
        <SapPrStaleBanner
          onResolveInThread={() => {}}
          onSync={async () => {}}
          state="sync-conflict"
        />
      </SapHostProvider>,
    );
    expect(html).toContain("Объект изменён в SAP");
    expect(html).toContain("Разобрать в треде");
    expect(html).toContain("Синхронизировать с SAP");
    expect(html).not.toMatch(FORBIDDEN_BORDER);
    expect(html).not.toMatch(FORBIDDEN_PALETTE);
  });

  it("reproduces #270: wires loadDiffFiles + hunkSeparators on FileDiff, delegates PR body & activity comments to host.controls.Markdown, and supports batched review drafts", async () => {
    const pr = makePr();
    const prKey = buildSapPrReviewDraftKey({
      environmentId: "env-236",
      repository: pr.repository!,
      prNumber: pr.number,
    });
    const otherPrKey = buildSapPrReviewDraftKey({
      environmentId: "env-236",
      repository: pr.repository!,
      prNumber: 999,
    });
    useSapStore.getState().clearSapPrReviewDrafts(prKey);
    useSapStore.getState().clearSapPrReviewDrafts(otherPrKey);

    try {
      const capturedOptions: Array<Record<string, unknown>> = [];
      const StubFileDiff = ((props: { options?: Record<string, unknown> }) => {
        if (props.options) capturedOptions.push(props.options);
        return <div data-stub-file-diff="true" />;
      }) as never;

      const codeHtml = renderWorkspace(pr, {
        initialTab: "code",
        FileDiffComponent: StubFileDiff,
      });
      expect(codeHtml).toContain('data-stub-file-diff="true"');
      expect(capturedOptions.length).toBeGreaterThan(0);
      expect(capturedOptions[0]?.hunkSeparators).toBe("line-info");
      expect(typeof capturedOptions[0]?.loadDiffFiles).toBe("function");

      // Validate diff file-contents loader: success, binary error, stale mismatch, failure tracker.
      const parsedFile = parsePatchFiles(samplePatch).flatMap((g) => g.files)[0]!;
      const beforeContent = [
        "CLASS zcl_billing_sync IMPLEMENTATION.",
        "  METHOD run.",
        "    rv_ok = abap_false.",
        "  ENDMETHOD.",
        "",
      ].join("\n");
      const afterContent = [
        "CLASS zcl_billing_sync IMPLEMENTATION.",
        "  METHOD run.",
        "    rv_ok = abap_true.",
        "    ev_msg = 'OK'.",
        "  ENDMETHOD.",
        "",
      ].join("\n");

      const okLoader = createSapDiffFileContentsLoader(
        async ({ path }) => ({
          path,
          beforeContent,
          afterContent,
        }),
        { cacheKey: "test-cache" },
      );
      const loaded = await okLoader(parsedFile);
      expect(loaded.oldFile?.contents).toBe(beforeContent);
      expect(loaded.newFile.contents).toBe(afterContent);

      const binaryLoader = createSapDiffFileContentsLoader(
        async ({ path }) => ({ path, beforeContent: "", afterContent: "", binary: true }),
        { cacheKey: "test-binary" },
      );
      await expect(binaryLoader(parsedFile)).rejects.toThrow("бинарного файла");

      const staleLoader = createSapDiffFileContentsLoader(
        async ({ path }) => ({
          path,
          beforeContent: "DIFFERENT LINE.\n",
          afterContent: "DIFFERENT LINE.\n",
        }),
        { cacheKey: "test-stale" },
      );
      await expect(staleLoader(parsedFile)).rejects.toThrow("изменился с момента загрузки диффа");

      const tracker = createSapDiffExpandFailureTracker();
      const onFailure = vi.fn();
      const wrappedFailing = tracker.wrapLoader(
        "scope-1",
        async () => {
          throw new Error("ADT timeout");
        },
        { fallbackMessage: "fallback", onFailure },
      );
      await expect(wrappedFailing(parsedFile)).rejects.toThrow("ADT timeout");
      expect(tracker.getFailure("scope-1", parsedFile)).toBe("ADT timeout");
      expect(onFailure).toHaveBeenCalledTimes(1);
      tracker.clear();
      expect(tracker.getFailure("scope-1", parsedFile)).toBeNull();

      // Batched review drafts: store isolation per PR + review trigger counter + popover summary
      useSapStore.getState().addSapPrReviewDraft(prKey, {
        path: "src/zcl_billing_sync.clas.abap",
        line: 3,
        side: "RIGHT",
        body: "Первый черновик",
      });
      useSapStore.getState().addSapPrReviewDraft(prKey, {
        path: "src/zcl_billing_sync.clas.abap",
        line: 4,
        side: "RIGHT",
        body: "Второй черновик",
      });

      const withDraftsHtml = renderWorkspace(pr, { initialTab: "code" });
      expect(withDraftsHtml).toContain("Ревью (2)");
      const otherPrHtml = renderWorkspace(makePr({ id: "pr-999", number: 999 }), {
        initialTab: "code",
      });
      expect(otherPrHtml).not.toContain("Ревью (2)");

      const host = createTestSapHost();
      const drafts = useSapStore.getState().sapPrReviewDraftsByKey[prKey]!;
      const popoverHtml = renderToStaticMarkup(
        <SapHostProvider value={host}>
          <SapPrReviewPopover
            hasOwnerThread
            onSubmitReview={() => {}}
            open
            pendingDrafts={drafts}
          />
        </SapHostProvider>,
      );
      expect(popoverHtml).toContain('data-slot="sap-pr-review-drafts-summary"');
      expect(popoverHtml).toContain("Черновики комментариев (2)");
      expect(popoverHtml).toContain("ZCL_BILLING_SYNC:3");
      expect(popoverHtml).toContain("Первый черновик");
      expect(popoverHtml).not.toMatch(FORBIDDEN_BORDER);
      expect(popoverHtml.replace(/<[^>]+>/g, " ")).not.toMatch(FORBIDDEN_MIDDOT);

      // Markdown rendering delegation via host.controls.Markdown for pr.body & activity comments
      const renderedMarkdownTexts: string[] = [];
      const customHost = createTestSapHost({
        controls: {
          Markdown: ({ text, "data-slot": dataSlot }) => {
            renderedMarkdownTexts.push(text);
            return (
              <div data-custom-markdown="true" data-slot={dataSlot}>
                {text}
              </div>
            );
          },
        },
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
      });
      const prWithMd = makePr({
        body: "## Заголовок\n\n- Пункт `ZCL_TEST`",
      });
      useSapStore.getState().hydratePrs([prWithMd], { environmentId: "env-236" });
      const useSyncSpy = vi
        .spyOn(React, "useSyncExternalStore")
        .mockImplementation((_subscribe, getSnapshot) => getSnapshot());
      let summaryHtml = "";
      try {
        summaryHtml = renderToStaticMarkup(
          <SapHostProvider value={customHost}>
            <SapPrWorkspace
              environmentId="env-236"
              initialDiff={sampleDiff}
              initialTab="summary"
              prNumber={prWithMd.number}
              repository={prWithMd.repository ?? "sap-pr/dev-main"}
              workspaceId={prWithMd.workspaceId}
            />
          </SapHostProvider>,
        );
      } finally {
        useSyncSpy.mockRestore();
      }
      expect(summaryHtml).toContain('data-custom-markdown="true"');
      expect(summaryHtml).toContain('data-slot="sap-pr-description-body"');
      expect(summaryHtml).toContain('data-slot="sap-pr-comment-body"');
      expect(renderedMarkdownTexts).toContain("## Заголовок\n\n- Пункт `ZCL_TEST`");
      expect(renderedMarkdownTexts).toContain("Проверьте адаптивную вёрстку.");
    } finally {
      useSapStore.getState().clearSapPrReviewDrafts(prKey);
      useSapStore.getState().clearSapPrReviewDrafts(otherPrKey);
    }
  });
});
