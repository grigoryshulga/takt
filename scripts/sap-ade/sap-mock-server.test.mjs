import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  assertNoFixtureLeaks,
  claudeTurns,
  findFixtureLeaks,
  loadRuSapFixtures,
  meta,
  mock,
  projects,
  sapFixtures,
  threads,
} from "./fixtures/ru-sap/load.mjs";
import { normalizeClassOverviewContract, startRuSapMockServer } from "./sap-mock-server.mjs";

const jsonHeaders = { "content-type": "application/json" };

async function withServer(options, fn) {
  const server = await startRuSapMockServer(options);
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

NodeTest.describe("ru-sap fixtures", () => {
  NodeTest.it("normalizes classOverview responses to top-level parameters[] (#146)", () => {
    const normalized = normalizeClassOverviewContract({
      name: "ZCL_SAMPLE",
      methods: [
        {
          name: "RUN",
          parameters: [{ name: "IV_ID", direction: "IMPORTING", type: "CHAR10" }],
        },
      ],
    });
    NodeAssert.equal("parameters" in normalized.methods[0], false);
    NodeAssert.deepEqual(normalized.parameters, [
      { method: "RUN", name: "IV_ID", description: "IMPORTING CHAR10" },
    ]);
  });

  NodeTest.it("exposes backward-compatible exports and zero leakPattern matches", () => {
    NodeAssert.equal(meta.locale, "ru");
    NodeAssert.ok(projects.length >= 3);
    NodeAssert.ok(threads.length >= 6);
    NodeAssert.ok(mock.transports.length >= 2);
    NodeAssert.ok(mock.atc.length >= 3);
    NodeAssert.equal(mock.abapUnit.testClass, "LTC_ORDER");
    NodeAssert.ok(mock.whereUsed.length >= 3);
    NodeAssert.ok(mock.pullRequests.length >= 2);
    NodeAssert.ok(claudeTurns().length >= 6);
    NodeAssert.ok(sapFixtures.objects.length >= 9);
    NodeAssert.doesNotThrow(() => assertNoFixtureLeaks());

    const clonedA = loadRuSapFixtures();
    const clonedB = loadRuSapFixtures();
    clonedA.sap.objects[0].description = "MUTATED";
    NodeAssert.notEqual(clonedB.sap.objects[0].description, "MUTATED");
  });

  NodeTest.it("detects accidental emails, tokens, corporate domains, and client numbers", () => {
    const fakeLeakSample = {
      email: "user@corp-domain.org",
      token: "glpat-1234567890abcdef",
      clientRef: "client 800",
      domain: "internal.sdvor.com",
    };
    const hits = findFixtureLeaks(fakeLeakSample);
    NodeAssert.ok(hits.length >= 4, `expected >=4 hits, got ${hits.length}`);
  });
});

NodeTest.describe("startRuSapMockServer read coverage", () => {
  NodeTest.it("serves all key Russian SAP read endpoints and MCP ST22 dumps", async () => {
    await withServer({}, async (server) => {
      const systems = await (await fetch(`${server.baseUrl}/system/systems`)).json();
      NodeAssert.deepEqual(systems, [
        { id: server.systemId, client: server.client, label: server.label },
      ]);

      const bridge = await (await fetch(`${server.baseUrl}/api/ide/bridge/status`)).json();
      NodeAssert.equal(bridge.installed, true);

      const packages = await (await fetch(`${server.baseUrl}/api/ide/packages`)).json();
      NodeAssert.ok(packages.objects.some((item) => item.name === "ZPKG_DEMO"));

      const search = await (
        await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*&max=50`)
      ).json();
      for (const name of [
        "ZCL_DEMO_ORDER",
        "ZIF_DEMO_ORDER",
        "ZDEMO_ORDER_REPORT",
        "ZDEMO_ORDER_TOP",
        "Z_DEMO_ORDER_CALC",
        "ZFG_DEMO_ORDERS",
        "ZI_DEMO_ORDER",
        "ZDEMO_ORDERS",
        "ZSTR_DEMO_ORDER_ITEM",
      ]) {
        NodeAssert.ok(
          search.some((item) => item.name === name),
          `missing ${name} in search results`,
        );
      }

      const classSource = await (
        await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`)
      ).json();
      NodeAssert.equal(classSource.name, "ZCL_DEMO_ORDER");
      NodeAssert.ok(classSource.etag.startsWith('"'));

      const testPart = await (
        await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER/part/TESTCLASSES`)
      ).json();
      NodeAssert.equal(testPart.part, "TESTCLASSES");
      NodeAssert.ok(testPart.lines.some((line) => line.includes("ltc_order")));

      // Go sidecar requests class parts in lowercase and rejects responses whose `part` casing differs.
      const lowerTestPart = await (
        await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER/part/testclasses`)
      ).json();
      NodeAssert.equal(lowerTestPart.part, "testclasses");
      NodeAssert.ok(lowerTestPart.lines.some((line) => line.includes("ltc_order")));

      const localsDefPart = await (
        await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER/part/locals_def`)
      ).json();
      NodeAssert.equal(localsDefPart.part, "locals_def");
      NodeAssert.deepEqual(localsDefPart.lines, []);

      const method = await (
        await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER/method/CALC_TOTAL`)
      ).json();
      NodeAssert.ok(method.lines[0].includes("METHOD calc_total"));

      const includeSource = await (
        await fetch(`${server.baseUrl}/api/ide/source/INCLUDE/ZDEMO_ORDER_TOP`)
      ).json();
      NodeAssert.ok(includeSource.lines.some((line) => line.includes("gt_orders")));

      const funcSource = await (
        await fetch(`${server.baseUrl}/api/ide/source/FUNCTION/Z_DEMO_ORDER_CALC`)
      ).json();
      NodeAssert.ok(funcSource.lines.some((line) => line.includes("FUNCTION z_demo_order_calc")));

      const overview = await (
        await fetch(`${server.baseUrl}/api/ide/class/ZCL_DEMO_ORDER/overview`)
      ).json();
      NodeAssert.equal(overview.description, "Класс расчёта заказа");
      NodeAssert.ok(overview.methods.some((m) => m.name === "CALC_TOTAL"));

      const outline = await (
        await fetch(`${server.baseUrl}/api/ide/outline/CLASS/ZCL_DEMO_ORDER`)
      ).json();
      NodeAssert.ok(outline.methods.some((m) => m.name === "CALC_TOTAL"));

      const rpcOutlineBySource = await (
        await fetch(`${server.baseUrl}/api/sap-ade/rpc/sap.navigation.outline`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            params: {
              objectType: "CLAS",
              objectName: "ZCL_INLINE",
              source:
                "CLASS zcl_inline DEFINITION.\n  PUBLIC SECTION.\n    METHODS run.\nENDCLASS.\nCLASS zcl_inline IMPLEMENTATION.\n  METHOD run.\n  ENDMETHOD.\nENDCLASS.",
            },
          }),
        })
      ).json();
      NodeAssert.equal(rpcOutlineBySource.ok, true);
      NodeAssert.equal(rpcOutlineBySource.data.engine, "tree-sitter");
      NodeAssert.equal(typeof rpcOutlineBySource.data.parseMs, "number");
      NodeAssert.ok(rpcOutlineBySource.data.nodes[0].children.some((node) => node.name === "RUN"));

      const rpcOutlineEmptySource = await (
        await fetch(`${server.baseUrl}/api/sap-ade/rpc/sap.navigation.outline`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            params: {
              workspaceId: "ws-1",
              filename: "src/zcl_demo_order.clas.abap",
              objectType: "CLAS",
              objectName: "ZCL_DEMO_ORDER",
              source: "",
            },
          }),
        })
      ).json();
      NodeAssert.equal(rpcOutlineEmptySource.ok, true);
      NodeAssert.deepEqual(rpcOutlineEmptySource.data.nodes, []);

      const rpcOutlineByFile = await (
        await fetch(`${server.baseUrl}/api/sap-ade/rpc/sap.navigation.outline`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            params: { workspaceId: "ws-1", filename: "src/zcl_demo_order.clas.abap" },
          }),
        })
      ).json();
      NodeAssert.equal(rpcOutlineByFile.ok, true);
      NodeAssert.equal(rpcOutlineByFile.data.engine, "tree-sitter");
      NodeAssert.equal(typeof rpcOutlineByFile.data.parseMs, "number");
      NodeAssert.ok(rpcOutlineByFile.data.nodes.length >= 1);
      NodeAssert.ok(
        rpcOutlineByFile.data.nodes[0].children.some((node) => node.name === "CALC_TOTAL"),
      );

      const rpcOutlineInvalidRes = await fetch(
        `${server.baseUrl}/api/sap-ade/rpc/sap.navigation.outline`,
        {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            params: { objectType: "CLAS", objectName: "ZCL_DEMO_ORDER" },
          }),
        },
      );
      NodeAssert.equal(rpcOutlineInvalidRes.status, 400);
      const rpcOutlineInvalid = await rpcOutlineInvalidRes.json();
      NodeAssert.equal(rpcOutlineInvalid.ok, false);

      const rpcOutlineNoWsRes = await fetch(
        `${server.baseUrl}/api/sap-ade/rpc/sap.navigation.outline`,
        {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            params: { filename: "src/zcl_demo_order.clas.abap" },
          }),
        },
      );
      NodeAssert.equal(rpcOutlineNoWsRes.status, 400);
      const rpcOutlineNoWs = await rpcOutlineNoWsRes.json();
      NodeAssert.equal(rpcOutlineNoWs.ok, false);

      const history = await (
        await fetch(`${server.baseUrl}/api/ide/history/CLASS/ZCL_DEMO_ORDER`)
      ).json();
      NodeAssert.equal(history.total, 2);

      const historySource = await (
        await fetch(
          `${server.baseUrl}/api/ide/history/CLASS/ZCL_DEMO_ORDER/source?at=${history.moments[0].at}`,
        )
      ).json();
      NodeAssert.equal(historySource.name, "ZCL_DEMO_ORDER");

      const tableDef = await (
        await fetch(`${server.baseUrl}/api/ide/tables/ZDEMO_ORDERS/definition`)
      ).json();
      NodeAssert.equal(tableDef.kind, "table");
      NodeAssert.ok(tableDef.fields.some((f) => f.fieldname === "ORDER_ID"));

      const tableData = await (
        await fetch(`${server.baseUrl}/api/ide/tables/ZDEMO_ORDERS/data`)
      ).json();
      NodeAssert.equal(tableData.totalRows, 3);
      NodeAssert.equal(tableData.rows[0].ORDER_ID, "ORD-0001");

      const struct = await (
        await fetch(`${server.baseUrl}/api/ide/structures/ZSTR_DEMO_ORDER_ITEM`)
      ).json();
      NodeAssert.equal(struct.type, "STRUCTURE");
      NodeAssert.equal(struct.packageName, "ZPKG_DEMO");

      const ddicTable = await (
        await fetch(`${server.baseUrl}/api/ide/ddic/TABL/ZDEMO_ORDERS`)
      ).json();
      NodeAssert.equal(ddicTable.packageName, "ZPKG_DEMO");
      NodeAssert.equal(ddicTable.tables.DD02V[0].TABCLASS, "TRANSP");

      const e070Def = await (
        await fetch(`${server.baseUrl}/api/ide/tables/E070/definition`)
      ).json();
      NodeAssert.equal(e070Def.name, "E070");
      NodeAssert.equal(e070Def.kind, "table");
      NodeAssert.deepEqual(
        e070Def.fields.map((f) => f.fieldname),
        [
          "TRKORR",
          "TRFUNCTION",
          "TRSTATUS",
          "TARSYSTEM",
          "AS4USER",
          "AS4DATE",
          "AS4TIME",
          "STRKORR",
        ],
      );

      const tdevcDef = await (
        await fetch(`${server.baseUrl}/api/ide/tables/TDEVC/definition`)
      ).json();
      NodeAssert.equal(tdevcDef.name, "TDEVC");
      NodeAssert.equal(tdevcDef.kind, "table");
      NodeAssert.deepEqual(
        tdevcDef.fields.map((f) => f.fieldname),
        ["DEVCLASS", "PARENTCL", "PDEVCLASS"],
      );

      const tadirDef = await (
        await fetch(`${server.baseUrl}/api/ide/tables/TADIR/definition`)
      ).json();
      NodeAssert.equal(tadirDef.name, "TADIR");
      NodeAssert.equal(tadirDef.kind, "table");
      NodeAssert.deepEqual(
        tadirDef.fields.map((f) => f.fieldname),
        ["PGMID", "OBJECT", "OBJ_NAME", "DEVCLASS"],
      );

      const e070 = await (await fetch(`${server.baseUrl}/api/ide/tables/E070/data`)).json();
      const e070Header = e070.rows.find((row) => row.TRKORR === "DEVK900101");
      NodeAssert.ok(e070Header);
      const e070Task = e070.rows.find(
        (row) =>
          row.STRKORR === "DEVK900101" &&
          row.TRFUNCTION === "S" &&
          row.TRSTATUS === e070Header.TRSTATUS &&
          row.AS4USER === e070Header.AS4USER,
      );
      NodeAssert.ok(e070Task, "missing modifiable E070 child task row for DEVK900101");

      const tadir = await (await fetch(`${server.baseUrl}/api/ide/tables/TADIR/data`)).json();
      NodeAssert.ok(tadir.rows.some((row) => row.OBJ_NAME === "ZCL_DEMO_ORDER"));

      const msgRu = await (
        await fetch(`${server.baseUrl}/api/ide/messages/ZDEMO_MSG?langu=R`)
      ).json();
      NodeAssert.match(msgRu.messages[2].text, /SM12/);

      const whereUsed = await (
        await fetch(`${server.baseUrl}/api/ide/where-used/ZIF_DEMO_ORDER`)
      ).json();
      NodeAssert.equal(whereUsed.hitCount, 3);

      const atcVariants = await (await fetch(`${server.baseUrl}/api/ide/atc/variants`)).json();
      NodeAssert.equal(atcVariants.defaultVariant, "DEFAULT");

      const atcCheck = await (
        await fetch(`${server.baseUrl}/api/ide/atc/check`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ objects: [{ name: "ZCL_DEMO_ORDER" }] }),
        })
      ).json();
      NodeAssert.equal(atcCheck.findings.length, 2);

      const unitRes = await (
        await fetch(`${server.baseUrl}/api/ide/unit-tests/run`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ type: "CLASS", name: "ZCL_DEMO_ORDER" }),
        })
      ).json();
      NodeAssert.equal(unitRes.passed, 1);
      NodeAssert.equal(unitRes.failed, 1);

      const unitByObjectDefault = await (
        await fetch(`${server.baseUrl}/api/ide/unit/CLASS/ZCL_DEMO_ORDER`, {
          method: "POST",
          headers: jsonHeaders,
        })
      ).json();
      NodeAssert.deepEqual(unitByObjectDefault, {
        type: "CLASS",
        name: "ZCL_DEMO_ORDER",
        passed: false,
        testsFound: true,
        failureCount: 1,
        details: [
          "2 methods, 1 failures",
          "LTC_ORDER=>TOTAL_OF_EMPTY_ORDER: OK",
          "LTC_ORDER=>TOTAL_WITH_TWO_ITEMS: FAIL Заготовка: нужен тестовый заказ",
        ],
        warning: null,
        message: "Заготовка: нужен тестовый заказ",
        status: 0,
        runMode: "A",
        executedMethods: 2,
      });

      const unitByObjectMode = await (
        await fetch(`${server.baseUrl}/api/ide/unit/class/zcl_demo_order`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ runMode: " s " }),
        })
      ).json();
      NodeAssert.equal(unitByObjectMode.type, "CLASS");
      NodeAssert.equal(unitByObjectMode.name, "ZCL_DEMO_ORDER");
      NodeAssert.equal(unitByObjectMode.runMode, "S");
      NodeAssert.equal(typeof unitByObjectMode.passed, "boolean");
      NodeAssert.equal(unitByObjectMode.testsFound, true);
      NodeAssert.equal(Number.isInteger(unitByObjectMode.status), true);
      NodeAssert.equal(unitByObjectMode.status, 0);
      NodeAssert.equal(Number.isInteger(unitByObjectMode.failureCount), true);
      NodeAssert.equal(Array.isArray(unitByObjectMode.details), true);

      const unitBadJson = await fetch(`${server.baseUrl}/api/ide/unit/CLASS/ZCL_DEMO_ORDER`, {
        method: "POST",
        headers: jsonHeaders,
        body: "{bad",
      });
      NodeAssert.equal(unitBadJson.status, 400);

      const transportStatus = await (
        await fetch(`${server.baseUrl}/api/ide/objects/transport-status`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ objects: [{ type: "CLAS", name: "ZCL_DEMO_ORDER" }] }),
        })
      ).json();
      NodeAssert.equal(transportStatus[0].entries[0].trkorr, "DEVK900101");

      const mcpList = await (
        await fetch(`${server.baseUrl}/mcp/${server.systemId}`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "list_dumps", arguments: { user: "A.VERESHCHAGINA" } },
          }),
        })
      ).json();
      NodeAssert.equal(mcpList.result.structuredContent.dumps.length, 1);

      const mcpRead = await (
        await fetch(`${server.baseUrl}/mcp/${server.systemId}`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "read_dump", arguments: { user: "A.VERESHCHAGINA" } },
          }),
        })
      ).json();
      NodeAssert.equal(
        mcpRead.result.structuredContent.runtimeError,
        "OBJECTS_OBJREF_NOT_ASSIGNED",
      );

      NodeAssert.deepEqual(server.unhandledRequests, []);
    });
  });

  NodeTest.it(
    "returns passed: true DTO on POST /api/ide/unit/:type/:name when zero failures",
    async () => {
      await withServer(
        {
          dataset: () => ({
            ...loadRuSapFixtures().sap,
            abapUnit: {
              testClass: "LTC_CLEAN",
              passed: 1,
              failed: 0,
              tests: [{ name: "test_ok", status: "passed" }],
            },
          }),
        },
        async (server) => {
          const res = await (
            await fetch(`${server.baseUrl}/api/ide/unit/CLASS/ZCL_CLEAN`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-sap-system": server.systemId,
              },
              body: JSON.stringify({ runMode: "   " }),
            })
          ).json();
          NodeAssert.deepEqual(res, {
            type: "CLASS",
            name: "ZCL_CLEAN",
            passed: true,
            testsFound: true,
            failureCount: 0,
            details: ["1 methods, 0 failures", "LTC_CLEAN=>TEST_OK: OK"],
            warning: null,
            message: null,
            status: 0,
            runMode: "A",
            executedMethods: 1,
          });
        },
      );
    },
  );

  NodeTest.it(
    "accepts POST /api/ide/client/pushes, records metadata, and clears on reset",
    async () => {
      await withServer({}, async (server) => {
        const firstPayload = {
          result: "completed",
          requestId: "pr-42",
          objects: [{ kind: "CLASS", name: "ZCL_DEMO_ORDER", status: "completed" }],
        };
        const firstRes = await fetch(`${server.baseUrl}/api/ide/client/pushes`, {
          method: "POST",
          headers: {
            ...jsonHeaders,
            "user-agent": "takt/1.4.10",
            "x-client-name": "takt",
            "x-client-version": "1.4.10",
            "x-sap-system": "dev-100",
          },
          body: JSON.stringify(firstPayload),
        });
        NodeAssert.equal(firstRes.status, 200);
        const firstBody = await firstRes.json();
        NodeAssert.equal(firstBody.id, "push-1");

        const secondPayload = { result: "failed", objects: [] };
        const secondRes = await fetch(`${server.baseUrl}/api/ide/client/pushes`, {
          method: "POST",
          headers: {
            ...jsonHeaders,
            "user-agent": "takt/1.4.10",
            "x-sap-system": "dev-100",
          },
          body: JSON.stringify(secondPayload),
        });
        NodeAssert.equal(secondRes.status, 200);
        const secondBody = await secondRes.json();
        NodeAssert.equal(secondBody.id, "push-2");

        const badRes = await fetch(`${server.baseUrl}/api/ide/client/pushes`, {
          method: "POST",
          headers: jsonHeaders,
          body: "{not-json",
        });
        NodeAssert.equal(badRes.status, 400);

        NodeAssert.deepEqual(server.clientPushes, [
          {
            id: "push-1",
            payload: firstPayload,
            userAgent: "takt/1.4.10",
            clientName: "takt",
            clientVersion: "1.4.10",
            sapSystem: "dev-100",
          },
          {
            id: "push-2",
            payload: secondPayload,
            userAgent: "takt/1.4.10",
            clientName: "",
            clientVersion: "",
            sapSystem: "dev-100",
          },
        ]);
        NodeAssert.deepEqual(server.unhandledRequests, []);

        server.reset();
        NodeAssert.deepEqual(server.clientPushes, []);

        const afterResetRes = await fetch(`${server.baseUrl}/api/ide/client/pushes`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ result: "completed", objects: [] }),
        });
        NodeAssert.equal(afterResetRes.status, 200);
        NodeAssert.equal((await afterResetRes.json()).id, "push-1");
        NodeAssert.equal(server.clientPushes.length, 1);
      });
    },
  );

  NodeTest.it(
    "ignores unauthenticated external GET /v1/models loopback probes while still recording SAP unhandled 404s (#249)",
    async () => {
      await withServer({}, async (server) => {
        const probeRes = await fetch(`${server.baseUrl}/v1/models`, {
          headers: { "user-agent": "node" },
        });
        NodeAssert.equal(probeRes.status, 404);
        NodeAssert.deepEqual(server.unhandledRequests, []);

        const sapUnhandledRes = await fetch(`${server.baseUrl}/api/ide/non-existent-endpoint`, {
          headers: { "user-agent": "takt/1.5.0", "x-sap-system": "dev-100" },
        });
        NodeAssert.equal(sapUnhandledRes.status, 404);
        NodeAssert.equal(server.unhandledRequests.length, 1);
        NodeAssert.equal(server.unhandledRequests[0].pathname, "/api/ide/non-existent-endpoint");

        const taktModelsRes = await fetch(`${server.baseUrl}/v1/models`, {
          headers: { "user-agent": "takt/1.5.0" },
        });
        NodeAssert.equal(taktModelsRes.status, 404);
        NodeAssert.equal(server.unhandledRequests.length, 2);
        NodeAssert.equal(server.unhandledRequests[1].pathname, "/v1/models");
      });
    },
  );

  NodeTest.it(
    "defaults DDIC and structure packageName when a custom dataset omits it (#160)",
    async () => {
      const baseSap = loadRuSapFixtures().sap;
      const customDdic = {
        ZTAB_CUSTOM: {
          ...baseSap.ddic.ZDEMO_ORDERS,
          packageName: undefined,
        },
        ZSTR_CUSTOM: {
          ...baseSap.ddic.ZSTR_DEMO_ORDER_ITEM,
          packageName: undefined,
        },
      };
      await withServer(
        {
          dataset: {
            ...baseSap,
            packages: [{ name: "ZPKG_CUSTOM", parent: "", description: "Custom" }],
            ddic: customDdic,
          },
        },
        async (server) => {
          const ddicRes = await (
            await fetch(`${server.baseUrl}/api/ide/ddic/TABL/ZTAB_CUSTOM`)
          ).json();
          NodeAssert.equal(ddicRes.packageName, "ZPKG_CUSTOM");

          const structRes = await (
            await fetch(`${server.baseUrl}/api/ide/structures/ZSTR_CUSTOM`)
          ).json();
          NodeAssert.equal(structRes.packageName, "ZPKG_CUSTOM");
        },
      );
    },
  );
});

