import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ts from "typescript";
import type { PlaybookDefinitionV2, PlaybookEvolutionProposal, PlaybookRunV2 } from "../src/lib/v05Contracts.ts";
import type { SpaceNote } from "../src/types/domain.ts";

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
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { PlaybookV2TrendSparkline } = await import("../src/features/playbooks/PlaybookV2TrendSparkline.tsx");
const { PlaybookV2Runner, buildInitialPlaybookInputs, serializePlaybookInputs } = await import("../src/features/playbooks/PlaybookV2Runner.tsx");
const { PlaybookV2ReflectCard, formatPlaybookPatchOp } = await import("../src/features/playbooks/PlaybookV2ReflectCard.tsx");
const { normalizePlaybookSlug } = await import("../src/features/playbooks/PlaybookV2CrystallizeModal.tsx");
const { mergeTemplateCaps } = await import("../src/features/playbooks/PlaybookV1DeepReadCard.tsx");
const { PlaybooksWorkspace, isDeepReadRecalcPlaybook, summarizeDeepReadResult } = await import("../src/features/playbooks/PlaybooksWorkspace.tsx");
const { isPlaybookVersionConflictError } = await import("../src/api/playbooksV2Api.ts");
const { SilanApiError } = await import("../src/api/silanTransport.ts");

function wrapQuery(node: React.ReactElement): React.ReactElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client: qc }, node);
}

const sampleNotes: SpaceNote[] = [
  { id: "note-1", title: "季度经营复盘", kind: "synthesis", updatedAtMs: 1000, blocks: [] } as unknown as SpaceNote,
  { id: "note-2", title: "进货与发票底稿", kind: "note", updatedAtMs: 2000, blocks: [] } as unknown as SpaceNote,
];

const samplePlaybook: PlaybookDefinitionV2 = {
  id: "pbv2_demo",
  spaceId: "sp-1",
  compartmentId: "cmp-1",
  slug: "monthly-recalc",
  version: 1,
  status: "published",
  name: "月度资料核对与复算",
  description: "核对多份资料并按规则表复算关键数字",
  inputs: [
    { name: "sources", slotType: "source_bundle", description: "待核验资料集合", required: true },
    { name: "summaryNote", slotType: "note_ref", description: "汇总动态笔记", required: false },
    { name: "glob", slotType: "folder_glob", description: "资料目录匹配", required: false },
    { name: "files", slotType: "file_list", description: "附加文件清单", required: false },
    { name: "recalcRules", slotType: "table_rules", description: "容差核对规则", required: false },
    { name: "archiveMode", slotType: "enum", description: "归档方式", required: false, enumValues: ["仅更新笔记", "双份同步"] },
    { name: "toleranceAbs", slotType: "number", description: "误差上限", required: false, defaultValue: 0.5 },
    { name: "autoReplan", slotType: "boolean", description: "缺失字段自动换路", required: false, defaultValue: true },
    { name: "remark", slotType: "string", description: "补充备注", required: false },
  ],
  steps: [
    { id: "st_1", title: "读取并对齐资料", description: "核查选定文档与笔记", actionKind: "inspect", executorBinding: "deterministic" },
    { id: "st_2", title: "隔离沙箱复算", description: "按容差规则重算", actionKind: "compute", executorBinding: "deterministic", replanHint: "缺列时自动切换反推子路径" },
    { id: "st_3", title: "等待人工签收", description: "确认摘要无误后归档", actionKind: "draft", executorBinding: "s2" },
  ],
  acceptancePredicates: [
    { id: "p_det", kind: "deterministic_assertion", label: "汇总勾稽无差异", required: true, expression: "zero_discrepancies" },
    { id: "p_sbx", kind: "sandbox_recipe", label: "沙箱配方退出码 0", required: true, recipeName: "recalc-check" },
    { id: "p_rub", kind: "isolated_rubric_review", label: "洁净室独立盲审", required: true, rubric: "检查引用完整性", minPassScore: 0.75 },
    { id: "p_hum", kind: "human_signoff", label: "归档前人工签收", required: true, prompt: "确认后签收" },
  ],
  replanHints: [],
  contributorBotIds: [],
  createdAtMs: 1000,
  updatedAtMs: 1000,
};

