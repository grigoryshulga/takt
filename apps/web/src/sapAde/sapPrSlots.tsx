/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import type { EnvironmentPullRequestEntry } from "@t3tools/client-runtime/pull-request-list-merge";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDetail, PullRequestRef } from "@t3tools/contracts/pullRequest";
import { normalizeSapEnvironment } from "@sap-ade/ui/models";
import { SapPrRowProgressPill, deriveRecoveryPresentation } from "@sap-ade/ui/pr";
import type { SapPullRequest } from "@sap-ade/ui/rpc-types";
import { selectActiveJobForPr, selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";
import { SapTargetBadge, useAsyncAction } from "@sap-ade/ui/ui";
import { AlertTriangleIcon, CheckIcon, LayersIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import type { ThreadPr } from "../components/ThreadStatusIndicators";
import { ThreadDetailsControl } from "../components/chat/ThreadDetailsControl";
import { preloadPullRequestDetailPanel } from "../components/chat/rightPanelSurfacePreload";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import { isSapPrHost, isSapPrProvider, isSapPrUrl, SAP_PR_HOST } from "./prRendererBoundary";

const loadSapPrActions = () => import("./sapPrActions");

function resolveCanonicalSapEnv(raw: string | null | undefined): "DEV" | "TEST" | "PRD" {
  const normalized = normalizeSapEnvironment(raw ?? "DEV");
  if (normalized === "TEST" || normalized === "PRD") return normalized;
  return "DEV";
}

function makeEnvProfile(env: "DEV" | "TEST" | "PRD") {
  return {
    id: env.toLowerCase(),
    system: env,
    client: "",
    label: env,
  };
}

function resolveTransportCode(pr: SapPullRequest | null): string | undefined {
  const candidates = [
    pr?.resolvedTransport,
    pr?.transport,
    pr?.mergeJob?.createdTransport,
    pr?.mergeJob?.transport,
    pr?.lastMergeJob?.createdTransport,
    pr?.lastMergeJob?.transport,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim().toUpperCase();
    if (trimmed.length > 0 && !trimmed.startsWith("$")) return trimmed;
  }
  return undefined;
}

function extractSyntheticRepoFromUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.hostname.toLowerCase() !== SAP_PR_HOST) return undefined;
    const match = /^\/(.+?)\/pull\/[1-9]\d*(?:\/.*)?$/i.exec(parsed.pathname);
    return match?.[1];
  } catch {
    return undefined;
  }
}

export function RowStatus({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  const isSap = isSapPrProvider(entry.provider) || isSapPrHost(entry.host);
  if (!isSap) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={entry.environmentId} reuseIfPresent>
      <SapPrRowProgressPill
        className={entry.stack ? "[&_[data-slot=sap-pr-stack-layer]]:hidden" : undefined}
        environmentId={entry.environmentId}
        prNumber={entry.number}
        repository={entry.repository}
      />
    </T3SapHostProvider>
  );
}

