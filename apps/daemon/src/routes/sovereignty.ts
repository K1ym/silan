import type { Hono } from "hono";
import { z } from "zod";
import {
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  detectPreferredLocale,
  renderSafePromptTemplate,
  type S2PromptFragments,
} from "../../../../packages/cognition/src/index.ts";
import {
  CLIPPER_MAX_BYTES_CEILING,
  CLIPPER_MAX_REDIRECTS_CEILING,
  ModelProbeOverviewSchema,
  SpaceIdSchema,
  SupportedAudioMimeTypeSchema,
  type CustomGatewayProbeSummary,
  type S2PromptBundle,
} from "../../../../packages/contracts/src/index.ts";
import { AsrUnconfiguredError, AudioValidationError } from "../../../../packages/ports/src/audio/index.ts";
import { ClipperFetchError, ClipperSsrfBlockedError } from "../../../../packages/ports/src/clipper/index.ts";
import {
  classifyOperationAvailability,
  DEFAULT_PROVIDER_PROBE_DESCRIPTORS,
  mapModelErrorToPlainInfo,
  probeConfiguredProviders,
  type ProviderProbeDescriptor,
} from "../../../../packages/ports/src/model/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { deriveNoteAuthor } from "./notes.ts";
import { parseRuntimeAttachments, RuntimeAttachmentInputSchema } from "../runtime/attachments.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  RouteConnectorsDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";

type SovereigntyRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace" | "getScannerForSpace" | "scanner" | "vault"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "commitmentStore"> &
  Pick<RouteNotesDeps, "noteStore"> &
  Pick<CognitionRuntimeDeps, "defaultModel" | "modelPort" | "getRuntimeModelSettings" | "hasInjectedModels"> &
  Partial<Pick<CognitionRuntimeDeps, "seamsStore">> &
  Pick<S2Deps, "s2AssetRegistry"> &
  Pick<RouteConnectorsDeps, "audioPort" | "clipperPort">;
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions, createLinkedTurnAbort } from "../runtime/bot-turn.ts";
import { createQuickSummonSseResponse } from "../runtime/single-turn-fallback.ts";
import { scrubSeamsText } from "../s2/space-instructions.ts";
import {
  assertControlledGatewayIsolationPolicy,
  inspectSensitiveWritePayload,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import {
  buildTurnRedactor,
  canCallProviderModel,
  getScannerForAuth,
  resolveProviderApiKey,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "../runtime/tools.ts";

const ClipSpaceBodySchema = z
  .object({
    url: z.string().trim().min(8).max(4096),
    maxBytes: z.number().int().min(1024).max(CLIPPER_MAX_BYTES_CEILING).optional(),
    timeoutMs: z.number().int().min(200).max(30_000).optional(),
    maxRedirects: z.number().int().min(0).max(CLIPPER_MAX_REDIRECTS_CEILING).optional(),
  })
  .strict();

const AudioMemoBodySchema = z
  .object({
    audioBase64: z.string().min(4).max(20_000_000),
    mimeType: SupportedAudioMimeTypeSchema,
    locale: z.string().trim().min(2).max(32).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
    persistNote: z.boolean().default(true),
    createCommitments: z.boolean().default(true),
    maxBytes: z.number().int().min(1024).max(25 * 1024 * 1024).optional(),
    skipHeaderMagicCheck: z.boolean().optional(),
  })
  .strict();

const QuickSummonBodySchema = z
  .object({
    mode: z.enum(["rewrite", "ask", "clip_to_space"]),
    text: z.string().trim().min(1).max(32_000),
    instruction: z.string().trim().min(1).max(2000).optional(),
    spaceId: SpaceIdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    locale: z.enum(["zh", "en"]).optional(),
    stream: z.boolean().default(false),
  })
  .strict();

/** Builds the localized Quick Summon rewrite prompt from the live or bundled `rewriteAssist` template and versioned bilingual headers. */
export function buildQuickSummonRewritePrompt(params: {
  locale: "zh" | "en";
  text: string;
  instruction?: string;
  rewriteTemplate?: string;
  promptBundle?: S2PromptBundle;
  promptFragments?: S2PromptFragments;
}): string {
  const localeFrag = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).quickSummon.rewrite[params.locale];
  const instructionHeader = params.instruction
    ? localeFrag.withInstructionHeader
    : localeFrag.defaultInstructionHeader;
  const template =
    params.rewriteTemplate?.trim() ||
    params.promptBundle?.templates.rewriteAssist?.trim() ||
    DEFAULT_S2_PROMPT_BUNDLE.templates.rewriteAssist?.trim();
  if (!template) {
    throw new Error("MissingPromptTemplate: templates.rewriteAssist is not configured");
  }
  return renderSafePromptTemplate(template, {
    instructionHeader,
    instruction: params.instruction ?? "",
    sourceHeader: localeFrag.sourceHeader,
    text: params.text,
  }).trim();
}

/** Formats local Space memory citations for Quick Summon `dynamicContext` using versioned bilingual fragments. */
export function buildQuickSummonMemoryContext(params: {
  locale: "zh" | "en";
  citations: ReadonlyArray<{ title: string; excerpt: string }>;
  promptFragments?: S2PromptFragments;
}): string | undefined {
  if (params.citations.length === 0) return undefined;
  const frag = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).quickSummon.memoryContext;
  const lines = params.citations.map((c) =>
    renderSafePromptTemplate(frag.citationItem, { title: c.title, excerpt: c.excerpt }),
  );
  return `${frag.header[params.locale]}\n${lines.join("\n")}`;
}

