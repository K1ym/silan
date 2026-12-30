import crypto from "node:crypto";
import AhoCorasick from "modern-ahocorasick";

interface RedactionPattern {
  name: string;
  lengthHint: number;
  literal?: string;
  regex?: RegExp;
  literalAnchor?: string;
  percentUpper?: string;
  doubleEncoded?: boolean;
}

function isStrictPatternPrefix(tail: string, p: RedactionPattern): boolean {
  if (tail.length === 0 || tail.length >= p.lengthHint) return false;
  if (p.literal !== undefined) return p.literal.startsWith(tail);
  const enc = p.percentUpper;
  if (enc === undefined) return false;
  let i = 0;
  while (i < tail.length) {
    if (
      p.doubleEncoded &&
      enc.slice(i, i + 3) === "%25" &&
      i + 4 < enc.length &&
      /^[0-9A-F]{2}$/.test(enc.slice(i + 3, i + 5))
    ) {
      if (tail[i] !== "%") return false;
      if (i + 1 < tail.length && tail[i + 1] !== "2") return false;
      if (i + 2 < tail.length && tail[i + 2] !== "5") return false;
      if (i + 3 < tail.length && tail[i + 3].toUpperCase() !== enc[i + 3]) return false;
      if (i + 4 < tail.length && tail[i + 4].toUpperCase() !== enc[i + 4]) return false;
      i += 5;
    } else if (enc[i] === "%" && i + 2 < enc.length && /^[0-9A-F]{2}$/.test(enc.slice(i + 1, i + 3))) {
      if (tail[i] !== "%") return false;
      if (i + 1 < tail.length && tail[i + 1].toUpperCase() !== enc[i + 1]) return false;
      if (i + 2 < tail.length && tail[i + 2].toUpperCase() !== enc[i + 2]) return false;
      i += 3;
    } else {
      if (tail[i] !== enc[i]) return false;
      i += 1;
    }
  }
  return true;
}

interface StoredRedactionEntry {
  id: string;
  name: string;
  value: string;
}

const MIN_SECRET_LENGTH = 4;
const HAS_PERCENT_HEX_ESCAPE_RX = /%[0-9A-Fa-f]{2}/;

function deriveEntryId(name: string, value: string, explicitId?: string): string {
  if (explicitId) return explicitId;
  const hash = crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
  return `${name}#${hash}`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Builds a regex that matches literal characters case-sensitively while matching %XX hex escapes case-insensitively.
 */
function buildCaseInsensitivePercentRegex(
  encoded: string,
  doubleEncoded = false,
): { regex: RegExp; literalAnchor: string } {
  let pattern = "";
  let currentLit = "";
  let bestAnchor = "";
  const flushLit = () => {
    if (currentLit.length > bestAnchor.length) bestAnchor = currentLit;
    currentLit = "";
  };
  const hexPat = (h: string) => (/[A-Fa-f]/.test(h) ? `[${h.toUpperCase()}${h.toLowerCase()}]` : h);
  for (let i = 0; i < encoded.length; i++) {
    if (
      doubleEncoded &&
      encoded.slice(i, i + 3) === "%25" &&
      i + 4 < encoded.length &&
      /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 3, i + 5))
    ) {
      flushLit();
      pattern += `%25${hexPat(encoded[i + 3])}${hexPat(encoded[i + 4])}`;
      i += 4;
    } else if (encoded[i] === "%" && i + 2 < encoded.length && /^[0-9A-Fa-f]{2}$/.test(encoded.slice(i + 1, i + 3))) {
      flushLit();
      pattern += `%${hexPat(encoded[i + 1])}${hexPat(encoded[i + 2])}`;
      i += 2;
    } else {
      currentLit += encoded[i];
      pattern += escapeRegex(encoded[i]);
    }
  }
  flushLit();
  return { regex: new RegExp(pattern, "g"), literalAnchor: bestAnchor.length >= 2 ? bestAnchor : "" };
}

