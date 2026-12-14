// oxlint-disable effecttsgo/node-builtin-import -- Spawns the local read-only SAP sidecar over stdio JSON-RPC.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import type { SecretStorePort, SettingsPort, StoragePort } from "@sap-ade/core/ports";

import type { SapAdeGoHostClient } from "./goHostClient.ts";
import type { SapAdeWorkspacePort } from "./ports/workspaceT3.ts";
import type { SapAdeSidecarResolution } from "./sidecarPath.ts";

export interface ReadOnlyProfileDeps {
  readonly settings?: Pick<SettingsPort, "get" | "getAll"> | undefined;
  readonly storage?: Pick<StoragePort, "get"> | undefined;
  readonly goHost?: Pick<SapAdeGoHostClient, "settingsGetAll" | "rpcCall"> | undefined;
  readonly secrets: Pick<SecretStorePort, "get">;
  readonly sidecar: SapAdeSidecarResolution;
  readonly workspace?: Pick<SapAdeWorkspacePort, "listWorkspaces"> | undefined;
  readonly callTool?:
    | ((
        profile: ResolvedReadOnlyProfile,
        toolName: string,
        args: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Promise<unknown>)
    | undefined;
}

export interface ResolvedReadOnlyProfile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly user: string;
  readonly password: string;
}

const READ_ONLY_PROFILE_METHODS = new Set([
  "sap.table.data",
  "sap.view.openTable",
  "sap.repository.search",
  "sap.sourceSearch",
  "sap.classOverview",
  "sap.whereUsed",
  "sap.objectDetails",
  "sap.repository.source",
  "sap.repository.openSource",
]);

const DDIC_TYPES = ["TABL", "VIEW", "DTEL", "DOMA", "TTYP", "ENQU", "SHLP"] as const;
const MAX_PREVIEW_BYTES = 48 * 1024;

