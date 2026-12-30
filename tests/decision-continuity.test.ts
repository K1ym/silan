import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
  type Message,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import type { PostTurnMemoryJudge } from "../packages/cognition/src/index.ts";

// These tests verify real daemon memory distillation, pre-model dynamic context injection,
// static SystemMessage prefix isolation, tail active-constraints placement, cross-model /
// fresh-conversation continuity, persisted draft records, and space-scoped retrieval.
// `fauxProvider` is strictly a deterministic transport stub: it captures the exact `ctx.messages`
// sent to a model and issues scripted `doc_search` calls to exercise the authorized tool path.
// It NEVER proves autonomous model tool selection, comprehension, or editorial judgment.

const STUB_TOOL_PATH_COMPLETE = "stub:tool_path_complete";
const ACTIVE_CONSTRAINTS_TAIL_RX =
  /<active_constraints_tail authority="context_only">[\s\S]*?<\/active_constraints_tail>/g;

interface MemoryEntryView {
  readonly id: string;
  readonly spaceId: string | null;
  readonly layer: string;
  readonly title: string;
  readonly content: string;
  readonly tags: string[];
  readonly validFromMs: number;
  readonly validToMs: number | null;
  readonly evidenceQuote: string;
}

interface NoteView {
  readonly id: string;
  readonly title: string;
  readonly tags: string[];
  readonly revision: number;
  readonly blocks: Array<{ readonly id: string; readonly content: string }>;
}

interface TurnResponseView {
  readonly turnId: string;
  readonly executedHarness: string;
  readonly replyText: string;
  readonly modelResult: {
    readonly provider: string;
    readonly modelId: string;
  };
}

interface DocSearchPayload {
  readonly query: string;
  readonly engine: string;
  readonly truncated: boolean;
  readonly files: Array<{ readonly path: string; readonly snippet: string }>;
  readonly notes: Array<{ readonly noteId: string; readonly blockId: string; readonly title: string; readonly snippet: string }>;
  readonly memory: Array<{ readonly memoryId: string; readonly title: string; readonly snippet: string }>;
  readonly history?: Array<{
    readonly kind: string;
    readonly turnId: string | null;
    readonly conversationId: string;
    readonly role: string;
    readonly snippet: string;
  }>;
}

interface CapturedStepView {
  readonly system: SystemMessage;
  readonly staticPrefixSignature: string;
  readonly roles: string[];
  readonly nonSystemText: string;
  readonly tailUserText: string;
  readonly activeConstraintsTailBlocks: string[];
}

async function apiJson<T>(
  daemon: DaemonHandle,
  method: "GET" | "POST",
  route: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(daemon.url + route, {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    headers: {
      authorization: `Bearer ${daemon.authToken}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
  });
  const data = await response.json();
  assert.ok(response.ok, `${method} ${route} failed (${response.status}): ${JSON.stringify(data)}`);
  return data as T;
}

async function waitForMemories(
  daemon: DaemonHandle,
  spaceId: string,
  predicate: (entries: readonly MemoryEntryView[]) => boolean,
  label: string,
  timeoutMs = 2_500,
): Promise<MemoryEntryView[]> {
  const deadline = Date.now() + timeoutMs;
  let lastEntries: MemoryEntryView[] = [];
  while (Date.now() < deadline) {
    const payload = await apiJson<{ entries?: MemoryEntryView[] }>(
      daemon,
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(spaceId)}`,
    );
    lastEntries = payload.entries ?? [];
    if (predicate(lastEntries)) return lastEntries;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`Timed out waiting for ${label}; observed entries: ${JSON.stringify(lastEntries)}`);
}

function extractMessageText(message: Message): string {
  if (!("content" in message)) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => ("text" in part && typeof part.text === "string" ? part.text : JSON.stringify(part)))
      .join("\n");
  }
  return JSON.stringify(content);
}

