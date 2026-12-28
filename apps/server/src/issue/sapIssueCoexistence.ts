import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  issueTrackerBindingScopes,
  type IssueTrackerProjectBinding,
} from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import {
  SAP_TRANSPORT_TRACKER_HOST,
  SAP_TRANSPORT_TRACKER_KIND,
  appendSapTransportProjectBindings,
  getActiveSapTransportTrackerBridge,
  parseSapTransportKey,
  sapTransportIssueUrl,
  type ProjectTrackerBindingLike,
} from "@t3tools/issue-tracker-sap-transport/server/bridge";
import { parseUrl } from "@t3tools/shared/url";
import {
  isStandaloneIssueTracker,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import type { IssueService } from "./IssueService.ts";
import * as IssueTrackerRegistry from "./IssueTrackerRegistry.ts";

export { appendSapTransportProjectBindings };

const JIRA_KIND = IssueTrackerKind.make("jira");
const PREFIXED_RE = /^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/i;
const STANDALONE_SCOPE_RE = /^[A-Z][A-Z0-9_]*$/i;
const GIT_HOST_KEY_RE = /^#?[1-9][0-9]*$/;
const SAP_URL_RE = /^sap:\/\/transport\//iu;

export type ClassifiedIssueKey =
  | { readonly kind: "sap-transport"; readonly key: string }
  | { readonly kind: "prefixed-standalone"; readonly prefix: string }
  | { readonly kind: "git-host" }
  | { readonly kind: "other" };

export function classifyIssueKey(raw: string): ClassifiedIssueKey {
  const trkorr = parseSapTransportKey(raw);
  if (trkorr !== null) return { kind: "sap-transport", key: trkorr };
  const t = raw.trim();
  const m = PREFIXED_RE.exec(t);
  if (m) return { kind: "prefixed-standalone", prefix: m[1]!.toUpperCase() };
  return GIT_HOST_KEY_RE.test(t) ? { kind: "git-host" } : { kind: "other" };
}

const preferJira = <T extends { readonly tracker: IssueTrackerKind }>(items: ReadonlyArray<T>) =>
  [...items].sort((a, b) => (a.tracker === JIRA_KIND ? 0 : 1) - (b.tracker === JIRA_KIND ? 0 : 1));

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
  const repoIds = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;

  const readErr = (detail: string) => (cause: unknown) =>
    new IssueOperationError({ operation: "listProjects", detail, cause });
  const readShell = (id: ProjectId) =>
    projects.getShell(id).pipe(Effect.mapError(readErr("The project list could not be read.")));
  const listShells = () =>
    projects.listShells().pipe(Effect.mapError(readErr("The project list could not be read.")));
  const readBindings = (id?: ProjectId) =>
    bindings
      .list(id)
      .pipe(Effect.mapError(readErr("The project's issue tracker binding could not be read.")));

  const sapScopeForProject = Effect.fn("IssueService.sapCoexistence.sapScopeForProject")(function* (
    p: OrchestrationProjectShell,
  ) {
    if ((yield* registry.get(SAP_TRANSPORT_TRACKER_KIND)) === null) return null;
    const explicit = (yield* readBindings(p.id)).get(p.id);
    if (explicit?.tracker === SAP_TRANSPORT_TRACKER_KIND) return explicit.scope;
    return (
      (yield* appendSapTransportProjectBindings<ProjectTrackerBindingLike>(p, []))[0]?.scope ?? null
    );
  });

  const gitHostScopeForProject = Effect.fn("IssueService.sapCoexistence.gitHostScopeForProject")(
    function* (p: OrchestrationProjectShell) {
      const id =
        p.repositoryIdentity != null
          ? p.repositoryIdentity
          : yield* repoIds.resolve(p.workspaceRoot).pipe(Effect.orElseSucceed(() => null));
      for (const c of sourceControlDefinitions.issueBindings(id)) {
        const tracker = IssueTrackerKind.make(c.tracker);
        if (tracker === SAP_TRANSPORT_TRACKER_KIND) continue;
        const api = yield* registry.get(tracker);
        if (api && !isStandaloneIssueTracker(api)) {
          return { projectId: p.id, tracker, host: c.host, scope: c.scope };
        }
      }
      return null;
    },
  );

  const defaultStandaloneBindings = Effect.fn(
    "IssueService.sapCoexistence.defaultStandaloneBindings",
  )(function* () {
    const out: Array<{
      readonly binding: IssueTrackerProjectBinding;
      readonly tracker: IssueTrackerKind;
      readonly api: StandaloneIssueTrackerApi;
    }> = [];
    for (const b of (yield* readBindings()).values()) {
      if (b.tracker === SAP_TRANSPORT_TRACKER_KIND || (b.accountId ?? null) !== null) continue;
      const api = yield* registry.get(b.tracker);
      if (api && isStandaloneIssueTracker(api)) out.push({ binding: b, tracker: b.tracker, api });
    }
    return preferJira(out);
  });

  const connectedStandalone = Effect.fn("IssueService.sapCoexistence.connectedStandalone")(
    function* (p: OrchestrationProjectShell, hostFilter?: string) {
      const h = hostFilter?.trim().toLowerCase();
      const apis = (yield* registry.standalone)
        .filter(
          (a) =>
            a.kind !== SAP_TRANSPORT_TRACKER_KIND && (!h || a.standalone.host.toLowerCase() === h),
        )
        .map((api) => ({ tracker: api.kind, api }));
      for (const c of preferJira(apis)) {
        const v = yield* c.api
          .getViewer({ cwd: p.workspaceRoot, host: c.api.standalone.host })
          .pipe(Effect.provideService(IssueTrackerAccount, null), Effect.result);
        if (v._tag === "Success") return { ...c, viewer: v.success };
      }
      return null;
    },
  );

  const standaloneForPrefix = Effect.fn("IssueService.sapCoexistence.standaloneForPrefix")(
    function* (p: OrchestrationProjectShell, prefix: string) {
      const ordered = yield* defaultStandaloneBindings();
      const chosen =
        ordered.find((c) =>
          issueTrackerBindingScopes(c.binding).some(
            (s) => s.toLowerCase() === prefix.toLowerCase(),
          ),
        ) ?? ordered[0];
      if (chosen)
        return {
          projectId: p.id,
          tracker: chosen.tracker,
          host: chosen.api.standalone.host,
          scope: prefix,
        };
      const conn = yield* connectedStandalone(p);
      return conn
        ? { projectId: p.id, tracker: conn.tracker, host: conn.api.standalone.host, scope: prefix }
        : null;
    },
  );

  const projectScope: IssueService["Service"]["projectScope"] = Effect.fnUntraced(
    function* (projectId, select) {
      if (select?.scope !== undefined) {
        const del = yield* base.projectScope(projectId, select).pipe(Effect.result);
        if (del._tag === "Success") return del.success;
        const req = select.scope.trim();
        const own = (yield* readBindings(projectId)).get(projectId);
        const ownApi =
          own && own.tracker !== SAP_TRANSPORT_TRACKER_KIND
            ? yield* registry.get(own.tracker)
            : null;
        if (!(ownApi && isStandaloneIssueTracker(ownApi)) && STANDALONE_SCOPE_RE.test(req)) {
          const proj = yield* readShell(projectId);
          const resolved = Option.isSome(proj)
            ? yield* standaloneForPrefix(proj.value, req.toUpperCase())
            : null;
          if (resolved) return resolved;
        }
        return yield* del.failure;
      }
      if (select?.key === undefined) {
        const del = yield* base.projectScope(projectId, select).pipe(Effect.result);
        if (del._tag === "Success") return del.success;
        if (
          del.failure._tag === "IssueUnavailableError" &&
          del.failure.reason === "tracker-unsupported"
        ) {
          const proj = yield* readShell(projectId);
          if (Option.isSome(proj)) {
            const first = (yield* defaultStandaloneBindings())[0];
            if (first)
              return {
                projectId,
                tracker: first.tracker,
                host: first.api.standalone.host,
                scope: first.binding.scope,
              };
            const conn = yield* connectedStandalone(proj.value);
            if (conn) {
              return yield* new IssueOperationError({
                operation: "scope",
                reason: "not-found",
                detail: `${conn.api.standalone.displayName} is connected, but no project scope is bound. Pass scope (for example, LT) or bind a project in Settings.`,
              });
            }
          }
        }
        return yield* del.failure;
      }

      const classified = classifyIssueKey(select.key);
      if (classified.kind === "sap-transport") {
        const proj = yield* readShell(projectId);
        const scope = Option.isSome(proj) ? yield* sapScopeForProject(proj.value) : null;
        return scope
          ? {
              projectId,
              tracker: SAP_TRANSPORT_TRACKER_KIND,
              host: SAP_TRANSPORT_TRACKER_HOST,
              scope,
            }
          : yield* base.projectScope(projectId, select);
      }
      if (classified.kind === "git-host") {
        const proj = yield* readShell(projectId);
        const gh = Option.isSome(proj) ? yield* gitHostScopeForProject(proj.value) : null;
        if (gh) return gh;
        const fb = yield* base.projectScope(projectId, select).pipe(Effect.result);
        if (fb._tag === "Success" && fb.success.tracker !== SAP_TRANSPORT_TRACKER_KIND)
          return fb.success;
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `No git-host issue tracker is configured for project ${projectId} to resolve ${select.key.trim()}.`,
        });
      }
      if (classified.kind === "prefixed-standalone") {
        const own = (yield* readBindings(projectId)).get(projectId);
        if (own && own.tracker !== SAP_TRANSPORT_TRACKER_KIND) {
          const api = yield* registry.get(own.tracker);
          if (api && isStandaloneIssueTracker(api)) {
            const del = yield* base.projectScope(projectId, select);
            return del.tracker === SAP_TRANSPORT_TRACKER_KIND
              ? {
                  projectId,
                  tracker: own.tracker,
                  host: api.standalone.host,
                  scope: classified.prefix,
                }
              : del;
          }
        }
        const proj = yield* readShell(projectId);
        if (Option.isNone(proj))
          return yield* new IssueUnavailableError({ reason: "tracker-unsupported" });
        const resolved = yield* standaloneForPrefix(proj.value, classified.prefix);
        if (resolved) return resolved;
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `No connected Jira or Linear tracker is available to resolve ${select.key.trim()}.`,
        });
      }
      const fb = yield* base.projectScope(projectId, select);
      if (fb.tracker === SAP_TRANSPORT_TRACKER_KIND) {
        return yield* new IssueOperationError({
          operation: "scope",
          reason: "not-found",
          detail: `Key ${select.key.trim()} is not a valid SAP transport request number.`,
        });
      }
      return fb;
    },
  );

  const resolveUrl: IssueService["Service"]["resolveUrl"] = Effect.fnUntraced(
    function* (url, preferredProjectId) {
      if (SAP_URL_RE.test(url.trim())) {
        const trkorr = parseSapTransportKey(url);
        if (!trkorr) {
          return yield* new IssueOperationError({
            operation: "resolveUrl",
            reason: "not-found",
            detail: "This is not a recognised SAP transport URL.",
          });
        }
        let scope: string | null = null;
        if (preferredProjectId) {
          const pref = yield* readShell(preferredProjectId);
          if (Option.isSome(pref)) scope = yield* sapScopeForProject(pref.value);
        }
        if (!scope) {
          for (const s of yield* listShells()) {
            if (s.id !== preferredProjectId && (scope = yield* sapScopeForProject(s))) break;
          }
        }
        if (!scope) {
          const bridge = getActiveSapTransportTrackerBridge();
          if (bridge) {
            const bs = yield* Effect.promise(() =>
              bridge.getScopes().catch(() => ({ configured: false, scopes: [] })),
            );
            if (bs.configured) scope = bs.scopes[0]?.scope ?? null;
          }
        }
        if (!scope) {
          return yield* new IssueOperationError({
            operation: "resolveUrl",
            reason: "not-found",
            detail: `No SAP transport scope is configured to resolve ${trkorr}.`,
          });
        }
        return yield* base.resolveUrl(sapTransportIssueUrl(scope, trkorr), preferredProjectId);
      }

      const baseRes = yield* base.resolveUrl(url, preferredProjectId).pipe(Effect.result);
      if (baseRes._tag === "Failure") {
        const err = baseRes.failure;
        const parsedUrl =
          preferredProjectId &&
          !(err._tag === "IssueOperationError" && err.reason === "rate-limited")
            ? parseUrl(url)
            : null;
        const prefProj =
          parsedUrl && preferredProjectId ? yield* readShell(preferredProjectId) : Option.none();
        if (parsedUrl && Option.isSome(prefProj)) {
          const prefB = (yield* readBindings()).get(preferredProjectId!);
          for (const c of preferJira(
            (yield* registry.standalone)
              .filter((a) => a.kind !== SAP_TRANSPORT_TRACKER_KIND)
              .map((api) => ({ tracker: api.kind, api })),
          )) {
            const link = c.api.parseIssueUrl(parsedUrl);
            if (!link || (prefB?.tracker === c.tracker && (prefB.accountId ?? null) !== null))
              continue;
            const host = c.api.standalone.host;
            const v = yield* c.api
              .getViewer({ cwd: prefProj.value.workspaceRoot, host })
              .pipe(Effect.provideService(IssueTrackerAccount, null), Effect.result);
            if (v._tag !== "Success") continue;
            const read = yield* c.api
              .getIssue({
                cwd: prefProj.value.workspaceRoot,
                host,
                scope: link.scope,
                key: link.key,
              })
              .pipe(Effect.provideService(IssueTrackerAccount, null), Effect.result);
            if (read._tag !== "Success") continue;
            const canonUrl = parseUrl(read.success.url);
            const canon = canonUrl ? c.api.parseIssueUrl(canonUrl) : null;
            if (!canon || canon.workspace.toLowerCase() !== link.workspace.toLowerCase()) continue;
            const writable =
              prefB?.tracker !== c.tracker ||
              issueTrackerBindingScopes(prefB).some(
                (s) => s.toLowerCase() === link.scope.toLowerCase(),
              );
            return {
              projectId: prefProj.value.id,
              tracker: c.tracker,
              host,
              scope: link.scope,
              key: link.key,
              writable,
              issue: {
                ...read.success,
                tracker: c.tracker,
                host,
                scope: link.scope,
                projectId: prefProj.value.id,
                projectTitle: prefProj.value.title,
                writable,
                capabilities: c.api.capabilities,
              },
            };
          }
        }
        return yield* err;
      }

      const res = baseRes.success;
      if (
        !preferredProjectId ||
        res.projectId === preferredProjectId ||
        res.tracker === SAP_TRANSPORT_TRACKER_KIND
      )
        return res;
      const api = yield* registry.get(res.tracker);
      const prefProj =
        api && isStandaloneIssueTracker(api) ? yield* readShell(preferredProjectId) : Option.none();
      if (Option.isNone(prefProj)) return res;
      const allB = yield* readBindings();
      if (
        allB.get(preferredProjectId)?.tracker === res.tracker ||
        (allB.get(res.projectId)?.accountId ?? null) !== null
      )
        return res;
      return {
        ...res,
        projectId: prefProj.value.id,
        writable: true,
        ...(res.issue
          ? {
              issue: {
                ...res.issue,
                projectId: prefProj.value.id,
                projectTitle: prefProj.value.title,
                writable: true,
              },
            }
          : {}),
      };
    },
  );

  return { ...base, projectScope, resolveUrl };
});
