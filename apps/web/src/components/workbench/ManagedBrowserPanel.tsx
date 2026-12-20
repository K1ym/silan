import { useEffect, useMemo, useState } from "react";
import { ArrowSquareOut, Globe, Play, ShieldWarning, X } from "@/ui/icons";
import { closeBrowserSession, createBrowserSession, dispatchBrowserAction, executeBrowserAction } from "@/api/executionApi";
import { silanClient } from "@/api/silanClient";
import { SilanApiError } from "@/api/silanTransport";
import type { BrowserActionKind, DomWitness } from "@/lib/v04Contracts";
import type { ConversationTurn } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";

const SAFE_URL_RE = /https?:\/\/[^\s)）\]】"'<>]+/g;

function extractSafeLinks(text: string): string[] {
  const out: string[] = [];
  for (const candidate of text.match(SAFE_URL_RE) ?? []) {
    try {
      const parsed = new URL(candidate);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && !out.includes(parsed.toString())) {
        out.push(parsed.toString());
      }
    } catch { /* ignore malformed */ }
  }
  return out.slice(0, 6);
}

type BrowserControlState = "idle" | "active" | "waiting_auth" | "takeover";

export function ManagedBrowserPanel({
  spaceId,
  activeTurn,
  onNotify,
}: {
  spaceId: string | null;
  activeTurn?: Extract<ConversationTurn, { role: "agent" }> | null;
  onNotify: (msg: string) => void;
}) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [status, setStatus] = useState<BrowserControlState>("idle");
  const [busy, setBusy] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [actionKind, setActionKind] = useState<BrowserActionKind>("click");
  const [selectorInput, setSelectorInput] = useState("");
  const [textInput, setTextInput] = useState("");
  const [witness, setWitness] = useState<DomWitness | null>(null);
  const [stagedEffectId, setStagedEffectId] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<string | null>(null);

  useEffect(() => {
    setSessionId(null); setStatus("idle"); setWitness(null); setStagedEffectId(null); setLastSummary(null);
  }, [spaceId]);

  const links = useMemo(
    () => (activeTurn && activeTurn.content.kind === "answer" ? extractSafeLinks(activeTurn.content.text) : []),
    [activeTurn],
  );

  const runBusy = async (fn: () => Promise<void>, failPrefix: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      onNotify(`${failPrefix}：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSession = () => {
    if (!spaceId) return;
    void runBusy(async () => {
      const res = await createBrowserSession(spaceId, {});
      const id = String((res.session as { id?: string; sessionId?: string })?.id ?? (res.session as { sessionId?: string })?.sessionId ?? "");
      if (!id) throw new Error("服务端未返回有效会话编号");
      setSessionId(id); setStatus("active"); setWitness(null); setStagedEffectId(null);
      setLastSummary("隔离浏览器会话已就绪，输入网址或执行快照即可查看页面见证。");
      onNotify("已开启隔离浏览器会话");
    }, "启动浏览器会话失败");
  };

  const handleRunAction = (kind: BrowserActionKind) => {
    if (!spaceId || !sessionId) return;
    void runBusy(async () => {
      const res = await executeBrowserAction(spaceId, {
        sessionId,
        action: kind,
        url: kind === "navigate" ? urlInput.trim() || undefined : undefined,
        selector: selectorInput.trim() || undefined,
        text: kind === "fill" || kind === "type" ? textInput : undefined,
      });
      if (res.witness) setWitness(res.witness);
      const effId = typeof res.effectId === "string" ? res.effectId : null;
      if (res.staged && effId) {
        setStagedEffectId(effId); setStatus("waiting_auth");
        setLastSummary("该页面操作已暂停在确认边界，请核对下方 DOM 见证后决定授权或接管。");
      } else {
        setStagedEffectId(null); setStatus("active");
        setLastSummary(`已执行「${kind === "navigate" ? "打开页面" : kind === "snapshot" ? "页面快照" : "页面操作"}」。`);
      }
    }, "浏览器动作失败");
  };

  const handleDispatchStaged = () => {
    if (!spaceId || !sessionId || !stagedEffectId) return;
    void runBusy(async () => {
      try {
        await silanClient.authorizeEffect(stagedEffectId);
        await dispatchBrowserAction(spaceId, { effectId: stagedEffectId, sessionId });
      } catch (err) {
        const drifted = err instanceof SilanApiError && err.status === 409 && /PreDispatchStateDrifted|EffectAuthorizeConflict/.test(`${err.code} ${err.message}`);
        if (drifted) {
          setStagedEffectId(null); setStatus("active");
          setLastSummary("页面状态已变动，原待授权动作已自动取消，请重新发起页面动作。");
        }
        throw err;
      }
      setStagedEffectId(null); setStatus("active");
      setLastSummary("已授权并派发本次页面操作。");
      onNotify("已授权执行托管浏览器动作");
    }, "授权派发失败");
  };

  const handleCancelAction = () => {
    void runBusy(async () => {
      if (stagedEffectId) await silanClient.cancelEffect(stagedEffectId);
      setStagedEffectId(null); setStatus(sessionId ? "active" : "idle");
      setLastSummary("已取消待执行的页面动作。");
      onNotify("已取消该浏览器动作");
    }, "取消动作失败");
  };

  const handleCloseSession = () => {
    if (!spaceId || !sessionId) return;
    void runBusy(async () => {
      await closeBrowserSession(spaceId, sessionId);
      setSessionId(null); setStatus("idle"); setWitness(null); setStagedEffectId(null); setLastSummary(null);
      onNotify("已关闭隔离浏览器会话");
    }, "关闭会话失败");
  };

  const statusLabel = status === "waiting_auth" ? "等待授权执行" : status === "takeover" ? "你已接管页面" : status === "active" ? "隔离会话运行中" : "隔离只读";

  return (
    <div className="flex flex-col divide-y divide-line-soft">
      <section className="px-4 py-3.5">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-meta font-medium text-ink-3">托管浏览器</span>
          <Badge tone={status === "waiting_auth" ? "amber" : status === "active" ? "accent" : "neutral"}>{statusLabel}</Badge>
        </div>

        {!sessionId ? (
          <div className="mat-card-dashed rounded-card px-4 py-5 text-center">
            <Globe size={20} className="mx-auto text-ink-4" />
            <p className="mt-2 text-ui font-medium text-ink">当前无活跃浏览器会话</p>
            <p className="mt-1 text-meta leading-relaxed text-ink-3">所有页面访问均在隔离会话中按需启动，绝不后台静默打开网页。</p>
            <Button size="sm" variant="secondary" className="mt-3" disabled={!spaceId || busy} onClick={handleCreateSession}>
              <Play size={12} /><span>{busy ? "启动中…" : "开启隔离浏览器会话"}</span>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-1.5">
              <Input uiSize="xs" tone="surface" placeholder="输入要访问的网址（https://…）" value={urlInput} onChange={(e) => setUrlInput(e.target.value)} />
              <Button size="xs" variant="secondary" disabled={!urlInput.trim() || busy} onClick={() => handleRunAction("navigate")}>打开</Button>
              <Button size="xs" variant="quiet" disabled={busy} onClick={() => handleRunAction("snapshot")}>快照</Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <select aria-label="页面操作类型" value={actionKind} onChange={(e) => setActionKind(e.target.value as BrowserActionKind)} className="h-7 rounded-control border border-line bg-surface px-2 text-meta text-ink outline-none">
                <option value="click">点击元素</option>
                <option value="fill">填写字段</option>
                <option value="get_text">读取文本</option>
              </select>
              <Input uiSize="xs" tone="surface" className="flex-1" placeholder="目标选择器或元素标识" value={selectorInput} onChange={(e) => setSelectorInput(e.target.value)} />
              {actionKind === "fill" && <Input uiSize="xs" tone="surface" placeholder="填写内容" value={textInput} onChange={(e) => setTextInput(e.target.value)} />}
              <Button size="xs" variant="secondary" disabled={busy} onClick={() => handleRunAction(actionKind)}>发起动作</Button>
            </div>

            {lastSummary && <p className="text-meta text-ink-3">{lastSummary}</p>}

            {witness && (
              <div className="mat-card-subtle rounded-card p-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-micro font-medium text-ink-3"><ShieldWarning size={12.5} className="text-accent" /><span>DOM 见证摘要</span></div>
                <div className="border-b border-line-soft pb-1.5 break-all font-mono text-micro text-ink-3">{witness.canonicalUrl}</div>
                <div className="mt-1.5 flex flex-col gap-1 text-meta">
                  <div className="flex justify-between gap-2"><span className="text-ink-4">控件角色</span><span className="font-mono text-ink-2">{witness.ariaRole || "—"}</span></div>
                  <div className="flex justify-between gap-2"><span className="text-ink-4">可读名称</span><span className="break-words text-right text-ink">{witness.accessibleName || "—"}</span></div>
                  {witness.maskedFields.length > 0 && (
                    <div className="mt-1 border-t border-line-soft pt-1.5">
                      <div className="text-micro text-ink-4">脱敏字段核对</div>
                      {witness.maskedFields.map((f) => (
                        <div key={f.key} className="mt-0.5 flex justify-between gap-2 text-micro">
                          <span className="text-ink-3">{f.key}</span>
                          <span className="font-mono text-ink-2">{f.value}{f.sensitiveMasked ? "（已遮罩）" : ""}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              {stagedEffectId && <Button size="xs" variant="primary" disabled={busy} onClick={handleDispatchStaged}>授权执行</Button>}
              <Button size="xs" variant="secondary" disabled={busy} onClick={() => { setStatus("takeover"); setLastSummary("已切换为人工接管，请在浏览器窗口内直接完成操作。"); onNotify("已由你接管当前页面操作"); }}>
                我来接管页面
              </Button>
              {(stagedEffectId || status === "waiting_auth") && <Button size="xs" variant="quiet" disabled={busy} onClick={handleCancelAction}>取消动作</Button>}
              <Button size="xs" variant="quiet" disabled={busy} onClick={handleCloseSession} className="ml-auto"><X size={12} />关闭会话</Button>
            </div>
          </div>
        )}
      </section>

      {links.length > 0 && (
        <section className="px-4 py-3.5">
          <div className="mb-1.5 text-meta font-medium text-ink-3">本轮提及的真实链接</div>
          <div className="flex flex-col gap-0.5">
            {links.map((href) => (
              <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="-mx-2 flex items-center justify-between gap-2 rounded-row px-2 py-1.5 text-meta text-accent-ink transition-colors hover:bg-hover">
                <span className="truncate font-mono">{href}</span>
                <ArrowSquareOut size={12.5} className="shrink-0" />
              </a>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
