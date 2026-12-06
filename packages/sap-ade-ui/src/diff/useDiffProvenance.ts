import {
  hydratePartialDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { useCallback, useRef, useState } from "react";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  orderedDiffFiles,
  readDiffDocument,
  reviewIdentity,
  type DiffApproval,
  type DiffDocument,
  type DiffFileEntry,
  type DiffReviewIdentity,
  type DiffSnapshotPayload,
} from "../core/models";
import { computeRenderedDiffDigest } from "../core/provenance";

export const uncertainDiffMessage = "Итог операции неизвестен. Проверьте состояние в SAP и CTS.";

export type DiffProvenanceStatus =
  | "initial"
  | "verifying"
  | "ready"
  | "stale"
  | "uncertain"
  | "error"
  | "decided";

export interface ParsedDiffFile {
  readonly entry: DiffFileEntry;
  readonly metadata: FileDiffMetadata;
}

export interface ParsedDiffPayload {
  readonly document: DiffDocument;
  readonly rawText: string;
  readonly files: readonly ParsedDiffFile[];
  readonly identity: DiffReviewIdentity | undefined;
  readonly approval: DiffApproval | null | undefined;
  readonly stale: boolean;
}

export interface DiffGateDecision {
  readonly canApprove: boolean;
  readonly canReject: boolean;
  readonly reason: string;
}

export interface DiffProvenanceOutcome {
  readonly tone: "success" | "warning" | "danger";
  readonly message: string;
}

export interface DiffProvenanceController {
  readonly status: DiffProvenanceStatus;
  readonly renderedDigest: string | null;
  readonly message: string;
  readonly outcome: DiffProvenanceOutcome | null;
  readonly busy: boolean;
  readonly sourceBusy: "openSource" | "refresh" | null;
  readonly stale: boolean;
  readonly uncertain: boolean;
  readonly gate: DiffGateDecision;
  readonly markRendered: () => void;
  readonly approve: () => void;
  readonly reject: () => void;
  readonly openSource: () => void;
  readonly refresh: () => void;
}

function normalizeDiffPath(path: string): string {
  return path.replace(/^[ab]\//u, "");
}

function countHunkLines(metadata: FileDiffMetadata): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const hunk of metadata.hunks) {
    for (const content of hunk.hunkContent) {
      if (content.type === "change") {
        added += content.additions;
        deleted += content.deletions;
      }
    }
  }
  return { added, deleted };
}

function entryFromMetadata(metadata: FileDiffMetadata): DiffFileEntry {
  const stats = countHunkLines(metadata);
  const status =
    metadata.type === "new"
      ? "added"
      : metadata.type === "deleted"
        ? "deleted"
        : metadata.type === "rename-pure"
          ? "renamed"
          : "modified";
  return {
    path: normalizeDiffPath(metadata.name),
    status,
    added: stats.added,
    deleted: stats.deleted,
  };
}

/**
 * ADR-0004: the payload is the canonical `.sap-review.diff` document. Files are
 * kept in the dependency order written by the server; `orderedDiffFiles` only
 * drops header entries without a parsed body and never re-sorts.
 */
export function parseDiffPayload(payload: DiffSnapshotPayload): ParsedDiffPayload {
  const document = readDiffDocument(payload.rawText);
  const parsedFiles = parsePatchFiles(document.patch, { throwOnError: true }).flatMap(
    (patch) => patch.files,
  );
  const normalizedFiles = parsedFiles.map((file) => {
    const name = normalizeDiffPath(file.name);
    return name === file.name ? file : { ...file, name };
  });
  const headerFiles =
    document.files.length > 0 ? document.files : normalizedFiles.map(entryFromMetadata);
  const { byPath, ordered } = orderedDiffFiles(headerFiles, normalizedFiles);
  const sourcesByPath = new Map(
    (document.sources ?? []).map(([path, before, after]) => [
      normalizeDiffPath(path),
      {
        newFile: { contents: after, name: normalizeDiffPath(path) },
        oldFile: { contents: before, name: normalizeDiffPath(path) },
      },
    ]),
  );
  const files = ordered.flatMap((entry) => {
    const source = sourcesByPath.get(entry.path);
    const parsed = byPath.get(entry.path);
    if (parsed?.isPartial && source) {
      return [{ entry, metadata: hydratePartialDiff("merge", parsed, source) }];
    }
    if (parsed) return [{ entry, metadata: parsed }];
    if (!source) return [];
    return [{ entry, metadata: parseDiffFromFile(source.oldFile, source.newFile) }];
  });
  const identity = reviewIdentity(document) ?? reviewIdentity(payload);
  const approval = document.approval ?? payload.approval;
  const stale = payload.stale === true || document.stale === true || payload.state === "stale";
  return { document, rawText: payload.rawText, files, identity, approval, stale };
}

