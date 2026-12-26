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
interface CreationOptions {
  readonly projects: readonly SettingsProject[];
  readonly profiles: readonly (AvailableProfile & { readonly readOnly?: boolean | undefined })[];
  readonly branches?: BranchCatalog | undefined;
  readonly defaultProfileId?: string | null | undefined;
  readonly defaultGit?:
    | { readonly projectId?: string; readonly baseBranch?: string }
    | null
    | undefined;
}

const rawReq = <T,>(
  client: SapApiClient,
  method: string,
  params?: unknown,
  options?: SapRequestOptions,
) =>
  (client.request as (m: string, p?: unknown, o?: SapRequestOptions) => Promise<T>)(
    method,
    params,
    options,
  );

export function filterModifiableTransports(
  transports: readonly TransportOptionItem[],
  query: string,
  ownerScope: TransportDialogOwnerScope = "all",
): readonly TransportOptionItem[] {
  const scoped = ownerScope === "own" ? transports.filter((i) => i.isOwn !== false) : transports;
  const term = query.trim().toLocaleLowerCase();
  return (
    term
      ? scoped.filter((i) =>
          `${i.number} ${i.text} ${i.owner ?? ""}`.toLocaleLowerCase().includes(term),
        )
      : scoped
  ).slice(0, 500);
}

export function buildTransportWorktreeName(input: {
  readonly mode: TransportThreadMode;
  readonly trkorr?: string | undefined;
  readonly draftText?: string | undefined;
  readonly linkedIssue?: Pick<SapAdeThreadIssueSummary, "displayKey"> | null | undefined;
}): string {
  if (input.mode !== "create" && input.trkorr?.trim()) return input.trkorr.trim().toUpperCase();
  return (
    (input.linkedIssue?.displayKey?.trim() || input.draftText?.trim() || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "sap-transport"
  );
}

export async function executeSapTransportThreadCreation(input: {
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
}): Promise<{
  readonly result: SapTransportThreadCreatedResult;
  readonly warnings: readonly string[];
}> {
  const [trimmedTr, trimmedDraft] = [
    input.selectedTrkorr?.trim().toUpperCase() ?? "",
    input.draftText?.trim() ?? "",
  ];
  const name = buildTransportWorktreeName({
    mode: input.mode,
    trkorr: trimmedTr,
    draftText: trimmedDraft,
    linkedIssue: input.linkedIssue,
  });

  input.onProgress?.("Создаём Git-worktree…");
  const created = await rawReq<{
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
      name,
    },
    { signal: input.signal, caller: { surface: "panel", contributionId: "sap" } },
  );
  const workspaceId = created.workspaceId ?? created.workspace?.workspaceId ?? "";
  if (!workspaceId) throw new Error("Сервер SAP не вернул идентификатор созданного worktree.");
  const reqOpts = {
    signal: input.signal,
    caller: { surface: "panel" as const, contributionId: "sap" as const, workspaceId },
  };

  let trkorr = trimmedTr;
  let description = input.selectedText?.trim() ?? "";
  let plan: ExportPlan | undefined;
  if (input.mode === "create") {
    input.onProgress?.("Создаём CTS-запрос…");
    const res = await rawReq<{ number?: string }>(
      input.client,
      "sap.createTransport",
      {
        workspaceId,
        text: trimmedDraft,
        packageName: input.packageName?.trim().toUpperCase() ?? "",
      },
      reqOpts,
    );
    trkorr = res.number?.trim() ?? "";
    description = trimmedDraft;
  } else {
    input.onProgress?.("Привязываем CTS-запрос…");
    const bound = await rawReq<{ number?: string; text?: string; exportPlan?: ExportPlan }>(
      input.client,
      "sap.bindTransport",
      { workspaceId, number: trimmedTr },
      reqOpts,
    );
    trkorr = bound.number?.trim() || trimmedTr;
    description = bound.text?.trim() || description;
    plan = bound.exportPlan;
  }

  const warnings: string[] = [];
  if (input.mode !== "create" && input.exportBaseline && trkorr) {
    if (!plan) {
      try {
        plan = await rawReq<ExportPlan>(
          input.client,
          "sap.prepareTransportExport",
          { workspaceId, number: trkorr },
          reqOpts,
        );
      } catch (c) {
        if (input.signal?.aborted) throw c;
        warnings.push(errorText(c, "Не удалось подготовить выгрузку ABAP-бейзлайна."));
      }
    }
    for (let index = 0; plan && index < plan.total && !input.signal?.aborted; index += 1) {
      input.onProgress?.(`Выгружаем ABAP-бейзлайн (${index + 1} / ${plan.total})…`);
      try {
        const step = await rawReq<{ step?: { warnings?: readonly SapCheckoutWarning[] } }>(
          input.client,
          "sap.exportTransportStep",
          { workspaceId, planId: plan.id, index },
          reqOpts,
        );
        warnings.push(...normalizeSapWarnings(step.step?.warnings));
      } catch (c) {
        if (input.signal?.aborted) throw c;
        warnings.push(
          errorText(c, `Шаг ${index + 1} выгрузки ABAP-бейзлайна завершился с ошибкой.`),
        );
      }
    }
  }
  return {
    result: {
      workspaceId,
      worktreePath: created.worktreePath ?? created.workspace?.path ?? "",
      branch: created.branch ?? created.workspace?.branch ?? `sap/${name.toLowerCase()}`,
      trkorr,
      description,
      projectId: input.projectId,
      linkedJiraKey: input.linkedIssue?.displayKey ?? null,
    },
    warnings,
  };
}

