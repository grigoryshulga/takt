// Development only: serves the deterministic Russian-fixture SAP REST/MCP mock server until Ctrl-C.
// Usage: pnpm run dev:fake-sap [--port 4080] [--fault none|401|403|500|sm12|timeout|vpn_drop] [--delay-ms 40]
// oxlint-disable effecttsgo/node-builtin-import -- Standalone Node dev CLI boundary outside the Effect runtime.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  parseFaultMode,
  startRuSapMockServer,
  type SapMockFaultMode,
  type SapMockLockInput,
} from "./sap-mock-server.mjs";

export interface DevFakeSapOptions {
  readonly host: string;
  readonly port: number;
  readonly defaultFault?: SapMockFaultMode | undefined;
  readonly delayMs?: number | undefined;
  readonly systemId?: string | undefined;
  readonly client?: string | undefined;
  readonly label?: string | undefined;
  readonly initialLocks: ReadonlyArray<SapMockLockInput>;
}

const requireFlagValue = (argv: ReadonlyArray<string>, index: number, flag: string): string => {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
};

export function parseDevFakeSapArgs(argv: ReadonlyArray<string> = []): DevFakeSapOptions {
  let host = "127.0.0.1";
  let port = 4080;
  let defaultFault: SapMockFaultMode | undefined;
  let delayMs: number | undefined;
  let systemId: string | undefined;
  let client: string | undefined;
  let label: string | undefined;
  let lockObject: string | undefined;
  let lockOwner: string | undefined;

  const args = argv[0] === "--" ? argv.slice(1) : argv;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const [flag, inlineValue] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    const readValue = () =>
      inlineValue !== undefined ? inlineValue : requireFlagValue(args, i++, flag);

    if (flag === "--host") {
      host = readValue();
    } else if (flag === "--port") {
      const parsed = Number.parseInt(readValue(), 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error("--port must be an integer between 0 and 65535.");
      }
      port = parsed;
    } else if (flag === "--fault") {
      const raw = readValue();
      const parsed = parseFaultMode(raw);
      if (raw.trim().toLowerCase() !== "none" && !parsed) {
        throw new Error(`Unsupported --fault value: ${raw}`);
      }
      defaultFault = parsed;
    } else if (flag === "--delay-ms") {
      const parsed = Number.parseInt(readValue(), 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error("--delay-ms must be a non-negative integer.");
      }
      delayMs = parsed;
    } else if (flag === "--system-id") {
      systemId = readValue();
    } else if (flag === "--client") {
      client = readValue();
    } else if (flag === "--label") {
      label = readValue();
    } else if (flag === "--lock-object") {
      lockObject = readValue();
    } else if (flag === "--lock-owner") {
      lockOwner = readValue();
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const initialLocks: SapMockLockInput[] = [];
  if (lockObject) {
    const parts = lockObject.split(":");
    const type = parts.length > 1 ? (parts[0] ?? "CLAS") : "CLAS";
    const name = parts.length > 1 ? parts.slice(1).join(":") : (parts[0] ?? "");
    initialLocks.push({
      type,
      name,
      locked: true,
      ...(lockOwner ? { owner: lockOwner } : {}),
    });
  }

  return {
    host,
    port,
    ...(defaultFault ? { defaultFault } : {}),
    ...(delayMs !== undefined ? { delayMs } : {}),
    ...(systemId ? { systemId } : {}),
    ...(client ? { client } : {}),
    ...(label ? { label } : {}),
    initialLocks,
  };
}

async function main(): Promise<void> {
  const options = parseDevFakeSapArgs(NodeProcess.argv.slice(2));
  const server = await startRuSapMockServer({
    host: options.host,
    port: options.port,
    ...(options.defaultFault ? { defaultFault: options.defaultFault } : {}),
    ...(options.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
    ...(options.systemId ? { systemId: options.systemId } : {}),
    ...(options.client ? { client: options.client } : {}),
    ...(options.label ? { label: options.label } : {}),
    initialLocks: options.initialLocks,
  });

  NodeProcess.stdout.write(
    [
      `Fake SAP mock server (${server.label}) is up at ${server.baseUrl}`,
      `  System: ${server.systemId} (client ${server.client})`,
      `  Transports: ${server.primaryTransport}, ${server.secondaryTransport}`,
      `  Default fault: ${options.defaultFault ?? "none"}`,
      `  Control API: GET ${server.baseUrl}/__mock/state | POST ${server.baseUrl}/__mock/fault | POST ${server.baseUrl}/__mock/locks | POST ${server.baseUrl}/__mock/reset`,
      `  Header fault override: x-mock-sap-fault: 401|403|500|sm12|timeout|vpn_drop|etag_conflict|partial_write`,
      "Ctrl-C stops the server.",
      "",
    ].join("\n"),
  );

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void server.close().finally(() => {
      NodeProcess.exit(0);
    });
  };
  const proc =
    (NodeProcess as unknown as { readonly default?: NodeJS.Process }).default ?? NodeProcess;
  proc.on("SIGINT", shutdown);
  proc.on("SIGTERM", shutdown);
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  void main().catch((error: unknown) => {
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(1);
  });
}
