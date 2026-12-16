import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  EyeIcon,
  FolderInputIcon,
  LockIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { objectTypeCode, type SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapPackageChangePreview,
  SapPackageChangeResult,
  SapPackageInfoResult,
} from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapModal } from "../core/ui/SapModal";
import { SapSelect, type SapSelectOption } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";

export interface ChangePackageTarget {
  readonly objectType: string;
  readonly objectName: string;
  readonly currentPackage?: string | null | undefined;
}

export interface ChangePackageTransportOption {
  readonly number: string;
  readonly text?: string | undefined;
  readonly status?: string | undefined;
}

export interface ChangePackageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: SapApiClient;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly target: ChangePackageTarget | null;
  readonly transports?: readonly ChangePackageTransportOption[] | undefined;
  readonly defaultTransport?: string | undefined;
  readonly initialInfo?: SapPackageInfoResult | null | undefined;
  readonly initialPreview?: SapPackageChangePreview | null | undefined;
  readonly initialResult?: SapPackageChangeResult | null | undefined;
  readonly inlineForTesting?: boolean | undefined;
  readonly onChanged?: ((result: SapPackageChangeResult) => void) | undefined;
}

export interface PackageChangeOperationInput {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly writable?: boolean | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly targetPackage: string;
  readonly transport?: string | undefined;
  readonly requiresTransport?: boolean | undefined;
}

export function isPackageChangeWritableDev(params: {
  readonly targetEnv?: SapEnvironment | undefined;
  readonly infoEnv?: SapEnvironment | undefined;
  readonly writable?: boolean | undefined;
}): boolean {
  const effectiveEnv = params.infoEnv ?? params.targetEnv ?? "DEV";
  return (
    effectiveEnv === "DEV" &&
    (params.targetEnv === undefined || params.targetEnv === "DEV") &&
    params.writable !== false
  );
}

export async function previewPackageChange(
  client: SapApiClient,
  input: PackageChangeOperationInput,
): Promise<SapPackageChangePreview> {
  if (!isPackageChangeWritableDev({ targetEnv: input.targetEnv, writable: input.writable })) {
    throw new Error("Смена пакета доступна только в среде DEV.");
  }
  const objectType = objectTypeCode(input.objectType);
  const objectName = normalizeUpper(input.objectName);
  const targetPackage = normalizeUpper(input.targetPackage);
  const transport = input.transport ? normalizeUpper(input.transport) : "";

  const res = await client.request("sap.package.change", {
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.system ? { system: input.system } : {}),
    targetEnv: "DEV",
    objectType,
    objectName,
    targetPackage,
    ...(transport ? { transport } : {}),
    mode: "preview",
    dryRun: true,
  });
  if (res.preview) return res.preview;
  return {
    objectType: res.objectType,
    objectName: res.objectName,
    oldPackage: res.oldPackage,
    newPackage: res.newPackage,
    oldIsLocal: isLocalPackageName(res.oldPackage),
    newIsLocal: isLocalPackageName(res.newPackage),
    requiresTransport: !isLocalPackageName(res.newPackage),
    transport: res.transport,
    allowed: true,
    warnings: res.warnings,
  };
}

export async function executePackageChange(
  client: SapApiClient,
  input: PackageChangeOperationInput,
): Promise<SapPackageChangeResult> {
  if (!isPackageChangeWritableDev({ targetEnv: input.targetEnv, writable: input.writable })) {
    throw new Error("Смена пакета доступна только в среде DEV.");
  }
  const objectType = objectTypeCode(input.objectType);
  const objectName = normalizeUpper(input.objectName);
  const targetPackage = normalizeUpper(input.targetPackage);
  const transport = input.transport ? normalizeUpper(input.transport) : "";
  const requiresTransport = input.requiresTransport ?? !isLocalPackageName(targetPackage);

  const baseParams = {
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.system ? { system: input.system } : {}),
    targetEnv: "DEV" as const,
    objectType,
    objectName,
    targetPackage,
    ...(requiresTransport && transport ? { transport } : {}),
  };

  const prepared = await client.request("sap.package.change", {
    ...baseParams,
    mode: "prepare",
  });

  if (prepared.status === "completed") {
    return prepared;
  }

  return client.request("sap.package.change", {
    ...baseParams,
    ...(prepared.planId ? { planId: prepared.planId } : {}),
    mode: "execute",
    confirm: true,
  });
}

