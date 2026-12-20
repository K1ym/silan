export type EncodingViewKind = "raw" | "normalized" | "percent_decoded" | "base64_decoded" | "hex_decoded";

export interface EncodingView { readonly kind: EncodingViewKind; readonly text: string; readonly sourceToken?: string }

const ZERO_WIDTH_RX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const B64_RX = /[A-Za-z0-9+/_-]{16,4096}={0,2}/g;
const HEX_RX = /(?<![0-9a-fA-F])[0-9a-fA-F]{32,4096}(?![0-9a-fA-F])/g;
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLACEHOLDER_RX = /(?:EXAMPLE|REDACTED|DUMMY|PLACEHOLDER|CHANGEME|YOUR_?KEY|TEST_?SECRET|([A-Za-z0-9])\1{5,})/i;
const MAX_CANDIDATES = 128;
const MAX_DECODED_BYTES = 262_144;

export function stripZeroWidthAndNormalize(text: string): string {
  return text.replace(ZERO_WIDTH_RX, "").normalize("NFKC");
}

function safePercentDecodePass(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try { return decodeURIComponent(seq); } catch { return seq; }
  });
}

function isPrintableUtf8(decoded: string): boolean {
  if (decoded.length < 8 || decoded.includes("\uFFFD")) return false;
  let printable = 0;
  for (let i = 0; i < decoded.length; i++) {
    const c = decoded.charCodeAt(i);
    if ((c >= 0x20 && c <= 0x7e) || c === 9 || c === 10 || c === 13 || c >= 0xa0) printable += 1;
  }
  return printable / decoded.length >= 0.85;
}

export function buildEncodingViews(rawText: string): EncodingView[] {
  if (!rawText) return [];
  const views: EncodingView[] = [{ kind: "raw", text: rawText }];
  const seen = new Set<string>([rawText]);
  const pushUnique = (kind: EncodingViewKind, text: string, sourceToken?: string) => {
    if (text && !seen.has(text)) { seen.add(text); views.push({ kind, text, sourceToken }); }
  };

  pushUnique("normalized", stripZeroWidthAndNormalize(rawText));
  let pct = rawText;
  for (let pass = 0; pass < 2 && pct.includes("%"); pass++) {
    const next = safePercentDecodePass(pct);
    if (next === pct) break;
    pct = next;
  }
  pushUnique("percent_decoded", pct);
  const normPct = stripZeroWidthAndNormalize(pct);
  pushUnique("normalized", normPct);
  const seenB64 = new Set<string>(), seenHex = new Set<string>();
  let b64Count = 0, hexCount = 0, decodedBytes = 0;
  for (const src of normPct === rawText ? [rawText] : [rawText, normPct]) {
    for (const m of src.matchAll(B64_RX)) {
      if (b64Count >= MAX_CANDIDATES || decodedBytes >= MAX_DECODED_BYTES) break;
      const tok = m[0];
      if (tok.length % 4 === 1 || seenB64.has(tok)) continue;
      seenB64.add(tok);
      const std = tok.replace(/-/g, "+").replace(/_/g, "/");
      const padded = std.length % 4 === 0 ? std : std + "=".repeat(4 - (std.length % 4));
      const decoded = Buffer.from(padded, "base64").toString("utf8");
      if (isPrintableUtf8(decoded)) { b64Count += 1; decodedBytes += decoded.length; pushUnique("base64_decoded", decoded, tok); }
    }
    for (const m of src.matchAll(HEX_RX)) {
      if (hexCount >= MAX_CANDIDATES || decodedBytes >= MAX_DECODED_BYTES) break;
      const tok = m[0];
      if (tok.length % 2 !== 0 || seenHex.has(tok)) continue;
      seenHex.add(tok);
      const decoded = Buffer.from(tok, "hex").toString("utf8");
      if (isPrintableUtf8(decoded)) { hexCount += 1; decodedBytes += decoded.length; pushUnique("hex_decoded", decoded, tok); }
    }
  }
  return views;
}

export function computeShannonEntropy(s: string): number {
  if (!s) return 0;
  const freq = new Map<string, number>();
  for (let i = 0; i < s.length; i++) freq.set(s[i], (freq.get(s[i]) ?? 0) + 1);
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / s.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Structural allowlist strictly restricted to generic entropy rules (NEVER prefixed rules like AWS AKIA). */
export function isGenericAllowlistedToken(token: string, contextWindow: string): boolean {
  if (UUID_RX.test(token) || PLACEHOLDER_RX.test(token)) return true;
  return /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(token) && /\b(?:commit|sha|sha256|sha1|digest|hash|etag)\b/i.test(contextWindow);
}
