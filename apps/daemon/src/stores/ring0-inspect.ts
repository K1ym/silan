import { DatabaseSync } from "node:sqlite";
import type { HoldShredState } from "../../../../packages/kernel/src/index.ts";

export interface KernelEffectListRow {
  effect_id: string;
  port_id: string;
  declared_class: string;
  effective_class: string;
  state: string;
  sink_id: string;
  target_path: string | null;
  pre_hash: string | null;
  post_hash: string | null;
  authorize_epoch: number;
  exec_expires_wall_ms: number;
  outcome_detail: string | null;
}

export function inspectRing0RecordCompartment(kernelDbPath: string, recordId: string): string | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb.prepare(`SELECT compartment FROM records WHERE id = ?`).get(recordId) as
      | { compartment: string }
      | undefined;
    return row ? row.compartment : null;
  } finally {
    roDb.close();
  }
}

export function inspectRing0CompartmentRecords(
  kernelDbPath: string,
  compartmentId: string,
): Array<{ id: string; holdShredState: HoldShredState; activeHolds: number }> {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const rows = roDb
      .prepare(
        `SELECT r.id, r.hold_shred_state,
           (SELECT COUNT(*) FROM holds h WHERE h.record_id = r.id AND h.active = 1) AS active_holds
         FROM records r WHERE r.compartment = ? ORDER BY r.seq ASC`,
      )
      .all(compartmentId) as Array<{ id: string; hold_shred_state: HoldShredState; active_holds: number }>;
    return rows.map((r) => ({
      id: r.id,
      holdShredState: r.hold_shred_state,
      activeHolds: Number(r.active_holds),
    }));
  } finally {
    roDb.close();
  }
}

export function inspectRing0Hold(
  kernelDbPath: string,
  holdId: string,
): { holdId: string; recordId: string; compartment: string; holder: string; active: boolean } | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb
      .prepare(
        `SELECT h.hold_id, h.record_id, h.holder, h.active, r.compartment
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.hold_id = ?`,
      )
      .get(holdId) as
      | { hold_id: string; record_id: string; holder: string; active: number; compartment: string }
      | undefined;
    if (!row) return null;
    return {
      holdId: row.hold_id,
      recordId: row.record_id,
      compartment: row.compartment,
      holder: row.holder,
      active: row.active === 1,
    };
  } finally {
    roDb.close();
  }
}

export function inspectRing0AuditSummary(
  kernelDbPath: string,
  limit = 50,
): {
  effects: Array<{
    effectId: string;
    state: string;
    effectiveClass: string;
    sinkId: string;
    targetPath: string | null;
    authorizeEpoch: number | null;
    outcomeDetail: string | null;
  }>;
  activeHoldsByCompartment: Record<string, number>;
} {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const effectRows = roDb
      .prepare(
        `SELECT effect_id, state, effective_class, sink_id, target_path, authorize_epoch, outcome_detail
         FROM effects ORDER BY rowid DESC LIMIT ?`,
      )
      .all(safeLimit) as Array<Record<string, unknown>>;
    const holdRows = roDb
      .prepare(
        `SELECT r.compartment, COUNT(*) AS cnt
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.active = 1
         GROUP BY r.compartment`,
      )
      .all() as Array<{ compartment: string; cnt: number }>;
    const activeHoldsByCompartment: Record<string, number> = {};
    for (const h of holdRows) activeHoldsByCompartment[h.compartment] = Number(h.cnt);
    return {
      effects: effectRows.map((r) => ({
        effectId: String(r.effect_id),
        state: String(r.state),
        effectiveClass: String(r.effective_class),
        sinkId: String(r.sink_id),
        targetPath: r.target_path != null ? String(r.target_path) : null,
        authorizeEpoch: typeof r.authorize_epoch === "number" ? r.authorize_epoch : null,
        outcomeDetail: r.outcome_detail != null ? String(r.outcome_detail) : null,
      })),
      activeHoldsByCompartment,
    };
  } finally {
    roDb.close();
  }
}

/**
 * Read-only query over Ring-0 `effects` table strictly omitting `tmp_path`.
 */
export function listRing0EffectRows(
  kernelDbPath: string,
  opts: { states?: readonly string[] | null; limit: number },
): KernelEffectListRow[] {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    if (opts.states && opts.states.length > 0) {
      const ph = opts.states.map(() => "?").join(", ");
      const sql = `SELECT effect_id, port_id, declared_class, effective_class, state, sink_id, target_path,
                          pre_hash, post_hash, authorize_epoch, exec_expires_wall_ms, outcome_detail
                   FROM effects WHERE state IN (${ph}) ORDER BY rowid DESC LIMIT ?`;
      return roDb.prepare(sql).all(...opts.states, opts.limit) as unknown as KernelEffectListRow[];
    }
    const sql = `SELECT effect_id, port_id, declared_class, effective_class, state, sink_id, target_path,
                        pre_hash, post_hash, authorize_epoch, exec_expires_wall_ms, outcome_detail
                 FROM effects ORDER BY rowid DESC LIMIT ?`;
    return roDb.prepare(sql).all(opts.limit) as unknown as KernelEffectListRow[];
  } finally {
    roDb.close();
  }
}
