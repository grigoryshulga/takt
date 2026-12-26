import type { KeyboardEvent } from "react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { ClassOverview, SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapDescriptionsPrepareResult,
  SapDescriptionsReadResult,
  SapDescriptionsSaveResult,
} from "../core/sapRpcTypes";
import {
  ClassDescriptionsEditor,
  DescriptionsDirtyBar,
  DescriptionsPreviewBody,
  DescriptionsSaveBanner,
  EMPTY_CLASS_DESCRIPTIONS_DRAFT,
  InlineDescriptionCell,
  MethodParametersDescriptionsSection,
  applyClassDescriptionDraft,
  applyComponentDescriptionDraft,
  applyParameterDescriptionDraft,
  buildDescriptionsPrepareParams,
  buildDescriptionsSaveParams,
  collectDescriptionChanges,
  componentReadOnlyReason,
  descriptionComponentKey,
  descriptionParameterKey,
  mergeMethodParameterRows,
  parameterReadOnlyReason,
  prepareClassDescriptions,
  readClassDescriptions,
  resolveDescriptionsEditability,
  saveClassDescriptions,
  shortParamDirection,
  stopInlineInputKeyDown,
  type ClassDescriptionsController,
  type ClassDescriptionsDraftState,
  type ClassDescriptionsPhase,
} from "./ClassDescriptionsEditor";
import { ClassMemberTable } from "./ClassMemberTable";
import { ClassOverviewPane, resolveOverviewKeyAction } from "./ClassOverviewPane";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function makeReadResult(
  overrides: Partial<SapDescriptionsReadResult> = {},
): SapDescriptionsReadResult {
  return {
    env: "DEV",
    system: "DEV",
    client: "800",
    objectType: "CLASS",
    objectName: "ZCL_ORDER_PROCESSOR",
    classDescription: "Обработчик заказов",
    packageName: "ZTAKT_CORE",
    supported: true,
    bridgeCapability: {
      classTexts: true,
      parameterTexts: true,
    },
    components: [
      {
        name: "CALCULATE_TOTAL",
        kind: "METHOD",
        visibility: "PUBLIC",
        description: "Расчёт итоговой суммы",
        editable: true,
      },
      {
        name: "MV_DISCOUNT_LIMIT",
        kind: "ATTRIBUTE",
        visibility: "PRIVATE",
        description: "Лимит скидки",
        editable: true,
      },
      {
        name: "TY_RESULT",
        kind: "TYPE",
        visibility: "PUBLIC",
        description: "Структура результата",
        editable: true,
      },
      {
        name: "ORDER_PROCESSED",
        kind: "EVENT",
        visibility: "PUBLIC",
        description: "Событие обработки заказа",
        editable: true,
      },
      {
        name: "IF_PROCESSOR~EXECUTE",
        kind: "METHOD",
        visibility: "PUBLIC",
        description: "Интерфейсный метод",
        interfaceName: "IF_PROCESSOR",
        editable: false,
      },
      {
        name: "MV_INHERITED",
        kind: "ATTRIBUTE",
        visibility: "PROTECTED",
        description: "Унаследованный атрибут",
        editable: false,
      },
    ],
    parameters: [
      {
        method: "CALCULATE_TOTAL",
        name: "IV_ORDER_ID",
        direction: "IMPORTING",
        typeName: "ZDE_ORDER_ID",
        description: "Идентификатор заказа",
        editable: true,
      },
      {
        method: "CALCULATE_TOTAL",
        name: "IV_DISCOUNT_PCT",
        direction: "IMPORTING",
        typeName: "ZDE_DISCOUNT",
        description: "Процент скидки",
        editable: true,
      },
      {
        method: "CALCULATE_TOTAL",
        name: "EV_NET_AMOUNT",
        direction: "EXPORTING",
        typeName: "NETWR",
        description: "Итоговая сумма нетто",
        editable: true,
      },
      {
        method: "CALCULATE_TOTAL",
        name: "RT_MESSAGES",
        direction: "RETURNING",
        typeName: "BAPIRET2_T",
        description: "Протокол проверки позиций",
        editable: true,
      },
      {
        method: "IF_PROCESSOR~EXECUTE",
        name: "IV_PAYLOAD",
        direction: "IMPORTING",
        typeName: "STRING",
        description: "Входные данные интерфейса",
        editable: false,
      },
    ],
    ...overrides,
  };
}

