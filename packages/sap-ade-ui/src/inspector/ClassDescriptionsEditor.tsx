import {
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  formatSapLandscapeError,
  type ParsedMethodParameter,
  type SapEnvironment,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapDescriptionChange,
  SapDescriptionComponent,
  SapDescriptionComponentEdit,
  SapDescriptionComponentKind,
  SapDescriptionParameter,
  SapDescriptionParameterEdit,
  SapDescriptionsPrepareParams,
  SapDescriptionsPrepareResult,
  SapDescriptionsReadResult,
  SapDescriptionsSaveParams,
  SapDescriptionsSaveResult,
} from "../core/sapRpcTypes";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCardProgressOverlay } from "../core/ui/SapCardProgressOverlay";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapModal } from "../core/ui/SapModal";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export interface ClassDescriptionsDraftState {
  readonly classDescription?: string | undefined;
  readonly components: Readonly<Record<string, string>>;
  readonly parameters: Readonly<Record<string, string>>;
}

export const EMPTY_CLASS_DESCRIPTIONS_DRAFT: ClassDescriptionsDraftState = {
  components: {},
  parameters: {},
};

export interface ClassDescriptionsEditability {
  readonly isDevEnv: boolean;
  readonly isSupported: boolean;
  readonly canEditClassTexts: boolean;
  readonly canEditParameterTexts: boolean;
  readonly canEditAny: boolean;
  readonly globalReadOnlyReason: string | null;
  readonly classTextsReadOnlyReason: string | null;
  readonly parameterTextsReadOnlyReason: string | null;
}

export interface CollectedDescriptionChanges {
  readonly classDescription?: string | undefined;
  readonly components: readonly SapDescriptionComponentEdit[];
  readonly parameters: readonly SapDescriptionParameterEdit[];
  readonly changes: readonly SapDescriptionChange[];
  readonly changedCount: number;
}

export type DescriptionsFilterKind =
  | "all"
  | "METHOD"
  | "ATTRIBUTE"
  | "EVENT"
  | "TYPE"
  | "PARAMETERS"
  | "dirty";

export type ClassDescriptionsPhase =
  | "idle"
  | "loading"
  | "ready"
  | "preparing"
  | "preview"
  | "saving";

export interface ClassDescriptionsState {
  readonly data: SapDescriptionsReadResult | null;
  readonly loading: boolean;
  readonly readError: string | null;
  readonly draft: ClassDescriptionsDraftState;
  readonly phase: ClassDescriptionsPhase;
  readonly prepared: SapDescriptionsPrepareResult | null;
  readonly transportInput: string;
  readonly actionError: string | null;
  readonly lastSaveResult: SapDescriptionsSaveResult | null;
  readonly lastSaveSeq?: number | undefined;
}

export interface ClassDescriptionsController {
  readonly targetEnv: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly state: ClassDescriptionsState;
  readonly editability: ClassDescriptionsEditability;
  readonly collected: CollectedDescriptionChanges;
  readonly changedCount: number;
  readonly getClassDescriptionValue: () => string;
  readonly isClassDescriptionDirty: () => boolean;
  readonly setClassDescription: (value: string) => void;
  readonly getComponentMeta: (
    kind: SapDescriptionComponentKind,
    name: string,
  ) => SapDescriptionComponent | undefined;
  readonly getComponentValue: (
    kind: SapDescriptionComponentKind,
    name: string,
    fallback?: string | undefined,
  ) => string;
  readonly isComponentDirty: (kind: SapDescriptionComponentKind, name: string) => boolean;
  readonly canEditComponent: (kind: SapDescriptionComponentKind, name: string) => boolean;
  readonly getComponentReadOnlyReason: (
    kind: SapDescriptionComponentKind,
    name: string,
  ) => string | null;
  readonly setComponentDescription: (
    kind: SapDescriptionComponentKind,
    name: string,
    value: string,
  ) => void;
  readonly getMethodParameters: (methodName: string) => readonly SapDescriptionParameter[];
  readonly getParameterMeta: (
    methodName: string,
    paramName: string,
  ) => SapDescriptionParameter | undefined;
  readonly getParameterValue: (
    methodName: string,
    paramName: string,
    fallback?: string | undefined,
  ) => string;
  readonly isParameterDirty: (methodName: string, paramName: string) => boolean;
  readonly canEditParameter: (methodName: string, paramName: string) => boolean;
  readonly getParameterReadOnlyReason: (methodName: string, paramName: string) => string | null;
  readonly setParameterDescription: (methodName: string, paramName: string, value: string) => void;
  readonly resetAll: () => void;
  readonly setTransportInput: (value: string) => void;
  readonly prepareSave: () => Promise<SapDescriptionsPrepareResult | null>;
  readonly confirmSave: () => Promise<SapDescriptionsSaveResult | null>;
  readonly closePreview: () => void;
  readonly dismissActionError?: (() => void) | undefined;
  readonly dismissSaveBanner: () => void;
  readonly reload: () => Promise<SapDescriptionsReadResult | null>;
}

export function descriptionComponentKey(kind: string, name: string): string {
  return `${kind.trim().toUpperCase()}:${name.trim().toUpperCase()}`;
}

export function descriptionParameterKey(method: string, name: string): string {
  return `${method.trim().toUpperCase()}:${name.trim().toUpperCase()}`;
}

export function shortParamDirection(direction: string | null | undefined): string {
  const upper = String(direction ?? "")
    .trim()
    .toUpperCase();
  if (upper === "IMPORTING") return "IMP";
  if (upper === "EXPORTING") return "EXP";
  if (upper === "CHANGING") return "CHG";
  if (upper === "RETURNING") return "RET";
  if (upper === "EXCEPTION" || upper === "EXCEPTIONS" || upper === "RAISING") return "EXC";
  return upper || "-";
}

export function paramDirectionVariant(direction: string | null | undefined) {
  const short = shortParamDirection(direction);
  if (short === "IMP") return "info" as const;
  if (short === "EXP") return "warning" as const;
  if (short === "CHG") return "secondary" as const;
  if (short === "RET") return "success" as const;
  if (short === "EXC") return "error" as const;
  return "outline" as const;
}

export function componentKindLabel(kind: string | undefined): string {
  const upper = String(kind ?? "").toUpperCase();
  if (upper === "METHOD") return "Метод";
  if (upper === "ATTRIBUTE") return "Атрибут";
  if (upper === "EVENT") return "Событие";
  if (upper === "TYPE") return "Тип";
  return upper || "Элемент";
}

