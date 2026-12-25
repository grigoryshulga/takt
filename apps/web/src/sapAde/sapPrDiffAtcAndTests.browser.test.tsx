import type { SapAgentActionEvent } from "@sap-ade/ui/agent-bridge";
import { createTestSapHost, SapHostProvider } from "@sap-ade/ui/host";
import { SapPrWorkspace } from "@sap-ade/ui/pr";
import type {
  SapAtcCheckResult,
  SapPrDiffResult,
  SapPullRequest,
  SapUnitRunResult,
} from "@sap-ade/ui/rpc-types";
import { useSapStore } from "@sap-ade/ui/store";
import { SapCodeThemeProvider } from "@sap-ade/ui/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "../themePalette";
import { render } from "../../test/render";

const samplePatch = [
  "diff --git a/src/zcl_price_calc.clas.abap b/src/zcl_price_calc.clas.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_price_calc.clas.abap",
  "+++ b/src/zcl_price_calc.clas.abap",
  "@@ -1,7 +1,11 @@",
  " CLASS zcl_price_calc IMPLEMENTATION.",
  "   METHOD calc_discount.",
  "-    rv_amount = iv_base.",
  "+    SELECT SINGLE * FROM mara INTO @DATA(ls_mara).",
  "+    rv_amount = iv_base - 10.",
  "   ENDMETHOD.",
  "   METHOD validate_input.",
  "+    IF iv_base < 0.",
  "+      rv_ok = abap_false.",
  "+    ENDIF.",
  "   ENDMETHOD.",
  " ENDCLASS.",
  "diff --git a/src/zcl_price_calc.clas.testclasses.abap b/src/zcl_price_calc.clas.testclasses.abap",
  "index 1111111..2222222 100644",
  "--- a/src/zcl_price_calc.clas.testclasses.abap",
  "+++ b/src/zcl_price_calc.clas.testclasses.abap",
  "@@ -1,5 +1,5 @@",
  " CLASS ltc_price_calc IMPLEMENTATION.",
  "   METHOD test_calc_discount_vip.",
  "-    cl_abap_unit_assert=>assert_equals( exp = 90 act = 100 ).",
  "+    cl_abap_unit_assert=>assert_equals( exp = 90 act = lv_act ).",
  "   ENDMETHOD.",
  " ENDCLASS.",
  "",
].join("\n");

const sampleDiff: SapPrDiffResult = {
  prId: "pr-130",
  prNumber: 130,
  patch: samplePatch,
};

const samplePr: SapPullRequest = {
  id: "pr-130",
  number: 130,
  repository: "sap-pr/dev-main",
  workspaceId: "ws-130",
  profileId: "dev-main",
  baseEnv: "DEV",
  title: "Интерактивные диффы с ATC и ABAP Unit",
  state: "open",
  resolvedTransport: "DEVK900130",
  commits: [],
  comments: [],
  reviewThreads: [
    {
      id: "thread-1",
      path: "src/zcl_price_calc.clas.abap",
      line: 4,
      side: "RIGHT",
      comments: [
        {
          id: "comment-1",
          body: "Проверьте отрицательные значения",
          createdAt: "2026-12-23T08:15:00.000Z",
        },
      ],
      createdAt: "2026-12-23T08:15:00.000Z",
      updatedAt: "2026-12-23T08:15:00.000Z",
    },
  ],
  createdAt: "2026-12-23T08:00:00.000Z",
  updatedAt: "2026-12-23T08:15:00.000Z",
};

const sampleAtc: SapAtcCheckResult = {
  summary: { p1: 1, p2: 1, p3: 0, total: 2 },
  variant: "DEFAULT",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_PRICE_CALC" },
  env: "DEV",
  findings: [
    {
      priority: "P1",
      checkTitle: "SELECT * without WHERE",
      message: "Избегайте SELECT * без условия WHERE",
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      line: 3,
      column: 1,
      sapUri: "",
      suppressible: false,
    },
    {
      priority: "P2",
      checkTitle: "Missing authority check",
      message: "Добавьте проверку полномочий перед чтением данных",
      objectType: "CLAS",
      objectName: "ZCL_PRICE_CALC",
      line: 4,
      column: 1,
      sapUri: "",
      suppressible: true,
    },
  ],
};

