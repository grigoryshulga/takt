import type {
  EnvironmentId,
  PullRequestAction,
  PullRequestDetail,
  PullRequestListEntry,
  PullRequestRef,
  PullRequestSummary,
  RepositoryIdentity,
  ScopedThreadRef,
} from "@t3tools/contracts";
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

export function isSapPrRepository(repository: string | null | undefined): boolean {
  if (typeof repository !== "string") return false;
  const normalized = repository.trim().toLowerCase();
  return (
    normalized.startsWith(SAP_PR_REPOSITORY_PREFIX) &&
    normalized.length > SAP_PR_REPOSITORY_PREFIX.length
  );
}

export function isSapPrProvider(provider: string | null | undefined): boolean {
  return typeof provider === "string" && provider.trim().toLowerCase() === SAP_PR_PROVIDER;
}

export function normalizeOptionalHost(host: string | null | undefined): string | undefined {
  if (typeof host !== "string") return undefined;
  const trimmed = host.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isSapPrHost(host: string | null | undefined): boolean {
  return normalizeOptionalHost(host) === SAP_PR_HOST;
}

export function isSapPrUrl(url: string | null | undefined): boolean {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.toLowerCase() === SAP_PR_HOST
    );
  } catch {
    return false;
  }
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const flagListeners = new Set<() => void>();
const rendererListeners = new Set<() => void>();
const registeredWorkspaceRenderers = new Map<symbol, SapPrWorkspaceRenderer | null>();

function handleStorageEvent(event: StorageEvent): void {
  if (event.key !== null && event.key !== SAP_PR_WORKSPACE_STORAGE_KEY) return;
  for (const listener of flagListeners) listener();
}

function subscribeSapPrWorkspaceFlag(listener: () => void): () => void {
  flagListeners.add(listener);
  if (flagListeners.size === 1 && typeof window !== "undefined") {
    window.addEventListener("storage", handleStorageEvent);
  }
  return () => {
    flagListeners.delete(listener);
    if (flagListeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorageEvent);
    }
  };
}

