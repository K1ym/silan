import readline from "node:readline";
import type { NoteDocument, RuntimeModelSettings, Space } from "../../../packages/contracts/src/index.ts";
import { CliUsageError, getStringFlag } from "./argv.ts";
import { DaemonApiError, resolveAuthToken, type DaemonClient } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";

export interface TuiIoOptions {
  readonly input?: NodeJS.ReadableStream; readonly output?: NodeJS.WritableStream;
  readonly isTTY?: boolean; readonly setRawMode?: (raw: boolean) => void;
  readonly sessionCookie?: string; readonly csrfToken?: string;
}

export interface TuiSessionSummary {
  readonly activeSpaceId: string | null; readonly conversationId: string | null;
  readonly turnsCompleted: number; readonly approvalsResolved: number;
  readonly commandsExecuted: string[]; readonly exitReason: "quit" | "eof" | "sigint" | "sigterm" | "aborted";
}

interface PendingApprovalCard {
  readonly spaceId: string; readonly fiberId: string; readonly batchId: string | null;
  readonly summary: string; readonly targets: string[]; readonly hasResumeSnapshot: boolean;
  readonly supportsEntrust: boolean; readonly grantProposalDigest: string | null;
  readonly scopeCandidateDigest: string | null; readonly grantRevokeDigest: string | null;
}

interface SuspendedHint { readonly fiberId: string; readonly batchId?: string | null; readonly summary?: string }
interface TuiTransport {
  requestJson<T>(method: string, pathname: string, body?: unknown): Promise<T>;
  streamSse(pathname: string, body: unknown, onEvent: (ev: string, data: unknown) => void, signal?: AbortSignal): Promise<void>;
}
type InputEvent = { kind: "line"; text: string } | { kind: "sigint" } | { kind: "sigterm" } | { kind: "eof" };

const ANSI_CLEAR = "\x1b[2J\x1b[H";
const ANSI_RESET_CURSOR = "\x1b[0m\x1b[?25h";
const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024;
const isLoopback = (u: string) => ["127.0.0.1", "::1", "localhost"].includes(new URL(u).hostname.replace(/^\[|\]$/g, "").toLowerCase());
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const singleLine = (text: string, maxLen = 120): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= maxLen ? flat : `${flat.slice(0, maxLen - 3)}...`;
};

