import { useCallback, useEffect, useRef, useState } from "react";
import type { SapPullRequest } from "../core/sapRpcTypes";
import type { NormalizedAbapUnitResult } from "../inspector/abapUnitModel";
import type { SapPrVersionCompareCardProps, SapPrVersionDiffLine } from "./SapPrVersionCompareCard";
import type { SapPrOperations } from "./useSapPrData";
import type { SapPrTargetObject } from "./useSapPrChecks";

export function extractVersionLines(patch: string, max = 60): SapPrVersionDiffLine[] {
  const out: SapPrVersionDiffLine[] = [];
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (out.length >= max) break;
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (line.startsWith("diff --git") || line.startsWith("---") || line.startsWith("+++")) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;
    const kind = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "del"
        : line.startsWith(" ")
          ? "context"
          : null;
    if (kind) out.push({ id: `l-${out.length}`, kind, text: line.slice(1) });
  }
  return out;
}

export function buildPrFixMarkdown(target: SapPullRequest): string {
  const reason =
    (target.reconcileReport ?? target.lastReconcile)?.conflictReason ||
    (target.reconcileReport ?? target.lastReconcile)?.summary ||
    (target.mergeJob ?? target.lastMergeJob)?.errorMessage;
  return [
    `Исправь проблемы публикации SAP PR #${target.number} («${target.title}»).`,
    ...(reason ? [`Причина: ${reason}`] : []),
    "Подготовь исправление в этом же SAP PR и проверь готовность к публикации.",
  ].join("\n\n");
}

export function buildUnitRunFailureMarkdown(
  target: SapPrTargetObject,
  normalizedUnit: NormalizedAbapUnitResult,
): string {
  const msg =
    normalizedUnit.message && normalizedUnit.message !== normalizedUnit.warning
      ? normalizedUnit.message
      : null;
  return [
    `Прогон ABAP Unit для ${target.objectType} ${target.objectName} завершился с ошибкой.`,
    ...(normalizedUnit.warning ? [`Предупреждение: ${normalizedUnit.warning}`] : []),
    ...(msg ? [`Сообщение: ${msg}`] : []),
    ...(normalizedUnit.details.length
      ? ["Подробности:", ...normalizedUnit.details.map((d) => `- ${d}`)]
      : []),
    "Проверь причину, исправь проблему и повтори прогон ABAP Unit.",
  ].join("\n");
}

export function useSapPrVersionCompare(input: {
  readonly pr: SapPullRequest | null;
  readonly baseEnv: "DEV" | "TEST" | "PRD";
  readonly override: SapPrVersionCompareCardProps | null | undefined;
  readonly loadDiff: SapPrOperations["loadDiff"];
  readonly onOpenSummary: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SapPrVersionCompareCardProps | null>(null);
  const ref = useRef<{ ctrl: AbortController | null; seq: number }>({ ctrl: null, seq: 0 });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight version compare RPC on unmount
  useEffect(
    () => () => {
      ref.current.seq += 1;
      ref.current.ctrl?.abort();
      ref.current.ctrl = null;
    },
    [],
  );

  const openCompare = useCallback(async () => {
    input.onOpenSummary();
    setOpen(true);
    if (input.override !== undefined) return;
    const unavail = (fromLabel: string, toLabel: string): SapPrVersionCompareCardProps => ({
      fromLabel,
      toLabel,
      systemLabel: input.baseEnv,
      errorCode: "PR_ARCHIVE_VERSION_UNAVAILABLE",
    });
    const pr = input.pr;
    if (!pr || pr.commits.length < 2) {
      setState(
        unavail(
          pr?.commits[0]?.oid.slice(0, 7) ?? "base",
          pr?.headCommitOid?.slice(0, 7) ?? "head",
        ),
      );
      return;
    }
    const sorted = [...pr.commits].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    const [fromLabel, latest] = [
      sorted[sorted.length - 2]!.oid.slice(0, 7),
      sorted[sorted.length - 1]!,
    ];
    const toLabel = latest.oid.slice(0, 7);
    ref.current.ctrl?.abort();
    const [ctrl, seq] = [new AbortController(), ++ref.current.seq];
    ref.current.ctrl = ctrl;
    try {
      const diffRes = await input.loadDiff({ commitOid: latest.oid, signal: ctrl.signal });
      if (ctrl.signal.aborted || ref.current.seq !== seq) return;
      const lines = extractVersionLines(diffRes.patch);
      setState(
        lines.length
          ? {
              fromLabel,
              toLabel,
              systemLabel: input.baseEnv,
              lines,
              provenance: `Источник: архивный дифф коммита ${toLabel}`,
            }
          : unavail(fromLabel, toLabel),
      );
    } catch {
      if (!ctrl.signal.aborted && ref.current.seq === seq) setState(unavail(fromLabel, toLabel));
    } finally {
      if (ref.current.seq === seq) ref.current.ctrl = null;
    }
  }, [input]);

  return {
    cardProps: open || Boolean(input.override) ? (input.override ?? state) : null,
    openCompare,
    closeCompare: () => setOpen(false),
  };
}
