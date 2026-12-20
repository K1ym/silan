import AhoCorasick from "modern-ahocorasick";
import type { OutboundLeakFinding, OutboundLeakVerdict } from "../../contracts/src/index.ts";
import {
  buildEncodingViews,
  computeShannonEntropy,
  isGenericAllowlistedToken,
  type EncodingView,
} from "./encoding-views.ts";
import { GITLEAKS_RULES, type GitleaksRule } from "./gitleaks-rules.ts";
import { OutputRedactor } from "./output-redactor.ts";

interface KeywordRuleData {
  readonly ruleIndex: number;
}

interface VaultLiteralData {
  readonly name: string;
}

const HEX_ONLY_RX = /^[0-9a-fA-F]+$/;

function compileRuleKeywordAutomaton(): AhoCorasick<KeywordRuleData> {
  const inputs: Array<{ pattern: string; data: KeywordRuleData }> = [];
  for (let i = 0; i < GITLEAKS_RULES.length; i++) {
    const rule = GITLEAKS_RULES[i];
    for (const kw of rule.keywords) {
      inputs.push({ pattern: kw.toLowerCase(), data: { ruleIndex: i } });
    }
  }
  return new AhoCorasick<KeywordRuleData>(inputs);
}

const SHARED_RULE_AUTOMATON = compileRuleKeywordAutomaton();

function collectVaultVariants(name: string, value: string): Array<{ pattern: string; data: VaultLiteralData }> {
  if (value.length < 4) return [];
  const out = new Set<string>([value]);
  const jsonEsc = JSON.stringify(value).slice(1, -1);
  if (jsonEsc.length >= 4) out.add(jsonEsc);
  const bytes = Buffer.from(value, "utf8");
  const b64 = bytes.toString("base64");
  const b64NoPad = b64.replace(/=+$/, "");
  const b64Url = bytes.toString("base64url");
  if (b64.length >= 8) out.add(b64);
  if (b64NoPad.length >= 8) out.add(b64NoPad);
  if (b64Url.length >= 8) out.add(b64Url);
  if (bytes.byteLength >= 8) {
    const hexLower = bytes.toString("hex");
    out.add(hexLower);
    out.add(hexLower.toUpperCase());
  }
  return [...out].map((pattern) => ({ pattern, data: { name } }));
}

function passesEntropyGate(token: string, contextWindow: string): { pass: boolean; entropy: number } {
  if (isGenericAllowlistedToken(token, contextWindow)) {
    return { pass: false, entropy: 0 };
  }
  const entropy = computeShannonEntropy(token);
  if (HEX_ONLY_RX.test(token)) {
    return { pass: token.length >= 32 && entropy >= 3.5, entropy };
  }
  return { pass: token.length >= 20 && entropy >= 4.2, entropy };
}

/**
 * Zero-egress 3-stage Outbound Leak Firewall (`F-08.03`):
 *  - Stage 0: Bounded multi-encoding normalization views (raw, zero-width/NFKC, %XX, Base64/Base64URL, Hex)
 *  - Stage 1: Linear-time `modern-ahocorasick` keyword & Vault pre-filter
 *  - Stage 2: Windowed `[hitStart - 64, hitEnd + 320]` bounded regex + Shannon entropy & structural allowlist
 */
export class OutboundLeakFirewall {
  private vaultAutomaton: AhoCorasick<VaultLiteralData> | null = null;
  private readonly redactor = new OutputRedactor();

