import { PlusIcon, RefreshCwIcon, UploadIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapSettingsPageProps, SapSettingsSectionId } from "../core/laneContracts";
import {
  formatEnvLabel,
  resolveProfileEnvironment,
  type BugReportingConfig,
  type SapEnvironment,
  type SapLandscapeCapabilityKey,
  type SettingsProfile,
} from "../core/models";
import { createSapApiClient, type SapApiClient } from "../core/sapApiClient";
import { useSapBugReportStore } from "../core/sapBugReportStore";
import type {
  SapAtcVariant,
  SapProjectSettings,
  SapSecretProtection,
  SapSettingsSnapshot,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import { DEFAULT_SAP_WORKFLOW_SETTINGS, useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { useSapClient } from "../shell/useSapClient";
import {
  architecturePathForProfile,
  buildAtcProfileSyncPayload,
  createAtcProfileSyncController,
  hasAtcGatePolicyFields,
  normalizeArchitectureRulesPath,
  resolveAtcGatePolicy,
  resolveEffectiveArchitecturePath,
  type AtcProfileSyncFailure,
} from "./atcGatePolicy";
import { BugReportingSettingsSection } from "./BugReportingSettingsSection";
import { DiagnosticsSettingsRow } from "./DiagnosticsSettingsRow";
import { LandscapeProfileCard } from "./LandscapeProfileCard";
import { ProfileListCard } from "./ProfileListCard";
import {
  SAP_GLOBAL_SETTINGS_PROJECT_ID,
  resolveSapUiPreferences,
  resolveSapWorkflowSettings,
} from "./projectSettingsState";
import { ProfileCreateScreen, SapProfileDetailScreen } from "./SapLandscapeScreens";
import { SapSettingsScopeBar } from "./SapSettingsScopeBar";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  computeSapMixedFields,
  type SapEnvironmentSettingsState,
  type SapMixedFieldsMap,
  type SapScopeEnvironmentOption,
  type SapScopeProjectOption,
  type SapSettingFieldKey,
} from "./sapSyncModel";
import { SapSyncSection } from "./SapSyncSection";
import { SapWorkflowSettingsSections } from "./SapWorkflowSettingsSections";
import {
  SecretProtectionBanner,
  credentialStoragePolicy,
  storedCredentialsAllowed,
} from "./SecretProtectionBanner";
import {
  SapFoldedSettingsSection,
  SapSettingsSection,
  settingsErrorMessage as messageOf,
} from "./SettingsLayout";

export { buildAtcProfileSyncPayload };

const envName = (env: SapEnvironment) => (env === "DEV_DATA" ? "DEV Данные" : formatEnvLabel(env));

function resolveProjectQuery(
  selectedProjectId: string,
  projects: readonly SapScopeProjectOption[],
  envId: string,
) {
  if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS)
    return { projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID };
  const byEnv = projects.find((p) => p.id === selectedProjectId)?.byEnvironmentId?.[envId];
  return {
    projectId: byEnv?.projectId ?? selectedProjectId,
    ...(byEnv?.workspaceRoot ? { workspaceRoot: byEnv.workspaceRoot } : {}),
  };
}

const SECTION_META: Readonly<Record<string, { title: string; description: string }>> = {
  landscape: {
    title: "Профили и ландшафт",
    description:
      "Системы SAP и контуры DEV, DEV-D, TEST, PRD. Учётные данные хранятся в системном Keyring.",
  },
  checks: {
    title: "Проверки SAP PR",
    description: "Что Takt проверяет после активации объектов в DEV и перед продвижением SAP PR.",
  },
  automation: {
    title: "Автоматизация и агент",
    description: "Поведение чатов, веток, интерфейса и тексты SAP PR.",
  },
  reporting: {
    title: "Отчётность об ошибках",
    description: "Отправка обезличенных отчётов о сбоях Takt в GitLab.",
  },
  advanced: { title: "Дополнительно", description: "Секреты, синхронизация и диагностика." },
};

interface ConfirmState {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly tone?: "primary" | "danger";
  readonly onConfirm: () => void;
}