function makeController(options: {
  readonly data?: SapDescriptionsReadResult | null;
  readonly targetEnv?: SapEnvironment;
  readonly draft?: ClassDescriptionsDraftState;
  readonly phase?: ClassDescriptionsPhase;
  readonly prepared?: SapDescriptionsPrepareResult | null;
  readonly transportInput?: string;
  readonly actionError?: string | null;
  readonly readError?: string | null;
  readonly lastSaveResult?: SapDescriptionsSaveResult | null;
  readonly loading?: boolean;
}): ClassDescriptionsController {
  const data = options.data === undefined ? makeReadResult() : options.data;
  const targetEnv = options.targetEnv ?? "DEV";
  const draft = options.draft ?? EMPTY_CLASS_DESCRIPTIONS_DRAFT;
  const editability = resolveDescriptionsEditability(targetEnv, data);
  const collected = collectDescriptionChanges(data, draft, editability);

  const compMap = new Map(
    (data?.components ?? []).map((c) => [descriptionComponentKey(c.kind, c.name), c] as const),
  );
  const paramMap = new Map(
    (data?.parameters ?? []).map((p) => [descriptionParameterKey(p.method, p.name), p] as const),
  );

  return {
    targetEnv,
    objectType: "CLAS",
    objectName: data?.objectName ?? "ZCL_ORDER_PROCESSOR",
    state: {
      data,
      loading: options.loading ?? false,
      readError: options.readError ?? null,
      draft,
      phase: options.phase ?? "ready",
      prepared: options.prepared ?? null,
      transportInput: options.transportInput ?? options.prepared?.transport ?? "",
      actionError: options.actionError ?? null,
      lastSaveResult: options.lastSaveResult ?? null,
    },
    editability,
    collected,
    changedCount: collected.changedCount,
    getClassDescriptionValue: () => draft.classDescription ?? data?.classDescription ?? "",
    isClassDescriptionDirty: () =>
      editability.canEditClassTexts &&
      draft.classDescription !== undefined &&
      draft.classDescription !== (data?.classDescription ?? ""),
    setClassDescription: vi.fn(),
    getComponentMeta: (kind, name) => compMap.get(descriptionComponentKey(kind, name)),
    getComponentValue: (kind, name, fallback) => {
      const key = descriptionComponentKey(kind, name);
      if (key in draft.components) return draft.components[key] ?? "";
      return compMap.get(key)?.description ?? fallback ?? "";
    },
    isComponentDirty: (kind, name) => {
      const key = descriptionComponentKey(kind, name);
      const meta = compMap.get(key);
      return Boolean(
        editability.canEditClassTexts &&
        meta?.editable &&
        draft.components[key] !== undefined &&
        draft.components[key] !== meta.description,
      );
    },
    canEditComponent: (kind, name) => {
      const meta = compMap.get(descriptionComponentKey(kind, name));
      return Boolean(editability.canEditClassTexts && meta?.editable);
    },
    getComponentReadOnlyReason: (kind, name) =>
      componentReadOnlyReason(editability, compMap.get(descriptionComponentKey(kind, name))),
    setComponentDescription: vi.fn(),
    getMethodParameters: (method) =>
      (data?.parameters ?? []).filter(
        (p) => p.method.trim().toUpperCase() === method.trim().toUpperCase(),
      ),
    getParameterMeta: (method, name) => paramMap.get(descriptionParameterKey(method, name)),
    getParameterValue: (method, name, fallback) => {
      const key = descriptionParameterKey(method, name);
      if (key in draft.parameters) return draft.parameters[key] ?? "";
      return paramMap.get(key)?.description ?? fallback ?? "";
    },
    isParameterDirty: (method, name) => {
      const key = descriptionParameterKey(method, name);
      const meta = paramMap.get(key);
      return Boolean(
        editability.canEditParameterTexts &&
        meta?.editable &&
        draft.parameters[key] !== undefined &&
        draft.parameters[key] !== meta.description,
      );
    },
    canEditParameter: (method, name) => {
      const meta = paramMap.get(descriptionParameterKey(method, name));
      return Boolean(editability.canEditParameterTexts && meta?.editable);
    },
    getParameterReadOnlyReason: (method, name) =>
      parameterReadOnlyReason(editability, paramMap.get(descriptionParameterKey(method, name))),
    setParameterDescription: vi.fn(),
    resetAll: vi.fn(),
    setTransportInput: vi.fn(),
    prepareSave: vi.fn(() => Promise.resolve(null)),
    confirmSave: vi.fn(() => Promise.resolve(null)),
    closePreview: vi.fn(),
    dismissSaveBanner: vi.fn(),
    reload: vi.fn(() => Promise.resolve(data)),
  };
}

