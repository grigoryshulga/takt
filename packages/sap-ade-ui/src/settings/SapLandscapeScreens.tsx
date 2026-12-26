import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  ListIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  applySelectedSystem,
  blankDraft,
  buildProfileInput,
  defaultEnvCapabilities,
  defaultGateway,
  defaultSystem,
  emptyLogin,
  formatEnvLabel,
  gatewayError,
  resolveProfileEnvironment,
  systemKey,
  targetTone,
  validateProfileDraft,
  type BranchCatalog,
  type CredentialMode,
  type FieldErrors,
  type GitChoice,
  type Login,
  type PublicLandscapeEnvironment,
  type SapEnvCapabilities,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsDraft,
  type SettingsEditor,
  type SettingsProfile,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapSettingsSnapshot, SapSettingsTestRequest } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { SapField, SapInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { ProfileOverflowMenu } from "./ProfileListCard";
import { SapMixedIndicator } from "./SapMixedIndicator";
import type { SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";
import { storageBlockMessage, type CredentialStoragePolicy } from "./SecretProtectionBanner";
import { SapSettingsGroup, settingsErrorMessage as messageOf } from "./SettingsLayout";

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "TEST", "PRD"];
const STMS_ENVS = ["DEV", "TEST", "PRD"] as const;
const ENV_ROLE: Readonly<Record<SapEnvironment, string>> = {
  DEV: "Чтение и запись",
  DEV_DATA: "Только чтение",
  TEST: "Только чтение",
  PRD: "Ограничено",
};
const PROD_SWITCHES: readonly {
  readonly key: SapLandscapeCapabilityKey;
  readonly label: string;
}[] = [
  { key: "se16Read", label: "Чтение таблиц (SE16)" },
  { key: "st22Dumps", label: "Просмотр дампов (ST22)" },
  { key: "stmsStatus", label: "Статусы переносов (STMS)" },
  { key: "readSource", label: "Чтение исходного кода" },
];

const envName = (e: SapEnvironment) => (e === "DEV_DATA" ? "DEV Данные" : formatEnvLabel(e));
const isEnvCfg = (p: SettingsProfile | null, e: Exclude<SapEnvironment, "DEV">) => {
  const x = p ? resolveProfileEnvironment(p, e) : null;
  return x !== null && x.enabled !== false;
};
const parseNs = (raw: string) =>
  raw.trim() ? raw.split(",").map((v) => v.trim().toUpperCase()) : [];
const nsEq = (raw: string, saved?: readonly string[]) =>
  [...new Set(parseNs(raw))].sort().join(",") === [...new Set(saved ?? [])].sort().join(",");

interface ContourDraft {
  readonly baseUrl: string;
  readonly client: string;
  readonly system: string;
  readonly credentialMode: CredentialMode;
  readonly user: string;
  readonly password: string;
  readonly replaceSecret: boolean;
  readonly userFile: string;
  readonly passwordFile: string;
  readonly capabilities: SapEnvCapabilities;
}
type ContourFieldErrors = Partial<
  Record<"baseUrl" | "client" | "system" | "user" | "password", string>
>;
export interface ContourTestState {
  readonly busy: boolean;
  readonly ok: boolean;
  readonly error: string | null;
}

const effMode = (d: ContourDraft, i: ContourDraft): CredentialMode =>
  d.credentialMode === "stored" ||
  d.replaceSecret ||
  d.password.length > 0 ||
  (d.user.trim() !== i.user.trim() && d.user.trim().length > 0)
    ? "stored"
    : "files";

const sendStored = (d: ContourDraft, i: ContourDraft, hasStored: boolean) =>
  effMode(d, i) === "stored" &&
  (!hasStored || d.replaceSecret || d.user.trim() !== i.user.trim() || d.password.length > 0);

function envCredPatch(d: ContourDraft, i: ContourDraft, hasStored: boolean) {
  const mode = effMode(d, i);
  if (mode === "files") {
    return { mode, patch: { userFile: d.userFile.trim(), passwordFile: d.passwordFile.trim() } };
  }
  const withCreds = sendStored(d, i, hasStored) && d.password.length > 0;
  return {
    mode,
    patch: withCreds ? { credentials: { user: d.user.trim(), password: d.password } } : {},
  };
}

export function buildContourTestRequest(p: {
  readonly profile: SettingsProfile;
  readonly env: SapEnvironment;
  readonly draft: ContourDraft;
  readonly initial: ContourDraft;
  readonly hasStoredSecret: boolean;
}): SapSettingsTestRequest {
  return {
    profileId: p.profile.id,
    env: p.env,
    environment: {
      env: p.env,
      system: p.draft.system.trim() || p.env,
      client: p.draft.client.trim(),
      baseUrl: p.draft.baseUrl.trim(),
      ...envCredPatch(p.draft, p.initial, p.hasStoredSecret).patch,
    },
  };
}

export async function runContourSettingsTest(
  client: SapApiClient,
  request: SapSettingsTestRequest,
  baseUrl: string,
): Promise<ContourTestState> {
  try {
    const r = await client.request("sap.settingsTest", request, { timeoutMs: 45_000 });
    return r.connected
      ? { busy: false, ok: true, error: null }
      : { busy: false, ok: false, error: `Ошибка подключения к ${baseUrl}` };
  } catch (e) {
    return { busy: false, ok: false, error: messageOf(e, `Таймаут подключения к ${baseUrl}`) };
  }
}

export function createContourDraft(
  p: SettingsProfile,
  env: SapEnvironment,
  ex: PublicLandscapeEnvironment | null,
  _keyring: boolean,
): ContourDraft {
  const dev = env === "DEV_DATA" ? resolveProfileEnvironment(p, "DEV") : null;
  const isDev = env === "DEV";
  return {
    baseUrl: ex?.baseUrl ?? dev?.baseUrl ?? p.baseUrl ?? defaultGateway,
    client: ex?.client ?? (isDev ? (p.client ?? "") : ""),
    system:
      ex?.system ??
      (isDev ? (p.system ?? "") : (dev?.system ?? (env === "DEV_DATA" ? (p.system ?? "") : ""))),
    credentialMode: ex?.credentialMode ?? (isDev ? (p.credentialMode ?? "stored") : "stored"),
    user: ex?.user ?? "",
    password: "",
    replaceSecret: !isDev && ex === null,
    userFile: ex?.userFile ?? (isDev ? (p.userFile ?? "") : ""),
    passwordFile: ex?.passwordFile ?? (isDev ? (p.passwordFile ?? "") : ""),
    capabilities: ex?.capabilities ?? defaultEnvCapabilities(env),
  };
}

function validateContour(d: ContourDraft, i: ContourDraft, hasStored: boolean): ContourFieldErrors {
  const errs: ContourFieldErrors = {};
  const uErr = gatewayError(d.baseUrl);
  if (uErr) errs.baseUrl = uErr;
  if (!/^[\w-]+$/.test(d.system.trim())) errs.system = "Введите ID системы из настроек шлюза.";
  if (!/^\d{3}$/.test(d.client.trim())) errs.client = "Введите три цифры клиента.";
  if (effMode(d, i) === "stored" && sendStored(d, i, hasStored)) {
    if (!d.user.trim() || /[:\r\n\x00]/.test(d.user.trim())) errs.user = "Введите логин SAP.";
    if (!d.password || /[\r\n\x00]/.test(d.password)) errs.password = "Введите пароль SAP.";
  }
  return errs;
}

const isContourDirty = (d: ContourDraft, i: ContourDraft, env: SapEnvironment) =>
  d.baseUrl !== i.baseUrl ||
  d.client !== i.client ||
  d.system !== i.system ||
  d.credentialMode !== i.credentialMode ||
  d.user !== i.user ||
  d.password.length > 0 ||
  (env === "PRD" && PROD_SWITCHES.some((s) => d.capabilities[s.key] !== i.capabilities[s.key]));

function GitFields(p: {
  readonly client: SapApiClient;
  readonly disabled: boolean;
  readonly git: GitChoice | null;
  readonly onChange: (git: GitChoice | null) => void;
  readonly snapshot: SapSettingsSnapshot;
}) {
  const [branches, setBranches] = useState<Readonly<Record<string, BranchCatalog>>>({});
  const pid = p.git?.projectId ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads branches when a Git project is selected
  useEffect(() => {
    if (!pid || branches[pid]) return;
    void p.client
      .request("sap.settingsBranches", { projectId: pid })
      .then((c) => setBranches((cur) => ({ ...cur, [pid]: c })))
      .catch(() =>
        setBranches((cur) => ({ ...cur, [pid]: { branches: [], currentBranch: null } })),
      );
  }, [pid, branches, p.client]);
  const projOpts = p.snapshot.projects.map((i) => ({
    label: i.path ? `${i.name} (${i.path})` : i.name,
    value: i.id,
  }));
  const cat = pid ? branches[pid] : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SapField label="Git-проект">
        <SapSelect
          ariaLabel="Git-проект"
          disabled={p.disabled}
          onValueChange={(v) => p.onChange(v ? { baseBranch: "", projectId: v } : null)}
          options={[{ label: "По умолчанию", value: "" }, ...projOpts]}
          value={pid}
        />
      </SapField>
      {pid && p.snapshot.projects.some((i) => i.id === pid) ? (
        <SapField
          hint={cat?.currentBranch ? `Текущая ветка: ${cat.currentBranch}` : undefined}
          label="Базовая ветка"
        >
          <SapSelect
            ariaLabel="Базовая ветка"
            disabled={p.disabled || !cat}
            onValueChange={(v) => p.onChange({ baseBranch: v, projectId: pid })}
            options={[
              { label: "По умолчанию", value: "" },
              ...(cat?.branches ?? []).map((n) => ({ label: n, value: n })),
            ]}
            value={p.git?.baseBranch ?? ""}
          />
        </SapField>
      ) : null}
    </div>
  );
}

