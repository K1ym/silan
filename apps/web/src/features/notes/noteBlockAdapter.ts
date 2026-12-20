import { Extension, Node as TiptapNode, type JSONContent } from "@tiptap/core";
import { marked, type Token, type Tokens } from "marked";
import TurndownService from "turndown";
import type { DaemonNoteBlock, DaemonNoteBlockKind } from "@/api/silanTypes";

export type CanonicalNoteBlock = {
  id: string; kind: DaemonNoteBlockKind; headingLevel: number | null; content: string;
  author: "user" | "silan" | "persona"; actorId?: string; revision?: number; contentHash?: string; sourceRef?: string;
};

const BLOCK_TYPES = ["heading", "paragraph", "bulletList", "orderedList", "taskList", "codeBlock", "blockquote", "horizontalRule", "silanTableBlock"];
const META_DOM: Record<string, string | null> = { blockId: "data-block-id", author: "data-block-author", actorId: null, revision: null, contentHash: null, sourceRef: "data-source-ref" };
export function generateBlockId(): string {
  const b = new Uint8Array(6);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 6; i += 1) b[i] = Math.floor(Math.random() * 256);
  return `blk_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}
export const SilanBlockMetaExtension = Extension.create({
  name: "silanBlockMeta",
  addGlobalAttributes: () => [{ types: BLOCK_TYPES, attributes: Object.fromEntries(Object.entries(META_DOM).map(([k, dom]) => [k, { default: null, renderHTML: (a: Record<string, unknown>) => (dom && a[k] ? { [dom]: String(a[k]) } : {}) }])) }],
});
export const SilanTableBlockNode = TiptapNode.create({
  name: "silanTableBlock", group: "block", content: "text*", code: true, defining: true,
  parseHTML: () => [{ tag: "pre.silan-table-block" }],
  renderHTML: ({ HTMLAttributes }) => ["pre", { ...HTMLAttributes, class: "silan-table-block" }, 0],
});
const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
td.addRule("strike", { filter: ["del", "s"], replacement: (c) => `~~${c}~~` });
td.addRule("taskItem", { filter: (el) => el.nodeName === "LI" && el.getAttribute("data-checked") !== null, replacement: (c, el) => `- [${(el as HTMLElement).getAttribute("data-checked") === "true" ? "x" : " "}] ${c.trim()}\n` });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clampH = (n?: number | null) => Math.min(6, Math.max(1, Number(n) || 2));

function inlineToTiptap(tokens: readonly Token[] | undefined, marks: { type: string; attrs?: Record<string, unknown> }[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  for (const t of tokens ?? []) {
    if (t.type === "text" || t.type === "escape") out.push(...("tokens" in t && t.tokens?.length ? inlineToTiptap(t.tokens, marks) : t.text ? [{ type: "text", text: t.text, ...(marks.length ? { marks } : {}) }] : []));
    else if (t.type === "codespan") out.push({ type: "text", text: t.text, marks: [...marks, { type: "code" }] });
    else if (t.type === "strong") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "bold" }]));
    else if (t.type === "em") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "italic" }]));
    else if (t.type === "del") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "strike" }]));
    else if (t.type === "link") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "link", attrs: { href: t.href } }]));
    else if (t.type === "br") out.push({ type: "hardBreak" });
    else if ("raw" in t && t.raw) out.push({ type: "text", text: t.raw, ...(marks.length ? { marks } : {}) });
  }
  return out;
}
const parseInline = (md: string) => inlineToTiptap(marked.Lexer.lexInline(md));

function jsonToHtml(n: JSONContent): string {
  if (n.type === "text") return (n.marks ?? []).reduce((h, m) => (m.type === "bold" ? `<strong>${h}</strong>` : m.type === "italic" ? `<em>${h}</em>` : m.type === "code" ? `<code>${h}</code>` : m.type === "strike" ? `<del>${h}</del>` : m.type === "link" ? `<a href="${esc(String(m.attrs?.href ?? ""))}">${h}</a>` : h), esc(n.text ?? ""));
  if (n.type === "hardBreak") return "<br>";
  const inner = (n.content ?? []).map(jsonToHtml).join("");
  const tagMap: Record<string, string> = { paragraph: `<p>${inner}</p>`, bulletList: `<ul>${inner}</ul>`, orderedList: `<ol>${inner}</ol>`, taskList: `<ul data-type="taskList">${inner}</ul>`, listItem: `<li>${inner}</li>`, taskItem: `<li data-checked="${n.attrs?.checked ? "true" : "false"}">${inner}</li>` };
  return tagMap[n.type ?? ""] ?? inner;
}

export const normalizeDaemonBlock = (b: DaemonNoteBlock): CanonicalNoteBlock => ({
  id: b.id, kind: b.kind, headingLevel: b.kind === "heading" ? clampH(b.headingLevel) : null, content: b.content,
  author: b.author, actorId: b.actorId ?? b.attribution?.actorId, revision: b.attribution?.revision, contentHash: b.contentHash, sourceRef: b.attribution?.sourceRef,
});

export function noteBlocksToTiptapDoc(blocks: readonly CanonicalNoteBlock[]): JSONContent {
  const content: JSONContent[] = blocks.map((b) => {
    const attrs = { blockId: b.id, author: b.author, actorId: b.actorId ?? null, revision: b.revision ?? null, contentHash: b.contentHash ?? null, sourceRef: b.sourceRef ?? null };
    if (b.kind === "heading") return { type: "heading", attrs: { ...attrs, level: clampH(b.headingLevel) }, content: parseInline(b.content) };
    if (b.kind === "divider") return { type: "horizontalRule", attrs };
    if (b.kind === "table") return { type: "silanTableBlock", attrs, content: b.content ? [{ type: "text", text: b.content }] : [] };
    if (b.kind === "code") { const m = /^```([^\n]*)\n([\s\S]*?)\n?```$/.exec(b.content.trim()); const body = m ? m[2] : b.content; return { type: "codeBlock", attrs: { ...attrs, language: m?.[1]?.trim() || null }, content: body ? [{ type: "text", text: body }] : [] }; }
    if (b.kind === "quote") return { type: "blockquote", attrs, content: [{ type: "paragraph", content: parseInline(b.content.split("\n").map((l) => l.replace(/^>\s?/, "")).join("\n")) }] };
    if (b.kind === "list") {
      const tok = marked.lexer(b.content).find((t): t is Tokens.List => t.type === "list");
      const isTask = Boolean(tok?.items.some((i) => i.task));
      const items = (tok?.items ?? []).map((it) => (isTask ? { type: "taskItem", attrs: { checked: Boolean(it.checked) }, content: [{ type: "paragraph", content: parseInline(it.text.trim()) }] } : { type: "listItem", content: [{ type: "paragraph", content: parseInline(it.text.trim()) }] }));
      return { type: isTask ? "taskList" : tok?.ordered ? "orderedList" : "bulletList", attrs, content: items.length ? items : [{ type: "listItem", content: [{ type: "paragraph" }] }] };
    }
    return { type: "paragraph", attrs, content: parseInline(b.content) };
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph", attrs: { blockId: generateBlockId() } }] };
}
export function tiptapDocToNoteBlocks(doc: JSONContent): CanonicalNoteBlock[] {
  const seen = new Set<string>();
  const plain = (n: JSONContent): string => (n.type === "text" ? n.text ?? "" : (n.content ?? []).map(plain).join(""));
  return (doc.content ?? []).map((node): CanonicalNoteBlock => {
    const a = node.attrs ?? {};
    const rawId = typeof a.blockId === "string" && a.blockId.trim() ? a.blockId.trim() : null;
    const isFresh = !rawId || seen.has(rawId);
    const id = isFresh ? generateBlockId() : rawId; seen.add(id);
    const meta = isFresh ? { author: "user" as const } : { author: (a.author as CanonicalNoteBlock["author"]) || "user", actorId: (a.actorId as string) || undefined, revision: typeof a.revision === "number" ? a.revision : undefined, contentHash: (a.contentHash as string) || undefined, sourceRef: (a.sourceRef as string) || undefined };
    if (node.type === "heading") return { id, kind: "heading", headingLevel: clampH(a.level as number), content: td.turndown(jsonToHtml({ type: "paragraph", content: node.content })), ...meta };
    if (node.type === "horizontalRule") return { id, kind: "divider", headingLevel: null, content: "---", ...meta };
    if (node.type === "silanTableBlock") return { id, kind: "table", headingLevel: null, content: plain(node), ...meta };
    if (node.type === "codeBlock") return { id, kind: "code", headingLevel: null, content: `\`\`\`${typeof a.language === "string" ? a.language.trim() : ""}\n${plain(node)}\n\`\`\``, ...meta };
    if (node.type === "blockquote") return { id, kind: "quote", headingLevel: null, content: (node.content ?? []).map((c) => td.turndown(jsonToHtml(c))).join("\n"), ...meta };
    if (node.type === "bulletList" || node.type === "orderedList" || node.type === "taskList") return { id, kind: "list", headingLevel: null, content: td.turndown(jsonToHtml(node)).trim(), ...meta };
    return { id, kind: "paragraph", headingLevel: null, content: td.turndown(jsonToHtml(node)), ...meta };
  });
}