export function resolveDescriptionsEditability(
  targetEnv: SapEnvironment,
  data: SapDescriptionsReadResult | null,
): ClassDescriptionsEditability {
  const isDevEnv = targetEnv === "DEV";
  if (!isDevEnv) {
    const reason = "Редактирование описаний доступно только в DEV.";
    return {
      isDevEnv: false,
      isSupported: data?.supported === true,
      canEditClassTexts: false,
      canEditParameterTexts: false,
      canEditAny: false,
      globalReadOnlyReason: reason,
      classTextsReadOnlyReason: reason,
      parameterTextsReadOnlyReason: reason,
    };
  }

  if (!data) {
    return {
      isDevEnv: true,
      isSupported: false,
      canEditClassTexts: false,
      canEditParameterTexts: false,
      canEditAny: false,
      globalReadOnlyReason: null,
      classTextsReadOnlyReason: null,
      parameterTextsReadOnlyReason: null,
    };
  }

  if (!data.supported) {
    const reason = "Редактирование описаний не поддерживается текущим подключением SAP.";
    return {
      isDevEnv: true,
      isSupported: false,
      canEditClassTexts: false,
      canEditParameterTexts: false,
      canEditAny: false,
      globalReadOnlyReason: reason,
      classTextsReadOnlyReason: reason,
      parameterTextsReadOnlyReason: reason,
    };
  }

  const canEditClassTexts = data.bridgeCapability.classTexts;
  const canEditParameterTexts = data.bridgeCapability.parameterTexts;
  const classTextsReadOnlyReason = canEditClassTexts
    ? null
    : "Бридж не поддерживает редактирование описаний класса и компонентов (classTexts: false).";
  const parameterTextsReadOnlyReason = canEditParameterTexts
    ? null
    : "Бридж не поддерживает редактирование описаний параметров методов (parameterTexts: false).";

  const globalReadOnlyReason =
    !canEditClassTexts && !canEditParameterTexts
      ? "Бридж не поддерживает редактирование описаний (classTexts и parameterTexts недоступны)."
      : null;

  return {
    isDevEnv: true,
    isSupported: true,
    canEditClassTexts,
    canEditParameterTexts,
    canEditAny: canEditClassTexts || canEditParameterTexts,
    globalReadOnlyReason,
    classTextsReadOnlyReason,
    parameterTextsReadOnlyReason,
  };
}

export function componentReadOnlyReason(
  editability: ClassDescriptionsEditability,
  component: SapDescriptionComponent | undefined,
): string | null {
  if (editability.classTextsReadOnlyReason) return editability.classTextsReadOnlyReason;
  if (!component) return "Элемент недоступен для редактирования описаний.";
  if (component.editable) return null;
  if (component.interfaceName) {
    return `Элемент интерфейса ${component.interfaceName} (только чтение).`;
  }
  if (component.redefinition) {
    return "Переопределённый элемент (только чтение).";
  }
  return "Унаследованный или интерфейсный элемент (только чтение).";
}

export function parameterReadOnlyReason(
  editability: ClassDescriptionsEditability,
  parameter: SapDescriptionParameter | undefined,
): string | null {
  if (editability.parameterTextsReadOnlyReason) return editability.parameterTextsReadOnlyReason;
  if (!parameter) return "Параметр недоступен для редактирования описаний.";
  if (parameter.editable) return null;
  return "Унаследованный или интерфейсный элемент (только чтение).";
}

export function applyClassDescriptionDraft(
  draft: ClassDescriptionsDraftState,
  baseline: string,
  nextValue: string,
): ClassDescriptionsDraftState {
  if (nextValue === baseline) {
    if (draft.classDescription === undefined) return draft;
    return {
      components: draft.components,
      parameters: draft.parameters,
    };
  }
  return {
    ...draft,
    classDescription: nextValue,
  };
}

export function applyComponentDescriptionDraft(
  draft: ClassDescriptionsDraftState,
  kind: SapDescriptionComponentKind,
  name: string,
  baseline: string,
  nextValue: string,
): ClassDescriptionsDraftState {
  const key = descriptionComponentKey(kind, name);
  if (nextValue === baseline) {
    if (!(key in draft.components)) return draft;
    const nextComponents = { ...draft.components };
    delete nextComponents[key];
    return { ...draft, components: nextComponents };
  }
  return {
    ...draft,
    components: { ...draft.components, [key]: nextValue },
  };
}

export function applyParameterDescriptionDraft(
  draft: ClassDescriptionsDraftState,
  method: string,
  name: string,
  baseline: string,
  nextValue: string,
): ClassDescriptionsDraftState {
  const key = descriptionParameterKey(method, name);
  if (nextValue === baseline) {
    if (!(key in draft.parameters)) return draft;
    const nextParameters = { ...draft.parameters };
    delete nextParameters[key];
    return { ...draft, parameters: nextParameters };
  }
  return {
    ...draft,
    parameters: { ...draft.parameters, [key]: nextValue },
  };
}

export function collectDescriptionChanges(
  data: SapDescriptionsReadResult | null,
  draft: ClassDescriptionsDraftState,
  editability: ClassDescriptionsEditability,
): CollectedDescriptionChanges {
  if (!data || !editability.canEditAny) {
    return {
      components: [],
      parameters: [],
      changes: [],
      changedCount: 0,
    };
  }

  const changes: SapDescriptionChange[] = [];
  let classDescription: string | undefined;

  if (editability.canEditClassTexts && draft.classDescription !== undefined) {
    const baseline = data.classDescription ?? "";
    if (draft.classDescription !== baseline) {
      classDescription = draft.classDescription;
      changes.push({
        targetKind: "class",
        name: data.objectName,
        before: baseline,
        after: draft.classDescription,
      });
    }
  }

  const components: SapDescriptionComponentEdit[] = [];
  if (editability.canEditClassTexts) {
    for (const comp of data.components) {
      if (!comp.editable) continue;
      const key = descriptionComponentKey(comp.kind, comp.name);
      const nextValue = draft.components[key];
      if (nextValue !== undefined && nextValue !== comp.description) {
        components.push({
          name: comp.name,
          kind: comp.kind,
          description: nextValue,
        });
        changes.push({
          targetKind: "component",
          name: comp.name,
          kind: comp.kind,
          before: comp.description,
          after: nextValue,
        });
      }
    }
  }

  const parameters: SapDescriptionParameterEdit[] = [];
  if (editability.canEditParameterTexts) {
    for (const param of data.parameters) {
      if (!param.editable) continue;
      const key = descriptionParameterKey(param.method, param.name);
      const nextValue = draft.parameters[key];
      if (nextValue !== undefined && nextValue !== param.description) {
        parameters.push({
          method: param.method,
          name: param.name,
          description: nextValue,
        });
        changes.push({
          targetKind: "parameter",
          method: param.method,
          name: param.name,
          before: param.description,
          after: nextValue,
        });
      }
    }
  }

  return {
    ...(classDescription !== undefined ? { classDescription } : {}),
    components,
    parameters,
    changes,
    changedCount: changes.length,
  };
}

export function buildDescriptionsPrepareParams(input: {
  readonly workspaceId: string;
  readonly targetEnv: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly collected: CollectedDescriptionChanges;
  readonly transport?: string | undefined;
}): SapDescriptionsPrepareParams {
  const trimmedTransport = input.transport?.trim();
  return {
    workspaceId: input.workspaceId,
    targetEnv: input.targetEnv,
    objectType: input.objectType,
    objectName: input.objectName,
    ...(input.collected.classDescription !== undefined
      ? { classDescription: input.collected.classDescription }
      : {}),
    ...(input.collected.components.length > 0 ? { components: input.collected.components } : {}),
    ...(input.collected.parameters.length > 0 ? { parameters: input.collected.parameters } : {}),
    ...(trimmedTransport ? { transport: trimmedTransport } : {}),
  };
}

