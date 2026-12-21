import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import type { DaemonEffectSummary } from "../src/api/silanTypes.ts";
import type { Persona, SessionThreadSummary } from "../src/types/domain.ts";
import type { UndoFileOutcome } from "../src/lib/v04Contracts.ts";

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
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { pickVisibleTrayEffect, resolveTuckedTrayMode } = await import("../src/components/TuckedTray.tsx");
const { describeUndoOutcome } = await import("../src/components/AutoRuleReceiptToast.tsx");

function mkEffect(effectId: string, state: string, spaceId = "sp-1"): DaemonEffectSummary {
  return {
    effectId,
    spaceId,
    portId: "files.write",
    sinkId: "workspace",
    effectiveClass: "reversible_local",
    state,
    targetPath: "notes/plan.md",
    preHash: null,
    postHash: null,
    authorizeEpoch: 1,
    execExpiresWallMs: 0,
    outcomeDetail: "写入目标计划文档",
  };
}

const mainPersona: Persona = { id: "silan", name: "Silan", roleLabel: "主脑", isRole: false };
const rolePersona: Persona = { id: "bot-1", botId: "bot-1", name: "路线核对", roleLabel: "只读切片", isRole: true };
const samplePlan = { id: "plan-1", goal: "核对京都行程与预约", verifiedCount: 1, totalCount: 3, status: "running" };
const sampleThread: SessionThreadSummary = {
  id: "th-1",
  title: "岚山一日路线核对",
  scopeKind: "space",
  spaceId: "sp-1",
  persona: mainPersona,
  turns: [],
  updatedAtMs: 1000,
};

test("Wave F3-1: resolveTuckedTrayMode enforces strict P0 -> P1 -> P1.5 -> P2 -> P3 priority & non-destructive preservation", () => {
  const eff = mkEffect("eff-1", "Proposed");

  // Full stack present -> P0 wins
  const m0 = resolveTuckedTrayMode({
    pendingEffect: eff,
    persona: rolePersona,
    activePlan: samplePlan,
    runningThread: sampleThread,
    runningThreadStatus: "working",
    hasResumeThread: true,
    selectionQuote: "若遇中雨改去美术馆",
  });
  assert.equal(m0?.kind, "effect");

  // Without P0 -> P1 wins
  const m1 = resolveTuckedTrayMode({
    pendingEffect: null,
    persona: rolePersona,
    activePlan: samplePlan,
    runningThread: sampleThread,
    hasResumeThread: true,
    selectionQuote: "若遇中雨改去美术馆",
  });
  assert.equal(m1?.kind, "persona");

  // Non-destructive toggle off P1 -> P1.5 surfaces cleanly without losing plan/thread/quote state
  const m15 = resolveTuckedTrayMode({
    pendingEffect: null,
    persona: mainPersona,
    activePlan: samplePlan,
    runningThread: sampleThread,
    hasResumeThread: true,
    selectionQuote: "若遇中雨改去美术馆",
  });
  assert.equal(m15?.kind, "plan");
  if (m15?.kind === "plan") {
    assert.equal(m15.plan.verifiedCount, 1);
    assert.equal(m15.plan.totalCount, 3);
  }

  // Completed / abandoned plan falls through to P2 running thread
  const m2 = resolveTuckedTrayMode({
    pendingEffect: null,
    persona: mainPersona,
    activePlan: { ...samplePlan, status: "completed" },
    runningThread: sampleThread,
    runningThreadStatus: "waiting",
    hasResumeThread: true,
    selectionQuote: "若遇中雨改去美术馆",
  });
  assert.equal(m2?.kind, "thread");
  if (m2?.kind === "thread") assert.equal(m2.status, "waiting");

  // Without P0..P2 -> P3 selection quote surfaces trimmed
  const m3 = resolveTuckedTrayMode({
    pendingEffect: null,
    persona: mainPersona,
    activePlan: null,
    runningThread: null,
    selectionQuote: "  若遇中雨改去美术馆  ",
  });
  assert.equal(m3?.kind, "quote");
  if (m3?.kind === "quote") assert.equal(m3.quote, "若遇中雨改去美术馆");

  // Whitespace-only quote returns null
  assert.equal(
    resolveTuckedTrayMode({
      pendingEffect: null,
      persona: mainPersona,
      activePlan: null,
      runningThread: null,
      selectionQuote: "   ",
    }),
    null,
  );

  // pickVisibleTrayEffect remains intact (Proposed/Prepared > Authorized)
  const picked = pickVisibleTrayEffect([mkEffect("a", "Authorized"), mkEffect("p", "Prepared")], "sp-1", new Set());
  assert.equal(picked?.effectId, "p");
});

