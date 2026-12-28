import {
  SourceControlProviderError,
  type ChangeRequest,
  type SourceControlProviderAuth,
} from "@t3tools/contracts/sourceControl";
import {
  providerAuth,
  type SourceControlApiDiscoverySpec,
} from "@t3tools/source-control-core/server/discovery";
import {
  repositoryPathFromRemoteUrl,
  sourceBranch,
  transportSafeSourceControlErrorValue,
  userFacingSourceControlDetail,
  type SourceControlProvider,
} from "@t3tools/source-control-core/server/SourceControlProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER_KIND,
  SAP_PR_REPOSITORY_PREFIX,
  definition,
  parseSapPullRequestUrl,
} from "../shared/definition.ts";
import {
  getActiveSapPullRequestBridge,
  normalizeSapPrRepository,
  type SapPullRequestBridge,
  type SapPullRequestRecord,
} from "./bridge.ts";
import {
  mapSapPrStateToPullRequestState,
  resolveSapPrBranches,
  sapPrCanonicalUrl,
  sapPrHeadBranch,
} from "./stack.ts";

const INSTALL_HINT = "Подключите профиль SAP в настройках SAP ADE.";
const isScError = Schema.is(SourceControlProviderError);

export interface SapSourceControlProviderOptions {
  readonly getBridge?: () => SapPullRequestBridge | null;
}

const toChangeRequest = (
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): ChangeRequest => {
  const b = resolveSapPrBranches(pr, allPrs);
  const headSha = pr.headCommitOid.trim();
  return {
    provider: SAP_PR_PROVIDER_KIND,
    number: pr.number,
    title: pr.title,
    url: sapPrCanonicalUrl(pr, SAP_PR_HOST),
    baseRefName: b.baseBranch,
    headRefName: b.headBranch,
    ...(headSha ? { headSha } : {}),
    state: mapSapPrStateToPullRequestState(pr.state),
    isDraft: pr.isDraft,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    updatedAt: DateTime.make(pr.updatedAt),
  };
};

const mapErr = (
  op: string,
  cwd: string,
  cause: unknown,
  repo?: string,
  ref?: string,
): SourceControlProviderError =>
  isScError(cause)
    ? cause
    : new SourceControlProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: op,
        cwd,
        ...(repo !== undefined ? { repository: transportSafeSourceControlErrorValue(repo) } : {}),
        ...(ref !== undefined ? { reference: transportSafeSourceControlErrorValue(ref) } : {}),
        detail: userFacingSourceControlDetail(cause) ?? `Ошибка SAP PR в операции ${op}.`,
        cause,
      });

function parseRef(reference: string, remoteUrl?: string) {
  const t = reference.trim();
  const parsed = parseSapPullRequestUrl(t);
  if (parsed) return { repository: parsed.repository, number: parsed.number };
  const m = /^#?(\d+)$/u.exec(t);
  if (!m) return null;
  const num = Number(m[1]);
  const rawPath = repositoryPathFromRemoteUrl(remoteUrl ?? null)
    ?.trim()
    .replace(/^\/+|\/+$/gu, "")
    .toLowerCase();
  const repo = rawPath?.startsWith(SAP_PR_REPOSITORY_PREFIX)
    ? normalizeSapPrRepository(rawPath)
    : "";
  return Number.isSafeInteger(num) && num > 0 && repo ? { repository: repo, number: num } : null;
}

