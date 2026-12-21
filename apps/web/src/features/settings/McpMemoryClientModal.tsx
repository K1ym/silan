import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, WarningCircle } from "@/ui/icons";
import { buildMcpMemoryConnectionSnippets, createMcpMemoryClient } from "@/api/mcpMemoryApi";
import { copyText } from "@/lib/copyText";
import { queryKeys } from "@/lib/queryKeys";
import { DEFAULT_MCP_MEMORY_READ_SCOPES, type McpMemoryScope } from "@/lib/v05Contracts";
import type { SpaceItem } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";
import { Switch } from "@/ui/Switch";
import { cn } from "@/lib/cn";

type ReadScope = Exclude<McpMemoryScope, "memory:propose">;

export const MCP_READ_SCOPE_OPTIONS: ReadonlyArray<{ id: ReadScope; label: string }> = [
  { id: "memory:read", label: "记忆读取" },
  { id: "notes:read", label: "笔记读取" },
  { id: "synthesis:read", label: "综合摘要" },
  { id: "commitments:read", label: "承诺列表" },
];

export function createInitialMcpClientDraft() {
  return {
    name: "",
    allowedSpaceIds: [] as string[],
    readScopes: [...DEFAULT_MCP_MEMORY_READ_SCOPES] as ReadScope[],
    allowPropose: false,
  };
}

/**
 * 2-Phase External Memory MCP Client Modal (`<= 240 LOC`):
 * Phase 1: Default-deny per-Space matrix + read scopes + default-OFF `memory:propose`.
 * Phase 2: One-time `slnmcp_*` token reveal + Streamable HTTP / stdio snippets (wiped on close).
 */