test("Wave F3-2: describeUndoOutcome handles all 3 UndoFileOutcome variants honestly", () => {
  const restored: UndoFileOutcome = {
    status: "Undone",
    effectId: "eff-1",
    undoEffectId: "undo-1",
    targetPath: "notes/trip.md",
    restoredAction: "restored_content",
    preHash: "aaa",
    postHash: "bbb",
  };
  const rRestored = describeUndoOutcome(restored);
  assert.equal(rRestored.kind, "undone");
  assert.match(rRestored.detail, /notes\/trip\.md/);
  assert.match(rRestored.detail, /恢复/);

  const deleted: UndoFileOutcome = {
    status: "Undone",
    effectId: "eff-2",
    undoEffectId: "undo-2",
    targetPath: "notes/new.md",
    restoredAction: "deleted_created_file",
    preHash: "000",
    postHash: "ccc",
  };
  const rDeleted = describeUndoOutcome(deleted);
  assert.equal(rDeleted.kind, "undone");
  assert.match(rDeleted.detail, /notes\/new\.md/);
  assert.match(rDeleted.detail, /移除/);

  const pending: UndoFileOutcome = {
    status: "PendingApproval",
    effectId: "eff-3",
    undoEffectId: "undo-3",
    targetPath: "notes/shared.md",
    state: "Proposed",
    effectiveClass: "reversible",
  };
  const rPending = describeUndoOutcome(pending);
  assert.equal(rPending.kind, "pending");
  assert.match(rPending.title, /待确认/);
  assert.match(rPending.detail, /notes\/shared\.md/);

  const conflict: UndoFileOutcome = {
    status: "ConflictPreservedUserEdit",
    effectId: "eff-4",
    targetPath: "notes/draft.md",
    conflictPath: "notes/.silan-conflict-undo-eff-4.md",
    expectedPostHash: "h1",
    observedHash: "h2",
    originalExisted: true,
  };
  const rConflict = describeUndoOutcome(conflict);
  assert.equal(rConflict.kind, "conflict");
  assert.equal(rConflict.conflictPath, "notes/.silan-conflict-undo-eff-4.md");
  assert.match(rConflict.title, /保留你的手工编辑/);
  assert.match(rConflict.detail, /\.silan-conflict-undo-eff-4\.md/);
});

test("Wave F3-3: FolderWorkbench single-tier header, lazy CodeMirror, ExecutionSurface lazy sub-panels & strict LOC caps", () => {
  const wbSrc = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  assert.match(wbSrc, /lazy\(\(\)\s*=>\s*import\(["']\.\/LazyCodeDiffSurface["']\)\)/);
  assert.doesNotMatch(wbSrc, /key=\{p\.activeTab\}/);
  assert.doesNotMatch(wbSrc, /\bRobot\b/);
  assert.equal((wbSrc.match(/role="tablist"/g) ?? []).length, 1, "FolderWorkbench must render a single unified tablist in header");
  assert.ok(wbSrc.indexOf("if (!props.open) return null;") < wbSrc.indexOf("function FolderWorkbenchInner"));

  const execSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/ExecutionSurface.tsx"), "utf8");
  assert.match(execSrc, /subTab === "plans" && <PlanStepsPanel/);
  assert.match(execSrc, /subTab === "verify" && <VerificationRecipesPanel/);
  assert.match(execSrc, /subTab === "browser" && <ManagedBrowserPanel/);
  assert.match(execSrc, /subTab === "cleanroom" && <CleanRoomPanel/);
  assert.match(execSrc, /subTab === "collab" && <CollaborationPanel/);

  const traySrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/TuckedTrayView.tsx"), "utf8");
  assert.match(traySrc, /break-words whitespace-normal/);
  assert.match(traySrc, /查看全文/);

  const caps: Record<string, number> = {
    "features/playbooks/PlaybooksWorkspace.tsx": 340,
    "components/workbench/PlanStepsPanel.tsx": 280,
    "components/workbench/VerificationRecipesPanel.tsx": 230,
    "components/workbench/ManagedBrowserPanel.tsx": 240,
    "components/workbench/CleanRoomPanel.tsx": 240,
    "components/workbench/CollaborationPanel.tsx": 260,
    "components/workbench/ExecutionSurface.tsx": 270,
    "features/space/FolderWorkbench.tsx": 350,
    "components/AutoRuleReceiptToast.tsx": 210,
    "components/TuckedTray.tsx": 310,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lineCount = fs.readFileSync(path.join(srcRoot, rel), "utf8").trimEnd().split("\n").length;
    assert.ok(lineCount <= maxLoc, `${rel} exceeded LOC cap: ${lineCount} > ${maxLoc}`);
  }
});
