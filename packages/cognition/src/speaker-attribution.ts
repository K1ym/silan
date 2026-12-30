// ============================================================================
// Ring-1.5 Structural Speaker Identity Helpers
// Pure structural `actor:<actorId>` tag helpers for multi-speaker Spaces.
// Semantic speaker attribution (third-party quotes, reported speech, casual
// self-intentions vs. accountable commitments) belongs strictly to the semantic
// memory judge, never hardcoded regex wordlists.
// ============================================================================

/** Extracts normalized `actor:<id>` speaker tag from memory tags when present. */
export function extractSpeakerActorTag(tags?: readonly string[]): string | null {
  if (!tags || tags.length === 0) return null;
  for (const raw of tags) {
    const t = raw.trim();
    if (t.startsWith("actor:") && t.length > "actor:".length) {
      return t.toLowerCase();
    }
  }
  return null;
}

/** True when two tag lists carry explicit, non-equal `actor:*` speaker identities. */
export function areDisjointSpeakerActors(tagsA?: readonly string[], tagsB?: readonly string[]): boolean {
  const actorA = extractSpeakerActorTag(tagsA);
  const actorB = extractSpeakerActorTag(tagsB);
  return actorA !== null && actorB !== null && actorA !== actorB;
}