const sampleUnit: SapUnitRunResult = {
  testsFound: true,
  passed: false,
  failureCount: 1,
  summary: { total: 3, passed: 2, failed: 1, skipped: 0, durationMs: 42 },
  testClasses: [
    {
      name: "ltc_price_calc",
      methods: [
        {
          name: "test_calc_discount_base",
          status: "passed",
          durationMs: 12,
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
        },
        {
          name: "test_calc_discount_vip",
          status: "failed",
          durationMs: 21,
          message: "Неожиданная сумма скидки",
          expected: "90.00",
          actual: "100.00",
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
          line: 4,
        },
        {
          name: "test_validate_input",
          status: "passed",
          durationMs: 9,
          objectType: "CLAS",
          objectName: "ZCL_PRICE_CALC",
        },
      ],
    },
  ],
};

function seedStore() {
  useSapStore.getState().hydratePrs([samplePr], { environmentId: "env-130" });
}

function makeHost(dispatched: SapAgentActionEvent[]) {
  return createTestSapHost({
    environment: {
      environmentId: "env-130",
      availability: "enabled",
      readConnection: () => ({ environmentId: "env-130", httpBaseUrl: "" }),
      createClient: () => ({
        environmentId: "env-130",
        request: vi.fn(async () => sampleUnit) as never,
        getHealth: vi.fn() as never,
        subscribeEvents: () => () => {},
      }),
      hasOperateScope: () => true,
    },
    agent: {
      sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
      dispatchAction: vi.fn(async (event: SapAgentActionEvent) => {
        dispatched.push(event);
        return { status: "sent" as const, text: "ok" };
      }),
    },
  });
}

const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");

