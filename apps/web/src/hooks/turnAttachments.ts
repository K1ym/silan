import type { LifecycleState, RuntimeTextAttachmentInput } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { AttachedChip, BotRecord, Persona, SpaceNote } from "@/types/domain";

export type SpaceScopeMeta = { id: string; lifecycleState?: LifecycleState; archived?: boolean };
export type NoteResolutionScope = {
  allowedSpaceIds?: readonly string[];
  spaces?: readonly SpaceScopeMeta[];
  speaker?: Persona;
  bots?: readonly BotRecord[];
};
export type ResolvedNoteAttachment = { noteId: string; title: string; markdown: string; attachment: RuntimeTextAttachmentInput };
export type PreparedLiveTurnInput =
  | { ok: true; effectivePrompt: string; resolvedNotes: ResolvedNoteAttachment[] }
  | { ok: false; error: string };

const MAX_NOTE_ATTACHMENTS = 8;
const MAX_ATTACHMENT_MARKDOWN_CHARS = 120_000;
export const MAX_TOTAL_ATTACHMENT_UTF8_BYTES = 1_400_000;
const MAX_INLINE_NOTES_BUDGET = 8_000;
const MAX_SECRET_SCRUB_PASSES = 4;
const MIN_REMAINING_ATTACHMENT_BYTES = 64;
const TRUNCATION_SUFFIX = "\n…（已截断）";
const UTF8_ENCODER = new TextEncoder();
const TRUNCATION_SUFFIX_BYTES = UTF8_ENCODER.encode(TRUNCATION_SUFFIX).byteLength;

const utf8ByteLength = (text: string): number => UTF8_ENCODER.encode(text).byteLength;
const isSpaceArchived = (space: SpaceScopeMeta): boolean => space.archived === true || space.lifecycleState === "archived";
const normalizeScope = (scope?: readonly string[] | NoteResolutionScope): NoteResolutionScope =>
  !scope ? {} : Array.isArray(scope) ? { allowedSpaceIds: scope } : (scope as NoteResolutionScope);

export function resolveActiveBot(speaker: Persona, bots: readonly BotRecord[]): BotRecord | undefined {
  if (!speaker.isRole) return undefined;
  return bots.find(
    (b) => !b.isMainBrain && b.lifecycleState !== "archived" && (b.id === speaker.botId || b.id === speaker.id || b.personaId === speaker.id),
  );
}

export function scrubSecretsFixpoint(input: string): string {
  let current = input;
  for (let pass = 0; pass < MAX_SECRET_SCRUB_PASSES; pass += 1) {
    const { cleaned, redactedCount } = redactAllSecrets(current);
    current = cleaned;
    if (redactedCount === 0) return current;
  }
  return redactAllSecrets(current).redactedCount > 0 ? "[REDACTED]" : current;
}

function truncateToUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  const contentBudget = maxBytes - TRUNCATION_SUFFIX_BYTES;
  if (contentBudget <= 0) return "";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    const adj = mid > 0 && mid < text.length && text.charCodeAt(mid - 1) >= 0xd800 && text.charCodeAt(mid - 1) <= 0xdbff ? mid - 1 : mid;
    if (utf8ByteLength(text.slice(0, adj)) <= contentBudget) lo = mid;
    else hi = mid - 1;
  }
  let cut = lo;
  if (cut > 0 && text.charCodeAt(cut - 1) >= 0xd800 && text.charCodeAt(cut - 1) <= 0xdbff) cut -= 1;
  const head = text.slice(0, cut).trimEnd();
  return head ? `${head}${TRUNCATION_SUFFIX}` : "";
}

function serializeNoteToMarkdown(note: SpaceNote, safeTitle: string): string {
  const sections: string[] = [`# ${safeTitle}`];
  for (const block of note.blocks) {
    const heading = block.heading?.trim();
    const body = block.body.trim();
    if (heading) sections.push(`## ${heading}`);
    if (body) sections.push(body);
  }
  return scrubSecretsFixpoint(sections.join("\n\n")).slice(0, MAX_ATTACHMENT_MARKDOWN_CHARS);
}

function deriveAllowedSpaceIds(params: {
  spaceId: string | null;
  spaces?: readonly SpaceScopeMeta[];
  speaker?: Persona;
  bots?: readonly BotRecord[];
  allowedSpaceIds?: readonly string[];
}): readonly string[] | undefined {
  const nonArchivedSet = params.spaces ? new Set(params.spaces.filter((s) => !isSpaceArchived(s)).map((s) => s.id)) : null;
  const explicitSet = params.allowedSpaceIds ? new Set(params.allowedSpaceIds) : null;
  if (params.spaceId !== null) {
    if (explicitSet && !explicitSet.has(params.spaceId)) return [];
    if (nonArchivedSet && !nonArchivedSet.has(params.spaceId)) return [];
    return [params.spaceId];
  }
  let candidateIds: string[];
  if (params.speaker?.isRole) {
    const bot = resolveActiveBot(params.speaker, params.bots ?? []);
    if (!bot) return [];
    candidateIds = [...bot.activeSpaceIds];
  } else if (explicitSet) {
    candidateIds = [...explicitSet];
  } else if (nonArchivedSet) {
    candidateIds = [...nonArchivedSet];
  } else {
    return undefined;
  }
  if (nonArchivedSet) candidateIds = candidateIds.filter((sid) => nonArchivedSet.has(sid));
  if (explicitSet) candidateIds = candidateIds.filter((sid) => explicitSet.has(sid));
  return candidateIds;
}

