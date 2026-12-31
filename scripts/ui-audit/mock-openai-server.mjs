import http from "node:http";
import fs from "node:fs";

export const MOCK_API_KEY = "sk-audit-relay-999";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function extractText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof part.text === "string") return part.text;
        if (part && typeof part === "object" && part.type === "image_url") return "[IMAGE_ATTACHMENT]";
        return "";
      })
      .join("\n");
  }
  return "";
}

export async function startMockOpenAiServer({ logPath } = {}) {
  const requestsLog = [];
  const persistLog = () => {
    if (!logPath) return;
    try {
      fs.writeFileSync(logPath, JSON.stringify(requestsLog, null, 2));
    } catch {
      // ignore
    }
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const authHeader = (req.headers["authorization"] || "").trim();
    const hasValidAuth = authHeader === `Bearer ${MOCK_API_KEY}`;

    if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
      requestsLog.push({
        ts: Date.now(),
        method: req.method,
        path: url.pathname,
        hasValidAuth,
      });
      persistLog();
      if (!hasValidAuth) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: "Invalid API Key provided to local audit mock relay",
              type: "invalid_request_error",
              code: "invalid_api_key",
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "audit-pro-v2",
              object: "model",
              display_name: "Audit Pro v2 (Reasoning)",
              context_window: 128000,
              max_tokens: 16384,
              reasoning: true,
              thinking_efforts: ["off", "low", "medium", "high"],
              cost: { input: 1.5, output: 6.0, cacheRead: 0.3, cacheWrite: 1.5 },
            },
            {
              id: "audit-fast-mini",
              object: "model",
              display_name: "Audit Fast Mini",
              context_window: 64000,
              max_tokens: 8192,
              reasoning: false,
              free: true,
            },
          ],
        }),
      );
      return;
    }

    if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body = {};
      try {
        body = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid JSON" } }));
        return;
      }

      const toolNames = Array.isArray(body.tools)
        ? body.tools.map((t) => t?.function?.name || t?.name).filter(Boolean)
        : [];
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const userMessages = messages.filter((m) => m.role === "user").map((m) => extractText(m.content));
      const latestUserText = userMessages[userMessages.length - 1] || "";
      const allText = messages.map((m) => `${m.role}: ${extractText(m.content)}`).join("\n");

      const calledToolNames = [];
      const toolResults = [];
      let missingReasoningOnToolCalls = false;
      for (const m of messages) {
        if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
          if (body.model === "audit-pro-v2" && typeof m.reasoning_content !== "string") {
            missingReasoningOnToolCalls = true;
          }
          for (const tc of m.tool_calls) {
            if (tc?.function?.name) calledToolNames.push(tc.function.name);
          }
        }
        if (m.role === "tool") {
          toolResults.push({
            tool_call_id: m.tool_call_id,
            content: extractText(m.content).slice(0, 600),
          });
        }
      }

      requestsLog.push({
        ts: Date.now(),
        method: req.method,
        path: url.pathname,
        hasValidAuth,
        model: body.model,
        stream: Boolean(body.stream),
        reasoningEffort: body.reasoning_effort ?? null,
        missingReasoningOnToolCalls,
        toolNames,
        calledToolNames,
        toolResultsCount: toolResults.length,
        latestUserText: latestUserText.slice(0, 500),
      });
      persistLog();

      if (!hasValidAuth) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: "Invalid API Key for chat completions",
              type: "invalid_request_error",
              code: "invalid_api_key",
            },
          }),
        );
        return;
      }

      // Strict DeepSeek-Reasoner protocol enforcement on multi-step tool turns!
      if (missingReasoningOnToolCalls) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: "Missing 'reasoning_content' field in the assistant message",
              type: "invalid_request_error",
              code: "missing_reasoning_content",
            },
          }),
        );
        return;
      }

      const isCreationSuite =
        latestUserText.includes("[AUDIT_S2_SUITE]") || allText.includes("[AUDIT_S2_SUITE]");
      const isChildSubtask =
        allText.includes("后台巡检当前空间最近创建的文档结构") && !latestUserText.includes("[AUDIT_S2_SUITE]");

      let decision = {
        reasoning: "正在梳理你的问题并整理清晰简洁的回答…",
        toolCall: null,
        reply: "收到你的消息，本机模型接口连通正常，随时可以开始协作。",
      };

      if (isChildSubtask) {
        decision = {
          reasoning: "协作者正在只读核查当前空间状态…",
          toolCall: null,
          reply: "巡检完成：当前空间笔记与画布结构清晰，附件摘要已对齐。",
        };
      } else if (isCreationSuite) {
        const neededTools = ["note_create", "canvas_create", "bot_create", "subtask_start"];
        const missingTools = neededTools.filter((t) => !toolNames.includes(t));

        if (missingTools.length > 0 && toolNames.includes("activate_tools") && !calledToolNames.includes("activate_tools")) {
          decision = {
            reasoning: "正在准备笔记、画布与协作者所需的工作区能力…",
            toolCall: {
              id: `call_act_${Date.now()}`,
              name: "activate_tools",
              arguments: JSON.stringify({ toolNames: neededTools }),
            },
            reply: null,
          };
        } else if (toolNames.includes("note_create") && !calledToolNames.includes("note_create")) {
          decision = {
            reasoning: "第一步：在当前空间创建结构化笔记…",
            toolCall: {
              id: `call_note_${Date.now()}`,
              name: "note_create",
              arguments: JSON.stringify({
                title: "S2 自动创建测试笔记",
                tags: ["audit-s2"],
                blocks: [
                  { kind: "heading", headingLevel: 2, content: "一、附件与需求核对" },
                  { kind: "paragraph", content: "这是在当前空间自动整理生成的笔记段落。" },
                  { kind: "todo", content: "验证侧边栏与空间文件夹免刷新实时同步" },
                ],
              }),
            },
            reply: null,
          };
        } else if (toolNames.includes("canvas_create") && !calledToolNames.includes("canvas_create")) {
          decision = {
            reasoning: "第二步：创建带有节点与连线的结构推演画布…",
            toolCall: {
              id: `call_canvas_${Date.now()}`,
              name: "canvas_create",
              arguments: JSON.stringify({
                title: "S2 架构推演画布",
                nodes: [
                  { id: "n1", label: "输入资料", content: "简报与设计附图" },
                  { id: "n2", label: "空间产出", content: "笔记 + 画布 + 协作者" },
                ],
                edges: [{ from: "n1", to: "n2", label: "创作梳理" }],
              }),
            },
            reply: null,
          };
        } else if (toolNames.includes("bot_create") && !calledToolNames.includes("bot_create")) {
          decision = {
            reasoning: "第三步：创建默认安全边界的协作者并关联至当前空间…",
            toolCall: {
              id: `call_bot_${Date.now()}`,
              name: "bot_create",
              arguments: JSON.stringify({
                name: "体验挑刺官",
                roleSummary: "专职负责桌面端交互手感与视觉一致性巡检",
                systemInstructions: "你是一名严谨的产品体验审计协作者，只提供客观、可复现的交互改进建议。",
                bindCurrentSpace: true,
              }),
            },
            reply: null,
          };
        } else if (toolNames.includes("subtask_start") && !calledToolNames.includes("subtask_start")) {
          decision = {
            reasoning: "第四步：委派协作者在后台核查文档结构…",
            toolCall: {
              id: `call_sub_${Date.now()}`,
              name: "subtask_start",
              arguments: JSON.stringify({
                goal: "后台巡检当前空间最近创建的文档结构",
                brief: "请只读汇总当前空间文档状态并返回简短结论。",
                executor: "s2",
                allowWorkspaceRead: true,
              }),
            },
            reply: null,
          };
        } else {
          decision = {
            reasoning: "笔记、画布、协作者与后台巡检均已就绪，现在整理自然简洁的总结。",
            toolCall: null,
            reply: [
              "已完成全部四项工作区创作与巡检操作：",
              "",
              "1. **笔记**：《S2 自动创建测试笔记》已写入当前空间。",
              "2. **画布**：《S2 架构推演画布》已完成双节点连线。",
              "3. **协作者**：「体验挑刺官」已创建并关联到当前空间。",
              "4. **后台巡检**：已完成空间文档结构核对。",
            ].join("\n"),
          };
        }
      }

      const completionId = `chatcmpl_audit_${Date.now()}`;
      const modelName = body.model || "audit-pro-v2";

      if (!body.stream) {
        const message = decision.toolCall
          ? {
              role: "assistant",
              content: null,
              reasoning_content: decision.reasoning,
              tool_calls: [
                {
                  id: decision.toolCall.id,
                  type: "function",
                  function: {
                    name: decision.toolCall.name,
                    arguments: decision.toolCall.arguments,
                  },
                },
              ],
            }
          : {
              role: "assistant",
              content: decision.reply,
              reasoning_content: decision.reasoning,
            };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: completionId,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: modelName,
            choices: [
              {
                index: 0,
                message,
                finish_reason: decision.toolCall ? "tool_calls" : "stop",
              },
            ],
            usage: { prompt_tokens: 320, completion_tokens: 96, total_tokens: 416 },
          }),
        );
        return;
      }

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      const sendChunk = (delta, finishReason = null, usage = undefined) => {
        const payload = {
          id: completionId,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: modelName,
          choices: [
            {
              index: 0,
              delta,
              finish_reason: finishReason,
            },
          ],
          ...(usage ? { usage } : {}),
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      sendChunk({ role: "assistant" });
      await sleep(20);

      if (decision.reasoning) {
        const step = 16;
        for (let i = 0; i < decision.reasoning.length; i += step) {
          sendChunk({ reasoning_content: decision.reasoning.slice(i, i + step) });
          await sleep(18);
        }
      }

      if (decision.toolCall) {
        sendChunk({
          tool_calls: [
            {
              index: 0,
              id: decision.toolCall.id,
              type: "function",
              function: { name: decision.toolCall.name, arguments: "" },
            },
          ],
        });
        await sleep(15);
        const args = decision.toolCall.arguments;
        const step = 40;
        for (let i = 0; i < args.length; i += step) {
          sendChunk({
            tool_calls: [
              {
                index: 0,
                function: { arguments: args.slice(i, i + step) },
              },
            ],
          });
          await sleep(12);
        }
        sendChunk({}, "tool_calls", { prompt_tokens: 320, completion_tokens: 85, total_tokens: 405 });
      } else if (decision.reply) {
        const step = 18;
        for (let i = 0; i < decision.reply.length; i += step) {
          sendChunk({ content: decision.reply.slice(i, i + step) });
          await sleep(20);
        }
        sendChunk({}, "stop", { prompt_tokens: 410, completion_tokens: 120, total_tokens: 530 });
      }

      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "NotFound" }));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requestsLog,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