export function McpMemoryClientModal({
  open,
  daemonReady,
  spaces,
  onClose,
  onNotify,
}: {
  open: boolean;
  daemonReady: boolean;
  spaces: SpaceItem[];
  onClose: () => void;
  onNotify: (msg: string) => void;
}) {
  const init = createInitialMcpClientDraft();
  const [name, setName] = useState(init.name);
  const [allowedSpaceIds, setAllowedSpaceIds] = useState<string[]>(init.allowedSpaceIds);
  const [readScopes, setReadScopes] = useState<ReadScope[]>(init.readScopes);
  const [allowPropose, setAllowPropose] = useState(init.allowPropose);
  const [submitting, setSubmitting] = useState(false);
  const [createdClientName, setCreatedClientName] = useState("");
  const [plaintextToken, setPlaintextToken] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<"http" | "stdio">("http");
  const queryClient = useQueryClient();

  const resetAll = () => {
    const fresh = createInitialMcpClientDraft();
    setPlaintextToken(null);
    setCreatedClientName("");
    setSnippetTab("http");
    setName(fresh.name);
    setAllowedSpaceIds(fresh.allowedSpaceIds);
    setReadScopes(fresh.readScopes);
    setAllowPropose(fresh.allowPropose);
  };

  useEffect(() => { if (!open) setPlaintextToken(null); }, [open]);
  useEffect(() => () => setPlaintextToken(null), []);

  const handleClose = () => { resetAll(); onClose(); };
  const toggleSpace = (id: string) =>
    setAllowedSpaceIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const toggleScope = (sc: ReadScope) =>
    setReadScopes((cur) => (cur.includes(sc) ? cur.filter((x) => x !== sc) : [...cur, sc]));

  const canCreate = daemonReady && !submitting && name.trim().length > 0 && allowedSpaceIds.length > 0 && readScopes.length > 0;

  const handleCreate = async () => {
    if (!canCreate) return;
    setSubmitting(true);
    try {
      const scopes: McpMemoryScope[] = allowPropose ? [...readScopes, "memory:propose"] : [...readScopes];
      const res = await createMcpMemoryClient({ name: name.trim(), allowedSpaceIds, scopes, allowPropose });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpMemoryClients }),
        queryClient.invalidateQueries({ queryKey: queryKeys.privacyAudit }),
      ]);
      setCreatedClientName(res.client.name);
      setPlaintextToken(res.token);
      setSnippetTab("http");
      onNotify(`已创建「${res.client.name}」授权令牌，请立即保存`);
    } catch (err) {
      onNotify(`创建外部客户端失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally { setSubmitting(false); }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:4731";
  const snippets = plaintextToken
    ? buildMcpMemoryConnectionSnippets({ origin, token: plaintextToken, clientName: createdClientName })
    : null;
  const activeSnippet = snippets
    ? (snippetTab === "stdio" ? snippets.stdioConfigJson : snippets.streamableHttpConfigJson)
    : "";

  return (
    <OverlayModal open={open} forceBackdrop label={plaintextToken ? "一次性令牌展示" : "授权外部 Memory MCP 客户端"} maxWidthClass="max-w-[520px]" onClose={handleClose}>
      <div className="flex max-h-[82%] flex-col gap-3.5 overflow-y-auto bg-surface p-5">
        {!plaintextToken ? (
          <>
            <div>
              <div className="text-subhead font-medium text-ink">授权外部 Memory MCP 客户端</div>
              <p className="mt-1 text-meta text-ink-3">按空间默认拒绝，仅允许本机回环访问；密钥库与洁净室记录永不暴露。</p>
            </div>
            <div>
              <label htmlFor="silan-mcp-client-name" className="mb-1 block text-micro text-ink-3">客户端名称</label>
              <Input id="silan-mcp-client-name" uiSize="sm" tone="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：Claude Desktop、Cursor、外部写作助手" autoComplete="off" />
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between text-micro text-ink-3">
                <span>授权访问的空间（默认全部拒绝）</span>
                <span className="tabular-nums">已选 {allowedSpaceIds.length} / {spaces.length}</span>
              </div>
              {spaces.length === 0 ? (
                <div className="rounded-row border border-line bg-canvas p-3 text-meta text-ink-3">请先创建至少一个活跃空间。</div>
              ) : (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {spaces.map((sp) => {
                    const checked = allowedSpaceIds.includes(sp.id);
                    return (
                      <label key={sp.id} className={cn("flex cursor-pointer items-center justify-between gap-2 rounded-control border px-2.5 py-2 text-meta transition-colors", checked ? "border-line-accent bg-accent-tint text-ink" : "border-line bg-canvas text-ink-2 hover:bg-hover")}>
                        <span className="flex min-w-0 items-center gap-2">
                          <input type="checkbox" checked={checked} onChange={() => toggleSpace(sp.id)} className="accent-accent" />
                          <span className="truncate">{sp.name}</span>
                        </span>
                        <span className="shrink-0 text-micro text-ink-4">{checked ? "允许读取" : "默认拒绝"}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
            <div>
              <div className="mb-1.5 text-micro text-ink-3">只读权限范围</div>
              <div className="grid grid-cols-2 gap-1.5">
                {MCP_READ_SCOPE_OPTIONS.map((sc) => {
                  const checked = readScopes.includes(sc.id);
                  return (
                    <label key={sc.id} className={cn("flex cursor-pointer items-center gap-2 rounded-control border px-2.5 py-1.5 text-meta", checked ? "border-line-strong bg-surface text-ink" : "border-line bg-canvas text-ink-3")}>
                      <input type="checkbox" checked={checked} onChange={() => toggleScope(sc.id)} className="accent-accent" />
                      <span>{sc.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line-soft pt-3">
              <div className="min-w-0 flex-1">
                <div className="text-ui font-medium text-ink">允许提交外部记忆提议（<span className="font-mono">memory:propose</span>）</div>
                <div className="mt-0.5 text-meta text-ink-3">允许提交外部记忆提议，所有提议仍需在「待确认」中人工批准。</div>
              </div>
              <Switch checked={allowPropose} onChange={setAllowPropose} label="允许提交外部记忆提议" />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" size="sm" onClick={handleClose}>取消</Button>
              <Button variant="primary" size="sm" disabled={!canCreate} onClick={() => void handleCreate()}>{submitting ? "创建中…" : "创建授权"}</Button>
            </div>
          </>
        ) : (
          <>
            <div className="text-subhead font-medium text-ink">已创建「{createdClientName}」授权令牌</div>
            <div className="rounded-r-control border-l-2 border-amber bg-amber-tint px-3 py-2 text-meta text-ink">
              此令牌仅在此刻展示一次，关闭弹窗后永不再显示明文。若遗失请吊销此客户端并重新创建。
            </div>
            <div>
              <div className="mb-1 text-micro text-ink-3">一次性 Bearer 令牌</div>
              <div className="flex items-center gap-2 rounded-control border border-line-strong bg-canvas px-2.5 py-2">
                <code className="min-w-0 flex-1 break-all font-mono text-meta text-ink">{plaintextToken}</code>
                <Button variant="secondary" size="xs" onClick={() => void copyText(plaintextToken).then((ok) => onNotify(ok ? "已复制一次性令牌" : "无法写入剪贴板，请手动复制"))}>
                  <Copy size={12} /><span>复制令牌</span>
                </Button>
              </div>
            </div>
            {snippets && !snippets.isLoopbackOrigin && (
              <div className="flex items-start gap-2 rounded-r-control border-l-2 border-accent bg-accent-tint px-3 py-2 text-meta text-ink-2">
                <WarningCircle size={14} className="mt-0.5 shrink-0 text-accent" />
                <span>对外 Memory MCP 仅允许本机回环访问，连接片段已自动收敛为本机 loopback 端点。</span>
              </div>
            )}
            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <div role="tablist" aria-label="接入配置类型" className="inline-flex rounded-control bg-inset p-0.5">
                  <button type="button" role="tab" aria-selected={snippetTab === "http"} onClick={() => setSnippetTab("http")} className={cn("rounded-badge px-2.5 py-1 text-meta transition-colors", snippetTab === "http" ? "bg-surface font-medium text-ink shadow-hairline" : "text-ink-3 hover:text-ink")}>Streamable HTTP</button>
                  <button type="button" role="tab" aria-selected={snippetTab === "stdio"} onClick={() => setSnippetTab("stdio")} className={cn("rounded-badge px-2.5 py-1 text-meta transition-colors", snippetTab === "stdio" ? "bg-surface font-medium text-ink shadow-hairline" : "text-ink-3 hover:text-ink")}>stdio 桥接</button>
                </div>
                <Button variant="secondary" size="xs" onClick={() => void copyText(activeSnippet).then((ok) => onNotify(ok ? "已复制接入配置片段" : "无法写入剪贴板，请手动复制"))}>
                  <Copy size={12} /><span>复制配置片段</span>
                </Button>
              </div>
              <pre className="max-h-48 overflow-auto rounded-control border border-line bg-canvas p-3 font-mono text-micro text-ink">{activeSnippet}</pre>
            </div>
            <div className="flex justify-end pt-1">
              <Button variant="primary" size="sm" onClick={handleClose}>我已妥善保存并关闭</Button>
            </div>
          </>
        )}
      </div>
    </OverlayModal>
  );
}