function mkRun(id: string, createdAtMs: number, humanActiveMs: number, interventionCount: number, status: PlaybookRunV2["status"] = "completed"): PlaybookRunV2 {
  return {
    id,
    playbookId: samplePlaybook.id,
    playbookVersion: 1,
    spaceId: "sp-1",
    compartmentId: "cmp-1",
    planRunId: `plan_${id}`,
    status,
    inputsDigestSha256: "a".repeat(64),
    humanActiveMs,
    interventionCount,
    telemetryEvents: [],
    acceptanceResults: [],
    deliverableSummary: "摘要已完成",
    outputRef: {},
    contributorBotIds: [],
    createdAtMs,
    completedAtMs: status === "completed" ? createdAtMs + 1000 : null,
  };
}

test("Wave E4 S2-B (1): PlaybookV2TrendSparkline renders accessible inline SVG for 0, 1, and N runs with zero NaN", () => {
  const zeroHtml = renderToStaticMarkup(React.createElement(PlaybookV2TrendSparkline, { runs: [] }));
  assert.match(zeroHtml, /<svg[^>]*role="img"[^>]*aria-label="[^"]*暂无运行记录/);
  assert.match(zeroHtml, /<line /);
  assert.doesNotMatch(zeroHtml, /NaN/);
  assert.match(zeroHtml, /等待首轮运行/);

  const oneHtml = renderToStaticMarkup(React.createElement(PlaybookV2TrendSparkline, { runs: [mkRun("r1", 1000, 120_000, 3)] }));
  assert.match(oneHtml, /<svg[^>]*role="img"/);
  assert.match(oneHtml, /<polyline /);
  assert.match(oneHtml, /<circle /);
  assert.match(oneHtml, /120秒/);
  assert.match(oneHtml, /3次/);
  assert.doesNotMatch(oneHtml, /NaN/);

  // Pass unsorted timestamps to prove chronological sorting
  const multiRuns = [
    mkRun("r4", 4000, 80_000, 1),
    mkRun("r1", 1000, 240_000, 6),
    mkRun("r3", 3000, 120_000, 2),
    mkRun("r2", 2000, 180_000, 4),
  ];
  const multiHtml = renderToStaticMarkup(React.createElement(PlaybookV2TrendSparkline, { runs: multiRuns }));
  assert.equal((multiHtml.match(/<polyline /g) ?? []).length, 2, "must render solid seconds polyline + dashed count polyline");
  assert.match(multiHtml, /stroke-dasharray="3 3"/);
  assert.equal((multiHtml.match(/<circle /g) ?? []).length, 4);
  assert.match(multiHtml, /耗时下降 67%/);
  assert.match(multiHtml, /240秒 → 80秒/);
  assert.match(multiHtml, /6次 → 1次/);
  assert.doesNotMatch(multiHtml, /NaN/);
});