interface PackageOptionEntry {
  readonly name: string;
  readonly description?: string | undefined;
}

const CUSTOM_OPTION_VALUE = "__custom__";

export function formatPackageEnvLabel(env: SapEnvironment | undefined): "DEV" | "TEST" | "PROD" {
  if (env === "TEST") return "TEST";
  if (env === "PRD") return "PROD";
  return "DEV";
}

function envBadgeClass(env: SapEnvironment | undefined): string {
  if (env === "TEST") {
    return "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)] border-transparent";
  }
  if (env === "PRD") {
    return "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)] border-[var(--sap-env-prd)]/60";
  }
  return "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)] border-transparent";
}

function envDotClass(env: SapEnvironment | undefined): string {
  if (env === "TEST") return "bg-[var(--sap-env-test)]";
  if (env === "PRD") return "bg-[var(--sap-env-prd)]";
  return "bg-[var(--sap-env-dev)]";
}

export function isLocalPackageName(packageName: string | undefined | null): boolean {
  const normalized = (packageName ?? "").trim().toUpperCase();
  return normalized.startsWith("$");
}

export function resolvePackageTransportHint(params: {
  readonly currentPackage?: string | undefined;
  readonly currentIsLocal?: boolean | undefined;
  readonly targetPackage?: string | undefined;
  readonly targetIsLocal?: boolean | undefined;
  readonly requiresTransport?: boolean | undefined;
}): string {
  const targetLocal =
    params.targetIsLocal === true ||
    (params.targetPackage ? isLocalPackageName(params.targetPackage) : false);
  if (params.requiresTransport === false || targetLocal) {
    return "Не требуется для локального переноса";
  }
  const currentLocal =
    params.currentIsLocal === true ||
    (params.currentPackage ? isLocalPackageName(params.currentPackage) : false);
  if (currentLocal) {
    return "Обязателен при переносе из $TMP";
  }
  return "Обязателен при переносе между Z-пакетами";
}

export function extractLockWarning(
  locks: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (!locks || typeof locks !== "object") return null;
  if (locks.locked !== true) return null;
  const owner = typeof locks.owner === "string" ? locks.owner.trim() : "";
  return owner
    ? `Объект заблокирован в SM12 пользователем ${owner}.`
    : "Объект заблокирован в SM12.";
}

export function extractOccupancyWarning(
  occupancy: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (!occupancy || typeof occupancy !== "object") return null;
  const conflict = typeof occupancy.conflict === "string" ? occupancy.conflict.trim() : "";
  if (conflict) return conflict;
  const entries = Array.isArray(occupancy.entries) ? occupancy.entries : [];
  if (entries.length === 0) return null;
  const transports: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Readonly<Record<string, unknown>>;
    const tr =
      (typeof record.transport === "string" && record.transport.trim()) ||
      (typeof record.trkorr === "string" && record.trkorr.trim()) ||
      (typeof record.strkorr === "string" && record.strkorr.trim()) ||
      "";
    if (tr && !transports.includes(tr)) {
      transports.push(tr);
    }
  }
  if (transports.length === 0) return null;
  return `Объект уже включён в открытые CTS-запросы: ${transports.join(", ")}.`;
}

function formatTransportOptionLabel(option: ChangePackageTransportOption): string {
  const num = option.number.trim().toUpperCase();
  const text = option.text?.trim();
  return text ? `${num} · ${text}` : num;
}

function formatPackageOptionLabel(entry: PackageOptionEntry): string {
  const name = entry.name.trim().toUpperCase();
  const desc = entry.description?.trim();
  return desc ? `${name} · ${desc}` : name;
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return String(error || "Неизвестная ошибка");
}

