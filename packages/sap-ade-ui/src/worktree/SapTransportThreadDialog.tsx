import { RefreshCwIcon } from "lucide-react";
import { type ReactElement, useCallback, useEffect, useState } from "react";
import type {
  AvailableProfile,
  BranchCatalog,
  ExportPlan,
  SapCheckoutWarning,
  SettingsProject,
  Workspace,
} from "../core/models";
import { defaultLocalBranch, normalizeSapWarnings } from "../core/models";
import { SapRpcError, type SapApiClient, type SapRequestOptions } from "../core/sapApiClient";
import type { SapTransportOptionsResult, SapTransportsSearchResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapField, SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTabs } from "../core/ui/SapTabs";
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
export type TransportDialogOwnerScope = "own" | "all";

export interface TransportOptionItem {
  readonly number: string;
  readonly text: string;
  readonly owner?: string | undefined;
  readonly isOwn?: boolean | undefined;
}

interface ExtendedProfile extends AvailableProfile {
  readonly readOnly?: boolean | undefined;
  readonly git?:
    | { readonly projectId?: string | undefined; readonly baseBranch?: string | undefined }
    | undefined;
}

interface CreationOptionsPayload {
  readonly projects: readonly SettingsProject[];
  readonly profiles: readonly ExtendedProfile[];
  readonly branches?: BranchCatalog | undefined;
  readonly defaultProfileId?: string | null | undefined;
  readonly defaultGit?:
    | { readonly projectId?: string | undefined; readonly baseBranch?: string | undefined }
    | null
    | undefined;
}

function requestRaw<T>(
  client: SapApiClient,
  method: string,
  params?: unknown,
  options?: SapRequestOptions,
): Promise<T> {
  return (client.request as (m: string, p?: unknown, o?: SapRequestOptions) => Promise<T>)(
    method,
    params,
    options,
  );
}

export function filterModifiableTransports(
  transports: readonly TransportOptionItem[],
  query: string,
  ownerScope: TransportDialogOwnerScope = "all",
): readonly TransportOptionItem[] {
  const scoped = ownerScope === "own" ? transports.filter((i) => i.isOwn !== false) : transports;
  const term = query.trim().toLocaleLowerCase();
  if (!term) return scoped.slice(0, 500);
  return scoped
    .filter((i) => `${i.number} ${i.text} ${i.owner ?? ""}`.toLocaleLowerCase().includes(term))
    .slice(0, 500);
}