function SapPrRowMetaContent({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  const pr = useSapStore((state) =>
    selectSapPrByNumber(state, entry.number, {
      environmentId: entry.environmentId,
      repository: entry.repository,
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- singleflight cold hydration of workspace SAP PRs when /pull-requests opens
  useEffect(() => {
    if (pr !== null) return;
    void loadSapPrActions().then((a) => a.hydrateWorkspaceSapPrs(entry.environmentId));
  }, [entry.environmentId, pr]);

  const env = resolveCanonicalSapEnv(pr?.baseEnv ?? entry.baseBranch);
  const transport = resolveTransportCode(pr);

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5" data-slot="sap-pr-row-meta">
      <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
      {transport ? (
        <span
          className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
          data-slot="sap-pr-row-transport"
        >
          {transport}
        </span>
      ) : null}
    </span>
  );
}

export function RowMeta({ entry }: { readonly entry: EnvironmentPullRequestEntry }) {
  if (!isSapPrProvider(entry.provider) && !isSapPrHost(entry.host)) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={entry.environmentId} reuseIfPresent>
      <SapPrRowMetaContent entry={entry} />
    </T3SapHostProvider>
  );
}

export interface SapThreadPrRowInput {
  readonly environmentId: EnvironmentId;
  readonly pr: ThreadPr;
  readonly number: number;
  readonly reference: PullRequestRef | null;
  readonly detail: PullRequestDetail | null;
  readonly onOpen: (event: ReactMouseEvent<HTMLElement>) => void;
  readonly onActed?: (() => void) | undefined;
}

function SapThreadPrRowContent({
  environmentId,
  pr,
  number,
  reference,
  detail,
  onOpen,
  onActed,
}: SapThreadPrRowInput) {
  const repository =
    detail?.repository ?? reference?.repository ?? extractSyntheticRepoFromUrl(pr?.url);
  const sapPr = useSapStore((state) =>
    selectSapPrByNumber(state, number, {
      environmentId,
      ...(repository ? { repository } : {}),
    }),
  );
  const activeJob = useSapStore((state) =>
    selectActiveJobForPr(state, {
      environmentId,
      prId: sapPr?.id,
      repository,
      profileId: sapPr?.profileId,
      prNumber: number,
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cold-hydrates SAP PR into sapStore when thread details render before a PR list fetch
  useEffect(() => {
    if (sapPr !== null || !repository) return;
    void loadSapPrActions().then((a) => a.hydrateSapPrDetail(environmentId, repository, number));
  }, [environmentId, number, repository, sapPr]);

  const resumeAction = useAsyncAction(async (target: SapPullRequest) => {
    const { resumeSapPrMerge } = await loadSapPrActions();
    await resumeSapPrMerge({
      environmentId,
      pr: target,
      reference: reference ?? undefined,
    });
    onActed?.();
  });

  const effectiveState = sapPr?.state ?? detail?.state ?? pr?.state ?? "open";
  const title = (sapPr?.title ?? detail?.title ?? pr?.title ?? `SAP PR #${number}`).trim();
  const env = resolveCanonicalSapEnv(sapPr?.baseEnv ?? detail?.baseBranch);
  const membership = sapPr?.stack?.membership;
  const stackBadge =
    membership && membership.totalInChain > 1
      ? `${membership.depth}/${membership.totalInChain}`
      : null;

  const completedSteps = activeJob?.completedSteps ?? sapPr?.mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? sapPr?.mergeJob?.totalSteps ?? 0;
  const recovery = sapPr ? deriveRecoveryPresentation(sapPr, activeJob) : null;
  const remainingSteps = recovery?.remainingCount ?? 0;

  const statusIcon =
    effectiveState === "merged" ? (
      <PullRequestGlyph.merged aria-hidden className="size-4 shrink-0 text-success-foreground" />
    ) : effectiveState === "needs_attention" ||
      (effectiveState === "open" && recovery?.hasSafetyBlock) ? (
      <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
    ) : effectiveState === "closed" ? (
      <PullRequestGlyph.closed aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    ) : (
      <PullRequestGlyph.pullRequest aria-hidden className="size-4 shrink-0 text-foreground" />
    );

  return (
    <div
      className="pb-1.5"
      data-pr-number={number}
      data-pr-state={effectiveState}
      data-slot="sap-thread-pr-row"
    >
      <ThreadDetailsControl
        aria-label={`SAP PR #${number}: ${title}`}
        onAuxClick={onOpen}
        onClick={onOpen}
        onFocus={preloadPullRequestDetailPanel}
        onPointerEnter={preloadPullRequestDetailPanel}
        part="title"
        size="sm"
        type="button"
        variant="ghost"
      >
        {statusIcon}
        <span className="line-clamp-2 min-w-0 flex-1 whitespace-normal text-left leading-4.5">
          {title}
        </span>
      </ThreadDetailsControl>

      <div className="flex h-5 min-w-0 items-center gap-1.5 ps-9 pe-2.5 text-xs text-muted-foreground">
        <span aria-hidden className="shrink-0 tabular-nums">
          #{number}
        </span>
        {stackBadge ? (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-thread-pr-stack"
          >
            <LayersIcon aria-hidden className="size-3 shrink-0" />
            <span>{stackBadge}</span>
          </span>
        ) : null}
        <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
        {effectiveState === "open" ? (
          <span
            className={
              recovery?.hasSafetyBlock
                ? "truncate text-2xs font-medium text-warning-foreground"
                : "truncate text-2xs text-muted-foreground"
            }
          >
            {recovery?.hasSafetyBlock
              ? recovery.isTransportUnresolved
                ? "Транспорт не подтверждён"
                : "Требуется сверка"
              : "Открыт"}
          </span>
        ) : null}
        <span className="flex-1" />

        {effectiveState === "merging" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground text-xs tabular-nums"
            data-slot="sap-thread-pr-status"
          >
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
            />
            <span>{totalSteps > 0 ? `${completedSteps}/${totalSteps}` : "Публикация"}</span>
          </span>
        ) : effectiveState === "reconciling" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground text-xs"
            data-slot="sap-thread-pr-status"
          >
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
            />
            <span>Сверка</span>
          </span>
        ) : effectiveState === "checkpoint_pending" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground text-xs"
            data-slot="sap-thread-pr-status"
          >
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
            />
            <span>Чекпоинт</span>
          </span>
        ) : effectiveState === "merged" ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground text-xs"
            data-slot="sap-thread-pr-status"
          >
            <CheckIcon aria-hidden className="size-3 shrink-0" />
            <span>Опубликовано</span>
          </span>
        ) : effectiveState === "needs_attention" ? (
          sapPr && recovery?.canResume ? (
            <button
              aria-busy={resumeAction.pending || undefined}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-warning-foreground text-xs tabular-nums hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-64"
              data-slot="sap-thread-pr-resume"
              disabled={resumeAction.pending}
              onClick={() => void resumeAction.run(sapPr)}
              type="button"
            >
              {resumeAction.pending ? (
                <>
                  <LoaderCircleIcon
                    aria-hidden
                    className="size-3 shrink-0 visible-animate-spin motion-reduce:animate-pulse"
                  />
                  <span>Доливаем…</span>
                </>
              ) : (
                <span>{`Долить (${remainingSteps})`}</span>
              )}
            </button>
          ) : (
            <span
              className="inline-flex shrink-0 items-center gap-1 font-medium text-warning-foreground text-xs"
              data-slot="sap-thread-pr-status"
            >
              <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
              <span>Внимание</span>
            </span>
          )
        ) : effectiveState === "open" ? (
          <button
            className="shrink-0 cursor-pointer font-medium text-primary text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            data-slot="sap-thread-pr-open"
            onClick={onOpen}
            type="button"
          >
            Открыть
          </button>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground" data-slot="sap-thread-pr-status">
            Закрыт
          </span>
        )}
      </div>
    </div>
  );
}

export function renderSapThreadPrRow(input: SapThreadPrRowInput): ReactNode {
  const isSap =
    isSapPrProvider(input.detail?.provider) ||
    isSapPrHost(input.reference?.host) ||
    isSapPrUrl(input.detail?.url) ||
    isSapPrUrl(input.pr?.url);
  if (!isSap) return null;
  return (
    <T3SapHostProvider availability="enabled" environmentId={input.environmentId} reuseIfPresent>
      <SapThreadPrRowContent {...input} />
    </T3SapHostProvider>
  );
}

export function threadRow(
  environmentId: EnvironmentId,
  pr: ThreadPr,
  number: number,
  reference: PullRequestRef | null,
  detail: PullRequestDetail | null,
  onOpen: (event: ReactMouseEvent<HTMLElement>) => void,
  onActed?: () => void,
): ReactNode {
  return renderSapThreadPrRow({ environmentId, pr, number, reference, detail, onOpen, onActed });
}
