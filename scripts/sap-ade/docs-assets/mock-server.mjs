// Synthetic HTTP + WebSocket mock backend for Takt (apps/web + @sap-ade/ui).
// Zero connections to real SAP, Jira, or GitLab; serves built apps/web/dist + synthetic RPC.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import {
  ABAP_CLASS_SOURCE,
  buildAbapUnitResult,
  buildBatchDiffPayload,
  buildClassOverview,
  buildCollisions,
  buildDumpDetail,
  buildDumpsList,
  buildLegacyDiffPayload,
  buildNativePrDetail,
  buildNativePrListResult,
  buildPendingBatchPlan,
  buildPublicationsHistory,
  buildSapPullRequests,
  buildSapSettingsSnapshot,
  buildServerProviders,
  buildShellProjects,
  buildStmsImportHistory,
  buildTableDocument,
  buildThreadProjection,
  buildThreadShells,
  buildTransportsInspect,
  buildTransportsSearch,
  ENV_ID,
  NOW_ISO,
  PROFILE_ID,
  PROJECT_ID,
  SAP_PROFILE,
  THREAD_IDS,
  WORKSPACE_ID,
  WORKSPACE_ROOT,
  WORKTREE_ORDER_PATH,
} from "./fixtures.mjs";
import { SYNTHETIC_ENTITIES } from "./manifest.mjs";
import { acceptWebSocketUpgrade } from "./ws-server.mjs";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

const ALL_AUTH_SCOPES = [
  "orchestration:read",
  "orchestration:operate",
  "settings:write",
  "providers:manage",
  "environment:maintain",
  "preview:operate",
  "diagnostics:read",
  "terminal:read",
  "terminal:operate",
  "source-control:write",
  "filesystem:read",
  "filesystem:write",
  "relay:read",
  "access:read",
  "access:write",
  "relay:write",
  "relay:configure",
];

function buildEnvironmentDescriptor() {
  return {
    environmentId: ENV_ID,
    label: "Takt DEV",
    platform: {
      os: "linux",
      arch: "x64",
      machine: "laptop",
    },
    serverVersion: "0.13.0",
    orchestrationProtocolVersion: 2,
    databaseMigration: 135,
    alwaysOn: true,
    capabilities: {
      repositoryIdentity: true,
      agentFeedback: false,
      issueLinkedThreads: true,
      issueTrackerAccounts: true,
      threadGroups: true,
    },
  };
}

function buildAuthDescriptor() {
  return {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session_docs",
  };
}

