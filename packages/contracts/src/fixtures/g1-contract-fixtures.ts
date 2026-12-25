import { G1_C1_RECONCILE_FIXTURES, G1_FIXTURE_T0, type ThreadLedgerGoldenCase } from "./g1-c1-reconcile-fixtures.ts";
import { G1_C2_DETACHED_OUTBOX_FIXTURES } from "./g1-c2-outbox-fixtures.ts";
import {
  G1_B02_D3_TAINT_COGNITION_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_C4_NOTE_SURFACE_FIXTURES,
  G1_C5_RELAY_DRAFT_FIXTURES,
} from "./g1-c3-c5-fixtures.ts";

// ============================================================================
// Silan G1 Deterministic Browser-Safe Contract Fixtures Barrel (`./fixtures`)
// Zero Node dependencies; consumed directly by BE-W1, FE-W1, and Studio examples.
// ============================================================================

export {
  G1_B02_D3_TAINT_COGNITION_FIXTURES,
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_C4_NOTE_SURFACE_FIXTURES,
  G1_C5_RELAY_DRAFT_FIXTURES,
  G1_FIXTURE_T0,
  type ThreadLedgerGoldenCase,
};

export const G1_CONTRACT_FIXTURES = {
  c1: G1_C1_RECONCILE_FIXTURES,
  c2: G1_C2_DETACHED_OUTBOX_FIXTURES,
  c3: G1_C3_WORKSPACE_GRANTS_FIXTURES,
  c4: G1_C4_NOTE_SURFACE_FIXTURES,
  b02AndD3: G1_B02_D3_TAINT_COGNITION_FIXTURES,
  c5Drafts: G1_C5_RELAY_DRAFT_FIXTURES,
} as const;