test("Wave E4 S2-B (2): PlaybookV2Runner renders domain-neutral structured inputs (0 textareas), truthful idle badges, inline replan & live signoff", () => {
  const init = buildInitialPlaybookInputs(samplePlaybook, sampleNotes);
  assert.deepEqual((init.sources as { noteIds: string[] }).noteIds, ["note-1"]);
  assert.equal(init.toleranceAbs, 0.5);
  assert.equal(init.autoReplan, true);
  assert.equal(init.archiveMode, "仅更新笔记");

  const serialized = serializePlaybookInputs(samplePlaybook, {
    ...init,
    recalcRules: [
      { id: "rule_1", label: "总计核对", operation: "sum", operandKeys: "rev_q1, rev_q2", targetKey: "rev_total", expectedValue: "" },
      { id: "rule_2", label: "毛利阈值", operation: "ratio", operandKeys: "gross_profit, rev_total", targetKey: "", expectedValue: "0.42" },
      { id: "rule_empty_ops", label: "缺操作数行", operation: "sum", operandKeys: " , ， ", targetKey: "rev_total", expectedValue: "" },
    ],
  });
  assert.deepEqual(serialized.recalcRules, [
    { id: "rule_1", label: "总计核对", operation: "sum", operandKeys: ["rev_q1", "rev_q2"], targetKey: "rev_total" },
    { id: "rule_2", label: "毛利阈值", operation: "ratio", operandKeys: ["gross_profit", "rev_total"], expectedValue: 0.42 },
  ]);

  // Idle state: ZERO runs -> ZERO fake "已通过" / "已完成" badges, ZERO <textarea>
  const idleHtml = renderToStaticMarkup(
    wrapQuery(
      React.createElement(PlaybookV2Runner, {
        spaceId: "sp-1",
        playbook: samplePlaybook,
        runs: [],
        spaceNotes: sampleNotes,
        onNotify: () => {},
      }),
    ),
  );
  assert.doesNotMatch(idleHtml, /<textarea/i, "must use structured domain-neutral inputs with ZERO raw JSON textarea");
  assert.match(idleHtml, /role="switch"/);
  assert.match(idleHtml, /type="number"/);
  assert.match(idleHtml, /role="combobox"/);
  assert.match(idleHtml, /新增一条规则/);
  assert.match(idleHtml, /确定性断言/);
  assert.match(idleHtml, /沙箱配方/);
  assert.match(idleHtml, /洁净室盲审/);
  assert.match(idleHtml, /人工签收/);
  assert.match(idleHtml, /未运行/);
  assert.doesNotMatch(idleHtml, /已通过/, "idle runner must never show hardcoded 已通过 before any run exists");
  assert.doesNotMatch(idleHtml, /确认签收/, "idle runner must not show signoff CTA before awaiting_signoff");

  // Awaiting signoff + inline replan callout
  const awaitingRun: PlaybookRunV2 = {
    ...mkRun("r_wait", 5000, 90_000, 2, "awaiting_signoff"),
    telemetryEvents: [
      { telemetryId: "telem_0123456789abcdef", stepIndex: 1, frictionKind: "replan_triggered", durationMs: 420, humanActiveMs: 1000, interventionCount: 1, recordedAtMs: 5001 },
    ],
    acceptanceResults: [
      { predicateId: "p_det", kind: "deterministic_assertion", passed: true, detail: "全部勾稽一致", isolatedRunId: null, score: 1, evaluatedAtMs: 5002 },
      { predicateId: "p_sbx", kind: "sandbox_recipe", passed: true, detail: "沙箱退出码 0", isolatedRunId: null, score: 1, evaluatedAtMs: 5002 },
      { predicateId: "p_rub", kind: "isolated_rubric_review", passed: true, detail: "盲审得分 0.92", isolatedRunId: "iso_1", score: 0.92, evaluatedAtMs: 5002 },
      { predicateId: "p_hum", kind: "human_signoff", passed: false, detail: "等待人工最终确认", isolatedRunId: null, score: null, evaluatedAtMs: 5002 },
    ],
  };
  const waitHtml = renderToStaticMarkup(
    wrapQuery(
      React.createElement(PlaybookV2Runner, {
        spaceId: "sp-1",
        playbook: samplePlaybook,
        runs: [awaitingRun],
        spaceNotes: sampleNotes,
        onNotify: () => {},
      }),
    ),
  );
  assert.match(waitHtml, /内联换路提示/);
  assert.match(waitHtml, /缺列时自动切换反推子路径/);
  assert.match(waitHtml, /等待确认/);
  assert.match(waitHtml, /确认签收/);
});

