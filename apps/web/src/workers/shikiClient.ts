import type { ShikiTokenLines, ShikiWorkerRequest, ShikiWorkerResponse } from "./shikiWorker";

type QueuedReq = { code: string; lang: string; dark: boolean; stream: boolean; blockKey?: string; resolve: (res: ShikiTokenLines | null) => void };
type PendingEntry = { blockKey?: string; key: string; stream: boolean; resolve: (res: ShikiTokenLines | null) => void };

const MAX_CACHE = 120;
const tokenCache = new Map<string, ShikiTokenLines>();
const pending = new Map<number, PendingEntry>();
const inFlightByBlock = new Map<string, number>();
const queuedByBlock = new Map<string, QueuedReq>();
let workerInstance: Worker | null = null;
let workerFailed = false;
let nextId = 1;

const cacheKey = (code: string, lang: string, dark: boolean): string => `${dark ? "d" : "l"}:${lang}:${code}`;

function storeCached(key: string, result: ShikiTokenLines): void {
  if (tokenCache.size >= MAX_CACHE) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  tokenCache.set(key, result);
}

function dispatchToWorker(worker: Worker, item: QueuedReq): void {
  const id = nextId++;
  pending.set(id, { blockKey: item.blockKey, key: cacheKey(item.code, item.lang, item.dark), stream: item.stream, resolve: item.resolve });
  if (item.blockKey) inFlightByBlock.set(item.blockKey, id);
  const req: ShikiWorkerRequest = { id, code: item.code, lang: item.lang, dark: item.dark, stream: item.stream, blockKey: item.blockKey };
  worker.postMessage(req);
}

function clearPending(): void {
  for (const [, e] of pending) e.resolve(null);
  for (const [, q] of queuedByBlock) q.resolve(null);
  pending.clear();
  inFlightByBlock.clear();
  queuedByBlock.clear();
}

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL("./shikiWorker.ts", import.meta.url), { type: "module" });
      workerInstance.onmessage = (event: MessageEvent<ShikiWorkerResponse>) => {
        const entry = pending.get(event.data.id);
        if (!entry) return;
        pending.delete(event.data.id);
        if (entry.blockKey) {
          if (inFlightByBlock.get(entry.blockKey) === event.data.id) inFlightByBlock.delete(entry.blockKey);
          const next = queuedByBlock.get(entry.blockKey);
          if (next) {
            queuedByBlock.delete(entry.blockKey);
            entry.resolve(null);
            if (workerInstance) dispatchToWorker(workerInstance, next);
            else next.resolve(null);
            return;
          }
        }
        if (event.data.result && !entry.stream) storeCached(entry.key, event.data.result);
        entry.resolve(event.data.result);
      };
      workerInstance.onerror = () => {
        workerFailed = true;
        clearPending();
        workerInstance?.terminate();
        workerInstance = null;
      };
    } catch { workerFailed = true; return null; }
  }
  return workerInstance;
}

export const getCachedCodeHighlight = (code: string, lang: string, dark: boolean): ShikiTokenLines | null =>
  tokenCache.get(cacheKey(code, lang, dark)) ?? null;

export function resetShikiClient(): void {
  clearPending();
  tokenCache.clear();
  workerInstance?.terminate();
  workerInstance = null;
  workerFailed = false;
}

export function requestCodeHighlight(code: string, lang: string, dark: boolean, stream = false, blockKey?: string): Promise<ShikiTokenLines | null> {
  const hit = tokenCache.get(cacheKey(code, lang, dark));
  if (hit) return Promise.resolve(hit);
  const worker = getWorker();
  if (!worker) return Promise.resolve(null);
  return new Promise<ShikiTokenLines | null>((resolve) => {
    const item: QueuedReq = { code, lang, dark, stream, blockKey, resolve };
    if (blockKey && inFlightByBlock.has(blockKey)) {
      queuedByBlock.get(blockKey)?.resolve(null);
      queuedByBlock.set(blockKey, item);
      return;
    }
    dispatchToWorker(worker, item);
  });
}
