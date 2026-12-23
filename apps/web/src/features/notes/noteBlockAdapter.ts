import { Extension, type JSONContent } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { marked, type Tokens } from "marked";
import type { DaemonNoteBlock, DaemonNoteBlockKind } from "@/api/silanTypes";
import { formatCodeBlockContent, listTokenToTiptap, parseCodeBlockContent, parseInline, tiptapNodeToMarkdown } from "@/features/notes/noteMarkdownCodec";
import { gfmTableToTiptap, NoteTableKit, tiptapTableToGfm } from "@/features/notes/noteTableCodec";
import { decodeSurfaceTiptapNode, encodeSurfaceBlockToTiptap, isProtectedSurfaceAttrs, isProtectedSurfaceTransactionAllowed, isSurfaceTiptapNode } from "@/features/notes/noteSurfaceGuard";
export { NoteTableKit };

export type CanonicalNoteBlock = {
  id: string; kind: DaemonNoteBlockKind; headingLevel: number | null; content: string;
  author: "user" | "silan" | "persona"; actorId?: string; revision?: number; contentHash?: string; sourceRef?: string;
};

const BLOCK_TYPES = ["heading", "paragraph", "bulletList", "orderedList", "taskList", "codeBlock", "blockquote", "horizontalRule", "table"];
const BLOCK_SET = new Set(BLOCK_TYPES);
const META_DOM: Record<string, string | null> = { blockId: "data-block-id", author: "data-block-author", actorId: null, revision: null, contentHash: null, sourceRef: "data-source-ref", codeFence: null, editable: null, blockKind: null, surfaceContent: null };
const CLEARED = { author: null, actorId: null, revision: null, contentHash: null, sourceRef: null, codeFence: null, editable: null, blockKind: null, surfaceContent: null };
const blockMetaKey = new PluginKey("silanBlockMetaIds");
const clampH = (n?: number | null) => Math.min(6, Math.max(1, Number(n) || 2));

