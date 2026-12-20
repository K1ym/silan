export type SecretFindingKind =
  | "github_pat_classic"
  | "github_pat_fine_grained"
  | "openai_api_key"
  | "anthropic_api_key"
  | "aws_access_key_id"
  | "google_api_key"
  | "slack_token"
  | "stripe_live_key"
  | "pem_private_key"
  | "credentialed_url"
  | "known_vault_secret";

export interface SecretScanFinding {
  kind: SecretFindingKind;
  start: number;
  end: number;
  /** Safe masked preview that never exposes the secret body. */
  maskedPreview: string;
  secretName?: string;
}

export interface SecretScanResult {
  clean: boolean;
  findings: SecretScanFinding[];
}

interface DetectorRule {
  kind: Exclude<SecretFindingKind, "known_vault_secret">;
  pattern: RegExp;
  preview: (match: string) => string;
}

function maskPrefix(match: string, keepPrefixLen: number): string {
  const prefix = match.slice(0, Math.min(keepPrefixLen, match.length));
  return `${prefix}***`;
}

const DETECTOR_RULES: readonly DetectorRule[] = [
  {
    kind: "pem_private_key",
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
    preview: (m) => m,
  },
  {
    kind: "github_pat_fine_grained",
    pattern: /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{20,255}(?![A-Za-z0-9_])/g,
    preview: (m) => maskPrefix(m, 11),
  },
  {
    kind: "github_pat_classic",
    pattern: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,255}(?![A-Za-z0-9_])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "anthropic_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-(?:api\d+-|admin\d+-)?[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 7),
  },
  {
    kind: "openai_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj|svcacct|None)-[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 8),
  },
  {
    kind: "openai_api_key",
    pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{32,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 3),
  },
  {
    kind: "aws_access_key_id",
    pattern: /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "google_api_key",
    pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 4),
  },
  {
    kind: "slack_token",
    pattern: /(?<![A-Za-z0-9_-])xox[baprs]-[0-9A-Za-z-]{10,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 5),
  },
  {
    kind: "stripe_live_key",
    pattern: /(?<![A-Za-z0-9_-])(?:sk|rk)_live_[0-9A-Za-z]{20,255}(?![A-Za-z0-9_-])/g,
    preview: (m) => maskPrefix(m, 8),
  },
  {
    kind: "credentialed_url",
    pattern:
      /\b(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|ssh):\/\/[^\/\s:@]{1,128}:[^\/\s@]{1,256}@[^\s\/]{1,256}/g,
    preview: (m) => {
      const schemeEnd = m.indexOf("://");
      return `${m.slice(0, schemeEnd + 3)}***:***@***`;
    },
  },
];

/**
 * Deterministic high-confidence pre-send secret detector.
 * Zero network calls, bounded regexes (ReDoS-safe), never echoes full plaintext secrets.
 */
export class PreSendSecretScanner {
  private readonly knownSecrets: Array<{ name: string; value: string }> = [];

  setKnownSecrets(entries: ReadonlyArray<{ name: string; value: string }>): void {
    this.knownSecrets.length = 0;
    for (const e of entries) {
      if (e.name && e.value.length >= 4) {
        this.knownSecrets.push({ name: e.name, value: e.value });
      }
    }
  }

  scan(text: string): SecretScanResult {
    if (!text) return { clean: true, findings: [] };
    const findings: SecretScanFinding[] = [];
    const seenSpans = new Set<string>();

    for (const rule of DETECTOR_RULES) {
      rule.pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.pattern.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        const spanKey = `${start}:${end}`;
        if (seenSpans.has(spanKey)) continue;
        seenSpans.add(spanKey);
        findings.push({
          kind: rule.kind,
          start,
          end,
          maskedPreview: rule.preview(match[0]),
        });
      }
    }

    for (const secret of this.knownSecrets) {
      let searchFrom = 0;
      while (searchFrom < text.length) {
        const idx = text.indexOf(secret.value, searchFrom);
        if (idx === -1) break;
        const end = idx + secret.value.length;
        const spanKey = `${idx}:${end}`;
        if (!seenSpans.has(spanKey)) {
          seenSpans.add(spanKey);
          findings.push({
            kind: "known_vault_secret",
            start: idx,
            end,
            maskedPreview: `[VAULT:${secret.name}]`,
            secretName: secret.name,
          });
        }
        searchFrom = end;
      }
    }

