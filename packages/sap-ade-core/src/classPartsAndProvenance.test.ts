// @effect-diagnostics nodeBuiltinImport:off -- Framework-free @sap-ade/core test drives Node git, fs, http, and the vendored sidecar directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
// @ts-expect-error -- vendored JS module has no .d.mts
import * as localChanges from "../vendor/git/local-changes.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { orderBatch } from "../vendor/publish/publish-order.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { createSourcePublisher } from "../vendor/publish/source-publish.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { createReviewProvenance } from "../vendor/sap/review-provenance.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { preflight, summaryFor } from "../vendor/sap/sap-operation-rules.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { createSapOperations } from "../vendor/sap/sap-operations.mjs";
// @ts-expect-error -- vendored JS module has no .d.mts
import { digest } from "../vendor/sap/sap-route.mjs";
import { diffSuffix } from "../vendor/ui-models/diff-document.mjs";

const tempDirs: string[] = [];

const etagFor = (lines: readonly string[]): string =>
  `"${NodeCrypto.createHash("sha256").update(lines.join("\n")).digest("hex")}"`;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await NodeFSP.rm(dir, { force: true, recursive: true });
  }
});

async function initGitWorktree(dir: string, files: Record<string, string>): Promise<string> {
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Test User");
  for (const [rel, content] of Object.entries(files)) {
    const abs = NodePath.join(dir, rel);
    await NodeFSP.mkdir(NodePath.dirname(abs), { recursive: true });
    await NodeFSP.writeFile(abs, content, "utf8");
  }
  git("add", ".");
  git("commit", "-q", "-m", "baseline");
  return git("rev-parse", "HEAD");
}

function makeMemoryStorage() {
  const map = new Map<string, unknown>();
  return {
    delete: async (key: string) => {
      map.delete(key);
    },
    get: async (key: string) => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    keys: async () => [...map.keys()],
    set: async (key: string, value: unknown) => {
      map.set(key, structuredClone(value));
    },
  };
}

const classPartToolCatalog = [
  {
    inputSchema: {
      additionalProperties: false,
      properties: {
        description: { type: "string" },
        expectedEtag: { type: "string" },
        name: { type: "string" },
        source: { type: "string" },
        transport: { type: "string" },
        type: { enum: ["CLASS", "INTERFACE", "REPORT", "INCLUDE", "FUNCTION"], type: "string" },
      },
      required: ["type", "name", "source", "expectedEtag"],
      type: "object",
    },
    name: "sap_write_source",
  },
  {
    inputSchema: {
      additionalProperties: false,
      properties: {
        expectedEtag: { type: "string" },
        lines: { items: { type: "string" }, type: "array" },
        name: { type: "string" },
        part: { enum: ["locals_def", "locals_imp", "macros", "testclasses"], type: "string" },
        transport: { type: "string" },
      },
      required: ["name", "part", "lines", "transport"],
      type: "object",
    },
    name: "sap_write_class_part",
  },
];