export function buildDescriptionsSaveParams(input: {
  readonly workspaceId: string;
  readonly targetEnv: SapEnvironment;
  readonly prepared: SapDescriptionsPrepareResult;
  readonly transport?: string | undefined;
}): SapDescriptionsSaveParams {
  const trimmedTransport = input.transport?.trim() || input.prepared.transport?.trim();
  return {
    workspaceId: input.workspaceId,
    targetEnv: input.targetEnv,
    operationId: input.prepared.operationId,
    confirmation: input.prepared.confirmation,
    confirmed: true,
    ...(trimmedTransport ? { transport: trimmedTransport } : {}),
  };
}

export async function readClassDescriptions(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly profileId?: string | undefined;
    readonly targetEnv: SapEnvironment;
    readonly objectType: string;
    readonly objectName: string;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<SapDescriptionsReadResult> {
  return client.request(
    "sap.descriptions.read",
    {
      workspaceId: input.workspaceId,
      ...(input.profileId ? { profileId: input.profileId } : {}),
      targetEnv: input.targetEnv,
      objectType: input.objectType,
      objectName: input.objectName,
    },
    {
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs: 30_000,
      caller: {
        surface: "editor",
        contributionId: "sap-inspect",
        workspaceId: input.workspaceId,
      },
    },
  );
}

export async function prepareClassDescriptions(
  client: SapApiClient,
  params: SapDescriptionsPrepareParams,
): Promise<SapDescriptionsPrepareResult> {
  return client.request("sap.descriptions.prepare", params, {
    timeoutMs: 30_000,
    caller: {
      surface: "editor",
      contributionId: "sap-inspect",
      workspaceId: params.workspaceId,
    },
  });
}

export async function saveClassDescriptions(
  client: SapApiClient,
  params: SapDescriptionsSaveParams,
): Promise<SapDescriptionsSaveResult> {
  return client.request("sap.descriptions.save", params, {
    timeoutMs: 45_000,
    caller: {
      surface: "editor",
      contributionId: "sap-inspect",
      workspaceId: params.workspaceId,
    },
  });
}

export function stopInlineInputKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
  event.stopPropagation();
}

