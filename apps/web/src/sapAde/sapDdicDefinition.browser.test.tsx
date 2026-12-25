import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { DdicDefinitionView } from "@sap-ade/ui/repository";
import type { SapObjectDetails } from "@sap-ade/ui/rpc-types";
import { SapRightPanel } from "@sap-ade/ui/shell";
import { useSapStore } from "@sap-ade/ui/store";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { render as renderRaw, stubGlobal } from "../../test/render";

import { TooltipProvider } from "../components/ui/tooltip";

const render: typeof renderRaw = async (node, options) => {
  const screen = await renderRaw(
    <T3SapHostProvider reuseIfPresent>{node}</T3SapHostProvider>,
    options,
  );
  return {
    ...screen,
    rerender: (next) =>
      screen.rerender(<T3SapHostProvider reuseIfPresent>{next}</T3SapHostProvider>),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
};

const TEST_WORKSPACE_ID = "ws-ddic-browser";

const CONNECTION: SapConnectionConfig = {
  environmentId: "browser-ddic-test",
  httpBaseUrl: "http://127.0.0.1:0",
};

const WORKSPACE = {
  workspaceId: TEST_WORKSPACE_ID,
  profile: { id: "dev-erp", label: "DEV", system: "DEV", client: "100" },
  transports: [],
};

const DETAILS_BY_KEY: Readonly<Record<string, SapObjectDetails>> = {
  "TTYP:ZTT_ORDER_ITEMS": {
    type: "TTYP",
    name: "ZTT_ORDER_ITEMS",
    packageName: "ZORDER_PKG",
    description: "Позиции заказа клиента (табличный тип)",
    attributes: [],
    sections: [],
    ddic: {
      kind: "TTYP",
      active: true,
      tableType: {
        accessMode: "STANDARD",
        rowType: "ZST_ORDER_ITEM",
        rowKind: "S",
        rowTarget: { type: "STRU", name: "ZST_ORDER_ITEM" },
        keyDef: "USER_DEFINED",
        keyKind: "NON_UNIQUE",
        keyFields: [
          {
            fieldName: "ORDER_ID",
            dataElement: "ZDE_ORDER_ID",
            dataType: "CHAR",
            length: 10,
            description: "Номер заказа",
          },
          {
            fieldName: "ITEM_NO",
            dataElement: "ZDE_ITEM_NO",
            dataType: "NUMC",
            length: 6,
            description: "Номер позиции",
          },
        ],
      },
    },
  },
  "STRU:ZST_ORDER_ITEM": {
    type: "STRU",
    name: "ZST_ORDER_ITEM",
    packageName: "ZORDER_PKG",
    description: "Позиция заказа (структура)",
    attributes: [],
    sections: [],
    ddic: {
      kind: "STRU",
      active: true,
      tabClass: "INTTAB",
      components: [
        {
          name: "ORDER_ID",
          isKey: false,
          isInclude: false,
          dataElement: "ZDE_ORDER_ID",
          typeTarget: { type: "DTEL", name: "ZDE_ORDER_ID" },
          dataType: "CHAR",
          length: 10,
          description: "Номер заказа",
        },
        {
          name: "STATUS",
          isKey: false,
          isInclude: false,
          dataElement: "ZDE_ORDER_STATUS",
          typeTarget: { type: "DTEL", name: "ZDE_ORDER_STATUS" },
          dataType: "CHAR",
          length: 2,
          description: "Статус заказа",
        },
        {
          name: ".INCLUDE",
          isKey: false,
          isInclude: true,
          typeTarget: { type: "STRU", name: "ZST_AUDIT_FIELDS" },
          description: "Поля аудита",
        },
      ],
    },
  },
  "TABL:ZTAKT_ORDERS": {
    type: "TABL",
    name: "ZTAKT_ORDERS",
    packageName: "ZORDER_PKG",
    description: "Заголовки заказов клиентов",
    attributes: [],
    sections: [],
    ddic: {
      kind: "TABL",
      active: true,
      tabClass: "TRANSP",
      deliveryClass: "A",
      components: [
        {
          name: "MANDT",
          isKey: true,
          isInclude: false,
          dataElement: "MANDT",
          typeTarget: { type: "DTEL", name: "MANDT" },
          dataType: "CLNT",
          length: 3,
          description: "Мандант",
        },
        {
          name: "ORDER_ID",
          isKey: true,
          isInclude: false,
          dataElement: "ZDE_ORDER_ID",
          typeTarget: { type: "DTEL", name: "ZDE_ORDER_ID" },
          dataType: "CHAR",
          length: 10,
          description: "Номер заказа",
        },
        {
          name: "STATUS",
          isKey: false,
          isInclude: false,
          dataElement: "ZDE_ORDER_STATUS",
          typeTarget: { type: "DTEL", name: "ZDE_ORDER_STATUS" },
          dataType: "CHAR",
          length: 2,
          description: "Статус заказа",
        },
        {
          name: "NET_AMOUNT",
          isKey: false,
          isInclude: false,
          dataElement: "ZDE_NET_AMOUNT",
          typeTarget: { type: "DTEL", name: "ZDE_NET_AMOUNT" },
          dataType: "DEC",
          length: 13,
          decimals: 2,
          description: "Сумма нетто",
        },
      ],
    },
  },
  "DTEL:ZDE_ORDER_STATUS": {
    type: "DTEL",
    name: "ZDE_ORDER_STATUS",
    packageName: "ZORDER_PKG",
    description: "Статус обработки заказа клиента",
    attributes: [],
    sections: [],
    ddic: {
      kind: "DTEL",
      active: true,
      dataElement: {
        domainName: "ZDO_ORDER_STATUS",
        dataType: "CHAR",
        length: 2,
        decimals: 0,
        searchHelp: "ZSH_ORDER_STATUS",
        labels: [
          { kind: "SHORT", length: 10, text: "Статус" },
          { kind: "MEDIUM", length: 20, text: "Статус заказа" },
          { kind: "LONG", length: 40, text: "Статус обработки заказа" },
          { kind: "HEADING", length: 15, text: "Статус" },
        ],
      },
    },
  },
  "DOMA:ZDO_ORDER_STATUS": {
    type: "DOMA",
    name: "ZDO_ORDER_STATUS",
    packageName: "ZORDER_PKG",
    description: "Домен допустимых статусов заказа",
    attributes: [],
    sections: [],
    ddic: {
      kind: "DOMA",
      active: true,
      domain: {
        dataType: "CHAR",
        length: 2,
        outputLength: 2,
        lowercase: false,
        signFlag: false,
        valueTable: "ZTAKT_STATUS_T",
        fixedValues: [
          { low: "NW", description: "Новый заказ" },
          { low: "IP", description: "В обработке" },
          { low: "SH", description: "Отгружен" },
          { low: "CL", description: "Закрыт" },
        ],
      },
    },
  },
  "DOMA:ZDO_ORDER_NOTE": {
    type: "DOMA",
    name: "ZDO_ORDER_NOTE",
    packageName: "ZORDER_PKG",
    description: "Произвольный комментарий к заказу",
    attributes: [],
    sections: [],
    ddic: {
      kind: "DOMA",
      active: true,
      domain: {
        dataType: "CHAR",
        length: 60,
        outputLength: 60,
        lowercase: true,
        signFlag: false,
        fixedValues: [],
      },
    },
  },
  "TTYP:ZTT_ORDER_FULFILLMENT_ARCHIVE_EXTENDED": {
    type: "TTYP",
    name: "ZTT_ORDER_FULFILLMENT_ARCHIVE_EXTENDED",
    packageName: "ZORDER_ARCHIVE_LONG_PKG",
    description: "Расширенный табличный тип позиций архивного заказа для пакетной отгрузки",
    attributes: [],
    sections: [],
    ddic: {
      kind: "TTYP",
      active: true,
      tableType: {
        accessMode: "STANDARD",
        rowType: "ZST_ORDER_FULFILLMENT_ARCHIVE_ITEM",
        rowTarget: { type: "STRU", name: "ZST_ORDER_FULFILLMENT_ARCHIVE_ITEM" },
        keyDef: "USER_DEFINED",
        keyKind: "NON_UNIQUE",
        keyFields: [
          { fieldName: "ORDER_ID", dataElement: "ZDE_ORDER_ID", dataType: "CHAR", length: 10 },
          { fieldName: "ITEM_NO", dataElement: "ZDE_ITEM_NO", dataType: "NUMC", length: 6 },
        ],
      },
    },
  },
};

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function installDdicRpcHarness(workspaceId: string) {
  class StubWebSocket {
    static readonly OPEN = 1;
    readyState = 1;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onopen: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {}
  }

  useSapStore.getState().setAutoNotifyChat(false);
  useSapStore.getState().disposeWorkspace(workspaceId);

  const wsStub = stubGlobal("WebSocket", StubWebSocket as unknown as typeof WebSocket);
  const fetchStub = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = decodeURIComponent((url.split("/rpc/")[1] ?? "").split("?")[0] ?? "");
    let params: Record<string, unknown> = {};
    if (typeof init?.body === "string") {
      try {
        const parsed = JSON.parse(init.body) as { params?: Record<string, unknown> };
        params = parsed.params ?? {};
      } catch {
        params = {};
      }
    }

    if (method === "sap.context") {
      return jsonOk({
        workspace: WORKSPACE,
        attachable: null,
        availableProfiles: [WORKSPACE.profile],
      });
    }
    if (method === "sap.profiles.available") {
      return jsonOk({ profiles: [WORKSPACE.profile] });
    }
    if (method === "sap.workspacePackages") {
      return jsonOk({
        total: 1,
        incomplete: false,
        hierarchyIncomplete: false,
        pageSize: 50,
        groupOffset: 0,
        groupTotal: 1,
        groups: [{ name: "ZORDER_PKG", objects: [] }],
        contents: null,
        version: 1,
        generation: 1,
        failures: [],
        stale: [],
        summaries: [],
      });
    }
    if (method === "sap.bridge.health") {
      return jsonOk({ status: "ok", available: 10, total: 10 });
    }
    if (method === "sap.objectDetails") {
      const object = params.object as { type?: string; name?: string } | undefined;
      const rawType = (object?.type ?? "").toUpperCase();
      const normType = rawType === "STRUCTURE" ? "STRU" : rawType;
      const key = `${normType}:${(object?.name ?? "").toUpperCase()}`;
      const found = DETAILS_BY_KEY[key];
      if (!found) {
        return new Response(
          JSON.stringify({ ok: false, code: "not_found", error: `Not found: ${key}` }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      return jsonOk(found);
    }
    if (method === "sap.whereUsed") {
      return jsonOk({
        hits: [
          {
            objectType: "CLAS",
            objectName: "ZCL_ORDER_SERVICE",
            snippets: [{ lineNumber: 42, snippet: "DATA lv_status TYPE zdo_order_status." }],
          },
        ],
      });
    }
    if (method === "sap.view.openInspector") {
      const name = String(params.name ?? "");
      return jsonOk({
        viewId: `wu-${name}`,
        document: {
          viewKind: "whereUsed",
          objectType: String(params.objectType ?? "DOMA"),
          objectName: name,
          whereUsed: {
            hits: [
              {
                objectType: "CLAS",
                objectName: "ZCL_ORDER_SERVICE",
                snippets: [{ lineNumber: 42, snippet: "DATA lv_status TYPE zdo_order_status." }],
              },
            ],
          },
        },
      });
    }
    if (method === "sap.view.openTable" || method === "sap.table.data") {
      const tableName = String(params.name ?? params.table ?? "ZTAKT_ORDERS");
      return jsonOk({
        viewId: `table-${tableName}`,
        document: {
          tableName,
          kind: "table",
          mode: "data",
          definition: [
            { fieldname: "MANDT", keyflag: "X", datatype: "CLNT", leng: 3 },
            { fieldname: "ORDER_ID", keyflag: "X", datatype: "CHAR", leng: 10 },
          ],
          data: {
            fields: ["MANDT", "ORDER_ID"],
            rows: [{ MANDT: "100", ORDER_ID: "0000000001" }],
            total: 1,
          },
        },
      });
    }
    return jsonOk({});
  });

  return {
    [Symbol.dispose]: () => {
      fetchStub[Symbol.dispose]();
      wsStub[Symbol.dispose]();
    },
  };
}

function applyTheme(mode: "light" | "dark", workspaceId: string): Disposable {
  document.documentElement.dataset.themeId = "takt-classic";
  document.documentElement.classList.toggle("dark", mode === "dark");
  return {
    [Symbol.dispose]: () => {
      useSapStore.getState().disposeWorkspace(workspaceId);
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    },
  };
}

function seedRepositoryEntries(workspaceId: string) {
  useSapStore.getState().setActiveWorkspace(workspaceId);
  useSapStore.getState().applyWorkspaceMutation(workspaceId, WORKSPACE);
  useSapStore.getState().navigateRepository(workspaceId);
  useSapStore.getState().patchRepositoryState(workspaceId, {
    search: {
      mask: "Z*",
      type: "all",
      typeGroup: "",
      query: "Z*",
      entries: [
        {
          type: "CLAS",
          name: "ZCL_ORDER_SERVICE",
          description: "Сервис расчёта заказов",
          packageName: "ZORDER_PKG",
        },
        {
          type: "TTYP",
          name: "ZTT_ORDER_ITEMS",
          description: "Позиции заказа (табличный тип)",
          packageName: "ZORDER_PKG",
        },
        {
          type: "TABL",
          name: "ZTAKT_ORDERS",
          description: "Заголовки заказов клиентов",
          packageName: "ZORDER_PKG",
        },
        {
          type: "STRU",
          name: "ZST_ORDER_ITEM",
          description: "Позиция заказа (структура)",
          packageName: "ZORDER_PKG",
        },
        {
          type: "DTEL",
          name: "ZDE_ORDER_STATUS",
          description: "Статус обработки заказа",
          packageName: "ZORDER_PKG",
        },
        {
          type: "DOMA",
          name: "ZDO_ORDER_STATUS",
          description: "Домен допустимых статусов",
          packageName: "ZORDER_PKG",
        },
        {
          type: "TRAN",
          name: "ZORD01",
          description: "Транзакция ведения заказов",
          packageName: "ZORDER_PKG",
        },
        {
          type: "MSAG",
          name: "ZORDER_MSG",
          description: "Класс сообщений сервиса заказов",
          packageName: "ZORDER_PKG",
        },
      ],
      limitReached: false,
      offset: 0,
    },
  });
}

describe("DDIC definition UI and object search actions", () => {
  it("renders visible row actions in object search, hides them for TRAN/MSAG with disabled menu explanation, and navigates TTYP -> STRU -> DTEL -> DOMA -> WhereUsed + Back/Forward", async () => {
    using _theme = applyTheme("light", TEST_WORKSPACE_ID);
    using _rpc = installDdicRpcHarness(TEST_WORKSPACE_ID);
    seedRepositoryEntries(TEST_WORKSPACE_ID);

    await using screen = await render(
      <TooltipProvider>
        <div
          className="flex h-[760px] w-[400px] flex-col overflow-hidden border border-border bg-background"
          data-testid="ddic-panel-400"
        >
          <SapRightPanel
            connection={CONNECTION}
            visible
            workspaceId={TEST_WORKSPACE_ID}
            workspaceRoot="/tmp/ws"
          />
        </div>
      </TooltipProvider>,
    );

    const codeButtons = document.querySelectorAll('[data-slot="sap-repo-row-action-code"]');
    const defButtons = document.querySelectorAll('[data-slot="sap-repo-row-action-definition"]');
    expect(codeButtons.length).toBe(1);
    expect(defButtons.length).toBe(5);
    expect(document.body.textContent).not.toContain("Недоступно");

    // Open «⋯» menu for TRAN ZORD01 and verify disabled explanation item.
    const tranTrigger = screen.getByRole("button", { name: "Действия для ZORD01" });
    await userEvent.click(tranTrigger);
    await expect.element(screen.getByText("Определение недоступно")).toBeVisible();
    await expect
      .element(screen.getByText("Просмотр определения недоступен для этого типа объекта"))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");

    // Click «Определение» on TTYP ZTT_ORDER_ITEMS (first definition button).
    await userEvent.click(defButtons[0]! as HTMLElement);
    await expect.element(screen.getByText("Свойства табличного типа")).toBeVisible();
    await expect.element(screen.getByText("Ключевые поля строки")).toBeVisible();

    // Navigate TTYP -> STRU via clickable rowTarget chip.
    const struLink = document.querySelector(
      '[data-ddic-link="STRU:ZST_ORDER_ITEM"]',
    ) as HTMLElement;
    expect(struLink).not.toBeNull();
    await userEvent.click(struLink);
    await expect.element(screen.getByText("Компоненты структуры")).toBeVisible();

    // Navigate STRU -> DTEL via component dataElement link.
    const dtelLink = document.querySelector(
      '[data-ddic-link="DTEL:ZDE_ORDER_STATUS"]',
    ) as HTMLElement;
    expect(dtelLink).not.toBeNull();
    await userEvent.click(dtelLink);
    await expect.element(screen.getByText("Подписи полей")).toBeVisible();

    // Navigate DTEL -> DOMA via domain chip.
    const domaLink = document.querySelector(
      '[data-ddic-link="DOMA:ZDO_ORDER_STATUS"]',
    ) as HTMLElement;
    expect(domaLink).not.toBeNull();
    await userEvent.click(domaLink);
    await expect.element(screen.getByText("Фиксированные значения")).toBeVisible();
    await expect.element(screen.getByText("Новый заказ")).toBeVisible();

    // Click «Где исп.» from DOMA.
    const whereUsedBtn = document.querySelector(
      '[data-slot="object-definition-where-used-button"]',
    ) as HTMLElement;
    expect(whereUsedBtn).not.toBeNull();
    await userEvent.click(whereUsedBtn);
    await expect.element(screen.getByText("ZCL_ORDER_SERVICE").first()).toBeVisible();

    // Step Back -> DOMA -> DTEL -> forward -> DOMA without losing forward stack.
    const backBtn = () =>
      document.querySelector('[data-slot="sap-nav-history-back"]') as HTMLButtonElement | null;
    const fwdBtn = () =>
      document.querySelector('[data-slot="sap-nav-history-forward"]') as HTMLButtonElement | null;

    await userEvent.click(backBtn()!);
    await expect.element(screen.getByText("Домен допустимых статусов заказа")).toBeVisible();
    expect(fwdBtn()?.disabled).toBe(false);

    await userEvent.click(backBtn()!);
    await expect.element(screen.getByText("Статус обработки заказа клиента")).toBeVisible();
    expect(fwdBtn()?.disabled).toBe(false);

    await userEvent.click(fwdBtn()!);
    await expect.element(screen.getByText("Домен допустимых статусов заказа")).toBeVisible();
  });

  it("navigates TABL -> SE16 and back to TABL definition with history controls in SapTablePane", async () => {
    using _theme = applyTheme("dark", TEST_WORKSPACE_ID);
    using _rpc = installDdicRpcHarness(TEST_WORKSPACE_ID);
    seedRepositoryEntries(TEST_WORKSPACE_ID);

    await using screen = await render(
      <TooltipProvider>
        <div
          className="flex h-[760px] w-[640px] flex-col overflow-hidden border border-border bg-background"
          data-testid="ddic-panel-640-dark"
        >
          <SapRightPanel
            connection={CONNECTION}
            visible
            workspaceId={TEST_WORKSPACE_ID}
            workspaceRoot="/tmp/ws"
          />
        </div>
      </TooltipProvider>,
    );

    // Open TABL ZTAKT_ORDERS (second definition button).
    const defButtons = document.querySelectorAll('[data-slot="sap-repo-row-action-definition"]');
    await userEvent.click(defButtons[1]! as HTMLElement);
    await expect.element(screen.getByText("Компоненты таблицы")).toBeVisible();

    const se16Button = document.querySelector(
      '[data-slot="object-definition-se16-button"]',
    ) as HTMLElement;
    expect(se16Button).not.toBeNull();
    await userEvent.click(se16Button);
    await expect.element(screen.getByRole("tablist", { name: "Режим таблицы SAP" })).toBeVisible();

    // History Back inside SapTablePane returns to TABL definition.
    const tableBackBtn = document.querySelector(
      '[data-slot="sap-nav-history-back"]',
    ) as HTMLButtonElement;
    expect(tableBackBtn).not.toBeNull();
    expect(tableBackBtn.disabled).toBe(false);
    await userEvent.click(tableBackBtn);
    await expect.element(screen.getByText("Компоненты таблицы")).toBeVisible();
  });

  it("renders Loading, Empty DOMA, Error+Retry, and Overflow without horizontal scroll at 400px in Light and Dark", async () => {
    for (const mode of ["light", "dark"] as const) {
      using _theme = applyTheme(mode, TEST_WORKSPACE_ID);

      // 1. Loading skeleton
      await using loadingScreen = await render(
        <TooltipProvider>
          <div className="flex h-[600px] w-[400px] flex-col overflow-hidden bg-background">
            <DdicDefinitionView
              details={null}
              error={null}
              isStructure={false}
              onClose={() => {}}
              onReload={() => {}}
              pending
              profile={WORKSPACE.profile}
              resolvedType="TTYP"
              target={{ type: "TTYP", name: "ZTT_ORDER_ITEMS" }}
              workspaceId={TEST_WORKSPACE_ID}
            />
          </div>
        </TooltipProvider>,
      );
      expect(
        loadingScreen.container.querySelector('[data-slot="ddic-definition-skeleton"]'),
      ).not.toBeNull();

      // 2. Empty DOMA (no extra "Открыть поиск" button)
      await using emptyScreen = await render(
        <TooltipProvider>
          <div className="flex h-[600px] w-[400px] flex-col overflow-hidden bg-background">
            <DdicDefinitionView
              details={DETAILS_BY_KEY["DOMA:ZDO_ORDER_NOTE"]!}
              error={null}
              isStructure={false}
              onClose={() => {}}
              onReload={() => {}}
              pending={false}
              profile={WORKSPACE.profile}
              resolvedType="DOMA"
              target={{ type: "DOMA", name: "ZDO_ORDER_NOTE" }}
              workspaceId={TEST_WORKSPACE_ID}
            />
          </div>
        </TooltipProvider>,
      );
      await expect.element(emptyScreen.getByText("Фиксированные значения не заданы")).toBeVisible();
      expect(emptyScreen.container.textContent).not.toContain("Открыть поиск");

      // 3. Error + Retry
      const onReload = vi.fn();
      await using errorScreen = await render(
        <TooltipProvider>
          <div className="flex h-[600px] w-[400px] flex-col overflow-hidden bg-background">
            <DdicDefinitionView
              details={null}
              error="Объект недоступен в контуре DEV"
              isStructure={false}
              onClose={() => {}}
              onReload={onReload}
              pending={false}
              profile={WORKSPACE.profile}
              resolvedType="TABL"
              target={{ type: "TABL", name: "ZTAKT_ORDERS" }}
              workspaceId={TEST_WORKSPACE_ID}
            />
          </div>
        </TooltipProvider>,
      );
      await userEvent.click(errorScreen.getByRole("button", { name: "Повторить" }));
      expect(onReload).toHaveBeenCalledTimes(1);

      // 4. Overflow at 400px: single-line subheader and zero horizontal scroll
      await using overflowScreen = await render(
        <TooltipProvider>
          <div className="flex h-[600px] w-[400px] flex-col overflow-hidden bg-background">
            <DdicDefinitionView
              details={DETAILS_BY_KEY["TTYP:ZTT_ORDER_FULFILLMENT_ARCHIVE_EXTENDED"]!}
              error={null}
              isStructure={false}
              nav={{
                openObjectDefinition: () => {},
                openTable: () => {},
                openInspector: () => {},
                openLocalFile: () => {},
                navigateHistoryBack: () => {},
                navigateHistoryForward: () => {},
                canNavigateBack: true,
                canNavigateForward: false,
              }}
              onClose={() => {}}
              onReload={() => {}}
              pending={false}
              profile={WORKSPACE.profile}
              resolvedType="TTYP"
              target={{ type: "TTYP", name: "ZTT_ORDER_FULFILLMENT_ARCHIVE_EXTENDED" }}
              workspaceId={TEST_WORKSPACE_ID}
            />
          </div>
        </TooltipProvider>,
      );
      const rootEl = overflowScreen.container.querySelector(
        '[data-slot="ddic-definition-view"]',
      ) as HTMLElement;
      const subheaderEl = overflowScreen.container.querySelector(
        "[data-surface-subheader]",
      ) as HTMLElement;
      expect(rootEl.scrollWidth).toBeLessThanOrEqual(rootEl.clientWidth);
      expect(subheaderEl.getBoundingClientRect().height).toBeLessThanOrEqual(42);
      expect(overflowScreen.container.textContent).not.toContain("DEV/100");
    }
  });
});
