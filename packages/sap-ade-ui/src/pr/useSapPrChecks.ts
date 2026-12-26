import type { FileDiffMetadata } from "@pierre/diffs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isAtcCheckableObjectType,
  isPostAtcRenderable,
  normalizeAtcVariantsResult,
  requestAtcCheck,
} from "../atc/atcModel";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapAtcCheckResult,
  SapAtcScope,
  SapAtcVariant,
  SapPullRequest,
  SapUnitRunResult,
} from "../core/sapRpcTypes";
import { useSapHost } from "../host/SapHostContext";
import { unitObjectRpcType } from "../inspector/abapUnitModel";
import { parseSapDiffObjectLabel } from "./sapDiffObjectLabel";
import { deriveEffectiveAtcResult, type SapPrAtcSnapshot } from "./sapPrDataModel";
import type { SapPrOperations } from "./useSapPrData";

export interface SapPrTargetObject {
  readonly objectType: string;
  readonly objectName: string;
}

export interface UseSapPrChecksInput {
  readonly pr: SapPullRequest | null;
  readonly prNumber: number;
  readonly environmentId: string | null | undefined;
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly parsedFiles: readonly FileDiffMetadata[];
  readonly hasDiffLoaded: boolean;
  readonly autoRunChecks?: boolean | undefined;
  readonly initialAtcResult?: SapAtcCheckResult | null | undefined;
  readonly initialUnitResult?: SapUnitRunResult | null | undefined;
  readonly atcLoadingOverride?: boolean | undefined;
  readonly atcErrorOverride?: string | null | undefined;
  readonly unitLoadingOverride?: boolean | undefined;
  readonly unitErrorOverride?: string | null | undefined;
  readonly operations: Pick<SapPrOperations, "rerunPostAtc">;
}

