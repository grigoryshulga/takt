import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapPackageChangePreview,
  SapPackageChangeResult,
  SapPackageInfoResult,
} from "../core/sapRpcTypes";
import {
  resolveSapObjectActionGroups,
  supportsChangePackageObjectAction,
} from "../core/ui/SapObjectActionMenu";
import {
  ChangePackageDialog,
  executePackageChange,
  extractLockWarning,
  extractOccupancyWarning,
  formatPackageEnvLabel,
  previewPackageChange,
  resolvePackageTransportHint,
} from "./ChangePackageDialog";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function createMockClient(
  handler: (method: string, params: unknown, options?: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test-env",
    getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

const THICK_LEFT_BORDER_RE = /border-l-[234]|border-left-width/;

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ");
}

describe("ChangePackageDialog and package transfer flows", () => {
  it("renders $TMP info with clean DEV badge (no client number) and $TMP transport hint", () => {
    const info: SapPackageInfoResult = {
      env: "DEV",
      system: "S4D",
      client: "100",
      writable: true,
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      currentPackage: "$TMP",
      currentIsLocal: true,
    };

    expect(formatPackageEnvLabel("DEV")).toBe("DEV");
    expect(formatPackageEnvLabel("TEST")).toBe("TEST");
    expect(formatPackageEnvLabel("PRD")).toBe("PRD");
    expect(
      resolvePackageTransportHint({
        currentPackage: "$TMP",
        currentIsLocal: true,
        targetPackage: "ZTAKT_ORDERS",
        targetIsLocal: false,
        requiresTransport: true,
      }),
    ).toBe("Обязателен при переносе из $TMP");
    expect(
      resolvePackageTransportHint({
        currentPackage: "ZTAKT_CORE",
        currentIsLocal: false,
        targetPackage: "ZTAKT_ORDERS",
        targetIsLocal: false,
        requiresTransport: true,
      }),
    ).toBe("Обязателен при переносе между Z-пакетами");
    expect(
      resolvePackageTransportHint({
        currentPackage: "$TMP",
        currentIsLocal: true,
        targetPackage: "$LOCAL2",
        targetIsLocal: true,
        requiresTransport: false,
      }),
    ).toBe("Не требуется для локального переноса");

    const client = createMockClient(async () => info);
    const html = renderToStaticMarkup(
      <ChangePackageDialog
        client={client}
        defaultTransport="DEVK904812"
        initialInfo={info}
        inlineForTesting
        onOpenChange={() => {}}
        open
        target={{
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          currentPackage: "$TMP",
        }}
        transports={[{ number: "DEVK904812", text: "Расчёт скидок по заказам", status: "D" }]}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("Сменить пакет");
    expect(html).toContain("CLAS");
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
    expect(html).toContain("$TMP");
    expect(html).toContain("локальный объект");
    expect(html).toContain("Обязателен при переносе из $TMP");
    expect(html).toContain("DEV");
    expect(stripTags(html)).not.toContain("100");
    expect(stripTags(html)).not.toContain("QAS");
    expect(THICK_LEFT_BORDER_RE.test(html)).toBe(false);
  });

  it("runs dry-run preview and prepare -> execute flow for $TMP -> ZTAKT_ORDERS with CTS transport", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const client = createMockClient(async (method, params) => {
      calls.push({ method, params });
      const req = params as Record<string, unknown>;
      if (method === "sap.package.change" && req.mode === "preview") {
        const res: SapPackageChangeResult = {
          status: "preview",
          env: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          oldPackage: "$TMP",
          newPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          readbackVerified: false,
          preview: {
            objectType: "CLAS",
            objectName: "ZCL_ORDER_PROCESSOR",
            oldPackage: "$TMP",
            newPackage: "ZTAKT_ORDERS",
            oldIsLocal: true,
            newIsLocal: false,
            requiresTransport: true,
            transport: "DEVK904812",
            allowed: true,
          },
        };
        return res;
      }
      if (method === "sap.package.change" && req.mode === "prepare") {
        const res: SapPackageChangeResult = {
          status: "pending",
          env: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          oldPackage: "$TMP",
          newPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          planId: "plan-pkg-1",
          readbackVerified: false,
        };
        return res;
      }
      if (method === "sap.package.change" && req.mode === "execute") {
        const res: SapPackageChangeResult = {
          status: "completed",
          env: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          oldPackage: "$TMP",
          newPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          planId: "plan-pkg-1",
          readbackVerified: true,
        };
        return res;
      }
      throw new Error(`Unexpected RPC ${method}`);
    });

    const preview = await previewPackageChange(client, {
      workspaceId: "ws-1",
      targetEnv: "DEV",
      writable: true,
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      targetPackage: "ztakt_orders",
      transport: "devk904812",
    });
    expect(preview.allowed).toBe(true);
    expect(preview.oldPackage).toBe("$TMP");
    expect(preview.newPackage).toBe("ZTAKT_ORDERS");
    expect(preview.transport).toBe("DEVK904812");

    const onChanged = vi.fn();
    const result = await executePackageChange(client, {
      workspaceId: "ws-1",
      targetEnv: "DEV",
      writable: true,
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      targetPackage: "ztakt_orders",
      transport: "devk904812",
      requiresTransport: true,
    });
    onChanged(result);

    expect(result.status).toBe("completed");
    expect(result.readbackVerified).toBe(true);
    expect(result.transport).toBe("DEVK904812");
    expect(onChanged).toHaveBeenCalledWith(result);
    expect(calls).toEqual([
      {
        method: "sap.package.change",
        params: {
          workspaceId: "ws-1",
          targetEnv: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          targetPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          mode: "preview",
          dryRun: true,
        },
      },
      {
        method: "sap.package.change",
        params: {
          workspaceId: "ws-1",
          targetEnv: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          targetPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          mode: "prepare",
        },
      },
      {
        method: "sap.package.change",
        params: {
          workspaceId: "ws-1",
          targetEnv: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          targetPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
          planId: "plan-pkg-1",
          mode: "execute",
          confirm: true,
        },
      },
    ]);

    const successHtml = renderToStaticMarkup(
      <ChangePackageDialog
        client={client}
        initialResult={result}
        inlineForTesting
        onOpenChange={() => {}}
        open
        target={{ objectType: "CLAS", objectName: "ZCL_ORDER_PROCESSOR", currentPackage: "$TMP" }}
        workspaceId="ws-1"
      />,
    );
    expect(successHtml).toContain("Пакет изменён: $TMP → ZTAKT_ORDERS");
    expect(successHtml).toContain("DEVK904812");
    expect(successHtml).toContain("Подтверждено в SAP (TADIR)");
  });

  it("renders preview warnings for SM12 locks, CTS occupancy, and disallowed transfers", () => {
    const preview: SapPackageChangePreview = {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      oldPackage: "ZTAKT_CORE",
      newPackage: "ZTAKT_ORDERS",
      oldIsLocal: false,
      newIsLocal: false,
      requiresTransport: true,
      allowed: false,
      reason: "Транспортные слои пакетов не совпадают: ZTAKT_CORE (ZDEV) ≠ ZTAKT_ORDERS (ZEXT).",
      locks: { locked: true, owner: "A.PETROV" },
      occupancy: { entries: [{ transport: "DEVK904812" }] },
      warnings: ["Объект изменяется в другом запросе."],
    };

    expect(extractLockWarning(preview.locks)).toContain("A.PETROV");
    expect(extractOccupancyWarning(preview.occupancy)).toContain("DEVK904812");

    const client = createMockClient(async () => ({}));
    const html = renderToStaticMarkup(
      <ChangePackageDialog
        client={client}
        initialPreview={preview}
        inlineForTesting
        onOpenChange={() => {}}
        open
        target={{
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          currentPackage: "ZTAKT_CORE",
        }}
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("Перенос запрещён");
    expect(html).toContain("Транспортные слои пакетов не совпадают");
    expect(html).toContain("A.PETROV");
    expect(html).toContain("DEVK904812");
    expect(html).toContain("Объект изменяется в другом запросе.");
    expect(THICK_LEFT_BORDER_RE.test(html)).toBe(false);
  });

  it("blocks TEST and PRD environments and makes 0 calls to sap.package.change", async () => {
    const requestSpy = vi.fn(async () => ({}));
    const client = createMockClient(requestSpy);

    for (const env of ["TEST", "PRD"] as const) {
      await expect(
        previewPackageChange(client, {
          targetEnv: env,
          writable: false,
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          targetPackage: "ZTAKT_ORDERS",
        }),
      ).rejects.toThrow("Смена пакета доступна только в среде DEV");

      await expect(
        executePackageChange(client, {
          targetEnv: env,
          writable: false,
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          targetPackage: "ZTAKT_ORDERS",
          transport: "DEVK904812",
        }),
      ).rejects.toThrow("Смена пакета доступна только в среде DEV");

      const html = renderToStaticMarkup(
        <ChangePackageDialog
          client={client}
          initialInfo={{
            env,
            system: env === "TEST" ? "S4T" : "S4P",
            client: "200",
            writable: false,
            objectType: "CLAS",
            objectName: "ZCL_ORDER_PROCESSOR",
            currentPackage: "ZTAKT_ORDERS",
            currentIsLocal: false,
          }}
          inlineForTesting
          onOpenChange={() => {}}
          open
          target={{
            objectType: "CLAS",
            objectName: "ZCL_ORDER_PROCESSOR",
            currentPackage: "ZTAKT_ORDERS",
          }}
          targetEnv={env}
          workspaceId="ws-1"
        />,
      );

      expect(html).toContain("Смена пакета доступна только в среде DEV");
      expect(html).toContain(env === "PRD" ? "PRD" : "TEST");
      expect(stripTags(html)).not.toContain("200");
      expect(stripTags(html)).not.toContain("QAS");
    }

    expect(requestSpy).not.toHaveBeenCalled();
  });
});

describe("SapObjectActionMenu change-package action visibility", () => {
  it("supports TADIR objects (CLAS, PROG, TABL) and excludes DEVC and FUNC", () => {
    expect(supportsChangePackageObjectAction("CLAS")).toBe(true);
    expect(supportsChangePackageObjectAction("PROG")).toBe(true);
    expect(supportsChangePackageObjectAction("TABL")).toBe(true);
    expect(supportsChangePackageObjectAction("INTF")).toBe(true);
    expect(supportsChangePackageObjectAction("FUGR")).toBe(true);
    expect(supportsChangePackageObjectAction("DEVC")).toBe(false);
    expect(supportsChangePackageObjectAction("FUNC")).toBe(false);
    expect(supportsChangePackageObjectAction("FUNCTION")).toBe(false);
    expect(supportsChangePackageObjectAction("FILE")).toBe(false);
    expect(supportsChangePackageObjectAction("TRKORR")).toBe(false);
    expect(supportsChangePackageObjectAction("")).toBe(false);
    expect(supportsChangePackageObjectAction(undefined)).toBe(false);
  });

  it("includes «Сменить пакет» for CLAS/PROG/TABL and omits it for DEVC and FUNC", () => {
    for (const supportedType of ["CLAS", "PROG", "TABL"]) {
      const resolved = resolveSapObjectActionGroups({
        groups: [{ id: "code", label: "Код", items: [] }],
        objectType: supportedType,
        onChangePackage: () => {},
      });
      const items = resolved.flatMap((group) => group.items);
      expect(
        items.some((item) => item.id === "change-package" && item.label === "Сменить пакет"),
      ).toBe(true);
    }

    for (const unsupportedType of ["DEVC", "FUNC"]) {
      const resolved = resolveSapObjectActionGroups({
        groups: [{ id: "code", label: "Код", items: [] }],
        objectType: unsupportedType,
        onChangePackage: () => {},
      });
      const items = resolved.flatMap((group) => group.items);
      expect(items.some((item) => item.id === "change-package")).toBe(false);
    }
  });
});
