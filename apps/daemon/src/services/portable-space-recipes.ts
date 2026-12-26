import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ImportSpaceRecipeBodySchema, ProactiveTriggerConfigSchema, SpaceCapabilitiesSchema,
  SpaceRecipePackageSchema, SurfaceSpecV1Schema,
  type CanvasDocument, type CanvasNodeInput, type PlaybookDefinitionV2, type PortablePlaybookV2Template,
  type PortableSurfaceTemplate, type ProactiveTriggerConfig, type Space, type SpaceCapabilities,
  type SpaceRecipePackage, type SurfaceSpecV1, type VerificationRecipe,
} from "../../../../packages/contracts/src/index.ts";
import { getPatternOnlyLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { deriveActorId, isIsolatedCompartmentId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall, type SensitiveWriteFinding } from "../security/sensitive-write-guard.ts";
import {
  derivePersonalSpaceCompartmentId, isReservedNewPersonalCompartmentId, isSafeCompartmentPathSegment,
  type AuthSecurityDeps, type CognitionRuntimeDeps, type DaemonAuthContext,
  type RouteMemoryWikiDeps, type RouteNotesDeps, type RouteStorageCoreDeps,
} from "../types.ts";

export interface ProactiveTriggerConfigWriter {
  setSpaceConfig(spaceId: string, patch: Partial<ProactiveTriggerConfig>, opts?: { compartmentId?: string }): ProactiveTriggerConfig;
  getSpaceConfig(spaceId: string): ProactiveTriggerConfig;
}

export type PortableSpaceRecipeDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "scanner" | "getScannerForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteNotesDeps, "noteStore"> &
  Pick<CognitionRuntimeDeps, "playbookStore"> & { readonly proactiveTriggerService?: ProactiveTriggerConfigWriter };

export class SpaceRecipeError extends Error {
  readonly code: string;
  readonly status: 400 | 403 | 404 | 409 | 410 | 422;
  readonly findings?: readonly SensitiveWriteFinding[];
  constructor(status: 400 | 403 | 404 | 409 | 410 | 422, code: string, message: string, findings?: readonly SensitiveWriteFinding[]) {
    super(`${code}: ${message}`);
    this.name = "SpaceRecipeError"; this.status = status; this.code = code; this.findings = findings;
  }
}

export interface ExportPortableSpaceRecipeResult {
  readonly recipe: SpaceRecipePackage;
  readonly audit: { readonly scannedByOutboundLeakFirewall: true; readonly strippedHostPathsCount: number; readonly excludedPrivateData: true };
}

export interface ImportPortableSpaceRecipeResult {
  readonly space: Space;
  readonly importedPlaybooks: readonly PlaybookDefinitionV2[];
  readonly importedCanvases: readonly CanvasDocument[];
  readonly importedSurfaceCount: number;
  readonly proactiveTriggers: ProactiveTriggerConfig;
  readonly safetyPosture: {
    readonly externalConnectorsEnabled: false; readonly proactiveTriggersEnabled: false;
    readonly mountedFoldersCount: 0; readonly importedCredentialsCount: 0; readonly importedMemoriesCount: 0;
  };
  readonly reviewChecklist: readonly string[];
}

const HOST_USER_PATH_RX =
  /(?:(?<![A-Za-z0-9._-])\/(?:Users|home|root)\/[A-Za-z0-9._-]+(?:\/[^\s"'`,;)}\]]*)?|(?<![A-Za-z0-9._-])\/(?:private\/)?(?:tmp|var\/folders)\/[A-Za-z0-9._/-]+|[A-Za-z]:\\(?:Users|Documents and Settings|Temp|ProgramData)\\[^\s"'`,;)}\]]+|file:\/\/[^\s"'`,;)}\]]+)/gi;

function collectPathPrefixes(mountedFolders: readonly string[]): string[] {
  const prefixes = new Set<string>();
  for (const raw of mountedFolders) {
    if (raw.length > 1) prefixes.add(raw);
    try { const real = fs.realpathSync(raw); if (real.length > 1) prefixes.add(real); } catch { /* offline mount */ }
  }
  const home = os.homedir();
  if (home && home.length > 1 && home !== "/") prefixes.add(home);
  return [...prefixes].sort((a, b) => b.length - a.length);
}

function stripHostPaths(input: string, prefixes: readonly string[], counter: { count: number }): string {
  let out = input;
  for (const prefix of prefixes) {
    if (out.includes(prefix)) {
      const parts = out.split(prefix);
      counter.count += parts.length - 1;
      out = parts.join("<local-path>");
    }
  }
  return out.replace(HOST_USER_PATH_RX, () => { counter.count += 1; return "<local-path>"; });
}

function sanitizeJsonStrings(value: unknown, prefixes: readonly string[], counter: { count: number }, depth = 0): unknown {
  if (depth > 16 || value === null || value === undefined) return value;
  if (typeof value === "string") return stripHostPaths(value, prefixes, counter);
  if (Array.isArray(value)) return value.map((item) => sanitizeJsonStrings(item, prefixes, counter, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = sanitizeJsonStrings(v, prefixes, counter, depth + 1);
    return out;
  }
  return value;
}

function sanitizeVerificationRecipe(
  recipe: VerificationRecipe, mountedFolders: readonly string[], prefixes: readonly string[], counter: { count: number },
): VerificationRecipe {
  const mounts = [...mountedFolders, ...mountedFolders.map((m) => { try { return fs.realpathSync(m); } catch { return path.resolve(m); } })];
  const commandArgv = recipe.commandArgv?.map((arg) => {
    for (const mount of mounts) {
      const norm = mount.endsWith(path.sep) ? mount : `${mount}${path.sep}`;
      if (arg.startsWith(norm)) { counter.count += 1; return arg.slice(norm.length).replace(/\\/g, "/"); }
    }
    if (arg.startsWith("/") || /^[A-Za-z]:[\\/]/.test(arg)) { counter.count += 1; return path.basename(arg) || "<local-script>"; }
    return stripHostPaths(arg, prefixes, counter);
  });
  return {
    ...recipe, label: stripHostPaths(recipe.label, prefixes, counter),
    ...(recipe.description !== undefined ? { description: stripHostPaths(recipe.description, prefixes, counter) } : {}),
    ...(commandArgv !== undefined ? { commandArgv } : {}),
    ...(recipe.assertions !== undefined ? { assertions: recipe.assertions.map((a) => stripHostPaths(a, prefixes, counter)) } : {}),
  };
}

function sanitizeSurfaceSpec(spec: SurfaceSpecV1, prefixes: readonly string[], counter: { count: number }): SurfaceSpecV1 {
  const binding = spec.binding
    ? {
        source: spec.binding.source, readOnly: true as const, allowArbitraryJsExpression: false as const,
        ...(spec.binding.limit !== undefined ? { limit: spec.binding.limit } : {}),
        refreshMode: spec.binding.refreshMode,
        ...(spec.binding.filters !== undefined
          ? { filters: sanitizeJsonStrings(spec.binding.filters, prefixes, counter) as NonNullable<SurfaceSpecV1["binding"]>["filters"] } : {}),
        ...(spec.binding.sortBy !== undefined ? { sortBy: spec.binding.sortBy } : {}),
      } : undefined;
  return SurfaceSpecV1Schema.parse({
    version: 1, id: spec.id, title: stripHostPaths(spec.title, prefixes, counter),
    ...(spec.summary !== undefined ? { summary: stripHostPaths(spec.summary, prefixes, counter) } : {}),
    primitive: sanitizeJsonStrings(spec.primitive, prefixes, counter) as SurfaceSpecV1["primitive"],
    ...(binding ? { binding } : {}),
  });
}

function sanitizePlaybook(pb: PlaybookDefinitionV2, prefixes: readonly string[], counter: { count: number }): PortablePlaybookV2Template {
  return {
    slug: pb.slug, name: stripHostPaths(pb.name, prefixes, counter), description: stripHostPaths(pb.description, prefixes, counter),
    status: pb.status === "archived" ? "draft" : pb.status,
    inputs: pb.inputs.map((slot) => ({
      name: slot.name, slotType: slot.slotType, description: stripHostPaths(slot.description, prefixes, counter), required: slot.required,
      ...(slot.enumValues ? { enumValues: slot.enumValues.map((v) => stripHostPaths(v, prefixes, counter)) } : {}),
      ...(slot.defaultValue !== undefined && !["folder_glob", "file_list", "note_ref"].includes(slot.slotType)
        ? { defaultValue: sanitizeJsonStrings(slot.defaultValue, prefixes, counter) } : {}),
    })),
    steps: pb.steps.map((s) => ({
      id: s.id, title: stripHostPaths(s.title, prefixes, counter), description: stripHostPaths(s.description, prefixes, counter),
      actionKind: s.actionKind, effectClass: s.effectClass, executorBinding: s.executorBinding, botId: null,
      requiredInputs: [...s.requiredInputs], dependsOn: [...s.dependsOn],
      ...(s.replanHint !== undefined ? { replanHint: stripHostPaths(s.replanHint, prefixes, counter) } : {}),
    })),
    acceptancePredicates: sanitizeJsonStrings(pb.acceptancePredicates, prefixes, counter) as PortablePlaybookV2Template["acceptancePredicates"],
    replanHints: pb.replanHints.map((h) => stripHostPaths(h, prefixes, counter)),
  };
}

/** Whitelist-only portable Space Recipe export: strips host paths/private data and fails closed on real OutboundLeakFirewall hits. */
export function exportPortableSpaceRecipe(params: {
  readonly deps: PortableSpaceRecipeDeps; readonly auth: DaemonAuthContext; readonly spaceId: string;
}): ExportPortableSpaceRecipeResult {
  const { deps, auth, spaceId } = params;
  const scope = resolveAuthorizedSpaceId(auth, spaceId);
  if (!scope.ok) throw new SpaceRecipeError(scope.status, "CrossSpaceAccessDenied", scope.error);
  const space = deps.store.getSpace(spaceId);
  if (!space) throw new SpaceRecipeError(404, "SpaceNotFound", `Space '${spaceId}' does not exist`);
  if (isIsolatedCompartmentId(space.compartmentId)) throw new SpaceRecipeError(403, "IsolatedCompartmentDenied", "Cannot export isolated compartment");
  if (isSpaceCompartmentShredded(deps, space)) throw new SpaceRecipeError(410, "CompartmentShredded", `Space '${space.id}' was crypto-shredded`);

  const counter = { count: 0 };
  const prefixes = collectPathPrefixes(space.mountedFolders);
  const caps = space.capabilities;
  const verificationRecipes = (caps?.verificationRecipes ?? []).map((r) => sanitizeVerificationRecipe(r, space.mountedFolders, prefixes, counter));
  const reviewRecipes = (caps?.reviewRecipes ?? []).map((r) => ({
    ...r, label: stripHostPaths(r.label, prefixes, counter), instructionTemplate: stripHostPaths(r.instructionTemplate, prefixes, counter),
  }));
  const customInstructions = caps?.customInstructions ? stripHostPaths(caps.customInstructions, prefixes, counter) : undefined;
  const instructionFiles = caps?.instructionFiles ? [...caps.instructionFiles] : [];
  const playbooks = deps.playbookStore.listPlaybooks(space.id, { allVersions: false })
    .filter((pb) => pb.status !== "archived").map((pb) => sanitizePlaybook(pb, prefixes, counter));

  const surfaceTemplates: PortableSurfaceTemplate[] = [];
  for (const summary of deps.noteStore.listCanvases({ spaceId: space.id, compartmentId: space.compartmentId })) {
    const doc = deps.noteStore.getCanvas(summary.id, { spaceId: space.id });
    if (!doc) continue;
    for (const node of doc.nodes) {
      if (!node.silan?.surfaceSpec || surfaceTemplates.length >= 32) continue;
      const cleanSpec = sanitizeSurfaceSpec(node.silan.surfaceSpec, prefixes, counter);
      surfaceTemplates.push({
        templateId: `tpl_${node.id}`.slice(0, 128), canvasTitle: stripHostPaths(doc.title, prefixes, counter),
        title: cleanSpec.title, ...(cleanSpec.summary ? { summary: cleanSpec.summary } : {}), spec: cleanSpec,
      });
    }
  }

  const recipe = SpaceRecipePackageSchema.parse({
    schemaVersion: 1, name: stripHostPaths(space.name, prefixes, counter),
    description: space.description ? stripHostPaths(space.description, prefixes, counter) : "",
    tags: space.tags.map((t) => stripHostPaths(t, prefixes, counter)),
    guidance: {
      ...(space.description ? { purpose: stripHostPaths(space.description, prefixes, counter) } : {}),
      ...(customInstructions ? { customInstructions } : {}),
      instructionFiles, starterChecklist: verificationRecipes.flatMap((r) => r.assertions ?? []).slice(0, 24),
    },
    capabilities: {
      verificationRecipes, reviewRecipes,
      ...(caps?.worktreeIsolation
        ? { worktreeIsolation: { enabled: caps.worktreeIsolation.enabled, allowNativeCliWorktreeWrite: false as const, strategy: caps.worktreeIsolation.strategy, requireCleanDiffBeforeMerge: true as const, requireOutboundLeakFirewall: true as const } }
        : {}),
      ...(customInstructions ? { customInstructions } : {}),
      ...(instructionFiles.length > 0 ? { instructionFiles } : {}),
    },
    playbooks, surfaceTemplates,
    proactiveDefaults: {
      enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, allowDraftReplies: false,
      allowMarginNotes: true, routineIntervalMs: 30 * 60_000, externalConnectorsEnabled: false, mountedFoldersCount: 0,
    },
    exportedAtMs: deps.nowMs(),
  });

  const serializedJson = JSON.stringify(recipe);
  for (const prefix of prefixes) {
    if (serializedJson.includes(prefix)) throw new SpaceRecipeError(422, "HostPathLeakBlocked", "Exported recipe still contains a local host path");
  }

  const firewall = resolveSensitiveWriteFirewall(deps, auth, space);
  const scanner = space.spaceKind === "shared" ? deps.getScannerForSpace?.(space.id) ?? null
    : auth.isHuman === true ? (deps.getScannerForSpace?.(space.id) ?? deps.scanner ?? null) : null;
  const fwVerdict = firewall.inspect(serializedJson);
  const spaceFwVerdict = auth.isHuman === true && deps.getLeakFirewallForSpace ? deps.getLeakFirewallForSpace(space.id).inspect(serializedJson) : null;
  const sensitiveCheck = inspectSensitiveWritePayload({ firewall, scanner, texts: [serializedJson], sourceKind: "export", includeEntropyFindings: true });

  if (fwVerdict.action !== "allow" || (spaceFwVerdict && spaceFwVerdict.action !== "allow") || !sensitiveCheck.clean) {
    const mergedFindings: SensitiveWriteFinding[] = [
      ...sensitiveCheck.findings,
      ...(spaceFwVerdict?.findings ?? []).map((f) => ({
        kind: f.kind, maskedPreview: f.maskedPreview, ruleId: f.ruleId, view: f.view, confidence: f.confidence,
        ...(f.secretName ? { secretName: f.secretName } : {}),
      })),
    ];
    deps.store.emitEvent({
      type: "secret.scan_blocked", spaceId: space.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { source: "space_recipe.export", findingCount: mergedFindings.length, kinds: [...new Set(mergedFindings.map((f) => f.kind))] },
    });
    throw new SpaceRecipeError(422, "SecretLeakBlocked", "Space recipe export blocked by OutboundLeakFirewall (0-byte leak invariant)", mergedFindings);
  }
  return { recipe, audit: { scannedByOutboundLeakFirewall: true, strippedHostPathsCount: counter.count, excludedPrivateData: true } };
}

/** Fail-safe portable Space Recipe import: validates strictly, writes templates, and forces all connectors/proactive triggers OFF. */
export function importPortableSpaceRecipe(params: {
  readonly deps: PortableSpaceRecipeDeps; readonly auth: DaemonAuthContext; readonly rawBody: unknown;
}): ImportPortableSpaceRecipeResult {
  const { deps, auth, rawBody } = params;
  if (!auth.isHuman) throw new SpaceRecipeError(403, "SovereignGateDenied", "Importing a Space recipe requires human authority");

  const normalized = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) && "schemaVersion" in rawBody && !("recipe" in rawBody)
    ? { recipe: rawBody } : rawBody;
  const parsedBody = ImportSpaceRecipeBodySchema.safeParse(normalized);
  if (!parsedBody.success) {
    const issue = parsedBody.error.issues[0];
    throw new SpaceRecipeError(400, "ValidationError", `${issue?.path.join(".") || "recipe"} ${issue?.message ?? "invalid"}`);
  }
  const { recipe, spaceId, spaceName, targetSpaceId } = parsedBody.data;
  const importScan = inspectSensitiveWritePayload({
    firewall: getPatternOnlyLeakFirewall(), texts: [JSON.stringify(recipe)], sourceKind: "export", includeEntropyFindings: true,
  });
  if (importScan.action === "block") {
    throw new SpaceRecipeError(422, "SecretLeakBlocked", "Space recipe import rejected because payload contains credential material", importScan.findings);
  }

  const customInstructions = recipe.guidance.customInstructions ?? recipe.capabilities.customInstructions;
  const instructionFiles = recipe.guidance.instructionFiles.length > 0 ? recipe.guidance.instructionFiles : recipe.capabilities.instructionFiles;
  const capabilities: SpaceCapabilities = SpaceCapabilitiesSchema.parse({
    verificationRecipes: recipe.capabilities.verificationRecipes, reviewRecipes: recipe.capabilities.reviewRecipes,
    remoteComputeGates: [], allowedFallbackProviders: [],
    ...(recipe.capabilities.worktreeIsolation
      ? { worktreeIsolation: { enabled: recipe.capabilities.worktreeIsolation.enabled, allowNativeCliWorktreeWrite: false, strategy: recipe.capabilities.worktreeIsolation.strategy, requireCleanDiffBeforeMerge: true, requireOutboundLeakFirewall: true } }
      : {}),
    ...(customInstructions !== undefined ? { customInstructions } : {}),
    ...(instructionFiles && instructionFiles.length > 0 ? { instructionFiles } : {}),
  });

  const authorityEpoch = deps.kernel.getAuthorityEpoch();
  let space: Space;
  if (targetSpaceId) {
    const scope = resolveAuthorizedSpaceId(auth, targetSpaceId);
    if (!scope.ok) throw new SpaceRecipeError(scope.status, "CrossSpaceAccessDenied", scope.error);
    const existing = deps.store.getSpace(targetSpaceId);
    if (!existing) throw new SpaceRecipeError(404, "SpaceNotFound", `Target space '${targetSpaceId}' not found`);
    if (existing.spaceKind === "shared") throw new SpaceRecipeError(403, "SharedSpaceImportDenied", "Cannot import portable recipe into a Shared Space");
    if (isSpaceCompartmentShredded(deps, existing)) throw new SpaceRecipeError(410, "CompartmentShredded", `Target space '${existing.id}' was crypto-shredded`);
    if (
      existing.mountedFolders.length > 0 || deps.playbookStore.listPlaybooks(existing.id, { allVersions: true }).length > 0 ||
      deps.noteStore.listCanvases({ spaceId: existing.id, compartmentId: existing.compartmentId }).length > 0 ||
      deps.store.connectors.listAccounts({ spaceId: existing.id }).length > 0
    ) {
      throw new SpaceRecipeError(409, "TargetSpaceNotBlank", "Target space must be blank with 0 mounts, 0 connectors, 0 playbooks, and 0 canvases");
    }
    const updated = deps.store.updateSpace(
      existing.id,
      { name: spaceName ?? existing.name, description: recipe.description || recipe.guidance.purpose || existing.description || null, mountedFolders: [], isCodeSpace: Boolean(capabilities.worktreeIsolation?.enabled), capabilities, tags: recipe.tags },
      authorityEpoch,
    );
    if (!updated) throw new SpaceRecipeError(404, "SpaceNotFound", `Target space '${targetSpaceId}' not found`);
    space = updated;
  } else {
    if (!isUnrestrictedHuman(auth)) throw new SpaceRecipeError(403, "SovereignGateDenied", "Creating a new Space from a recipe requires unrestricted human authority");
    const candidateCmp = spaceId ? derivePersonalSpaceCompartmentId(spaceId) : null;
    if (candidateCmp && (!isSafeCompartmentPathSegment(candidateCmp) || isReservedNewPersonalCompartmentId(candidateCmp))) {
      throw new SpaceRecipeError(403, "ReservedCompartmentId", `Compartment '${candidateCmp}' is reserved`);
    }
    try {
      space = deps.store.createSpace(
        { ...(spaceId ? { id: spaceId } : {}), name: spaceName ?? recipe.name, description: recipe.description || recipe.guidance.purpose || undefined, status: "active", mountedFolders: [], isCodeSpace: Boolean(capabilities.worktreeIsolation?.enabled), capabilities, tags: recipe.tags },
        authorityEpoch,
      );
      deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "CreateSpaceFailed";
      throw new SpaceRecipeError(msg.includes("UNIQUE") ? 409 : 400, msg.includes("UNIQUE") ? "SpaceAlreadyExists" : "CreateSpaceFailed", msg);
    }
  }

  const importedPlaybooks = recipe.playbooks.map((pb) =>
    deps.playbookStore.createPlaybook({
      spaceId: space.id, compartmentId: space.compartmentId,
      input: {
        slug: pb.slug, name: pb.name, description: pb.description, status: pb.status, inputs: pb.inputs,
        steps: pb.steps.map((s) => ({ ...s, botId: null })), acceptancePredicates: pb.acceptancePredicates,
        replanHints: pb.replanHints, contributorBotIds: [],
      },
    }),
  );

  const importedCanvases: CanvasDocument[] = [];
  if (recipe.surfaceTemplates.length > 0) {
    const byCanvas = new Map<string, PortableSurfaceTemplate[]>();
    for (const tpl of recipe.surfaceTemplates) {
      const key = tpl.canvasTitle ?? "Space Recipe Surfaces";
      byCanvas.set(key, [...(byCanvas.get(key) ?? []), tpl]);
    }
    const actorId = deriveActorId(auth);
    for (const [canvasTitle, templates] of byCanvas.entries()) {
      const nodes: CanvasNodeInput[] = templates.map((tpl, idx) => ({
        id: `node_${crypto.randomBytes(6).toString("hex")}`, type: "text",
        x: (idx % 3) * 460, y: Math.floor(idx / 3) * 360, width: 420, height: 320, text: "",
        silan: { surfaceSpec: SurfaceSpecV1Schema.parse({ ...tpl.spec, ...(tpl.spec.binding ? { binding: { ...tpl.spec.binding, spaceId: space.id } } : {}) }) },
      }));
      importedCanvases.push(deps.noteStore.createCanvas({
        spaceId: space.id, compartmentId: space.compartmentId, title: canvasTitle,
        kind: "freeform", tags: recipe.tags.slice(0, 8), nodes, edges: [], author: "user", actorId,
      }));
    }
  }

  const forcedOffConfig = ProactiveTriggerConfigSchema.parse({
    enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, allowDraftReplies: false,
    allowMarginNotes: recipe.proactiveDefaults.allowMarginNotes, routineIntervalMs: recipe.proactiveDefaults.routineIntervalMs, maxActionsPerTick: 3,
  });
  const proactiveTriggers = deps.proactiveTriggerService
    ? deps.proactiveTriggerService.setSpaceConfig(space.id, forcedOffConfig, { compartmentId: space.compartmentId })
    : forcedOffConfig;

  return {
    space, importedPlaybooks, importedCanvases, importedSurfaceCount: recipe.surfaceTemplates.length, proactiveTriggers,
    safetyPosture: {
      externalConnectorsEnabled: false, proactiveTriggersEnabled: false,
      mountedFoldersCount: 0, importedCredentialsCount: 0, importedMemoriesCount: 0,
    },
    reviewChecklist: [
      `已创建/导入空间「${space.name}」(${space.id})，包含 ${importedPlaybooks.length} 个 Playbook 与 ${recipe.surfaceTemplates.length} 个 SurfaceSpec 模板`,
      `已载入 ${capabilities.verificationRecipes.length} 条核验配方与 ${capabilities.reviewRecipes.length} 条洁净室复核配方，请审阅后再手动执行`,
      "所有外部连接器（邮箱/日历/MCP）默认为关闭态，0 导入凭据与记忆，0 自动挂载宿主目录",
      "所有主动触发器与自动流程强制处于关闭态（enabled: false），如需开启请在空间设置中由本人显式启用",
    ],
  };
}