describe("Issue #7: class parts, CTS preflight, provenance, and bundled sidecar", () => {
  it("enforces CTS conflict and own-task checks in sap_write_class_part preflight while allowing parent-level holder rows", async () => {
    const beforeLines = ["CLASS ltc_test DEFINITION FOR TESTING.", "ENDCLASS."];
    const beforeEtag = etagFor(beforeLines);
    const afterLines = ["CLASS ltc_test DEFINITION FOR TESTING.", "  METHODS ok.", "ENDCLASS."];
    const scope = { client: "100", system: "ERP" };
    const profile = {
      baseUrl: "https://sap.example.invalid",
      client: "100",
      id: "erp",
      system: "ERP",
    };

    const makeCall =
      ({ entries, tasks = ["RD0K9A4XHT"] }: { entries: unknown[]; tasks?: string[] }) =>
      async (tool: string, args: Record<string, unknown>) => {
        if (tool === "sap_read_class_part") {
          return {
            etag: beforeEtag,
            lines: beforeLines,
            name: "ZCL_DEMO",
            part: "testclasses",
            type: "CLASS",
          };
        }
        if (tool === "sap_object_status") {
          return {
            locks: { locked: false, name: "ZCL_DEMO", own: false, owner: null, type: "CLASS" },
            occupancy: {
              entries,
              name: "ZCL_DEMO",
              packageName: "ZPKG",
              supported: true,
              type: "CLASS",
            },
          };
        }
        if (tool === "sap_get_transport") {
          return {
            header: { status: "D", strkorr: "", trkorr: args.transport, user: "DEVUSER" },
          };
        }
        if (tool === "sap_workbench_tasks") {
          return { tasks, transport: args.transport, user: "DEVUSER" };
        }
        throw new Error(`Unexpected SAP call: ${tool}`);
      };

    const ok = await preflight(
      "sap_write_class_part",
      {
        expectedEtag: beforeEtag,
        lines: afterLines,
        name: "ZCL_DEMO",
        part: "testclasses",
        transport: "RD0K9A4WZV",
      },
      scope,
      makeCall({
        entries: [
          { modifiable: true, owner: "DEVUSER", part: null, task: null, trkorr: "RD0K9A4WZV" },
          {
            modifiable: true,
            owner: "DEVUSER",
            part: null,
            task: "RD0K9A4XHT",
            trkorr: "RD0K9A4WZV",
          },
        ],
      }),
      profile,
    );
    expect(ok.changed).toBe(true);
    expect(ok.diff).toContain("+  METHODS ok.");

    await expect(
      preflight(
        "sap_write_class_part",
        {
          expectedEtag: beforeEtag,
          lines: afterLines,
          name: "ZCL_DEMO",
          part: "testclasses",
          transport: "RD0K9A4WZV",
        },
        scope,
        makeCall({
          entries: [
            {
              modifiable: true,
              owner: "OTHER",
              part: "CINC CCAU",
              task: "RD0K999998",
              trkorr: "RD0K999999",
            },
          ],
        }),
        profile,
      ),
    ).rejects.toMatchObject({ sapCode: "TRANSPORT_CONFLICT" });

    await expect(
      preflight(
        "sap_write_class_part",
        {
          expectedEtag: beforeEtag,
          lines: afterLines,
          name: "ZCL_DEMO",
          part: "testclasses",
          transport: "RD0K9A4WZV",
        },
        scope,
        makeCall({
          entries: [
            { modifiable: true, owner: "DEVUSER", part: null, task: null, trkorr: "RD0K9A4WZV" },
          ],
          tasks: [],
        }),
        profile,
      ),
    ).rejects.toMatchObject({ sapCode: "OWN_TASK_REQUIRED" });
  });

  it("supports checked-out and newly added class-part files in readPublicationFile and batches main + testclasses", async () => {
    const dir = await makeTempDir("sap-ade-core-parts-");
    const mainBefore = ["CLASS zcl_demo DEFINITION PUBLIC.", "PUBLIC SECTION.", "ENDCLASS."];
    const mainAfter = [
      "CLASS zcl_demo DEFINITION PUBLIC.",
      "PUBLIC SECTION.",
      "  METHODS run.",
      "ENDCLASS.",
    ];
    const testBefore = ["CLASS ltc_demo DEFINITION FOR TESTING.", "ENDCLASS."];
    const testAfter = [
      "CLASS ltc_demo DEFINITION FOR TESTING.",
      "  METHODS test_run.",
      "ENDCLASS.",
    ];
    const mainBeforeText = `${mainBefore.join("\n")}\n`;
    const testBeforeText = `${testBefore.join("\n")}\n`;
    const mainEtag = etagFor(mainBefore);
    const testEtag = etagFor(testBefore);

    const sha = await initGitWorktree(dir, {
      "src/zcl_demo.clas.abap": mainBeforeText,
      "src/zcl_demo.clas.testclasses.abap": testBeforeText,
    });
    await NodeFSP.writeFile(
      NodePath.join(dir, "src/zcl_demo.clas.abap"),
      `${mainAfter.join("\n")}\n`,
      "utf8",
    );
    await NodeFSP.writeFile(
      NodePath.join(dir, "src/zcl_demo.clas.testclasses.abap"),
      `${testAfter.join("\n")}\n`,
      "utf8",
    );
    await NodeFSP.writeFile(
      NodePath.join(dir, "src/zcl_demo.clas.macros.abap"),
      "DEFINE m.\nEND-OF-DEFINITION.\n",
    );

    const baseline = {
      client: "100",
      etag: mainEtag,
      hash: digest([
        ["zcl_demo.clas.abap", mainBeforeText],
        ["zcl_demo.clas.testclasses.abap", testBeforeText],
      ]),
      paths: ["src/zcl_demo.clas.abap", "src/zcl_demo.clas.testclasses.abap"],
      sha,
      system: "ERP",
    };
    const profile = {
      baseUrl: "https://sap.example.invalid",
      client: "100",
      id: "erp",
      label: "ERP",
      system: "ERP",
      verification: "verified",
    };
    const context = {
      executable: "/usr/bin/true",
      profile,
      saved: { baselines: { "CLASS:ZCL_DEMO": baseline }, profile, transports: ["RD0K9A4WZV"] },
      workspace: { hostId: "local", id: "wt-1", kind: "worktree", path: dir },
    };

    expect(
      localChanges.sourceFileTarget("src/zcl_demo.clas.testclasses.abap", "CLASS:ZCL_DEMO"),
    ).toBeNull();
    expect(
      localChanges.localSourceFileTarget("src/zcl_demo.clas.testclasses.abap", "CLASS:ZCL_DEMO"),
    ).toEqual({
      name: "ZCL_DEMO",
      part: "testclasses",
      type: "CLASS",
    });

    const tc = await localChanges.readPublicationFile(
      context,
      "src/zcl_demo.clas.testclasses.abap",
    );
    expect(tc.target).toEqual({ name: "ZCL_DEMO", part: "testclasses", type: "CLASS" });
    const mac = await localChanges.readPublicationFile(context, "src/zcl_demo.clas.macros.abap");
    expect(mac.target).toEqual({ name: "ZCL_DEMO", part: "macros", type: "CLASS" });
    expect(mac.original).toBe("");

    const occupancyEntries = [
      { modifiable: true, owner: "DEVUSER", part: null, task: null, trkorr: "RD0K9A4WZV" },
      { modifiable: true, owner: "DEVUSER", part: null, task: "RD0K9A4XHT", trkorr: "RD0K9A4WZV" },
    ];
    const mockCall = async (tool: string, args: Record<string, unknown>) => {
      if (tool === "sap_read_source") {
        return {
          etag: mainEtag,
          lines: mainBefore,
          locals: { localsDef: [], localsImp: [], macros: [], testClasses: testBefore },
          name: "ZCL_DEMO",
          type: "CLASS",
        };
      }
      if (tool === "sap_read_class_part") {
        return args.part === "testclasses"
          ? {
              etag: testEtag,
              lines: testBefore,
              name: "ZCL_DEMO",
              part: "testclasses",
              type: "CLASS",
            }
          : {
              etag: null,
              lines: [],
              name: "ZCL_DEMO",
              part: args.part,
              readback: "NO_CODE",
              type: "CLASS",
            };
      }
      if (tool === "sap_object_status") {
        return {
          locks: { locked: false, name: "ZCL_DEMO", own: false, owner: null, type: "CLASS" },
          occupancy: {
            entries: occupancyEntries,
            name: "ZCL_DEMO",
            packageName: "ZPKG",
            supported: true,
            type: "CLASS",
          },
        };
      }
      if (tool === "sap_get_transport") {
        return { header: { status: "D", strkorr: "", trkorr: "RD0K9A4WZV", user: "DEVUSER" } };
      }
      if (tool === "sap_workbench_tasks") {
        return { tasks: ["RD0K9A4XHT"], transport: "RD0K9A4WZV", user: "DEVUSER" };
      }
      if (tool === "sap_check_source") {
        return { checkedSource: "BUFFER", errors: [], status: "OK", subrc: 0 };
      }
      if (tool === "sap_preview_write") {
        return {
          changed: true,
          creation: false,
          diff: "--- SAP before\n+++ proposed\n@@ -1,3 +1,4 @@\n CLASS zcl_demo DEFINITION PUBLIC.\n PUBLIC SECTION.\n+  METHODS run.\n ENDCLASS.\n",
          expectedEtag: mainEtag,
          locks: { locked: false, name: "ZCL_DEMO", own: false, owner: null, type: "CLASS" },
          occupancy: {
            entries: occupancyEntries,
            name: "ZCL_DEMO",
            packageName: "ZPKG",
            supported: true,
            type: "CLASS",
          },
          syntax: { checkedSource: "BUFFER", errors: [], status: "OK", subrc: 0 },
          system: "ERP",
          target: { name: "ZCL_DEMO", type: "CLASS" },
          transport: "RD0K9A4WZV",
          writeState: "ACTIVE",
        };
      }
      if (tool === "sap_write_source") {
        return {
          etag: etagFor(mainAfter),
          mutationPerformed: true,
          occupancy: {
            entries: occupancyEntries,
            name: "ZCL_DEMO",
            packageName: "ZPKG",
            supported: true,
            type: "CLASS",
          },
          sourceVerified: true,
          state: "ACTIVE",
          status: "CLASS_SOURCE_WRITTEN",
          transportVerified: true,
        };
      }
      if (tool === "sap_write_class_part") {
        return {
          etag: etagFor(testAfter),
          mutationPerformed: true,
          occupancy: {
            entries: occupancyEntries,
            name: "ZCL_DEMO",
            packageName: "ZPKG",
            supported: true,
            type: "CLASS",
          },
          part: "testclasses",
          sourceVerified: true,
          status: "TEST_CLASSES_WRITTEN",
        };
      }
      throw new Error(`Unexpected SAP call: ${tool}`);
    };

    const storage = makeMemoryStorage();
    const session = async (
      _ctx: unknown,
      _sig: unknown,
      fn: (adapterSession: {
        list: () => Promise<typeof classPartToolCatalog>;
        call: typeof mockCall;
        hasCredentialText: () => boolean;
        redactText: (value: string) => string;
      }) => Promise<unknown>,
    ) =>
      fn({
        call: mockCall,
        hasCredentialText: () => false,
        list: async () => classPartToolCatalog,
        redactText: (value) => value,
      });

    const sourcePublisher = createSourcePublisher({
      loadContext: async () => context,
      readSap: async (
        _ctx: unknown,
        _sig: unknown,
        fn: (
          call: typeof mockCall,
          stop: unknown,
          list: () => Promise<unknown>,
        ) => Promise<unknown>,
      ) => fn(mockCall, _sig, async () => classPartToolCatalog),
      readSapSession: session,
      requireFocus: async () => {},
      storage,
    });

    const operations = createSapOperations({
      listWorkspaces: async () => ({ truncated: false, workspaces: [context.workspace] }),
      readLocalSource: (
        ctx: { workspace: { id: string } },
        descriptor: Record<string, unknown>,
        sig: unknown,
      ) => sourcePublisher.readLocalFile({ ...descriptor, workspaceId: ctx.workspace.id }, sig),
      session,
      storage,
      verifyLocalSource: (
        ctx: { workspace: { id: string } },
        descriptor: Record<string, unknown>,
        sig: unknown,
      ) => sourcePublisher.inspectFile({ ...descriptor, workspaceId: ctx.workspace.id }, sig),
    });

    const inspection = await sourcePublisher.inspectFile({
      path: "src/zcl_demo.clas.testclasses.abap",
      transport: "RD0K9A4WZV",
      workspaceId: "wt-1",
    });
    const plan1 = await operations.prepareLocalSource(context, {
      description: "Tests",
      inspection,
      path: "src/zcl_demo.clas.testclasses.abap",
      proposal: { title: "Tests" },
      transport: "RD0K9A4WZV",
    });
    const plan1Refreshed = await operations.prepareLocalSource(context, {
      description: "Tests",
      inspection,
      path: "src/zcl_demo.clas.testclasses.abap",
      proposal: { title: "Tests" },
      transport: "RD0K9A4WZV",
    });
    expect(plan1Refreshed.id).toBe(plan1.id);
    expect(plan1Refreshed.updatedAt).not.toBe(plan1.updatedAt);

    await operations.dismiss(context, plan1.id);

    const ordered = orderBatch([
      {
        name: "sap_write_class_part",
        summary: summaryFor("sap_write_class_part", { name: "ZCL_DEMO", part: "testclasses" }),
      },
      {
        name: "sap_write_source",
        summary: summaryFor("sap_write_source", { name: "ZCL_DEMO", type: "CLASS" }),
      },
    ]);
    expect(ordered.steps.map((step: { name: string }) => step.name)).toEqual([
      "sap_write_source",
      "sap_write_class_part",
    ]);

    const batch = await operations.prepareBatch(context, {
      steps: [
        { localSource: { path: "src/zcl_demo.clas.testclasses.abap", transport: "RD0K9A4WZV" } },
        { localSource: { path: "src/zcl_demo.clas.abap", transport: "RD0K9A4WZV" } },
      ],
      title: "Class and tests",
    });
    const doc = await operations.reviewDocument(context, batch.id);
    expect(doc.complete).toBe(true);
    const confirmed = await operations.confirm(context, batch.id, undefined, doc.reviewDigest);
    expect(confirmed.state).toBe("confirmed");
  });

  it("propagates requireBoundFocus errors from review-provenance verify() instead of masking them as stale", async () => {
    const dir = await makeTempDir("sap-ade-core-prov-");
    const content = "version: 1\n\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new\n";
    const contentDigest = NodeCrypto.createHash("sha256").update(content).digest("hex");
    const path = `review${diffSuffix}`;
    let focusError: Error | null = null;
    const reviews = createReviewProvenance({
      openEditor: async () => ({ opened: true }),
      requireBoundFocus: async () => {
        if (focusError) throw focusError;
      },
    });
    const context = {
      saved: {
        profile: {
          baseUrl: "https://sap.example.invalid",
          client: "100",
          id: "p1",
          system: "ERP",
        },
      },
      workspace: { id: "w1", path: dir },
    };
    const signal = AbortSignal.timeout(5_000);
    const opened = await reviews.open(
      context,
      { id: "plan-1", kind: "operation" },
      "digest-1",
      async () => {
        await NodeFSP.writeFile(NodePath.join(dir, path), content, "utf8");
        return {
          approval: { canApprove: true },
          contentBytes: Buffer.byteLength(content),
          contentDigest,
          path,
        };
      },
      signal,
    );
    const review = reviews.find({
      reviewDigest: "digest-1",
      token: opened.token,
      workspaceId: "w1",
    });

    focusError = new Error("Откройте нужное SAP-worktree и повторите действие.");
    await expect(reviews.verify(review, signal)).rejects.toMatchObject({
      message: "Откройте нужное SAP-worktree и повторите действие.",
    });
    await expect(reviews.verify(review, signal)).rejects.not.toHaveProperty("reviewState", "stale");

    focusError = null;
    await NodeFSP.unlink(NodePath.join(dir, path));
    await expect(reviews.verify(review, signal)).rejects.toMatchObject({
      reviewState: "stale",
    });
  });

  it("executes the vendored sap-ade-sidecar binary cleanly with a parent-request holder row", async () => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Framework-free @sap-ade/core test locates the host sidecar binary.
    const platform = NodeOS.platform();
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Framework-free @sap-ade/core test locates the host sidecar binary.
    const arch = NodeOS.arch();
    const binName = platform === "win32" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
    const sidecarPath = NodePath.resolve(
      NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
      "../bin",
      `${platform}-${arch}`,
      binName,
    );
    if (!NodeFS.existsSync(sidecarPath)) return;

    const beforeLines = ["CLASS ltc_demo DEFINITION FOR TESTING.", "ENDCLASS."];
    const afterLines = [
      "CLASS ltc_demo DEFINITION FOR TESTING.",
      "  METHODS test_ok.",
      "ENDCLASS.",
    ];
    let currentLines = beforeLines;

    const server = NodeHttp.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const send = (status: number, body: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (url.pathname === "/api/ide/source/CLASS/ZCL_DEMO/part/testclasses") {
          if (req.method === "PUT") {
            currentLines = afterLines;
            return send(200, {
              etag: etagFor(afterLines),
              name: "ZCL_DEMO",
              part: "testclasses",
              status: "TEST_CLASSES_WRITTEN",
            });
          }
          return send(200, {
            etag: etagFor(currentLines),
            lines: currentLines,
            name: "ZCL_DEMO",
            part: "testclasses",
            type: "CLASS",
          });
        }
        if (url.pathname === "/api/ide/locks/CLASS/ZCL_DEMO") {
          return send(200, {
            locked: false,
            name: "ZCL_DEMO",
            own: false,
            owner: null,
            type: "CLASS",
          });
        }
        if (url.pathname === "/api/ide/objects/transport-status") {
          return send(200, [
            {
              entries: [
                {
                  modifiable: true,
                  owner: "DEVUSER",
                  part: null,
                  task: null,
                  trkorr: "RD0K9A4WZV",
                },
                {
                  modifiable: true,
                  owner: "DEVUSER",
                  part: null,
                  task: "RD0K9A4XHT",
                  trkorr: "RD0K9A4WZV",
                },
              ],
              name: "ZCL_DEMO",
              packageName: "ZPKG",
              supported: true,
              type: "CLASS",
            },
          ]);
        }
        if (url.pathname === "/api/ide/transports/RD0K9A4WZV") {
          return send(200, {
            status: "D",
            strkorr: "",
            trkorr: "RD0K9A4WZV",
            user: "DEVUSER",
          });
        }
        if (url.pathname === "/api/ide/transports/RD0K9A4XHT") {
          return send(200, {
            status: "D",
            strkorr: "RD0K9A4WZV",
            trkorr: "RD0K9A4XHT",
            user: "DEVUSER",
          });
        }
        if (url.pathname === "/api/ide/tables/E070/data") {
          return send(200, {
            name: "E070",
            rows: [
              {
                AS4USER: "DEVUSER",
                STRKORR: "",
                TRFUNCTION: "K",
                TRKORR: "RD0K9A4WZV",
                TRSTATUS: "D",
              },
              {
                AS4USER: "DEVUSER",
                STRKORR: "RD0K9A4WZV",
                TRFUNCTION: "S",
                TRKORR: "RD0K9A4XHT",
                TRSTATUS: "D",
              },
            ],
          });
        }
        return send(404, { detail: `Unhandled ${req.method} ${url.pathname}`, status: 404 });
      });
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Could not bind mock SAP HTTP server.");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const child = NodeChildProcess.spawn(sidecarPath, [], {
        env: {
          ...process.env,
          SAP_BASE_URL: baseUrl,
          SAP_PASSWORD: "secret",
          SAP_SYSTEM: "ERP",
          SAP_USER: "DEVUSER",
          SAP_WRITE_ENABLED: "true",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });

      const messages: Array<Record<string, unknown>> = [];
      let buffer = "";
      let stderr = "";
      let exited: number | null = null;
      const waiters: Array<() => void> = [];
      const wake = () => {
        while (waiters.length) waiters.shift()?.();
      };
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("exit", (code) => {
        exited = code ?? 1;
        wake();
      });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (;;) {
          const idx = buffer.indexOf("\n");
          if (idx === -1) break;
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line) messages.push(JSON.parse(line) as Record<string, unknown>);
          wake();
        }
      });

      const rpc = async (id: number, method: string, params: unknown) => {
        child.stdin.write(`${JSON.stringify({ id, jsonrpc: "2.0", method, params })}\n`);
        for (;;) {
          const found = messages.findIndex((msg) => msg.id === id);
          if (found !== -1) return messages.splice(found, 1)[0]!;
          if (exited !== null) {
            throw new Error(`Sidecar exited early (${exited}): ${stderr}`);
          }
          await new Promise<void>((resolveWait) => waiters.push(resolveWait));
        }
      };

      await rpc(1, "initialize", {
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
        protocolVersion: "2024-11-05",
      });
      const callRes = await rpc(2, "tools/call", {
        arguments: {
          expectedEtag: etagFor(beforeLines),
          lines: afterLines,
          name: "ZCL_DEMO",
          part: "testclasses",
          transport: "RD0K9A4WZV",
        },
        name: "sap_write_class_part",
      });
      child.kill();

      const result = callRes.result as {
        isError?: boolean;
        content?: Array<{ text?: string }>;
      };
      expect(result?.isError).not.toBe(true);
      const parsed = JSON.parse(result.content?.[0]?.text ?? "{}") as {
        status?: string;
        sourceVerified?: boolean;
      };
      expect(parsed.status).toBe("TEST_CLASSES_WRITTEN");
      expect(parsed.sourceVerified).toBe(true);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });
});