function collectBase64Variants(secretBytes: Buffer): string[] {
  const out = new Set<string>();
  const addB64 = (buf: Buffer) => {
    const std = buf.toString("base64");
    const noPad = std.replace(/=+$/, "");
    const url = buf.toString("base64url");
    if (std.length >= MIN_SECRET_LENGTH) out.add(std);
    if (noPad.length >= MIN_SECRET_LENGTH) out.add(noPad);
    if (url.length >= MIN_SECRET_LENGTH) out.add(url);
  };

  // Exact Base64, unpadded Base64, Base64URL
  addB64(secretBytes);

  // Shifted Base64 alignment protection (catches base64("prefix:" + secret) for secrets >= 12 bytes)
  if (secretBytes.byteLength >= 12) {
    const len0 = secretBytes.byteLength - (secretBytes.byteLength % 3);
    if (len0 >= 9) addB64(secretBytes.subarray(0, len0));

    const rem1 = secretBytes.byteLength - 2;
    const len1 = rem1 - (rem1 % 3);
    if (len1 >= 9) addB64(secretBytes.subarray(2, 2 + len1));

    const rem2 = secretBytes.byteLength - 1;
    const len2 = rem2 - (rem2 % 3);
    if (len2 >= 9) addB64(secretBytes.subarray(1, 1 + len2));
  }
  return [...out];
}

function compilePatternsForSecret(name: string, value: string): RedactionPattern[] {
  if (value.length < MIN_SECRET_LENGTH) return [];
  const patterns: RedactionPattern[] = [];
  const seenKeys = new Set<string>();

  const addLiteral = (lit: string) => {
    if (lit.length < MIN_SECRET_LENGTH) return;
    const key = `L:${lit}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    patterns.push({ name, lengthHint: lit.length, literal: lit });
  };

  const addPercentEncoded = (enc: string, doubleEncoded = false) => {
    if (enc.length < MIN_SECRET_LENGTH || !enc.includes("%")) return;
    let upper = enc.replace(/%[0-9a-fA-F]{2}/g, (m) => m.toUpperCase());
    if (doubleEncoded) upper = upper.replace(/%25[0-9a-fA-F]{2}/g, (m) => m.toUpperCase());
    const key = `${doubleEncoded ? "D" : "P"}:${upper}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const built = buildCaseInsensitivePercentRegex(enc, doubleEncoded);
    patterns.push({
      name,
      lengthHint: enc.length,
      regex: built.regex,
      ...(built.literalAnchor ? { literalAnchor: built.literalAnchor } : {}),
      percentUpper: upper,
      ...(doubleEncoded ? { doubleEncoded: true } : {}),
    });
  };

  // 1. Raw secret
  addLiteral(value);

  // 2. JSON-escaped representation (e.g. quotes, backslashes, newlines inside JSON logs)
  const jsonEscaped = JSON.stringify(value).slice(1, -1);
  if (jsonEscaped !== value) addLiteral(jsonEscaped);

  // 3. URL-encoded variants (standard, RFC-3986, form '+' spaces, double-encoded)
  const url1 = encodeURIComponent(value);
  const urlRfc = rfc3986Encode(value);
  const urlForm = url1.replace(/%20/g, "+");
  const urlDouble = encodeURIComponent(url1);
  addPercentEncoded(url1);
  addPercentEncoded(urlRfc);
  addPercentEncoded(urlForm);
  if (urlForm !== value && !urlForm.includes("%")) addLiteral(urlForm);
  addPercentEncoded(urlDouble, true);

  // 4. Base64 / Base64URL / shifted Base64 variants
  const bytes = Buffer.from(value, "utf8");
  for (const b64 of collectBase64Variants(bytes)) {
    addLiteral(b64);
    if (b64.includes("+") || b64.includes("/") || b64.includes("=")) {
      addPercentEncoded(encodeURIComponent(b64));
    }
  }

  return patterns;
}

/**
 * Masks active credential plaintexts and their URL-encoded / Base64 / JSON-escaped variants
 * with `[REDACTED:<name>]`. Entries are keyed by unique id/value so same-named secrets
 * across different spaces never overwrite each other.
 */
