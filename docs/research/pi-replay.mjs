// Run a copy in an isolated directory with Pi 1.11.0. See execution-recovery.md.
// A local append-only file stands in for a print shop. No real dispatch or model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

function records(dir) {
  const sink = path.join(dir, "records");
  return fs.existsSync(sink) ? fs.readFileSync(sink, "utf8").trim().split("\n") : [];
}

async function runWorker(phase, dir, replay, ledger) {
  const provider = fauxProvider({
    provider: "faux-pd", models: [{ id: "winter", contextWindow: 64000, maxTokens: 4096 }],
  });
  const call = () => fauxAssistantMessage(
    [fauxToolCall("notify_printshop", { message: "winter" })], { stopReason: "toolUse" },
  );
  const done = () => fauxAssistantMessage("Done");
  provider.setResponses(phase === "crash" ? [call] : [
    ctx => {
      const last = ctx.messages.at(-1);
      return last?.role === "toolResult" && last.isError ? call() : done();
    },
    done,
  ]);
  const models = createModels();
  models.setProvider(provider.provider);
  const tool = defineTool({
    name: "notify_printshop", description: "Record a local notice", parameters: obj({ message: str() }),
    replay,
    async execute(_args, api, ctx) {
      const key = ledger ? await api.memo("effect", String(api.taskId), ctx) : String(api.taskId);
      if (!ledger || !records(dir).includes(key)) fs.appendFileSync(path.join(dir, "records"), key + "\n");
      if (phase === "crash") process.kill(process.pid, "SIGKILL");
      return { output: [{ type: "text", text: "Recorded" }], details: { key } };
    },
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "winter", tools: [tool] }));
  const storage = await openNodeSqliteStorage(path.join(dir, "case.sqlite"));
  const harness = await Harness.open(storage, { models, registry }, context);
  const idFile = path.join(dir, "submission");
  if (phase === "crash") {
    const root = await harness.root(context, { agent: { model: { provider: "faux-pd", modelId: "winter" } } });
    const sub = await root.submit({ type: "input", content: "Notify", requestId: "print-1" }, context);
    fs.writeFileSync(idFile, JSON.stringify(sub.id));
    await sub.wait(context);
    assert.fail("Expected the test worker to stop before returning a receipt");
  }
  harness.resume();
  const sub = await harness.submission(JSON.parse(fs.readFileSync(idFile, "utf8")), context);
  const result = await sub.wait(context);
  assert.equal(result.status, "done");
  console.log({ replay, ledger, status: result.status, records: records(dir).length });
  await harness.close(context);
}

if (process.argv[2] === "--worker") {
  await runWorker(...JSON.parse(process.argv[3]));
} else {
  for (const [mode, ledger, expected] of [["unsafe", false, 2], ["safe", false, 2], ["safe", true, 1]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-replay-"));
    try {
      for (const phase of ["crash", "resume"]) {
        const args = [import.meta.filename, "--worker", JSON.stringify([phase, dir, mode, ledger])];
        const child = spawnSync(process.execPath, args, { stdio: "inherit", timeout: 20000 });
        if (child.error) throw child.error;
        if (phase === "crash") assert.equal(child.signal, "SIGKILL");
        else assert.equal(child.status, 0);
        assert.equal(records(dir).length, phase === "crash" ? 1 : expected);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
