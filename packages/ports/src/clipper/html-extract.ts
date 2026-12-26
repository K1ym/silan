export interface ExtractedWebArticle {
  readonly title: string;
  readonly canonicalUrl: string;
  readonly markdown: string;
  readonly textContent: string;
  readonly excerpt: string;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
};

const RAW_SKIP_TAGS = new Set(["script", "style", "noscript", "template"]);
const CONTAINER_SKIP_TAGS = new Set(["nav", "header", "footer", "aside", "svg", "iframe"]);
const HEADING_LEVELS: Readonly<Record<string, number>> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };
const BLOCK_BREAK_TAGS = new Set(["p", "div", "section", "tr", "table", "ul", "ol", "dl", "dt", "dd", "article", "main"]);

export function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z]{2,10});/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? full;
  });
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13) || code === 0xa0;
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 58 ||
    code === 45
  );
}

function collapseInlineWhitespace(raw: string): string {
  const n = raw.length;
  let needsRewrite = false;
  let prevWs = false;
  for (let i = 0; i < n; i++) {
    const c = raw.charCodeAt(i);
    if (isWhitespaceCode(c)) {
      if (c !== 32 || prevWs) {
        needsRewrite = true;
        break;
      }
      prevWs = true;
    } else {
      prevWs = false;
    }
  }
  if (!needsRewrite) return raw;
  const out: string[] = [];
  let start = 0;
  let inWs = false;
  for (let i = 0; i < n; i++) {
    if (isWhitespaceCode(raw.charCodeAt(i))) {
      if (!inWs) {
        if (i > start) out.push(raw.slice(start, i));
        out.push(" ");
        inWs = true;
      }
    } else if (inWs) {
      start = i;
      inWs = false;
    }
  }
  if (!inWs && start < n) out.push(raw.slice(start));
  return out.join("");
}

class PlainTextBuilder {
  private readonly parts: string[] = [];
  private needsSpace = false;
  private hasContent = false;

  pushBreak(): void {
    if (this.hasContent) this.needsSpace = true;
  }

  pushText(raw: string): void {
    const n = raw.length;
    if (n === 0) return;
    let tokenStart = -1;
    for (let i = 0; i < n; i++) {
      if (isWhitespaceCode(raw.charCodeAt(i))) {
        if (tokenStart !== -1) {
          if (this.needsSpace) {
            this.parts.push(" ");
            this.needsSpace = false;
          }
          this.parts.push(raw.slice(tokenStart, i));
          this.hasContent = true;
          tokenStart = -1;
        }
        if (this.hasContent) this.needsSpace = true;
      } else if (tokenStart === -1) {
        tokenStart = i;
      }
    }
    if (tokenStart !== -1) {
      if (this.needsSpace) {
        this.parts.push(" ");
        this.needsSpace = false;
      }
      this.parts.push(tokenStart === 0 ? raw : raw.slice(tokenStart));
      this.hasContent = true;
    }
  }

  finish(): string {
    return this.parts.join("");
  }
}

/** Extracts an HTML attribute value from a single bounded tag slice in linear time. */
function readTagAttr(tagBody: string, attrName: string): string | null {
  const lower = tagBody.toLowerCase();
  const target = attrName.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf(target, pos);
    if (idx === -1) return null;
    const prevCode = idx > 0 ? lower.charCodeAt(idx - 1) : 32;
    const afterName = idx + target.length;
    if (!isAsciiWhitespace(prevCode) && prevCode !== 47) {
      pos = afterName;
      continue;
    }
    let eq = afterName;
    while (eq < lower.length && isAsciiWhitespace(lower.charCodeAt(eq))) eq++;
    if (eq >= lower.length || lower.charCodeAt(eq) !== 61) {
      pos = afterName;
      continue;
    }
    let valStart = eq + 1;
    while (valStart < tagBody.length && isAsciiWhitespace(tagBody.charCodeAt(valStart))) valStart++;
    if (valStart >= tagBody.length) return null;
    const quoteCode = tagBody.charCodeAt(valStart);
    if (quoteCode === 34 || quoteCode === 39) {
      const end = tagBody.indexOf(quoteCode === 34 ? '"' : "'", valStart + 1);
      return end === -1 ? null : tagBody.slice(valStart + 1, end);
    }
    let valEnd = valStart;
    while (valEnd < tagBody.length) {
      const c = tagBody.charCodeAt(valEnd);
      if (isAsciiWhitespace(c) || c === 47 || c === 62) break;
      valEnd++;
    }
    return tagBody.slice(valStart, valEnd);
  }
  return null;
}