function buildCompactServerConfig() {
  return {
    environment: buildEnvironmentDescriptor(),
    auth: buildAuthDescriptor(),
    cwd: WORKSPACE_ROOT,
    hostname: "takt-dev",
    keybindingsConfigPath: "/workspace/.takt/keybindings.json",
    keybindings: [],
    issues: [],
    providers: buildServerProviders(),
    availableEditors: ["vscode", "cursor"],
    observability: {
      logsDirectoryPath: "/workspace/.takt/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    sparseSettings: {
      defaultModelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-4-6" },
      threadGroupsEnabled: true,
      providerInstances: {
        claudeAgent: { driver: "claudeAgent", enabled: true },
        codex: { driver: "codex", enabled: true },
        antigravity: { driver: "antigravity", enabled: true },
      },
    },
    shellResumeCompletionMarker: true,
    shellThreadFamilies: true,
    threadLinkMetadata: true,
    shellOlderSettled: true,
    threadResumeCompletionMarker: true,
    threadSnapshotPagination: true,
    threadFind: true,
    serverTime: NOW_ISO,
  };
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

export async function startDocsMockServer({ webDistDir }) {
  if (!NodeFS.existsSync(NodePath.join(webDistDir, "index.html"))) {
    throw new Error(`Built web app not found at ${webDistDir}. Run apps/web build first.`);
  }

  let sequence = 10;
  let state = {
    diffMode: "batch",
    approved: false,
    batchPlan: buildPendingBatchPlan(),
    publications: buildPublicationsHistory(),
    collisions: buildCollisions(),
    dumpsList: buildDumpsList(),
    dumpDetail: buildDumpDetail(),
    classOverview: buildClassOverview(),
    tableDoc: buildTableDocument(),
    abapUnit: buildAbapUnitResult(),
    stms: buildStmsImportHistory(),
    sapPrs: buildSapPullRequests(),
    sapSettings: buildSapSettingsSnapshot(),
    transportsInspect: buildTransportsInspect(),
    transportsSearch: buildTransportsSearch(),
    statusOverrides: {},
    rolledBack: false,
    terminalLines: [
      "\u001b[32mDEVUSER@takt-dev\u001b[0m:\u001b[36m~/sap-orders-dev\u001b[0m$ abaplint --format compact src/",
      "src/ztask_document_item_s.tabl.xml  \u001b[32mOK\u001b[0m",
      "src/zif_task_document.intf.abap     \u001b[32mOK\u001b[0m",
      "src/zcl_order_service.clas.abap     \u001b[32mOK (0 issues)\u001b[0m",
      "\u001b[32mDEVUSER@takt-dev\u001b[0m:\u001b[36m~/sap-orders-dev\u001b[0m$ sap-ade check --transport E01K900142",
      "DEV syntax check: 3 objects ready (deferred_upstream: 2)",
    ],
  };

  const sapWsClients = new Set();
  const rpcWsClients = new Set();
  const shellSubs = new Map();
  const threadSubs = new Map();
  const observedRpcTags = new Set();
  const observedSapMethods = new Set();

  function sendSapEvent(topic, payload) {
    const frame = {
      type: "event",
      topic,
      payload,
      timestamp: Date.now(),
    };
    for (const client of sapWsClients) {
      client.sendJson(frame);
    }
  }

  function pushShellUpdate() {
    sequence += 1;
    const shells = buildThreadShells(state.statusOverrides);
    for (const [ws, reqIds] of shellSubs.entries()) {
      for (const requestId of reqIds) {
        const items = shells.map((thread) => ({
          kind: "thread.updated",
          sequence,
          location: "active",
          thread,
        }));
        ws.sendJson({
          _tag: "Chunk",
          requestId,
          values: items,
        });
      }
    }
  }

  function pushThreadSnapshot(threadId = THREAD_IDS.main) {
    sequence += 1;
    const projection = buildThreadProjection(threadId, {
      statusOverrides: state.statusOverrides,
      rolledBack: state.rolledBack,
    });
    for (const [ws, subs] of threadSubs.entries()) {
      for (const sub of subs) {
        if (sub.threadId === threadId) {
          ws.sendJson({
            _tag: "Chunk",
            requestId: sub.requestId,
            values: [
              {
                kind: "snapshot",
                snapshotSequence: sequence,
                projection,
              },
            ],
          });
        }
      }
    }
  }

  function handleSapRpc(method, params = {}) {
    observedSapMethods.add(method);
    const activeWorkspace = {
      workspaceId: WORKSPACE_ID,
      profile: SAP_PROFILE,
      transports: [SYNTHETIC_ENTITIES.transport],
      baselines: {
        "src/zcl_order_service.clas.abap": {
          sha: "b7c1e91a",
          paths: ["src/zcl_order_service.clas.abap"],
          transport: SYNTHETIC_ENTITIES.transport,
          recordedAt: Date.parse(NOW_ISO),
        },
      },
      agentRequests: [],
    };

    switch (method) {
      case "sap.context":
        return {
          ok: true,
          data: {
            workspace: activeWorkspace,
            attachable: null,
            canOperate: true,
            pendingApprovals: state.approved ? 0 : 1,
            activeAgentRequests: 0,
            unresolvedTransportCreation: 0,
            collisions: state.collisions.collisions,
            unresolvedPlans: state.approved ? [] : [state.batchPlan],
            orphanedRecoveryPlans: [],
          },
        };
      case "sap.bindings.summary":
        return {
          ok: true,
          data: {
            [WORKTREE_ORDER_PATH]: {
              workspaceId: WORKSPACE_ID,
              worktreePath: WORKTREE_ORDER_PATH,
              profileId: PROFILE_ID,
              profileLabel: "ERP DEV",
              systemId: "DEV",
              environmentTone: "dev",
              readOnly: false,
              transports: [
                {
                  trkorr: SYNTHETIC_ENTITIES.transport,
                  status: "D",
                  description: "LT-4821 · Валидация позиций заказа",
                  objectCount: 3,
                  isPrimary: true,
                },
              ],
              pendingApprovals: state.approved ? 0 : 1,
              collisionCount: 0,
              collisionTargets: [],
              lockCount: 2,
              heldLocks: [
                `CLAS ${SYNTHETIC_ENTITIES.className}`,
                `INTF ${SYNTHETIC_ENTITIES.interfaceName}`,
              ],
            },
          },
        };
      case "sap.bridge.status":
        return {
          ok: true,
          data: {
            available: true,
            allAvailable: true,
            system: "DEV",
            tools: [
              { name: "sap_read_source", available: true },
              { name: "sap_update_class_source", available: true },
              { name: "sap_run_unit_tests", available: true },
              { name: "sap_dumps_list", available: true },
            ],
          },
        };
      case "sap.operations.list":
        return {
          ok: true,
          data: state.approved ? [] : [state.batchPlan],
        };
      case "sap.operations.recovery.list":
        return { ok: true, data: [] };
      case "sap.publications.history":
        return { ok: true, data: state.publications };
      case "sap.transport.importHistory":
        return { ok: true, data: state.stms };
      case "sap.collisions":
        return { ok: true, data: state.collisions };
      case "sap.local.list":
        return {
          ok: true,
          data: {
            files: [
              {
                path: "src/ztask_document_item_s.tabl.xml",
                objectType: "TABL",
                objectName: SYNTHETIC_ENTITIES.structureName,
                changed: true,
                added: 5,
                deleted: 0,
              },
              {
                path: "src/zif_task_document.intf.abap",
                objectType: "INTF",
                objectName: SYNTHETIC_ENTITIES.interfaceName,
                changed: true,
                added: 2,
                deleted: 1,
              },
              {
                path: "src/zcl_order_service.clas.abap",
                objectType: "CLAS",
                objectName: SYNTHETIC_ENTITIES.className,
                changed: true,
                added: 12,
                deleted: 1,
              },
            ],
            offset: 0,
            pageSize: 50,
            total: 3,
            hasUncommitted: true,
            uncommittedCount: 3,
            enabled: true,
            attempts: {},
            classes: {},
            sourceAttempts: {},
            sources: {},
          },
        };
      case "sap.local.objectChanges":
        return {
          ok: true,
          data: {
            objects: {
              "TABL:ZTASK_DOCUMENT_ITEM_S": { added: 5, deleted: 0, changed: true },
              "INTF:ZIF_TASK_DOCUMENT": { added: 2, deleted: 1, changed: true },
              "CLAS:ZCL_ORDER_SERVICE": { added: 12, deleted: 1, changed: true },
            },
            uncommittedCount: 3,
          },
        };
      case "sap.workspacePackages":
        return {
          ok: true,
          data: {
            total: 3,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 50,
            groupOffset: 0,
            groupTotal: 1,
            groups: [
              {
                packageName: "ZORD_CORE",
                description: "Ядро обработки заказов",
                count: 3,
                objects: [
                  {
                    type: "TABL",
                    name: SYNTHETIC_ENTITIES.structureName,
                    description: "Позиция документа задачи",
                  },
                  {
                    type: "INTF",
                    name: SYNTHETIC_ENTITIES.interfaceName,
                    description: "Интерфейс документа задачи",
                  },
                  {
                    type: "CLAS",
                    name: SYNTHETIC_ENTITIES.className,
                    description: "Сервис валидации заказов",
                  },
                ],
              },
            ],
            contents: null,
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          },
        };
      case "sap.operations.diff":
      case "sap.local.allDiff":
      case "sap.local.diff":
      case "sap.publications.objectDiff":
      case "sap.openDiff": {
        const diffDoc =
          state.diffMode === "legacy"
            ? buildLegacyDiffPayload()
            : buildBatchDiffPayload({ approved: state.approved });
        return {
          ok: true,
          data: {
            path: diffDoc.path,
            token: diffDoc.token,
            reviewDigest: diffDoc.reviewDigest,
            canApprove: !state.approved,
            viewId: diffDoc.viewId,
            document: diffDoc,
          },
        };
      }
      case "sap.diff.readSnapshot":
      case "sap.diff.refresh": {
        const diffDoc =
          state.diffMode === "legacy"
            ? buildLegacyDiffPayload()
            : buildBatchDiffPayload({ approved: state.approved });
        return { ok: true, data: diffDoc };
      }
      case "sap.diff.rendered":
        return {
          ok: true,
          data: {
            state: "confirmed",
            canApprove: !state.approved,
            message: null,
          },
        };
      case "sap.diff.approve":
      case "sap.operations.confirm": {
        state.approved = true;
        sendSapEvent("sap.operations.progress", {
          workspaceId: WORKSPACE_ID,
          planId: state.batchPlan.id,
          kind: "batch",
          phase: "settled",
          state: "confirmed",
          stepIndex: 3,
          totalSteps: 4,
          objectName: SYNTHETIC_ENTITIES.className,
          objectType: "CLAS",
          stepStates: ["confirmed", "confirmed", "confirmed", "confirmed"],
          pct: 100,
          task: "E01K900143",
        });
        sendSapEvent("sap.operations.changed", { workspaceId: WORKSPACE_ID });
        sendSapEvent("sap.status.changed", {
          workspaceId: WORKSPACE_ID,
          pendingApprovals: 0,
          canOperate: true,
        });
        return {
          ok: true,
          data: {
            id: state.batchPlan.id,
            state: "confirmed",
            message: `Записано в DEV · транспорт ${SYNTHETIC_ENTITIES.transport}`,
            transport: SYNTHETIC_ENTITIES.transport,
            task: "E01K900143",
          },
        };
      }
      case "sap.dumps.list": {
        const filterUser = typeof params.user === "string" ? params.user.trim().toUpperCase() : "";
        const items = filterUser
          ? state.dumpsList.items.filter((item) => item.user.toUpperCase() === filterUser)
          : state.dumpsList.items;
        return {
          ok: true,
          data: {
            ...state.dumpsList,
            items,
          },
        };
      }
      case "sap.dumps.read":
        return { ok: true, data: state.dumpDetail };
      case "sap.view.classOverview":
      case "sap.classOverview":
        return { ok: true, data: state.classOverview };
      case "sap.view.openSource":
      case "sap.repository.openSource":
      case "sap.repository.source": {
        const methodName = String(params.method ?? "VALIDATE_ITEMS").toUpperCase();
        const methodCodeMap = {
          VALIDATE_ITEMS: [
            "METHOD validate_items.",
            "  CLEAR et_messages.",
            "  rv_valid = abap_true.",
            "  LOOP AT it_items ASSIGNING FIELD-SYMBOL(<ls_item>).",
            "    IF <ls_item>-net_amount <= 0.",
            "      APPEND VALUE #( type = 'E' id = 'ZORD' number = '014'",
            "                      message_v1 = <ls_item>-item_no ) TO et_messages.",
            "      rv_valid = abap_false.",
            "    ENDIF.",
            "    IF iv_strict_mode = abap_true AND <ls_item>-priority_flag = abap_true.",
            "      IF check_stock_reserve( iv_matnr   = <ls_item>-matnr",
            "                              iv_werks   = <ls_item>-werks",
            "                              iv_req_qty = <ls_item>-quantity ) = abap_false.",
            "        APPEND VALUE #( type = 'W' id = 'ZORD' number = '021'",
            "                        message_v1 = <ls_item>-matnr ) TO et_messages.",
            "      ENDIF.",
            "    ENDIF.",
            "  ENDLOOP.",
            "ENDMETHOD.",
          ].join("\n"),
          CALC_NET_AMOUNT: [
            "METHOD calc_net_amount.",
            "  CLEAR rv_total.",
            "  LOOP AT it_items ASSIGNING FIELD-SYMBOL(<ls_item>).",
            "    IF <ls_item>-quantity > 0.",
            "      rv_total = rv_total + ( <ls_item>-net_amount * <ls_item>-quantity ).",
            "    ENDIF.",
            "  ENDLOOP.",
            "ENDMETHOD.",
          ].join("\n"),
          CHECK_STOCK_RESERVE: [
            "METHOD check_stock_reserve.",
            "  rv_available = xsdbool( iv_matnr IS NOT INITIAL",
            "                      AND iv_werks IS NOT INITIAL",
            "                      AND iv_req_qty > 0 ).",
            "ENDMETHOD.",
          ].join("\n"),
        };
        const code = methodCodeMap[methodName] ?? ABAP_CLASS_SOURCE;
        return {
          ok: true,
          data: {
            objectType: "CLAS",
            objectName: SYNTHETIC_ENTITIES.className,
            method: methodName,
            code,
            source: code,
            truncated: false,
            lines: code.split("\n"),
          },
        };
      }
      case "sap.view.queryTable":
      case "sap.table.data":
        return { ok: true, data: state.tableDoc };
      case "sap.view.unitRun":
      case "sap.unit.run":
        return { ok: true, data: state.abapUnit };
      case "sap.settings":
        return { ok: true, data: state.sapSettings };
      case "sap.settingsSetBugReporting":
        state.sapSettings = {
          ...state.sapSettings,
          revision: (state.sapSettings.revision ?? 1) + 1,
          bugReporting: {
            mode: params.mode ?? "consent",
            gitlabHost: params.gitlabHost ?? "gl.example.invalid",
            gitlabProject: params.gitlabProject ?? "demo-sap/takt",
          },
        };
        return {
          ok: true,
          data: {
            revision: state.sapSettings.revision,
            bugReporting: state.sapSettings.bugReporting,
            snapshot: state.sapSettings,
          },
        };
      case "sap.bugReports.checkGlab":
        return {
          ok: true,
          data: {
            ok: true,
            status: "ok",
            username: "devuser",
            gitlabHost: params.gitlabHost ?? "gl.example.invalid",
            gitlabProject: params.gitlabProject ?? "demo-sap/takt",
            message: "Подключён к GitLab",
          },
        };
      case "sap.bugReports.list":
        return { ok: true, data: { items: [], total: 0 } };
      case "sap.diagnostics.collect":
        return {
          ok: true,
          data: {
            generatedAt: NOW_ISO,
            app: { appVersion: "1.4.0", adapterVersion: "1.4.0", hostMode: "web" },
            os: { platform: "linux", release: "6.x", arch: "x64" },
            runtime: { node: "22.x" },
            sidecar: { available: true, version: "1.4.0" },
            secrets: { backend: "keychain", protected: true },
            profiles: { available: true, total: 1, byEnvironment: { DEV: 1, TEST: 1, PRD: 1 } },
            recentErrors: [],
            markdown: "## Takt Diagnostics\n- Version: 1.4.0\n- Profiles: 1 (DEV/TEST/PRD)",
          },
        };
      case "sap.binding.get":
        return {
          ok: true,
          data: {
            threadId: params.threadId ?? THREAD_IDS.main,
            profileId: PROFILE_ID,
            version: 1,
            source: "manual",
            mode: "bound",
            mixed: false,
          },
        };
      case "sap.binding.set":
        return {
          ok: true,
          data: {
            threadId: params.threadId ?? THREAD_IDS.main,
            profileId: params.profileId ?? PROFILE_ID,
            version: 2,
            source: "manual",
            mode: "bound",
            mixed: false,
          },
        };
      case "sap.pr.list":
        return {
          ok: true,
          data: {
            prs: state.sapPrs,
            total: state.sapPrs.length,
          },
        };
      case "sap.pr.get": {
        const found =
          state.sapPrs.find(
            (pr) => pr.id === params.prId || (params.prNumber && pr.number === params.prNumber),
          ) ?? state.sapPrs[0];
        return { ok: true, data: { pr: found } };
      }
      case "sap.pr.activity":
        return { ok: true, data: { comments: [], events: [] } };
      case "sap.pr.diff": {
        const diffDoc = buildBatchDiffPayload({ approved: false });
        return { ok: true, data: diffDoc };
      }
      case "sap.pr.postAtcRerun": {
        const target = state.sapPrs.find((pr) => pr.number === params.prNumber) ?? state.sapPrs[0];
        sendSapEvent("sap.pr.changed", {
          pr: target,
          prId: target.id,
          prNumber: target.number,
          workspaceId: WORKSPACE_ID,
          state: target.state,
          reason: "post_atc",
        });
        return { ok: true, data: { pr: target } };
      }
      case "sap.jobs.list":
        return { ok: true, data: { jobs: [] } };
      case "sap.transports.inspect":
        return { ok: true, data: state.transportsInspect };
      case "sap.transports.search":
        return { ok: true, data: state.transportsSearch };
      case "sap.transportOptions":
        return {
          ok: true,
          data: {
            transports: state.transportsSearch.items.map((item) => ({
              number: item.trkorr,
              text: item.description,
            })),
            limitReached: false,
            truncated: false,
          },
        };
      case "sap.atc.variants":
        return {
          ok: true,
          data: {
            env: "DEV",
            system: "DEV",
            client: "",
            defaultVariant: "Z_TAKT_STRICT",
            count: 2,
            variants: [
              {
                name: "Z_TAKT_STRICT",
                description: "Строгая проверка Takt",
                isDefault: true,
              },
              {
                name: "DEFAULT",
                description: "Базовый профиль",
                isDefault: false,
              },
            ],
          },
        };
      case "sap.projectSettings.get":
        return {
          ok: true,
          data: {
            projectId: PROJECT_ID,
            workspaceRoot: WORKSPACE_ROOT,
            isSapRepository: true,
            defaultProfileId: PROFILE_ID,
            autoAttachWorktrees: true,
            updatedAt: NOW_ISO,
          },
        };
      case "sap.navigation.take":
        return { ok: true, data: null };
      case "sap.policy.status":
        return { ok: true, data: { mode: "dev-standard", relaxed: false } };
      case "sap.audit.list":
        return { ok: true, data: { events: [], total: 0 } };
      case "sap.transport":
        return {
          ok: true,
          data: {
            number: SYNTHETIC_ENTITIES.transport,
            text: "LT-4821 · Валидация позиций заказа",
            status: "D",
            offset: 0,
            total: 3,
            pageSize: 50,
            bound: true,
            currentUser: SYNTHETIC_ENTITIES.user,
            tasks: [
              {
                number: "E01K900143",
                owner: SYNTHETIC_ENTITIES.user,
                type: "S",
                status: "D",
                text: "Разработка LT-4821",
              },
            ],
            objects: [
              { type: "TABL", name: SYNTHETIC_ENTITIES.structureName },
              { type: "INTF", name: SYNTHETIC_ENTITIES.interfaceName },
              { type: "CLAS", name: SYNTHETIC_ENTITIES.className },
            ],
          },
        };
      default:
        return { ok: true, data: {} };
    }
  }

  function handleRpcRequest(ws, msg) {
    const { id: requestId, tag, payload = {} } = msg;
    observedRpcTags.add(tag);

    const replySuccess = (value) => {
      ws.sendJson({
        _tag: "Exit",
        requestId,
        exit: { _tag: "Success", value },
      });
    };

    const sendChunk = (values) => {
      ws.sendJson({
        _tag: "Chunk",
        requestId,
        values,
      });
    };

    switch (tag) {
      case "server.probe":
        replySuccess({ ok: true });
        return;
      case "server.getConfig":
        replySuccess(buildCompactServerConfig());
        return;
      case "server.refreshProviders":
        replySuccess({ providers: buildServerProviders() });
        return;
      case "server.getProviderRuntimeModeLimits":
        replySuccess({ limits: [] });
        return;
      case "subscribeServerConfig":
      case "server.subscribeConfig":
        sendChunk([
          {
            version: 1,
            type: "compactSnapshot",
            config: buildCompactServerConfig(),
          },
        ]);
        return;
      case "subscribeServerLifecycle":
      case "server.subscribeLifecycle":
        sendChunk([
          {
            version: 1,
            sequence: 1,
            type: "ready",
            payload: {
              at: NOW_ISO,
              environment: buildEnvironmentDescriptor(),
            },
          },
        ]);
        return;
      case "subscribeVcsStatus":
      case "subscribeVcsBranch":
      case "subscribeWorktreeSetup":
      case "subscribeTerminalMetadata":
      case "subscribePreviewEvents":
      case "subscribeHtmlPreviewTheme":
      case "subscribeDiscoveredLocalServers":
      case "subscribeDeviceState":
      case "subscribeProjectClones":
      case "subscribeAuthAccess":
      case "subscribeResourceTelemetry":
      case "pullRequests.subscribeRefreshes":
      case "pullRequests.subscribeLinkedThreadRefreshes":
      case "orchestration.subscribePromptSuggestion":
      case "orchestration.subscribeCommandOutput":
      case "workflows.subscribe":
      case "scheduledTasks.subscribe":
      case "provider.auth.subscribe":
      case "provider.install.subscribe":
      case "provider.chatgpt.handoff.subscribe":
        // Keep streaming subscriptions open cleanly without emitting errors.
        return;
      case "orchestration.subscribeShell": {
        if (!shellSubs.has(ws)) shellSubs.set(ws, new Set());
        shellSubs.get(ws).add(requestId);
        sendChunk([
          {
            kind: "snapshot",
            snapshot: {
              schemaVersion: 2,
              snapshotSequence: sequence,
              projects: buildShellProjects(),
              threads: buildThreadShells(state.statusOverrides),
              archivedThreads: [],
            },
          },
          {
            kind: "synchronized",
            throughSequence: sequence,
          },
        ]);
        return;
      }
      case "orchestration.getArchivedShellSnapshot":
        replySuccess({
          schemaVersion: 2,
          snapshotSequence: sequence,
          projects: buildShellProjects(),
          threads: buildThreadShells(state.statusOverrides),
          archivedThreads: [],
        });
        return;
      case "orchestration.subscribeThread": {
        const threadId = payload?.threadId ?? THREAD_IDS.main;
        if (!threadSubs.has(ws)) threadSubs.set(ws, new Set());
        threadSubs.get(ws).add({ requestId, threadId });
        sendChunk([
          {
            kind: "snapshot",
            snapshotSequence: sequence,
            projection: buildThreadProjection(threadId, {
              statusOverrides: state.statusOverrides,
              rolledBack: state.rolledBack,
            }),
            historyCursor: null,
            hasMoreHistory: false,
            latestLocalTurnOrdinal: state.rolledBack ? 1 : 2,
          },
          { kind: "synchronized" },
        ]);
        return;
      }
      case "orchestration.getThreadProjection": {
        const threadId = payload?.threadId ?? THREAD_IDS.main;
        replySuccess(
          buildThreadProjection(threadId, {
            statusOverrides: state.statusOverrides,
            rolledBack: state.rolledBack,
          }),
        );
        return;
      }
      case "orchestration.getTurnItem": {
        const threadId = payload?.threadId ?? THREAD_IDS.main;
        const projection = buildThreadProjection(threadId, {
          statusOverrides: state.statusOverrides,
          rolledBack: state.rolledBack,
        });
        const item = projection.turnItems.find((entry) => entry.id === payload?.itemId) ?? null;
        replySuccess({ item });
        return;
      }
      case "orchestration.getThreadFamily":
        replySuccess({ threads: [] });
        return;
      case "orchestration.getWorktreeThreadIds":
        replySuccess({ threadIds: [THREAD_IDS.main, THREAD_IDS.worktreeRetry] });
        return;
      case "orchestration.getOlderSettledThreads":
        replySuccess({ threads: [] });
        return;
      case "orchestration.getTurnDiff":
      case "orchestration.getFullThreadDiff":
        replySuccess({
          threadId: payload?.threadId ?? THREAD_IDS.main,
          fromTurnCount: 0,
          toTurnCount: 2,
          diff: "",
        });
        return;
      case "orchestration.dispatchCommand": {
        const cmdType = payload?.type ?? "";
        if (cmdType === "thread.checkpoint.revert" || cmdType === "thread.rollback") {
          state.rolledBack = true;
          pushThreadSnapshot(payload?.threadId ?? THREAD_IDS.main);
        }
        sequence += 1;
        replySuccess({ sequence });
        return;
      }
      case "terminal.subscribeMetadata":
      case "auth.subscribeAccess":
      case "peerLinks.subscribe":
      case "chatgpt.handoff.subscribe":
        // Keep subscription stream open cleanly without emitting errors.
        return;
      case "git.status":
        replySuccess({
          branch: "feat/lt-4821-order-validation",
          hasWorkingTreeChanges: true,
          workingTree: {
            files: [
              { path: "src/ztask_document_item_s.tabl.xml", insertions: 5, deletions: 0 },
              { path: "src/zif_task_document.intf.abap", insertions: 2, deletions: 1 },
              { path: "src/zcl_order_service.clas.abap", insertions: 12, deletions: 1 },
            ],
            insertions: 19,
            deletions: 2,
          },
          hasUpstream: true,
          aheadCount: 2,
          behindCount: 0,
          pr: null,
        });
        return;
      case "git.listBranches":
        replySuccess({
          branches: [
            { name: "feat/lt-4821-order-validation", current: true, isDefault: false },
            { name: "feat/lt-4835-batch-retry", current: false, isDefault: false },
            { name: "main", current: false, isDefault: true },
          ],
          isRepo: true,
          hasOriginRemote: true,
          nextWorktreeNumber: 3,
        });
        return;
      case "projects.searchEntries":
      case "projects.listEntries":
        replySuccess({
          entries: [
            {
              path: "src/zcl_order_service.clas.abap",
              kind: "file",
              parentPath: "src",
            },
            {
              path: "src/ztask_document_item_s.tabl.xml",
              kind: "file",
              parentPath: "src",
            },
            {
              path: "src/zif_task_document.intf.abap",
              kind: "file",
              parentPath: "src",
            },
            {
              path: "src/ltc_order_service.clas.testclasses.abap",
              kind: "file",
              parentPath: "src",
            },
          ],
          truncated: false,
        });
        return;
      case "projects.readFile":
        replySuccess({
          content: ABAP_CLASS_SOURCE,
          truncated: false,
        });
        return;
      case "terminal.open": {
        const terminalId = payload?.terminalId ?? "term-1";
        replySuccess({
          threadId: payload?.threadId ?? THREAD_IDS.main,
          terminalId,
          cwd: WORKTREE_ORDER_PATH,
          worktreePath: WORKTREE_ORDER_PATH,
          status: "running",
          pid: 4242,
          history: `${state.terminalLines.join("\r\n")}\r\n`,
          exitCode: null,
          exitSignal: null,
          updatedAt: NOW_ISO,
        });
        return;
      }
      case "terminal.subscribe":
        return;
      case "terminal.write":
      case "terminal.resize":
      case "terminal.clear":
      case "terminal.close":
        replySuccess(null);
        return;
      case "tools.list":
        replySuccess({ tools: [] });
        return;
      case "tools.agentMcpServers":
        replySuccess({ servers: [] });
        return;
      case "peerLinks.list":
        replySuccess({ links: [], requests: [] });
        return;
      case "workflows.list":
        replySuccess({ workflows: [], runs: [] });
        return;
      case "scheduledTasks.list":
        replySuccess({ tasks: [] });
        return;
      case "issues.list":
      case "issues.linkedThreads":
        replySuccess({ items: [], threads: [] });
        return;
      case "pullRequests.list": {
        const result = buildNativePrListResult();
        const hostFilter = typeof payload?.host === "string" ? payload.host.trim() : "";
        const filteredEntries = hostFilter
          ? result.entries.filter((entry) => entry.host === hostFilter)
          : result.entries;
        replySuccess({ ...result, entries: filteredEntries });
        return;
      }
      case "pullRequests.listStats":
        replySuccess({
          stats: (payload?.refs ?? []).map((ref) => ({
            projectId: ref.projectId ?? PROJECT_ID,
            host: ref.host ?? "sap-pr.local",
            repository: ref.repository ?? "sap-pr/erp-dev",
            number: ref.number ?? 42,
            additions: 19,
            deletions: 2,
          })),
        });
        return;
      case "pullRequests.filterOptions":
        replySuccess({
          labels: [{ name: "DEV", color: "238f83", description: null }],
          authors: [{ login: "anna", name: "Анна К.", avatarUrl: null }],
          references: [],
          truncated: false,
        });
        return;
      case "pullRequests.summary": {
        const detail = buildNativePrDetail(payload?.number ?? 42);
        replySuccess({
          provider: detail.provider,
          projectId: detail.projectId,
          repository: detail.repository,
          number: detail.number,
          title: detail.title,
          url: detail.url,
          state: detail.state,
          isDraft: detail.isDraft,
          headBranch: detail.headBranch,
          baseBranch: detail.baseBranch,
          updatedAt: detail.updatedAt,
          author: detail.author,
          additions: detail.additions,
          deletions: detail.deletions,
          changedFiles: detail.changedFiles,
          checksState: "failing",
        });
        return;
      }
      case "pullRequests.detail":
        replySuccess(buildNativePrDetail(payload?.number ?? 42));
        return;
      case "pullRequests.checks": {
        const detail = buildNativePrDetail(payload?.number ?? 42);
        replySuccess({ state: detail.state, checks: detail.checks });
        return;
      }
      case "pullRequests.activity":
        replySuccess({
          author: { login: "anna", name: "Анна К.", avatarUrl: null },
          reviewers: [],
          comments: [],
          commentCount: 0,
          commentsTruncated: false,
          reviewThreads: [],
          commits: [
            {
              oid: "b7c1e91a",
              messageHeadline: "DDIC PRIORITY_FLAG + ZIF_TASK_DOCUMENT",
              committedDate: NOW_ISO,
              authors: [{ login: "anna", name: "Анна К.", avatarUrl: null }],
            },
          ],
        });
        return;
      case "pullRequests.stack":
        replySuccess(null);
        return;
      case "pullRequests.linkedThreads":
        replySuccess({
          threads: [
            {
              id: THREAD_IDS.main,
              projectId: PROJECT_ID,
              title: "LT-4821 · Валидация позиций ZCL_ORDER_SERVICE",
              archivedAt: null,
            },
          ],
        });
        return;
      case "pullRequests.routing":
        replySuccess({
          accountId: "sap-ade-local",
          host: "sap-pr.local",
          provider: "sap-ade",
          viewer: "DEVUSER",
          projectTitle: "sap-orders-dev",
          workspaceRoot: WORKSPACE_ROOT,
        });
        return;
      case "pullRequests.routingIdentity":
        replySuccess({
          accountId: "sap-ade-local",
          host: "sap-pr.local",
          provider: "sap-ade",
          viewer: "DEVUSER",
        });
        return;
      default:
        replySuccess({});
    }
  }

  const server = NodeHttp.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    if (pathname === "/.well-known/t3/environment" || pathname === "/.well-known/t3-environment") {
      sendJson(res, 200, buildEnvironmentDescriptor());
      return;
    }

    if (pathname === "/api/auth/session") {
      sendJson(res, 200, {
        authenticated: true,
        auth: buildAuthDescriptor(),
        scopes: ALL_AUTH_SCOPES,
      });
      return;
    }

    if (pathname === "/api/auth/websocket-ticket/rpc") {
      sendJson(res, 200, {
        ticket: "docs-mock-ws-ticket",
        expiresAt: "2026-12-31T23:59:59.000Z",
      });
      return;
    }

    if (pathname.startsWith("/api/observability/")) {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === "/api/orchestration/shell") {
      sendJson(res, 200, {
        schemaVersion: 2,
        snapshotSequence: sequence,
        projects: buildShellProjects(),
        threads: buildThreadShells(state.statusOverrides),
        archivedThreads: [],
      });
      return;
    }

    const boundedMatch = /^\/api\/orchestration\/threads\/([^/]+)\/bounded$/.exec(pathname);
    if (boundedMatch) {
      const threadId = decodeURIComponent(boundedMatch[1]);
      sendJson(res, 200, {
        snapshotSequence: sequence,
        projection: buildThreadProjection(threadId, {
          statusOverrides: state.statusOverrides,
          rolledBack: state.rolledBack,
        }),
        historyCursor: null,
        hasMoreHistory: false,
        latestLocalTurnOrdinal: state.rolledBack ? 1 : 2,
      });
      return;
    }

    const threadMatch = /^\/api\/orchestration\/threads\/([^/]+)$/.exec(pathname);
    if (threadMatch) {
      const threadId = decodeURIComponent(threadMatch[1]);
      sendJson(res, 200, {
        snapshotSequence: sequence,
        projection: buildThreadProjection(threadId, {
          statusOverrides: state.statusOverrides,
          rolledBack: state.rolledBack,
        }),
      });
      return;
    }

    if (pathname === "/api/sap-ade/health") {
      sendJson(res, 200, {
        ok: true,
        enabled: true,
        version: "0.13.0",
        canOperate: true,
        secretProtection: { protected: true, backend: "keychain" },
        goSidecar: { available: true, executable: "sap-ade-sidecar" },
      });
      return;
    }

    if (pathname.startsWith("/api/sap-ade/rpc/")) {
      const method = decodeURIComponent(pathname.slice("/api/sap-ade/rpc/".length));
      const rawBody = await readRequestBody(req);
      let parsedBody = {};
      if (rawBody.trim().length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = {};
        }
      }
      const response = handleSapRpc(method, parsedBody?.params ?? {});
      sendJson(res, 200, response);
      return;
    }

    // Static assets + SPA fallback for apps/web/dist.
    const cleanPath = pathname === "/" ? "/index.html" : pathname;
    const candidate = NodePath.resolve(webDistDir, `.${cleanPath}`);
    const insideDist =
      candidate === webDistDir || candidate.startsWith(`${webDistDir}${NodePath.sep}`);
    const filePath =
      insideDist && NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile()
        ? candidate
        : NodePath.join(webDistDir, "index.html");
    const ext = NodePath.extname(filePath).toLowerCase();
    const content = NodeFS.readFileSync(filePath);
    res.writeHead(200, {
      "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
      "content-length": content.length,
    });
    res.end(content);
  });

  server.on("upgrade", (req, socket, head) => {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;
    const ws = acceptWebSocketUpgrade(req, socket, head);
    if (!ws) return;

    if (pathname === "/ws/sap-ade" || pathname === "/api/sap-ade/ws") {
      sapWsClients.add(ws);
      ws.sendJson({ type: "ready", canOperate: true, timestamp: Date.now() });
      ws.onClose(() => {
        sapWsClients.delete(ws);
      });
      return;
    }

    if (pathname === "/ws" || pathname === "/ws/") {
      rpcWsClients.add(ws);
      ws.onMessage((text) => {
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        const frames = Array.isArray(parsed) ? parsed : [parsed];
        for (const frame of frames) {
          if (!frame || typeof frame !== "object") continue;
          if (frame._tag === "Ping") {
            ws.sendJson({ _tag: "Pong" });
          } else if (frame._tag === "Request") {
            handleRpcRequest(ws, frame);
          } else if (frame._tag === "Interrupt") {
            shellSubs.get(ws)?.delete(frame.requestId);
            const tSubs = threadSubs.get(ws);
            if (tSubs) {
              for (const sub of tSubs) {
                if (sub.requestId === frame.requestId) tSubs.delete(sub);
              }
            }
          }
        }
      });
      ws.onClose(() => {
        rpcWsClients.delete(ws);
        shellSubs.delete(ws);
        threadSubs.delete(ws);
      });
      return;
    }

    ws.close(1008);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    getState: () => state,
    resetState(overrides = {}) {
      state = {
        ...state,
        diffMode: "batch",
        approved: false,
        batchPlan: buildPendingBatchPlan(),
        publications: buildPublicationsHistory(),
        collisions: buildCollisions(),
        sapSettings: buildSapSettingsSnapshot(),
        transportsInspect: buildTransportsInspect(),
        transportsSearch: buildTransportsSearch(),
        statusOverrides: {},
        rolledBack: false,
        ...overrides,
      };
    },
    pushSapViewOpened(viewKind, viewId, document) {
      sendSapEvent("sap.view.opened", {
        workspaceId: WORKSPACE_ID,
        viewKind,
        viewId,
        document,
      });
    },
    setThreadStatuses(statusOverrides) {
      state.statusOverrides = { ...statusOverrides };
      pushShellUpdate();
    },
    setRolledBack(rolledBack) {
      state.rolledBack = rolledBack;
      pushThreadSnapshot(THREAD_IDS.main);
    },
    getDiagnostics: () => ({
      rpcTags: [...observedRpcTags],
      sapMethods: [...observedSapMethods],
    }),
    async close() {
      for (const ws of sapWsClients) ws.close(1000);
      for (const ws of rpcWsClients) ws.close(1000);
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