    findings.sort((a, b) => a.start - b.start || a.end - b.end);
    return { clean: findings.length === 0, findings };
  }
}

const SHARED_PATTERN_ONLY_SCANNER = new PreSendSecretScanner();

/** Returns a shared pattern-only scanner (zero vault secret values) for non-unrestricted callers and error scrubbing. */
export function getPatternOnlySecretScanner(): PreSendSecretScanner {
  return SHARED_PATTERN_ONLY_SCANNER;
}

/**
 * Replaces every detected secret span in `text` with `[REDACTED:<kind>]` (or `[REDACTED:<secretName>]`
 * when `preferSecretName` is true), merging overlapping spans before right-to-left substitution.
 */
export function scrubSecretPatterns(
  text: string,
  scanner: PreSendSecretScanner = SHARED_PATTERN_ONLY_SCANNER,
  opts?: { preferSecretName?: boolean },
): string {
  if (!text) return text;
  const scan = scanner.scan(text);
  const allFindings: Array<{ start: number; end: number; label: string }> = scan.findings.map((f) => ({
    start: f.start,
    end: f.end,
    label: opts?.preferSecretName && f.secretName ? f.secretName : f.kind,
  }));
  if (text.length > STREAM_DETECTOR_MAX_HOLDBACK) {
    const overlongRx = /(?<![A-Za-z0-9_-])sk-ant-(?:api|admin)\d+[A-Za-z0-9_-]*/g;
    let m: RegExpExecArray | null;
    while ((m = overlongRx.exec(text)) !== null) {
      if (m[0].length > STREAM_DETECTOR_MAX_HOLDBACK) {
        allFindings.push({ start: m.index, end: m.index + m[0].length, label: "secret_candidate" });
      }
    }
  }
  if (allFindings.length === 0) return text;
  allFindings.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number; label: string }> = [];
  for (const f of allFindings) {
    const prev = merged[merged.length - 1];
    if (prev && f.start < prev.end) {
      if (f.end > prev.end) {
        merged[merged.length - 1] = { ...prev, end: f.end };
      }
      continue;
    }
    merged.push(f);
  }
  let out = text;
  for (let i = merged.length - 1; i >= 0; i--) {
    const f = merged[i];
    out = `${out.slice(0, f.start)}[REDACTED:${f.label}]${out.slice(f.end)}`;
  }
  return out;
}

/** Maximum streaming holdback for an unfinished unregistered secret candidate before failing closed. */
export const STREAM_DETECTOR_MAX_HOLDBACK = 4096;