  setKnownSecrets(entries: ReadonlyArray<{ id?: string; name: string; value: string }>): void {
    this.redactor.replaceAll(entries);
    const patterns: Array<{ pattern: string; data: VaultLiteralData }> = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!entry.name || entry.value.length < 4) continue;
      for (const item of collectVaultVariants(entry.name, entry.value)) {
        const key = `${item.data.name}\0${item.pattern}`;
        if (seen.has(key)) continue;
        seen.add(key);
        patterns.push(item);
      }
    }
    this.vaultAutomaton = patterns.length > 0 ? new AhoCorasick<VaultLiteralData>(patterns) : null;
  }

  clearKnownSecrets(): void {
    this.vaultAutomaton = null;
    this.redactor.clear();
  }

  inspect(text: string): OutboundLeakVerdict {
    if (!text) return { action: "allow", findings: [], scrubbedText: text };

    const views = buildEncodingViews(text);
    const findings: OutboundLeakFinding[] = [];
    const seenFindingKeys = new Set<string>();
    const rawSpansToScrub: Array<{ start: number; end: number; label: string }> = [];
    const tokensToScrub = new Set<string>();

    const recordFinding = (f: OutboundLeakFinding, dedupKey: string) => {
      if (seenFindingKeys.has(dedupKey)) return;
      seenFindingKeys.add(dedupKey);
      findings.push(f);
    };

    for (const view of views) {
      this.scanVaultView(view, recordFinding, rawSpansToScrub, tokensToScrub);
      this.scanRuleView(view, recordFinding, rawSpansToScrub, tokensToScrub);
    }

    let scrubbedText = this.redactor.size() > 0 ? this.redactor.redactText(text) : text;
    if (rawSpansToScrub.length > 0) {
      rawSpansToScrub.sort((a, b) => a.start - b.start || b.end - a.end);
      const merged: Array<{ start: number; end: number; label: string }> = [];
      for (const s of rawSpansToScrub) {
        const prev = merged[merged.length - 1];
        if (prev && s.start < prev.end) {
          if (s.end > prev.end) merged[merged.length - 1] = { ...prev, end: s.end };
          continue;
        }
        merged.push(s);
      }
      // Apply raw span redactions if text has not already shifted from redactor
      if (scrubbedText === text) {
        for (let i = merged.length - 1; i >= 0; i--) {
          const s = merged[i];
          scrubbedText = `${scrubbedText.slice(0, s.start)}[REDACTED:${s.label}]${scrubbedText.slice(s.end)}`;
        }
      }
    }
    for (const tok of tokensToScrub) {
      if (tok.length >= 8 && scrubbedText.includes(tok)) {
        scrubbedText = scrubbedText.split(tok).join("[REDACTED:secret]");
      }
    }

    const action: OutboundLeakVerdict["action"] = findings.some((f) => f.confidence === "high")
      ? "block"
      : findings.length > 0
        ? "redact"
        : "allow";

    return { action, findings, scrubbedText };
  }

  private scanVaultView(
    view: EncodingView,
    record: (f: OutboundLeakFinding, key: string) => void,
    rawSpans: Array<{ start: number; end: number; label: string }>,
    tokensToScrub: Set<string>,
  ): void {
    if (!this.vaultAutomaton) return;
    const hits = this.vaultAutomaton.search(view.text, { strategy: "leftmost-longest" });
    for (const h of hits) {
      const secretName = h.data?.name ?? "vault";
      record(
        {
          ruleId: "vault-known-secret",
          kind: "known_vault_secret",
          view: view.kind,
          confidence: "high",
          maskedPreview: `[VAULT:${secretName}]`,
          secretName,
        },
        `vault:${secretName}:${view.kind}:${h.start}:${h.end}`,
      );
      if (view.kind === "raw") rawSpans.push({ start: h.start, end: h.end, label: secretName });
      else if (view.sourceToken) tokensToScrub.add(view.sourceToken);
    }
  }

  private scanRuleView(
    view: EncodingView,
    record: (f: OutboundLeakFinding, key: string) => void,
    rawSpans: Array<{ start: number; end: number; label: string }>,
    tokensToScrub: Set<string>,
  ): void {
    const lowered = view.text.toLowerCase();
    const hits = SHARED_RULE_AUTOMATON.search(lowered, { strategy: "all" });
    if (hits.length === 0) return;

    const windowsByRule = new Map<number, Array<{ start: number; end: number }>>();
    for (const h of hits) {
      const idx = h.data?.ruleIndex;
      if (idx === undefined) continue;
      const winStart = Math.max(0, h.start - 64);
      const winEnd = Math.min(view.text.length, h.end + 320);
      const list = windowsByRule.get(idx) ?? [];
      const prev = list[list.length - 1];
      if (prev && winStart <= prev.end) prev.end = Math.max(prev.end, winEnd);
      else list.push({ start: winStart, end: winEnd });
      windowsByRule.set(idx, list);
    }

    for (const [ruleIdx, windows] of windowsByRule.entries()) {
      const rule: GitleaksRule = GITLEAKS_RULES[ruleIdx];
      for (const win of windows) {
        const slice = view.text.slice(win.start, win.end);
        rule.pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = rule.pattern.exec(slice)) !== null) {
          const full = match[0];
          const absStart = win.start + match.index;
          const absEnd = absStart + full.length;
          let entropy: number | undefined;
          if (rule.requiresEntropy) {
            const candidate = match[1] ?? full;
            const gate = passesEntropyGate(candidate, slice);
            if (!gate.pass) continue;
            entropy = Number(gate.entropy.toFixed(2));
          }
          record(
            {
              ruleId: rule.id,
              kind: rule.kind,
              view: view.kind,
              confidence: rule.confidence,
              maskedPreview: rule.preview(full),
              ...(entropy !== undefined ? { entropy } : {}),
            },
            `rule:${rule.id}:${view.kind}:${absStart}:${absEnd}`,
          );
          if (view.kind === "raw") rawSpans.push({ start: absStart, end: absEnd, label: rule.kind });
          else if (view.sourceToken) tokensToScrub.add(view.sourceToken);
          else tokensToScrub.add(full);
        }
      }
    }
  }
}

const SHARED_PATTERN_ONLY_FIREWALL = new OutboundLeakFirewall();

/** Shared pattern-only OutboundLeakFirewall (zero vault secrets) for non-human/space-scoped anti-oracle isolation. */
export function getPatternOnlyLeakFirewall(): OutboundLeakFirewall {
  return SHARED_PATTERN_ONLY_FIREWALL;
}
