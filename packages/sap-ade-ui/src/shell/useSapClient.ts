import { useState } from "react";
import {
  createSapApiClient,
  type SapApiClient,
  type SapConnectionConfig,
} from "../core/sapApiClient";

function connectionKey(connection: SapConnectionConfig): string {
  return `${connection.environmentId}\u0000${connection.httpBaseUrl}`;
}

export function useSapClient(connection: SapConnectionConfig): SapApiClient {
  const key = connectionKey(connection);
  const [binding, setBinding] = useState(() => ({
    key,
    client: createSapApiClient(connection),
  }));
  if (binding.key !== key) {
    setBinding({ key, client: createSapApiClient(connection) });
  }
  return binding.client;
}
