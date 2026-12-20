import type { ShikiTokenLines, ShikiWorkerRequest, ShikiWorkerResponse } from "./shikiWorker";

const MAX_CACHE = 120;
const tokenCache = new Map<string, ShikiTokenLines>();
const pending = new Map<number, (res: ShikiTokenLines | null) => void>();
let workerInstance: Worker | null = null;
let workerFailed = false;
let nextId = 1;

function cacheKey(code: string, lang: string, dark: boolean): string {
  return `${dark ? "d" : "l"}:${lang}:${code}`;
}

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL("./shikiWorker.ts", import.meta.url), { type: "module" });
      workerInstance.onmessage = (event: MessageEvent<ShikiWorkerResponse>) => {
        const { id, result } = event.data;
        const resolve = pending.get(id);
        if (resolve) {
          pending.delete(id);
          resolve(result);
        }
      };
      workerInstance.onerror = () => {
        workerFailed = true;
        for (const [, resolve] of pending) resolve(null);
        pending.clear();
        workerInstance?.terminate();
        workerInstance = null;
      };
    } catch {
      workerFailed = true;
      return null;
    }
  }
  return workerInstance;
}

export function getCachedCodeHighlight(code: string, lang: string, dark: boolean): ShikiTokenLines | null {
  return tokenCache.get(cacheKey(code, lang, dark)) ?? null;
}

export function requestCodeHighlight(
  code: string,
  lang: string,
  dark: boolean,
  stream = false,
): Promise<ShikiTokenLines | null> {
  const key = cacheKey(code, lang, dark);
  const hit = tokenCache.get(key);
  if (hit) return Promise.resolve(hit);
  const worker = getWorker();
  if (!worker) return Promise.resolve(null);

  const id = nextId++;
  return new Promise<ShikiTokenLines | null>((resolve) => {
    pending.set(id, (result) => {
      if (result && !stream) {
        if (tokenCache.size >= MAX_CACHE) {
          const oldest = tokenCache.keys().next().value;
          if (oldest !== undefined) tokenCache.delete(oldest);
        }
        tokenCache.set(key, result);
      }
      resolve(result);
    });
    const req: ShikiWorkerRequest = { id, code, lang, dark, stream };
    worker.postMessage(req);
  });
}