const PEM_HEADERS = [
  "-----BEGIN PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----BEGIN EC PRIVATE KEY-----",
  "-----BEGIN DSA PRIVATE KEY-----",
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "-----BEGIN PGP PRIVATE KEY-----",
  "-----BEGIN ENCRYPTED PRIVATE KEY-----",
];
const URL_SCHEMES = [
  "https://", "http://", "ftp://", "postgresql://", "postgres://",
  "mysql://", "mongodb+srv://", "mongodb://", "rediss://", "redis://",
  "amqps://", "amqp://", "ssh://",
];
const TOKEN_PREFIX_RXS: readonly { prefix: string; bodyRx: RegExp; prevBlockedRx: RegExp; unbounded?: boolean }[] = [
  { prefix: "github_pat_", bodyRx: /^[A-Za-z0-9_]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "ghp_", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "gho_", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "ghu_", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "ghs_", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "ghr_", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_]/ },
  { prefix: "sk-ant-", bodyRx: /^(?:(?:api|admin)\d*(?:-[A-Za-z0-9_-]{0,255})?|[A-Za-z0-9_-]{0,255})$/, prevBlockedRx: /[A-Za-z0-9_-]/, unbounded: true },
  { prefix: "sk-proj-", bodyRx: /^[A-Za-z0-9_-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "sk-svcacct-", bodyRx: /^[A-Za-z0-9_-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "sk-None-", bodyRx: /^[A-Za-z0-9_-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "sk-", bodyRx: /^[A-Za-z0-9]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "AKIA", bodyRx: /^[0-9A-Z]{0,16}$/, prevBlockedRx: /[A-Z0-9]/ },
  { prefix: "ASIA", bodyRx: /^[0-9A-Z]{0,16}$/, prevBlockedRx: /[A-Z0-9]/ },
  { prefix: "AIza", bodyRx: /^[0-9A-Za-z_-]{0,35}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "xoxb-", bodyRx: /^[0-9A-Za-z-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "xoxa-", bodyRx: /^[0-9A-Za-z-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "xoxp-", bodyRx: /^[0-9A-Za-z-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "xoxr-", bodyRx: /^[0-9A-Za-z-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "xoxs-", bodyRx: /^[0-9A-Za-z-]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "sk_live_", bodyRx: /^[0-9A-Za-z]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
  { prefix: "rk_live_", bodyRx: /^[0-9A-Za-z]{0,255}$/, prevBlockedRx: /[A-Za-z0-9_-]/ },
];
const UNREG_FIRST_CHARS = new Set(["-", "g", "s", "A", "x", "r", "h", "f", "p", "m", "a"]);

function isCredentialedUrlCandidate(tail: string, prevChar: string): boolean {
  if (prevChar && /[A-Za-z0-9_]/.test(prevChar)) return false;
  if (tail.length > 660 || /\s/.test(tail)) return false;
  for (const sch of URL_SCHEMES) {
    if (tail.length < sch.length) {
      if (sch.startsWith(tail)) return true;
      continue;
    }
    if (!tail.startsWith(sch)) continue;
    const rest = tail.slice(sch.length);
    const slashIdx = rest.indexOf("/");
    const atIdx = rest.indexOf("@");
    if (slashIdx !== -1 && (atIdx === -1 || slashIdx < atIdx)) return false;
    const colonIdx = rest.indexOf(":");
    if (atIdx !== -1) {
      if (colonIdx === -1 || colonIdx === 0 || colonIdx > 128 || colonIdx > atIdx) return false;
      const passLen = atIdx - colonIdx - 1;
      const host = rest.slice(atIdx + 1);
      return passLen >= 1 && passLen <= 256 && !host.includes("/") && host.length <= 256;
    }
    if (colonIdx !== -1) return colonIdx >= 1 && colonIdx <= 128 && rest.length - colonIdx - 1 <= 256;
    return rest.length <= 128;
  }
  return false;
}

function isUnregisteredCandidateTail(tail: string, prevChar: string): boolean {
  if (tail[0] === "-") return tail.length < 40 && PEM_HEADERS.some((h) => tail.length < h.length && h.startsWith(tail));
  if (isCredentialedUrlCandidate(tail, prevChar)) return true;
  for (const r of TOKEN_PREFIX_RXS) {
    if (prevChar && r.prevBlockedRx.test(prevChar)) continue;
    if (tail.length <= r.prefix.length) {
      if (r.prefix.startsWith(tail)) return true;
    } else if (tail.startsWith(r.prefix)) {
      const rest = tail.slice(r.prefix.length);
      if (r.unbounded && rest.length > STREAM_DETECTOR_MAX_HOLDBACK && /^[A-Za-z0-9_-]+$/.test(rest)) return true;
      if (r.bodyRx.test(rest)) return true;
    }
  }
  return false;
}

/**
 * Computes the earliest trailing index in `buf` that could be the start of an incomplete or
 * still-growing unregistered secret pattern from `DETECTOR_RULES` (0-char holdback on normal prose).
 * Sets `overlongCandidateStart` if an active candidate exceeds `STREAM_DETECTOR_MAX_HOLDBACK`.
 */
export function computeUnregisteredStreamingHoldback(buf: string): {
  safePrefixEnd: number;
  overlongCandidateStart?: number;
} {
  if (!buf) return { safePrefixEnd: 0 };
  const scanStart = Math.max(0, buf.length - (STREAM_DETECTOR_MAX_HOLDBACK + 16));
  if (scanStart > 0) {
    const overlongAnt = /(?:^|[^A-Za-z0-9_-])(sk-ant-(?:api|admin)\d*(?:-[A-Za-z0-9_-]{0,255})?)$/.exec(buf);
    if (overlongAnt) {
      const antStart = buf.length - overlongAnt[1].length;
      if (antStart < scanStart) {
        return { safePrefixEnd: antStart, overlongCandidateStart: antStart };
      }
    }
  }
  for (let k = scanStart; k < buf.length; k++) {
    if (!UNREG_FIRST_CHARS.has(buf[k])) continue;
    const tail = buf.slice(k);
    const prev = k > 0 ? buf[k - 1] : "";
    if (!isUnregisteredCandidateTail(tail, prev)) continue;
    if (tail.length > STREAM_DETECTOR_MAX_HOLDBACK) {
      return { safePrefixEnd: k, overlongCandidateStart: k };
    }
    return { safePrefixEnd: k };
  }
  return { safePrefixEnd: buf.length };
}

/** Prefix-sensitive streaming scrubber for unregistered `DETECTOR_RULES` patterns (0-char lag on prose). */
export function createPatternStreamingScrubber(): { push(chunk: string): string; flush(): string } {
  let buf = "";
  let suppressOverlong = false;
  let overlongTail = "";
  const SCHEME_BEFORE_COLON_RX =
    /(?:^|[^A-Za-z0-9])(https?|ftp|postgresql|postgres|mysql|mongodb|rediss|redis|amqps|amqp|ssh)$/;
  return {
    push(chunk: string): string {
      if (!chunk) return "";
      let input = chunk;
      if (suppressOverlong) {
        const delimIdx = input.search(/[^A-Za-z0-9_-]/);
        if (delimIdx === -1) {
          overlongTail = (overlongTail + input).slice(-16);
          return "";
        }
        const beforeDelim = (overlongTail + input.slice(0, delimIdx)).slice(-16);
        const rest = input.slice(delimIdx);
        suppressOverlong = false;
        overlongTail = "";
        if (rest[0] === ":" || (rest[0] === "+" && (rest.startsWith("+srv") || "+srv".startsWith(rest)))) {
          const schemeMatch = SCHEME_BEFORE_COLON_RX.exec(beforeDelim);
          input = schemeMatch ? `${schemeMatch[1]}${rest}` : rest;
        } else if (rest[0] === " " && beforeDelim.endsWith("-----BEGIN")) {
          input = `-----BEGIN${rest}`;
        } else {
          input = rest;
        }
      }
      buf += input;
      const hb = computeUnregisteredStreamingHoldback(buf);
      if (hb.overlongCandidateStart !== undefined) {
        const prefix = scrubSecretPatterns(buf.slice(0, hb.overlongCandidateStart));
        overlongTail = buf.slice(-16);
        buf = "";
        suppressOverlong = true;
        return `${prefix}[REDACTED:secret_candidate]`;
      }
      if (hb.safePrefixEnd === 0) return "";

      // Never bisect an already-completed match OR chop an overlapping trailing candidate:
      // pull `cut` BACKWARD to `f.start` so both overlapping secrets merge cleanly when the tail resolves.
      let cut = hb.safePrefixEnd;
      const scan = SHARED_PATTERN_ONLY_SCANNER.scan(buf);
      if (!scan.clean) {
        let pulled = true;
        while (pulled) {
          pulled = false;
          for (const f of scan.findings) {
            if (f.start < cut && f.end > cut) {
              cut = f.start;
              pulled = true;
            }
          }
        }
      }

      if (buf.length - cut > STREAM_DETECTOR_MAX_HOLDBACK) {
        // Chained overlaps exceeded holdback budget while trailing candidate at `hb.safePrefixEnd` is still <= budget:
        // fail closed on `[cut, hb.safePrefixEnd)` while preserving the active trailing candidate intact!
        const emitted = `${scrubSecretPatterns(buf.slice(0, cut))}[REDACTED:secret_candidate]`;
        buf = buf.slice(hb.safePrefixEnd);
        return emitted;
      }

      if (cut === 0) return "";

      const emitted = scrubSecretPatterns(buf.slice(0, cut));
      buf = buf.slice(cut);
      return emitted;
    },
    flush(): string {
      suppressOverlong = false;
      overlongTail = "";
      if (!buf) return "";
      const out = scrubSecretPatterns(buf);
      buf = "";
      return out;
    },
  };
}