/**
 * Registers Onboarding Probe (`F-01.01`), SSRF-safe Web Clipper (`F-03.05`),
 * Pluggable Audio Memo (`F-03.02`), and Quick Summon + Graceful Degradation (`F-03.04`, `F-08.06`).
 */
export function registerSovereigntyRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SovereigntyRouteDeps,
): void {
  // --- Onboarding Model Probe (F-01.01 — strictly 0 plaintext keys!) ---
  app.get("/api/onboarding/probe", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: provider onboarding probe requires human authority" }, 403);
    }
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const unrestricted = isUnrestrictedHuman(auth);
    const checkReachability = c.req.query("checkReachability") === "true" && unrestricted;
    const probeProvider = c.req.query("provider")?.trim().toLowerCase();
    const probeModelId = c.req.query("modelId")?.trim();

    const modelSettings = unrestricted ? deps.getRuntimeModelSettings() : null;
    let probeModels: Record<string, string> | undefined;
    if (checkReachability) {
      if (probeProvider) {
        const matchedGw = modelSettings?.customGateways.find(
          (g) => g.enabled && g.providerId.toLowerCase() === probeProvider,
        );
        const effectiveModelId = probeModelId || matchedGw?.models[0]?.id;
        if (effectiveModelId) probeModels = { [probeProvider]: effectiveModelId };
      } else if (modelSettings) {
        const keylessTargets: Record<string, string> = {};
        for (const gw of modelSettings.customGateways) {
          if (gw.enabled && gw.secretName === null && gw.models[0]?.id) {
            keylessTargets[gw.providerId.toLowerCase()] = gw.models[0].id;
          }
        }
        if (Object.keys(keylessTargets).length > 0) probeModels = keylessTargets;
      }
    }
    let descriptors: ProviderProbeDescriptor[] | undefined;
    if (modelSettings && modelSettings.customGateways.length > 0) {
      const byProvider = new Map<string, ProviderProbeDescriptor>(
        DEFAULT_PROVIDER_PROBE_DESCRIPTORS.map((d) => [d.provider.toLowerCase(), d]),
      );
      for (const gw of modelSettings.customGateways) {
        if (!gw.enabled) continue;
        byProvider.set(gw.providerId.toLowerCase(), {
          provider: gw.providerId,
          envVars: gw.secretName ? [gw.secretName] : [],
          vaultNames: gw.secretName ? [gw.secretName] : [],
          allowKeyless: gw.secretName === null,
        });
      }
      descriptors = [...byProvider.values()];
    }

    const overview = await probeConfiguredProviders({
      env: unrestricted ? process.env : {},
      vault: deps.vault,
      spaceId: scope.spaceId,
      includeGlobalVault: unrestricted,
      descriptors,
      checkReachability: Boolean(probeModels),
      modelPort: probeModels ? deps.modelPort : undefined,
      probeModels,
      redactor: deps.getRedactorForAuth(auth),
      nowMs: deps.nowMs,
    });

    let customGateways: CustomGatewayProbeSummary[] | undefined;
    if (modelSettings) {
      const statusByProvider = new Map(overview.providers.map((p) => [p.provider.toLowerCase(), p]));
      const activeVaultNamesLower = new Set(
        deps.vault
          .listMetadata({ spaceId: scope.spaceId, includeGlobal: true, includeRevoked: false })
          .filter((s) => !s.revoked)
          .map((s) => s.name.toLowerCase()),
      );
      const probeFirewall = resolveSensitiveWriteFirewall(deps, auth, null);
      customGateways = modelSettings.customGateways.map((gw) => {
        const probeStatus = gw.enabled ? statusByProvider.get(gw.providerId.toLowerCase()) : undefined;
        const gwPolicy = assertControlledGatewayIsolationPolicy({
          gateway: gw,
          firewall: probeFirewall,
        });
        const safeBaseUrl = gwPolicy.ok
          ? gw.baseUrl
          : inspectSensitiveWritePayload({
              firewall: probeFirewall,
              texts: [gw.baseUrl],
              sourceKind: "export",
            }).scrubbedText;
        const configured =
          gw.secretName === null
            ? gw.enabled
            : Boolean(
                (gw.enabled && probeStatus?.configured) ||
                  activeVaultNamesLower.has(gw.secretName.toLowerCase()) ||
                  (process.env[gw.secretName]?.trim().length ?? 0) > 0,
              );
        return {
          id: gw.id,
          providerId: gw.providerId,
          label: gw.label,
          baseUrl: safeBaseUrl,
          apiFormat: gw.apiFormat,
          secretName: gw.secretName,
          configured,
          enabled: gw.enabled,
          modelIds: gw.models.map((m) => m.id),
          ...(probeStatus?.reachable !== undefined ? { reachable: probeStatus.reachable } : {}),
          ...(probeStatus?.latencyMs !== undefined ? { latencyMs: probeStatus.latencyMs } : {}),
          ...(probeStatus?.errorCategory !== undefined ? { errorCategory: probeStatus.errorCategory } : {}),
          ...(probeStatus?.plainMessage !== undefined ? { plainMessage: probeStatus.plainMessage } : {}),
        };
      });
    }

    const validated = ModelProbeOverviewSchema.parse({
      ...overview,
      activeDefaultModel: deps.defaultModel ?? null,
      ...(customGateways !== undefined ? { customGateways } : {}),
    });
    return c.json(validated);
  });

  // --- Multimodal Attachment Parse Helper (F-03.01) ---
  app.post("/api/attachments/parse", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(
      c.req.raw,
      z.object({ attachments: z.array(RuntimeAttachmentInputSchema).min(1).max(8) }).strict(),
    );
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const bundle = await parseRuntimeAttachments(parsed.data.attachments);
      const scanner = getScannerForAuth(deps, auth);
      const firewall = resolveSensitiveWriteFirewall(deps, auth, null);
      const scanRes = inspectSensitiveWritePayload({
        firewall,
        scanner,
        texts: bundle.scannableTexts,
        sourceKind: "note",
      });
      if (!scanRes.clean) {
        return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
      }
      return c.json({
        attachments: bundle.attachments,
        imageCount: bundle.images.length,
        dynamicContextBlock: bundle.dynamicContextBlock,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "AttachmentParseFailed" }, 400);
    }
  });

  // --- SSRF-Safe Web / Article Clipper (F-03.05) ---
  app.post("/api/spaces/:spaceId/clip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "HumanApprovalRequired: external web clipping requires a human principal" }, 403);
    }
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, ClipSpaceBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    // Block secret exfiltration via outbound clipper URLs and sensitive clipped content (NB-6 + B-3).
    const urlScanner = space.spaceKind === "shared" ? deps.getScannerForSpace(space.id) : getScannerForAuth(deps, auth);
    const clipFirewall = resolveSensitiveWriteFirewall(deps, auth, space);
    const urlScan = inspectSensitiveWritePayload({
      firewall: clipFirewall,
      scanner: urlScanner,
      texts: [parsed.data.url],
      sourceKind: "clipper",
    });
    if (!urlScan.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "clipper.url", findingCount: urlScan.findings.length, kinds: urlScan.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretUrlBlocked", clean: false, findings: urlScan.findings }, 400);
    }

    class ClipSecretBlockedError extends Error {
      readonly findings: ReturnType<typeof inspectSensitiveWritePayload>["findings"];
      constructor(findings: ReturnType<typeof inspectSensitiveWritePayload>["findings"]) {
        super("SecretPasteBlocked");
        this.findings = findings;
      }
    }

    try {
      const record = await deps.clipperPort.clipUrl(
        {
          url: parsed.data.url,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          maxBytes: parsed.data.maxBytes,
          timeoutMs: parsed.data.timeoutMs,
          maxRedirects: parsed.data.maxRedirects,
        },
        {
          signal: c.req.raw.signal,
          beforePersist: (extracted) => {
            const contentCheck = inspectSensitiveWritePayload({
              firewall: clipFirewall,
              scanner: urlScanner,
              texts: [
                extracted.title,
                extracted.excerpt,
                extracted.markdown,
                extracted.textContent,
                extracted.requestedUrl,
                extracted.finalUrl,
                extracted.canonicalUrl,
              ],
              sourceKind: "clipper",
            });
            if (!contentCheck.clean) {
              throw new ClipSecretBlockedError(contentCheck.findings);
            }
          },
        },
      );
      if (!record.deduplicated) {
        deps.store.emitEvent({
          type: "clip.created",
          spaceId: space.id,
          entityId: record.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { contentSha256: record.contentSha256, byteLength: record.byteLength },
        });
      }
      return c.json({ clip: record }, record.deduplicated ? 200 : 201);
    } catch (err) {
      if (err instanceof ClipSecretBlockedError) {
        deps.store.emitEvent({
          type: "secret.scan_blocked",
          spaceId: space.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: {
            source: "clipper.ingest",
            findingCount: err.findings.length,
            kinds: err.findings.map((f) => f.kind),
          },
        });
        return c.json({ error: "SecretPasteBlocked", clean: false, findings: err.findings }, 400);
      }
      if (err instanceof ClipperSsrfBlockedError) {
        return c.json({ error: err.code, code: err.code, target: err.target, message: err.message }, 403);
      }
      if (err instanceof ClipperFetchError) {
        const status =
          err.code === "response_too_large"
            ? 413
            : err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 600
              ? (err.httpStatus as 400 | 404 | 502)
              : 502;
        return c.json({ error: err.code, code: err.code, message: err.message }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "ClipFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/clips", (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    const exportFirewall = resolveSensitiveWriteFirewall(deps, auth, space);
    const scrubField = (value: string): string => {
      const check = inspectSensitiveWritePayload({
        firewall: exportFirewall,
        texts: [value],
        sourceKind: "export",
      });
      return check.clean ? value : check.scrubbedText;
    };
    const clips = deps.clipperPort.listClippedSources(spaceId).map((clip) => ({
      ...clip,
      requestedUrl: scrubField(clip.requestedUrl),
      finalUrl: scrubField(clip.finalUrl),
      canonicalUrl: scrubField(clip.canonicalUrl),
      title: scrubField(clip.title),
      excerpt: scrubField(clip.excerpt),
      markdown: scrubField(clip.markdown),
      textContent: scrubField(clip.textContent),
    }));
    return c.json({ clips });
  });

  // --- Pluggable Voice / Meeting Memo -> Living Note + Bidirectional Commitments Loop (F-03.02) ---
  app.post("/api/spaces/:spaceId/audio/memo", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        { error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` },
        410,
      );
    }

    const parsed = await parseJsonBody(c.req.raw, AudioMemoBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    let memo: Awaited<ReturnType<typeof deps.audioPort.transcribeAndDistill>>;
    try {
      memo = await deps.audioPort.transcribeAndDistill({
        audioBase64: parsed.data.audioBase64,
        mimeType: parsed.data.mimeType,
        locale: parsed.data.locale,
        maxBytes: parsed.data.maxBytes,
        skipHeaderMagicCheck: parsed.data.skipHeaderMagicCheck,
        signal: c.req.raw.signal,
      });
    } catch (err) {
      if (err instanceof AsrUnconfiguredError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 503);
      }
      if (err instanceof AudioValidationError) {
        return c.json({ error: err.code, code: err.code, message: err.message }, 400);
      }
      return c.json({ error: "audio_memo_failed", message: "Audio memo transcription failed" }, 502);
    }

    const scanner = space.spaceKind === "shared" ? deps.getScannerForSpace(space.id) : getScannerForAuth(deps, auth);
    const memoFirewall = resolveSensitiveWriteFirewall(deps, auth, space);
    const memoLeak = inspectSensitiveWritePayload({
      firewall: memoFirewall,
      scanner,
      texts: [
        parsed.data.title,
        ...(parsed.data.tags ?? []),
        memo.rawTranscript,
        memo.cleanedTranscript,
        ...memo.summaryBullets,
        ...memo.decisions.flatMap((d) => [d.summary, d.evidenceQuote]),
        ...memo.commitments.flatMap((cm) => [cm.summary, cm.ownerHint, cm.dueHint, cm.evidenceQuote]),
      ],
      sourceKind: "note",
    });
    if (!memoLeak.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          source: "audio_memo",
          findingCount: memoLeak.findings.length,
          kinds: memoLeak.findings.map((f) => f.kind),
        },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: memoLeak.findings }, 400);
    }

    const effectiveLocale = detectPreferredLocale(
      memo.cleanedTranscript || memo.rawTranscript,
      parsed.data.locale?.toLowerCase().startsWith("en") ? "en" : parsed.data.locale?.toLowerCase().startsWith("zh") ? "zh" : undefined,
    );
    const isZh = effectiveLocale === "zh";
    const nowTs = deps.nowMs();
    let createdNote: ReturnType<typeof deps.noteStore.createNote> | null = null;

    if (parsed.data.persistNote) {
      const { author, actorId } = deriveNoteAuthor(auth);
      const stamp = new Date(nowTs).toISOString().slice(0, 16).replace("T", " ");
      const noteTitle = parsed.data.title ?? (isZh ? `语音纪要 (${stamp})` : `Voice Memo (${stamp})`);
      const blocks: Array<{ kind: "heading" | "paragraph" | "list"; headingLevel?: number; content: string; author: typeof author; actorId: string }> = [
        { kind: "heading", headingLevel: 2, content: isZh ? "核心纪要" : "Cleaned Summary", author, actorId },
        { kind: "paragraph", content: memo.cleanedTranscript || memo.rawTranscript || (isZh ? "(空转写)" : "(empty transcript)"), author, actorId },
      ];
      if (memo.decisions.length > 0) {
        blocks.push({ kind: "heading", headingLevel: 2, content: isZh ? "决议事项" : "Decisions", author, actorId });
        blocks.push({ kind: "list", content: memo.decisions.map((d) => `- ${d.summary}`).join("\n"), author, actorId });
      }
      if (memo.commitments.length > 0) {
        blocks.push({ kind: "heading", headingLevel: 2, content: isZh ? "双向承诺" : "Commitments", author, actorId });
        blocks.push({
          kind: "list",
          content: memo.commitments
            .map((cm) => {
              const dirTag = cm.direction === "owed_by_me" ? (isZh ? "我方承诺" : "owed_by_me") : (isZh ? "对方承诺" : "owed_to_me");
              const due = cm.dueHint ? ` (${cm.dueHint})` : "";
              return `- [${dirTag}] ${cm.summary}${due}`;
            })
            .join("\n"),
          author,
          actorId,
        });
      }
      const tags = [...new Set(["voice-memo", ...(parsed.data.tags ?? [])])].slice(0, 32);
      createdNote = deps.noteStore.createNote({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: noteTitle,
        author,
        actorId,
        blocks,
        tags,
      });
      deps.store.emitEvent({
        type: "note.created",
        spaceId: space.id,
        entityId: createdNote.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: createdNote.title, revision: createdNote.revision, blockCount: createdNote.blocks.length, source: "audio_memo" },
      });
    }

    const createdCommitments: Array<ReturnType<typeof deps.commitmentStore.createCommitment>> = [];
    if (parsed.data.createCommitments && memo.commitments.length > 0) {
      const sourceRef = createdNote ? `note:${createdNote.id}` : `audio_memo:${memo.processedAtMs}`;
      for (const candidate of memo.commitments) {
        const created = deps.commitmentStore.createCommitment({
          spaceId: space.id,
          compartmentId: space.compartmentId,
          direction: candidate.direction,
          posture: candidate.direction === "owed_by_me" ? "drive" : "watch",
          status: "proposed",
          title: candidate.summary.slice(0, 200),
          ...(candidate.ownerHint && candidate.ownerHint !== "self" ? { counterparty: candidate.ownerHint } : {}),
          description: [
            candidate.dueHint ? `Due hint: ${candidate.dueHint}` : null,
            `Evidence: ${candidate.evidenceQuote}`,
          ]
            .filter(Boolean)
            .join("\n"),
          sourceRef,
          nowMs: nowTs,
        });
        createdCommitments.push(created);
        deps.store.emitEvent({
          type: "commitment.created",
          spaceId: space.id,
          entityId: created.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: {
            title: created.title,
            direction: created.direction,
            status: created.status,
            posture: created.posture,
            dueAtMs: created.dueAtMs ?? null,
            source: "audio_memo",
            noteId: createdNote?.id ?? null,
          },
        });
      }
    }

    return c.json(
      {
        transcript: memo.rawTranscript,
        cleanedText: memo.cleanedTranscript,
        decisions: memo.decisions,
        noteId: createdNote?.id ?? null,
        commitments: createdCommitments,
        memo,
      },
      createdNote || createdCommitments.length > 0 ? 201 : 200,
    );
  });

  // --- Quick Summon + Plain-Language Graceful Degradation (F-03.04 + F-08.06) ---
  app.post("/api/quick-summon", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, QuickSummonBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const effectiveSpaceId = body.spaceId ?? scope.spaceId;
    const targetSpace = effectiveSpaceId ? deps.store.getSpace(effectiveSpaceId) : undefined;
    markSharedSpaceResponse(c, deps, targetSpace?.id);
    if (targetSpace && isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json(
        { error: `CompartmentShredded: compartment '${targetSpace.compartmentId}' was crypto-shredded` },
        410,
      );
    }

    const effectiveLocale = detectPreferredLocale(`${body.instruction ?? ""}\n${body.text}`, body.locale);
    const scanner = targetSpace?.spaceKind === "shared" ? deps.getScannerForSpace(targetSpace.id) : getScannerForAuth(deps, auth);
    const summonFirewall = resolveSensitiveWriteFirewall(deps, auth, targetSpace ?? null);
    const scanRes = inspectSensitiveWritePayload({
      firewall: summonFirewall,
      scanner,
      texts: [body.title, body.instruction, body.text],
      sourceKind: body.mode === "clip_to_space" ? "clipper" : "note",
    });
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: effectiveSpaceId ?? null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          source: "quick_summon",
          findingCount: scanRes.findings.length,
          kinds: scanRes.findings.map((f) => f.kind),
        },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    if (body.mode === "clip_to_space") {
      if (!effectiveSpaceId) return c.json({ error: "SpaceIdRequired: clip_to_space requires spaceId" }, 400);
      if (!targetSpace) return c.json({ error: "SpaceNotFound" }, 404);
      const { author, actorId } = deriveNoteAuthor(auth);
      const note = deps.noteStore.createNote({
        spaceId: targetSpace.id,
        compartmentId: targetSpace.compartmentId,
        title: body.title ?? `Quick Capture (${new Date(deps.nowMs()).toISOString().slice(0, 16)})`,
        author,
        actorId,
        blocks: [{ kind: "paragraph", content: body.text, author, actorId }],
        tags: ["quick-summon"],
      });
      const clipPayload = {
        mode: body.mode,
        status: "saved_locally",
        note,
        availability: classifyOperationAvailability("note_edit", effectiveLocale),
      };
      if (body.stream) {
        return createQuickSummonSseResponse({ meta: clipPayload, staticReply: { donePayload: clipPayload } });
      }
      return c.json(clipPayload, 201);
    }

    const provider = body.provider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, effectiveSpaceId ?? null, auth) : undefined;
    const canCallModel = canCallProviderModel(deps, provider, modelId, apiKey);

    const isSharedTarget = targetSpace?.spaceKind === "shared";
    const localCitations =
      body.mode === "ask" && effectiveSpaceId
        ? deps.memoryStore
            .searchMemory(
              { query: body.text, limit: 4 },
              {
                actorId: deriveActorId(auth),
                spaceId: effectiveSpaceId,
                allowCrossSpace: false,
                ...(isSharedTarget ? { strictCompartmentId: targetSpace!.compartmentId } : {}),
                ...collectLiveMemoryExclusions(deps),
              },
            )
            .map((h) => ({ id: h.entry.id, title: h.entry.title, excerpt: h.entry.evidenceQuote.slice(0, 240) }))
        : [];

    if (!canCallModel) {
      const localReplyText =
        effectiveLocale === "en"
          ? "No cloud model API key is configured. Local notes, memory search, and capture remain fully available."
          : "尚未配置云端模型 API Key。本地文档、记忆搜索与剪贴板归档均已就绪并可离线使用。";
      const localPayload = {
        mode: body.mode,
        status: "local_context_only",
        replyText: localReplyText,
        citations: localCitations,
        availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
      };
      if (body.stream) {
        return createQuickSummonSseResponse({
          meta: localPayload,
          staticReply: { text: localReplyText, donePayload: localPayload },
        });
      }
      return c.json(localPayload);
    }

    const baseSummonRedactor = isSharedTarget && targetSpace ? deps.getRedactorForSpace(targetSpace.id) : deps.getRedactorForAuth(auth);
    const turnRedactor = buildTurnRedactor(baseSummonRedactor, apiKey);
    const summonAbort = createLinkedTurnAbort(c.req.raw.signal);
    const formatSummonError = (err: unknown) => {
      const errorInfo = turnRedactor.redactUnknown(
        mapModelErrorToPlainInfo(err, {
          provider,
          redactor: baseSummonRedactor,
          locale: effectiveLocale,
        }),
      );
      return {
        mode: body.mode,
        status: "degraded",
        degraded: true,
        errorInfo,
        citations: localCitations,
        availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
      };
    };
    try {
      const handle = deps.modelPort.streamTurn({
        provider: provider!,
        modelId: modelId!,
        spaceId: effectiveSpaceId ?? null,
        staticSystemPrefix: STATIC_SILAN_SYSTEM_PREFIX,
        dynamicContext: buildQuickSummonMemoryContext({
          locale: effectiveLocale,
          citations: localCitations,
        }),
        userText:
          body.mode === "rewrite"
            ? buildQuickSummonRewritePrompt({
                locale: effectiveLocale,
                text: body.text,
                instruction: body.instruction,
                rewriteTemplate: (() => {
                  const basePrompts = deps.s2AssetRegistry?.getSnapshot().prompts;
                  const overlay =
                    effectiveSpaceId && deps.seamsStore
                      ? deps.seamsStore.resolveApplicableOverlayForTurn({
                          spaceId: effectiveSpaceId,
                          basePromptBundle: basePrompts,
                          provider,
                          modelId,
                        })
                      : null;
                  const rawTpl = overlay?.promptBundle.templates.rewriteAssist ?? basePrompts?.templates.rewriteAssist;
                  return rawTpl ? scrubSeamsText(rawTpl, baseSummonRedactor, deps.scanner) : undefined;
                })(),
              })
            : body.text,
        explicitWeight: "lightweight",
        thinkingEffort: "off",
        apiKey,
        signal: summonAbort.controller.signal,
      });
      const safeCitations = turnRedactor.redactUnknown(localCitations);
      if (body.stream) {
        const meta = turnRedactor.redactUnknown({
          mode: body.mode,
          status: "model",
          provider,
          modelId,
          citations: safeCitations,
        });
        return createQuickSummonSseResponse({
          handle,
          meta,
          turnRedactor,
          onAbort: () => summonAbort.controller.abort(),
          onFinally: () => summonAbort.cleanup(),
          formatError: (err) => formatSummonError(err),
          buildDonePayload: (replyText) => ({ mode: body.mode, status: "model", replyText, citations: safeCitations }),
        });
      }
      const result = await handle.result();
      const safeText = turnRedactor.redactText(result.text);
      turnRedactor.clear();
      summonAbort.cleanup();
      return c.json({ mode: body.mode, status: "model", replyText: safeText, citations: safeCitations });
    } catch (err) {
      const degradedPayload = formatSummonError(err);
      turnRedactor.clear();
      summonAbort.cleanup();
      const errorInfo = degradedPayload.errorInfo;
      return c.json(
        degradedPayload,
        errorInfo.httpStatus && errorInfo.httpStatus >= 400 && errorInfo.httpStatus < 600
          ? (errorInfo.httpStatus as 400 | 401 | 402 | 403 | 404 | 429 | 502 | 503)
          : errorInfo.category === "budget_exceeded"
            ? 402
            : 503,
      );
    }
  });
}
