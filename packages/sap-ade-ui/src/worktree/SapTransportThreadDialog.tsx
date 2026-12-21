import { GitBranchIcon, PackageIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import type {
  AvailableProfile,
  BranchCatalog,
  ExportPlan,
  SapCheckoutWarning,
  SettingsProject,
  Workspace,
} from "../core/models";
import { defaultLocalBranch, normalizeSapWarnings, targetTitle, targetTone } from "../core/models";
import { SapRpcError, type SapApiClient, type SapRequestOptions } from "../core/sapApiClient";
import type { SapTransportOptionsResult, SapTransportsSearchResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import type {
  SapAdeThreadIssueSummary,
  SapTransportThreadCreatedResult,
  SapTransportThreadDialogProps,
} from "../core/wave1Contracts";
import { useSapClient } from "../shell/useSapClient";
import { formatJiraTransportDescription } from "./TransportAddView";
import { errorText } from "./worktreeHelpers";

export type { SapTransportThreadDialogProps } from "../core/wave1Contracts";

export type TransportThreadMode = "list" | "manual" | "create";

export interface TransportOptionItem {
  readonly number: string;
  readonly text: string;
  readonly owner?: string | undefined;
  readonly isOwn?: boolean | undefined;
}

export type TransportDialogOwnerScope = "own" | "all";

function isSearchRpcUnsupported(cause: unknown): boolean {
  if (cause instanceof SapRpcError && (cause.code === "not_found" || cause.httpStatus === 404)) {
    return true;
  }
  const message = cause instanceof Error ? cause.message : String(cause ?? "");
  return /unknown sap ade rpc method|method not found|not_found|\b404\b/i.test(message);
}

interface ExtendedAvailableProfile extends AvailableProfile {
  readonly readOnly?: boolean | undefined;
  readonly git?:
    | {
        readonly projectId?: string | undefined;
        readonly baseBranch?: string | undefined;
      }
    | undefined;
}

interface CreationOptionsPayload {
  readonly projects: readonly SettingsProject[];
  readonly profiles: readonly ExtendedAvailableProfile[];
  readonly branches?: BranchCatalog | undefined;
  readonly defaultProfileId?: string | null | undefined;
  readonly defaultGit?:
    | {
        readonly projectId?: string | undefined;
        readonly baseBranch?: string | undefined;
      }
    | null
    | undefined;
}

interface CreateWorkspacePayload {
  readonly workspaceId?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly workspace?:
    | (Workspace & {
        readonly path?: string | undefined;
        readonly branch?: string | undefined;
      })
    | undefined;
}

interface BindTransportPayload {
  readonly workspace?: Workspace | undefined;
  readonly number?: string | undefined;
  readonly text?: string | undefined;
  readonly exportPlan?: ExportPlan | undefined;
}

interface CreateTransportPayload {
  readonly workspace?: Workspace | undefined;
  readonly number?: string | undefined;
}

interface ExportStepPayload {
  readonly step?:
    | {
        readonly warnings?: readonly SapCheckoutWarning[] | undefined;
        readonly message?: string | undefined;
      }
    | undefined;
}

interface RawSapClientRequest {
  (method: string, params: unknown, options?: SapRequestOptions): Promise<unknown>;
}

async function requestRaw<TResult>(
  client: SapApiClient,
  method: string,
  params: unknown,
  options?: SapRequestOptions,
): Promise<TResult> {
  const raw = client.request as unknown as RawSapClientRequest;
  const response = await raw(method, params, options);
  return response as TResult;
}

const modeItems = [
  { id: "list", label: "Из списка" },
  { id: "manual", label: "По номеру" },
  { id: "create", label: "Создать запрос" },
] as const;

export function filterModifiableTransports(
  transports: readonly TransportOptionItem[],
  query: string,
  ownerScope: TransportDialogOwnerScope = "all",
): readonly TransportOptionItem[] {
  const scoped =
    ownerScope === "own" ? transports.filter((item) => item.isOwn !== false) : transports;
  const term = query.trim().toLocaleLowerCase();
  if (!term) return scoped.slice(0, 500);
  return scoped
    .filter((item) =>
      `${item.number} ${item.text} ${item.owner ?? ""}`.toLocaleLowerCase().includes(term),
    )
    .slice(0, 500);
}

export function buildTransportWorktreeName(input: {
  readonly mode: TransportThreadMode;
  readonly trkorr?: string | undefined;
  readonly draftText?: string | undefined;
  readonly linkedIssue?: Pick<SapAdeThreadIssueSummary, "displayKey"> | null | undefined;
}): string {
  if (input.mode !== "create") {
    const trkorr = input.trkorr?.trim().toUpperCase() ?? "";
    if (trkorr) return trkorr;
  }
  const source = input.linkedIssue?.displayKey?.trim() || input.draftText?.trim() || "";
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "sap-transport";
}

export interface ExecuteTransportThreadCreationInput {
  readonly client: SapApiClient;
  readonly mode: TransportThreadMode;
  readonly profileId: string;
  readonly projectId: string;
  readonly baseBranch?: string | undefined;
  readonly selectedTrkorr?: string | undefined;
  readonly selectedText?: string | undefined;
  readonly draftText?: string | undefined;
  readonly packageName?: string | undefined;
  readonly exportBaseline: boolean;
  readonly linkedIssue?: SapAdeThreadIssueSummary | null | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((step: string) => void) | undefined;
}

export interface ExecuteTransportThreadCreationOutput {
  readonly result: SapTransportThreadCreatedResult;
  readonly warnings: readonly string[];
}

export async function executeSapTransportThreadCreation(
  input: ExecuteTransportThreadCreationInput,
): Promise<ExecuteTransportThreadCreationOutput> {
  const {
    client,
    mode,
    profileId,
    projectId,
    baseBranch,
    selectedTrkorr,
    selectedText,
    draftText,
    packageName,
    exportBaseline,
    linkedIssue,
    signal,
    onProgress,
  } = input;

  const trimmedTrkorr = selectedTrkorr?.trim().toUpperCase() ?? "";
  const trimmedDraft = draftText?.trim() ?? "";
  const trimmedPackage = packageName?.trim().toUpperCase() ?? "";
  const worktreeName = buildTransportWorktreeName({
    mode,
    trkorr: trimmedTrkorr,
    draftText: trimmedDraft,
    linkedIssue,
  });

  onProgress?.("Создаём Git-worktree…");
  const createdWorkspace = await requestRaw<CreateWorkspacePayload>(
    client,
    "sap.create",
    {
      projectId,
      ...(baseBranch?.trim() ? { baseBranch: baseBranch.trim() } : {}),
      profileId,
      name: worktreeName,
    },
    {
      signal,
      caller: { surface: "panel", contributionId: "sap" },
    },
  );

  const workspaceId = createdWorkspace.workspaceId ?? createdWorkspace.workspace?.workspaceId ?? "";
  if (!workspaceId) {
    throw new Error("Сервер SAP не вернул идентификатор созданного worktree.");
  }
  const worktreePath = createdWorkspace.worktreePath ?? createdWorkspace.workspace?.path ?? "";
  const branch =
    createdWorkspace.branch ??
    createdWorkspace.workspace?.branch ??
    `sap/${worktreeName.toLowerCase()}`;

  const workspaceCaller = {
    surface: "panel",
    contributionId: "sap",
    workspaceId,
  } as const;

  let trkorr = trimmedTrkorr;
  let description = selectedText?.trim() ?? "";
  let exportPlan: ExportPlan | undefined;

  if (mode === "create") {
    onProgress?.("Создаём CTS-запрос…");
    const createdTransport = await requestRaw<CreateTransportPayload>(
      client,
      "sap.createTransport",
      {
        workspaceId,
        text: trimmedDraft,
        packageName: trimmedPackage,
      },
      { signal, caller: workspaceCaller },
    );
    trkorr = createdTransport.number?.trim() ?? "";
    description = trimmedDraft;
  } else {
    onProgress?.("Привязываем CTS-запрос…");
    const bound = await requestRaw<BindTransportPayload>(
      client,
      "sap.bindTransport",
      {
        workspaceId,
        number: trimmedTrkorr,
      },
      { signal, caller: workspaceCaller },
    );
    trkorr = bound.number?.trim() || trimmedTrkorr;
    description = bound.text?.trim() || description;
    exportPlan = bound.exportPlan;
  }

  const warnings: string[] = [];
  if (mode !== "create" && exportBaseline && trkorr) {
    let plan = exportPlan;
    if (!plan) {
      try {
        plan = await requestRaw<ExportPlan>(
          client,
          "sap.prepareTransportExport",
          { workspaceId, number: trkorr },
          { signal, caller: workspaceCaller },
        );
      } catch (cause) {
        if (signal?.aborted) throw cause;
        warnings.push(errorText(cause, "Не удалось подготовить выгрузку ABAP-бейзлайна."));
      }
    }

    if (plan && plan.total > 0) {
      for (let index = 0; index < plan.total; index += 1) {
        if (signal?.aborted) break;
        onProgress?.(`Выгружаем ABAP-бейзлайн (${index + 1} / ${plan.total})…`);
        try {
          const stepResult = await requestRaw<ExportStepPayload>(
            client,
            "sap.exportTransportStep",
            { workspaceId, planId: plan.id, index },
            { signal, caller: workspaceCaller },
          );
          warnings.push(...normalizeSapWarnings(stepResult.step?.warnings));
        } catch (cause) {
          if (signal?.aborted) throw cause;
          warnings.push(
            errorText(cause, `Шаг ${index + 1} выгрузки ABAP-бейзлайна завершился с ошибкой.`),
          );
        }
      }
    }
  }

  return {
    result: {
      workspaceId,
      worktreePath,
      branch,
      trkorr,
      description,
      projectId,
      linkedJiraKey: linkedIssue?.displayKey ?? null,
    },
    warnings,
  };
}

interface InnerDialogProps extends SapTransportThreadDialogProps {
  readonly client: SapApiClient;
}

function SapTransportThreadDialogWithHook(props: SapTransportThreadDialogProps): ReactElement {
  const client = useSapClient(props.connection);
  return <SapTransportThreadDialogInner {...props} client={client} />;
}

export function SapTransportThreadDialog(props: SapTransportThreadDialogProps): ReactElement {
  if (props.client) {
    return <SapTransportThreadDialogInner {...props} client={props.client} />;
  }
  return <SapTransportThreadDialogWithHook {...props} />;
}

function SapTransportThreadDialogInner({
  client,
  defaultProjectId,
  linkedIssue,
  initialTrkorr,
  onCreated,
  onCancel,
  onNavigateSettings,
}: InnerDialogProps): ReactElement {
  const normalizedInitialTrkorr = initialTrkorr?.trim().toUpperCase() ?? "";
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState("");
  const [profiles, setProfiles] = useState<readonly ExtendedAvailableProfile[]>([]);
  const [projects, setProjects] = useState<readonly SettingsProject[]>([]);
  const [branches, setBranches] = useState<readonly string[]>([]);
  const [profileId, setProfileId] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [baseBranch, setBaseBranch] = useState("");

  const [mode, setMode] = useState<TransportThreadMode>(
    normalizedInitialTrkorr ? "manual" : "list",
  );
  const [transports, setTransports] = useState<readonly TransportOptionItem[]>([]);
  const [loadingTransports, setLoadingTransports] = useState(false);
  const [transportsError, setTransportsError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [ownerScope, setOwnerScope] = useState<TransportDialogOwnerScope>("all");
  const [selectedTrkorr, setSelectedTrkorr] = useState("");
  const [manualTrkorr, setManualTrkorr] = useState(normalizedInitialTrkorr);
  const [draftText, setDraftText] = useState(() => formatJiraTransportDescription(linkedIssue));
  const [packageName, setPackageName] = useState("");
  const [exportBaseline, setExportBaseline] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [submitError, setSubmitError] = useState("");

  const catalogAbortRef = useRef<AbortController | null>(null);
  const branchesAbortRef = useRef<AbortController | null>(null);
  const transportsAbortRef = useRef<AbortController | null>(null);
  const submitAbortRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP profiles, Git projects, and default branch catalog on mount
  useEffect(() => {
    const controller = new AbortController();
    catalogAbortRef.current?.abort();
    catalogAbortRef.current = controller;
    // oxlint-disable-next-line react/set-state-in-effect -- initiates async catalog read on mount
    setLoadingCatalog(true);
    setCatalogError("");
    void requestRaw<CreationOptionsPayload>(
      client,
      "sap.creationOptions",
      defaultProjectId ? { projectId: defaultProjectId } : {},
      { signal: controller.signal },
    )
      .then((options) => {
        if (controller.signal.aborted) return;
        const nextProfiles = options.profiles ?? [];
        const nextProjects = options.projects ?? [];
        const nextProfileId =
          options.defaultProfileId && nextProfiles.some((p) => p.id === options.defaultProfileId)
            ? options.defaultProfileId
            : (nextProfiles[0]?.id ?? "");
        const selected = nextProfiles.find((p) => p.id === nextProfileId) ?? null;
        const nextProjectId =
          defaultProjectId ||
          selected?.git?.projectId ||
          options.defaultGit?.projectId ||
          nextProjects[0]?.id ||
          "";
        const initialBranches = options.branches?.branches ?? [];
        const nextBranch =
          selected?.git?.baseBranch ||
          options.defaultGit?.baseBranch ||
          (options.branches ? defaultLocalBranch(options.branches) : "");

        setProfiles(nextProfiles);
        setProjects(nextProjects);
        setBranches(initialBranches);
        setProfileId(nextProfileId);
        setProjectId(nextProjectId);
        setBaseBranch(nextBranch);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setCatalogError(errorText(cause, "Не удалось загрузить профили и проекты SAP."));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCatalog(false);
      });

    return () => {
      controller.abort();
      submitAbortRef.current?.abort();
    };
  }, [client, defaultProjectId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Git branches whenever the selected project changes
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    branchesAbortRef.current?.abort();
    branchesAbortRef.current = controller;
    void requestRaw<BranchCatalog>(
      client,
      "sap.settingsBranches",
      { projectId },
      { signal: controller.signal },
    )
      .then((catalog) => {
        if (controller.signal.aborted) return;
        setBranches(catalog.branches);
        setBaseBranch((current) =>
          current && catalog.branches.includes(current) ? current : defaultLocalBranch(catalog),
        );
      })
      .catch(() => {
        // Branch catalog is optional when creating a worktree.
      });
    return () => controller.abort();
  }, [client, projectId]);

  const fetchTransports = useCallback(
    (targetProfileId: string, queryText = "") => {
      const controller = new AbortController();
      transportsAbortRef.current?.abort();
      transportsAbortRef.current = controller;
      setLoadingTransports(true);
      setTransportsError("");
      const run = async () => {
        try {
          const searchResult = await requestRaw<SapTransportsSearchResult>(
            client,
            "sap.transports.search",
            {
              profileId: targetProfileId,
              status: "modifiable",
              ...(queryText.trim() ? { query: queryText.trim() } : {}),
              limit: 100,
            },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          const items: TransportOptionItem[] = (searchResult.items ?? []).map((entry) => ({
            number: entry.trkorr,
            text: entry.description,
            owner: entry.owner,
            isOwn: entry.isOwn,
          }));
          setTransports(items);
          return;
        } catch (cause) {
          if (controller.signal.aborted) return;
          if (!isSearchRpcUnsupported(cause)) {
            setTransports([]);
            setTransportsError(errorText(cause, "Не удалось получить список запросов из SAP."));
            return;
          }
        }

        try {
          const result = await requestRaw<SapTransportOptionsResult>(
            client,
            "sap.transportOptions",
            { profileId: targetProfileId, status: "D" },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          setTransports(result.transports ?? []);
        } catch (cause) {
          if (controller.signal.aborted) return;
          setTransports([]);
          setTransportsError(errorText(cause, "Не удалось получить список запросов из SAP."));
        }
      };

      void run().finally(() => {
        if (!controller.signal.aborted) setLoadingTransports(false);
      });
      return controller;
    },
    [client],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches modifiable Workbench transports for the active SAP profile
  useEffect(() => {
    if (!profileId || mode !== "list") return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    const controller = fetchTransports(profileId);
    return () => controller.abort();
  }, [fetchTransports, mode, profileId]);

  const selectedProfile = profiles.find((item) => item.id === profileId) ?? null;
  const isPrdProfile = selectedProfile
    ? targetTone(`${selectedProfile.system} ${selectedProfile.label ?? ""}`) === "danger"
    : false;
  const isReadOnlyProfile = Boolean(selectedProfile?.readOnly) || isPrdProfile;

  const filteredTransports = filterModifiableTransports(transports, searchQuery, ownerScope);
  const selectedTransportItem = transports.find((item) => item.number === selectedTrkorr) ?? null;

  const effectiveMode: TransportThreadMode = mode === "create" && isReadOnlyProfile ? "list" : mode;

  const canSubmit =
    !loadingCatalog &&
    !submitting &&
    Boolean(profileId) &&
    Boolean(projectId) &&
    (effectiveMode === "list"
      ? Boolean(selectedTrkorr)
      : effectiveMode === "manual"
        ? Boolean(manualTrkorr.trim())
        : Boolean(draftText.trim()) && !isReadOnlyProfile);

  const handleProfileChange = (nextProfileId: string) => {
    setProfileId(nextProfileId);
    setSelectedTrkorr("");
    setSubmitError("");
    const nextProfile = profiles.find((item) => item.id === nextProfileId);
    if (nextProfile?.git?.projectId) {
      setProjectId(nextProfile.git.projectId);
    }
    if (nextProfile?.git?.baseBranch) {
      setBaseBranch(nextProfile.git.baseBranch);
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const controller = new AbortController();
    submitAbortRef.current?.abort();
    submitAbortRef.current = controller;
    setSubmitting(true);
    setSubmitError("");
    setProgressText("Создаём Git-worktree…");
    try {
      const { result } = await executeSapTransportThreadCreation({
        client,
        mode: effectiveMode,
        profileId,
        projectId,
        baseBranch,
        selectedTrkorr: effectiveMode === "manual" ? manualTrkorr : selectedTrkorr,
        selectedText: effectiveMode === "list" ? selectedTransportItem?.text : "",
        draftText,
        packageName,
        exportBaseline: effectiveMode !== "create" && exportBaseline,
        linkedIssue,
        signal: controller.signal,
        onProgress: setProgressText,
      });
      if (controller.signal.aborted) return;
      await onCreated(result);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setSubmitError(errorText(cause, "Не удалось создать тред SAP."));
    } finally {
      if (!controller.signal.aborted) {
        setSubmitting(false);
        setProgressText("");
      }
    }
  };

  if (loadingCatalog) {
    return (
      <div className="flex flex-col gap-3 bg-background p-4 text-foreground">
        <SapSkeleton className="h-5 w-48" label="Загружаем профили SAP" />
        <SapSkeleton className="h-9 w-full" label="Загружаем проекты" />
        <SapSkeleton className="h-24 w-full" label="Загружаем CTS-запросы" />
      </div>
    );
  }

  if (profiles.length === 0) {
    return (
      <div className="flex flex-col gap-3 bg-background p-4 text-foreground">
        {catalogError ? (
          <SapAlert title="Ошибка загрузки" tone="danger">
            {catalogError}
          </SapAlert>
        ) : null}
        <SapEmptyState
          action={
            <>
              {onNavigateSettings ? (
                <SapButton onClick={onNavigateSettings} size="sm" variant="default">
                  <SettingsIcon aria-hidden />
                  Открыть настройки SAP
                </SapButton>
              ) : null}
              <SapButton onClick={onCancel} size="sm" variant="ghost">
                Отмена
              </SapButton>
            </>
          }
          compact
          description="Настройте и проверьте хотя бы один профиль SAP, чтобы создавать треды по CTS-запросам."
          icon={PackageIcon}
          title="Нет настроенных профилей SAP"
        />
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-3 bg-background p-4 text-foreground"
      data-slot="sap-transport-thread-dialog"
    >
      <div className="flex items-center justify-between gap-2 border-border/60 border-b pb-2.5">
        <div className="min-w-0">
          <h2 className="truncate font-semibold text-sm text-foreground">
            Новый тред по CTS-запросу
          </h2>
          <p className="text-muted-foreground text-xs">
            Создаст Git-worktree, привяжет запрос и подготовит ABAP-бейзлайн
          </p>
        </div>
        {selectedProfile ? <SapTargetBadge emphasizePrd profile={selectedProfile} /> : null}
      </div>

      {catalogError ? (
        <SapAlert title="Неполные данные" tone="warning">
          {catalogError}
        </SapAlert>
      ) : null}

      {isReadOnlyProfile ? (
        <SapAlert title="Профиль только для чтения (PRD)" tone="danger">
          Создание новых CTS-запросов и запись в эту систему заблокированы. Доступна только привязка
          существующего запроса для чтения.
        </SapAlert>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <SapField label="Профиль SAP">
          <SapSelect
            ariaLabel="Профиль SAP"
            disabled={submitting}
            onValueChange={handleProfileChange}
            options={profiles.map((item) => ({
              value: item.id,
              label: targetTitle(item),
            }))}
            size="compact"
            value={profileId}
          />
        </SapField>

        <SapField label="Проект Git">
          <SapSelect
            ariaLabel="Проект Git"
            disabled={submitting || projects.length === 0}
            onValueChange={setProjectId}
            options={projects.map((item) => ({ value: item.id, label: item.name }))}
            placeholder="Выберите проект"
            size="compact"
            value={projectId}
          />
        </SapField>
      </div>

      {branches.length > 0 ? (
        <SapField label="Базовая ветка">
          <SapSelect
            ariaLabel="Базовая ветка"
            disabled={submitting}
            onValueChange={setBaseBranch}
            options={branches.map((branchName) => ({ value: branchName, label: branchName }))}
            placeholder="Ветка по умолчанию"
            size="compact"
            value={baseBranch}
          />
        </SapField>
      ) : null}

      <div className="flex flex-col gap-2">
        <SapTabs
          ariaLabel="Способ выбора CTS-запроса"
          items={modeItems.map((item) => ({
            ...item,
            ...(item.id === "create" && isReadOnlyProfile ? { disabled: true } : {}),
          }))}
          onValueChange={(next) => {
            if (next !== "list" && next !== "manual" && next !== "create") return;
            setMode(next);
            setSubmitError("");
          }}
          size="sm"
          value={effectiveMode}
        />

        {effectiveMode === "list" ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <SapSearchInput
                aria-label="Поиск по номеру, описанию или владельцу"
                className="h-7 rounded-md text-xs sm:h-7"
                disabled={submitting}
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                placeholder="Поиск CTS, Jira или владельца…"
                value={searchQuery}
              />
              <div
                aria-label="Фильтр владельца запросов"
                className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/35 p-0.5"
                role="group"
              >
                <button
                  aria-pressed={ownerScope === "own"}
                  className={`h-5.5 cursor-pointer rounded-sm px-2 text-2xs font-medium transition-colors outline-none ${
                    ownerScope === "own"
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => setOwnerScope("own")}
                  type="button"
                >
                  Мои
                </button>
                <button
                  aria-pressed={ownerScope === "all"}
                  className={`h-5.5 cursor-pointer rounded-sm px-2 text-2xs font-medium transition-colors outline-none ${
                    ownerScope === "all"
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => setOwnerScope("all")}
                  type="button"
                >
                  Все
                </button>
              </div>
              <SapIconButton
                disabled={submitting || loadingTransports}
                icon={RefreshCwIcon}
                label="Обновить список запросов SAP"
                onClick={() => {
                  if (profileId) fetchTransports(profileId, searchQuery);
                }}
                size="icon-sm"
              />
            </div>

            {transportsError ? (
              <SapAlert title="Список запросов SAP недоступен" tone="warning">
                {transportsError} Вы можете указать номер вручную во вкладке «По номеру» или создать
                новый запрос.
              </SapAlert>
            ) : loadingTransports ? (
              <SapSkeleton className="h-24 w-full" label="Загружаем изменяемые запросы SAP" />
            ) : filteredTransports.length > 0 ? (
              <ul
                aria-label="Изменяемые запросы SAP"
                className="flex max-h-48 flex-col gap-0.5 overflow-y-auto scrollbar-gutter-both rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-1"
              >
                {filteredTransports.map((item) => {
                  const active = item.number === selectedTrkorr;
                  return (
                    <li key={item.number}>
                      <button
                        aria-pressed={active}
                        className={`flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-left text-xs transition-colors ${
                          active
                            ? "bg-accent text-accent-foreground"
                            : "text-foreground hover:bg-accent/60"
                        }`}
                        disabled={submitting}
                        onClick={() => setSelectedTrkorr(item.number)}
                        type="button"
                      >
                        <span className="shrink-0 font-mono font-medium tabular-nums">
                          {item.number}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                          {item.text || "Без описания"}
                        </span>
                        {item.isOwn === false ? (
                          <SapBadge className="shrink-0" size="sm" variant="outline">
                            {item.owner ? `Чужой · ${item.owner}` : "Чужой"}
                          </SapBadge>
                        ) : item.owner ? (
                          <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                            {item.owner}
                          </span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="rounded-[var(--control-radius)] border border-border/60 bg-card/40 px-3 py-4 text-center text-muted-foreground text-xs">
                Изменяемые Workbench-запросы не найдены.
              </div>
            )}
          </div>
        ) : effectiveMode === "manual" ? (
          <SapField label="Номер CTS-запроса">
            <SapInput
              className="h-7 rounded-md font-mono text-xs uppercase sm:h-7"
              disabled={submitting}
              onChange={(event) => setManualTrkorr(event.currentTarget.value.toUpperCase())}
              placeholder="S4DK900142"
              value={manualTrkorr}
            />
          </SapField>
        ) : (
          <div className="flex flex-col gap-2">
            <SapField hint="До 60 символов (E07T-AS4TEXT)" label="Описание запроса">
              <SapInput
                className="h-7 rounded-md text-xs sm:h-7"
                disabled={submitting || isReadOnlyProfile}
                maxLength={60}
                onChange={(event) => setDraftText(event.currentTarget.value)}
                placeholder="Краткое описание доработки"
                value={draftText}
              />
            </SapField>
            <SapField hint="До 30 символов · необязательно" label="Пакет SAP">
              <SapInput
                className="h-7 rounded-md font-mono text-xs uppercase sm:h-7"
                disabled={submitting || isReadOnlyProfile}
                maxLength={30}
                onChange={(event) => setPackageName(event.currentTarget.value.toUpperCase())}
                placeholder="ZPACKAGE"
                value={packageName}
              />
            </SapField>
          </div>
        )}
      </div>

      <SapCheckbox
        checked={effectiveMode !== "create" && exportBaseline}
        description={
          effectiveMode === "create"
            ? "Новый запрос создаётся пустым. Выгрузка не требуется."
            : "Сохранит текущие версии объектов запроса в локальный Git-worktree"
        }
        disabled={submitting || effectiveMode === "create"}
        label="Выгрузить объекты запроса в Git-бейзлайн"
        onCheckedChange={setExportBaseline}
      />

      {progressText ? (
        <div
          aria-live="polite"
          className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-muted-foreground text-xs tabular-nums"
        >
          <GitBranchIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />
          <span>{progressText}</span>
        </div>
      ) : null}

      {submitError ? (
        <SapAlert size="compact" title="Не удалось создать тред SAP" tone="danger">
          {submitError}
        </SapAlert>
      ) : null}

      <div className="flex items-center justify-end gap-2 border-border/60 border-t pt-2.5">
        <SapButton disabled={submitting} onClick={onCancel} size="sm" variant="ghost">
          Отмена
        </SapButton>
        <SapButton
          disabled={!canSubmit}
          onClick={() => void handleSubmit()}
          pending={submitting}
          pendingLabel="Создаём…"
          size="sm"
          variant="default"
        >
          Создать тред SAP
        </SapButton>
      </div>
    </div>
  );
}
