import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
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
