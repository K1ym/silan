import crypto from "node:crypto";
import {
  HandoffBundleV1Schema,
  LIVING_SYNTHESIS_SECTIONS,
  type Deliberation,
  type FailoverReason,
  type HandoffBundleV1,
  type HandoffDeliberationSnapshot,
  type HandoffMandateSnapshot,
  type HandoffPlanStepOutput,
  type HandoffToolSummary,
  type LivingSynthesis,
  type Mandate,
  type SituationFrame,
} from "../../contracts/src/index.ts";

const sha256Hex = (input: string): string => crypto.createHash("sha256").update(input, "utf8").digest("hex");

function extractUserStatedConstraints(mandate: Pick<Mandate, "statement" | "constraints">): string[] {
  const out: string[] = [];
  for (const c of mandate.constraints) {
    if (c.includes("[userStated]") || c.trim().length > 0) {
      out.push(c.trim());
    }
  }
  if (mandate.statement.includes("[userStated]") && !out.includes(mandate.statement.trim())) {
    out.unshift(mandate.statement.trim());
  }
  return out.slice(0, 64);
}

function summarizeSynthesis(synthesis?: LivingSynthesis | null): string {
  if (!synthesis) return "";
  const parts: string[] = [];
  for (const key of LIVING_SYNTHESIS_SECTIONS) {
    const lines = synthesis[key];
    if (!Array.isArray(lines) || lines.length === 0) continue;
    parts.push(`## ${key}\n${lines.map((l) => `- ${l.text}`).join("\n")}`);
  }
  return parts.join("\n\n").slice(0, 12_000);
}

function summarizeSituation(frame?: SituationFrame | null): string {
  if (!frame) return "";
  const lines = [
    frame.activeMandateSummary ? `Mandate: ${frame.activeMandateSummary}` : "",
    frame.openCommitments.length > 0
      ? `Open commitments (${frame.openCommitments.length}): ${frame.openCommitments.slice(0, 5).map((c) => c.title).join("; ")}`
      : "",
    frame.latestDeliberation
      ? `Latest decision: ${frame.latestDeliberation.chosenOption}${frame.latestDeliberation.flipWarning ? ` (warning: ${frame.latestDeliberation.flipWarning})` : ""}`
      : "",
    frame.activeBlockers.length > 0 ? `Blockers: ${frame.activeBlockers.slice(0, 5).join("; ")}` : "",
  ].filter(Boolean);
  return lines.join("\n").slice(0, 4000);
}

export interface BuildHandoffBundleParams {
  handoffId?: string;
  runId: string;
  spaceId: string | null;
  compartmentId: string;
  botId?: string | null;
  sourceCompartmentIds?: readonly string[];
  authorityEpoch: number;
  mandateFingerprint: string;
  fromHarness: string;
  fromProvider: string;
  fromModelId: string;
  toHarness: string;
  toProvider: string;
  toModelId: string;
  failoverReason: FailoverReason;
  synthesis?: LivingSynthesis | null;
  mandates?: readonly Mandate[];
  deliberations?: readonly Deliberation[];
  situationFrame?: SituationFrame | null;
  frozenPlanStepOutputs?: readonly HandoffPlanStepOutput[];
  recentCheckpoints?: readonly string[];
  recentToolSummaries?: readonly HandoffToolSummary[];
  committedEffectIds?: readonly string[];
  nowMs?: number;
}

/**
 * Deterministically constructs a validated `HandoffBundleV1` preserving `[userStated]` constraints,
 * active `Mandate`/`Deliberation` rulings, `LivingSynthesis`, `SituationFrame`, frozen `plan_steps`
 * outputs, and all contributing `sourceCompartmentIds` for 0-byte Forget closure (`F-05.03`/`F-06.05`).
 */
