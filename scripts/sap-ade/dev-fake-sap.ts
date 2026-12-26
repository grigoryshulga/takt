// Development only: serves the deterministic Russian-fixture SAP REST/MCP mock server until Ctrl-C.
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

const KNOWN = new Set(
  "--host --port --fault --delay-ms --system-id --client --label --lock-object --lock-owner".split(
    " ",
  ),
);

export function parseDevFakeSapArgs(argv: ReadonlyArray<string> = []): DevFakeSapOptions {
  const args = argv[0] === "--" ? argv.slice(1) : argv;
  const raw: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (!KNOWN.has(flag)) throw new Error(`Unknown option: ${arg}`);
    const val = eq >= 0 ? arg.slice(eq + 1) : args[++i];
    if (!val || (eq < 0 && val.startsWith("-"))) throw new Error(`${flag} requires a value.`);
    raw[flag] = val;
  }
  const port = raw["--port"] !== undefined ? Number.parseInt(raw["--port"], 10) : 4080;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("--port must be 0..65535.");
  const defaultFault = raw["--fault"] !== undefined ? parseFaultMode(raw["--fault"]) : undefined;
  if (
    raw["--fault"] !== undefined &&
    raw["--fault"].trim().toLowerCase() !== "none" &&
    !defaultFault
  )
    throw new Error(`Unsupported --fault value: ${raw["--fault"]}`);
  const delayMs =
    raw["--delay-ms"] !== undefined ? Number.parseInt(raw["--delay-ms"], 10) : undefined;
  if (delayMs !== undefined && (!Number.isInteger(delayMs) || delayMs < 0))
    throw new Error("--delay-ms must be >= 0.");
  const initialLocks: SapMockLockInput[] = [];
  if (raw["--lock-object"]) {
    const parts = raw["--lock-object"].split(":");
    initialLocks.push({
      type: parts.length > 1 ? (parts[0] ?? "CLAS") : "CLAS",
      name: parts.length > 1 ? parts.slice(1).join(":") : (parts[0] ?? ""),
      locked: true,
      ...(raw["--lock-owner"] && { owner: raw["--lock-owner"] }),
    });
  }
  return {
    host: raw["--host"] ?? "127.0.0.1",
    port,
    ...(defaultFault && { defaultFault }),
    ...(delayMs !== undefined && { delayMs }),
    ...(raw["--system-id"] && { systemId: raw["--system-id"] }),
    ...(raw["--client"] && { client: raw["--client"] }),
    ...(raw["--label"] && { label: raw["--label"] }),
    initialLocks,
  };
}

async function main(): Promise<void> {
  const opts = parseDevFakeSapArgs(NodeProcess.argv.slice(2));
  const server = await startRuSapMockServer(opts);
  NodeProcess.stdout.write(
    `Fake SAP mock server (${server.label}) at ${server.baseUrl} [${server.systemId}/${server.client}, TR: ${server.primaryTransport}, fault: ${opts.defaultFault ?? "none"}]\n`,
  );
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void server.close().finally(() => NodeProcess.exit(0));
  };
  const proc =
    (NodeProcess as unknown as { readonly default?: NodeJS.Process }).default ?? NodeProcess;
  proc.on("SIGINT", shutdown);
  proc.on("SIGTERM", shutdown);
}

if (
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href
)
  void main().catch((e: unknown) => {
    NodeProcess.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    NodeProcess.exit(1);
  });