export class OutputRedactor {
  private readonly secrets = new Map<string, StoredRedactionEntry>();
  private compiled: RedactionPattern[] = [];
  private byFirstChar = new Map<string, RedactionPattern[]>();
  private literalAutomaton: AhoCorasick<{ name: string }> | null = null;
  private regexPatterns: Array<{ name: string; regex: RegExp; literalAnchor: string }> = [];

  clone(): OutputRedactor {
    const copy = new OutputRedactor();
    copy.replaceAll([...this.secrets.values()]);
    return copy;
  }

  register(name: string, value: string, id?: string): void {
    if (!name || value.length < MIN_SECRET_LENGTH) return;
    const key = deriveEntryId(name, value, id);
    this.secrets.set(key, { id: key, name, value });
    this.rebuild();
  }

  unregister(idOrName: string): void {
    let changed = false;
    if (this.secrets.delete(idOrName)) {
      changed = true;
    } else {
      for (const [k, entry] of this.secrets.entries()) {
        if (entry.name === idOrName) {
          this.secrets.delete(k);
          changed = true;
        }
      }
    }
    if (changed) this.rebuild();
  }

  replaceAll(entries: ReadonlyArray<{ id?: string; name: string; value: string }>): void {
    this.secrets.clear();
    for (const e of entries) {
      if (e.name && e.value.length >= MIN_SECRET_LENGTH) {
        const key = deriveEntryId(e.name, e.value, e.id);
        this.secrets.set(key, { id: key, name: e.name, value: e.value });
      }
    }
    this.rebuild();
  }

  clear(): void {
    this.secrets.clear();
    this.compiled = [];
    this.byFirstChar.clear();
    this.literalAutomaton = null;
    this.regexPatterns = [];
  }

  size(): number {
    return this.secrets.size;
  }

  maxPatternLength(): number {
    return this.compiled.length > 0 ? this.compiled[0].lengthHint : 0;
  }

  private rebuild(): void {
    const all: RedactionPattern[] = [];
    for (const entry of this.secrets.values()) {
      all.push(...compilePatternsForSecret(entry.name, entry.value));
    }
    // Longest patterns first so full secrets match before shorter substrings or shifted sub-blocks.
    all.sort((a, b) => b.lengthHint - a.lengthHint);
    this.compiled = all;

    const litInputs: Array<{ pattern: string; data: { name: string } }> = [];
    const seenLit = new Set<string>();
    const regexes: Array<{ name: string; regex: RegExp; literalAnchor: string }> = [];
    const byFirst = new Map<string, RedactionPattern[]>();
    for (const p of all) {
      const firstChar = p.literal !== undefined ? p.literal[0] : p.percentUpper?.[0];
      if (firstChar !== undefined) {
        let bucket = byFirst.get(firstChar);
        if (!bucket) {
          bucket = [];
          byFirst.set(firstChar, bucket);
        }
        bucket.push(p);
      }
      if (p.literal !== undefined) {
        if (!seenLit.has(p.literal)) {
          seenLit.add(p.literal);
          litInputs.push({ pattern: p.literal, data: { name: p.name } });
        }
      } else if (p.regex) {
        regexes.push({ name: p.name, regex: p.regex, literalAnchor: p.literalAnchor ?? "" });
      }
    }
    this.byFirstChar = byFirst;
    this.literalAutomaton = litInputs.length > 0 ? new AhoCorasick<{ name: string }>(litInputs) : null;
    this.regexPatterns = regexes;
  }

