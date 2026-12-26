import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapHistoryVersion } from "../core/sapRpcTypes";
import { TestSapHostProvider } from "../host/testHost.test-util";
import {
  ACTIVE_VERSION_ID,
  ObjectHistoryHeader,
  compareHistoryVersions,
  loadHistoryPage,
  mergeHistoryVersions,
  selectBaseVersion,
  selectInitialComparisonPair,
  selectRowComparisonPair,
  selectTargetVersion,
  swapComparisonPair,
  versionDisplayLabel,
} from "./ObjectHistoryPane";

const render = (node: Parameters<typeof renderRaw>[0]) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);

const versions: readonly SapHistoryVersion[] = [
  {
    at: "20261226101500",
    trkorr: "DEVK900102",
    author: "ABAP_DEV",
    text: "Fix limit",
    wholeObject: true,
  },
  {
    at: "20261225090000",
    trkorr: "DEVK900101",
    author: "ABAP_DEV",
    text: "Init",
    wholeObject: true,
  },
];

describe("ObjectHistoryPane", () => {
  it("loads history page and compares latest version against ACTIVE or arbitrary A/B pair", async () => {
    const calls: Array<{ m: string; p: unknown }> = [];
    const client = {
      environmentId: "env-1",
      getHealth: vi.fn(),
      subscribeEvents: () => () => {},
      request: vi.fn(async (m: string, p: unknown) => {
        calls.push({ m, p });
        if (m === "sap.history.list") return { moments: versions, total: 2 };
        if (m === "sap.history.compare")
          return {
            path: "diff.patch",
            rawText:
              '{"version":1,"files":[],"warnings":[]}\n\ndiff --git a/z b/z\n--- a/z\n+++ b/z\n@@ -1 +1 @@\n-a\n+b\n',
          };
        return {};
      }),
    } as unknown as SapApiClient;

    const page = await loadHistoryPage(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_TEST",
    });
    expect(page.moments).toHaveLength(2);
    const initPair = selectInitialComparisonPair(versions)!;
    expect(initPair).toEqual({ baseId: "20261226101500", targetId: ACTIVE_VERSION_ID });

    const payload = await compareHistoryVersions(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_TEST",
      pair: initPair,
    });
    expect(payload?.rawText).toContain("+b");
    expect(calls.some((c) => c.m === "sap.diff.readSnapshot")).toBe(false);

    const customPair = selectTargetVersion(
      selectBaseVersion(initPair, versions[1]!.at, versions),
      versions[0]!.at,
      versions,
    )!;
    expect(customPair).toEqual({ baseId: versions[1]!.at, targetId: versions[0]!.at });
    expect(swapComparisonPair(customPair)).toEqual({
      baseId: versions[0]!.at,
      targetId: versions[1]!.at,
    });
  });

  it("supports commit-diff mode, active mode, labels, and pagination deduplication", () => {
    expect(selectRowComparisonPair(versions, 0, "commit")).toEqual({
      baseId: versions[1]!.at,
      targetId: versions[0]!.at,
    });
    expect(selectRowComparisonPair(versions, 0, "active")).toEqual({
      baseId: versions[0]!.at,
      targetId: ACTIVE_VERSION_ID,
    });
    expect(versionDisplayLabel(ACTIVE_VERSION_ID, versions)).toBe("Активный SAP");
    expect(versionDisplayLabel(versions[0]!.at, versions)).toBe("DEVK900102");
    expect(
      mergeHistoryVersions(versions, [
        versions[0]!,
        { at: "20261224080000", trkorr: "DEVK900100", wholeObject: true },
      ]),
    ).toHaveLength(3);
  });

  it("renders ObjectHistoryHeader cleanly with back button and mode toggle", () => {
    const html = render(
      <ObjectHistoryHeader
        backLabel="К коду"
        mode="commit"
        onBack={() => {}}
        onModeChange={() => {}}
        onRefresh={() => {}}
        target={{ type: "CLAS", name: "ZCL_TEST" }}
      />,
    );
    expect(html).toContain("ZCL_TEST");
    expect(html).toContain("К коду");
    expect(html).toContain("Изменения в версии");
    expect(html).toContain("С активным SAP");
  });
});