const SapTransportThreadDialogWithHook = (props: SapTransportThreadDialogProps): ReactElement => (
  <SapTransportThreadDialogInner {...props} client={useSapClient(props.connection)} />
);
export const SapTransportThreadDialog = (props: SapTransportThreadDialogProps): ReactElement =>
  props.client ? (
    <SapTransportThreadDialogInner {...props} client={props.client} />
  ) : (
    <SapTransportThreadDialogWithHook {...props} />
  );

function SapTransportThreadDialogInner({
  client,
  defaultProjectId,
  initialTrkorr,
  linkedIssue,
  onCreated,
  onCancel,
}: SapTransportThreadDialogProps & { readonly client: SapApiClient }): ReactElement {
  const [opts, setOpts] = useState<{
    data: CreationOptions | null;
    loading: boolean;
    error: string;
  }>({ data: null, loading: true, error: "" });
  const [form, setForm] = useState(() => ({
    profileId: "",
    projectId: defaultProjectId ?? "",
    baseBranch: "",
    mode: (initialTrkorr?.trim() ? "manual" : "list") as TransportThreadMode,
    query: "",
    trkorr: initialTrkorr?.trim().toUpperCase() ?? "",
    draftText: linkedIssue ? formatJiraTransportDescription(linkedIssue) : "",
    packageName: "",
    exportBaseline: true,
  }));
  const [transports, setTransports] = useState<readonly TransportOptionItem[]>([]);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const patch = (p: Partial<typeof form>) => setForm((s) => ({ ...s, ...p }));

  const loadOptions = useCallback(async () => {
    setOpts((s) => ({ ...s, loading: true, error: "" }));
    try {
      const data = await rawReq<CreationOptions>(client, "sap.creationOptions", {});
      setOpts({ data, loading: false, error: "" });
      const nextProf =
        data.defaultProfileId ??
        data.profiles.find((p) => !p.readOnly)?.id ??
        data.profiles[0]?.id ??
        "";
      const nextProj = defaultProjectId ?? data.defaultGit?.projectId ?? data.projects[0]?.id ?? "";
      const nextBranch =
        data.defaultGit?.baseBranch || (data.branches ? defaultLocalBranch(data.branches) : "");
      setForm((s) => ({
        ...s,
        profileId: s.profileId || nextProf,
        projectId: s.projectId || nextProj,
        baseBranch: s.baseBranch || nextBranch,
      }));
    } catch (c) {
      setOpts({
        data: null,
        loading: false,
        error: errorText(c, "Не удалось загрузить настройки SAP."),
      });
    }
  }, [client, defaultProjectId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP creation options on mount
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => active && void loadOptions());
    return () => {
      active = false;
    };
  }, [loadOptions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads modifiable transports for selected profile
  useEffect(() => {
    if (!form.profileId || form.mode !== "list") return;
    let cancelled = false;
    void rawReq<SapTransportsSearchResult>(client, "sap.transports.search", {
      profileId: form.profileId,
      owner: "self",
      status: "D",
    })
      .then(
        (res) =>
          !cancelled &&
          setTransports(
            (res.items ?? []).map((i) => ({
              number: i.trkorr,
              text: i.description,
              owner: i.owner,
              isOwn: i.isOwn,
            })),
          ),
      )
      .catch(async (c) => {
        if (!cancelled && c instanceof SapRpcError && c.httpStatus === 404) {
          const fb = await rawReq<SapTransportOptionsResult>(client, "sap.transportOptions", {
            profileId: form.profileId,
          }).catch(() => null);
          if (!cancelled && fb) setTransports(fb.transports ?? []);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, form.mode, form.profileId]);

  const filtered = filterModifiableTransports(transports, form.query);
  const canSubmit = Boolean(
    !busyStep &&
    form.profileId &&
    form.projectId &&
    (form.mode === "create" ? form.draftText.trim() : form.trkorr.trim()),
  );

  const submit = async () => {
    if (!canSubmit) return;
    setOpts((s) => ({ ...s, error: "" }));
    setBusyStep("Подготовка…");
    try {
      const out = await executeSapTransportThreadCreation({
        client,
        mode: form.mode,
        profileId: form.profileId,
        projectId: form.projectId,
        baseBranch: form.baseBranch,
        selectedTrkorr: form.trkorr,
        selectedText: transports.find((t) => t.number === form.trkorr)?.text,
        draftText: form.draftText,
        packageName: form.packageName,
        exportBaseline: form.exportBaseline,
        linkedIssue,
        onProgress: setBusyStep,
      });
      onCreated?.(out.result);
    } catch (c) {
      setOpts((s) => ({ ...s, error: errorText(c, "Не удалось создать тред SAP.") }));
    } finally {
      setBusyStep(null);
    }
  };

  if (opts.loading)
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
        <SapIconButton
          icon={RefreshCwIcon}
          label="Обновить"
          onClick={() => void loadOptions()}
          size="icon-xs"
        />
      </div>
      {opts.error ? (
        <SapAlert size="compact" tone="danger">
          {opts.error}
        </SapAlert>
      ) : null}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <SapField label="Профиль SAP">
          <SapSelect
            onChange={(e) => patch({ profileId: e.currentTarget.value })}
            value={form.profileId}
          >
            {(opts.data?.profiles ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </SapSelect>
        </SapField>
        <SapField label="Git-проект">
          <SapSelect
            onChange={(e) => patch({ projectId: e.currentTarget.value })}
            value={form.projectId}
          >
            {(opts.data?.projects ?? []).map((p) => (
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
        onValueChange={(id: string) => patch({ mode: id as TransportThreadMode })}
        value={form.mode}
      />
      {form.mode === "list" ? (
        <div className="flex flex-col gap-1.5">
          <SapSearchInput
            onChange={(e) => patch({ query: e.currentTarget.value })}
            placeholder="Фильтр по номеру или описанию…"
            value={form.query}
          />
          <div className="max-h-48 divide-y divide-border/40 overflow-y-auto rounded-md border border-border/60">
            {filtered.map((item) => (
              <button
                className={`flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-accent/50 ${form.trkorr === item.number ? "bg-accent" : ""}`}
                key={item.number}
                onClick={() => patch({ trkorr: item.number })}
                type="button"
              >
                <span className="font-mono font-medium">{item.number}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.text}</span>
              </button>
            ))}
          </div>
        </div>
      ) : form.mode === "manual" ? (
        <SapField label="Номер CTS-запроса">
          <SapInput
            onChange={(e) => patch({ trkorr: e.currentTarget.value.toUpperCase() })}
            placeholder="DEVK900123"
            value={form.trkorr}
          />
        </SapField>
      ) : (
        <div className="flex flex-col gap-2">
          <SapField label="Описание запроса">
            <SapInput
              onChange={(e) => patch({ draftText: e.currentTarget.value })}
              placeholder="Краткое описание изменений"
              value={form.draftText}
            />
          </SapField>
          <SapField label="Пакет (опционально)">
            <SapInput
              onChange={(e) => patch({ packageName: e.currentTarget.value.toUpperCase() })}
              placeholder="ZPKG"
              value={form.packageName}
            />
          </SapField>
        </div>
      )}
      {form.mode !== "create" ? (
        <label className="flex items-center gap-2 text-xs">
          <SapCheckbox
            checked={form.exportBaseline}
            onCheckedChange={(v) => patch({ exportBaseline: Boolean(v) })}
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
          onClick={() => void submit()}
          pending={Boolean(busyStep)}
          pendingLabel={busyStep ?? undefined}
          size="sm"
        >
          Создать тред
        </SapButton>
      </div>
    </div>
  );
}
