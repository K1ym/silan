import type { ModelGatewayConfig } from "../../../../packages/contracts/src/index.ts";
import {
  buildEncodingViews,
  getPatternOnlyLeakFirewall,
  stripZeroWidthAndNormalize,
  type OutboundLeakFirewall,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import type { AuthSecurityDeps, DaemonAuthContext } from "../types.ts";

export const SENSITIVE_WRITE_SOURCE_KINDS = [
  "memory",
  "note",
  "clipper",
  "executor_output",
  "export",
] as const;

export type SensitiveWriteSourceKind = (typeof SENSITIVE_WRITE_SOURCE_KINDS)[number];

export interface SensitiveWriteFinding {
  readonly kind: string;
  readonly maskedPreview: string;
  readonly ruleId?: string;
  readonly view?: string;
  readonly confidence?: "high" | "medium";
  readonly secretName?: string;
  readonly entropy?: number;
  readonly start?: number;
  readonly end?: number;
}

export interface SensitiveWriteInspectionResult {
  readonly clean: boolean;
  readonly action: "allow" | "redact" | "block";
  readonly sourceKind: SensitiveWriteSourceKind;
  readonly findings: SensitiveWriteFinding[];
  readonly scrubbedText: string;
}

export interface InspectSensitiveWritePayloadParams {
  readonly firewall?: OutboundLeakFirewall | null;
  readonly scanner?: PreSendSecretScanner | null;
  readonly texts: readonly (string | null | undefined)[];
  readonly sourceKind: SensitiveWriteSourceKind;
  /**
   * When omitted: defaults to `false` for `"memory"` (preserving BUG04-2 generic entropy note compatibility)
   * and `true` for `"note" | "clipper" | "executor_output" | "export"` (enforcing full OutboundLeakFirewall).
   */
  readonly includeEntropyFindings?: boolean;
}

export type SensitiveWriteFirewallDeps = Partial<
  Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">
>;

const NARROW_SK_RX =
  /(?<![A-Za-z0-9_-])sk-([A-Za-z0-9]{1,16})[-_]([A-Za-z0-9][A-Za-z0-9_-]{14,238}[A-Za-z0-9])(?![A-Za-z0-9_-])/g;
const DATE_SEG_RX =
  /(?:^|[-_])(?:19|20)\d{2}(?:[-_](?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?=$|[-_])/g;

function isCredentialSegment(s: string): boolean {
  if (s.length < 10) return false;
  if (/[A-Za-z]/.test(s) && /[0-9]/.test(s)) {
    return (
      (s.match(/[A-Za-z][0-9]|[0-9][A-Za-z]/g)?.length ?? 0) >= 2 ||
      (s.match(/[0-9]/g)?.length ?? 0) >= 6
    );
  }
  return (
    s.length >= 16 &&
    (s.match(/[a-z][A-Z]|[A-Z][a-z]/g)?.length ?? 0) >= 6 &&
    !/^[A-Z]?[a-z]{2,}(?:[A-Z][a-z]{2,})+$/.test(s)
  );
}

function isNarrowSkToken(token: string, tail: string): boolean {
  if (
    token.length < 27 ||
    /^sk-(?:ant|proj|svcacct|None)-/.test(token) ||
    tail.replace(/[-_]/g, "").length < 16
  ) {
    return false;
  }
  const segs = tail.split(/[-_]+/);
  if (segs.some(isCredentialSegment)) return true;
  const nonDate = tail.replace(DATE_SEG_RX, "");
  const nonDateDigits = nonDate.match(/[0-9]/g)?.length ?? 0;
  if (nonDateDigits < 8 || !/[A-Za-z]/.test(tail)) return false;
  const digitSegs = nonDate.split(/[-_]+/).filter((s) => /[0-9]/.test(s)).length;
  if (segs.every((s) => !/^[A-Z]?[a-z]+$/.test(s))) return true;
  return (
    digitSegs >= 2 &&
    (/[A-Z]{2}/.test(tail) ||
      nonDateDigits >= 12 ||
      segs.some((s) => s.length >= 6 && /[A-Za-z]/.test(s) && /[0-9]/.test(s)))
  );
}

/**
 * Narrow `sk-<prefix>-<tail>` credential heuristic aligned 1:1 with `routes/memory.ts` (BUG04-1/2),
 * filtering out prose slugs and date identifiers while catching unregistered `sk-test-` / `sk-live_` / `sk-org-` keys.
 */
export function hasNarrowSkPrefixedSecret(sample: string): boolean {
  if (!sample) return false;
  for (const m of stripZeroWidthAndNormalize(sample).matchAll(NARROW_SK_RX)) {
    if (isNarrowSkToken(m[0], m[2] ?? "")) return true;
  }
  return false;
}

function collectNarrowSkMatchesAcrossViews(sample: string): {
  matched: boolean;
  viewKind?: string;
  rawTokensToScrub: Set<string>;
} {
  const rawTokensToScrub = new Set<string>();
  let matched = false;
  let firstView: string | undefined;

  for (const view of buildEncodingViews(sample)) {
    const normalized = view.kind === "raw" ? stripZeroWidthAndNormalize(view.text) : view.text;
    for (const m of normalized.matchAll(NARROW_SK_RX)) {
      const token = m[0];
      if (!isNarrowSkToken(token, m[2] ?? "")) continue;
      matched = true;
      if (!firstView) firstView = view.kind;
      rawTokensToScrub.add(token);
      if (view.sourceToken) rawTokensToScrub.add(view.sourceToken);
    }
  }
  return { matched, viewKind: firstView, rawTokensToScrub };
}

/**
 * Resolves the caller- and space-scoped `OutboundLeakFirewall` with zero cross-space Vault oracle:
 * - Shared Spaces: human callers get that Space's firewall; non-humans get pattern-only firewall.
 * - Unrestricted human (`isHuman && spaceId === undefined`): full vault firewall.
 * - Space-scoped human: target Space's firewall only.
 * - Non-human callers: pattern-only firewall (zero Vault secret name/existence oracle).
 */
export function resolveSensitiveWriteFirewall(
  deps: SensitiveWriteFirewallDeps,
  auth: DaemonAuthContext,
  space?: { id: string; spaceKind?: string } | null,
): OutboundLeakFirewall {
  if (space?.spaceKind === "shared") {
    return auth.isHuman === true
      ? (deps.getLeakFirewallForSpace?.(space.id) ?? getPatternOnlyLeakFirewall())
      : getPatternOnlyLeakFirewall();
  }
  if (auth.isHuman === true && auth.spaceId === undefined) {
    return deps.getLeakFirewallForAuth?.(auth) ?? deps.leakFirewall ?? getPatternOnlyLeakFirewall();
  }
  if (auth.isHuman === true && space) {
    return (
      deps.getLeakFirewallForSpace?.(space.id) ??
      deps.getLeakFirewallForAuth?.(auth) ??
      getPatternOnlyLeakFirewall()
    );
  }
  if (auth.isHuman === true && typeof auth.spaceId === "string") {
    return (
      deps.getLeakFirewallForSpace?.(auth.spaceId) ??
      deps.getLeakFirewallForAuth?.(auth) ??
      getPatternOnlyLeakFirewall()
    );
  }
  return getPatternOnlyLeakFirewall();
}

/**
 * Unified full-path sensitive payload guard (`memory` | `note` | `clipper` | `executor_output` | `export`):
 * executes the real `OutboundLeakFirewall` (Aho-Corasick + Shannon entropy + multi-encoding views)
 * plus the narrow `sk-` heuristic, blocking high-risk hits with ZERO plaintext secret echo.
 */
export function inspectSensitiveWritePayload(
  params: InspectSensitiveWritePayloadParams,
): SensitiveWriteInspectionResult {
  const sample = params.texts
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join("\n");
  if (!sample) {
    return {
      clean: true,
      action: "allow",
      sourceKind: params.sourceKind,
      findings: [],
      scrubbedText: "",
    };
  }

  const firewall = params.firewall ?? getPatternOnlyLeakFirewall();
  const includeEntropy = params.includeEntropyFindings ?? params.sourceKind !== "memory";
  const findings: SensitiveWriteFinding[] = [];
  const seen = new Set<string>();

  const pushFinding = (finding: SensitiveWriteFinding): void => {
    const dedupKey = `${finding.kind}\0${finding.maskedPreview}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    findings.push(finding);
  };

  if (params.scanner) {
    const scanRes = params.scanner.scan(sample);
    for (const f of scanRes.findings) {
      pushFinding({
        kind: f.kind,
        maskedPreview: f.maskedPreview,
        start: f.start,
        end: f.end,
        confidence: "high",
        ...(f.secretName ? { secretName: f.secretName } : {}),
      });
    }
  }

  const verdict = firewall.inspect(sample);
  for (const f of verdict.findings) {
    if (!includeEntropy && f.entropy !== undefined) continue;
    pushFinding({
      kind: f.kind,
      maskedPreview: f.maskedPreview,
      ruleId: f.ruleId,
      view: f.view,
      confidence: f.confidence,
      ...(f.secretName ? { secretName: f.secretName } : {}),
      ...(f.entropy !== undefined ? { entropy: f.entropy } : {}),
    });
  }

  let scrubbedText = verdict.scrubbedText;
  const narrowSk = collectNarrowSkMatchesAcrossViews(sample);
  if (narrowSk.matched) {
    pushFinding({
      kind: "sk_prefixed_secret",
      maskedPreview: "sk-***",
      ruleId: "memory-narrow-sk-credential",
      confidence: "high",
      ...(narrowSk.viewKind ? { view: narrowSk.viewKind } : {}),
    });
    for (const tok of narrowSk.rawTokensToScrub) {
      if (tok.length >= 8 && scrubbedText.includes(tok)) {
        scrubbedText = scrubbedText.split(tok).join("[REDACTED:sk_prefixed_secret]");
      }
    }
    const strippedScrubbed = stripZeroWidthAndNormalize(scrubbedText);
    if (hasNarrowSkPrefixedSecret(strippedScrubbed)) {
      scrubbedText = strippedScrubbed.replace(NARROW_SK_RX, (full, _p, tail: string) =>
        isNarrowSkToken(full, tail) ? "[REDACTED:sk_prefixed_secret]" : full,
      );
    }
  }

  const hasHighRisk = findings.some((f) => f.confidence !== "medium");
  const action: SensitiveWriteInspectionResult["action"] = hasHighRisk
    ? "block"
    : findings.length > 0
      ? "redact"
      : "allow";

  return {
    clean: findings.length === 0,
    action,
    sourceKind: params.sourceKind,
    findings,
    scrubbedText,
  };
}

/** Convenience entrypoint for controller wiring on executor output boundaries. */
export function inspectExecutorOutputPayload(params: {
  readonly firewall?: OutboundLeakFirewall | null;
  readonly scanner?: PreSendSecretScanner | null;
  readonly texts: readonly (string | null | undefined)[];
}): SensitiveWriteInspectionResult {
  return inspectSensitiveWritePayload({
    ...params,
    sourceKind: "executor_output",
    includeEntropyFindings: true,
  });
}

/** Convenience entrypoint for controller wiring on open export boundaries. */
export function inspectExportPayload(params: {
  readonly firewall?: OutboundLeakFirewall | null;
  readonly scanner?: PreSendSecretScanner | null;
  readonly texts: readonly (string | null | undefined)[];
}): SensitiveWriteInspectionResult {
  return inspectSensitiveWritePayload({
    ...params,
    sourceKind: "export",
    includeEntropyFindings: true,
  });
}

export interface ControlledGatewayIsolationCheckResult {
  readonly ok: boolean;
  readonly code?: "GatewayIsolationDowngradeBlocked" | "GatewaySecretInUrlBlocked";
  readonly reason?: string;
  readonly findings?: SensitiveWriteFinding[];
}

/**
 * Verifies controlled custom gateway configuration boundaries never relax or downgrade
 * `bwrap` hard isolation or `OutboundLeakFirewall`, and never embed plaintext secrets in `baseUrl`.
 */
export function assertControlledGatewayIsolationPolicy(params: {
  readonly gateway?: Pick<ModelGatewayConfig, "id" | "providerId" | "baseUrl" | "secretName" | "enabled"> & { readonly label?: string } | null;
  readonly requireHardIsolation?: boolean;
  readonly requireOutboundLeakFirewall?: boolean;
  readonly firewall?: OutboundLeakFirewall | null;
}): ControlledGatewayIsolationCheckResult {
  if (params.requireHardIsolation === false) {
    return {
      ok: false,
      code: "GatewayIsolationDowngradeBlocked",
      reason: "Controlled gateway configuration cannot disable bwrap hard sandbox isolation",
    };
  }
  if (params.requireOutboundLeakFirewall === false) {
    return {
      ok: false,
      code: "GatewayIsolationDowngradeBlocked",
      reason: "Controlled gateway configuration cannot disable OutboundLeakFirewall",
    };
  }
  if (params.gateway?.baseUrl || params.gateway?.label) {
    const urlCheck = inspectSensitiveWritePayload({
      firewall: params.firewall ?? getPatternOnlyLeakFirewall(),
      texts: [params.gateway.baseUrl, params.gateway.label],
      sourceKind: "export",
      includeEntropyFindings: true,
    });
    if (!urlCheck.clean) {
      return {
        ok: false,
        code: "GatewaySecretInUrlBlocked",
        reason: `Controlled gateway '${params.gateway.providerId}' configuration must not embed credentials`,
        findings: urlCheck.findings,
      };
    }
  }
  return { ok: true };
}
