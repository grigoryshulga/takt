import {
  SourceControlProviderError,
  type ChangeRequest,
  type SourceControlProviderAuth,
} from "@t3tools/contracts";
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

export interface SapSourceControlProviderOptions {
  readonly getBridge?: () => SapPullRequestBridge | null;
}

function toChangeRequest(
  pr: SapPullRequestRecord,
  allPrs: ReadonlyArray<SapPullRequestRecord>,
): ChangeRequest {
  const branches = resolveSapPrBranches(pr, allPrs);
  const headSha = pr.headCommitOid.trim();

  return {
    provider: SAP_PR_PROVIDER_KIND,
    number: pr.number,
    title: pr.title,
    url: sapPrCanonicalUrl(pr, SAP_PR_HOST),
    baseRefName: branches.baseBranch,
    headRefName: branches.headBranch,
    ...(headSha.length > 0 ? { headSha } : {}),
    state: mapSapPrStateToPullRequestState(pr.state),
    isDraft: pr.isDraft,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    updatedAt: DateTime.make(pr.updatedAt),
  };
}

const isSourceControlProviderError = Schema.is(SourceControlProviderError);

function mapSourceControlError(input: {
  readonly operation: string;
  readonly cwd: string;
  readonly repository?: string | undefined;
  readonly reference?: string | undefined;
  readonly cause: unknown;
}): SourceControlProviderError {
  if (isSourceControlProviderError(input.cause)) return input.cause;
  const detail =
    userFacingSourceControlDetail(input.cause) ?? `Ошибка SAP PR в операции ${input.operation}.`;

  return new SourceControlProviderError({
    provider: SAP_PR_PROVIDER_KIND,
    operation: input.operation,
    cwd: input.cwd,
    ...(input.repository !== undefined
      ? { repository: transportSafeSourceControlErrorValue(input.repository) }
      : {}),
    ...(input.reference !== undefined
      ? { reference: transportSafeSourceControlErrorValue(input.reference) }
      : {}),
    detail,
    cause: input.cause,
  });
}

function fallbackRepositoryFromRemote(remoteUrl?: string): string | undefined {
  const path = repositoryPathFromRemoteUrl(remoteUrl ?? null);
  if (path === null) return undefined;
  const normalized = path
    .trim()
    .replace(/^\/+|\/+$/gu, "")
    .toLowerCase();
  return normalized.startsWith(SAP_PR_REPOSITORY_PREFIX) ? normalized : undefined;
}

function parseReference(
  reference: string,
  fallbackRepository?: string,
): { readonly repository: string; readonly number: number } | null {
  const trimmed = reference.trim();
  const parsedUrl = parseSapPullRequestUrl(trimmed);
  if (parsedUrl !== null) {
    return { repository: parsedUrl.repository, number: parsedUrl.number };
  }
  const numberMatch = /^#?(\d+)$/u.exec(trimmed);
  if (numberMatch !== null) {
    const number = Number(numberMatch[1]);
    const repository = fallbackRepository ? normalizeSapPrRepository(fallbackRepository) : "";
    if (Number.isSafeInteger(number) && number > 0 && repository.length > 0) {
      return { repository, number };
    }
  }
  return null;
}