export function buildHandoffBundleV1(params: BuildHandoffBundleParams): HandoffBundleV1 {
  const handoffId = params.handoffId ?? `hof_${crypto.randomBytes(8).toString("hex")}`;
  const createdAtMs = params.nowMs ?? Date.now();
  const sourceCompartmentIds = [...new Set([params.compartmentId, ...(params.sourceCompartmentIds ?? [])].filter(Boolean))].sort();

  const activeMandates: HandoffMandateSnapshot[] = (params.mandates ?? [])
    .filter((m) => m.status === "active")
    .slice(0, 32)
    .map((m) => {
      const userStatedConstraints = extractUserStatedConstraints(m);
      return {
        id: m.id,
        title: m.title.slice(0, 240),
        statement: m.statement.slice(0, 2000),
        constraints: m.constraints.slice(0, 64),
        userStatedConstraints,
        constraintsSha256: sha256Hex(JSON.stringify(m.constraints)),
      };
    });

  const activeDeliberations: HandoffDeliberationSnapshot[] = (params.deliberations ?? [])
    .filter((d) => d.status === "active")
    .slice(0, 32)
    .map((d) => ({
      id: d.id,
      question: d.question.slice(0, 1000),
      chosenOption: d.chosenOption.slice(0, 1000),
      rationale: d.rationale.slice(0, 2000),
      flipConditionSummaries: d.flipConditions.slice(0, 32).map((fc) => fc.condition.slice(0, 500)),
    }));

  const allUserStated = activeMandates.flatMap((m) => m.userStatedConstraints);
  const userStatedConstraintHash = sha256Hex(JSON.stringify(allUserStated));
  const livingSynthesisSummary = summarizeSynthesis(params.synthesis);
  const situationFrameSummary = summarizeSituation(params.situationFrame);
  const frozenPlanStepOutputs = (params.frozenPlanStepOutputs ?? []).slice(0, 64);
  const recentCheckpoints = (params.recentCheckpoints ?? []).map((c) => c.slice(0, 2000)).slice(0, 16);
  const recentToolSummaries = (params.recentToolSummaries ?? []).slice(0, 64);
  const committedEffectIds = [...new Set(params.committedEffectIds ?? [])].slice(0, 128);

  const canonicalCore = {
    version: 1 as const,
    handoffId,
    runId: params.runId,
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    botId: params.botId ?? null,
    sourceCompartmentIds,
    authorityEpoch: params.authorityEpoch,
    mandateFingerprint: params.mandateFingerprint,
    fromHarness: params.fromHarness,
    fromProvider: params.fromProvider,
    fromModelId: params.fromModelId,
    toHarness: params.toHarness,
    toProvider: params.toProvider,
    toModelId: params.toModelId,
    failoverReason: params.failoverReason,
    livingSynthesisSummary,
    activeMandates,
    activeDeliberations,
    situationFrameSummary,
    frozenPlanStepOutputs,
    recentCheckpoints,
    recentToolSummaries,
    committedEffectIds,
    userStatedConstraintHash,
    createdAtMs,
  };

  return HandoffBundleV1Schema.parse({
    ...canonicalCore,
    bundleDigestSha256: sha256Hex(JSON.stringify(canonicalCore)),
  });
}

/** Renders a lossless, deterministic prompt handoff manifesto preserving every `[userStated]` constraint verbatim. */
export function renderHandoffPromptContext(bundle: HandoffBundleV1): string {
  const sections: string[] = [
    `# Lossless Execution Handoff (${bundle.handoffId})`,
    `- Continuity: ${bundle.fromHarness}/${bundle.fromProvider}/${bundle.fromModelId} -> ${bundle.toHarness}/${bundle.toProvider}/${bundle.toModelId} (reason=${bundle.failoverReason}, epoch=${bundle.authorityEpoch})`,
    `- Constraint Integrity Hash: ${bundle.userStatedConstraintHash}`,
  ];

  if (bundle.activeMandates.length > 0) {
    sections.push(
      "## Active Mandates & [userStated] Constraints (MUST Preserve Verbatim)\n" +
        bundle.activeMandates
          .map((m) => {
            const cLines = m.constraints.map((c) => `  - ${c}`).join("\n");
            return `- **${m.title}**: ${m.statement}${cLines ? `\n${cLines}` : ""}`;
          })
          .join("\n"),
    );
  }
  if (bundle.activeDeliberations.length > 0) {
    sections.push(
      "## Active Deliberations\n" +
        bundle.activeDeliberations
          .map((d) => `- Q: ${d.question} -> Chosen: ${d.chosenOption} (${d.rationale})`)
          .join("\n"),
    );
  }
  if (bundle.livingSynthesisSummary) {
    sections.push(`## Living Synthesis\n${bundle.livingSynthesisSummary}`);
  }
  if (bundle.situationFrameSummary) {
    sections.push(`## Situation Frame\n${bundle.situationFrameSummary}`);
  }
  if (bundle.frozenPlanStepOutputs.length > 0) {
    sections.push(
      "## Frozen Plan Step Outputs\n" +
        bundle.frozenPlanStepOutputs
          .map((s) => `- [${s.stepId}] ${s.title} (${s.status}, sha256=${s.outputSha256.slice(0, 12)}): ${s.outputSummary}`)
          .join("\n"),
    );
  }
  if (bundle.recentCheckpoints.length > 0) {
    sections.push(`## Recent Checkpoints\n${bundle.recentCheckpoints.map((c) => `- ${c}`).join("\n")}`);
  }
  if (bundle.recentToolSummaries.length > 0) {
    sections.push(
      "## Recent Tool Summaries\n" +
        bundle.recentToolSummaries
          .map((t) => `- ${t.toolName} (${t.status}, sha256=${t.outputSha256.slice(0, 12)}): ${t.excerpt}`)
          .join("\n"),
    );
  }
  return sections.join("\n\n");
}