export function isReadOnlyProfileOverrideMethod(method: string): boolean {
  return READ_ONLY_PROFILE_METHODS.has(method);
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const findProfileRecord = async (
  deps: ReadOnlyProfileDeps,
  profileId: string,
): Promise<Record<string, unknown> | null> => {
  const [settingsAll, sapSettings, sapProfilesV1, goSettings] = await Promise.all([
    deps.settings?.getAll().catch(() => ({}) as Record<string, unknown>) ?? Promise.resolve({}),
    deps.storage?.get("sap-settings").catch(() => undefined) ?? Promise.resolve(undefined),
    deps.storage?.get("sap-profiles-v1").catch(() => undefined) ?? Promise.resolve(undefined),
    deps.goHost?.settingsGetAll().catch(() => ({}) as Record<string, unknown>) ??
      Promise.resolve({}),
  ]);

  const candidates: Array<unknown> = [
    isPlainRecord(settingsAll) ? settingsAll.profiles : undefined,
    isPlainRecord(sapSettings) ? sapSettings.profiles : undefined,
    sapProfilesV1,
    isPlainRecord(goSettings) ? goSettings.profiles : undefined,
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

const parseToolResult = (payload: unknown): unknown => {
  if (isPlainRecord(payload)) {
    if (payload.structuredContent !== undefined) return payload.structuredContent;
    if (Array.isArray(payload.content)) {
      const first = payload.content[0];
      if (isPlainRecord(first) && typeof first.text === "string") {
        try {
          return JSON.parse(first.text);
        } catch {
          return first.text;
        }
      }
    }
  }
  return payload;
};

const buildReadOnlyEnv = (profile: ResolvedReadOnlyProfile): NodeJS.ProcessEnv => {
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
  env.SAP_BASE_URL = profile.baseUrl;
  env.SAP_SYSTEM = profile.system;
  if (profile.client.length > 0) env.SAP_CLIENT = profile.client;
  env.SAP_WRITE_ENABLED = "false";
  env.SAP_TIMEOUT_MS = "30000";
  env.SAP_USER = profile.user;
  env.SAP_PASSWORD = profile.password;
  return env;
};

const callSidecarReadOnlyTool = (
  executable: string,
  profile: ResolvedReadOnlyProfile,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const combinedSignal =
      signal !== undefined
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);

    if (combinedSignal.aborted) {
      reject(new Error("Запрос SAP отменён."));
      return;
    }

    const child = NodeChildProcess.spawn(executable, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: buildReadOnlyEnv(profile),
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
      if (!child.killed) child.kill("SIGTERM");
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const succeed = (value: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onAbort = () => fail(new Error("Превышено время ожидания чтения SAP."));
    combinedSignal.addEventListener("abort", onAbort, { once: true });

    child.once("error", () => fail(new Error("Не удалось запустить адаптер SAP.")));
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
          params: { name: toolName, arguments: args },
        });
        return;
      }
      if (parsed.id === 2) {
        if (parsed.error !== undefined) {
          const message =
            isPlainRecord(parsed.error) && typeof parsed.error.message === "string"
              ? parsed.error.message
              : "Операция чтения SAP не выполнена.";
          fail(new Error(message));
          return;
        }
        if (isPlainRecord(parsed.result) && parsed.result.isError === true) {
          const content = Array.isArray(parsed.result.content) ? parsed.result.content[0] : null;
          let message =
            isPlainRecord(content) && typeof content.text === "string"
              ? content.text
              : "Операция чтения SAP не выполнена.";
          try {
            const parsedErr: unknown = JSON.parse(message);
            if (isPlainRecord(parsedErr) && typeof parsedErr.message === "string") {
              message = parsedErr.message;
            }
          } catch {
            // Keep raw text.
          }
          fail(new Error(message));
          return;
        }
        succeed(parseToolResult(parsed.result));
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

const resolveReadOnlyProfile = async (
  deps: ReadOnlyProfileDeps,
  profileId: string,
): Promise<ResolvedReadOnlyProfile> => {
  if (!deps.callTool && !deps.sidecar.available) {
    throw new Error("Адаптер SAP недоступен.");
  }
  const raw = await findProfileRecord(deps, profileId);
  if (raw === null) {
    throw new Error(`Профиль SAP «${profileId}» не найден.`);
  }
  if (raw.verification === "unverified") {
    throw new Error("Проверьте выбранный профиль в настройках SAP перед чтением.");
  }
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const system = typeof raw.system === "string" ? raw.system.trim() : "";
  const client = typeof raw.client === "string" ? raw.client.trim() : "";
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : system;
  if (baseUrl.length === 0 || system.length === 0) {
    throw new Error("Профиль SAP настроен неполностью.");
  }
  const credentials = await readCredentials(raw, deps.secrets);
  if (credentials === null) {
    throw new Error("Не удалось прочитать учётные данные профиля SAP.");
  }
  return {
    id: profileId,
    label,
    system,
    client,
    baseUrl,
    user: credentials.user,
    password: credentials.password,
  };
};

const normalizeCatalog = (
  reply: unknown,
): { readonly entries: readonly Record<string, unknown>[]; readonly limitReached: boolean } => {
  if (!isPlainRecord(reply) || !Array.isArray(reply.objects)) {
    return { entries: [], limitReached: false };
  }
  const seen = new Map<string, Record<string, unknown>>();
  for (const row of reply.objects) {
    if (!isPlainRecord(row)) continue;
    const type = typeof row.type === "string" ? row.type.trim().toUpperCase() : "";
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!type || !name) continue;
    const key = `${type}:${name}`;
    if (!seen.has(key)) {
      seen.set(key, {
        type,
        name,
        packageName: typeof row.devclass === "string" ? row.devclass.trim() : "",
        description: typeof row.description === "string" ? row.description.trim() : "",
      });
    }
  }
  return {
    entries: [...seen.values()],
    limitReached: reply.limitReached === true,
  };
};

const mapSourceTarget = (
  object: unknown,
  method: unknown,
): { readonly args: Record<string, unknown>; readonly expectedName: string } => {
  const rec = isPlainRecord(object) ? object : {};
  const rawType = typeof rec.type === "string" ? rec.type.trim().toUpperCase() : "";
  const name = typeof rec.name === "string" ? rec.name.trim().toUpperCase() : "";
  const type =
    rawType === "CLAS"
      ? "CLASS"
      : rawType === "INTF"
        ? "INTERFACE"
        : rawType === "PROG"
          ? "REPORT"
          : rawType === "INCL"
            ? "INCLUDE"
            : rawType === "FUNC"
              ? "FUNCTION"
              : rawType;
  const normalizedMethod =
    typeof method === "string" && method.trim().length > 0
      ? method.trim().toUpperCase()
      : undefined;
  return {
    args: {
      type,
      name,
      ...(normalizedMethod ? { method: normalizedMethod } : {}),
      ...(type === "FUNCTION" ? { state: "ACTIVE" } : {}),
    },
    expectedName: normalizedMethod ? `${name}.${normalizedMethod}` : name,
  };
};

const defaultTableFields = (definition: unknown): readonly string[] | undefined => {
  if (!isPlainRecord(definition) || !Array.isArray(definition.fields)) return undefined;
  const names = definition.fields
    .map((field) =>
      isPlainRecord(field) && typeof field.fieldname === "string" ? field.fieldname : "",
    )
    .filter(Boolean);
  return names.length > 0 ? names.slice(0, 16) : undefined;
};

const safeFileName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "object";

export async function executeReadOnlyProfileRpc(
  deps: ReadOnlyProfileDeps,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const profileId = typeof params.profileId === "string" ? params.profileId.trim() : "";
  if (!profileId) {
    throw new Error("Укажите профиль SAP для чтения.");
  }
  const profile = await resolveReadOnlyProfile(deps, profileId);
  const callTool = (toolName: string, args: Record<string, unknown>) =>
    deps.callTool
      ? deps.callTool(profile, toolName, args, signal)
      : callSidecarReadOnlyTool(deps.sidecar.executable, profile, toolName, args, signal);

  switch (method) {
    case "sap.table.data": {
      const table = typeof params.name === "string" ? params.name.trim().toUpperCase() : "";
      if (!table) throw new Error("Укажите имя таблицы SAP.");
      const where =
        typeof params.where === "string" && params.where.trim() ? params.where.trim() : undefined;
      const maxRows = typeof params.maxRows === "number" ? params.maxRows : undefined;
      const fields = Array.isArray(params.fields) ? params.fields : undefined;
      const [definition, data] = await Promise.all([
        callTool("sap_table_definition", { name: table }),
        callTool("sap_table_data", {
          table,
          ...(fields && fields.length > 0 ? { fields } : {}),
          ...(where ? { where } : {}),
          ...(maxRows !== undefined ? { maxRows } : {}),
        }),
      ]);
      return {
        definition,
        data,
        profileId: profile.id,
        system: profile.system,
        client: profile.client,
        profileLabel: profile.label,
      };
    }

    case "sap.view.openTable": {
      const table = typeof params.name === "string" ? params.name.trim().toUpperCase() : "";
      if (!table) throw new Error("Укажите имя таблицы SAP.");
      const mode = params.mode === "struct" ? "struct" : "data";
      const where =
        typeof params.where === "string" && params.where.trim() ? params.where.trim() : undefined;
      const maxRows = typeof params.maxRows === "number" ? params.maxRows : 100;
      const fields = Array.isArray(params.fields) ? params.fields : undefined;
      const definition = await callTool("sap_table_definition", { name: table });
      let data: unknown;
      let tooLarge = false;
      if (mode !== "struct") {
        try {
          const requestedFields =
            fields && fields.length > 0 ? fields : defaultTableFields(definition);
          data = await callTool("sap_table_data", {
            table,
            ...(requestedFields ? { fields: requestedFields } : {}),
            ...(where ? { where } : {}),
            maxRows,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/RESPONSE_TOO_LARGE/i.test(message)) {
            tooLarge = true;
          } else {
            throw error;
          }
        }
      }
      const description =
        isPlainRecord(definition) && typeof definition.description === "string"
          ? definition.description
          : "";
      return {
        viewId: "",
        path: "",
        ...(tooLarge ? { tooLarge: true } : {}),
        document: {
          viewKind: "table",
          kind: mode === "struct" ? "structure" : "table",
          tableName: table,
          description,
          mode,
          definition,
          ...(data !== undefined ? { data } : {}),
          ...(tooLarge ? { tooLarge: true } : {}),
          where: where ?? "",
          maxRows,
          profileId: profile.id,
          system: profile.system,
          client: profile.client,
          profileLabel: profile.label,
        },
      };
    }

    case "sap.repository.search": {
      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (!query) throw new Error("Введите имя или маску объекта SAP.");
      const type =
        typeof params.type === "string" && params.type.trim()
          ? params.type.trim().toUpperCase()
          : undefined;
      const typeGroup = params.typeGroup === "DDIC" ? "DDIC" : undefined;
      if (typeGroup === "DDIC") {
        const merged = new Map<string, Record<string, unknown>>();
        let limitReached = false;
        for (const ddicType of DDIC_TYPES) {
          const page = normalizeCatalog(
            await callTool("sap_search_objects", { query, type: ddicType, limit: 200 }),
          );
          limitReached = limitReached || page.limitReached;
          for (const entry of page.entries) {
            merged.set(`${String(entry.type)}:${String(entry.name)}`, entry);
          }
        }
        const items = [...merged.values()].sort(
          (a, b) =>
            String(a.name).localeCompare(String(b.name)) ||
            String(a.type).localeCompare(String(b.type)),
        );
        return {
          items: items.slice(0, 200),
          entries: items.slice(0, 200),
          limitReached: limitReached || items.length > 200,
        };
      }
      return normalizeCatalog(
        await callTool("sap_search_objects", {
          query,
          ...(type ? { type } : {}),
          limit: 100,
        }),
      );
    }

    case "sap.sourceSearch": {
      const query = typeof params.query === "string" ? params.query : "";
      const packages = Array.isArray(params.packages)
        ? params.packages.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : [];
      if (!query.trim() || packages.length === 0) {
        throw new Error("Укажите строку поиска и пакеты SAP.");
      }
      const reply = await callTool("sap_source_search", {
        query,
        packages: packages.map((p) => p.trim().toUpperCase()),
        regex: params.regex === true,
        ...(typeof params.maxResults === "number" ? { maxResults: params.maxResults } : {}),
      });
      if (isPlainRecord(reply) && Array.isArray(reply.matches)) {
        return {
          ...reply,
          matches: reply.matches.map((match) =>
            isPlainRecord(match) &&
            typeof match.line === "number" &&
            Number.isSafeInteger(match.line)
              ? { ...match, lineNumber: match.line + 1 }
              : match,
          ),
        };
      }
      return reply;
    }

    case "sap.classOverview": {
      const name = typeof params.name === "string" ? params.name.trim().toUpperCase() : "";
      if (!name) throw new Error("Укажите имя класса или интерфейса SAP.");
      return await callTool("sap_class_overview", { name });
    }

    case "sap.whereUsed": {
      const name = typeof params.name === "string" ? params.name.trim().toUpperCase() : "";
      if (!name) throw new Error("Укажите имя объекта SAP.");
      return await callTool("sap_where_used", {
        name,
        ...(typeof params.maxResults === "number" ? { maxResults: params.maxResults } : {}),
        ...(typeof params.contextLines === "number" ? { contextLines: params.contextLines } : {}),
      });
    }

    case "sap.objectDetails": {
      const obj = isPlainRecord(params.object) ? params.object : {};
      const type = typeof obj.type === "string" ? obj.type.trim().toUpperCase() : "";
      const name = typeof obj.name === "string" ? obj.name.trim().toUpperCase() : "";
      if (!type || !name) throw new Error("Укажите тип и имя объекта SAP.");
      if (type === "MSAG") {
        const language =
          typeof params.language === "string" && /^[A-Z0-9]$/i.test(params.language)
            ? params.language.toUpperCase()
            : "R";
        const reply = await callTool("sap_read_message_class", { name, language });
        const messages =
          isPlainRecord(reply) && Array.isArray(reply.messages) ? reply.messages : [];
        return {
          type,
          name,
          language,
          ...(isPlainRecord(reply) && typeof reply.description === "string"
            ? { description: reply.description }
            : {}),
          attributes: [{ label: "Язык", value: language }],
          sections: [
            {
              title: "Сообщения",
              total: messages.length,
              entries: messages.map((msg) => {
                const m = isPlainRecord(msg) ? msg : {};
                return {
                  name: String(m.number ?? m.msgnr ?? ""),
                  detail: "",
                  description: String(m.text ?? ""),
                };
              }),
            },
          ],
        };
      }
      if (type === "TABL" || type === "VIEW" || type === "STRU" || type === "STRUCTURE") {
        const def = await callTool("sap_table_definition", { name });
        const fields = isPlainRecord(def) && Array.isArray(def.fields) ? def.fields : [];
        return {
          type,
          name,
          ...(isPlainRecord(def) && typeof def.description === "string"
            ? { description: def.description }
            : {}),
          ...(isPlainRecord(def) && typeof def.packageName === "string"
            ? { packageName: def.packageName }
            : {}),
          attributes: [],
          sections: [
            {
              title: "Поля",
              total: fields.length,
              entries: fields.map((field) => {
                const f = isPlainRecord(field) ? field : {};
                return {
                  name: String(f.fieldname ?? ""),
                  detail: [f.datatype, f.leng ? `(${String(f.leng)})` : ""]
                    .filter(Boolean)
                    .join(""),
                  description: String(f.description ?? ""),
                };
              }),
            },
          ],
        };
      }
      const ddic = await callTool("sap_read_ddic", { type, name });
      const rec = isPlainRecord(ddic) ? ddic : {};
      return {
        type,
        name,
        ...(typeof rec.description === "string" ? { description: rec.description } : {}),
        ...(typeof rec.packageName === "string" ? { packageName: rec.packageName } : {}),
        attributes: Object.entries(rec)
          .filter(
            ([key, val]) =>
              !["type", "name", "description", "packageName", "fields", "values"].includes(key) &&
              (typeof val === "string" || typeof val === "number" || typeof val === "boolean"),
          )
          .map(([label, val]) => ({ label, value: String(val) })),
        sections: [],
      };
    }

    case "sap.repository.source": {
      const target = mapSourceTarget(params.object, params.method);
      const reply = await callTool("sap_read_source", target.args);
      const lines =
        isPlainRecord(reply) && Array.isArray(reply.lines)
          ? reply.lines.filter((line): line is string => typeof line === "string")
          : [];
      let bytes = 0;
      let included = 0;
      for (const line of lines) {
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > MAX_PREVIEW_BYTES) break;
        included += 1;
      }
      return {
        code: lines.slice(0, included).join("\n"),
        truncated: included < lines.length,
      };
    }

    case "sap.repository.openSource": {
      const target = mapSourceTarget(params.object, params.method);
      const reply = await callTool("sap_read_source", target.args);
      const lines =
        isPlainRecord(reply) && Array.isArray(reply.lines)
          ? reply.lines.filter((line): line is string => typeof line === "string")
          : [];
      const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId : "";
      let workspacePath: string | null = null;
      if (workspaceId && deps.workspace) {
        const { workspaces } = await deps.workspace.listWorkspaces();
        const found = workspaces.find((entry) => entry.id === workspaceId);
        workspacePath = found?.path ?? null;
      }
      if (!workspacePath) {
        throw new Error("Не удалось определить каталог worktree для сохранения read-only снимка.");
      }
      const diffDir = NodePath.join(workspacePath, ".sap-ade-diffs");
      NodeFS.mkdirSync(diffDir, { recursive: true });
      const filename = `${safeFileName(target.expectedName)}-${profile.system}-${profile.client}-${NodeCrypto.randomUUID()}.abap`;
      const relPath = `.sap-ade-diffs/${filename}`;
      const absPath = NodePath.join(diffDir, filename);
      NodeFS.writeFileSync(absPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o400 });
      try {
        NodeFS.chmodSync(absPath, 0o400);
      } catch {
        // Mode already applied at creation.
      }
      return { path: relPath };
    }

    default:
      throw new Error(`Чтение с профилем не поддерживается для метода ${method}.`);
  }
}
