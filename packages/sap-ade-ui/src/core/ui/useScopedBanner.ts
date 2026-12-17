import { useCallback, useRef, useState } from "react";

interface ScopedRecordEntry<T> {
  readonly value: T;
  readonly scopeKey: string;
  readonly seq: number;
}

export interface ScopedRecord<T> {
  readonly value: T | null;
  readonly seq: number;
  set(nextValue: T | null, scopeKeyOverride?: string | undefined): void;
  clear(): void;
}

export function useScopedRecord<T>(scopeKey: string): ScopedRecord<T> {
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey);
  const [state, setState] = useState<ScopedRecordEntry<T> | null>(null);
  const seqRef = useRef(0);

  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    if (state !== null && state.scopeKey !== scopeKey) {
      setState(null);
    }
  }

  const set = useCallback(
    (nextValue: T | null, scopeKeyOverride?: string | undefined) => {
      if (nextValue === null) {
        setState(null);
        return;
      }
      seqRef.current += 1;
      setState({
        value: nextValue,
        scopeKey: scopeKeyOverride ?? scopeKey,
        seq: seqRef.current,
      });
    },
    [scopeKey],
  );

  const clear = useCallback(() => {
    setState(null);
  }, []);

  const active = state !== null && state.scopeKey === scopeKey ? state : null;

  return {
    value: active ? active.value : null,
    seq: active ? active.seq : 0,
    set,
    clear,
  };
}

export interface ScopedBanner {
  readonly value: string;
  readonly seq: number;
  set(nextValue: string, scopeKeyOverride?: string | undefined): void;
  clear(): void;
}

export function useScopedBanner(scopeKey: string): ScopedBanner {
  const { value, seq, set: setRecord, clear } = useScopedRecord<string>(scopeKey);

  const set = useCallback(
    (nextValue: string, scopeKeyOverride?: string | undefined) => {
      setRecord(nextValue ? nextValue : null, scopeKeyOverride);
    },
    [setRecord],
  );

  return {
    value: value ?? "",
    seq,
    set,
    clear,
  };
}