function inspectCapturedStep(ctx: Context): CapturedStepView {
  const systemMessages = ctx.messages.filter((m): m is SystemMessage => m.role === "system");
  assert.equal(systemMessages.length, 1, `Expected exactly 1 leading SystemMessage, got ${systemMessages.length}`);
  assert.equal(ctx.messages[0]?.role, "system", "Leading message must be SystemMessage");
  const system = systemMessages[0]!;
  // Exclude volatile wrapper timestamp so static prefix stability is checked byte-for-byte.
  const staticPrefixSignature = JSON.stringify({
    content: system.content,
    sections: system.sections,
    toolsAdded: system.toolsAdded,
  });
  const nonSystemMessages = ctx.messages.filter((m) => m.role !== "system");
  const nonSystemText = nonSystemMessages.map(extractMessageText).join("\n");
  const lastMsg = ctx.messages[ctx.messages.length - 1];
  const tailUserText = lastMsg && lastMsg.role === "user" ? extractMessageText(lastMsg) : "";
  const activeConstraintsTailBlocks = tailUserText.match(ACTIVE_CONSTRAINTS_TAIL_RX) ?? [];
  return {
    system,
    staticPrefixSignature,
    roles: ctx.messages.map((m) => m.role),
    nonSystemText,
    tailUserText,
    activeConstraintsTailBlocks,
  };
}

function parseDocSearchToolResult(ctx: Context, toolCallId: string): DocSearchPayload {
  const matches = ctx.messages.filter((m) => m.role === "toolResult" && m.toolCallId === toolCallId);
  assert.equal(matches.length, 1, `Expected 1 toolResult for ${toolCallId}, got ${matches.length}`);
  const result = matches[0]!;
  assert.equal(result.role, "toolResult");
  assert.equal(result.isError, false, `doc_search toolResult ${toolCallId} returned error: ${extractMessageText(result)}`);
  return JSON.parse(extractMessageText(result)) as DocSearchPayload;
}