function findTagClose(html: string, openIdx: number): number {
  let quote = 0;
  for (let i = openIdx + 1; i < html.length; i++) {
    const code = html.charCodeAt(i);
    if (quote !== 0) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === 62) {
      return i;
    }
  }
  return -1;
}

interface ParsedTag {
  readonly name: string;
  readonly isClosing: boolean;
  readonly isSelfClosing: boolean;
  readonly attrSlice: string;
}

function parseTagContent(html: string, innerStart: number, innerEnd: number): ParsedTag | null {
  let start = innerStart;
  while (start < innerEnd && isAsciiWhitespace(html.charCodeAt(start))) start++;
  if (start >= innerEnd) return null;
  const isClosing = html.charCodeAt(start) === 47;
  if (isClosing) {
    start++;
    while (start < innerEnd && isAsciiWhitespace(html.charCodeAt(start))) start++;
  }
  let nameEnd = start;
  let hasUpper = false;
  while (nameEnd < innerEnd) {
    const code = html.charCodeAt(nameEnd);
    if (!isTagNameChar(code)) break;
    if (code >= 65 && code <= 90) hasUpper = true;
    nameEnd++;
  }
  if (nameEnd === start) return null;
  const rawName = html.slice(start, nameEnd);
  const name = hasUpper ? rawName.toLowerCase() : rawName;
  let tailEnd = innerEnd;
  while (tailEnd > nameEnd && isAsciiWhitespace(html.charCodeAt(tailEnd - 1))) tailEnd--;
  const isSelfClosing = !isClosing && tailEnd > nameEnd && html.charCodeAt(tailEnd - 1) === 47;
  const attrSlice = nameEnd < innerEnd ? html.slice(nameEnd, innerEnd) : "";
  return { name, isClosing, isSelfClosing, attrSlice };
}

function resolveSafeHttpUrl(href: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(decodeHtmlEntities(href.trim()), baseUrl);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") return resolved.href;
  } catch {
    // ignore malformed or non-http links
  }
  return null;
}

function normalizeMarkdownOutput(raw: string): string {
  let out = raw;
  if (out.includes("  ") || out.includes("\t")) out = out.replace(/[ \t]{2,}/g, " ");
  if (out.includes(" \n") || out.includes("\t\n")) out = out.replace(/[ \t]+\n/g, "\n");
  if (out.includes("\n\n\n")) out = out.replace(/\n{3,}/g, "\n\n");
  return out.trim();
}

/**
 * Single-pass O(n) linear HTML tokenizer & Markdown extractor.
 * Immune to quadratic backtracking on unclosed tags (e.g. 2 MB of repeated unclosed `<li>`).
 */
