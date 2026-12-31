import {
  formatListBlockContent,
  parseListBlockContent,
  type PaperListVariant,
} from "./markdown-inline.ts";
import type { PaperBlockItem, PaperBlockKind } from "./PaperBlockEditor.tsx";

export interface InputRuleMatch {
  readonly targetKind: PaperBlockKind;
  readonly headingLevel: number | null;
  readonly listVariant?: PaperListVariant;
  readonly todoChecked?: boolean;
  readonly restBody: string;
  readonly rawPrefix: string;
}

export interface InputRuleUndoRecord {
  readonly blockId: string;
  readonly rawPrefix: string;
  readonly previousKind: PaperBlockKind;
  readonly previousHeadingLevel: number | null;
  readonly previousListVariant?: PaperListVariant;
  readonly createdDividerId?: string;
}

function shouldTriggerPrefixRule(
  rawPrefix: string,
  nextMarkdown: string,
  textBeforeCaret: string | null,
  previousMarkdown?: string,
): boolean {
  if (!nextMarkdown.startsWith(rawPrefix)) return false;
  if (textBeforeCaret === rawPrefix) return true;
  if (previousMarkdown !== undefined && !previousMarkdown.startsWith(rawPrefix)) {
    return true;
  }
  return false;
}

/**
 * Evaluates live Markdown input rules at the start of a `paragraph` (or `bullet` -> `todo` upgrade).
 * Supports:
 * - `# `, `## `, `### ` -> `heading` (1..3)
 * - `- `, `* ` -> `list` (`bullet`)
 * - `1. ` -> `list` (`numbered`)
 * - `[] `, `[ ] `, `[x] `, `- [ ] `, `- [x] ` -> `list` (`todo`)
 * - `> `, `》 ` -> `quote`
 * - ```` ``` ```` + space (e.g. ```` ```ts  ````) -> `code`
 * - `---` -> `divider`
 */