function makeMockClient(
  handler: (method: string, params: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("unused")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

const sampleOverview: ClassOverview = {
  name: "ZCL_ORDER_PROCESSOR",
  description: "Обработчик заказов",
  packageName: "ZTAKT_CORE",
  methods: [
    {
      name: "CALCULATE_TOTAL",
      exposure: "PUBLIC",
      description: "Расчёт итоговой суммы",
      declaration:
        "METHODS calculate_total IMPORTING iv_order_id TYPE zde_order_id iv_discount_pct TYPE zde_discount EXPORTING ev_net_amount TYPE netwr RETURNING VALUE(rt_messages) TYPE bapiret2_t.",
    },
  ],
  attributes: [
    {
      name: "MV_DISCOUNT_LIMIT",
      exposure: "PRIVATE",
      description: "Лимит скидки",
      declaration: "DATA mv_discount_limit TYPE p LENGTH 5 DECIMALS 2.",
    },
    {
      name: "MV_INHERITED",
      exposure: "PROTECTED",
      description: "Унаследованный атрибут",
      declaration: "DATA mv_inherited TYPE string.",
    },
  ],
  types: [
    {
      name: "TY_RESULT",
      exposure: "PUBLIC",
      description: "Структура результата",
      declaration: "TYPES ty_result TYPE string.",
    },
  ],
  events: [
    {
      name: "ORDER_PROCESSED",
      exposure: "PUBLIC",
      description: "Событие обработки заказа",
      declaration: "EVENTS order_processed.",
    },
  ],
  aliases: [
    {
      name: "EXECUTE",
      exposure: "PUBLIC",
      declaration: "ALIASES execute FOR if_processor~execute.",
    },
  ],
};

describe("ClassDescriptionsEditor (DESCRIPTIONS_SUB #54)", () => {
  it("loads descriptions via sap.descriptions.read and never renders client/mandant in UI", async () => {
    const readResult = makeReadResult({ client: "888" });
    const calls: Array<{ method: string; params: unknown }> = [];
    const client = makeMockClient(async (method, params) => {
      calls.push({ method, params });
      return readResult;
    });

    const loaded = await readClassDescriptions(client, {
      workspaceId: "ws-1",
      profileId: "prof-1",
      targetEnv: "DEV",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });

    expect(loaded).toEqual(readResult);
    expect(calls).toEqual([
      {
        method: "sap.descriptions.read",
        params: {
          workspaceId: "ws-1",
          profileId: "prof-1",
          targetEnv: "DEV",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
        },
      },
    ]);

    const controller = makeController({ data: readResult });
    const html = renderToStaticMarkup(<ClassDescriptionsEditor controller={controller} />);
    expect(html).toContain("ZCL_ORDER_PROCESSOR");
    expect(html).toContain("Обработчик заказов");
    expect(html).toContain("Параметры метода");
    expect(html).toContain("IV_ORDER_ID");
    expect(html).not.toContain("888");
    expect(html).not.toContain("QAS");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("tracks inline edits for class, components, and parameters, computes changedCount, and resets cleanly", () => {
    const data = makeReadResult();
    const editability = resolveDescriptionsEditability("DEV", data);

    let draft = EMPTY_CLASS_DESCRIPTIONS_DRAFT;
    draft = applyClassDescriptionDraft(draft, data.classDescription ?? "", "Обработчик заказов v2");
    draft = applyComponentDescriptionDraft(
      draft,
      "ATTRIBUTE",
      "MV_DISCOUNT_LIMIT",
      "Лимит скидки",
      "Максимальный процент скидки",
    );
    draft = applyParameterDescriptionDraft(
      draft,
      "CALCULATE_TOTAL",
      "IV_DISCOUNT_PCT",
      "Процент скидки",
      "Процент скидки (макс. 25%)",
    );
    draft = applyParameterDescriptionDraft(
      draft,
      "CALCULATE_TOTAL",
      "EV_NET_AMOUNT",
      "Итоговая сумма нетто",
      "Итоговая сумма нетто с учётом скидки",
    );

    const collected = collectDescriptionChanges(data, draft, editability);
    expect(collected.changedCount).toBe(4);
    expect(collected.classDescription).toBe("Обработчик заказов v2");
    expect(collected.components).toEqual([
      {
        name: "MV_DISCOUNT_LIMIT",
        kind: "ATTRIBUTE",
        description: "Максимальный процент скидки",
      },
    ]);
    expect(collected.parameters).toEqual([
      {
        method: "CALCULATE_TOTAL",
        name: "IV_DISCOUNT_PCT",
        description: "Процент скидки (макс. 25%)",
      },
      {
        method: "CALCULATE_TOTAL",
        name: "EV_NET_AMOUNT",
        description: "Итоговая сумма нетто с учётом скидки",
      },
    ]);

    // Reverting one parameter back to baseline reduces changedCount
    const reverted = applyParameterDescriptionDraft(
      draft,
      "CALCULATE_TOTAL",
      "EV_NET_AMOUNT",
      "Итоговая сумма нетто",
      "Итоговая сумма нетто",
    );
    expect(collectDescriptionChanges(data, reverted, editability).changedCount).toBe(3);

    // Render dirty badges and bottom bar
    const controller = makeController({ data, draft });
    const editorHtml = renderToStaticMarkup(<ClassDescriptionsEditor controller={controller} />);
    const dirtyBarHtml = renderToStaticMarkup(<DescriptionsDirtyBar controller={controller} />);

    expect(editorHtml).toContain('data-slot="description-dirty-badge"');
    expect(editorHtml).toContain("изменено");
    expect(dirtyBarHtml).toContain('data-slot="descriptions-dirty-bar"');
    expect(dirtyBarHtml).toContain("Изменено описаний:");
    expect(dirtyBarHtml).toContain(">4<");
    expect(dirtyBarHtml).toContain("DESCRIPTIONS_SUB");
    expect(dirtyBarHtml).toContain("Сбросить");
    expect(dirtyBarHtml).toContain("Превью и сохранить");
    expect(dirtyBarHtml).not.toMatch(/border-l-[234]/);
  });

  it("enforces editable: false and bridgeCapability guards (classTexts, parameterTexts, supported)", () => {
    const data = makeReadResult();
    const editability = resolveDescriptionsEditability("DEV", data);

    // Attempting to edit editable:false elements is ignored by collectDescriptionChanges
    const forbiddenDraft: ClassDescriptionsDraftState = {
      components: {
        [descriptionComponentKey("METHOD", "IF_PROCESSOR~EXECUTE")]: "Попытка изменить интерфейс",
        [descriptionComponentKey("ATTRIBUTE", "MV_INHERITED")]: "Попытка изменить унаследованный",
      },
      parameters: {
        [descriptionParameterKey("IF_PROCESSOR~EXECUTE", "IV_PAYLOAD")]: "Попытка изменить",
      },
    };
    expect(collectDescriptionChanges(data, forbiddenDraft, editability).changedCount).toBe(0);

    const controller = makeController({ data });
    expect(controller.canEditComponent("METHOD", "IF_PROCESSOR~EXECUTE")).toBe(false);
    expect(controller.getComponentReadOnlyReason("METHOD", "IF_PROCESSOR~EXECUTE")).toContain(
      "IF_PROCESSOR",
    );
    expect(controller.canEditComponent("ATTRIBUTE", "MV_INHERITED")).toBe(false);
    expect(controller.getComponentReadOnlyReason("ATTRIBUTE", "MV_INHERITED")).toContain(
      "только чтение",
    );
    expect(controller.canEditParameter("IF_PROCESSOR~EXECUTE", "IV_PAYLOAD")).toBe(false);

    // bridgeCapability.classTexts: false blocks class/components, allows parameters
    const noClassTextsData = makeReadResult({
      bridgeCapability: { classTexts: false, parameterTexts: true },
    });
    const noClassTextsEdit = resolveDescriptionsEditability("DEV", noClassTextsData);
    expect(noClassTextsEdit.canEditClassTexts).toBe(false);
    expect(noClassTextsEdit.canEditParameterTexts).toBe(true);
    const noClassTextsHtml = renderToStaticMarkup(
      <ClassDescriptionsEditor controller={makeController({ data: noClassTextsData })} />,
    );
    expect(noClassTextsHtml).toContain('data-slot="descriptions-capability-alert"');
    expect(noClassTextsHtml).toContain("classTexts: false");

    // bridgeCapability.parameterTexts: false blocks parameters, allows class/components
    const noParamTextsData = makeReadResult({
      bridgeCapability: { classTexts: true, parameterTexts: false },
    });
    const noParamTextsEdit = resolveDescriptionsEditability("DEV", noParamTextsData);
    expect(noParamTextsEdit.canEditClassTexts).toBe(true);
    expect(noParamTextsEdit.canEditParameterTexts).toBe(false);
    const noParamTextsHtml = renderToStaticMarkup(
      <ClassDescriptionsEditor controller={makeController({ data: noParamTextsData })} />,
    );
    expect(noParamTextsHtml).toContain("parameterTexts: false");

    // supported: false blocks everything
    const unsupportedData = makeReadResult({ supported: false });
    const unsupportedEdit = resolveDescriptionsEditability("DEV", unsupportedData);
    expect(unsupportedEdit.canEditAny).toBe(false);
    const unsupportedHtml = renderToStaticMarkup(
      <ClassDescriptionsEditor controller={makeController({ data: unsupportedData })} />,
    );
    expect(unsupportedHtml).toContain('data-slot="descriptions-readonly-alert"');
    expect(unsupportedHtml).not.toContain('data-slot="description-inline-input"');
  });

  it("locks editing completely in TEST and PRD environments", () => {
    for (const env of ["TEST", "PRD"] as const) {
      const data = makeReadResult({ env });
      const editability = resolveDescriptionsEditability(env, data);
      expect(editability.isDevEnv).toBe(false);
      expect(editability.canEditAny).toBe(false);
      expect(editability.globalReadOnlyReason).toContain("только в DEV");

      const controller = makeController({ data, targetEnv: env });
      const html = renderToStaticMarkup(<ClassDescriptionsEditor controller={controller} />);
      expect(html).toContain('data-slot="descriptions-readonly-alert"');
      expect(html).toContain("Редактирование описаний доступно только в DEV.");
      expect(html).not.toContain('data-slot="description-inline-input"');
      expect(html).not.toContain("QAS");
    }
  });

  it("executes two-step prepare -> preview -> save flow with SapCardProgressOverlay and verification badges", async () => {
    const data = makeReadResult();
    const editability = resolveDescriptionsEditability("DEV", data);
    const draft = applyParameterDescriptionDraft(
      EMPTY_CLASS_DESCRIPTIONS_DRAFT,
      "CALCULATE_TOTAL",
      "IV_DISCOUNT_PCT",
      "Процент скидки",
      "Процент скидки (макс. 25%)",
    );
    const collected = collectDescriptionChanges(data, draft, editability);

    const preparedResult: SapDescriptionsPrepareResult = {
      operationId: "op-desc-1",
      status: "prepared",
      env: "DEV",
      system: "DEV",
      client: "888",
      objectType: "CLASS",
      objectName: "ZCL_ORDER_PROCESSOR",
      confirmation: "confirm-token-1",
      transport: "DEVK904812",
      ctsScope: "workbench",
      changes: collected.changes,
      changedCount: collected.changedCount,
      bridgeCapability: { classTexts: true, parameterTexts: true },
      plan: { step: "descriptions" },
    };

    const saveResult: SapDescriptionsSaveResult = {
      operationId: "op-desc-1",
      status: "saved",
      env: "DEV",
      system: "DEV",
      client: "888",
      objectType: "CLASS",
      objectName: "ZCL_ORDER_PROCESSOR",
      textsVerified: true,
      transportVerified: true,
      transport: "DEVK904812",
      result: { ok: true },
    };

    const calls: Array<{ method: string; params: unknown }> = [];
    const client = makeMockClient(async (method, params) => {
      calls.push({ method, params });
      if (method === "sap.descriptions.prepare") return preparedResult;
      if (method === "sap.descriptions.save") return saveResult;
      throw new Error(`Unexpected method ${method}`);
    });

    const prepareParams = buildDescriptionsPrepareParams({
      workspaceId: "ws-1",
      targetEnv: "DEV",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      collected,
    });
    const prepared = await prepareClassDescriptions(client, prepareParams);
    expect(prepared.operationId).toBe("op-desc-1");
    expect(calls[0]).toEqual({
      method: "sap.descriptions.prepare",
      params: {
        workspaceId: "ws-1",
        targetEnv: "DEV",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_PROCESSOR",
        parameters: [
          {
            method: "CALCULATE_TOTAL",
            name: "IV_DISCOUNT_PCT",
            description: "Процент скидки (макс. 25%)",
          },
        ],
      },
    });

    // Preparing overlay
    const preparingHtml = renderToStaticMarkup(
      <ClassDescriptionsEditor controller={makeController({ data, draft, phase: "preparing" })} />,
    );
    expect(preparingHtml).toContain('data-slot="sap-card-progress-overlay"');
    expect(preparingHtml).toContain("Подготовка изменений описаний");

    // Preview diff body (before -> after, ctsScope, transport, no mandant)
    const previewHtml = renderToStaticMarkup(
      <DescriptionsPreviewBody
        actionError={null}
        objectName="ZCL_ORDER_PROCESSOR"
        onTransportChange={() => {}}
        prepared={prepared}
        saving={false}
        transportInput="DEVK904812"
      />,
    );
    expect(previewHtml).toContain('data-slot="descriptions-diff-list"');
    expect(previewHtml).toContain("CALCULATE_TOTAL → IV_DISCOUNT_PCT");
    expect(previewHtml).toContain("Процент скидки");
    expect(previewHtml).toContain("Процент скидки (макс. 25%)");
    expect(previewHtml).toContain("CTS: workbench");
    expect(previewHtml).toContain("DEVK904812");
    expect(previewHtml).not.toContain("888");
    expect(previewHtml).not.toMatch(/border-l-[234]/);

    // Saving overlay inside preview body
    const savingHtml = renderToStaticMarkup(
      <DescriptionsPreviewBody
        actionError={null}
        objectName="ZCL_ORDER_PROCESSOR"
        onTransportChange={() => {}}
        prepared={prepared}
        saving
        transportInput="DEVK904812"
      />,
    );
    expect(savingHtml).toContain('data-slot="sap-card-progress-overlay"');
    expect(savingHtml).toContain("Сохранение описаний в DEV");

    // Save RPC call
    const saveParams = buildDescriptionsSaveParams({
      workspaceId: "ws-1",
      targetEnv: "DEV",
      prepared,
      transport: "DEVK904812",
    });
    const saved = await saveClassDescriptions(client, saveParams);
    expect(saved.textsVerified).toBe(true);
    expect(saved.transportVerified).toBe(true);
    expect(calls[1]).toEqual({
      method: "sap.descriptions.save",
      params: {
        workspaceId: "ws-1",
        targetEnv: "DEV",
        operationId: "op-desc-1",
        confirmation: "confirm-token-1",
        confirmed: true,
        transport: "DEVK904812",
      },
    });

    // Verification banner
    const bannerHtml = renderToStaticMarkup(<DescriptionsSaveBanner result={saved} />);
    expect(bannerHtml).toContain('data-slot="descriptions-save-banner"');
    expect(bannerHtml).toContain("Тексты проверены");
    expect(bannerHtml).toContain("Транспорт проверен");
    expect(bannerHtml).toContain("DEVK904812");
    expect(bannerHtml).not.toContain("888");
  });

  it("integrates with ClassMemberTable, MethodParametersDescriptionsSection, and ClassOverviewPane with keyboard isolation", () => {
    const data = makeReadResult();
    const draft = applyComponentDescriptionDraft(
      EMPTY_CLASS_DESCRIPTIONS_DRAFT,
      "ATTRIBUTE",
      "MV_DISCOUNT_LIMIT",
      "Лимит скидки",
      "Новый лимит скидки",
    );
    const controller = makeController({ data, draft });

    // ClassMemberTable without descriptions stays backward compatible
    const staticTableHtml = renderToStaticMarkup(
      <ClassMemberTable
        items={sampleOverview.attributes ?? []}
        kind="ATTRIBUTE"
        onSelect={() => {}}
        overview={sampleOverview}
        selectedName=""
        totalCount={2}
      />,
    );
    expect(staticTableHtml).toContain('data-slot="class-member-table"');
    expect(staticTableHtml).toContain("Лимит скидки");
    expect(staticTableHtml).not.toContain('data-slot="description-inline-input"');

    // ClassMemberTable with descriptions renders inline input + dirty badge + readonly inherited cell
    const editableTableHtml = renderToStaticMarkup(
      <ClassMemberTable
        descriptions={controller}
        items={sampleOverview.attributes ?? []}
        kind="ATTRIBUTE"
        onSelect={() => {}}
        overview={sampleOverview}
        selectedName=""
        totalCount={2}
      />,
    );
    expect(editableTableHtml).toContain('data-slot="description-inline-input"');
    expect(editableTableHtml).toContain("Новый лимит скидки");
    expect(editableTableHtml).toContain("изменено");
    expect(editableTableHtml).toContain('data-slot="description-readonly-cell"');

    // MethodParametersDescriptionsSection matches 5.9 layout and direction short codes
    expect(shortParamDirection("IMPORTING")).toBe("IMP");
    expect(shortParamDirection("EXPORTING")).toBe("EXP");
    expect(shortParamDirection("CHANGING")).toBe("CHG");
    expect(shortParamDirection("RETURNING")).toBe("RET");
    expect(shortParamDirection("EXCEPTION")).toBe("EXC");

    const mergedRows = mergeMethodParameterRows("CALCULATE_TOTAL", [], controller);
    expect(mergedRows).toHaveLength(4);
    const paramsHtml = renderToStaticMarkup(
      <MethodParametersDescriptionsSection
        controller={controller}
        methodName="CALCULATE_TOTAL"
        parsedParameters={[]}
      />,
    );
    expect(paramsHtml).toContain('data-slot="method-parameters-section"');
    expect(paramsHtml).toContain('data-slot="method-parameters-table"');
    expect(paramsHtml).toContain("Параметры метода");
    expect(paramsHtml).toContain("CALCULATE_TOTAL");
    expect(paramsHtml).toContain("IMP");
    expect(paramsHtml).toContain("EXP");
    expect(paramsHtml).toContain("RET");
    expect(paramsHtml).toContain('data-slot="description-inline-input"');

    // Keyboard isolation: stopInlineInputKeyDown stops propagation so ClassOverviewPane.handleKeyDown does not intercept Enter / Arrow keys
    const stopPropagation = vi.fn();
    stopInlineInputKeyDown({
      key: "Enter",
      stopPropagation,
    } as unknown as KeyboardEvent<HTMLInputElement>);
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    // InlineDescriptionCell renders input with aria-label
    const cellHtml = renderToStaticMarkup(
      <InlineDescriptionCell
        ariaLabel="Описание параметра"
        dirty
        editable
        value="Тестовое описание"
      />,
    );
    expect(cellHtml).toContain('data-slot="description-inline-input"');
    expect(cellHtml).toContain("изменено");

    // ClassOverviewPane uses unified compact layout without separate Описания tab or duplicate toolbars
    const paneHtml = renderToStaticMarkup(
      <ClassOverviewPane
        client={makeMockClient(() => Promise.reject(new Error("ssr")))}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          overview: sampleOverview,
        }}
        initialTab="methods"
        onNavigateObject={() => {}}
        onOpenSource={() => {}}
        onOpenUnit={() => {}}
        reloadToken={0}
        workspaceId="ws-1"
      />,
    );
    expect(paneHtml).not.toContain('data-tab-id="descriptions"');
    expect(paneHtml).not.toContain("Весь код");
    expect(paneHtml).not.toContain("Unit-тесты");
    expect(paneHtml).toContain('data-slot="method-signature-panel"');
    expect(paneHtml).toContain("IV_ORDER_ID");
    expect(paneHtml).not.toMatch(/border-l-[234]/);

    // Overview keyboard action still works for list navigation
    expect(
      resolveOverviewKeyAction({
        key: "ArrowDown",
        targetTag: "DIV",
        itemCount: 3,
        currentIndex: 0,
      }),
    ).toEqual({ type: "select-index", index: 1 });
  });
});