export function useClassDescriptions(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly targetEnv: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly enabled?: boolean | undefined;
  readonly initialData?: SapDescriptionsReadResult | null | undefined;
}): ClassDescriptionsController {
  const {
    client,
    workspaceId,
    profileId,
    targetEnv,
    objectType,
    objectName,
    enabled = true,
    initialData = null,
  } = input;

  const [data, setData] = useState<SapDescriptionsReadResult | null>(initialData);
  const [loading, setLoading] = useState(Boolean(enabled && objectName.trim() && !initialData));
  const [readError, setReadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ClassDescriptionsDraftState>(EMPTY_CLASS_DESCRIPTIONS_DRAFT);
  const [phase, setPhase] = useState<ClassDescriptionsPhase>(
    initialData ? "ready" : enabled && objectName.trim() ? "loading" : "idle",
  );
  const [prepared, setPrepared] = useState<SapDescriptionsPrepareResult | null>(null);
  const [transportInput, setTransportInput] = useState("");
  const bannerScopeKey = `${workspaceId}\0${objectType}\0${objectName}`;
  const {
    value: actionErrorValue,
    set: setActionErrorBanner,
    clear: dismissActionError,
  } = useScopedBanner(bannerScopeKey);
  const actionError = actionErrorValue || null;
  const setActionError = useCallback(
    (next: string | null) => {
      setActionErrorBanner(next ?? "");
    },
    [setActionErrorBanner],
  );
  const {
    value: lastSaveResult,
    seq: lastSaveSeq,
    set: setLastSaveResult,
  } = useScopedRecord<SapDescriptionsSaveResult>(bannerScopeKey);

  const reload = useCallback(async (): Promise<SapDescriptionsReadResult | null> => {
    if (!enabled || !objectName.trim()) return null;
    setLoading(true);
    setReadError(null);
    try {
      const result = await readClassDescriptions(client, {
        workspaceId,
        profileId,
        targetEnv,
        objectType,
        objectName,
      });
      setData(result);
      setLoading(false);
      setPhase((current) => (current === "loading" || current === "idle" ? "ready" : current));
      return result;
    } catch (cause: unknown) {
      setReadError(
        formatSapLandscapeError(cause, targetEnv, "Не удалось загрузить описания объекта."),
      );
      setLoading(false);
      setPhase((current) => (current === "loading" ? "idle" : current));
      return null;
    }
  }, [client, enabled, objectName, objectType, profileId, targetEnv, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP object descriptions via sap.descriptions.read for the inspected class/interface
  useEffect(() => {
    if (!enabled || !objectName.trim() || initialData) return;
    const controller = new AbortController();
    void readClassDescriptions(client, {
      workspaceId,
      profileId,
      targetEnv,
      objectType,
      objectName,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setLoading(false);
        setReadError(null);
        setPhase("ready");
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setReadError(
          formatSapLandscapeError(cause, targetEnv, "Не удалось загрузить описания объекта."),
        );
        setLoading(false);
        setPhase("idle");
      });
    return () => controller.abort();
  }, [client, enabled, initialData, objectName, objectType, profileId, targetEnv, workspaceId]);

  const editability = useMemo(
    () => resolveDescriptionsEditability(targetEnv, data),
    [targetEnv, data],
  );

  const componentIndex = useMemo(() => {
    const map = new Map<string, SapDescriptionComponent>();
    for (const comp of data?.components ?? []) {
      map.set(descriptionComponentKey(comp.kind, comp.name), comp);
    }
    return map;
  }, [data]);

  const parameterIndex = useMemo(() => {
    const map = new Map<string, SapDescriptionParameter>();
    for (const param of data?.parameters ?? []) {
      map.set(descriptionParameterKey(param.method, param.name), param);
    }
    return map;
  }, [data]);

  const parametersByMethod = useMemo(() => {
    const map = new Map<string, SapDescriptionParameter[]>();
    for (const param of data?.parameters ?? []) {
      const key = param.method.trim().toUpperCase();
      const list = map.get(key) ?? [];
      list.push(param);
      map.set(key, list);
    }
    return map;
  }, [data]);

  const collected = useMemo(
    () => collectDescriptionChanges(data, draft, editability),
    [data, draft, editability],
  );

  const getClassDescriptionValue = useCallback(() => {
    if (draft.classDescription !== undefined) return draft.classDescription;
    return data?.classDescription ?? "";
  }, [data?.classDescription, draft.classDescription]);

  const isClassDescriptionDirty = useCallback(() => {
    return (
      editability.canEditClassTexts &&
      draft.classDescription !== undefined &&
      draft.classDescription !== (data?.classDescription ?? "")
    );
  }, [data?.classDescription, draft.classDescription, editability.canEditClassTexts]);

  const setClassDescription = useCallback(
    (value: string) => {
      if (!editability.canEditClassTexts) return;
      const baseline = data?.classDescription ?? "";
      setDraft((prev) => applyClassDescriptionDraft(prev, baseline, value));
      setActionError(null);
    },
    [data?.classDescription, editability.canEditClassTexts, setActionError],
  );

  const getComponentMeta = useCallback(
    (kind: SapDescriptionComponentKind, name: string) =>
      componentIndex.get(descriptionComponentKey(kind, name)),
    [componentIndex],
  );

  const getComponentValue = useCallback(
    (kind: SapDescriptionComponentKind, name: string, fallback?: string | undefined) => {
      const key = descriptionComponentKey(kind, name);
      if (key in draft.components) return draft.components[key] ?? "";
      const meta = componentIndex.get(key);
      if (meta) return meta.description;
      return fallback ?? "";
    },
    [componentIndex, draft.components],
  );

  const isComponentDirty = useCallback(
    (kind: SapDescriptionComponentKind, name: string) => {
      const key = descriptionComponentKey(kind, name);
      const meta = componentIndex.get(key);
      if (!meta || !meta.editable || !editability.canEditClassTexts) return false;
      const next = draft.components[key];
      return next !== undefined && next !== meta.description;
    },
    [componentIndex, draft.components, editability.canEditClassTexts],
  );

  const canEditComponent = useCallback(
    (kind: SapDescriptionComponentKind, name: string) => {
      const meta = componentIndex.get(descriptionComponentKey(kind, name));
      return Boolean(editability.canEditClassTexts && meta?.editable);
    },
    [componentIndex, editability.canEditClassTexts],
  );

  const getComponentReadOnlyReason = useCallback(
    (kind: SapDescriptionComponentKind, name: string) =>
      componentReadOnlyReason(editability, componentIndex.get(descriptionComponentKey(kind, name))),
    [componentIndex, editability],
  );

  const setComponentDescription = useCallback(
    (kind: SapDescriptionComponentKind, name: string, value: string) => {
      const meta = componentIndex.get(descriptionComponentKey(kind, name));
      if (!editability.canEditClassTexts || !meta?.editable) return;
      setDraft((prev) => applyComponentDescriptionDraft(prev, kind, name, meta.description, value));
      setActionError(null);
    },
    [componentIndex, editability.canEditClassTexts, setActionError],
  );

  const getMethodParameters = useCallback(
    (methodName: string): readonly SapDescriptionParameter[] =>
      parametersByMethod.get(methodName.trim().toUpperCase()) ?? [],
    [parametersByMethod],
  );

  const getParameterMeta = useCallback(
    (methodName: string, paramName: string) =>
      parameterIndex.get(descriptionParameterKey(methodName, paramName)),
    [parameterIndex],
  );

  const getParameterValue = useCallback(
    (methodName: string, paramName: string, fallback?: string | undefined) => {
      const key = descriptionParameterKey(methodName, paramName);
      if (key in draft.parameters) return draft.parameters[key] ?? "";
      const meta = parameterIndex.get(key);
      if (meta) return meta.description;
      return fallback ?? "";
    },
    [draft.parameters, parameterIndex],
  );

  const isParameterDirty = useCallback(
    (methodName: string, paramName: string) => {
      const key = descriptionParameterKey(methodName, paramName);
      const meta = parameterIndex.get(key);
      if (!meta || !meta.editable || !editability.canEditParameterTexts) return false;
      const next = draft.parameters[key];
      return next !== undefined && next !== meta.description;
    },
    [draft.parameters, editability.canEditParameterTexts, parameterIndex],
  );

  const canEditParameter = useCallback(
    (methodName: string, paramName: string) => {
      const meta = parameterIndex.get(descriptionParameterKey(methodName, paramName));
      return Boolean(editability.canEditParameterTexts && meta?.editable);
    },
    [editability.canEditParameterTexts, parameterIndex],
  );

  const getParameterReadOnlyReason = useCallback(
    (methodName: string, paramName: string) =>
      parameterReadOnlyReason(
        editability,
        parameterIndex.get(descriptionParameterKey(methodName, paramName)),
      ),
    [editability, parameterIndex],
  );

  const setParameterDescription = useCallback(
    (methodName: string, paramName: string, value: string) => {
      const meta = parameterIndex.get(descriptionParameterKey(methodName, paramName));
      if (!editability.canEditParameterTexts || !meta?.editable) return;
      setDraft((prev) =>
        applyParameterDescriptionDraft(prev, methodName, paramName, meta.description, value),
      );
      setActionError(null);
    },
    [editability.canEditParameterTexts, parameterIndex, setActionError],
  );

  const resetAll = useCallback(() => {
    setDraft(EMPTY_CLASS_DESCRIPTIONS_DRAFT);
    setPrepared(null);
    setActionError(null);
    setPhase(data ? "ready" : "idle");
  }, [data, setActionError]);

  const closePreview = useCallback(() => {
    if (phase === "saving") return;
    setPrepared(null);
    setActionError(null);
    setPhase(data ? "ready" : "idle");
  }, [data, phase, setActionError]);

  const dismissSaveBanner = useCallback(() => {
    setLastSaveResult(null);
  }, [setLastSaveResult]);

  const prepareSave = useCallback(async (): Promise<SapDescriptionsPrepareResult | null> => {
    if (collected.changedCount === 0 || !editability.canEditAny) return null;
    setPhase("preparing");
    setActionError(null);
    try {
      const params = buildDescriptionsPrepareParams({
        workspaceId,
        targetEnv,
        objectType,
        objectName,
        collected,
        transport: transportInput,
      });
      const result = await prepareClassDescriptions(client, params);
      setPrepared(result);
      setTransportInput(result.transport ?? transportInput);
      setPhase("preview");
      return result;
    } catch (cause: unknown) {
      setActionError(
        formatSapLandscapeError(cause, targetEnv, "Не удалось подготовить изменения описаний."),
      );
      setPhase(data ? "ready" : "idle");
      return null;
    }
  }, [
    client,
    collected,
    data,
    editability.canEditAny,
    objectName,
    objectType,
    setActionError,
    targetEnv,
    transportInput,
    workspaceId,
  ]);

  const confirmSave = useCallback(async (): Promise<SapDescriptionsSaveResult | null> => {
    if (!prepared) return null;
    setPhase("saving");
    setActionError(null);
    try {
      const params = buildDescriptionsSaveParams({
        workspaceId,
        targetEnv,
        prepared,
        transport: transportInput,
      });
      const saved = await saveClassDescriptions(client, params);
      setLastSaveResult(saved);
      setDraft(EMPTY_CLASS_DESCRIPTIONS_DRAFT);
      setPrepared(null);
      setPhase("ready");
      await reload();
      return saved;
    } catch (cause: unknown) {
      setActionError(formatSapLandscapeError(cause, targetEnv, "Не удалось сохранить описания."));
      setPhase("preview");
      return null;
    }
  }, [
    client,
    prepared,
    reload,
    setActionError,
    setLastSaveResult,
    targetEnv,
    transportInput,
    workspaceId,
  ]);

  const state: ClassDescriptionsState = useMemo(
    () => ({
      data,
      loading,
      readError,
      draft,
      phase,
      prepared,
      transportInput,
      actionError,
      lastSaveResult,
      lastSaveSeq,
    }),
    [
      actionError,
      data,
      draft,
      lastSaveResult,
      lastSaveSeq,
      loading,
      phase,
      prepared,
      readError,
      transportInput,
    ],
  );

  return useMemo(
    () => ({
      targetEnv,
      objectType,
      objectName,
      state,
      editability,
      collected,
      changedCount: collected.changedCount,
      getClassDescriptionValue,
      isClassDescriptionDirty,
      setClassDescription,
      getComponentMeta,
      getComponentValue,
      isComponentDirty,
      canEditComponent,
      getComponentReadOnlyReason,
      setComponentDescription,
      getMethodParameters,
      getParameterMeta,
      getParameterValue,
      isParameterDirty,
      canEditParameter,
      getParameterReadOnlyReason,
      setParameterDescription,
      resetAll,
      setTransportInput,
      prepareSave,
      confirmSave,
      closePreview,
      dismissActionError,
      dismissSaveBanner,
      reload,
    }),
    [
      canEditComponent,
      canEditParameter,
      closePreview,
      collected,
      confirmSave,
      dismissActionError,
      dismissSaveBanner,
      editability,
      getClassDescriptionValue,
      getComponentMeta,
      getComponentReadOnlyReason,
      getComponentValue,
      getMethodParameters,
      getParameterMeta,
      getParameterReadOnlyReason,
      getParameterValue,
      isClassDescriptionDirty,
      isComponentDirty,
      isParameterDirty,
      objectName,
      objectType,
      prepareSave,
      reload,
      resetAll,
      setClassDescription,
      setComponentDescription,
      setParameterDescription,
      state,
      targetEnv,
    ],
  );
}

export interface InlineDescriptionCellProps {
  readonly ariaLabel: string;
  readonly value: string;
  readonly editable: boolean;
  readonly dirty: boolean;
  readonly readOnlyReason?: string | null | undefined;
  readonly placeholder?: string | undefined;
  readonly onChange?: ((value: string) => void) | undefined;
}

export function InlineDescriptionCell({
  ariaLabel,
  value,
  editable,
  dirty,
  readOnlyReason,
  placeholder = "Добавить описание…",
  onChange,
}: InlineDescriptionCellProps) {
  if (!editable) {
    const content = (
      <div
        className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        data-readonly="true"
        data-slot="description-readonly-cell"
      >
        <span className="min-w-0 truncate">
          {value.trim() || <span className="text-muted-foreground/60">-</span>}
        </span>
        {readOnlyReason ? (
          <LockIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
        ) : null}
      </div>
    );
    return readOnlyReason ? <SapTooltip label={readOnlyReason}>{content}</SapTooltip> : content;
  }

  return (
    <div
      className="flex min-w-0 items-center gap-1.5"
      data-dirty={dirty || undefined}
      data-slot="description-inline-cell"
      onClick={(event) => event.stopPropagation()}
    >
      <input
        aria-label={ariaLabel}
        className={cn(
          "h-6 min-w-0 flex-1 rounded-[var(--control-radius)] border px-2 text-2xs text-foreground outline-none transition-colors placeholder:text-placeholder",
          dirty
            ? "border-warning/60 bg-background focus:border-warning"
            : "border-transparent bg-transparent hover:border-border/70 focus:border-ring focus:bg-background",
        )}
        data-slot="description-inline-input"
        onChange={(event) => onChange?.(event.currentTarget.value)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={stopInlineInputKeyDown}
        placeholder={placeholder}
        type="text"
        value={value}
      />
      {dirty ? (
        <SapBadge
          className="shrink-0"
          data-slot="description-dirty-badge"
          size="sm"
          variant="warning"
        >
          изменено
        </SapBadge>
      ) : null}
    </div>
  );
}

export interface MergedMethodParameterRow {
  readonly name: string;
  readonly direction: string | null;
  readonly typeName: string;
  readonly passByValue: boolean;
  readonly optional: boolean;
  readonly description: string;
  readonly editable: boolean;
  readonly dirty: boolean;
  readonly readOnlyReason: string | null;
}

export function mergeMethodParameterRows(
  methodName: string,
  parsedParameters: readonly ParsedMethodParameter[],
  controller?: ClassDescriptionsController | undefined,
): readonly MergedMethodParameterRow[] {
  const descParams = controller ? controller.getMethodParameters(methodName) : [];
  const rows: MergedMethodParameterRow[] = [];
  const seen = new Set<string>();

  for (const parsed of parsedParameters) {
    const key = parsed.name.trim().toUpperCase();
    seen.add(key);
    const descMeta = controller?.getParameterMeta(methodName, parsed.name);
    const editable = controller ? controller.canEditParameter(methodName, parsed.name) : false;
    const dirty = controller ? controller.isParameterDirty(methodName, parsed.name) : false;
    const description = controller
      ? controller.getParameterValue(methodName, parsed.name, parsed.description)
      : parsed.description;
    const readOnlyReason =
      controller && !editable
        ? controller.getParameterReadOnlyReason(methodName, parsed.name)
        : null;

    rows.push({
      name: parsed.name,
      direction: parsed.direction ?? descMeta?.direction ?? null,
      typeName: parsed.typeSpec || descMeta?.typeName || "",
      passByValue: parsed.passByValue,
      optional: parsed.optional,
      description,
      editable,
      dirty,
      readOnlyReason,
    });
  }

  for (const descParam of descParams) {
    const key = descParam.name.trim().toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const editable = controller ? controller.canEditParameter(methodName, descParam.name) : false;
    const dirty = controller ? controller.isParameterDirty(methodName, descParam.name) : false;
    const description = controller
      ? controller.getParameterValue(methodName, descParam.name, descParam.description)
      : descParam.description;
    const readOnlyReason =
      controller && !editable
        ? controller.getParameterReadOnlyReason(methodName, descParam.name)
        : null;

    rows.push({
      name: descParam.name,
      direction: descParam.direction ?? null,
      typeName: descParam.typeName ?? "",
      passByValue: false,
      optional: false,
      description,
      editable,
      dirty,
      readOnlyReason,
    });
  }

  return rows;
}

export interface MethodParametersDescriptionsSectionProps {
  readonly methodName: string;
  readonly parsedParameters: readonly ParsedMethodParameter[];
  readonly controller?: ClassDescriptionsController | undefined;
  readonly defaultExpanded?: boolean | undefined;
}

export function MethodParametersDescriptionsSection({
  methodName,
  parsedParameters,
  controller,
  defaultExpanded = true,
}: MethodParametersDescriptionsSectionProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const rows = mergeMethodParameterRows(methodName, parsedParameters, controller);

  if (rows.length === 0) return null;

  return (
    <div
      className="shrink-0 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/70"
      data-slot="method-parameters-section"
    >
      <button
        aria-expanded={expanded}
        className="flex w-full cursor-pointer items-center justify-between gap-2 border-border/50 bg-muted/35 px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-muted/55 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => setExpanded((prev) => !prev)}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-2xs">
          {expanded ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="text-muted-foreground">Параметры метода</span>
          <span className="truncate font-mono font-medium text-foreground">{methodName}</span>
        </span>
        <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
          {rows.length}
        </span>
      </button>

      {expanded ? (
        <div className="max-h-56 overflow-y-auto border-border/50 border-t">
          <table
            className="w-full caption-bottom border-collapse text-2xs"
            data-slot="method-parameters-table"
          >
            <thead className="border-border/60 border-b bg-muted/50 text-left text-3xs text-muted-foreground">
              <tr>
                <th className="h-7 px-2.5 font-medium">Параметр</th>
                <th className="h-7 w-16 px-2 font-medium">Напр.</th>
                <th className="h-7 px-2.5 font-medium">Тип</th>
                <th className="h-7 px-2.5 font-medium">Описание</th>
              </tr>
            </thead>
            <tbody className="[&_tr:last-child]:border-0">
              {rows.map((row) => (
                <tr
                  className="border-border/45 border-b"
                  data-dirty={row.dirty || undefined}
                  key={`${methodName}:${row.name}`}
                >
                  <td className="px-2.5 py-1.5 align-middle font-mono">
                    <span className="font-medium text-foreground">{row.name}</span>
                    {row.passByValue ? (
                      <span className="ml-1 text-3xs text-muted-foreground">VAL</span>
                    ) : null}
                    {row.optional ? (
                      <span className="ml-1 text-3xs text-muted-foreground">OPT</span>
                    ) : null}
                  </td>
                  <td className="px-2 py-1.5 align-middle">
                    {row.direction ? (
                      <SapBadge
                        className="font-mono"
                        size="sm"
                        variant={paramDirectionVariant(row.direction)}
                      >
                        {shortParamDirection(row.direction)}
                      </SapBadge>
                    ) : (
                      <span className="text-muted-foreground/60">-</span>
                    )}
                  </td>
                  <td className="px-2.5 py-1.5 align-middle font-mono text-[var(--sap-obj-intf)]">
                    {row.typeName || "-"}
                  </td>
                  <td className="min-w-48 px-2.5 py-1 align-middle">
                    <InlineDescriptionCell
                      ariaLabel={`Описание параметра ${methodName} ${row.name}`}
                      dirty={row.dirty}
                      editable={row.editable}
                      onChange={(value) =>
                        controller?.setParameterDescription(methodName, row.name, value)
                      }
                      readOnlyReason={row.readOnlyReason}
                      value={row.description}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export interface DescriptionsDirtyBarProps {
  readonly controller: ClassDescriptionsController;
}

export function DescriptionsDirtyBar({ controller }: DescriptionsDirtyBarProps) {
  const { changedCount, state, resetAll, prepareSave } = controller;
  if (changedCount <= 0) return null;

  const busy = state.phase === "preparing" || state.phase === "saving";

  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/45 px-3 py-2"
      data-slot="descriptions-dirty-bar"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-warning"
          data-slot="descriptions-dirty-dot"
        />
        <span className="font-medium text-foreground">
          Изменено описаний: <span className="tabular-nums">{changedCount}</span>
        </span>
        <span className="font-mono text-2xs text-muted-foreground">· DESCRIPTIONS_SUB</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <SapButton disabled={busy} onClick={resetAll} size="xs" variant="outline">
          <RotateCcwIcon aria-hidden />
          Сбросить
        </SapButton>
        <SapButton
          disabled={busy}
          onClick={() => void prepareSave()}
          pending={state.phase === "preparing"}
          pendingLabel="Подготовка…"
          size="xs"
          variant="accent"
        >
          Превью и сохранить
        </SapButton>
      </div>
    </div>
  );
}

export interface DescriptionsSaveBannerProps {
  readonly result: SapDescriptionsSaveResult | null;
  readonly dismissKey?: string | number | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

export function DescriptionsSaveBanner({
  result,
  dismissKey,
  onDismiss,
}: DescriptionsSaveBannerProps) {
  if (!result) return null;

  const allVerified = result.textsVerified && result.transportVerified;
  return (
    <div data-slot="descriptions-save-banner">
      <SapAlert
        autoDismissMs={allVerified ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS : undefined}
        dismissKey={dismissKey}
        onDismiss={onDismiss}
        size="compact"
        title={allVerified ? "Описания сохранены и проверены" : "Описания сохранены в DEV"}
        tone={allVerified ? "success" : "warning"}
      >
        <div className="flex flex-wrap items-center gap-1.5 text-2xs">
          <SapBadge size="sm" variant={result.textsVerified ? "success" : "warning"}>
            <CheckCircle2Icon aria-hidden className="size-3" />
            {result.textsVerified ? "Тексты проверены" : "Тексты не подтверждены"}
          </SapBadge>
          <SapBadge size="sm" variant={result.transportVerified ? "success" : "warning"}>
            {result.transportVerified ? "Транспорт проверен" : "Транспорт не подтверждён"}
          </SapBadge>
          {result.transport ? (
            <SapBadge className="font-mono" size="sm" variant="outline">
              {result.transport}
            </SapBadge>
          ) : null}
        </div>
      </SapAlert>
    </div>
  );
}

export function formatDescriptionChangeTarget(change: SapDescriptionChange): string {
  if (change.targetKind === "class") {
    return `Класс ${change.name}`;
  }
  if (change.targetKind === "parameter") {
    return change.method ? `${change.method} → ${change.name}` : change.name;
  }
  return `${componentKindLabel(change.kind)} ${change.name}`;
}

export interface DescriptionsPreviewBodyProps {
  readonly objectName: string;
  readonly prepared: SapDescriptionsPrepareResult;
  readonly transportInput: string;
  readonly saving: boolean;
  readonly actionError: string | null;
  readonly onDismissError?: (() => void) | undefined;
  readonly onTransportChange: (value: string) => void;
}

export function DescriptionsPreviewBody({
  objectName,
  prepared,
  transportInput,
  saving,
  actionError,
  onDismissError,
  onTransportChange,
}: DescriptionsPreviewBodyProps) {
  return (
    <div className="relative flex flex-col gap-3" data-slot="descriptions-preview-body">
      {saving ? (
        <SapCardProgressOverlay
          monoSubtitle
          status="Запись текстов и проверка CTS…"
          subtitle={`DESCRIPTIONS_SUB · ${objectName}`}
          title="Сохранение описаний в DEV…"
        />
      ) : null}

      {actionError ? (
        <SapAlert
          onDismiss={onDismissError}
          size="compact"
          title="Ошибка сохранения описаний"
          tone="danger"
        >
          {actionError}
        </SapAlert>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 text-2xs">
        <SapBadge size="sm" variant="info">
          {prepared.env}
        </SapBadge>
        {prepared.ctsScope ? (
          <SapBadge data-slot="descriptions-cts-scope" size="sm" variant="outline">
            CTS: {prepared.ctsScope}
          </SapBadge>
        ) : null}
        {prepared.transport ? (
          <SapBadge className="font-mono" size="sm" variant="secondary">
            {prepared.transport}
          </SapBadge>
        ) : null}
      </div>

      <SapField
        hint="Укажите или скорректируйте номер CTS-запроса при необходимости."
        htmlFor="descriptions-cts-transport"
        label="CTS-запрос"
      >
        <SapInput
          className="font-mono"
          disabled={saving}
          id="descriptions-cts-transport"
          onChange={(event) => onTransportChange(event.currentTarget.value)}
          onKeyDown={stopInlineInputKeyDown}
          placeholder="Например, DEVK900123"
          size="compact"
          value={transportInput}
        />
      </SapField>

      <div
        className="overflow-hidden rounded-lg border border-border/60 bg-card/40"
        data-slot="descriptions-diff-list"
      >
        <div className="border-border/60 border-b bg-muted/50 px-3 py-1.5 font-medium text-2xs text-muted-foreground">
          Изменения ({prepared.changes.length})
        </div>
        <div className="max-h-72 divide-y divide-border/45 overflow-y-auto">
          {prepared.changes.map((change) => (
            <div
              className="flex flex-col gap-1 px-3 py-2 text-2xs"
              data-slot="descriptions-diff-item"
              key={`${change.targetKind}:${change.kind ?? ""}:${change.method ?? ""}:${change.name}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium text-foreground">
                  {formatDescriptionChangeTarget(change)}
                </span>
                <SapBadge size="sm" variant="outline">
                  {change.targetKind === "class"
                    ? "Класс"
                    : change.targetKind === "parameter"
                      ? "Параметр"
                      : componentKindLabel(change.kind)}
                </SapBadge>
              </div>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                <div className="rounded border border-border/50 bg-muted/30 px-2 py-1 text-muted-foreground">
                  <span className="mr-1 font-mono text-3xs opacity-70">Было:</span>
                  <span>{change.before || "-"}</span>
                </div>
                <div className="rounded border border-success/40 bg-success/8 px-2 py-1 text-foreground">
                  <span className="mr-1 font-mono text-3xs text-success-foreground">Стало:</span>
                  <span>{change.after || "-"}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export interface DescriptionsPreviewModalProps {
  readonly controller: ClassDescriptionsController;
}

export function DescriptionsPreviewModal({ controller }: DescriptionsPreviewModalProps) {
  const { state, objectName, closePreview, confirmSave, setTransportInput } = controller;
  const prepared = state.prepared;
  const open = Boolean(prepared && (state.phase === "preview" || state.phase === "saving"));
  const saving = state.phase === "saving";

  if (!prepared) return null;

  return (
    <SapModal
      badge={
        <SapBadge className="font-mono" size="sm" variant="outline">
          DESCRIPTIONS_SUB
        </SapBadge>
      }
      className="relative"
      footer={
        <>
          <SapButton disabled={saving} onClick={closePreview} size="sm" variant="outline">
            Назад
          </SapButton>
          <SapButton
            disabled={saving}
            onClick={() => void confirmSave()}
            pending={saving}
            pendingLabel="Сохраняем…"
            size="sm"
            variant="accent"
          >
            Сохранить в DEV
          </SapButton>
        </>
      }
      maxWidth="lg"
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closePreview();
      }}
      open={open}
      subtitle={`${objectName} · изменений: ${prepared.changedCount}`}
      title="Превью изменений описаний"
    >
      <DescriptionsPreviewBody
        actionError={state.actionError}
        objectName={objectName}
        onDismissError={controller.dismissActionError}
        onTransportChange={setTransportInput}
        prepared={prepared}
        saving={saving}
        transportInput={state.transportInput}
      />
    </SapModal>
  );
}

export interface ClassDescriptionsEditorProps {
  readonly controller: ClassDescriptionsController;
  readonly initialFilter?: DescriptionsFilterKind | undefined;
  readonly initialQuery?: string | undefined;
}

export function ClassDescriptionsEditor({
  controller,
  initialFilter = "all",
  initialQuery = "",
}: ClassDescriptionsEditorProps) {
  const [query, setQuery] = useState(initialQuery);
  const [filterKind, setFilterKind] = useState<DescriptionsFilterKind>(initialFilter);

  const { state, editability, objectName } = controller;
  const data = state.data;

  const needle = query.trim().toLocaleLowerCase();

  const filteredComponents = useMemo(() => {
    const items = data?.components ?? [];
    return items.filter((comp) => {
      if (filterKind === "PARAMETERS") return false;
      if (filterKind === "dirty" && !controller.isComponentDirty(comp.kind, comp.name)) {
        return false;
      }
      if (
        filterKind !== "all" &&
        filterKind !== "dirty" &&
        comp.kind.toUpperCase() !== filterKind
      ) {
        return false;
      }
      if (!needle) return true;
      const currentDesc = controller.getComponentValue(comp.kind, comp.name, comp.description);
      return `${comp.name} ${comp.kind} ${currentDesc} ${comp.interfaceName ?? ""}`
        .toLocaleLowerCase()
        .includes(needle);
    });
  }, [controller, data?.components, filterKind, needle]);

  const filteredParametersByMethod = useMemo(() => {
    if (
      filterKind === "METHOD" ||
      filterKind === "ATTRIBUTE" ||
      filterKind === "EVENT" ||
      filterKind === "TYPE"
    ) {
      return [];
    }
    const items = data?.parameters ?? [];
    const grouped = new Map<string, SapDescriptionParameter[]>();
    for (const param of items) {
      if (filterKind === "dirty" && !controller.isParameterDirty(param.method, param.name)) {
        continue;
      }
      if (needle) {
        const currentDesc = controller.getParameterValue(
          param.method,
          param.name,
          param.description,
        );
        const hay = `${param.method} ${param.name} ${param.typeName ?? ""} ${currentDesc}`;
        if (!hay.toLocaleLowerCase().includes(needle)) continue;
      }
      const methodKey = param.method;
      const list = grouped.get(methodKey) ?? [];
      list.push(param);
      grouped.set(methodKey, list);
    }
    return [...grouped.entries()];
  }, [controller, data?.parameters, filterKind, needle]);

  const showClassCard =
    filterKind === "all" || (filterKind === "dirty" && controller.isClassDescriptionDirty());

  const filterPills: readonly { readonly id: DescriptionsFilterKind; readonly label: string }[] = [
    { id: "all", label: "Все" },
    { id: "METHOD", label: "Методы" },
    { id: "ATTRIBUTE", label: "Атрибуты" },
    { id: "EVENT", label: "События" },
    { id: "TYPE", label: "Типы" },
    { id: "PARAMETERS", label: "Параметры" },
    { id: "dirty", label: `Изменённые (${controller.changedCount})` },
  ];

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both pr-0.5"
      data-slot="class-descriptions-editor"
    >
      {state.phase === "preparing" ? (
        <SapCardProgressOverlay
          monoSubtitle
          status="Подготовка изменений и проверка CTS…"
          subtitle={`DESCRIPTIONS_SUB · ${objectName}`}
          title="Подготовка изменений описаний…"
        />
      ) : null}

      {state.readError ? (
        <SapAlert
          action={
            <SapButton
              disabled={state.loading}
              onClick={() => void controller.reload()}
              pending={state.loading}
              pendingLabel="Повторяем…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          size="compact"
          title="Не удалось загрузить описания"
          tone="danger"
        >
          {state.readError}
        </SapAlert>
      ) : null}

      {state.actionError && state.phase !== "preview" ? (
        <SapAlert
          onDismiss={controller.dismissActionError}
          size="compact"
          title="Не удалось подготовить сохранение"
          tone="danger"
        >
          {state.actionError}
        </SapAlert>
      ) : null}

      <DescriptionsSaveBanner
        dismissKey={state.lastSaveSeq}
        onDismiss={controller.dismissSaveBanner}
        result={state.lastSaveResult}
      />

      {editability.globalReadOnlyReason ? (
        <div data-slot="descriptions-readonly-alert">
          <SapAlert size="compact" title="Режим только чтения" tone="info">
            {editability.globalReadOnlyReason}
          </SapAlert>
        </div>
      ) : !editability.canEditClassTexts && editability.classTextsReadOnlyReason ? (
        <div data-slot="descriptions-capability-alert">
          <SapAlert size="compact" title="Ограничение возможностей бриджа" tone="warning">
            {editability.classTextsReadOnlyReason}
          </SapAlert>
        </div>
      ) : !editability.canEditParameterTexts && editability.parameterTextsReadOnlyReason ? (
        <div data-slot="descriptions-capability-alert">
          <SapAlert size="compact" title="Ограничение возможностей бриджа" tone="warning">
            {editability.parameterTextsReadOnlyReason}
          </SapAlert>
        </div>
      ) : null}

      {state.loading && !data ? (
        <SapInspectorTabSkeleton count={4} label={`Загружаем описания ${objectName}…`} />
      ) : data ? (
        <>
          {showClassCard ? (
            <div
              className="rounded-lg border border-border/60 bg-card/40 p-2.5"
              data-slot="class-description-card"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-medium text-2xs text-muted-foreground">
                  Описание объекта{" "}
                  <span className="font-mono text-foreground">{data.objectName}</span>
                </span>
                {data.packageName ? (
                  <SapBadge className="font-mono" size="sm" variant="outline">
                    {data.packageName}
                  </SapBadge>
                ) : null}
              </div>
              <InlineDescriptionCell
                ariaLabel={`Описание класса ${data.objectName}`}
                dirty={controller.isClassDescriptionDirty()}
                editable={editability.canEditClassTexts}
                onChange={controller.setClassDescription}
                placeholder="Краткое описание класса…"
                readOnlyReason={editability.classTextsReadOnlyReason}
                value={controller.getClassDescriptionValue()}
              />
            </div>
          ) : null}

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <div className="min-w-44 flex-1">
              <SapSearchInput
                aria-label="Поиск описаний"
                className="h-7 rounded-md text-xs"
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={stopInlineInputKeyDown}
                placeholder="Поиск по имени, типу или описанию…"
                size="compact"
                value={query}
              />
            </div>
            <div
              aria-label="Фильтр описаний"
              className="flex flex-wrap items-center gap-1"
              role="group"
            >
              {filterPills.map((pill) => {
                const active = filterKind === pill.id;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "inline-flex h-6 cursor-pointer items-center rounded-sm border px-2 text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "border-border bg-popover font-medium text-foreground shadow-xs/5"
                        : "border-transparent bg-muted/60 text-muted-foreground hover:text-foreground",
                    )}
                    key={pill.id}
                    onClick={() => setFilterKind(pill.id)}
                    type="button"
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>
          </div>

          {filteredComponents.length > 0 ? (
            <div
              className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
              data-slot="descriptions-components-table"
            >
              <table className="w-full caption-bottom border-collapse text-2xs">
                <thead className="border-border/60 border-b bg-muted/55 text-left text-3xs text-muted-foreground">
                  <tr>
                    <th className="h-7 px-2.5 font-medium">Элемент</th>
                    <th className="h-7 w-24 px-2 font-medium">Категория</th>
                    <th className="h-7 w-20 px-2 font-medium">Область</th>
                    <th className="h-7 px-2.5 font-medium">Описание</th>
                  </tr>
                </thead>
                <tbody className="[&_tr:last-child]:border-0">
                  {filteredComponents.map((comp) => {
                    const editable = controller.canEditComponent(comp.kind, comp.name);
                    const dirty = controller.isComponentDirty(comp.kind, comp.name);
                    const value = controller.getComponentValue(
                      comp.kind,
                      comp.name,
                      comp.description,
                    );
                    const roReason = editable
                      ? null
                      : controller.getComponentReadOnlyReason(comp.kind, comp.name);

                    return (
                      <tr
                        className="border-border/45 border-b"
                        data-dirty={dirty || undefined}
                        key={descriptionComponentKey(comp.kind, comp.name)}
                      >
                        <td className="px-2.5 py-1.5 align-middle font-mono font-medium text-foreground">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate">{comp.name}</span>
                            {comp.interfaceName ? (
                              <SapBadge size="sm" variant="outline">
                                INTF
                              </SapBadge>
                            ) : null}
                            {comp.redefinition ? (
                              <SapBadge size="sm" variant="warning">
                                REDEF
                              </SapBadge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-2 py-1.5 align-middle">
                          <SapBadge size="sm" variant="secondary">
                            {componentKindLabel(comp.kind)}
                          </SapBadge>
                        </td>
                        <td className="px-2 py-1.5 align-middle font-mono text-muted-foreground">
                          {comp.visibility || "-"}
                        </td>
                        <td className="min-w-52 px-2.5 py-1 align-middle">
                          <InlineDescriptionCell
                            ariaLabel={`Описание ${componentKindLabel(comp.kind)} ${comp.name}`}
                            dirty={dirty}
                            editable={editable}
                            onChange={(nextValue) =>
                              controller.setComponentDescription(comp.kind, comp.name, nextValue)
                            }
                            readOnlyReason={roReason}
                            value={value}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          {filteredParametersByMethod.length > 0 ? (
            <div className="flex flex-col gap-2" data-slot="descriptions-parameters-groups">
              {filteredParametersByMethod.map(([methodName, params]) => (
                <MethodParametersDescriptionsSection
                  controller={controller}
                  key={methodName}
                  methodName={methodName}
                  parsedParameters={params.map((p) => ({
                    name: p.name,
                    direction: (p.direction as ParsedMethodParameter["direction"]) ?? null,
                    typeSpec: p.typeName ?? "",
                    passByValue: false,
                    optional: false,
                    description: p.description,
                  }))}
                />
              ))}
            </div>
          ) : null}

          {!showClassCard &&
          filteredComponents.length === 0 &&
          filteredParametersByMethod.length === 0 ? (
            <div className="rounded-lg border border-border/50 bg-card/20 p-6 text-center text-muted-foreground text-xs">
              Совпадений по фильтру описаний нет.
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
