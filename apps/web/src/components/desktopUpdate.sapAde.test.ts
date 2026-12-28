import { getMessages } from "gt-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { GTProvider, initializeGT } from "gt-react/testing";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  resolveSapReleaseNoteUrl,
  resolveSapReleaseTagUrl,
  resolveSapReleaseUrlForState,
} from "../sapAde/desktopUpdateReleaseNotes";
import { showDesktopUpdateDownloadedToast } from "./desktopUpdate.toast";
import { SidebarUpdateReleaseNotes } from "./sidebar/SidebarUpdateReleaseNotes";
import { toastManager } from "./ui/toast";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "downloaded",
  channel: "latest",
  currentVersion: "1.3.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: "1.3.1",
  downloadedVersion: "1.3.1",
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: 100,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: true,
};

function findButtonOnClick(node: ReactNode): (() => void) | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButtonOnClick(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const props = node.props as {
    readonly onClick?: () => void;
    readonly releaseUrl?: string;
    readonly children?: ReactNode;
  };
  if (node.type === "button" && typeof props.onClick === "function") {
    return props.onClick;
  }
  if (typeof node.type === "function" && typeof props.releaseUrl === "string") {
    const rendered = (node.type as (p: unknown) => ReactNode)(node.props);
    return findButtonOnClick(rendered);
  }
  return findButtonOnClick(props.children);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("desktopUpdate releaseTag URL resolution (SAP ADE #83)", () => {
  it("uses composite releaseTag without adding a v prefix and falls back to v<version>", () => {
    expect(resolveSapReleaseTagUrl("1.3.1", "grigoryshulga/takt", "sap-ade-v1.3.1-t3.0.1.16")).toBe(
      "https://github.com/grigoryshulga/takt/releases/tag/sap-ade-v1.3.1-t3.0.1.16",
    );

    expect(
      resolveSapReleaseTagUrl(
        "1.3.1",
        "grigoryshulga/takt",
        "  refs/tags/sap-ade-v1.3.1-t3.0.1.16  ",
      ),
    ).toBe("https://github.com/grigoryshulga/takt/releases/tag/sap-ade-v1.3.1-t3.0.1.16");

    expect(resolveSapReleaseTagUrl("1.3.1", "grigoryshulga/takt")).toBe(
      "https://github.com/grigoryshulga/takt/releases/tag/v1.3.1",
    );

    expect(resolveSapReleaseTagUrl(null, "grigoryshulga/takt")).toBeNull();
  });

  it("falls back to v<version> when releaseTag is invalid", () => {
    for (const invalidTag of [
      "",
      "   ",
      "refs/tags/",
      "bad tag",
      "tag?query=1",
      "tag#hash",
      "../escape",
      "/leading",
      "bad\\slash",
    ]) {
      expect(resolveSapReleaseTagUrl("1.3.1", "grigoryshulga/takt", invalidTag)).toBe(
        "https://github.com/grigoryshulga/takt/releases/tag/v1.3.1",
      );
    }
  });

  it("resolves URL from releaseNotes, falls back to state.releaseTag, and guards version mismatch", () => {
    expect(
      resolveSapReleaseUrlForState(
        {
          availableVersion: "1.3.1",
          downloadedVersion: "1.3.1",
          releaseNotes: [
            {
              version: "1.3.1",
              items: ["fix"],
              totalItems: 1,
              releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
            },
          ],
        },
        "grigoryshulga/takt",
      ),
    ).toBe("https://github.com/grigoryshulga/takt/releases/tag/sap-ade-v1.3.1-t3.0.1.16");

    expect(
      resolveSapReleaseUrlForState(
        {
          availableVersion: "1.3.1",
          downloadedVersion: "1.3.1",
          releaseNotes: [],
          releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
        },
        "grigoryshulga/takt",
      ),
    ).toBe("https://github.com/grigoryshulga/takt/releases/tag/sap-ade-v1.3.1-t3.0.1.16");

    // When downloadedVersion differs from availableVersion, state.releaseTag belongs to availableVersion
    // and must not be reused for downloadedVersion.
    expect(
      resolveSapReleaseUrlForState(
        {
          availableVersion: "1.3.2",
          downloadedVersion: "1.3.1",
          releaseNotes: [],
          releaseTag: "sap-ade-v1.3.2-t3.0.1.16",
        },
        "grigoryshulga/takt",
      ),
    ).toBe("https://github.com/grigoryshulga/takt/releases/tag/v1.3.1");

    expect(
      resolveSapReleaseNoteUrl(
        { version: "1.3.1", releaseTag: "sap-ade-v1.3.1-t3.0.1.16" },
        "grigoryshulga/takt",
      ),
    ).toBe("https://github.com/grigoryshulga/takt/releases/tag/sap-ade-v1.3.1-t3.0.1.16");
  });

  it("opens the composite releaseTag URL from showDesktopUpdateDownloadedToast", async () => {
    const addSpy = vi.spyOn(toastManager, "add").mockReturnValue("toast-1");
    const openExternal = vi.fn().mockResolvedValue(true);

    showDesktopUpdateDownloadedToast(
      { openExternal },
      {
        ...baseState,
        releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
        releaseNotes: [
          {
            version: "1.3.1",
            items: ["fix: tag url"],
            totalItems: 1,
            releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
          },
        ],
      },
      await getMessages(),
    );

    expect(addSpy).toHaveBeenCalledTimes(1);
    const toastOptions = addSpy.mock.calls[0]?.[0] as { readonly description?: ReactNode };
    const onClick = findButtonOnClick(toastOptions?.description);
    expect(onClick).not.toBeNull();
    onClick?.();
    await Promise.resolve();

    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal.mock.calls[0]?.[0]).toMatch(
      /\/releases\/tag\/sap-ade-v1\.3\.1-t3\.0\.1\.16$/,
    );
  });

  it("renders the composite releaseTag URL in SidebarUpdateReleaseNotes", () => {
    initializeGT({ defaultLocale: "en", locales: ["en"] });
    const html = renderToStaticMarkup(
      createElement(
        GTProvider,
        { locale: "en", translations: {} },
        createElement(SidebarUpdateReleaseNotes, {
          shell: { openExternal: vi.fn().mockResolvedValue(true) },
          state: {
            ...baseState,
            releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
            releaseNotes: [
              {
                version: "1.3.1",
                items: ["fix: tag url"],
                totalItems: 1,
                releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
              },
            ],
          },
        }),
      ),
    );

    expect(html).toContain("/releases/tag/sap-ade-v1.3.1-t3.0.1.16");
  });
});