export function matchLiveBlockInputRule(params: {
  readonly block: PaperBlockItem;
  readonly nextMarkdown: string;
  readonly textBeforeCaret: string | null;
  readonly previousMarkdown?: string;
}): InputRuleMatch | null {
  const { block, nextMarkdown, textBeforeCaret, previousMarkdown } = params;

  // Upgrade an active bullet list item to todo when user types `[] ` / `[ ] ` / `[x] ` right after `- `
  if (block.kind === "list") {
    const parsed = parseListBlockContent(block.content);
    if (parsed.variant === "bullet") {
      const bulletTodo = /^\[([ xX]?)\]\s/.exec(nextMarkdown);
      if (
        bulletTodo &&
        shouldTriggerPrefixRule(bulletTodo[0], nextMarkdown, textBeforeCaret, previousMarkdown)
      ) {
        const checked = (bulletTodo[1] ?? "").toLowerCase() === "x";
        return {
          targetKind: "list",
          headingLevel: null,
          listVariant: "todo",
          todoChecked: checked,
          restBody: nextMarkdown.slice(bulletTodo[0].length),
          rawPrefix: bulletTodo[0],
        };
      }
    }
    return null;
  }

  if (block.kind !== "paragraph") return null;

  // 1. Headings: `# `, `## `, `### `
  const headingMatch = /^(#{1,3})\s/.exec(nextMarkdown);
  if (
    headingMatch &&
    shouldTriggerPrefixRule(headingMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    const hashes = headingMatch[1] ?? "#";
    return {
      targetKind: "heading",
      headingLevel: hashes.length,
      restBody: nextMarkdown.slice(headingMatch[0].length),
      rawPrefix: headingMatch[0],
    };
  }

  // 2. Explicit `- [ ] ` / `- [x] ` or shorthand `[] ` / `[ ] ` / `[x] ` -> Todo
  const fullTodoMatch = /^-\s*\[([ xX]?)\]\s/.exec(nextMarkdown);
  if (
    fullTodoMatch &&
    shouldTriggerPrefixRule(fullTodoMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    const checked = (fullTodoMatch[1] ?? "").toLowerCase() === "x";
    return {
      targetKind: "list",
      headingLevel: null,
      listVariant: "todo",
      todoChecked: checked,
      restBody: nextMarkdown.slice(fullTodoMatch[0].length),
      rawPrefix: fullTodoMatch[0],
    };
  }

  const shortTodoMatch = /^\[([ xX]?)\]\s/.exec(nextMarkdown);
  if (
    shortTodoMatch &&
    shouldTriggerPrefixRule(shortTodoMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    const checked = (shortTodoMatch[1] ?? "").toLowerCase() === "x";
    return {
      targetKind: "list",
      headingLevel: null,
      listVariant: "todo",
      todoChecked: checked,
      restBody: nextMarkdown.slice(shortTodoMatch[0].length),
      rawPrefix: shortTodoMatch[0],
    };
  }

  // 3. Bullet list: `- ` or `* `
  const bulletMatch = /^[-*]\s/.exec(nextMarkdown);
  if (
    bulletMatch &&
    shouldTriggerPrefixRule(bulletMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    return {
      targetKind: "list",
      headingLevel: null,
      listVariant: "bullet",
      restBody: nextMarkdown.slice(bulletMatch[0].length),
      rawPrefix: bulletMatch[0],
    };
  }

  // 4. Numbered list: `1. `
  const numberedMatch = /^1\.\s/.exec(nextMarkdown);
  if (
    numberedMatch &&
    shouldTriggerPrefixRule(numberedMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    return {
      targetKind: "list",
      headingLevel: null,
      listVariant: "numbered",
      restBody: nextMarkdown.slice(numberedMatch[0].length),
      rawPrefix: numberedMatch[0],
    };
  }

  // 5. Blockquote: `> ` or Chinese full-width `》 `
  const quoteMatch = /^[>》]\s/.exec(nextMarkdown);
  if (
    quoteMatch &&
    shouldTriggerPrefixRule(quoteMatch[0], nextMarkdown, textBeforeCaret, previousMarkdown)
  ) {
    return {
      targetKind: "quote",
      headingLevel: null,
      restBody: nextMarkdown.slice(quoteMatch[0].length),
      rawPrefix: quoteMatch[0],
    };
  }

  // 6. Code block fence via trailing space: ``` or ```ts + space
  const codeFenceSpaceMatch = /^```([a-zA-Z0-9_+-]*)\s/.exec(nextMarkdown);
  if (
    codeFenceSpaceMatch &&
    shouldTriggerPrefixRule(
      codeFenceSpaceMatch[0],
      nextMarkdown,
      textBeforeCaret,
      previousMarkdown,
    )
  ) {
    const stripped = nextMarkdown
      .slice(codeFenceSpaceMatch[0].length)
      .replace(/\s*```$/, "");
    return {
      targetKind: "code",
      headingLevel: null,
      restBody: stripped,
      rawPrefix: codeFenceSpaceMatch[0],
    };
  }

  // 7. Horizontal divider: `---` at start of line
  if (
    (nextMarkdown === "---" &&
      (textBeforeCaret === "---" ||
        (previousMarkdown !== undefined && previousMarkdown !== "---"))) ||
    (/^---\s/.test(nextMarkdown) &&
      shouldTriggerPrefixRule("--- ", nextMarkdown, textBeforeCaret, previousMarkdown))
  ) {
    const prefix = nextMarkdown.startsWith("--- ") ? "--- " : "---";
    return {
      targetKind: "divider",
      headingLevel: null,
      restBody: nextMarkdown.slice(prefix.length),
      rawPrefix: prefix,
    };
  }

  return null;
}

/**
 * Evaluates Enter-triggered fence/divider rules at the start of a `paragraph` block
 * (e.g. typing ```` ```ts ```` + Enter or `---` + Enter).
 */
export function matchEnterBlockInputRule(
  block: PaperBlockItem,
  beforeMd: string,
  afterMd: string,
): InputRuleMatch | null {
  if (block.kind !== "paragraph") return null;
  const trimmedBefore = beforeMd.trim();

  if (/^```([a-zA-Z0-9_+-]*)$/.test(trimmedBefore)) {
    return {
      targetKind: "code",
      headingLevel: null,
      restBody: afterMd.replace(/\s*```$/, ""),
      rawPrefix: beforeMd,
    };
  }

  if (trimmedBefore === "---") {
    return {
      targetKind: "divider",
      headingLevel: null,
      restBody: afterMd,
      rawPrefix: beforeMd,
    };
  }

  return null;
}

export function buildTransformedBlockFromInputRule(
  source: PaperBlockItem,
  rule: InputRuleMatch,
): PaperBlockItem {
  if (rule.targetKind === "heading") {
    return {
      ...source,
      kind: "heading",
      headingLevel: rule.headingLevel ?? 1,
      content: rule.restBody,
    };
  }
  if (rule.targetKind === "list") {
    const variant = rule.listVariant ?? "bullet";
    return {
      ...source,
      kind: "list",
      headingLevel: null,
      content: formatListBlockContent(variant, rule.restBody, Boolean(rule.todoChecked), 1),
    };
  }
  if (rule.targetKind === "quote") {
    return {
      ...source,
      kind: "quote",
      headingLevel: null,
      content: rule.restBody,
    };
  }
  if (rule.targetKind === "code") {
    return {
      ...source,
      kind: "code",
      headingLevel: null,
      content: rule.restBody,
    };
  }
  if (rule.targetKind === "divider") {
    return {
      ...source,
      kind: "divider",
      headingLevel: null,
      content: "---",
    };
  }
  return {
    ...source,
    kind: rule.targetKind,
    headingLevel: null,
    content: rule.restBody,
  };
}

export function restoreBlockFromInputRuleUndo(
  currentBlock: PaperBlockItem,
  currentBodyMd: string,
  record: InputRuleUndoRecord,
): PaperBlockItem {
  const restoredText = `${record.rawPrefix}${currentBodyMd}`;
  if (record.previousKind === "list") {
    return {
      ...currentBlock,
      kind: "list",
      headingLevel: null,
      content: formatListBlockContent(record.previousListVariant ?? "bullet", restoredText),
    };
  }
  return {
    ...currentBlock,
    kind: record.previousKind,
    headingLevel: record.previousHeadingLevel,
    content: restoredText,
  };
}