describe("SapPrWorkspace (#130 ATC diff & #133 ABAP Unit Tests tab)", () => {
  it("supports ATC gutter markers, docked panel navigation, Zero Human Proxying, METHOD badge jump, and reverse jump back to code", async () => {
    await page.viewport(1440, 900);
    applyThemePalette("takt-classic", "light");
    seedStore();
    const dispatched: SapAgentActionEvent[] = [];
    const host = makeHost(dispatched);

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[800px] w-[1000px]">
            <SapPrWorkspace
              environmentId="env-130"
              initialAtcResult={sampleAtc}
              initialDiff={sampleDiff}
              initialUnitResult={sampleUnit}
              prNumber={130}
              repository="sap-pr/dev-main"
              workspaceId="ws-130"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    // Code tab header has ATC summary and test-class toggle, and NO ABAP Unit chip.
    const toolbar = screen.container.querySelector('[data-slot="sap-pr-code-toolbar"]');
    expect(toolbar?.textContent).toContain("ATC P1 1 P2 1 P3 0");
    expect(toolbar?.textContent).not.toContain("ABAP Unit");
    await expect
      .element(screen.getByRole("button", { name: "Скрыть тест-классы (1)" }))
      .toBeVisible();

    // Only PR inline comments break code lines, rendered with anonymized "Ревьюер" fallback.
    await vi.waitFor(() => {
      const inlineThread = screen.container.querySelector('[data-slot="sap-pr-inline-thread"]');
      expect(inlineThread?.textContent).toContain("Ревьюер");
      expect(inlineThread?.textContent).toContain("Проверьте отрицательные значения");
    });

    // Wait for @pierre/diffs shadow DOM markers (P1/P2) and ABAP Unit METHOD badge (× 1/2).
    const fileSection = () =>
      screen.container.querySelector("#sap-pr-diff-file-0 diffs-container")?.shadowRoot;
    await vi.waitFor(
      () => {
        const root = fileSection();
        expect(root?.querySelector('[data-sap-atc-marker][data-priority="P1"]')).toBeTruthy();
        expect(
          root?.querySelector('[data-sap-unit-method-badge][data-method-name="calc_discount"]')
            ?.textContent,
        ).toBe("× 1/2");
      },
      { timeout: 10000 },
    );

    // Click ATC chip -> opens docked bottom panel; navigate Next -> P2; click "Исправить с агентом".
    await userEvent.click(screen.getByRole("button", { name: /ATC P1 1 P2 1 P3 0/ }));
    await expect
      .element(screen.container.querySelector<HTMLElement>('[data-slot="sap-atc-docked-panel"]')!)
      .toBeVisible();
    expect(screen.container.querySelector('[data-slot="sap-atc-panel-title"]')?.textContent).toBe(
      "SELECT * without WHERE",
    );

    await userEvent.click(
      screen.container.querySelector(
        '[data-slot="sap-atc-panel-nav"] button[aria-label="Следующее замечание ATC"]',
      )!,
    );
    expect(screen.container.querySelector('[data-slot="sap-atc-panel-title"]')?.textContent).toBe(
      "Missing authority check",
    );

    await userEvent.click(screen.getByRole("button", { name: "Исправить с агентом" }));
    await vi.waitFor(() => {
      expect(dispatched.some((event) => event.kind === "atc_fix")).toBe(true);
    });

    await userEvent.click(screen.getByRole("button", { name: "Закрыть панель ATC" }));
    expect(screen.container.querySelector('[data-slot="sap-atc-docked-panel"]')).toBeNull();

    // Hide testclasses before jumping from Tests back to Code; jump must target only main class.
    await userEvent.click(screen.getByRole("button", { name: "Скрыть тест-классы (1)" }));
    await expect
      .element(screen.getByRole("button", { name: "Показать тест-классы (1)" }))
      .toBeVisible();

    // Click METHOD badge (× 1/2) inside @pierre/diffs shadow DOM -> switches to Tests tab & expands failing test.
    const methodBadge = fileSection()!.querySelector<HTMLButtonElement>(
      '[data-sap-unit-method-badge][data-method-name="calc_discount"]',
    )!;
    methodBadge.click();

    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-pr-tests-tab"]')).toBeTruthy();
      expect(
        screen.container.querySelector('[data-slot="sap-pr-unit-expected-actual"]')?.textContent,
      ).toContain("90.00");
      expect(
        screen.container.querySelector('[data-slot="sap-pr-unit-expected-actual"]')?.textContent,
      ).toContain("100.00");
    });

    // Click "Исправить с агентом" on failed unit test -> dispatches unit_fix event.
    await userEvent.click(screen.getByRole("button", { name: "Исправить с агентом" }));
    await vi.waitFor(() => {
      expect(dispatched.some((event) => event.kind === "unit_fix")).toBe(true);
    });

    // Click source link OBJECT⇒METHOD:LINE ↗ -> jumps back to Code tab, highlights line 4 in main class only, keeps testclasses hidden.
    await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-unit-source-link"]')!);
    await vi.waitFor(() => {
      expect(screen.container.querySelector('[data-slot="sap-pr-code-tab"]')).toBeTruthy();
      expect(
        fileSection()
          ?.querySelector('[data-sap-unit-jump-target="true"]')
          ?.getAttribute("data-line"),
      ).toBe("4");
      expect(screen.container.querySelector("#sap-pr-diff-file-1")).toBeNull();
    });

    // Hygiene check: no thick left borders, no middots, no legacy test-tier alias.
    const html = screen.container.innerHTML;
    expect(html).not.toMatch(/border-l-[234]/);
    expect(screen.container.textContent).not.toMatch(/[·•]/);
    expect(screen.container.textContent).not.toContain(LEGACY_TEST_TIER);
  });

  it("renders loading, clean-run empty, no-tests CTA, and independent error states cleanly", async () => {
    seedStore();
    const dispatched: SapAgentActionEvent[] = [];
    const host = makeHost(dispatched);

    // Loading state
    await using loadingScreen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[600px] w-[800px]">
            <SapPrWorkspace
              environmentId="env-130"
              initialAtcResult={sampleAtc}
              initialDiff={sampleDiff}
              initialTab="tests"
              initialUnitResult={{
                testsFound: true,
                passed: true,
                failureCount: 0,
                summary: { total: 3, passed: 1, failed: 0, skipped: 0, durationMs: 10 },
                testClasses: [
                  {
                    name: "ltc_price_calc",
                    methods: [{ name: "test_one", status: "passed", durationMs: 10 }],
                  },
                ],
              }}
              prNumber={130}
              repository="sap-pr/dev-main"
              unitLoadingOverride
              unitProgressOverride={{ completed: 1, total: 3, phaseLabel: "Выполняется 1/3..." }}
              workspaceId="ws-130"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );
    expect(loadingScreen.container.textContent).toContain("Выполняется 1/3...");
    expect(
      loadingScreen.container.querySelector('[data-slot="sap-pr-tests-skeleton"]'),
    ).toBeTruthy();

    // Clean run banner (0 ATC, all passed)
    await using cleanScreen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[600px] w-[800px]">
            <SapPrWorkspace
              environmentId="env-130"
              initialAtcResult={{
                ...sampleAtc,
                summary: { p1: 0, p2: 0, p3: 0, total: 0 },
                findings: [],
              }}
              initialDiff={sampleDiff}
              initialTab="code"
              initialUnitResult={{
                testsFound: true,
                passed: true,
                failureCount: 0,
                summary: { total: 2, passed: 2, failed: 0, skipped: 0, durationMs: 18 },
                testClasses: [
                  {
                    name: "ltc_price_calc",
                    methods: [
                      { name: "test_a", status: "passed", durationMs: 9 },
                      { name: "test_b", status: "passed", durationMs: 9 },
                    ],
                  },
                ],
              }}
              prNumber={130}
              repository="sap-pr/dev-main"
              workspaceId="ws-130"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );
    expect(cleanScreen.container.textContent).toContain(
      "Замечаний ATC не найдено, все 2 теста ABAP Unit пройдены",
    );

    // No tests found + Zero Human Proxying CTA + independent ATC error
    await using emptyErrScreen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[600px] w-[800px]">
            <SapPrWorkspace
              atcErrorOverride="Сбой ATC"
              environmentId="env-130"
              initialAtcResult={null}
              initialDiff={sampleDiff}
              initialTab="tests"
              initialUnitResult={{
                testsFound: false,
                passed: null,
                failureCount: 0,
                testClasses: [],
              }}
              prNumber={130}
              repository="sap-pr/dev-main"
              workspaceId="ws-130"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );
    expect(emptyErrScreen.container.textContent).toContain("Тесты ABAP Unit не найдены");
    await userEvent.click(emptyErrScreen.getByRole("button", { name: "Создать тесты с агентом" }));
    await vi.waitFor(() => {
      expect(dispatched.some((event) => event.kind === "custom")).toBe(true);
    });
  });

  it("renders cleanly at narrow 380px width in Light and Dark without horizontal overflow", async () => {
    await page.viewport(380, 844);
    seedStore();
    const host = makeHost([]);

    for (const [themeId, mode] of [
      ["takt-classic", "light"],
      ["takt-classic", "dark"],
    ] as const) {
      applyThemePalette(themeId, mode);
      await using screen = await render(
        <SapHostProvider value={host}>
          <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
            <div className="h-[780px] w-[380px]">
              <SapPrWorkspace
                environmentId="env-130"
                initialAtcResult={{
                  ...sampleAtc,
                  findings: [
                    {
                      ...sampleAtc.findings[0]!,
                      checkTitle:
                        "VeryLongAtcRuleTitleWithoutOverflowInNarrowThreeHundredEightyPixelPanel",
                    },
                  ],
                }}
                initialDiff={sampleDiff}
                initialTab="code"
                initialUnitResult={sampleUnit}
                prNumber={130}
                repository="sap-pr/dev-main"
                workspaceId="ws-130"
              />
            </div>
          </SapCodeThemeProvider>
        </SapHostProvider>,
      );

      const ws = screen.container.querySelector('[data-slot="sap-pr-workspace"]') as HTMLElement;
      expect(ws.scrollWidth).toBeLessThanOrEqual(ws.clientWidth + 2);
      expect(
        screen.container.querySelector('[data-slot="sap-pr-tab-tests-failed-badge"]')?.textContent,
      ).toBe("×1");

      await userEvent.click(screen.container.querySelector('[data-slot="sap-pr-tab-tests"]')!);
      await vi.waitFor(() => {
        expect(screen.container.querySelector('[data-slot="sap-pr-tests-tab"]')).toBeTruthy();
      });
      expect(ws.scrollWidth).toBeLessThanOrEqual(ws.clientWidth + 2);
    }
  });

  it("shows diagnostic alert for passed:false with warning/message/details and empty testClasses", async () => {
    await page.viewport(1000, 800);
    applyThemePalette("takt-classic", "light");
    seedStore();
    const dispatched: SapAgentActionEvent[] = [];
    const host = makeHost(dispatched);

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[700px] w-[960px]">
            <SapPrWorkspace
              environmentId="env-130"
              initialAtcResult={{
                ...sampleAtc,
                summary: { p1: 0, p2: 0, p3: 0, total: 0 },
                findings: [],
              }}
              initialDiff={sampleDiff}
              initialTab="tests"
              initialUnitResult={{
                testsFound: true,
                passed: false,
                failureCount: 0,
                summary: { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0 },
                testClasses: [],
                warning: "CCAU отключен в системе",
                message: "Тестовые методы не были выполнены",
                details: ["Проверьте транзакцию SAUNIT_CLIENT_SETUP"],
              }}
              prNumber={130}
              repository="sap-pr/dev-main"
              workspaceId="ws-130"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    expect(
      screen.container.querySelector('[data-slot="sap-pr-tab-tests-failed-badge"]')?.textContent,
    ).toBe("×");
    const diagnostic = screen.container.querySelector('[data-slot="sap-pr-tests-diagnostic"]');
    expect(diagnostic?.textContent).toContain("Прогон ABAP Unit завершился с ошибкой");
    expect(diagnostic?.textContent).toContain("CCAU отключен в системе");
    expect(diagnostic?.textContent).toContain("Тестовые методы не были выполнены");
    expect(diagnostic?.textContent).toContain("Проверьте транзакцию SAUNIT_CLIENT_SETUP");
    expect(screen.container.textContent).not.toContain("Замечаний ATC не найдено");

    await userEvent.click(screen.getByRole("button", { name: "Исправить с агентом" }));
    await vi.waitFor(() => {
      expect(
        dispatched.some(
          (event) =>
            event.kind === "custom" &&
            event.markdown.includes("CCAU отключен в системе") &&
            event.markdown.includes("SAUNIT_CLIENT_SETUP"),
        ),
      ).toBe(true);
    });
  });

  it("skips auto-running sap.unit.run for unsupported object types (DDLS) and disables run button", async () => {
    await page.viewport(1000, 800);
    applyThemePalette("takt-classic", "light");
    const ddlsPr: SapPullRequest = {
      ...samplePr,
      id: "pr-ddls",
      number: 131,
      title: "CDS view update",
    };
    useSapStore.getState().hydratePrs([ddlsPr], { environmentId: "env-ddls" });
    const requestedMethods: string[] = [];
    const host = createTestSapHost({
      environment: {
        environmentId: "env-ddls",
        availability: "enabled",
        readConnection: () => ({ environmentId: "env-ddls", httpBaseUrl: "" }),
        createClient: () => ({
          environmentId: "env-ddls",
          request: vi.fn(async (method: string) => {
            requestedMethods.push(method);
            return {
              ...sampleAtc,
              summary: { p1: 0, p2: 0, p3: 0, total: 0 },
              findings: [],
            };
          }) as never,
          getHealth: vi.fn() as never,
          subscribeEvents: () => () => {},
        }),
        hasOperateScope: () => true,
      },
    });
    const ddlsPatch = [
      "diff --git a/src/zi_sales_order.ddls.asddls b/src/zi_sales_order.ddls.asddls",
      "index 1111111..2222222 100644",
      "--- a/src/zi_sales_order.ddls.asddls",
      "+++ b/src/zi_sales_order.ddls.asddls",
      "@@ -1,2 +1,2 @@",
      " define view ZI_SALES_ORDER as select from vbak {",
      "-  key vbeln",
      "+  key vbeln, erdat",
      "",
    ].join("\n");

    await using screen = await render(
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[700px] w-[960px]">
            <SapPrWorkspace
              autoRunChecks
              environmentId="env-ddls"
              initialDiff={{ prId: "pr-ddls", prNumber: 131, patch: ddlsPatch }}
              initialTab="tests"
              prNumber={131}
              repository="sap-pr/dev-main"
              workspaceId="ws-ddls"
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>,
    );

    await vi.waitFor(() => {
      expect(requestedMethods).toContain("sap.atc.check");
    });
    expect(requestedMethods).not.toContain("sap.unit.run");
    expect(screen.container.textContent).toContain("ABAP Unit не поддерживается для DDLS");
    expect(
      screen.container
        .querySelector('[data-slot="sap-pr-tests-run-all"]')
        ?.hasAttribute("disabled"),
    ).toBe(true);
  });

  it("resets state and ignores stale in-flight RPC responses when environment changes for the same prNumber", async () => {
    await page.viewport(1000, 800);
    applyThemePalette("takt-classic", "light");
    useSapStore.getState().hydratePrs([{ ...samplePr, workspaceId: "ws-a" }], {
      environmentId: "env-a",
    });
    useSapStore.getState().hydratePrs([{ ...samplePr, workspaceId: "ws-b" }], {
      environmentId: "env-b",
    });

    type Deferred<T> = {
      promise: Promise<T>;
      resolve: (value: T) => void;
    };
    const makeDeferred = <T,>(): Deferred<T> => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const envAAtc = makeDeferred<SapAtcCheckResult>();
    const envAUnit = makeDeferred<SapUnitRunResult>();
    const envBAtc = makeDeferred<SapAtcCheckResult>();
    const envBUnit = makeDeferred<SapUnitRunResult>();
    const startedRequests: string[] = [];
    const abortedSignals: string[] = [];

    const host = createTestSapHost({
      environment: {
        environmentId: "env-a",
        availability: "enabled",
        readConnection: (envId) => ({ environmentId: envId, httpBaseUrl: "" }),
        createClient: (conn) => ({
          environmentId: conn.environmentId,
          request: vi.fn((method: string, _params: unknown, opts?: { signal?: AbortSignal }) => {
            startedRequests.push(`${conn.environmentId}:${method}`);
            if (opts?.signal) {
              opts.signal.addEventListener("abort", () => {
                abortedSignals.push(`${conn.environmentId}:${method}`);
              });
            }
            if (conn.environmentId === "env-a") {
              // Deliberately ignore AbortSignal to verify seqRef + remount protection.
              return method === "sap.atc.check" ? envAAtc.promise : envAUnit.promise;
            }
            return method === "sap.atc.check" ? envBAtc.promise : envBUnit.promise;
          }) as never,
          getHealth: vi.fn() as never,
          subscribeEvents: () => () => {},
        }),
        hasOperateScope: () => true,
      },
    });

    const renderForEnv = (envId: "env-a" | "env-b", wsId: string) => (
      <SapHostProvider value={host}>
        <SapCodeThemeProvider value={{ light: "github-light", dark: "github-dark" }}>
          <div className="h-[700px] w-[960px]">
            <SapPrWorkspace
              autoRunChecks
              environmentId={envId}
              initialDiff={sampleDiff}
              initialTab="code"
              prNumber={130}
              repository="sap-pr/dev-main"
              workspaceId={wsId}
            />
          </div>
        </SapCodeThemeProvider>
      </SapHostProvider>
    );

    await using screen = await render(renderForEnv("env-a", "ws-a"));

    // Toggle local UI state on env-a so we confirm it resets on switch.
    await userEvent.click(screen.getByRole("button", { name: "Скрыть тест-классы (1)" }));
    await expect
      .element(screen.getByRole("button", { name: "Показать тест-классы (1)" }))
      .toBeVisible();

    await vi.waitFor(() => {
      expect(startedRequests).toContain("env-a:sap.atc.check");
      expect(startedRequests).toContain("env-a:sap.unit.run");
    });

    // Switch to env-b with the same repository and prNumber.
    await screen.rerender(renderForEnv("env-b", "ws-b"));

    expect(abortedSignals).toContain("env-a:sap.atc.check");
    expect(abortedSignals).toContain("env-a:sap.unit.run");
    await expect
      .element(screen.getByRole("button", { name: "Скрыть тест-классы (1)" }))
      .toBeVisible();

    // Resolve env-b cleanly with 0 ATC and 1 passed test.
    envBAtc.resolve({
      ...sampleAtc,
      summary: { p1: 0, p2: 0, p3: 0, total: 0 },
      findings: [],
    });
    envBUnit.resolve({
      testsFound: true,
      passed: true,
      failureCount: 0,
      summary: { total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 8 },
      testClasses: [
        {
          name: "ltc_env_b",
          methods: [{ name: "test_env_b_ok", status: "passed", durationMs: 8 }],
        },
      ],
    });

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Замечаний ATC не найдено");
      expect(
        screen.container.querySelector('[data-slot="sap-pr-tab-tests"]')?.textContent,
      ).toContain("Тесты 1/1");
    });

    // Now resolve stale env-a responses with failing tests and P1 findings; env-b must stay intact.
    envAAtc.resolve(sampleAtc);
    envAUnit.resolve(sampleUnit);
    await Promise.resolve();
    await new Promise<void>((resolve) => {
      queueMicrotask(() => resolve());
    });

    expect(screen.container.textContent).toContain("Замечаний ATC не найдено");
    expect(screen.container.querySelector('[data-slot="sap-pr-tab-tests"]')?.textContent).toContain(
      "Тесты 1/1",
    );
    expect(
      screen.container.querySelector('[data-slot="sap-pr-tab-tests-failed-badge"]'),
    ).toBeNull();
  });
});