export function generateBlockId(): string {
  const b = new Uint8Array(6);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 6; i += 1) b[i] = Math.floor(Math.random() * 256);
  return `blk_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

export const SilanBlockMetaExtension = Extension.create({
  name: "silanBlockMeta",
  addGlobalAttributes: () => [{
    types: BLOCK_TYPES,
    attributes: Object.fromEntries(Object.entries(META_DOM).map(([k, dom]) => [
      k, { default: null, keepOnSplit: false, renderHTML: (a: Record<string, unknown>) => (dom && a[k] ? { [dom]: String(a[k]) } : {}) },
    ])),
  }],
  addProseMirrorPlugins: () => [new Plugin({
    key: blockMetaKey,
    filterTransaction: isProtectedSurfaceTransactionAllowed,
    appendTransaction(trs, oldState, newState) {
      if (!trs.some((tr) => tr.docChanged)) return null;
      const oldNonEmpty = new Set<string>();
      oldState.doc.forEach((n) => { const id = String(n.attrs.blockId ?? "").trim(); if (id && n.textContent.length > 0) oldNonEmpty.add(id); });
      const items: { node: typeof newState.doc.firstChild; pos: number; attrs: Record<string, unknown>; dirty: boolean }[] = [];
      newState.doc.forEach((node, offset) => { items.push({ node, pos: offset, attrs: { ...node.attrs }, dirty: false }); });
      for (let i = 0; i < items.length - 1; i += 1) {
        const cur = items[i], nxt = items[i + 1], cid = String(cur.attrs.blockId ?? "").trim(), nid = String(nxt.attrs.blockId ?? "").trim();
        if (cid && oldNonEmpty.has(cid) && cur.node && nxt.node && !isProtectedSurfaceAttrs(cur.attrs) && !isProtectedSurfaceAttrs(nxt.attrs) && cur.node.type.name !== "horizontalRule" && !cur.node.textContent.length && nxt.node.textContent.length > 0 && (!nid || nid === cid)) {
          for (const k of Object.keys(META_DOM)) nxt.attrs[k] = cur.attrs[k] ?? null;
          Object.assign(cur.attrs, CLEARED, { blockId: generateBlockId() }); cur.dirty = nxt.dirty = true;
        }
      }
      const seen = new Set<string>(), tr = newState.tr; let changed = false;
      for (const it of items) {
        if (!it.node || !BLOCK_SET.has(it.node.type.name)) continue;
        const id = String(it.attrs.blockId ?? "").trim();
        if (!id || seen.has(id)) { const fresh = generateBlockId(); Object.assign(it.attrs, CLEARED, { blockId: fresh }); it.dirty = true; seen.add(fresh); } else seen.add(id);
        if (it.dirty) { tr.setNodeMarkup(it.pos, undefined, it.attrs); changed = true; }
      }
      return changed ? tr.setMeta("addToHistory", false) : null;
    },
  })],
});

export const normalizeDaemonBlock = (b: DaemonNoteBlock): CanonicalNoteBlock => ({
  id: b.id, kind: b.kind, headingLevel: b.kind === "heading" ? clampH(b.headingLevel) : null, content: b.content,
  author: b.author, actorId: b.actorId ?? b.attribution?.actorId, revision: b.attribution?.revision, contentHash: b.contentHash, sourceRef: b.attribution?.sourceRef,
});

export function noteBlocksToTiptapDoc(blocks: readonly CanonicalNoteBlock[]): JSONContent {
  const content: JSONContent[] = blocks.map((b) => {
    const attrs = { blockId: b.id, author: b.author, actorId: b.actorId ?? null, revision: b.revision ?? null, contentHash: b.contentHash ?? null, sourceRef: b.sourceRef ?? null, codeFence: null as string | null };
    if (b.kind === "surface") return encodeSurfaceBlockToTiptap(b, attrs);
    if (b.kind === "heading") return { type: "heading", attrs: { ...attrs, level: clampH(b.headingLevel) }, content: parseInline(b.content) };
    if (b.kind === "divider") return { type: "horizontalRule", attrs };
    if (b.kind === "table") return gfmTableToTiptap(b.content, attrs);
    if (b.kind === "code") { const c = parseCodeBlockContent(b.content); return { type: "codeBlock", attrs: { ...attrs, language: c.language, codeFence: c.codeFence }, content: c.body ? [{ type: "text", text: c.body }] : [] }; }
    if (b.kind === "quote") return { type: "blockquote", attrs, content: b.content.split("\n").map((l) => ({ type: "paragraph", content: parseInline(l.replace(/^>\s?/, "")) })) };
    if (b.kind === "list") { const tok = marked.lexer(b.content).find((t): t is Tokens.List => t.type === "list"); return tok ? listTokenToTiptap(tok, attrs) : { type: "bulletList", attrs, content: [{ type: "listItem", content: [{ type: "paragraph", content: parseInline(b.content) }] }] }; }
    return { type: "paragraph", attrs, content: parseInline(b.content) };
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph", attrs: { blockId: generateBlockId() } }] };
}

export function tiptapDocToNoteBlocks(doc: JSONContent): CanonicalNoteBlock[] {
  const seen = new Set<string>(), plain = (n: JSONContent): string => (n.type === "text" ? n.text ?? "" : (n.content ?? []).map(plain).join(""));
  return (doc.content ?? []).map((node): CanonicalNoteBlock => {
    const a = node.attrs ?? {}, rawId = typeof a.blockId === "string" && a.blockId.trim() ? a.blockId.trim() : null;
    const isFresh = !rawId || seen.has(rawId), id = isFresh ? generateBlockId() : rawId; seen.add(id);
    const meta = isFresh ? { author: "user" as const } : { author: (a.author as CanonicalNoteBlock["author"]) || "user", actorId: (a.actorId as string) || undefined, revision: typeof a.revision === "number" ? a.revision : undefined, contentHash: (a.contentHash as string) || undefined, sourceRef: (a.sourceRef as string) || undefined };
    if (!isFresh && isSurfaceTiptapNode(node)) return decodeSurfaceTiptapNode(node, id, meta, plain(node));
    if (node.type === "heading") return { id, kind: "heading", headingLevel: clampH(a.level as number), content: tiptapNodeToMarkdown({ type: "paragraph", content: node.content }), ...meta };
    if (node.type === "horizontalRule") return { id, kind: "divider", headingLevel: null, content: "---", ...meta };
    if (node.type === "table") return { id, kind: "table", headingLevel: null, content: tiptapTableToGfm(node), ...meta };
    if (node.type === "codeBlock") return { id, kind: "code", headingLevel: null, content: formatCodeBlockContent(plain(node), typeof a.language === "string" ? a.language : null, typeof a.codeFence === "string" ? a.codeFence : null), ...meta };
    if (node.type === "blockquote") return { id, kind: "quote", headingLevel: null, content: (node.content ?? []).map(tiptapNodeToMarkdown).join("\n"), ...meta };
    if (node.type === "bulletList" || node.type === "orderedList" || node.type === "taskList") return { id, kind: "list", headingLevel: null, content: tiptapNodeToMarkdown(node).trim(), ...meta };
    return { id, kind: "paragraph", headingLevel: null, content: tiptapNodeToMarkdown(node), ...meta };
  });
}