function normalizeUpper(value: string): string {
  return value.trim().toUpperCase();
}

export function ChangePackageDialog({
  open,
  onOpenChange,
  client,
  workspaceId,
  profileId,
  system,
  targetEnv,
  target,
  transports,
  defaultTransport,
  initialInfo = null,
  initialPreview = null,
  initialResult = null,
  inlineForTesting = false,
  onChanged,
}: ChangePackageDialogProps) {
  const targetInputId = useId();
  const transportInputId = useId();

  const [info, setInfo] = useState<SapPackageInfoResult | null>(initialInfo);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [infoError, setInfoError] = useState<string | null>(null);

  const [packageOptions, setPackageOptions] = useState<readonly PackageOptionEntry[]>([]);
  const [loadedTransports, setLoadedTransports] = useState<readonly ChangePackageTransportOption[]>(
    [],
  );

  const [targetPackage, setTargetPackage] = useState(
    initialPreview?.newPackage ?? initialInfo?.targetPackage ?? "",
  );
  const [customPackageMode, setCustomPackageMode] = useState(false);

  const [transport, setTransport] = useState(
    defaultTransport ? normalizeUpper(defaultTransport) : (initialPreview?.transport ?? ""),
  );
  const [customTransportMode, setCustomTransportMode] = useState(false);

  const [preview, setPreview] = useState<SapPackageChangePreview | null>(initialPreview);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<SapPackageChangeResult | null>(
    initialResult,
  );

  const requestSeqRef = useRef(0);

  const normalizedObjectType = target ? objectTypeCode(target.objectType) : "";
  const normalizedObjectName = target ? normalizeUpper(target.objectName) : "";

  const resolvedEnv: SapEnvironment = info?.env ?? targetEnv ?? "DEV";
  const isWritableDev = isPackageChangeWritableDev({
    targetEnv,
    infoEnv: info?.env,
    writable: info?.writable,
  });

  const currentPackage = normalizeUpper(info?.currentPackage ?? target?.currentPackage ?? "");
  const currentIsLocal =
    info?.currentIsLocal !== undefined ? info.currentIsLocal : isLocalPackageName(currentPackage);
  const currentTransportLayer = info?.currentTransportLayer?.trim() || "";

  const availableTransports: readonly ChangePackageTransportOption[] =
    transports && transports.length > 0 ? transports : loadedTransports;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP package metadata, workspace packages, and modifiable transports when the modal opens for a target object.
  useEffect(() => {
    if (!open || !target) return;
    const seq = ++requestSeqRef.current;

    const loadInitial = async () => {
      try {
        const res = await client.request("sap.package.info", {
          ...(workspaceId ? { workspaceId } : {}),
          ...(profileId ? { profileId } : {}),
          ...(system ? { system } : {}),
          ...(targetEnv ? { targetEnv } : {}),
          objectType: normalizedObjectType,
          objectName: normalizedObjectName,
        });
        if (requestSeqRef.current !== seq) return;
        setInfo(res);
        setInfoError(null);
      } catch (error) {
        if (requestSeqRef.current !== seq) return;
        setInfoError(formatErrorMessage(error));
      } finally {
        if (requestSeqRef.current === seq) {
          setLoadingInfo(false);
        }
      }
    };

    const loadWorkspacePackages = async () => {
      const entries: PackageOptionEntry[] = [];
      const seen = new Set<string>();
      if (workspaceId) {
        try {
          const pkgRes = await client.request("sap.workspacePackages", { workspaceId });
          if (requestSeqRef.current !== seq) return;
          for (const group of pkgRes.groups ?? []) {
            const name = group.name ? normalizeUpper(group.name) : "";
            if (!name || seen.has(name)) continue;
            seen.add(name);
            entries.push({ name });
          }
        } catch {
          // Non-fatal: manual package entry remains available.
        }
      }
      if (!seen.has("$TMP")) {
        entries.push({ name: "$TMP", description: "Локальные объекты" });
      }
      if (requestSeqRef.current === seq) {
        setPackageOptions(entries);
      }
    };

    const loadTransportList = async () => {
      if (transports && transports.length > 0) {
        const initialDefault = defaultTransport
          ? normalizeUpper(defaultTransport)
          : transports[0]?.number
            ? normalizeUpper(transports[0].number)
            : "";
        if (requestSeqRef.current === seq && initialDefault) {
          setTransport(initialDefault);
        }
        return;
      }
      if (!workspaceId) return;
      try {
        const trRes = await client.request("sap.transportOptions", {
          workspaceId,
          status: "D",
          includeBound: true,
        });
        if (requestSeqRef.current !== seq) return;
        const list: ChangePackageTransportOption[] = [];
        const seen = new Set<string>();
        const pushTransport = (item: ChangePackageTransportOption) => {
          const num = normalizeUpper(item.number);
          if (!num || seen.has(num)) return;
          if (item.status && item.status !== "D") return;
          seen.add(num);
          list.push({ number: num, text: item.text, status: item.status });
        };
        for (const item of trRes.transports ?? []) {
          pushTransport(item);
        }
        setLoadedTransports(list);
        if (!defaultTransport && list.length > 0 && list[0]) {
          setTransport(list[0].number);
        }
      } catch {
        // Non-fatal: manual transport input remains available.
      }
    };

    void Promise.resolve().then(() => {
      if (requestSeqRef.current !== seq) return;
      setLoadingInfo(true);
      setPreview(null);
      setPreviewError(null);
      setSubmitError(null);
      setCompletedResult(null);
      void Promise.all([loadInitial(), loadWorkspacePackages(), loadTransportList()]);
    });
  }, [
    open,
    target,
    client,
    workspaceId,
    profileId,
    system,
    targetEnv,
    normalizedObjectType,
    normalizedObjectName,
    transports,
    defaultTransport,
  ]);

  const normalizedTargetPkg = normalizeUpper(targetPackage);
  const normalizedTransport = normalizeUpper(transport);

  const effectiveTargetIsLocal =
    preview?.newPackage === normalizedTargetPkg
      ? preview.newIsLocal
      : info?.targetPackage === normalizedTargetPkg && info.targetIsLocal !== undefined
        ? info.targetIsLocal
        : isLocalPackageName(normalizedTargetPkg);

  const requiresTransport =
    preview?.newPackage === normalizedTargetPkg
      ? preview.requiresTransport
      : info?.targetPackage === normalizedTargetPkg && info.requiresTransport !== undefined
        ? info.requiresTransport
        : normalizedTargetPkg.length > 0
          ? !effectiveTargetIsLocal
          : true;

  const transportHint = resolvePackageTransportHint({
    currentPackage,
    currentIsLocal,
    targetPackage: normalizedTargetPkg,
    targetIsLocal: effectiveTargetIsLocal,
    requiresTransport,
  });

  const runPreview = async (nextPkgRaw?: string, nextTransportRaw?: string) => {
    if (!target || !isWritableDev) return;
    const pkg = normalizeUpper(nextPkgRaw ?? targetPackage);
    const tr = normalizeUpper(nextTransportRaw ?? transport);
    if (!pkg) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    setSubmitError(null);
    try {
      const nextPreview = await previewPackageChange(client, {
        workspaceId,
        profileId,
        system,
        targetEnv: resolvedEnv,
        writable: info?.writable,
        objectType: normalizedObjectType,
        objectName: normalizedObjectName,
        targetPackage: pkg,
        transport: tr || undefined,
      });
      setPreview(nextPreview);
    } catch (error) {
      setPreview(null);
      setPreviewError(formatErrorMessage(error));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSelectPackage = (value: string) => {
    setCompletedResult(null);
    setSubmitError(null);
    if (value === CUSTOM_OPTION_VALUE) {
      setCustomPackageMode(true);
      setTargetPackage("");
      setPreview(null);
      return;
    }
    const upper = normalizeUpper(value);
    setCustomPackageMode(false);
    setTargetPackage(upper);
    setPreview(null);
    if (isWritableDev && upper && upper !== currentPackage) {
      void runPreview(upper, transport);
    }
  };

  const handleTargetPackageInput = (value: string) => {
    const upper = value.toUpperCase();
    setTargetPackage(upper);
    setPreview(null);
    setPreviewError(null);
    setSubmitError(null);
    setCompletedResult(null);
  };

  const handleSelectTransport = (value: string) => {
    setSubmitError(null);
    if (value === CUSTOM_OPTION_VALUE) {
      setCustomTransportMode(true);
      setTransport("");
      return;
    }
    const upper = normalizeUpper(value);
    setCustomTransportMode(false);
    setTransport(upper);
  };

  const handleExecute = async () => {
    if (!target || !isWritableDev || submitting) return;
    if (!normalizedTargetPkg) {
      setSubmitError("Укажите целевой пакет.");
      return;
    }
    if (requiresTransport && !normalizedTransport) {
      setSubmitError("Для переноса в транспортируемый пакет выберите или введите CTS-запрос.");
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const finalResult = await executePackageChange(client, {
        workspaceId,
        profileId,
        system,
        targetEnv: resolvedEnv,
        writable: info?.writable,
        objectType: normalizedObjectType,
        objectName: normalizedObjectName,
        targetPackage: normalizedTargetPkg,
        transport: requiresTransport ? normalizedTransport : undefined,
        requiresTransport,
      });

      if (finalResult.preview) {
        setPreview(finalResult.preview);
      }
      setCompletedResult(finalResult);
      onChanged?.(finalResult);
    } catch (error) {
      setSubmitError(formatErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  const packageSelectOptions: readonly SapSelectOption[] = [
    ...packageOptions
      .filter((entry) => entry.name !== currentPackage)
      .map((entry) => ({
        value: entry.name,
        label: formatPackageOptionLabel(entry),
      })),
    { value: CUSTOM_OPTION_VALUE, label: "Ввести другой пакет..." },
  ];

  const transportSelectOptions: readonly SapSelectOption[] = [
    ...availableTransports.map((item) => ({
      value: normalizeUpper(item.number),
      label: formatTransportOptionLabel(item),
    })),
    { value: CUSTOM_OPTION_VALUE, label: "Ввести номер запроса вручную..." },
  ];

  const showPackageSelect = !customPackageMode && packageSelectOptions.length > 1;
  const showTransportSelect = !customTransportMode && availableTransports.length > 0;

  const lockWarning = extractLockWarning(preview?.locks ?? info?.locks);
  const occupancyWarning = extractOccupancyWarning(preview?.occupancy ?? info?.occupancy);

  const canPreview =
    isWritableDev && normalizedTargetPkg.length > 0 && !previewLoading && !submitting;
  const canExecute =
    isWritableDev &&
    normalizedTargetPkg.length > 0 &&
    (!requiresTransport || normalizedTransport.length > 0) &&
    preview?.allowed !== false &&
    !submitting &&
    !previewLoading;

  const envDisplayLabel = formatPackageEnvLabel(resolvedEnv);

  const headerBadge = target ? (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <SapBadge size="sm" variant="info">
          {normalizedObjectType}
        </SapBadge>
        <span className="truncate font-mono text-foreground text-xs">{normalizedObjectName}</span>
      </div>
      <SapBadge
        className={cn(
          "h-4.5 gap-1.5 rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
          envBadgeClass(resolvedEnv),
        )}
        data-slot="change-package-env-badge"
        variant="outline"
      >
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", envDotClass(resolvedEnv))}
        />
        <span>{envDisplayLabel}</span>
      </SapBadge>
    </div>
  ) : undefined;

  const footerContent = (
    <>
      <SapButton
        disabled={submitting}
        onClick={() => onOpenChange(false)}
        size="sm"
        variant="outline"
      >
        {completedResult ? "Закрыть" : "Отменить"}
      </SapButton>
      {!completedResult ? (
        <SapButton
          disabled={!canPreview}
          onClick={() => void runPreview()}
          pending={previewLoading}
          pendingLabel="Проверяем…"
          size="sm"
          variant="outline"
        >
          <EyeIcon aria-hidden />
          Проверить
        </SapButton>
      ) : null}
      <SapButton
        disabled={!canExecute || Boolean(completedResult)}
        onClick={() => void handleExecute()}
        pending={submitting}
        pendingLabel="Переносим…"
        size="sm"
        variant="default"
      >
        <FolderInputIcon aria-hidden />
        Перенести пакет
      </SapButton>
    </>
  );

  const bodyContent = (
    <div className="flex flex-col gap-3.5" data-slot="change-package-dialog-body">
      {!isWritableDev ? (
        <SapAlert
          data-slot="change-package-readonly-alert"
          size="compact"
          title="Смена пакета доступна только в среде DEV"
          tone="warning"
        >
          Текущая среда: {envDisplayLabel}. Перенос объектов между пакетами разрешён только в
          системе разработки DEV.
        </SapAlert>
      ) : null}

      {infoError ? (
        <SapAlert size="compact" title="Не удалось загрузить данные пакета" tone="danger">
          {infoError}
        </SapAlert>
      ) : null}

      {/* Current package summary bar (uniform 1px border) */}
      <div
        className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs"
        data-slot="change-package-current"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-muted-foreground">Текущий пакет:</span>
          <span className="truncate font-medium font-mono text-foreground">
            {loadingInfo ? "Загрузка..." : currentPackage || "-"}
          </span>
        </div>
        <span className="shrink-0 text-muted-foreground">
          {currentIsLocal
            ? "локальный объект"
            : currentTransportLayer
              ? `слой ${currentTransportLayer} · транспортируемый объект`
              : "транспортируемый объект"}
        </span>
      </div>

      {/* Target package field */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="font-medium text-foreground text-xs" htmlFor={targetInputId}>
            Целевой пакет
          </label>
          {packageSelectOptions.length > 1 ? (
            <button
              className="cursor-pointer text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-50"
              disabled={!isWritableDev || submitting}
              onClick={() => {
                setCustomPackageMode((prev) => !prev);
                setPreview(null);
              }}
              type="button"
            >
              {customPackageMode ? "Выбрать из списка" : "Ввести вручную"}
            </button>
          ) : null}
        </div>
        {showPackageSelect ? (
          <SapSelect
            ariaLabel="Целевой пакет"
            disabled={!isWritableDev || submitting}
            id={targetInputId}
            onValueChange={handleSelectPackage}
            options={packageSelectOptions}
            placeholder="Выберите целевой пакет"
            value={normalizedTargetPkg}
          />
        ) : (
          <SapInput
            aria-label="Целевой пакет"
            className="font-mono uppercase"
            disabled={!isWritableDev || submitting}
            id={targetInputId}
            onChange={(event) => handleTargetPackageInput(event.currentTarget.value)}
            placeholder="ZTAKT_ORDERS"
            value={targetPackage}
          />
        )}
      </div>

      {/* CTS transport field */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="font-medium text-foreground text-xs" htmlFor={transportInputId}>
            CTS-запрос
          </label>
          <span className="text-2xs text-muted-foreground" data-slot="change-package-cts-hint">
            {transportHint}
          </span>
        </div>
        {showTransportSelect ? (
          <div className="flex flex-col gap-1">
            <SapSelect
              ariaLabel="CTS-запрос"
              disabled={!isWritableDev || !requiresTransport || submitting}
              id={transportInputId}
              onValueChange={handleSelectTransport}
              options={transportSelectOptions}
              placeholder={requiresTransport ? "Выберите изменяемый CTS-запрос" : "Не требуется"}
              value={requiresTransport ? normalizedTransport : ""}
            />
          </div>
        ) : (
          <SapInput
            aria-label="CTS-запрос"
            className="font-mono uppercase"
            disabled={!isWritableDev || !requiresTransport || submitting}
            id={transportInputId}
            onChange={(event) => {
              setTransport(event.currentTarget.value.toUpperCase());
              setSubmitError(null);
            }}
            placeholder={requiresTransport ? "DEVK904812" : "Не требуется"}
            value={requiresTransport ? transport : ""}
          />
        )}
      </div>

      {/* Preview error */}
      {previewError ? (
        <SapAlert size="compact" title="Ошибка проверки переноса" tone="danger">
          {previewError}
        </SapAlert>
      ) : null}

      {/* Structured dry-run preview block (uniform 1px border, no thick left border) */}
      {preview ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3 text-xs"
          data-slot="change-package-preview"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-foreground">
              <span className="truncate">{preview.oldPackage}</span>
              <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-medium">{preview.newPackage}</span>
            </div>
            <SapBadge size="sm" variant={preview.allowed ? "success" : "error"}>
              {preview.allowed ? "Готово к переносу" : "Перенос запрещён"}
            </SapBadge>
          </div>

          {!preview.allowed && preview.reason ? (
            <p className="text-error-foreground" data-slot="change-package-preview-reason">
              {preview.reason}
            </p>
          ) : null}

          {lockWarning ? (
            <div
              className="flex items-start gap-1.5 rounded-md border border-warning/35 bg-warning-surface px-2.5 py-1.5 text-warning-foreground"
              data-slot="change-package-lock-warning"
            >
              <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{lockWarning}</span>
            </div>
          ) : null}

          {occupancyWarning ? (
            <div
              className="flex items-start gap-1.5 rounded-md border border-warning/35 bg-warning-surface px-2.5 py-1.5 text-warning-foreground"
              data-slot="change-package-occupancy-warning"
            >
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{occupancyWarning}</span>
            </div>
          ) : null}

          {preview.warnings && preview.warnings.length > 0 ? (
            <ul className="flex flex-col gap-1 text-muted-foreground">
              {preview.warnings.map((warning) => (
                <li className="flex items-start gap-1.5" key={warning}>
                  <AlertTriangleIcon
                    aria-hidden
                    className="mt-0.5 size-3 shrink-0 text-warning-foreground"
                  />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : (lockWarning || occupancyWarning) && !completedResult ? (
        <div className="flex flex-col gap-1.5 text-xs">
          {lockWarning ? (
            <SapAlert size="compact" title="Блокировка SM12" tone="warning">
              {lockWarning}
            </SapAlert>
          ) : null}
          {occupancyWarning ? (
            <SapAlert size="compact" title="Конфликт CTS" tone="warning">
              {occupancyWarning}
            </SapAlert>
          ) : null}
        </div>
      ) : null}

      {/* Submit error */}
      {submitError ? (
        <SapAlert size="compact" title="Не удалось сменить пакет" tone="danger">
          {submitError}
        </SapAlert>
      ) : null}

      {/* Completed status */}
      {completedResult ? (
        <SapAlert
          data-slot="change-package-success"
          size="compact"
          title={
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2Icon aria-hidden className="size-3.5 text-success-foreground" />
              <span>
                Пакет изменён: {completedResult.oldPackage} → {completedResult.newPackage}
              </span>
            </span>
          }
          tone="success"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {completedResult.transport ? (
              <span className="font-mono">CTS: {completedResult.transport}</span>
            ) : null}
            <span>
              {completedResult.readbackVerified ? "Подтверждено в SAP (TADIR)" : "Запрос выполнен"}
            </span>
          </div>
        </SapAlert>
      ) : null}
    </div>
  );

  if (inlineForTesting) {
    if (!open) return null;
    return (
      <div data-slot="change-package-inline">
        <div>
          <h2>Сменить пакет</h2>
          {headerBadge}
        </div>
        {bodyContent}
        <div>{footerContent}</div>
      </div>
    );
  }

  return (
    <SapModal
      badge={headerBadge}
      footer={footerContent}
      maxWidth="md"
      onOpenChange={onOpenChange}
      open={open}
      title="Сменить пакет"
    >
      {bodyContent}
    </SapModal>
  );
}
