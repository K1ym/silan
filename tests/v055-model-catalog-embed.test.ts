import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  DetectEmbeddingsResultSchema,
  EmbeddingBatchResultSchema,
  MODEL_CAPABILITY_TYPES,
  ModelCatalogDocumentSchema,
} from "../packages/contracts/src/index.ts";
import {
  createGatewayEmbeddingPort,
  createLexicalOnlyEmbeddingPort,
  EmbeddingPortError,
  quantizeEmbeddingVector,
} from "../packages/ports/src/model/embedding-port.ts";
import {
  detectGatewayEmbeddings,
  filterModelCatalog,
  loadBuiltinModelCatalog,
  matchGatewayModelsAgainstCatalog,
} from "../packages/ports/src/model/model-catalog.ts";
import { GatewayUrlBlockedError } from "../packages/ports/src/model/model-gateways.ts";

function makeDeterministicVector(dims: number, seed: number): number[] {
  const out = new Array<number>(dims);
  for (let i = 0; i < dims; i++) {
    out[i] = Math.sin((i + 1) * 0.37 + seed) * 0.8 + Math.cos((i + 1) * 0.19 - seed) * 0.4;
  }
  return out;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  assert.equal(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

async function startMockServer(
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void,
): Promise<{ baseUrl: string; port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, Buffer.concat(chunks).toString("utf8"), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test("M2-C.1: Built-in model-catalog.json validates against schema and covers all 4 modelType categories", () => {
  const catalog = loadBuiltinModelCatalog();
  const reparsed = ModelCatalogDocumentSchema.parse(catalog);
  assert.equal(reparsed.version, 1);
  assert.equal(reparsed.updatedAt, "2026-12-21");

  for (const kind of MODEL_CAPABILITY_TYPES) {
    const filtered = filterModelCatalog(catalog, kind);
    assert.ok(filtered.entries.length >= 4, `Expected >= 4 entries for modelType=${kind}, got ${filtered.entries.length}`);
    assert.ok(filtered.entries.every((e) => e.modelType === kind));
  }

  const allUnfiltered = filterModelCatalog(catalog);
  assert.equal(allUnfiltered.entries.length, catalog.entries.length);

  const ids = new Set(catalog.entries.map((e) => e.id));
  for (const requiredId of [
    "text-embedding-3-small",
    "text-embedding-3-large",
    "gemini-embedding-001",
    "Qwen/Qwen3-Embedding-8B",
    "Qwen/Qwen3-Embedding-4B",
    "Qwen/Qwen3-Embedding-0.6B",
    "text-embedding-v4",
    "text-embedding-v3",
    "BAAI/bge-m3",
    "BAAI/bge-large-zh-v1.5",
    "BAAI/bge-large-en-v1.5",
    "jina-embeddings-v3",
    "voyage-3.5",
    "embed-multilingual-v3.0",
    "nomic-embed-text",
    "mxbai-embed-large",
    "snowflake-arctic-embed2",
    "BAAI/bge-reranker-v2-m3",
    "Qwen/Qwen3-Reranker-8B",
    "Qwen/Qwen3-Reranker-0.6B",
    "jina-reranker-v2-base-multilingual",
    "rerank-v3.5",
    "whisper-1",
    "gpt-4o-mini-transcribe",
    "paraformer-v2",
    "faster-whisper-large-v3",
    "gpt-4.1",
    "gpt-4.1-mini",
    "claude-sonnet-4",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "deepseek-chat",
    "deepseek-reasoner",
    "qwen3-32b",
  ]) {
    assert.ok(ids.has(requiredId), `Missing required built-in catalog entry: ${requiredId}`);
  }
});

test("M2-C.2: matchGatewayModelsAgainstCatalog normalizes relay prefixes, excludes rerank/chat/asr, ranks SOTA+MRL first", () => {
  const candidates = matchGatewayModelsAgainstCatalog([
    "openai/text-embedding-3-small",
    "newapi/BAAI/bge-m3",
    "models/gemini-embedding-001",
    "Qwen/Qwen3-Embedding-8B",
    "nomic-embed-text:latest",
    "bge-m3",
    "text-embedding-3-large-preview",
    { id: "acme/custom-embed-v2", name: "Acme Custom Embed v2" },
    "BAAI/bge-reranker-v2-m3",
    "newapi/bge-reranker-v2-m3",
    "custom/my-embed-reranker-v1",
    "gpt-4.1",
    "whisper-1",
    "tts-1",
    "claude-sonnet-4",
  ]);

  const matchedIds = candidates.map((c) => c.gatewayModelId);
  assert.ok(!matchedIds.includes("BAAI/bge-reranker-v2-m3"), "Reranker must not be classified as embedding");
  assert.ok(!matchedIds.includes("newapi/bge-reranker-v2-m3"), "Prefixed reranker must not be classified as embedding");
  assert.ok(!matchedIds.includes("custom/my-embed-reranker-v1"), "Unknown reranker must not match heuristic");
  assert.ok(!matchedIds.includes("gpt-4.1"), "Chat model must not be classified as embedding");
  assert.ok(!matchedIds.includes("whisper-1"), "ASR model must not be classified as embedding");
  assert.ok(!matchedIds.includes("tts-1"), "TTS model must not be classified as embedding");

  // Chinese SOTA + MRL 512d + low-cost Qwen3-Embedding-8B should rank #1
  assert.equal(candidates[0].gatewayModelId, "Qwen/Qwen3-Embedding-8B");
  assert.equal(candidates[0].recommendedRank, 1);
  assert.equal(candidates[0].supportsMrl, true);
  assert.equal(candidates[0].recommendedDims, 512);
  assert.equal(candidates[0].zhRetrievalTier, "sota");

  // Gemini Embedding 001 (SOTA + MRL) should rank ahead of non-MRL BGE-M3 and good-tier text-embedding-3-small
  const idxQwen = candidates.findIndex((c) => c.gatewayModelId === "Qwen/Qwen3-Embedding-8B");
  const idxGemini = candidates.findIndex((c) => c.gatewayModelId === "models/gemini-embedding-001");
  const idxBge = candidates.findIndex((c) => c.gatewayModelId === "newapi/BAAI/bge-m3");
  const idxSmall = candidates.findIndex((c) => c.gatewayModelId === "openai/text-embedding-3-small");
  const idxNomic = candidates.findIndex((c) => c.gatewayModelId === "nomic-embed-text:latest");
  const idxCustom = candidates.findIndex((c) => c.gatewayModelId === "acme/custom-embed-v2");
  assert.ok(idxQwen < idxGemini && idxGemini < idxBge && idxBge < idxSmall && idxSmall < idxNomic && idxNomic < idxCustom);

  // Verify match modes
  const byId = new Map(candidates.map((c) => [c.gatewayModelId, c]));
  assert.equal(byId.get("openai/text-embedding-3-small")?.matchedBy, "exact");
  assert.equal(byId.get("newapi/BAAI/bge-m3")?.matchedBy, "exact");
  assert.equal(byId.get("models/gemini-embedding-001")?.matchedBy, "exact");
  assert.equal(byId.get("nomic-embed-text:latest")?.matchedBy, "exact");
  assert.equal(byId.get("bge-m3")?.matchedBy, "alias");
  assert.equal(byId.get("text-embedding-3-large-preview")?.matchedBy, "pattern");
  assert.equal(byId.get("acme/custom-embed-v2")?.matchedBy, "heuristic");
  assert.equal(byId.get("acme/custom-embed-v2")?.matchedCatalogId, null);
  assert.equal(byId.get("acme/custom-embed-v2")?.defaultDims, null);
  assert.equal(byId.get("acme/custom-embed-v2")?.zhRetrievalTier, "unknown");

  // Strict monotonic rank 1..N
  candidates.forEach((c, idx) => {
    assert.equal(c.recommendedRank, idx + 1);
    assert.ok(c.reason.length > 0);
  });
});

test("M2-C.3: detectGatewayEmbeddings works against real mock OpenAI, Ollama, chat-only, and probeUnknownDims gateways", async () => {
  // 1) OpenAI /v1/models gateway
  const openaiMock = await startMockServer((req, _body, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            { id: "gpt-4.1" },
            { id: "BAAI/bge-reranker-v2-m3" },
            { id: "openai/text-embedding-3-small" },
            { id: "Qwen/Qwen3-Embedding-8B" },
          ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const res = await detectGatewayEmbeddings({ baseUrl: `${openaiMock.baseUrl}/v1`, apiKey: "sk-test-openai-key-1234" });
    const parsed = DetectEmbeddingsResultSchema.parse(res);
    assert.equal(parsed.retrievalMode, "hybrid");
    assert.equal(parsed.totalGatewayModels, 4);
    assert.equal(parsed.candidates.length, 2);
    assert.equal(parsed.recommended?.gatewayModelId, "Qwen/Qwen3-Embedding-8B");
  } finally {
    await openaiMock.close();
  }

  // 2) Ollama /api/tags fallback gateway (when /v1/models returns 404)
  const ollamaMock = await startMockServer((req, _body, res) => {
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            { name: "llama3.2:latest" },
            { name: "nomic-embed-text:latest" },
            { name: "snowflake-arctic-embed2:latest" },
          ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const res = await detectGatewayEmbeddings({ baseUrl: ollamaMock.baseUrl });
    assert.equal(res.retrievalMode, "hybrid");
    assert.equal(res.candidates.length, 2);
    assert.equal(res.recommended?.gatewayModelId, "snowflake-arctic-embed2:latest");
    assert.equal(res.recommended?.supportsMrl, true);
    assert.equal(res.recommended?.recommendedDims, 512);
  } finally {
    await ollamaMock.close();
  }

  // 3) Chat-only gateway honestly degrades to lexical_only
  const chatOnlyMock = await startMockServer((req, _body, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-4.1" }, { id: "claude-sonnet-4" }, { id: "whisper-1" }] }));
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const res = await detectGatewayEmbeddings({ baseUrl: chatOnlyMock.baseUrl });
    assert.equal(res.retrievalMode, "lexical_only");
    assert.equal(res.recommended, null);
    assert.deepStrictEqual(res.candidates, []);
    assert.equal(res.totalGatewayModels, 3);
  } finally {
    await chatOnlyMock.close();
  }

  // 4) probeUnknownDims: true probes at most 1 heuristic candidate and records real dims
  let probeCalls = 0;
  const probeMock = await startMockServer((req, body, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "acme/custom-embed-v2" }, { id: "acme/custom-embed-v3" }] }));
      return;
    }
    if (req.url === "/v1/embeddings" && req.method === "POST") {
      probeCalls += 1;
      const parsed = JSON.parse(body) as { input?: string[] };
      assert.deepStrictEqual(parsed.input, ["ping"]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ index: 0, embedding: makeDeterministicVector(768, 7) }],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const res = await detectGatewayEmbeddings({
      baseUrl: probeMock.baseUrl,
      apiKey: "sk-probe-secret-9999",
      probeUnknownDims: true,
    });
    assert.equal(probeCalls, 1, "Must perform at most 1 bounded ping embed probe");
    assert.equal(res.retrievalMode, "hybrid");
    assert.equal(res.recommended?.gatewayModelId, "acme/custom-embed-v2");
    assert.equal(res.recommended?.defaultDims, 768);
    assert.equal(res.recommended?.recommendedDims, 768);
    assert.ok(res.recommended?.reason.includes("768"));
  } finally {
    await probeMock.close();
  }

  // 5) probeUnknownDims: true degrades gracefully without leaking API key when probe call fails
  const probeSecret = "sk-probe-failure-secret-key-55555";
  const failedProbeMock = await startMockServer((req, _body, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "acme/custom-embed-fail" }] }));
      return;
    }
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `Probe exploded for ${probeSecret}` }));
  });
  try {
    const res = await detectGatewayEmbeddings({
      baseUrl: failedProbeMock.baseUrl,
      apiKey: probeSecret,
      probeUnknownDims: true,
    });
    assert.equal(res.retrievalMode, "hybrid");
    assert.equal(res.recommended?.gatewayModelId, "acme/custom-embed-fail");
    assert.equal(res.recommended?.defaultDims, null);
    assert.ok(!JSON.stringify(res).includes(probeSecret), "Failed probe must never leak API key into result");
  } finally {
    await failedProbeMock.close();
  }
});

