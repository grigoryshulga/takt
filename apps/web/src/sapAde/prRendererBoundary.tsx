import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity, ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestListEntry,
  PullRequestRef,
  PullRequestSummary,
} from "@t3tools/contracts/pullRequest";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { type ComponentType, useState, useSyncExternalStore } from "react";

import type { DraftId } from "../composerDraftStore";
import type { ShortcutMatchContext } from "../keybindings";
import type { PullRequestDetailTab } from "../rightPanelStore";
import {
  readPullRequestDetailSnapshot,
  resolvePullRequestReferenceHost,
} from "../components/pullRequest/pullRequestDetail.logic";
import { useProjects, useServerConfigs } from "../state/entities";
import { useSharedPullRequestSummary } from "../state/pullRequests";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

export const SAP_PR_PROVIDER = "sap-ade";
export const SAP_PR_HOST = "sap-pr.local";
export const SAP_PR_REPOSITORY_PREFIX = "sap-pr/";
export const SAP_PR_WORKSPACE_STORAGE_KEY = "takt.sapPrWorkspace.enabled";

export const isSapPrRepository = (repo: string | null | undefined): boolean =>
  typeof repo === "string" &&
  repo.trim().toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX) &&
  repo.trim().length > SAP_PR_REPOSITORY_PREFIX.length;
export const isSapPrProvider = (provider: string | null | undefined): boolean =>
  typeof provider === "string" && provider.trim().toLowerCase() === SAP_PR_PROVIDER;
export const normalizeOptionalHost = (host: string | null | undefined): string | undefined =>
  typeof host === "string" && host.trim() ? host.trim().toLowerCase() : undefined;
export const isSapPrHost = (host: string | null | undefined): boolean =>
  normalizeOptionalHost(host) === SAP_PR_HOST;
export const isSapPrUrl = (url: string | null | undefined): boolean => {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url.trim());
    return (
      (u.protocol === "https:" || u.protocol === "http:") &&
      u.hostname.toLowerCase() === SAP_PR_HOST
    );
  } catch {
    return false;
  }
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const flagListeners = new Set<() => void>();
const rendererListeners = new Set<() => void>();
const registeredRenderers = new Map<symbol, SapPrWorkspaceRenderer | null>();

const handleStorageEvent = (e: StorageEvent) => {
  if (e.key === null || e.key === SAP_PR_WORKSPACE_STORAGE_KEY) for (const l of flagListeners) l();
};
const subscribeFlag = (l: () => void) => {
  flagListeners.add(l);
  if (flagListeners.size === 1 && typeof window !== "undefined")
    window.addEventListener("storage", handleStorageEvent);
  return () => {
    flagListeners.delete(l);
    if (flagListeners.size === 0 && typeof window !== "undefined")
      window.removeEventListener("storage", handleStorageEvent);
  };
};
const subscribeRenderer = (l: () => void) => {
  rendererListeners.add(l);
  return () => {
    rendererListeners.delete(l);
  };
};
const defaultStorage = (): StorageLike | null => {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
};

export function isSapPrWorkspaceEnabled(storage?: StorageLike | null): boolean {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return true;
  try {
    const raw = target.getItem(SAP_PR_WORKSPACE_STORAGE_KEY);
    return typeof raw !== "string" || !["0", "false"].includes(raw.trim().toLowerCase());
  } catch {
    return true;
  }
}

export function setSapPrWorkspaceEnabled(enabled: boolean, storage?: StorageLike | null): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (target)
    try {
      target.setItem(SAP_PR_WORKSPACE_STORAGE_KEY, enabled ? "1" : "0");
    } catch {}
  if (storage === undefined || target === defaultStorage()) for (const l of flagListeners) l();
}

export const useSapPrWorkspaceEnabled = (): boolean =>
  useSyncExternalStore(
    subscribeFlag,
    () => isSapPrWorkspaceEnabled(),
    () => true,
  );