export function evaluateDiffGate(input: {
  readonly rendered: boolean;
  readonly stale: boolean;
  readonly canApprove: boolean;
  readonly hasIdentity: boolean;
  readonly busy: boolean;
  readonly settled: boolean;
  readonly uncertain?: boolean | undefined;
}): DiffGateDecision {
  if (!input.hasIdentity) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Подтверждение для этого снимка недоступно.",
    };
  }
  if (input.uncertain) {
    return { canApprove: false, canReject: false, reason: uncertainDiffMessage };
  }
  if (input.settled) {
    return { canApprove: false, canReject: false, reason: "" };
  }
  if (input.stale) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Снимок сравнения устарел. Обновите его из SAP или заново откройте предпросмотр.",
    };
  }
  if (!input.rendered) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Проверяем отображаемый снимок сравнения.",
    };
  }
  if (!input.canApprove) {
    return {
      canApprove: false,
      canReject: false,
      reason: "Подтверждение для этого снимка недоступно.",
    };
  }
  const enabled = !input.busy;
  return {
    canApprove: enabled,
    canReject: enabled,
    reason: "",
  };
}

export function classifyDecisionError(error: unknown): {
  readonly status: "uncertain" | "error";
  readonly retryAllowed: boolean;
  readonly message: string;
} {
  if (error instanceof SapRpcError && !error.deterministicRejection) {
    return { status: "uncertain", retryAllowed: false, message: uncertainDiffMessage };
  }
  return {
    status: "error",
    retryAllowed: true,
    message:
      error instanceof Error && error.message ? error.message : "Не удалось выполнить действие.",
  };
}

const staleMessage =
  "Снимок сравнения устарел. Обновите его из SAP или заново откройте предпросмотр.";
const doneMessages: Readonly<Record<"approve" | "reject", string>> = {
  approve: "Подтверждено в SAP.",
  reject: "План отклонён.",
};

export interface UseDiffProvenanceOptions {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly parsed: ParsedDiffPayload;
  readonly nav: { openLocalFile(relativePath: string, line?: number | undefined): void };
  readonly onDecisionSettled?: (() => void) | undefined;
}

