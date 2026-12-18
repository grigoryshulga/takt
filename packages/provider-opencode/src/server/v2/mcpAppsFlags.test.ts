import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as OpenCodeRuntime from "../OpenCodeRuntime.ts";
import * as OpenCodeServerLedger from "../OpenCodeServerLedger.ts";
import * as OpenCode2Client from "./OpenCode2Client.ts";
import * as OpenCode2Server from "./OpenCode2Server.ts";

const FAKE_SERVER = `import * as fs from "node:fs";
import { createServer } from "node:http";
const expected = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64");
if (process.env.FLAGS_MARKER) {
  fs.writeFileSync(process.env.FLAGS_MARKER, process.env.OPENCODE_FLAGS ?? "", "utf8");
}
const server = createServer((request, response) => {
  if (request.headers.authorization !== expected) {
    response.writeHead(401, { "content-type": "application/json", "www-authenticate": "Basic" });
    response.end('{"_tag":"UnauthorizedError","message":"Authentication required"}');
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ version: "2.5.1", pid: process.pid, urls: [], paths: { tmp: "/tmp" } }));
});
server.listen(0, "127.0.0.1", () => {
  process.stdout.write("server listening on http://127.0.0.1:" + server.address().port + "\\n");
});
`;

const layer = Layer.mergeAll(
  OpenCode2Client.layer,
  OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest)),
).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

const runOwnedServer = (input: {
  readonly environmentFlags?: string | undefined;
  readonly expectedFlags: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-opencode2-flags-" });
    const markerPath = path.join(directory, "flags.txt");
    const isWindows = platform === "win32";
    const binaryPath = path.join(directory, isWindows ? "opencode.cmd" : "opencode");
    const scriptPath = path.join(directory, "opencode.mjs");
    yield* fs.writeFileString(scriptPath, FAKE_SERVER);
    yield* fs.writeFileString(
      binaryPath,
      isWindows
        ? `@echo off\r\n"${yield* HostProcess.ExecutablePath}" "${scriptPath}" %*\r\n`
        : `#!/bin/sh\nexec "${yield* HostProcess.ExecutablePath}" "${scriptPath}" "$@"\n`,
    );
    if (!isWindows) yield* fs.chmod(binaryPath, 0o755);

    const environment: NodeJS.ProcessEnv = {
      ...(yield* HostProcess.Environment),
      OPENCODE_SERVER_PASSWORD: "ambient",
      FLAGS_MARKER: markerPath,
      ...(input.environmentFlags === undefined
        ? { OPENCODE_FLAGS: undefined }
        : { OPENCODE_FLAGS: input.environmentFlags }),
    };
    const server = yield* OpenCode2Server.make({
      binaryPath,
      serverUrl: "",
      serverPassword: "",
      directory,
      environment,
    });
    const connection = yield* server.withConnection((value) => Effect.succeed(value));
    assert.equal(connection.version, "2.5.1");
    assert.equal(connection.external, false);
    const flags = yield* fs.readFileString(markerPath);
    assert.equal(flags, input.expectedFlags);
    if (connection.processExit === undefined) {
      return yield* Effect.die("Missing owned process lifetime");
    }
    return connection.processExit;
  }).pipe(Effect.scoped);

it.live("adds mcp_apps to OPENCODE_FLAGS while preserving user flags", () =>
  runOwnedServer({
    environmentFlags: "experimental.foo",
    expectedFlags: "experimental.foo,mcp_apps",
  }).pipe(Effect.flatten, Effect.provide(layer)),
);

it.live("sets mcp_apps when OPENCODE_FLAGS is absent and avoids a trailing duplicate", () =>
  Effect.gen(function* () {
    yield* runOwnedServer({
      expectedFlags: "mcp_apps",
    }).pipe(Effect.flatten);
    yield* runOwnedServer({
      environmentFlags: "experimental.foo,mcp_apps",
      expectedFlags: "experimental.foo,mcp_apps",
    }).pipe(Effect.flatten);
  }).pipe(Effect.provide(layer)),
);

it.live("describes an external server without modifying its environment", () =>
  Effect.gen(function* () {
    let flagsReads = 0;
    const baseEnvironment = yield* HostProcess.Environment;
    const environment: NodeJS.ProcessEnv = {
      ...baseEnvironment,
      get OPENCODE_FLAGS() {
        flagsReads += 1;
        return "user-flag";
      },
    };
    const httpClient = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                version: "2.5.1",
                pid: 1,
                urls: [],
                paths: { tmp: "/tmp" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          ),
        ),
      ),
    );
    const externalLayer = Layer.mergeAll(
      OpenCode2Client.layer.pipe(Layer.provide(httpClient)),
      OpenCodeRuntime.layer.pipe(Layer.provide(OpenCodeServerLedger.layerTest)),
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
    yield* Effect.gen(function* () {
      const server = yield* OpenCode2Server.make({
        binaryPath: "opencode",
        serverUrl: "http://127.0.0.1:4096",
        serverPassword: "secret",
        directory: "/project",
        environment,
      });
      const connection = yield* server.withConnection((value) => Effect.succeed(value));
      assert.equal(connection.external, true);
    }).pipe(Effect.provide(externalLayer));
    assert.equal(flagsReads, 0);
    assert.equal(environment.OPENCODE_FLAGS, "user-flag");
  }),
);
