import type { DatabaseSync } from "node:sqlite";
import { PreferenceSampleSetSchema, type PreferenceSampleSet } from "../../../../packages/contracts/src/index.ts";

export function initPreferenceSampleSetsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS preference_sample_sets (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pref_sample_sets_compartment ON preference_sample_sets(compartment_id);
  `);
}

export function purgeCompartmentPreferenceSampleSetsInTx(db: DatabaseSync, compartmentId: string): number {
  const res = db.prepare(`DELETE FROM preference_sample_sets WHERE compartment_id = ?`).run(compartmentId);
  return Number(res.changes);
}

export function insertPreferenceSampleSetInDb(db: DatabaseSync, sampleSet: PreferenceSampleSet): void {
  initPreferenceSampleSetsSchema(db);
  db.prepare(
    `INSERT INTO preference_sample_sets(id, space_id, compartment_id, payload_json, created_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(sampleSet.id, sampleSet.spaceId, sampleSet.compartmentId, JSON.stringify(sampleSet), sampleSet.createdAtMs);
}

export function getPreferenceSampleSetInDb(
  db: DatabaseSync,
  sampleSetId: string,
  spaceId: string,
): PreferenceSampleSet | null {
  initPreferenceSampleSetsSchema(db);
  const row = db
    .prepare(`SELECT payload_json FROM preference_sample_sets WHERE id = ? AND space_id = ?`)
    .get(sampleSetId, spaceId) as { payload_json: string } | undefined;
  if (!row) return null;
  return PreferenceSampleSetSchema.parse(JSON.parse(row.payload_json));
}
