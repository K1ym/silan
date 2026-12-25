import type { SseEventMessage } from "./types.ts";

/**
 * Incremental Server-Sent Events (SSE) parser for `/api/runtime/turn` and
 * `/api/spaces/:id/s2/fibers/:fiberId/resume` streaming responses.
 */
export class IncrementalSseParser {
  private buffer = "";
  private currentEvent = "message";
  private dataLines: string[] = [];

  feed(chunk: string): SseEventMessage[] {
    this.buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const out: SseEventMessage[] = [];

    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx);
      this.buffer = this.buffer.slice(newlineIdx + 1);
      this.processLine(line, out);
      newlineIdx = this.buffer.indexOf("\n");
    }

    return out;
  }

  flush(): SseEventMessage[] {
    const out: SseEventMessage[] = [];
    if (this.buffer.length > 0) {
      this.processLine(this.buffer, out);
      this.buffer = "";
    }
    this.dispatch(out);
    return out;
  }

  private processLine(line: string, out: SseEventMessage[]): void {
    if (line === "") {
      this.dispatch(out);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }
    const colonIdx = line.indexOf(":");
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    const rawValue = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;

    if (field === "event") {
      this.currentEvent = value || "message";
    } else if (field === "data") {
      this.dataLines.push(value);
    }
  }

  private dispatch(out: SseEventMessage[]): void {
    if (this.dataLines.length === 0) {
      this.currentEvent = "message";
      return;
    }
    out.push({
      event: this.currentEvent || "message",
      data: this.dataLines.join("\n"),
    });
    this.currentEvent = "message";
    this.dataLines = [];
  }
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array>,
  onMessage: (msg: SseEventMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new IncrementalSseParser();
  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const text = decoder.decode(value, { stream: true });
        for (const msg of parser.feed(text)) {
          onMessage(msg);
        }
      }
    }
    const trailing = decoder.decode();
    if (trailing) {
      for (const msg of parser.feed(trailing)) {
        onMessage(msg);
      }
    }
    for (const msg of parser.flush()) {
      onMessage(msg);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore already-closed streams
    }
  }
}