function AdvancedBox(p: {
  readonly open: boolean;
  readonly subtitle: string;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SapSettingsGroup divided={false}>
      <button
        aria-expanded={p.open}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
        data-slot="sap-profile-advanced-trigger"
        onClick={p.onToggle}
        type="button"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <span className="shrink-0 font-medium text-foreground text-sm">Дополнительно</span>
          <span className="hidden min-w-0 truncate text-muted-foreground text-xs sm:inline">
            {p.subtitle}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
            p.open && "rotate-90",
          )}
        />
      </button>
      {p.open ? (
        <div
          className="flex min-w-0 flex-col gap-3 border-t border-border/50 px-3 py-3.5 sm:px-4"
          data-slot="sap-profile-advanced-body"
        >
          {p.children}
        </div>
      ) : null}
    </SapSettingsGroup>
  );
}

export function ProfileCreateScreen(p: {
  readonly client: SapApiClient;
  readonly snapshot: SapSettingsSnapshot;
  readonly disabled: boolean;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly storedAllowed: boolean;
  readonly onBack: () => void;
  readonly onSnapshot: (next: SapSettingsSnapshot, createdId?: string) => void;
  readonly onFeedback: (msg: string) => void;
  readonly onError: (msg: string) => void;
}) {
  const [editor, setEditor] = useState<SettingsEditor>(() => ({
    credentialMode: "stored",
    draft: { ...blankDraft, git: p.snapshot.defaultGit ? { ...p.snapshot.defaultGit } : null },
    files: { passwordFile: "", userFile: "" },
    fromOutside: false,
    manual: true,
    namespaces: "",
    original: undefined,
    systems: null,
    tested: false,
  }));
  const [login, setLogin] = useState<Login>(emptyLogin);
  const [errs, setErrs] = useState<FieldErrors>({});
  const [busy, setBusy] = useState<"test" | "save" | "catalog" | null>(null);
  const [advOpen, setAdvOpen] = useState(false);

  const { draft } = editor;
  const systems = editor.systems ?? [];
  const prdBlocked =
    p.credentialPolicy === "file-fallback" &&
    targetTone(`${draft.system} ${draft.label}`) === "danger";
  const saveNeedsStorage = !(p.storedAllowed && !prdBlocked);
  const isDisabled = p.disabled || busy === "save";
  const setDraft = (next: SettingsDraft) => {
    setEditor((c) => ({ ...c, draft: next, tested: false }));
    setErrs({});
  };

  const loadCatalog = () => {
    const uErr = gatewayError(draft.baseUrl);
    if (uErr) {
      setErrs((c) => ({ ...c, baseUrl: uErr }));
      return;
    }
    setBusy("catalog");
    p.onError("");
    void p.client
      .request(
        "sap.settingsCatalog",
        { baseUrl: draft.baseUrl, refresh: true },
        { timeoutMs: 45_000 },
      )
      .then((res) => {
        const list = Array.isArray(res.systems) ? res.systems : [];
        const sug =
          draft.baseUrl.replace(/\/+$/u, "") === defaultGateway
            ? list.find((s) => s.id === defaultSystem)
            : list.length === 1
              ? list[0]
              : undefined;
        setEditor((c) => ({
          ...c,
          systems: list,
          draft: sug ? applySelectedSystem(sug, c.draft, c.systems) : c.draft,
        }));
      })
      .catch((e) => p.onError(messageOf(e, "Не удалось загрузить каталог систем.")))
      .finally(() => setBusy(null));
  };

  const runAction = (kind: "test" | "save") => {
    const nextErrs = validateProfileDraft(editor, login);
    setErrs(nextErrs);
    if (Object.keys(nextErrs).length > 0) return;
    if (kind === "save" && saveNeedsStorage) {
      p.onError(storageBlockMessage(p.credentialPolicy, prdBlocked));
      return;
    }
    setBusy(kind);
    p.onError("");
    const profile = buildProfileInput(editor, login);
    if (kind === "test") {
      void p.client
        .request("sap.settingsTest", { profile }, { timeoutMs: 45_000 })
        .then((r) => {
          setEditor((c) => ({ ...c, tested: r.connected }));
          if (r.connected) p.onFeedback("Чтение подтверждено.");
          else p.onError("Проверка входа не прошла.");
        })
        .catch((e) => p.onError(messageOf(e, "Проверка входа не прошла.")))
        .finally(() => setBusy(null));
      return;
    }
    const prevIds = new Set(p.snapshot.profiles.map((i) => i.id));
    void p.client
      .request("sap.settingsSaveProfile", { profile, revision: p.snapshot.revision, verify: true })
      .then((next) => {
        p.onSnapshot(next, next.profiles.find((i) => !prevIds.has(i.id))?.id);
        p.onFeedback("Профиль сохранён. Чтение подтверждено.");
        p.onBack();
      })
      .catch((e) => p.onError(messageOf(e, "Не удалось сохранить профиль SAP.")))
      .finally(() => setBusy(null));
  };

  return (
    <div className="flex min-w-0 flex-col gap-4" data-slot="sap-new-profile">
      <div className="flex flex-col gap-1.5 px-1">
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={p.onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </button>
        <h1 className="font-semibold text-foreground text-lg tracking-tight">Новый профиль SAP</h1>
      </div>
      <SapSettingsGroup>
        <div className="px-3.5 py-3.5 sm:px-4">
          <SapField error={errs.label} label="Название профиля">
            <SapInput
              aria-label="Название профиля"
              disabled={isDisabled}
              invalid={Boolean(errs.label)}
              onChange={(e) => setDraft({ ...draft, label: e.currentTarget.value })}
              placeholder="SAP ERP"
              value={draft.label}
            />
          </SapField>
        </div>
        <div className="flex min-w-0 flex-col gap-3 px-3.5 py-3.5 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SapContourBadge env="DEV" />
              <span className="font-medium text-foreground text-xs">Контур разработки</span>
            </div>
            <SapButton
              disabled={isDisabled}
              onClick={() => {
                const next = !editor.manual;
                setEditor((c) => ({ ...c, manual: next }));
                if (!next && !editor.systems) loadCatalog();
              }}
              size="xs"
              variant="ghost"
            >
              <ListIcon aria-hidden className="size-3.5" />
              {editor.manual ? "Выбрать из каталога" : "Ввести вручную"}
            </SapButton>
          </div>
          {editor.manual ? (
            <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem_5.5rem] sm:gap-2.5">
              <SapField
                className="col-span-2 sm:col-span-1"
                error={errs.baseUrl}
                label="URL системы"
              >
                <SapInput
                  aria-label="URL системы"
                  className="font-mono text-xs"
                  disabled={isDisabled}
                  invalid={Boolean(errs.baseUrl)}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.currentTarget.value })}
                  placeholder="https://sap-dev.example.com"
                  value={draft.baseUrl}
                />
              </SapField>
              <SapField error={errs.system} label="Система">
                <SapInput
                  aria-label="Система"
                  className="font-mono text-xs"
                  disabled={isDisabled}
                  invalid={Boolean(errs.system)}
                  onChange={(e) => setDraft({ ...draft, system: e.currentTarget.value })}
                  placeholder="S4D"
                  value={draft.system}
                />
              </SapField>
              <SapField error={errs.client} label="Мандант">
                <SapInput
                  aria-label="Мандант"
                  className="font-mono text-xs tabular-nums"
                  disabled={isDisabled}
                  invalid={Boolean(errs.client)}
                  maxLength={3}
                  onChange={(e) => setDraft({ ...draft, client: e.currentTarget.value })}
                  placeholder="100"
                  value={draft.client}
                />
              </SapField>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-2.5">
              <SapField error={errs.baseUrl} label="URL системы">
                <SapInput
                  aria-label="URL системы"
                  className="font-mono text-xs"
                  disabled={isDisabled}
                  invalid={Boolean(errs.baseUrl)}
                  onChange={(e) =>
                    setDraft({ ...draft, baseUrl: e.currentTarget.value, client: "", system: "" })
                  }
                  placeholder="https://sap-dev.example.com"
                  value={draft.baseUrl}
                />
              </SapField>
              <SapField error={errs.system} label="Система и мандант">
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <SapSelect
                      ariaLabel="Система и мандант"
                      disabled={isDisabled || busy === "catalog" || systems.length === 0}
                      onValueChange={(v) => {
                        const s = systems.find((i) => systemKey(i) === v);
                        if (s) setDraft(applySelectedSystem(s, draft, editor.systems));
                      }}
                      options={
                        systems.length
                          ? systems.map((s) => ({
                              label: `${s.label} (${s.id}, клиент ${s.client})`,
                              value: systemKey(s),
                            }))
                          : [{ label: "Загрузите список систем", value: "" }]
                      }
                      value={systemKey({ client: draft.client, id: draft.system, label: "" })}
                    />
                  </div>
                  <SapButton
                    disabled={isDisabled || busy === "catalog"}
                    onClick={loadCatalog}
                    pending={busy === "catalog"}
                    pendingLabel="Загружаем…"
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden />
                    {systems.length ? "Обновить" : "Загрузить"}
                  </SapButton>
                </div>
              </SapField>
            </div>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
            <SapField error={errs.user} label="Пользователь">
              <SapInput
                aria-label="Пользователь"
                autoComplete="username"
                className="font-mono text-xs"
                disabled={isDisabled}
                invalid={Boolean(errs.user)}
                onChange={(e) => setLogin((c) => ({ ...c, user: e.currentTarget.value }))}
                placeholder="ABAP_USER"
                value={login.user}
              />
            </SapField>
            <SapField error={errs.password} label="Пароль">
              <SapInput
                aria-label="Пароль"
                autoComplete="new-password"
                className="font-mono text-xs"
                disabled={isDisabled}
                invalid={Boolean(errs.password)}
                onChange={(e) => setLogin((c) => ({ ...c, password: e.currentTarget.value }))}
                placeholder="Введите пароль"
                type="password"
                value={login.password}
              />
            </SapField>
          </div>
          {prdBlocked || saveNeedsStorage ? (
            <SapAlert
              size="compact"
              title={prdBlocked ? "PRD и файл 0600 несовместимы" : "Хранилище паролей недоступно"}
              tone={prdBlocked ? "danger" : "warning"}
            >
              {storageBlockMessage(p.credentialPolicy, prdBlocked)}
            </SapAlert>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 px-3.5 py-3 sm:px-4">
          <SapButton
            disabled={isDisabled || saveNeedsStorage || busy === "test"}
            onClick={() => runAction("test")}
            pending={busy === "test"}
            pendingLabel="Проверяем…"
            size="sm"
            variant="outline"
          >
            Проверить
          </SapButton>
          <SapButton
            disabled={isDisabled || busy === "test" || saveNeedsStorage}
            loading={busy === "save"}
            onClick={() => runAction("save")}
            size="sm"
            variant="default"
          >
            Создать профиль
          </SapButton>
        </div>
      </SapSettingsGroup>
      <AdvancedBox
        onToggle={() => setAdvOpen((c) => !c)}
        open={advOpen || Boolean(errs.namespaces)}
        subtitle="Пространства имён заказчика, Git-проект и базовая ветка"
      >
        <SapField error={errs.namespaces} label="Пространства имён заказчика">
          <SapInput
            aria-label="Пространства имён заказчика"
            disabled={isDisabled}
            invalid={Boolean(errs.namespaces)}
            onChange={(e) => setEditor((c) => ({ ...c, namespaces: e.currentTarget.value }))}
            placeholder="/ACME/, /CORP/"
            value={editor.namespaces ?? ""}
          />
        </SapField>
        <GitFields
          client={p.client}
          disabled={isDisabled}
          git={draft.git}
          onChange={(git) => setDraft({ ...draft, git })}
          snapshot={p.snapshot}
        />
      </AdvancedBox>
    </div>
  );
}

export interface SapProfileDetailScreenProps {
  readonly profile: SettingsProfile | null;
  readonly snapshot: SapSettingsSnapshot;
  readonly client: SapApiClient;
  readonly defaultGit?: GitChoice | null | undefined;
  readonly disabled: boolean;
  readonly savingEnv: SapEnvironment | null;
  readonly credentialPolicy: CredentialStoragePolicy;
  readonly storedAllowed: boolean;
  readonly mixedLandscape?: SapMixedFieldState | undefined;
  readonly mixedBusy?: boolean | undefined;
  readonly onApplyMixedToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetMixed?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectScopeEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onBack: () => void;
  readonly onSnapshot: (next: SapSettingsSnapshot) => void;
  readonly onFeedback: (message: string) => void;
  readonly onError: (message: string) => void;
  readonly onSetDefault: (profile: SettingsProfile) => void;
  readonly onDuplicate: (profile: SettingsProfile) => void;
  readonly onDeleteProfile: (profile: SettingsProfile) => void;
  readonly onDeleteContour: (env: Exclude<SapEnvironment, "DEV">) => void;
}

export function SapProfileDetailScreen(props: SapProfileDetailScreenProps) {
  const { profile, snapshot, client, disabled, savingEnv, credentialPolicy, storedAllowed } = props;
  const [expanded, setExpanded] = useState<Readonly<Record<SapEnvironment, boolean>>>(() => ({
    DEV: true,
    DEV_DATA: Boolean(profile && isEnvCfg(profile, "DEV_DATA")),
    TEST: false,
    PRD: Boolean(profile && resolveProfileEnvironment(profile, "PRD")),
  }));
  const [addingDevData, setAddingDevData] = useState(false);
  const [advOpen, setAdvOpen] = useState(false);
  const [metaDraft, setMetaDraft] = useState<{
    label: string;
    namespaces: string;
    git: GitChoice | null;
  } | null>(null);
  const [metaErrs, setMetaErrs] = useState<{
    label?: string | undefined;
    namespaces?: string | undefined;
  }>({});
  const [drafts, setDrafts] = useState<Partial<Record<SapEnvironment, ContourDraft>>>({});
  const [errsByEnv, setErrsByEnv] = useState<Partial<Record<SapEnvironment, ContourFieldErrors>>>(
    {},
  );
  const [tests, setTests] = useState<Partial<Record<SapEnvironment, ContourTestState>>>({});
  const [savingAll, setSavingAll] = useState(false);

  const dropEnv = (env: SapEnvironment) => {
    const omit = <T,>(c: Partial<Record<SapEnvironment, T>>) => {
      const n = { ...c };
      delete n[env];
      return n;
    };
    setDrafts(omit);
    setErrsByEnv(omit);
    setTests(omit);
  };

  if (!profile) {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/60 bg-card/40 px-4 py-5 shadow-xs/5"
        data-slot="sap-profile-not-found"
      >
        <div className="space-y-1">
          <h1 className="font-semibold text-base text-foreground">Профиль не найден</h1>
          <p className="text-muted-foreground text-xs">
            Профиль удалён или недоступен в текущем окружении.
          </p>
        </div>
        <SapButton onClick={props.onBack} size="sm" variant="outline">
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </SapButton>
      </div>
    );
  }

  const isDefault = Boolean(
    profile.git &&
    props.defaultGit &&
    profile.git.projectId === props.defaultGit.projectId &&
    profile.git.baseBranch === props.defaultGit.baseBranch,
  );
  const initMeta = {
    label: profile.label,
    namespaces: profile.allowedNamespaces?.join(", ") ?? "",
    git: profile.git ?? null,
  };
  const curMeta = metaDraft ?? initMeta;
  const isMetaDirty =
    metaDraft !== null &&
    (curMeta.label !== initMeta.label ||
      !nsEq(curMeta.namespaces, profile.allowedNamespaces) ||
      curMeta.git?.projectId !== initMeta.git?.projectId ||
      curMeta.git?.baseBranch !== initMeta.git?.baseBranch);
  const initFor = (e: SapEnvironment) =>
    createContourDraft(
      profile,
      e,
      resolveProfileEnvironment(profile, e),
      snapshot.keyringAvailable,
    );
  const draftFor = (e: SapEnvironment) => drafts[e] ?? initFor(e);
  const hasStoredFor = (e: SapEnvironment) =>
    resolveProfileEnvironment(profile, e)?.credentialMode === "stored" ||
    (e === "DEV" && profile.credentialMode === "stored");
  const showDevData = isEnvCfg(profile, "DEV_DATA") || addingDevData;
  const visibleEnvs: readonly SapEnvironment[] = showDevData ? ENV_ORDER : STMS_ENVS;
  const configuredEnvs = ENV_ORDER.filter(
    (e) => e === "DEV" || (e === "DEV_DATA" && addingDevData) || isEnvCfg(profile, e),
  );
  const dirtyEnvs = ENV_ORDER.filter(
    (e) =>
      !(e === "DEV_DATA" && !showDevData) && drafts[e] && isContourDirty(drafts[e], initFor(e), e),
  );

  const saveEnvs = (saveMeta: boolean, envs: readonly SapEnvironment[]) => {
    if (savingAll || disabled) return;
    const mErrs: { label?: string; namespaces?: string } = {};
    if (saveMeta) {
      if (!curMeta.label.trim()) mErrs.label = "Введите название профиля.";
      const ns = parseNs(curMeta.namespaces);
      if (ns.length > 32 || ns.some((v) => !/^\/[A-Z0-9_]{1,30}\/$/.test(v)))
        mErrs.namespaces = "Введите пространства имён через запятую, например /ACME/, /CORP/.";
    }
    setMetaErrs(mErrs);
    if (Object.keys(mErrs).length > 0) {
      setAdvOpen(true);
      return;
    }
    for (const e of envs) {
      const ee = validateContour(draftFor(e), initFor(e), hasStoredFor(e));
      if (Object.keys(ee).length > 0) {
        setErrsByEnv((c) => ({ ...c, [e]: ee }));
        setExpanded((c) => ({ ...c, [e]: true }));
        return;
      }
      const isProd = e === "PRD";
      if (
        effMode(draftFor(e), initFor(e)) === "stored" &&
        sendStored(draftFor(e), initFor(e), hasStoredFor(e)) &&
        !(storedAllowed && !(credentialPolicy === "file-fallback" && isProd))
      ) {
        setExpanded((c) => ({ ...c, [e]: true }));
        props.onError(storageBlockMessage(credentialPolicy, isProd));
        return;
      }
    }
    setSavingAll(true);
    props.onError("");
    void (async () => {
      let rev = snapshot.revision;
      const saved: string[] = [];
      try {
        if (saveMeta || envs.includes("DEV")) {
          const d = draftFor("DEV");
          const next = await client.request("sap.settingsSaveProfile", {
            revision: rev,
            verify: false,
            profile: {
              id: profile.id,
              label: curMeta.label.trim(),
              system: d.system.trim() || profile.system,
              client: d.client.trim() || profile.client,
              baseUrl: d.baseUrl.trim() || profile.baseUrl,
              ...(profile.defaultEnv ? { defaultEnv: profile.defaultEnv } : {}),
              ...(!nsEq(curMeta.namespaces, profile.allowedNamespaces)
                ? { allowedNamespaces: parseNs(curMeta.namespaces) }
                : profile.allowedNamespaces
                  ? { allowedNamespaces: profile.allowedNamespaces }
                  : {}),
              ...(profile.architecturePath !== undefined
                ? { architecturePath: profile.architecturePath }
                : {}),
              git: curMeta.git,
              ...envCredPatch(d, initFor("DEV"), hasStoredFor("DEV")).patch,
            },
          });
          rev = next.revision;
          props.onSnapshot(next);
          setMetaDraft(null);
          setMetaErrs({});
          dropEnv("DEV");
          saved.push("DEV");
        }
        for (const e of envs.filter((x): x is Exclude<SapEnvironment, "DEV"> => x !== "DEV")) {
          const d = draftFor(e);
          const { mode, patch } = envCredPatch(d, initFor(e), hasStoredFor(e));
          const next = await client.request("sap.settingsSaveEnvironment", {
            revision: rev,
            profileId: profile.id,
            env: e,
            environment: {
              system: d.system.trim() || e,
              client: d.client.trim(),
              baseUrl: d.baseUrl.trim(),
              enabled: true,
              credentialMode: mode,
              ...patch,
              capabilities: d.capabilities,
            },
            verify: false,
          });
          rev = next.revision;
          props.onSnapshot(next);
          if (e === "DEV_DATA") setAddingDevData(false);
          dropEnv(e);
          saved.push(envName(e));
        }
        props.onFeedback(
          saved.length === 1 && !saveMeta ? `Контур ${saved[0]} сохранён.` : "Профиль сохранён.",
        );
      } catch (err) {
        props.onError(messageOf(err, "Не удалось сохранить изменения профиля."));
      } finally {
        setSavingAll(false);
      }
    })();
  };

  const testContour = async (env: SapEnvironment) => {
    const d = draftFor(env);
    const i = initFor(env);
    const errs = validateContour(d, i, hasStoredFor(env));
    setErrsByEnv((c) => ({ ...c, [env]: errs }));
    if (Object.keys(errs).length > 0) {
      setExpanded((c) => ({ ...c, [env]: true }));
      return;
    }
    setTests((c) => ({ ...c, [env]: { busy: true, ok: false, error: null } }));
    const res = await runContourSettingsTest(
      client,
      buildContourTestRequest({
        profile,
        env,
        draft: d,
        initial: i,
        hasStoredSecret: hasStoredFor(env),
      }),
      d.baseUrl,
    );
    setTests((c) => ({ ...c, [env]: res }));
    if (res.ok) props.onFeedback(`Подключение ${formatEnvLabel(env)} подтверждено.`);
  };

  const prefill = (text: string, tagged: boolean) =>
    tagged ? (
      <span className="inline-flex items-center gap-1.5">
        <span>{text}</span>
        <span
          className="rounded-xs bg-[var(--sap-env-dev-surface)] px-1 py-0.5 font-mono text-3xs font-medium text-[var(--sap-env-dev-fg)] leading-none"
          data-slot="sap-prefill-tag"
        >
          из DEV
        </span>
      </span>
    ) : (
      text
    );

  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-slot="sap-profile-detail">
      <div className="flex flex-col gap-1.5 px-1">
        <button
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={props.onBack}
          type="button"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5" />
          Профили и ландшафт
        </button>
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
            <h1 className="min-w-0 truncate font-semibold text-base text-foreground tracking-tight sm:text-lg">
              {profile.label}
            </h1>
            {isDefault ? (
              <span className="hidden shrink-0 rounded-sm bg-muted px-1.5 py-0.5 font-medium text-2xs text-muted-foreground leading-none sm:inline-flex">
                По умолчанию
              </span>
            ) : null}
            <span className="hidden shrink-0 truncate font-mono text-muted-foreground text-xs sm:inline">
              {profile.system}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {configuredEnvs.map((e) => (
                <SapContourBadge env={e} key={e} />
              ))}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <SapButton
              disabled={disabled || savingAll || !(isMetaDirty || dirtyEnvs.length > 0)}
              loading={savingAll}
              onClick={() => saveEnvs(isMetaDirty, dirtyEnvs)}
              size="sm"
              variant="default"
            >
              Сохранить
            </SapButton>
            <ProfileOverflowMenu
              buttonVariant="outline"
              disabled={disabled || savingAll}
              hasGit={Boolean(profile.git)}
              isDefault={isDefault}
              onDelete={() => props.onDeleteProfile(profile)}
              onDuplicate={() => props.onDuplicate(profile)}
              onSetDefault={() => props.onSetDefault(profile)}
              slotPrefix="sap-profile-detail-menu"
            />
          </div>
        </div>
        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5 text-2xs text-muted-foreground"
          data-slot="sap-profile-stms-route"
        >
          <span>Маршрут переносов STMS:</span>
          {STMS_ENVS.map((e, i) => (
            <span className="inline-flex items-center gap-1.5" key={e}>
              {i > 0 ? (
                <span aria-hidden className="text-muted-foreground/70">
                  →
                </span>
              ) : null}
              <SapContourBadge env={e} size="sm" />
            </span>
          ))}
        </div>
      </div>

      <SapSettingsGroup>
        {visibleEnvs.map((env) => {
          const ex = resolveProfileEnvironment(profile, env);
          const isDev = env === "DEV";
          const isProd = env === "PRD";
          const isDevData = env === "DEV_DATA";
          const configured = isDev || (ex !== null && ex.enabled !== false);
          const isOpen = expanded[env];
          const init = initFor(env);
          const d = draftFor(env);
          const devDraft = draftFor("DEV");
          const errs = errsByEnv[env] ?? {};
          const ts = tests[env];
          const busy = disabled || savingAll || savingEnv === env;
          const lbl = formatEnvLabel(env);
          const disp = envName(env);
          const hasStored = hasStoredFor(env);
          const hasSaved =
            hasStored ||
            ex?.credentialMode === "files" ||
            (isDev && profile.credentialMode === "files");
          const prdBlocked = credentialPolicy === "file-fallback" && isProd;
          const ver = ex?.verification ?? (isDev ? profile.verification : undefined);
          const st = ts?.busy
            ? { label: "Проверка…", dot: "bg-muted-foreground/60", text: "text-muted-foreground" }
            : ts?.error
              ? { label: "Ошибка подключения", dot: "bg-error", text: "text-error-foreground" }
              : ts?.ok || ((configured || isDev) && ver === "verified")
                ? { label: "Подключено", dot: "bg-success", text: "text-muted-foreground" }
                : (configured || isDev) && ver === "unverified"
                  ? { label: "Ошибка подключения", dot: "bg-error", text: "text-error-foreground" }
                  : {
                      label: isDevData ? "Не проверено" : "Не настроено",
                      dot: "bg-muted-foreground/50",
                      text: "text-muted-foreground",
                    };
          const setDraft = (next: ContourDraft) => {
            setDrafts((c) => ({ ...c, [env]: next }));
            setErrsByEnv((c) => {
              if (!c[env]) return c;
              const n = { ...c };
              delete n[env];
              return n;
            });
          };

          return (
            <div
              className="flex min-w-0 flex-col"
              data-sap-landscape-env={env}
              data-slot="sap-profile-contour"
              key={env}
            >
              <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
                <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
                  <SapContourBadge env={env} />
                  {isDevData ? (
                    <span className="shrink-0 font-medium text-foreground text-xs">DEV Данные</span>
                  ) : null}
                  {!isOpen && (configured || isDev) && d.baseUrl ? (
                    <span className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground sm:inline">
                      {d.baseUrl}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "inline-flex min-w-0 shrink-0 items-center gap-1.5 text-2xs whitespace-nowrap sm:text-xs",
                      st.text,
                    )}
                  >
                    <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", st.dot)} />
                    <span className="truncate">{st.label}</span>
                  </span>
                  {isDevData ? (
                    <span
                      className="hidden h-5 shrink-0 items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)]/50 px-1.5 font-medium text-2xs text-[var(--sap-env-dev-fg)] leading-none sm:inline-flex"
                      data-slot="sap-dev-data-readonly-badge"
                    >
                      <LockIcon aria-hidden className="size-2.5 shrink-0" />
                      <span>Только чтение</span>
                    </span>
                  ) : (
                    <span className="hidden shrink-0 text-muted-foreground text-2xs sm:inline">
                      {ENV_ROLE[env]}
                    </span>
                  )}
                  {isDev ? (
                    <SapMixedIndicator
                      busy={busy || Boolean(props.mixedBusy)}
                      mixed={props.mixedLandscape}
                      onApplyToAll={props.onApplyMixedToAll}
                      onResetDifferences={props.onResetMixed}
                      onSelectEnvironment={props.onSelectScopeEnvironment}
                    />
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                  {!configured && !isDev && !isOpen ? (
                    <SapButton
                      disabled={busy}
                      onClick={() => setExpanded((c) => ({ ...c, [env]: true }))}
                      size="xs"
                      variant="outline"
                    >
                      <PlusIcon aria-hidden className="size-3" />
                      <span className="hidden sm:inline">{`Добавить контур ${disp}`}</span>
                      <span className="sm:hidden">{`Добавить ${lbl}`}</span>
                    </SapButton>
                  ) : (
                    <>
                      <SapButton
                        disabled={busy || Boolean(ts?.busy)}
                        onClick={() => void testContour(env)}
                        pending={Boolean(ts?.busy)}
                        pendingLabel="Проверяем…"
                        size="xs"
                        variant={ts?.error || ts?.busy ? "outline" : "ghost"}
                      >
                        {ts?.error ? "Повторить" : "Проверить"}
                      </SapButton>
                      <button
                        aria-expanded={isOpen}
                        aria-label={
                          isOpen ? `Свернуть контур ${disp}` : `Развернуть контур ${disp}`
                        }
                        className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setExpanded((c) => ({ ...c, [env]: !c[env] }))}
                        type="button"
                      >
                        {isOpen ? (
                          <ChevronDownIcon aria-hidden className="size-4" />
                        ) : (
                          <ChevronRightIcon aria-hidden className="size-4" />
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {ts?.error ? (
                <div className="px-3 pb-2.5 sm:px-4" data-slot="sap-contour-test-error">
                  <div className="flex items-start justify-between gap-2 rounded-lg border border-error/45 bg-error-surface px-3 py-2 font-mono text-2xs text-error-foreground break-words">
                    <span className="min-w-0 flex-1">{ts.error}</span>
                    <button
                      aria-label="Скрыть ошибку подключения"
                      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-error-foreground/80"
                      onClick={() =>
                        setTests((c) => {
                          const n = { ...c };
                          delete n[env];
                          return n;
                        })
                      }
                      type="button"
                    >
                      <XIcon aria-hidden className="size-3" />
                    </button>
                  </div>
                </div>
              ) : null}

              {isOpen ? (
                <div className="flex min-w-0 flex-col gap-2.5 px-3 pb-3.5 sm:px-4">
                  <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_9.5rem_5.5rem] sm:gap-2.5">
                    <SapField
                      className="col-span-2 sm:col-span-1"
                      error={errs.baseUrl}
                      label={prefill(
                        "URL системы",
                        isDevData &&
                          addingDevData &&
                          Boolean(devDraft.baseUrl.trim()) &&
                          d.baseUrl.trim() === devDraft.baseUrl.trim(),
                      )}
                    >
                      <SapInput
                        aria-label={`URL системы ${lbl}`}
                        className="font-mono text-xs"
                        disabled={busy}
                        invalid={Boolean(errs.baseUrl)}
                        onChange={(e) => setDraft({ ...d, baseUrl: e.currentTarget.value })}
                        placeholder="https://sap.example.com"
                        value={d.baseUrl}
                      />
                    </SapField>
                    <SapField
                      error={errs.system}
                      label={prefill(
                        "Система",
                        isDevData &&
                          addingDevData &&
                          Boolean(devDraft.system.trim()) &&
                          d.system.trim() === devDraft.system.trim(),
                      )}
                    >
                      <SapInput
                        aria-label={`ID системы ${lbl}`}
                        className="font-mono text-xs"
                        disabled={busy}
                        invalid={Boolean(errs.system)}
                        onChange={(e) => setDraft({ ...d, system: e.currentTarget.value })}
                        placeholder="S4D"
                        value={d.system}
                      />
                    </SapField>
                    <SapField error={errs.client} label="Мандант">
                      <SapInput
                        aria-label={`Мандант ${lbl}`}
                        className="font-mono text-xs tabular-nums"
                        disabled={busy}
                        invalid={Boolean(errs.client)}
                        maxLength={3}
                        onChange={(e) => setDraft({ ...d, client: e.currentTarget.value })}
                        placeholder={isDevData ? "3 цифры" : "100"}
                        value={d.client}
                      />
                    </SapField>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
                    <SapField error={errs.user} label="Пользователь">
                      <SapInput
                        aria-label={`Пользователь ${lbl}`}
                        autoComplete="username"
                        className="font-mono text-xs"
                        disabled={busy}
                        invalid={Boolean(errs.user)}
                        onChange={(e) => {
                          const user = e.currentTarget.value;
                          if (hasSaved && !d.replaceSecret) {
                            setDraft(
                              user.trim() !== init.user.trim()
                                ? {
                                    ...d,
                                    user,
                                    replaceSecret: true,
                                    credentialMode: "stored",
                                    password: "",
                                  }
                                : { ...d, user, credentialMode: init.credentialMode },
                            );
                            return;
                          }
                          setDraft({ ...d, user });
                        }}
                        placeholder="ABAP_USER"
                        value={d.user}
                      />
                    </SapField>
                    <SapField error={errs.password} label="Пароль">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {d.replaceSecret || !hasSaved ? (
                          <SapInput
                            aria-label={`Пароль ${lbl}`}
                            autoComplete="new-password"
                            className="min-w-0 flex-1 font-mono text-xs"
                            disabled={busy}
                            invalid={Boolean(errs.password)}
                            onChange={(e) =>
                              setDraft({
                                ...d,
                                credentialMode: "stored",
                                password: e.currentTarget.value,
                              })
                            }
                            placeholder={hasSaved ? "Введите новый пароль" : "Введите пароль"}
                            type="password"
                            value={d.password}
                          />
                        ) : (
                          <div
                            className="flex h-8 min-w-0 flex-1 items-center rounded-[var(--control-radius)] border border-input bg-muted/70 px-2.5 font-mono text-xs text-muted-foreground tracking-widest select-none"
                            data-slot="sap-secret-masked"
                          >
                            ••••••••••
                          </div>
                        )}
                        {hasSaved ? (
                          <SapButton
                            disabled={busy}
                            onClick={() =>
                              setDraft(
                                !d.replaceSecret
                                  ? {
                                      ...d,
                                      replaceSecret: true,
                                      credentialMode: "stored",
                                      password: "",
                                    }
                                  : {
                                      ...d,
                                      replaceSecret: false,
                                      credentialMode: init.credentialMode,
                                      user: init.user,
                                      password: "",
                                    },
                              )
                            }
                            size="xs"
                            variant="outline"
                          >
                            {d.replaceSecret ? "Отмена" : "Заменить"}
                          </SapButton>
                        ) : null}
                      </div>
                    </SapField>
                  </div>
                  {prdBlocked ||
                  (!(storedAllowed && !prdBlocked) &&
                    effMode(d, init) === "stored" &&
                    sendStored(d, init, hasStored)) ? (
                    <SapAlert
                      size="compact"
                      title={
                        prdBlocked ? "PRD и файл 0600 несовместимы" : "Хранилище паролей недоступно"
                      }
                      tone={prdBlocked ? "danger" : "warning"}
                    >
                      {storageBlockMessage(credentialPolicy, prdBlocked)}
                    </SapAlert>
                  ) : null}
                </div>
              ) : null}

              {isOpen && isProd ? (
                <div
                  className="space-y-1 border-t border-border/50 px-3 py-2.5 sm:px-4"
                  data-slot="sap-prod-capabilities"
                >
                  <div className="pb-0.5 font-medium text-foreground text-xs">Разрешения в PRD</div>
                  {PROD_SWITCHES.map((o) => (
                    <div className="flex items-center justify-between gap-4 py-1" key={o.key}>
                      <span className="min-w-0 text-foreground text-xs">{o.label}</span>
                      <SapSwitch
                        aria-label={o.label}
                        checked={d.capabilities[o.key]}
                        disabled={busy}
                        onCheckedChange={(c) =>
                          setDraft({ ...d, capabilities: { ...d.capabilities, [o.key]: c } })
                        }
                      />
                    </div>
                  ))}
                </div>
              ) : null}

              {isOpen && isDevData && !configured ? (
                <div className="space-y-2 border-t border-border/50 px-3 py-2.5 sm:px-4">
                  <p className="text-muted-foreground text-2xs leading-snug">
                    Запись, активация и транспортные операции в «DEV Данные» заблокированы. Доступны
                    только чтение SE16 и дампы ST22.
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <SapButton
                      data-slot="sap-cancel-add-dev-data"
                      disabled={busy}
                      onClick={() => {
                        setAddingDevData(false);
                        dropEnv("DEV_DATA");
                        setExpanded((c) => ({ ...c, DEV_DATA: false }));
                      }}
                      size="xs"
                      variant="ghost"
                    >
                      Отмена
                    </SapButton>
                    <div className="flex items-center gap-1.5">
                      <SapButton
                        disabled={busy || Boolean(ts?.busy)}
                        onClick={() => void testContour(env)}
                        pending={Boolean(ts?.busy)}
                        pendingLabel="Проверяем…"
                        size="xs"
                        variant="outline"
                      >
                        Проверить
                      </SapButton>
                      <SapButton
                        data-slot="sap-save-dev-data-contour"
                        disabled={busy}
                        loading={savingAll}
                        onClick={() => saveEnvs(false, ["DEV_DATA"])}
                        size="xs"
                        variant="default"
                      >
                        Сохранить контур
                      </SapButton>
                    </div>
                  </div>
                </div>
              ) : null}

              {isOpen && !isDev && ex ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2 sm:px-4">
                  <SapButton
                    className="text-error-foreground hover:bg-error-surface/60 hover:text-error-foreground"
                    data-slot={isDevData ? "sap-delete-dev-data-button" : undefined}
                    disabled={busy}
                    onClick={() => props.onDeleteContour(env)}
                    size="xs"
                    variant="ghost"
                  >
                    <Trash2Icon aria-hidden className="size-3.5" />
                    {`Удалить контур ${disp}`}
                  </SapButton>
                  {isDevData ? (
                    <span className="text-muted-foreground text-2xs">
                      Выбирается по умолчанию в SE16 и ST22
                    </span>
                  ) : null}
                </div>
              ) : null}

              {isDev && !showDevData ? (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2 sm:px-4"
                  data-slot="sap-dev-data-discovery"
                >
                  <span className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
                    <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">
                      Отдельный мандант для чтения таблиц SE16 и дампов ST22
                    </span>
                  </span>
                  <SapButton
                    className="shrink-0 border-[var(--sap-env-dev)]/50 text-[var(--sap-env-dev-fg)]"
                    data-slot="sap-add-dev-data-button"
                    disabled={busy}
                    onClick={() => {
                      setAddingDevData(true);
                      dropEnv("DEV_DATA");
                      setDrafts((c) => ({
                        ...c,
                        DEV_DATA: {
                          baseUrl: devDraft.baseUrl,
                          client: "",
                          system: devDraft.system,
                          credentialMode: "stored",
                          user: "",
                          password: "",
                          replaceSecret: true,
                          userFile: "",
                          passwordFile: "",
                          capabilities: defaultEnvCapabilities("DEV_DATA"),
                        },
                      }));
                      setExpanded((c) => ({ ...c, DEV: false, DEV_DATA: true }));
                    }}
                    size="xs"
                    variant="outline"
                  >
                    <PlusIcon aria-hidden className="size-3" />
                    Добавить DEV Данные
                  </SapButton>
                </div>
              ) : null}
            </div>
          );
        })}
      </SapSettingsGroup>

      <AdvancedBox
        onToggle={() => setAdvOpen((c) => !c)}
        open={advOpen}
        subtitle="Название профиля, пространства имён, Git-проект и базовая ветка"
      >
        <SapField error={metaErrs.label} label="Название профиля">
          <SapInput
            aria-label="Название профиля"
            disabled={disabled || savingAll}
            invalid={Boolean(metaErrs.label)}
            onChange={(e) => {
              setMetaDraft({ ...curMeta, label: e.currentTarget.value });
              setMetaErrs((c) => ({ ...c, label: undefined }));
            }}
            placeholder="SAP ERP"
            value={curMeta.label}
          />
        </SapField>
        <SapField error={metaErrs.namespaces} label="Пространства имён заказчика">
          <SapInput
            aria-label="Пространства имён заказчика"
            disabled={disabled || savingAll}
            invalid={Boolean(metaErrs.namespaces)}
            onChange={(e) => {
              setMetaDraft({ ...curMeta, namespaces: e.currentTarget.value });
              setMetaErrs((c) => ({ ...c, namespaces: undefined }));
            }}
            placeholder="/ACME/, /CORP/"
            value={curMeta.namespaces}
          />
        </SapField>
        <GitFields
          client={client}
          disabled={disabled || savingAll}
          git={curMeta.git}
          onChange={(git) => setMetaDraft({ ...curMeta, git })}
          snapshot={snapshot}
        />
      </AdvancedBox>
    </div>
  );
}
