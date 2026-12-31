import type { IconName } from "../../components/Icon/Icon.tsx";
import type { PaperBlockKind } from "./PaperBlockEditor.tsx";

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function sanitizeLinkHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("#")
  ) {
    return trimmed;
  }
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

function formatRichSpan(raw: string): string {
  let out = escapeHtml(raw);
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  return out;
}

function inlineLineToHtml(line: string): string {
  if (!line) return "";
  const tokens: string[] = [];
  let cursor = 0;

  // Tokenize inline code (`...`) and links ([label](url)) first so marks inside URLs or code spans stay untouched.
  const tokenRx = /(`+)(.+?)\1|\[([^\]]+)\]\(([^)\s]+)\)/g;
  for (const match of line.matchAll(tokenRx)) {
    const start = match.index ?? 0;
    if (start > cursor) {
      tokens.push(formatRichSpan(line.slice(cursor, start)));
    }
    if (match[1] !== undefined && match[2] !== undefined) {
      tokens.push(`<code>${escapeHtml(match[2])}</code>`);
    } else if (match[3] !== undefined && match[4] !== undefined) {
      const safeHref = sanitizeLinkHref(match[4]);
      if (safeHref) {
        tokens.push(`<a href="${escapeHtml(safeHref)}">${formatRichSpan(match[3])}</a>`);
      } else {
        tokens.push(formatRichSpan(match[0]));
      }
    }
    cursor = start + match[0].length;
  }
  if (cursor < line.length) {
    tokens.push(formatRichSpan(line.slice(cursor)));
  }
  return tokens.join("");
}

/**
 * Converts inline Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[link](url)`)
 * into clean Tiptap-ready HTML paragraphs without losing formatting marks.
 */
export function inlineMarkdownToHtml(markdown: string): string {
  if (!markdown) return "<p></p>";
  return markdown
    .split("\n")
    .map((line) => `<p>${inlineLineToHtml(line)}</p>`)
    .join("");
}

interface TiptapMarkNode {
  readonly type?: string;
  readonly attrs?: Readonly<Record<string, unknown>>;
}

interface TiptapAstNode {
  readonly type?: string;
  readonly text?: string;
  readonly marks?: readonly TiptapMarkNode[];
  readonly content?: readonly TiptapAstNode[];
}

function wrapDelimiterPreservingEdges(text: string, open: string, close = open): string {
  if (!text) return "";
  const leadMatch = /^\s+/.exec(text);
  const trailMatch = /\s+$/.exec(text);
  const leading = leadMatch ? leadMatch[0] : "";
  const trailing = trailMatch && trailMatch[0].length < text.length ? trailMatch[0] : "";
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${open}${core}${close}${trailing}`;
}

function serializeInlineNodes(nodes: readonly TiptapAstNode[] | undefined): string {
  if (!nodes || nodes.length === 0) return "";
  const parts: string[] = [];

  for (const node of nodes) {
    if (node.type === "hardBreak") {
      parts.push("\n");
      continue;
    }
    if (node.type !== "text" || typeof node.text !== "string") {
      if (node.content) parts.push(serializeInlineNodes(node.content));
      continue;
    }

    const rawText = node.text;
    if (!rawText) continue;
    const marks = node.marks ?? [];
    const hasCode = marks.some((m) => m.type === "code");
    const hasBold = marks.some((m) => m.type === "bold");
    const hasItalic = marks.some((m) => m.type === "italic");
    const hasStrike = marks.some((m) => m.type === "strike");
    const linkMark = marks.find((m) => m.type === "link");
    const linkHref =
      linkMark && typeof linkMark.attrs?.href === "string"
        ? sanitizeLinkHref(linkMark.attrs.href)
        : null;

    let formatted = rawText;
    if (hasCode) {
      const fence = formatted.includes("`") ? "``" : "`";
      const pad = formatted.startsWith("`") || formatted.endsWith("`") ? " " : "";
      formatted = `${fence}${pad}${formatted}${pad}${fence}`;
    } else {
      if (hasBold && hasItalic) {
        formatted = wrapDelimiterPreservingEdges(formatted, "***");
      } else if (hasBold) {
        formatted = wrapDelimiterPreservingEdges(formatted, "**");
      } else if (hasItalic) {
        formatted = wrapDelimiterPreservingEdges(formatted, "*");
      }
      if (hasStrike) {
        formatted = wrapDelimiterPreservingEdges(formatted, "~~");
      }
    }

    if (linkHref) {
      formatted = `[${formatted}](${linkHref})`;
    }
    parts.push(formatted);
  }

  return parts.join("");
}

function serializeBlockNodes(nodes: readonly TiptapAstNode[] | undefined): string[] {
  if (!nodes || nodes.length === 0) return [];
  const lines: string[] = [];

  for (const node of nodes) {
    if (node.type === "paragraph" || node.type === "heading") {
      lines.push(serializeInlineNodes(node.content));
    } else if (node.type === "bulletList" && node.content) {
      for (const li of node.content) {
        const inner = serializeBlockNodes(li.content).join(" ");
        lines.push(`- ${inner}`);
      }
    } else if (node.type === "orderedList" && node.content) {
      node.content.forEach((li, idx) => {
        const inner = serializeBlockNodes(li.content).join(" ");
        lines.push(`${idx + 1}. ${inner}`);
      });
    } else if (node.content) {
      lines.push(...serializeBlockNodes(node.content));
    }
  }

  return lines;
}

/**
 * Serializes a Tiptap/ProseMirror JSON document back into clean inline Markdown.
 */
export function tiptapJsonToMarkdown(doc: unknown): string {
  if (!doc || typeof doc !== "object") return "";
  const root = doc as TiptapAstNode;
  return serializeBlockNodes(root.content).join("\n");
}

export type PaperListVariant = "todo" | "bullet" | "numbered";

export interface ParsedListBlock {
  readonly variant: PaperListVariant;
  readonly checked: boolean;
  readonly body: string;
  readonly isSingleItem: boolean;
}

const TODO_PREFIX_RX = /^-\s*\[([ xX])\]\s?(.*)$/;
const NUMBERED_PREFIX_RX = /^(\d+)\.\s+(.*)$/;
const BULLET_PREFIX_RX = /^[-*•]\s+(.*)$/;

export function parseListBlockContent(content: string): ParsedListBlock {
  if (content.includes("\n")) {
    const firstLine = content.split("\n")[0] ?? "";
    if (TODO_PREFIX_RX.test(firstLine)) {
      const m = TODO_PREFIX_RX.exec(firstLine);
      return {
        variant: "todo",
        checked: (m?.[1] ?? " ").toLowerCase() === "x",
        body: content.replace(/^-\s*\[[ xX]\]\s?/, ""),
        isSingleItem: false,
      };
    }
    if (NUMBERED_PREFIX_RX.test(firstLine)) {
      return {
        variant: "numbered",
        checked: false,
        body: content.replace(/^\d+\.\s+/, ""),
        isSingleItem: false,
      };
    }
    return {
      variant: "bullet",
      checked: false,
      body: content.replace(/^[-*•]\s+/, ""),
      isSingleItem: false,
    };
  }

  const todoMatch = TODO_PREFIX_RX.exec(content);
  if (todoMatch) {
    return {
      variant: "todo",
      checked: (todoMatch[1] ?? " ").toLowerCase() === "x",
      body: todoMatch[2] ?? "",
      isSingleItem: true,
    };
  }

  const numMatch = NUMBERED_PREFIX_RX.exec(content);
  if (numMatch) {
    return {
      variant: "numbered",
      checked: false,
      body: numMatch[2] ?? "",
      isSingleItem: true,
    };
  }

  const bulletMatch = BULLET_PREFIX_RX.exec(content);
  if (bulletMatch) {
    return {
      variant: "bullet",
      checked: false,
      body: bulletMatch[1] ?? "",
      isSingleItem: true,
    };
  }

  return {
    variant: "bullet",
    checked: false,
    body: content,
    isSingleItem: true,
  };
}

export function formatListBlockContent(
  variant: PaperListVariant,
  body: string,
  checked = false,
  ordinal = 1,
): string {
  if (variant === "todo") {
    return `- [${checked ? "x" : " "}] ${body}`;
  }
  if (variant === "numbered") {
    return `${ordinal}. ${body}`;
  }
  return `- ${body}`;
}

export type SlashBlockPresetId =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "todo"
  | "bullet"
  | "numbered"
  | "quote"
  | "code"
  | "divider"
  | "table";

export type SlashCommandGroupId = "basic" | "list" | "rich";

export const SLASH_COMMAND_GROUP_LABELS: Readonly<Record<SlashCommandGroupId, string>> = {
  basic: "基础排版",
  list: "列表与任务",
  rich: "富内容与结构",
};

export interface PaperSlashCommandSpec {
  readonly id: SlashBlockPresetId;
  readonly group: SlashCommandGroupId;
  readonly label: string;
  readonly description: string;
  readonly shortcutHint: string;
  readonly badgeText?: string;
  readonly icon?: IconName;
  readonly kind: PaperBlockKind;
  readonly headingLevel: number | null;
  readonly listVariant?: PaperListVariant;
  readonly keywords: readonly string[];
}

export const PAPER_SLASH_COMMANDS: readonly PaperSlashCommandSpec[] = [
  {
    id: "paragraph",
    group: "basic",
    label: "正文",
    description: "纯文本段落",
    shortcutHint: "T",
    icon: "fileText",
    kind: "paragraph",
    headingLevel: null,
    keywords: ["paragraph", "text", "p", "zw", "zhengwen", "dl", "duanluo", "正文", "段落"],
  },
  {
    id: "h1",
    group: "basic",
    label: "一级标题",
    description: "大章节主标题",
    shortcutHint: "#",
    icon: "heading1",
    kind: "heading",
    headingLevel: 1,
    keywords: ["h1", "heading1", "title", "bt", "bt1", "yj", "yjbt", "yijibiaoti", "一级标题", "大标题", "标题1"],
  },
  {
    id: "h2",
    group: "basic",
    label: "二级标题",
    description: "中等章节标题",
    shortcutHint: "##",
    icon: "heading2",
    kind: "heading",
    headingLevel: 2,
    keywords: ["h2", "heading2", "ej", "ejbt", "bt2", "erjibiaoti", "二级标题", "中标题", "标题2", "小节"],
  },
  {
    id: "h3",
    group: "basic",
    label: "三级标题",
    description: "紧凑子标题",
    shortcutHint: "###",
    icon: "heading3",
    kind: "heading",
    headingLevel: 3,
    keywords: ["h3", "heading3", "sj", "sjbt", "bt3", "sanjibiaoti", "三级标题", "小标题", "标题3"],
  },
  {
    id: "todo",
    group: "list",
    label: "待办事项",
    description: "可勾选跟进的任务项",
    shortcutHint: "[]",
    icon: "checkSquare",
    kind: "list",
    headingLevel: null,
    listVariant: "todo",
    keywords: ["todo", "task", "checkbox", "check", "db", "dbsx", "daiban", "rw", "renwu", "待办", "任务", "清单"],
  },
  {
    id: "bullet",
    group: "list",
    label: "项目列表",
    description: "简洁无序要点列表",
    shortcutHint: "-",
    icon: "list",
    kind: "list",
    headingLevel: null,
    listVariant: "bullet",
    keywords: ["bullet", "ul", "list", "lb", "xmlb", "liebiao", "xiangmu", "项目列表", "无序", "要点"],
  },
  {
    id: "numbered",
    group: "list",
    label: "编号列表",
    description: "自动递增有序步骤",
    shortcutHint: "1.",
    icon: "listOrdered",
    kind: "list",
    headingLevel: null,
    listVariant: "numbered",
    keywords: ["numbered", "ordered", "ol", "bh", "bhlb", "bianhao", "编号列表", "有序", "步骤"],
  },
  {
    id: "quote",
    group: "rich",
    label: "引用",
    description: "摘录原文或重点提示",
    shortcutHint: ">",
    icon: "quote",
    kind: "quote",
    headingLevel: null,
    keywords: ["quote", "blockquote", "callout", "yy", "yinyong", "引用", "摘录"],
  },
  {
    id: "code",
    group: "rich",
    label: "代码块",
    description: "等宽多行代码片段",
    shortcutHint: "```",
    icon: "code",
    kind: "code",
    headingLevel: null,
    keywords: ["code", "pre", "snippet", "dm", "dmk", "daima", "代码块", "代码"],
  },
  {
    id: "divider",
    group: "rich",
    label: "分割线",
    description: "章节视觉分隔细线",
    shortcutHint: "---",
    icon: "minus",
    kind: "divider",
    headingLevel: null,
    keywords: ["divider", "hr", "line", "fgx", "fengexian", "fenge", "分割线", "分隔线"],
  },
  {
    id: "table",
    group: "rich",
    label: "表格",
    description: "结构化行列数据表",
    shortcutHint: "| |",
    icon: "table",
    kind: "table",
    headingLevel: null,
    keywords: ["table", "grid", "sheet", "bg", "biaoge", "表格", "数据表"],
  },
];

export function filterSlashCommands(query: string): readonly PaperSlashCommandSpec[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return PAPER_SLASH_COMMANDS;

  const scored: Array<{ readonly cmd: PaperSlashCommandSpec; readonly score: number; readonly index: number }> = [];
  PAPER_SLASH_COMMANDS.forEach((cmd, index) => {
    const labelLower = cmd.label.toLowerCase();
    if (cmd.id === clean || labelLower === clean || cmd.keywords.some((kw) => kw.toLowerCase() === clean)) {
      scored.push({ cmd, score: 3, index });
      return;
    }
    if (labelLower.startsWith(clean) || cmd.keywords.some((kw) => kw.toLowerCase().startsWith(clean))) {
      scored.push({ cmd, score: 2, index });
      return;
    }
    if (
      labelLower.includes(clean) ||
      cmd.description.toLowerCase().includes(clean) ||
      cmd.keywords.some((kw) => kw.toLowerCase().includes(clean))
    ) {
      scored.push({ cmd, score: 1, index });
    }
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.cmd);
}
