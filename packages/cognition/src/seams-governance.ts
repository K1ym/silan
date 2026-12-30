import {
  DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS,
  SEAMS_EVOLVABLE_TOOL_NAMES,
  SeamsAgingPolicySchema,
  SeamsConflictReportSchema,
  SeamsRevisionHealthVerdictSchema,
  type S2SoftHarnessPolicy,
  type SeamsActiveRevision,
  type SeamsAgingPolicy,
  type SeamsAtomicTargetPatch,
  type SeamsConflictItem,
  type SeamsConflictReport,
  type SeamsReuseScope,
  type SeamsRevisionHealthVerdict,
  type SeamsRevisionRetirementStatus,
  type SeamsRevisionTelemetry,
  type SeamsSoftPolicyKnobKey,
} from "../../contracts/src/index.ts";
import { DEFAULT_S2_SOFT_HARNESS_POLICY } from "./s2-policy.ts";
import { buildPolicyOverrideFromKnobs } from "./seams-scope-probe.ts";

// ============================================================================
// Ring-1.5 Pure Zero-I/O SEAMS Multi-Component Conflict & Aging Governance (P3)
// - Domain-neutral structural directive polarity, scope overlap, knob invariant,
//   and soft-injection budget-ceiling analysis (`BeliefGraph` / `EvoGraph`).
// - Adoption-ratio, user-override, and Token-ROI aging verdicts (`ProvGauge`).
// ============================================================================

const SPACE_WIDE_DEFAULT_SCOPE: SeamsReuseScope = {
  level: "space_wide",
  scopeNarrowed: false,
  narrowReason: null,
  allowedProfiles: [],
  allowedTargetRefs: [],
  verifiedModels: [],
  degradedModels: [],
};

const UNIVERSAL_QUANTIFIER_RX =
  /(?:无论|不论|所有|一切|任何|一律|全部|每份|每次|全局强制|强制全局|无例外|\ball\b|\bevery\b|\balways\b|\bregardless\s+of\b|\bunconditionally\b|\bfor\s+any\b)/i;

const DOUBLE_NEGATIVE_REQUIREMENT_RX =
  /(?:不得|不可|切勿|严禁|禁止|不要|绝不)(?:省略|遗漏|缺少|漏掉|忽略|丢弃)|\b(?:must\s+not|never|do\s+not)\s+(?:omit|drop|skip|forget|ignore)\b/i;

const PROHIBITION_DIRECTIVE_RX =
  /(?:严禁|禁止|不得|切勿|绝不|不可|不适用|排除|不要|无需|勿|\bnever\b|\bforbid(?:den)?\b|\bprohibit(?:ed)?\b|\bmust\s+not\b|\bdo\s+not\b|\bdon't\b|\bexclude[ds]?\b|\bnot\s+applicable\b|\bomit\b)/i;

const REQUIREMENT_DIRECTIVE_RX =
  /(?:必须|务必|须|应当|一律|强制|不可省略|不得省略|切勿遗漏|不得遗漏|原样附上|\bmust\b|\brequire[ds]?\b|\bshall\b|\bmandatory\b|\balways\s+(?:include|attach|use|call)\b)/i;

const LATIN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "only",
  "must", "not", "never", "always", "all", "any", "every", "should", "shall",
  "are", "was", "were", "will", "can", "may", "use", "using", "used", "before",
  "after", "under", "over", "without", "within", "task", "tasks", "draft", "rule",
]);

const CJK_GENERIC_BIGRAMS = new Set([
  "必须", "不得", "严禁", "禁止", "切勿", "绝不", "无论", "所有", "任何", "一律",
  "仅适", "适用", "用于", "不适", "不要", "无需", "起草", "编写", "整理", "生成",
  "应当", "需要", "可以", "以及", "或者", "如果", "时候", "当前", "空间", "任务",
  "草稿", "内容", "执行", "保持", "避免", "确保", "明确", "严格", "不得", "省略",
]);

/** Measures prompt-injected character footprint of an atomic soft-harness patch (knobs = 0 prompt chars). */
export function measureSeamsPatchInjectedChars(patch: SeamsAtomicTargetPatch): number {
  if (patch.kind === "playbook_clause") {
    return patch.clauseText.length + patch.slug.length + patch.clauseKey.length + 8;
  }
  if (patch.kind === "tool_guideline") {
    return patch.guidelines.reduce((sum, g) => sum + g.length + 4, patch.toolName.length + 6);
  }
  if (patch.kind === "prompt_template") {
    return patch.content.length;
  }
  return 0;
}

