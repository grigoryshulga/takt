// oxlint-disable effecttsgo/node-builtin-import -- Spawns the local read-only SAP sidecar over stdio JSON-RPC.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";

import type { SecretStorePort, SettingsPort, StoragePort } from "@sap-ade/core/ports";

import type { SapAdeSidecarResolution } from "./sidecarPath.ts";

export interface ProfileTransportOption {
  readonly number: string;
  readonly text: string;
}

export interface ProfileTransportOptionsResult {
  readonly transports: readonly ProfileTransportOption[];
  readonly limitReached: boolean;
}

export interface ListProfileTransportsDeps {
  readonly settings: Pick<SettingsPort, "get" | "getAll">;
  readonly storage: Pick<StoragePort, "get">;
  readonly secrets: Pick<SecretStorePort, "get">;
  readonly sidecar: SapAdeSidecarResolution;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const findProfile = async (
  deps: ListProfileTransportsDeps,
  profileId: string,
): Promise<Record<string, unknown> | null> => {
  const [settingsAll, sapSettings, sapProfilesV1] = await Promise.all([
    deps.settings.getAll().catch(() => ({}) as Record<string, unknown>),
    deps.storage.get("sap-settings").catch(() => undefined),
    deps.storage.get("sap-profiles-v1").catch(() => undefined),
  ]);

  const candidates: Array<unknown> = [
    settingsAll.profiles,
    isPlainRecord(sapSettings) ? sapSettings.profiles : undefined,
    sapProfilesV1,
  ];
  for (const collection of candidates) {
    if (Array.isArray(collection)) {
      const found = collection.find(
        (entry): entry is Record<string, unknown> => isPlainRecord(entry) && entry.id === profileId,
      );
      if (found !== undefined) return found;
    } else if (isPlainRecord(collection)) {
      const direct = collection[profileId];
      if (isPlainRecord(direct)) return { ...direct, id: profileId };
    }
  }
  return null;
};

const readCredentials = async (
  profile: Record<string, unknown>,
  secrets: Pick<SecretStorePort, "get">,
): Promise<{ readonly user: string; readonly password: string } | null> => {
  if (typeof profile.credentialKey === "string" && profile.credentialKey.length > 0) {
    const raw = await secrets.get(profile.credentialKey).catch(() => null);
    if (typeof raw === "string" && raw.length > 0) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (
          isPlainRecord(parsed) &&
          typeof parsed.user === "string" &&
          typeof parsed.password === "string"
        ) {
          return { user: parsed.user, password: parsed.password };
        }
      } catch {
        return null;
      }
    }
  }
  if (typeof profile.userFile === "string" && typeof profile.passwordFile === "string") {
    try {
      const user = NodeFS.readFileSync(profile.userFile, "utf8").trim();
      const password = NodeFS.readFileSync(profile.passwordFile, "utf8").trim();
      if (user.length > 0 && password.length > 0) return { user, password };
    } catch {
      return null;
    }
  }
  return null;
};

const parseSidecarTransportRows = (payload: unknown): ReadonlyArray<Record<string, unknown>> => {
  if (Array.isArray(payload)) {
    return payload.filter(isPlainRecord);
  }
  if (isPlainRecord(payload)) {
    if (Array.isArray(payload.transports)) {
      return payload.transports.filter(isPlainRecord);
    }
    if (Array.isArray(payload.data)) {
      return payload.data.filter(isPlainRecord);
    }
    if (Array.isArray(payload.content)) {
      const first = payload.content[0];
      if (isPlainRecord(first) && typeof first.text === "string") {
        try {
          return parseSidecarTransportRows(JSON.parse(first.text));
        } catch {
          return [];
        }
      }
    }
    if (payload.structuredContent !== undefined) {
      return parseSidecarTransportRows(payload.structuredContent);
    }
  }
  return [];
};

