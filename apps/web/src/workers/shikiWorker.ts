import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { ShikiStreamTokenizer } from "@shikijs/stream";
import githubLight from "@shikijs/themes/github-light";
import githubDark from "@shikijs/themes/github-dark";

export type ShikiToken = { content: string; color?: string };
export type ShikiTokenLines = { lines: ShikiToken[][] };
export type ShikiWorkerRequest = { id: number; code: string; lang: string; dark: boolean; stream?: boolean };
export type ShikiWorkerResponse = { id: number; result: ShikiTokenLines };

const LANG_LOADERS: Record<string, () => Promise<{ default: unknown }>> = {
  typescript: () => import("@shikijs/langs/typescript"), tsx: () => import("@shikijs/langs/tsx"),
  javascript: () => import("@shikijs/langs/javascript"), jsx: () => import("@shikijs/langs/jsx"),
  json: () => import("@shikijs/langs/json"), bash: () => import("@shikijs/langs/bash"),
  markdown: () => import("@shikijs/langs/markdown"), css: () => import("@shikijs/langs/css"),
  html: () => import("@shikijs/langs/html"), python: () => import("@shikijs/langs/python"),
  sql: () => import("@shikijs/langs/sql"), yaml: () => import("@shikijs/langs/yaml"),
};
const LANG_ALIASES: Record<string, string> = {
  ts: "typescript", js: "javascript", sh: "bash", shell: "bash", zsh: "bash", yml: "yaml", md: "markdown", py: "python",
};

let highlighterPromise: Promise<HighlighterCore> | null = null;
const getHighlighter = () =>
  (highlighterPromise ??= createHighlighterCore({
    themes: [githubLight, githubDark],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  }).catch((e) => {
    highlighterPromise = null;
    throw e;
  }));

const plainLines = (code: string): ShikiTokenLines => ({
  lines: code.split("\n").map((line) => (line ? [{ content: line }] : [])),
});

function tokensToLines(tokens: readonly { content: string; color?: string }[]): ShikiToken[][] {
  const lines: ShikiToken[][] = [[]];
  for (const tok of tokens) {
    const parts = tok.content.split("\n");
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) lines.push([]);
      if (parts[i]) lines[lines.length - 1].push(tok.color ? { content: parts[i], color: tok.color } : { content: parts[i] });
    }
  }
  return lines;
}

export async function highlightCodeTokens(code: string, rawLang: string, dark: boolean, stream = false): Promise<ShikiTokenLines> {
  const norm = rawLang.trim().toLowerCase();
  const lang = LANG_ALIASES[norm] ?? norm;
  const loader = LANG_LOADERS[lang];
  if (!loader) return plainLines(code);
  try {
    const hl = await getHighlighter();
    if (!hl.getLoadedLanguages().includes(lang)) {
      await hl.loadLanguage(loader as Parameters<HighlighterCore["loadLanguage"]>[0]);
    }
    const theme = dark ? "github-dark" : "github-light";
    if (stream) {
      const tokenizer = new ShikiStreamTokenizer({ highlighter: hl, lang, theme });
      const { stable, unstable } = await tokenizer.enqueue(code);
      return { lines: tokensToLines([...stable, ...unstable, ...tokenizer.close().stable]) };
    }
    const res = hl.codeToTokens(code, { lang, theme });
    return { lines: res.tokens.map((line) => line.map((t) => (t.color ? { content: t.content, color: t.color } : { content: t.content }))) };
  } catch {
    return plainLines(code);
  }
}

if (typeof self !== "undefined" && typeof self.postMessage === "function" && typeof window === "undefined") {
  self.onmessage = async (event: MessageEvent<ShikiWorkerRequest>) => {
    const { id, code, lang, dark, stream } = event.data;
    const result = await highlightCodeTokens(code, lang, dark, Boolean(stream));
    (self as unknown as Worker).postMessage({ id, result } satisfies ShikiWorkerResponse);
  };
}