NodeTest.describe("startRuSapMockServer write, activation, CTS, and SM12", () => {
  NodeTest.it(
    "handles write/activation, ETag conflict, partial write, barrier, and reset",
    async () => {
      await withServer({}, async (server) => {
        const initial = await (
          await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`)
        ).json();
        const updatedLines = sapFixtures.writeScenarios.roundedCalcTotalLines;

        const check = await (
          await fetch(`${server.baseUrl}/api/ide/check/CLASS/ZCL_DEMO_ORDER`, {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ lines: updatedLines }),
          })
        ).json();
        NodeAssert.equal(check.checkedSource, "BUFFER");

        // ETag mismatch returns 412
        const conflictRes = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          method: "PUT",
          headers: { ...jsonHeaders, "if-match": '"stale-etag"' },
          body: JSON.stringify({ lines: updatedLines }),
        });
        NodeAssert.equal(conflictRes.status, 412);

        // Partial write via header returns WRITTEN_INACTIVE + ACTIVATION_FAILED
        const partialRes = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          method: "PUT",
          headers: {
            ...jsonHeaders,
            "if-match": initial.etag,
            "x-mock-sap-fault": "partial_write",
          },
          body: JSON.stringify({ lines: updatedLines }),
        });
        NodeAssert.equal(partialRes.status, 200);
        const partialBody = await partialRes.json();
        NodeAssert.equal(partialBody.status, "WRITTEN_INACTIVE");
        NodeAssert.equal(partialBody.activation.status, "ACTIVATION_FAILED");

        // One-shot activation fault fails once, then retry succeeds
        server.failNextActivationOnce({ objectName: "ZCL_DEMO_ORDER" });
        const failedAct = await (
          await fetch(`${server.baseUrl}/api/ide/activate/CLASS/ZCL_DEMO_ORDER`, {
            method: "POST",
          })
        ).json();
        NodeAssert.equal(failedAct.status, "ACTIVATION_FAILED");
        const okAct = await (
          await fetch(`${server.baseUrl}/api/ide/activate/CLASS/ZCL_DEMO_ORDER`, {
            method: "POST",
          })
        ).json();
        NodeAssert.equal(okAct.status, "ACTIVATED");

        // Deterministic write barrier pauses and releases cleanly
        const barrier = server.pauseNextWrite({ objectName: "ZCL_DEMO_ORDER" });
        const writePromise = fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          method: "PUT",
          headers: { ...jsonHeaders, "if-match": partialBody.etag },
          body: JSON.stringify({ lines: updatedLines, transport: "DEVK900102" }),
        });
        await barrier.entered;
        barrier.release();
        const writeRes = await writePromise;
        NodeAssert.equal(writeRes.status, 200);
        const writeBody = await writeRes.json();
        NodeAssert.equal(writeBody.activation.status, "ACTIVATED");
        NodeAssert.ok(
          server.getObjectLines("ZCL_DEMO_ORDER").some((line) => line.includes("round(")),
        );
        NodeAssert.ok(
          server.getTransport("DEVK900102").objects.some((item) => item.name === "ZCL_DEMO_ORDER"),
        );

        // Reset restores original fixture source & transport state
        const resetRes = await fetch(`${server.baseUrl}/__mock/reset`, { method: "POST" });
        NodeAssert.equal(resetRes.status, 200);
        NodeAssert.ok(
          !server.getObjectLines("ZCL_DEMO_ORDER").some((line) => line.includes("round(")),
        );
        NodeAssert.ok(
          !server.getTransport("DEVK900102").objects.some((item) => item.name === "ZCL_DEMO_ORDER"),
        );
      });
    },
  );

  NodeTest.it("supports CTS transport create, attach, check, release, and rejection", async () => {
    await withServer({}, async (server) => {
      const created = await (
        await fetch(`${server.baseUrl}/api/ide/transports`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ text: "Новый CTS для теста" }),
        })
      ).json();
      NodeAssert.equal(created.status, "D");

      const emptyCheck = await (
        await fetch(`${server.baseUrl}/api/ide/transports/${created.trkorr}/check`, {
          method: "POST",
        })
      ).json();
      NodeAssert.equal(emptyCheck.ok, false);
      NodeAssert.ok(emptyCheck.warnings.length > 0);

      const added = await (
        await fetch(`${server.baseUrl}/api/ide/transports/${created.trkorr}/objects`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ type: "CLAS", name: "ZCL_DEMO_ORDER" }),
        })
      ).json();
      NodeAssert.equal(added.status, "ADDED");

      const filledCheck = await (
        await fetch(`${server.baseUrl}/api/ide/transports/${created.trkorr}/check`, {
          method: "POST",
        })
      ).json();
      NodeAssert.equal(filledCheck.ok, true);

      const released = await (
        await fetch(`${server.baseUrl}/api/ide/transports/${created.trkorr}/release`, {
          method: "POST",
        })
      ).json();
      NodeAssert.equal(released.status, "R");
      NodeAssert.equal(released.released, true);

      const secondRelease = await fetch(
        `${server.baseUrl}/api/ide/transports/${created.trkorr}/release`,
        { method: "POST" },
      );
      NodeAssert.equal(secondRelease.status, 409);

      const attachReleased = await fetch(
        `${server.baseUrl}/api/ide/transports/${created.trkorr}/objects`,
        {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ type: "PROG", name: "ZDEMO_ORDER_REPORT" }),
        },
      );
      NodeAssert.equal(attachReleased.status, 409);
    });
  });

  NodeTest.it(
    "blocks write/activate/CTS when locked in SM12 and succeeds after unlock",
    async () => {
      await withServer({}, async (server) => {
        const lockRes = await fetch(`${server.baseUrl}/__mock/locks`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            type: "CLAS",
            name: "ZCL_DEMO_ORDER",
            locked: true,
            owner: "I.LASTOCHKIN",
          }),
        });
        NodeAssert.equal(lockRes.status, 200);

        const lockStatus = await (
          await fetch(`${server.baseUrl}/api/ide/locks/CLAS/ZCL_DEMO_ORDER`)
        ).json();
        NodeAssert.equal(lockStatus.locked, true);
        NodeAssert.equal(lockStatus.type, "CLAS");
        NodeAssert.equal(lockStatus.owner, "I.LASTOCHKIN");
        NodeAssert.equal(lockStatus.code, "SM12_OBJECT_LOCKED");

        // Go sidecar rejects lock responses whose `type` differs from the requested path segment (e.g. CLASS vs CLAS).
        const aliasLockStatus = await (
          await fetch(`${server.baseUrl}/api/ide/locks/CLASS/ZCL_DEMO_ORDER`)
        ).json();
        NodeAssert.equal(aliasLockStatus.locked, true);
        NodeAssert.equal(aliasLockStatus.type, "CLASS");

        const lockedPut = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
        });
        NodeAssert.equal(lockedPut.status, 423);

        const lockedActivate = await fetch(
          `${server.baseUrl}/api/ide/activate/CLASS/ZCL_DEMO_ORDER`,
          { method: "POST" },
        );
        NodeAssert.equal(lockedActivate.status, 423);

        const lockedAttach = await fetch(
          `${server.baseUrl}/api/ide/transports/DEVK900101/objects`,
          {
            method: "POST",
            headers: jsonHeaders,
            body: JSON.stringify({ type: "CLAS", name: "ZCL_DEMO_ORDER" }),
          },
        );
        NodeAssert.equal(lockedAttach.status, 423);

        const unlockRes = await fetch(`${server.baseUrl}/api/ide/locks/CLAS/ZCL_DEMO_ORDER`, {
          method: "DELETE",
        });
        NodeAssert.equal(unlockRes.status, 200);
        NodeAssert.equal((await unlockRes.json()).locked, false);

        const retryPut = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          method: "PUT",
          headers: jsonHeaders,
          body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
        });
        NodeAssert.equal(retryPut.status, 200);
      });
    },
  );
});

NodeTest.describe("startRuSapMockServer negative and network fault injection", () => {
  NodeTest.it(
    "injects 401, 403, 500, sm12, etag_conflict, timeout, and vpn_drop deterministically",
    async () => {
      await withServer({}, async (server) => {
        const r401 = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
          headers: { "x-mock-sap-fault": "401" },
        });
        NodeAssert.equal(r401.status, 401);
        NodeAssert.ok(r401.headers.get("www-authenticate"));
        NodeAssert.equal((await r401.json()).code, "SAP_AUTH_INVALID");

        const r403 = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
          headers: { "x-mock-sap-fault": "403" },
        });
        NodeAssert.equal(r403.status, 403);
        NodeAssert.equal((await r403.json()).code, "SAP_AUTHORIZATION_DENIED");

        const r500 = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
          headers: { "x-mock-sap-fault": "500" },
        });
        NodeAssert.equal(r500.status, 500);
        NodeAssert.equal((await r500.json()).code, "SAP_INTERNAL_ERROR");

        const rSm12 = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          headers: { "x-mock-sap-fault": "sm12", "x-mock-sap-lock-owner": "M.DROZDOVA" },
        });
        NodeAssert.equal(rSm12.status, 423);
        NodeAssert.equal((await rSm12.json()).owner, "M.DROZDOVA");

        const rEtag = await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
          headers: { "x-mock-sap-fault": "etag_conflict" },
        });
        NodeAssert.equal(rEtag.status, 412);

        // Short timeout returning 504 (fast CI threshold)
        const rTimeout = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
          headers: { "x-mock-sap-fault": "timeout", "x-mock-sap-delay-ms": "20" },
        });
        NodeAssert.equal(rTimeout.status, 504);
        NodeAssert.equal((await rTimeout.json()).code, "SAP_REQUEST_TIMEOUT");

        // Client abort against delayed timeout fault
        await NodeAssert.rejects(
          fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
            headers: { "x-mock-sap-fault": "timeout", "x-mock-sap-delay-ms": "150" },
            signal: AbortSignal.timeout(20),
          }),
        );

        // VPN drop destroys underlying TCP connection
        await NodeAssert.rejects(
          fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`, {
            headers: { "x-mock-sap-fault": "vpn_drop" },
          }),
        );

        // One-shot control API fault fires once then clears automatically
        await fetch(`${server.baseUrl}/__mock/fault`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ mode: "500", pathPrefix: "/api/ide/objects/search", once: true }),
        });
        const firstHit = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`);
        NodeAssert.equal(firstHit.status, 500);
        const secondHit = await fetch(`${server.baseUrl}/api/ide/objects/search?q=Z*`);
        NodeAssert.equal(secondHit.status, 200);

        // One-shot partial_write rule is not consumed by preceding GET source reads
        await fetch(`${server.baseUrl}/__mock/fault`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ mode: "partial_write", once: true }),
        });
        const srcBeforePartial = await (
          await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`)
        ).json();
        const partialPut = await (
          await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
            method: "PUT",
            headers: { ...jsonHeaders, "if-match": srcBeforePartial.etag },
            body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
          })
        ).json();
        NodeAssert.equal(partialPut.status, "WRITTEN_INACTIVE");
        NodeAssert.equal(partialPut.activation.status, "ACTIVATION_FAILED");
        const nextPut = await (
          await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_DEMO_ORDER`, {
            method: "PUT",
            headers: { ...jsonHeaders, "if-match": partialPut.etag },
            body: JSON.stringify({ lines: sapFixtures.writeScenarios.roundedCalcTotalLines }),
          })
        ).json();
        NodeAssert.equal(nextPut.status, "WRITTEN_ACTIVE");
        NodeAssert.equal(nextPut.activation.status, "ACTIVATED");

        // Invalid status/count payloads return 400 instead of throwing
        const badStatus = await fetch(`${server.baseUrl}/__mock/fault`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ mode: "500", status: "bad" }),
        });
        NodeAssert.equal(badStatus.status, 400);
        const badCount = await fetch(`${server.baseUrl}/__mock/fault`, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({ mode: "500", count: 0 }),
        });
        NodeAssert.equal(badCount.status, 400);
      });
    },
  );
});

NodeTest.describe("startRuSapMockServer method-level source writes", () => {
  const methodDataset = () => {
    const baseSap = loadRuSapFixtures().sap;
    return {
      ...baseSap,
      objects: [
        ...baseSap.objects,
        {
          type: "CLAS",
          apiType: "CLASS",
          name: "ZCL_ORDER_SERVICE",
          devclass: "ZPKG_DEMO",
          description: "Сервис заказов",
          lines: [
            "CLASS zcl_order_service DEFINITION PUBLIC.",
            "  PUBLIC SECTION.",
            "    METHODS create_order RETURNING VALUE(rv_order_id) TYPE char10.",
            "    METHODS get_order RETURNING VALUE(rv_order_id) TYPE char10.",
            "ENDCLASS.",
            "CLASS zcl_order_service IMPLEMENTATION.",
            "  METHOD create_order.",
            "    rv_order_id = 'ORD-0004'.",
            "  ENDMETHOD.",
            "  METHOD get_order.",
            "    rv_order_id = 'ORD-0001'.",
            "  ENDMETHOD.",
            "ENDCLASS.",
          ],
        },
      ],
    };
  };

  NodeTest.it(
    "updates a single class method via PUT /method/:method, validates ETag, handles partial_write, and updates barrier/transport",
    async () => {
      await withServer({ dataset: methodDataset }, async (server) => {
        const before = await (
          await fetch(
            `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          )
        ).json();
        const updatedMethodLines = [
          "  METHOD create_order.",
          "    rv_order_id = 'ORD-0102'.",
          "  ENDMETHOD.",
        ];

        // Unknown object returns 404
        const missingObj = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_MISSING/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: jsonHeaders,
            body: JSON.stringify({ lines: updatedMethodLines }),
          },
        );
        NodeAssert.equal(missingObj.status, 404);

        // Unknown method on existing class returns 404
        const missingMethod = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/NO_SUCH_METHOD`,
          {
            method: "PUT",
            headers: jsonHeaders,
            body: JSON.stringify({ lines: updatedMethodLines }),
          },
        );
        NodeAssert.equal(missingMethod.status, 404);

        // Invalid body without lines or source returns 400
        const badBody = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: jsonHeaders,
            body: JSON.stringify({}),
          },
        );
        NodeAssert.equal(badBody.status, 400);

        // ETag mismatch returns 412
        const conflict = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: { ...jsonHeaders, "if-match": '"stale-etag"' },
            body: JSON.stringify({ lines: updatedMethodLines }),
          },
        );
        NodeAssert.equal(conflict.status, 412);

        // Foreign SM12 lock returns 423
        server.setLock({
          type: "CLAS",
          name: "ZCL_ORDER_SERVICE",
          locked: true,
          owner: "I.LASTOCHKIN",
        });
        const locked = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: { ...jsonHeaders, "if-match": before.etag },
            body: JSON.stringify({ lines: updatedMethodLines }),
          },
        );
        NodeAssert.equal(locked.status, 423);
        server.clearLocks();

        // partial_write fault returns WRITTEN_INACTIVE + ACTIVATION_FAILED and persists method lines
        const partialRes = await fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: {
              ...jsonHeaders,
              "if-match": before.etag,
              "x-mock-sap-fault": "partial_write",
            },
            body: JSON.stringify({ lines: updatedMethodLines }),
          },
        );
        NodeAssert.equal(partialRes.status, 200);
        const partialBody = await partialRes.json();
        NodeAssert.equal(partialBody.status, "WRITTEN_INACTIVE");
        NodeAssert.equal(partialBody.activation.status, "ACTIVATION_FAILED");
        NodeAssert.notEqual(partialBody.etag, before.etag);

        // Write barrier pauses and releases method write; accepts `source` string and attaches transport
        const barrier = server.pauseNextWrite({ objectName: "ZCL_ORDER_SERVICE" });
        const sourceText = [
          "  METHOD create_order.",
          "    rv_order_id = 'ORD-0201'.",
          "  ENDMETHOD.",
        ].join("\n");
        const writePromise = fetch(
          `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          {
            method: "PUT",
            headers: { ...jsonHeaders, "if-match": partialBody.etag },
            body: JSON.stringify({ source: `${sourceText}\n`, transport: "DEVK900102" }),
          },
        );
        await barrier.entered;
        barrier.release();
        const writeRes = await writePromise;
        NodeAssert.equal(writeRes.status, 200);
        const writeBody = await writeRes.json();
        NodeAssert.equal(writeBody.type, "METHOD");
        NodeAssert.equal(writeBody.name, "ZCL_ORDER_SERVICE.CREATE_ORDER");
        NodeAssert.equal(writeBody.method, "CREATE_ORDER");
        NodeAssert.equal(writeBody.status, "WRITTEN_ACTIVE");
        NodeAssert.equal(writeBody.activation.status, "ACTIVATED");
        NodeAssert.notEqual(writeBody.etag, partialBody.etag);

        const afterMethod = await (
          await fetch(
            `${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER`,
          )
        ).json();
        NodeAssert.equal(afterMethod.etag, writeBody.etag);
        NodeAssert.deepEqual(afterMethod.lines, [
          "  METHOD create_order.",
          "    rv_order_id = 'ORD-0201'.",
          "  ENDMETHOD.",
        ]);

        // Sibling method remains intact
        const siblingMethod = await (
          await fetch(`${server.baseUrl}/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/GET_ORDER`)
        ).json();
        NodeAssert.ok(siblingMethod.lines.some((line) => line.includes("ORD-0001")));
        NodeAssert.ok(
          server
            .getTransport("DEVK900102")
            .objects.some((item) => item.name === "ZCL_ORDER_SERVICE"),
        );

        // Request log captured the PUT method calls
        NodeAssert.ok(
          server.requests.some(
            (entry) =>
              entry.method === "PUT" &&
              entry.pathname === "/api/ide/source/CLASS/ZCL_ORDER_SERVICE/method/CREATE_ORDER" &&
              entry.status === 200,
          ),
        );
      });
    },
  );
});
