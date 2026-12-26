// Deterministic fixture-backed SAP REST + MCP mock server (zero dependencies).
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { loadRuSapFixtures } from "./fixtures/ru-sap/load.mjs";

const FAULTS = new Set("401 403 500 sm12 timeout vpn_drop etag_conflict partial_write".split(" "));
const TYPES = {
  CLASS: "CLAS",
  INTERFACE: "INTF",
  REPORT: "PROG",
  PROGRAM: "PROG",
  REPT: "PROG",
  INCLUDE: "INCL",
  FUNCTION_GROUP: "FUGR",
  FUNCTION: "FUNC",
  TABLE: "TABL",
  STRUCTURE: "STRU",
};
const EV_RE =
  /^(INITIALIZATION|START-OF-SELECTION|END-OF-SELECTION|AT\s+SELECTION-SCREEN|TOP-OF-PAGE|END-OF-PAGE|LOAD-OF-PROGRAM|AT\s+LINE-SELECTION|AT\s+USER-COMMAND)\b/i;
const MEM_RE =
  /^(CONSTANTS|TYPES|(?:CLASS-)?EVENTS|ALIASES|(?:CLASS-)?DATA):?\s+(?:BEGIN\s+OF\s+)?([a-z0-9_/$#~-]+)\b/i;
const up = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase();
const decUp = (v) => decodeURIComponent(v ?? "").toUpperCase();
const sha = (s) => NodeCrypto.createHash("sha256").update(s).digest("hex");
const clamp = (v, fb = 0) => (Number.isFinite(+v) && +v >= 0 ? Math.min(5000, Math.trunc(+v)) : fb);
const pick = (o, ks) => Object.fromEntries(ks.split(" ").map((k) => [k, o[k]]));
const zip = (ks, vs) => Object.fromEntries(ks.split(" ").map((k, i) => [k, vs[i]]));
const trHdr = (t) => pick(t, "trkorr strkorr status user text trfunction");
const objSum = (o) => pick(o, "type name devclass description");
const lockKey = (t, n) => `${normalizeSapObjectType(t)}:${up(n)}`;
const trFilter = (w) => {
  const ms = [...String(w ?? "").matchAll(/(?:TRKORR|STRKORR)\s*=\s*'([^']+)'/gi)];
  return new Set(ms.map((m) => up(m[1])).filter(Boolean));
};

export const computeSourceEtag = (lines) => `"${sha(lines.join("\n"))}"`;
export const normalizeSapObjectType = (raw) => TYPES[up(raw)] ?? up(raw);

export function matchesObjectMask(name, rawMask) {
  const mask = up(rawMask ?? "*");
  if (!mask || mask === "*") return true;
  if (!mask.includes("*")) return name.toUpperCase().includes(mask);
  const esc = mask.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${esc}$`, "i").test(name);
}

function findMethodRange(lines, methodName) {
  const esc = String(methodName ?? "")
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (!esc) return null;
  const s = lines.findIndex((l) => new RegExp(`^\\s*METHOD\\s+${esc}\\s*\\.\\s*$`, "i").test(l));
  if (s < 0) return null;
  const e = lines.slice(s).findIndex((l) => /^\s*ENDMETHOD\s*\.\s*$/i.test(l));
  return { startIndex: s, endIndex: e >= 0 ? s + e : s };
}
export function extractAbapMethodLines(lines, methodName) {
  const r = findMethodRange(lines, methodName);
  return r ? lines.slice(r.startIndex, r.endIndex + 1) : [];
}

export function buildMockAbapOutline(source, opts = {}) {
  const t0 = performance.now();
  const [nodes, defs] = [[], new Map()];
  let [cls, blk, meth, inImpl, vis] = [null, null, null, false, undefined];
  const push = (n, root) => (!root && cls ? cls.children : nodes).push(n);
  const mk = (name, kind, line, col, x) => ({
    name,
    kind,
    line,
    col,
    definitionLine: line,
    children: [],
    ...x,
  });
  for (const [i, raw] of String(source ?? "")
    .split(/\r?\n/)
    .entries()) {
    const t = raw.trim();
    if (!t || t[0] === "*" || t[0] === '"') continue;
    const [ln, col] = [i + 1, Math.max(1, raw.indexOf(t) + 1)];
    let m;
    if ((m = /^CLASS\s+([a-z0-9_/$#-]+)\s+(DEFINITION|IMPLEMENTATION)\b/i.exec(t))) {
      const k = m[1].toUpperCase();
      inImpl = m[2].toUpperCase() === "IMPLEMENTATION";
      cls = inImpl ? defs.get(k) : null;
      if (cls) cls.implementationLine = ln;
      else {
        const x = inImpl ? { implementationLine: ln } : { isLocal: /^(LCL|LTC)_/.test(k) };
        cls = mk(k, "class", ln, col, x);
        if (!inImpl) defs.set(k, cls);
        nodes.push(cls);
      }
      vis = inImpl ? undefined : "PRIVATE";
    } else if ((m = /^INTERFACE\s+([a-z0-9_/$#-]+)\b/i.exec(t))) {
      nodes.push((cls = mk(m[1].toUpperCase(), "interface", ln, col)));
      [inImpl, vis] = [false, "PUBLIC"];
    } else if (/^(ENDCLASS|ENDINTERFACE)\b/i.test(t)) {
      if (cls) cls.endLine = cls[inImpl ? "implementationEndLine" : "definitionEndLine"] = ln;
      [cls, meth, vis, inImpl] = [undefined, undefined, undefined, false];
    } else if ((m = /^(PUBLIC|PROTECTED|PRIVATE)\s+SECTION\b/i.exec(t))) vis = m[1].toUpperCase();
    else if (cls && !inImpl && (m = /^(?:CLASS-)?METHODS\s+([a-z0-9_/$#~-]+)\b/i.exec(t)))
      push(mk(m[1].toUpperCase(), "method", ln, col, vis ? { visibility: vis } : undefined));
    else if ((m = /^METHOD\s+([a-z0-9_/$#~-]+)\s*\./i.exec(t))) {
      const nm = m[1].toUpperCase();
      meth = (cls ? cls.children : nodes).find((c) => c.kind === "method" && c.name === nm);
      if (meth) meth.line = meth.implementationLine = ln;
      else {
        const mv = nm.includes("~") ? "PUBLIC" : (vis ?? "PUBLIC");
        push((meth = mk(nm, "method", ln, col, { visibility: mv, implementationLine: ln })));
      }
    } else if (/^ENDMETHOD\b/i.test(t)) {
      if (meth) meth.endLine = meth.implementationEndLine = ln;
      meth = null;
    } else if ((m = /^(FORM|FUNCTION)\s+([a-z0-9_/$#-]+)\b/i.exec(t))) {
      blk = mk(m[2].toUpperCase(), m[1].toLowerCase(), ln, col, { implementationLine: ln });
      push(blk, true);
    } else if (/^(ENDFORM|ENDFUNCTION)\b/i.test(t)) {
      if (blk) blk.endLine = blk.implementationEndLine = ln;
      blk = null;
    } else if ((m = /^MODULE\s+([a-z0-9_/$#-]+)\b/i.exec(t)) || (m = EV_RE.exec(t))) {
      const nm = /^MODULE/i.test(t)
        ? `MODULE ${m[1].toUpperCase()}`
        : m[1].replace(/\s+/g, " ").toUpperCase();
      push(mk(nm, "event", ln, col, { implementationLine: ln }), true);
    } else if (!cls && (m = /^INCLUDE\s+([a-z0-9_/$#-]+)\s*\./i.exec(t)))
      nodes.push(mk(m[1].toUpperCase(), "include", ln, col, { endLine: ln }));
    else if (!inImpl && !blk && (m = MEM_RE.exec(t))) {
      const [kw, nm] = [m[1].toUpperCase(), m[2].toUpperCase()];
      const map = { CONSTANTS: "constant", TYPES: "type", ALIASES: "alias" };
      const kind = map[kw] ?? (kw.includes("EVENT") ? "event" : "attribute");
      if ((kind !== "attribute" || cls) && (kind !== "type" || nm !== "END"))
        push(mk(nm, kind, ln, col, { endLine: ln, ...(vis && { visibility: vis }) }));
    }
  }
  const byLine = (a, b) => a.line - b.line || a.name.localeCompare(b.name);
  nodes.forEach((n) => n.children.sort(byLine));
  nodes.sort(byLine);
  const out = { engine: "tree-sitter", parseMs: +(performance.now() - t0).toFixed(3), nodes };
  if (opts.objectType) out.objectType = normalizeSapObjectType(opts.objectType);
  if (opts.objectName) out.objectName = up(opts.objectName);
  return out;
}

export const parseFaultMode = (raw) => {
  const n = String(raw ?? "")
    .trim()
    .toLowerCase();
  return n && n !== "none" && FAULTS.has(n) ? n : undefined;
};
export function parseJsonBody(txt) {
  if (!String(txt ?? "").trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(txt) };
  } catch {
    return { ok: false, value: null };
  }
}
export const readRequestBody = (req) =>
  new Promise((resolve, reject) => {
    const c = [];
    req.on("data", (x) => c.push(x));
    req.on("end", () => resolve(Buffer.concat(c).toString("utf8")));
    req.on("error", reject);
  });

export function normalizeClassOverviewContract(ov) {
  if (!ov || typeof ov !== "object") return ov;
  const params = Array.isArray(ov.parameters) ? [...ov.parameters] : [];
  const seen = new Set(params.map((p) => `${up(p?.method)}\0${up(p?.name)}`));
  const methods = (Array.isArray(ov.methods) ? ov.methods : []).map((m) => {
    if (!m || typeof m !== "object" || !("parameters" in m)) return m;
    const { parameters: nested, ...rest } = m;
    const mName = up(rest.name);
    for (const p of Array.isArray(nested) ? nested : []) {
      const name = p && typeof p === "object" ? String(p.name ?? "") : "";
      const key = `${mName}\0${name.toUpperCase()}`;
      if (!name || seen.has(key)) continue;
      seen.add(key);
      const d = p.description?.trim?.() || [p.direction, p.type].filter(Boolean).join(" ");
      params.push({ method: mName, name, description: d });
    }
    return rest;
  });
  return { ...ov, methods, parameters: params };
}

export function createSapWriteBarrierQueue() {
  let closed = false;
  const [barriers, releases, timers] = [[], new Set(), new Set()];
  const drop = (t) => {
    if (t === undefined) return;
    clearTimeout(t);
    timers.delete(t);
  };
  const pauseNextWrite = (matcher = {}) => {
    let [onEntered, resolveGate, timer] = [null, null, undefined];
    const entered = new Promise((r) => (onEntered = r));
    const gate = new Promise((r) => (resolveGate = r));
    const ms = matcher.timeoutMs ?? 60_000;
    const entry = {
      ...(matcher.objectName && { objectName: up(matcher.objectName) }),
      onEntered,
      gate,
      armTimeout() {
        if (closed || timer !== undefined || !Number.isFinite(ms) || ms <= 0) return;
        timer = setTimeout(() => {
          timers.delete(timer);
          timer = undefined;
          entry.release();
        }, ms);
        timers.add(timer);
      },
      release() {
        const i = barriers.indexOf(entry);
        if (i >= 0) barriers.splice(i, 1);
        drop(timer);
        timer = undefined;
        releases.delete(entry.release);
        resolveGate();
      },
    };
    releases.add(entry.release);
    barriers.push(entry);
    return { entered, release: entry.release };
  };
  const clear = () => {
    timers.forEach((t) => clearTimeout(t));
    timers.clear();
    barriers.length = 0;
    [...releases].forEach((r) => r());
  };
  const takeMatching = (n) => {
    const i = barriers.findIndex((e) => !e.objectName || e.objectName === up(n));
    return i < 0 ? undefined : barriers.splice(i, 1)[0];
  };
  const scheduleTimer = (fn, ms) => {
    const t = setTimeout(() => (timers.delete(t), fn()), ms);
    timers.add(t);
    return () => drop(t);
  };
  const close = () => {
    closed = true;
    clear();
  };
  return { pauseNextWrite, takeMatching, scheduleTimer, clear, close, isClosed: () => closed };
}

function buildFaultResponse(base, mode, r = {}) {
  const d = base.faults[mode] ?? { status: 500, code: "SAP_INTERNAL_ERROR", message: mode };
  const status = r.status ?? d.status ?? 500;
  const [code, message] = [r.code ?? d.code, r.message ?? d.message];
  const b = { detail: message, message, code };
  if (mode === "401") {
    const hdr = { "www-authenticate": d.wwwAuthenticate ?? 'Basic realm="SAP"' };
    return { status, headers: hdr, body: b };
  }
  if (mode === "403") {
    const body = { ...b, authObject: d.authObject ?? "S_DEVELOP" };
    return { status, headers: {}, body };
  }
  if (mode === "500") {
    const runtimeError = d.runtimeError ?? "OBJECTS_OBJREF_NOT_ASSIGNED";
    const body = { ...b, runtimeError, dumpId: d.dumpId ?? "20261215101500" };
    return { status, headers: {}, body };
  }
  if (mode === "sm12") {
    const owner = r.owner ?? d.owner ?? base.locks.defaultLockedScenario.owner;
    const lockKeyVal = r.lockKey ?? d.lockKey ?? "ENQ_MOCK_0001";
    const body = {
      ...b,
      transaction: "SM12",
      locked: true,
      own: false,
      owner,
      lockKey: lockKeyVal,
    };
    return { status, headers: {}, body };
  }
  if (mode === "etag_conflict") return { status: 412, headers: {}, body: b };
  if (mode === "timeout") {
    const delayMs = clamp(r.delayMs, d.defaultDelayMs ?? 40);
    return { status: 504, delayMs, headers: {}, body: { ...b, delayMs } };
  }
  return { status, headers: {}, body: b };
}

function handleTableData(c, tn, url) {
  const where = url.searchParams.get("where") ?? "";
  if (tn === "TDEVC") {
    const eq = /DEVCLASS\s*=\s*'([^']+)'/i.exec(where)?.[1];
    const all = c.base.packages.map((k) => ({
      DEVCLASS: k.name,
      PARENTCL: k.parent,
      PDEVCLASS: "",
    }));
    const rows = eq ? all.filter((r) => r.DEVCLASS === up(eq)) : all;
    return c.ok({ name: "TDEVC", fields: ["DEVCLASS", "PARENTCL", "PDEVCLASS"], rows });
  }
  if (tn === "TADIR") {
    const ks = "PGMID OBJECT OBJ_NAME DEVCLASS";
    const rows = c.objects.map((o) => zip(ks, ["R3TR", o.type, o.name, o.devclass]));
    return c.ok({ name: "TADIR", rows });
  }
  if (tn === "E070" || tn === "E07T" || tn === "E071") {
    const fs = trFilter(where);
    const ms = [...c.transports.values()].filter((t) => !fs.size || fs.has(t.trkorr));
    if (tn === "E07T") {
      const rows = ms.map((t) => ({ TRKORR: t.trkorr, LANGU: "R", AS4TEXT: t.text }));
      return c.ok({ name: "E07T", fields: ["TRKORR", "LANGU", "AS4TEXT"], rows });
    }
    if (tn === "E071") {
      const f = "TRKORR PGMID OBJECT OBJ_NAME LOCKFLAG";
      const rows = ms.flatMap((t) =>
        t.objects.map((o) => zip(f, [t.trkorr, o.pgmid, o.type, o.name, "X"])),
      );
      return c.ok({ name: "E071", fields: f.split(" "), rows });
    }
    const parents = new Set([...c.transports.values()].map((t) => up(t.strkorr)).filter(Boolean));
    const eKeys = "TRKORR STRKORR TRFUNCTION TRSTATUS AS4USER TARSYSTEM AS4DATE AS4TIME";
    const rows = [];
    for (const t of ms) {
      const vals = [t.trkorr, t.strkorr, t.trfunction, t.status, t.user, t.targetSystem ?? "TST"];
      rows.push(zip(eKeys, [...vals, t.date, t.time]));
      if (t.trfunction === "K" && !parents.has(t.trkorr)) {
        const lc = t.trkorr.slice(-1);
        const task = /^\d$/.test(lc)
          ? `${t.trkorr.slice(0, -1)}${(+lc + 5) % 10}`
          : `${t.trkorr}T1`;
        rows.push(zip(eKeys, [task, t.trkorr, "S", t.status, t.user, "", t.date, t.time]));
      }
    }
    const fields = "TRKORR TRFUNCTION TRSTATUS TARSYSTEM AS4USER AS4DATE AS4TIME STRKORR".split(
      " ",
    );
    return c.ok({ name: "E070", fields, rows });
  }
  const tbl = c.base.ddic[tn];
  if (!tbl) return c.send(404, { detail: `Table ${tn} not found` });
  const mx = +(url.searchParams.get("max") ?? 100);
  const rows = tbl.rows.slice(0, Number.isFinite(mx) && mx > 0 ? mx : 100);
  const fields = tbl.fields.map((f) => f.fieldname);
  return c.ok({ name: tn, fields, rows, totalRows: tbl.rows.length });
}

function handleMcp(c) {
  const parsed = parseJsonBody(c.bodyText);
  if (!parsed.ok) return c.send(400, { detail: "Invalid JSON-RPC body" });
  const rpc = parsed.value;
  const okRpc = (result) => c.ok({ jsonrpc: "2.0", id: rpc.id ?? 1, result });
  if (rpc.method === "initialize") {
    const serverInfo = { name: "mock-ru-sap-mcp", version: "1.0.0" };
    return okRpc({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo });
  }
  if (rpc.method === "notifications/initialized") return c.send(202, {});
  if (rpc.method === "tools/list") {
    const inputSchema = { type: "object", properties: {} };
    const defs = [
      ["list_dumps", "Список дампов ST22"],
      ["read_dump", "Детали дампа ST22"],
    ];
    return okRpc({
      tools: defs.map(([name, description]) => ({ name, description, inputSchema })),
    });
  }
  if (rpc.method === "tools/call") {
    const rawU =
      typeof rpc.params?.arguments?.user === "string" ? up(rpc.params.arguments.user) : "";
    const fu = rawU === "*" ? "" : rawU;
    const wrap = (pl) => {
      const content = [{ type: "text", text: JSON.stringify(pl) }];
      return okRpc({ structuredContent: pl, content, isError: false });
    };
    if (rpc.params?.name === "list_dumps") {
      const dumps = fu ? c.base.dumps.filter((x) => up(x.user) === fu) : c.base.dumps;
      return wrap({ dumps });
    }
    if (rpc.params?.name === "read_dump") {
      const hit = fu ? c.base.dumps.find((x) => up(x.user) === fu) : undefined;
      return wrap(hit ?? c.base.dumps[0]);
    }
  }
  return okRpc({});
}

function handleOutlineRpc(c) {
  const parsed = parseJsonBody(c.bodyText);
  if (!parsed.ok) return c.send(400, { ok: false, error: "Invalid JSON body" });
  const pr = parsed.value?.params ?? parsed.value ?? {};
  if (pr.source !== undefined && pr.source !== null && typeof pr.source !== "string")
    return c.send(400, { ok: false, error: "Некорректные параметры запроса outline." });
  const objectType = pr.objectType ? normalizeSapObjectType(pr.objectType) : undefined;
  const objectName = pr.objectName ? up(pr.objectName) : undefined;
  const opts = { objectType, objectName };
  if (typeof pr.source === "string")
    return c.ok({ ok: true, data: buildMockAbapOutline(pr.source, opts) });
  const fn = typeof pr.filename === "string" ? pr.filename.trim() : "";
  const ws = typeof pr.workspaceId === "string" ? pr.workspaceId.trim() : "";
  if (!fn) return c.send(400, { ok: false, error: "Укажите source или filename и workspaceId." });
  if (!ws) return c.send(400, { ok: false, error: "Укажите workspaceId для локального файла." });
  const tail = fn.split(/[\\/]/).pop() ?? "";
  const re =
    /^([a-z0-9_/$#-]+)(?:\.(clas|intf|prog|rept|incl|fugr|func)(?:\.[a-z0-9_]+)?)?\.abap$/i;
  const fm = re.exec(tail);
  const ln = objectName ?? fm?.[1]?.toUpperCase();
  const lt = objectType ?? (fm?.[2] ? normalizeSapObjectType(fm[2]) : undefined);
  const f = c.objects.find((o) => o.name === ln && (!lt || o.type === lt) && o.lines);
  if (!f) return c.send(404, { ok: false, error: `Файл outline не найден: "${fn}".` });
  return c.ok({ ok: true, data: buildMockAbapOutline(f.lines.join("\n"), opts) });
}

function handleUnitByObject(c, type, name) {
  const v = c.json();
  if (!v) return;
  const u = c.base.abapUnit ?? {};
  const tests = Array.isArray(u.tests) ? u.tests : [];
  const fc = Number.isFinite(+u.failed) ? Math.max(0, Math.trunc(+u.failed)) : 0;
  const pc = Number.isFinite(+u.passed) ? Math.max(0, Math.trunc(+u.passed)) : 0;
  const executedMethods = tests.length || pc + fc;
  const tc = up(u.testClass || "LTC_UNIT") || "LTC_UNIT";
  const rows = tests
    .filter((t) => typeof t?.name === "string" && t.name.trim())
    .map((t) => {
      const fail = /^(failed|fail|error)$/i.test(String(t.status ?? "").trim());
      const msg = typeof t.message === "string" ? t.message.trim() : "";
      return `${tc}=>${up(t.name)}: ${fail ? "FAIL" : "OK"}${msg ? ` ${msg}` : ""}`;
    });
  const details = [`${executedMethods} methods, ${fc} failures`, ...rows];
  const message = typeof u.message === "string" && u.message ? u.message : null;
  const runMode = up(v?.runMode || "A") || "A";
  const body = { type, name, passed: fc === 0, testsFound: true, failureCount: fc, details };
  c.ok({ ...body, warning: null, message, status: 0, runMode, executedMethods });
}

function dispatchRoute(c, method, p, url, fault) {
  const chkLock = (t, n) => {
    const lock = c.getLock(t, n);
    return lock.locked && !lock.own ? c.send(423, lock) : false;
  };
  let m;
  if (method === "GET" && p === "/system/systems")
    return c.ok([{ id: c.systemId, client: c.client, label: c.label }]);
  if (method === "GET" && p === "/api/ide/bridge/status")
    return c.ok({ installed: true, status: "INSTALLED", version: c.base.system.bridgeVersion });
  if (p === "/api/ide/transports") {
    if (method === "GET") {
      const sf = up(url.searchParams.get("status") ?? "D");
      const list = [...c.transports.values()].filter((t) => sf === "ALL" || t.status === sf);
      return c.ok(list.map(trHdr));
    }
    if (method === "POST") {
      const v = c.json();
      if (!v) return true;
      const trkorr = c.nextTr();
      const text = String(v.text ?? "").trim() || "Новый транспорт";
      const user = String(v.owner ?? c.base.system.defaultUser).trim();
      const ks = "trkorr strkorr status user text trfunction targetSystem date time objects";
      c.transports.set(
        trkorr,
        zip(ks, [trkorr, "", "D", user, text, "K", "TST", "20261215", "120000", []]),
      );
      return c.ok({ trkorr, status: "D", user, text, strkorr: "" });
    }
  }
  if ((m = /^\/api\/ide\/transports\/([^/]+)(?:\/(check|release|objects))?$/.exec(p))) {
    const [num, sub] = [decUp(m[1]), m[2]];
    const rec = c.transports.get(num);
    if (!rec) return c.send(404, { detail: `Транспорт ${num} не найден` });
    if (!sub && method === "GET") return c.ok(trHdr(rec));
    const { trkorr, status, user, text, objects } = rec;
    if (sub === "check" && method === "POST") {
      const ok = objects.length > 0;
      const warnings = ok ? [] : [c.base.writeScenarios.transportCheckWarning];
      const out = { trkorr, status, ok, warnings, errors: [], objectCount: objects.length };
      return c.ok(out);
    }
    if (sub === "release" && method === "POST") {
      const detail = c.base.writeScenarios.transportReleaseRejected;
      if (status === "R") return c.send(409, { code: "CTS_RELEASE_REJECTED", detail, trkorr: num });
      rec.status = "R";
      const out = { trkorr, status: "R", released: true, user, text, objectCount: objects.length };
      return c.ok(out);
    }
    if (sub === "objects" && method === "GET") {
      const ks = "pgmid object type objName name devclass packageName description";
      const mk = (o) =>
        zip(ks, [o.pgmid, o.type, o.type, o.name, o.name, o.devclass, o.devclass, o.description]);
      return c.ok(objects.map(mk));
    }
    if (sub === "objects" && method === "POST") {
      const detail = c.base.writeScenarios.transportReleaseRejected;
      if (status !== "D")
        return c.send(409, { code: "CTS_TRANSPORT_RELEASED", detail, trkorr: num });
      const v = c.json();
      if (!v) return true;
      const [rt, rn] = [normalizeSapObjectType(v.type), up(v.name)];
      if (chkLock(rt, rn)) return true;
      const apiType = rt === "PROG" ? "REPORT" : "CLASS";
      const fb = { type: rt || "CLAS", apiType, name: rn, devclass: c.defPkg, description: rn };
      c.addObjTr(num, c.objects.find((o) => o.name === rn) ?? fb);
      return c.ok({ status: "ADDED", trkorr: num, type: rt, name: rn });
    }
  }
  if (method === "GET" && p === "/api/ide/objects/search") {
    const q = url.searchParams.get("q") ?? url.searchParams.get("query") ?? "*";
    const tf = normalizeSapObjectType(url.searchParams.get("type") ?? "");
    const mx = +(url.searchParams.get("max") ?? url.searchParams.get("limit") ?? 100);
    const hit = c.objects.filter((o) => (!tf || o.type === tf) && matchesObjectMask(o.name, q));
    return c.ok(hit.slice(0, Number.isFinite(mx) && mx > 0 ? mx : 100).map(objSum));
  }
  if (method === "GET" && (m = /^\/api\/ide\/source\/([^/]+)\/([^/]+)\/part\/([^/]+)$/.exec(p))) {
    const [rt, rn, rp] = [decUp(m[1]), decUp(m[2]), decodeURIComponent(m[3] ?? "")];
    const f = c.findObj(rt, rn);
    if (!f) return c.send(404, { detail: `Class part ${rt} ${rn} ${rp} not found` });
    const lines = f.parts?.[rp] ?? f.parts?.[rp.toUpperCase()] ?? [];
    const etag = computeSourceEtag(lines);
    return c.ok({ type: f.apiType, name: f.name, part: rp, lines: [...lines], etag });
  }
  const isSrc =
    (method === "GET" || method === "PUT") &&
    (m = /^\/api\/ide\/source\/([^/]+)\/([^/]+)(?:\/method\/([^/]+))?$/.exec(p));
  if (isSrc) {
    const [rt, rn, rm] = [decUp(m[1]), decUp(m[2]), m[3] ? decUp(m[3]) : null];
    const f = c.findObj(rt, rn, true);
    if (!f)
      return c.send(404, { detail: `Source ${rt} ${rn}${rm ? ` method ${rm}` : ""} not found` });
    if (method === "GET") {
      const lines = rm ? extractAbapMethodLines(f.lines, rm) : f.lines;
      const meta = rm
        ? { type: "METHOD", name: `${f.name}.${rm}`, method: rm }
        : { type: f.apiType, name: f.name };
      return c.ok({ ...meta, lines: [...lines], etag: computeSourceEtag(lines) });
    }
    if (chkLock(f.type, f.name)) return true;
    const v = c.json();
    if (!v) return true;
    if (!rm) {
      if (!Array.isArray(v.lines))
        return c.send(400, { detail: "Expected lines array in PUT body" });
      const nl = v.lines.map(String);
      const [ce, ne] = [computeSourceEtag(f.lines), computeSourceEtag(nl)];
      return c.writeSrc(f, v, ce, ne, nl, { type: f.apiType, name: f.name }, f.name, fault);
    }
    const nl = Array.isArray(v.lines)
      ? v.lines.map(String)
      : typeof v.source === "string"
        ? v.source.replace(/\r?\n$/, "").split(/\r?\n/)
        : null;
    if (!nl)
      return c.send(400, { detail: "Expected lines array or source string in PUT method body" });
    const r = findMethodRange(f.lines, rm);
    if (!r) return c.send(404, { detail: `Method ${rm} not found in ${f.name}` });
    const curML = f.lines.slice(r.startIndex, r.endIndex + 1);
    const fullNext = [...f.lines.slice(0, r.startIndex), ...nl, ...f.lines.slice(r.endIndex + 1)];
    const meta = { type: "METHOD", name: `${f.name}.${rm}`, method: rm };
    const [ce, ne] = [computeSourceEtag(curML), computeSourceEtag(nl)];
    return c.writeSrc(f, v, ce, ne, fullNext, meta, `${f.name}.${rm}`, fault);
  }
  if (method === "GET" && (m = /^\/api\/ide\/history\/([^/]+)\/([^/]+)(\/source)?$/.exec(p))) {
    const [rt, rn, isH] = [decUp(m[1]), decUp(m[2]), Boolean(m[3])];
    const f = c.findObj(rt, rn, isH);
    if (!f) return c.send(404, { detail: `History ${rt} ${rn} not found` });
    if (isH) {
      const at = url.searchParams.get("at") ?? c.base.historyMoments[0].at;
      const etag = computeSourceEtag(f.lines);
      return c.ok({ type: f.apiType, name: f.name, at, lines: [...f.lines], etag });
    }
    const moments = c.base.historyMoments;
    const head = { type: f.apiType, name: f.name, offset: 0, pageSize: 20, total: moments.length };
    return c.ok({ ...head, moments });
  }
  if (method === "POST" && /^\/api\/ide\/check\/([^/]+)\/([^/]+)$/.test(p)) {
    const v = c.json();
    if (!v) return true;
    const checkedSource = Array.isArray(v.lines) ? "BUFFER" : "REPOSITORY";
    return c.ok({ subrc: 0, status: "OK", checkedSource, errors: [], warnings: [] });
  }
  if (method === "POST" && (m = /^\/api\/ide\/activate\/([^/]+)\/([^/]+)$/.exec(p))) {
    const [rt, rn] = [decUp(m[1]), decUp(m[2])];
    if (chkLock(rt, rn)) return true;
    const af = c.takeActFault(rn);
    if (af || fault?.mode === "partial_write") {
      const msg =
        af?.message ?? fault?.message ?? c.base.writeScenarios.partialWriteActivationError;
      return c.ok({ name: rn, status: "ACTIVATION_FAILED", errors: [{ message: msg }] });
    }
    return c.ok({ name: rn, status: "ACTIVATED", errors: [] });
  }
  if (method === "GET" && (m = /^\/api\/ide\/class\/([^/]+)\/overview$/.exec(p))) {
    const ov = c.base.classOverviews[decUp(m[1])];
    return ov
      ? c.ok(normalizeClassOverviewContract(ov))
      : c.send(404, { detail: `Class ${decUp(m[1])} not found` });
  }
  if (method === "POST" && /^\/(?:api\/sap-ade\/)?rpc\/sap\.navigation\.outline$/.test(p))
    return handleOutlineRpc(c);
  if (method === "GET" && (m = /^\/api\/ide\/outline\/([^/]+)\/([^/]+)$/.exec(p))) {
    const n = decUp(m[2]);
    const ov = c.base.classOverviews[n];
    const methods = Array.isArray(ov?.methods) ? ov.methods.map((x) => ({ name: x.name })) : [];
    return c.ok({ name: n, type: "CLASS", methods });
  }
  if (method === "GET" && (m = /^\/api\/ide\/where-used\/([^/]+)$/.exec(p))) {
    const mx = +(url.searchParams.get("max") ?? 50);
    const cx = +(url.searchParams.get("context") ?? 3);
    const hits = c.base.whereUsed.map((h) => {
      const sn = {
        lineNumber: h.line,
        snippetStartLine: Math.max(1, h.line - 1),
        snippet: h.snippet,
      };
      const base = pick(h, "objectType objectName include kind");
      return {
        ...base,
        evidenceStatus: "verified",
        sourceLineCount: h.snippet.split("\n").length,
        snippets: [sn],
      };
    });
    const maxResults = Number.isFinite(mx) ? mx : 50;
    const contextLines = Number.isFinite(cx) ? cx : 3;
    const pl = { objectName: decUp(m[1]), maxResults, contextLines, hitCount: hits.length, hits };
    if (c.wuDelay > 0) {
      c.res.once(
        "close",
        c.bq.scheduleTimer(() => c.ok(pl), c.wuDelay),
      );
      return true;
    }
    return c.ok(pl);
  }
  if (method === "GET" && (m = /^\/api\/ide\/messages\/([^/]+)$/.exec(p))) {
    const n = decUp(m[1]);
    const lang = up(url.searchParams.get("langu") ?? url.searchParams.get("language") ?? "R");
    const mc = c.base.messageClasses[n];
    if (!mc) return c.send(404, { detail: `Message class ${n} not found` });
    const messages = mc.languages[lang] ?? mc.languages.R ?? [];
    return c.ok({ ...pick(mc, "name type description"), language: lang, messages });
  }
  if (method === "GET" && (m = /^\/api\/ide\/structures\/([^/]+)$/.exec(p))) {
    const n = decUp(m[1]);
    const tbl = c.base.ddic[n];
    if (!tbl || tbl.kind !== "structure")
      return c.send(404, { detail: `Structure ${n} not found` });
    const ks = "name kind type dataType length decimals description";
    const mk = (f) =>
      zip(ks, [
        f.fieldname,
        "dataElement",
        f.rollname,
        f.datatype,
        +f.leng,
        +f.decimals,
        f.description,
      ]);
    const hash = sha(`STRUCTURE:${n}:${JSON.stringify(tbl.fields)}`);
    const packageName = tbl.packageName ?? c.defPkg;
    const body = {
      name: n,
      type: "STRUCTURE",
      tableClass: "INTTAB",
      packageName,
      description: tbl.description,
    };
    return c.ok({ ...body, hash, inactiveVersion: false, components: tbl.fields.map(mk) });
  }
  if (method === "GET" && (m = /^\/api\/ide\/ddic\/([^/]+)\/([^/]+)$/.exec(p))) {
    const [k, n] = [decUp(m[1]), decUp(m[2])];
    const tbl = c.base.ddic[n];
    if (!tbl) return c.send(404, { detail: `DDIC ${k} ${n} not found` });
    if ((k === "TABL" || k === "TABLE") && tbl.kind !== "table")
      return c.send(404, { detail: `${n} not table` });
    if (k === "STRUCTURE" && tbl.kind !== "structure")
      return c.send(404, { detail: `${n} not structure` });
    const TABCLASS = tbl.kind === "structure" ? "INTTAB" : "TRANSP";
    const DD02V = [{ TABNAME: n, TABCLASS, CONTFLAG: "A", DDTEXT: tbl.description }];
    const ks = "TABNAME FIELDNAME POSITION KEYFLAG ROLLNAME DATATYPE LENG DECIMALS DOMNAME DDTEXT";
    const mk = (f) =>
      zip(ks, [
        n,
        f.fieldname,
        f.position,
        f.keyflag,
        f.rollname,
        f.datatype,
        f.leng,
        f.decimals,
        f.domname,
        f.description,
      ]);
    const hash = sha(`${k}:${n}:${JSON.stringify(tbl.fields)}`);
    const packageName = tbl.packageName ?? c.defPkg;
    const body = {
      name: n,
      type: k === "TABLE" ? "TABL" : k,
      packageName,
      description: tbl.description,
    };
    return c.ok({ ...body, hash, tables: { DD02V, DD03P: tbl.fields.map(mk) } });
  }
  if (method === "GET" && (m = /^\/api\/ide\/tables\/([^/]+)\/(definition|data)$/.exec(p))) {
    const [tn, act] = [decUp(m[1]), m[2]];
    if (act === "data") return handleTableData(c, tn, url);
    const tbl = c.base.ddic[tn];
    return tbl
      ? c.ok({ name: tn, ...pick(tbl, "kind description fields") })
      : c.send(404, { detail: `Table ${tn} not found` });
  }
  if ((m = /^\/api\/ide\/locks\/([^/]+)\/([^/]+)$/.exec(p))) {
    const [rt, rn] = [decUp(m[1]), decUp(m[2])];
    if (method === "GET") return c.ok({ ...c.getLock(rt, rn), type: rt });
    if (method === "DELETE")
      return c.ok({ ...c.setLock({ type: rt, name: rn, locked: false }), type: rt });
  }
  if (method === "POST" && p === "/api/ide/objects/transport-status") {
    const v = c.json();
    if (!v) return true;
    const out = (v.objects ?? []).map((it) => {
      const [name, type] = [up(it.name), up(it.type)];
      const hits = [...c.transports.values()].filter((tr) =>
        tr.objects.some((o) => o.name === name),
      );
      const sel =
        hits.find((tr) => tr.trkorr === c.primaryTransport) ??
        hits[0] ??
        c.transports.get(c.primaryTransport);
      const ent = sel && {
        trkorr: sel.trkorr,
        task: null,
        owner: sel.user,
        modifiable: sel.status === "D",
        part: null,
      };
      const packageName = c.objects.find((o) => o.name === name)?.devclass ?? c.defPkg;
      return { type, name, packageName, supported: true, entries: ent ? [ent] : [] };
    });
    return c.ok(out);
  }
  if (method === "GET" && p.startsWith("/api/ide/packages")) {
    const suf = p.slice(17).replace(/^\/+/, "");
    if (!suf) {
      const list = c.base.packages.map((k) => ({
        type: "DEVC",
        name: k.name,
        devclass: k.parent,
        description: k.description,
      }));
      return c.ok({ objects: list, limitReached: false });
    }
    const pkg = decUp(suf.split("/")[0]);
    const list = c.objects.filter((o) => o.devclass === pkg).map(objSum);
    return c.ok({ name: pkg, objects: list, limitReached: false });
  }
  if (method === "GET" && p === "/api/ide/atc/variants")
    return c.ok(pick(c.base.atc, "defaultVariant variants"));
  if (method === "POST" && p === "/api/ide/atc/check") {
    const v = c.json();
    if (!v) return true;
    const ns = Array.isArray(v.objects)
      ? new Set(v.objects.map((e) => up(typeof e === "string" ? e : e?.name)))
      : null;
    const findings = ns
      ? c.base.atc.findings.filter((x) => ns.has(x.object.toUpperCase()))
      : c.base.atc.findings;
    return c.ok({ variant: String(v.variant ?? c.base.atc.defaultVariant), findings });
  }
  if (method === "POST" && p === "/api/ide/unit-tests/run") return c.ok(c.base.abapUnit);
  if (method === "POST" && (m = /^\/api\/ide\/unit\/([^/]+)\/([^/]+)$/.exec(p))) {
    handleUnitByObject(c, decUp(m[1]), decUp(m[2]));
    return true;
  }
  if (method === "POST" && p === "/api/ide/client/pushes") {
    const v = c.json();
    return v ? c.ok({ id: c.recordPush(v) }) : true;
  }
  if (method === "POST" && /^\/mcp\/[^/]+$/.test(p)) return handleMcp(c);
  return false;
}

export async function startRuSapMockServer(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const controlApi = options.enableControlApi ?? true;
  const initFault = parseFaultMode(options.defaultFault);
  const [initDelay, wuDelay] = [clamp(options.delayMs), clamp(options.whereUsedDelayMs)];
  const loadDs = () =>
    typeof options.dataset === "function"
      ? options.dataset()
      : (options.dataset ?? loadRuSapFixtures().sap);
  const base = loadDs();
  const defPkg = base.packages?.[0]?.name ?? "ZPKG_DEMO";
  const systemId = options.systemId ?? base.system.id;
  const client = options.client ?? base.system.client;
  const label = options.label ?? base.system.label;
  const trPrefix = up(options.transportPrefix ?? base.system.transportPrefix);
  const primaryTransport = up(options.primaryTransport ?? base.system.primaryTransport);
  const secondaryTransport = up(options.secondaryTransport ?? base.system.secondaryTransport);
  let [objects, transports, locks, faultRules, actFaults] = [[], new Map(), new Map(), [], []];
  let [requests, unhandled, pushes, seq, pSeq] = [[], [], [], 200, 0];
  const bq = createSapWriteBarrierQueue();

  const setLock = (l) => {
    const [type, name] = [normalizeSapObjectType(l.type ?? "CLAS"), up(l.name)];
    if (!name) return undefined;
    const key = lockKey(type, name);
    if (l.locked === false) {
      locks.delete(key);
      return { locked: false, type, name, own: false, owner: null };
    }
    const def = base.locks.defaultLockedScenario;
    const owner = l.owner ?? def.owner;
    const message = l.message ?? `Объект ${name} заблокирован пользователем ${owner} (SM12)`;
    const rec = { type, name, locked: true, own: Boolean(l.own), owner, code: l.code ?? def.code };
    const extra = {
      lockKey: l.lockKey ?? `ENQ_${name}_0001`,
      transaction: "SM12",
      timestamp: l.timestamp ?? def.timestamp,
      message,
    };
    Object.assign(rec, extra);
    locks.set(key, rec);
    return rec;
  };
  const getLock = (t, n) => {
    const hit = locks.get(lockKey(t, n));
    return (
      hit ?? {
        locked: false,
        type: normalizeSapObjectType(t),
        name: up(n),
        own: false,
        owner: null,
      }
    );
  };
  const seed = () => {
    const f = loadDs();
    objects = f.objects.map((o) => {
      const next = { ...o };
      if (o.lines) next.lines = [...o.lines];
      if (o.parts)
        next.parts = Object.fromEntries(Object.entries(o.parts).map(([k, v]) => [k, [...v]]));
      return next;
    });
    const mkTr = (t) => [
      up(t.trkorr),
      { ...t, trkorr: up(t.trkorr), objects: t.objects.map((o) => ({ ...o })) },
    ];
    transports = new Map(f.transports.map(mkTr));
    [locks, faultRules, actFaults, requests, unhandled, pushes, seq, pSeq] = [
      new Map(),
      [],
      [],
      [],
      [],
      [],
      200,
      0,
    ];
    if (initFault)
      faultRules.push({ mode: initFault, ...(initDelay > 0 && { delayMs: initDelay }) });
    for (const l of options.initialLocks ?? []) setLock(l);
  };
  const setFault = (r) => {
    const mode = parseFaultMode(r?.mode);
    if (!mode) throw new Error(`Unsupported fault mode: ${String(r?.mode ?? "")}`);
    const badSt =
      r.status !== undefined &&
      (!Number.isInteger(+r.status) || +r.status < 100 || +r.status > 599);
    if (badSt) throw new Error(`Invalid fault status: ${r.status}`);
    if (r.count !== undefined && (!Number.isInteger(+r.count) || +r.count < 1))
      throw new Error(`Invalid fault count: ${r.count}`);
    if (r.replace) faultRules = [];
    const n = { mode };
    for (const k of "pathPrefix message owner lockKey code".split(" "))
      if (r[k]) n[k] = String(r[k]);
    for (const k of "method objectName".split(" ")) if (r[k]) n[k] = up(r[k]);
    if (r.delayMs !== undefined) n.delayMs = clamp(r.delayMs);
    if (r.status !== undefined) n.status = +r.status;
    if (r.once) n.remaining = 1;
    else if (r.count !== undefined) n.remaining = +r.count;
    faultRules.push(n);
    return n;
  };
  const takeActFault = (name) => {
    const i = actFaults.findIndex((e) => !e.objectName || e.objectName === up(name));
    if (i < 0) return undefined;
    if (actFaults[i].remainingSkips > 0) {
      actFaults[i].remainingSkips -= 1;
      return undefined;
    }
    return actFaults.splice(i, 1)[0];
  };
  const addObjTr = (tr, o) => {
    const rec = transports.get(up(tr));
    if (rec && !rec.objects.some((e) => e.type === o.type && e.name === o.name))
      rec.objects.push({ pgmid: "R3TR", ...objSum(o) });
  };
  const matchFault = (method, p, hdrs) => {
    const hm = parseFaultMode(hdrs["x-mock-sap-fault"]);
    if (hm) {
      const rule = { mode: hm };
      if (hdrs["x-mock-sap-delay-ms"] !== undefined)
        rule.delayMs = clamp(hdrs["x-mock-sap-delay-ms"]);
      if (typeof hdrs["x-mock-sap-lock-owner"] === "string")
        rule.owner = hdrs["x-mock-sap-lock-owner"];
      return rule;
    }
    const upP = p.toUpperCase();
    const isWr =
      (method === "PUT" && p.startsWith("/api/ide/source/")) ||
      (method === "POST" && p.startsWith("/api/ide/activate/"));
    const fits = (r) =>
      (r.mode !== "partial_write" || isWr) &&
      (!r.method || r.method === method) &&
      (!r.pathPrefix || p.startsWith(r.pathPrefix)) &&
      (!r.objectName || upP.includes(r.objectName));
    const i = faultRules.findIndex(fits);
    if (i < 0) return undefined;
    const rule = faultRules[i];
    if (rule.remaining !== undefined && --rule.remaining <= 0) faultRules.splice(i, 1);
    return rule;
  };
  const getState = () => {
    const counts = { requestCount: requests.length, unhandledCount: unhandled.length };
    const head = { systemId, client, label, primaryTransport, secondaryTransport };
    return { ...head, ...counts, faults: [...faultRules], locks: [...locks.values()] };
  };
  const findObj = (t, n, needL = false) =>
    objects.find(
      (o) => o.name === n && o.type === normalizeSapObjectType(t) && (!needL || o.lines),
    );
  const reset = () => {
    bq.clear();
    seed();
  };
  seed();

  const server = NodeHttp.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", `http://${host}`);
      const p = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const ua = String(req.headers["user-agent"] ?? "");
      const sapSys = String(req.headers["x-sap-system"] ?? "");
      const send = (status, body, extra = {}) => {
        if (bq.isClosed() || res.writableEnded || res.destroyed) return true;
        const entry = {
          method,
          pathname: p,
          search: url.search,
          userAgent: ua,
          sapSystem: sapSys,
          status,
        };
        const probe =
          status === 404 &&
          method === "GET" &&
          p === "/v1/models" &&
          !sapSys &&
          !req.headers.authorization &&
          ua === "node";
        if (!p.startsWith("/__mock/") && !probe) {
          requests.push(entry);
          if (status === 404) unhandled.push(entry);
        }
        res.writeHead(status, { "content-type": "application/json", ...extra });
        res.end(JSON.stringify(body));
        return true;
      };
      const ok = (body) => send(200, body);
      const json = () => {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) send(400, { detail: "Invalid JSON body" });
        return parsed.ok ? parsed.value : null;
      };
      const writeSrc = (found, val, curEtag, nextEtag, nextLines, meta, etagLbl, fault) => {
        const im = String(req.headers["if-match"] ?? "").trim();
        if (im && im !== "*" && im !== "new" && im !== curEtag) {
          const detail = `${base.writeScenarios.etagConflictMessage} (${etagLbl}: expected ${im}, got ${curEtag})`;
          return send(412, { code: "SAP_ETAG_CONFLICT", detail, etag: curEtag });
        }
        const rawTr =
          typeof val.transport === "string" && val.transport.trim()
            ? val.transport
            : req.headers["x-sap-transport"];
        const tr = up(rawTr);
        const finish = () => {
          const isPartial = fault?.mode === "partial_write";
          const af = isPartial ? null : takeActFault(found.name);
          if (isPartial || !af) {
            found.lines = nextLines;
            if (tr) addObjTr(tr, found);
          }
          const failMsg = isPartial
            ? (fault.message ?? base.writeScenarios.partialWriteActivationError)
            : af?.message;
          const activation = failMsg
            ? { name: found.name, status: "ACTIVATION_FAILED", errors: [{ message: failMsg }] }
            : { name: found.name, status: "ACTIVATED", errors: [] };
          const st = isPartial ? "WRITTEN_INACTIVE" : "WRITTEN_ACTIVE";
          return ok({ ...meta, status: st, etag: nextEtag, activation });
        };
        const bar = bq.takeMatching(found.name);
        if (!bar) return finish();
        bar.onEntered();
        bar.armTimeout();
        res.once("close", bar.release);
        void bar.gate.then(
          () => !bq.isClosed() && !res.writableEnded && !res.destroyed && finish(),
        );
        return true;
      };
      if (controlApi && p.startsWith("/__mock/")) {
        if (method === "GET" && p === "/__mock/state") return ok(getState());
        if (method === "GET" && p === "/__mock/requests")
          return ok({ requests: [...requests], unhandledRequests: [...unhandled] });
        if (method === "POST" && p === "/__mock/reset") {
          reset();
          return ok({ ok: true, state: getState() });
        }
        if (method === "DELETE" && p === "/__mock/faults") {
          faultRules = [];
          return ok({ ok: true, faults: [] });
        }
        if (method === "POST" && p === "/__mock/fault") {
          const v = json();
          if (!v) return;
          try {
            return ok({ ok: true, rule: setFault(v) });
          } catch (e) {
            return send(400, { detail: e instanceof Error ? e.message : String(e) });
          }
        }
        if (method === "POST" && p === "/__mock/locks") {
          const v = json();
          if (!v) return;
          const l = setLock(v);
          return l
            ? ok({ ok: true, lock: l })
            : send(400, { detail: "Lock object name is required" });
        }
        return send(404, { detail: `Unknown mock control endpoint: ${method} ${p}` });
      }
      const fault = matchFault(method, p, req.headers);
      if (fault) {
        if (fault.mode === "vpn_drop") {
          const rec = {
            method,
            pathname: p,
            search: url.search,
            userAgent: ua,
            sapSystem: sapSys,
            status: 0,
            fault: "vpn_drop",
          };
          requests.push(rec);
          return req.socket?.destroy(new Error("ECONNRESET"));
        }
        if (fault.mode === "timeout") {
          const fr = buildFaultResponse(base, "timeout", fault);
          return res.once(
            "close",
            bq.scheduleTimer(() => send(fr.status, fr.body, fr.headers), fr.delayMs),
          );
        }
        if (fault.mode !== "partial_write") {
          const fr = buildFaultResponse(base, fault.mode, fault);
          return send(fr.status, fr.body, fr.headers);
        }
      }
      const recordPush = (payload) => {
        const id = `push-${++pSeq}`;
        const clientName = String(req.headers["x-client-name"] ?? "");
        const clientVersion = String(req.headers["x-client-version"] ?? "");
        pushes.push({ id, payload, userAgent: ua, clientName, clientVersion, sapSystem: sapSys });
        return id;
      };
      const ctx = {
        send,
        ok,
        json,
        bodyText,
        base,
        objects,
        transports,
        getLock,
        setLock,
        addObjTr,
        findObj,
        writeSrc,
        takeActFault,
        bq,
        defPkg,
        systemId,
        client,
        label,
        primaryTransport,
        wuDelay,
        res,
        nextTr: () => `${trPrefix}${++seq}`,
        recordPush,
      };
      if (!dispatchRoute(ctx, method, p, url, fault))
        send(404, { detail: `Unhandled mock SAP endpoint: ${method} ${p}` });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new Error("Could not bind deterministic SAP mock HTTP server.");
  }
  const failNextActivationOnce = (f = {}) => {
    const message = f.message ?? base.writeScenarios.partialWriteActivationError;
    const item = { remainingSkips: Math.max(0, f.skipCount ?? 0), message };
    if (f.objectName) item.objectName = up(f.objectName);
    actFaults.push(item);
  };
  const close = () => {
    bq.close();
    server.closeAllConnections();
    return new Promise((r) => server.close(() => r()));
  };
  return {
    baseUrl: `http://${host}:${addr.port}`,
    host,
    port: addr.port,
    systemId,
    client,
    label,
    primaryTransport,
    secondaryTransport,
    get requests() {
      return requests;
    },
    get unhandledRequests() {
      return unhandled;
    },
    get clientPushes() {
      return pushes;
    },
    pauseNextWrite: bq.pauseNextWrite,
    failNextActivationOnce,
    setFault,
    clearFaults: () => {
      faultRules = [];
    },
    setLock,
    clearLocks: () => locks.clear(),
    reset,
    getObjectLines: (n) => {
      const f = objects.find((o) => o.name === up(n));
      return f?.lines ? [...f.lines] : undefined;
    },
    getTransport: (tr) => {
      const f = transports.get(up(tr));
      return f ? { ...f, objects: f.objects.map((o) => ({ ...o })) } : undefined;
    },
    getState,
    close,
  };
}
