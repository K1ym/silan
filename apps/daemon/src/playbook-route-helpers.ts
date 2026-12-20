import path from "node:path";
import type { PlaybookSourceDocument } from "../../../packages/cognition/src/index.ts";
import { PlaybookSourceBundleSchema, type Space } from "../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { isBotCompartmentShredded } from "./runtime-basis.ts";
import type { DaemonRouterDeps } from "./types.ts";

export function validatePlaybookBots(
  deps: DaemonRouterDeps,
  space: Space,
  botIds: readonly string[],
): { ok: true; botCompartments: Map<string, string> } | { ok: false; status: 403 | 404 | 409 | 410; error: string } {
  const unique = [...new Set(botIds)];
  if (space.spaceKind === "shared" && unique.length > 0) {
    return { ok: false, status: 403, error: "SharedSpacePersonalBotBlocked: personal Bots cannot be bound to a Shared Space" };
  }
  const map = new Map<string, string>();
  for (const bid of unique) {
    const bot = deps.store.bots.getBot(bid);
    if (!bot) return { ok: false, status: 404, error: `BotNotFound: '${bid}'` };
    if (isBotCompartmentShredded(deps, bot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${bid}' was crypto-shredded` };
    }
    if (bot.lifecycleState === "archived") return { ok: false, status: 409, error: `BotArchived: '${bid}'` };
    map.set(bot.id, bot.compartmentId);
  }
  return { ok: true, botCompartments: map };
}

export function collectBotCompartments(deps: DaemonRouterDeps, botIds: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const bid of botIds) {
    const bot = deps.store.bots.getBot(bid);
    if (bot) map.set(bot.id, bot.compartmentId);
  }
  return map;
}

export function resolveSpaceSourceBundle(
  deps: DaemonRouterDeps,
  space: Space,
  rawBundle: unknown,
): { ok: true; docs: PlaybookSourceDocument[] } | { ok: false; status: 400 | 403 | 404; error: string } {
  const parsed = PlaybookSourceBundleSchema.safeParse(rawBundle);
  if (!parsed.success) return { ok: false, status: 400, error: "InvalidSourceBundle" };
  const docs: PlaybookSourceDocument[] = [...parsed.data.inlineSources];
  for (const noteId of parsed.data.noteIds) {
    const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
    if (!note) return { ok: false, status: 404, error: `NoteNotFound: '${noteId}'` };
    docs.push({
      id: note.id,
      name: note.title,
      content: deps.noteStore.exportMarkdown(note.id, { spaceId: space.id, includeAnchors: false }),
    });
  }
  if (parsed.data.filePaths.length > 0) {
    if (space.mountedFolders.length === 0) {
      return { ok: false, status: 400, error: "NoMountedFolders: filePaths require mounted folders" };
    }
    const port = new PlainFolderPort({
      kernel: deps.kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      mountedFolders: space.mountedFolders,
      secretsDir: deps.kekManager.secretsDir,
      nowMs: deps.nowMs,
    });
    for (let i = 0; i < parsed.data.filePaths.length; i++) {
      try {
        const read = port.readFile(parsed.data.filePaths[i]!);
        docs.push({ id: `file_${i + 1}`, name: path.basename(read.path), content: read.text });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "ReadFileFailed";
        const status = msg.includes("Denied") || msg.includes("OutsideMount") ? 403 : msg.includes("FileNotFound") ? 404 : 400;
        return { ok: false, status, error: msg };
      }
    }
  }
  return { ok: true, docs };
}