/** Returns true when two `SeamsReuseScope`s can simultaneously apply to the same runtime turn. */
export function doSeamsReuseScopesOverlap(a: SeamsReuseScope, b: SeamsReuseScope): boolean {
  if (a.level === "target_scoped" && b.level === "target_scoped") {
    if (a.allowedTargetRefs.length > 0 && b.allowedTargetRefs.length > 0) {
      const setA = new Set(a.allowedTargetRefs.map((t) => t.trim().toLowerCase()));
      return b.allowedTargetRefs.some((t) => setA.has(t.trim().toLowerCase()));
    }
  }
  if (a.level === "profile_scoped" && b.level === "profile_scoped") {
    if (a.allowedProfiles.length > 0 && b.allowedProfiles.length > 0) {
      const setA = new Set(a.allowedProfiles.map((p) => p.trim().toLowerCase()));
      return b.allowedProfiles.some((p) => setA.has(p.trim().toLowerCase()));
    }
  }
  return true;
}

function extractPatchDirectiveText(patch: SeamsAtomicTargetPatch): string {
  if (patch.kind === "playbook_clause") return patch.clauseText;
  if (patch.kind === "tool_guideline") return patch.guidelines.join("\n");
  if (patch.kind === "prompt_template") return patch.content;
  return "";
}

function extractContentAnchors(text: string): Set<string> {
  const anchors = new Set<string>();
  const lower = text.toLowerCase();

  for (const m of lower.matchAll(/[a-z][a-z0-9_-]{2,}|\d{2,}[a-z%]*|[a-z]+\d+/g)) {
    const tok = m[0]!;
    if (!LATIN_STOPWORDS.has(tok)) anchors.add(tok);
  }

  for (const runMatch of text.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const run = runMatch[0]!;
    for (let i = 0; i < run.length - 1; i += 1) {
      const bg = run.slice(i, i + 2);
      if (!CJK_GENERIC_BIGRAMS.has(bg)) anchors.add(bg);
    }
  }
  return anchors;
}

