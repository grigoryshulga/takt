/**
 * Dependency-free Node ESM script written to `<stateDir>/sap-ade/` and run over stdio by agents.
 * Pins the worktree from its own cwd and forwards JSON-RPC to the loopback HTTP route.
 */
export const SAP_ADE_MCP_STDIO_BRIDGE_SOURCE = String.raw`#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodeHTTP from "node:http";
import * as NodeProcess from "node:process";

const baseUrl = NodeProcess.env.SAP_ADE_MCP_URL || "";
const token = NodeProcess.env.SAP_ADE_MCP_TOKEN || "";
const worktreeRoot = NodeFS.realpathSync.native(NodeProcess.cwd());
const threadId = NodeProcess.env.T3CODE_THREAD_ID || "";
const roleProfile = (NodeProcess.env.SAP_ADE_MCP_ROLE_PROFILE || "").trim();
if (!baseUrl || !token) {
  NodeProcess.stderr.write("SAP ADE MCP bridge: SAP_ADE_MCP_URL and SAP_ADE_MCP_TOKEN are required.\n");
  NodeProcess.exit(1);
}
const parseTimeout = (raw, fb) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? Math.floor(n) : fb; };
const pollTimeoutMs = parseTimeout(NodeProcess.env.SAP_ADE_MCP_POLL_TIMEOUT_MS, 30_000);
const longTimeoutMs = parseTimeout(NodeProcess.env.SAP_ADE_MCP_LONG_TIMEOUT_MS, 330_000);
const baseHeaders = {
  accept: "application/json", authorization: "Bearer " + token, "content-type": "application/json",
  "x-sap-ade-worktree-root": worktreeRoot,
  ...(threadId ? { "x-sap-ade-thread-id": threadId } : {}),
  ...(roleProfile ? { "x-sap-ade-mcp-profile": roleProfile } : {}),
};
let mcpSessionId = "";
let mcpProtocolVersion = "";
const inFlight = new Set();
const inFlightById = new Map();
const idKeyOf = (id) => (id === undefined || id === null ? undefined : JSON.stringify(id));
const isRec = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hdr = (h, k) => { const v = h?.[k]; return typeof v === "string" ? v.trim() : Array.isArray(v) && typeof v[0] === "string" ? v[0].trim() : ""; };
const respond = (p) => NodeProcess.stdout.write(JSON.stringify(p) + "\n");
const errResp = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const fail = (e) => NodeProcess.stderr.write("SAP ADE MCP bridge: " + (e instanceof Error ? e.message : String(e)) + "\n");

const parseMeta = (buf) => {
  try {
    const p = JSON.parse(buf.toString("utf8"));
    return isRec(p) ? { id: Object.hasOwn(p, "id") ? p.id : undefined, method: typeof p.method === "string" ? p.method : undefined, params: isRec(p.params) ? p.params : undefined } : {};
  } catch { return {}; }
};

const post = (body, meta) => {
  const isLong = meta.method === "tasks/result" || (meta.method === "tools/call" && !isRec(meta.params?.task));
  const timeoutMs = isLong ? longTimeoutMs : pollTimeoutMs;
  const key = idKeyOf(meta.id);
  const state = { request: null, cancelled: false };
  return new Promise((resolve, reject) => {
    let done = false;
    const ok = (v) => { if (!done) { done = true; resolve(v); } };
    const no = (e) => { if (!done) { done = true; reject(e); } };
    const url = new URL(baseUrl);
    const req = NodeHTTP.request({
      protocol: url.protocol, hostname: url.hostname, port: url.port, path: url.pathname + url.search, method: "POST",
      headers: {
        ...baseHeaders,
        ...(mcpSessionId ? { "mcp-session-id": mcpSessionId } : {}),
        ...(mcpProtocolVersion && meta.method !== "initialize" ? { "mcp-protocol-version": mcpProtocolVersion } : {}),
        "content-length": body.length,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => ok({ status: res.statusCode || 0, headers: res.headers || {}, body: Buffer.concat(chunks) }));
      res.on("error", (e) => (state.cancelled ? ok({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true }) : no(e)));
      res.on("close", () => { if (!done) state.cancelled ? ok({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true }) : no(new Error("response closed prematurely")); });
    });
    state.request = req;
    if (key !== undefined) inFlightById.set(key, state);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("request timed out after " + timeoutMs + "ms" + (meta.method ? " (" + meta.method + ")" : ""))));
    req.on("error", (e) => (state.cancelled ? ok({ status: 204, headers: {}, body: Buffer.alloc(0), cancelled: true }) : no(e)));
    req.end(body);
  }).finally(() => { if (key !== undefined && inFlightById.get(key) === state) inFlightById.delete(key); });
};

const forward = async (message, meta) => {
  const { id } = meta;
  let res;
  try { res = await post(message, meta); } catch (e) {
    fail(e);
    if (id !== undefined) respond(errResp(id, -32000, "SAP ADE MCP bridge network error: " + (e instanceof Error ? e.message : String(e))));
    return;
  }
  if (res.cancelled) return;
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) {
    if (id !== undefined) {
      let rpcErr = null;
      try { const p = JSON.parse(text); if (isRec(p) && p.jsonrpc === "2.0" && isRec(p.error) && typeof p.error.code === "number" && typeof p.error.message === "string") rpcErr = p; } catch {}
      respond(rpcErr ? { ...rpcErr, id: rpcErr.id ?? id } : errResp(id, -32000, "SAP ADE MCP bridge HTTP " + res.status + ": " + (text || "request failed")));
    }
    return;
  }
  const capture = (parsed) => {
    const sid = hdr(res.headers, "mcp-session-id");
    if (sid) mcpSessionId = sid;
    const pv = hdr(res.headers, "mcp-protocol-version") || (meta.method === "initialize" && isRec(parsed?.result) && typeof parsed.result.protocolVersion === "string" ? parsed.result.protocolVersion.trim() : "");
    if (pv) mcpProtocolVersion = pv;
  };
  if (res.status === 202 || res.status === 204 || !text) { capture(undefined); return; }
  let parsed;
  try { parsed = JSON.parse(text); } catch { if (id !== undefined) respond(errResp(id, -32700, "SAP ADE MCP bridge received a non-JSON response.")); return; }
  capture(parsed);
  if (Array.isArray(parsed)) for (const e of parsed) respond(e); else respond(parsed);
};

let buffer = Buffer.alloc(0);
let draining = false;
let stdinEnded = false;
const takeMessage = () => {
  for (;;) {
    if (buffer.length === 0) return undefined;
    if (buffer.length >= 15 && buffer.subarray(0, 15).toString("latin1").toLowerCase() === "content-length:") {
      const sep = buffer.indexOf("\r\n\r\n");
      if (sep === -1) return undefined;
      const len = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, sep).toString("latin1"))?.[1] || 0);
      if (buffer.length < sep + 4 + len) return undefined;
      const msg = buffer.subarray(sep + 4, sep + 4 + len);
      buffer = buffer.subarray(sep + 4 + len);
      if (msg.length > 0) return msg;
      continue;
    }
    const nl = buffer.indexOf(0x0a);
    if (nl === -1) {
      if (!stdinEnded) return undefined;
      const t = buffer.toString("utf8").trim();
      buffer = Buffer.alloc(0);
      return t ? Buffer.from(t, "utf8") : undefined;
    }
    let line = buffer.subarray(0, nl);
    buffer = buffer.subarray(nl + 1);
    if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
    if (line.toString("utf8").trim()) return line;
  }
};
const maybeExit = () => { if (stdinEnded && !draining && inFlight.size === 0) NodeProcess.stdout.write("", () => NodeProcess.exit(0)); };
const drain = async () => {
  if (draining) return;
  draining = true;
  try {
    for (let msg = takeMessage(); msg !== undefined; msg = takeMessage()) {
      const meta = parseMeta(msg);
      if (meta.id === undefined && meta.method === "notifications/cancelled") {
        const key = isRec(meta.params) && Object.hasOwn(meta.params, "requestId") ? idKeyOf(meta.params.requestId) : undefined;
        const active = key !== undefined ? inFlightById.get(key) : undefined;
        if (active) { active.cancelled = true; inFlightById.delete(key); try { active.request?.destroy(); } catch {} }
        continue;
      }
      if (meta.method === "tasks/result" || meta.method === "tools/call") {
        const task = forward(msg, meta).catch(fail).finally(() => { inFlight.delete(task); maybeExit(); });
        inFlight.add(task);
        continue;
      }
      await forward(msg, meta).catch(fail);
    }
  } finally {
    draining = false;
    if (buffer.length > 0 && (buffer.indexOf(0x0a) !== -1 || buffer.indexOf("\r\n\r\n") !== -1 || stdinEnded) && buffer.toString("utf8").trim()) void drain();
    else maybeExit();
  }
};
NodeProcess.stdin.on("data", (c) => { buffer = Buffer.concat([buffer, c]); void drain(); });
NodeProcess.stdin.on("end", () => { stdinEnded = true; if (!draining) void drain(); });
`;

export const SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME = "mcp-stdio-bridge.mjs";
export const renderSapAdeMcpStdioBridge = (): string => SAP_ADE_MCP_STDIO_BRIDGE_SOURCE;