const callSidecarListTransports = (
  executable: string,
  env: NodeJS.ProcessEnv,
  status: "D" | "R",
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<ReadonlyArray<Record<string, unknown>>> =>
  new Promise((resolve, reject) => {
    const combinedSignal =
      signal !== undefined
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);

    if (combinedSignal.aborted) {
      reject(new Error("Запрос списка транспортов SAP был отменён."));
      return;
    }

    const child = NodeChildProcess.spawn(executable, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    child.stderr.resume();

    let settled = false;
    const lines = NodeReadline.createInterface({ input: child.stdout, crlfDelay: Infinity });

    const cleanup = () => {
      combinedSignal.removeEventListener("abort", onAbort);
      lines.close();
      try {
        child.stdin.end();
      } catch {
        // Pipe already closed.
      }
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const succeed = (rows: ReadonlyArray<Record<string, unknown>>) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(rows);
    };

    const onAbort = () => fail(new Error("Превышено время ожидания списка транспортов SAP."));
    combinedSignal.addEventListener("abort", onAbort, { once: true });

    child.once("error", () => {
      fail(new Error("Не удалось запустить адаптер SAP."));
    });
    child.once("exit", (code) => {
      if (!settled) {
        fail(new Error(`Адаптер SAP завершился до ответа (код ${code ?? "unknown"}).`));
      }
    });

    child.stdin.on("error", () => {});

    const writeMessage = (message: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    lines.on("line", (line) => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!isPlainRecord(parsed)) return;
      if (parsed.id === 1) {
        if (parsed.error !== undefined) {
          fail(new Error("Не удалось инициализировать адаптер SAP."));
          return;
        }
        writeMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
        writeMessage({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "sap_list_transports", arguments: { status } },
        });
        return;
      }
      if (parsed.id === 2) {
        if (parsed.error !== undefined) {
          const message =
            isPlainRecord(parsed.error) && typeof parsed.error.message === "string"
              ? parsed.error.message
              : "Не удалось получить список транспортов SAP.";
          fail(new Error(message));
          return;
        }
        if (isPlainRecord(parsed.result) && parsed.result.isError === true) {
          const content = Array.isArray(parsed.result.content) ? parsed.result.content[0] : null;
          const message =
            isPlainRecord(content) && typeof content.text === "string"
              ? content.text
              : "Не удалось получить список транспортов SAP.";
          fail(new Error(message));
          return;
        }
        succeed(parseSidecarTransportRows(parsed.result));
      }
    });

    writeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "sap-ade-t3-adapter", version: "0.5.0" },
      },
    });
  });

/**
 * Lists SAP transports directly against a configured profile before a worktree exists
 * (used by `/sap/new` after selecting a profile).
 */
export async function listTransportsForProfile(
  deps: ListProfileTransportsDeps,
  input: {
    readonly profileId: string;
    readonly status: "D" | "R";
    readonly signal?: AbortSignal | undefined;
  },
): Promise<ProfileTransportOptionsResult> {
  if (!deps.sidecar.available) {
    throw new Error("Адаптер SAP недоступен.");
  }
  const profile = await findProfile(deps, input.profileId);
  if (profile === null) {
    throw new Error("Выбранный профиль SAP не найден.");
  }
  const baseUrl = typeof profile.baseUrl === "string" ? profile.baseUrl.trim() : "";
  const system = typeof profile.system === "string" ? profile.system.trim() : "";
  const client = typeof profile.client === "string" ? profile.client.trim() : "";
  if (baseUrl.length === 0 || system.length === 0) {
    throw new Error("Профиль SAP настроен неполностью.");
  }
  const credentials = await readCredentials(profile, deps.secrets);
  if (credentials === null) {
    throw new Error("Не удалось прочитать учётные данные профиля SAP.");
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (
      upper === "SAP_USER" ||
      upper === "SAP_PASSWORD" ||
      upper === "SAP_USER_FILE" ||
      upper === "SAP_PASSWORD_FILE" ||
      upper === "SAP_ALLOWED_NAMESPACES"
    ) {
      delete env[key];
    }
  }
  env.SAP_BASE_URL = baseUrl;
  env.SAP_SYSTEM = system;
  if (client.length > 0) env.SAP_CLIENT = client;
  env.SAP_WRITE_ENABLED = "false";
  env.SAP_TIMEOUT_MS = "15000";
  env.SAP_USER = credentials.user;
  env.SAP_PASSWORD = credentials.password;

  const rows = await callSidecarListTransports(
    deps.sidecar.executable,
    env,
    input.status,
    input.signal,
  );

  const unique = new Map<string, ProfileTransportOption>();
  for (const row of rows) {
    if (typeof row.strkorr === "string" && row.strkorr.trim().length > 0) continue;
    const rawNumber =
      typeof row.trkorr === "string"
        ? row.trkorr
        : typeof row.number === "string"
          ? row.number
          : "";
    const number = rawNumber.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(number)) continue;
    const text =
      typeof row.text === "string"
        ? row.text
        : typeof row.description === "string"
          ? row.description
          : "";
    unique.set(number, { number, text });
  }

  return {
    transports: [...unique.values()],
    limitReached: rows.length >= 100,
  };
}