export function useDiffProvenance({
  workspaceId,
  client,
  parsed,
  nav,
  onDecisionSettled,
}: UseDiffProvenanceOptions): DiffProvenanceController {
  const [status, setStatus] = useState<DiffProvenanceStatus>("initial");
  const [renderedDigest, setRenderedDigest] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [outcome, setOutcome] = useState<DiffProvenanceOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [sourceBusy, setSourceBusy] = useState<"openSource" | "refresh" | null>(null);
  const [reportedStale, setReportedStale] = useState(false);
  const startedRef = useRef(false);
  const identity = parsed.identity;

  const markRendered = useCallback(() => {
    if (startedRef.current || !identity) return;
    startedRef.current = true;
    setStatus("verifying");
    void (async () => {
      try {
        const digest = await computeRenderedDiffDigest(parsed.rawText);
        const result = await client.request(
          "sap.diff.rendered",
          {
            workspaceId,
            token: identity.token,
            reviewDigest: identity.reviewDigest,
            renderedDigest: digest,
          },
          { caller: { surface: "editor", contributionId: "sap-diff", workspaceId } },
        );
        if (result.state === "confirmed") {
          setRenderedDigest(digest);
          setStatus("ready");
        } else if (result.state === "stale") {
          setStatus("stale");
          setMessage(result.message ?? staleMessage);
        } else {
          setStatus("error");
          setMessage(result.message ?? "Не удалось проверить отображаемый снимок сравнения.");
        }
      } catch (error) {
        setStatus("error");
        setMessage(
          error instanceof Error && error.message
            ? error.message
            : "Не удалось проверить отображаемый снимок сравнения.",
        );
      }
    })();
  }, [client, identity, parsed.rawText, workspaceId]);

  const decide = useCallback(
    (action: "approve" | "reject") => {
      if (!identity || !renderedDigest) return;
      setBusy(true);
      setOutcome(null);
      void (async () => {
        try {
          const result = await client.request(
            action === "approve" ? "sap.diff.approve" : "sap.diff.reject",
            {
              workspaceId,
              token: identity.token,
              reviewDigest: identity.reviewDigest,
              renderedDigest,
              confirmed: true,
            },
            { caller: { surface: "editor", contributionId: "sap-diff", workspaceId } },
          );
          if (result.state === "confirmed") {
            setStatus("decided");
            setOutcome({ tone: "success", message: result.message ?? doneMessages[action] });
            onDecisionSettled?.();
          } else if (result.state === "stale") {
            setStatus("stale");
            setMessage(result.message ?? staleMessage);
          } else {
            setStatus("uncertain");
            setMessage(result.message ?? uncertainDiffMessage);
          }
        } catch (error) {
          const failure = classifyDecisionError(error);
          if (failure.retryAllowed) {
            setStatus("error");
            setMessage(failure.message);
          } else {
            setStatus("uncertain");
            setMessage(failure.message);
          }
        } finally {
          setBusy(false);
        }
      })();
    },
    [client, identity, onDecisionSettled, renderedDigest, workspaceId],
  );

  const openSource = useCallback(() => {
    if (!identity || sourceBusy) return;
    setSourceBusy("openSource");
    void (async () => {
      try {
        const result = await client.request(
          "sap.diff.openSource",
          {
            workspaceId,
            token: identity.token,
            reviewDigest: identity.reviewDigest,
          },
          {
            timeoutMs: 120_000,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        );
        if (result.state === "stale") {
          setReportedStale(true);
          setMessage(result.message ?? staleMessage);
          return;
        }
        const path = result.path ?? parsed.document.path;
        if (result.state === "confirmed" && path) nav.openLocalFile(path);
      } catch (error) {
        setMessage(
          error instanceof Error && error.message ? error.message : "Не удалось открыть исходник.",
        );
      } finally {
        setSourceBusy(null);
      }
    })();
  }, [client, identity, nav, parsed.document.path, sourceBusy, workspaceId]);

  const refresh = useCallback(() => {
    if (!identity || sourceBusy) return;
    setSourceBusy("refresh");
    void (async () => {
      try {
        const result = await client.request(
          "sap.diff.refresh",
          {
            workspaceId,
            token: identity.token,
            reviewDigest: identity.reviewDigest,
          },
          {
            timeoutMs: 120_000,
            caller: { surface: "editor", contributionId: "sap-diff", workspaceId },
          },
        );
        if (result.state === "confirmed") {
          setReportedStale(true);
          setStatus("stale");
          setMessage(result.message ?? "Открыто обновлённое сравнение.");
        } else {
          setReportedStale(true);
          setStatus("stale");
          setMessage(result.message ?? staleMessage);
        }
      } catch (error) {
        setMessage(
          error instanceof Error && error.message
            ? error.message
            : "Не удалось обновить сравнение.",
        );
      } finally {
        setSourceBusy(null);
      }
    })();
  }, [client, identity, sourceBusy, workspaceId]);

  const stale = parsed.stale || reportedStale;
  const settled = status === "decided";
  const gate = evaluateDiffGate({
    rendered: renderedDigest !== null,
    stale: stale || status === "stale",
    canApprove: parsed.approval?.canApprove === true,
    hasIdentity: Boolean(identity),
    busy,
    settled,
    uncertain: status === "uncertain",
  });
  const statusMessage =
    outcome?.message ??
    (status === "uncertain"
      ? uncertainDiffMessage
      : status === "stale" || stale
        ? staleMessage
        : status === "error"
          ? message
          : status === "verifying"
            ? "Проверяем отображаемый снимок сравнения."
            : message || gate.reason);

  return {
    status,
    renderedDigest,
    message: statusMessage,
    outcome,
    busy,
    sourceBusy,
    stale: stale || status === "stale",
    uncertain: status === "uncertain",
    gate,
    markRendered,
    approve: () => decide("approve"),
    reject: () => decide("reject"),
    openSource,
    refresh,
  };
}
