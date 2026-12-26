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

const READ_ONLY_METHODS = new Set([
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
const STRIPPED_ENV = new Set([
  "SAP_USER",
  "SAP_PASSWORD",
  "SAP_USER_FILE",
  "SAP_PASSWORD_FILE",
  "SAP_ALLOWED_NAMESPACES",
]);
const SOURCE_TYPES: Record<string, string> = {
  CLAS: "CLASS",
  INTF: "INTERFACE",
  PROG: "REPORT",
  INCL: "INCLUDE",
  FUNC: "FUNCTION",
};

export const isReadOnlyProfileOverrideMethod = (method: string): boolean =>
  READ_ONLY_METHODS.has(method);
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export function parseSidecarToolResult(payload: unknown): unknown {
  if (!isRec(payload)) return payload;
  if (payload.structuredContent !== undefined) return payload.structuredContent;
  const first = Array.isArray(payload.content) ? payload.content[0] : undefined;
  if (isRec(first) && typeof first.text === "string") {
    try {
      return JSON.parse(first.text);
    } catch {
      return first.text;
    }
  }
  return payload;
}

export async function resolveReadOnlyProfile(
  deps: Pick<
    ReadOnlyProfileDeps,
    "settings" | "storage" | "goHost" | "secrets" | "sidecar" | "callTool"
  >,
  profileId: string,
  options?: { readonly allowUnverified?: boolean },
): Promise<ResolvedReadOnlyProfile> {
  if (!deps.callTool && !deps.sidecar.available) throw new Error("Адаптер SAP недоступен.");
  const [sAll, sSet, sProf, gSet] = await Promise.all([
    deps.settings?.getAll().catch(() => ({})) ?? Promise.resolve({}),
    deps.storage?.get("sap-settings").catch(() => undefined) ?? Promise.resolve(undefined),
    deps.storage?.get("sap-profiles-v1").catch(() => undefined) ?? Promise.resolve(undefined),
    deps.goHost?.settingsGetAll().catch(() => ({})) ?? Promise.resolve({}),
  ]);
  let raw: Record<string, unknown> | null = null;
  for (const col of [
    isRec(sAll) ? sAll.profiles : undefined,
    isRec(sSet) ? sSet.profiles : undefined,
    sProf,
    isRec(gSet) ? gSet.profiles : undefined,
  ]) {
    if (Array.isArray(col))
      raw = col.find((e): e is Record<string, unknown> => isRec(e) && e.id === profileId) ?? null;
    else if (isRec(col) && isRec(col[profileId]))
      raw = { ...(col[profileId] as Record<string, unknown>), id: profileId };
    if (raw) break;
  }
  if (!raw) throw new Error(`Профиль SAP «${profileId}» не найден.`);
  if (!options?.allowUnverified && raw.verification === "unverified")
    throw new Error("Проверьте выбранный профиль в настройках SAP перед чтением.");
  const baseUrl = str(raw.baseUrl);
  const system = str(raw.system);
  const client = str(raw.client);
  if (!baseUrl || !system) throw new Error("Профиль SAP настроен неполностью.");

  let creds: { user: string; password: string } | null = null;
  if (str(raw.credentialKey)) {
    const secret = await deps.secrets.get(str(raw.credentialKey)).catch(() => null);
    if (secret) {
      try {
        const p: unknown = JSON.parse(secret);
        if (isRec(p) && typeof p.user === "string" && typeof p.password === "string")
          creds = { user: p.user, password: p.password };
      } catch {}
    }
  } else if (typeof raw.userFile === "string" && typeof raw.passwordFile === "string") {
    try {
      const user = NodeFS.readFileSync(raw.userFile, "utf8").trim();
      const password = NodeFS.readFileSync(raw.passwordFile, "utf8").trim();
      if (user && password) creds = { user, password };
    } catch {}
  }
  if (!creds) throw new Error("Не удалось прочитать учётные данные профиля SAP.");
  return { id: profileId, label: str(raw.label) || system, system, client, baseUrl, ...creds };
}

export function callSidecarReadOnlyTool(
  executable: string,
  profile: ResolvedReadOnlyProfile,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const combined = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    if (combined.aborted) return reject(new Error("Запрос SAP отменён."));
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(env)) if (STRIPPED_ENV.has(k.toUpperCase())) delete env[k];
    Object.assign(env, {
      SAP_BASE_URL: profile.baseUrl,
      SAP_SYSTEM: profile.system,
      SAP_WRITE_ENABLED: "false",
      SAP_TIMEOUT_MS: String(timeoutMs),
      SAP_USER: profile.user,
      SAP_PASSWORD: profile.password,
      ...(profile.client ? { SAP_CLIENT: profile.client } : {}),
    });
    const child = NodeChildProcess.spawn(executable, [], {
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    child.stderr.resume();
    let settled = false;
    const lines = NodeReadline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const done = (err: Error | null, val?: unknown) => {
      if (settled) return;
      settled = true;
      combined.removeEventListener("abort", onAbort);
      lines.close();
      try {
        child.stdin.end();
      } catch {}
      if (!child.killed) child.kill("SIGTERM");
      if (err) reject(err);
      else resolve(val);
    };
    const onAbort = () => done(new Error("Превышено время ожидания чтения SAP."));
    combined.addEventListener("abort", onAbort, { once: true });
    child.once("error", () => done(new Error("Не удалось запустить адаптер SAP.")));
    child.once("exit", (c) =>
      done(new Error(`Адаптер SAP завершился до ответа (код ${c ?? "unknown"}).`)),
    );
    child.stdin.on("error", () => {});
    const send = (m: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(m)}\n`);

    lines.on("line", (line) => {
      if (!line.trim()) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRec(parsed)) return;
      if (parsed.id === 1) {
        if (parsed.error !== undefined)
          return done(new Error("Не удалось инициализировать адаптер SAP."));
        send({ jsonrpc: "2.0", method: "notifications/initialized" });
        send({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        });
      } else if (parsed.id === 2) {
        if (parsed.error !== undefined)
          return done(
            new Error(
              isRec(parsed.error) && typeof parsed.error.message === "string"
                ? parsed.error.message
                : "Операция чтения SAP не выполнена.",
            ),
          );
        if (isRec(parsed.result) && parsed.result.isError === true) {
          const first = Array.isArray(parsed.result.content) ? parsed.result.content[0] : null;
          let msg =
            isRec(first) && typeof first.text === "string"
              ? first.text
              : "Операция чтения SAP не выполнена.";
          try {
            const p: unknown = JSON.parse(msg);
            if (isRec(p) && typeof p.message === "string") msg = p.message;
          } catch {}
          return done(new Error(msg));
        }
        done(null, parseSidecarToolResult(parsed.result));
      }
    });
    send({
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
}

const normCatalog = (reply: unknown) => {
  if (!isRec(reply) || !Array.isArray(reply.objects))
    return { entries: [] as Record<string, unknown>[], limitReached: false };
  const seen = new Map<string, Record<string, unknown>>();
  for (const r of reply.objects) {
    if (!isRec(r)) continue;
    const type = str(r.type).toUpperCase();
    const name = str(r.name);
    if (type && name && !seen.has(`${type}:${name}`))
      seen.set(`${type}:${name}`, {
        type,
        name,
        packageName: str(r.devclass),
        description: str(r.description),
      });
  }
  return { entries: [...seen.values()], limitReached: reply.limitReached === true };
};

export async function executeReadOnlyProfileRpc(
  deps: ReadOnlyProfileDeps,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const profileId = str(params.profileId);
  if (!profileId) throw new Error("Укажите профиль SAP для чтения.");
  const profile = await resolveReadOnlyProfile(deps, profileId);
  const call = (tool: string, args: Record<string, unknown>) =>
    deps.callTool
      ? deps.callTool(profile, tool, args, signal)
      : callSidecarReadOnlyTool(deps.sidecar.executable, profile, tool, args, signal);
  const meta = {
    profileId: profile.id,
    system: profile.system,
    client: profile.client,
    profileLabel: profile.label,
  };

  if (method === "sap.table.data" || method === "sap.view.openTable") {
    const table = str(params.name).toUpperCase();
    if (!table) throw new Error("Укажите имя таблицы SAP.");
    const where = str(params.where) || undefined;
    const fields =
      Array.isArray(params.fields) && params.fields.length > 0 ? params.fields : undefined;
    if (method === "sap.table.data") {
      const [definition, data] = await Promise.all([
        call("sap_table_definition", { name: table }),
        call("sap_table_data", {
          table,
          ...(fields ? { fields } : {}),
          ...(where ? { where } : {}),
          ...(typeof params.maxRows === "number" ? { maxRows: params.maxRows } : {}),
        }),
      ]);
      return { definition, data, ...meta };
    }
    const mode = params.mode === "struct" ? "struct" : "data";
    const maxRows = typeof params.maxRows === "number" ? params.maxRows : 100;
    const definition = await call("sap_table_definition", { name: table });
    let data: unknown;
    let tooLarge = false;
    if (mode !== "struct") {
      const defFields =
        isRec(definition) && Array.isArray(definition.fields)
          ? definition.fields
              .map((f) => (isRec(f) ? str(f.fieldname) : ""))
              .filter(Boolean)
              .slice(0, 16)
          : undefined;
      try {
        data = await call("sap_table_data", {
          table,
          ...((fields ?? (defFields?.length ? defFields : undefined))
            ? { fields: fields ?? defFields }
            : {}),
          ...(where ? { where } : {}),
          maxRows,
        });
      } catch (e) {
        if (/RESPONSE_TOO_LARGE/i.test(e instanceof Error ? e.message : String(e))) tooLarge = true;
        else throw e;
      }
    }
    return {
      viewId: "",
      path: "",
      ...(tooLarge ? { tooLarge: true } : {}),
      document: {
        viewKind: "table",
        kind: mode === "struct" ? "structure" : "table",
        tableName: table,
        description: isRec(definition) ? str(definition.description) : "",
        mode,
        definition,
        ...(data !== undefined ? { data } : {}),
        ...(tooLarge ? { tooLarge: true } : {}),
        where: where ?? "",
        maxRows,
        ...meta,
      },
    };
  }
  if (method === "sap.repository.search") {
    const query = str(params.query);
    if (!query) throw new Error("Введите имя или маску объекта SAP.");
    if (params.typeGroup === "DDIC") {
      const merged = new Map<string, Record<string, unknown>>();
      let limitReached = false;
      for (const t of DDIC_TYPES) {
        const page = normCatalog(await call("sap_search_objects", { query, type: t, limit: 200 }));
        limitReached ||= page.limitReached;
        for (const e of page.entries) merged.set(`${String(e.type)}:${String(e.name)}`, e);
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
    const type = str(params.type).toUpperCase() || undefined;
    return normCatalog(
      await call("sap_search_objects", { query, ...(type ? { type } : {}), limit: 100 }),
    );
  }
  if (method === "sap.sourceSearch") {
    const query = typeof params.query === "string" ? params.query : "";
    const packages = Array.isArray(params.packages) ? params.packages.map(str).filter(Boolean) : [];
    if (!query.trim() || packages.length === 0)
      throw new Error("Укажите строку поиска и пакеты SAP.");
    const reply = await call("sap_source_search", {
      query,
      packages: packages.map((p) => p.toUpperCase()),
      regex: params.regex === true,
      ...(typeof params.maxResults === "number" ? { maxResults: params.maxResults } : {}),
    });
    return isRec(reply) && Array.isArray(reply.matches)
      ? {
          ...reply,
          matches: reply.matches.map((m) =>
            isRec(m) && typeof m.line === "number" && Number.isSafeInteger(m.line)
              ? { ...m, lineNumber: m.line + 1 }
              : m,
          ),
        }
      : reply;
  }
  if (method === "sap.classOverview" || method === "sap.whereUsed") {
    const name = str(params.name).toUpperCase();
    if (!name) throw new Error("Укажите имя объекта SAP.");
    return method === "sap.classOverview"
      ? call("sap_class_overview", { name })
      : call("sap_where_used", {
          name,
          ...(typeof params.maxResults === "number" ? { maxResults: params.maxResults } : {}),
          ...(typeof params.contextLines === "number" ? { contextLines: params.contextLines } : {}),
        });
  }
  if (method === "sap.objectDetails") {
    const obj = isRec(params.object) ? params.object : {};
    const type = str(obj.type).toUpperCase();
    const name = str(obj.name).toUpperCase();
    if (!type || !name) throw new Error("Укажите тип и имя объекта SAP.");
    if (type === "MSAG") {
      const language =
        typeof params.language === "string" && /^[A-Z0-9]$/i.test(params.language)
          ? params.language.toUpperCase()
          : "R";
      const r = await call("sap_read_message_class", { name, language });
      const msgs = isRec(r) && Array.isArray(r.messages) ? r.messages : [];
      return {
        type,
        name,
        language,
        ...(isRec(r) && typeof r.description === "string" ? { description: r.description } : {}),
        attributes: [{ label: "Язык", value: language }],
        sections: [
          {
            title: "Сообщения",
            total: msgs.length,
            entries: msgs.map((m) => ({
              name: String(isRec(m) ? (m.number ?? m.msgnr ?? "") : ""),
              detail: "",
              description: String(isRec(m) ? (m.text ?? "") : ""),
            })),
          },
        ],
      };
    }
    if (["TABL", "VIEW", "STRU", "STRUCTURE"].includes(type)) {
      const def = await call("sap_table_definition", { name });
      const flds = isRec(def) && Array.isArray(def.fields) ? def.fields : [];
      return {
        type,
        name,
        ...(isRec(def) && typeof def.description === "string"
          ? { description: def.description }
          : {}),
        ...(isRec(def) && typeof def.packageName === "string"
          ? { packageName: def.packageName }
          : {}),
        attributes: [],
        sections: [
          {
            title: "Поля",
            total: flds.length,
            entries: flds.map((f) => ({
              name: String(isRec(f) ? (f.fieldname ?? "") : ""),
              detail: isRec(f)
                ? [f.datatype, f.leng ? `(${String(f.leng)})` : ""].filter(Boolean).join("")
                : "",
              description: String(isRec(f) ? (f.description ?? "") : ""),
            })),
          },
        ],
      };
    }
    const rec = isRec(await call("sap_read_ddic", { type, name }))
      ? ((await call("sap_read_ddic", { type, name })) as Record<string, unknown>)
      : {};
    return {
      type,
      name,
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.packageName === "string" ? { packageName: rec.packageName } : {}),
      attributes: Object.entries(rec)
        .filter(
          ([k, v]) =>
            !["type", "name", "description", "packageName", "fields", "values"].includes(k) &&
            (typeof v === "string" || typeof v === "number" || typeof v === "boolean"),
        )
        .map(([label, val]) => ({ label, value: String(val) })),
      sections: [],
    };
  }
  if (method === "sap.repository.source" || method === "sap.repository.openSource") {
    const obj = isRec(params.object) ? params.object : {};
    const rawType = str(obj.type).toUpperCase();
    const type = SOURCE_TYPES[rawType] ?? rawType;
    const name = str(obj.name).toUpperCase();
    const m = str(params.method).toUpperCase() || undefined;
    const reply = await call("sap_read_source", {
      type,
      name,
      ...(m ? { method: m } : {}),
      ...(type === "FUNCTION" ? { state: "ACTIVE" } : {}),
    });
    const lines =
      isRec(reply) && Array.isArray(reply.lines)
        ? reply.lines.filter((l): l is string => typeof l === "string")
        : [];
    if (method === "sap.repository.source") {
      let bytes = 0;
      let inc = 0;
      for (const l of lines) {
        bytes += Buffer.byteLength(l) + 1;
        if (bytes > 48 * 1024) break;
        inc += 1;
      }
      return { code: lines.slice(0, inc).join("\n"), truncated: inc < lines.length };
    }
    const wsPath =
      str(params.workspaceId) && deps.workspace
        ? ((await deps.workspace.listWorkspaces()).workspaces.find(
            (e) => e.id === str(params.workspaceId),
          )?.path ?? null)
        : null;
    if (!wsPath)
      throw new Error("Не удалось определить каталог worktree для сохранения read-only снимка.");
    const diffDir = NodePath.join(wsPath, ".sap-ade-diffs");
    NodeFS.mkdirSync(diffDir, { recursive: true });
    const safe =
      (m ? `${name}.${m}` : name)
        .toLowerCase()
        .replace(/[^a-z0-9_.-]+/g, "_")
        .replace(/^_+|_+$/g, "") || "object";
    const filename = `${safe}-${profile.system}-${profile.client}-${NodeCrypto.randomUUID()}.abap`;
    const absPath = NodePath.join(diffDir, filename);
    NodeFS.writeFileSync(absPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o400 });
    try {
      NodeFS.chmodSync(absPath, 0o400);
    } catch {}
    return { path: `.sap-ade-diffs/${filename}` };
  }
  throw new Error(`Чтение с профилем не поддерживается для метода ${method}.`);
}