function findNoteById(
  noteId: string,
  spaceId: string | null,
  notesBySpace?: Record<string, SpaceNote[]>,
  allowedSpaceIds?: readonly string[],
): SpaceNote | null {
  if (!notesBySpace) return null;
  const allowedSet = allowedSpaceIds ? new Set(allowedSpaceIds) : null;
  if (spaceId !== null) {
    if (allowedSet && !allowedSet.has(spaceId)) return null;
    return (notesBySpace[spaceId] ?? []).find((n) => n.id === noteId && (!n.spaceId || n.spaceId === spaceId)) ?? null;
  }
  if (allowedSet !== null) {
    for (const sid of allowedSet) {
      const hit = (notesBySpace[sid] ?? []).find((n) => n.id === noteId && (!n.spaceId || n.spaceId === sid));
      if (hit) return hit;
    }
    return null;
  }
  for (const [sid, notes] of Object.entries(notesBySpace)) {
    const hit = notes.find((n) => n.id === noteId && (!n.spaceId || n.spaceId === sid));
    if (hit) return hit;
  }
  return null;
}

export function resolveNoteChipAttachments(
  chips: readonly AttachedChip[] | undefined,
  spaceId: string | null,
  notesBySpace?: Record<string, SpaceNote[]>,
  scope?: readonly string[] | NoteResolutionScope,
): ResolvedNoteAttachment[] {
  if (!chips || chips.length === 0) return [];
  const norm = normalizeScope(scope);
  const allowedSpaceIds = deriveAllowedSpaceIds({ spaceId, spaces: norm.spaces, speaker: norm.speaker, bots: norm.bots, allowedSpaceIds: norm.allowedSpaceIds });
  const seen = new Set<string>();
  const resolved: ResolvedNoteAttachment[] = [];
  let totalUtf8Bytes = 0;

  for (const chip of chips) {
    if (chip.secret || !chip.noteId || seen.has(chip.noteId)) continue;
    seen.add(chip.noteId);
    const remainingBytes = MAX_TOTAL_ATTACHMENT_UTF8_BYTES - totalUtf8Bytes;
    if (remainingBytes < MIN_REMAINING_ATTACHMENT_BYTES) break;
    const note = findNoteById(chip.noteId, spaceId, notesBySpace, allowedSpaceIds);
    if (!note) continue;

    const safeTitle = scrubSecretsFixpoint(note.title).trim() || note.id;
    const boundedMarkdown = truncateToUtf8Bytes(scrubSecretsFixpoint(serializeNoteToMarkdown(note, safeTitle)), remainingBytes);
    if (!boundedMarkdown) break;
    const finalMarkdown = scrubSecretsFixpoint(boundedMarkdown);
    const finalBytes = utf8ByteLength(finalMarkdown);
    if (finalBytes > remainingBytes) break;
    totalUtf8Bytes += finalBytes;

    const safeFilenameBase = safeTitle.replace(/[\\/\r\n]+/g, "_").trim().slice(0, 200) || note.id;
    resolved.push({
      noteId: note.id,
      title: safeTitle,
      markdown: finalMarkdown,
      attachment: { kind: "text", format: "markdown", filename: `${safeFilenameBase}.md`, text: finalMarkdown },
    });
    if (resolved.length >= MAX_NOTE_ATTACHMENTS) break;
  }
  return resolved;
}

export function prepareLiveTurnInput(params: {
  prompt: string;
  chips?: readonly AttachedChip[];
  spaceId: string | null;
  notesBySpace?: Record<string, SpaceNote[]>;
  spaces?: readonly SpaceScopeMeta[];
  speaker?: Persona;
  bots?: readonly BotRecord[];
  allowedSpaceIds?: readonly string[];
}): PreparedLiveTurnInput {
  if (redactAllSecrets(params.prompt).redactedCount > 0) {
    return { ok: false, error: "检测到疑似明文凭据，已于派发边界拦截，未向宿主发送" };
  }
  const resolvedNotes = resolveNoteChipAttachments(params.chips, params.spaceId, params.notesBySpace, {
    allowedSpaceIds: params.allowedSpaceIds, spaces: params.spaces, speaker: params.speaker, bots: params.bots,
  });
  const trimmedPrompt = params.prompt.trim();
  const effectivePrompt =
    trimmedPrompt || (resolvedNotes.length > 0 ? `请结合动态笔记《${resolvedNotes.map((n) => n.title).join("》、《")}》分析与整理` : "");
  if (!effectivePrompt) return { ok: false, error: "请输入消息内容或引用有效的动态笔记后再发送" };
  return { ok: true, effectivePrompt, resolvedNotes };
}

export function appendNoteExcerptsToPrompt(basePrompt: string, notes: readonly ResolvedNoteAttachment[], maxTotalChars: number): string {
  if (notes.length === 0) return basePrompt;
  const remaining = Math.min(MAX_INLINE_NOTES_BUDGET, Math.max(0, maxTotalChars - basePrompt.length - 64));
  if (remaining < 160) {
    return `${basePrompt}\n\n【引用动态笔记：${notes.map((n) => `《${n.title}》`).join("、")}】`.slice(0, maxTotalChars);
  }
  const perNoteBudget = Math.max(200, Math.floor(remaining / notes.length) - 48);
  const sections = notes.map((n) => {
    const rawExcerpt = n.markdown.length > perNoteBudget ? `${n.markdown.slice(0, perNoteBudget).trimEnd()}\n…（已截断）` : n.markdown;
    return `【引用动态笔记：《${n.title}》】\n${scrubSecretsFixpoint(rawExcerpt)}`;
  });
  return `${basePrompt}\n\n${sections.join("\n\n")}`.slice(0, maxTotalChars);
}