test("M2-C.4: createGatewayEmbeddingPort supports OpenAI MRL, client-side MRL truncation + Int8 fidelity (>0.999), Ollama fallback & cost", async () => {
  // 1) OpenAI /v1/embeddings sending dimensions: 512, server ignores and returns 1536d -> client-side MRL truncates to 512d
  const fullVec0 = makeDeterministicVector(1536, 1.25);
  const fullVec1 = makeDeterministicVector(1536, 2.75);
  const capturedBodies: Array<Record<string, unknown>> = [];

  const openAiServer = await startMockServer((req, body, res) => {
    if (req.url === "/v1/embeddings" && req.method === "POST") {
      capturedBodies.push(JSON.parse(body) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          // Return out-of-order indices to verify index sorting
          data: [
            { index: 1, embedding: fullVec1 },
            { index: 0, embedding: fullVec0 },
          ],
          usage: { prompt_tokens: 500_000, total_tokens: 500_000 },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const port = createGatewayEmbeddingPort({
      baseUrl: `${openAiServer.baseUrl}/v1`,
      modelId: "text-embedding-3-small",
      apiKey: "sk-embed-test-key-abcdef",
    });
    assert.equal(port.mode, "remote");
    const batch = EmbeddingBatchResultSchema.parse(
      await port.embedTexts({ texts: ["黄油报价上涨", "新品包装打样"], targetDims: 512 }),
    );
    assert.equal(capturedBodies[0]?.dimensions, 512, "MRL model should pass dimensions: 512 to OpenAI /embeddings");
    assert.equal(batch.retrievalMode, "hybrid");
    assert.equal(batch.dims, 512);
    assert.equal(batch.quantKind, "int8");
    assert.equal(batch.vectors.length, 2);
    assert.equal(batch.vectors[0].textIndex, 0);
    assert.equal(batch.vectors[1].textIndex, 1);
    assert.equal(batch.usageTokens, 500_000);
    // text-embedding-3-small is $0.02 / 1M tokens -> 500k tokens = $0.01
    assert.ok(Math.abs(batch.estimatedCostUsd - 0.01) < 1e-9, `Expected $0.01, got ${batch.estimatedCostUsd}`);

    // Verify Int8 quantization fidelity > 0.999 against 512d prefix of fullVec0
    const rawBuf = Buffer.from(batch.vectors[0].int8Base64, "base64");
    assert.equal(rawBuf.byteLength, 512);
    const int8Arr = new Int8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
    const reconstructed = Array.from(int8Arr, (q) => q * batch.vectors[0].normScale);
    const cos = cosineSimilarity(fullVec0.slice(0, 512), reconstructed);
    assert.ok(cos > 0.999, `Expected Int8 cosine fidelity > 0.999, got ${cos}`);
  } finally {
    await openAiServer.close();
  }

  // 2) Ollama /api/embed fallback when /v1/embeddings returns 404 (and local cost = 0)
  const ollamaVec = makeDeterministicVector(768, 3.14);
  const ollamaServer = await startMockServer((req, body, res) => {
    if (req.url === "/v1/embeddings") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    if (req.url === "/api/embed" && req.method === "POST") {
      const parsed = JSON.parse(body) as { model: string; input: string[] };
      assert.equal(parsed.model, "nomic-embed-text");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: parsed.model, embeddings: [ollamaVec], prompt_eval_count: 120 }));
      return;
    }
    res.writeHead(404).end();
  });
  try {
    const port = createGatewayEmbeddingPort({
      baseUrl: ollamaServer.baseUrl,
      modelId: "nomic-embed-text",
    });
    const batch = await port.embedTexts({ texts: ["local note"] });
    assert.equal(batch.retrievalMode, "hybrid");
    assert.equal(batch.dims, 768);
    assert.equal(batch.usageTokens, 120);
    assert.equal(batch.estimatedCostUsd, 0, "Local Ollama model must have $0 estimatedCostUsd");
  } finally {
    await ollamaServer.close();
  }

  // 3) Direct quantizeEmbeddingVector unit fidelity check
  const direct = quantizeEmbeddingVector(fullVec0, 512);
  assert.equal(direct.dims, 512);
  assert.equal(direct.int8.length, 512);
  const directCos = cosineSimilarity(
    fullVec0.slice(0, 512),
    Array.from(direct.int8, (q) => q * direct.normScale),
  );
  assert.ok(directCos > 0.999, `Direct quantize cosine fidelity expected > 0.999, got ${directCos}`);
});