export function registerSapPrWorkspaceRenderer(
  renderer: SapPrWorkspaceRenderer | null,
): () => void {
  const token = Symbol("sap-pr-workspace-renderer");
  registeredRenderers.set(token, renderer);
  for (const l of rendererListeners) l();
  return () => {
    if (registeredRenderers.delete(token)) for (const l of rendererListeners) l();
  };
}

export const getRegisteredSapPrWorkspaceRenderer = (): SapPrWorkspaceRenderer | null => {
  let active: SapPrWorkspaceRenderer | null = null;
  for (const r of registeredRenderers.values()) active = r;
  return active;
};

export type PullRequestRendererMode = "upstream" | "sap-workspace";
export type PullRequestRendererDecisionReason =
  | "flag-disabled"
  | "reference-host"
  | "non-sap-reference-host"
  | "list-entry"
  | "non-sap-list-entry"
  | "reveal-url"
  | "non-sap-reveal-url"
  | "detail"
  | "non-sap-detail"
  | "summary"
  | "non-sap-summary"
  | "snapshot"
  | "non-sap-snapshot"
  | "sap-repository"
  | "project-provider"
  | "non-sap-project-provider"
  | "unresolved";
export interface PullRequestRendererDecision {
  readonly renderer: PullRequestRendererMode;
  readonly isSap: boolean;
  readonly reason: PullRequestRendererDecisionReason;
}
export interface PullRequestRendererClassificationInput {
  readonly workspaceEnabled: boolean;
  readonly reference: PullRequestRef;
  readonly listEntry?:
    | Pick<
        PullRequestListEntry,
        "projectId" | "host" | "repository" | "number" | "provider" | "url"
      >
    | null
    | undefined;
  readonly revealUrl?: string | undefined;
  readonly detail?: Pick<PullRequestDetail, "provider" | "url"> | null | undefined;
  readonly sharedSummary?:
    | Pick<PullRequestSummary, "projectId" | "repository" | "number" | "provider" | "url">
    | null
    | undefined;
  readonly snapshotDetail?:
    | Pick<PullRequestDetail, "projectId" | "repository" | "number" | "provider" | "url">
    | null
    | undefined;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}

const normRepo = (r: string) => r.trim().toLowerCase();
const matchesRef = (
  c: { readonly projectId: string; readonly repository: string; readonly number: number },
  ref: PullRequestRef,
) =>
  c.projectId === ref.projectId &&
  c.number === ref.number &&
  normRepo(c.repository) === normRepo(ref.repository);
const classifyProvUrl = (c: {
  readonly provider?: string | null;
  readonly url?: string | null;
}): "sap" | "non-sap" | "unknown" =>
  isSapPrProvider(c.provider) || isSapPrUrl(c.url)
    ? "sap"
    : (typeof c.provider === "string" && c.provider.trim()) ||
        (typeof c.url === "string" && sourceControlClients.parseChangeRequestUrl(c.url) !== null)
      ? "non-sap"
      : "unknown";