export function makeSapSourceControlProvider(
  options?: SapSourceControlProviderOptions,
): SourceControlProvider["Service"] {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;

  const requireBridge = (
    operation: string,
    cwd: string,
  ): Effect.Effect<SapPullRequestBridge, SourceControlProviderError> => {
    const bridge = getBridge();
    if (bridge === null) {
      return Effect.fail(
        new SourceControlProviderError({
          provider: SAP_PR_PROVIDER_KIND,
          operation,
          cwd,
          reason: "unauthenticated",
          detail: INSTALL_HINT,
        }),
      );
    }
    return Effect.succeed(bridge);
  };

  const unsupportedGitOperation = (
    operation: string,
    cwd: string,
    detail: string,
  ): Effect.Effect<never, SourceControlProviderError> =>
    Effect.fail(
      new SourceControlProviderError({
        provider: SAP_PR_PROVIDER_KIND,
        operation,
        cwd,
        reason: "invalid",
        detail,
      }),
    );

  const listChangeRequests: SourceControlProvider["Service"]["listChangeRequests"] = Effect.fn(
    "SapSourceControlProvider.listChangeRequests",
  )(function* (input) {
    const bridge = yield* requireBridge("listChangeRequests", input.cwd);
    const repository = normalizeSapPrRepository(input.repository ?? "");
    const list = yield* Effect.tryPromise({
      try: () =>
        bridge.listPrs({
          cwd: input.cwd,
          repository,
          state: "all",
        }),
      catch: (cause) =>
        mapSourceControlError({
          operation: "listChangeRequests",
          cwd: input.cwd,
          repository,
          cause,
        }),
    });

    const wantedBranch = sourceBranch({
      headSelector: input.headSelector,
      ...(input.source !== undefined ? { source: input.source } : {}),
    });

    const matches = list.items
      .filter((pr) => {
        const mappedState = mapSapPrStateToPullRequestState(pr.state);
        if (input.state !== "all" && mappedState !== input.state) return false;
        if (wantedBranch.length === 0) return true;
        const headBranch = sapPrHeadBranch(pr.number);
        return headBranch === wantedBranch || pr.branch === wantedBranch;
      })
      .map((pr) => toChangeRequest(pr, list.items));

    return input.limit !== undefined ? matches.slice(0, Math.max(0, input.limit)) : matches;
  });

  const getChangeRequest: SourceControlProvider["Service"]["getChangeRequest"] = Effect.fn(
    "SapSourceControlProvider.getChangeRequest",
  )(function* (input) {
    const bridge = yield* requireBridge("getChangeRequest", input.cwd);
    const parsed = parseReference(
      input.reference,
      fallbackRepositoryFromRemote(input.context?.remoteUrl),
    );
    if (parsed === null) {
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
          bridge.getPr({
            cwd: input.cwd,
            repository: parsed.repository,
            number: parsed.number,
          }),
          bridge.listPrs({
            cwd: input.cwd,
            repository: parsed.repository,
            state: "all",
          }),
        ]);
        return { pr: found, allPrs: list.items };
      },
      catch: (cause) =>
        mapSourceControlError({
          operation: "getChangeRequest",
          cwd: input.cwd,
          repository: parsed.repository,
          reference: input.reference,
          cause,
        }),
    });

    if (pr === null) {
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
  });

  const resolveLink: NonNullable<SourceControlProvider["Service"]["resolveLink"]> = (input) => {
    const parsed = parseSapPullRequestUrl(input.url);
    if (parsed === null) return undefined;

    return requireBridge("resolveLink", input.cwd).pipe(
      Effect.flatMap((bridge) =>
        Effect.tryPromise({
          try: () =>
            bridge.getPr({
              cwd: input.cwd,
              repository: parsed.repository,
              number: parsed.number,
            }),
          catch: (cause) =>
            mapSourceControlError({
              operation: "resolveLink",
              cwd: input.cwd,
              repository: parsed.repository,
              reference: input.url.toString(),
              cause,
            }),
        }),
      ),
      Effect.flatMap((pr) =>
        pr === null
          ? Effect.fail(
              new SourceControlProviderError({
                provider: SAP_PR_PROVIDER_KIND,
                operation: "resolveLink",
                cwd: input.cwd,
                repository: transportSafeSourceControlErrorValue(parsed.repository),
                reference: transportSafeSourceControlErrorValue(input.url.toString()),
                reason: "not-found",
                detail: `SAP PR #${parsed.number} не найден.`,
              }),
            )
          : Effect.succeed({
              title: pr.title,
              body: pr.body.trim().length > 0 ? pr.body : null,
            }),
      ),
      Effect.withSpan("SapSourceControlProvider.resolveLink"),
    );
  };

  return {
    kind: SAP_PR_PROVIDER_KIND,
    resolveLink,
    listChangeRequests,
    getChangeRequest,
    createChangeRequest: (input) =>
      unsupportedGitOperation(
        "createChangeRequest",
        input.cwd,
        "Создание SAP PR через Git CLI не поддерживается. Используйте рабочий процесс SAP ADE.",
      ),
    getRepositoryCloneUrls: (input) =>
      unsupportedGitOperation(
        "getRepositoryCloneUrls",
        input.cwd,
        "SAP PR не использует удалённые Git-репозитории для клонирования.",
      ),
    createRepository: (input) =>
      unsupportedGitOperation(
        "createRepository",
        input.cwd,
        "Создание удалённого Git-репозитория не поддерживается для SAP PR.",
      ),
    getDefaultBranch: () => Effect.succeed("DEV"),
    checkoutChangeRequest: (input) =>
      unsupportedGitOperation(
        "checkoutChangeRequest",
        input.cwd,
        "Checkout ветки через Git не поддерживается для SAP PR.",
      ),
  };
}

export function makeSapDiscovery(
  options?: SapSourceControlProviderOptions,
): SourceControlApiDiscoverySpec {
  const getBridge = options?.getBridge ?? getActiveSapPullRequestBridge;

  const probeAuth: Effect.Effect<SourceControlProviderAuth, never> = Effect.suspend(() => {
    const bridge = getBridge();
    if (bridge === null) {
      return Effect.succeed(
        providerAuth({
          status: "unauthenticated",
          host: SAP_PR_HOST,
          detail: "Профиль SAP не подключён.",
        }),
      );
    }

    if (bridge.getAuthStatus !== undefined) {
      const getAuthStatus = bridge.getAuthStatus;
      return Effect.tryPromise({
        try: () => getAuthStatus(),
        catch: (cause) => mapSourceControlError({ operation: "discovery.auth", cwd: "", cause }),
      }).pipe(
        Effect.map((status) =>
          providerAuth({
            status: status.authenticated ? "authenticated" : "unauthenticated",
            host: SAP_PR_HOST,
            ...(status.account ? { account: status.account } : {}),
            ...(status.detail ? { detail: status.detail } : {}),
          }),
        ),
        Effect.orElseSucceed(() =>
          providerAuth({
            status: "unknown",
            host: SAP_PR_HOST,
            detail: "Не удалось проверить статус подключения SAP.",
          }),
        ),
      );
    }

    return Effect.tryPromise({
      try: () => bridge.getViewer({ cwd: "" }),
      catch: (cause) => mapSourceControlError({ operation: "discovery.viewer", cwd: "", cause }),
    }).pipe(
      Effect.map((viewer) => {
        const account = viewer?.trim();
        return account && account.length > 0
          ? providerAuth({ status: "authenticated", host: SAP_PR_HOST, account })
          : providerAuth({
              status: "unauthenticated",
              host: SAP_PR_HOST,
              detail: "Профиль SAP не подключён.",
            });
      }),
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