async function consumeSseBody(body: ReadableStream<Uint8Array>, onEvent: (ev: string, data: unknown) => void): Promise<void> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const flush = () => {
    for (let sep = buf.indexOf("\n\n"); sep !== -1; sep = buf.indexOf("\n\n")) {
      const frame = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let ev = "message";
      const dataLines: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith("event:")) ev = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
      }
      if (dataLines.length > 0) {
        const joined = dataLines.join("\n");
        let payload: unknown = joined;
        try { payload = JSON.parse(joined); } catch { /* raw text */ }
        onEvent(ev, payload);
      }
    }
    if (buf.length > MAX_SSE_BUFFER_CHARS) throw new DaemonApiError(502, "SseFrameTooLarge");
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      flush();
    }
    buf += dec.decode();
    flush();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createTuiTransport(ctx: CommandContext, io?: TuiIoOptions): TuiTransport {
  const env = ctx.deps.env ?? process.env;
  const explicitCookie = io?.sessionCookie?.trim() || undefined;
  const cookieHeader = explicitCookie ?? (env.SILAN_SESSION_COOKIE?.trim() || undefined);
  const csrfToken = io?.csrfToken?.trim() || env.SILAN_CSRF_TOKEN?.trim() || undefined;
  if (cookieHeader && cookieHeader.length >= 4) ctx.redactor.register("SESSION_COOKIE", cookieHeader);
  if (csrfToken && csrfToken.length >= 4) ctx.redactor.register("CSRF_TOKEN", csrfToken);

  const token = explicitCookie ? null : resolveAuthToken(ctx.globalOpts, ctx.deps, ctx.redactor);
  if (cookieHeader && !token) {
    const baseUrl = ctx.globalOpts.url.replace(/\/+$/, "");
    const origin = new URL(baseUrl).origin;
    const fetchImpl = ctx.deps.fetchImpl ?? globalThis.fetch;
    const assertSafe = () => {
      if (new URL(baseUrl).protocol === "http:" && !isLoopback(baseUrl) && !ctx.globalOpts.allowInsecureHttp) {
        throw new CliUsageError("InsecureNonLoopbackHttpRefused: refusing cookie auth over plaintext HTTP", 2);
      }
    };
    const mkHeaders = (method: string, extra?: Record<string, string>) => {
      const h: Record<string, string> = { cookie: cookieHeader, ...(extra ?? {}) };
      if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
        h.origin = origin;
        if (csrfToken) h["x-csrf-token"] = csrfToken;
      }
      return h;
    };
    const parseErr = async (res: Response) => {
      const text = await res.text();
      let errMsg = `HTTP ${res.status}`;
      try { const p = JSON.parse(text) as { error?: string }; if (typeof p.error === "string") errMsg = p.error; } catch { if (text) errMsg = text; }
      return new DaemonApiError(res.status, errMsg);
    };
    return {
      async requestJson<T>(method: string, pathname: string, body?: unknown): Promise<T> {
        assertSafe();
        const res = await fetchImpl(`${baseUrl}${pathname}`, {
          method, headers: mkHeaders(method, body !== undefined ? { "content-type": "application/json" } : undefined),
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        if (!res.ok) throw await parseErr(res);
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      },
      async streamSse(pathname, body, onEvent, signal) {
        assertSafe();
        const res = await fetchImpl(`${baseUrl}${pathname}`, {
          method: "POST", headers: mkHeaders("POST", { "content-type": "application/json", accept: "text/event-stream" }),
          body: JSON.stringify(body), signal,
        });
        if (!res.ok) throw await parseErr(res);
        if (res.body) await consumeSseBody(res.body, onEvent);
      },
    };
  }
  const client: DaemonClient = ctx.getClient();
  return {
    requestJson: <T>(method: string, pathname: string, body?: unknown) => client.requestJson<T>(method, pathname, body),
    streamSse: (pathname, body, onEvent, signal) => client.streamSse(pathname, body, onEvent, signal),
  };
}

/** Pure Node.js native ANSI/readline interactive workbench (`silan tui`). */
export class TuiSession {
  private readonly ctx: CommandContext;
  private readonly transport: TuiTransport;
  private readonly input: NodeJS.ReadableStream;
  private readonly output: NodeJS.WritableStream;
  private readonly isTTY: boolean;
  private readonly useColor: boolean;
  private readonly setRawModeFn?: (raw: boolean) => void;
  private readonly initialRawMode: boolean;
  private activeSpace: Space | null = null;
  private conversationId: string | null = null;
  private pendingApproval: PendingApprovalCard | null = null;
  private activeTurnAbort: AbortController | null = null;
  private turnsCompleted = 0;
  private approvalsResolved = 0;
  private readonly commandsExecuted: string[] = [];
  private exitReason: TuiSessionSummary["exitReason"] = "eof";
  private closed = false;

  constructor(ctx: CommandContext, io?: TuiIoOptions) {
    this.ctx = ctx;
    this.transport = createTuiTransport(ctx, io);
    this.input = io?.input ?? process.stdin;
    this.output = io?.output ?? process.stdout;
    const raw = this.input as Partial<NodeJS.ReadStream>;
    this.isTTY = io?.isTTY ?? Boolean(raw.isTTY && (this.output as Partial<NodeJS.WriteStream>).isTTY);
    this.useColor = this.isTTY && !(ctx.deps.env ?? process.env).NO_COLOR;
    this.initialRawMode = Boolean(raw.isRaw);
    this.setRawModeFn = io?.setRawMode ?? (typeof raw.setRawMode === "function" ? (v: boolean) => raw.setRawMode!(v) : undefined);
  }

  private style(code: string, text: string): string { return this.useColor ? `\x1b[${code}m${text}\x1b[0m` : text; }
  private dim(text: string): string { return this.style("2;90", text); }
  private write(chunk: string): void { this.output.write(this.ctx.redactor.size() > 0 ? this.ctx.redactor.redactText(chunk) : chunk); }
  private writeLine(line = ""): void { this.write(`${line}\n`); }
  private promptLabel(): string {
    return this.pendingApproval
      ? this.style("33", `approve [${this.pendingApproval.supportsEntrust ? "1/2/n" : "1/n"}]> `)
      : this.style("36", `silan(${this.activeSpace?.id ?? "no-space"})> `);
  }

  async init(initialSpaceHint?: string): Promise<void> {
    const { spaces } = await this.transport.requestJson<{ spaces: Space[] }>("GET", "/api/spaces");
    if (initialSpaceHint) {
      const hit = spaces.find((s) => s.id === initialSpaceHint) ?? spaces.find((s) => s.name.toLowerCase() === initialSpaceHint.toLowerCase());
      this.activeSpace = hit ?? (await this.transport.requestJson<{ space: Space }>("GET", `/api/spaces/${encodeURIComponent(initialSpaceHint)}`)).space;
    } else {
      this.activeSpace = spaces.find((s) => s.lifecycleState === "active") ?? spaces[0] ?? null;
    }
    const label = this.activeSpace ? `${this.activeSpace.name} (${this.activeSpace.id})` : "(none)";
    this.writeLine(`${this.style("1;36", "Silan TUI Workbench")}${this.dim(` — space: ${label} | /help for commands`)}`);
  }

  private async loadApprovalCard(spaceId: string, hint: SuspendedHint): Promise<PendingApprovalCard> {
    let summary = hint.summary ?? "Pending action requires your confirmation";
    let batchId = hint.batchId ?? null;
    let targets: string[] = [];
    let hasResumeSnapshot = false;
    let grantProposalDigest: string | null = null;
    let scopeCandidateDigest: string | null = null;
    let grantRevokeDigest: string | null = null;
    try {
      const { fiber: f } = await this.transport.requestJson<{ fiber?: Record<string, unknown> }>(
        "GET", `/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(hint.fiberId)}`,
      );
      if (f) {
        if (typeof f.summary === "string" && f.summary.trim()) summary = f.summary.trim();
        if (typeof f.batchId === "string" || f.batchId === null) batchId = f.batchId;
        if (Array.isArray(f.unifiedDiffs)) targets = f.unifiedDiffs.map((d) => asObj(d)?.target).filter((t): t is string => typeof t === "string" && t.length > 0);
        hasResumeSnapshot = Boolean(f.hasResumeSnapshot);
        const gp = asObj(f.grantProposal); const sc = asObj(f.entrustmentScopeCandidate); const rp = asObj(f.grantRevokeProposal);
        if (typeof gp?.proposalDigestSha256 === "string") grantProposalDigest = gp.proposalDigestSha256;
        if (f.allowInPlaceTermOverride === true && typeof sc?.scopeDigestSha256 === "string") scopeCandidateDigest = sc.scopeDigestSha256;
        if (typeof rp?.proposalDigestSha256 === "string") grantRevokeDigest = rp.proposalDigestSha256;
      }
    } catch { /* fall back to inline SSE summary */ }
    return {
      spaceId, fiberId: hint.fiberId, batchId, summary, targets, hasResumeSnapshot,
      supportsEntrust: Boolean(grantProposalDigest || scopeCandidateDigest),
      grantProposalDigest, scopeCandidateDigest, grantRevokeDigest,
    };
  }

  private renderApprovalCard(card: PendingApprovalCard): void {
    this.writeLine(this.style("33", "── Approval Required ─────────────────────────────"));
    this.writeLine(`Action : ${singleLine(card.summary, 140)}`);
    this.writeLine(`Fiber  : ${card.fiberId}${card.batchId ? ` (batch: ${card.batchId})` : ""}`);
    if (card.targets.length > 0) this.writeLine(`Targets: ${card.targets.slice(0, 4).join(", ")}${card.targets.length > 4 ? ` (+${card.targets.length - 4})` : ""}`);
    this.writeLine(this.style("1;33", card.supportsEntrust ? "[1] Approve once   [2] Approve & entrust   [n] Reject" : "[1] Approve once   [n] Reject"));
  }

  private printHonestReceipt(res: Record<string, unknown>): void {
    const receipt = asObj(res.twoLineReceipt);
    if (receipt && typeof receipt.actionLine === "string") {
      this.writeLine(this.style("32", `Receipt: ${receipt.actionLine}`));
      if (typeof receipt.remainingLine === "string") this.writeLine(this.dim(`         ${receipt.remainingLine}`));
    } else {
      const status = typeof res.status === "string" ? res.status : "settled";
      this.writeLine(this.style("32", `Receipt: status=${status}${typeof res.batchId === "string" ? ` (batch=${res.batchId})` : ""}`));
    }
    const grantOut = asObj(res.grantOutcome);
    if (grantOut?.status === "created" && typeof grantOut.grantId === "string") this.writeLine(this.dim(`  · standing grant created: ${grantOut.grantId}`));
    else if (grantOut?.status === "failed" && typeof grantOut.reason === "string") this.writeLine(this.style("33", `  · standing grant skipped: ${singleLine(grantOut.reason, 120)}`));
    if (typeof res.continuationError === "string" && res.continuationError.trim()) this.writeLine(this.style("33", `  · continuation note: ${singleLine(res.continuationError, 120)}`));
  }

  private async streamAndRenderSse(pathname: string, body: unknown): Promise<{
    donePayload: Record<string, unknown> | null;
    settledPayload: Record<string, unknown> | null;
    suspended: SuspendedHint | null;
    interrupted: boolean;
  }> {
    const abort = new AbortController();
    this.activeTurnAbort = abort;
    const announced = new Set<string>();
    let streamedText = "";
    let doneReply = "";
    let donePayload: Record<string, unknown> | null = null;
    let settledPayload: Record<string, unknown> | null = null;
    let suspended: SuspendedHint | null = null;
    try {
      await this.transport.streamSse(
        pathname, body,
        (ev, data) => {
          const obj = asObj(data);
          if (!obj) return;
          if (ev === "meta" && typeof obj.conversationId === "string") this.conversationId = obj.conversationId;
          else if (ev === "action_settled") settledPayload = obj;
          else if (ev === "tool_start") {
            const name = String(obj.toolName ?? "tool");
            announced.add(typeof obj.callId === "string" ? obj.callId : name);
            this.writeLine(this.dim(`  · tool ${name} ...`));
          } else if (ev === "tool_call") {
            const tc = asObj(obj.toolCall);
            const name = String(tc?.name ?? obj.toolName ?? "tool");
            const id = typeof tc?.id === "string" ? tc.id : name;
            if (!announced.has(id)) { announced.add(id); this.writeLine(this.dim(`  · tool ${name}`)); }
          } else if (ev === "tool_end") {
            const dur = typeof obj.durationMs === "number" ? `, ${obj.durationMs}ms` : "";
            this.writeLine(this.dim(`  · ${String(obj.toolName ?? "tool")} [${String(obj.status ?? "ok")}${dur}]`));
            if (typeof obj.fiberId === "string" && obj.fiberId) suspended = { fiberId: obj.fiberId, batchId: typeof obj.batchId === "string" ? obj.batchId : null, summary: typeof obj.summary === "string" ? obj.summary : undefined };
          } else if (ev === "s2_status" && typeof obj.detail === "string") this.writeLine(this.dim(`  · ${singleLine(obj.detail, 120)}`));
          else if (ev === "text_delta" && typeof obj.delta === "string") { streamedText += obj.delta; this.write(obj.delta); }
          else if (ev === "suspended" || ev === "approval_required" || ev === "s2.fiber_suspended") {
            const fid = typeof obj.fiberId === "string" ? obj.fiberId : typeof obj.suspendedFiberId === "string" ? obj.suspendedFiberId : null;
            if (fid) suspended = { fiberId: fid, batchId: typeof obj.batchId === "string" ? obj.batchId : null, summary: typeof obj.summary === "string" ? obj.summary : undefined };
          } else if (ev === "done") {
            donePayload = obj;
            if (typeof obj.conversationId === "string") this.conversationId = obj.conversationId;
            if (typeof obj.replyText === "string") doneReply = obj.replyText;
            const trace = asObj(obj.s2Trace);
            const fid = typeof obj.suspendedFiberId === "string" ? obj.suspendedFiberId : typeof trace?.suspendedFiberId === "string" ? trace.suspendedFiberId : null;
            if (fid) {
              const bids = Array.isArray(obj.batchIds) ? obj.batchIds : Array.isArray(trace?.batchIds) ? trace.batchIds : [];
              suspended = { fiberId: fid, batchId: typeof bids[0] === "string" ? bids[0] : suspended?.batchId ?? null, summary: suspended?.summary };
            }
          } else if (ev === "error") throw new Error(String(obj.error ?? "StreamError"));
        },
        abort.signal,
      );
      if (streamedText.length === 0 && doneReply.length > 0) { streamedText = doneReply; this.write(doneReply); }
      if (streamedText.length > 0 && !streamedText.endsWith("\n")) this.writeLine();
      return { donePayload, settledPayload, suspended, interrupted: false };
    } catch (err) {
      if (abort.signal.aborted) { this.writeLine(this.dim("\n^C (turn interrupted)")); return { donePayload, settledPayload, suspended: null, interrupted: true }; }
      throw err;
    } finally {
      if (this.activeTurnAbort === abort) this.activeTurnAbort = null;
    }
  }

  private async handleApprovalInput(rawInput: string): Promise<void> {
    const card = this.pendingApproval;
    if (!card) return;
    const choice = rawInput.trim().toLowerCase();
    let approved: boolean;
    let grantDecision: Record<string, unknown> | undefined;
    if (choice === "1" || choice === "y" || choice === "yes") {
      approved = true;
      if (card.grantRevokeDigest) grantDecision = { mode: "revoke", proposalDigestSha256: card.grantRevokeDigest };
      else if (card.grantProposalDigest) grantDecision = { mode: "once", proposalDigestSha256: card.grantProposalDigest };
    } else if (choice === "2") {
      if (!card.supportsEntrust) {
        this.writeLine(this.style("33", "Standing entrustment is not supported for this action/mode; choose [1] once or [n] reject."));
        return;
      }
      approved = true;
      grantDecision = card.grantProposalDigest
        ? { mode: "entrust", proposalDigestSha256: card.grantProposalDigest }
        : { mode: "entrust", proposalDigestSha256: card.scopeCandidateDigest, overrideTerm: { kind: "until_revoked" }, selectedPreset: "until_revoked" };
    } else if (["n", "no", "c", "cancel", "reject"].includes(choice)) {
      approved = false;
    } else {
      this.writeLine(this.dim("Choose 1 (approve once), 2 (entrust when shown), or n (reject)."));
      return;
    }

    const endpoint = `/api/spaces/${encodeURIComponent(card.spaceId)}/s2/fibers/${encodeURIComponent(card.fiberId)}/resume`;
    const shouldStream = approved && card.hasResumeSnapshot;
    const body: Record<string, unknown> = {
      approved, ...(approved ? {} : { reason: "rejected_in_tui" }),
      continueRun: shouldStream, stream: shouldStream, ...(grantDecision ? { grantDecision } : {}),
    };
    this.pendingApproval = null;
    let nextSuspended: SuspendedHint | null = null;
    try {
      if (shouldStream) {
        const res = await this.streamAndRenderSse(endpoint, body);
        if (!res.interrupted) this.printHonestReceipt(res.donePayload ?? res.settledPayload ?? { status: "resumed" });
        nextSuspended = res.suspended;
      } else {
        this.printHonestReceipt(await this.transport.requestJson<Record<string, unknown>>("POST", endpoint, body));
      }
      this.approvalsResolved += 1;
    } catch (err) {
      this.writeLine(this.style("31", `Approval failed: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    if (nextSuspended) {
      this.pendingApproval = await this.loadApprovalCard(card.spaceId, nextSuspended);
      this.renderApprovalCard(this.pendingApproval);
    }
  }

  private async handleSlashCommand(line: string): Promise<"continue" | "quit"> {
    const trimmed = line.trim();
    const spIdx = trimmed.indexOf(" ");
    const cmd = (spIdx === -1 ? trimmed : trimmed.slice(0, spIdx)).toLowerCase();
    const arg = spIdx === -1 ? "" : trimmed.slice(spIdx + 1).trim();
    this.commandsExecuted.push(cmd);

    if (cmd === "/quit" || cmd === "/exit") { this.exitReason = "quit"; this.writeLine(this.dim("Goodbye.")); return "quit"; }
    if (cmd === "/help") {
      this.writeLine(
        "Commands:\n  /space [id|name]            List spaces or switch active space\n  /today [YYYY-MM-DD]         Show Today's note & open commitments\n" +
        "  /notes [noteId]             List space notes or preview note content\n  /model [provider/modelId]   View or switch default runtime model\n" +
        "  /clear                      Clear screen and start a new thread\n  /help | /quit | /exit       Help or exit Silan TUI",
      );
      return "continue";
    }
    if (cmd === "/clear") {
      if (this.isTTY) this.write(ANSI_CLEAR);
      this.conversationId = null;
      this.pendingApproval = null;
      this.writeLine(this.dim(`Started a new conversation thread (${this.activeSpace?.id ?? "no-space"}).`));
      return "continue";
    }
    if (cmd === "/space") {
      const { spaces } = await this.transport.requestJson<{ spaces: Space[] }>("GET", "/api/spaces");
      if (!arg) {
        if (spaces.length === 0) this.writeLine("(no spaces)");
        else for (const s of spaces) this.writeLine(`${this.activeSpace?.id === s.id ? "*" : " "} ${s.id}  ${s.name} [${s.lifecycleState}, mounts=${s.mountedFolders.length}]`);
        return "continue";
      }
      const hit = spaces.find((s) => s.id === arg) ?? spaces.find((s) => s.name.toLowerCase() === arg.toLowerCase());
      if (!hit) { this.writeLine(this.style("33", `Space not found: ${arg}`)); return "continue"; }
      this.activeSpace = hit;
      this.conversationId = null;
      this.pendingApproval = null;
      this.writeLine(this.style("32", `Active space: ${hit.name} (${hit.id})`));
      return "continue";
    }
    if (cmd === "/today") {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(arg) ? arg : new Date().toISOString().slice(0, 10);
      try {
        const snap = await this.transport.requestJson<{
          date: string; note: NoteDocument | null;
          followups: { owedByMe: Array<{ title: string; status: string }>; owedToMe: Array<{ title: string; status: string }> };
        }>("GET", `/api/today/note/${encodeURIComponent(date)}`);
        this.writeLine(this.style("1", `Today (${snap.date})`));
        if (snap.note) {
          this.writeLine(`  Note: ${snap.note.title} (rev=${snap.note.revision}, blocks=${snap.note.blocks.length})`);
          for (const b of snap.note.blocks.slice(0, 4)) this.writeLine(this.dim(`    - ${singleLine(b.content, 100)}`));
        } else this.writeLine(this.dim("  Note: (none yet)"));
        const owedByMe = snap.followups?.owedByMe ?? [];
        const owedToMe = snap.followups?.owedToMe ?? [];
        this.writeLine(`  Commitments: owedByMe=${owedByMe.length}, owedToMe=${owedToMe.length}`);
        for (const item of [...owedByMe, ...owedToMe].slice(0, 6)) this.writeLine(`    - [${item.status}] ${singleLine(item.title, 100)}`);
      } catch (err) {
        if (err instanceof DaemonApiError && err.status === 403 && this.activeSpace) {
          const res = await this.transport.requestJson<{ commitments: Array<{ title: string; status: string }> }>(
            "GET", `/api/commitments?openOnly=true&spaceId=${encodeURIComponent(this.activeSpace.id)}`,
          );
          this.writeLine(`Open commitments (${this.activeSpace.id}): ${res.commitments.length}`);
          for (const item of res.commitments.slice(0, 6)) this.writeLine(`  - [${item.status}] ${singleLine(item.title, 100)}`);
        } else throw err;
      }
      return "continue";
    }
    if (cmd === "/notes") {
      if (!this.activeSpace) { this.writeLine(this.style("33", "No active space. Run /space <id> first.")); return "continue"; }
      if (!arg) {
        const { notes } = await this.transport.requestJson<{ notes: NoteDocument[] }>("GET", `/api/spaces/${encodeURIComponent(this.activeSpace.id)}/notes`);
        if (notes.length === 0) this.writeLine(`(no notes in ${this.activeSpace.id})`);
        else for (const n of notes.slice(0, 20)) this.writeLine(`  ${n.id}  r${n.revision} (${n.blocks.length} blocks)  ${n.title}`);
        return "continue";
      }
      const { note } = await this.transport.requestJson<{ note: NoteDocument }>(
        "GET", `/api/spaces/${encodeURIComponent(this.activeSpace.id)}/notes/${encodeURIComponent(arg)}`,
      );
      this.writeLine(this.style("1", `${note.title} (${note.id}, rev=${note.revision})`));
      if (note.blocks.length === 0) this.writeLine(this.dim("  (empty note)"));
      else for (const b of note.blocks.slice(0, 12)) this.writeLine(`  ${singleLine(b.content, 160)}`);
      return "continue";
    }
    if (cmd === "/model") {
      const cur = await this.transport.requestJson<{ settings: RuntimeModelSettings; activeDefaultModel: { provider: string; modelId: string } | null }>("GET", "/api/settings/model");
      if (!arg) {
        const active = cur.activeDefaultModel ? `${cur.activeDefaultModel.provider}/${cur.activeDefaultModel.modelId}` : "(unset / local-context-only)";
        this.writeLine(`Model: ${active} (thinking=${cur.settings.defaultThinkingEffort ?? "default"}, gateways=${cur.settings.customGateways.length})`);
        return "continue";
      }
      let nextProvider: string | null = null, nextModelId: string | null = null;
      if (arg !== "clear" && arg !== "default") {
        const slash = arg.indexOf("/");
        const parts = slash > 0 && slash < arg.length - 1 ? [arg.slice(0, slash).trim(), arg.slice(slash + 1).trim()] : arg.split(/\s+/);
        if (parts.length !== 2 || !parts[0] || !parts[1]) { this.writeLine(this.style("33", "Usage: /model <provider/modelId> | /model <provider> <modelId> | /model clear")); return "continue"; }
        [nextProvider, nextModelId] = parts;
      }
      const upd = await this.transport.requestJson<{ activeDefaultModel: { provider: string; modelId: string } | null }>("PUT", "/api/settings/model", { ...cur.settings, defaultProvider: nextProvider, defaultModelId: nextModelId });
      this.writeLine(this.style("32", `Default model updated: ${upd.activeDefaultModel ? `${upd.activeDefaultModel.provider}/${upd.activeDefaultModel.modelId}` : "(cleared)"}`));
      return "continue";
    }
    this.writeLine(this.style("33", `Unknown command: ${cmd}. Type /help for available commands.`));
    return "continue";
  }

  async handleLine(rawLine: string): Promise<"continue" | "quit"> {
    if (rawLine.includes("\u0003")) { this.exitReason = "sigint"; this.writeLine(this.dim("^C")); return "quit"; }
    const line = rawLine.trim();
    if (!line) return "continue";
    try {
      if (this.pendingApproval) { await this.handleApprovalInput(line); return "continue"; }
      if (line.startsWith("/")) return await this.handleSlashCommand(line);
      if (!this.activeSpace) { this.writeLine(this.style("33", "No active space. Run /space <id> first.")); return "continue"; }
      const spaceId = this.activeSpace.id;
      const res = await this.streamAndRenderSse("/api/runtime/turn", {
        spaceId, prompt: line, stream: true, ...(this.conversationId ? { conversationId: this.conversationId } : {}),
      });
      if (!res.interrupted) this.turnsCompleted += 1;
      if (res.suspended) {
        this.pendingApproval = await this.loadApprovalCard(spaceId, res.suspended);
        this.renderApprovalCard(this.pendingApproval);
      }
      return "continue";
    } catch (err) {
      this.writeLine(this.style("31", `Error: ${err instanceof Error ? err.message : String(err)}`));
      return "continue";
    }
  }

  async run(initialSpaceHint?: string): Promise<TuiSessionSummary> {
    let rawModeEntered = false;
    const queue: InputEvent[] = [];
    let waiter: ((ev: InputEvent) => void) | null = null;
    const push = (ev: InputEvent) => { if (waiter) { const r = waiter; waiter = null; r(ev); } else queue.push(ev); };
    const nextEvent = (): Promise<InputEvent> => queue.length > 0 ? Promise.resolve(queue.shift()!) : new Promise((r) => { waiter = r; });

    const rl = readline.createInterface({ input: this.input, output: this.output, terminal: this.isTTY, historySize: this.isTTY ? 100 : 0 });
    const onSigint = () => { if (this.activeTurnAbort && !this.activeTurnAbort.signal.aborted) { this.activeTurnAbort.abort(); return; } push({ kind: "sigint" }); };
    const onSigterm = () => push({ kind: "sigterm" });
    const onAbort = () => { this.exitReason = "aborted"; this.activeTurnAbort?.abort(); push({ kind: "eof" }); };
    rl.on("line", (text) => push({ kind: "line", text }));
    rl.on("SIGINT", onSigint);
    rl.on("close", () => push({ kind: "eof" }));
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    this.ctx.deps.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      if (this.isTTY && this.setRawModeFn) { this.setRawModeFn(true); rawModeEntered = true; }
      await this.init(initialSpaceHint);
      while (!this.closed) {
        if (this.isTTY) this.write(this.promptLabel());
        const ev = await nextEvent();
        if (ev.kind === "sigint") { this.exitReason = "sigint"; this.writeLine(this.dim("^C")); break; }
        if (ev.kind === "sigterm") { this.exitReason = "sigterm"; break; }
        if (ev.kind === "eof") { if (this.exitReason !== "aborted") this.exitReason = "eof"; break; }
        if ((await this.handleLine(ev.text)) === "quit") break;
      }
    } finally {
      this.closed = true;
      this.activeTurnAbort?.abort();
      this.activeTurnAbort = null;
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      this.ctx.deps.signal?.removeEventListener("abort", onAbort);
      rl.close();
      if (rawModeEntered && this.setRawModeFn) { try { this.setRawModeFn(this.initialRawMode); } catch { /* restore */ } }
      if (this.isTTY) this.write(ANSI_RESET_CURSOR);
    }
    return {
      activeSpaceId: this.activeSpace?.id ?? null, conversationId: this.conversationId,
      turnsCompleted: this.turnsCompleted, approvalsResolved: this.approvalsResolved,
      commandsExecuted: [...this.commandsExecuted], exitReason: this.exitReason,
    };
  }
}

/** Interactive terminal workbench entrypoint (`silan tui [--space <id>]`), ready for thin CLI wiring. */
export async function runTuiCommand(ctx: CommandContext, rest: readonly string[], io?: TuiIoOptions): Promise<CommandOutput> {
  const session = new TuiSession(ctx, io);
  return { data: await session.run(getStringFlag(ctx.parsed, "space") ?? rest[0]), text: "", alreadyEmitted: true };
}