test("Wave E4 S2-B (3): PlaybookV2ReflectCard formats patch ops in plain Chinese and renders 409 conflict recovery", () => {
  const op1 = formatPlaybookPatchOp({ op: "add_replan_hint", stepIndex: 1, hintCode: "prefer_deterministic_precheck" }, samplePlaybook.steps);
  assert.match(op1.detail, /隔离沙箱复算/);
  assert.match(op1.detail, /确定性预检/);

  const op2 = formatPlaybookPatchOp({ op: "tighten_executor_binding", stepIndex: 2, binding: "deterministic" }, samplePlaybook.steps);
  assert.match(op2.detail, /确定性执行/);

  const op3 = formatPlaybookPatchOp(
    { op: "add_acceptance_predicate", predicate: { id: "p_new", kind: "deterministic_assertion", label: "余额连续性", required: true, expression: "zero_discrepancies" } },
    samplePlaybook.steps,
  );
  assert.match(op3.detail, /余额连续性/);

  assert.equal(isPlaybookVersionConflictError(new SilanApiError(409, "PlaybookVersionConflict", "Expected baseVersion=1")), true);
  assert.equal(isPlaybookVersionConflictError(new SilanApiError(400, "BadRequest", "bad")), false);

  const proposal: PlaybookEvolutionProposal = {
    id: "prop_1",
    playbookId: samplePlaybook.id,
    spaceId: "sp-1",
    compartmentId: "cmp-1",
    baseVersion: 1,
    status: "pending",
    evidenceTelemetryIds: ["telem_0123456789abcdef"],
    rationale: "近期 2 轮运行中步骤 2 出现重复人工修正，建议收紧执行方式。",
    patchOps: [
      { op: "add_replan_hint", stepIndex: 1, hintCode: "prefer_deterministic_precheck" },
      { op: "tighten_executor_binding", stepIndex: 2, binding: "deterministic" },
    ],
    contributorBotIds: [],
    publishedVersion: null,
    createdAtMs: 6000,
    resolvedAtMs: null,
  };

  const conflictHtml = renderToStaticMarkup(
    wrapQuery(
      React.createElement(PlaybookV2ReflectCard, {
        spaceId: "sp-1",
        playbook: samplePlaybook,
        proposals: [proposal],
        initialConflictMessage: "你在审核期间，该流程已被更新为更新版本。",
        onPublished: () => {},
        onReloadLatest: async () => {},
        onNotify: () => {},
      }),
    ),
  );
  assert.match(conflictHtml, /反思优化提案/);
  assert.match(conflictHtml, /v2/);
  assert.match(conflictHtml, /role="alert"/);
  assert.match(conflictHtml, /版本冲突/);
  assert.match(conflictHtml, /加载最新版本并重新比对/);
  assert.match(conflictHtml, /批准并发布 v2/);
  assert.match(conflictHtml, /拒绝/);

  // NB-3: When no pending proposal exists but conflictMsg is present, show amber warning (never green CheckCircle / 已完成)
  const noPendingConflictHtml = renderToStaticMarkup(
    wrapQuery(
      React.createElement(PlaybookV2ReflectCard, {
        spaceId: "sp-1",
        playbook: samplePlaybook,
        proposals: [],
        initialConflictMessage: "基线版本已过期",
        onPublished: () => {},
        onReloadLatest: async () => {},
        onNotify: () => {},
      }),
    ),
  );
  assert.match(noPendingConflictHtml, /基线版本已过期/);
  assert.match(noPendingConflictHtml, /text-amber/);
  assert.doesNotMatch(noPendingConflictHtml, /已完成/);
});

