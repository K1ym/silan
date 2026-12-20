import type { JSONContent } from "@tiptap/core";
import { marked, type Token, type Tokens } from "marked";
import TurndownService from "turndown";

type MarkSpec = { type: string; attrs?: Record<string, unknown> };
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", br: "" });
const baseEscape = td.escape.bind(td);
td.escape = (s: string) => baseEscape(s).replace(/([\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, "$1_");
td.addRule("strike", { filter: ["del", "s"], replacement: (c) => `~~${c}~~` });
td.addRule("silanListItem", {
  filter: (el) => el.nodeName === "LI",
  replacement: (content, node) => {
    const el = node as HTMLElement, checked = el.getAttribute("data-checked"), parent = el.parentNode as HTMLElement | null;
    const start = Number(parent?.getAttribute("start") || "1"), idx = parent ? Array.prototype.indexOf.call(parent.children, el) : 0;
    const prefix = checked !== null ? `- [${checked === "true" ? "x" : " "}] ` : parent?.nodeName === "OL" ? `${(Number.isFinite(start) ? start : 1) + idx}. ` : "- ";
    const indent = parent?.nodeName === "OL" ? " ".repeat(prefix.length) : "  ";
    return `${prefix}${content.replace(/^\n+|\n+$/g, "").replace(/\n/gm, `\n${indent}`)}${el.nextSibling ? "\n" : ""}`;
  },
});

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function pushText(out: JSONContent[], text: string, marks: MarkSpec[]): void {
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) out.push({ type: "hardBreak" });
    if (parts[i]) out.push({ type: "text", text: parts[i], ...(marks.length ? { marks } : {}) });
  }
}

export function inlineToTiptap(tokens: readonly Token[] | undefined, marks: MarkSpec[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  for (const t of tokens ?? []) {
    if (t.type === "text" || t.type === "escape") {
      if ("tokens" in t && t.tokens?.length) out.push(...inlineToTiptap(t.tokens, marks));
      else if (t.text) pushText(out, t.text, marks);
    } else if (t.type === "codespan") out.push({ type: "text", text: t.text, marks: [...marks, { type: "code" }] });
    else if (t.type === "strong") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "bold" }]));
    else if (t.type === "em") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "italic" }]));
    else if (t.type === "del") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "strike" }]));
    else if (t.type === "link") out.push(...inlineToTiptap(t.tokens, [...marks, { type: "link", attrs: { href: t.href } }]));
    else if (t.type === "br") out.push({ type: "hardBreak" });
    else if ("raw" in t && t.raw) pushText(out, t.raw, marks);
  }
  return out;
}
export const parseInline = (md: string): JSONContent[] => inlineToTiptap(marked.Lexer.lexInline(md));

export function listTokenToTiptap(tok: Tokens.List, attrs?: Record<string, unknown>): JSONContent {
  const isTask = tok.items.some((i) => i.task);
  const start = tok.ordered && typeof tok.start === "number" && tok.start !== 1 ? tok.start : undefined;
  const items: JSONContent[] = tok.items.map((it) => {
    const body: JSONContent[] = [];
    for (const c of it.tokens ?? []) {
      if (c.type === "list") body.push(listTokenToTiptap(c as Tokens.List));
      else if (c.type === "paragraph") body.push({ type: "paragraph", content: inlineToTiptap((c as Tokens.Paragraph).tokens) });
      else if (c.type === "text") { const tx = c as Tokens.Text; body.push({ type: "paragraph", content: tx.tokens?.length ? inlineToTiptap(tx.tokens) : parseInline(tx.text) }); }
      else if (c.type !== "space" && c.type !== "checkbox" && "raw" in c && c.raw.trim()) body.push({ type: "paragraph", content: parseInline(c.raw.trim()) });
    }
    const content = body.length ? body : [{ type: "paragraph" }];
    return isTask ? { type: "taskItem", attrs: { checked: Boolean(it.checked) }, content } : { type: "listItem", content };
  });
  return {
    type: isTask ? "taskList" : tok.ordered ? "orderedList" : "bulletList",
    attrs: { ...(attrs ?? {}), ...(start !== undefined ? { start } : {}) },
    content: items.length ? items : [{ type: isTask ? "taskItem" : "listItem", ...(isTask ? { attrs: { checked: false } } : {}), content: [{ type: "paragraph" }] }],
  };
}

export function parseCodeBlockContent(raw: string): { body: string; language: string | null; codeFence: string | null } {
  const m = /^(`{3,}|~{3,})([^\n]*)\n([\s\S]*)$/.exec(raw.trim());
  if (m) {
    const lines = m[3].split("\n"), last = lines[lines.length - 1]?.trim() ?? "";
    if (last.length >= m[1].length && [...last].every((c) => c === m[1][0])) { lines.pop(); return { body: lines.join("\n"), language: m[2].trim() || null, codeFence: m[1] }; }
  }
  return { body: raw, language: null, codeFence: null };
}
export function formatCodeBlockContent(body: string, language: string | null, codeFence: string | null): string {
  const lang = (language ?? "").trim();
  if (!lang && !codeFence) return body;
  const fence = body.includes("```") ? (codeFence?.startsWith("~") ? codeFence : "~~~~") : (codeFence || "```");
  return `${fence}${lang}\n${body}\n${fence}`;
}

export function jsonToHtml(n: JSONContent): string {
  if (n.type === "text") return (n.marks ?? []).reduce((h, m) => (m.type === "bold" ? `<strong>${h}</strong>` : m.type === "italic" ? `<em>${h}</em>` : m.type === "code" ? `<code>${h}</code>` : m.type === "strike" ? `<del>${h}</del>` : m.type === "link" ? `<a href="${esc(String(m.attrs?.href ?? ""))}">${h}</a>` : h), esc(n.text ?? ""));
  if (n.type === "hardBreak") return "<br>";
  if (n.type === "listItem" || n.type === "taskItem") {
    const kids = n.content ?? [], tight = kids.length >= 1 && kids[0].type === "paragraph" && kids.slice(1).every((k) => LIST_TYPES.has(k.type ?? ""));
    const inner = tight ? `${(kids[0].content ?? []).map(jsonToHtml).join("")}${kids.slice(1).map(jsonToHtml).join("")}` : kids.map(jsonToHtml).join("");
    return n.type === "taskItem" ? `<li data-checked="${n.attrs?.checked ? "true" : "false"}">${inner}</li>` : `<li>${inner}</li>`;
  }
  const inner = (n.content ?? []).map(jsonToHtml).join("");
  if (n.type === "orderedList") return `<ol${typeof n.attrs?.start === "number" && n.attrs.start !== 1 ? ` start="${n.attrs.start}"` : ""}>${inner}</ol>`;
  return ({ paragraph: `<p>${inner}</p>`, bulletList: `<ul>${inner}</ul>`, taskList: `<ul data-type="taskList">${inner}</ul>` } as Record<string, string>)[n.type ?? ""] ?? inner;
}
export const tiptapNodeToMarkdown = (n: JSONContent): string => td.turndown(jsonToHtml(n));
