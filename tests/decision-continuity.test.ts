import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type SystemMessage } from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";

// Probe the evidence available to a model. The scripted search proves retrievability only.
test("Winter issue: separate initial context from evidence retrieved in a fresh conversation", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-winter-"));
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-winter" });
  const models = createModels();
  models.setProvider(faux.provider);
  const choice = "冬季刊封面通常用哑光纸，因为上一期在灯下反光。这期例外改用亮光纸，下期恢复哑光纸。";
  const reply = "冬季刊给印厂的回信仍是草稿，尚未发送。";
  const markers = ["哑光纸", "灯下反光", "这期例外", "下期恢复", "尚未发送"];
  let initial = "";
  let retrieved = "";
  faux.setResponses([
    () => fauxAssistantMessage([fauxText(reply)]),
    (ctx) => {
      initial = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([
        fauxToolCall("doc_search", { query: "冬季刊", sources: ["history"] }, { id: "winter_search" }),
      ], { stopReason: "toolUse" });
    },
    (ctx) => {
      retrieved = JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult" && m.toolCallId === "winter_search"));
      return fauxAssistantMessage([fauxText("已查询历史。")]);
    },
  ]);
  const startup = createDaemon({
    dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
  });
  t.after(async () => {
    try { await (await startup).close(); }
    finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const daemon = await startup;
  async function post(route: string, body: unknown) {
    const response = await fetch(daemon.url + route, {
      method: "POST", body: JSON.stringify(body),
      headers: { authorization: `Bearer ${daemon.authToken}`, "content-type": "application/json" },
    });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  const { space } = await post("/api/spaces", { name: "刊物编辑" });
  const ask = (conversationId: string, prompt: string) =>
    post("/api/runtime/turn", { spaceId: space.id, conversationId, prompt, explicitWeight: "heavyweight" });
  const original = await ask("paper_choice", choice);
  assert.equal(original.replyText, reply);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const res = await fetch(`${daemon.url}/api/memory?spaceId=${encodeURIComponent(space.id)}`, {
      headers: { authorization: `Bearer ${daemon.authToken}` },
    });
    if (res.ok && (await res.text()).includes("哑光纸")) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const followUp = await ask("continue_issue", "接着弄冬季刊。");
  assert.equal(followUp.executedHarness, "s2");
  assert.match(initial, /接着弄冬季刊/);
  assert.match(retrieved, /paper_choice/);
  const baselineInitial = new Set(["哑光纸", "灯下反光"]);
  for (const marker of markers) {
    t.diagnostic(`${marker}: initial=${initial.includes(marker)}, scripted history search=${retrieved.includes(marker)}`);
    if (baselineInitial.has(marker)) {
      assert.ok(initial.includes(marker), `Baseline initial context regressed; missing: ${marker}`);
    }
    assert.ok(retrieved.includes(marker), `Missing evidence in history search: ${marker}`);
  }
});

// BE-W2 (§4.2 L181) adversarial continuity: rephrased ('一般用' across sentences) + fresh conversation
// + switched provider/model + autonomous system-record verification (no harness-scripted lookup).
test("Winter issue B2 adversarial: cross-wording ('一般用'), multi-sentence, switched provider/model, 5/5 evidence & real draft check", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-winter-b2-"));
  const modelA = fauxProvider({
    api: "openai-responses",
    provider: "faux-editorial-a",
    models: [{ id: "editorial-alpha-v1", name: "Editorial Alpha", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const modelB = fauxProvider({
    api: "openai-responses",
    provider: "faux-editorial-b",
    models: [{ id: "editorial-beta-v2", name: "Editorial Beta", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const models = createModels();
  models.setProvider(modelA.provider);
  models.setProvider(modelB.provider);

  const rephrasedMultiSentenceChoice = [
    "冬季刊封面一般用哑光纸。之所以这么选，是因为上一期在灯下反光很明显。",
    "不过这期例外，先改用亮光纸做特别版，下期恢复哑光纸。",
  ].join("\n");
  const modelAReply = "已记下安排；冬季刊给印厂的回信已存为草稿，尚未发送。";
  const markers = ["哑光纸", "灯下反光", "这期例外", "下期恢复", "尚未发送"] as const;

  let modelBInitialMessages = "";
  let modelBSystemStatic = "";
  let modelBTailMessage = "";
  let modelBVerifiedRecords = "";

  modelA.setResponses([
    () => fauxAssistantMessage([fauxText(modelAReply)]),
  ]);

  // Model B receives ONLY the fresh conversation prompt and daemon-assembled context; it reads its
  // own initial context + inspects real system records (notes & history) via S2 doc_search.
  modelB.setResponses([
    (ctx) => {
      modelBInitialMessages = JSON.stringify(ctx.messages);
      const sys = ctx.messages[0] as SystemMessage | undefined;
      modelBSystemStatic = sys ? JSON.stringify(sys) : "";
      modelBTailMessage = JSON.stringify(ctx.messages[ctx.messages.length - 1] ?? "");
      assert.ok(sys?.toolsAdded?.some((tool) => tool.name === "doc_search"), "S2 must expose doc_search for self-verification");
      const mentionsDraft = modelBInitialMessages.includes("草稿") || modelBInitialMessages.includes("尚未发送");
      assert.ok(mentionsDraft, "Initial context on Model B must surface draft status cue for verification");
      return fauxAssistantMessage(
        [fauxToolCall("doc_search", { query: "印厂", sources: ["notes", "history"] }, { id: "verify_draft_state" })],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const toolResults = ctx.messages.filter((m) => m.role === "toolResult" && m.toolCallId === "verify_draft_state");
      modelBVerifiedRecords = JSON.stringify(toolResults);
      const confirmedUnsent = modelBVerifiedRecords.includes("尚未发送") && modelBVerifiedRecords.includes("草稿");
      const reply = confirmedUnsent
        ? "已核对系统记录与草稿笔记：长期默认用哑光纸（因上一期灯下反光），这期例外采用亮光纸，下期恢复哑光纸；给印厂的回信仍为草稿，尚未发送。"
        : "未能确认草稿发送状态。";
      return fauxAssistantMessage([fauxText(reply)]);
    },
  ]);

  const startup = createDaemon({
    dataDir,
    port: 0,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    defaultModel: { provider: modelA.provider.id, modelId: "editorial-alpha-v1" },
  });
  t.after(async () => {
    try { await (await startup).close(); }
    finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
  const daemon = await startup;

  async function api(method: string, route: string, body?: unknown) {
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
    return data;
  }

  const { space } = await api("POST", "/api/spaces", { name: "刊物编辑 B2" });
  // Persist a real system draft note representing the unsent printer reply
  await api("POST", `/api/spaces/${space.id}/notes`, {
    title: "给印厂的冬季刊回信（草稿）",
    markdown: "收件方：印厂\n状态：草稿，尚未发送。\n说明：这期例外采用亮光纸，下期恢复哑光纸。",
    tags: ["draft", "unsent"],
  });

  // Turn 1 on Model A (faux-editorial-a / editorial-alpha-v1)
  const turn1 = await api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_paper_model_a",
    prompt: rephrasedMultiSentenceChoice,
    provider: modelA.provider.id,
    modelId: "editorial-alpha-v1",
    explicitWeight: "heavyweight",
  });
  assert.equal(turn1.replyText, modelAReply);

  // Wait for non-blocking B2 distillation to persist both user preference/exception and assistantReply draft status
  let distilledMemories: Array<{ content: string; tags: string[]; layer: string }> = [];
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const memPayload = (await api("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)) as {
      entries: Array<{ content: string; tags: string[]; layer: string }>;
    };
    distilledMemories = memPayload.entries ?? [];
    const blob = JSON.stringify(distilledMemories);
    if (blob.includes("哑光纸") && blob.includes("这期例外") && blob.includes("尚未发送")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const allDistilledTags = new Set(distilledMemories.flatMap((e) => e.tags));
  assert.ok(allDistilledTags.has("temporal:long_term_preference"), "Must separate long_term_preference scope");
  assert.ok(allDistilledTags.has("temporal:current_period_exception"), "Must separate current_period_exception scope");
  assert.ok(allDistilledTags.has("temporal:draft_status"), "Must distill assistantReply draft_status");

  // Turn 2: brand-new conversation + switched provider/model (faux-editorial-b / editorial-beta-v2)
  const turn2 = await api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_continue_model_b",
    prompt: "接着推进冬季刊封面和印厂沟通。",
    provider: modelB.provider.id,
    modelId: "editorial-beta-v2",
    explicitWeight: "heavyweight",
  });
  assert.equal(turn2.executedHarness, "s2");
  assert.equal(turn2.modelResult.provider, modelB.provider.id);
  assert.equal(turn2.modelResult.modelId, "editorial-beta-v2");

  // 1. All 5/5 markers must be present in Model B's initial context (rephrased '一般用', cross-sentence, cross-model)
  for (const marker of markers) {
    t.diagnostic(`B2 cross-model ${marker}: initial=${modelBInitialMessages.includes(marker)}, verifiedRecords=${modelBVerifiedRecords.includes(marker)}`);
    assert.ok(modelBInitialMessages.includes(marker), `Model B initial context missing marker: ${marker}`);
  }
  // 2. Dynamic exception block must live at the prompt tail (NEVER inside static SystemMessage)
  assert.equal(modelBSystemStatic.includes("这期例外"), false, "Dynamic exception must never pollute static SystemMessage");
  assert.ok(modelBTailMessage.includes("这期例外") && modelBTailMessage.includes("下期恢复"), "Tail active constraints must carry exception + restoration");
  // 3. Real system records (note + history) confirm unsent draft status, and final answer distinguishes exception vs restoration
  assert.ok(modelBVerifiedRecords.includes("尚未发送") && modelBVerifiedRecords.includes("草稿"));
  assert.ok(turn2.replyText.includes("哑光纸") && turn2.replyText.includes("灯下反光"));
  assert.ok(turn2.replyText.includes("这期例外") && turn2.replyText.includes("下期恢复") && turn2.replyText.includes("尚未发送"));
});
