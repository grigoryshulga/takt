import { describe, expect, it } from "@effect/vitest";
import {
  isMonochromeSourceControlIcon,
  parseGitRemoteHost,
  type SourceControlDefinition,
} from "@t3tools/source-control-core/shared/definition";

import {
  SAP_PR_HOST,
  SAP_PR_PROVIDER_KIND,
  definition,
  parseSapPrUri,
  parseSapPullRequestCommitUrl,
  parseSapPullRequestUrl,
  sapPullRequestCommitUrl,
  sapPullRequestUrl,
} from "./definition.ts";
import { sapLogoIconData } from "./icon.ts";

const SHA40 = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const SHA64 = "a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef1234567890abcdef";

describe("SAP PR shared definition", () => {
  it("exposes monochrome pure-path icon and expected metadata", () => {
    const def: SourceControlDefinition = definition;
    expect(def.kind).toBe(SAP_PR_PROVIDER_KIND);
    expect(def.label).toBe("SAP PR");
    expect(def.pickerLabel).toBe("SAP PR");
    expect(def.publicHost).toBeNull();
    expect(def.publishDescription).toBe("SAP DEV");
    expect(def.publishHost(null)).toBe(SAP_PR_HOST);
    expect(def.newRepositoryOwner("dev-user")).toBeNull();
    expect(def.icon).toBe(sapLogoIconData);
    expect(isMonochromeSourceControlIcon(sapLogoIconData)).toBe(true);
    expect([...def.changeRequestActions].toSorted()).toEqual(["close", "draft", "merge", "ready"]);
  });

  it("builds and parses SAP PR URLs strictly on sap-pr.local", () => {
    const url = sapPullRequestUrl("sap-pr/dev-main", 42);
    expect(url).toBe("https://sap-pr.local/sap-pr/dev-main/pull/42");
    expect(
      definition.changeRequestUrl({
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-main",
        number: 42,
      }),
    ).toBe(url);

    expect(parseSapPullRequestUrl(url!)).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-main",
      number: 42,
      repositoryUrl: "https://sap-pr.local/sap-pr/dev-main",
    });

    expect(parseSapPullRequestUrl("https://sap-pr.local/sap-pr/dev-main/pull/42/files")).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-main",
      number: 42,
      repositoryUrl: "https://sap-pr.local/sap-pr/dev-main",
    });

    expect(definition.isChangeRequestReference(url!)).toBe(true);
    expect(definition.isChangeRequestReference("https://github.com/org/repo/pull/42")).toBe(false);
    expect(parseSapPullRequestUrl("https://github.com/sap-pr/dev-main/pull/42")).toBeNull();
    expect(parseSapPullRequestUrl("https://sap-pr.local/sap-pr/dev-main/pull/0")).toBeNull();
    expect(parseSapPullRequestUrl("https://sap-pr.local/sap-pr/dev-main/pull/-5")).toBeNull();
    expect(sapPullRequestUrl("sap-pr/dev-main", 0)).toBeNull();
    expect(sapPullRequestUrl("sap-pr/dev-main", -1)).toBeNull();
    expect(sapPullRequestUrl("sap-pr/dev-main", 1.5)).toBeNull();
    expect(sapPullRequestUrl("   ", 1)).toBeNull();
    expect(sapPullRequestUrl("../escape", 1)).toBeNull();
  });

  it("parses sap://pr/<n>, sap://pr/<profileId>/<n>, and ?profile= URIs strictly", () => {
    expect(parseSapPrUri("sap://pr/42")).toEqual({ profileId: null, number: 42 });
    expect(parseSapPrUri("SAP://PR/42")).toEqual({ profileId: null, number: 42 });
    expect(parseSapPrUri("sap://pr/dev-main/42")).toEqual({ profileId: "dev-main", number: 42 });
    expect(parseSapPrUri("sap://pr/42?profile=dev-main")).toEqual({
      profileId: "dev-main",
      number: 42,
    });
    expect(parseSapPrUri("sap://pr/sap-pr/dev-main/42")).toEqual({
      profileId: "dev-main",
      number: 42,
    });
    expect(parseSapPrUri("sap://pr/42?profile=sap-pr/dev-main")).toEqual({
      profileId: "dev-main",
      number: 42,
    });

    for (const invalid of [
      "",
      "https://sap-pr.local/sap-pr/dev-main/pull/42",
      "sap://object/CLAS/ZCL_TEST",
      "sap://pr/",
      "sap://pr/0",
      "sap://pr/-5",
      "sap://pr/042",
      "sap://pr/abc",
      "sap://pr/../42",
      "sap://pr/dev\\main/42",
      "sap://pr/dev/extra/42",
      "sap://pr/42\u0000",
      "sap://pr/42?profile=../escape",
    ]) {
      expect(parseSapPrUri(invalid)).toBeNull();
    }
  });

  it("builds and parses commit URLs strictly on sap-pr.local", () => {
    const commitUrl40 = sapPullRequestCommitUrl("sap-pr/dev-main", SHA40.toUpperCase());
    expect(commitUrl40).toBe(`https://sap-pr.local/sap-pr/dev-main/commit/${SHA40}`);
    expect(parseSapPullRequestCommitUrl(commitUrl40!)).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-main",
      sha: SHA40,
    });

    const def: SourceControlDefinition = definition;
    const commitUrl64 = def.commitUrl?.({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-main",
      sha: SHA64,
    });
    expect(commitUrl64).toBe(`https://sap-pr.local/sap-pr/dev-main/commit/${SHA64}`);
    expect(def.parseCommitUrl?.(new URL(commitUrl64!), true)).toEqual({
      host: SAP_PR_HOST,
      repository: "sap-pr/dev-main",
      sha: SHA64,
    });

    expect(sapPullRequestCommitUrl("sap-pr/dev-main", "short")).toBeNull();
    expect(
      parseSapPullRequestCommitUrl(`https://gitlab.com/sap-pr/dev-main/commit/${SHA40}`),
    ).toBeNull();
  });

  it("never claims git remotes", () => {
    const def: SourceControlDefinition = definition;
    for (const remoteUrl of [
      "https://github.com/org/repo.git",
      "git@gitlab.com:org/repo.git",
      "https://sap-pr.local/sap-pr/dev-main.git",
    ]) {
      const parsed = parseGitRemoteHost(remoteUrl);
      expect(parsed).not.toBeNull();
      expect(def.recognizeRemote(parsed!)).toBeNull();
    }
  });

  it("checks repository and host membership against sap-pr.local", () => {
    const identity = {
      canonicalKey: "sap-pr.local/sap-pr/dev-main",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://sap-pr.local/sap-pr/dev-main",
      },
      webUrl: "https://sap-pr.local/sap-pr/dev-main",
      displayName: "sap-pr/dev-main",
      owner: "sap-pr",
      name: "dev-main",
    };

    expect(
      definition.isChangeRequestInRepository(identity, {
        host: SAP_PR_HOST,
        repository: "sap-pr/dev-main",
        number: 1,
      }),
    ).toBe(true);
    expect(
      definition.isChangeRequestInRepository(identity, {
        host: SAP_PR_HOST,
        repository: "sap-pr/other",
        number: 1,
      }),
    ).toBe(false);
    expect(
      definition.canReadChangeRequestOnHost(identity, {
        host: SAP_PR_HOST,
        repository: "sap-pr/other",
        number: 2,
      }),
    ).toBe(true);
    expect(
      definition.canReadChangeRequestOnHost(identity, {
        host: "github.com",
        repository: "sap-pr/dev-main",
        number: 2,
      }),
    ).toBe(false);
  });
});