function collectPrTargetObjects(
  parsedFiles: readonly FileDiffMetadata[],
  pr: SapPullRequest | null,
  prNumber: number,
): readonly SapPrTargetObject[] {
  const seen = new Set<string>();
  const out: SapPrTargetObject[] = [];
  const push = (objectType: string, objectName: string) => {
    const t = objectType.trim().toUpperCase();
    const n = objectName.trim().toUpperCase();
    if (!t || !n) return;
    const key = `${t}:${n}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ objectType: t, objectName: n });
  };
  for (const f of parsedFiles) {
    const parsed = parseSapDiffObjectLabel(f.name || f.prevName || "");
    if (parsed.kind === "sap-object" && !parsed.part) push(parsed.objectType, parsed.name);
  }
  for (const f of parsedFiles) {
    const parsed = parseSapDiffObjectLabel(f.name || f.prevName || "");
    if (parsed.kind === "sap-object") push(parsed.objectType, parsed.name);
  }
  for (const c of pr?.commits ?? []) {
    for (const o of c.touchedObjects ?? []) push(o.objectType, o.objectName);
  }
  if (!out.length) out.push({ objectType: "CLAS", objectName: `PR_${prNumber}` });
  return out;
}

function useScopedAbortable<T>(
  initial: T | null | undefined,
  scopeKey: string,
  envId: string | null | undefined,
  wsId: string,
  fallback: string,
) {
  const host = useSapHost();
  const [snap, setSnap] = useState<{
    scopeKey: string;
    result: T | null;
    loading: boolean;
    error: string | null;
    dismissed: boolean;
  }>(() => ({
    scopeKey,
    result: initial ?? null,
    loading: false,
    error: null,
    dismissed: false,
  }));
  const ref = useRef<{ ctrl: AbortController | null; seq: number; scopeKey: string }>({
    ctrl: null,
    seq: 0,
    scopeKey,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks active PR/commit scope and aborts stale RPCs on scope change or unmount
  useEffect(() => {
    ref.current.scopeKey = scopeKey;
    return () => {
      ref.current.seq += 1;
      ref.current.ctrl?.abort();
      ref.current.ctrl = null;
    };
  }, [scopeKey]);

  const run = useCallback(
    async (exec: (client: SapApiClient, signal: AbortSignal) => Promise<T>) => {
      if (!envId || !wsId) return;
      const conn = host.environment.readConnection(envId);
      if (!conn) {
        setSnap((prev) => ({
          ...prev,
          scopeKey,
          dismissed: false,
          error: "Подключение к серверу SAP ADE недоступно.",
        }));
        return;
      }
      ref.current.ctrl?.abort();
      const [ctrl, seq] = [new AbortController(), ++ref.current.seq];
      ref.current.ctrl = ctrl;
      const activeScope = scopeKey;
      setSnap((prev) => ({
        scopeKey: activeScope,
        result: prev.scopeKey === activeScope ? prev.result : (initial ?? null),
        loading: true,
        error: null,
        dismissed: false,
      }));
      try {
        const res = await exec(host.environment.createClient(conn), ctrl.signal);
        if (
          !ctrl.signal.aborted &&
          ref.current.seq === seq &&
          ref.current.scopeKey === activeScope
        ) {
          setSnap({
            scopeKey: activeScope,
            result: res,
            loading: false,
            error: null,
            dismissed: false,
          });
        }
      } catch (e) {
        if (
          !ctrl.signal.aborted &&
          ref.current.seq === seq &&
          ref.current.scopeKey === activeScope
        ) {
          setSnap((prev) => ({
            scopeKey: activeScope,
            result: prev.scopeKey === activeScope ? prev.result : null,
            loading: false,
            error: e instanceof Error && e.message.trim() ? e.message.trim() : fallback,
            dismissed: false,
          }));
        }
      } finally {
        if (ref.current.seq === seq) {
          ref.current.ctrl = null;
          setSnap((prev) => (prev.loading ? { ...prev, loading: false } : prev));
        }
      }
    },
    [envId, fallback, host.environment, initial, scopeKey, wsId],
  );

  const dismiss = useCallback(() => setSnap((prev) => ({ ...prev, dismissed: true })), []);

  const isCurrent = snap.scopeKey === scopeKey;
  return {
    result: isCurrent ? snap.result : (initial ?? null),
    loading: isCurrent ? snap.loading : false,
    error: isCurrent ? snap.error : null,
    dismissed: isCurrent ? snap.dismissed : false,
    dismiss,
    run,
  };
}

export function useSapPrChecks(input: UseSapPrChecksInput) {
  const host = useSapHost();
  const {
    pr,
    prNumber,
    environmentId,
    workspaceId,
    threadId,
    parsedFiles,
    hasDiffLoaded,
    autoRunChecks,
    initialAtcResult,
    initialUnitResult,
    atcLoadingOverride,
    atcErrorOverride,
    unitLoadingOverride,
    unitErrorOverride,
    operations,
  } = input;

  const headCommitOid = pr?.headCommitOid ?? pr?.commits.at(-1)?.oid ?? "head";
  const checkScopeKey = `${environmentId ?? ""}:${pr?.id ?? prNumber}:${headCommitOid}`;

  const allTargets = useMemo(
    () => collectPrTargetObjects(parsedFiles, pr, prNumber),
    [parsedFiles, pr, prNumber],
  );
  const atcTargetObjects = useMemo(() => {
    const checkable = allTargets.filter((o) => isAtcCheckableObjectType(o.objectType));
    return checkable.length ? checkable : allTargets;
  }, [allTargets]);
  const unitTargetObjects = useMemo(
    () => allTargets.filter((o) => unitObjectRpcType(o.objectType) !== null),
    [allTargets],
  );

  const [selectedAtcTargetKey, setSelectedAtcTargetKey] = useState<string>("");
  const [selectedUnitTargetKey, setSelectedUnitTargetKey] = useState<string>("");

  const selectedAtcTarget = useMemo(
    () =>
      atcTargetObjects.find((o) => `${o.objectType}:${o.objectName}` === selectedAtcTargetKey) ??
      atcTargetObjects[0]!,
    [atcTargetObjects, selectedAtcTargetKey],
  );
  const selectedUnitTarget = useMemo(
    () =>
      unitTargetObjects.find((o) => `${o.objectType}:${o.objectName}` === selectedUnitTargetKey) ??
      unitTargetObjects[0] ??
      allTargets[0]!,
    [allTargets, selectedUnitTargetKey, unitTargetObjects],
  );

  const unitRpcType = unitObjectRpcType(selectedUnitTarget.objectType);
  const unitTestable = unitTargetObjects.length > 0 && unitRpcType !== null;

  const manualAtc = useScopedAbortable<SapAtcCheckResult>(
    initialAtcResult,
    checkScopeKey,
    environmentId,
    workspaceId,
    "Ошибка запуска ATC в SAP.",
  );
  const unit = useScopedAbortable<SapUnitRunResult>(
    initialUnitResult,
    checkScopeKey,
    environmentId,
    workspaceId,
    "Ошибка запуска ABAP Unit в SAP.",
  );

  const [postAtcRunning, setPostAtcRunning] = useState(false);
  const [postAtcRunError, setPostAtcRunError] = useState<string | null>(null);
  const [variants, setVariants] = useState<readonly SapAtcVariant[]>([]);
  const [defaultVariant, setDefaultVariant] = useState<string>("");
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [userSelectedVariant, setUserSelectedVariant] = useState<string>("");

  const variantsLoadedKeyRef = useRef<string | null>(null);
  const variantsCtrlRef = useRef<AbortController | null>(null);
  const autoRunKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight ATC variants fetch on unmount
  useEffect(
    () => () => {
      variantsCtrlRef.current?.abort();
      variantsCtrlRef.current = null;
    },
    [],
  );

  const selectedScope: SapAtcScope = useMemo(
    () =>
      pr?.state === "merged" && (pr.resolvedTransport || pr.transport)
        ? { kind: "transport", trkorr: pr.resolvedTransport ?? pr.transport ?? undefined }
        : {
            kind: "object",
            objectType: selectedAtcTarget.objectType,
            objectName: selectedAtcTarget.objectName,
          },
    [pr?.resolvedTransport, pr?.state, pr?.transport, selectedAtcTarget],
  );

  const effAtcLoading = atcLoadingOverride ?? (manualAtc.loading || postAtcRunning);
  const effAtcError = manualAtc.dismissed
    ? null
    : atcErrorOverride !== undefined
      ? atcErrorOverride
      : (postAtcRunError ?? manualAtc.error);
  const effUnitLoading = unitLoadingOverride ?? unit.loading;
  const effUnitError = unit.dismissed
    ? null
    : unitErrorOverride !== undefined
      ? unitErrorOverride
      : unit.error;

  const effectiveAtc: SapPrAtcSnapshot = useMemo(
    () =>
      deriveEffectiveAtcResult({
        pr,
        manualResult: manualAtc.result,
        selectedScope,
        activeRun: effAtcLoading,
        manualError: effAtcError,
      }),
    [effAtcError, effAtcLoading, manualAtc.result, pr, selectedScope],
  );

  const effectiveSelectedVariant =
    userSelectedVariant ||
    effectiveAtc.variant ||
    defaultVariant ||
    variants.find((v) => v.isDefault)?.name ||
    variants[0]?.name ||
    "DEFAULT";

  const availableVariants: readonly SapAtcVariant[] = useMemo(() => {
    const out = [...variants];
    const ensure = (name: string | undefined) => {
      const clean = name?.trim();
      if (clean && !out.some((v) => v.name === clean)) {
        out.unshift({ name: clean, isDefault: out.length === 0 });
      }
    };
    ensure(effectiveAtc.variant);
    ensure(userSelectedVariant);
    if (!out.length) out.push({ name: "DEFAULT", isDefault: true });
    return out;
  }, [effectiveAtc.variant, userSelectedVariant, variants]);

  const ensureAtcVariantsLoaded = useCallback(async () => {
    if (!environmentId || !workspaceId) return;
    const key = `${environmentId}:${workspaceId}:${pr?.profileId ?? ""}`;
    if (variantsLoadedKeyRef.current === key) return;
    const conn = host.environment.readConnection(environmentId);
    if (!conn) return;
    variantsLoadedKeyRef.current = key;
    variantsCtrlRef.current?.abort();
    const ctrl = new AbortController();
    variantsCtrlRef.current = ctrl;
    setVariantsLoading(true);
    try {
      const client = host.environment.createClient(conn);
      const raw = await client.request(
        "sap.atc.variants",
        { workspaceId, ...(pr?.profileId ? { profileId: pr.profileId } : {}) },
        {
          signal: ctrl.signal,
          timeoutMs: 30_000,
          caller: { surface: "panel", contributionId: "sap", workspaceId },
        },
      );
      if (ctrl.signal.aborted) return;
      const norm = normalizeAtcVariantsResult(raw);
      setVariants(norm.variants);
      if (norm.defaultVariant) setDefaultVariant(norm.defaultVariant);
    } catch {
      if (!ctrl.signal.aborted) variantsLoadedKeyRef.current = null;
    } finally {
      if (!ctrl.signal.aborted) setVariantsLoading(false);
    }
  }, [environmentId, host.environment, pr?.profileId, workspaceId]);

  const runAtc = useCallback(
    async (variantOverride?: string) => {
      const chosenVariant = (variantOverride ?? effectiveSelectedVariant).trim();
      if (pr?.state === "merged") {
        setPostAtcRunning(true);
        setPostAtcRunError(null);
        try {
          await operations.rerunPostAtc(chosenVariant || undefined);
        } catch (e) {
          setPostAtcRunError(
            e instanceof Error && e.message.trim()
              ? e.message.trim()
              : "Не удалось перезапустить ATC в SAP.",
          );
        } finally {
          setPostAtcRunning(false);
        }
        return;
      }
      await manualAtc.run((client, signal) =>
        requestAtcCheck(
          client,
          {
            workspaceId,
            scopeKind: "object",
            objectType: selectedAtcTarget.objectType,
            objectName: selectedAtcTarget.objectName,
            checkVariant: chosenVariant || undefined,
            profileId: pr?.profileId,
          },
          { signal, threadId },
        ),
      );
    },
    [
      effectiveSelectedVariant,
      manualAtc,
      operations,
      pr?.profileId,
      pr?.state,
      selectedAtcTarget,
      threadId,
      workspaceId,
    ],
  );

  const runUnit = useCallback(
    (targetOverride?: SapPrTargetObject) => {
      const target = targetOverride ?? selectedUnitTarget;
      const rpcType = unitObjectRpcType(target.objectType);
      if (!rpcType) return Promise.resolve();
      return unit.run((client, signal) =>
        client.request(
          "sap.unit.run",
          {
            workspaceId,
            type: rpcType,
            name: target.objectName,
            runMode: "A",
          },
          {
            signal,
            timeoutMs: 120_000,
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId,
              ...(threadId ? { threadId } : {}),
            },
          },
        ),
      );
    },
    [selectedUnitTarget, threadId, unit, workspaceId],
  );

  const hasAuthoritativeMergedPostAtc = Boolean(
    pr?.state === "merged" && pr.postAtc && isPostAtcRenderable(pr.postAtc),
  );
  const autoRunKey = `${checkScopeKey}:${selectedAtcTarget.objectType}:${selectedAtcTarget.objectName}:${hasAuthoritativeMergedPostAtc ? "post" : "obj"}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-runs initial checks once per PR/object while never overwriting merged PR postAtc
  useEffect(() => {
    if (!autoRunChecks || !workspaceId || !environmentId || !hasDiffLoaded) return;
    if (
      (selectedAtcTarget.objectName === `PR_${prNumber}` && !pr) ||
      autoRunKeyRef.current === autoRunKey
    ) {
      return;
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || autoRunKeyRef.current === autoRunKey) return;
      autoRunKeyRef.current = autoRunKey;
      // Never auto-run single-object sap.atc.check when merged PR already has authoritative postAtc!
      if (initialAtcResult === undefined && !hasAuthoritativeMergedPostAtc) {
        void runAtc();
      }
      if (initialUnitResult === undefined && unitTestable) {
        void runUnit();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    autoRunChecks,
    autoRunKey,
    environmentId,
    hasAuthoritativeMergedPostAtc,
    hasDiffLoaded,
    initialAtcResult,
    initialUnitResult,
    pr,
    prNumber,
    runAtc,
    runUnit,
    selectedAtcTarget.objectName,
    unitTestable,
    workspaceId,
  ]);

  return {
    effectiveAtc,
    atcLoading: effAtcLoading,
    atcError: effAtcError,
    dismissAtcError: () => {
      setPostAtcRunError(null);
      manualAtc.dismiss();
    },
    atcVariants: availableVariants,
    atcVariantsLoading: variantsLoading,
    selectedAtcVariant: effectiveSelectedVariant,
    setSelectedAtcVariant: setUserSelectedVariant,
    ensureAtcVariantsLoaded,
    atcTargetObjects,
    selectedAtcTarget,
    setSelectedAtcTargetKey,
    runAtc,
    unitResult: unit.result,
    unitLoading: effUnitLoading,
    unitError: effUnitError,
    dismissUnitError: unit.dismiss,
    unitTargetObjects,
    selectedUnitTarget,
    setSelectedUnitTargetKey,
    unitTestable,
    runUnit,
  };
}