test("M2-C.5: Security — SSRF blocking (IMDS, daemon self-loop, DNS rebinding) and zero API key leak on 401/500", async () => {
  // 1) Cloud IMDS blocked on both detectGatewayEmbeddings & createGatewayEmbeddingPort
  await assert.rejects(
    () => detectGatewayEmbeddings({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "blocked_metadata_ip",
  );
  assert.throws(
    () =>
      createGatewayEmbeddingPort({
        baseUrl: "http://169.254.169.254/latest/meta-data",
        modelId: "text-embedding-3-small",
      }),
    (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "blocked_metadata_ip",
  );

  // 2) Daemon self-loop blocked on both
  await assert.rejects(
    () =>
      detectGatewayEmbeddings({
        baseUrl: "http://127.0.0.1:4731/v1",
        daemonHost: "127.0.0.1",
        daemonPort: 4731,
      }),
    (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "daemon_self_loop_blocked",
  );
  assert.throws(
    () =>
      createGatewayEmbeddingPort({
        baseUrl: "http://127.0.0.1:4731/v1",
        modelId: "text-embedding-3-small",
        daemonHost: "127.0.0.1",
        daemonPort: 4731,
      }),
    (err: unknown) => err instanceof GatewayUrlBlockedError && err.code === "daemon_self_loop_blocked",
  );

  // 3) DNS resolution to IMDS blocked by createSsrfSafeFetch
  const dnsRebindPort = createGatewayEmbeddingPort({
    baseUrl: "https://imds-rebind.example.test/v1",
    modelId: "text-embedding-3-small",
    dnsLookup: async () => [{ address: "169.254.169.254", family: 4 }],
  });
  await assert.rejects(
    () => dnsRebindPort.embedTexts({ texts: ["test"] }),
    (err: unknown) => err instanceof EmbeddingPortError && err.code === "ssrf_blocked" && err.httpStatus === 403,
  );

  // 4) Upstream echoing plaintext API key in 401 and 500 responses must NEVER leak the key
  const secretKey = "sk-silan-ultra-secret-embedding-key-9876543210";
  const encodedKey = encodeURIComponent(secretKey);
  const b64Key = Buffer.from(secretKey, "utf8").toString("base64");
  let nextStatus = 401;

  const leakyServer = await startMockServer((_req, _body, res) => {
    res.writeHead(nextStatus, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        error: `Rejected key=${secretKey} url=${encodedKey} b64=${b64Key}`,
      }),
    );
  });
  try {
    const port = createGatewayEmbeddingPort({
      baseUrl: `${leakyServer.baseUrl}/v1`,
      modelId: "text-embedding-3-small",
      apiKey: secretKey,
    });

    for (const status of [401, 500]) {
      nextStatus = status;
      await assert.rejects(
        () => port.embedTexts({ texts: ["sensitive"] }),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingPortError);
          assert.equal(err.httpStatus, status === 401 ? 401 : 502);
          assert.ok(!err.message.includes(secretKey), `Plaintext API key leaked on HTTP ${status}: ${err.message}`);
          assert.ok(!err.message.includes(encodedKey), `URL-encoded API key leaked on HTTP ${status}: ${err.message}`);
          assert.ok(!err.message.includes(b64Key), `Base64 API key leaked on HTTP ${status}: ${err.message}`);
          return true;
        },
      );
    }

    // Also verify detectGatewayEmbeddings does not leak key on 401
    nextStatus = 401;
    await assert.rejects(
      () => detectGatewayEmbeddings({ baseUrl: `${leakyServer.baseUrl}/v1`, apiKey: secretKey }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(secretKey), `detectGatewayEmbeddings leaked key: ${msg}`);
        return true;
      },
    );
  } finally {
    await leakyServer.close();
  }
});

test("M2-C.6: createLexicalOnlyEmbeddingPort honestly reports lexical_only degradation", async () => {
  const defaultPort = createLexicalOnlyEmbeddingPort();
  assert.equal(defaultPort.mode, "lexical_only");
  const defaultRes = EmbeddingBatchResultSchema.parse(await defaultPort.embedTexts({ texts: ["hello"] }));
  assert.equal(defaultRes.retrievalMode, "lexical_only");
  assert.equal(defaultRes.modelId, null);
  assert.equal(defaultRes.dims, 0);
  assert.equal(defaultRes.quantKind, "int8");
  assert.deepStrictEqual(defaultRes.vectors, []);
  assert.equal(defaultRes.usageTokens, 0);
  assert.equal(defaultRes.estimatedCostUsd, 0);
  assert.equal(defaultRes.reason, "embedding_not_configured");

  const customPort = createLexicalOnlyEmbeddingPort("gateway_has_no_embedding_models");
  const customRes = await customPort.embedTexts({ texts: ["world"] });
  assert.equal(customRes.retrievalMode, "lexical_only");
  assert.equal(customRes.reason, "gateway_has_no_embedding_models");
});
