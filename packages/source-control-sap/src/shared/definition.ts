import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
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

const PULL_PATH_RE = /^\/([^?#]+?)\/pull\/(\d+)(?:\/.*)?$/u;
const COMMIT_PATH_RE = /^\/([^?#]+?)\/commit\/([0-9a-f]{40}|[0-9a-f]{64})\/?$/iu;
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;
const CTRL_RE = /[\u0000-\u001f\u007f]/u;
const POS_INT_RE = /^[1-9]\d*$/u;

export interface ParsedSapPrUri {
  readonly profileId: string | null;
  readonly number: number;
}

function safeDecode(raw: string): string | null {
  if (!raw || CTRL_RE.test(raw)) return null;
  try {
    const d = decodeURIComponent(raw).trim();
    return !d || CTRL_RE.test(d) ? null : d;
  } catch {
    return null;
  }
}

function normProfile(raw: string): string | null {
  const d = safeDecode(raw);
  if (!d || d.includes("..") || d.includes("\\") || /\s/u.test(d)) return null;
  const s = d.toLowerCase().startsWith(SAP_PR_REPOSITORY_PREFIX)
    ? d.slice(SAP_PR_REPOSITORY_PREFIX.length)
    : d;
  return !s || s.includes("/") || s === "." || s === ".." ? null : s;
}

export function parseSapPrUri(value: string): ParsedSapPrUri | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (!t || CTRL_RE.test(t) || !t.toLowerCase().startsWith("sap://")) return null;
  const body = (t.split("#", 1)[0] ?? "").slice("sap://".length);
  const qi = body.indexOf("?");
  const pathPart = qi === -1 ? body : body.slice(0, qi);
  const slash = pathPart.indexOf("/");
  if (slash <= 0 || pathPart.slice(0, slash).toLowerCase() !== "pr") return null;
  const rest = pathPart.slice(slash + 1);
  if (!rest || rest.includes("\\") || rest.includes("..")) return null;
  const segs = rest.split("/");
  if (segs.some((s) => !s)) return null;

  const qRaw = qi === -1 ? null : new URLSearchParams(body.slice(qi + 1)).get("profile");
  const queryProfile = qRaw?.trim() ? normProfile(qRaw) : null;
  if (qRaw?.trim() && !queryProfile) return null;

  let rawNum: string | undefined;
  let pathProfile: string | null = null;
  if (segs.length === 1) {
    rawNum = segs[0];
  } else if (segs.length === 2) {
    pathProfile = normProfile(segs[0]!);
    if (!pathProfile) return null;
    rawNum = segs[1];
  } else if (segs.length === 3 && segs[0]!.toLowerCase() === "sap-pr") {
    pathProfile = normProfile(segs[1]!);
    if (!pathProfile) return null;
    rawNum = segs[2];
  } else {
    return null;
  }

  const dec = rawNum ? safeDecode(rawNum) : null;
  if (!dec || !POS_INT_RE.test(dec)) return null;
  const num = Number.parseInt(dec, 10);
  return Number.isSafeInteger(num) && num >= 1
    ? { profileId: pathProfile ?? queryProfile, number: num }
    : null;
}

function normRepo(raw: string): string | null {
  const t = raw.trim().replace(/^\/+|\/+$/gu, "");
  if (!t || /[\s?#\\]/u.test(t) || t.split("/").some((s) => !s || s === "." || s === ".."))
    return null;
  const c = canonicalRepositoryPath(t);
  return c.length > 0 ? c : null;
}

function toHttpUrl(v: URL | string): URL | null {
  try {
    const u = typeof v === "string" ? new URL(v) : v;
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

export function sapPullRequestUrl(repository: string, number: number): string | null {
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const r = normRepo(repository);
  return r ? `https://${SAP_PR_HOST}/${r}/pull/${number}` : null;
}

export function parseSapPullRequestUrl(value: URL | string): ParsedChangeRequestUrl | null {
  const u = toHttpUrl(value);
  if (!u || u.hostname.toLowerCase() !== SAP_PR_HOST) return null;
  const m = PULL_PATH_RE.exec(u.pathname);
  const num = Number(m?.[2]);
  const repo = m?.[1] ? normRepo(m[1]) : null;
  return repo && Number.isSafeInteger(num) && num >= 1
    ? { host: SAP_PR_HOST, repository: repo, number: num, repositoryUrl: `${u.origin}/${repo}` }
    : null;
}

export function sapPullRequestCommitUrl(repository: string, sha: string): string | null {
  const r = normRepo(repository);
  const s = sha.trim();
  return r && FULL_SHA_RE.test(s) ? `https://${SAP_PR_HOST}/${r}/commit/${s.toLowerCase()}` : null;
}

export function parseSapPullRequestCommitUrl(value: URL | string): CommitLink | null {
  const u = toHttpUrl(value);
  if (!u || u.hostname.toLowerCase() !== SAP_PR_HOST) return null;
  const m = COMMIT_PATH_RE.exec(u.pathname);
  const repo = m?.[1] ? normRepo(m[1]) : null;
  return repo && m?.[2] && FULL_SHA_RE.test(m[2])
    ? { host: SAP_PR_HOST, repository: repo, sha: m[2].toLowerCase() }
    : null;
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
  isChangeRequestInRepository: (id, link) =>
    isChangeRequestInProjectRepository(SAP_PR_HOST, id, link),
  canReadChangeRequestOnHost: (id, link) => isChangeRequestOnProjectHost(SAP_PR_HOST, id, link),
});
