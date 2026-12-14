// oxlint-disable unicorn/require-post-message-target-origin -- DedicatedWorkerGlobalScope.postMessage does not accept a targetOrigin parameter
import { createAbaplintEngine, type AbaplintEngine } from "./abaplintEngine";
import type { AbaplintWorkerRequest, AbaplintWorkerResponse } from "./abaplintTypes";

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<AbaplintWorkerRequest>) => void) | null;
  postMessage(message: AbaplintWorkerResponse): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;
let engine: AbaplintEngine | null = null;

function getEngine(): AbaplintEngine {
  if (!engine) {
    engine = createAbaplintEngine();
  }
  return engine;
}

workerScope.onmessage = (event: MessageEvent<AbaplintWorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  try {
    const activeEngine = getEngine();
    let result: unknown;
    switch (message.type) {
      case "syncFiles":
        result = activeEngine.syncFiles(message.files, { replaceAll: message.replaceAll });
        break;
      case "resolveDefinition":
        result = activeEngine.resolveDefinition(message.request);
        break;
      case "getOutline":
        result = activeEngine.getOutline(message.filename);
        break;
      case "getHoverInfo":
        result = activeEngine.getHoverInfo(message.request);
        break;
      case "reset":
        activeEngine.reset();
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