function parseHtmlLinear(html: string, finalUrl: string): ExtractedWebArticle {
  let lowerHtml: string | null = null;
  let ogTitle = "";
  let titleBuf = "";
  let h1Title = "";
  let canonicalUrl = finalUrl;

  let inTitle = false;
  let inH1 = false;
  let inPre = false;
  let skipContainerDepth = 0;

  // Separate output buffers so <article>/<main> can be preferred without re-scanning HTML!
  const allOut: string[] = [];
  const articleOut: string[] = [];
  const mainOut: string[] = [];
  const allPlain = new PlainTextBuilder();
  const articlePlain = new PlainTextBuilder();
  const mainPlain = new PlainTextBuilder();
  let articleDepth = 0;
  let mainDepth = 0;

  let activeLinkHref: string | null = null;
  let activeLinkText: string[] = [];

  const emitMarkup = (chunk: string) => {
    if (!chunk) return;
    if (activeLinkHref !== null) {
      activeLinkText.push(chunk);
      return;
    }
    allOut.push(chunk);
    allPlain.pushBreak();
    if (articleDepth > 0) {
      articleOut.push(chunk);
      articlePlain.pushBreak();
    }
    if (mainDepth > 0) {
      mainOut.push(chunk);
      mainPlain.pushBreak();
    }
  };

  const emitText = (mdChunk: string, plainChunk: string) => {
    if (!mdChunk) return;
    if (activeLinkHref !== null) {
      activeLinkText.push(mdChunk);
      return;
    }
    allOut.push(mdChunk);
    allPlain.pushText(plainChunk);
    if (articleDepth > 0) {
      articleOut.push(mdChunk);
      articlePlain.pushText(plainChunk);
    }
    if (mainDepth > 0) {
      mainOut.push(mdChunk);
      mainPlain.pushText(plainChunk);
    }
  };

  const flushLink = () => {
    if (activeLinkHref === null) return;
    const href = activeLinkHref;
    const label = collapseInlineWhitespace(activeLinkText.join("")).trim();
    activeLinkHref = null;
    activeLinkText = [];
    if (!label) return;
    const resolved = resolveSafeHttpUrl(href, canonicalUrl);
    emitText(resolved ? `[${label}](${resolved})` : label, label);
  };

  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    const textEnd = lt === -1 ? len : lt;

    if (textEnd > i) {
      const rawText = html.slice(i, textEnd);
      if (inTitle) {
        if (titleBuf.length < 400) titleBuf += decodeHtmlEntities(rawText);
      } else if (skipContainerDepth === 0) {
        const decoded = decodeHtmlEntities(rawText);
        if (inH1 && h1Title.length < 400) h1Title += decoded;
        const mdText = inPre ? decoded : collapseInlineWhitespace(decoded);
        emitText(mdText, decoded);
      }
    }

    if (lt === -1) break;

    // HTML comment <!-- ... -->
    if (html.charCodeAt(lt + 1) === 33 && html.startsWith("<!--", lt)) {
      const commentEnd = html.indexOf("-->", lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    // Doctype / CDATA / processing instruction
    const afterLt = html.charCodeAt(lt + 1);
    if (afterLt === 33 || afterLt === 63) {
      const gt = html.indexOf(">", lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    const gt = findTagClose(html, lt);
    if (gt === -1) {
      // Unterminated '<' at EOF — stop cleanly in O(1)
      break;
    }
    const tag = parseTagContent(html, lt + 1, gt);
    i = gt + 1;
    if (!tag) continue;

    // Raw text noise blocks (<script>, <style>, <noscript>, <template>): jump linearly to closing tag
    if (!tag.isClosing && !tag.isSelfClosing && RAW_SKIP_TAGS.has(tag.name)) {
      if (lowerHtml === null) lowerHtml = html.toLowerCase();
      const closeNeedle = `</${tag.name}`;
      const closeIdx = lowerHtml.indexOf(closeNeedle, i);
      if (closeIdx === -1) {
        i = len;
      } else {
        const closeGt = html.indexOf(">", closeIdx + closeNeedle.length);
        i = closeGt === -1 ? len : closeGt + 1;
      }
      continue;
    }

    // Head metadata tags
    if (!tag.isClosing && tag.name === "meta" && !ogTitle) {
      const prop = readTagAttr(tag.attrSlice, "property")?.trim().toLowerCase();
      if (prop === "og:title") {
        const content = readTagAttr(tag.attrSlice, "content");
        if (content) ogTitle = collapseInlineWhitespace(decodeHtmlEntities(content)).trim().slice(0, 300);
      }
      continue;
    }
    if (!tag.isClosing && tag.name === "link" && canonicalUrl === finalUrl) {
      const rel = readTagAttr(tag.attrSlice, "rel")?.toLowerCase() ?? "";
      if (/\bcanonical\b/.test(rel)) {
        const href = readTagAttr(tag.attrSlice, "href");
        if (href) {
          const safe = resolveSafeHttpUrl(href, finalUrl);
          if (safe) canonicalUrl = safe;
        }
      }
      continue;
    }
    if (tag.name === "title") {
      inTitle = !tag.isClosing && !tag.isSelfClosing;
      continue;
    }

    // Container noise blocks (<nav>, <header>, <footer>, <aside>, <svg>, <iframe>)
    if (CONTAINER_SKIP_TAGS.has(tag.name)) {
      if (!tag.isClosing && !tag.isSelfClosing) skipContainerDepth += 1;
      else if (tag.isClosing && skipContainerDepth > 0) skipContainerDepth -= 1;
      continue;
    }
    if (skipContainerDepth > 0) continue;

    // Primary semantic regions
    if (tag.name === "article") {
      if (!tag.isClosing && !tag.isSelfClosing) articleDepth += 1;
      else if (tag.isClosing && articleDepth > 0) articleDepth -= 1;
    } else if (tag.name === "main") {
      if (!tag.isClosing && !tag.isSelfClosing) mainDepth += 1;
      else if (tag.isClosing && mainDepth > 0) mainDepth -= 1;
    }

    // Inline / structural Markdown emission
    if (tag.name === "pre") {
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        inPre = true;
        emitMarkup("\n\n```\n");
      } else if (tag.isClosing && inPre) {
        inPre = false;
        emitMarkup("\n```\n\n");
      }
      continue;
    }

    if (tag.name in HEADING_LEVELS) {
      const lvl = HEADING_LEVELS[tag.name];
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        if (lvl === 1) inH1 = true;
        emitMarkup(`\n\n${"#".repeat(lvl)} `);
      } else if (tag.isClosing) {
        flushLink();
        if (lvl === 1) inH1 = false;
        emitMarkup("\n\n");
      }
      continue;
    }

    if (tag.name === "a") {
      if (!tag.isClosing && !tag.isSelfClosing) {
        flushLink();
        const href = readTagAttr(tag.attrSlice, "href");
        if (href) {
          activeLinkHref = href;
          activeLinkText = [];
        }
      } else if (tag.isClosing) {
        flushLink();
      }
      continue;
    }

    if (tag.name === "li") {
      if (!tag.isClosing) {
        flushLink();
        emitMarkup("\n- ");
      } else {
        flushLink();
        emitMarkup("\n");
      }
      continue;
    }

    if (tag.name === "blockquote") {
      flushLink();
      emitMarkup(tag.isClosing ? "\n\n" : "\n\n> ");
      continue;
    }

    if (tag.name === "br") {
      emitMarkup("\n");
      continue;
    }

    if (BLOCK_BREAK_TAGS.has(tag.name)) {
      if (tag.isClosing) {
        flushLink();
        emitMarkup("\n\n");
      }
    }
  }

  flushLink();

  const articleMd = articleOut.length > 0 ? normalizeMarkdownOutput(articleOut.join("")) : "";
  let markdown: string;
  let textContent: string;
  if (articleMd.length >= 60) {
    markdown = articleMd;
    textContent = articlePlain.finish();
  } else {
    const mainMd = mainOut.length > 0 ? normalizeMarkdownOutput(mainOut.join("")) : "";
    if (mainMd.length >= 60) {
      markdown = mainMd;
      textContent = mainPlain.finish();
    } else {
      markdown = normalizeMarkdownOutput(allOut.join(""));
      textContent = allPlain.finish();
    }
  }

  const fallbackHost = (() => {
    try {
      return new URL(finalUrl).hostname;
    } catch {
      return "Untitled Web Page";
    }
  })();
  const title = (
    ogTitle ||
    collapseInlineWhitespace(titleBuf).trim() ||
    collapseInlineWhitespace(h1Title).trim() ||
    fallbackHost
  ).slice(0, 300);

  return {
    title,
    canonicalUrl,
    markdown,
    textContent,
    excerpt: textContent.slice(0, 300),
  };
}

/**
 * Extracts clean title, canonical URL, Markdown, plain text, and excerpt from HTML or plain/Markdown text.
 */
export function extractReadableContent(params: {
  rawBody: string;
  contentType: string;
  finalUrl: string;
}): ExtractedWebArticle {
  const isPlainOrMd = params.contentType === "text/plain" || params.contentType === "text/markdown";
  if (isPlainOrMd) {
    const cleaned = params.rawBody.replace(/\r\n/g, "\n").trim();
    const firstLine = cleaned.split("\n").find((l) => l.trim().length > 0)?.replace(/^#+\s*/, "").trim();
    let fallbackHost = "Untitled";
    try {
      fallbackHost = new URL(params.finalUrl).hostname;
    } catch {
      // keep default
    }
    const title = (firstLine || fallbackHost).slice(0, 300);
    const textContent = cleaned.replace(/\s+/g, " ").trim();
    return {
      title,
      canonicalUrl: params.finalUrl,
      markdown: cleaned,
      textContent,
      excerpt: textContent.slice(0, 300),
    };
  }

  return parseHtmlLinear(params.rawBody, params.finalUrl);
}