  private collectMergedSpans(text: string): Array<{ start: number; end: number; name: string }> {
    const spans: Array<{ start: number; end: number; name: string }> = [];

    if (this.literalAutomaton) {
      for (const m of this.literalAutomaton.search(text)) {
        spans.push({ start: m.start, end: m.end, name: m.data?.name ?? "secret" });
      }
    }
    if (this.regexPatterns.length > 0 && text.includes("%") && HAS_PERCENT_HEX_ESCAPE_RX.test(text)) {
      for (const rp of this.regexPatterns) {
        if (rp.literalAnchor && !text.includes(rp.literalAnchor)) continue;
        rp.regex.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = rp.regex.exec(text)) !== null) {
          spans.push({ start: m.index, end: m.index + m[0].length, name: rp.name });
        }
      }
    }
    if (spans.length === 0) return [];

    // Deterministic leftmost-longest non-overlapping span merge
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: Array<{ start: number; end: number; name: string }> = [];
    for (const s of spans) {
      const prev = merged[merged.length - 1];
      if (prev && s.start < prev.end) {
        if (s.end > prev.end) merged[merged.length - 1] = { ...prev, end: s.end };
        continue;
      }
      merged.push(s);
    }
    return merged;
  }

  redactText(text: string, opts?: { anonymous?: boolean }): string {
    if (!text || this.compiled.length === 0) return text;
    const merged = this.collectMergedSpans(text);
    if (merged.length === 0) return text;

    let out = "";
    let cursor = 0;
    for (const s of merged) {
      if (s.start > cursor) out += text.slice(cursor, s.start);
      out += opts?.anonymous ? "[REDACTED]" : `[REDACTED:${s.name}]`;
      cursor = s.end;
    }
    if (cursor < text.length) out += text.slice(cursor);
    return out;
  }

  /**
   * Prefix-sensitive streaming-safe redaction:
   * - Holds back ONLY the longest trailing suffix that strictly matches a prefix of any compiled
   *   literal or case-insensitive `%XX` encoded secret variant (so normal non-secret prose emits
   *   immediately with 0-character lag).
   * - If any merged match straddles `safeEnd`, pulls the cut backward to that span's `start` so
   *   overlapping literal / `%XX` / Base64 secrets merge identically to batch `redactText()`.
   */
  redactSafeStreamingPrefix(buf: string, opts?: { anonymous?: boolean }): { emitted: string; remainder: string } {
    const maxLen = this.maxPatternLength();
    if (!buf || maxLen === 0) return { emitted: buf, remainder: "" };

    const minPrefixIdx = Math.max(0, buf.length - (maxLen - 1));
    let safeEnd = buf.length;
    for (let k = minPrefixIdx; k < buf.length; k++) {
      const bucket = this.byFirstChar.get(buf[k]);
      if (!bucket) continue;
      const tail = buf.slice(k);
      if (bucket.some((p) => isStrictPatternPrefix(tail, p))) {
        safeEnd = k;
        break;
      }
    }

    if (safeEnd === 0) return { emitted: "", remainder: buf };

    const merged = this.collectMergedSpans(buf);
    let cut = safeEnd;
    for (const s of merged) {
      if (s.start < cut && s.end > cut) {
        cut = s.start;
        break;
      }
    }
    if (cut === 0) return { emitted: "", remainder: buf };

    let emitted = "";
    let cursor = 0;
    for (const s of merged) {
      if (s.end > cut) break;
      if (s.start > cursor) emitted += buf.slice(cursor, s.start);
      emitted += opts?.anonymous ? "[REDACTED]" : `[REDACTED:${s.name}]`;
      cursor = s.end;
    }
    if (cursor < cut) emitted += buf.slice(cursor, cut);
    return { emitted, remainder: buf.slice(cut) };
  }

  redactUnknown<T>(input: T, seen = new WeakSet<object>()): T {
    if (typeof input === "string") {
      return this.redactText(input) as unknown as T;
    }
    if (input === null || typeof input !== "object") {
      return input;
    }
    if (input instanceof Error) {
      const cloned = new Error(this.redactText(input.message));
      cloned.name = input.name;
      if (input.stack) cloned.stack = this.redactText(input.stack);
      return cloned as unknown as T;
    }
    if (seen.has(input as object)) {
      return "[Circular]" as unknown as T;
    }
    seen.add(input as object);
    if (Array.isArray(input)) {
      return input.map((item) => this.redactUnknown(item, seen)) as unknown as T;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[this.redactText(k)] = this.redactUnknown(v, seen);
    }
    return out as T;
  }
}
