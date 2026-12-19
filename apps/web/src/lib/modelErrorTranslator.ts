/**
 * Pure Glue Helper (`<= 85 LOC`): Translates model provider HTTP / network errors
 * into calm, plain-Chinese explanations without leaking raw stack traces.
 */

export type ModelErrorTranslation = {
  code: string;
  message: string;
  retryable: boolean;
};

type ErrorLike = { status?: number; code?: string; name?: string; message?: string };

function readRawError(input: unknown): { status?: number; code: string; message: string } {
  if (typeof input === "number") return { status: input, code: String(input), message: "" };
  if (typeof input === "string") return { code: input, message: input };
  if (input && typeof input === "object") {
    const e = input as ErrorLike;
    return {
      status: typeof e.status === "number" ? e.status : undefined,
      code: typeof e.code === "string" ? e.code : typeof e.name === "string" ? e.name : "",
      message: typeof e.message === "string" ? e.message : "",
    };
  }
  return { code: "", message: "" };
}

export function translateModelError(input: unknown): ModelErrorTranslation {
  const { status, code, message } = readRawError(input);
  const text = `${code} ${message}`.toLowerCase();

  if (status === 401 || /\b401\b|unauthorized|invalid[_ ]?api[_ ]?key|authentication/.test(text)) {
    return { code: "401", message: "密钥无效或已过期（401）· 请核对前缀或重新生成密钥后保存。", retryable: false };
  }
  if (status === 402 || /\b402\b|insufficient[_ ]?quota|payment[_ ]?required|billing/.test(text)) {
    return { code: "402", message: "账户余额或额度不足（402）· 请补充额度或切换为本机模型。", retryable: false };
  }
  if (status === 429 || /\b429\b|rate[_ ]?limit|too many requests/.test(text)) {
    return { code: "429", message: "请求过于频繁被临时限流（429）· 稍候约 20 秒后重试。", retryable: true };
  }
  if (/econnrefused|failed to fetch|networkerror|err_connection_refused|fetch failed/.test(text)) {
    return { code: "ECONNREFUSED", message: "无法连接服务地址 · 请确认本机模型服务已启动或检查网络连接。", retryable: true };
  }
  if (/etimedout|timeout|timed out|aborterror/.test(text)) {
    return { code: "TIMEOUT", message: "连接超时 · 请检查网络延迟或切换响应更快的模型。", retryable: true };
  }
  if (/builtinprovidercollision/.test(text)) {
    return { code: "BUILTIN_COLLISION", message: "内置服务商地址不可直接覆写 · 请派生自定义兼容网关后再保存。", retryable: false };
  }
  const cleanMsg = message.split("\n")[0]?.trim().slice(0, 80);
  return {
    code: status ? String(status) : "UNKNOWN",
    message: cleanMsg ? `连接校验未通过：${cleanMsg}` : "连接校验未通过，请稍后重试。",
    retryable: true,
  };
}
