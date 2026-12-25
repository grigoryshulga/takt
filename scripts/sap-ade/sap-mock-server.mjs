// Deterministic fixture-backed SAP REST + MCP mock server (zero dependencies).
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { loadRuSapFixtures } from "./fixtures/ru-sap/load.mjs";

const VALID_FAULT_MODES = new Set([
  "401",
  "403",
  "500",
  "sm12",
  "timeout",
  "vpn_drop",
  "etag_conflict",
  "partial_write",
]);

const MAX_DELAY_MS = 5_000;

export function computeSourceEtag(lines) {
  return `"${NodeCrypto.createHash("sha256").update(lines.join("\n")).digest("hex")}"`;
}

export function matchesObjectMask(name, rawMask) {
  const mask = String(rawMask ?? "*")
    .trim()
    .toUpperCase();
  if (!mask || mask === "*") return true;
  if (!mask.includes("*")) {
    return name.toUpperCase().includes(mask);
  }
  const escaped = mask.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(name);
}

function findAbapMethodRange(lines, methodName) {
  const escaped = String(methodName ?? "")
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return null;
  const startPattern = new RegExp(`^\\s*METHOD\\s+${escaped}\\s*\\.\\s*$`, "i");
  const endPattern = /^\s*ENDMETHOD\s*\.\s*$/i;
  const startIndex = lines.findIndex((line) => startPattern.test(line));
  if (startIndex < 0) return null;
  const endOffset = lines.slice(startIndex).findIndex((line) => endPattern.test(line));
  return {
    startIndex,
    endIndex: endOffset >= 0 ? startIndex + endOffset : startIndex,
  };
}

export function extractAbapMethodLines(lines, methodName) {
  const range = findAbapMethodRange(lines, methodName);
  return range ? lines.slice(range.startIndex, range.endIndex + 1) : [];
}

export function normalizeSapObjectType(rawType) {
  const upper = String(rawType ?? "")
    .trim()
    .toUpperCase();
  if (upper === "CLASS") return "CLAS";
  if (upper === "INTERFACE") return "INTF";
  if (upper === "REPORT" || upper === "PROGRAM" || upper === "REPT") return "PROG";
  if (upper === "INCLUDE") return "INCL";
  if (upper === "FUNCTION_GROUP") return "FUGR";
  if (upper === "FUNCTION") return "FUNC";
  if (upper === "TABLE") return "TABL";
  if (upper === "STRUCTURE") return "STRU";
  return upper;
}

const OUTLINE_EVENT_RE =
  /^(INITIALIZATION|START-OF-SELECTION|END-OF-SELECTION|AT\s+SELECTION-SCREEN|TOP-OF-PAGE|END-OF-PAGE|LOAD-OF-PROGRAM|AT\s+LINE-SELECTION|AT\s+USER-COMMAND)\b/i;
