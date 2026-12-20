import type { SpaceCapabilities } from "../../../contracts/src/index.ts";
import { SpaceCapabilitiesSchema } from "../../../contracts/src/index.ts";

export interface SpaceRecipeTemplate {
  readonly id: string;
  readonly label: string;
  readonly audience: string;
  readonly summary: string;
  readonly capabilities: SpaceCapabilities;
}

/**
 * Domain-neutral starter Space capability presets (`F-06.04`).
 * Profession/workflow specifics live strictly here in Ring-2 templates—never in core contracts (`BOUNDARY-4`).
 */
export const STARTER_SPACE_RECIPES: readonly SpaceRecipeTemplate[] = [
  {
    id: "writer-editorial",
    label: "Editorial & Research Writing",
    audience: "Writers, journalists, and independent researchers",
    summary: "Checklist citation verification and clean-room fresh-eyes editorial review with zero local folder requirement.",
    capabilities: SpaceCapabilitiesSchema.parse({
      verificationRecipes: [
        {
          id: "rec_writer_citations",
          label: "Verify primary citations and tone",
          description: "Confirm every factual claim links to a primary source and matches calm editorial voice.",
          kind: "checklist",
          assertions: [
            "Every factual claim cites a verifiable primary source or dated note",
            "Quotes are verbatim and attributed accurately",
            "No private contact details or unpublished credentials appear in draft",
          ],
          requireHardSandbox: true,
          timeoutMs: 30_000,
        },
      ],
      reviewRecipes: [
        {
          id: "rev_writer_fresh_eyes",
          label: "Fresh-Eyes Reader Pass",
          recipeTag: "fresh-eyes-reader",
          instructionTemplate:
            "Read this draft without prior context. Flag unclear transitions, unsupported claims, and structural gaps.",
          mask: {
            maskPaths: true,
            maskIdentityHeaders: true,
            stripPatterns: [],
            sealBeforeReveal: true,
          },
          requiredBeforePublish: true,
        },
      ],
      remoteComputeGates: [],
    }),
  },
  {
    id: "local-shop-ops",
    label: "Shop & Cafe Operations",
    audience: "Cafe owners, small shop operators, and local service teams",
    summary: "Menu/pricing checklist verification, isolated margin recalculation script, and clear customer copy review.",
    capabilities: SpaceCapabilitiesSchema.parse({
      verificationRecipes: [
        {
          id: "rec_shop_menu_check",
          label: "Menu pricing & allergen checklist",
          description: "Verify seasonal prices, allergen labels, and supplier lead times before posting updates.",
          kind: "checklist",
          assertions: [
            "Updated menu prices match current supplier cost sheet",
            "Allergen notices are present for every new item",
            "Customer-facing copy excludes internal wholesale rates",
          ],
          requireHardSandbox: true,
          timeoutMs: 30_000,
        },
        {
          id: "rec_shop_margin_calc",
          label: "Isolated margin recalculation",
          description: "Run a local margin verification script inside the minimal-root network-off sandbox.",
          kind: "sandbox_command",
          commandArgv: ["node", "scripts/check-margins.mjs"],
          requireHardSandbox: true,
          timeoutMs: 15_000,
        },
      ],
      reviewRecipes: [
        {
          id: "rev_shop_customer_clarity",
          label: "Customer Notice Clarity Review",
          recipeTag: "fresh-eyes-reader",
          instructionTemplate:
            "Review this customer notice as a first-time visitor. Identify ambiguous dates, prices, or policies.",
          mask: {
            maskPaths: true,
            maskIdentityHeaders: true,
            stripPatterns: [],
            sealBeforeReveal: true,
          },
          requiredBeforePublish: false,
        },
      ],
      remoteComputeGates: [],
    }),
  },
  {
    id: "ops-analyst",
    label: "Financial & Operations Analysis",
    audience: "Analysts, planners, and operations leads",
    summary: "Artifact schema checks, assumption checklists, and blind methodological audit.",
    capabilities: SpaceCapabilitiesSchema.parse({
      verificationRecipes: [
        {
          id: "rec_analyst_model_checks",
          label: "Spreadsheet & assumption sanity check",
          kind: "checklist",
          assertions: [
            "All currency units and date windows are explicitly labeled",
            "Sensitivity bounds cover base, conservative, and downside scenarios",
            "Source dataset timestamps are recorded",
          ],
          requireHardSandbox: true,
          timeoutMs: 30_000,
        },
      ],
      reviewRecipes: [
        {
          id: "rev_analyst_blind_audit",
          label: "Blind Methodology Audit",
          recipeTag: "blind-audit",
          instructionTemplate:
            "Audit these assumptions and calculations independently for hidden biases, unit mismatches, or missing edge cases.",
          mask: {
            maskPaths: true,
            maskIdentityHeaders: true,
            stripPatterns: [],
            sealBeforeReveal: true,
          },
          requiredBeforePublish: true,
        },
      ],
      remoteComputeGates: [],
    }),
  },
  {
    id: "software-repo",
    label: "Software Repository",
    audience: "Software engineers and open-source maintainers",
    summary: "Isolated VCS worktree workflow, sandboxed verification command, and blind code audit.",
    capabilities: SpaceCapabilitiesSchema.parse({
      verificationRecipes: [
        {
          id: "rec_repo_verify",
          label: "Sandboxed verification script",
          description: "Execute repository verification script in a hard-isolated, network-off sandbox.",
          kind: "sandbox_command",
          commandArgv: ["node", "scripts/verify.mjs"],
          requireHardSandbox: true,
          timeoutMs: 60_000,
        },
      ],
      reviewRecipes: [
        {
          id: "rev_repo_blind_audit",
          label: "Blind Diff Audit",
          recipeTag: "blind-audit",
          instructionTemplate:
            "Inspect this isolated diff for security regressions, boundary violations, and missing error paths.",
          mask: {
            maskPaths: true,
            maskIdentityHeaders: true,
            stripPatterns: [],
            sealBeforeReveal: true,
          },
          requiredBeforePublish: false,
        },
      ],
      remoteComputeGates: [],
      worktreeIsolation: {
        enabled: true,
        strategy: "vcs_worktree",
        requireCleanDiffBeforeMerge: true,
        requireOutboundLeakFirewall: true,
      },
    }),
  },
];

export function listStarterSpaceRecipes(): readonly SpaceRecipeTemplate[] {
  return STARTER_SPACE_RECIPES;
}

export function getStarterSpaceRecipe(templateId: string): SpaceRecipeTemplate | undefined {
  return STARTER_SPACE_RECIPES.find((t) => t.id === templateId);
}