function classifySapPullRequest(
  input: Omit<PullRequestRendererClassificationInput, "workspaceEnabled">,
): {
  readonly isSap: boolean;
  readonly reason: Exclude<PullRequestRendererDecisionReason, "flag-disabled">;
} {
  const refHost = normalizeOptionalHost(input.reference.host);
  if (refHost !== undefined)
    return refHost === SAP_PR_HOST
      ? { isSap: true, reason: "reference-host" }
      : { isSap: false, reason: "non-sap-reference-host" };
  if (input.listEntry != null && matchesRef(input.listEntry, input.reference)) {
    const lh = normalizeOptionalHost(input.listEntry.host);
    if (lh === SAP_PR_HOST) return { isSap: true, reason: "list-entry" };
    const v = classifyProvUrl(input.listEntry);
    if (v === "sap") return { isSap: true, reason: "list-entry" };
    if (v === "non-sap" || lh !== undefined) return { isSap: false, reason: "non-sap-list-entry" };
  }
  if (input.revealUrl?.trim()) {
    if (isSapPrUrl(input.revealUrl)) return { isSap: true, reason: "reveal-url" };
    if (sourceControlClients.parseChangeRequestUrl(input.revealUrl) !== null)
      return { isSap: false, reason: "non-sap-reveal-url" };
  }
  for (const [cand, sapR, nonR] of [
    [input.detail, "detail", "non-sap-detail"],
    [
      input.sharedSummary && matchesRef(input.sharedSummary, input.reference)
        ? input.sharedSummary
        : null,
      "summary",
      "non-sap-summary",
    ],
    [
      input.snapshotDetail && matchesRef(input.snapshotDetail, input.reference)
        ? input.snapshotDetail
        : null,
      "snapshot",
      "non-sap-snapshot",
    ],
  ] as const) {
    if (!cand) continue;
    const v = classifyProvUrl(cand);
    if (v !== "unknown") return { isSap: v === "sap", reason: v === "sap" ? sapR : nonR };
  }
  if (isSapPrRepository(input.reference.repository))
    return { isSap: true, reason: "sap-repository" };
  const pp = input.repositoryIdentity?.provider;
  if (typeof pp === "string" && pp.trim())
    return isSapPrProvider(pp)
      ? { isSap: true, reason: "project-provider" }
      : { isSap: false, reason: "non-sap-project-provider" };
  return { isSap: false, reason: "unresolved" };
}

export function resolvePullRequestRenderer(
  input: PullRequestRendererClassificationInput,
): PullRequestRendererDecision {
  const c = classifySapPullRequest(input);
  return !input.workspaceEnabled
    ? { renderer: "upstream", isSap: c.isSap, reason: "flag-disabled" }
    : { renderer: c.isSap ? "sap-workspace" : "upstream", isSap: c.isSap, reason: c.reason };
}

const normalizePrRef = (ref: PullRequestRef): PullRequestRef => {
  const host = normalizeOptionalHost(ref.host);
  return {
    projectId: ref.projectId,
    repository: ref.repository,
    number: ref.number,
    ...(host ? { host } : {}),
    ...(ref.expectedAccountId !== undefined ? { expectedAccountId: ref.expectedAccountId } : {}),
    ...(ref.allowStale !== undefined ? { allowStale: ref.allowStale } : {}),
  };
};

export function resolveBoundaryPullRequestReference(input: {
  readonly reference: PullRequestRef;
  readonly isSap: boolean;
  readonly repositoryIdentity: RepositoryIdentity | null | undefined;
  readonly supportsThreadPullRequests: boolean;
}): PullRequestRef {
  const norm = normalizePrRef(input.reference);
  if (norm.host !== undefined) return norm;
  if (input.isSap) return { ...norm, host: SAP_PR_HOST };
  return input.supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(norm, input.repositoryIdentity)
    : norm;
}

export interface PullRequestRendererPanelProps {
  readonly environmentId: EnvironmentId;
  readonly shortcutsEnabled: boolean;
  readonly getShortcutContext: () => ShortcutMatchContext;
  readonly onSelectPullRequest?: ((reference: PullRequestRef) => void) | undefined;
  readonly threadRef?: ScopedThreadRef | null;
  readonly reference: PullRequestRef;
  readonly listEntry?: PullRequestListEntry | null;
  readonly refreshToken?: number;
  readonly tabOnPage?: boolean;
  readonly onActed?: (
    action?: PullRequestAction,
    phase?: "sent" | "done" | "failed",
    reply?: PullRequestSummary,
  ) => void;
  readonly onClose?: () => void;
  readonly context?: "page" | "thread";
  readonly composerDraftTarget?: ScopedThreadRef | DraftId;
  readonly onBack?: (() => void) | undefined;
  readonly onGuideShown?: (() => void) | undefined;
  readonly revealUrl?: string | undefined;
  readonly onRevealSettled?: ((revealUrl: string) => void) | undefined;
  readonly initialTab?: PullRequestDetailTab;
  readonly onTabChange?: ((tab: PullRequestDetailTab) => void) | undefined;
}
export type SapPrWorkspaceRendererProps = PullRequestRendererPanelProps & {
  readonly resolvedReference: PullRequestRef;
  readonly decision: PullRequestRendererDecision;
  readonly onFallbackToUpstream: () => void;
};
export type SapPrWorkspaceRenderer = ComponentType<SapPrWorkspaceRendererProps>;

