import { SourceControlProviderKind } from "@t3tools/contracts";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import {
  defineSourceControl,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  type CommitLink,
  type ParsedChangeRequestUrl,
} from "@t3tools/source-control-core/shared/definition";

import { sapLogoIconData } from "./icon.ts";

export const SAP_PR_PROVIDER_KIND = SourceControlProviderKind.make("sap-ade");
export const SAP_PR_HOST = "sap-pr.local";
export const SAP_PR_REPOSITORY_PREFIX = "sap-pr/";

const SAP_PR_PULL_PATH = /^\/([^?#]+?)\/pull\/(\d+)(?:\/.*)?$/u;
const SAP_PR_COMMIT_PATH = /^\/([^?#]+?)\/commit\/([0-9a-f]{40}|[0-9a-f]{64})\/?$/iu;
const FULL_COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;

function normalizeSapRepository(raw: string): string | null {
  const trimmed = raw.trim().replace(/^\/+|\/+$/gu, "");
  if (trimmed.length === 0 || /[\s?#\\]/u.test(trimmed)) return null;
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return null;
  }
  const canonical = canonicalRepositoryPath(trimmed);
  return canonical.length > 0 ? canonical : null;
}

function toHttpUrl(value: URL | string): URL | null {
  try {
    const url = typeof value === "string" ? new URL(value) : value;
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export function sapPullRequestUrl(repository: string, number: number): string | null {
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const normalizedRepository = normalizeSapRepository(repository);
  if (normalizedRepository === null) return null;
  return `https://${SAP_PR_HOST}/${normalizedRepository}/pull/${number}`;
}

export function parseSapPullRequestUrl(value: URL | string): ParsedChangeRequestUrl | null {
  const url = toHttpUrl(value);
  if (url === null || url.hostname.toLowerCase() !== SAP_PR_HOST) return null;
  const match = SAP_PR_PULL_PATH.exec(url.pathname);
  const rawRepository = match?.[1];
  const number = Number(match?.[2]);
  if (rawRepository === undefined || !Number.isSafeInteger(number) || number < 1) return null;
  const repository = normalizeSapRepository(rawRepository);
  if (repository === null) return null;
  return {
    host: SAP_PR_HOST,
    repository,
    number,
    repositoryUrl: `${url.origin}/${repository}`,
  };
}

export function sapPullRequestCommitUrl(repository: string, sha: string): string | null {
  const normalizedRepository = normalizeSapRepository(repository);
  const trimmedSha = sha.trim();
  if (normalizedRepository === null || !FULL_COMMIT_SHA.test(trimmedSha)) return null;
  return `https://${SAP_PR_HOST}/${normalizedRepository}/commit/${trimmedSha.toLowerCase()}`;
}

export function parseSapPullRequestCommitUrl(value: URL | string): CommitLink | null {
  const url = toHttpUrl(value);
  if (url === null || url.hostname.toLowerCase() !== SAP_PR_HOST) return null;
  const match = SAP_PR_COMMIT_PATH.exec(url.pathname);
  const rawRepository = match?.[1];
  const sha = match?.[2];
  if (rawRepository === undefined || sha === undefined || !FULL_COMMIT_SHA.test(sha)) return null;
  const repository = normalizeSapRepository(rawRepository);
  if (repository === null) return null;
  return {
    host: SAP_PR_HOST,
    repository,
    sha: sha.toLowerCase(),
  };
}

export const definition = defineSourceControl({
  kind: SAP_PR_PROVIDER_KIND,
  label: "SAP PR",
  pickerLabel: "SAP PR",
  icon: sapLogoIconData,
  searchKeywords: ["sap", "abap", "sap-ade", "sap pr"],
  changeRequest: {
    shortLabel: "SAP PR",
    shortLabelWithArticle: "a SAP PR",
    singular: "SAP pull request",
    plural: "SAP pull requests",
  },
  repositoryPathHint: "sap-pr/<profileId>",
  publicHost: null,
  publishDescription: "SAP DEV",
  publishHost: () => SAP_PR_HOST,
  newRepositoryOwner: () => null,
  defaultCloneTransport: "https",
  changeRequestUrl: ({ repository, number }) => sapPullRequestUrl(repository, number),
  parseChangeRequestUrl: (url) => parseSapPullRequestUrl(url),
  commitUrl: ({ repository, sha }) => sapPullRequestCommitUrl(repository, sha),
  parseCommitUrl: (url) => parseSapPullRequestCommitUrl(url),
  changeRequestUrlFromReferenceAutolink: () => null,
  changeRequestActions: new Set(["merge", "close", "ready", "draft"] as const),
  checkoutCommand: () => null,
  authorProfileUrl: () => null,
  reviewSummaryRequired: () => false,
  checkoutCommandArgument: () => null,
  isChangeRequestReference: (url) => parseSapPullRequestUrl(url) !== null,
  checkoutChangeRequestHost: () => null,
  recognizeRemote: () => null,
  changeRequestHost: () => SAP_PR_HOST,
  isChangeRequestInRepository: (identity, link) =>
    isChangeRequestInProjectRepository(SAP_PR_HOST, identity, link),
  canReadChangeRequestOnHost: (identity, link) =>
    isChangeRequestOnProjectHost(SAP_PR_HOST, identity, link),
});
