import { createContext, useContext, type ReactNode } from "react";
import type { SapHostAdapter, SapHostPrActionDeps } from "./types";

export const SapHostContext = createContext<SapHostAdapter | null>(null);

export interface SapHostProviderProps {
  readonly value: SapHostAdapter;
  readonly children: ReactNode;
}

export function SapHostProvider({ value, children }: SapHostProviderProps) {
  return <SapHostContext.Provider value={value}>{children}</SapHostContext.Provider>;
}

export function useOptionalSapHost(): SapHostAdapter | null {
  return useContext(SapHostContext);
}

export function useSapHost(): SapHostAdapter {
  const host = useContext(SapHostContext);
  if (host === null) {
    throw new Error(
      "useSapHost must be used within a SapHostProvider (or TestSapHostProvider in unit tests).",
    );
  }
  return host;
}

export function extractSapHostActionDeps(host: SapHostAdapter): SapHostPrActionDeps {
  return {
    readConnection: host.environment.readConnection,
    createClient: host.environment.createClient,
    ...(host.environment.invalidateNative !== undefined
      ? { invalidateNative: host.environment.invalidateNative }
      : {}),
    sendTurn: host.agent.sendTurn,
    hasOperateScope: host.environment.hasOperateScope,
  };
}