export function SapSettingsPage(props: SapSettingsPageProps) {
  const [localProjectId, setLocalProjectId] = useState(
    props.selectedProjectId ?? SAP_SCOPE_ALL_PROJECTS,
  );
  const [localEnvId, setLocalEnvId] = useState(
    props.selectedEnvironmentId ?? SAP_SCOPE_ALL_ENVIRONMENTS,
  );
  const selectedProjectId = props.selectedProjectId ?? localProjectId;
  const selectedEnvironmentId = props.selectedEnvironmentId ?? localEnvId;
  const scopeProjects = props.scopeProjects ?? [];
  const scopeEnvs: readonly SapScopeEnvironmentOption[] = props.scopeEnvironments?.length
    ? props.scopeEnvironments
    : [
        {
          environmentId: props.connection.environmentId,
          label: props.connection.environmentId,
          isLocal: true,
          online: true,
          kind: "local",
          connection: props.connection,
        },
      ];
  const isAllEnvs = selectedEnvironmentId === SAP_SCOPE_ALL_ENVIRONMENTS;
  const activeScopeEnv = isAllEnvs
    ? (scopeEnvs.find((e) => e.environmentId === props.connection.environmentId) ??
      scopeEnvs.find((e) => e.isLocal) ??
      scopeEnvs[0])
    : (scopeEnvs.find((e) => e.environmentId === selectedEnvironmentId) ?? scopeEnvs[0]);
  const activeConn = activeScopeEnv?.connection ?? props.connection;
  const client = useSapClient(activeConn);

  const initEnvs = props.initialEnvironmentStates ?? [];
  const initActive =
    initEnvs.find((i) => i.environmentId === activeConn.environmentId) ?? initEnvs[0] ?? null;

  const storeWorkflow = useSapStore((s) => s.workflowSettings);
  const storeUi = useSapStore((s) => s.uiPreferences);
  const [snapshot, setSnapshot] = useState<SapSettingsSnapshot | null>(
    initActive?.snapshot ?? null,
  );
  const [envStates, setEnvStates] = useState<Readonly<Record<string, SapEnvironmentSettingsState>>>(
    () => Object.fromEntries(initEnvs.map((i) => [i.environmentId, i])),
  );
  const [mixedBusy, setMixedBusy] = useState<SapSettingFieldKey | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState(
    props.initialProfileId ??
      initActive?.selectedProfileId ??
      initActive?.snapshot.profiles?.[0]?.id ??
      "",
  );
  const [projectSettings, setProjectSettings] = useState<SapProjectSettings | null>(
    initActive
      ? {
          projectId: SAP_GLOBAL_SETTINGS_PROJECT_ID,
          workspaceRoot: null,
          isSapRepository: true,
          defaultProfileId:
            initActive.selectedProfileId ?? initActive.snapshot.profiles?.[0]?.id ?? null,
          autoAttachWorktrees: false,
          workflow: initActive.workflow,
          ui: initActive.ui,
          updatedAt: null,
        }
      : null,
  );
  const [atcVariants, setAtcVariants] = useState<readonly SapAtcVariant[]>([]);
  const [atcDefaultVariant, setAtcDefaultVariant] = useState("");
  const [protection, setProtection] = useState<SapSecretProtection | undefined>(
    initActive?.snapshot.protection,
  );
  const [loading, setLoading] = useState(props.initialEnvironmentStates === undefined);
  const [creatingProfile, setCreatingProfile] = useState(Boolean(props.initialCreateProfile));
  const [savingEnv, setSavingEnv] = useState<SapEnvironment | null>(null);
  const [pending, setPending] = useState("");
  const [fileFallbackAccepted, setFileFallbackAccepted] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const scopeKey = `${selectedEnvironmentId}\0${selectedProjectId}`;
  const errorBanner = useScopedBanner(scopeKey);
  const messageBanner = useScopedBanner(scopeKey);
  const { value: error, set: setError } = errorBanner;
  const { value: message, set: setMessage } = messageBanner;
  const setErrorRef = useRef(setError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest scoped error setter for load effect
  useEffect(() => {
    setErrorRef.current = setError;
  }, [setError]);

  const peerClients = useRef(new Map<string, SapApiClient>());
  const lastLoadKey = useRef<string | null>(null);
  const profileSyncRef = useRef(createAtcProfileSyncController());

  const getClient = (env: SapScopeEnvironmentOption): SapApiClient | null => {
    if (env.environmentId === activeConn.environmentId) return client;
    if (!env.connection) return null;
    const k = `${env.environmentId}:${env.connection.httpBaseUrl}`;
    let c = peerClients.current.get(k);
    if (!c) {
      c = createSapApiClient(env.connection);
      peerClients.current.set(k, c);
    }
    return c;
  };
  const patchEnv = (id: string, patch: Partial<SapEnvironmentSettingsState>) =>
    setEnvStates((cur) => (cur[id] ? { ...cur, [id]: { ...cur[id], ...patch } } : cur));
  const setSnapFor = (id: string, next: SapSettingsSnapshot) => {
    if (id === activeConn.environmentId) setSnapshot(next);
    patchEnv(id, { snapshot: next });
  };

  const profiles = snapshot?.profiles ?? [];
  const selectedProfile = profiles.find((i) => i.id === selectedProfileId) ?? profiles[0] ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads SAP settings, project prefs, health, and peer snapshots on scope change
  useEffect(() => {
    const fp = scopeEnvs.map((e) => `${e.environmentId}:${e.online !== false ? 1 : 0}`).join("|");
    const key = `${activeConn.environmentId}\n${selectedProjectId}\n${fp}`;
    if (lastLoadKey.current === key) return;
    lastLoadKey.current = key;
    const ac = new AbortController();
    const q = resolveProjectQuery(selectedProjectId, scopeProjects, activeConn.environmentId);
    void (async () => {
      const [sRes, hRes, pRes] = await Promise.allSettled([
        client.request("sap.settings", {}, { signal: ac.signal }),
        client.getHealth({ signal: ac.signal }),
        client.request("sap.projectSettings.get", q, { signal: ac.signal }),
      ]);
      if (ac.signal.aborted) return;
      let snap: SapSettingsSnapshot | null = null;
      let proj: SapProjectSettings | null = null;
      if (sRes.status === "fulfilled") {
        snap = sRes.value;
        setSnapshot((c) => (c && snap && snap.revision < c.revision ? c : snap));
        setSelectedProfileId(
          (props.initialProfileId &&
            snap.profiles?.some((i) => i.id === props.initialProfileId) &&
            props.initialProfileId) ||
            snap.profiles?.[0]?.id ||
            "",
        );
      } else {
        setErrorRef.current(messageOf(sRes.reason, "Не удалось загрузить настройки SAP."));
      }
      if (hRes.status === "fulfilled") setProtection(hRes.value.secretProtection);
      if (pRes.status === "fulfilled") {
        proj = pRes.value;
        setProjectSettings(proj);
        if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
          if (proj.workflow) useSapStore.getState().setWorkflowSettings(proj.workflow);
          if (proj.ui) useSapStore.getState().setUiPreferences(proj.ui);
        }
      }
      const nextMap: Record<string, SapEnvironmentSettingsState> = {};
      if (snap && activeScopeEnv) {
        nextMap[activeScopeEnv.environmentId] = {
          environmentId: activeScopeEnv.environmentId,
          label: activeScopeEnv.label,
          isLocal: activeScopeEnv.isLocal,
          online: activeScopeEnv.online,
          kind: activeScopeEnv.kind,
          snapshot: snap,
          workflow: resolveSapWorkflowSettings(proj),
          ui: resolveSapUiPreferences(proj),
          selectedProfileId: snap.profiles?.[0]?.id ?? null,
        };
      }
      const peers = scopeEnvs.filter(
        (e) => e.environmentId !== activeConn.environmentId && e.online !== false && e.connection,
      );
      if (peers.length > 0) {
        const res = await Promise.allSettled(
          peers.map(async (env) => {
            const pc =
              env.environmentId === activeConn.environmentId
                ? client
                : env.connection
                  ? (peerClients.current.get(
                      `${env.environmentId}:${env.connection.httpBaseUrl}`,
                    ) ??
                    (() => {
                      const created = createSapApiClient(env.connection);
                      peerClients.current.set(
                        `${env.environmentId}:${env.connection.httpBaseUrl}`,
                        created,
                      );
                      return created;
                    })())
                  : null;
            if (!pc) return null;
            const [ps, pp] = await Promise.all([
              pc.request("sap.settings", {}, { signal: ac.signal }),
              pc
                .request(
                  "sap.projectSettings.get",
                  resolveProjectQuery(selectedProjectId, scopeProjects, env.environmentId),
                  { signal: ac.signal },
                )
                .catch(() => null),
            ]);
            return {
              environmentId: env.environmentId,
              label: env.label,
              isLocal: env.isLocal,
              online: env.online,
              kind: env.kind,
              snapshot: ps,
              workflow: resolveSapWorkflowSettings(pp),
              ui: resolveSapUiPreferences(pp),
              selectedProfileId: ps.profiles?.[0]?.id ?? null,
            } satisfies SapEnvironmentSettingsState;
          }),
        );
        if (!ac.signal.aborted) {
          for (const r of res)
            if (r.status === "fulfilled" && r.value) nextMap[r.value.environmentId] = r.value;
        }
      }
      if (!ac.signal.aborted && Object.keys(nextMap).length > 0)
        setEnvStates((c) => ({ ...c, ...nextMap }));
      setLoading(false);
    })().catch((e) => {
      if (!ac.signal.aborted) {
        setErrorRef.current(messageOf(e, "Не удалось загрузить настройки SAP."));
        setLoading(false);
      }
    });
    return () => {
      ac.abort();
      if (lastLoadKey.current === key) lastLoadKey.current = null;
    };
  }, [
    activeConn.environmentId,
    activeScopeEnv,
    client,
    props.initialProfileId,
    scopeEnvs,
    scopeProjects,
    selectedProjectId,
  ]);

  const activeProfileId = selectedProfile?.id ?? "";
  const activeProfileVariant = selectedProfile?.defaultCheckVariant ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads available SAP ATC variants for the selected landscape profile
  useEffect(() => {
    if (!activeProfileId) return;
    const ac = new AbortController();
    void client
      .request(
        "sap.atc.variants",
        {
          profileId: activeProfileId,
          ...(props.activeWorkspaceId ? { workspaceId: props.activeWorkspaceId } : {}),
          targetEnv: "DEV",
        },
        { signal: ac.signal, timeoutMs: 20_000 },
      )
      .then((res) => {
        if (ac.signal.aborted) return;
        setAtcVariants(Array.isArray(res.variants) ? res.variants : []);
        setAtcDefaultVariant(res.defaultVariant || activeProfileVariant);
      })
      .catch(() => {
        if (!ac.signal.aborted) {
          setAtcVariants([]);
          setAtcDefaultVariant(activeProfileVariant);
        }
      });
    return () => ac.abort();
  }, [activeProfileId, activeProfileVariant, client, props.activeWorkspaceId]);

  const policy = credentialStoragePolicy(protection, snapshot?.keyringAvailable ?? false);
  const storedAllowed = storedCredentialsAllowed(policy, fileFallbackAccepted, false);
  const isGlobalFallback = selectedProjectId === SAP_SCOPE_ALL_PROJECTS && projectSettings === null;
  const baseWf = isGlobalFallback
    ? { ...resolveSapWorkflowSettings(projectSettings), ...storeWorkflow }
    : resolveSapWorkflowSettings(projectSettings);
  const resolvedAtc =
    !isGlobalFallback && hasAtcGatePolicyFields(projectSettings?.workflow)
      ? resolveAtcGatePolicy(projectSettings?.workflow, DEFAULT_SAP_WORKFLOW_SETTINGS)
      : hasAtcGatePolicyFields(selectedProfile)
        ? resolveAtcGatePolicy(selectedProfile, DEFAULT_SAP_WORKFLOW_SETTINGS)
        : resolveAtcGatePolicy(baseWf, DEFAULT_SAP_WORKFLOW_SETTINGS);
  const effectiveWorkflow: SapWorkflowSettings = {
    ...baseWf,
    ...resolvedAtc,
    atcCheckVariant:
      selectedProfile?.defaultCheckVariant && !baseWf.atcCheckVariant
        ? selectedProfile.defaultCheckVariant
        : baseWf.atcCheckVariant,
  };
  const effectiveUi: SapUiPreferences = isGlobalFallback
    ? { ...resolveSapUiPreferences(projectSettings), ...storeUi }
    : resolveSapUiPreferences(projectSettings);

  const orderedEnvStates = scopeEnvs.flatMap<SapEnvironmentSettingsState>((env) => {
    if (env.environmentId === activeConn.environmentId && snapshot) {
      return [
        {
          environmentId: env.environmentId,
          label: env.label,
          isLocal: env.isLocal,
          online: env.online,
          kind: env.kind,
          snapshot,
          workflow: effectiveWorkflow,
          ui: effectiveUi,
          selectedProfileId: selectedProfile?.id ?? null,
        },
      ];
    }
    const s = envStates[env.environmentId];
    return s ? [s] : [];
  });
  const mixedFields: SapMixedFieldsMap =
    isAllEnvs && orderedEnvStates.length >= 2 ? computeSapMixedFields(orderedEnvStates) : {};
  const writeTargets = () =>
    isAllEnvs
      ? scopeEnvs.filter((e) => e.online !== false)
      : activeScopeEnv
        ? [activeScopeEnv]
        : [];

  const run = (label: string, action: () => Promise<void>) => {
    if (pending) return;
    setPending(label);
    setError("");
    setMessage("");
    void action()
      .catch((e) => setError(messageOf(e, "Операция не выполнена.")))
      .finally(() => setPending(""));
  };

  const resolveSyncProfile = (
    id: string,
    snap: SapSettingsSnapshot | null,
    selId?: string | null,
  ) =>
    id === activeConn.environmentId
      ? (selectedProfile ?? null)
      : (snap?.profiles.find((p) => p.id === selId) ?? snap?.profiles[0] ?? null);

  const reportSyncErr = (f: AtcProfileSyncFailure) =>
    setError(
      `Не удалось синхронизировать профиль SAP (${f.envId}): ${messageOf(f.cause, "ошибка сохранения профиля")}. Изменения пути не сохранены в профиле.`,
    );

  const syncAtc = (nextWf: SapWorkflowSettings, archPath?: string) =>
    profileSyncRef.current.enqueue(
      writeTargets().map((env) => {
        const st = envStates[env.environmentId];
        const snap =
          env.environmentId === activeConn.environmentId ? snapshot : (st?.snapshot ?? null);
        return {
          envId: env.environmentId,
          client: getClient(env) ?? client,
          snapshot: snap,
          profile: resolveSyncProfile(env.environmentId, snap, st?.selectedProfileId),
          workflow: nextWf,
          ...(archPath !== undefined ? { architecturePath: archPath } : {}),
        };
      }),
      setSnapFor,
      reportSyncErr,
    );

  const persistPrefs = (nextWf: SapWorkflowSettings, nextUi: SapUiPreferences) => {
    if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
      useSapStore.getState().setWorkflowSettings(nextWf);
      useSapStore.getState().setUiPreferences(nextUi);
    }
    const targets = writeTargets();
    void (async () => {
      try {
        const saved = await client.request("sap.projectSettings.set", {
          ...resolveProjectQuery(selectedProjectId, scopeProjects, activeConn.environmentId),
          isSapRepository: projectSettings?.isSapRepository ?? true,
          defaultProfileId: projectSettings?.defaultProfileId ?? (selectedProfile?.id || null),
          autoAttachWorktrees: projectSettings?.autoAttachWorktrees ?? false,
          workflow: nextWf,
          ui: nextUi,
        });
        setProjectSettings(saved);
        await Promise.allSettled(
          targets
            .filter((e) => e.environmentId !== activeConn.environmentId)
            .map((env) =>
              getClient(env)?.request("sap.projectSettings.set", {
                ...resolveProjectQuery(selectedProjectId, scopeProjects, env.environmentId),
                isSapRepository: true,
                defaultProfileId: envStates[env.environmentId]?.selectedProfileId ?? null,
                autoAttachWorktrees: false,
                workflow: nextWf,
                ui: nextUi,
              }),
            ),
        );
        for (const env of targets) patchEnv(env.environmentId, { workflow: nextWf, ui: nextUi });
      } catch (e) {
        setError(messageOf(e, "Не удалось сохранить настройки SAP ADE."));
      }
    })();
  };

  const applyFieldFromSource = async (fieldKey: SapSettingFieldKey, sourceId: string) => {
    const src = orderedEnvStates.find((e) => e.environmentId === sourceId);
    if (!src) return;
    const srcArch = resolveEffectiveArchitecturePath(
      resolveSyncProfile(src.environmentId, src.snapshot, src.selectedProfileId)?.architecturePath,
      src.workflow.architectureRulesPath,
    );
    const targets = scopeEnvs.filter((e) => e.online !== false);
    setMixedBusy(fieldKey);
    setError("");
    try {
      if (fieldKey === "landscape") {
        const sc = scopeEnvs.find((e) => e.environmentId === sourceId);
        const sClient = sc ? getClient(sc) : null;
        if (!sClient) return;
        const exp = await sClient.request("sap.sync.exportSnapshot", {
          includeProjectSettings: false,
          includePolicies: true,
        });
        await Promise.all(
          targets
            .filter((e) => e.environmentId !== sourceId)
            .map(async (env) => {
              const tc = getClient(env);
              if (!tc) return;
              await tc.request("sap.sync.importSnapshot", {
                snapshot: exp.snapshot,
                strategy: "prefer-incoming",
                dryRun: false,
              });
              setSnapFor(env.environmentId, await tc.request("sap.settings", {}));
            }),
        );
        setMessage(`Профили ландшафта применены ко всем окружениям из «${src.label}».`);
        return;
      }
      if (fieldKey === "prWritingStyle") {
        const style = src.snapshot.prWritingStyle ?? {
          mode: "inherit" as const,
          customInstructions: "",
        };
        await Promise.all(
          targets.map(async (env) => {
            const tc = getClient(env);
            const st = orderedEnvStates.find((i) => i.environmentId === env.environmentId);
            if (!tc || !st) return;
            const r = await tc.request("sap.settingsSetPrWritingStyle", {
              revision: st.snapshot.revision,
              ...style,
            });
            setSnapFor(
              env.environmentId,
              r.snapshot ?? {
                ...st.snapshot,
                ...(r.revision !== undefined ? { revision: r.revision } : {}),
                prWritingStyle: r.prWritingStyle ?? style,
              },
            );
          }),
        );
        setMessage("Инструкции для текстов SAP PR применены ко всем окружениям.");
        return;
      }
      const wfMap: Partial<Record<SapSettingFieldKey, Partial<SapWorkflowSettings>>> = {
        atcCheck: {
          ...resolveAtcGatePolicy(src.workflow),
          atcCheckVariant: src.workflow.atcCheckVariant,
        },
        architectureRules: {
          architectureRulesEnabled: src.workflow.architectureRulesEnabled,
          architectureRulesPath: srcArch,
        },
        abapUnitGateMode: { abapUnitGateMode: src.workflow.abapUnitGateMode },
        autoGroup: {
          autoGroupEnabled: src.workflow.autoGroupEnabled,
          autoGroupMode: src.workflow.autoGroupMode,
        },
        autoSettle: {
          autoSettleTrigger: src.workflow.autoSettleTrigger,
          autoSettleAction: src.workflow.autoSettleAction,
        },
        agentSyncEnabled: { agentSyncEnabled: src.workflow.agentSyncEnabled },
        concurrentEditMode: { concurrentEditMode: src.workflow.concurrentEditMode },
      };
      const uiMap: Partial<Record<SapSettingFieldKey, Partial<SapUiPreferences>>> = {
        diffAndSe16: { diffLayout: src.ui.diffLayout, se16RowLimit: src.ui.se16RowLimit },
        collapsePublicationSteps: { collapsePublicationSteps: src.ui.collapsePublicationSteps },
      };
      let syncFailed = false;
      await Promise.all(
        targets.map(async (env) => {
          const tc = getClient(env);
          const st = orderedEnvStates.find((i) => i.environmentId === env.environmentId);
          if (!tc || !st) return;
          const nextWf = { ...st.workflow, ...wfMap[fieldKey] };
          const nextUi = { ...st.ui, ...uiMap[fieldKey] };
          const saved = await tc.request("sap.projectSettings.set", {
            ...resolveProjectQuery(selectedProjectId, scopeProjects, env.environmentId),
            isSapRepository: true,
            defaultProfileId: st.selectedProfileId ?? null,
            autoAttachWorktrees: false,
            workflow: nextWf,
            ui: nextUi,
          });
          if (env.environmentId === activeConn.environmentId) {
            setProjectSettings(saved);
            if (selectedProjectId === SAP_SCOPE_ALL_PROJECTS) {
              useSapStore.getState().setWorkflowSettings(nextWf);
              useSapStore.getState().setUiPreferences(nextUi);
            }
          }
          patchEnv(env.environmentId, { workflow: nextWf, ui: nextUi });
          if (fieldKey === "architectureRules" || fieldKey === "atcCheck") {
            const fails = await profileSyncRef.current.enqueue(
              [
                {
                  envId: env.environmentId,
                  client: tc,
                  snapshot: st.snapshot,
                  profile: resolveSyncProfile(env.environmentId, st.snapshot, st.selectedProfileId),
                  workflow: nextWf,
                  ...(fieldKey === "architectureRules"
                    ? { architecturePath: architecturePathForProfile(srcArch) }
                    : {}),
                },
              ],
              setSnapFor,
              reportSyncErr,
            );
            if (fieldKey === "architectureRules" && fails.length > 0) syncFailed = true;
          }
        }),
      );
      if (!syncFailed) setMessage(`Значение из «${src.label}» применено ко всем окружениям.`);
    } catch (e) {
      setError(messageOf(e, "Не удалось синхронизировать настройку между окружениями."));
    } finally {
      setMixedBusy(null);
    }
  };

  const section = props.section;
  const detailProfile = props.profileId
    ? (profiles.find((i) => i.id === props.profileId) ?? null)
    : null;
  const isDetailView = section === "landscape" && Boolean(props.profileId);
  const navigateSection = (
    target: SapSettingsSectionId,
    opts?: { readonly profileId?: string | undefined },
  ) => {
    if (props.onNavigateSection) {
      props.onNavigateSection(target, opts);
      return;
    }
    if (opts?.profileId) {
      setSelectedProfileId(opts.profileId);
      const found = profiles.find((i) => i.id === opts.profileId);
      if (found) setSelectedProfileId(found.id);
    }
  };

  const refresh = () =>
    snapshot &&
    run("Загружаем настройки SAP", async () => {
      setSnapshot(await client.request("sap.settings", {}));
      setMessage("Актуальные настройки загружены.");
    });
  const duplicateProfile = (p: SettingsProfile) =>
    snapshot &&
    run("Копируем профиль SAP", async () => {
      const prev = new Set(profiles.map((i) => i.id));
      const next = await client.request("sap.settingsDuplicateProfile", {
        id: p.id,
        revision: snapshot.revision,
      });
      setSnapshot(next);
      const copy = next.profiles.find((i) => !prev.has(i.id));
      if (copy) setSelectedProfileId(copy.id);
      setMessage("Копия профиля создана.");
    });
  const setDefault = (p: SettingsProfile) =>
    snapshot &&
    p.git &&
    run("Назначаем Git-проект по умолчанию", async () => {
      setSnapshot(
        await client.request("sap.settingsSetDefault", { git: p.git, revision: snapshot.revision }),
      );
      setMessage(`Git-проект профиля «${p.label}» назначен по умолчанию.`);
    });
  const askDeleteProfile = (p: SettingsProfile) =>
    setConfirm({
      title: "Удалить профиль SAP?",
      description: `Профиль «${p.label}» будет удалён. Привязанные треды потеряют маршрут.`,
      confirmLabel: "Удалить профиль",
      tone: "danger",
      onConfirm: () =>
        snapshot &&
        run("Удаляем профиль SAP", async () => {
          const next = await client.request("sap.settingsDeleteProfile", {
            confirmed: true,
            id: p.id,
            revision: snapshot.revision,
          });
          setSnapshot(next);
          setConfirm(null);
          setCreatingProfile(false);
          setSelectedProfileId(next.profiles?.[0]?.id ?? "");
          if (isDetailView && p.id === props.profileId) navigateSection("landscape");
          setMessage("Профиль удалён.");
        }),
    });
  const askDeleteContour = (p: SettingsProfile, env: Exclude<SapEnvironment, "DEV">) =>
    setConfirm({
      title: "Удалить контур из ландшафта?",
      description: `Контур ${envName(env)} будет удалён из профиля «${p.label}».`,
      confirmLabel: `Удалить ${envName(env)}`,
      tone: "danger",
      onConfirm: () =>
        snapshot &&
        run(`Удаляем контур ${envName(env)}`, async () => {
          const next = await client.request("sap.settingsDeleteEnvironment", {
            revision: snapshot.revision,
            profileId: p.id,
            env,
            confirmed: true,
          });
          setSnapshot(next);
          setConfirm(null);
          setMessage(`Контур ${envName(env)} удалён.`);
        }),
    });
  const askImport = () =>
    setConfirm({
      title: "Импорт прежних профилей SAP",
      description: `Перенести ${snapshot?.legacyCount ?? 0} профилей из прежних настроек SAP?`,
      confirmLabel: "Перенести",
      onConfirm: () =>
        snapshot &&
        run("Переносим профили из прежних настроек", async () => {
          const next = await client.request("sap.settingsImport", { revision: snapshot.revision });
          setSnapshot(next);
          setConfirm(null);
          if (!selectedProfileId && next.profiles?.[0]?.id)
            setSelectedProfileId(next.profiles[0].id);
          setMessage("Перенос профилей завершён.");
        }),
    });

  const meta = (section ? SECTION_META[section] : undefined) ?? {
    title: "SAP ADE",
    description: "",
  };
  const secretBanner = snapshot ? (
    <SecretProtectionBanner
      fileFallbackAccepted={fileFallbackAccepted}
      hasStoredProfiles={profiles.some((p) => p.credentialMode === "stored")}
      headerAction={
        section === "landscape" && policy === "allowed" ? undefined : (
          <SapButton
            disabled={Boolean(pending)}
            onClick={refresh}
            pending={Boolean(pending)}
            pendingLabel="Обновляем…"
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden />
            Обновить
          </SapButton>
        )
      }
      keyringAvailable={snapshot.keyringAvailable}
      onFileFallbackChange={setFileFallbackAccepted}
      protection={protection ?? snapshot.protection}
    />
  ) : null;
  const diagnosticsSection = (
    <SapSettingsSection title="Диагностика">
      <DiagnosticsSettingsRow
        collect={client ? () => client.request("sap.diagnostics.collect", {}) : null}
        key={activeConn.environmentId}
      />
    </SapSettingsSection>
  );
  const noProfileHint =
    snapshot && profiles.length === 0 ? (
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/40 px-3.5 py-3 text-xs sm:px-4"
        data-slot="sap-settings-no-profile-hint"
      >
        <span className="text-muted-foreground">
          Сначала добавьте профиль SAP, чтобы применить настройки к системе.
        </span>
        <SapButton onClick={() => navigateSection("landscape")} size="xs" variant="outline">
          Профили и ландшафт
        </SapButton>
      </div>
    ) : null;

  const selectEnvScope = (envId: string) => {
    setLocalEnvId(envId);
    props.onSelectScope?.({ projectId: selectedProjectId, environmentId: envId });
  };
  const workflowProps = {
    atcDefaultVariant,
    atcVariants,
    disabled: Boolean(pending),
    effectivePrWritingStyle: snapshot?.effectivePrWritingStyle,
    mixedBusyField: mixedBusy,
    mixedFields,
    onApplyMixedToAll: (k: SapSettingFieldKey, id: string) => void applyFieldFromSource(k, id),
    onArchitecturePathCommit: (path: string) => {
      const architectureRulesPath = normalizeArchitectureRulesPath(path);
      const nextWf: SapWorkflowSettings = { ...effectiveWorkflow, architectureRulesPath };
      persistPrefs(nextWf, effectiveUi);
      return selectedProfile
        ? syncAtc(nextWf, architectureRulesPath).then((f) => f.length === 0)
        : Promise.resolve(true);
    },
    onAtcVariantCommit: (v: string) =>
      void syncAtc({ ...effectiveWorkflow, atcCheckVariant: v.trim() }),
    onResetMixed: (k: SapSettingFieldKey) => {
      const primary =
        orderedEnvStates.find((e) => e.isLocal)?.environmentId ?? activeConn.environmentId;
      void applyFieldFromSource(k, primary);
    },
    onSavePrWritingStyle: async (next: {
      readonly mode: "inherit" | "custom";
      readonly customInstructions: string;
    }) => {
      setError("");
      const targets =
        isAllEnvs && scopeEnvs.length > 1
          ? scopeEnvs.filter((e) => e.online !== false && e.connection)
          : [
              {
                environmentId: activeConn.environmentId,
                label: activeConn.environmentId,
                connection: activeConn,
              },
            ];
      await Promise.all(
        targets.map(async (env) => {
          const tc = env.environmentId === activeConn.environmentId ? client : getClient(env);
          if (!tc) return;
          const snap =
            env.environmentId === activeConn.environmentId
              ? snapshot
              : envStates[env.environmentId]?.snapshot;
          const r = await tc.request("sap.settingsSetPrWritingStyle", {
            ...(snap ? { revision: snap.revision } : {}),
            ...next,
          });
          const upd =
            r.snapshot ??
            (snap
              ? {
                  ...snap,
                  ...(r.revision !== undefined ? { revision: r.revision } : {}),
                  prWritingStyle: r.prWritingStyle ?? next,
                }
              : undefined);
          if (upd) setSnapFor(env.environmentId, upd);
        }),
      );
    },
    onSelectScopeEnvironment: selectEnvScope,
    onUiChange: (patch: Partial<SapUiPreferences>) =>
      persistPrefs(effectiveWorkflow, { ...effectiveUi, ...patch }),
    onWorkflowChange: (patch: Partial<SapWorkflowSettings>) => {
      const nextAtc = hasAtcGatePolicyFields(patch)
        ? resolveAtcGatePolicy(patch, effectiveWorkflow)
        : resolveAtcGatePolicy(effectiveWorkflow);
      const nextWf = { ...effectiveWorkflow, ...patch, ...nextAtc };
      persistPrefs(nextWf, effectiveUi);
      if (hasAtcGatePolicyFields(patch)) void syncAtc(nextWf);
    },
    prWritingStyle: snapshot?.prWritingStyle,
    profileArchitecturePath: selectedProfile?.architecturePath,
    ui: effectiveUi,
    workflow: effectiveWorkflow,
  };

  const bugReportingSection = snapshot ? (
    <BugReportingSettingsSection
      config={snapshot.bugReporting}
      disabled={Boolean(pending) || !client}
      key={activeConn.environmentId}
      onCheckGlab={(params) => client.request("sap.bugReports.checkGlab", params)}
      onSave={async (next: BugReportingConfig) => {
        setError("");
        try {
          const r = await client.request("sap.settingsSetBugReporting", {
            revision: snapshot.revision,
            mode: next.mode,
            ...(next.gitlabHost !== undefined ? { gitlabHost: next.gitlabHost } : {}),
            ...(next.gitlabProject !== undefined ? { gitlabProject: next.gitlabProject } : {}),
          });
          const cfg = r.bugReporting ?? next;
          setSnapshot(
            (c) =>
              r.snapshot ??
              (c
                ? {
                    ...c,
                    revision: typeof r.revision === "number" ? r.revision : c.revision,
                    bugReporting: cfg,
                  }
                : c),
          );
          useSapBugReportStore.getState().setConfig(activeConn.environmentId, cfg);
        } catch (e) {
          setError(messageOf(e, "Не удалось сохранить настройки отправки отчётов об ошибках."));
        }
      }}
    />
  ) : null;

  return (
    <div
      className="topbar-scroll-fade scrollbar-gutter-both flex-1 overflow-y-auto bg-background text-foreground"
      data-settings-page-scroll
    >
      <div className="mx-auto flex w-full max-w-[768px] flex-col gap-6 px-5 pt-6 pb-12 sm:px-6">
        <SapSettingsScopeBar
          disabled={Boolean(pending) || mixedBusy !== null}
          environments={scopeEnvs}
          onSelectEnvironment={selectEnvScope}
          onSelectProject={(projectId) => {
            setLocalProjectId(projectId);
            props.onSelectScope?.({ projectId, environmentId: selectedEnvironmentId });
          }}
          projects={scopeProjects}
          selectedEnvironmentId={selectedEnvironmentId}
          selectedProjectId={selectedProjectId}
        />

        {!isDetailView && !creatingProfile ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 px-1"
            data-slot="sap-settings-header"
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <h1 className="font-semibold text-foreground text-lg tracking-tight">{meta.title}</h1>
              {meta.description ? (
                <p className="text-muted-foreground text-xs">{meta.description}</p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {section === undefined && profiles.length > 0 ? (
                <div className="w-44 shrink-0">
                  <SapSelect
                    ariaLabel="Профиль ландшафта SAP"
                    disabled={Boolean(pending)}
                    onValueChange={setSelectedProfileId}
                    options={profiles.map((i) => ({ value: i.id, label: `Профиль: ${i.label}` }))}
                    size="compact"
                    value={selectedProfile?.id ?? ""}
                  />
                </div>
              ) : null}
              {(section === "landscape" || section === undefined) &&
              (snapshot?.legacyCount ?? 0) > 0 ? (
                <SapButton
                  disabled={Boolean(pending)}
                  onClick={askImport}
                  size="sm"
                  variant="outline"
                >
                  <UploadIcon aria-hidden className="size-3.5" />
                  Импорт JSON
                </SapButton>
              ) : null}
              {section === "landscape" && profiles.length > 0 ? (
                <SapButton
                  disabled={Boolean(pending) || !snapshot}
                  onClick={() => setCreatingProfile(true)}
                  size="sm"
                  variant="default"
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  <span className="hidden sm:inline">Добавить профиль</span>
                  <span className="sm:hidden">Добавить</span>
                </SapButton>
              ) : null}
              {section === undefined ? (
                <SapButton
                  disabled={Boolean(pending) || !snapshot}
                  onClick={() => setCreatingProfile(true)}
                  size="sm"
                  variant="outline"
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  Добавить
                </SapButton>
              ) : null}
            </div>
          </div>
        ) : null}

        {section === undefined && policy !== "allowed" ? secretBanner : null}
        {error ? (
          <SapAlert
            onDismiss={errorBanner.clear}
            title={
              section !== undefined && !snapshot
                ? "Не удалось загрузить настройки SAP"
                : "Операция не выполнена"
            }
            tone="danger"
          >
            <div className="space-y-2">
              <p>{error}</p>
              {section !== undefined && !snapshot ? (
                <SapButton onClick={refresh} size="xs" variant="outline">
                  Обновить
                </SapButton>
              ) : null}
            </div>
          </SapAlert>
        ) : null}
        {message ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={messageBanner.seq}
            onDismiss={messageBanner.clear}
            tone="success"
          >
            {message}
          </SapAlert>
        ) : null}

        {loading && !snapshot ? (
          <div className="flex flex-col gap-4">
            <SapSkeleton className="h-44" label="Загружаем ландшафт SAP" shape="card" />
            <SapSkeleton className="h-14" label="Загружаем статус хранилища" shape="card" />
          </div>
        ) : !snapshot ? (
          <div className="flex flex-col gap-6">
            <SapEmptyState title="Настройки недоступны" />
            {diagnosticsSection}
          </div>
        ) : creatingProfile ? (
          <ProfileCreateScreen
            client={client}
            credentialPolicy={policy}
            disabled={Boolean(pending)}
            onBack={() => setCreatingProfile(false)}
            onError={setError}
            onFeedback={setMessage}
            onSnapshot={(next, id) => {
              setSnapshot(next);
              if (id) setSelectedProfileId(id);
            }}
            snapshot={snapshot}
            storedAllowed={storedAllowed}
          />
        ) : section === "landscape" ? (
          isDetailView ? (
            <SapProfileDetailScreen
              client={client}
              credentialPolicy={policy}
              defaultGit={snapshot.defaultGit}
              disabled={Boolean(pending)}
              key={detailProfile?.id ?? "missing"}
              mixedBusy={mixedBusy === "landscape"}
              mixedLandscape={mixedFields.landscape}
              onApplyMixedToAll={workflowProps.onApplyMixedToAll}
              onBack={() => navigateSection("landscape")}
              onDeleteContour={(env) => detailProfile && askDeleteContour(detailProfile, env)}
              onDeleteProfile={askDeleteProfile}
              onDuplicate={duplicateProfile}
              onError={setError}
              onFeedback={setMessage}
              onResetMixed={workflowProps.onResetMixed}
              onSelectScopeEnvironment={selectEnvScope}
              onSetDefault={setDefault}
              onSnapshot={setSnapshot}
              profile={detailProfile}
              savingEnv={savingEnv}
              snapshot={snapshot}
              storedAllowed={storedAllowed}
            />
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              {policy !== "allowed" ? secretBanner : null}
              <ProfileListCard
                defaultGit={snapshot.defaultGit}
                disabled={Boolean(pending)}
                legacyCount={snapshot.legacyCount}
                legacyError={snapshot.legacyError}
                onCreate={() => setCreatingProfile(true)}
                onDelete={askDeleteProfile}
                onDuplicate={duplicateProfile}
                onEdit={(p) => navigateSection("landscape", { profileId: p.id })}
                onImport={askImport}
                onSetDefault={setDefault}
                profiles={profiles}
              />
            </div>
          )
        ) : section === "checks" ? (
          <div className="flex min-w-0 flex-col gap-4">
            {noProfileHint}
            <SapWorkflowSettingsSections {...workflowProps} checksFlat group="checks" />
          </div>
        ) : section === "automation" ? (
          <div className="flex min-w-0 flex-col gap-6">
            {noProfileHint}
            <SapWorkflowSettingsSections {...workflowProps} group="automation" />
          </div>
        ) : section === "reporting" ? (
          <div className="flex min-w-0 flex-col gap-4">
            {isAllEnvs && scopeEnvs.length > 1 ? (
              <p className="px-1 text-muted-foreground text-xs">
                Настройки отчётов об ошибках хранятся для каждого окружения отдельно.
              </p>
            ) : null}
            {bugReportingSection}
          </div>
        ) : section === "advanced" ? (
          <div className="flex min-w-0 flex-col gap-6">
            {secretBanner}
            <SapSyncSection
              client={client}
              disabled={Boolean(pending)}
              flat
              keyringAvailable={snapshot.keyringAvailable}
              onFeedback={setMessage}
              onSynced={refresh}
              profiles={profiles}
              protection={protection ?? snapshot.protection}
              revision={snapshot.revision}
            />
            {diagnosticsSection}
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-6">
            {selectedProfile ? (
              <LandscapeProfileCard
                disabled={Boolean(pending)}
                mixedBusy={mixedBusy === "landscape"}
                mixedLandscape={mixedFields.landscape}
                onApplyMixedToAll={workflowProps.onApplyMixedToAll}
                onConfigureEnv={() =>
                  navigateSection("landscape", { profileId: selectedProfile.id })
                }
                onResetMixed={workflowProps.onResetMixed}
                onSelectScopeEnvironment={selectEnvScope}
                onToggleProdCapability={(k: SapLandscapeCapabilityKey, enabled: boolean) => {
                  const prod = resolveProfileEnvironment(selectedProfile, "PRD");
                  if (!prod || savingEnv !== null) return;
                  setSavingEnv("PRD");
                  void client
                    .request("sap.settingsSaveEnvironment", {
                      revision: snapshot.revision,
                      profileId: selectedProfile.id,
                      env: "PRD",
                      environment: {
                        system: prod.system,
                        client: prod.client,
                        baseUrl: prod.baseUrl,
                        enabled: prod.enabled,
                        credentialMode: prod.credentialMode,
                        capabilities: { ...prod.capabilities, [k]: enabled },
                      },
                      verify: false,
                    })
                    .then(setSnapshot)
                    .catch((e) => setError(messageOf(e, "Не удалось обновить права контура PRD.")))
                    .finally(() => setSavingEnv(null));
                }}
                profile={selectedProfile}
                savingEnv={savingEnv}
              />
            ) : (
              <div className="rounded-xl border border-border/60 bg-card/40 p-4">
                <SapEmptyState
                  action={
                    <SapButton
                      disabled={Boolean(pending)}
                      onClick={() => setCreatingProfile(true)}
                      size="xs"
                      variant="outline"
                    >
                      <PlusIcon aria-hidden />
                      Добавить профиль
                    </SapButton>
                  }
                  compact
                  description="Добавьте профиль ландшафта SAP (DEV → TEST → PRD), чтобы настроить подключения и проверки."
                  title="Нет настроенных профилей SAP"
                />
              </div>
            )}
            <SapWorkflowSettingsSections {...workflowProps} />
            {diagnosticsSection}
            {bugReportingSection}
            <SapFoldedSettingsSection
              summary="Реквизиты, профили и перенос снимка"
              title="Дополнительно"
            >
              <div className="flex flex-col gap-4">
                {policy === "allowed" ? secretBanner : null}
                {profiles.length > 0 ? (
                  <ProfileListCard
                    defaultGit={snapshot.defaultGit}
                    disabled={Boolean(pending)}
                    legacyCount={snapshot.legacyCount}
                    legacyError={snapshot.legacyError}
                    onCreate={() => setCreatingProfile(true)}
                    onDelete={askDeleteProfile}
                    onDuplicate={duplicateProfile}
                    onEdit={(p) => navigateSection("landscape", { profileId: p.id })}
                    onImport={askImport}
                    onSetDefault={setDefault}
                    profiles={profiles}
                  />
                ) : null}
                <SapSyncSection
                  client={client}
                  disabled={Boolean(pending)}
                  keyringAvailable={snapshot.keyringAvailable}
                  onFeedback={setMessage}
                  onSynced={refresh}
                  profiles={profiles}
                  protection={protection ?? snapshot.protection}
                  revision={snapshot.revision}
                />
              </div>
            </SapFoldedSettingsSection>
          </div>
        )}
      </div>

      <SapConfirmDialog
        busy={Boolean(pending)}
        confirmLabel={confirm?.confirmLabel ?? "Подтвердить"}
        description={confirm?.description ?? ""}
        onConfirm={() => confirm?.onConfirm()}
        onOpenChange={(open) => !open && setConfirm(null)}
        open={confirm !== null}
        title={confirm?.title ?? ""}
        tone={confirm?.tone ?? "primary"}
      />
    </div>
  );
}