function splitSentences(text: string): string[] {
  return text
    .split(/[。；;！!\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function splitSubClauses(sentence: string): string[] {
  return sentence
    .split(/[，,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isExplicitToolCallProhibition(seg: string, toolName: string): boolean {
  if (!seg.includes(toolName)) return false;
  const esc = escapeRegExp(toolName);
  const zhBefore = new RegExp(
    `(?:严禁|禁止|不得|切勿|绝不|不可|不要|无需|勿)\\s*(?:再\\s*)?(?:调用|使用|运行|触发|执行|启用|访问)?\\s*[\`'"『「【(\\[]?${esc}(?![a-zA-Z0-9_-])`,
    "i",
  );
  const zhAfter = new RegExp(
    `[\`'"『「【(\\[]?${esc}(?![a-zA-Z0-9_-])[\\s\`'"』」】)\\]]*(?:工具\\s*)?(?:严禁|禁止|不得|不可)\\s*(?:调用|使用|运行|触发|执行|启用)`,
    "i",
  );
  const enBefore = new RegExp(
    `\\b(?:never|do\\s+not|don't|must\\s+not|forbid(?:den)?(?:\\s+to)?|prohibit(?:ed)?(?:\\s+from)?|avoid)\\s+(?:call(?:ing)?|us(?:e|ing)|invok(?:e|ing)|run(?:ning)?|trigger(?:ing)?|execut(?:e|ing))\\s+[\`'"]?${esc}\\b`,
    "i",
  );
  return zhBefore.test(seg) || zhAfter.test(seg) || enBefore.test(seg);
}

function isExplicitToolCallRequirement(seg: string, toolName: string, isReq: boolean, isNeg: boolean): boolean {
  if (!seg.includes(toolName)) return false;
  if (isExplicitToolCallProhibition(seg, toolName)) return false;
  return isReq && !isNeg;
}

interface DirectivePolarityProfile {
  readonly allAnchors: Set<string>;
  readonly prohibitedAnchors: Set<string>;
  readonly requiredAnchors: Set<string>;
  readonly pureProhibitedAnchors: Set<string>;
  readonly pureRequiredAnchors: Set<string>;
  readonly pureUniversalRequiredAnchors: Set<string>;
  readonly hasUniversalRequirement: boolean;
  readonly hasProhibition: boolean;
  readonly prohibitedTools: Set<string>;
  readonly requiredTools: Set<string>;
}

function buildDirectivePolarityProfile(patch: SeamsAtomicTargetPatch): DirectivePolarityProfile {
  const text = extractPatchDirectiveText(patch);
  const allAnchors = extractContentAnchors(text);
  const prohibitedAnchors = new Set<string>();
  const requiredAnchors = new Set<string>();
  const universalRequiredAnchors = new Set<string>();
  const prohibitedTools = new Set<string>();
  const requiredTools = new Set<string>();

  let hasUniversalRequirement = false;
  let hasProhibition = false;

  const sentences = splitSentences(text);
  for (const sentence of sentences) {
    const sentHasUniv = UNIVERSAL_QUANTIFIER_RX.test(sentence);
    const sentHasReq = REQUIREMENT_DIRECTIVE_RX.test(sentence);
    const sentProhibited = new Set<string>();
    const sentNonNegAnchors = new Set<string>();

    for (const seg of splitSubClauses(sentence)) {
      const isDoubleNegReq = DOUBLE_NEGATIVE_REQUIREMENT_RX.test(seg);
      const isNeg = PROHIBITION_DIRECTIVE_RX.test(seg) && !isDoubleNegReq;
      const isReq = REQUIREMENT_DIRECTIVE_RX.test(seg) || isDoubleNegReq;
      const isUniv = UNIVERSAL_QUANTIFIER_RX.test(seg);
      const segAnchors = extractContentAnchors(seg);

      // M8: Only record explicit tool-invocation mandates/prohibitions when `seg` explicitly names `toolName`
      // and forbids/requires calling that tool (never mark a `tool_guideline` as forbidding its own tool on negative style advice!)
      for (const toolName of SEAMS_EVOLVABLE_TOOL_NAMES) {
        if (isExplicitToolCallProhibition(seg, toolName)) {
          prohibitedTools.add(toolName);
        } else if (isExplicitToolCallRequirement(seg, toolName, isReq, isNeg)) {
          requiredTools.add(toolName);
        }
      }

      if (isNeg) {
        hasProhibition = true;
        for (const a of segAnchors) {
          prohibitedAnchors.add(a);
          sentProhibited.add(a);
        }
      } else {
        for (const a of segAnchors) sentNonNegAnchors.add(a);
      }

      if (isReq && !isNeg) {
        for (const a of segAnchors) requiredAnchors.add(a);
        if (isUniv || sentHasUniv) {
          hasUniversalRequirement = true;
          for (const a of segAnchors) universalRequiredAnchors.add(a);
        }
      }
    }

    if (sentHasUniv && sentHasReq) {
      hasUniversalRequirement = true;
      for (const a of sentNonNegAnchors) {
        if (!sentProhibited.has(a)) universalRequiredAnchors.add(a);
      }
    }
  }

  const pureProhibitedAnchors = new Set<string>();
  for (const a of prohibitedAnchors) {
    if (!requiredAnchors.has(a)) pureProhibitedAnchors.add(a);
  }
  const pureRequiredAnchors = new Set<string>();
  for (const a of requiredAnchors) {
    if (!prohibitedAnchors.has(a)) pureRequiredAnchors.add(a);
  }
  const pureUniversalRequiredAnchors = new Set<string>();
  for (const a of universalRequiredAnchors) {
    if (!prohibitedAnchors.has(a)) pureUniversalRequiredAnchors.add(a);
  }

  return {
    allAnchors,
    prohibitedAnchors,
    requiredAnchors,
    pureProhibitedAnchors,
    pureRequiredAnchors,
    pureUniversalRequiredAnchors,
    hasUniversalRequirement,
    hasProhibition,
    prohibitedTools,
    requiredTools,
  };
}

function countIntersection(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  const hits: string[] = [];
  for (const item of a) {
    if (b.has(item)) hits.push(item);
  }
  return hits;
}

function getPlaybookSlug(patch: SeamsAtomicTargetPatch): string | null {
  return patch.kind === "playbook_clause" ? patch.slug : null;
}

function compareDirectivePair(params: {
  readonly candPatch: SeamsAtomicTargetPatch;
  readonly candScope: SeamsReuseScope;
  readonly activeRev: SeamsActiveRevision;
  readonly basePolicy?: S2SoftHarnessPolicy;
}): SeamsConflictItem | null {
  const { candPatch, candScope, activeRev } = params;
  if (candPatch.targetId === activeRev.targetId) return null;
  if (!doSeamsReuseScopesOverlap(candScope, activeRev.reuseScope)) return null;

  // 1. Cross-knob paired invariant conflict (`soft_policy_knob` vs `soft_policy_knob` within the same policy section)
  if (candPatch.kind === "soft_policy_knob" && activeRev.patch.kind === "soft_policy_knob") {
    const candSection = candPatch.knobKey.split(".")[0];
    const activeSection = activeRev.patch.knobKey.split(".")[0];
    if (candSection !== activeSection) return null;
    const combined = buildPolicyOverrideFromKnobs(
      [
        { knobKey: activeRev.patch.knobKey as SeamsSoftPolicyKnobKey, value: activeRev.patch.value },
        { knobKey: candPatch.knobKey as SeamsSoftPolicyKnobKey, value: candPatch.value },
      ],
      params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY,
    );
    if (!combined.ok) {
      return {
        severity: "hard_conflict",
        candidateTargetId: candPatch.targetId,
        conflictingTargetId: activeRev.targetId,
        conflictingRevision: activeRev.revision,
        reason: `Paired soft_policy_knob invariant conflict with '${activeRev.targetId}@r${activeRev.revision}': ${combined.message}`,
        suggestedResolution: "supersede",
      };
    }
    return null;
  }

  if (candPatch.kind === "soft_policy_knob" || activeRev.patch.kind === "soft_policy_knob") {
    return null;
  }

  // 2. Prompt-directive polarity & scope overlap (`playbook_clause`, `tool_guideline`, `prompt_template`)
  const candProf = buildDirectivePolarityProfile(candPatch);
  const actProf = buildDirectivePolarityProfile(activeRev.patch);

  // 2a. Explicit opposing tool usage mandates (e.g., require `doc_search` vs forbid `doc_search`)
  const toolClashA = countIntersection(candProf.requiredTools, actProf.prohibitedTools);
  const toolClashB = countIntersection(candProf.prohibitedTools, actProf.requiredTools);
  const toolClashes = [...new Set([...toolClashA, ...toolClashB])];
  if (toolClashes.length > 0) {
    return {
      severity: "hard_conflict",
      candidateTargetId: candPatch.targetId,
      conflictingTargetId: activeRev.targetId,
      conflictingRevision: activeRev.revision,
      reason: `Opposing tool-usage directives on [${toolClashes.join(", ")}] against active '${activeRev.targetId}@r${activeRev.revision}'.`,
      suggestedResolution: "supersede",
    };
  }

  // 2b. Universal requirement clashing with scoped exclusion / prohibition on pure (non-self-partitioned) concepts
  const candUnivVsActProhib =
    candProf.hasUniversalRequirement && actProf.hasProhibition
      ? countIntersection(candProf.pureUniversalRequiredAnchors, actProf.pureProhibitedAnchors)
      : [];
  const actUnivVsCandProhib =
    actProf.hasUniversalRequirement && candProf.hasProhibition
      ? countIntersection(actProf.pureUniversalRequiredAnchors, candProf.pureProhibitedAnchors)
      : [];
  const univClashAnchors =
    candUnivVsActProhib.length >= actUnivVsCandProhib.length ? candUnivVsActProhib : actUnivVsCandProhib;

  if (univClashAnchors.length >= 2) {
    return {
      severity: "hard_conflict",
      candidateTargetId: candPatch.targetId,
      conflictingTargetId: activeRev.targetId,
      conflictingRevision: activeRev.revision,
      reason: `Universal directive clashes with exclusion boundary in '${activeRev.targetId}@r${activeRev.revision}' on shared concepts [${univClashAnchors.slice(0, 5).join(", ")}].`,
      suggestedResolution: "supersede",
    };
  }

  // 2c. Direct required-vs-prohibited anchor contradiction (excluding self-partitioned conditional boundary terms shared by cooperating rules)
  const directReqVsProhib = [
    ...new Set([
      ...countIntersection(candProf.pureRequiredAnchors, actProf.pureProhibitedAnchors),
      ...countIntersection(candProf.pureProhibitedAnchors, actProf.pureRequiredAnchors),
    ]),
  ];
  const sameSlug =
    getPlaybookSlug(candPatch) !== null && getPlaybookSlug(candPatch) === getPlaybookSlug(activeRev.patch);
  const minDirectClash = sameSlug ? 2 : 3;
  if (directReqVsProhib.length >= minDirectClash) {
    return {
      severity: "hard_conflict",
      candidateTargetId: candPatch.targetId,
      conflictingTargetId: activeRev.targetId,
      conflictingRevision: activeRev.revision,
      reason: `Contradictory requirement vs. prohibition against '${activeRev.targetId}@r${activeRev.revision}' on [${directReqVsProhib.slice(0, 5).join(", ")}].`,
      suggestedResolution: "supersede",
    };
  }

  // 2d. Same-family overlapping reuseScope with high lexical overlap (advisory `scope_overlap`)
  if (sameSlug && candProf.allAnchors.size > 0 && actProf.allAnchors.size > 0) {
    const shared = countIntersection(candProf.allAnchors, actProf.allAnchors);
    const minDenom = Math.min(candProf.allAnchors.size, actProf.allAnchors.size);
    const overlapRatio = minDenom > 0 ? shared.length / minDenom : 0;
    if (shared.length >= 3 && overlapRatio >= 0.45) {
      return {
        severity: "scope_overlap",
        candidateTargetId: candPatch.targetId,
        conflictingTargetId: activeRev.targetId,
        conflictingRevision: activeRev.revision,
        reason: `Overlapping scope and topic coverage (${Math.round(overlapRatio * 100)}%) with '${activeRev.targetId}@r${activeRev.revision}' on [${shared.slice(0, 5).join(", ")}].`,
        suggestedResolution: candScope.level === "space_wide" ? "narrow_scope" : "supersede",
      };
    }
  }

  return null;
}

/**
 * Evaluates candidate soft-harness patches against a Space's currently `active` revisions
 * (accounting for `supersedesTargetIds` and same-target replacements) for:
 * - `hard_conflict` (blocking)
 * - `budget_bloat` exceeding `maxActiveCharsCeiling` (blocking)
 * - `scope_overlap` (advisory)
 */
export function analyzeSeamsCandidateConflicts(params: {
  readonly candidatePatches: readonly SeamsAtomicTargetPatch[];
  readonly candidateReuseScope?: SeamsReuseScope;
  readonly activeRevisions: readonly SeamsActiveRevision[];
  readonly supersedesTargetIds?: readonly string[];
  readonly maxActiveCharsCeiling?: number;
  readonly basePolicy?: S2SoftHarnessPolicy;
}): SeamsConflictReport {
  const ceiling = Math.max(64, Math.floor(params.maxActiveCharsCeiling ?? DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS));
  const candScope = params.candidateReuseScope ?? SPACE_WIDE_DEFAULT_SCOPE;
  const candTargetIds = new Set(params.candidatePatches.map((p) => p.targetId));
  const supersededSet = new Set(params.supersedesTargetIds ?? []);

  const totalActiveCharsBefore = params.activeRevisions.reduce(
    (sum, r) => sum + measureSeamsPatchInjectedChars(r.patch),
    0,
  );
  const remainingActive = params.activeRevisions.filter(
    (r) => !candTargetIds.has(r.targetId) && !supersededSet.has(r.targetId),
  );
  const remainingChars = remainingActive.reduce((sum, r) => sum + measureSeamsPatchInjectedChars(r.patch), 0);
  const candChars = params.candidatePatches.reduce((sum, p) => sum + measureSeamsPatchInjectedChars(p), 0);
  const totalActiveCharsAfter = remainingChars + candChars;
  const estimatedActiveTokensAfter = Math.ceil(totalActiveCharsAfter / 3);

  const rawBasePolicy = params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const remainingKnobRevs = remainingActive.filter(
    (r): r is SeamsActiveRevision & { patch: Extract<SeamsAtomicTargetPatch, { kind: "soft_policy_knob" }> } =>
      r.patch.kind === "soft_policy_knob",
  );
  const candidateKnobPatches = params.candidatePatches.filter(
    (p): p is Extract<SeamsAtomicTargetPatch, { kind: "soft_policy_knob" }> => p.kind === "soft_policy_knob",
  );
  const materializedRemaining =
    remainingKnobRevs.length > 0
      ? buildPolicyOverrideFromKnobs(
          remainingKnobRevs.map((r) => ({ knobKey: r.patch.knobKey as SeamsSoftPolicyKnobKey, value: r.patch.value })),
          rawBasePolicy,
        )
      : { ok: true as const, policy: rawBasePolicy };
  const effectivePairBasePolicy = materializedRemaining.ok ? materializedRemaining.policy : rawBasePolicy;

  const conflicts: SeamsConflictItem[] = [];
  // L10: Intra-proposal pairwise conflict check when `candidatePatches.length > 1` (e.g. stagnation unfreeze)
  for (let i = 0; i < params.candidatePatches.length; i += 1) {
    const patchA = params.candidatePatches[i]!;
    for (let j = i + 1; j < params.candidatePatches.length; j += 1) {
      const patchB = params.candidatePatches[j]!;
      const syntheticPeer: SeamsActiveRevision = {
        id: `candidate_peer_${j}`,
        spaceId: "spc_candidate_pair",
        compartmentId: "cmp_candidate_pair",
        targetId: patchB.targetId,
        targetKind: patchB.kind,
        revision: 1,
        proposalId: "prop_candidate_pair",
        status: "active",
        patch: patchB,
        reuseScope: candScope,
        contributorBotIds: [],
        supersededByProposalId: null,
        retirementReason: null,
        retiredAtMs: null,
        createdAtMs: 0,
        updatedAtMs: 0,
      };
      const intraHit = compareDirectivePair({
        candPatch: patchA,
        candScope,
        activeRev: syntheticPeer,
        basePolicy: effectivePairBasePolicy,
      });
      if (intraHit) conflicts.push(intraHit);
    }
  }

  for (const candPatch of params.candidatePatches) {
    for (const activeRev of remainingActive) {
      const hit = compareDirectivePair({
        candPatch,
        candScope,
        activeRev,
        basePolicy: effectivePairBasePolicy,
      });
      if (hit) conflicts.push(hit);
    }
  }

  // Whole-set knob invariant check: catches both multi-knob interactions and broken supersession (e.g. superseding one half of a paired below-default knob)
  if (remainingKnobRevs.length > 0 || candidateKnobPatches.length > 0) {
    const fullKnobEval = buildPolicyOverrideFromKnobs(
      [
        ...remainingKnobRevs.map((r) => ({ knobKey: r.patch.knobKey as SeamsSoftPolicyKnobKey, value: r.patch.value })),
        ...candidateKnobPatches.map((p) => ({ knobKey: p.knobKey as SeamsSoftPolicyKnobKey, value: p.value })),
      ],
      rawBasePolicy,
    );
    const hasKnobHardConflict = conflicts.some(
      (c) =>
        c.severity === "hard_conflict" &&
        (c.candidateTargetId.startsWith("soft_policy_knob:") ||
          (c.conflictingTargetId?.startsWith("soft_policy_knob:") ?? false)),
    );
    if (!fullKnobEval.ok && !hasKnobHardConflict) {
      const affectedKnobRev = remainingKnobRevs[0] ?? null;
      conflicts.push({
        severity: "hard_conflict",
        candidateTargetId: params.candidatePatches[0]?.targetId ?? "unknown",
        conflictingTargetId: affectedKnobRev?.targetId ?? null,
        conflictingRevision: affectedKnobRev?.revision ?? null,
        reason: `Resulting active soft_policy_knob set violates policy invariant: ${fullKnobEval.message}`,
        suggestedResolution: affectedKnobRev ? "supersede" : "reject",
      });
    }
  }

  if (totalActiveCharsAfter > ceiling) {
    const largestActive = [...remainingActive].sort(
      (a, b) => measureSeamsPatchInjectedChars(b.patch) - measureSeamsPatchInjectedChars(a.patch),
    )[0];
    conflicts.push({
      severity: "budget_bloat",
      candidateTargetId: params.candidatePatches[0]?.targetId ?? "unknown",
      conflictingTargetId: largestActive?.targetId ?? null,
      conflictingRevision: largestActive?.revision ?? null,
      reason: `Active Space soft-harness footprint (${totalActiveCharsAfter} chars) exceeds ceiling (${ceiling} chars); supersede or retire stale clauses before promoting.`,
      suggestedResolution: largestActive ? "supersede" : "reject",
    });
  }

  const blocking = conflicts.some((c) => c.severity === "hard_conflict" || c.severity === "budget_bloat");
  return SeamsConflictReportSchema.parse({
    blocking,
    totalActiveCharsBefore,
    totalActiveCharsAfter,
    maxActiveCharsCeiling: ceiling,
    estimatedActiveTokensAfter,
    conflicts: conflicts.slice(0, 64),
  });
}

/** Computes pairwise conflict / overlap matrix across all currently `active` revisions in a Space (`GET /seams/governance`). */
export function analyzeActiveSeamsConflictMatrix(params: {
  readonly activeRevisions: readonly SeamsActiveRevision[];
  readonly maxActiveCharsCeiling?: number;
  readonly basePolicy?: S2SoftHarnessPolicy;
}): SeamsConflictReport {
  const ceiling = Math.max(64, Math.floor(params.maxActiveCharsCeiling ?? DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS));
  const totalChars = params.activeRevisions.reduce((sum, r) => sum + measureSeamsPatchInjectedChars(r.patch), 0);
  const rawBasePolicy = params.basePolicy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const activeKnobRevs = params.activeRevisions.filter(
    (r): r is SeamsActiveRevision & { patch: Extract<SeamsAtomicTargetPatch, { kind: "soft_policy_knob" }> } =>
      r.patch.kind === "soft_policy_knob",
  );
  const activeKnobEval =
    activeKnobRevs.length > 0
      ? buildPolicyOverrideFromKnobs(
          activeKnobRevs.map((r) => ({ knobKey: r.patch.knobKey as SeamsSoftPolicyKnobKey, value: r.patch.value })),
          rawBasePolicy,
        )
      : { ok: true as const, policy: rawBasePolicy };
  const effectiveBasePolicy = activeKnobEval.ok ? activeKnobEval.policy : rawBasePolicy;
  const conflicts: SeamsConflictItem[] = [];

  for (let i = 0; i < params.activeRevisions.length; i += 1) {
    const a = params.activeRevisions[i]!;
    for (let j = i + 1; j < params.activeRevisions.length; j += 1) {
      const b = params.activeRevisions[j]!;
      const hit = compareDirectivePair({
        candPatch: a.patch,
        candScope: a.reuseScope,
        activeRev: b,
        basePolicy: effectiveBasePolicy,
      });
      if (hit) conflicts.push(hit);
    }
  }

  const hasActiveKnobHardConflict = conflicts.some(
    (c) =>
      c.severity === "hard_conflict" &&
      (c.candidateTargetId.startsWith("soft_policy_knob:") ||
        (c.conflictingTargetId?.startsWith("soft_policy_knob:") ?? false)),
  );
  if (!activeKnobEval.ok && activeKnobRevs.length > 0 && !hasActiveKnobHardConflict) {
    conflicts.push({
      severity: "hard_conflict",
      candidateTargetId: activeKnobRevs[0]!.targetId,
      conflictingTargetId: activeKnobRevs[1]?.targetId ?? activeKnobRevs[0]!.targetId,
      conflictingRevision: activeKnobRevs[1]?.revision ?? activeKnobRevs[0]!.revision,
      reason: `Active soft_policy_knob set violates policy invariant: ${activeKnobEval.message}`,
      suggestedResolution: "supersede",
    });
  }

  if (totalChars > ceiling && params.activeRevisions.length > 0) {
    const largest = [...params.activeRevisions].sort(
      (a, b) => measureSeamsPatchInjectedChars(b.patch) - measureSeamsPatchInjectedChars(a.patch),
    )[0]!;
    conflicts.push({
      severity: "budget_bloat",
      candidateTargetId: largest.targetId,
      conflictingTargetId: largest.targetId,
      conflictingRevision: largest.revision,
      reason: `Active Space soft-harness footprint (${totalChars} chars) exceeds ceiling (${ceiling} chars).`,
      suggestedResolution: "supersede",
    });
  }

  return SeamsConflictReportSchema.parse({
    blocking: conflicts.some((c) => c.severity === "hard_conflict" || c.severity === "budget_bloat"),
    totalActiveCharsBefore: totalChars,
    totalActiveCharsAfter: totalChars,
    maxActiveCharsCeiling: ceiling,
    estimatedActiveTokensAfter: Math.ceil(totalChars / 3),
    conflicts: conflicts.slice(0, 64),
  });
}

/**
 * ProvGauge-inspired deterministic aging & Token-ROI evaluator across a Space's `active` revisions (`P3-B`).
 * Human-pinned anchor revisions (`pinnedByHuman === true`) NEVER auto-retire (`shouldRetire === false`,
 * `status === "protected_anchor"`), while still surfacing `advisoryRetirementStatus` if degraded.
 */
export function evaluateSeamsAgingCandidates(params: {
  readonly activeRevisions: readonly SeamsActiveRevision[];
  readonly telemetryByTargetRevision: ReadonlyMap<string, SeamsRevisionTelemetry>;
  readonly policy?: Partial<SeamsAgingPolicy>;
  readonly nowMs: number;
}): SeamsRevisionHealthVerdict[] {
  const policy = SeamsAgingPolicySchema.parse(params.policy ?? {});
  const verdicts: SeamsRevisionHealthVerdict[] = [];

  for (const rev of params.activeRevisions) {
    const key = `${rev.targetId}\0${rev.revision}`;
    const tel = params.telemetryByTargetRevision.get(key);
    const appliedTurns = tel?.appliedTurns ?? 0;
    const consecutiveUnappliedTurns = tel?.consecutiveUnappliedTurns ?? 0;
    const lastAppliedAtMs = tel?.lastAppliedAtMs ?? null;
    const totalInputTokens = tel?.totalInputTokens ?? 0;
    const totalOutputTokens = tel?.totalOutputTokens ?? 0;
    const baselineInputTokensAvg = tel?.baselineInputTokensAvg ?? 0;
    const baselineOutputTokensAvg = tel?.baselineOutputTokensAvg ?? 0;
    const userOverrideCount = tel?.userOverrideCount ?? 0;
    const consecutiveOverrideCount = tel?.consecutiveOverrideCount ?? 0;
    const positiveOutcomeCount = tel?.positiveOutcomeCount ?? 0;
    const pinnedByHuman = tel?.pinnedByHuman === true;
    const injectedChars = measureSeamsPatchInjectedChars(rev.patch);

    const overrideRatio = appliedTurns > 0 ? Math.min(1, userOverrideCount / appliedTurns) : 0;
    const avgTotalTokensPerTurn =
      appliedTurns > 0 ? Number(((totalInputTokens + totalOutputTokens) / appliedTurns).toFixed(2)) : 0;
    const baselineTotalTokensAvg = Number((baselineInputTokensAvg + baselineOutputTokensAvg).toFixed(2));
    const avgTokenDeltaPerTurn =
      appliedTurns > 0 && baselineTotalTokensAvg > 0
        ? Number((avgTotalTokensPerTurn - baselineTotalTokensAvg).toFixed(2))
        : 0;

    const activeAgeMs = Math.max(0, params.nowMs - rev.createdAtMs);
    const idleSinceLastUseMs =
      lastAppliedAtMs !== null ? Math.max(0, params.nowMs - lastAppliedAtMs) : activeAgeMs;

    let candidateRetireStatus: SeamsRevisionRetirementStatus | null = null;
    let reason = "Active revision is within healthy adoption, override, and token-ROI bounds.";

    // 1. User override / rework rejection takes highest priority
    if (consecutiveOverrideCount >= policy.maxConsecutiveOverrides) {
      candidateRetireStatus = "retire_user_overridden";
      reason = `Consecutive user overrides (${consecutiveOverrideCount}) reached threshold (${policy.maxConsecutiveOverrides}).`;
    } else if (
      appliedTurns >= policy.minTurnsForOverrideRatio &&
      overrideRatio >= policy.maxOverrideRatio
    ) {
      candidateRetireStatus = "retire_user_overridden";
      reason = `User override ratio (${Math.round(overrideRatio * 100)}% across ${appliedTurns} turns) reached threshold (${Math.round(policy.maxOverrideRatio * 100)}%).`;
    }

    // 2. ProvGauge low/negative Token-ROI check
    if (!candidateRetireStatus && appliedTurns >= policy.minTurnsForLowRoi && baselineTotalTokensAvg > 0) {
      const bloatRatio = avgTotalTokensPerTurn / baselineTotalTokensAvg;
      const lacksNetPositiveAdoption = positiveOutcomeCount <= userOverrideCount;
      const severeTokenBloat =
        bloatRatio >= policy.maxTokenBloatRatio &&
        avgTokenDeltaPerTurn >= policy.minExtraTokensPerTurnForLowRoi;
      if (severeTokenBloat && (lacksNetPositiveAdoption || bloatRatio >= policy.maxTokenBloatRatio * 1.25)) {
        candidateRetireStatus = "retire_low_roi";
        reason = `Average turn tokens (${avgTotalTokensPerTurn}) bloated ${bloatRatio.toFixed(2)}x (+${avgTokenDeltaPerTurn} tokens/turn) over baseline (${baselineTotalTokensAvg}) across ${appliedTurns} turns.`;
      }
    }

    // 3. Stale / zero-hit check (wall-clock window since creation/restoration/last-use OR consecutive unapplied Space turns)
    if (!candidateRetireStatus) {
      if (idleSinceLastUseMs >= policy.staleWindowMs) {
        candidateRetireStatus = "retire_stale";
        reason =
          appliedTurns === 0 && lastAppliedAtMs === null
            ? `Active for ${Math.floor(activeAgeMs / 86_400_000)}d with 0 applied turns (staleWindow=${Math.floor(policy.staleWindowMs / 86_400_000)}d).`
            : `Idle for ${Math.floor(idleSinceLastUseMs / 86_400_000)}d since last applied/restored window (staleWindow=${Math.floor(policy.staleWindowMs / 86_400_000)}d).`;
      } else if (consecutiveUnappliedTurns >= policy.maxConsecutiveUnappliedTurns) {
        candidateRetireStatus = "retire_stale";
        reason = `Unapplied for ${consecutiveUnappliedTurns} consecutive Space turns (threshold=${policy.maxConsecutiveUnappliedTurns}).`;
      }
    }

    if (pinnedByHuman) {
      verdicts.push(
        SeamsRevisionHealthVerdictSchema.parse({
          targetId: rev.targetId,
          revision: rev.revision,
          status: "protected_anchor",
          pinnedByHuman: true,
          shouldRetire: false,
          advisoryRetirementStatus: candidateRetireStatus,
          appliedTurns,
          consecutiveUnappliedTurns,
          userOverrideCount,
          consecutiveOverrideCount,
          positiveOutcomeCount,
          overrideRatio: Number(overrideRatio.toFixed(4)),
          avgTotalTokensPerTurn,
          baselineTotalTokensAvg,
          avgTokenDeltaPerTurn,
          injectedChars,
          reason: candidateRetireStatus
            ? `Pinned human anchor protected from auto-retirement (advisory=${candidateRetireStatus}: ${reason})`
            : "Pinned by human as protected Space anchor.",
        }),
      );
      continue;
    }

    if (candidateRetireStatus) {
      verdicts.push(
        SeamsRevisionHealthVerdictSchema.parse({
          targetId: rev.targetId,
          revision: rev.revision,
          status: candidateRetireStatus,
          pinnedByHuman: false,
          shouldRetire: true,
          advisoryRetirementStatus: candidateRetireStatus,
          appliedTurns,
          consecutiveUnappliedTurns,
          userOverrideCount,
          consecutiveOverrideCount,
          positiveOutcomeCount,
          overrideRatio: Number(overrideRatio.toFixed(4)),
          avgTotalTokensPerTurn,
          baselineTotalTokensAvg,
          avgTokenDeltaPerTurn,
          injectedChars,
          reason,
        }),
      );
      continue;
    }

    const isWatch =
      consecutiveOverrideCount > 0 ||
      consecutiveUnappliedTurns >= Math.ceil(policy.maxConsecutiveUnappliedTurns * 0.6) ||
      (baselineTotalTokensAvg > 0 && avgTokenDeltaPerTurn >= policy.minExtraTokensPerTurnForLowRoi);

    verdicts.push(
      SeamsRevisionHealthVerdictSchema.parse({
        targetId: rev.targetId,
        revision: rev.revision,
        status: isWatch ? "watch" : "healthy",
        pinnedByHuman: false,
        shouldRetire: false,
        advisoryRetirementStatus: null,
        appliedTurns,
        consecutiveUnappliedTurns,
        userOverrideCount,
        consecutiveOverrideCount,
        positiveOutcomeCount,
        overrideRatio: Number(overrideRatio.toFixed(4)),
        avgTotalTokensPerTurn,
        baselineTotalTokensAvg,
        avgTokenDeltaPerTurn,
        injectedChars,
        reason: isWatch ? "Under observation due to recent user override, low trigger frequency, or positive token delta." : reason,
      }),
    );
  }

  return verdicts;
}
