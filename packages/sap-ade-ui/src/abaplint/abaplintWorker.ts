// oxlint-disable unicorn/require-post-message-target-origin -- DedicatedWorkerGlobalScope.postMessage does not accept a targetOrigin parameter
import { createAbaplintEngine } from "./abaplintEngine";
import type { AbaplintWorkerRequest, AbaplintWorkerResponse } from "./abaplintTypes";

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<AbaplintWorkerRequest>) => void) | null;
  postMessage(message: AbaplintWorkerResponse): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;
const engine = createAbaplintEngine();

workerScope.onmessage = (event: MessageEvent<AbaplintWorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  try {
    let result: unknown;
    switch (message.type) {
      case "syncFiles":
        result = engine.syncFiles(message.files, { replaceAll: message.replaceAll });
        break;
      case "resolveDefinition":
        result = engine.resolveDefinition(message.request);
        break;
      case "getOutline":
        result = engine.getOutline(message.filename);
        break;
      case "getHoverInfo":
        result = engine.getHoverInfo(message.request);
        break;
      case "reset":
        engine.reset();
        result = { ok: true };
        break;
    }
    workerScope.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    workerScope.postMessage({
      id: message.id,
      ok: false,
      error: error instanceof Error && error.message ? error.message : String(error),
    });
  }
};
