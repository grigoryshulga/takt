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
  pendingEvict: boolean;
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

export function getSharedClientEntry(
  key: string,
  connection: SapConnectionConfig,
): SharedClientEntry {
  const existing = sharedClients.get(key);
  if (existing) {
    existing.pendingEvict = false;
    existing.configRef.current = connection;
    return existing;
  }
  const configRef: ConnectionRef = { current: connection };
  const entry: SharedClientEntry = {
    client: createSapApiClient(createProxyConnection(configRef)),
    configRef,
    refCount: 0,
    pendingEvict: false,
  };
  sharedClients.set(key, entry);
  return entry;
}

export function retainSharedClientEntry(
  key: string,
  entry: SharedClientEntry,
): { readonly canonical: SharedClientEntry; readonly switched: boolean } {
  const canonical = sharedClients.get(key);
  if (canonical && canonical !== entry) {
    canonical.pendingEvict = false;
    return { canonical, switched: true };
  }
  entry.pendingEvict = false;
  if (!canonical) {
    sharedClients.set(key, entry);
  }
  entry.refCount += 1;
  return { canonical: entry, switched: false };
}

export function releaseSharedClientEntry(key: string, entry: SharedClientEntry): void {
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0 && sharedClients.get(key) === entry) {
    entry.pendingEvict = true;
    queueMicrotask(() => {
      if (entry.pendingEvict && entry.refCount === 0 && sharedClients.get(key) === entry) {
        entry.pendingEvict = false;
        sharedClients.delete(key);
      }
    });
  }
}

export function useSapClient(connection: SapConnectionConfig): SapApiClient {
  const key = connectionKey(connection);
  const [binding, setBinding] = useState(() => ({
    key,
    entry: getSharedClientEntry(key, connection),
  }));
  const current =
    binding.key === key ? binding : { key, entry: getSharedClientEntry(key, connection) };
  if (current !== binding) setBinding(current);

  const currentKey = current.key;
  const currentEntry = current.entry;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shared client on the host's latest auth and ticket callbacks
  useEffect(() => {
    currentEntry.configRef.current = connection;
  }, [connection, currentEntry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ref-counts the shared client across StrictMode and remount cycles without duplicating sockets
  useEffect(() => {
    const retained = retainSharedClientEntry(currentKey, currentEntry);
    if (retained.switched) {
      // oxlint-disable-next-line react/set-state-in-effect -- reconciles a remounted consumer onto the canonical shared client entry
      setBinding({ key: currentKey, entry: retained.canonical });
      return;
    }
    return () => {
      releaseSharedClientEntry(currentKey, currentEntry);
    };
  }, [currentKey, currentEntry]);

  return currentEntry.client;
}
