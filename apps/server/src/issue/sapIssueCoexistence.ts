import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  issueTrackerBindingScopes,
  type IssueTrackerProjectBinding,
  type OrchestrationProjectShell,
  type ProjectId,
} from "@t3tools/contracts";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  appendSapTransportProjectBindings,
  getActiveSapTransportTrackerBridge,
  parseSapTransportKey,
  sapTransportIssueUrl,
  type ProjectTrackerBindingLike,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import {
  isStandaloneIssueTracker,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import type { IssueService } from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

export { appendSapTransportProjectBindings };

const JIRA_KIND = IssueTrackerKind.make("jira");
const PREFIXED_STANDALONE_KEY_RE = /^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/i;
const GIT_HOST_KEY_RE = /^#?[1-9][0-9]*$/;
const SAP_TRANSPORT_URL_SCHEME_RE = /^sap:\/\/transport\//iu;

export type ClassifiedIssueKey =
  | { readonly kind: "sap-transport"; readonly key: string }
  | { readonly kind: "prefixed-standalone"; readonly prefix: string }
  | { readonly kind: "git-host" }
  | { readonly kind: "other" };

export function classifyIssueKey(raw: string): ClassifiedIssueKey {
  const trkorr = parseSapTransportKey(raw);
  if (trkorr !== null) {
    return { kind: "sap-transport", key: trkorr };
  }
  const trimmed = raw.trim();
  const prefixed = PREFIXED_STANDALONE_KEY_RE.exec(trimmed);
  if (prefixed !== null) {
    return { kind: "prefixed-standalone", prefix: prefixed[1]!.toUpperCase() };
  }
  if (GIT_HOST_KEY_RE.test(trimmed)) {
    return { kind: "git-host" };
  }
  return { kind: "other" };
}

function preferJiraOrder<T extends { readonly tracker: IssueTrackerKind }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<T> {
  return [...items].sort((left, right) => {
    const leftRank = left.tracker === JIRA_KIND ? 0 : 1;
    const rightRank = right.tracker === JIRA_KIND ? 0 : 1;
    return leftRank - rightRank;
  });
}

export const wrapIssueService = Effect.fnUntraced(function* (
  base: IssueService["Service"],
): Effect.fn.Return<
  IssueService["Service"],
  never,
  | IssueTrackerRegistry.IssueTrackerRegistry
  | ProjectService.ProjectService
  | RepositoryIdentityResolver.RepositoryIdentityResolver
  | IssueTrackerBindings.IssueTrackerBindingsRepository
> {
  const registry = yield* IssueTrackerRegistry.IssueTrackerRegistry;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;

  const readProjectShell = (projectId: ProjectId) =>
    projects.getShell(projectId).pipe(
      Effect.mapError(
        (cause) =>
          new IssueOperationError({
            operation: "listProjects",
            detail: "The project list could not be read.",
            cause,
          }),
      ),
    );

  const listProjectShells = () =>
    projects.listShells().pipe(
      Effect.mapError(
        (cause) =>
          new IssueOperationError({
            operation: "listProjects",
            detail: "The project list could not be read.",
            cause,
          }),
      ),
    );

  const readBindings = (projectId?: ProjectId) =>
    bindings.list(projectId).pipe(
      Effect.mapError(
        (cause) =>
          new IssueOperationError({
            operation: "listProjects",
            detail: "The project's issue tracker binding could not be read.",
            cause,
          }),
      ),
    );

  const resolveSapTransportScopeForProject = Effect.fn(
    "IssueService.sapCoexistence.resolveSapTransportScopeForProject",
  )(function* (project: OrchestrationProjectShell) {
    const api = yield* registry.get(SAP_TRANSPORT_TRACKER_KIND);
    if (api === null) return null;
    const bound = yield* readBindings(project.id);
    const explicit = bound.get(project.id);
    if (explicit?.tracker === SAP_TRANSPORT_TRACKER_KIND) {
      return explicit.scope;
    }
    const appended = yield* appendSapTransportProjectBindings<ProjectTrackerBindingLike>(
      project,
      [],
    );
    return appended[0]?.scope ?? null;
  });

  const resolveGitHostScopeForProject = Effect.fn(
    "IssueService.sapCoexistence.resolveGitHostScopeForProject",
  )(function* (project: OrchestrationProjectShell) {
    const identity =
      project.repositoryIdentity != null
        ? project.repositoryIdentity
        : yield* repositoryIdentities
            .resolve(project.workspaceRoot)
            .pipe(Effect.orElseSucceed(() => null));
    const candidates = sourceControlDefinitions.issueBindings(identity);
    for (const candidate of candidates) {
      const tracker = IssueTrackerKind.make(candidate.tracker);
      if (tracker === SAP_TRANSPORT_TRACKER_KIND) continue;
      const api = yield* registry.get(tracker);
      if (api !== null && !isStandaloneIssueTracker(api)) {
        return {
          projectId: project.id,
          tracker,
          host: candidate.host,
          scope: candidate.scope,
        };
      }
    }
    return null;
  });

  const resolveStandaloneTrackerForPrefix = Effect.fn(
    "IssueService.sapCoexistence.resolveStandaloneTrackerForPrefix",
  )(function* (project: OrchestrationProjectShell, prefix: string) {
    const allBindings = yield* readBindings();
    const defaultCandidates: Array<{
      readonly binding: IssueTrackerProjectBinding;
      readonly tracker: IssueTrackerKind;
      readonly api: StandaloneIssueTrackerApi;
    }> = [];
    for (const binding of allBindings.values()) {
      if (binding.tracker === SAP_TRANSPORT_TRACKER_KIND) continue;
      if ((binding.accountId ?? null) !== null) continue;
      const api = yield* registry.get(binding.tracker);
      if (api === null || !isStandaloneIssueTracker(api)) continue;
      defaultCandidates.push({ binding, tracker: binding.tracker, api });
    }

    const orderedBindings = preferJiraOrder(defaultCandidates);
    const exactScopeMatch = orderedBindings.find((candidate) =>
      issueTrackerBindingScopes(candidate.binding).some(
        (scope) => scope.toLowerCase() === prefix.toLowerCase(),
      ),
    );
    const chosenBinding = exactScopeMatch ?? orderedBindings[0];
    if (chosenBinding !== undefined) {
      return {
        projectId: project.id,
        tracker: chosenBinding.tracker,
        host: chosenBinding.api.standalone.host,
        scope: prefix,
      };
    }

    const standaloneApis = (yield* registry.standalone)
      .filter((api) => api.kind !== SAP_TRANSPORT_TRACKER_KIND)
      .map((api) => ({ tracker: api.kind, api }));
    for (const candidate of preferJiraOrder(standaloneApis)) {
      const viewer = yield* candidate.api
        .getViewer({ cwd: project.workspaceRoot, host: candidate.api.standalone.host })
        .pipe(Effect.result);
      if (viewer._tag === "Success") {
        return {
          projectId: project.id,
          tracker: candidate.tracker,
          host: candidate.api.standalone.host,
          scope: prefix,
        };
      }
    }

    return null;
  });

  const projectScope: IssueService["Service"]["projectScope"] = Effect.fnUntraced(
    function* (projectId, select) {
      if (select?.scope !== undefined || select?.key === undefined) {
        return yield* base.projectScope(projectId, select);
      }

      const classified = classifyIssueKey(select.key);

      if (classified.kind === "sap-transport") {
        const project = yield* readProjectShell(projectId);
        if (Option.isSome(project)) {
          const sapScope = yield* resolveSapTransportScopeForProject(project.value);
          if (sapScope !== null) {
            return {
              projectId,
              tracker: SAP_TRANSPORT_TRACKER_KIND,
              host: SAP_TRANSPORT_TRACKER_HOST,
              scope: sapScope,
            };
          }
        }
        return yield* base.projectScope(projectId, select);
      }

      if (classified.kind === "git-host") {
        const project = yield* readProjectShell(projectId);
        if (Option.isSome(project)) {
          const gitHost = yield* resolveGitHostScopeForProject(project.value);
          if (gitHost !== null) {
            return gitHost;
          }
        }
        const fallback = yield* base.projectScope(projectId, select).pipe(Effect.result);
        if (
          fallback._tag === "Success" &&
          fallback.success.tracker !== SAP_TRANSPORT_TRACKER_KIND
        ) {
          return fallback.success;
        }
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `No git-host issue tracker is configured for project ${projectId} to resolve ${select.key.trim()}.`,
        });
      }

      if (classified.kind === "prefixed-standalone") {
        const ownBindings = yield* readBindings(projectId);
        const ownBinding = ownBindings.get(projectId);
        if (ownBinding !== undefined && ownBinding.tracker !== SAP_TRANSPORT_TRACKER_KIND) {
          const ownApi = yield* registry.get(ownBinding.tracker);
          if (ownApi !== null && isStandaloneIssueTracker(ownApi)) {
            const delegated = yield* base.projectScope(projectId, select);
            if (delegated.tracker === SAP_TRANSPORT_TRACKER_KIND) {
              return {
                projectId,
                tracker: ownBinding.tracker,
                host: ownApi.standalone.host,
                scope: classified.prefix,
              };
            }
            return delegated;
          }
        }

        const project = yield* readProjectShell(projectId);
        if (Option.isNone(project)) {
          return yield* new IssueUnavailableError({ reason: "tracker-unsupported" });
        }
        const resolved = yield* resolveStandaloneTrackerForPrefix(project.value, classified.prefix);
        if (resolved !== null) {
          return resolved;
        }
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `No connected Jira or Linear tracker is available to resolve ${select.key.trim()}.`,
        });
      }

      const fallback = yield* base.projectScope(projectId, select);
      if (fallback.tracker === SAP_TRANSPORT_TRACKER_KIND) {
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `Key ${select.key.trim()} is not a valid SAP transport request number.`,
        });
      }
      return fallback;
    },
  );

  const resolveSapTransportScopeForUrl = Effect.fn(
    "IssueService.sapCoexistence.resolveSapTransportScopeForUrl",
  )(function* (preferredProjectId?: ProjectId) {
    if (preferredProjectId !== undefined) {
      const preferred = yield* readProjectShell(preferredProjectId);
      if (Option.isSome(preferred)) {
        const scope = yield* resolveSapTransportScopeForProject(preferred.value);
        if (scope !== null) return scope;
      }
    }

    const shells = yield* listProjectShells();
    for (const shell of shells) {
      if (shell.id === preferredProjectId) continue;
      const scope = yield* resolveSapTransportScopeForProject(shell);
      if (scope !== null) return scope;
    }

    const bridge = getActiveSapTransportTrackerBridge();
    if (bridge === null) return null;
    const bridgeScopes = yield* Effect.promise(() =>
      bridge.getScopes().catch(() => ({ configured: false, scopes: [] })),
    );
    if (!bridgeScopes.configured) return null;
    return bridgeScopes.scopes[0]?.scope ?? null;
  });

  const resolveUrl: IssueService["Service"]["resolveUrl"] = Effect.fnUntraced(
    function* (url, preferredProjectId) {
      if (SAP_TRANSPORT_URL_SCHEME_RE.test(url.trim())) {
        const trkorr = parseSapTransportKey(url);
        if (trkorr === null) {
          return yield* new IssueOperationError({
            operation: "resolveUrl",
            reason: "not-found",
            detail: "This is not a recognised SAP transport URL.",
          });
        }
        const scope = yield* resolveSapTransportScopeForUrl(preferredProjectId);
        if (scope === null) {
          return yield* new IssueOperationError({
            operation: "resolveUrl",
            reason: "not-found",
            detail: `No SAP transport scope is configured to resolve ${trkorr}.`,
          });
        }
        return yield* base.resolveUrl(sapTransportIssueUrl(scope, trkorr), preferredProjectId);
      }

      const resolved = yield* base.resolveUrl(url, preferredProjectId);
      if (
        preferredProjectId === undefined ||
        resolved.projectId === preferredProjectId ||
        resolved.tracker === SAP_TRANSPORT_TRACKER_KIND
      ) {
        return resolved;
      }

      const api = yield* registry.get(resolved.tracker);
      if (api === null || !isStandaloneIssueTracker(api)) {
        return resolved;
      }

      const preferredProject = yield* readProjectShell(preferredProjectId);
      if (Option.isNone(preferredProject)) {
        return resolved;
      }

      const allBindings = yield* readBindings();
      const preferredBinding = allBindings.get(preferredProjectId);
      if (preferredBinding?.tracker === resolved.tracker) {
        return resolved;
      }
      const lenderBinding = allBindings.get(resolved.projectId);
      if ((lenderBinding?.accountId ?? null) !== null) {
        return resolved;
      }

      return {
        ...resolved,
        projectId: preferredProject.value.id,
        writable: true,
        ...(resolved.issue === undefined
          ? {}
          : {
              issue: {
                ...resolved.issue,
                projectId: preferredProject.value.id,
                projectTitle: preferredProject.value.title,
                writable: true,
              },
            }),
      };
    },
  );

  return {
    ...base,
    projectScope,
    resolveUrl,
  };
});
