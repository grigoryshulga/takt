import { useEffect, useState } from "react";
import {
  createSapApiClient,
  type SapApiClient,
  type SapConnectionConfig,
} from "../core/sapApiClient";

interface ConnectionRef {
  current: SapConnectionConfig;
}

interface SharedClientEntry {
  readonly client: SapApiClient;
  readonly configRef: ConnectionRef;
  refCount: number;
}

const sharedClients = new Map<string, SharedClientEntry>();

function connectionKey(connection: SapConnectionConfig): string {
  return `${connection.environmentId}\u0000${connection.httpBaseUrl}`;
}

function createProxyConnection(configRef: ConnectionRef): SapConnectionConfig {
  return {
    get environmentId() {
      return configRef.current.environmentId;
    },
    get httpBaseUrl() {
      return configRef.current.httpBaseUrl;
    },
    get getAuthHeaders() {
      return configRef.current.getAuthHeaders;
    },
    get getWsUrl() {
      return configRef.current.getWsUrl;
    },
    get query() {
      return configRef.current.query;
    },
    get credentials() {
      return configRef.current.credentials;
    },
    get getFocusedWorkspaceId() {
      return configRef.current.getFocusedWorkspaceId;
    },
    get getFocusedThreadId() {
      return configRef.current.getFocusedThreadId;
    },
  };
}

function getSharedEntry(key: string, connection: SapConnectionConfig): SharedClientEntry {
  const existing = sharedClients.get(key);
  if (existing) {
    existing.configRef.current = connection;
    return existing;
  }
  const configRef: ConnectionRef = { current: connection };
  const entry: SharedClientEntry = {
    client: createSapApiClient(createProxyConnection(configRef)),
    configRef,
    refCount: 0,
  };
  sharedClients.set(key, entry);
  return entry;
}

export function useSapClient(connection: SapConnectionConfig): SapApiClient {
  const key = connectionKey(connection);
  const [binding, setBinding] = useState(() => ({
    key,
    entry: getSharedEntry(key, connection),
  }));
  const current = binding.key === key ? binding : { key, entry: getSharedEntry(key, connection) };
  if (current !== binding) setBinding(current);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared client on the host's latest auth and ticket callbacks
  useEffect(() => {
    current.entry.configRef.current = connection;
  }, [connection, current]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ref-counts the shared client while this component is mounted
  useEffect(() => {
    const entry = current.entry;
    entry.refCount += 1;
    return () => {
      entry.refCount = Math.max(0, entry.refCount - 1);
      if (entry.refCount === 0 && sharedClients.get(current.key) === entry) {
        sharedClients.delete(current.key);
      }
    };
  }, [current]);

  return current.entry.client;
}
