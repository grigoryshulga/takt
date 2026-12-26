import { describe, expect, it } from "vite-plus/test";
import { SapPrChatAnchorCard } from "./SapPrChatAnchorCard";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrRowProgressPill } from "./SapPrProgressPills";
import { makePostAtc, makePr, noop, renderWithHost } from "./prTestFixtures.test-util";
import { formatCheckDisplayName, isLegacyAtcPrCheck, summarizePrChecks } from "./sapPrFormatting";

const mergedPr = (overrides: Parameters<typeof makePr>[0] = {}) =>
  makePr({
    id: "pr-id-2",
    number: 2,
    state: "merged",
    resolvedTransport: "DEVK900184",
    commits: [],
    ...overrides,
  });

describe("pre-publish & post-publish ATC in PR", () => {
  it("filters legacy atc_gate/atc checks from summaries, banner, and pill", () => {
    const checks = [
      { kind: "atc_gate", status: "failure" as const, required: true },
      { kind: "atc", status: "action-required" as const },
      { kind: "syntax", status: "success" as const },
    ];
    expect(checks.filter(isLegacyAtcPrCheck)).toHaveLength(2);
    expect(summarizePrChecks(checks)).toMatchObject({
      total: 1,
      completed: 1,
      failed: [],
      hasActive: false,
    });
    expect(formatCheckDisplayName({ kind: "atc_gate", status: "success" })).toBe(
      "ATC после публикации",
    );

    const banner = renderWithHost(
      <SapPrMergeStatusBanner onRecheck={noop} pr={mergedPr({ state: "open", checks })} />,
    );
    expect(banner).not.toContain("Не пройдена");
    const pill = renderWithHost(
      <SapPrRowProgressPill
        pr={mergedPr({ state: "open", checks: [{ kind: "atc_gate", status: "failure" }] })}
      />,
    );
    expect(pill).toContain("Открыт");
  });

  it("renders merged DEV post-ATC banner states and hides on TEST", () => {
    const passed = renderWithHost(
      <SapPrMergeStatusBanner
        onPostAtcRerun={noop}
        pr={mergedPr({
          postAtc: makePostAtc({
            status: "passed",
            summary: { p1: 0, p2: 0, p3: 0, total: 0 },
            findings: [],
          }),
        })}
      />,
    );
    expect(passed).toContain("ATC пройдена");
    expect(passed).toContain("Повторить ATC");

    const warning = renderWithHost(
      <SapPrMergeStatusBanner
        onFixPostAtcWithAgent={noop}
        pr={mergedPr({ postAtc: makePostAtc() })}
      />,
    );
    expect(warning).toContain("ATC: есть замечания");
    expect(warning).toContain("Исправить с агентом");

    const actionReq = renderWithHost(
      <SapPrMergeStatusBanner
        onFixPostAtcWithAgent={noop}
        pr={mergedPr({
          postAtc: makePostAtc({
            status: "action_required",
            action: "block",
            violatingCount: 3,
            violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
          }),
        })}
      />,
    );
    expect(actionReq).toContain("Требует исправления ATC");
    expect(actionReq).toContain("Исправить с агентом (3)");

    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          onPostAtcRerun={noop}
          pr={mergedPr({
            postAtc: makePostAtc({ status: "error", errorCode: "SAP_ATC_UNAVAILABLE" }),
          })}
        />,
      ),
    ).toContain("Не удалось выполнить ATC после публикации");
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          pr={mergedPr({ postAtc: makePostAtc({ status: "running", findings: [] }) })}
        />,
      ),
    ).toContain("Проверяем ATC после публикации…");
    expect(renderWithHost(<SapPrMergeStatusBanner pr={mergedPr()} />)).toContain(
      "ATC не запускалась",
    );
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          pr={mergedPr({
            resolvedTransport: undefined,
            postAtc: makePostAtc({ scope: { kind: "transport", trkorr: "$TMP" } }),
          })}
        />,
      ),
    ).not.toContain("$TMP");
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner pr={mergedPr({ baseEnv: "TEST", postAtc: makePostAtc() })} />,
      ),
    ).not.toContain('data-banner-kind="post-atc"');
  });

  it("renders compact post-ATC status in chat card and stack-blocked child PR", () => {
    const card = renderWithHost(
      <SapPrChatAnchorCard onOpenPr={noop} pr={mergedPr({ postAtc: makePostAtc() })} />,
    );
    expect(card).toContain("ATC: есть замечания · 1 P1 · 2 P2 · 1 P3");
    expect(card.match(/<button/g)).toHaveLength(1);
    expect(card).not.toContain("ZCL_ORDER_SERVICE");

    expect(
      renderWithHost(
        <SapPrChatAnchorCard pr={mergedPr({ postAtc: makePostAtc({ status: "passed" }) })} />,
      ),
    ).toContain("ATC пройдена");
    expect(
      renderWithHost(
        <SapPrChatAnchorCard pr={mergedPr({ postAtc: makePostAtc({ status: "pending" }) })} />,
      ),
    ).toContain("Проверяем ATC…");
    expect(
      renderWithHost(
        <SapPrChatAnchorCard pr={mergedPr({ postAtc: makePostAtc({ status: "error" }) })} />,
      ),
    ).toContain("ATC: ошибка проверки");

    const blocked = renderWithHost(
      <SapPrMergeStatusBanner
        onOpenParentPr={noop}
        pr={mergedPr({
          state: "open",
          mergeJob: {
            jobId: "j",
            state: "failed",
            phase: "executing",
            completedSteps: 0,
            totalSteps: 5,
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00Z",
            recordedSteps: [],
            outcome: "zero_mutations",
          },
          blockedByPostAtc: {
            prId: "pr-1",
            prNumber: 1,
            title: "Parent",
            summary: { p1: 2, p2: 1, p3: 0, total: 3 },
            violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
            status: "action_required",
          },
        })}
      />,
    );
    expect(blocked).toContain('data-banner-kind="stack-blocked"');
    expect(blocked).toContain("Ждёт исправления ATC в PR #1: 2 P1 · 1 P2");
    expect(blocked).toContain("Публикация заблокирована ATC");
    expect(blocked).not.toContain("Опубликовать в SAP");
  });
});