export function buildTransportWorktreeName(input: {
  readonly mode: TransportThreadMode;
  readonly trkorr?: string | undefined;
  readonly draftText?: string | undefined;
  readonly linkedIssue?: Pick<SapAdeThreadIssueSummary, "displayKey"> | null | undefined;
}): string {
  if (input.mode !== "create" && input.trkorr?.trim()) return input.trkorr.trim().toUpperCase();
  const slug = (input.linkedIssue?.displayKey?.trim() || input.draftText?.trim() || "")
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
  const trimmedTr = input.selectedTrkorr?.trim().toUpperCase() ?? "";
  const trimmedDraft = input.draftText?.trim() ?? "";
  const worktreeName = buildTransportWorktreeName({
    mode: input.mode,
    trkorr: trimmedTr,
    draftText: trimmedDraft,
    linkedIssue: input.linkedIssue,
  });

  input.onProgress?.("Создаём Git-worktree…");
  const created = await requestRaw<{
    workspaceId?: string;
    worktreePath?: string;
    branch?: string;
    workspace?: Workspace & { path?: string; branch?: string };
  }>(
    input.client,
    "sap.create",
    {
      projectId: input.projectId,
      ...(input.baseBranch?.trim() ? { baseBranch: input.baseBranch.trim() } : {}),
      profileId: input.profileId,
      name: worktreeName,
    },
    { signal: input.signal, caller: { surface: "panel", contributionId: "sap" } },
  );

  const workspaceId = created.workspaceId ?? created.workspace?.workspaceId ?? "";
  if (!workspaceId) throw new Error("Сервер SAP не вернул идентификатор созданного worktree.");
  const worktreePath = created.worktreePath ?? created.workspace?.path ?? "";
  const branch = created.branch ?? created.workspace?.branch ?? `sap/${worktreeName.toLowerCase()}`;
  const caller = { surface: "panel", contributionId: "sap", workspaceId } as const;

  let trkorr = trimmedTr;
  let description = input.selectedText?.trim() ?? "";
  let exportPlan: ExportPlan | undefined;

  if (input.mode === "create") {
    input.onProgress?.("Создаём CTS-запрос…");
    const res = await requestRaw<{ number?: string }>(
      input.client,
      "sap.createTransport",
      {
        workspaceId,
        text: trimmedDraft,
        packageName: input.packageName?.trim().toUpperCase() ?? "",
      },
      { signal: input.signal, caller },
    );
    trkorr = res.number?.trim() ?? "";
    description = trimmedDraft;
  } else {
    input.onProgress?.("Привязываем CTS-запрос…");
    const bound = await requestRaw<{ number?: string; text?: string; exportPlan?: ExportPlan }>(
      input.client,
      "sap.bindTransport",
      { workspaceId, number: trimmedTr },
      { signal: input.signal, caller },
    );
    trkorr = bound.number?.trim() || trimmedTr;
    description = bound.text?.trim() || description;
    exportPlan = bound.exportPlan;
  }

  const warnings: string[] = [];
  if (input.mode !== "create" && input.exportBaseline && trkorr) {
    let plan = exportPlan;
    if (!plan) {
      try {
        plan = await requestRaw<ExportPlan>(
          input.client,
          "sap.prepareTransportExport",
          { workspaceId, number: trkorr },
          { signal: input.signal, caller },
        );
      } catch (cause) {
        if (input.signal?.aborted) throw cause;
        warnings.push(errorText(cause, "Не удалось подготовить выгрузку ABAP-бейзлайна."));
      }
    }
    if (plan && plan.total > 0) {
      for (let index = 0; index < plan.total; index += 1) {
        if (input.signal?.aborted) break;
        input.onProgress?.(`Выгружаем ABAP-бейзлайн (${index + 1} / ${plan.total})…`);
        try {
          const stepRes = await requestRaw<{ step?: { warnings?: readonly SapCheckoutWarning[] } }>(
            input.client,
            "sap.exportTransportStep",
            { workspaceId, planId: plan.id, index },
            { signal: input.signal, caller },
          );
          warnings.push(...normalizeSapWarnings(stepRes.step?.warnings));
        } catch (cause) {
          if (input.signal?.aborted) throw cause;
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
      projectId: input.projectId,
      linkedJiraKey: input.linkedIssue?.displayKey ?? null,
    },
    warnings,
  };
}

function SapTransportThreadDialogWithHook(props: SapTransportThreadDialogProps): ReactElement {
  const client = useSapClient(props.connection);
  return <SapTransportThreadDialogInner {...props} client={client} />;
}

export function SapTransportThreadDialog(props: SapTransportThreadDialogProps): ReactElement {
  if (props.client) return <SapTransportThreadDialogInner {...props} client={props.client} />;
  return <SapTransportThreadDialogWithHook {...props} />;
}

function SapTransportThreadDialogInner({
  client,
  defaultProjectId,
  initialTrkorr,
  linkedIssue,
  onCreated,
  onCancel,
}: SapTransportThreadDialogProps & { readonly client: SapApiClient }): ReactElement {
  const [options, setOptions] = useState<CreationOptionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [profileId, setProfileId] = useState("");
  const [projectId, setProjectId] = useState(defaultProjectId ?? "");
  const [baseBranch, setBaseBranch] = useState("");
  const [mode, setMode] = useState<TransportThreadMode>(initialTrkorr?.trim() ? "manual" : "list");
  const [transports, setTransports] = useState<readonly TransportOptionItem[]>([]);
  const [query, setQuery] = useState("");
  const [selectedTrkorr, setSelectedTrkorr] = useState(initialTrkorr?.trim().toUpperCase() ?? "");
  const [draftText, setDraftText] = useState(() =>
    linkedIssue ? formatJiraTransportDescription(linkedIssue) : "",
  );
  const [packageName, setPackageName] = useState("");
  const [exportBaseline, setExportBaseline] = useState(true);
  const [busyStep, setBusyStep] = useState<string | null>(null);

  const loadOptions = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const payload = await requestRaw<CreationOptionsPayload>(client, "sap.creationOptions", {});
      setOptions(payload);
      const writableProfiles = payload.profiles.filter((p) => !p.readOnly);
      const nextProfile =
        payload.defaultProfileId ?? writableProfiles[0]?.id ?? payload.profiles[0]?.id ?? "";
      setProfileId((prev) => prev || nextProfile);
      const nextProject =
        defaultProjectId ?? payload.defaultGit?.projectId ?? payload.projects[0]?.id ?? "";
      setProjectId((prev) => prev || nextProject);
      setBaseBranch(
        (prev) =>
          prev ||
          payload.defaultGit?.baseBranch ||
          (payload.branches ? defaultLocalBranch(payload.branches) : ""),
      );
    } catch (cause) {
      setError(errorText(cause, "Не удалось загрузить настройки SAP."));
    } finally {
      setLoading(false);
    }
  }, [client, defaultProjectId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP creation options on mount
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void loadOptions();
    });
    return () => {
      active = false;
    };
  }, [loadOptions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads modifiable transports for selected profile
  useEffect(() => {
    if (!profileId || mode !== "list") return;
    let cancelled = false;
    void requestRaw<SapTransportsSearchResult>(client, "sap.transports.search", {
      profileId,
      owner: "self",
      status: "D",
    })
      .then((res) => {
        if (!cancelled)
          setTransports(
            (res.items ?? []).map((i) => ({
              number: i.trkorr,
              text: i.description,
              owner: i.owner,
              isOwn: i.isOwn,
            })),
          );
      })
      .catch(async (cause) => {
        if (cancelled) return;
        if (cause instanceof SapRpcError && cause.httpStatus === 404) {
          try {
            const fallback = await requestRaw<SapTransportOptionsResult>(
              client,
              "sap.transportOptions",
              { profileId },
            );
            if (!cancelled) setTransports(fallback.transports ?? []);
          } catch {
            /* ignore */
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, mode, profileId]);

  const filtered = filterModifiableTransports(transports, query);
  const selectedItem = transports.find((t) => t.number === selectedTrkorr);
  const canSubmit = Boolean(
    !busyStep &&
    profileId &&
    projectId &&
    (mode === "create" ? draftText.trim() : selectedTrkorr.trim()),
  );

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setError("");
    setBusyStep("Подготовка…");
    try {
      const out = await executeSapTransportThreadCreation({
        client,
        mode,
        profileId,
        projectId,
        baseBranch,
        selectedTrkorr,
        selectedText: selectedItem?.text,
        draftText,
        packageName,
        exportBaseline,
        linkedIssue,
        onProgress: setBusyStep,
      });
      onCreated?.(out.result);
    } catch (cause) {
      setError(errorText(cause, "Не удалось создать тред SAP."));
    } finally {
      setBusyStep(null);
    }
  };

  if (loading)
    return (
      <div className="flex flex-col gap-2 p-4 text-xs text-muted-foreground">
        <span>Загружаем профили SAP…</span>
        <SapSkeleton className="h-12 w-full" />
      </div>
    );

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border/60 bg-card p-4 text-foreground"
      data-slot="sap-transport-thread-dialog"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium text-sm">Новый тред по транспорту SAP</h2>
        <div className="flex items-center gap-1">
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить"
            onClick={() => void loadOptions()}
            size="icon-xs"
          />
        </div>
      </div>

      {error ? (
        <SapAlert size="compact" tone="danger">
          {error}
        </SapAlert>
      ) : null}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <SapField label="Профиль SAP">
          <SapSelect onChange={(e) => setProfileId(e.currentTarget.value)} value={profileId}>
            {(options?.profiles ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </SapSelect>
        </SapField>
        <SapField label="Git-проект">
          <SapSelect onChange={(e) => setProjectId(e.currentTarget.value)} value={projectId}>
            {(options?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SapSelect>
        </SapField>
      </div>

      <SapTabs
        ariaLabel="Режим выбора транспорта"
        items={[
          { id: "list", label: "Выбрать запрос" },
          { id: "manual", label: "Ввести номер" },
          { id: "create", label: "Создать новый" },
        ]}
        onValueChange={(id: string) => setMode(id as TransportThreadMode)}
        value={mode}
      />

      {mode === "list" ? (
        <div className="flex flex-col gap-1.5">
          <SapSearchInput
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder="Фильтр по номеру или описанию…"
            value={query}
          />
          <div className="max-h-48 divide-y divide-border/40 overflow-y-auto rounded-md border border-border/60">
            {filtered.map((item) => (
              <button
                className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-accent/50 ${selectedTrkorr === item.number ? "bg-accent" : ""}`}
                key={item.number}
                onClick={() => setSelectedTrkorr(item.number)}
                type="button"
              >
                <span className="font-mono font-medium">{item.number}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.text}</span>
              </button>
            ))}
          </div>
        </div>
      ) : mode === "manual" ? (
        <SapField label="Номер CTS-запроса">
          <SapInput
            onChange={(e) => setSelectedTrkorr(e.currentTarget.value.toUpperCase())}
            placeholder="DEVK900123"
            value={selectedTrkorr}
          />
        </SapField>
      ) : (
        <div className="flex flex-col gap-2">
          <SapField label="Описание запроса">
            <SapInput
              onChange={(e) => setDraftText(e.currentTarget.value)}
              placeholder="Краткое описание изменений"
              value={draftText}
            />
          </SapField>
          <SapField label="Пакет (опционально)">
            <SapInput
              onChange={(e) => setPackageName(e.currentTarget.value.toUpperCase())}
              placeholder="ZPKG"
              value={packageName}
            />
          </SapField>
        </div>
      )}

      {mode !== "create" ? (
        <label className="flex items-center gap-2 text-xs">
          <SapCheckbox
            checked={exportBaseline}
            onCheckedChange={(v) => setExportBaseline(Boolean(v))}
          />
          <span>Выгрузить ABAP-бейзлайн после привязки</span>
        </label>
      ) : null}

      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <SapButton onClick={onCancel} size="sm" variant="ghost">
            Отмена
          </SapButton>
        ) : null}
        <SapButton
          disabled={!canSubmit}
          onClick={() => void handleSubmit()}
          pending={Boolean(busyStep)}
          pendingLabel={busyStep ?? undefined}
          size="sm"
          variant="default"
        >
          Создать тред
        </SapButton>
      </div>
    </div>
  );
}