function subscribeSapPrWorkspaceRenderer(listener: () => void): () => void {
  rendererListeners.add(listener);
  return () => {
    rendererListeners.delete(listener);
  };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function isSapPrWorkspaceEnabled(storage?: StorageLike | null): boolean {
  const target = storage === undefined ? defaultStorage() : storage;
  if (target === null) return false;
  try {
    const raw = target.getItem(SAP_PR_WORKSPACE_STORAGE_KEY);
    if (typeof raw !== "string") return false;
    const normalized = raw.trim().toLowerCase();
    return normalized === "1" || normalized === "true";
  } catch {
    return false;
  }
}

export function setSapPrWorkspaceEnabled(enabled: boolean, storage?: StorageLike | null): void {
  const target = storage === undefined ? defaultStorage() : storage;
  if (target !== null) {
    try {
      if (enabled) target.setItem(SAP_PR_WORKSPACE_STORAGE_KEY, "1");
      else target.removeItem(SAP_PR_WORKSPACE_STORAGE_KEY);
    } catch {
      // Ignore storage write errors so callers remain non-fatal in restricted contexts.
    }
  }
  if (storage === undefined || target === defaultStorage()) {
    for (const listener of flagListeners) listener();
  }
}

export function useSapPrWorkspaceEnabled(): boolean {
  return useSyncExternalStore(
    subscribeSapPrWorkspaceFlag,
    () => isSapPrWorkspaceEnabled(),
    () => false,
  );
}

export function registerSapPrWorkspaceRenderer(
  renderer: SapPrWorkspaceRenderer | null,
): () => void {
  const token = Symbol("sap-pr-workspace-renderer");
  registeredWorkspaceRenderers.set(token, renderer);
  for (const listener of rendererListeners) listener();
  return () => {
    if (!registeredWorkspaceRenderers.delete(token)) return;
    for (const listener of rendererListeners) listener();
  };
}

export function getRegisteredSapPrWorkspaceRenderer(): SapPrWorkspaceRenderer | null {
  let active: SapPrWorkspaceRenderer | null = null;
  for (const renderer of registeredWorkspaceRenderers.values()) {
    active = renderer;
  }
  return active;
}

function useRegisteredSapPrWorkspaceRenderer(): SapPrWorkspaceRenderer | null {
  return useSyncExternalStore(
    subscribeSapPrWorkspaceRenderer,
    getRegisteredSapPrWorkspaceRenderer,
    () => null,
  );
}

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

function normalizeRepository(repository: string): string {
  return repository.trim().toLowerCase();
}

function doesCandidateMatchReference(
  candidate: {
    readonly projectId: string;
    readonly repository: string;
    readonly number: number;
  },
  reference: PullRequestRef,
): boolean {
  return (
    candidate.projectId === reference.projectId &&
    candidate.number === reference.number &&
    normalizeRepository(candidate.repository) === normalizeRepository(reference.repository)
  );
}

function classifyProviderOrUrl(candidate: {
  readonly provider?: string | null | undefined;
  readonly url?: string | null | undefined;
}): "sap" | "non-sap" | "unknown" {
  if (isSapPrProvider(candidate.provider) || isSapPrUrl(candidate.url)) return "sap";
  if (typeof candidate.provider === "string" && candidate.provider.trim().length > 0) {
    return "non-sap";
  }
  if (
    typeof candidate.url === "string" &&
    sourceControlClients.parseChangeRequestUrl(candidate.url) !== null
  ) {
    return "non-sap";
  }
  return "unknown";
}

function classifySapPullRequest(
  input: Omit<PullRequestRendererClassificationInput, "workspaceEnabled">,
): {
  readonly isSap: boolean;
  readonly reason: Exclude<PullRequestRendererDecisionReason, "flag-disabled">;
} {
  const referenceHost = normalizeOptionalHost(input.reference.host);
  if (referenceHost !== undefined) {
    return referenceHost === SAP_PR_HOST
      ? { isSap: true, reason: "reference-host" }
      : { isSap: false, reason: "non-sap-reference-host" };
  }

  if (input.listEntry != null && doesCandidateMatchReference(input.listEntry, input.reference)) {
    const listHost = normalizeOptionalHost(input.listEntry.host);
    if (listHost === SAP_PR_HOST) return { isSap: true, reason: "list-entry" };
    const verdict = classifyProviderOrUrl(input.listEntry);
    if (verdict === "sap") return { isSap: true, reason: "list-entry" };
    if (verdict === "non-sap" || listHost !== undefined) {
      return { isSap: false, reason: "non-sap-list-entry" };
    }
  }

  if (typeof input.revealUrl === "string" && input.revealUrl.trim().length > 0) {
    if (isSapPrUrl(input.revealUrl)) return { isSap: true, reason: "reveal-url" };
    if (sourceControlClients.parseChangeRequestUrl(input.revealUrl) !== null) {
      return { isSap: false, reason: "non-sap-reveal-url" };
    }
  }

  if (input.detail != null) {
    const verdict = classifyProviderOrUrl(input.detail);
    if (verdict === "sap") return { isSap: true, reason: "detail" };
    if (verdict === "non-sap") return { isSap: false, reason: "non-sap-detail" };
  }

  if (
    input.sharedSummary != null &&
    doesCandidateMatchReference(input.sharedSummary, input.reference)
  ) {
    const verdict = classifyProviderOrUrl(input.sharedSummary);
    if (verdict === "sap") return { isSap: true, reason: "summary" };
    if (verdict === "non-sap") return { isSap: false, reason: "non-sap-summary" };
  }

  if (
    input.snapshotDetail != null &&
    doesCandidateMatchReference(input.snapshotDetail, input.reference)
  ) {
    const verdict = classifyProviderOrUrl(input.snapshotDetail);
    if (verdict === "sap") return { isSap: true, reason: "snapshot" };
    if (verdict === "non-sap") return { isSap: false, reason: "non-sap-snapshot" };
  }

  if (isSapPrRepository(input.reference.repository)) {
    return { isSap: true, reason: "sap-repository" };
  }

  const projectProvider = input.repositoryIdentity?.provider;
  if (typeof projectProvider === "string" && projectProvider.trim().length > 0) {
    return isSapPrProvider(projectProvider)
      ? { isSap: true, reason: "project-provider" }
      : { isSap: false, reason: "non-sap-project-provider" };
  }

  return { isSap: false, reason: "unresolved" };
}

export function resolvePullRequestRenderer(
  input: PullRequestRendererClassificationInput,
): PullRequestRendererDecision {
  const classification = classifySapPullRequest(input);
  if (!input.workspaceEnabled) {
    return {
      renderer: "upstream",
      isSap: classification.isSap,
      reason: "flag-disabled",
    };
  }
  return {
    renderer: classification.isSap ? "sap-workspace" : "upstream",
    isSap: classification.isSap,
    reason: classification.reason,
  };
}

function normalizePullRequestReference(reference: PullRequestRef): PullRequestRef {
  const host = normalizeOptionalHost(reference.host);
  return {
    projectId: reference.projectId,
    repository: reference.repository,
    number: reference.number,
    ...(host === undefined ? {} : { host }),
    ...(reference.expectedAccountId === undefined
      ? {}
      : { expectedAccountId: reference.expectedAccountId }),
    ...(reference.allowStale === undefined ? {} : { allowStale: reference.allowStale }),
  };
}

export function resolveBoundaryPullRequestReference(input: {
  readonly reference: PullRequestRef;
  readonly isSap: boolean;
  readonly repositoryIdentity: RepositoryIdentity | null | undefined;
  readonly supportsThreadPullRequests: boolean;
}): PullRequestRef {
  const normalized = normalizePullRequestReference(input.reference);
  if (normalized.host !== undefined) return normalized;
  if (input.isSap) return { ...normalized, host: SAP_PR_HOST };
  return input.supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(normalized, input.repositoryIdentity)
    : normalized;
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
  const environmentConfigs = useServerConfigs();
  const projects = useProjects();
  const project = projects.find(
    (candidate) =>
      candidate.id === props.reference.projectId && candidate.environmentId === props.environmentId,
  );
  const repositoryIdentity = project?.repositoryIdentity;
  const supportsThreadPullRequests = environmentConfigs.get(props.environmentId) !== undefined;
  const normalizedReference = normalizePullRequestReference(props.reference);
  // Match the cache key UpstreamPullRequestDetailPanel writes to without overriding explicit-host checks.
  const lookupReference = supportsThreadPullRequests
    ? resolvePullRequestReferenceHost(normalizedReference, repositoryIdentity)
    : normalizedReference;
  const isHostless = normalizedReference.host === undefined;
  const sapCandidateReference = isHostless ? { ...normalizedReference, host: SAP_PR_HOST } : null;
  const hasDistinctLegacyReference = isHostless && lookupReference.host !== undefined;
  const sharedSummary = useSharedPullRequestSummary(props.environmentId, lookupReference, {
    restoreDetail: true,
  });
  const sapSummary = useSharedPullRequestSummary(props.environmentId, sapCandidateReference, {
    restoreDetail: true,
  });
  const storage = defaultStorage() ?? undefined;
  const snapshotDetail =
    readPullRequestDetailSnapshot(storage, props.environmentId, lookupReference) ??
    (sapCandidateReference === null
      ? null
      : readPullRequestDetailSnapshot(storage, props.environmentId, sapCandidateReference)) ??
    (hasDistinctLegacyReference
      ? readPullRequestDetailSnapshot(storage, props.environmentId, normalizedReference)
      : null);
  const decision = resolvePullRequestRenderer({
    workspaceEnabled: true,
    reference: normalizedReference,
    listEntry: props.listEntry ?? null,
    revealUrl: props.revealUrl,
    sharedSummary: sharedSummary ?? sapSummary,
    snapshotDetail,
    repositoryIdentity,
  });
  const resolvedReference = resolveBoundaryPullRequestReference({
    reference: normalizedReference,
    isSap: decision.isSap,
    repositoryIdentity,
    supportsThreadPullRequests,
  });
  const scopeKey = `${props.environmentId}:${resolvedReference.projectId}:${resolvedReference.host ?? ""}:${normalizeRepository(resolvedReference.repository)}#${resolvedReference.number}`;
  const [fallbackScopeKey, setFallbackScopeKey] = useState<string | null>(null);

  if (decision.renderer !== "sap-workspace" || fallbackScopeKey === scopeKey) {
    return <UpstreamPanel {...props} />;
  }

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
  const WorkspaceRenderer = useRegisteredSapPrWorkspaceRenderer();
  if (!workspaceEnabled || WorkspaceRenderer === null) {
    return <UpstreamPanel {...props} />;
  }
  return (
    <EnabledPullRequestRendererBoundary
      {...props}
      UpstreamPanel={UpstreamPanel}
      WorkspaceRenderer={WorkspaceRenderer}
    />
  );
}