const OUTLINE_MEMBER_RE =
  /^(CONSTANTS|TYPES|(?:CLASS-)?EVENTS|ALIASES|(?:CLASS-)?DATA):?\s+(?:BEGIN\s+OF\s+)?([a-z0-9_/$#~-]+)\b/i;

export function buildMockAbapOutline(source, options = {}) {
  const startedAt = performance.now();
  const nodes = [],
    defs = new Map();
  let cls = null,
    blk = null,
    meth = null,
    inImpl = false,
    vis;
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
  const end = (n, ln) => {
    if (n) n.endLine = n.implementationEndLine = ln;
    return null;
  };
  String(source ?? "")
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const t = raw.trim();
      if (!t || t[0] === "*" || t[0] === '"') return;
      const ln = i + 1,
        col = Math.max(1, raw.indexOf(t) + 1);
      let m;
      if ((m = /^CLASS\s+([a-z0-9_/$#-]+)\s+(DEFINITION|IMPLEMENTATION)\b/i.exec(t))) {
        const k = m[1].toUpperCase();
        inImpl = m[2].toUpperCase() === "IMPLEMENTATION";
        cls = inImpl ? defs.get(k) : null;
        if (cls) cls.implementationLine = ln;
        else {
          cls = mk(
            k,
            "class",
            ln,
            col,
            inImpl ? { implementationLine: ln } : { isLocal: /^(LCL|LTC)_/.test(k) },
          );
          if (!inImpl) defs.set(k, cls);
          nodes.push(cls);
        }
        vis = inImpl ? undefined : "PRIVATE";
      } else if ((m = /^INTERFACE\s+([a-z0-9_/$#-]+)\b/i.exec(t))) {
        nodes.push((cls = mk(m[1].toUpperCase(), "interface", ln, col)));
        inImpl = false;
        vis = "PUBLIC";
      } else if (/^(ENDCLASS|ENDINTERFACE)\b/i.test(t)) {
        if (cls) cls.endLine = cls[inImpl ? "implementationEndLine" : "definitionEndLine"] = ln;
        cls = meth = vis = undefined;
        inImpl = false;
      } else if ((m = /^(PUBLIC|PROTECTED|PRIVATE)\s+SECTION\b/i.exec(t))) vis = m[1].toUpperCase();
      else if (cls && !inImpl && (m = /^(?:CLASS-)?METHODS\s+([a-z0-9_/$#~-]+)\b/i.exec(t)))
        push(mk(m[1].toUpperCase(), "method", ln, col, vis ? { visibility: vis } : undefined));
      else if ((m = /^METHOD\s+([a-z0-9_/$#~-]+)\s*\./i.exec(t))) {
        const nm = m[1].toUpperCase();
        meth = (cls ? cls.children : nodes).find((c) => c.kind === "method" && c.name === nm);
        if (meth) meth.line = meth.implementationLine = ln;
        else
          push(
            (meth = mk(nm, "method", ln, col, {
              visibility: nm.includes("~") ? "PUBLIC" : (vis ?? "PUBLIC"),
              implementationLine: ln,
            })),
          );
      } else if (/^ENDMETHOD\b/i.test(t)) meth = end(meth, ln);
      else if ((m = /^(FORM|FUNCTION)\s+([a-z0-9_/$#-]+)\b/i.exec(t)))
        push(
          (blk = mk(m[2].toUpperCase(), m[1].toLowerCase(), ln, col, { implementationLine: ln })),
          true,
        );
      else if (/^(ENDFORM|ENDFUNCTION)\b/i.test(t)) blk = end(blk, ln);
      else if ((m = /^MODULE\s+([a-z0-9_/$#-]+)\b/i.exec(t)) || (m = OUTLINE_EVENT_RE.exec(t)))
        push(
          mk(
            /^MODULE/i.test(t)
              ? `MODULE ${m[1].toUpperCase()}`
              : m[1].replace(/\s+/g, " ").toUpperCase(),
            "event",
            ln,
            col,
            { implementationLine: ln },
          ),
          true,
        );
      else if (!cls && (m = /^INCLUDE\s+([a-z0-9_/$#-]+)\s*\./i.exec(t)))
        nodes.push(mk(m[1].toUpperCase(), "include", ln, col, { endLine: ln }));
      else if (!inImpl && !blk && (m = OUTLINE_MEMBER_RE.exec(t))) {
        const kw = m[1].toUpperCase(),
          nm = m[2].toUpperCase();
        const kind = kw.startsWith("CONST")
          ? "constant"
          : kw === "TYPES"
            ? "type"
            : kw.includes("EVENT")
              ? "event"
              : kw === "ALIASES"
                ? "alias"
                : "attribute";
        if ((kind !== "attribute" || cls) && (kind !== "type" || nm !== "END"))
          push(mk(nm, kind, ln, col, { endLine: ln, ...(vis ? { visibility: vis } : {}) }));
      }
    });
  const byLine = (a, b) => a.line - b.line || a.name.localeCompare(b.name);
  nodes.forEach((n) => n.children.sort(byLine));
  nodes.sort(byLine);
  return {
    engine: "tree-sitter",
    ...(options.objectType && { objectType: normalizeSapObjectType(options.objectType) }),
    ...(options.objectName && { objectName: String(options.objectName).trim().toUpperCase() }),
    parseMs: Number((performance.now() - startedAt).toFixed(3)),
    nodes,
  };
}

export function parseFaultMode(raw) {
  const normalized = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!normalized || normalized === "none") return undefined;
  return VALID_FAULT_MODES.has(normalized) ? normalized : undefined;
}

function clampDelayMs(raw, fallback = 0) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.min(MAX_DELAY_MS, Math.trunc(value));
}

function makeLockKey(type, name) {
  return `${normalizeSapObjectType(type)}:${String(name ?? "")
    .trim()
    .toUpperCase()}`;
}

function extractTransportFilter(where) {
  const matches = [...String(where ?? "").matchAll(/(?:TRKORR|STRKORR)\s*=\s*'([^']+)'/gi)].map(
    (entry) => (entry[1] ?? "").trim().toUpperCase(),
  );
  return new Set(matches.filter(Boolean));
}

export function parseJsonBody(bodyText) {
  if (!String(bodyText ?? "").trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(bodyText) };
  } catch {
    return { ok: false, value: null };
  }
}

export function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Aligns classOverview responses with the real SAP sidecar golden wire contract:
// methods[] never carries nested parameters; parameters live in top-level data.parameters[].
export function normalizeClassOverviewContract(overview) {
  if (!overview || typeof overview !== "object") return overview;
  const rawMethods = Array.isArray(overview.methods) ? overview.methods : [];
  const topLevelParams = Array.isArray(overview.parameters) ? [...overview.parameters] : [];
  const seenKeys = new Set(
    topLevelParams.map(
      (param) =>
        `${String(param?.method ?? "").toUpperCase()}\0${String(param?.name ?? "").toUpperCase()}`,
    ),
  );
  const methods = rawMethods.map((method) => {
    if (!method || typeof method !== "object") return method;
    if (!("parameters" in method)) return method;
    const { parameters: nestedParams, ...rest } = method;
    if (Array.isArray(nestedParams)) {
      const methodName = String(rest.name ?? "").toUpperCase();
      for (const param of nestedParams) {
        if (!param || typeof param !== "object") continue;
        const name = String(param.name ?? "");
        const key = `${methodName}\0${name.toUpperCase()}`;
        if (!name || seenKeys.has(key)) continue;
        seenKeys.add(key);
        const description =
          typeof param.description === "string" && param.description.trim().length > 0
            ? param.description
            : [param.direction, param.type].filter(Boolean).join(" ");
        topLevelParams.push({
          method: methodName,
          name,
          description,
        });
      }
    }
    return rest;
  });
  return {
    ...overview,
    methods,
    parameters: topLevelParams,
  };
}

export function createSapWriteBarrierQueue() {
  let closed = false;
  const barriers = [];
  const activeReleases = new Set();
  const activeTimers = new Set();

  const pauseNextWrite = (matcher = {}) => {
    let resolveEntered;
    const entered = new Promise((resolve) => {
      resolveEntered = resolve;
    });
    let resolveGate;
    const gate = new Promise((resolve) => {
      resolveGate = resolve;
    });
    let gateTimer;
    const timeoutMs = matcher.timeoutMs ?? 60_000;
    const entry = {
      ...(matcher.objectName ? { objectName: matcher.objectName.trim().toUpperCase() } : {}),
      onEntered: resolveEntered,
      armTimeout: () => {
        if (closed || gateTimer !== undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
          return;
        }
        gateTimer = setTimeout(() => {
          if (gateTimer !== undefined) {
            activeTimers.delete(gateTimer);
            gateTimer = undefined;
          }
          entry.release();
        }, timeoutMs);
        activeTimers.add(gateTimer);
      },
      gate,
      release: () => {
        const queuedIndex = barriers.indexOf(entry);
        if (queuedIndex >= 0) {
          barriers.splice(queuedIndex, 1);
        }
        if (gateTimer !== undefined) {
          clearTimeout(gateTimer);
          activeTimers.delete(gateTimer);
          gateTimer = undefined;
        }
        activeReleases.delete(entry.release);
        resolveGate();
      },
    };
    activeReleases.add(entry.release);
    barriers.push(entry);
    return { entered, release: entry.release };
  };

  const takeMatching = (objectName) => {
    const upper = String(objectName ?? "").toUpperCase();
    const index = barriers.findIndex(
      (entry) => entry.objectName === undefined || entry.objectName === upper,
    );
    if (index < 0) return undefined;
    return barriers.splice(index, 1)[0];
  };

  const scheduleTimer = (fn, delayMs) => {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, delayMs);
    activeTimers.add(timer);
    return () => {
      clearTimeout(timer);
      activeTimers.delete(timer);
    };
  };

  const clear = () => {
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    barriers.length = 0;
    for (const release of Array.from(activeReleases)) {
      release();
    }
  };

  const close = () => {
    closed = true;
    clear();
  };

  return {
    pauseNextWrite,
    takeMatching,
    scheduleTimer,
    clear,
    close,
    isClosed: () => closed,
  };
}

export async function startRuSapMockServer(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const controlApiEnabled = options.enableControlApi ?? true;
  const initialFaultMode = parseFaultMode(options.defaultFault);
  const initialDelayMs = clampDelayMs(options.delayMs, 0);
  const whereUsedDelayMs = clampDelayMs(options.whereUsedDelayMs, 0);

  const loadDataset = () => {
    if (typeof options.dataset === "function") return options.dataset();
    if (options.dataset) return options.dataset;
    return loadRuSapFixtures().sap;
  };
  const baseSap = loadDataset();
  const defaultPackageName = baseSap.packages?.[0]?.name ?? "ZPKG_DEMO";
  const systemId = options.systemId ?? baseSap.system.id;
  const client = options.client ?? baseSap.system.client;
  const label = options.label ?? baseSap.system.label;
  const transportPrefix = (options.transportPrefix ?? baseSap.system.transportPrefix).toUpperCase();
  const primaryTransport = (
    options.primaryTransport ?? baseSap.system.primaryTransport
  ).toUpperCase();
  const secondaryTransport = (
    options.secondaryTransport ?? baseSap.system.secondaryTransport
  ).toUpperCase();

  let objects = [];
  let transports = new Map();
  let locks = new Map();
  let faultRules = [];
  let activationFaults = [];
  let requests = [];
  let unhandledRequests = [];
  let clientPushes = [];
  let createdSeq = 200;
  let pushSeq = 0;

  const barrierQueue = createSapWriteBarrierQueue();

  const seedState = () => {
    const fresh = loadDataset();
    objects = fresh.objects.map((object) => ({
      ...object,
      ...(object.lines ? { lines: [...object.lines] } : {}),
      ...(object.parts
        ? {
            parts: Object.fromEntries(
              Object.entries(object.parts).map(([part, lines]) => [part, [...lines]]),
            ),
          }
        : {}),
    }));
    transports = new Map(
      fresh.transports.map((item) => [
        item.trkorr.toUpperCase(),
        {
          ...item,
          trkorr: item.trkorr.toUpperCase(),
          objects: item.objects.map((obj) => ({ ...obj })),
        },
      ]),
    );
    locks = new Map();
    faultRules = [];
    activationFaults = [];
    requests = [];
    unhandledRequests = [];
    clientPushes = [];
    createdSeq = 200;
    pushSeq = 0;

    if (initialFaultMode) {
      faultRules.push({
        mode: initialFaultMode,
        ...(initialDelayMs > 0 ? { delayMs: initialDelayMs } : {}),
      });
    }
    if (options.initialLocks) {
      for (const lock of options.initialLocks) {
        setLock(lock);
      }
    }
  };

  const setLock = (lock) => {
    const type = normalizeSapObjectType(lock.type ?? "CLAS");
    const name = String(lock.name ?? "")
      .trim()
      .toUpperCase();
    if (!name) return undefined;
    const key = makeLockKey(type, name);
    if (lock.locked === false) {
      locks.delete(key);
      return { locked: false, type, name, own: false, owner: null };
    }
    const defaults = baseSap.locks.defaultLockedScenario;
    const record = {
      type,
      name,
      locked: true,
      own: Boolean(lock.own),
      owner: lock.owner ?? defaults.owner,
      code: lock.code ?? defaults.code,
      lockKey: lock.lockKey ?? `ENQ_${name}_0001`,
      transaction: "SM12",
      timestamp: lock.timestamp ?? defaults.timestamp,
      message:
        lock.message ??
        `Объект ${name} заблокирован пользователем ${lock.owner ?? defaults.owner} (SM12)`,
    };
    locks.set(key, record);
    return record;
  };

  const getLock = (type, name) => {
    const normalizedType = normalizeSapObjectType(type);
    const upperName = String(name ?? "")
      .trim()
      .toUpperCase();
    return (
      locks.get(makeLockKey(normalizedType, upperName)) ?? {
        locked: false,
        type: normalizedType,
        name: upperName,
        own: false,
        owner: null,
      }
    );
  };

  const setFault = (rule) => {
    const mode = parseFaultMode(rule?.mode);
    if (!mode) {
      throw new Error(`Unsupported fault mode: ${String(rule?.mode ?? "")}`);
    }
    if (rule.status !== undefined) {
      const parsedStatus = Number(rule.status);
      if (!Number.isInteger(parsedStatus) || parsedStatus < 100 || parsedStatus > 599) {
        throw new Error(`Invalid fault status: ${String(rule.status)}`);
      }
    }
    if (rule.count !== undefined) {
      const parsedCount = Number(rule.count);
      if (!Number.isInteger(parsedCount) || parsedCount < 1) {
        throw new Error(`Invalid fault count: ${String(rule.count)}`);
      }
    }
    if (rule.replace) {
      faultRules = [];
    }
    const normalized = {
      mode,
      ...(rule.method ? { method: String(rule.method).trim().toUpperCase() } : {}),
      ...(rule.pathPrefix ? { pathPrefix: String(rule.pathPrefix) } : {}),
      ...(rule.objectName ? { objectName: String(rule.objectName).trim().toUpperCase() } : {}),
      ...(rule.delayMs !== undefined ? { delayMs: clampDelayMs(rule.delayMs, 0) } : {}),
      ...(rule.message ? { message: String(rule.message) } : {}),
      ...(rule.owner ? { owner: String(rule.owner) } : {}),
      ...(rule.lockKey ? { lockKey: String(rule.lockKey) } : {}),
      ...(rule.status !== undefined ? { status: Number(rule.status) } : {}),
      ...(rule.code ? { code: String(rule.code) } : {}),
      ...(rule.once
        ? { remaining: 1 }
        : rule.count !== undefined
          ? { remaining: Number(rule.count) }
          : {}),
    };
    faultRules.push(normalized);
    return normalized;
  };

  const clearFaults = () => {
    faultRules = [];
  };

  const clearLocks = () => {
    locks.clear();
  };

  const reset = () => {
    barrierQueue.clear();
    seedState();
  };

  const failNextActivationOnce = (fault = {}) => {
    activationFaults.push({
      ...(fault.objectName ? { objectName: String(fault.objectName).trim().toUpperCase() } : {}),
      remainingSkips: Math.max(0, fault.skipCount ?? 0),
      message: fault.message ?? baseSap.writeScenarios.partialWriteActivationError,
    });
  };

  const takeMatchingActivationFault = (objectName) => {
    const upper = String(objectName ?? "").toUpperCase();
    const index = activationFaults.findIndex(
      (entry) => entry.objectName === undefined || entry.objectName === upper,
    );
    if (index < 0) return undefined;
    const entry = activationFaults[index];
    if (entry.remainingSkips > 0) {
      entry.remainingSkips -= 1;
      return undefined;
    }
    return activationFaults.splice(index, 1)[0];
  };

  const addObjectToTransport = (trkorr, object) => {
    const record = transports.get(String(trkorr ?? "").toUpperCase());
    if (!record) return undefined;
    if (record.objects.some((entry) => entry.type === object.type && entry.name === object.name)) {
      return record;
    }
    record.objects.push({
      pgmid: "R3TR",
      type: object.type,
      name: object.name,
      devclass: object.devclass,
      description: object.description,
    });
    return record;
  };

  const matchFaultRule = (method, pathname, reqHeaders) => {
    const headerMode = parseFaultMode(reqHeaders["x-mock-sap-fault"]);
    if (headerMode) {
      const headerDelay =
        reqHeaders["x-mock-sap-delay-ms"] !== undefined
          ? clampDelayMs(reqHeaders["x-mock-sap-delay-ms"], 0)
          : undefined;
      return {
        mode: headerMode,
        ...(headerDelay !== undefined ? { delayMs: headerDelay } : {}),
        ...(typeof reqHeaders["x-mock-sap-lock-owner"] === "string"
          ? { owner: reqHeaders["x-mock-sap-lock-owner"] }
          : {}),
      };
    }
    const upperPathname = pathname.toUpperCase();
    const index = faultRules.findIndex((rule) => {
      if (
        rule.mode === "partial_write" &&
        !(
          (method === "PUT" && pathname.startsWith("/api/ide/source/")) ||
          (method === "POST" && pathname.startsWith("/api/ide/activate/"))
        )
      ) {
        return false;
      }
      if (rule.method && rule.method !== method) return false;
      if (rule.pathPrefix && !pathname.startsWith(rule.pathPrefix)) return false;
      if (rule.objectName && !upperPathname.includes(rule.objectName)) return false;
      return true;
    });
    if (index < 0) return undefined;
    const rule = faultRules[index];
    if (rule.remaining !== undefined) {
      rule.remaining -= 1;
      if (rule.remaining <= 0) {
        faultRules.splice(index, 1);
      }
    }
    return rule;
  };

  const buildFaultPayload = (mode, rule = {}, objectInfo = {}) => {
    const def = baseSap.faults[mode] ?? { status: 500, code: "SAP_INTERNAL_ERROR", message: mode };
    const status = rule.status ?? def.status ?? 500;
    const code = rule.code ?? def.code;
    const message = rule.message ?? def.message;
    if (mode === "401") {
      return {
        status,
        headers: { "www-authenticate": def.wwwAuthenticate ?? 'Basic realm="SAP"' },
        body: { detail: message, message, code },
      };
    }
    if (mode === "403") {
      return {
        status,
        headers: {},
        body: { detail: message, message, code, authObject: def.authObject ?? "S_DEVELOP" },
      };
    }
    if (mode === "500") {
      return {
        status,
        headers: {},
        body: {
          detail: message,
          message,
          code,
          runtimeError: def.runtimeError ?? "OBJECTS_OBJREF_NOT_ASSIGNED",
          dumpId: def.dumpId ?? "20261215101500",
        },
      };
    }
    if (mode === "sm12") {
      const owner = rule.owner ?? def.owner ?? baseSap.locks.defaultLockedScenario.owner;
      const lockKey = rule.lockKey ?? def.lockKey ?? "ENQ_MOCK_0001";
      return {
        status,
        headers: {},
        body: {
          detail: message,
          message,
          code,
          transaction: "SM12",
          locked: true,
          own: false,
          owner,
          lockKey,
          ...(objectInfo.type ? { type: objectInfo.type } : {}),
          ...(objectInfo.name ? { name: objectInfo.name } : {}),
        },
      };
    }
    if (mode === "etag_conflict") {
      return {
        status: 412,
        headers: {},
        body: {
          detail: message,
          message,
          code,
          ...(objectInfo.etag ? { etag: objectInfo.etag } : {}),
        },
      };
    }
    if (mode === "timeout") {
      const delayMs = clampDelayMs(rule.delayMs, def.defaultDelayMs ?? 40);
      return {
        status: 504,
        delayMs,
        headers: {},
        body: { detail: message, message, code, delayMs },
      };
    }
    return { status, headers: {}, body: { detail: message, message, code } };
  };

  seedState();

  const server = NodeHttp.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", `http://${host}`);
      const method = (req.method ?? "GET").toUpperCase();
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const userAgent = String(req.headers["user-agent"] ?? "");
      const sapSystem = String(req.headers["x-sap-system"] ?? "");

      const send = (status, body, extraHeaders = {}) => {
        if (barrierQueue.isClosed() || res.writableEnded || res.destroyed) return;
        const entry = {
          method,
          pathname: url.pathname,
          search: url.search,
          userAgent,
          sapSystem,
          status,
        };
        const isExternalLoopbackModelProbe =
          status === 404 &&
          method === "GET" &&
          url.pathname === "/v1/models" &&
          !sapSystem &&
          !req.headers.authorization &&
          userAgent === "node";
        if (!url.pathname.startsWith("/__mock/") && !isExternalLoopbackModelProbe) {
          requests.push(entry);
          if (status === 404) unhandledRequests.push(entry);
        }
        res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
        res.end(JSON.stringify(body));
      };

      // Control API for deterministic fault injection, lock toggling, and state resets.
      if (controlApiEnabled && url.pathname.startsWith("/__mock/")) {
        if (method === "GET" && url.pathname === "/__mock/state") {
          return send(200, getState());
        }
        if (method === "GET" && url.pathname === "/__mock/requests") {
          return send(200, { requests: [...requests], unhandledRequests: [...unhandledRequests] });
        }
        if (method === "POST" && url.pathname === "/__mock/reset") {
          reset();
          return send(200, { ok: true, state: getState() });
        }
        if (method === "DELETE" && url.pathname === "/__mock/faults") {
          clearFaults();
          return send(200, { ok: true, faults: [] });
        }
        if (method === "POST" && url.pathname === "/__mock/fault") {
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          try {
            const rule = setFault(parsed.value);
            return send(200, { ok: true, rule });
          } catch (error) {
            return send(400, {
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (method === "POST" && url.pathname === "/__mock/locks") {
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          const lock = setLock(parsed.value);
          if (!lock) return send(400, { detail: "Lock object name is required" });
          return send(200, { ok: true, lock });
        }
        return send(404, { detail: `Unknown mock control endpoint: ${method} ${url.pathname}` });
      }

      // Evaluate fault-injection rules before route dispatch.
      const matchedFault = matchFaultRule(method, url.pathname, req.headers);
      if (matchedFault) {
        if (matchedFault.mode === "vpn_drop") {
          requests.push({
            method,
            pathname: url.pathname,
            search: url.search,
            userAgent,
            sapSystem,
            status: 0,
            fault: "vpn_drop",
          });
          req.socket?.destroy(new Error("ECONNRESET"));
          return;
        }
        if (matchedFault.mode === "timeout") {
          const faultResponse = buildFaultPayload("timeout", matchedFault);
          const cancelTimer = barrierQueue.scheduleTimer(() => {
            send(faultResponse.status, faultResponse.body, faultResponse.headers);
          }, faultResponse.delayMs);
          res.once("close", cancelTimer);
          return;
        }
        if (
          matchedFault.mode === "401" ||
          matchedFault.mode === "403" ||
          matchedFault.mode === "500" ||
          matchedFault.mode === "sm12" ||
          matchedFault.mode === "etag_conflict"
        ) {
          const faultResponse = buildFaultPayload(matchedFault.mode, matchedFault);
          return send(faultResponse.status, faultResponse.body, faultResponse.headers);
        }
      }

      // System catalog & bridge status
      if (method === "GET" && url.pathname === "/system/systems") {
        return send(200, [{ id: systemId, client, label }]);
      }
      if (method === "GET" && url.pathname === "/api/ide/bridge/status") {
        return send(200, {
          installed: true,
          status: "INSTALLED",
          version: baseSap.system.bridgeVersion,
        });
      }

      // Transports list, create, inspect, objects, check, release
      if (url.pathname === "/api/ide/transports") {
        if (method === "GET") {
          const statusFilter = (url.searchParams.get("status") ?? "D").toUpperCase();
          const list = [...transports.values()]
            .filter((item) => statusFilter === "ALL" || item.status === statusFilter)
            .map((item) => ({
              trkorr: item.trkorr,
              strkorr: item.strkorr,
              status: item.status,
              user: item.user,
              text: item.text,
              trfunction: item.trfunction,
            }));
          return send(200, list);
        }
        if (method === "POST") {
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          createdSeq += 1;
          const trkorr = `${transportPrefix}${createdSeq}`;
          const text = String(parsed.value.text ?? "").trim() || "Новый транспорт";
          const owner = String(parsed.value.owner ?? baseSap.system.defaultUser).trim();
          const record = {
            trkorr,
            strkorr: "",
            status: "D",
            user: owner,
            text,
            trfunction: "K",
            targetSystem: "TST",
            date: "20261215",
            time: "120000",
            objects: [],
          };
          transports.set(trkorr, record);
          return send(200, {
            trkorr,
            status: "D",
            user: owner,
            text,
            strkorr: "",
          });
        }
      }

      const transportCheckMatch = /^\/api\/ide\/transports\/([^/]+)\/check$/.exec(url.pathname);
      if (method === "POST" && transportCheckMatch) {
        const number = decodeURIComponent(transportCheckMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Транспорт ${number} не найден` });
        const hasObjects = record.objects.length > 0;
        return send(200, {
          trkorr: record.trkorr,
          status: record.status,
          ok: hasObjects,
          warnings: hasObjects ? [] : [baseSap.writeScenarios.transportCheckWarning],
          errors: [],
          objectCount: record.objects.length,
        });
      }

      const transportReleaseMatch = /^\/api\/ide\/transports\/([^/]+)\/release$/.exec(url.pathname);
      if (method === "POST" && transportReleaseMatch) {
        const number = decodeURIComponent(transportReleaseMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Транспорт ${number} не найден` });
        if (record.status === "R") {
          return send(409, {
            code: "CTS_RELEASE_REJECTED",
            detail: baseSap.writeScenarios.transportReleaseRejected,
            trkorr: number,
          });
        }
        record.status = "R";
        return send(200, {
          trkorr: record.trkorr,
          status: "R",
          released: true,
          user: record.user,
          text: record.text,
          objectCount: record.objects.length,
        });
      }

      const transportObjectsMatch = /^\/api\/ide\/transports\/([^/]+)\/objects$/.exec(url.pathname);
      if (transportObjectsMatch) {
        const number = decodeURIComponent(transportObjectsMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Транспорт ${number} не найден` });
        if (method === "GET") {
          return send(
            200,
            record.objects.map((object) => ({
              pgmid: object.pgmid,
              object: object.type,
              type: object.type,
              objName: object.name,
              name: object.name,
              devclass: object.devclass,
              packageName: object.devclass,
              description: object.description,
            })),
          );
        }
        if (method === "POST") {
          if (record.status !== "D") {
            return send(409, {
              code: "CTS_TRANSPORT_RELEASED",
              detail: baseSap.writeScenarios.transportReleaseRejected,
              trkorr: number,
            });
          }
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          const reqType = normalizeSapObjectType(parsed.value.type);
          const reqName = String(parsed.value.name ?? "")
            .trim()
            .toUpperCase();
          const lockState = getLock(reqType, reqName);
          if (lockState.locked && !lockState.own) {
            return send(423, lockState);
          }
          const found = objects.find((object) => object.name === reqName);
          addObjectToTransport(
            number,
            found ?? {
              type: reqType || "CLAS",
              apiType: reqType === "PROG" ? "REPORT" : "CLASS",
              name: reqName,
              devclass: defaultPackageName,
              description: reqName,
            },
          );
          return send(200, { status: "ADDED", trkorr: number, type: reqType, name: reqName });
        }
      }

      const transportHeaderMatch = /^\/api\/ide\/transports\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && transportHeaderMatch) {
        const number = decodeURIComponent(transportHeaderMatch[1] ?? "").toUpperCase();
        const record = transports.get(number);
        if (!record) return send(404, { detail: `Транспорт ${number} не найден` });
        return send(200, {
          trkorr: record.trkorr,
          strkorr: record.strkorr,
          status: record.status,
          user: record.user,
          text: record.text,
          trfunction: record.trfunction,
        });
      }

      // Object search
      if (method === "GET" && url.pathname === "/api/ide/objects/search") {
        const q = url.searchParams.get("q") ?? url.searchParams.get("query") ?? "*";
        const typeFilter = normalizeSapObjectType(url.searchParams.get("type") ?? "");
        const max = Number(url.searchParams.get("max") ?? url.searchParams.get("limit") ?? 100);
        const matched = objects
          .filter((object) => {
            if (typeFilter && object.type !== typeFilter) return false;
            return matchesObjectMask(object.name, q);
          })
          .slice(0, Number.isFinite(max) && max > 0 ? max : 100);
        return send(
          200,
          matched.map((object) => ({
            type: object.type,
            name: object.name,
            devclass: object.devclass,
            description: object.description,
          })),
        );
      }

      // Class part source read
      const classPartMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)\/part\/([^/]+)$/.exec(
        url.pathname,
      );
      if (method === "GET" && classPartMatch) {
        const reqType = decodeURIComponent(classPartMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(classPartMatch[2] ?? "").toUpperCase();
        const reqPart = decodeURIComponent(classPartMatch[3] ?? "");
        const normalized = normalizeSapObjectType(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized,
        );
        if (!found) {
          return send(404, { detail: `Class part ${reqType} ${reqName} ${reqPart} not found` });
        }
        const partLines = found.parts?.[reqPart] ?? found.parts?.[reqPart.toUpperCase()] ?? [];
        return send(200, {
          type: found.apiType,
          name: found.name,
          part: reqPart,
          lines: [...partLines],
          etag: computeSourceEtag(partLines),
        });
      }

      const executeSourceWrite = ({
        found,
        parsedValue,
        currentEtag,
        nextEtag,
        nextObjectLines,
        responseMeta,
        etagLabel,
        req,
        res,
        matchedFault,
        send,
      }) => {
        const ifMatch = String(req.headers["if-match"] ?? "").trim();
        if (ifMatch && ifMatch !== "*" && ifMatch !== "new" && ifMatch !== currentEtag) {
          return send(412, {
            code: "SAP_ETAG_CONFLICT",
            detail: `${baseSap.writeScenarios.etagConflictMessage} (${etagLabel}: expected ${ifMatch}, got ${currentEtag})`,
            etag: currentEtag,
          });
        }
        const requestedTransport =
          typeof parsedValue.transport === "string" && parsedValue.transport.trim().length > 0
            ? parsedValue.transport.trim().toUpperCase()
            : String(req.headers["x-sap-transport"] ?? "")
                .trim()
                .toUpperCase();

        const finishWrite = () => {
          if (matchedFault?.mode === "partial_write") {
            found.lines = nextObjectLines;
            if (requestedTransport) addObjectToTransport(requestedTransport, found);
            return send(200, {
              ...responseMeta,
              status: "WRITTEN_INACTIVE",
              etag: nextEtag,
              activation: {
                name: found.name,
                status: "ACTIVATION_FAILED",
                errors: [
                  {
                    message:
                      matchedFault.message ?? baseSap.writeScenarios.partialWriteActivationError,
                  },
                ],
              },
            });
          }
          const activationFault = takeMatchingActivationFault(found.name);
          if (activationFault) {
            return send(200, {
              ...responseMeta,
              status: "WRITTEN_ACTIVE",
              etag: nextEtag,
              activation: {
                name: found.name,
                status: "ACTIVATION_FAILED",
                errors: [{ message: activationFault.message }],
              },
            });
          }
          found.lines = nextObjectLines;
          if (requestedTransport) {
            addObjectToTransport(requestedTransport, found);
          }
          return send(200, {
            ...responseMeta,
            status: "WRITTEN_ACTIVE",
            etag: nextEtag,
            activation: {
              name: found.name,
              status: "ACTIVATED",
              errors: [],
            },
          });
        };

        const barrier = barrierQueue.takeMatching(found.name);
        if (barrier) {
          barrier.onEntered();
          barrier.armTimeout();
          res.once("close", barrier.release);
          void barrier.gate.then(() => {
            if (barrierQueue.isClosed() || res.writableEnded || res.destroyed) return;
            finishWrite();
          });
          return;
        }
        return finishWrite();
      };

      // Class method source read & write
      const methodSourceMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)\/method\/([^/]+)$/.exec(
        url.pathname,
      );
      if (methodSourceMatch) {
        const reqType = decodeURIComponent(methodSourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(methodSourceMatch[2] ?? "").toUpperCase();
        const reqMethod = decodeURIComponent(methodSourceMatch[3] ?? "").toUpperCase();
        const normalized = normalizeSapObjectType(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (!found || !found.lines) {
          return send(404, {
            detail: `Source ${reqType} ${reqName} method ${reqMethod} not found`,
          });
        }
        if (method === "GET") {
          const methodLines = extractAbapMethodLines(found.lines, reqMethod);
          return send(200, {
            type: "METHOD",
            name: `${found.name}.${reqMethod}`,
            method: reqMethod,
            lines: [...methodLines],
            etag: computeSourceEtag(methodLines),
          });
        }
        if (method === "PUT") {
          const lockState = getLock(found.type, found.name);
          if (lockState.locked && !lockState.own) {
            return send(423, lockState);
          }
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          const nextMethodLines = Array.isArray(parsed.value.lines)
            ? parsed.value.lines.map((line) => String(line))
            : typeof parsed.value.source === "string"
              ? parsed.value.source.replace(/\r?\n$/, "").split(/\r?\n/)
              : null;
          if (!nextMethodLines) {
            return send(400, {
              detail: "Expected lines array or source string in PUT /api/ide/source method body",
            });
          }
          const range = findAbapMethodRange(found.lines, reqMethod);
          if (!range) {
            return send(404, {
              detail: `Method ${reqMethod} not found in ${found.name}`,
            });
          }
          const currentMethodLines = found.lines.slice(range.startIndex, range.endIndex + 1);
          const nextObjectLines = [
            ...found.lines.slice(0, range.startIndex),
            ...nextMethodLines,
            ...found.lines.slice(range.endIndex + 1),
          ];
          return executeSourceWrite({
            found,
            parsedValue: parsed.value,
            currentEtag: computeSourceEtag(currentMethodLines),
            nextEtag: computeSourceEtag(nextMethodLines),
            nextObjectLines,
            responseMeta: {
              type: "METHOD",
              name: `${found.name}.${reqMethod}`,
              method: reqMethod,
            },
            etagLabel: `${found.name}.${reqMethod}`,
            req,
            res,
            matchedFault,
            send,
          });
        }
      }

      // Object history source & list
      const historySourceMatch = /^\/api\/ide\/history\/([^/]+)\/([^/]+)\/source$/.exec(
        url.pathname,
      );
      if (method === "GET" && historySourceMatch) {
        const reqType = decodeURIComponent(historySourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(historySourceMatch[2] ?? "").toUpperCase();
        const normalized = normalizeSapObjectType(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (!found || !found.lines) {
          return send(404, { detail: `History source ${reqType} ${reqName} not found` });
        }
        const at = url.searchParams.get("at") ?? baseSap.historyMoments[0].at;
        const lines = [...found.lines];
        return send(200, {
          type: found.apiType,
          name: found.name,
          at,
          lines,
          etag: computeSourceEtag(lines),
        });
      }

      const historyListMatch = /^\/api\/ide\/history\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && historyListMatch) {
        const reqType = decodeURIComponent(historyListMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(historyListMatch[2] ?? "").toUpperCase();
        const normalized = normalizeSapObjectType(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized,
        );
        if (!found) {
          return send(404, { detail: `History ${reqType} ${reqName} not found` });
        }
        return send(200, {
          type: found.apiType,
          name: found.name,
          offset: 0,
          pageSize: 20,
          total: baseSap.historyMoments.length,
          moments: baseSap.historyMoments,
        });
      }

      // Syntax check
      const checkMatch = /^\/api\/ide\/check\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && checkMatch) {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
        const checkedSource = Array.isArray(parsed.value.lines) ? "BUFFER" : "REPOSITORY";
        return send(200, {
          subrc: 0,
          status: "OK",
          checkedSource,
          errors: [],
          warnings: [],
        });
      }

      // Source read & write (with ETag, SM12 locks, partial write / activation fault, write barrier)
      const sourceMatch = /^\/api\/ide\/source\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (sourceMatch) {
        const reqType = decodeURIComponent(sourceMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(sourceMatch[2] ?? "").toUpperCase();
        const normalized = normalizeSapObjectType(reqType);
        const found = objects.find(
          (object) => object.name === reqName && object.type === normalized && object.lines,
        );
        if (method === "GET") {
          if (!found || !found.lines) {
            return send(404, { detail: `Source ${reqType} ${reqName} not found` });
          }
          return send(200, {
            type: found.apiType,
            name: found.name,
            lines: [...found.lines],
            etag: computeSourceEtag(found.lines),
          });
        }
        if (method === "PUT") {
          if (!found || !found.lines) {
            return send(404, { detail: `Source ${reqType} ${reqName} not found` });
          }
          const lockState = getLock(found.type, found.name);
          if (lockState.locked && !lockState.own) {
            return send(423, lockState);
          }
          const parsed = parseJsonBody(bodyText);
          if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
          if (!Array.isArray(parsed.value.lines)) {
            return send(400, { detail: "Expected lines array in PUT /api/ide/source body" });
          }
          const nextLines = parsed.value.lines.map((line) => String(line));
          return executeSourceWrite({
            found,
            parsedValue: parsed.value,
            currentEtag: computeSourceEtag(found.lines),
            nextEtag: computeSourceEtag(nextLines),
            nextObjectLines: nextLines,
            responseMeta: {
              type: found.apiType,
              name: found.name,
            },
            etagLabel: found.name,
            req,
            res,
            matchedFault,
            send,
          });
        }
      }

      // Explicit object activation
      const activateMatch = /^\/api\/ide\/activate\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && activateMatch) {
        const reqType = decodeURIComponent(activateMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(activateMatch[2] ?? "").toUpperCase();
        const lockState = getLock(reqType, reqName);
        if (lockState.locked && !lockState.own) {
          return send(423, lockState);
        }
        const fault = takeMatchingActivationFault(reqName);
        if (fault || matchedFault?.mode === "partial_write") {
          return send(200, {
            name: reqName,
            status: "ACTIVATION_FAILED",
            errors: [
              {
                message:
                  fault?.message ??
                  matchedFault?.message ??
                  baseSap.writeScenarios.partialWriteActivationError,
              },
            ],
          });
        }
        return send(200, { name: reqName, status: "ACTIVATED", errors: [] });
      }

      // Class overview
      const overviewMatch = /^\/api\/ide\/class\/([^/]+)\/overview$/.exec(url.pathname);
      if (method === "GET" && overviewMatch) {
        const name = decodeURIComponent(overviewMatch[1] ?? "").toUpperCase();
        const overview = baseSap.classOverviews[name];
        if (!overview) return send(404, { detail: `Class ${name} not found` });
        return send(200, normalizeClassOverviewContract(overview));
      }

      if (
        method === "POST" &&
        /^\/(?:api\/sap-ade\/)?rpc\/sap\.navigation\.outline$/.test(url.pathname)
      ) {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { ok: false, error: "Invalid JSON body" });
        const p = parsed.value?.params ?? parsed.value ?? {};
        if (p.source !== undefined && p.source !== null && typeof p.source !== "string") {
          return send(400, { ok: false, error: "Некорректные параметры запроса outline." });
        }
        const reqType = p.objectType ? normalizeSapObjectType(p.objectType) : undefined;
        const reqName = p.objectName ? String(p.objectName).trim().toUpperCase() : undefined;
        const opts = { objectType: reqType, objectName: reqName };
        if (typeof p.source === "string") {
          return send(200, { ok: true, data: buildMockAbapOutline(p.source, opts) });
        }
        const reqFilename = typeof p.filename === "string" ? p.filename.trim() : "";
        const reqWorkspaceId = typeof p.workspaceId === "string" ? p.workspaceId.trim() : "";
        if (!reqFilename) {
          return send(400, {
            ok: false,
            error: "Укажите source или пару filename и workspaceId для построения outline.",
          });
        }
        if (!reqWorkspaceId) {
          return send(400, {
            ok: false,
            error: "Укажите workspaceId для чтения локального файла.",
          });
        }
        const base = reqFilename.split(/[\\/]/).pop() ?? "";
        const match =
          /^([a-z0-9_/$#-]+)(?:\.(clas|intf|prog|rept|incl|fugr|func)(?:\.[a-z0-9_]+)?)?\.abap$/i.exec(
            base,
          );
        const lookupName = reqName ?? match?.[1]?.toUpperCase();
        const lookupType = reqType ?? (match?.[2] ? normalizeSapObjectType(match[2]) : undefined);
        const found = objects.find(
          (o) => o.name === lookupName && (!lookupType || o.type === lookupType) && o.lines,
        );
        if (!found) {
          return send(404, { ok: false, error: `Файл outline не найден: "${reqFilename}".` });
        }
        return send(200, {
          ok: true,
          data: buildMockAbapOutline(found.lines.join("\n"), opts),
        });
      }

      const outlineMatch = /^\/api\/ide\/outline\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && outlineMatch) {
        const name = decodeURIComponent(outlineMatch[2] ?? "").toUpperCase();
        const overview = baseSap.classOverviews[name];
        const methods = Array.isArray(overview?.methods)
          ? overview.methods.map((item) => ({ name: item.name }))
          : [];
        return send(200, { name, type: "CLASS", methods });
      }

      const whereUsedMatch = /^\/api\/ide\/where-used\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && whereUsedMatch) {
        const name = decodeURIComponent(whereUsedMatch[1] ?? "").toUpperCase();
        const maxResults = Number(url.searchParams.get("max") ?? 50);
        const contextLines = Number(url.searchParams.get("context") ?? 3);
        const hits = baseSap.whereUsed.map((hit) => ({
          objectType: hit.objectType,
          objectName: hit.objectName,
          include: hit.include,
          kind: hit.kind,
          evidenceStatus: "verified",
          sourceLineCount: hit.snippet.split("\n").length,
          snippets: [
            {
              lineNumber: hit.line,
              snippetStartLine: Math.max(1, hit.line - 1),
              snippet: hit.snippet,
            },
          ],
        }));
        const payload = {
          objectName: name,
          maxResults: Number.isFinite(maxResults) ? maxResults : 50,
          contextLines: Number.isFinite(contextLines) ? contextLines : 3,
          hitCount: hits.length,
          hits,
        };
        if (whereUsedDelayMs > 0) {
          const cancelTimer = barrierQueue.scheduleTimer(() => {
            send(200, payload);
          }, whereUsedDelayMs);
          res.once("close", cancelTimer);
          return;
        }
        return send(200, payload);
      }

      // Message classes (T100 / SE91)
      const msgClassMatch = /^\/api\/ide\/messages\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && msgClassMatch) {
        const name = decodeURIComponent(msgClassMatch[1] ?? "").toUpperCase();
        const lang = (url.searchParams.get("langu") ?? url.searchParams.get("language") ?? "R")
          .trim()
          .toUpperCase();
        const msgClass = baseSap.messageClasses[name];
        if (!msgClass) return send(404, { detail: `Message class ${name} not found` });
        const messages = msgClass.languages[lang] ?? msgClass.languages.R ?? [];
        return send(200, {
          name: msgClass.name,
          type: msgClass.type,
          language: lang,
          description: msgClass.description,
          messages,
        });
      }

      // DDIC structures
      const structureMatch = /^\/api\/ide\/structures\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && structureMatch) {
        const name = decodeURIComponent(structureMatch[1] ?? "").toUpperCase();
        const table = baseSap.ddic[name];
        if (!table || table.kind !== "structure") {
          return send(404, { detail: `Structure ${name} not found` });
        }
        const hash = NodeCrypto.createHash("sha256")
          .update(`STRUCTURE:${name}:${JSON.stringify(table.fields)}`)
          .digest("hex");
        return send(200, {
          name,
          type: "STRUCTURE",
          tableClass: "INTTAB",
          packageName: table.packageName ?? defaultPackageName,
          description: table.description,
          hash,
          inactiveVersion: false,
          components: table.fields.map((field) => ({
            name: field.fieldname,
            kind: "dataElement",
            type: field.rollname,
            dataType: field.datatype,
            length: Number(field.leng),
            decimals: Number(field.decimals),
            description: field.description,
          })),
        });
      }

      // DDIC object read
      const ddicMatch = /^\/api\/ide\/ddic\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "GET" && ddicMatch) {
        const ddicKind = decodeURIComponent(ddicMatch[1] ?? "").toUpperCase();
        const name = decodeURIComponent(ddicMatch[2] ?? "").toUpperCase();
        const table = baseSap.ddic[name];
        if (!table) return send(404, { detail: `DDIC ${ddicKind} ${name} not found` });
        if ((ddicKind === "TABL" || ddicKind === "TABLE") && table.kind !== "table") {
          return send(404, { detail: `${name} is not a transparent table` });
        }
        if (ddicKind === "STRUCTURE" && table.kind !== "structure") {
          return send(404, { detail: `${name} is not a structure` });
        }
        const hash = NodeCrypto.createHash("sha256")
          .update(`${ddicKind}:${name}:${JSON.stringify(table.fields)}`)
          .digest("hex");
        return send(200, {
          name,
          type: ddicKind === "TABLE" ? "TABL" : ddicKind,
          packageName: table.packageName ?? defaultPackageName,
          description: table.description,
          hash,
          tables: {
            DD02V: [
              {
                TABNAME: name,
                TABCLASS: table.kind === "structure" ? "INTTAB" : "TRANSP",
                CONTFLAG: "A",
                DDTEXT: table.description,
              },
            ],
            DD03P: table.fields.map((field) => ({
              TABNAME: name,
              FIELDNAME: field.fieldname,
              POSITION: field.position,
              KEYFLAG: field.keyflag,
              ROLLNAME: field.rollname,
              DATATYPE: field.datatype,
              LENG: field.leng,
              DECIMALS: field.decimals,
              DOMNAME: field.domname,
              DDTEXT: field.description,
            })),
          },
        });
      }

      // Table definition & data
      const tableDefMatch = /^\/api\/ide\/tables\/([^/]+)\/definition$/.exec(url.pathname);
      if (method === "GET" && tableDefMatch) {
        const tableName = decodeURIComponent(tableDefMatch[1] ?? "").toUpperCase();
        const table = baseSap.ddic[tableName];
        if (!table) return send(404, { detail: `Table ${tableName} not found` });
        return send(200, {
          name: tableName,
          kind: table.kind,
          description: table.description,
          fields: table.fields,
        });
      }

      const tableDataMatch = /^\/api\/ide\/tables\/([^/]+)\/data$/.exec(url.pathname);
      if (method === "GET" && tableDataMatch) {
        const tableName = decodeURIComponent(tableDataMatch[1] ?? "").toUpperCase();
        if (tableName === "TDEVC") {
          const where = url.searchParams.get("where") ?? "";
          const eqMatch = /DEVCLASS\s*=\s*'([^']+)'/i.exec(where);
          const allPackages = baseSap.packages.map((pkg) => ({
            DEVCLASS: pkg.name,
            PARENTCL: pkg.parent,
            PDEVCLASS: "",
          }));
          const rows = eqMatch?.[1]
            ? allPackages.filter((row) => row.DEVCLASS === eqMatch[1].trim().toUpperCase())
            : allPackages;
          return send(200, { name: "TDEVC", fields: ["DEVCLASS", "PARENTCL", "PDEVCLASS"], rows });
        }
        if (tableName === "TADIR") {
          return send(200, {
            name: "TADIR",
            rows: objects.map((object) => ({
              PGMID: "R3TR",
              OBJECT: object.type,
              OBJ_NAME: object.name,
              DEVCLASS: object.devclass,
            })),
          });
        }
        if (tableName === "E070") {
          const filterSet = extractTransportFilter(url.searchParams.get("where") ?? "");
          const explicitParents = new Set(
            [...transports.values()]
              .filter((item) => item.strkorr)
              .map((item) => item.strkorr.toUpperCase()),
          );
          const rows = [];
          for (const item of transports.values()) {
            if (filterSet.size > 0 && !filterSet.has(item.trkorr)) continue;
            rows.push({
              TRKORR: item.trkorr,
              STRKORR: item.strkorr,
              TRFUNCTION: item.trfunction,
              TRSTATUS: item.status,
              AS4USER: item.user,
              TARSYSTEM: item.targetSystem ?? "TST",
              AS4DATE: item.date,
              AS4TIME: item.time,
            });
            if (item.trfunction === "K" && !explicitParents.has(item.trkorr)) {
              const lastChar = item.trkorr.slice(-1);
              const lastDigit = /^\d$/.test(lastChar) ? Number(lastChar) : NaN;
              const taskNumber = Number.isInteger(lastDigit)
                ? `${item.trkorr.slice(0, -1)}${(lastDigit + 5) % 10}`
                : `${item.trkorr}T1`;
              rows.push({
                TRKORR: taskNumber,
                STRKORR: item.trkorr,
                TRFUNCTION: "S",
                TRSTATUS: item.status,
                AS4USER: item.user,
                TARSYSTEM: "",
                AS4DATE: item.date,
                AS4TIME: item.time,
              });
            }
          }
          return send(200, {
            name: "E070",
            fields: [
              "TRKORR",
              "TRFUNCTION",
              "TRSTATUS",
              "TARSYSTEM",
              "AS4USER",
              "AS4DATE",
              "AS4TIME",
              "STRKORR",
            ],
            rows,
          });
        }
        if (tableName === "E07T") {
          const filterSet = extractTransportFilter(url.searchParams.get("where") ?? "");
          const rows = [...transports.values()]
            .filter((item) => filterSet.size === 0 || filterSet.has(item.trkorr))
            .map((item) => ({ TRKORR: item.trkorr, LANGU: "R", AS4TEXT: item.text }));
          return send(200, { name: "E07T", fields: ["TRKORR", "LANGU", "AS4TEXT"], rows });
        }
        if (tableName === "E071") {
          const filterSet = extractTransportFilter(url.searchParams.get("where") ?? "");
          const rows = [];
          for (const item of transports.values()) {
            if (filterSet.size > 0 && !filterSet.has(item.trkorr)) continue;
            for (const obj of item.objects) {
              rows.push({
                TRKORR: item.trkorr,
                PGMID: obj.pgmid,
                OBJECT: obj.type,
                OBJ_NAME: obj.name,
                LOCKFLAG: "X",
              });
            }
          }
          return send(200, {
            name: "E071",
            fields: ["TRKORR", "PGMID", "OBJECT", "OBJ_NAME", "LOCKFLAG"],
            rows,
          });
        }
        const table = baseSap.ddic[tableName];
        if (!table) return send(404, { detail: `Table ${tableName} not found` });
        const max = Number(url.searchParams.get("max") ?? 100);
        const rows = table.rows.slice(0, Number.isFinite(max) && max > 0 ? max : 100);
        return send(200, {
          name: tableName,
          fields: table.fields.map((field) => field.fieldname),
          rows,
          totalRows: table.rows.length,
        });
      }

      // SM12 object locks (read & unlock)
      const locksMatch = /^\/api\/ide\/locks\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (locksMatch) {
        const reqType = decodeURIComponent(locksMatch[1] ?? "").toUpperCase();
        const reqName = decodeURIComponent(locksMatch[2] ?? "").toUpperCase();
        if (method === "GET") {
          return send(200, { ...getLock(reqType, reqName), type: reqType });
        }
        if (method === "DELETE") {
          const unlocked = setLock({ type: reqType, name: reqName, locked: false });
          return send(200, { ...unlocked, type: reqType });
        }
      }

      // CTS transport status
      if (method === "POST" && url.pathname === "/api/ide/objects/transport-status") {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
        const response = (parsed.value.objects ?? []).map((item) => {
          const name = String(item.name ?? "").toUpperCase();
          const type = String(item.type ?? "").toUpperCase();
          const found = objects.find((object) => object.name === name);
          const matching = [...transports.values()].filter((tr) =>
            tr.objects.some((obj) => obj.name === name),
          );
          const selected =
            matching.find((tr) => tr.trkorr === primaryTransport) ??
            matching[0] ??
            transports.get(primaryTransport);
          return {
            type,
            name,
            packageName: found?.devclass ?? defaultPackageName,
            supported: true,
            entries: selected
              ? [
                  {
                    trkorr: selected.trkorr,
                    task: null,
                    owner: selected.user,
                    modifiable: selected.status === "D",
                    part: null,
                  },
                ]
              : [],
          };
        });
        return send(200, response);
      }

      // Packages lookup
      if (method === "GET" && url.pathname.startsWith("/api/ide/packages")) {
        const suffix = url.pathname.slice("/api/ide/packages".length).replace(/^\/+/, "");
        if (!suffix) {
          return send(200, {
            objects: baseSap.packages.map((pkg) => ({
              type: "DEVC",
              name: pkg.name,
              devclass: pkg.parent,
              description: pkg.description,
            })),
            limitReached: false,
          });
        }
        const pkgName = decodeURIComponent(suffix.split("/")[0] ?? "").toUpperCase();
        return send(200, {
          name: pkgName,
          objects: objects
            .filter((object) => object.devclass === pkgName)
            .map((object) => ({
              type: object.type,
              name: object.name,
              devclass: object.devclass,
              description: object.description,
            })),
          limitReached: false,
        });
      }

      // ATC variants & check
      if (method === "GET" && url.pathname === "/api/ide/atc/variants") {
        return send(200, {
          defaultVariant: baseSap.atc.defaultVariant,
          variants: baseSap.atc.variants,
        });
      }
      if (method === "POST" && url.pathname === "/api/ide/atc/check") {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
        const variant = String(parsed.value.variant ?? baseSap.atc.defaultVariant);
        const requestedNames = Array.isArray(parsed.value.objects)
          ? new Set(
              parsed.value.objects.map((entry) =>
                String(typeof entry === "string" ? entry : (entry?.name ?? ""))
                  .trim()
                  .toUpperCase(),
              ),
            )
          : undefined;
        const findings = requestedNames
          ? baseSap.atc.findings.filter((item) => requestedNames.has(item.object.toUpperCase()))
          : baseSap.atc.findings;
        return send(200, { variant, findings });
      }

      // ABAP Unit execution
      if (method === "POST" && url.pathname === "/api/ide/unit-tests/run") {
        return send(200, baseSap.abapUnit);
      }
      const unitByObjectMatch = /^\/api\/ide\/unit\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (method === "POST" && unitByObjectMatch) {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
        const type = decodeURIComponent(unitByObjectMatch[1] ?? "").toUpperCase();
        const name = decodeURIComponent(unitByObjectMatch[2] ?? "").toUpperCase();
        const runMode =
          String(parsed.value?.runMode || "A")
            .trim()
            .toUpperCase() || "A";
        const unit = baseSap.abapUnit ?? {};
        const tests = Array.isArray(unit.tests) ? unit.tests : [];
        const rawFailed = Number(unit.failed ?? 0);
        const failureCount = Number.isFinite(rawFailed) ? Math.max(0, Math.trunc(rawFailed)) : 0;
        const rawPassed = Number(unit.passed ?? 0);
        const passedCount = Number.isFinite(rawPassed) ? Math.max(0, Math.trunc(rawPassed)) : 0;
        const executedMethods = tests.length > 0 ? tests.length : passedCount + failureCount;
        const testClass =
          String(unit.testClass || "LTC_UNIT")
            .trim()
            .toUpperCase() || "LTC_UNIT";
        const details = [
          `${executedMethods} methods, ${failureCount} failures`,
          ...tests
            .filter((test) => test && typeof test.name === "string" && test.name.trim().length > 0)
            .map((test) => {
              const methodName = test.name.trim().toUpperCase();
              const statusText = String(test.status ?? "")
                .trim()
                .toLowerCase();
              const isFail =
                statusText === "failed" || statusText === "fail" || statusText === "error";
              const detailMsg = typeof test.message === "string" ? test.message.trim() : "";
              return `${testClass}=>${methodName}: ${isFail ? "FAIL" : "OK"}${detailMsg ? ` ${detailMsg}` : ""}`;
            }),
        ];
        return send(200, {
          type,
          name,
          passed: failureCount === 0,
          testsFound: true,
          failureCount,
          details,
          warning: null,
          message:
            typeof unit.message === "string" && unit.message.length > 0 ? unit.message : null,
          status: 0,
          runMode,
          executedMethods,
        });
      }

      // Client push outcome reports (sap-mcp v1.37.5 ClientReportAccepted contract)
      if (method === "POST" && url.pathname === "/api/ide/client/pushes") {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON body" });
        pushSeq += 1;
        const id = `push-${pushSeq}`;
        clientPushes.push({
          id,
          payload: parsed.value,
          userAgent,
          clientName: String(req.headers["x-client-name"] ?? ""),
          clientVersion: String(req.headers["x-client-version"] ?? ""),
          sapSystem,
        });
        return send(200, { id });
      }

      // Stateless SAP MCP passthrough endpoint (/mcp/{systemId})
      if (method === "POST" && /^\/mcp\/[^/]+$/.test(url.pathname)) {
        const parsed = parseJsonBody(bodyText);
        if (!parsed.ok) return send(400, { detail: "Invalid JSON-RPC body" });
        const rpc = parsed.value;
        if (rpc.method === "initialize") {
          return send(200, {
            jsonrpc: "2.0",
            id: rpc.id ?? 1,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-ru-sap-mcp", version: "1.0.0" },
            },
          });
        }
        if (rpc.method === "notifications/initialized") {
          return send(202, {});
        }
        if (rpc.method === "tools/list") {
          return send(200, {
            jsonrpc: "2.0",
            id: rpc.id ?? 1,
            result: {
              tools: [
                {
                  name: "list_dumps",
                  description: "Список дампов ST22",
                  inputSchema: { type: "object", properties: {} },
                },
                {
                  name: "read_dump",
                  description: "Детали дампа ST22",
                  inputSchema: { type: "object", properties: {} },
                },
              ],
            },
          });
        }
        if (rpc.method === "tools/call") {
          const toolName = rpc.params?.name ?? "";
          const toolArgs = rpc.params?.arguments ?? {};
          const requestedUser =
            typeof toolArgs.user === "string" ? toolArgs.user.trim().toUpperCase() : "";
          const filterUser = requestedUser === "*" ? "" : requestedUser;
          if (toolName === "list_dumps") {
            const dumps = filterUser
              ? baseSap.dumps.filter((item) => item.user.toUpperCase() === filterUser)
              : baseSap.dumps;
            const payload = { dumps };
            return send(200, {
              jsonrpc: "2.0",
              id: rpc.id ?? 1,
              result: {
                structuredContent: payload,
                content: [{ type: "text", text: JSON.stringify(payload) }],
                isError: false,
              },
            });
          }
          if (toolName === "read_dump") {
            const matched =
              (filterUser
                ? baseSap.dumps.find((item) => item.user.toUpperCase() === filterUser)
                : undefined) ?? baseSap.dumps[0];
            return send(200, {
              jsonrpc: "2.0",
              id: rpc.id ?? 1,
              result: {
                structuredContent: matched,
                content: [{ type: "text", text: JSON.stringify(matched) }],
                isError: false,
              },
            });
          }
        }
        return send(200, { jsonrpc: "2.0", id: rpc.id ?? 1, result: {} });
      }

      return send(404, { detail: `Unhandled mock SAP endpoint: ${method} ${url.pathname}` });
    });
  });

  const getState = () => ({
    systemId,
    client,
    label,
    primaryTransport,
    secondaryTransport,
    requestCount: requests.length,
    unhandledCount: unhandledRequests.length,
    faults: [...faultRules],
    locks: [...locks.values()],
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not bind deterministic SAP mock HTTP server.");
  }

  return {
    baseUrl: `http://${host}:${address.port}`,
    host,
    port: address.port,
    systemId,
    client,
    label,
    primaryTransport,
    secondaryTransport,
    get requests() {
      return requests;
    },
    get unhandledRequests() {
      return unhandledRequests;
    },
    get clientPushes() {
      return clientPushes;
    },
    pauseNextWrite: barrierQueue.pauseNextWrite,
    failNextActivationOnce,
    setFault,
    clearFaults,
    setLock,
    clearLocks,
    reset,
    getObjectLines: (name) => {
      const found = objects.find(
        (object) =>
          object.name ===
          String(name ?? "")
            .trim()
            .toUpperCase(),
      );
      return found?.lines ? [...found.lines] : undefined;
    },
    getTransport: (trkorr) => {
      const found = transports.get(
        String(trkorr ?? "")
          .trim()
          .toUpperCase(),
      );
      return found ? { ...found, objects: found.objects.map((obj) => ({ ...obj })) } : undefined;
    },
    getState,
    close: () => {
      barrierQueue.close();
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
