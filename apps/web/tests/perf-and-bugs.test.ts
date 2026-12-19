import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  accumulateDaemonEvent,
  classifyDaemonEvent,
  createEmptyBatch,
  fetchIncrementalSlices,
  sameJsonValue,
} = await import("../src/hooks/daemonIncremental.ts");
const { hydrateFromDaemon } = await import("../src/hooks/daemonHydrate.ts");
const { MAIN_BRAIN_BOT } = await import("../src/types/domain.ts");

test("Phase1-Hotspot1: WS event classification routes to minimal slices & incremental fetch avoids full storm", async () => {
  const mkEv = (type: string, spaceId: string | null = "sp-1") => ({
    cursor: 1,
    type,
    spaceId,
    authorityEpoch: 1,
    timestampMs: Date.now(),
    payload: {},
  });

  assert.deepEqual(classifyDaemonEvent(mkEv("memory.upserted")), ["memories"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("note.updated")), ["notes"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("commitment.updated")), ["commitments"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("effect.prepared")), ["effects"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("settings.model_updated", null)), ["modelSettings", "providers"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("compartment.shredded", null)), ["full"]);
  assert.deepEqual(classifyDaemonEvent(mkEv("daemon.started", null)), []);
  assert.deepEqual(classifyDaemonEvent(mkEv("future.unknown.event", null)), ["full"]);

  const batch = createEmptyBatch();
  accumulateDaemonEvent(batch, mkEv("memory.upserted", "sp-1"));
  accumulateDaemonEvent(batch, mkEv("memory.deleted", "sp-1"));

  const called: string[] = [];
  const fakeClient = {
    listMemories: async () => {
      called.push("listMemories");
      return { entries: [], total: 0, limit: 200, offset: 0, hasMore: false };
    },
    listMemoryConflicts: async () => {
      called.push("listMemoryConflicts");
      return { conflicts: [] };
    },
    listSpaces: async () => {
      called.push("listSpaces");
      return { spaces: [] };
    },
    listCommitments: async () => {
      called.push("listCommitments");
      return { commitments: [] };
    },
  };

  await fetchIncrementalSlices(fakeClient as never, batch, {
    spaces: [],
    bots: [MAIN_BRAIN_BOT],
  });
  assert.deepEqual(called, ["listMemories", "listMemoryConflicts"]);
  assert.equal(sameJsonValue([{ id: "a" }], [{ id: "a" }]), true);
  assert.equal(sameJsonValue([{ id: "a" }], [{ id: "b" }]), false);
});

test("Phase1-Hotspot1: hydrateFromDaemon lazy-loads archived spaces without per-space HTTP fan-out", async () => {
  const spaceDetailCalls: string[] = [];
  const fakeClient = {
    health: async () => ({ ok: true, version: "0.4.0" }),
    getAuthSession: async () => ({ authenticated: true, principal: "human", isHuman: true, spaceId: null }),
    listSpaces: async () => ({
      spaces: [
        { id: "sp-active", name: "Active", mountedFolders: [], compartmentId: "c1", lifecycleState: "active", isCodeSpace: false, updatedAtMs: 1 },
        { id: "sp-archived", name: "Archived", mountedFolders: [], compartmentId: "c2", lifecycleState: "archived", isCodeSpace: false, updatedAtMs: 1 },
      ],
    }),
    listBots: async () => ({ bots: [] }),
    listMemories: async () => ({ entries: [], total: 0, limit: 200, offset: 0, hasMore: false }),
    listMemoryConflicts: async () => ({ conflicts: [] }),
    listCommitments: async () => ({ commitments: [] }),
    listEffects: async () => ({ effects: [] }),
    listSecrets: async (spId?: string) => {
      if (spId) spaceDetailCalls.push(`secrets:${spId}`);
      return { secrets: [] };
    },
    getPrivacyAudit: async () => null,
    getSpendSummary: async () => null,
    probeProviders: async () => null,
    getModelSettings: async () => null,
    listNotes: async (spId: string) => {
      spaceDetailCalls.push(`notes:${spId}`);
      return { notes: [] };
    },
    listDeliberations: async (spId: string) => {
      spaceDetailCalls.push(`delibs:${spId}`);
      return { deliberations: [] };
    },
    listSpaceBots: async (spId: string) => {
      spaceDetailCalls.push(`bots:${spId}`);
      return { spaceBots: [] };
    },
    listWorkstreams: async (spId: string) => {
      spaceDetailCalls.push(`ws:${spId}`);
      return { workstreams: [] };
    },
    listSpaceConversations: async (spId: string) => {
      spaceDetailCalls.push(`convs:${spId}`);
      return { spaceId: spId, conversations: [] };
    },
  };

  const res = await hydrateFromDaemon(fakeClient as never, MAIN_BRAIN_BOT);
  assert.equal(res.state, "ready");
  assert.ok(spaceDetailCalls.every((c) => !c.includes("sp-archived")), `Archived space should be lazy-loaded, got: ${spaceDetailCalls.join(", ")}`);
  assert.ok(spaceDetailCalls.some((c) => c === "notes:sp-active"));
});

test("Phase1-Hotspots 2/3/4: zero live feGaussianBlur, zero idle infinite totem blink, zero transition-[width], perf-mode hook present", () => {
  const logoSrc = fs.readFileSync(path.join(srcRoot, "ui/SilanLogo.tsx"), "utf8");
  assert.doesNotMatch(logoSrc, /<feGaussianBlur\b/, "SilanLogo must not run live feGaussianBlur inside animated groups");

  const agentMotionCss = fs.readFileSync(path.join(srcRoot, "styles/silan-agent-motion.css"), "utf8");
  assert.doesNotMatch(
    agentMotionCss,
    /\[data-agent-state="idle"\]\s+\.silan-totem-blink\s*\{[^}]*infinite/,
    "Idle AgentTotem must have zero infinite animations",
  );

  const sidebarSrc = fs.readFileSync(path.join(srcRoot, "components/Sidebar.tsx"), "utf8");
  const wbSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/WorkbenchHost.tsx"), "utf8");
  assert.doesNotMatch(sidebarSrc, /transition-\[width\]/, "Sidebar must not animate layout width");
  assert.doesNotMatch(wbSrc, /transition-\[width\]/, "WorkbenchHost must not animate layout width");

  const materialsCss = fs.readFileSync(path.join(srcRoot, "styles/materials.css"), "utf8");
  assert.match(materialsCss, /\[data-perf-mode="smooth"\]/, "materials.css must expose global data-perf-mode=smooth hook");
  assert.match(materialsCss, /contain:\s*layout style paint/, ".mat-sheet must enable CSS containment");

  const paletteSrc = fs.readFileSync(path.join(srcRoot, "components/CommandPalette.tsx"), "utf8");
  assert.match(paletteSrc, /if\s*\(!props\.open\)\s*return null;/, "CommandPalette must short-circuit before building PaletteRow JSX when closed");
});