function EnabledPullRequestRendererBoundary({
  UpstreamPanel,
  WorkspaceRenderer,
  ...props
}: PullRequestRendererPanelProps & {
  readonly UpstreamPanel: ComponentType<PullRequestRendererPanelProps>;
  readonly WorkspaceRenderer: SapPrWorkspaceRenderer;
}) {
  const envConfigs = useServerConfigs();
  const project = useProjects().find(
    (c) => c.id === props.reference.projectId && c.environmentId === props.environmentId,
  );
  const repoId = project?.repositoryIdentity;
  const supports = envConfigs.get(props.environmentId) !== undefined;
  const normRef = normalizePrRef(props.reference);
  const lookupRef = supports ? resolvePullRequestReferenceHost(normRef, repoId) : normRef;
  const isHostless = normRef.host === undefined;
  const sapCand = isHostless ? { ...normRef, host: SAP_PR_HOST } : null;
  const sharedSummary = useSharedPullRequestSummary(props.environmentId, lookupRef, {
    restoreDetail: true,
  });
  const sapSummary = useSharedPullRequestSummary(props.environmentId, sapCand, {
    restoreDetail: true,
  });
  const storage = defaultStorage() ?? undefined;
  const snapshotDetail =
    readPullRequestDetailSnapshot(storage, props.environmentId, lookupRef) ??
    (sapCand ? readPullRequestDetailSnapshot(storage, props.environmentId, sapCand) : null) ??
    (isHostless && lookupRef.host !== undefined
      ? readPullRequestDetailSnapshot(storage, props.environmentId, normRef)
      : null);

  const decision = resolvePullRequestRenderer({
    workspaceEnabled: true,
    reference: normRef,
    listEntry: props.listEntry ?? null,
    revealUrl: props.revealUrl,
    sharedSummary: sharedSummary ?? sapSummary,
    snapshotDetail,
    repositoryIdentity: repoId,
  });
  const resolvedReference = resolveBoundaryPullRequestReference({
    reference: normRef,
    isSap: decision.isSap,
    repositoryIdentity: repoId,
    supportsThreadPullRequests: supports,
  });
  const scopeKey = `${props.environmentId}:${resolvedReference.projectId}:${resolvedReference.host ?? ""}:${normRepo(resolvedReference.repository)}#${resolvedReference.number}`;
  const [fallbackScopeKey, setFallbackScopeKey] = useState<string | null>(null);

  if (decision.renderer !== "sap-workspace" || fallbackScopeKey === scopeKey)
    return <UpstreamPanel {...props} />;
  return (
    <T3SapHostProvider
      availability="enabled"
      environmentId={props.environmentId}
      reuseIfPresent
      threadRef={props.threadRef ?? null}
    >
      <WorkspaceRenderer
        {...props}
        decision={decision}
        onFallbackToUpstream={() => setFallbackScopeKey(scopeKey)}
        resolvedReference={resolvedReference}
      />
    </T3SapHostProvider>
  );
}

export function PullRequestRendererBoundary({
  UpstreamPanel,
  ...props
}: PullRequestRendererPanelProps & {
  readonly UpstreamPanel: ComponentType<PullRequestRendererPanelProps>;
}) {
  const workspaceEnabled = useSapPrWorkspaceEnabled();
  const WorkspaceRenderer = useSyncExternalStore(
    subscribeRenderer,
    getRegisteredSapPrWorkspaceRenderer,
    () => null,
  );
  return !workspaceEnabled || WorkspaceRenderer === null ? (
    <UpstreamPanel {...props} />
  ) : (
    <EnabledPullRequestRendererBoundary
      {...props}
      UpstreamPanel={UpstreamPanel}
      WorkspaceRenderer={WorkspaceRenderer}
    />
  );
}