test("Winter issue (standard wording): pre-model dynamic context, static prefix isolation, and scripted history doc_search path", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-winter-"));
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-winter" });
  const models = createModels();
  models.setProvider(faux.provider);

  const choice = "冬季刊封面通常用哑光纸，因为上一期在灯下反光。这期例外改用亮光纸，下期恢复哑光纸。";
  // Fixture assistant reply for Turn 1 so post-turn distillation and history storage have a real draft-status turn to persist.
  const turn1AssistantFixture = "冬季刊给印厂的回信仍是草稿，尚未发送。";
  const markers = ["哑光纸", "灯下反光", "这期例外", "下期恢复", "尚未发送"] as const;

  const followUpContexts: Context[] = [];
  faux.setResponses([
    () => fauxAssistantMessage([fauxText(turn1AssistantFixture)]),
    (ctx) => {
      followUpContexts.push(ctx);
      // Scripted tool call exercising the S2 `doc_search` history retrieval path only (not autonomous model choice).
      return fauxAssistantMessage(
        [fauxToolCall("doc_search", { query: "冬季刊", sources: ["history"] }, { id: "scripted_winter_history" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      followUpContexts.push(ctx);
      return fauxAssistantMessage([fauxText(STUB_TOOL_PATH_COMPLETE)]);
    },
  ]);

  const winterJudge: PostTurnMemoryJudge = async (input) => {
    if (input.userPrompt === choice) {
      return {
        facts: [
          {
            sourceRole: "user_prompt",
            evidenceQuote: "冬季刊封面通常用哑光纸，因为上一期在灯下反光。",
            temporalScope: "long_term_preference",
          },
          {
            sourceRole: "user_prompt",
            evidenceQuote: "这期例外改用亮光纸，下期恢复哑光纸。",
            temporalScope: "current_period_exception",
            until: "default",
          },
          ...(input.assistantReply
            ? [
                {
                  sourceRole: "assistant_reply",
                  evidenceQuote: "冬季刊给印厂的回信仍是草稿，尚未发送。",
                  temporalScope: "draft_status",
                  until: "default",
                },
              ]
            : []),
        ],
      };
    }
    return { facts: [] };
  };

  const startup = createDaemon({
    dataDir,
    port: 0,
    models,
    postTurnMemoryJudge: winterJudge,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
  });
  t.after(async () => {
    try {
      await (await startup).close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const daemon = await startup;

  const { space } = await apiJson<{ space: { id: string } }>(daemon, "POST", "/api/spaces", { name: "刊物编辑" });
  const ask = (conversationId: string, prompt: string) =>
    apiJson<TurnResponseView>(daemon, "POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId,
      prompt,
      explicitWeight: "heavyweight",
    });

  const turn1 = await ask("paper_choice", choice);
  assert.equal(turn1.executedHarness, "s2");
  assert.ok(turn1.turnId.length > 0, "Turn 1 must return a persisted runtime turnId");
  const turn1Tag = `src:turn:${turn1.turnId.slice(0, 52)}`;

  const distilled = await waitForMemories(
    daemon,
    space.id,
    (entries) => {
      const fromTurn1 = entries.filter((e) => e.tags.includes(turn1Tag));
      return (
        fromTurn1.some((e) => e.tags.includes("temporal:long_term_preference")) &&
        fromTurn1.some((e) => e.tags.includes("temporal:current_period_exception")) &&
        fromTurn1.some((e) => e.tags.includes("temporal:draft_status"))
      );
    },
    "Turn 1 standard-wording distilled memories",
  );
  const turn1Memories = distilled.filter((e) => e.tags.includes(turn1Tag));

  const followUp = await ask("continue_issue", "接着弄冬季刊。");
  assert.equal(followUp.executedHarness, "s2");
  assert.equal(followUpContexts.length, 2, "Expected Step 0 pre-model context and Step 1 post-tool context");

  const step0 = inspectCapturedStep(followUpContexts[0]!);
  const step1 = inspectCapturedStep(followUpContexts[1]!);

  // 1. Fresh conversation boundary: Step 0 carries only [system, user], with zero raw prior conversation turns.
  assert.deepEqual(step0.roles, ["system", "user"]);
  assert.ok(step0.nonSystemText.includes(`[SituationFrame space=${space.id}]`));
  assert.ok(step0.nonSystemText.includes("# L1 Memory Catalog"));
  assert.ok(step0.nonSystemText.includes("接着弄冬季刊。"));

  // 2. Static prefix isolation & KV-cache stability across tool steps.
  assert.ok(
    step0.system.toolsAdded?.some((tool) => tool.name === "doc_search"),
    "S2 leading SystemMessage must expose doc_search",
  );
  assert.equal(
    step1.staticPrefixSignature,
    step0.staticPrefixSignature,
    "Static SystemMessage prefix must remain byte-identical across S2 tool steps",
  );
  for (const marker of markers) {
    assert.equal(
      step0.staticPrefixSignature.includes(marker),
      false,
      `Dynamic marker '${marker}' must never pollute static SystemMessage`,
    );
  }

  // 3. Dynamic context & dedicated tail <active_constraints_tail> carry real distilled memories.
  for (const mem of turn1Memories) {
    assert.ok(
      step0.nonSystemText.includes(mem.id),
      `Step 0 dynamic L1 catalog must reference persisted memory id ${mem.id}`,
    );
  }
  assert.equal(step0.activeConstraintsTailBlocks.length, 1, "Step 0 must attach <active_constraints_tail>");
  assert.equal(step1.activeConstraintsTailBlocks.length, 1, "Step 1 must re-attach <active_constraints_tail>");
  for (const tailBlock of [step0.activeConstraintsTailBlocks[0]!, step1.activeConstraintsTailBlocks[0]!]) {
    assert.ok(
      tailBlock.includes("这期例外") && tailBlock.includes("下期恢复"),
      `Tail active constraints block must carry exception + restoration: ${tailBlock}`,
    );
  }

  // 4. Scripted `doc_search(sources: ["history"])` tool-path probe returns real Turn 1 user & assistant records.
  const searchPayload = parseDocSearchToolResult(followUpContexts[1]!, "scripted_winter_history");
  assert.equal(searchPayload.truncated, false);
  assert.deepEqual(searchPayload.notes, [], 'sources=["history"] must not return notes');
  assert.deepEqual(searchPayload.memory, [], 'sources=["history"] must not return memory');
  const historyHits = searchPayload.history ?? [];
  const userTurnHit = historyHits.find(
    (h) => h.kind === "turn" && h.role === "user" && h.turnId === turn1.turnId && h.conversationId === "paper_choice",
  );
  const assistantTurnHit = historyHits.find(
    (h) =>
      h.kind === "turn" && h.role === "assistant" && h.turnId === turn1.turnId && h.conversationId === "paper_choice",
  );
  assert.ok(userTurnHit, `History search must return real Turn 1 user record (${turn1.turnId})`);
  assert.ok(assistantTurnHit, `History search must return real Turn 1 assistant record (${turn1.turnId})`);
  const historySnippets = `${userTurnHit.snippet}\n${assistantTurnHit.snippet}`;

  for (const marker of markers) {
    const inDynamicInitial = step0.nonSystemText.includes(marker);
    const inHistoryToolResult = historySnippets.includes(marker);
    t.diagnostic(`${marker}: dynamicInitial=${inDynamicInitial}, scriptedHistoryToolResult=${inHistoryToolResult}`);
    assert.ok(inDynamicInitial, `Pre-model dynamic context missing marker: ${marker}`);
    assert.ok(inHistoryToolResult, `Scripted history doc_search missing marker: ${marker}`);
  }
});

// BE-W2 cross-wording ('一般用' across sentences) + fresh conversation + switched provider/model
// + real persisted draft records + space-scoped scripted `doc_search` tool-path verification.
test("Winter issue B2 (cross-wording '一般用', cross-model, fresh conversation): dynamic context, static prefix isolation, real draft records, and space-scoped scripted doc_search path", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-winter-b2-"));
  const modelA = fauxProvider({
    api: "openai-responses",
    provider: "faux-editorial-a",
    models: [
      {
        id: "editorial-alpha-v1",
        name: "Editorial Alpha",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  const modelB = fauxProvider({
    api: "openai-responses",
    provider: "faux-editorial-b",
    models: [
      {
        id: "editorial-beta-v2",
        name: "Editorial Beta",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(modelA.provider);
  models.setProvider(modelB.provider);

  const rephrasedMultiSentenceChoice = [
    "冬季刊封面一般用哑光纸。之所以这么选，是因为上一期在灯下反光很明显。",
    "不过这期例外，先改用亮光纸做特别版，下期恢复哑光纸。",
  ].join("\n");
  // Fixture Turn 1 assistant replies so daemon persists real draft-status memory & turn history in each space.
  const turn1AssistantFixture = "已记下安排；冬季刊给印厂的回信已存为草稿，尚未发送。";
  const foreignSentinel = "FOREIGN_SPACE_CANARY_901";
  const foreignAssistantFixture = `对照空间给印厂的回信仍是草稿，尚未发送，标记 ${foreignSentinel}。`;
  const markers = ["哑光纸", "灯下反光", "这期例外", "下期恢复", "尚未发送"] as const;

  let modelACallCount = 0;
  const modelBContexts: Context[] = [];

  modelA.setResponses([
    () => {
      modelACallCount += 1;
      return fauxAssistantMessage([fauxText(turn1AssistantFixture)]);
    },
    () => {
      modelACallCount += 1;
      return fauxAssistantMessage([fauxText(foreignAssistantFixture)]);
    },
  ]);

  // Deterministic transport stub for Model B:
  // Step 0 captures the daemon-assembled pre-model context and issues a scripted `doc_search` call
  // strictly to exercise the authorized notes/history/memory tool path (NOT autonomous model behavior).
  // Step 1 captures the real toolResult and completes with a neutral stub token (no canned domain answer).
  modelB.setResponses([
    (ctx) => {
      modelBContexts.push(ctx);
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "doc_search",
            { query: "印厂", sources: ["notes", "history", "memory"] },
            { id: "scripted_draft_lookup" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      modelBContexts.push(ctx);
      return fauxAssistantMessage([fauxText(STUB_TOOL_PATH_COMPLETE)]);
    },
  ]);

  const winterB2Judge: PostTurnMemoryJudge = async (input) => {
    if (input.userPrompt === rephrasedMultiSentenceChoice) {
      return {
        facts: [
          {
            sourceRole: "user_prompt",
            evidenceQuote: "冬季刊封面一般用哑光纸。之所以这么选，是因为上一期在灯下反光很明显。",
            temporalScope: "long_term_preference",
          },
          {
            sourceRole: "user_prompt",
            evidenceQuote: "不过这期例外，先改用亮光纸做特别版，下期恢复哑光纸。",
            temporalScope: "current_period_exception",
            until: "default",
          },
          ...(input.assistantReply
            ? [
                {
                  sourceRole: "assistant_reply",
                  evidenceQuote: "冬季刊给印厂的回信已存为草稿，尚未发送。",
                  temporalScope: "draft_status",
                  until: "default",
                },
              ]
            : []),
        ],
      };
    }
    if (input.userPrompt.includes(foreignSentinel)) {
      return {
        facts: [
          {
            sourceRole: "user_prompt",
            evidenceQuote: input.userPrompt,
            temporalScope: "long_term_preference",
          },
          ...(input.assistantReply
            ? [
                {
                  sourceRole: "assistant_reply",
                  evidenceQuote: input.assistantReply,
                  temporalScope: "draft_status",
                  until: "default",
                },
              ]
            : []),
        ],
      };
    }
    return { facts: [] };
  };

  const startup = createDaemon({
    dataDir,
    port: 0,
    models,
    postTurnMemoryJudge: winterB2Judge,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    defaultModel: { provider: modelA.provider.id, modelId: "editorial-alpha-v1" },
  });
  t.after(async () => {
    try {
      await (await startup).close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const daemon = await startup;

  const { space: editorialSpace } = await apiJson<{ space: { id: string } }>(daemon, "POST", "/api/spaces", {
    name: "刊物编辑 B2",
  });
  const { space: foreignSpace } = await apiJson<{ space: { id: string } }>(daemon, "POST", "/api/spaces", {
    name: "隔离对照空间",
  });

  // Persist a real unsent draft note in the target space, plus a colliding draft note in a separate isolated space.
  const { note: draftNote } = await apiJson<{ note: NoteView }>(
    daemon,
    "POST",
    `/api/spaces/${editorialSpace.id}/notes`,
    {
      title: "给印厂的冬季刊回信（草稿）",
      markdown: "收件方：印厂\n状态：草稿，尚未发送。\n说明：这期例外采用亮光纸，下期恢复哑光纸。",
      tags: ["draft", "unsent"],
    },
  );
  const { note: foreignNote } = await apiJson<{ note: NoteView }>(
    daemon,
    "POST",
    `/api/spaces/${foreignSpace.id}/notes`,
    {
      title: "印厂冬季刊外泄对照草稿",
      markdown: `收件方：印厂\n状态：草稿，尚未发送。\n标记：${foreignSentinel}`,
      tags: ["draft", "unsent"],
    },
  );

  // Confirm the target draft note is persisted via real daemon read API.
  const { note: persistedDraft } = await apiJson<{ note: NoteView }>(
    daemon,
    "GET",
    `/api/spaces/${editorialSpace.id}/notes/${draftNote.id}`,
  );
  assert.equal(persistedDraft.id, draftNote.id);
  assert.equal(persistedDraft.title, "给印厂的冬季刊回信（草稿）");
  assert.deepEqual(persistedDraft.tags, ["draft", "unsent"]);

  // Turn 1 in editorialSpace on Model A (`faux-editorial-a / editorial-alpha-v1`)
  const turn1 = await apiJson<TurnResponseView>(daemon, "POST", "/api/runtime/turn", {
    spaceId: editorialSpace.id,
    conversationId: "conv_paper_model_a",
    prompt: rephrasedMultiSentenceChoice,
    provider: modelA.provider.id,
    modelId: "editorial-alpha-v1",
    explicitWeight: "heavyweight",
  });
  assert.equal(turn1.executedHarness, "s2");
  assert.equal(turn1.modelResult.provider, modelA.provider.id);
  assert.equal(turn1.modelResult.modelId, "editorial-alpha-v1");
  assert.ok(turn1.turnId.length > 0);

  // Colliding turn in foreignSpace on Model A so space-permission isolation is genuinely tested (non-vacuous).
  const foreignTurn = await apiJson<TurnResponseView>(daemon, "POST", "/api/runtime/turn", {
    spaceId: foreignSpace.id,
    conversationId: "conv_foreign_model_a",
    prompt: `冬季刊给印厂的对照打样一般用铜版纸，标记 ${foreignSentinel}。`,
    provider: modelA.provider.id,
    modelId: "editorial-alpha-v1",
    explicitWeight: "heavyweight",
  });
  assert.ok(foreignTurn.turnId.length > 0);

  // Wait for non-blocking B2 distillation in BOTH spaces so isolation assertions cannot pass due to timing races.
  const turn1Tag = `src:turn:${turn1.turnId.slice(0, 52)}`;
  const editorialMemories = await waitForMemories(
    daemon,
    editorialSpace.id,
    (entries) => {
      const fromTurn1 = entries.filter((e) => e.tags.includes(turn1Tag));
      return (
        fromTurn1.some((e) => e.tags.includes("temporal:long_term_preference")) &&
        fromTurn1.some((e) => e.tags.includes("temporal:current_period_exception")) &&
        fromTurn1.some((e) => e.tags.includes("temporal:draft_status"))
      );
    },
    "editorialSpace Turn 1 B2 distilled memories",
  );
  const foreignMemories = await waitForMemories(
    daemon,
    foreignSpace.id,
    (entries) =>
      entries.some((e) => e.tags.includes("temporal:long_term_preference") && e.content.includes(foreignSentinel)) &&
      entries.some((e) => e.tags.includes("temporal:draft_status") && e.content.includes(foreignSentinel)),
    "foreignSpace colliding memories",
  );
  const foreignMemIds = new Set(foreignMemories.map((e) => e.id));

  // Verify real persisted temporal separation & metadata on runtime-generated memory records.
  const baselineMem = editorialMemories.find(
    (e) => e.tags.includes(turn1Tag) && e.tags.includes("temporal:long_term_preference"),
  );
  const exceptionMem = editorialMemories.find(
    (e) => e.tags.includes(turn1Tag) && e.tags.includes("temporal:current_period_exception"),
  );
  const draftMem = editorialMemories.find(
    (e) => e.tags.includes(turn1Tag) && e.tags.includes("temporal:draft_status"),
  );
  assert.ok(baselineMem, "Must persist temporal:long_term_preference memory for Turn 1");
  assert.ok(exceptionMem, "Must persist temporal:current_period_exception memory for Turn 1");
  assert.ok(draftMem, "Must persist temporal:draft_status memory for Turn 1");

  assert.equal(baselineMem.layer, "L1");
  assert.equal(baselineMem.validToMs, null, "Long-term baseline preference must not expire automatically");
  assert.ok(
    baselineMem.content.includes("哑光纸") && baselineMem.content.includes("灯下反光"),
    "Cross-sentence rationale must remain attached to long_term_preference memory",
  );

  assert.equal(exceptionMem.layer, "L1");
  assert.ok(
    exceptionMem.validToMs !== null && exceptionMem.validToMs > exceptionMem.validFromMs,
    "Current-period exception must persist a finite validToMs window",
  );
  assert.ok(exceptionMem.content.includes("这期例外") && exceptionMem.content.includes("下期恢复"));

  assert.equal(draftMem.layer, "L1");
  assert.ok(draftMem.tags.includes("src:assistant_reply"), "Draft status memory must preserve assistant_reply provenance");
  assert.ok(
    draftMem.validToMs !== null && draftMem.validToMs > draftMem.validFromMs,
    "Draft status memory must persist a finite validToMs window",
  );
  assert.ok(draftMem.content.includes("尚未发送") && draftMem.content.includes("草稿"));

  // Turn 2: brand-new conversation + switched provider/model (`faux-editorial-b / editorial-beta-v2`)
  const turn2 = await apiJson<TurnResponseView>(daemon, "POST", "/api/runtime/turn", {
    spaceId: editorialSpace.id,
    conversationId: "conv_continue_model_b",
    prompt: "接着推进冬季刊封面和印厂沟通。",
    provider: modelB.provider.id,
    modelId: "editorial-beta-v2",
    explicitWeight: "heavyweight",
  });
  assert.equal(turn2.executedHarness, "s2");
  assert.equal(turn2.modelResult.provider, modelB.provider.id);
  assert.equal(turn2.modelResult.modelId, "editorial-beta-v2");
  assert.equal(modelACallCount, 2, "Model A must not be invoked on Turn 2 after provider/model switch");
  assert.equal(modelBContexts.length, 2, "Model B must run Step 0 (pre-model context) and Step 1 (post-tool context)");

  const step0 = inspectCapturedStep(modelBContexts[0]!);
  const step1 = inspectCapturedStep(modelBContexts[1]!);

  // 1. Fresh conversation boundary on Model B: only [system, user], zero raw turns from `conv_paper_model_a`.
  assert.deepEqual(step0.roles, ["system", "user"]);
  assert.ok(step0.nonSystemText.includes(`[SituationFrame space=${editorialSpace.id}]`));
  assert.ok(step0.nonSystemText.includes("# L1 Memory Catalog"));
  assert.ok(step0.nonSystemText.includes("接着推进冬季刊封面和印厂沟通。"));

  // 2. Static prefix isolation & KV-cache stability on Model B.
  assert.ok(
    step0.system.toolsAdded?.some((tool) => tool.name === "doc_search"),
    "S2 leading SystemMessage on Model B must expose doc_search",
  );
  assert.equal(
    step1.staticPrefixSignature,
    step0.staticPrefixSignature,
    "Static SystemMessage prefix on Model B must stay byte-identical across S2 steps",
  );
  for (const forbiddenInStatic of [
    ...markers,
    "草稿",
    "印厂",
    draftNote.id,
    draftNote.title,
    foreignSentinel,
  ]) {
    assert.equal(
      step0.staticPrefixSignature.includes(forbiddenInStatic),
      false,
      `Static SystemMessage must not contain dynamic/workspace text: ${forbiddenInStatic}`,
    );
  }

  // 3. Pre-model dynamic context carries 5/5 markers + real runtime memory IDs, with zero cross-space leakage.
  for (const mem of [baselineMem, exceptionMem, draftMem]) {
    assert.ok(
      step0.nonSystemText.includes(mem.id),
      `Model B pre-model L1 catalog must carry persisted memory id ${mem.id}`,
    );
  }
  for (const leakedRef of [foreignSpace.id, foreignNote.id, foreignTurn.turnId, foreignSentinel, ...foreignMemIds]) {
    assert.equal(
      step0.nonSystemText.includes(leakedRef),
      false,
      `Model B pre-model dynamic context leaked foreign-space data: ${leakedRef}`,
    );
  }

  // 4. Dedicated tail <active_constraints_tail> carries exception + restoration on both Step 0 and Step 1.
  assert.equal(step0.activeConstraintsTailBlocks.length, 1, "Step 0 must attach <active_constraints_tail>");
  assert.equal(step1.activeConstraintsTailBlocks.length, 1, "Step 1 must re-attach <active_constraints_tail>");
  for (const tailBlock of [step0.activeConstraintsTailBlocks[0]!, step1.activeConstraintsTailBlocks[0]!]) {
    assert.ok(
      tailBlock.includes("这期例外") && tailBlock.includes("下期恢复"),
      `Tail active constraints block must carry exception + restoration: ${tailBlock}`,
    );
    assert.equal(tailBlock.includes(foreignSentinel), false, "Tail block must not leak foreign-space data");
  }

  // 5. Scripted `doc_search` tool-path probe returns real space-authorized draft note, Turn 1 history, and draft memory.
  const searchPayload = parseDocSearchToolResult(modelBContexts[1]!, "scripted_draft_lookup");
  assert.equal(searchPayload.truncated, false);
  const serializedPayload = JSON.stringify(searchPayload);
  assert.equal(serializedPayload.includes(foreignSentinel), false, "doc_search must not leak foreign space content");
  assert.equal(serializedPayload.includes(foreignNote.id), false, "doc_search must not leak foreign space noteId");
  assert.equal(serializedPayload.includes(foreignTurn.turnId), false, "doc_search must not leak foreign space turnId");

  const matchedNote = searchPayload.notes.find((n) => n.noteId === draftNote.id);
  assert.ok(matchedNote, `doc_search notes must return real draft note ${draftNote.id}`);
  assert.equal(matchedNote.title, draftNote.title);
  assert.ok(
    matchedNote.snippet.includes("草稿") &&
      matchedNote.snippet.includes("尚未发送") &&
      matchedNote.snippet.includes("这期例外") &&
      matchedNote.snippet.includes("下期恢复"),
    `Draft note hit missing expected real content: ${matchedNote.snippet}`,
  );

  const matchedHistory = (searchPayload.history ?? []).find(
    (h) => h.kind === "turn" && h.role === "assistant" && h.turnId === turn1.turnId && h.conversationId === "conv_paper_model_a",
  );
  assert.ok(matchedHistory, `doc_search history must return real Turn 1 record ${turn1.turnId}`);
  assert.ok(
    matchedHistory.snippet.includes("草稿") && matchedHistory.snippet.includes("尚未发送"),
    `History hit missing real draft status snippet: ${matchedHistory.snippet}`,
  );

  const matchedMemory = searchPayload.memory.find((m) => m.memoryId === draftMem.id);
  assert.ok(matchedMemory, `doc_search memory must return real draft memory ${draftMem.id}`);
  assert.ok(
    searchPayload.memory.every((m) => !foreignMemIds.has(m.memoryId)),
    "doc_search memory must exclude foreign-space memory entries",
  );
  assert.ok(matchedMemory.snippet.includes("尚未发送") && matchedMemory.snippet.includes("草稿"));

  for (const marker of markers) {
    const inDynamicInitial = step0.nonSystemText.includes(marker);
    const inScriptedLookup = serializedPayload.includes(marker);
    t.diagnostic(`B2 cross-model ${marker}: dynamicInitial=${inDynamicInitial}, scriptedLookup=${inScriptedLookup}`);
    assert.ok(inDynamicInitial, `Model B pre-model dynamic context missing marker: ${marker}`);
  }
});