export function makeSapSourceControlProvider(
  options?: SapSourceControlProviderOptions,
): SourceControlProvider["Service"] {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;
  const reqBridge = (
    op: string,
    cwd: string,
  ): Effect.Effect<SapPullRequestBridge, SourceControlProviderError> => {
    const b = getBridge();
    return b
      ? Effect.succeed(b)
      : Effect.fail(
          new SourceControlProviderError({
            provider: SAP_PR_PROVIDER_KIND,
            operation: op,
            cwd,
            reason: "unauthenticated",
            detail: INSTALL_HINT,
          }),
        );
  };
  const unsupported = (op: string, cwd: string, detail: string) =>
    Effect.fail(
      new SourceControlProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation: op,
        cwd,
        reason: "invalid",
        detail,
      }),
    );

  return {
    kind: SAP_PR_PROVIDER_KIND,
    getDefaultBranch: () => Effect.succeed("DEV"),
    createChangeRequest: (i) =>
      unsupported(
        "createChangeRequest",
        i.cwd,
        "Создание SAP PR через Git CLI не поддерживается. Используйте рабочий процесс SAP ADE.",
      ),
    getRepositoryCloneUrls: (i) =>
      unsupported(
        "getRepositoryCloneUrls",
        i.cwd,
        "SAP PR не использует удалённые Git-репозитории для клонирования.",
      ),
    createRepository: (i) =>
      unsupported(
        "createRepository",
        i.cwd,
        "Создание удалённого Git-репозитория не поддерживается для SAP PR.",
      ),
    checkoutChangeRequest: (i) =>
      unsupported(
        "checkoutChangeRequest",
        i.cwd,
        "Checkout ветки через Git не поддерживается для SAP PR.",
      ),

    listChangeRequests: Effect.fn("SapSourceControlProvider.listChangeRequests")(function* (input) {
      const bridge = yield* reqBridge("listChangeRequests", input.cwd);
      const repo = normalizeSapPrRepository(input.repository ?? "");
      const list = yield* Effect.tryPromise({
        try: () => bridge.listPrs({ cwd: input.cwd, repository: repo, state: "all" }),
        catch: (c) => mapErr("listChangeRequests", input.cwd, c, repo),
      });
      const wanted = sourceBranch({
        headSelector: input.headSelector,
        ...(input.source !== undefined ? { source: input.source } : {}),
      });
      const matches = list.items
        .filter(
          (pr) =>
            (input.state === "all" || mapSapPrStateToPullRequestState(pr.state) === input.state) &&
            (!wanted || sapPrHeadBranch(pr.number) === wanted || pr.branch === wanted),
        )
        .map((pr) => toChangeRequest(pr, list.items));
      return input.limit !== undefined ? matches.slice(0, Math.max(0, input.limit)) : matches;
    }),

    getChangeRequest: Effect.fn("SapSourceControlProvider.getChangeRequest")(function* (input) {
      const bridge = yield* reqBridge("getChangeRequest", input.cwd);
      const parsed = parseRef(input.reference, input.context?.remoteUrl);
      if (!parsed) {
        return yield* new SourceControlProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "getChangeRequest",
          cwd: input.cwd,
          reference: transportSafeSourceControlErrorValue(input.reference),
          reason: "invalid",
          detail: "Некорректная ссылка на SAP PR.",
        });
      }
      const { pr, allPrs } = yield* Effect.tryPromise({
        try: async () => {
          const [found, list] = await Promise.all([
            bridge.getPr({ cwd: input.cwd, repository: parsed.repository, number: parsed.number }),
            bridge.listPrs({ cwd: input.cwd, repository: parsed.repository, state: "all" }),
          ]);
          return { pr: found, allPrs: list.items };
        },
        catch: (c) => mapErr("getChangeRequest", input.cwd, c, parsed.repository, input.reference),
      });
      if (!pr) {
        return yield* new SourceControlProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation: "getChangeRequest",
          cwd: input.cwd,
          repository: transportSafeSourceControlErrorValue(parsed.repository),
          reference: transportSafeSourceControlErrorValue(input.reference),
          reason: "not-found",
          detail: `SAP PR #${parsed.number} не найден.`,
        });
      }
      return toChangeRequest(pr, allPrs);
    }),

    resolveLink: (input) => {
      const parsed = parseSapPullRequestUrl(input.url);
      if (!parsed) return undefined;
      return reqBridge("resolveLink", input.cwd).pipe(
        Effect.flatMap((bridge) =>
          Effect.tryPromise({
            try: () =>
              bridge.getPr({
                cwd: input.cwd,
                repository: parsed.repository,
                number: parsed.number,
              }),
            catch: (c) =>
              mapErr("resolveLink", input.cwd, c, parsed.repository, input.url.toString()),
          }),
        ),
        Effect.flatMap((pr) =>
          pr
            ? Effect.succeed({ title: pr.title, body: pr.body.trim() || null })
            : Effect.fail(
                new SourceControlProviderError({
                  provider: SAP_PR_PROVIDER_KIND,
                  operation: "resolveLink",
                  cwd: input.cwd,
                  repository: transportSafeSourceControlErrorValue(parsed.repository),
                  reference: transportSafeSourceControlErrorValue(input.url.toString()),
                  reason: "not-found",
                  detail: `SAP PR #${parsed.number} не найден.`,
                }),
              ),
        ),
        Effect.withSpan("SapSourceControlProvider.resolveLink"),
      );
    },
  };
}

export function makeSapDiscovery(
  options?: SapSourceControlProviderOptions,
): SourceControlApiDiscoverySpec {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;
  const probeAuth: Effect.Effect<SourceControlProviderAuth, never> = Effect.suspend(() => {
    const bridge = getBridge();
    if (!bridge) {
      return Effect.succeed(
        providerAuth({
          status: "unauthenticated",
          host: SAP_PR_HOST,
          detail: "Профиль SAP не подключён.",
        }),
      );
    }
    const call = bridge.getAuthStatus
      ? Effect.tryPromise({
          try: () => bridge.getAuthStatus!(),
          catch: (c) => mapErr("discovery.auth", "", c),
        }).pipe(
          Effect.map((s) =>
            providerAuth({
              status: s.authenticated ? "authenticated" : "unauthenticated",
              host: SAP_PR_HOST,
              ...(s.account ? { account: s.account } : {}),
              ...(s.detail ? { detail: s.detail } : {}),
            }),
          ),
        )
      : Effect.tryPromise({
          try: () => bridge.getViewer({ cwd: "" }),
          catch: (c) => mapErr("discovery.viewer", "", c),
        }).pipe(
          Effect.map((v) =>
            v?.trim()
              ? providerAuth({ status: "authenticated", host: SAP_PR_HOST, account: v.trim() })
              : providerAuth({
                  status: "unauthenticated",
                  host: SAP_PR_HOST,
                  detail: "Профиль SAP не подключён.",
                }),
          ),
        );
    return call.pipe(
      Effect.orElseSucceed(() =>
        providerAuth({
          status: "unknown",
          host: SAP_PR_HOST,
          detail: "Не удалось проверить статус подключения SAP.",
        }),
      ),
    );
  }).pipe(Effect.withSpan("SapSourceControlProvider.discovery"));

  return {
    type: "api",
    kind: SAP_PR_PROVIDER_KIND,
    label: definition.label,
    installHint: INSTALL_HINT,
    probeAuth,
  };
}