test("Wave E4 S2-B (4): PlaybooksWorkspace preserves v0.4 exports, unique DOM ids, crystallize slug rules & strict LOC / brand caps", () => {
  assert.equal(isDeepReadRecalcPlaybook("deep-read-recalc-v1"), true);
  assert.equal(isDeepReadRecalcPlaybook("custom-v2"), false);
  assert.equal(summarizeDeepReadResult({ status: "completed", sourcesIngested: 2 })[0]?.value, "已通过");

  assert.match(normalizePlaybookSlug("Monthly Invoice Check!"), /^[a-z0-9][a-z0-9._-]{0,79}$/);
  assert.match(normalizePlaybookSlug("月度资料核对"), /^[a-z0-9][a-z0-9._-]{0,79}$/);

  const wsHtml = renderToStaticMarkup(
    wrapQuery(
      React.createElement(PlaybooksWorkspace, {
        daemonReady: false,
        spaces: [{ id: "sp-1", name: "个人写作空间" } as never],
        activeSpaceId: "sp-1",
        notesBySpace: { "sp-1": sampleNotes },
        onNotify: () => {},
      }),
    ),
  );
  assert.match(wsHtml, /流程/);
  assert.match(wsHtml, /发起反思优化/);
  assert.match(wsHtml, /新建 \/ 沉淀为流程/);

  const ids = [...wsHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ids.length, new Set(ids).size, `Duplicate DOM ids found: ${ids.join(", ")}`);

  // NB-2: mergeTemplateCaps preserves allowedFallbackProviders
  const mergedCaps = mergeTemplateCaps(
    { verificationRecipes: [], reviewRecipes: [], remoteComputeGates: [], allowedFallbackProviders: ["anthropic", "openai"] },
    {
      id: "tpl-1", label: "核验模板", audience: "通用", summary: "模板",
      capabilities: { verificationRecipes: [{ id: "r1", label: "清单", kind: "checklist" }], reviewRecipes: [], remoteComputeGates: [] },
    },
  );
  assert.deepEqual(mergedCaps.allowedFallbackProviders, ["anthropic", "openai"]);

  // NB-3 & QA NB3: no hardcoded default-sandbox-check, keyed reflect card, onEnsureSpaceLoaded hook
  const modalSrc = fs.readFileSync(path.join(srcRoot, "features/playbooks/PlaybookV2CrystallizeModal.tsx"), "utf8");
  assert.doesNotMatch(modalSrc, /default-sandbox-check/);
  const wsSrc = fs.readFileSync(path.join(srcRoot, "features/playbooks/PlaybooksWorkspace.tsx"), "utf8");
  assert.match(wsSrc, /<PlaybookV2ReflectCard[\s\S]*key=\{resolvedPlaybook\.id\}/);
  assert.match(wsSrc, /onEnsureSpaceLoaded\?:/);

  const caps: Record<string, number> = {
    "features/playbooks/PlaybookV1DeepReadCard.tsx": 180,
    "features/playbooks/PlaybookV2TrendSparkline.tsx": 60,
    "features/playbooks/PlaybookV2Runner.tsx": 305,
    "features/playbooks/PlaybookV2ReflectCard.tsx": 200,
    "features/playbooks/PlaybookV2CrystallizeModal.tsx": 200,
    "features/playbooks/PlaybooksWorkspace.tsx": 340,
  };
  for (const [rel, cap] of Object.entries(caps)) {
    const raw = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    const trimCount = raw.trimEnd().split("\n").length;
    const rawCount = raw.split("\n").length;
    assert.ok(trimCount <= cap, `${rel} trim LOC ${trimCount} exceeds cap ${cap}`);
    assert.ok(rawCount <= cap, `${rel} raw LOC ${rawCount} exceeds cap ${cap}`);
    assert.doesNotMatch(raw, /innerHTML|dangerouslySetInnerHTML/, `${rel} must never use innerHTML`);
    assert.doesNotMatch(raw, /\bRobot\b|\bSparkle\b/, `${rel} must never use banned Robot/Sparkle icons`);
    assert.doesNotMatch(raw, /Ring-0|effectId|recharts|chart\.js|echarts|@xyflow/i, `${rel} must not contain raw dev jargon or chart libs`);
  }
});
